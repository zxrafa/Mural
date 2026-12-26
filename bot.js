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
  InteractionContextType,
  Options,
  PermissionFlagsBits,
  SlashCommandBuilder,
  AttachmentBuilder,
  MessageFlags,
  REST,
  Routes,
} = require('discord.js');
const { renderPoster } = require('./posterGenerator');
const { CLUBS } = require('./clubs');
const {
  MURAL_CORAL,
  MURAL_PEACH,
  UTSD_LOGO_PATH,
  UI_EMOJI_IDS,
  CLUB_EMOJI_IDS,
  E,
  slugifyTeam,
  getClub,
  clubLogoPath,
  parseScorers,
  parseScoreString,
  parseCustomId,
  recoverSessionFromMessage,
  buildStep1View,
  buildStep2View,
  buildStep3View,
  buildStep4View,
  buildSvgFileView,
  buildClubsDirectoryView,
  buildScoreModal,
  buildInfoContainer,
} = require('./wizard');

const TOKEN = process.env.DISCORD_TOKEN;
if (!TOKEN) {
  console.error('Erro: DISCORD_TOKEN não definido no .env');
  process.exit(1);
}

const DEFAULT_SEASON = process.env.DEFAULT_SEASON || 'TEMPORADA 8';
const DEFAULT_MATCHWEEK = process.env.DEFAULT_MATCHWEEK || 'RODADA 1';
const INVITE_PERMISSIONS = '52224';

// Sessões persistidas em disco (TTL 60 min, máx. 40). Se perder cache, recupera do próprio card!
const SESSIONS_FILE = path.join(__dirname, 'sessions.json');
const SESSION_TTL_MS = 60 * 60 * 1000;
const MAX_SESSIONS = 40;
const sessions = new Map();
let saveTimer = null;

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
    // Se arquivo corromper, inicia limpo (recuperação stateless continua funcionando)
  }
}

function serializeSessions() {
  return JSON.stringify(Object.fromEntries(sessions.entries()));
}

function saveSessions() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    fs.promises.writeFile(SESSIONS_FILE, serializeSessions()).catch(() => {});
  }, 150);
  saveTimer.unref?.();
}

function flushSessionsSync() {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  try {
    fs.writeFileSync(SESSIONS_FILE, serializeSessions());
  } catch {
    // Ignora falha pontual ao encerrar
  }
}

// Cache de 1 único slot (TTL 120s) para publicar instantaneamente sem re-renderizar o mesmo PNG
const RENDER_CACHE_TTL_MS = 2 * 60 * 1000;
let lastRenderCache = null;

function sessionRenderSignature(session) {
  return [
    session.id,
    session.photoUrl,
    session.teamACode,
    session.teamBCode,
    session.scoreA,
    session.scoreB,
    session.rawGoalsA,
    session.rawGoalsB,
    session.season,
    session.matchweek,
  ].join('|');
}

function clearRenderCache(sessionId = null) {
  if (!lastRenderCache) return;
  if (sessionId && lastRenderCache.sessionId !== sessionId) return;
  if (lastRenderCache.timer) clearTimeout(lastRenderCache.timer);
  lastRenderCache = null;
}

function setRenderCache(session, pngBuffer) {
  clearRenderCache();
  const timer = setTimeout(() => {
    lastRenderCache = null;
  }, RENDER_CACHE_TTL_MS);
  timer.unref?.();
  lastRenderCache = {
    sessionId: session.id,
    key: sessionRenderSignature(session),
    pngBuffer,
    timer,
  };
}

function getCachedRender(session) {
  if (!lastRenderCache) return null;
  if (lastRenderCache.key !== sessionRenderSignature(session)) return null;
  return lastRenderCache.pngBuffer;
}

loadSessions();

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
    leagueIdx: 0,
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

/**
 * Busca sessão na memória/disco; se ausente (reinício, redeploy ou múltiplas réplicas),
 * reconstrói automaticamente a partir do customId + Thumbnail/TextDisplay do próprio card!
 */
