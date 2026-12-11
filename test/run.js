// Testes offline da fonte Anitsu: carrega twicestans.js com stubs do runtime
// (Client / SharedPreferences / MProvider) e verifica o mapeamento de cada
// método contra respostas no formato documentado da nuvem.
//
//   node test/run.js

const fs = require("fs");
const path = require("path");
const assert = require("assert");

const SOURCE = fs.readFileSync(path.join(__dirname, "..", "twicestans.js"), "utf8");

let failures = 0;
function test(name, fn) {
  try {
    const result = fn();
    if (result && typeof result.then === "function") {
      return result.then(
        () => console.log("  ok   " + name),
        (error) => {
          failures++;
          console.log("  FAIL " + name + "\n       " + (error && error.message));
        },
      );
    }
    console.log("  ok   " + name);
  } catch (error) {
    failures++;
    console.log("  FAIL " + name + "\n       " + (error && error.message));
  }
  return undefined;
}

// --- stubs do runtime -------------------------------------------------------

class MProvider {
  get source() {
    return { name: "Twice Stans", baseUrl: "https://nuvem.twicestans.moe", lang: "pt-BR" };
  }
  getHeaders() {
    throw new Error("getHeaders not implemented");
  }
  async getPopular() {
    throw new Error("getPopular not implemented");
  }
  async getLatestUpdates() {
    throw new Error("getLatestUpdates not implemented");
  }
  async search() {
    throw new Error("search not implemented");
  }
  async getDetail() {
    throw new Error("getDetail not implemented");
  }
  async getVideoList() {
    throw new Error("getVideoList not implemented");
  }
  getSourcePreferences() {
    throw new Error("getSourcePreferences not implemented");
  }
}

const store = new Map();
class SharedPreferences {
  get(key) {
    // espelha getPreferenceValue: chave ausente é erro, como no app
    if (!store.has(key)) throw new Error("Error when getting source preference");
    return store.get(key);
  }
  getString(key, fallback) {
    if (!store.has("s:" + key)) store.set("s:" + key, fallback);
    return store.get("s:" + key);
  }
  setString(key, value) {
    store.set("s:" + key, value);
  }
}

let handler = () => ({ statusCode: 599, body: "" });
let webviewEvalImpl = async () => "";
let webviewEvalCalls = 0;
async function evaluateJavascriptViaWebview(url, headers, scripts) {
  webviewEvalCalls++;
  return webviewEvalImpl(url, headers, scripts);
}
const calls = [];
class Client {
  async get(url, headers) {
    calls.push({ method: "GET", url, headers });
    return handler("GET", url, headers, null);
  }
  async post(url, headers, body) {
    calls.push({ method: "POST", url, headers, body });
    return handler("POST", url, headers, body);
  }
}
const quiet = { log() {}, warn() {}, error() {} };

const code = `"use strict";\n${SOURCE}\nreturn {
  DefaultExtension, b64urlEncode, b64urlDecode, sessionOf, cookieFromSession,
  cookieHeader, sessionCookie, cleanPath, episodeNumber, coreKey, qualityScore,
};`;

function load() {
  calls.length = 0;
  store.clear();
  webviewEvalImpl = async () => "";
  webviewEvalCalls = 0;
  return new Function(
    "MProvider",
    "Client",
    "SharedPreferences",
    "console",
    "evaluateJavascriptViaWebview",
    code,
  )(MProvider, Client, SharedPreferences, quiet, evaluateJavascriptViaWebview);
}

// --- utilitários de teste ---------------------------------------------------

function json(statusCode, payload) {
  return () => ({ statusCode, body: JSON.stringify(payload) });
}

function route(table) {
  return (method, url) => {
    const parsed = new URL(url);
    const bare = parsed.pathname.replace("/api", "");
    const pairs = [];
    for (const [key, value] of parsed.searchParams) pairs.push(key + "=" + value);
    const withQuery = method + " " + bare + (pairs.length ? "?" + pairs[0] : "");
    const hit = table[withQuery] || table[method + " " + bare] || table["*"];
    if (!hit) throw new Error("rota não mockada: " + withQuery);
    return hit(method, url);
  };
}

