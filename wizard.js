'use strict';

const path = require('node:path');
const {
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
  ThumbnailBuilder,
  FileBuilder,
} = require('discord.js');
const { CLUBS } = require('./clubs');
const { clubs: CLUB_EMOJI_IDS, ...UI_EMOJI_IDS } = require('./emojis.json');

// Identidade visual do bot Mural (extraída da logo oficial)
const MURAL_CORAL = 0xf86050;
const MURAL_PEACH = 0xf8d0c8;

const CLUBS_DIR = path.join(__dirname, 'assets', 'clubs');
const UTSD_LOGO_PATH = path.join(__dirname, 'assets', 'utsd-logo.png');

const LEAGUES = Object.freeze(['Premier League', 'La Liga', 'Serie A TIM', 'Ligue 1']);
const LEAGUE_SHORT = Object.freeze(['Premier', 'La Liga', 'Serie A', 'Ligue 1']);

// Pré-indexação O(1) para evitar varreduras lineares a cada clique
const CLUBS_BY_CODE = new Map(CLUBS.map((c) => [c.code, c]));
const CLUBS_BY_LEAGUE = new Map(LEAGUES.map((lg) => [lg, CLUBS.filter((c) => c.league === lg)]));

// Emojis personalizados criados diretamente no app Mural (Iconify + barra de progresso)
const E = Object.freeze(
  Object.fromEntries(Object.entries(UI_EMOJI_IDS).map(([name, id]) => [name, `<:${name}:${id}>`]))
);

const STEP_LABELS = Object.freeze({
  1: 'Etapa 1/4 · Casa',
  2: 'Etapa 2/4 · Fora',
  3: 'Etapa 3/4 · Placar',
  4: 'Pronto',
});

const STEP_FILLED_SEGMENTS = Object.freeze({
  1: 2,
  2: 3,
  3: 5,
  4: 6,
});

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
  if (!code || code === '-') return null;
  return CLUBS_BY_CODE.get(code) || null;
}

