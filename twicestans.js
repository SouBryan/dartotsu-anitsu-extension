// Twice Stans — fonte de anime (Mangayomi JS) para Dartotsu.
//
// A "nuvem" do Twice Stans (nuvem.twicestans.moe/api) é um navegador de arquivos
// autenticado por Cookie de sessão do Supabase, não um catálogo: as quatro
// rotas são /files, /search, /download e /preview. Este arquivo mapeia essa
// árvore de pastas/arquivos para o modelo de uma fonte de anime.

const AUTH_BASE = "https://auth.twicestans.moe";
const API_BASE = "https://nuvem.twicestans.moe/api";
// chave anônima pública distribuída pelo cliente do site (não é segredo)
const ANON_KEY =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoiYW5vbiIsImlzcyI6InN1cGFiYXNlIiwiaWF0IjoxNzkxNzMwNDI5LCJleHAiOjE5NDk0MTA0Mjl9.vVKdnGvA4q4lZyZlLzQeO7qjc3J8kUlfnEke495fgjU";
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
// O SDK do Supabase fatia o Cookie em ~3180 chars; 3000 é o que o AniGUI usa.
const CHUNK = 3000;
// A API não distingue "temporada" de "pasta": abaixo de um título descemos
// pastas até este total visitado (ver getDetail).
const MAX_FOLDERS = 48;

const VIDEO_EXT = [
  ".mp4",
  ".mkv",
  ".avi",
  ".webm",
  ".mov",
  ".m4v",
  ".ts",
  ".flv",
  ".wmv",
];

const MSG_COOKIE =
  "Twice Stans: sessão ausente ou expirada. Na home de Extensões, toque no ícone da fonte e " +
  "no globo no topo da tela dela para entrar com o Discord no WebView — ou cole o Cookie em " +
  "Configurações › Extensões › Twice Stans › Cookie.";

// ---------------------------------------------------------------------------
// base64url — o QuickJS do app não tem btoa/atob, e a sessão do Supabase é
// base64url(JSON) em UTF-8.
// ---------------------------------------------------------------------------

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

function utf8Bytes(text) {
  const out = [];
  for (let i = 0; i < text.length; i++) {
    let c = text.charCodeAt(i);
    if (c < 0x80) {
      out.push(c);
    } else if (c < 0x800) {
      out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    } else if (c >= 0xd800 && c <= 0xdbff && i + 1 < text.length) {
      const low = text.charCodeAt(++i);
      const cp = 0x10000 + ((c - 0xd800) << 10) + (low - 0xdc00);
      out.push(
        0xf0 | (cp >> 18),
        0x80 | ((cp >> 12) & 63),
        0x80 | ((cp >> 6) & 63),
        0x80 | (cp & 63),
      );
    } else {
      out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    }
  }
  return out;
}

function utf8String(bytes) {
  let text = "";
  let i = 0;
  while (i < bytes.length) {
    const c = bytes[i++];
    if (c < 0x80) {
      text += String.fromCharCode(c);
    } else if (c >= 0xc0 && c < 0xe0) {
      text += String.fromCharCode(((c & 31) << 6) | (bytes[i++] & 63));
    } else if (c >= 0xe0 && c < 0xf0) {
      text += String.fromCharCode(
        ((c & 15) << 12) | ((bytes[i++] & 63) << 6) | (bytes[i++] & 63),
      );
    } else {
      const cp =
        ((c & 7) << 18) |
        ((bytes[i++] & 63) << 12) |
        ((bytes[i++] & 63) << 6) |
        (bytes[i++] & 63);
      const v = cp - 0x10000;
      text += String.fromCharCode(0xd800 + (v >> 10), 0xdc00 + (v & 1023));
    }
  }
  return text;
}

function b64urlEncode(text) {
  const bytes = utf8Bytes(text);
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const b1 = bytes[i + 1];
    const b2 = bytes[i + 2];
    out += B64[b0 >> 2];
    out += B64[((b0 & 3) << 4) | ((b1 === undefined ? 0 : b1) >> 4)];
    if (b1 === undefined) break;
    out += B64[((b1 & 15) << 2) | ((b2 === undefined ? 0 : b2) >> 6)];
    if (b2 === undefined) break;
    out += B64[b2 & 63];
  }
  return out;
}