function resolveSession(parsed, userId, message) {
  if (!parsed) return null;
  const cached = sessions.get(parsed.sid);
  if (cached && cached.userId === userId && Date.now() - cached.createdAt <= SESSION_TTL_MS) {
    cached.createdAt = Date.now();
    return cached;
  }

  const recovered = recoverSessionFromMessage(parsed, userId, message, {
    season: DEFAULT_SEASON,
    matchweek: DEFAULT_MATCHWEEK,
  });
  if (!recovered) return null;

  sessions.set(recovered.id, recovered);
  saveSessions();
  return recovered;
}

function buildCommands() {
  const placar = new SlashCommandBuilder()
    .setName('placar')
    .setDescription('Cria o placar da UTSD passo a passo')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .setContexts(InteractionContextType.Guild)
    .addAttachmentOption((opt) =>
      opt.setName('foto').setDescription('Foto de fundo do jogo').setRequired(true)
    );

  const times = new SlashCommandBuilder()
    .setName('times')
    .setDescription('Lista os 32 clubes disponíveis')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .setContexts(InteractionContextType.Guild);

  return [placar.toJSON(), times.toJSON()];
}

function isAdminInteraction(interaction) {
  return Boolean(
    interaction.inGuild() &&
      interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)
  );
}

function formatRssMb() {
  return `${(process.memoryUsage().rss / (1024 * 1024)).toFixed(1)} MB`;
}

