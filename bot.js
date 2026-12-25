'use strict';

require('dotenv').config();

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const crypto = require('node:crypto');
const {
  Client,
  Events,
  GatewayIntentBits,
  Options,
  SlashCommandBuilder,
  AttachmentBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  ContainerBuilder,
  SectionBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  MessageFlags,
  REST,
  Routes,
} = require('discord.js');
const { renderPoster } = require('./posterGenerator');
const { CLUBS } = require('./clubs');
const { clubs: CLUB_EMOJI_IDS, ...UI_EMOJI_IDS } = require('./emojis.json');

const TOKEN = process.env.DISCORD_TOKEN;
if (!TOKEN) {
  console.error('Erro: DISCORD_TOKEN não definido no .env');
  process.exit(1);
}

const DEFAULT_SEASON = process.env.DEFAULT_SEASON || 'TEMPORADA 8';
const DEFAULT_MATCHWEEK = process.env.DEFAULT_MATCHWEEK || 'RODADA 1';
const CLUBS_DIR = path.join(__dirname, 'assets', 'clubs');
const UTSD_LOGO_PATH = path.join(__dirname, 'assets', 'utsd-logo.png');

// Identidade visual do bot Mural (extraída da logo oficial)
const MURAL_CORAL = 0xf86050;
const MURAL_PEACH = 0xf8d0c8;
const INVITE_PERMISSIONS = '52224';

// Emojis personalizados criados diretamente no app Mural (Iconify + barra de progresso + 32 clubes)
const E = Object.freeze(
  Object.fromEntries(Object.entries(UI_EMOJI_IDS).map(([name, id]) => [name, `<:${name}:${id}>`]))
);

const LEAGUES = ['Premier League', 'La Liga', 'Serie A TIM', 'Ligue 1'];

// Sessões leves persistidas em disco (somente texto/URLs, TTL 60 min, máx. 40 simultâneas)
const SESSIONS_FILE = path.join(__dirname, 'sessions.json');
const SESSION_TTL_MS = 60 * 60 * 1000;
const MAX_SESSIONS = 40;
const sessions = new Map();

function loadSessions() {
  try {
    if (!fs.existsSync(SESSIONS_FILE)) return;
    const raw = JSON.parse(fs.readFileSync(SESSIONS_FILE, 'utf8'));
    const now = Date.now();
    for (const [id, s] of Object.entries(raw || {})) {
      if (s && now - s.createdAt <= SESSION_TTL_MS) {
        sessions.set(id, s);
      }
    }
  } catch {
    // Se corrompido, inicia limpo
  }
}

function saveSessions() {
  try {
    const obj = Object.fromEntries(sessions.entries());
    fs.writeFileSync(SESSIONS_FILE, JSON.stringify(obj));
  } catch {
    // Ignora falha pontual de disco para não derrubar interação
  }
}

loadSessions();

function createSession(userId, photoUrl) {
  cleanupSessions();
  if (sessions.size >= MAX_SESSIONS) {
    const oldestKey = sessions.keys().next().value;
    if (oldestKey) sessions.delete(oldestKey);
  }
  const id = crypto.randomBytes(4).toString('hex');
  const session = {
    id,
    userId,
    photoUrl,
    step: 1,
    leagueA: 'Premier League',
    leagueB: 'La Liga',
    teamACode: null,
    teamBCode: null,
    scoreA: 0,
    scoreB: 0,
    rawGoalsA: '',
    rawGoalsB: '',
    season: DEFAULT_SEASON,
    matchweek: DEFAULT_MATCHWEEK,
    createdAt: Date.now(),
  };
  sessions.set(id, session);
  saveSessions();
  return session;
}

function getSession(id, userId) {
  const s = sessions.get(id);
  if (!s) return null;
  if (Date.now() - s.createdAt > SESSION_TTL_MS) {
    sessions.delete(id);
    saveSessions();
    return null;
  }
  if (s.userId !== userId) return null;
  s.createdAt = Date.now();
  return s;
}