function b64urlDecode(text) {
  const table = {};
  for (let i = 0; i < B64.length; i++) table[B64[i]] = i;
  const clean = String(text).replace(/[=\s]+$/, "");
  const out = [];
  let buf = 0;
  let bits = 0;
  for (let i = 0; i < clean.length; i++) {
    const value = table[clean[i]];
    if (value === undefined) continue;
    buf = (buf << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((buf >> bits) & 0xff);
      buf &= (1 << bits) - 1;
    }
  }
  return utf8String(out);
}

// ---------------------------------------------------------------------------
// Cookie da nuvem = "base64-" + base64url(JSON da sessão), fatiado em
// sb-auth-auth-token.N
// ---------------------------------------------------------------------------

function cookieHeader(raw) {
  const text = String(raw == null ? "" : raw)
    .trim()
    .replace(/^cookie:\s*/i, "")
    .trim();
  if (!text) return "";
  if (/^sb-auth-auth-token\.\d+=/.test(text)) return text;
  if (text.indexOf("base64-") === 0) return chunked(text);
  return text;
}

function chunked(payload) {
  const parts = [];
  for (let i = 0; i < payload.length; i += CHUNK) {
    parts.push("sb-auth-auth-token." + i / CHUNK + "=" + payload.slice(i, i + CHUNK));
  }
  return parts.join("; ");
}

function sessionOf(header) {
  const pieces = String(header).split(";");
  const found = [];
  for (let i = 0; i < pieces.length; i++) {
    const piece = pieces[i].trim();
    const eq = piece.indexOf("=");
    if (eq < 0) continue;
    const name = piece.slice(0, eq);
    const match = /^sb-auth-auth-token\.(\d+)$/.exec(name);
    if (!match) continue;
    found.push([parseInt(match[1], 10), piece.slice(eq + 1)]);
  }
  if (!found.length) return null;
  found.sort(function (a, b) {
    return a[0] - b[0];
  });
  let joined = "";
  for (let i = 0; i < found.length; i++) joined += found[i][1];
  if (joined.indexOf("base64-") !== 0) return null;
  try {
    return JSON.parse(b64urlDecode(joined.slice(7)));
  } catch (e) {
    return null;
  }
}

function cookieFromSession(session) {
  return chunked("base64-" + b64urlEncode(JSON.stringify(session)));
}

function nowSeconds() {
  return Math.floor(Date.now() / 1000);
}

function needsRefresh(session) {
  const expires = parseInt(session && session.expires_at, 10);
  if (!expires) return true;
  return expires <= nowSeconds() + 120;
}

async function refreshSession(session) {
  const res = await new Client().post(
    AUTH_BASE + "/auth/v1/token?grant_type=refresh_token",
    {
      apikey: ANON_KEY,
      Authorization: "Bearer " + ANON_KEY,
      "Content-Type": "application/json",
    },
    { refresh_token: session.refresh_token },
  );
  let body = null;
  try {
    body = JSON.parse(res.body);
  } catch (e) {
    body = null;
  }
  if (!body || !body.access_token || !body.refresh_token) {
    throw new Error(
      "Twice Stans: não foi possível renovar a sessão (" +
        (body && (body.error_description || body.msg || body.error)) +
        "). Atualize o Cookie nas preferências da fonte.",
    );
  }
  // o refresh pode não devolver user/provedor; preserva o que a sessão antiga tinha
  const keep = ["user", "provider_token", "provider_refresh_token", "token_type"];
  for (let i = 0; i < keep.length; i++) {
    const key = keep[i];
    if (body[key] === undefined || body[key] === null) {
      if (session[key] !== undefined) body[key] = session[key];
    }
  }
  if (!body.expires_at) {
    body.expires_at = nowSeconds() + (parseInt(body.expires_in, 10) || 3600);
  }
  return body;
}

// ---------------------------------------------------------------------------
// preferências
// ---------------------------------------------------------------------------

