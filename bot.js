'use strict';

require('dotenv').config();

const fs = require('node:fs');
const path = require('node:path');
const {
  Client,
  Events,
  GatewayIntentBits,
  Options,
  SlashCommandBuilder,
  AttachmentBuilder,
  EmbedBuilder,
  REST,
  Routes,
} = require('discord.js');
const { renderPoster, escapeXml } = require('./posterGenerator');
const { CLUBS } = require('./clubs');

const TOKEN = process.env.DISCORD_TOKEN;
if (!TOKEN) {
  console.error('Erro: DISCORD_TOKEN não definido no .env');
  process.exit(1);
}

const DEFAULT_UTSD_SEASON = process.env.DEFAULT_UTSD_SEASON || 'TEMPORADA 8';
const DEFAULT_PRF_SEASON = process.env.DEFAULT_PRF_SEASON || 'TEMPORADA 1';
const DEFAULT_MATCHWEEK = process.env.DEFAULT_MATCHWEEK || 'RODADA 1';
const CLUBS_DIR = path.join(__dirname, 'assets', 'clubs');
const UTSD_LOGO_PATH = path.join(__dirname, 'assets', 'utsd-logo.png');
const PRF_LOGO_PATH = path.join(__dirname, 'assets', 'prf-logo.png');

// Permissões mínimas: View Channels (1024) + Send Messages (2048) + Embed Links (16384) + Attach Files (32768)
const INVITE_PERMISSIONS = '52224';

