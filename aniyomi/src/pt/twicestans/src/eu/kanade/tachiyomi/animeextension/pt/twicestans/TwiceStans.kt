package eu.kanade.tachiyomi.animeextension.pt.twicestans

import android.util.Base64
import androidx.preference.EditTextPreference
import androidx.preference.PreferenceScreen
import eu.kanade.tachiyomi.animesource.ConfigurableAnimeSource
import eu.kanade.tachiyomi.animesource.model.AnimesPage
import eu.kanade.tachiyomi.animesource.model.SAnime
import eu.kanade.tachiyomi.animesource.model.SEpisode
import eu.kanade.tachiyomi.animesource.model.Video
import eu.kanade.tachiyomi.network.GET
import keiyoushi.utils.AnimeHttpLegacySource
import keiyoushi.utils.getPreferencesLazy
import okhttp3.Headers
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import org.json.JSONObject
import java.io.IOException

// Twice Stans (nuvem.twicestans.moe): o acervo é uma árvore de pastas/arquivos
// servida por /api/files, /api/search e /api/download, autenticada pelo Cookie
// de sessão do Supabase (sb-auth-auth-token.*). Mesma lógica da versão
// Mangayomi JS (twicestans.js na raiz do repo).
class TwiceStans :
    AnimeHttpLegacySource(),
    ConfigurableAnimeSource {

    override val name = "Twice Stans"
    override val baseUrl = "https://nuvem.twicestans.moe"
    override val lang = "pt-BR"
    override val supportsLatest = true

    private val preferences by getPreferencesLazy()

    private val plainClient by lazy { OkHttpClient() }

    override val client by lazy {
        network.client.newBuilder()
            .addInterceptor(SessionInterceptor())
            .build()
    }

    override fun headersBuilder() = Headers.Builder()
        .add("Accept", "application/json")

    // ============================== Sessão ==============================

    // Espaça pedidos (a nuvem limita rajadas com 429), repete em 429 com
    // backoff e injeta o Cookie de sessão vigente em toda requisição.
    inner class SessionInterceptor : Interceptor {
        override fun intercept(chain: Interceptor.Chain): Response {
            val host = chain.request().url.host
            var request = chain.request()
            if (host == "nuvem.twicestans.moe") {
                val cookie = resolveCookie()
                if (cookie.isNotEmpty()) {
                    request = request.newBuilder()
                        .removeHeader("Cookie")
                        .addHeader("Cookie", cookie)
                        .build()
                }
                synchronized(pacingLock) {
                    val wait = 200L - (System.currentTimeMillis() - lastApiAt)
                    if (lastApiAt > 0 && wait > 0) Thread.sleep(wait)
                    lastApiAt = System.currentTimeMillis()
                }
            }
            var attempt = 0
            while (true) {
                val response = chain.proceed(request)
                if (response.code == 429 && attempt < 4 && host == "nuvem.twicestans.moe") {
                    val delay = retryDelayMs(response, attempt)
                    response.close()
                    Thread.sleep(delay)
                    attempt++
                    continue
                }
                return response
            }
        }
    }

    private fun retryDelayMs(response: Response, attempt: Int): Long {
        val seconds = response.header("Retry-After")?.toLongOrNull()
        if (seconds != null && seconds > 0) return minOf(seconds * 1000, 20000L)
        var delay = 1500L
        repeat(attempt) { delay = minOf(delay * 2, 12000L) }
        return delay
    }

    private fun resolveCookie(): String {
        synchronized(sessionLock) {
            val candidates = listOf(
                preferences.getString(PREF_LIVE, "") ?: "",
                preferences.getString(PREF_COOKIE, "") ?: "",
            ).map { normalizeCookie(it) }.filter { it.isNotEmpty() }

            var fallback = ""
            for (header in candidates) {
                if (fallback.isEmpty()) fallback = header
                val session = decodeSession(header) ?: return header
                if (!needsRefresh(session) || session.optString("refresh_token").isBlank()) {
                    return header
                }
                val fresh = refreshSession(session) ?: continue
                val rebuilt = cookieFromSession(fresh)
                preferences.edit().putString(PREF_LIVE, rebuilt).apply()
                return rebuilt
            }
            return fallback
        }
    }

    private fun normalizeCookie(raw: String): String {
        val text = raw.trim().replace(Regex("(?i)^cookie:\\s*"), "").trim()
        if (text.isEmpty()) return ""
        if (Regex("^sb-auth-auth-token\\.\\d+=").containsMatchIn(text)) return text
        if (text.startsWith("base64-")) return chunkHeader(text)
        return text
    }

    private fun chunkHeader(payload: String): String = payload.chunked(CHUNK).mapIndexed { i, chunk -> "sb-auth-auth-token.$i=$chunk" }
        .joinToString("; ")

    private fun decodeSession(header: String): JSONObject? {
        val parts = header.split(";").map { it.trim() }
            .mapNotNull { piece ->
                val i = piece.indexOf('=')
                if (i < 0) null else piece.substring(0, i) to piece.substring(i + 1)
            }
            .filter { Regex("sb-auth-auth-token\\.\\d+").matches(it.first) }
            .sortedBy { it.first.substringAfterLast('.').toIntOrNull() ?: 0 }
        if (parts.isEmpty()) return null
        val joined = parts.joinToString("") { it.second }
        if (!joined.startsWith("base64-")) return null
        return try {
            val b64 = joined.removePrefix("base64-")
            val padded = b64 + "=".repeat((4 - b64.length % 4) % 4)
            JSONObject(String(Base64.decode(padded, Base64.URL_SAFE or Base64.NO_WRAP), Charsets.UTF_8))
        } catch (_: Exception) {
            null
        }
    }

    private fun cookieFromSession(session: JSONObject): String {
        val encoded = Base64.encodeToString(
            session.toString().toByteArray(Charsets.UTF_8),
            Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING,
        )
        return chunkHeader("base64-$encoded")
    }

    private fun needsRefresh(session: JSONObject): Boolean {
        val expires = session.optLong("expires_at", 0)
        if (expires <= 0L) return true
        return expires <= System.currentTimeMillis() / 1000 + 120
    }

    private fun refreshSession(session: JSONObject): JSONObject? {
        val token = session.optString("refresh_token")
        if (token.isBlank()) return null
        val body = JSONObject().put("refresh_token", token).toString()
            .toRequestBody("application/json".toMediaType())
        val request = Request.Builder()
            .url("$AUTH_BASE/auth/v1/token?grant_type=refresh_token")
            .header("apikey", ANON_KEY)
            .header("Authorization", "Bearer $ANON_KEY")
            .post(body)
            .build()
        return try {
            plainClient.newCall(request).execute().use { resp ->
                val json = JSONObject(resp.body?.string() ?: "")
                if (!resp.isSuccessful || !json.has("access_token") || !json.has("refresh_token")) {
                    return null
                }
                // o refresh pode não devolver user/provedor; preserva o que havia
                for (key in listOf("user", "provider_token", "provider_refresh_token", "token_type")) {
                    if (!json.has(key) || json.isNull(key)) {
                        session.opt(key)?.let { json.put(key, it) }
                    }
                }
                if (!json.has("expires_at")) {
                    json.put("expires_at", System.currentTimeMillis() / 1000 + json.optLong("expires_in", 3600))
                }
                json
            }
        } catch (_: Exception) {
            null
        }
    }

    // ============================== API ==============================

    private fun httpError(code: Int): IOException = when (code) {
        401 -> IOException(MSG_COOKIE)
        403 -> IOException("Twice Stans: acesso negado a esse caminho.")
        404 -> IOException("Twice Stans: pasta ou arquivo não encontrado.")
        422 -> IOException("Twice Stans: consulta inválida.")
        429 -> IOException("Twice Stans: servidor limitou as requisições (429). Aguarde um momento e tente de novo.")
        else -> IOException("Twice Stans: HTTP $code")
    }

    private fun apiRequest(endpoint: String, vararg params: Pair<String, String>): Request {
        val url = "$API_BASE$endpoint".toHttpUrl().newBuilder().apply {
            for ((k, v) in params) addQueryParameter(k, v)
        }.build()
        return GET(url.toString(), headers)
    }

    private fun executeJson(request: Request): JSONObject = client.newCall(request).execute().use { resp ->
        if (!resp.isSuccessful) throw httpError(resp.code)
        JSONObject(resp.body?.string() ?: "{}")
    }

    private data class FileItem(val name: String, val path: String, val dir: Boolean, val ext: String)

    private fun parseFiles(json: JSONObject, fallbackPath: String): List<FileItem> {
        val parent = json.optString("path", fallbackPath)
        val files = json.optJSONArray("files") ?: return emptyList()
        val out = mutableListOf<FileItem>()
        for (i in 0 until files.length()) {
            val e = files.optJSONObject(i) ?: continue
            val name = e.optString("name")
            if (name.isEmpty()) continue
            out.add(
                FileItem(
                    name = name,
                    path = if (parent.isEmpty()) name else "$parent/$name",
                    dir = e.optBoolean("is_directory"),
                    ext = e.optString("extension").lowercase(),
                ),
            )
        }
        return out
    }

    private fun listDir(path: String): List<FileItem> = parseFiles(executeJson(apiRequest("/files", "path" to path)), path)

    private var groupCache: String? = null

    private fun animeGroup(): String {
        groupCache?.let { return it }
        val found = listDir("")
            .firstOrNull { it.dir && it.name.trim().equals("animes", ignoreCase = true) }
            ?.name?.trim() ?: ""
        groupCache = found
        return found
    }

    private fun cleanPath(path: String): String = path.trimStart('/').trimEnd('/')

    private fun browsePage(page: Int): AnimesPage {
        val group = animeGroup()
        if (group.isEmpty()) return AnimesPage(emptyList(), false)
        val buckets = listDir(group).filter { it.dir }.sortedBy { it.name }
        val bucket = buckets.getOrNull(page - 1) ?: return AnimesPage(emptyList(), false)
        val titles = listDir(bucket.path).filter { it.dir }.map { item ->
            SAnime.create().apply {
                url = item.path
                title = item.name
            }
        }
        return AnimesPage(titles, page < buckets.size)
    }

    // ============================== Popular / Latest ==============================

    override fun popularAnimeRequest(page: Int): Request {
        lastRequestedPage = page
        return apiRequest("/files", "path" to "")
    }

    override fun popularAnimeParse(response: Response): AnimesPage {
        if (!response.isSuccessful) throw httpError(response.code)
        // a paginação é por pasta (Letra A, B, ...): a página atravessa pastas
        return browsePage(lastRequestedPage)
    }

    override fun latestUpdatesRequest(page: Int) = popularAnimeRequest(page)

    override fun latestUpdatesParse(response: Response) = popularAnimeParse(response)

    // o número da página não vem na resposta; guarda o pedido corrente
    // (o fetch legado é sequencial: request -> parse na mesma chamada)
    @Volatile private var lastRequestedPage = 1

    // ============================== Search ==============================

    override fun searchAnimeRequest(page: Int, query: String, filters: eu.kanade.tachiyomi.animesource.model.AnimeFilterList): Request = apiRequest("/search", "q" to query)

    override fun searchAnimeParse(response: Response): AnimesPage {
        if (!response.isSuccessful) throw httpError(response.code)
        val json = JSONObject(response.body?.string() ?: "{}")
        val results = json.optJSONArray("results") ?: return AnimesPage(emptyList(), false)
        val out = mutableListOf<SAnime>()
        for (i in 0 until results.length()) {
            val e = results.optJSONObject(i) ?: continue
            val path = e.optString("path")
            if (path.isBlank()) continue
            val kind = e.optString("kind")
            if (kind.equals("manga", ignoreCase = true)) continue
            out.add(
                SAnime.create().apply {
                    url = cleanPath(path)
                    title = e.optString("name").ifBlank { cleanPath(path).substringAfterLast("/") }
                    description = kind.replaceFirstChar { it.uppercase() }
                },
            )
        }
        return AnimesPage(out, false)
    }

    // ============================== Details / Episodes ==============================

    override fun animeDetailsRequest(anime: SAnime) = apiRequest("/files", "path" to anime.url)

    override fun animeDetailsParse(response: Response): SAnime {
        if (!response.isSuccessful) throw httpError(response.code)
        val path = response.request.url.queryParameter("path") ?: ""
        val count = collect(path).sumOf { it.files.size }
        return SAnime.create().apply {
            url = path
            title = path.substringAfterLast("/").ifBlank { "Twice Stans" }
            description = if (count > 0) {
                if (count == 1) "1 arquivo no acervo." else "$count arquivos no acervo."
            } else {
                "Pasta sem vídeos no nível exibido."
            }
        }
    }

    override fun getAnimeUrl(anime: SAnime) = "$baseUrl/${anime.url}"

    override fun episodeListRequest(anime: SAnime) = apiRequest("/files", "path" to anime.url)

    override fun episodeListParse(response: Response): List<SEpisode> {
        if (!response.isSuccessful) throw httpError(response.code)
        val path = response.request.url.queryParameter("path") ?: ""
        return collect(path).flatMap { group ->
            group.files
                .sortedWith(compareBy({ episodeNumber(it.name) }, { it.name }))
                .map { file ->
                    val stem = file.name.substringBeforeLast(".")
                    SEpisode.create().apply {
                        url = file.path
                        name = if (group.label != null) "${group.label} - $stem" else stem
                        val n = episodeNumber(file.name)
                        episode_number = if (n >= 100000) -1f else n.toFloat()
                    }
                }
        }
    }

    override fun videoListRequest(episode: SEpisode) = apiRequest("/download", "path" to episode.url)

    override fun videoListParse(response: Response): List<Video> {
        if (!response.isSuccessful) throw httpError(response.code)
        val stream = response.request.url.toString()
        val quality = response.request.url.queryParameter("path")
            ?.substringAfterLast(".", "")?.uppercase()?.ifBlank { "Original" } ?: "Original"
        val builder = Headers.Builder().add("Accept", "*/*")
        val cookie = resolveCookie()
        if (cookie.isNotEmpty()) builder.add("Cookie", cookie)
        return listOf(Video(stream, quality, stream, builder.build()))
    }

    // ============================== Coleta (pastas -> grupos) ==============================

    private data class Group(val label: String?, val leaf: String, val parent: String, val files: List<FileItem>)

    private fun collect(rootPath: String): List<Group> {
        val groups = mutableListOf<Group>()
        var visited = 0

        fun rec(dirPath: String, segments: List<String>, depth: Int) {
            val items = listDir(dirPath)
            val files = items.filter { !it.dir && it.ext in VIDEO_EXT }
            if (files.isNotEmpty()) {
                groups.add(
                    Group(
                        label = if (segments.isEmpty()) null else segments.joinToString(" › "),
                        leaf = segments.lastOrNull() ?: "",
                        parent = segments.dropLast(1).joinToString("/"),
                        files = files,
                    ),
                )
            }
            if (depth >= 3) return

            var dirs = items.filter { it.dir }.sortedBy { it.name }
            // versões irmãs do mesmo conteúdo: fica só a de maior qualidade
            val byKey = mutableMapOf<String, FileItem>()
            val kept = mutableListOf<FileItem>()
            for (d in dirs) {
                val key = coreKey(d.name)
                val prev = byKey[key]
                if (prev == null) {
                    byKey[key] = d
                    kept.add(d)
                } else if (qualityScore(d.name) > qualityScore(prev.name)) {
                    kept[kept.indexOf(prev)] = d
                    byKey[key] = d
                }
            }
            dirs = kept
            for (d in dirs) {
                if (++visited > MAX_FOLDERS) return
                rec(d.path, segments + d.name, depth + 1)
            }
        }

        rec(rootPath, emptyList(), 0)
        dedupeOverlappingVersions(groups)
        return groups
    }

    private fun dedupeOverlappingVersions(groups: MutableList<Group>) {
        fun epSet(g: Group): Set<Int> = g.files.map { episodeNumber(it.name) }.filter { it < 100000 }.toSet()

        for (i in groups.size - 1 downTo 0) {
            val a = groups[i]
            val setA = epSet(a)
            if (setA.size < 2) continue
            val scoreA = qualityScore(a.label ?: "")
            val coreA = stripTrailingNumbers(coreKey(a.leaf))
            val keyA = coreKey(a.leaf)
            var drop = false
            for (j in groups.indices) {
                if (j == i) continue
                val b = groups[j]
                if (b.parent != a.parent) continue
                if (qualityScore(b.label ?: "") <= scoreA) continue
                val keyB = coreKey(b.leaf)
                val sameSeries = keyA.substringBefore(" ").isNotEmpty() &&
                    keyA.substringBefore(" ") == keyB.substringBefore(" ")
                if (!similarCores(coreA, stripTrailingNumbers(keyB)) && !sameSeries) continue
                val seasonWord = Regex("\\b(temporada|season|temp|part|cour|arc)\\b")
                if (seasonWord.containsMatchIn(keyA) && seasonWord.containsMatchIn(keyB) && keyA != keyB) continue
                val setB = epSet(b)
                if (setB.size < 2) continue
                val overlap = setA.intersect(setB).size
                if (overlap >= 0.8 * minOf(setA.size, setB.size)) {
                    drop = true
                    break
                }
            }
            if (drop) groups.removeAt(i)
        }
    }

    private fun tokenSet(core: String): Set<String> = core.split(" ").filter { it.isNotEmpty() && !it.all(Char::isDigit) }.toSet()

    private fun similarCores(ca: String, cb: String): Boolean {
        val a = tokenSet(ca)
        val b = tokenSet(cb)
        if (a.isEmpty() || b.isEmpty()) return ca == cb
        val inter = a.intersect(b).size
        val union = (a + b).size
        val subset = inter == minOf(a.size, b.size)
        return subset || inter.toDouble() / union >= 0.34
    }

    private fun stripTrailingNumbers(core: String): String {
        val parts = core.split(" ").filter { it.isNotEmpty() }.toMutableList()
        while (parts.isNotEmpty() && parts.last().all(Char::isDigit)) parts.removeAt(parts.size - 1)
        return parts.joinToString(" ")
    }

    private fun qualityScore(name: String): Int {
        val n = name.lowercase()
        var score = 0
        score += when {
            n.contains("2160p") || n.contains("4k") -> 40
            n.contains("1080p") -> 30
            n.contains("720p") -> 20
            n.contains("576p") -> 10
            n.contains("480p") -> 5
            n.contains("360p") -> 2
            else -> 0
        }
        if (Regex("\\b(bdrip|bdr|bluray|blu-ray|bd)\\b").containsMatchIn(n)) score += 6
        if (n.contains("web-dl") || n.contains("webdl")) {
            score += 4
        } else if (n.contains("webrip") || n.contains("web-rip")) {
            score += 3
        } else if (n.contains("hdtv")) {
            score += 1
        }
        if (n.contains("dual")) score += 2
        if (n.contains("dtv")) score -= 6
        if (Regex("\\bcam\\b").containsMatchIn(n)) score -= 10
        return score
    }

    private fun coreKey(name: String): String {
        var s = name.lowercase()
        s = Regex("[\\[(]([^\\])]*)[\\])]").replace(s) { m ->
            val t = m.groupValues[1].trim()
            when {
                t.isEmpty() -> " "
                QUALITY_TOKEN.containsMatchIn(t) -> " "
                !t.contains(' ') -> " "
                else -> " $t "
            }
        }
        s = s.replace(
            Regex("\\b(2160p|1080p|720p|576p|480p|360p|4k|uhd|fhd|hd|sd|bdrip|bdr|bluray|blu ray|webrip|web dl|webdl|web|hdtv|dtv|dvdrip|dvd|dual|dub|dublado|legendado|leg|sub|remux|x264|x265|h264|h265|hevc|av1|10bit|hdr|aac|ac3|flac|opus)\\b"),
            " ",
        )
        return s.replace(Regex("[^a-z0-9]+"), " ").trim().replace(Regex("\\s+"), " ")
    }

    private fun episodeNumber(name: String): Int {
        var text = name.replace(Regex("\\.[^.]+$"), "")
        var changed = true
        while (changed) {
            changed = false
            val m = Regex("[\\[(]([^\\])]*)[\\])]\\s*$").find(text) ?: break
            val inner = m.groupValues[1].trim()
            if (!Regex("^\\d{1,4}$").matches(inner)) {
                text = text.substring(0, m.range.first).replace(Regex("[\\s.]+$"), "")
                changed = true
            }
        }
        text = text.replace(Regex("[\\[(][^\\])]*\\d{3,4}[pi][^\\])]*[\\])]", RegexOption.IGNORE_CASE), " ")
        text = text.replace(Regex("\\b\\d{3,4}[pi]\\b", RegexOption.IGNORE_CASE), " ")
        text = text.replace(Regex("(\\d)v\\d+\\b", RegexOption.IGNORE_CASE), "$1")
        Regex("[Ss]\\d{1,2}[Ee](\\d{1,4})(?![0-9A-Za-z])").find(text)?.let {
            return it.groupValues[1].toInt()
        }
        Regex("(?:^|[^A-Za-z0-9])[Ee](\\d{1,4})(?![0-9A-Za-z])").find(text)?.let {
            return it.groupValues[1].toInt()
        }
        Regex("\\b(?:ep|epi|episodio|episódio)\\s*[-.:]?\\s*(\\d{1,4})", RegexOption.IGNORE_CASE).find(text)?.let {
            return it.groupValues[1].toInt()
        }
        val matches = Regex("\\d+").findAll(text).map { it.value.toInt() }.toList()
        if (matches.isEmpty()) return Int.MAX_VALUE
        for (i in matches.size - 1 downTo 0) {
            if (matches[i] < 100000) return matches[i]
        }
        return Int.MAX_VALUE
    }

    // ============================== Settings ==============================

    override fun setupPreferenceScreen(screen: PreferenceScreen) {
        EditTextPreference(screen.context).apply {
            key = PREF_COOKIE
            title = "Cookie da sessão"
            summary = "Cole sb-auth-auth-token.0=...; sb-auth-auth-token.1=... de twicestans.moe " +
                "(F12 > Application > Cookies). No Dartotsu dá pra entrar pelo ícone de globo da fonte."
            setDefaultValue("")
            dialogTitle = "Cookie do Twice Stans"
            dialogMessage = "Cole o Cookie de twicestans.moe (sb-auth-auth-token.0=...; " +
                "sb-auth-auth-token.1=...). Só o valor base64 também funciona."
        }.also(screen::addPreference)
    }

    companion object {
        private const val AUTH_BASE = "https://auth.twicestans.moe"
        private const val API_BASE = "https://nuvem.twicestans.moe/api"

        // chave anônima pública distribuída pelo cliente do site (não é segredo)
        private const val ANON_KEY =
            "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoiYW5vbiIsImlzcyI6InN1cGFiYXNlIiwiaWF0IjoxNzkxNzMwNDI5LCJleHAiOjE5NDk0MTA0Mjl9.vVKdnGvA4q4lZyZlLzQeO7qjc3J8kUlfnEke495fgjU"
        private const val CHUNK = 3000
        private const val MAX_FOLDERS = 48
        private const val PREF_COOKIE = "cookie"
        private const val PREF_LIVE = "cookie_live"
        private const val MSG_COOKIE =
            "Twice Stans: sessão ausente ou expirada. Cole o Cookie nas configurações da fonte " +
                "(engrenagem > Cookie da sessão)."

        private val VIDEO_EXT = setOf(".mp4", ".mkv", ".avi", ".webm", ".mov", ".m4v", ".ts", ".flv", ".wmv")

        private val QUALITY_TOKEN = Regex(
            "\\b(2160p|1080p|720p|576p|480p|360p|4k|uhd|fhd|hd|sd|bdrip|bdr|bluray|webrip|webdl|hdtv|dtv|dvdrip|dual|dublado|legendado|remux|x264|x265|h264|h265|hevc|av1|10bit|hdr|aac|ac3|eac3|flac|opus|xvid|upscale)\\b",
        )

        private val pacingLock = Any()
        private var lastApiAt = 0L
        private val sessionLock = Any()
    }
}