function readPref(key, fallback) {
  // O valor salvo pelo usuário é encontrado direto no store do app. Se a chave
  // nunca foi salva, o bridge cai no padrão declarado por getSourcePreferences()
  // (que é síncrono e barato), então isto continua seguro antes da configuração.
  try {
    const value = new SharedPreferences().get(key);
    if (value === null || value === undefined || value === "") return fallback;
    return value;
  } catch (e) {
    return fallback;
  }
}

function readString(key) {
  try {
    return new SharedPreferences().getString(key, "") || "";
  } catch (e) {
    return "";
  }
}

function writeString(key, value) {
  try {
    new SharedPreferences().setString(key, value);
  } catch (e) {
    // sem persistência o Cookie renovado vale só até o fim da chamada
  }
}

// Login 100% no celular: o Dartotsu abre o site da fonte no WebView do app
// (ícone de globo na tela da fonte) e sincroniza os cookies pro jar — o
// bridge mescla esses cookies nas requisições. Aqui a gente só lê o Cookie
// desse WebView (Offscreen via evaluateJavascriptViaWebview) e guarda como
// cookie_live, pra renovação pelo refresh_token funcionar como no AniGUI.
let _harvestAt = 0;

async function harvestCookieFromWebView() {
  const now = Date.now();
  if (now - _harvestAt < 10 * 60 * 1000) return "";
  _harvestAt = now;
  if (typeof evaluateJavascriptViaWebview !== "function") return "";
  try {
    const raw = await evaluateJavascriptViaWebview(
      "https://nuvem.twicestans.moe",
      {},
      ["flutter_inappwebview.callHandler('setResponse', document.cookie)"],
    );
    if (!raw) return "";
    const parts = String(raw)
      .split(";")
      .map(function (s) { return s.trim(); })
      .filter(function (s) { return /^sb-auth-auth-token\.\d+=/.test(s); });
    if (!parts.length) return "";
    const header = parts.join("; ");
    const session = sessionOf(header);
    if (!session || !session.refresh_token) return "";
    writeString("cookie_live", header);
    return header;
  } catch (e) {
    return "";
  }
}

// Devolve o Cookie a usar, renovando a sessão quando ela está para expirar.
// Sem nada salvo, tenta colher do WebView do app (login pelo globo); se
// também não houver sessão lá, o pedido segue sem Cookie e o servidor
// responde 401, que vira a mensagem de erro.
async function sessionCookie() {
  const candidates = [];
  const live = readString("cookie_live");
  if (live) candidates.push(live);
  const seeded = readPref("cookie", "");
  if (seeded) candidates.push(seeded);

  let fallback = "";
  for (let i = 0; i < candidates.length; i++) {
    const header = cookieHeader(candidates[i]);
    if (!header) continue;
    if (!fallback) fallback = header;
    const session = sessionOf(header);
    if (!session || !needsRefresh(session) || !session.refresh_token) return header;
    try {
      const fresh = await refreshSession(session);
      const rebuilt = cookieFromSession(fresh);
      writeString("cookie_live", rebuilt);
      return rebuilt;
    } catch (e) {
      // tenta o próximo candidato; se nenhum renovar, usa o Cookie como está
    }
  }
  if (!fallback) return await harvestCookieFromWebView();
  return fallback;
}

// ---------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------

function cleanPath(path) {
  return String(path == null ? "" : path)
    .replace(/^\/+/, "")
    .replace(/\/+$/, "");
}

function errorFor(status) {
  if (status === 401) return new Error(MSG_COOKIE);
  if (status === 403) return new Error("Twice Stans: acesso negado a esse caminho.");
  if (status === 404) return new Error("Twice Stans: pasta ou arquivo não encontrado.");
  if (status === 422) return new Error("Twice Stans: consulta inválida.");
  if (status === 429)
    return new Error("Twice Stans: servidor limitou as requisições (429). Aguarde um momento e tente de novo.");
  return new Error("Twice Stans: HTTP " + status);
}

function sleepMs(ms) {
  return new Promise(function (resolve) {
    if (typeof setTimeout === "function") setTimeout(resolve, ms);
    else resolve();
  });
}

function retryDelayMs(res, attempt) {
  const headers = (res && res.headers) || {};
  const raw = headers["retry-after"] || headers["Retry-After"];
  const seconds = parseInt(raw, 10);
  if (seconds > 0) return Math.min(seconds * 1000, 20000);
  return Math.min(1500 * Math.pow(2, attempt), 12000);
}

