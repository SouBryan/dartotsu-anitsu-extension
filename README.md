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
3. Configure o **Cookie** (passo abaixo).

## Cookie (obrigatório)

A API exige sessão logada. No navegador onde você está logado em `twicestans.moe`:

1. F12 › **Application** › **Cookies** › `https://twicestans.moe`
2. Copie `sb-auth-auth-token.0` (e `sb-auth-auth-token.1`, se existir) como
   `nome=valor; nome=valor`
3. No Dartotsu: **Extensões › Twice Stans › Cookie** e cole.

A extensão renova a sessão sozinha com o `refresh_token` embutido no Cookie, então não precisa
colar de novo a cada hora. No **celular**, o jeito simples é copiar o Cookie no PC (ou num
navegador com editor de cookies) e colar no Dartotsu.

## Limites

- Sem capas: a API não expõe imagem de pasta/arquivo.
- Recentes = Explorar: não há data de publicação por pasta.
- Pastas de até 2 níveis abaixo do título (`Título/Temporada/Episódios`), com dedupe da melhor versão quando há duplicatas 480p/1080p.
- Só anime.

## Testes

```bash
node test/run.js     # offline
ANITSU_COOKIE="..." node test/live.js   # real, com sua sessão
```

MIT — veja [LICENSE](LICENSE).