function cleanupSessions() {
  const now = Date.now();
  let changed = false;
  for (const [id, s] of sessions.entries()) {
    if (now - s.createdAt > SESSION_TTL_MS) {
      sessions.delete(id);
      changed = true;
    }
  }
  if (changed) saveSessions();
}

setInterval(cleanupSessions, 10 * 60 * 1000).unref();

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

function getClub(code) {
  return CLUBS.find((c) => c.code === code) || null;
}

function getClubEmojiObject(club) {
  const appId = club ? CLUB_EMOJI_IDS[club.code] : null;
  return appId ? { id: appId, name: `club_${club.code.toLowerCase()}` } : undefined;
}

function clubEmoji(club) {
  const obj = getClubEmojiObject(club);
  return obj ? `<:${obj.name}:${obj.id}>` : E.m_shield;
}

function clubLogoPath(club) {
  return path.join(CLUBS_DIR, `${club.code.toLowerCase()}.png`);
}

function minuteSortKey(min) {
  const m = String(min ?? '').match(/^(\d+)(?:\+(\d+))?$/);
  if (!m) return 9999;
  return Number(m[1]) + (m[2] ? Number(m[2]) * 0.01 : 0);
}

/**
 * Agrupa múltiplos gols do mesmo jogador em ordem cronológica.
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
    if (!grouped.has(key)) grouped.set(key, { name: cleanName, minutes: [] });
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

function parseScoreString(raw) {
  const m = String(raw ?? '').trim().match(/^(\d{1,2})\s*[xX×:\-]\s*(\d{1,2})$/);
  if (!m) return null;
  return { scoreA: Number(m[1]), scoreB: Number(m[2]) };
}

/**
 * Monta a barra de progresso visual (6 segmentos contínuos) com os emojis próprios do Mural.
 */
function progressBar(step, total = 3) {
  const segments = 6;
  const filled = Math.max(1, Math.min(segments, Math.round((step / total) * segments)));
  const icons = [];
  for (let i = 0; i < segments; i += 1) {
    const on = i < filled;
    if (i === 0) icons.push(on ? E.m_bar_l_on : E.m_bar_l_off);
    else if (i === segments - 1) icons.push(on ? E.m_bar_r_on : E.m_bar_r_off);
    else icons.push(on ? E.m_bar_m_on : E.m_bar_m_off);
  }
  const label = step >= total ? 'Pronto' : `Etapa ${step}/${total}`;
  return `${icons.join('')}  \`${label}\``;
}

function formatScorersInline(scorers) {
  if (!scorers.length) return '*— nenhum gol registrado*';
  return scorers.map((s) => `${E.m_ball} **${s.name}** \`${s.minute || '—'}\``).join('\n');
}