function getClubEmojiObject(club) {
  const appId = club ? CLUB_EMOJI_IDS[club.code] || club.emojiId : null;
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
  let lastKey = null;
  const addGoal = (name, mins) => {
    const cleanName = String(name ?? '').trim();
    if (!cleanName) return;
    const key = normalizeText(cleanName);
    if (!grouped.has(key)) grouped.set(key, { name: cleanName, minutes: [] });
    lastKey = key;
    const target = grouped.get(key);
    for (const min of mins) {
      const cleanMin = String(min ?? '').replace(/'/g, '').trim();
      if (cleanMin) target.minutes.push(cleanMin);
    }
  };

  for (const entry of entries) {
    const onlyMinutesMatch = entry.match(/^\(?\s*(?:\d+(?:\+\d+)?'?\s*)+\)?$/);
    if (onlyMinutesMatch && lastKey && grouped.has(lastKey)) {
      const target = grouped.get(lastKey);
      const mins = entry.match(/\d+(?:\+\d+)?/g) || [];
      for (const min of mins) {
        if (min) target.minutes.push(min);
      }
      continue;
    }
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

/**
 * Converte placar em texto ("3x1", "3 x 1", "3×1", "3-1", "3:1", "3 1") em números 0..99.
 */
function parseScoreString(raw) {
  const m = String(raw ?? '').trim().match(/^(\d{1,2})\s*(?:[xX×:\-]|\s)\s*(\d{1,2})$/);
  if (!m) return null;
  const scoreA = Number(m[1]);
  const scoreB = Number(m[2]);
  if (scoreA < 0 || scoreA > 99 || scoreB < 0 || scoreB > 99) return null;
  return { scoreA, scoreB };
}

function clampLabel(text, max = 45) {
  const s = String(text ?? '');
  return s.length <= max ? s : s.slice(0, max - 1) + '…';
}

function clampScore(n) {
  const num = Number(n);
  if (!Number.isFinite(num) || num < 0) return 0;
  return Math.min(99, Math.floor(num));
}

function clampLeagueIdx(idx) {
  const num = Number(idx);
  if (!Number.isFinite(num) || num < 0) return 0;
  return Math.min(LEAGUES.length - 1, Math.floor(num));
}

/**
 * Codifica o estado mínimo diretamente no customId (sempre < 45 chars, limite Discord = 100).
 * Formato: m:<action>:<sid>:<lIdx>:<tA>:<tB>:<sA>:<sB>
 */
function encodeId(action, session, override = {}) {
  const sid = String(override.id ?? session.id ?? '0').slice(0, 12);
  const lIdx = clampLeagueIdx(override.leagueIdx ?? session.leagueIdx ?? 0);
  const tA = override.teamACode !== undefined ? override.teamACode : session.teamACode;
  const tB = override.teamBCode !== undefined ? override.teamBCode : session.teamBCode;
  const sA = clampScore(override.scoreA ?? session.scoreA ?? 0);
  const sB = clampScore(override.scoreB ?? session.scoreB ?? 0);
  return `m:${action}:${sid}:${lIdx}:${tA || '-'}:${tB || '-'}:${sA}:${sB}`;
}

function parseCustomId(customId) {
  if (typeof customId !== 'string' || !customId.startsWith('m:')) return null;
  const parts = customId.split(':');
  if (parts.length !== 8) return null;
  const [, action, sid, lIdxStr, tAStr, tBStr, sAStr, sBStr] = parts;
  if (!action || !sid) return null;
  const lIdx = clampLeagueIdx(Number(lIdxStr));
  const teamACode = getClub(tAStr) ? tAStr : null;
  const teamBCode = getClub(tBStr) ? tBStr : null;
  const scoreA = clampScore(Number(sAStr));
  const scoreB = clampScore(Number(sBStr));
  return { action, sid, leagueIdx: lIdx, teamACode, teamBCode, scoreA, scoreB };
}

/**
 * Percorre recursivamente uma árvore de componentes Discord V2 (instâncias discord.js ou JSON puro)
 * para recuperar Thumbnail URLs e TextDisplay contents sem depender de estado em RAM.
 */
function collectMessageData(components, out = { thumbnails: [], texts: [] }) {
  if (!Array.isArray(components)) return out;
  for (const comp of components) {
    if (!comp) continue;
    const data = comp.data || comp;
    const type = comp.type ?? data.type;

    // Thumbnail (type 11)
    if (type === 11) {
      const url = comp.media?.url || data.media?.url;
      if (url && typeof url === 'string') out.thumbnails.push(url);
    }

    // TextDisplay (type 10)
    if (type === 10) {
      const content = comp.content ?? data.content;
      if (content && typeof content === 'string') out.texts.push(content);
    }

    // Section accessory (type 9)
    const accessory = comp.accessory || data.accessory;
    if (accessory) {
      collectMessageData([accessory], out);
    }

    // Nested children (Container type 17, Section type 9, ActionRow type 1, etc.)
    const children = comp.components || data.components;
    if (Array.isArray(children)) {
      collectMessageData(children, out);
    }
  }
  return out;
}

function parseScorerBlockLines(blockText) {
  const lines = String(blockText ?? '').split('\n').slice(1); // pula linha com nome do time
  const recovered = [];
  for (const line of lines) {
    if (
      !line.includes('**') ||
      line.includes('Nenhum gol informado') ||
      line.includes('nenhum gol registrado')
    ) {
      continue;
    }
    const m = line.match(/\*\*(.+?)\*\*\s*`([^`]*)`/);
    if (!m) continue;
    const name = m[1].trim();
    const minPart = m[2].trim();
    if (!name) continue;
    if (!minPart || minPart === '—') {
      recovered.push(name);
    } else {
      const cleanedMins = minPart.replace(/,/g, ' ').replace(/\s+/g, ' ').trim();
      recovered.push(`${name} ${cleanedMins}`);
    }
  }
  return recovered.join(', ');
}

/**
 * Reconstrói a sessão a partir do customId + conteúdo do próprio card Components V2
 * quando o bot reiniciou ou outra instância criou o card (zero "sessão expirou").
 */
function recoverSessionFromMessage(parsed, userId, message, defaults = {}) {
  if (!parsed) return null;
  const { thumbnails, texts } = collectMessageData(message?.components);
  const photoUrl = thumbnails.find((u) => /^https?:\/\//i.test(u));
  if (!photoUrl) return null;

  let season = defaults.season || 'TEMPORADA 8';
  let matchweek = defaults.matchweek || 'RODADA 1';
  let rawGoalsA = '';
  let rawGoalsB = '';

  const teamA = getClub(parsed.teamACode);
  const teamB = getClub(parsed.teamBCode);

  for (const text of texts) {
    // Extrai temporada e rodada da linha "-# <:m_calendar:...>  TEMPORADA 8  •  RODADA 1"
    const metaMatch = text.match(/^\s*-#\s*(?:<a?:\w+:\d+>\s*)?(.+?)\s*•\s*(.+?)\s*$/m);
    if (metaMatch) {
      const s = metaMatch[1].trim();
      const mw = metaMatch[2].replace(/\s*·\s*Gerado por.*$/i, '').trim();
      if (s) season = s;
      if (mw) matchweek = mw;
    }

    // Extrai artilheiros do bloco de texto da Etapa 3 (com ou sem emoji do clube antes de **Time**)
    if (
      teamA &&
      teamB &&
      text.includes(`**${teamA.shortName}**`) &&
      text.includes(`**${teamB.shortName}**`) &&
      text.includes('\n\n')
    ) {
      const blocks = text.split('\n\n');
      if (blocks[0]?.includes(`**${teamA.shortName}**`)) {
        rawGoalsA = parseScorerBlockLines(blocks[0]);
      }
      if (blocks[1]?.includes(`**${teamB.shortName}**`)) {
        rawGoalsB = parseScorerBlockLines(blocks[1]);
      }
    }
  }

  return {
    id: parsed.sid,
    userId,
    photoUrl,
    step: 1,
    leagueIdx: parsed.leagueIdx,
    teamACode: parsed.teamACode,
    teamBCode: parsed.teamBCode,
    scoreA: parsed.scoreA,
    scoreB: parsed.scoreB,
    rawGoalsA,
    rawGoalsB,
    season,
    matchweek,
    createdAt: Date.now(),
  };
}

/**
 * Monta a barra de progresso visual (6 segmentos contínuos arredondados) com os emojis do Mural.
 */
function progressBar(step, total = 4) {
  const segments = 6;
  const filled =
    total === 4
      ? STEP_FILLED_SEGMENTS[step] || 2
      : Math.max(1, Math.min(segments, Math.round((step / total) * segments)));
  const icons = [];
  for (let i = 0; i < segments; i += 1) {
    const on = i < filled;
    if (i === 0) icons.push(on ? E.m_bar_l_on : E.m_bar_l_off);
    else if (i === segments - 1) icons.push(on ? E.m_bar_r_on : E.m_bar_r_off);
    else icons.push(on ? E.m_bar_m_on : E.m_bar_m_off);
  }
  const label = STEP_LABELS[step] || (step >= total ? 'Pronto' : `Etapa ${step}/${total}`);
  return `${icons.join('')}  \`${label}\``;
}

function formatScorersInline(scorers) {
  if (!scorers.length) return '-# Nenhum gol informado';
  return scorers.map((s) => `${E.m_ball} **${s.name}** \`${s.minute || '—'}\``).join('\n');
}

function buildLeagueButtonsRow(stepActionPrefix, session) {
  const activeIdx = clampLeagueIdx(session.leagueIdx);
  return new ActionRowBuilder().addComponents(
    LEAGUES.map((lg, idx) =>
      new ButtonBuilder()
        .setCustomId(encodeId(`${stepActionPrefix}${idx}`, session, { leagueIdx: idx }))
        .setLabel(LEAGUE_SHORT[idx])
        .setStyle(idx === activeIdx ? ButtonStyle.Danger : ButtonStyle.Secondary)
    )
  );
}

function buildClubSelectMenu(action, session, selectedCode) {
  const activeLeague = LEAGUES[clampLeagueIdx(session.leagueIdx)];
  const clubs = CLUBS_BY_LEAGUE.get(activeLeague) || [];
  return new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(encodeId(action, session))
      .setPlaceholder(`Escolher clube · ${activeLeague}`)
      .addOptions(
        clubs.map((c) => ({
          label: c.shortName,
          value: c.code,
          description: `${c.code} · ${c.league}`,
          emoji: getClubEmojiObject(c),
          default: selectedCode === c.code,
        }))
      )
  );
}

function buildHeaderSection(titleLine, subtitleLines, photoUrl) {
  const content = [titleLine, ...subtitleLines].filter(Boolean).join('\n');
  return new SectionBuilder()
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(content))
    .setThumbnailAccessory(
      new ThumbnailBuilder()
        .setURL(photoUrl)
        .setDescription('Foto de fundo selecionada')
    );
}

function buildStep1View(session) {
  const teamA = getClub(session.teamACode);
  const subtitleLines = [
    progressBar(1, 4),
    teamA
      ? `> Atual: ${clubEmoji(teamA)} **${teamA.shortName}** · escolha outro ou clique em **Próximo**.`
      : '> Escolha a liga e selecione o **time da casa**.',
  ];

  const container = new ContainerBuilder()
    .setAccentColor(MURAL_CORAL)
    .addSectionComponents(
      buildHeaderSection(`## ${E.m_shield}  Mural · Time da Casa`, subtitleLines, session.photoUrl)
    )
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small))
    .addActionRowComponents(buildLeagueButtonsRow('l1', session))
    .addActionRowComponents(buildClubSelectMenu('ta', session, session.teamACode));

  if (teamA) {
    container
      .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small))
      .addActionRowComponents(
        new ActionRowBuilder().addComponents(
          new ButtonBuilder()
            .setCustomId(encodeId('s2', session))
            .setLabel('Próximo')
            .setEmoji({ id: UI_EMOJI_IDS.m_next, name: 'm_next' })
            .setStyle(ButtonStyle.Danger)
        )
      );
  }

  return [container];
}