let _lastApiAt = 0;

async function apiGet(path, params) {
  let url = API_BASE + path;
  if (params && params.length) {
    const pairs = [];
    for (let i = 0; i < params.length; i++) {
      pairs.push(
        encodeURIComponent(params[i][0]) + "=" + encodeURIComponent(params[i][1]),
      );
    }
    url += "?" + pairs.join("&");
  }

  const headers = { Accept: "application/json", "Cache-Control": "no-store" };
  const cookie = await sessionCookie();
  if (cookie) headers.Cookie = cookie;

  // a nuvem limita rajadas de /files (429): espaçar pedidos e repetir com
  // backoff em vez de falhar na hora
  if (_lastApiAt) {
    const wait = 200 - (Date.now() - _lastApiAt);
    if (wait > 0) await sleepMs(wait);
  }
  _lastApiAt = Date.now();

  let res = null;
  for (let attempt = 0; ; attempt++) {
    res = await new Client().get(url, headers);
    if (res.statusCode === 429 && attempt < 4) {
      await sleepMs(retryDelayMs(res, attempt));
      continue;
    }
    break;
  }
  const status = res.statusCode;
  if (status < 200 || status >= 300) throw errorFor(status);
  try {
    return JSON.parse(res.body);
  } catch (e) {
    throw new Error("Twice Stans: resposta inesperada do servidor.");
  }
}

function isVideo(item) {
  return VIDEO_EXT.indexOf(item.extension) >= 0;
}

function joinPath(parent, name) {
  return parent ? parent + "/" + name : name;
}

async function listDir(path) {
  const data = await apiGet("/files", [["path", path]]);
  const parent = typeof data.path === "string" ? data.path : path;
  const files = data.files || [];
  const items = [];
  for (let i = 0; i < files.length; i++) {
    const entry = files[i];
    if (!entry || !entry.name) continue;
    items.push({
      name: entry.name,
      path: joinPath(parent, entry.name),
      dir: entry.is_directory === true,
      extension: String(entry.extension || "").toLowerCase(),
      size: entry.size,
      modified: entry.modified || null,
    });
  }
  return items;
}

function byName(a, b) {
  return a.name > b.name ? 1 : a.name < b.name ? -1 : 0;
}

// Número do episódio: o último número do nome, ignorando resolução, versão
// e hash final ("Episódio 07 [1080p]" -> 7, "Show - 01 [720p][46609497]" -> 1,
// "[grupo]show_01_(640x480).[3F17BE44]" -> 1).
function episodeNumber(name) {
  let text = String(name).replace(/\.[^.]+$/, "");
  // tira grupos no fim ([hash], [1080p], (640x480)), mas mantém "[001]" puro
  let changed = true;
  while (changed) {
    changed = false;
    const m = text.match(/[\[(]([^\])]*)[\])]\s*$/);
    if (!m) break;
    const inner = m[1].trim();
    if (!/^\d{1,4}$/.test(inner)) {
      text = text.slice(0, m.index).replace(/[\s.]+$/, "");
      changed = true;
    }
  }
  text = text.replace(/[\[(][^\])]*\d{3,4}[pi][^\])]*[\])]/gi, " ");
  text = text.replace(/\b\d{3,4}[pi]\b/gi, " ");
  text = text.replace(/(\d)v\d+\b/gi, "$1");
  // marcador explícito ganha do último número: "Naruto.E001....x264" -> 1,
  // "Show S02E05" -> 5, "Ep 12" -> 12 (o resto da tag é codec/resolução)
  let marker = text.match(/[Ss]\d{1,2}[Ee](\d{1,4})(?![0-9A-Za-z])/);
  if (marker) return parseInt(marker[1], 10);
  marker = text.match(/(?:^|[^A-Za-z0-9])[Ee](\d{1,4})(?![0-9A-Za-z])/);
  if (marker) return parseInt(marker[1], 10);
  marker = text.match(/\b(?:ep|epi|episodio|episódio)\s*[-.:]?\s*(\d{1,4})/i);
  if (marker) return parseInt(marker[1], 10);
  const matches = text.match(/\d+/g);
  if (!matches || !matches.length) return Number.MAX_SAFE_INTEGER;
  for (let i = matches.length - 1; i >= 0; i--) {
    const n = parseInt(matches[i], 10);
    if (n < 100000) return n;
  }
  return Number.MAX_SAFE_INTEGER;
}