function buildStep1View(session) {
  const teamA = getClub(session.teamACode);
  const teamB = getClub(session.teamBCode);
  const ready = Boolean(teamA && teamB);

  const container = new ContainerBuilder()
    .setAccentColor(MURAL_CORAL)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `## ${E.m_shield}  Mural · Novo Placar\n` +
          `${progressBar(1, 3)}\n` +
          `> Escolha os dois times para começar.`
      )
    )
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small))
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `**Casa:** ${teamA ? `${clubEmoji(teamA)} **${teamA.shortName}**` : '`selecione abaixo`'}\n` +
          `**Fora:** ${teamB ? `${clubEmoji(teamB)} **${teamB.shortName}**` : '`selecione abaixo`'}`
      )
    )
    .addSeparatorComponents(new SeparatorBuilder().setDivider(false).setSpacing(SeparatorSpacingSize.Small));

  // Seletor de liga para filtrar rapidamente (evita poluir com 32 itens)
  const leagueSelect = new StringSelectMenuBuilder()
    .setCustomId(`mural:league:${session.id}`)
    .setPlaceholder(`Liga: ${session.leagueA} / ${session.leagueB} (clique para filtrar)`)
    .addOptions(
      LEAGUES.map((lg) => ({
        label: lg,
        value: lg,
        description: `Mostrar clubes da ${lg}`,
        emoji: { id: UI_EMOJI_IDS.m_trophy, name: 'm_trophy' },
      }))
    );

  const clubsA = CLUBS.filter((c) => c.league === session.leagueA);
  const selectA = new StringSelectMenuBuilder()
    .setCustomId(`mural:teamA:${session.id}`)
    .setPlaceholder(`Time da casa (${session.leagueA})`)
    .addOptions(
      clubsA.map((c) => ({
        label: c.shortName,
        value: c.code,
        description: `${c.code} · ${c.league}`,
        emoji: getClubEmojiObject(c),
        default: session.teamACode === c.code,
      }))
    );

  const clubsB = CLUBS.filter((c) => c.league === session.leagueB);
  const selectB = new StringSelectMenuBuilder()
    .setCustomId(`mural:teamB:${session.id}`)
    .setPlaceholder(`Time de fora (${session.leagueB})`)
    .addOptions(
      clubsB.map((c) => ({
        label: c.shortName,
        value: c.code,
        description: `${c.code} · ${c.league}`,
        emoji: getClubEmojiObject(c),
        default: session.teamBCode === c.code,
      }))
    );

  const buttons = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`mural:swap:${session.id}`)
      .setLabel('Alternar ligas')
      .setEmoji({ id: UI_EMOJI_IDS.m_trophy, name: 'm_trophy' })
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`mural:to2:${session.id}`)
      .setLabel('Próximo')
      .setEmoji({ id: UI_EMOJI_IDS.m_next, name: 'm_next' })
      .setStyle(ButtonStyle.Primary)
      .setDisabled(!ready)
  );

  container
    .addActionRowComponents(new ActionRowBuilder().addComponents(leagueSelect))
    .addActionRowComponents(new ActionRowBuilder().addComponents(selectA))
    .addActionRowComponents(new ActionRowBuilder().addComponents(selectB))
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small))
    .addActionRowComponents(buttons);

  return [container];
}

function buildStep2View(session) {
  const teamA = getClub(session.teamACode);
  const teamB = getClub(session.teamBCode);
  const scorersA = parseScorers(session.rawGoalsA);
  const scorersB = parseScorers(session.rawGoalsB);

  const container = new ContainerBuilder()
    .setAccentColor(MURAL_CORAL)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `## ${E.m_edit}  Mural · Placar e Gols\n` +
          `${progressBar(2, 3)}`
      )
    )
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small))
    .addSectionComponents(
      new SectionBuilder()
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            `### ${clubEmoji(teamA)} ${teamA.shortName}   **${session.scoreA} × ${session.scoreB}**   ${teamB.shortName} ${clubEmoji(teamB)}\n` +
              `-# ${E.m_calendar}  ${session.season.toUpperCase()}  •  ${session.matchweek.toUpperCase()}`
          )
        )
        .setButtonAccessory(
          new ButtonBuilder()
            .setCustomId(`mural:modal:${session.id}`)
            .setLabel('Editar dados')
            .setEmoji({ id: UI_EMOJI_IDS.m_edit, name: 'm_edit' })
            .setStyle(ButtonStyle.Secondary)
        )
    )
    .addSeparatorComponents(new SeparatorBuilder().setDivider(false).setSpacing(SeparatorSpacingSize.Small))
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `**${teamA.shortName}**\n${formatScorersInline(scorersA)}\n\n` +
          `**${teamB.shortName}**\n${formatScorersInline(scorersB)}`
      )
    )
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small))
    .addActionRowComponents(
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(`mural:to1:${session.id}`)
          .setLabel('Voltar')
          .setEmoji({ id: UI_EMOJI_IDS.m_back, name: 'm_back' })
          .setStyle(ButtonStyle.Secondary),
        new ButtonBuilder()
          .setCustomId(`mural:generate:${session.id}`)
          .setLabel('Gerar arte')
          .setEmoji({ id: UI_EMOJI_IDS.m_sparkles, name: 'm_sparkles' })
          .setStyle(ButtonStyle.Success)
      )
    );

  return [container];
}