function buildStep2View(session) {
  const teamA = getClub(session.teamACode);
  if (!teamA) return buildStep1View(session);
  const teamB = getClub(session.teamBCode);

  const subtitleLines = [
    progressBar(2, 4),
    `> **Casa:** ${clubEmoji(teamA)} **${teamA.shortName}** · escolha o **time de fora**.`,
  ];

  const footerButtons = [
    new ButtonBuilder()
      .setCustomId(encodeId('s1', session))
      .setLabel('Voltar')
      .setEmoji({ id: UI_EMOJI_IDS.m_back, name: 'm_back' })
      .setStyle(ButtonStyle.Secondary),
  ];

  if (teamB) {
    footerButtons.push(
      new ButtonBuilder()
        .setCustomId(encodeId('s3', session))
        .setLabel('Próximo')
        .setEmoji({ id: UI_EMOJI_IDS.m_next, name: 'm_next' })
        .setStyle(ButtonStyle.Danger)
    );
  }

  const container = new ContainerBuilder()
    .setAccentColor(MURAL_CORAL)
    .addSectionComponents(
      buildHeaderSection(`## ${E.m_shield}  Mural · Time de Fora`, subtitleLines, session.photoUrl)
    )
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small))
    .addActionRowComponents(buildLeagueButtonsRow('l2', session))
    .addActionRowComponents(buildClubSelectMenu('tb', session, session.teamBCode))
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small))
    .addActionRowComponents(new ActionRowBuilder().addComponents(footerButtons));

  return [container];
}