async function generateSessionResult(session, formato = 'png') {
  const teamA = getClub(session.teamACode);
  const teamB = getClub(session.teamBCode);
  if (!teamA || !teamB) {
    throw new Error('Selecione os dois times antes de gerar a arte.');
  }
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

// Cliente Discord ultra-enxuto: zero cache desnecessário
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

function expiredView() {
  return buildInfoContainer(
    E.m_image,
    'Esta sessão expirou. Use `/placar` novamente para criar uma nova arte.',
    MURAL_PEACH
  );
}

client.on(Events.InteractionCreate, async (interaction) => {
  try {
    // Bloqueio estrito: apenas Administradores podem usar comandos e interações do Mural
    if (!isAdminInteraction(interaction)) {
      const denied = {
        components: buildInfoContainer(
          E.m_shield,
          'Apenas **Administradores** podem usar os comandos do Mural.'
        ),
        flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
      };
      if (interaction.replied || interaction.deferred) {
        await interaction.followUp(denied).catch(() => {});
      } else {
        await interaction.reply(denied).catch(() => {});
      }
      return;
    }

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
            components: buildInfoContainer(E.m_image, 'Envie uma imagem válida (PNG, JPG ou WebP).'),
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
    if (interaction.isStringSelectMenu() && interaction.customId.startsWith('m:')) {
      const parsed = parseCustomId(interaction.customId);
      const session = resolveSession(parsed, interaction.user.id, interaction.message);
      if (!session) {
        await interaction.update({ components: expiredView(), flags: MessageFlags.IsComponentsV2 });
        return;
      }

      const selected = interaction.values[0];
      if (!getClub(selected)) {
        await interaction.update({
          components: buildInfoContainer(E.m_shield, 'Clube inválido. Tente novamente.'),
          flags: MessageFlags.IsComponentsV2,
        });
        return;
      }

      if (parsed.action === 'ta') {
        session.teamACode = selected;
        session.step = 2;
        clearRenderCache(session.id);
        saveSessions();
        await interaction.update({
          components: buildStep2View(session),
          attachments: [],
          flags: MessageFlags.IsComponentsV2,
        });
        return;
      }

      if (parsed.action === 'tb') {
        session.teamBCode = selected;
        session.step = 3;
        clearRenderCache(session.id);
        saveSessions();
        await interaction.update({
          components: buildStep3View(session),
          attachments: [],
          flags: MessageFlags.IsComponentsV2,
        });
        return;
      }
      return;
    }

    // ── Buttons ─────────────────────────────────────────────────────────────
    if (interaction.isButton() && interaction.customId.startsWith('m:')) {
      const parsed = parseCustomId(interaction.customId);
      const session = resolveSession(parsed, interaction.user.id, interaction.message);
      if (!session) {
        await interaction.update({ components: expiredView(), flags: MessageFlags.IsComponentsV2 });
        return;
      }

      const { action } = parsed;

      // Filtro de liga na Etapa 1 (l10..l13)
      if (/^l1[0-3]$/.test(action)) {
        session.leagueIdx = Number(action[2]);
        session.step = 1;
        saveSessions();
        await interaction.update({
          components: buildStep1View(session),
          attachments: [],
          flags: MessageFlags.IsComponentsV2,
        });
        return;
      }

      // Filtro de liga na Etapa 2 (l20..l23)
      if (/^l2[0-3]$/.test(action)) {
        session.leagueIdx = Number(action[2]);
        session.step = 2;
        saveSessions();
        await interaction.update({
          components: buildStep2View(session),
          attachments: [],
          flags: MessageFlags.IsComponentsV2,
        });
        return;
      }

      if (action === 's1') {
        session.step = 1;
        saveSessions();
        await interaction.update({
          components: buildStep1View(session),
          attachments: [],
          flags: MessageFlags.IsComponentsV2,
        });
        return;
      }

      if (action === 's2') {
        session.step = 2;
        saveSessions();
        await interaction.update({
          components: buildStep2View(session),
          attachments: [],
          flags: MessageFlags.IsComponentsV2,
        });
        return;
      }

      if (action === 's3') {
        session.step = 3;
        saveSessions();
        await interaction.update({
          components: buildStep3View(session),
          attachments: [],
          flags: MessageFlags.IsComponentsV2,
        });
        return;
      }

      if (action === 'inv') {
        [session.teamACode, session.teamBCode] = [session.teamBCode, session.teamACode];
        [session.scoreA, session.scoreB] = [session.scoreB, session.scoreA];
        [session.rawGoalsA, session.rawGoalsB] = [session.rawGoalsB, session.rawGoalsA];
        clearRenderCache(session.id);
        saveSessions();
        await interaction.update({
          components: buildStep3View(session),
          attachments: [],
          flags: MessageFlags.IsComponentsV2,
        });
        return;
      }

      if (action === 'mod') {
        await interaction.showModal(buildScoreModal(session));
        return;
      }

      if (action === 'gen') {
        await interaction.deferUpdate();
        const { pngBuffer } = await generateSessionResult(session, 'png');
        setRenderCache(session, pngBuffer);
        const teamA = getClub(session.teamACode);
        const teamB = getClub(session.teamBCode);
        const fileName = `mural-${slugifyTeam(teamA.shortName)}-${slugifyTeam(teamB.shortName)}.png`;
        session.step = 4;
        saveSessions();

        await interaction.editReply({
          components: buildStep4View(session, fileName, false),
          files: [new AttachmentBuilder(pngBuffer, { name: fileName })],
          attachments: [],
          flags: MessageFlags.IsComponentsV2,
        });
        return;
      }

      if (action === 'svg') {
        await interaction.deferReply({ flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral });
        const { svgMarkup } = await generateSessionResult(session, 'svg');
        const teamA = getClub(session.teamACode);
        const teamB = getClub(session.teamBCode);
        const fileName = `mural-${slugifyTeam(teamA.shortName)}-${slugifyTeam(teamB.shortName)}.svg`;
        await interaction.editReply({
          components: buildSvgFileView(fileName),
          files: [new AttachmentBuilder(Buffer.from(svgMarkup, 'utf8'), { name: fileName })],
          flags: MessageFlags.IsComponentsV2,
        });
        return;
      }

      if (action === 'pub') {
        await interaction.deferUpdate();
        const channel = interaction.channel || (await client.channels.fetch(interaction.channelId).catch(() => null));
        if (!channel || !channel.isTextBased() || typeof channel.send !== 'function') {
          await interaction.followUp({
            components: buildInfoContainer(
              E.m_shield,
              'Não consegui acessar este canal para publicar. Verifique as permissões do Mural.'
            ),
            flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
          });
          return;
        }

        const cachedPng = getCachedRender(session);
        const pngBuffer = cachedPng || (await generateSessionResult(session, 'png')).pngBuffer;
        const teamA = getClub(session.teamACode);
        const teamB = getClub(session.teamBCode);
        const fileName = `mural-${slugifyTeam(teamA.shortName)}-${slugifyTeam(teamB.shortName)}.png`;

        await channel.send({
          components: buildStep4View(session, fileName, true),
          files: [new AttachmentBuilder(pngBuffer, { name: fileName })],
          flags: MessageFlags.IsComponentsV2,
        });

        clearRenderCache(session.id);
        sessions.delete(session.id);
        saveSessions();
        await interaction.editReply({
          components: buildInfoContainer(
            E.m_check,
            '**Placar publicado no canal!** Use `/placar` quando quiser criar outro.'
          ),
          attachments: [],
          files: [],
          flags: MessageFlags.IsComponentsV2,
        });
        return;
      }
    }

    // ── Modal submit ────────────────────────────────────────────────────────
    if (interaction.isModalSubmit() && interaction.customId.startsWith('m:sub:')) {
      const parsed = parseCustomId(interaction.customId);
      const session = resolveSession(parsed, interaction.user.id, interaction.message);
      if (!session) {
        await interaction.reply({
          components: expiredView(),
          flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
        });
        return;
      }

      const parsedScore = parseScoreString(interaction.fields.getTextInputValue('score'));
      if (!parsedScore) {
        await interaction.reply({
          components: buildInfoContainer(E.m_edit, 'Formato de placar inválido. Use algo como `3x1`.'),
          flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
        });
        return;
      }

      session.scoreA = parsedScore.scoreA;
      session.scoreB = parsedScore.scoreB;
      session.rawGoalsA = interaction.fields.getTextInputValue('goals_a').trim();
      session.rawGoalsB = interaction.fields.getTextInputValue('goals_b').trim();
      session.season = interaction.fields.getTextInputValue('season').trim() || DEFAULT_SEASON;
      session.matchweek = interaction.fields.getTextInputValue('matchweek').trim() || DEFAULT_MATCHWEEK;
      session.step = 3;
      clearRenderCache(session.id);
      saveSessions();

      if (interaction.isFromMessage()) {
        await interaction.update({
          components: buildStep3View(session),
          flags: MessageFlags.IsComponentsV2,
        });
      } else {
        await interaction.reply({
          components: buildStep3View(session),
          flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
        });
      }
    }
  } catch (err) {
    // 10062 = Unknown interaction | 40060 = Already acknowledged -> sintoma clássico de 2 bots com o mesmo token
    if (err.code === 10062 || err.code === 40060) {
      console.warn(
        `[AVISO] Interação já respondida ou expirada (${err.code}). ` +
          'Verifique se há duas instâncias do bot rodando com o mesmo DISCORD_TOKEN!'
      );
      return;
    }

    console.error('Erro na interação:', err.code || '', err.status || '', err.message);
    if (err.rawError) console.error('rawError:', JSON.stringify(err.rawError));

    let userText = 'Ocorreu um erro ao processar. Verifique a imagem e tente novamente.';
    if (err.code === 50013 || err.code === 50001) {
      userText = 'O Mural não tem permissão neste canal (**Ver Canal**, **Enviar Mensagens** e **Anexar Arquivos**).';
    } else if (/WebP|Formato de imagem|exceeds|limit/i.test(err.message || '')) {
      userText = err.message;
    }

    const msg = {
      components: buildInfoContainer(E.m_image, userText),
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

server.on('error', (err) => {
  console.error(`Erro no servidor HTTP (porta ${PORT}):`, err.message);
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Health-check HTTP online na porta ${PORT}`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    flushSessionsSync();
    clearRenderCache();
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
