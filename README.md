# UTSD & PRF Full Time Poster Bot

Bot Discord leve e otimizado para baixo consumo de RAM que gera pôsteres esportivos **1600×1200 (4:3)** em **PNG** e/ou **SVG** usando `@resvg/resvg-js` e fontes empacotadas.

## Temas incluídos
- **`/resultado` (UTSD):** paleta **Azul Royal (`#0843E8`)**, **Bege/Dourado Champagne (`#FBE090`)** e **Creme (`#FAF8E1`)** com a nova logo circular UTSD.
- **`/prf` (PRF):** paleta **Preto Obsidiana (`#06070A`)**, **Branco (`#FFFFFF`)** e **Verde-Limão (`#C8FF00`)** com a logo PRF transparente e linhas diagonais nos cantos.
- **`/times`:** lista todos os 32 clubes cadastrados (Premier League, La Liga, Serie A TIM e Ligue 1) com escudos oficiais.

## Recursos
- Menu **autocomplete** com os 32 clubes verificados em `time_a` e `time_b`.
- **Agrupamento automático de múltiplos gols** por jogador em ordem cronológica (aceita `Haaland 12 45+2 88`, `Haaland 12, Haaland 88` ou `Haaland (12, 88)`).
- Opção **`formato`**: `PNG` (padrão), `SVG` (vetorial standalone) ou `PNG + SVG`.
- Suporte opcional para escudos customizados (`logo_a`, `logo_b`) e texto do selo (`status`).

## Otimizações de RAM
- `Options.cacheWithLimits(...)` com limite `0` em todos os caches não utilizados (mensagens, membros, usuários, reações, voz, threads, emojis, etc.).
- Apenas o intent `GatewayIntentBits.Guilds` (nenhum intent privilegiado).
- **Lazy loading** de `@resvg/resvg-js` (não aloca memória nativa até o primeiro render).
- **Fila sequencial (`concurrency = 1`)** para evitar picos de memória se vários usuários chamarem o comando ao mesmo tempo.
- `loadSystemFonts: false` com 3 `.ttf` locais (~752 KB) para renderização determinística sem indexar fontes do sistema.
- Download da foto de fundo em streaming com limite de `8 MB` (`MAX_BG_IMAGE_MB`).
- Liberação explícita de buffers/strings + suporte a `--expose-gc`.
- Flags padrão: `--optimize-for-size --max-old-space-size=96 --expose-gc`.

## Como rodar

```bash
npm install
cp .env.example .env
# Preencha DISCORD_TOKEN no .env
npm start
```

Para hosts ainda menores (ex.: 128 MB RAM):

```bash
npm run start:ultra
```