function buildStep3View(session, attachmentName, isPublic = false) {
  const teamA = getClub(session.teamACode);
  const teamB = getClub(session.teamBCode);

  const container = new ContainerBuilder()
    .setAccentColor(MURAL_CORAL)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        (isPublic
          ? `### ${clubEmoji(teamA)} ${teamA.shortName}   **${session.scoreA} × ${session.scoreB}**   ${teamB.shortName} ${clubEmoji(teamB)}\n` +
            `-# ${E.m_calendar}  ${session.season.toUpperCase()}  •  ${session.matchweek.toUpperCase()}  ·  Gerado por **Mural**`
          : `## ${E.m_check}  Mural · Arte Pronta!\n` +
            `${progressBar(3, 3)}\n` +
            `> ${clubEmoji(teamA)} **${teamA.shortName}** \`${session.scoreA} × ${session.scoreB}\` **${teamB.shortName}** ${clubEmoji(teamB)}  ·  ${E.m_calendar} ${session.season.toUpperCase()} • ${session.matchweek.toUpperCase()}`)
      )
    )
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small))
    .addMediaGalleryComponents(
      new MediaGalleryBuilder().addItems(
        new MediaGalleryItemBuilder()
          .setURL(`attachment://${attachmentName}`)
          .setDescription(`${teamA.name} ${session.scoreA} x ${session.scoreB} ${teamB.name}`)
      )
    );

  if (!isPublic) {
    container
      .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small))
      .addActionRowComponents(
        new ActionRowBuilder().addComponents(
          new ButtonBuilder()
            .setCustomId(`mural:publish:${session.id}`)
            .setLabel('Publicar')
            .setEmoji({ id: UI_EMOJI_IDS.m_send, name: 'm_send' })
            .setStyle(ButtonStyle.Success),
          new ButtonBuilder()
            .setCustomId(`mural:svg:${session.id}`)
            .setLabel('Baixar SVG')
            .setEmoji({ id: UI_EMOJI_IDS.m_download, name: 'm_download' })
            .setStyle(ButtonStyle.Secondary),
          new ButtonBuilder()
            .setCustomId(`mural:to2:${session.id}`)
            .setLabel('Editar placar')
            .setEmoji({ id: UI_EMOJI_IDS.m_edit, name: 'm_edit' })
            .setStyle(ButtonStyle.Secondary),
          new ButtonBuilder()
            .setCustomId(`mural:to1:${session.id}`)
            .setLabel('Trocar times')
            .setEmoji({ id: UI_EMOJI_IDS.m_shield, name: 'm_shield' })
            .setStyle(ButtonStyle.Secondary)
        )
      );
  }

  return [container];
}

function buildClubsDirectoryView() {
  const container = new ContainerBuilder()
    .setAccentColor(MURAL_CORAL)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `## ${E.m_trophy}  Clubes da UTSD\n` +
          `> ${CLUBS.length} escudos oficiais prontos para usar no \`/placar\`.`
      )
    )
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));

  for (let i = 0; i < LEAGUES.length; i += 1) {
    const league = LEAGUES[i];
    const items = CLUBS.filter((c) => c.league === league)
      .map((c) => `${clubEmoji(c)} **${c.shortName}**`)
      .join('  ·  ');

    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`**${league}**\n${items}`)
    );

    if (i < LEAGUES.length - 1) {
      container.addSeparatorComponents(new SeparatorBuilder().setDivider(false).setSpacing(SeparatorSpacingSize.Small));
    }
  }

  return [container];
}

function buildScoreModal(session) {
  const teamA = getClub(session.teamACode);
  const teamB = getClub(session.teamBCode);

  return new ModalBuilder()
    .setCustomId(`mural:scoremodal:${session.id}`)
    .setTitle('Placar e Gols')
    .addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('score')
          .setLabel('Placar (ex: 3x1)')
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
          .setValue(`${session.scoreA}x${session.scoreB}`)
          .setPlaceholder('3x1')
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('goals_a')
          .setLabel(`Gols · ${teamA.shortName} (ex: Haaland 18 64)`)
          .setStyle(TextInputStyle.Short)
          .setRequired(false)
          .setValue(session.rawGoalsA)
          .setPlaceholder('Mbappé 18 64, Vini Jr 82')
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('goals_b')
          .setLabel(`Gols · ${teamB.shortName} (opcional)`)
          .setStyle(TextInputStyle.Short)
          .setRequired(false)
          .setValue(session.rawGoalsB)
          .setPlaceholder('Yamal 41')
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('season')
          .setLabel('Temporada')
          .setStyle(TextInputStyle.Short)
          .setRequired(false)
          .setValue(session.season)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('matchweek')
          .setLabel('Rodada')
          .setStyle(TextInputStyle.Short)
          .setRequired(false)
          .setValue(session.matchweek)
      )
    );
}