function buildStep3View(session) {
  const teamA = getClub(session.teamACode);
  const teamB = getClub(session.teamBCode);
  if (!teamA) return buildStep1View(session);
  if (!teamB) return buildStep2View(session);

  const scorersA = parseScorers(session.rawGoalsA);
  const scorersB = parseScorers(session.rawGoalsB);

  const container = new ContainerBuilder()
    .setAccentColor(MURAL_CORAL)
    .addSectionComponents(
      buildHeaderSection(`## ${E.m_edit}  Mural · Placar e Gols`, [progressBar(3, 4)], session.photoUrl)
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
            .setCustomId(encodeId('mod', session))
            .setLabel('Editar dados')
            .setEmoji({ id: UI_EMOJI_IDS.m_edit, name: 'm_edit' })
            .setStyle(ButtonStyle.Secondary)
        )
    )
    .addSeparatorComponents(new SeparatorBuilder().setDivider(false).setSpacing(SeparatorSpacingSize.Small))
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `${clubEmoji(teamA)} **${teamA.shortName}**\n${formatScorersInline(scorersA)}\n\n` +
          `${clubEmoji(teamB)} **${teamB.shortName}**\n${formatScorersInline(scorersB)}`
      )
    )
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small))
    .addActionRowComponents(
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(encodeId('s2', session))
          .setLabel('Voltar')
          .setEmoji({ id: UI_EMOJI_IDS.m_back, name: 'm_back' })
          .setStyle(ButtonStyle.Secondary),
        new ButtonBuilder()
          .setCustomId(encodeId('inv', session))
          .setLabel('Inverter')
          .setEmoji({ id: UI_EMOJI_IDS.m_swap, name: 'm_swap' })
          .setStyle(ButtonStyle.Secondary),
        new ButtonBuilder()
          .setCustomId(encodeId('gen', session))
          .setLabel('Gerar arte')
          .setEmoji({ id: UI_EMOJI_IDS.m_sparkles, name: 'm_sparkles' })
          .setStyle(ButtonStyle.Danger)
      )
    );

  return [container];
}

