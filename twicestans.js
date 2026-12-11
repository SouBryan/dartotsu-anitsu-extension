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
// no máximo este tanto de pastas no total (ver getDetail).
const MAX_SUBFOLDERS = 24;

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
  "Twice Stans: sessão ausente ou expirada. Copie o Cookie de twicestans.moe e cole em " +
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

// Devolve o Cookie a usar, renovando a sessão quando ela está para expirar.
// "" quando o usuário ainda não configurou nada — nesse caso o pedido segue
// sem Cookie e o próprio servidor responde 401, que vira a mensagem de erro.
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
  return new Error("Twice Stans: HTTP " + status);
}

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

  const res = await new Client().get(url, headers);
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

// Número do episódio: o último número do nome, ignorando resolução e versão
// ("Episódio 07 [1080p]" -> 7, "[Grupo] Show - 05v2" -> 5).
function episodeNumber(name) {
  let text = String(name).replace(/\.[^.]+$/, "");
  text = text.replace(/[\[(][^\])]*\d{3,4}[pi][^\])]*[\])]/gi, " ");
  text = text.replace(/\b\d{3,4}[pi]\b/gi, " ");
  text = text.replace(/(\d)v\d+\b/gi, "$1");
  const matches = text.match(/\d+/g);
  if (!matches || !matches.length) return Number.MAX_SAFE_INTEGER;
  return parseInt(matches[matches.length - 1], 10);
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
  if (/\b(bd|bluray|blu-ray|bdrip|bdr)\b/.test(n)) score += 6;
  if (n.indexOf("dual") >= 0) score += 2;
  if (n.indexOf("dtv") >= 0) score -= 6;
  return score;
}

// Pastas irmãs com o mesmo texto antes do primeiro "[" são versões do mesmo
// conteúdo ("Show 001-220 [DTV 480p]" x "Show 001-220 [BD 1080p]").
function versionKey(name) {
  const i = String(name).indexOf("[");
  if (i <= 0) return null;
  return String(name).slice(0, i).trim().toLowerCase();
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
            "No site, logado: F12 › Application › Cookies › twicestans.moe e copie " +
            "sb-auth-auth-token.0 (e .1, se existir) como  nome=valor; nome=valor",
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

    // shortcut: desce no máximo 2 níveis de pasta (Título/Temporada/Parte/
    // Episódios, como "Naruto/1. Naruto [TV]/Naruto 001-220 [BD 1080p]/...").
    // Mais fundo não é modelável: o mangayomi só tem lista plana de capítulos.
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
          files: files,
        });
        return;
      }
      if (depth >= 2) return;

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
        const key = versionKey(dir.name);
        if (!key) {
          kept.push(dir);
        } else if (!byKey[key]) {
          byKey[key] = dir;
          kept.push(dir);
        } else if (qualityScore(dir.name) > qualityScore(byKey[key].name)) {
          kept[kept.indexOf(byKey[key])] = dir;
          byKey[key] = dir;
        }
      }
      dirs = kept;

      for (let i = 0; i < dirs.length; i++) {
        if (++visited > MAX_SUBFOLDERS) return;
        await collect(dirs[i].path, segments.concat(dirs[i].name), depth + 1);
      }
    }

    await collect(path, [], 0);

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