function session(overrides) {
  return Object.assign(
    {
      access_token: "access-1",
      token_type: "bearer",
      expires_in: 3600,
      expires_at: Math.floor(Date.now() / 1000) + 1800,
      refresh_token: "refresh-1",
      user: { id: "u1", email: "a@b.c" },
    },
    overrides || {},
  );
}

function seedCookie() {
  const api = load();
  const cookie = api.cookieFromSession(session());
  store.set("cookie", cookie);
  return { api, cookie };
}

// --- testes -----------------------------------------------------------------

async function main() {
  console.log("base64url / cookie");
  await test("base64url é igual ao base64url do Node e sobrevive a UTF-8", () => {
    const api = load();
    const samples = [
      '{"a":1}',
      "Episódio 01 - Naruto",
      "日本語 テスト",
      '{"user":{"name":"João Ação 😀"}}',
    ];
    for (const sample of samples) {
      const mine = api.b64urlEncode(sample);
      const expected = Buffer.from(sample, "utf8").toString("base64url");
      assert.strictEqual(mine, expected, "encode de " + sample);
      assert.strictEqual(api.b64urlDecode(mine), sample, "decode de " + sample);
    }
  });

  await test("cookieHeader aceita a linha de Cookie inteira", () => {
    const api = load();
    const payload = "base64-" + api.b64urlEncode(JSON.stringify(session()));
    const header = api.cookieHeader("sb-auth-auth-token.0=" + payload + "; sb-auth-auth-token.1=x");
    assert.strictEqual(header, "sb-auth-auth-token.0=" + payload + "; sb-auth-auth-token.1=x");
  });

  await test("cookieHeader aceita só o valor base64- e fragmenta", () => {
    const api = load();
    const payload = "base64-" + "A".repeat(6500);
    const header = api.cookieHeader(payload);
    const parts = header.split("; ");
    assert.strictEqual(parts.length, 3, "3 fragmentos de 3000");
    assert.ok(parts[0].startsWith("sb-auth-auth-token.0="));
    assert.ok(parts[2].startsWith("sb-auth-auth-token.2="));
    assert.strictEqual(parts.join("").replace(/sb-auth-auth-token\.\d=/g, ""), payload);
  });

  await test("cookieHeader preserva um Cookie que não é do Supabase", () => {
    const api = load();
    assert.strictEqual(api.cookieHeader("cf_clearance=abc; outro=1"), "cf_clearance=abc; outro=1");
  });

  await test("sessão vai e volta pelo Cookie", () => {
    const api = load();
    const original = session();
    const back = api.sessionOf(api.cookieFromSession(original));
    assert.deepStrictEqual(back, original);
  });

  console.log("\nsessão / renovação");
  await test("sessão válida não dispara refresh", async () => {
    const { api, cookie } = seedCookie();
    handler = route({});
    const header = await api.sessionCookie();
    assert.strictEqual(header, cookie);
    assert.strictEqual(calls.length, 0, "nenhuma requisição de rede");
  });

  await test("sessão vencida é renovada e o Cookie novo é persistido", async () => {
    const api = load();
    store.set("cookie", api.cookieFromSession(session({ expires_at: 1 })));
    handler = (method, url) => {
      assert.ok(url.includes("grant_type=refresh_token"), "endpoint de refresh");
      return json(200, {
        access_token: "access-2",
        refresh_token: "refresh-2",
        expires_in: 3600,
        token_type: "bearer",
      })();
    };
    const header = await api.sessionCookie();
    const back = api.sessionOf(header);
    assert.strictEqual(back.access_token, "access-2");
    assert.strictEqual(back.refresh_token, "refresh-2");
    assert.ok(back.expires_at > Math.floor(Date.now() / 1000), "expires_at calculado");
    assert.deepStrictEqual(back.user, session().user, "user preservado");
    assert.strictEqual(store.get("s:cookie_live"), header, "Cookie novo persistido");
  });

  await test("refresh recusado mantém o Cookie e não quebra", async () => {
    const api = load();
    const seed = api.cookieFromSession(session({ expires_at: 1 }));
    store.set("cookie", seed);
    handler = json(400, { error: "invalid_grant", error_description: "Refresh Token Not Found" });
    assert.strictEqual(await api.sessionCookie(), seed);
  });

  await test("sem Cookie configurado devolve vazio (o 401 do servidor fala)", async () => {
    store.clear();
    const api = load();
    assert.strictEqual(await api.sessionCookie(), "");
  });

  await test("sem Cookie salvo, colhe a sessão do WebView do app (login pelo globo)", async () => {
    const api = load();
    const planted = api.cookieFromSession(session());
    webviewEvalImpl = async (url, headers, scripts) => {
      assert.strictEqual(url, "https://nuvem.twicestans.moe");
      assert.ok(scripts[0].includes("document.cookie"));
      return planted + "; ts_theme=light; outra=1";
    };
    const header = await api.sessionCookie();
    assert.strictEqual(header, planted, "só os pares sb-auth, sem o resto do document.cookie");
    assert.strictEqual(store.get("s:cookie_live"), planted, "persistido p/ renovar depois");
    assert.strictEqual(webviewEvalCalls, 1);
  });

  await test("WebView sem sessão: colheita vazia e nada explode", async () => {
    const api = load();
    webviewEvalImpl = async () => "ts_theme=light";
    assert.strictEqual(await api.sessionCookie(), "");
  });

  await test("com Cookie salvo válido, WebView nem é consultado", async () => {
    const { api } = seedCookie();
    webviewEvalImpl = async () => {
      throw new Error("não deveria chamar");
    };
    await api.sessionCookie();
    assert.strictEqual(webviewEvalCalls, 0);
  });

  console.log("\nnavegação");
  await test("getPopular pagina pelas pastas do acervo", async () => {
    const { api } = seedCookie();
    handler = route({
      "GET /files?path=": json(200, {
        path: "",
        parent: null,
        files: [
          { name: "Mangás", is_directory: true, size: 1, modified: null, extension: null },
          { name: "Animes", is_directory: true, size: 1, modified: null, extension: null },
        ],
      }),
      "GET /files?path=Animes": json(200, {
        path: "Animes",
        parent: "",
        files: [
          { name: "Letra B", is_directory: true, size: 2, modified: null, extension: null },
          { name: "Letra A", is_directory: true, size: 3, modified: null, extension: null },
        ],
      }),
      "GET /files?path=Animes/Letra A": json(200, {
        path: "Animes/Letra A",
        parent: "Animes",
        files: [
          { name: "Akame ga Kill", is_directory: true, size: 1, modified: null, extension: null },
          { name: "capa.png", is_directory: false, size: 9, modified: null, extension: ".png" },
        ],
      }),
      "GET /files?path=Animes/Letra B": json(200, {
        path: "Animes/Letra B",
        parent: "Animes",
        files: [
          { name: "Bleach", is_directory: true, size: 1, modified: null, extension: null },
        ],
      }),
    });

    const first = await new api.DefaultExtension().getPopular(1);
    assert.deepStrictEqual(
      first.list.map((m) => [m.name, m.link]),
      [["Akame ga Kill", "Animes/Letra A/Akame ga Kill"]],
      "página 1 = títulos dentro da primeira pasta em ordem",
    );
    assert.strictEqual(first.hasNextPage, true);

    const second = await new api.DefaultExtension().getPopular(2);
    assert.deepStrictEqual(second.list.map((m) => m.name), ["Bleach"]);
    assert.strictEqual(second.hasNextPage, false, "última página");

    const third = await new api.DefaultExtension().getPopular(3);
    assert.deepStrictEqual(third.list, []);
    assert.strictEqual(third.hasNextPage, false);
  });

  await test("search descarta mangá e limpa o caminho", async () => {
    const { api } = seedApi();
    handler = route({
      "GET /search?q=Naruto": json(200, {
        query: "Naruto",
        results: [
          { kind: "anime", name: "Naruto", path: "Animes/Letra N/Naruto" },
          { kind: "anime", name: "Naruto SD", path: "Animes/Letra N/Naruto SD" },
          { kind: "manga", name: "Naruto (1999)", path: "Mangás/Naruto (1999)" },
          { kind: "anime", name: "Sem path", path: null },
        ],
      }),
    });
    const results = await api.DefaultExtension.prototype.search.call(
      new api.DefaultExtension(),
      "  Naruto  ",
      1,
      [],
    );
    assert.deepStrictEqual(results.list.map((m) => m.link), [
      "Animes/Letra N/Naruto",
      "Animes/Letra N/Naruto SD",
    ]);
    assert.strictEqual(results.hasNextPage, false);
    assert.ok(calls[0].url.includes("q=Naruto"), "query sem espaços nas pontas");
  });

  await test("search vazio não chama a rede", async () => {
    const { api } = seedApi();
    handler = () => {
      throw new Error("não deveria chamar");
    };
    const results = await new api.DefaultExtension().search("   ", 1, []);
    assert.deepStrictEqual(results.list, []);
  });

  console.log("\ndetalhe / episódios");
  await test("getDetail lista os vídeos da pasta em ordem numérica", async () => {
    const { api } = seedApi();
    handler = route({
      "GET /files?path=Animes/Letra A/Akame ga Kill": json(200, {
        path: "Animes/Letra A/Akame ga Kill",
        parent: "Animes/Letra A",
        files: [
          { name: "Episódio 10.mp4", is_directory: false, size: 5, modified: "2026-10-12T12:57:38", extension: ".mp4" },
          { name: "Episódio 02.mkv", is_directory: false, size: 5, modified: "2026-10-12T12:57:38", extension: ".mkv" },
          { name: "poster.jpg", is_directory: false, size: 1, modified: null, extension: ".jpg" },
          { name: "Episódio 01.mp4", is_directory: false, size: 5, modified: null, extension: ".mp4" },
        ],
      }),
    });
    const detail = await new api.DefaultExtension().getDetail("Animes/Letra A/Akame ga Kill");
    assert.deepStrictEqual(
      detail.chapters.map((c) => c.name),
      ["Episódio 01", "Episódio 02", "Episódio 10"],
    );
    assert.deepStrictEqual(
      detail.chapters.map((c) => c.url),
      [
        "Animes/Letra A/Akame ga Kill/Episódio 01.mp4",
        "Animes/Letra A/Akame ga Kill/Episódio 02.mkv",
        "Animes/Letra A/Akame ga Kill/Episódio 10.mp4",
      ],
    );
    assert.strictEqual(detail.chapters[1].dateUpload, "2026-10-12T12:57:38");
    assert.strictEqual(detail.chapters[0].dateUpload, null, "sem data no item");
    assert.strictEqual(detail.name, "Akame ga Kill");
  });

  await test("getDetail desce um nível quando a pasta só tem temporadas", async () => {
    const { api } = seedApi();
    handler = route({
      "GET /files?path=Animes/X/Bleach": json(200, {
        path: "Animes/X/Bleach",
        parent: "Animes/X",
        files: [
          { name: "Temporada 2", is_directory: true, size: 1, modified: null, extension: null },
          { name: "Temporada 1", is_directory: true, size: 1, modified: null, extension: null },
        ],
      }),
      "GET /files?path=Animes/X/Bleach/Temporada 1": json(200, {
        path: "Animes/X/Bleach/Temporada 1",
        parent: "Animes/X/Bleach",
        files: [
          { name: "01.mp4", is_directory: false, size: 1, modified: null, extension: ".mp4" },
          { name: "02.mp4", is_directory: false, size: 1, modified: null, extension: ".mp4" },
        ],
      }),
      "GET /files?path=Animes/X/Bleach/Temporada 2": json(200, {
        path: "Animes/X/Bleach/Temporada 2",
        parent: "Animes/X/Bleach",
        files: [
          { name: "01.mp4", is_directory: false, size: 1, modified: null, extension: ".mp4" },
        ],
      }),
    });
    const detail = await new api.DefaultExtension().getDetail("Animes/X/Bleach");
    assert.deepStrictEqual(detail.chapters.map((c) => c.name), [
      "Temporada 1 - 01",
      "Temporada 1 - 02",
      "Temporada 2 - 01",
    ]);
  });

  await test("getDetail desce 2 níveis e escolhe a melhor versão irmã", async () => {
    const { api } = seedApi();
    const ep = (n) => ({
      name: "Ep " + n + ".mkv",
      is_directory: false,
      size: 1,
      modified: null,
      extension: ".mkv",
    });
    const dir = (name) => ({ name, is_directory: true, size: 1, modified: null, extension: null });
    const listing = (p, files) => json(200, { path: p, parent: "", files });
    handler = route({
      "GET /files?path=Animes/Letra N/Naruto": listing("Animes/Letra N/Naruto", [
        dir("1. Naruto [TV]"),
        dir("Naruto [Especiais & OVAs]"),
      ]),
      "GET /files?path=Animes/Letra N/Naruto/1. Naruto [TV]": listing(
        "Animes/Letra N/Naruto/1. Naruto [TV]",
        [dir("Naruto 001-220 [Anime no Reppuu] [DTV 480p]"), dir("Naruto 001-220 [BD USA 1080p] [DUAL]")],
      ),
      "GET /files?path=Animes/Letra N/Naruto/1. Naruto [TV]/Naruto 001-220 [Anime no Reppuu] [DTV 480p]":
        listing("Animes/Letra N/Naruto/1. Naruto [TV]/Naruto 001-220 [Anime no Reppuu] [DTV 480p]", [ep("01"), ep("02")]),
      "GET /files?path=Animes/Letra N/Naruto/1. Naruto [TV]/Naruto 001-220 [BD USA 1080p] [DUAL]":
        listing("Animes/Letra N/Naruto/1. Naruto [TV]/Naruto 001-220 [BD USA 1080p] [DUAL]", [ep("02"), ep("01")]),
      "GET /files?path=Animes/Letra N/Naruto/Naruto [Especiais & OVAs]": listing(
        "Animes/Letra N/Naruto/Naruto [Especiais & OVAs]",
        [{ name: "OVA 1.mkv", is_directory: false, size: 1, modified: null, extension: ".mkv" }],
      ),
    });
    const detail = await new api.DefaultExtension().getDetail("Animes/Letra N/Naruto");
    assert.deepStrictEqual(detail.chapters.map((c) => c.name), [
      "1. Naruto [TV] › Naruto 001-220 [BD USA 1080p] [DUAL] - Ep 01",
      "1. Naruto [TV] › Naruto 001-220 [BD USA 1080p] [DUAL] - Ep 02",
      "Naruto [Especiais & OVAs] - OVA 1",
    ]);
  });

  await test("retry em 429 respeita Retry-After e conclui", async () => {
    const { api } = seedApi();
    let n = 0;
    handler = () => {
      n++;
      if (n < 3) return { statusCode: 429, body: "{}", headers: { "retry-after": "1" } };
      return { statusCode: 200, body: JSON.stringify({ query: "x", results: [] }) };
    };
    const r = await new api.DefaultExtension().search("x", 1, []);
    assert.deepStrictEqual(r.list, []);
    assert.strictEqual(n, 3, "2 retries depois do 429");
  });

  await test("arquivos diretos + subpastas entram juntos", async () => {
    const { api } = seedApi();
    const dir = (name) => ({ name, is_directory: true, size: 1, modified: null, extension: null });
    const vid = (name) => ({ name, is_directory: false, size: 1, modified: null, extension: ".mkv" });
    handler = route({
      "GET /files?path=Animes/Letra X/Filme E Serie": json(200, {
        path: "Animes/Letra X/Filme E Serie",
        parent: "",
        files: [vid("Filme.mkv"), dir("Temporada 1")],
      }),
      "GET /files?path=Animes/Letra X/Filme E Serie/Temporada 1": json(200, {
        path: "Animes/Letra X/Filme E Serie/Temporada 1",
        parent: "",
        files: [vid("Ep 01.mkv"), vid("Ep 02.mkv")],
      }),
    });
    const d = await new api.DefaultExtension().getDetail("Animes/Letra X/Filme E Serie");
    assert.deepStrictEqual(d.chapters.map((c) => c.name), [
      "Filme",
      "Temporada 1 - Ep 01",
      "Temporada 1 - Ep 02",
    ]);
  });

  await test("só existe 480p: a versão ruim é a que fica", async () => {
    const { api } = seedApi();
    handler = route({
      "GET /files?path=Animes/Letra X/Antigo": json(200, {
        path: "Animes/Letra X/Antigo",
        parent: "",
        files: [{ name: "Show [DTV 480p]", is_directory: true, size: 1, modified: null, extension: null }],
      }),
      "GET /files?path=Animes/Letra X/Antigo/Show [DTV 480p]": json(200, {
        path: "Animes/Letra X/Antigo/Show [DTV 480p]",
        parent: "",
        files: [{ name: "Ep 01.avi", is_directory: false, size: 1, modified: null, extension: ".avi" }],
      }),
    });
    const d = await new api.DefaultExtension().getDetail("Animes/Letra X/Antigo");
    assert.strictEqual(d.chapters.length, 1);
    assert.ok(d.chapters[0].url.endsWith(".avi"));
  });

  await test("múltiplos 1080p: BD vence WEB; faixas sobrepostas: 480p cai", async () => {
    const { api } = seedApi();
    assert.ok(api.qualityScore("x [BD 1080p]") > api.qualityScore("x [WEB 1080p]"));
    assert.strictEqual(api.coreKey("Show (1080p)"), api.coreKey("Show [BD 1080p] DUAL"));
    assert.notStrictEqual(
      api.coreKey("Naruto [Especiais & OVAs]"),
      api.coreKey("Naruto [FILMES] [DUAL]"),
      "conteúdo entre colchetes não é versão",
    );
    assert.notStrictEqual(
      api.coreKey("Naruto [FILMES] [DUAL]"),
      api.coreKey("Naruto [FILMES] [ 1 & 2 Shakaw]"),
    );
    const dir = (name) => ({ name, is_directory: true, size: 1, modified: null, extension: null });
    const eps = (a, b) => {
      const out = [];
      for (let i = a; i <= b; i++) out.push({ name: "Ep " + i + ".mkv", is_directory: false, size: 1, modified: null, extension: ".mkv" });
      return out;
    };
    const L = (p, files) => json(200, { path: p, parent: "", files });
    handler = route({
      "GET /files?path=Animes/Letra X/Show": L("Animes/Letra X/Show", [
        dir("Show 001-093 [DTV 480p]"),
        dir("Show 001-220 [WEB 1080p]"),
        dir("Show 001-220 [BD 1080p]"),
      ]),
      "GET /files?path=Animes/Letra X/Show/Show 001-093 [DTV 480p]":
        L("Animes/Letra X/Show/Show 001-093 [DTV 480p]", eps(1, 5)),
      "GET /files?path=Animes/Letra X/Show/Show 001-220 [WEB 1080p]":
        L("Animes/Letra X/Show/Show 001-220 [WEB 1080p]", eps(1, 8)),
      "GET /files?path=Animes/Letra X/Show/Show 001-220 [BD 1080p]":
        L("Animes/Letra X/Show/Show 001-220 [BD 1080p]", eps(1, 8)),
    });
    const d = await new api.DefaultExtension().getDetail("Animes/Letra X/Show");
    assert.strictEqual(d.chapters.length, 8);
    assert.ok(d.chapters.every((c) => c.name.includes("[BD 1080p]")));
  });

  await test("versões irmãs com nome quase igual (√A x vA): fica a BD", async () => {
    const { api } = seedApi();
    const dir = (name) => ({ name, is_directory: true, size: 1, modified: null, extension: null });
    const eps = (a, b) => {
      const out = [];
      for (let i = a; i <= b; i++) out.push({ name: "Ep " + i + ".mkv", is_directory: false, size: 1, modified: null, extension: ".mkv" });
      return out;
    };
    const L = (p, files) => json(200, { path: p, parent: "", files });
    handler = route({
      "GET /files?path=Animes/Letra T/Tokyo Ghoul": L("Animes/Letra T/Tokyo Ghoul", [dir("Season 2")]),
      "GET /files?path=Animes/Letra T/Tokyo Ghoul/Season 2": L("Animes/Letra T/Tokyo Ghoul/Season 2", [
        dir("Tokyo Ghoul √A [BD 1080p]"),
        dir("Tokyo Ghoul vA [HDTV][720p]"),
      ]),
      "GET /files?path=Animes/Letra T/Tokyo Ghoul/Season 2/Tokyo Ghoul √A [BD 1080p]":
        L("Animes/Letra T/Tokyo Ghoul/Season 2/Tokyo Ghoul √A [BD 1080p]", eps(1, 5)),
      "GET /files?path=Animes/Letra T/Tokyo Ghoul/Season 2/Tokyo Ghoul vA [HDTV][720p]":
        L("Animes/Letra T/Tokyo Ghoul/Season 2/Tokyo Ghoul vA [HDTV][720p]", eps(1, 5)),
    });
    const d = await new api.DefaultExtension().getDetail("Animes/Letra T/Tokyo Ghoul");
    assert.strictEqual(d.chapters.length, 5);
    assert.ok(d.chapters.every((c) => c.name.includes("BD 1080p")));
  });

  await test("temporadas com numeração reiniciando não são cortadas", async () => {
    const { api } = seedApi();
    const dir = (name) => ({ name, is_directory: true, size: 1, modified: null, extension: null });
    const eps = (a, b) => {
      const out = [];
      for (let i = a; i <= b; i++) out.push({ name: "Ep " + i + ".mkv", is_directory: false, size: 1, modified: null, extension: ".mkv" });
      return out;
    };
    const L = (p, files) => json(200, { path: p, parent: "", files });
    handler = route({
      "GET /files?path=Animes/Letra X/Seriado": L("Animes/Letra X/Seriado", [
        dir("Temporada 1 [BD 1080p]"),
        dir("Temporada 2 [BD 1080p]"),
      ]),
      "GET /files?path=Animes/Letra X/Seriado/Temporada 1 [BD 1080p]":
        L("Animes/Letra X/Seriado/Temporada 1 [BD 1080p]", eps(1, 5)),
      "GET /files?path=Animes/Letra X/Seriado/Temporada 2 [BD 1080p]":
        L("Animes/Letra X/Seriado/Temporada 2 [BD 1080p]", eps(1, 5)),
    });
    const d = await new api.DefaultExtension().getDetail("Animes/Letra X/Seriado");
    assert.strictEqual(d.chapters.length, 10);
  });

  console.log("\nvídeo");
  await test("getVideoList devolve stream com Cookie e originalUrl", async () => {
    const { api, cookie } = seedCookie();
    const [video] = await new api.DefaultExtension().getVideoList(
      "Animes/Letra A/Akame ga Kill/Episódio 01.mp4",
    );
    assert.strictEqual(
      video.url,
      "https://nuvem.twicestans.moe/api/download?path=" +
        encodeURIComponent("Animes/Letra A/Akame ga Kill/Episódio 01.mp4"),
    );
    assert.strictEqual(video.originalUrl, video.url, "o bridge exige originalUrl");
    assert.strictEqual(video.headers.Cookie, cookie);
    assert.strictEqual(video.quality, "MP4");
    assert.ok(video.headers["User-Agent"], "UA presente");
  });

  await test("getVideoList sem Cookie configurado ainda devolve o stream", async () => {
    store.clear();
    const api = load();
    const [video] = await new api.DefaultExtension().getVideoList("Animes/a/b.mp4");
    assert.ok(video.url.startsWith("https://nuvem.twicestans.moe/api/download"));
    assert.strictEqual(video.headers.Cookie, undefined);
  });

  console.log("\nsegurança do contrato");
  await test("getHeaders não lê preferências e nunca falha (instalação)", () => {
    store.clear();
    const api = load();
    assert.deepStrictEqual(new api.DefaultExtension().getHeaders(""), {});
    assert.deepStrictEqual(new api.DefaultExtension().getHeaders("https://x"), {});
  });

  await test("401 vira mensagem acionável sobre o Cookie", async () => {
    const { api } = seedCookie();
    handler = json(401, { detail: "Not authenticated. Please log in." });
    await assert.rejects(
      () => new api.DefaultExtension().getPopular(1),
      (error) => /Cookie/i.test(error.message) && /sess/i.test(error.message),
    );
  });

  await test("404 / 403 / 422 têm mensagens próprias", async () => {
    const { api } = seedCookie();
    const cases = [
      [403, /negado/],
      [404, /não encontrado/],
      [422, /inválida/],
      [500, /HTTP 500/],
    ];
    for (const [status, pattern] of cases) {
      handler = json(status, { detail: "x" });
      await assert.rejects(
        () => new api.DefaultExtension().getDetail("Animes/x"),
        (error) => pattern.test(error.message),
        "status " + status,
      );
    }
  });

  await test("erro de validação do FastAPI (detail como array) não quebra", async () => {
    const { api } = seedCookie();
    handler = json(422, { detail: [{ type: "missing", loc: ["query", "path"] }] });
    await assert.rejects(
      () => new api.DefaultExtension().getDetail(""),
      (error) => /inválida/.test(error.message),
    );
  });

  await test("todas as listas trazem hasNextPage booleano", async () => {
    const { api } = seedCookie();
    handler = route({
      "GET /files?path=": json(200, { path: "", parent: null, files: [] }),
    });
    const popular = await new api.DefaultExtension().getPopular(1);
    assert.strictEqual(typeof popular.hasNextPage, "boolean");
    handler = json(200, { query: "x", results: [] });
    const searched = await new api.DefaultExtension().search("x", 1, []);
    assert.strictEqual(typeof searched.hasNextPage, "boolean");
  });

  await test("número do episódio usa o último número do nome", () => {
    const api = load();
    assert.strictEqual(api.episodeNumber("Episódio 07 [1080p]"), 7);
    assert.strictEqual(api.episodeNumber("[Grupo] Show - 05v2 [720p].mkv"), 5);
    assert.strictEqual(api.episodeNumber("[Kouyou&Owari] Tokyo Ghoul vA - 01 [H264 AAC 720p][46609497].mkv"), 1);
    assert.strictEqual(api.episodeNumber("[okaeri_&_kawada]_hunter_x_hunter_01_(640x480_XviD).[3F17BE44].avi"), 1);
    assert.strictEqual(api.episodeNumber("[Naruto][001] - RMZ by Weguer.mkv"), 1);
    assert.strictEqual(api.episodeNumber("Naruto.E001.Naruto.Uzumaki.1080p.x264.mkv"), 1);
    assert.strictEqual(api.episodeNumber("Show S02E05 [1080p].mkv"), 5);
    assert.strictEqual(api.episodeNumber("Ep 12"), 12);
    assert.strictEqual(api.episodeNumber("Temporada 2 - 05"), 5);
    assert.strictEqual(api.episodeNumber("sem número"), Number.MAX_SAFE_INTEGER);
  });

  console.log("");
  if (failures) {
    console.log(failures + " teste(s) falharam");
    process.exit(1);
  }
  console.log("todos os testes passaram");
}

function seedApi() {
  return seedCookie();
}

main().catch((error) => {
  console.error("erro fatal nos testes:", error);
  process.exit(1);
});