function buildStep4View(session, attachmentName, isPublic = false) {
  const teamA = getClub(session.teamACode);
  const teamB = getClub(session.teamBCode);
  if (!teamA) return buildStep1View(session);
  if (!teamB) return buildStep2View(session);

  const container = new ContainerBuilder().setAccentColor(MURAL_CORAL);

  if (isPublic) {
    container
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `### ${clubEmoji(teamA)} ${teamA.shortName}   **${session.scoreA} × ${session.scoreB}**   ${teamB.shortName} ${clubEmoji(teamB)}\n` +
            `-# ${E.m_calendar}  ${session.season.toUpperCase()}  •  ${session.matchweek.toUpperCase()}  ·  Gerado por **Mural**`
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
    return [container];
  }

  container
    .addSectionComponents(
      buildHeaderSection(
        `## ${E.m_check}  Mural · Arte Pronta!`,
        [
          progressBar(4, 4),
          `> ${clubEmoji(teamA)} **${teamA.shortName}** \`${session.scoreA} × ${session.scoreB}\` **${teamB.shortName}** ${clubEmoji(teamB)}`,
          `-# ${E.m_calendar}  ${session.season.toUpperCase()}  •  ${session.matchweek.toUpperCase()}`,
        ],
        session.photoUrl
      )
    )
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small))
    .addMediaGalleryComponents(
      new MediaGalleryBuilder().addItems(
        new MediaGalleryItemBuilder()
          .setURL(`attachment://${attachmentName}`)
          .setDescription(`${teamA.name} ${session.scoreA} x ${session.scoreB} ${teamB.name}`)
      )
    )
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small))
    .addActionRowComponents(
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(encodeId('pub', session))
          .setLabel('Publicar')
          .setEmoji({ id: UI_EMOJI_IDS.m_send, name: 'm_send' })
          .setStyle(ButtonStyle.Danger),
        new ButtonBuilder()
          .setCustomId(encodeId('svg', session))
          .setLabel('Baixar SVG')
          .setEmoji({ id: UI_EMOJI_IDS.m_download, name: 'm_download' })
          .setStyle(ButtonStyle.Secondary),
        new ButtonBuilder()
          .setCustomId(encodeId('s3', session))
          .setLabel('Editar placar')
          .setEmoji({ id: UI_EMOJI_IDS.m_edit, name: 'm_edit' })
          .setStyle(ButtonStyle.Secondary),
        new ButtonBuilder()
          .setCustomId(encodeId('s1', session))
          .setLabel('Trocar times')
          .setEmoji({ id: UI_EMOJI_IDS.m_shield, name: 'm_shield' })
          .setStyle(ButtonStyle.Secondary)
      )
    );

  return [container];
}

function buildSvgFileView(fileName) {
  return [
    new ContainerBuilder()
      .setAccentColor(MURAL_CORAL)
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `### ${E.m_download}  Arquivo SVG pronto\n-# Vetor editável em resolução infinita (1920×1080).`
        )
      )
      .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small))
      .addFileComponents(new FileBuilder().setURL(`attachment://${fileName}`)),
  ];
}

