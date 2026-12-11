// Teste real contra a nuvem do Anitsu, com o SEU Cookie. Verifica de ponta a
// ponta o que os testes offline só conseguem simular: busca, detalhe, lista de
// episódios e o stream com o Cookie.
//
//   PowerShell:  $env:ANITSU_COOKIE = "sb-auth-auth-token.0=...; sb-auth-auth-token.1=..."
//                node test/live.js
//
//   bash:        ANITSU_COOKIE='...' node test/live.js
//
// Opcional: ANITSU_QUERY (padrão "naruto").

const fs = require("fs");
const path = require("path");

const SOURCE = fs.readFileSync(path.join(__dirname, "..", "twicestans.js"), "utf8");
const cookie = (process.env.ANITSU_COOKIE || "").trim();
const query = (process.env.ANITSU_QUERY || "naruto").trim();

if (!cookie) {
  console.error(
    "Defina ANITSU_COOKIE com o Cookie de twicestans.moe.\n" +
      "DevTools › Application › Cookies › https://twicestans.moe › copie " +
      "sb-auth-auth-token.0 (e .1, se existir).",
  );
  process.exit(2);
}

// --- stubs: preferências em memória, Client sobre fetch do Node ---------------

const store = new Map();
store.set("cookie", cookie);

class SharedPreferences {
  get(key) {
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

class MProvider {
  get source() {
    return { name: "Twice Stans", baseUrl: "https://nuvem.twicestans.moe", lang: "pt-BR" };
  }
}

class Client {
  async send(method, url, headers, body) {
    const response = await fetch(url, {
      method,
      headers: headers || {},
      body: body === null || body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    return { statusCode: response.status, body: text, headers: {} };
  }
  async get(url, headers) {
    return await this.send("GET", url, headers, null);
  }
  async post(url, headers, body) {
    return await this.send("POST", url, headers, body);
  }
  async head(url, headers) {
    return await this.send("HEAD", url, headers, null);
  }
}

async function evaluateJavascriptViaWebview() { return ""; }
const code = `"use strict";\n${SOURCE}\nreturn {
  DefaultExtension, sessionCookie, sessionOf, b64urlDecode,
};`;
const api = new Function(
  "MProvider",
  "Client",
  "SharedPreferences",
  "console",
  "evaluateJavascriptViaWebview",
  code,
)(MProvider, Client, SharedPreferences, console, evaluateJavascriptViaWebview);
const source = new api.DefaultExtension();

// --- execução ----------------------------------------------------------------

function step(label, run) {
  return (async () => {
    process.stdout.write("→ " + label + " ... ");
    try {
      const result = await run();
      console.log("ok");
      return result;
    } catch (error) {
      console.log("FALHOU\n  " + (error && error.message));
      throw error;
    }
  })();
}

(async () => {
  let failed = false;
  try {
    const header = await api.sessionCookie();
    const session = api.sessionOf(header);
    if (session && session.expires_at) {
      const expires = new Date(session.expires_at * 1000);
      console.log(
        "sessão: access_token presente, expira em " + expires.toISOString() +
          (expires.getTime() < Date.now() ? " (VENCIDA)" : "") +
          (session.refresh_token ? ", renovação disponível" : ", sem refresh_token"),
      );
    } else {
      console.log("sessão: Cookie não decodificável — será usado literalmente");
    }

    const results = await step("busca \"" + query + "\"", () =>
      source.search(query, 1, []),
    );
    console.log("  " + results.list.length + " resultado(s)");
    for (const item of results.list.slice(0, 5)) {
      console.log("   • " + item.name + "  (" + item.link + ")");
    }
    if (!results.list.length) throw new Error("busca não devolveu nada");

    const target = results.list.find((item) => /naruto/i.test(item.name)) || results.list[0];
    const detail = await step("detalhe de \"" + target.name + "\"", () =>
      source.getDetail(target.link),
    );
    console.log("  " + detail.chapters.length + " episódio(s)");
    for (const chapter of detail.chapters.slice(0, 3)) {
      console.log("   • " + chapter.name + "  (" + chapter.url + ")");
    }
    if (!detail.chapters.length) {
      throw new Error("pasta sem vídeos (pode ser 'Título/Temporada/Episódios', 2 níveis)");
    }

    const episode = detail.chapters[0];
    const videos = await step("stream de \"" + episode.name + "\"", () =>
      source.getVideoList(episode.url),
    );
    const video = videos[0];
    console.log("  " + video.quality + "  " + video.url);
    console.log("  Cookie no stream: " + (video.headers.Cookie ? "sim" : "NÃO"));

    await step("probe Range: bytes=0-0 no stream", async () => {
      const response = await fetch(video.url, {
        headers: Object.assign({ Range: "bytes=0-0" }, video.headers),
      });
      const type = response.headers.get("content-type");
      const range = response.headers.get("content-range");
      console.log(
        "  HTTP " + response.status + "  " + type + "  " + (range || "sem content-range"),
      );
      if (response.status !== 206 && response.status !== 200) {
        throw new Error("status " + response.status);
      }
    });

    await step("navegação (getPopular página 1)", async () => {
      const page = await source.getPopular(1);
      console.log("  " + page.list.length + " título(s), hasNextPage=" + page.hasNextPage);
      for (const item of page.list.slice(0, 3)) console.log("   • " + item.name);
    });
  } catch (error) {
    failed = true;
  }

  console.log("");
  console.log(failed ? "houve falha — veja acima qual etapa" : "tudo passou no teste real");
  process.exit(failed ? 1 : 0);
})();