// A raiz do acervo muda pouco; guardar os nomes evita 2 requisições por página.
let _groupCache = null;

async function animeGroup() {
  if (_groupCache !== null) return _groupCache;
  const data = await apiGet("/files", [["path", ""]]);
  const files = data.files || [];
  for (let i = 0; i < files.length; i++) {
    const entry = files[i];
    if (entry && entry.is_directory && /^animes?$/i.test(String(entry.name).trim())) {
      _groupCache = String(entry.name).trim();
      return _groupCache;
    }
  }
  _groupCache = "";
  return "";
}

async function browsePage(page) {
  const current = Math.max(1, parseInt(page, 10) || 1);
  const group = await animeGroup();
  if (!group) return { list: [], hasNextPage: false };

  const buckets = (await listDir(group)).filter(function (item) {
    return item.dir;
  });
  buckets.sort(byName);

  const index = current - 1;
  if (index >= buckets.length) return { list: [], hasNextPage: false };

  const series = (await listDir(buckets[index].path)).filter(function (item) {
    return item.dir;
  });

  return {
    list: series.map(function (item) {
      return { name: item.name, link: item.path, imageUrl: "", description: "" };
    }),
    hasNextPage: index + 1 < buckets.length,
  };
}

// ---------------------------------------------------------------------------

function qualityScore(name) {
  const n = String(name).toLowerCase();
  let score = 0;
  if (n.indexOf("2160p") >= 0 || n.indexOf("4k") >= 0) score += 40;
  else if (n.indexOf("1080p") >= 0) score += 30;
  else if (n.indexOf("720p") >= 0) score += 20;
  else if (n.indexOf("576p") >= 0) score += 10;
  else if (n.indexOf("480p") >= 0) score += 5;
  else if (n.indexOf("360p") >= 0) score += 2;
  if (/\b(bdrip|bdr|bluray|blu-ray|\bbd\b)\b/.test(n)) score += 6;
  if (n.indexOf("web-dl") >= 0 || n.indexOf("webdl") >= 0) score += 4;
  else if (n.indexOf("webrip") >= 0 || n.indexOf("web-rip") >= 0) score += 3;
  else if (n.indexOf("hdtv") >= 0) score += 1;
  if (n.indexOf("dual") >= 0) score += 2;
  if (n.indexOf("dtv") >= 0) score -= 6;
  if (/\bcam\b/.test(n)) score -= 10;
  return score;
}

// Núcleo do nome sem qualidade/fonte/grupo: "Show 001-220 [BD 1080p] [DUAL]"
// e "Show 001-220 [DTV 480p]" viram o mesmo "show 001 220" — são versões.
// Colchete com palavra de conteúdo ([Especiais & OVAs], [FILMES]) fica;
// colchete de tag ([BD 1080p], [Fansub], [1999]) sai.
const QUALITY_TOKEN =
  /\b(2160p|1080p|720p|576p|480p|360p|4k|uhd|fhd|hd|sd|bdrip|bdr|bluray|webrip|webdl|hdtv|dtv|dvdrip|dual|dublado|legendado|remux|x264|x265|h264|h265|hevc|av1|10bit|hdr|aac|ac3|eac3|flac|opus|xvid|upscale)\b/;

function coreKey(name) {
  let s = String(name).toLowerCase();
  s = s.replace(/[\[(]([^\])]*)[\])]/g, function (m, inner) {
    const t = inner.trim();
    if (!t) return " ";
    if (QUALITY_TOKEN.test(t)) return " ";
    if (!/\s/.test(t)) return " ";
    return " " + t + " ";
  });
  s = s.replace(
    /\b(2160p|1080p|720p|576p|480p|360p|4k|uhd|fhd|hd|sd|bdrip|bdr|bluray|blu ray|webrip|web dl|webdl|web|hdtv|dtv|dvdrip|dvd|dual|dub|dublado|legendado|leg|sub|remux|x264|x265|h264|h265|hevc|av1|10bit|hdr|aac|ac3|flac|opus)\b/g,
    " ",
  );
  s = s.replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+/g, " ");
  return s;
}