let cachedClubsDirectoryView = null;
function buildClubsDirectoryView() {
  if (cachedClubsDirectoryView) return cachedClubsDirectoryView;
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
    const items = (CLUBS_BY_LEAGUE.get(league) || [])
      .map((c) => `${clubEmoji(c)} **${c.shortName}**`)
      .join('  ·  ');

    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`**${league}**\n${items}`)
    );

    if (i < LEAGUES.length - 1) {
      container.addSeparatorComponents(new SeparatorBuilder().setDivider(false).setSpacing(SeparatorSpacingSize.Small));
    }
  }

  cachedClubsDirectoryView = [container];
  return cachedClubsDirectoryView;
}

function buildScoreModal(session) {
  const teamA = getClub(session.teamACode);
  const teamB = getClub(session.teamBCode);

  const scoreInput = new TextInputBuilder()
    .setCustomId('score')
    .setLabel(clampLabel('Placar (ex: 3x1)'))
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setPlaceholder('3x1')
    .setValue(`${clampScore(session.scoreA)}x${clampScore(session.scoreB)}`);

  const goalsAInput = new TextInputBuilder()
    .setCustomId('goals_a')
    .setLabel(clampLabel(`Gols · ${teamA ? teamA.shortName : 'Casa'}`))
    .setStyle(TextInputStyle.Short)
    .setRequired(false)
    .setPlaceholder('Mbappé 18 64, Vini Jr 82');
  if (session.rawGoalsA) goalsAInput.setValue(String(session.rawGoalsA).slice(0, 4000));

  const goalsBInput = new TextInputBuilder()
    .setCustomId('goals_b')
    .setLabel(clampLabel(`Gols · ${teamB ? teamB.shortName : 'Fora'}`))
    .setStyle(TextInputStyle.Short)
    .setRequired(false)
    .setPlaceholder('Yamal 41');
  if (session.rawGoalsB) goalsBInput.setValue(String(session.rawGoalsB).slice(0, 4000));

  const seasonInput = new TextInputBuilder()
    .setCustomId('season')
    .setLabel(clampLabel('Temporada'))
    .setStyle(TextInputStyle.Short)
    .setRequired(false)
    .setPlaceholder('TEMPORADA 8');
  if (session.season) seasonInput.setValue(String(session.season).slice(0, 100));

  const matchweekInput = new TextInputBuilder()
    .setCustomId('matchweek')
    .setLabel(clampLabel('Rodada'))
    .setStyle(TextInputStyle.Short)
    .setRequired(false)
    .setPlaceholder('RODADA 1');
  if (session.matchweek) matchweekInput.setValue(String(session.matchweek).slice(0, 100));

  return new ModalBuilder()
    .setCustomId(encodeId('sub', session))
    .setTitle('Placar e Gols')
    .addComponents(
      new ActionRowBuilder().addComponents(scoreInput),
      new ActionRowBuilder().addComponents(goalsAInput),
      new ActionRowBuilder().addComponents(goalsBInput),
      new ActionRowBuilder().addComponents(seasonInput),
      new ActionRowBuilder().addComponents(matchweekInput)
    );
}

function buildInfoContainer(emoji, text, accentColor = MURAL_CORAL) {
  return [
    new ContainerBuilder()
      .setAccentColor(accentColor)
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(`${emoji}  ${text}`)),
  ];
}

module.exports = {
  MURAL_CORAL,
  MURAL_PEACH,
  CLUBS_DIR,
  UTSD_LOGO_PATH,
  LEAGUES,
  LEAGUE_SHORT,
  UI_EMOJI_IDS,
  CLUB_EMOJI_IDS,
  E,
  normalizeText,
  slugifyTeam,
  getClub,
  getClubEmojiObject,
  clubEmoji,
  clubLogoPath,
  parseScorers,
  parseScoreString,
  clampLabel,
  encodeId,
  parseCustomId,
  collectMessageData,
  recoverSessionFromMessage,
  progressBar,
  buildStep1View,
  buildStep2View,
  buildStep3View,
  buildStep4View,
  buildSvgFileView,
  buildClubsDirectoryView,
  buildScoreModal,
  buildInfoContainer,
};
