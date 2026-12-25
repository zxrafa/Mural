# Mural — UTSD Poster Bot

Bot Discord leve e otimizado para baixo consumo de RAM que cria placares esportivos **1600×1200 (4:3)** da **UTSD** com **Discord Components V2**, ícones personalizados do **Iconify**, 32 escudos oficiais como emojis do próprio app e barra de progresso em 6 segmentos arredondados.

## Identidade visual (Mural)
- **Coral principal (sidebar dos cards & progresso):** `#F86050`
- **Pêssego suave (ícones secundários):** `#F8D0C8`
- **Slate escuro (trilha vazia da barra):** `#252F3A`
- **Marfim:** `#F8F0F0`
- **50 Application Emojis** registrados no próprio app ([emojis.json](emojis.json)): 6 segmentos da barra de progresso + 12 ícones do **Iconify** + 32 escudos oficiais (`club_*`).

## Comandos (simples e sem duplicar)
- **`/placar foto:`** — assistente privado em **4 etapas** com **recuperação stateless** (nunca expira ao reiniciar):
  1. **Etapa 1/4 · Time da Casa:** filtre a liga pelos 4 botões e escolha o clube no menu (avança automaticamente).
  2. **Etapa 2/4 · Time de Fora:** filtre a liga pelos 4 botões e escolha o adversário (avança automaticamente).
  3. **Etapa 3/4 · Placar e Gols:** clique em *Editar dados* (Modal com `3x1`, gols agrupados automaticamente, temporada e rodada), use *Inverter* para trocar Casa ↔ Fora, ou clique em *Gerar arte*.
  4. **Pronto (4/4):** prévia da arte `1600×1200` direto no card (`MediaGallery`), com botões **Publicar**, **Baixar SVG**, **Editar placar** e **Trocar times**.
- **`/times`** — lista os 32 clubes cadastrados com os escudos oficiais.

## Robustez e Otimizações de RAM
- **Sessão à prova de reinício:** estado compacto codificado no `customId` (`< 40 chars`), foto preservada no `ThumbnailBuilder` do card e fallback em `sessions.json`.
- **Conversão automática de imagens Discord (incl. WebP):** URLs `cdn.discordapp.com` são baixadas via `media.discordapp.net?format=jpeg`, garantindo compatibilidade total com `@resvg/resvg-js` e uso muito menor de RAM. Validação por *magic bytes* rejeita WebP externo inválido com mensagem clara em vez de tela preta.
- **Zero caches inúteis:** `Options.cacheWithLimits` zerado e apenas `GatewayIntentBits.Guilds`.
- **Lazy loading** de `@resvg/resvg-js` + **fila sequencial (`concurrency = 1`)**.
- `loadSystemFonts: false` com 3 `.ttf` locais (~752 KB).
- Servidor HTTP health-check na porta `3000` (`PORT=3000`) com proteção de erro.

> **Importante:** rode apenas **uma instância** do bot com o mesmo `DISCORD_TOKEN`. Duas instâncias simultâneas disputam os cliques e causam erro `10062 Unknown interaction`.

## Como rodar

```bash
npm install
cp .env.example .env   # preencha DISCORD_TOKEN
npm run check
npm test
npm start              # ou npm run start:ultra para hosts de 128 MB
```