function stripTrailingNumbers(core) {
  const parts = core.split(" ").filter(Boolean);
  while (parts.length && /^\d+$/.test(parts[parts.length - 1])) parts.pop();
  return parts.join(" ");
}

class DefaultExtension extends MProvider {
  // Chamado na instalação: precisa ser barato e nunca falhar. O Cookie dos
  // vídeos vai por getVideoList, onde dá para renovar a sessão.
  getHeaders(url) {
    return {};
  }

  getSourcePreferences() {
    return [
      {
        key: "cookie",
        editTextPreference: {
          title: "Cookie da sessão",
          summary:
            "Opcional se você entrar pelo globo da tela da fonte (home de Extensões > ícone Twice Stans). " +
            "Manual: no site, logado, F12 › Application › Cookies › twicestans.moe e copie sb-auth-auth-token.0 (e .1) como nome=valor; nome=valor",
          value: "",
          dialogMessage:
            "Cole o Cookie de twicestans.moe (sb-auth-auth-token.0=...; sb-auth-auth-token.1=...). " +
            "Só o valor base64 também funciona.",
          dialogTitle: "Cookie do Twice Stans",
        },
      },
    ];
  }

  async getPopular(page) {
    return await browsePage(page);
  }

  async getLatestUpdates(page) {
    // O acervo não expõe data de publicação por pasta: a navegação é a mesma.
    return await browsePage(page);
  }

  async search(query, page, filters) {
    const text = String(query == null ? "" : query).trim();
    if (!text) return { list: [], hasNextPage: false };

    const data = await apiGet("/search", [["q", text]]);
    const results = data.results || [];
    const list = [];
    for (let i = 0; i < results.length; i++) {
      const entry = results[i];
      if (!entry || !entry.path) continue;
      const kind = String(entry.kind || "");
      // a mesma busca devolve mangá, que não é conteúdo desta fonte
      if (kind.toLowerCase() === "manga") continue;
      list.push({
        name: entry.name || cleanPath(entry.path),
        link: cleanPath(entry.path),
        imageUrl: "",
        description: kind ? kind.charAt(0).toUpperCase() + kind.slice(1) : "",
      });
    }
    // /search não tem paginação: o servidor devolve uma lista única
    return { list: list, hasNextPage: false };
  }

