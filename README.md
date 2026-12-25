# Mural — UTSD Poster Bot

Bot Discord leve e otimizado para baixo consumo de RAM que cria placares esportivos **1600×1200 (4:3)** da **UTSD** com **Discord Components V2**, ícones personalizados do **Iconify** e barra de progresso em emojis próprios do bot.

## Identidade visual (Mural)
- **Coral principal (sidebar dos containers & progresso):** `#F86050`
- **Pêssego suave (ícones secundários):** `#F8D0C8`
- **Slate escuro (trilha vazia da barra):** `#252F3A`
- **Marfim:** `#F8F0F0`
- **Emojis do próprio aplicativo** ([emojis.json](emojis.json)): 6 segmentos da barra de progresso (`m_bar_l/m/r` cheio/vazio) + 12 ícones do **Iconify** (`lucide` / `mdi`).

## Comandos (simples e sem duplicar)
- **`/placar foto:`** — abre um assistente privado em **3 etapas**:
  1. **Times:** filtre a liga e escolha Casa e Fora pelos menus com os escudos oficiais.
  2. **Placar e Gols:** clique em *Editar dados* (Modal com `3x1`, gols agrupados automaticamente, temporada e rodada).
  3. **Pronto:** prévia da arte `1600×1200` direto no card (`MediaGallery`), com botões **Publicar**, **Baixar SVG**, **Editar placar** e **Trocar times**.
- **`/times`** — lista os 32 clubes cadastrados com os escudos oficiais.

## Otimizações de RAM
- `Options.cacheWithLimits(...)` com limite `0` em todos os caches não utilizados.
- Apenas `GatewayIntentBits.Guilds` (nenhum intent privilegiado).
- **Lazy loading** de `@resvg/resvg-js` e **fila sequencial (`concurrency = 1`)**.
- Sessões do wizard guardam apenas texto/URL com TTL de 15 min e limite de 25 sessões.
- `loadSystemFonts: false` com 3 `.ttf` locais (~752 KB).
- Download da foto em streaming com limite de `8 MB` (`MAX_BG_IMAGE_MB`).
- Flags padrão: `--optimize-for-size --max-old-space-size=96 --expose-gc`.

## Como rodar

```bash
npm install
cp .env.example .env   # preencha DISCORD_TOKEN
npm start              # ou npm run start:ultra para hosts de 128 MB
```