function buildCommands() {
  const placar = new SlashCommandBuilder()
    .setName('placar')
    .setDescription('Cria o placar da UTSD passo a passo')
    .addAttachmentOption((opt) =>
      opt.setName('foto').setDescription('Foto de fundo do jogo').setRequired(true)
    );

  const times = new SlashCommandBuilder()
    .setName('times')
    .setDescription('Lista os 32 clubes disponíveis');

  return [placar.toJSON(), times.toJSON()];
}

function formatRssMb() {
  return `${(process.memoryUsage().rss / (1024 * 1024)).toFixed(1)} MB`;
}

async function generateSessionResult(session, formato = 'png') {
  const teamA = getClub(session.teamACode);
  const teamB = getClub(session.teamBCode);
  return renderPoster(
    {
      teamA: { name: teamA.name, logoPath: clubLogoPath(teamA) },
      teamB: { name: teamB.name, logoPath: clubLogoPath(teamB) },
      scoreA: session.scoreA,
      scoreB: session.scoreB,
      scorersA: parseScorers(session.rawGoalsA),
      scorersB: parseScorers(session.rawGoalsB),
      season: session.season,
      matchweek: session.matchweek,
      bgImageUrl: session.photoUrl,
      leagueLogoPath: UTSD_LOGO_PATH,
    },
    formato
  );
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

async function syncGuildOnlyCommands(readyClient) {
  const commands = buildCommands();
  const rest = new REST({ version: '10' }).setToken(TOKEN);

  // Limpa comandos globais antigos para eliminar duplicados definitivamente
  await rest.put(Routes.applicationCommands(readyClient.user.id), { body: [] });
  console.log('Comandos globais antigos removidos (zero duplicados).');

  for (const guild of readyClient.guilds.cache.values()) {
    await rest.put(Routes.applicationGuildCommands(readyClient.user.id, guild.id), { body: commands });
    console.log(`Comandos sincronizados (${guild.name}): /placar, /times`);
  }
}

client.once(Events.ClientReady, async (readyClient) => {
  const inviteUrl = `https://discord.com/oauth2/authorize?client_id=${readyClient.user.id}&permissions=${INVITE_PERMISSIONS}&scope=bot%20applications.commands`;
  console.log(`Mural online: ${readyClient.user.tag} (ID: ${readyClient.user.id}) | RAM RSS: ${formatRssMb()}`);
  console.log(`Clubes: ${CLUBS.length} | Emojis: ${Object.keys(UI_EMOJI_IDS).length + Object.keys(CLUB_EMOJI_IDS).length} | Servidores: ${readyClient.guilds.cache.size}`);
  console.log(`Invite URL: ${inviteUrl}`);

  try {
    await syncGuildOnlyCommands(readyClient);
  } catch (err) {
    console.error('Erro ao sincronizar comandos:', err.message);
  }
});

client.on(Events.GuildCreate, async (guild) => {
  try {
    const rest = new REST({ version: '10' }).setToken(TOKEN);
    await rest.put(Routes.applicationGuildCommands(client.user.id, guild.id), { body: buildCommands() });
    console.log(`Novo servidor sincronizado: ${guild.name}`);
  } catch (err) {
    console.error(`Erro ao sincronizar ${guild.name}:`, err.message);
  }
});

function expiredContainer() {
  return [
    new ContainerBuilder()
      .setAccentColor(MURAL_PEACH)
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `${E.m_image}  Esta sessão expirou. Use \`/placar\` novamente para criar uma nova arte.`
        )
      ),
  ];
}

