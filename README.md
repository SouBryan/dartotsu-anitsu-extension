# Twice Stans para Dartotsu

Extensão de anime para o [Dartotsu](https://github.com/aayush2622/Dartotsu) que lê o acervo do
[Twice Stans](https://twicestans.moe) (`nuvem.twicestans.moe`), no formato Mangayomi (JavaScript).

## Instalar

Não é APK: o Dartotsu baixa o `.js` da URL abaixo e executa no próprio app.

1. No Dartotsu: **Extensões › Adicionar repositório** e cole:

   ```
   https://raw.githubusercontent.com/SouBryan/dartotsu-anitsu-extension/main/index.json
   ```

2. Instale a fonte **Twice Stans**.
3. Entre na conta (passo abaixo).

## Entrar (100% no celular)

A API exige sessão logada. Jeito simples, sem colar nada:

1. Na **home do serviço Extensões**, toque no ícone **Twice Stans** (a faixa de fontes
   instaladas) — abre a tela da fonte. **Não** é a tela de configurações (engrenagem) nem o
   globo do topo da lista de extensões (aquele é filtro de idioma).
2. Nessa tela da fonte, toque no **globo no canto superior direito** ("abrir no WebView")
3. No WebView do app, navegue até `twicestans.moe` e entre com o Discord
4. Volte e use a fonte — a extensão lê o Cookie desse WebView e passa a renovar
   a sessão sozinha (`refresh_token`), como o AniGUI faz no PC.

Alternativa (vale por mais tempo, sem depender do WebView): cole o Cookie manualmente —
no navegador logado, F12 › Application › Cookies › `twicestans.moe`, copie
`sb-auth-auth-token.0` (e `.1`, se existir) como `nome=valor; nome=valor` e cole em
**Extensões › Twice Stans › Cookie**.

## E o Dantotsu (original)?

O Dantotsu original (Kotlin) **não** roda Mangayomi JS — só extensões APK do Aniyomi.
Para ele (e Aniyomi/Mihon em geral) esta mesma fonte existe em Kotlin na pasta
[aniyomi/](aniyomi/): baixe o APK da [release mais recente](https://github.com/SouBryan/dartotsu-anitsu-extension/releases),
instale no aparelho e ative **Twice Stans** nas extensões do app. O login é o mesmo Cookie
(colar nas configurações da fonte); no Dartotsu o APK também funciona pelo backend Aniyomi.

## Limites

- Sem capas: a API não expõe imagem de pasta/arquivo.
- Recentes = Explorar: não há data de publicação por pasta.
- Pastas de até 3 níveis abaixo do título (`Título/[Anime]/[TV]/[BD 1080p]/Episódios`), com dedupe da melhor versão (BD > WEB > HDTV, 1080p > 720p > 480p) quando há duplicatas; o que só existe em 480p é mantido.
- Só anime.

## Testes

```bash
node test/run.js     # offline
ANITSU_COOKIE="..." node test/live.js   # real, com sua sessão
```

MIT — veja [LICENSE](LICENSE).