  async getDetail(url) {
    const path = cleanPath(url);

    // shortcut: desce no máximo 3 níveis de pasta, visitando até MAX_FOLDERS
    // pastas (Título/[Anime]/[TV]/[BD 1080p]/Episódios). O mangayomi só tem
    // lista plana de capítulos, então não dá pra navegar pasta a pasta.
    const groups = [];
    let visited = 0;

    async function collect(dirPath, segments, depth) {
      const items = await listDir(dirPath);
      const files = items.filter(function (item) {
        return !item.dir && isVideo(item);
      });
      if (files.length) {
        groups.push({
          label: segments.length ? segments.join(" › ") : null,
          leaf: segments.length ? segments[segments.length - 1] : "",
          parent: segments.slice(0, -1).join("/"),
          files: files,
        });
      }
      if (depth >= 3) return;

      let dirs = items
        .filter(function (item) {
          return item.dir;
        })
        .sort(byName);

      // versões irmãs do mesmo conteúdo: fica só a de maior qualidade
      const byKey = {};
      const kept = [];
      for (let i = 0; i < dirs.length; i++) {
        const dir = dirs[i];
        const key = coreKey(dir.name);
        if (!byKey[key]) {
          byKey[key] = dir;
          kept.push(dir);
        } else if (qualityScore(dir.name) > qualityScore(byKey[key].name)) {
          kept[kept.indexOf(byKey[key])] = dir;
          byKey[key] = dir;
        }
      }
      dirs = kept;

      for (let i = 0; i < dirs.length; i++) {
        if (++visited > MAX_FOLDERS) return;
        await collect(dirs[i].path, segments.concat(dirs[i].name), depth + 1);
      }
    }

    await collect(path, [], 0);

    // Versões irmãs do mesmo conteúdo que escaparam do dedupe por nome
    // ("Tokyo Ghoul √A [BD 1080p]" x "Tokyo Ghoul vA [HDTV 720p]"): mesmo
    // pai, nomes parecidos e os mesmos episódios -> fica a melhor qualidade.
    // Temporadas com números diferentes nunca são cortadas entre si.
    function tokenSet(core) {
      const set = {};
      for (const t of core.split(" ")) if (t && !/^\d+$/.test(t)) set[t] = true;
      return set;
    }
    function similarCores(ca, cb) {
      const a = tokenSet(ca);
      const b = tokenSet(cb);
      const ka = Object.keys(a);
      const kb = Object.keys(b);
      if (!ka.length || !kb.length) return ca === cb;
      let inter = 0;
      for (const t of ka) if (b[t]) inter++;
      const union = ka.length + kb.length - inter;
      const subset = inter === Math.min(ka.length, kb.length);
      return subset || inter / union >= 0.34;
    }
    for (let i = groups.length - 1; i >= 0; i--) {
      const a = groups[i];
      const scoreA = qualityScore(a.label || "");
      const setA = {};
      let countA = 0;
      for (const f of a.files) {
        const n = episodeNumber(f.name);
        if (n < 100000 && !setA[n]) { setA[n] = true; countA++; }
      }
      if (countA < 2) continue;
      const coreA = stripTrailingNumbers(coreKey(a.leaf || ""));
      for (let j = 0; j < groups.length; j++) {
        if (j === i) continue;
        const b = groups[j];
        if (b.parent !== a.parent) continue;
        if (qualityScore(b.label || "") <= scoreA) continue;
        const keyA = coreKey(a.leaf || "");
        const keyB = coreKey(b.leaf || "");
        const sameSeries = keyA.split(" ")[0] && keyA.split(" ")[0] === keyB.split(" ")[0];
        if (!similarCores(coreA, stripTrailingNumbers(keyB)) && !sameSeries) continue;
        const seasonWord = /\b(temporada|season|temp|part|cour|arc)\b/;
        if (seasonWord.test(keyA) && seasonWord.test(keyB) && keyA !== keyB) continue;
        let overlap = 0;
        let countB = 0;
        const seenB = {};
        for (const f of b.files) {
          const n = episodeNumber(f.name);
          if (n < 100000 && !seenB[n]) {
            seenB[n] = true;
            countB++;
            if (setA[n]) overlap++;
          }
        }
        if (countB >= 2 && overlap >= 0.8 * Math.min(countA, countB)) {
          groups.splice(i, 1);
          break;
        }
      }
    }

    const chapters = [];
    for (let g = 0; g < groups.length; g++) {
      const label = groups[g].label;
      const files = groups[g].files.slice();
      files.sort(function (a, b) {
        const diff = episodeNumber(a.name) - episodeNumber(b.name);
        return diff !== 0 ? diff : byName(a, b);
      });
      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        const stem = file.name.replace(/\.[^.]+$/, "");
        chapters.push({
          name: label ? label + " - " + stem : stem,
          url: file.path,
          dateUpload: file.modified,
          scanlator: null,
        });
      }
    }

    const title = path ? path.split("/").pop() : "Twice Stans";
    const description = chapters.length
      ? chapters.length +
        (chapters.length === 1 ? " arquivo no acervo." : " arquivos no acervo.")
      : "Pasta sem vídeos no nível exibido.";

    return {
      name: title,
      link: path,
      imageUrl: "",
      description: description,
      genre: [],
      chapters: chapters,
    };
  }

  async getVideoList(url) {
    const path = cleanPath(url);
    if (!path) throw new Error("Twice Stans: episódio sem caminho.");

    const headers = { "User-Agent": UA, Accept: "*/*" };
    const cookie = await sessionCookie();
    if (cookie) headers.Cookie = cookie;

    const stream = API_BASE + "/download?path=" + encodeURIComponent(path);
    const ext = /\.([a-z0-9]+)$/i.exec(path);
    return [
      {
        url: stream,
        quality: ext ? ext[1].toUpperCase() : "Original",
        originalUrl: stream,
        headers: headers,
      },
    ];
  }
}