client.on(Events.InteractionCreate, async (interaction) => {
  try {
    // ── Slash commands ──────────────────────────────────────────────────────
    if (interaction.isChatInputCommand()) {
      if (interaction.commandName === 'times') {
        await interaction.reply({
          components: buildClubsDirectoryView(),
          flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
        });
        return;
      }

      if (interaction.commandName === 'placar') {
        const foto = interaction.options.getAttachment('foto', true);
        if (foto.contentType && !foto.contentType.startsWith('image/')) {
          await interaction.reply({
            components: [
              new ContainerBuilder()
                .setAccentColor(MURAL_CORAL)
                .addTextDisplayComponents(
                  new TextDisplayBuilder().setContent(`${E.m_image}  Envie uma imagem válida (PNG, JPG ou WebP).`)
                ),
            ],
            flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
          });
          return;
        }

        const session = createSession(interaction.user.id, foto.url);
        await interaction.reply({
          components: buildStep1View(session),
          flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
        });
        return;
      }
      return;
    }

    // ── Select menus ────────────────────────────────────────────────────────
    if (interaction.isStringSelectMenu() && interaction.customId.startsWith('mural:')) {
      const [, action, sid] = interaction.customId.split(':');
      const session = getSession(sid, interaction.user.id);
      if (!session) {
        await interaction.update({ components: expiredContainer(), flags: MessageFlags.IsComponentsV2 });
        return;
      }

      const value = interaction.values[0];
      if (action === 'league') {
        session.leagueA = value;
        session.leagueB = value;
      } else if (action === 'teamA') {
        session.teamACode = value;
      } else if (action === 'teamB') {
        session.teamBCode = value;
      }
      saveSessions();

      await interaction.update({
        components: buildStep1View(session),
        flags: MessageFlags.IsComponentsV2,
      });
      return;
    }

    // ── Buttons ─────────────────────────────────────────────────────────────
    if (interaction.isButton() && interaction.customId.startsWith('mural:')) {
      const [, action, sid] = interaction.customId.split(':');
      const session = getSession(sid, interaction.user.id);
      if (!session) {
        await interaction.update({ components: expiredContainer(), flags: MessageFlags.IsComponentsV2 });
        return;
      }

      if (action === 'swap') {
        const idxA = (LEAGUES.indexOf(session.leagueA) + 1) % LEAGUES.length;
        const idxB = (idxA + 1) % LEAGUES.length;
        session.leagueA = LEAGUES[idxA];
        session.leagueB = LEAGUES[idxB];
        await interaction.update({
          components: buildStep1View(session),
          flags: MessageFlags.IsComponentsV2,
        });
        return;
      }

      if (action === 'to1') {
        session.step = 1;
        await interaction.update({
          components: buildStep1View(session),
          attachments: [],
          flags: MessageFlags.IsComponentsV2,
        });
        return;
      }

      if (action === 'to2') {
        session.step = 2;
        await interaction.update({
          components: buildStep2View(session),
          attachments: [],
          flags: MessageFlags.IsComponentsV2,
        });
        return;
      }

      if (action === 'modal') {
        await interaction.showModal(buildScoreModal(session));
        return;
      }

      if (action === 'generate') {
        await interaction.deferUpdate();
        const { pngBuffer } = await generateSessionResult(session, 'png');
        const teamA = getClub(session.teamACode);
        const teamB = getClub(session.teamBCode);
        const fileName = `mural-${slugifyTeam(teamA.shortName)}-${slugifyTeam(teamB.shortName)}.png`;
        session.step = 3;

        await interaction.editReply({
          components: buildStep3View(session, fileName, false),
          files: [new AttachmentBuilder(pngBuffer, { name: fileName })],
          attachments: [],
          flags: MessageFlags.IsComponentsV2,
        });
        return;
      }

      if (action === 'svg') {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const { svgMarkup } = await generateSessionResult(session, 'svg');
        const teamA = getClub(session.teamACode);
        const teamB = getClub(session.teamBCode);
        const fileName = `mural-${slugifyTeam(teamA.shortName)}-${slugifyTeam(teamB.shortName)}.svg`;
        await interaction.editReply({
          content: `${E.m_download}  Arquivo vetorial pronto:`,
          files: [new AttachmentBuilder(Buffer.from(svgMarkup, 'utf8'), { name: fileName })],
        });
        return;
      }

      if (action === 'publish') {
        await interaction.deferUpdate();
        const { pngBuffer } = await generateSessionResult(session, 'png');
        const teamA = getClub(session.teamACode);
        const teamB = getClub(session.teamBCode);
        const fileName = `mural-${slugifyTeam(teamA.shortName)}-${slugifyTeam(teamB.shortName)}.png`;

        await interaction.channel.send({
          components: buildStep3View(session, fileName, true),
          files: [new AttachmentBuilder(pngBuffer, { name: fileName })],
          flags: MessageFlags.IsComponentsV2,
        });

        sessions.delete(session.id);
        saveSessions();
        await interaction.editReply({
          components: [
            new ContainerBuilder()
              .setAccentColor(MURAL_CORAL)
              .addTextDisplayComponents(
                new TextDisplayBuilder().setContent(
                  `${E.m_check}  **Placar publicado no canal!** Use \`/placar\` quando quiser criar outro.`
                )
              ),
          ],
          attachments: [],
          files: [],
          flags: MessageFlags.IsComponentsV2,
        });
        return;
      }
    }

    // ── Modal submit ────────────────────────────────────────────────────────
    if (interaction.isModalSubmit() && interaction.customId.startsWith('mural:scoremodal:')) {
      const sid = interaction.customId.split(':')[2];
      const session = getSession(sid, interaction.user.id);
      if (!session) {
        await interaction.reply({
          components: expiredContainer(),
          flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
        });
        return;
      }

      const parsed = parseScoreString(interaction.fields.getTextInputValue('score'));
      if (!parsed) {
        await interaction.reply({
          components: [
            new ContainerBuilder()
              .setAccentColor(MURAL_CORAL)
              .addTextDisplayComponents(
                new TextDisplayBuilder().setContent(`${E.m_edit}  Formato de placar inválido. Use algo como \`3x1\`.`)
              ),
          ],
          flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
        });
        return;
      }

      session.scoreA = parsed.scoreA;
      session.scoreB = parsed.scoreB;
      session.rawGoalsA = interaction.fields.getTextInputValue('goals_a').trim();
      session.rawGoalsB = interaction.fields.getTextInputValue('goals_b').trim();
      session.season = interaction.fields.getTextInputValue('season').trim() || DEFAULT_SEASON;
      session.matchweek = interaction.fields.getTextInputValue('matchweek').trim() || DEFAULT_MATCHWEEK;
      saveSessions();

      await interaction.update({
        components: buildStep2View(session),
        flags: MessageFlags.IsComponentsV2,
      });
    }
  } catch (err) {
    console.error('Erro na interação:', err.code || '', err.status || '', err.message);
    if (err.rawError) console.error('rawError:', JSON.stringify(err.rawError));
    const msg = {
      components: [
        new ContainerBuilder()
          .setAccentColor(MURAL_CORAL)
          .addTextDisplayComponents(
            new TextDisplayBuilder().setContent(
              `${E.m_image}  Ocorreu um erro ao processar. Verifique as permissões/imagem e tente novamente.`
            )
          ),
      ],
      flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
    };
    if (interaction.replied || interaction.deferred) {
      await interaction.followUp(msg).catch(() => {});
    } else {
      await interaction.reply(msg).catch(() => {});
    }
  }
});

const PORT = Number(process.env.PORT) || 3000;
const server = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(
    JSON.stringify({
      status: 'ok',
      bot: client.user?.tag || 'Mural',
      online: client.isReady(),
      uptime_s: Math.floor(process.uptime()),
      rss_mb: Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(1)),
    })
  );
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Health-check HTTP online na porta ${PORT}`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.close();
    client.destroy();
    process.exit(0);
  });
}

client.login(TOKEN).catch((err) => {
  console.error('Falha ao conectar no Discord:', err.message);
  server.close();
  process.exit(1);
});