function normalizeText(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function slugifyTeam(name) {
  return normalizeText(name)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function findClub(query) {
  const q = normalizeText(query);
  if (!q) return null;
  return (
    CLUBS.find((c) => normalizeText(c.code) === q) ||
    CLUBS.find((c) => normalizeText(c.name) === q) ||
    CLUBS.find((c) => normalizeText(c.shortName) === q) ||
    CLUBS.find((c) => slugifyTeam(c.name) === slugifyTeam(q)) ||
    null
  );
}

function getTeamInitials(name) {
  const words = String(name ?? '')
    .trim()
    .toUpperCase()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return 'FC';
  if (words.length === 1) return words[0].slice(0, 3);
  return words
    .slice(0, 3)
    .map((w) => w[0])
    .join('');
}

function createPlaceholderCrestDataUri(teamName, accentHex) {
  const initials = escapeXml(getTeamInitials(teamName));
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 184 184">
    <path d="M92 12 L156 38 V96 C156 135 129 161 92 173 C55 161 28 135 28 96 V38 Z"
          fill="#0B101D" stroke="#FFFFFF" stroke-width="5.5"/>
    <path d="M92 24 L145 46 V95 C145 127 123 149 92 160 C61 149 39 127 39 95 V46 Z"
          fill="none" stroke="${accentHex}" stroke-width="4"/>
    <text x="92" y="106" text-anchor="middle"
          font-family="Barlow Condensed" font-weight="800" font-size="44"
          letter-spacing="2" fill="#FFFFFF">${initials}</text>
  </svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
}

function resolveClubLogo(teamInput, logoAttachment, fallbackAccent) {
  if (logoAttachment?.url) {
    return {
      name: (findClub(teamInput)?.name || teamInput).toUpperCase(),
      logoPath: logoAttachment.url,
    };
  }

  const matched = findClub(teamInput);
  if (matched) {
    const verifiedPath = path.join(CLUBS_DIR, `${matched.code.toLowerCase()}.png`);
    if (fs.existsSync(verifiedPath)) {
      return { name: matched.name, logoPath: verifiedPath };
    }
  }

  const slug = slugifyTeam(teamInput);
  for (const ext of ['.png', '.jpg', '.jpeg', '.webp', '.svg']) {
    const filePath = path.join(CLUBS_DIR, `${slug}${ext}`);
    if (fs.existsSync(filePath)) {
      return { name: String(teamInput).trim().toUpperCase(), logoPath: filePath };
    }
  }

  return {
    name: String(teamInput).trim().toUpperCase(),
    logoPath: createPlaceholderCrestDataUri(teamInput, fallbackAccent),
  };
}

function minuteSortKey(min) {
  const m = String(min ?? '').match(/^(\d+)(?:\+(\d+))?$/);
  if (!m) return 9999;
  return Number(m[1]) + (m[2] ? Number(m[2]) * 0.01 : 0);
}

/**
 * Agrupa múltiplos gols do mesmo jogador em uma única linha ordenada cronologicamente.
 * Aceita: "Hulk 9, Hulk 58", "Hulk 9 58", "Hulk (9, 58, 90+2)" e "18' Flaco López".
 */
function parseScorers(raw) {
  if (!raw || !String(raw).trim()) return [];

  const entries = [];
  let current = '';
  let parenDepth = 0;
  for (const ch of String(raw)) {
    if (ch === '(') parenDepth += 1;
    else if (ch === ')' && parenDepth > 0) parenDepth -= 1;

    if (parenDepth === 0 && (ch === ',' || ch === ';' || ch === '|' || ch === '\n')) {
      if (current.trim()) entries.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim()) entries.push(current.trim());

  const grouped = new Map();
  const addGoal = (name, mins) => {
    const cleanName = String(name ?? '').trim();
    if (!cleanName) return;
    const key = normalizeText(cleanName);
    if (!grouped.has(key)) {
      grouped.set(key, { name: cleanName, minutes: [] });
    }
    const target = grouped.get(key);
    for (const min of mins) {
      const cleanMin = String(min ?? '').replace(/'/g, '').trim();
      if (cleanMin) target.minutes.push(cleanMin);
    }
  };

  for (const entry of entries) {
    const parenMatch = entry.match(/^(.+?)\s*\(([\d+\s',]+)\)$/);
    if (parenMatch) {
      addGoal(parenMatch[1], parenMatch[2].match(/\d+(?:\+\d+)?/g) || []);
      continue;
    }

    const endMultiMatch = entry.match(/^(.+?)\s+((?:\d+(?:\+\d+)?'?\s*)+)$/);
    if (endMultiMatch) {
      addGoal(endMultiMatch[1], endMultiMatch[2].match(/\d+(?:\+\d+)?/g) || []);
      continue;
    }

    const startMatch = entry.match(/^\(?(\d+(?:\+\d+)?)'?\)?\s+(.+)$/);
    if (startMatch) {
      addGoal(startMatch[2], [startMatch[1]]);
      continue;
    }

    addGoal(entry, []);
  }

  return Array.from(grouped.values()).map(({ name, minutes }) => ({
    name,
    minute: [...minutes]
      .sort((a, b) => minuteSortKey(a) - minuteSortKey(b))
      .map((m) => `${m}'`)
      .join(', '),
  }));
}

function addPosterOptions(builder, defaultSeason) {
  return builder
    .addStringOption((opt) =>
      opt
        .setName('time_a')
        .setDescription('Selecione o Time A (digite nome, sigla ou liga para filtrar)')
        .setAutocomplete(true)
        .setRequired(true)
    )
    .addStringOption((opt) =>
      opt
        .setName('time_b')
        .setDescription('Selecione o Time B (digite nome, sigla ou liga para filtrar)')
        .setAutocomplete(true)
        .setRequired(true)
    )
    .addIntegerOption((opt) =>
      opt.setName('placar_a').setDescription('Gols do Time A').setMinValue(0).setMaxValue(99).setRequired(true)
    )
    .addIntegerOption((opt) =>
      opt.setName('placar_b').setDescription('Gols do Time B').setMinValue(0).setMaxValue(99).setRequired(true)
    )
    .addAttachmentOption((opt) =>
      opt.setName('foto').setDescription('Foto de fundo da partida (PNG, JPG ou WebP)').setRequired(true)
    )
    .addStringOption((opt) =>
      opt
        .setName('gols_a')
        .setDescription('Ex: Hulk 9 58, Paulinho 61 (ou repita: Hulk 9, Hulk 58)')
        .setRequired(false)
    )
    .addStringOption((opt) =>
      opt
        .setName('gols_b')
        .setDescription('Ex: Mbappé 12 45+2 88')
        .setRequired(false)
    )
    .addStringOption((opt) =>
      opt.setName('temporada').setDescription(`Ex: ${defaultSeason}`).setRequired(false)
    )
    .addStringOption((opt) =>
      opt.setName('rodada').setDescription(`Ex: ${DEFAULT_MATCHWEEK}`).setRequired(false)
    )
    .addStringOption((opt) =>
      opt.setName('status').setDescription('Texto do selo (padrão: FIM DE JOGO)').setRequired(false)
    )
    .addStringOption((opt) =>
      opt
        .setName('formato')
        .setDescription('Escolha receber PNG, SVG ou ambos')
        .addChoices(
          { name: 'PNG (padrão)', value: 'png' },
          { name: 'SVG (arquivo vetorial)', value: 'svg' },
          { name: 'PNG + SVG', value: 'ambos' }
        )
        .setRequired(false)
    )
    .addAttachmentOption((opt) =>
      opt.setName('logo_a').setDescription('Escudo customizado do Time A (opcional)').setRequired(false)
    )
    .addAttachmentOption((opt) =>
      opt.setName('logo_b').setDescription('Escudo customizado do Time B (opcional)').setRequired(false)
    );
}

function buildCommands() {
  const resultado = addPosterOptions(
    new SlashCommandBuilder()
      .setName('resultado')
      .setDescription('Gera o pôster/SVG de Fim de Jogo da UTSD — Bege & Azul (1600x1200)'),
    DEFAULT_UTSD_SEASON
  );

  const prf = addPosterOptions(
    new SlashCommandBuilder()
      .setName('prf')
      .setDescription('Gera o pôster/SVG de Fim de Jogo da PRF — Preto & Limão (1600x1200)'),
    DEFAULT_PRF_SEASON
  );

  const times = new SlashCommandBuilder()
    .setName('times')
    .setDescription('Mostra todos os 32 times cadastrados com os escudos oficiais');

  return [resultado.toJSON(), prf.toJSON(), times.toJSON()];
}

function formatRssMb() {
  const mb = process.memoryUsage().rss / (1024 * 1024);
  return `${mb.toFixed(1)} MB`;
}

// Cliente Discord ultra-enxuto: zero cache de mensagens, membros, usuários, reações, voz, emojis, etc.
const client = new Client({
  intents: [GatewayIntentBits.Guilds],
  makeCache: Options.cacheWithLimits({
    AutoModerationRuleManager: 0,
    BaseGuildEmojiManager: 0,
    GuildBanManager: 0,
    GuildEmojiManager: 0,
    GuildForumThreadManager: 0,
    GuildInviteManager: 0,
    GuildMemberManager: 0,
    GuildScheduledEventManager: 0,
    GuildStickerManager: 0,
    GuildTextThreadManager: 0,
    MessageManager: 0,
    PresenceManager: 0,
    ReactionManager: 0,
    ReactionUserManager: 0,
    StageInstanceManager: 0,
    ThreadManager: 0,
    ThreadMemberManager: 0,
    UserManager: 0,
    VoiceStateManager: 0,
  }),
  sweepers: {
    ...Options.DefaultSweeperSettings,
  },
});

client.once(Events.ClientReady, async (readyClient) => {
  const inviteUrl = `https://discord.com/oauth2/authorize?client_id=${readyClient.user.id}&permissions=${INVITE_PERMISSIONS}&scope=bot%20applications.commands`;
  console.log(`Bot online: ${readyClient.user.tag} (ID: ${readyClient.user.id}) | RAM RSS: ${formatRssMb()}`);
  console.log(`Times carregados: ${CLUBS.length} | Servidores: ${readyClient.guilds.cache.size}`);
  console.log(`Invite URL: ${inviteUrl}`);

  const commands = buildCommands();
  const rest = new REST({ version: '10' }).setToken(TOKEN);

  try {
    await rest.put(Routes.applicationCommands(readyClient.user.id), { body: commands });
    console.log('Comandos globais /resultado, /prf e /times registrados.');

    for (const guild of readyClient.guilds.cache.values()) {
      await rest.put(Routes.applicationGuildCommands(readyClient.user.id, guild.id), { body: commands });
      console.log(`Comandos sincronizados no servidor: ${guild.name}`);
    }
  } catch (err) {
    console.error('Erro ao registrar comandos slash:', err.message);
  }
});

client.on(Events.GuildCreate, async (guild) => {
  try {
    const rest = new REST({ version: '10' }).setToken(TOKEN);
    await rest.put(Routes.applicationGuildCommands(client.user.id, guild.id), { body: buildCommands() });
    console.log(`Novo servidor conectado e comandos sincronizados: ${guild.name}`);
  } catch (err) {
    console.error(`Erro ao sincronizar comandos no servidor ${guild.name}:`, err.message);
  }
});

client.on(Events.InteractionCreate, async (interaction) => {
  if (interaction.isAutocomplete()) {
    if (interaction.commandName !== 'resultado' && interaction.commandName !== 'prf') return;
    const focused = interaction.options.getFocused(true);
    if (focused.name !== 'time_a' && focused.name !== 'time_b') return;

    const q = normalizeText(focused.value);
    const filtered = q
      ? CLUBS.filter(
          (c) =>
            normalizeText(c.name).includes(q) ||
            normalizeText(c.shortName).includes(q) ||
            normalizeText(c.code).includes(q) ||
            normalizeText(c.league).includes(q)
        )
      : CLUBS;

    await interaction.respond(
      filtered.slice(0, 25).map((c) => ({
        name: `${c.shortName} (${c.code}) — ${c.league}`.slice(0, 100),
        value: c.code,
      }))
    );
    return;
  }

  if (!interaction.isChatInputCommand()) return;

  if (interaction.commandName === 'times') {
    const leagues = ['Premier League', 'La Liga', 'Serie A TIM', 'Ligue 1'];
    const embed = new EmbedBuilder()
      .setTitle('Times cadastrados (32 clubes)')
      .setColor(0x0843e8)
      .setDescription('Use `/resultado` (UTSD) ou `/prf` (PRF) e selecione pelo menu de `time_a` e `time_b`.');

    for (const league of leagues) {
      const list = CLUBS.filter((c) => c.league === league)
        .map((c) => `<:${c.code}:${c.emojiId}> **${c.shortName}** (\`${c.code}\`)`)
        .join('\n');
      embed.addFields({ name: league, value: list, inline: true });
    }

    await interaction.reply({ embeds: [embed], ephemeral: true });
    return;
  }

  if (interaction.commandName !== 'resultado' && interaction.commandName !== 'prf') return;

  const foto = interaction.options.getAttachment('foto', true);
  if (foto.contentType && !foto.contentType.startsWith('image/')) {
    await interaction.reply({
      content: 'O arquivo enviado em `foto` precisa ser uma imagem (PNG, JPG ou WebP).',
      ephemeral: true,
    });
    return;
  }

  await interaction.deferReply();

  try {
    const isPrf = interaction.commandName === 'prf';
    const teamAInput = interaction.options.getString('time_a', true);
    const teamBInput = interaction.options.getString('time_b', true);
    const scoreA = interaction.options.getInteger('placar_a', true);
    const scoreB = interaction.options.getInteger('placar_b', true);
    const rawGoalsA = interaction.options.getString('gols_a') || '';
    const rawGoalsB = interaction.options.getString('gols_b') || '';
    const season =
      interaction.options.getString('temporada') ||
      (isPrf ? DEFAULT_PRF_SEASON : DEFAULT_UTSD_SEASON);
    const matchweek = interaction.options.getString('rodada') || DEFAULT_MATCHWEEK;
    const statusLabel = interaction.options.getString('status') || 'FIM DE JOGO';
    const formato = interaction.options.getString('formato') || 'png';
    const logoAAtt = interaction.options.getAttachment('logo_a');
    const logoBAtt = interaction.options.getAttachment('logo_b');

    const teamA = resolveClubLogo(teamAInput, logoAAtt, isPrf ? '#C8FF00' : '#0843E8');
    const teamB = resolveClubLogo(teamBInput, logoBAtt, isPrf ? '#FFFFFF' : '#FBE090');

    const { pngBuffer, svgMarkup } = await renderPoster(
      {
        theme: isPrf ? 'prf' : 'utsd',
        teamA,
        teamB,
        scoreA,
        scoreB,
        scorersA: parseScorers(rawGoalsA),
        scorersB: parseScorers(rawGoalsB),
        season,
        matchweek,
        statusLabel,
        bgImageUrl: foto.url,
        leagueLogoPath: isPrf ? PRF_LOGO_PATH : UTSD_LOGO_PATH,
      },
      formato
    );

    const prefix = isPrf ? 'prf' : 'utsd';
    const slugA = slugifyTeam(teamA.name) || 'time-a';
    const slugB = slugifyTeam(teamB.name) || 'time-b';
    const files = [];

    if (pngBuffer) {
      files.push(new AttachmentBuilder(pngBuffer, { name: `${prefix}-${slugA}-x-${slugB}.png` }));
    }
    if (svgMarkup) {
      files.push(new AttachmentBuilder(Buffer.from(svgMarkup, 'utf8'), { name: `${prefix}-${slugA}-x-${slugB}.svg` }));
    }

    await interaction.editReply({ files });
  } catch (err) {
    console.error('Erro ao gerar pôster:', err.message);
    await interaction.editReply({
      content: 'Não foi possível gerar a arte agora. Verifique se a imagem de fundo é válida (máx. 8MB) e tente novamente.',
    });
  }
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    client.destroy();
    process.exit(0);
  });
}

client.login(TOKEN).catch((err) => {
  console.error('Falha ao conectar no Discord:', err.message);
  process.exit(1);
});
