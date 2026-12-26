'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {
  DEFAULT_FRAME,
  analyzeImageFraming,
  computeSmartCoverCrop,
} = require('./smartFraming');

// Lazy-loaded native Resvg binding so idle bot startup uses minimal RAM.
let ResvgClass = null;
function getResvg() {
  if (!ResvgClass) {
    ({ Resvg: ResvgClass } = require('@resvg/resvg-js'));
  }
  return ResvgClass;
}

const TEMPLATES_DIR = path.join(__dirname, 'templates');
const DEFAULT_FONTS_DIR = path.join(__dirname, 'fonts');
const DEFAULT_FONT_FILES = [
  'BarlowCondensed-ExtraBold.ttf',
  'Inter-SemiBold.ttf',
  'Inter-Bold.ttf',
].map((file) => path.join(DEFAULT_FONTS_DIR, file));

const MIME_BY_EXT = Object.freeze({
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.gif': 'image/gif',
});

const UTSD_TEMPLATE_FILE = path.join(TEMPLATES_DIR, 'utsd.svg');

// UTSD editorial styling (1920x1080 16:9 · Beige/Gold #FBE090 & Royal Blue #0843E8).
const UTSD_CONFIG = Object.freeze({
  templateFile: UTSD_TEMPLATE_FILE,
  logoPlaceholder: '{{UTSD_LOGO_URI}}',
  defaultSeason: 'TEMPORADA 8',
  minuteColor: '#FBE090',
  minuteWeight: 600,
  teamNameAnchorA: { x: 722, y: 744 },
  teamNameAnchorB: { x: 1198, y: 744 },
  teamNameCenterY: 724,
  teamNameAvailWidth: 330,
  teamNameBaseFontSize: 56,
  scoreExtraOffsetStep: 54,
  spineCenterX: 960,
  scorerFirstY: [934, 914, 900, 894, 890, 886],
  scorerStep: [0, 44, 42, 36, 31, 26.5],
  scorerSafeTop: 882,
  scorerSafeBottom: 1028,
  minuteBaseWidth: 38,
});

// Inner editorial photo frame strictly inside #inner-frame (bottom-scrim is 100% opaque at y=788.4).
const BG_FRAME_X = DEFAULT_FRAME.x;
const BG_FRAME_Y = DEFAULT_FRAME.y;
const BG_FRAME_W = DEFAULT_FRAME.width;
const BG_FRAME_H = DEFAULT_FRAME.height;
const BG_FOCUS_Y = DEFAULT_FRAME.defaultFocusY;

// Strict single-concurrency render queue prevents parallel native Resvg spikes (OOM protection).
let renderChain = Promise.resolve();
function runSerialized(task) {
  const next = renderChain.then(task, task);
  renderChain = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

function maybeHintGc() {
  if (typeof global.gc === 'function') {
    global.gc();
  }
}

/**
 * Escapes untrusted strings so they are safe to interpolate into SVG/XML text & attributes.
 */
function escapeXml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Normalizes a goal minute or list of minutes (e.g., 18 -> "18'", "90+3" -> "90+3'",
 * [9, 58] -> "9', 58'").
 */
function formatMinute(minute) {
  if (Array.isArray(minute)) {
    return minute
      .map((m) => formatMinute(m))
      .filter(Boolean)
      .join(', ');
  }
  const raw = String(minute ?? '').trim();
  if (!raw) return '';
  if (raw.includes(',')) {
    return raw
      .split(',')
      .map((part) => formatMinute(part))
      .filter(Boolean)
      .join(', ');
  }
  return raw.endsWith("'") ? raw : `${raw}'`;
}

const SUPPORTED_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/svg+xml',
]);

/**
 * Inspects image magic bytes to determine real MIME type instead of trusting headers/extensions.
 * Returns null if unknown/unsupported.
 */
function detectImageMime(buf) {
  if (!buf || buf.length < 4) return null;
  // PNG: 89 50 4E 47
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return 'image/png';
  }
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  // GIF: GIF8
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) {
    return 'image/gif';
  }
  // WebP: RIFF....WEBP
  if (
    buf.length >= 12 &&
    buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 &&
    buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50
  ) {
    return 'image/webp';
  }
  // SVG (UTF-8 text)
  const head = buf.subarray(0, Math.min(buf.length, 256)).toString('utf8').trimStart();
  if (head.startsWith('<svg') || (head.startsWith('<?xml') && head.includes('<svg'))) {
    return 'image/svg+xml';
  }
  return null;
}

function validateAndEncodeImage(buf, fallbackMime) {
  if (!buf || buf.length === 0) {
    throw new Error('A imagem recebida está vazia.');
  }
  const detected = detectImageMime(buf);
  if (detected === 'image/webp') {
    throw new Error('Formato WebP não suportado diretamente pelo renderizador — envie PNG ou JPG.');
  }
  const mime = detected || fallbackMime || null;
  if (!mime || !SUPPORTED_MIMES.has(mime)) {
    throw new Error('Formato de imagem inválido ou não suportado — envie PNG, JPG ou GIF.');
  }
  return `data:${mime};base64,${buf.toString('base64')}`;
}

/**
 * Rewrites Discord CDN attachment URLs to media.discordapp.net with format=jpeg
 * so WebP/HEIC/large 4K PNGs arrive as compact JPEGs supported by @resvg/resvg-js.
 */
function buildDiscordJpegProxyUrl(imageUrl) {
  try {
    const u = new URL(imageUrl);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    if (u.hostname !== 'cdn.discordapp.com' && u.hostname !== 'media.discordapp.net') {
      return null;
    }
    if (u.pathname.toLowerCase().endsWith('.svg')) return null;
    u.hostname = 'media.discordapp.net';
    u.searchParams.set('format', 'jpeg');
    return u.toString();
  } catch {
    return null;
  }
}

/**
 * Parses PNG/GIF/JPEG pixel dimensions directly from header bytes (zero dependencies, zero RAM overhead).
 */
function getImageDimensions(buf) {
  if (!buf || buf.length < 10) return null;

  // PNG: 89 50 4E 47 (IHDR width/height at offset 16/20, big-endian uint32)
  if (
    buf.length >= 24 &&
    buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47
  ) {
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    return Number.isInteger(width) && Number.isInteger(height) && width > 0 && height > 0
      ? { width, height }
      : null;
  }

  // GIF: GIF8 (width/height at offset 6/8, little-endian uint16)
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) {
    const width = buf.readUInt16LE(6);
    const height = buf.readUInt16LE(8);
    return Number.isInteger(width) && Number.isInteger(height) && width > 0 && height > 0
      ? { width, height }
      : null;
  }

  // JPEG: FF D8 FF -> scan markers for SOF0..SOF15 (excluding DHT=C4, JPG=C8, DAC=CC)
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    let offset = 2;
    while (offset < buf.length) {
      if (buf[offset] !== 0xff) {
        offset += 1;
        continue;
      }
      while (offset < buf.length && buf[offset] === 0xff) {
        offset += 1;
      }
      if (offset >= buf.length) break;
      const marker = buf[offset];
      offset += 1;

      if (marker === 0xd9 || marker === 0xda) break; // EOI / SOS
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue; // standalone

      if (offset + 2 > buf.length) break;
      const len = buf.readUInt16BE(offset);
      if (len < 2 || offset + len > buf.length) break;

      if (
        marker >= 0xc0 &&
        marker <= 0xcf &&
        marker !== 0xc4 &&
        marker !== 0xc8 &&
        marker !== 0xcc
      ) {
        if (offset + 7 > buf.length) break;
        const height = buf.readUInt16BE(offset + 3);
        const width = buf.readUInt16BE(offset + 5);
        return Number.isInteger(width) && Number.isInteger(height) && width > 0 && height > 0
          ? { width, height }
          : null;
      }

      offset += len;
    }
  }

  return null;
}

/**
 * Computes exact undistorted cover-crop geometry for an image inside targetW x targetH,
 * biased slightly toward the top (focusY = 0.20) so faces/heads stay clear of the lower scoreboard.
 */
function computeCoverCropRect(
  imgW,
  imgH,
  targetW = BG_FRAME_W,
  targetH = BG_FRAME_H,
  focusY = BG_FOCUS_Y,
  offsetX = BG_FRAME_X,
  offsetY = BG_FRAME_Y
) {
  return computeSmartCoverCrop(imgW, imgH, null, {
    x: offsetX,
    y: offsetY,
    width: targetW,
    height: targetH,
    defaultFocusY: focusY,
  });
}

function loadLocalImagePayload(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const fallbackMime = MIME_BY_EXT[ext] || null;
  let buf = fs.readFileSync(filePath);
  try {
    const dims = getImageDimensions(buf);
    const dataUri = validateAndEncodeImage(buf, fallbackMime);
    return { dataUri, width: dims?.width ?? null, height: dims?.height ?? null };
  } finally {
    buf = null;
  }
}

function loadLocalImageAsDataUri(filePath) {
  return loadLocalImagePayload(filePath).dataUri;
}

async function downloadImageBuffer(url, timeoutMs, maxBytes) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) {
      throw new Error(`Failed to fetch image (${res.status} ${res.statusText}).`);
    }

    const declaredLength = Number(res.headers.get('content-length') || 0);
    if (declaredLength > maxBytes) {
      throw new Error(`Image exceeds ${Math.round(maxBytes / (1024 * 1024))}MB limit.`);
    }

    const contentType = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    const fallbackMime = contentType.startsWith('image/')
      ? contentType
      : MIME_BY_EXT[path.extname(new URL(url).pathname).toLowerCase()] || null;

    if (!res.body) {
      throw new Error('Image response body is empty.');
    }

    const chunks = [];
    let totalBytes = 0;
    for await (const chunk of res.body) {
      totalBytes += chunk.byteLength;
      if (totalBytes > maxBytes) {
        controller.abort();
        throw new Error(`Image exceeds ${Math.round(maxBytes / (1024 * 1024))}MB limit.`);
      }
      chunks.push(chunk);
    }

    const buf = Buffer.concat(chunks, totalBytes);
    chunks.length = 0;
    return { buf, fallbackMime };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchImagePayload(imageUrl, opts = {}) {
  const timeoutMs = opts.timeoutMs ?? 12_000;
  const maxMb = Number(process.env.MAX_BG_IMAGE_MB) || 8;
  const maxBytes = opts.maxBytes ?? maxMb * 1024 * 1024;

  if (!imageUrl) {
    throw new Error('Background image URL/path is required.');
  }
  if (imageUrl.startsWith('data:')) {
    const commaIdx = imageUrl.indexOf(',');
    let dims = null;
    if (commaIdx !== -1 && imageUrl.slice(0, commaIdx).includes(';base64')) {
      const sample = Buffer.from(imageUrl.slice(commaIdx + 1), 'base64');
      dims = getImageDimensions(sample);
    }
    return { dataUri: imageUrl, width: dims?.width ?? null, height: dims?.height ?? null };
  }
  if (!/^https?:\/\//i.test(imageUrl)) {
    return loadLocalImagePayload(imageUrl);
  }

  const proxyUrl = buildDiscordJpegProxyUrl(imageUrl);
  if (proxyUrl) {
    try {
      let { buf, fallbackMime } = await downloadImageBuffer(proxyUrl, timeoutMs, maxBytes);
      const dims = getImageDimensions(buf);
      const dataUri = validateAndEncodeImage(buf, fallbackMime);
      buf = null;
      return { dataUri, width: dims?.width ?? null, height: dims?.height ?? null };
    } catch {
      // Fall back to original URL if Discord media proxy fails or is unavailable
    }
  }

  let { buf, fallbackMime } = await downloadImageBuffer(imageUrl, timeoutMs, maxBytes);
  try {
    const dims = getImageDimensions(buf);
    const dataUri = validateAndEncodeImage(buf, fallbackMime);
    return { dataUri, width: dims?.width ?? null, height: dims?.height ?? null };
  } finally {
    buf = null;
  }
}

async function fetchImageAsDataUri(imageUrl, opts = {}) {
  const { dataUri } = await fetchImagePayload(imageUrl, opts);
  return dataUri;
}

function getScorerLayout(maxRows, cfg) {
  if (maxRows <= 0) return null;
  if (maxRows <= 6) {
    const fontSizes = [24, 24, 23, 21, 19, 17];
    const ballSizes = [25, 25, 24, 22, 20, 18];
    const spinePads = [18, 16, 15, 14, 12, 11];
    const idx = maxRows - 1;
    return {
      firstY: cfg.scorerFirstY[idx],
      step: cfg.scorerStep[idx],
      fontSize: fontSizes[idx],
      ballSize: ballSizes[idx],
      spinePad: spinePads[idx],
    };
  }

  const step = (cfg.scorerSafeBottom - cfg.scorerSafeTop) / (maxRows - 1);
  const fontSize = Math.max(11, Math.min(16, Math.round(step * 0.66)));
  const ballSize = Math.max(12, Math.min(17, fontSize + 1));
  const spinePad = Math.max(8, Math.round(ballSize * 0.55));
  return { firstY: cfg.scorerSafeTop, step, fontSize, ballSize, spinePad };
}

function getMinuteColumnWidth(scorers, fontSize, baseWidthAt25) {
  let maxChars = 3;
  for (const s of scorers) {
    const len = formatMinute(s.minute).length;
    if (len > maxChars) maxChars = len;
  }
  const baseWidth = fontSize * (baseWidthAt25 / 25);
  if (maxChars <= 3) return baseWidth;
  return baseWidth + (maxChars - 3) * (fontSize * 0.62);
}

function buildScorersSvgRows(scorersA = [], scorersB = []) {
  const cfg = UTSD_CONFIG;
  const maxRows = Math.max(scorersA.length, scorersB.length);
  const layout = getScorerLayout(maxRows, cfg);
  if (!layout) return '';

  const { firstY, step, fontSize, ballSize, spinePad } = layout;
  const lastY = firstY + (maxRows - 1) * step;
  const spineY1 = Math.round(firstY - spinePad);
  const spineY2 = Math.round(lastY + spinePad);

  const spineX = cfg.spineCenterX;
  const spineToBallGap = 43;
  const ballToMinuteGap = 17;
  const minuteToNameGap = 28;

  const leftBallX = spineX - spineToBallGap - ballSize;
  const leftMinX = leftBallX - ballToMinuteGap;
  const leftMinColW = getMinuteColumnWidth(scorersA, fontSize, cfg.minuteBaseWidth);
  const leftNameX = leftMinX - leftMinColW - minuteToNameGap;

  const rightBallX = spineX + spineToBallGap;
  const rightMinX = rightBallX + ballSize + ballToMinuteGap;
  const rightMinColW = getMinuteColumnWidth(scorersB, fontSize, cfg.minuteBaseWidth);
  const rightNameX = rightMinX + rightMinColW + minuteToNameGap;

  const textBaselineOffset = fontSize * 0.36;
  const maxLeftNameWidth = leftNameX - 72;
  const maxRightNameWidth = 1848 - rightNameX;

  const parts = [
    `<line id="scorers-spine" x1="${spineX + 0.5}" y1="${spineY1}" x2="${spineX + 0.5}" y2="${spineY2}" stroke="#FFFFFF" stroke-opacity="0.20" stroke-width="1" />`,
  ];

  for (let i = 0; i < maxRows; i += 1) {
    const cy = firstY + i * step;
    const textY = (cy + textBaselineOffset).toFixed(1);
    const ballY = (cy - ballSize / 2).toFixed(1);

    const a = scorersA[i];
    if (a) {
      const rawName = String(a.name ?? '').trim();
      const name = escapeXml(rawName.toUpperCase());
      const min = escapeXml(formatMinute(a.minute));
      const approxWidth = rawName.length * fontSize * 0.62;
      const rowFontSize =
        approxWidth > maxLeftNameWidth
          ? Math.max(12, Math.floor((maxLeftNameWidth / approxWidth) * fontSize))
          : fontSize;

      parts.push(
        `<g class="scorer-row-left">`,
        `  <text x="${leftNameX.toFixed(1)}" y="${textY}" text-anchor="end" font-family="Inter" font-weight="600" font-size="${rowFontSize}" letter-spacing="0.4" fill="#FFFFFF">${name}</text>`,
        `  <text x="${leftMinX.toFixed(1)}" y="${textY}" text-anchor="end" font-family="Inter" font-weight="${cfg.minuteWeight}" font-size="${fontSize}" fill="${cfg.minuteColor}">${min}</text>`,
        `  <use href="#ball-icon" xlink:href="#ball-icon" x="${leftBallX.toFixed(1)}" y="${ballY}" width="${ballSize}" height="${ballSize}" />`,
        `</g>`
      );
    }

    const b = scorersB[i];
    if (b) {
      const rawName = String(b.name ?? '').trim();
      const name = escapeXml(rawName.toUpperCase());
      const min = escapeXml(formatMinute(b.minute));
      const approxWidth = rawName.length * fontSize * 0.62;
      const rowFontSize =
        approxWidth > maxRightNameWidth
          ? Math.max(12, Math.floor((maxRightNameWidth / approxWidth) * fontSize))
          : fontSize;

      parts.push(
        `<g class="scorer-row-right">`,
        `  <use href="#ball-icon" xlink:href="#ball-icon" x="${rightBallX.toFixed(1)}" y="${ballY}" width="${ballSize}" height="${ballSize}" />`,
        `  <text x="${rightMinX.toFixed(1)}" y="${textY}" text-anchor="start" font-family="Inter" font-weight="${cfg.minuteWeight}" font-size="${fontSize}" fill="${cfg.minuteColor}">${min}</text>`,
        `  <text x="${rightNameX.toFixed(1)}" y="${textY}" text-anchor="start" font-family="Inter" font-weight="600" font-size="${rowFontSize}" letter-spacing="0.4" fill="#FFFFFF">${name}</text>`,
        `</g>`
      );
    }
  }

  return parts.join('\n    ');
}

function estimateBarlowNameWidth(text) {
  let width = 0;
  for (const ch of text) {
    if (ch === ' ') width += 14;
    else if ('IJ1'.includes(ch)) width += 18;
    else if ('FLTEZ'.includes(ch)) width += 24;
    else if ('MW'.includes(ch)) width += 36;
    else if ('OQGDURNBH'.includes(ch)) width += 29;
    else width += 26.5;
    width += 1.4;
  }
  return Math.max(0, width - 1.4);
}

function computeTeamNameMetrics(teamName, score, cfg) {
  const name = String(teamName ?? '').trim().toUpperCase();
  const baseFontSize = cfg.teamNameBaseFontSize;
  const digits = String(score ?? 0).trim().length;
  const scoreExtraOffset = Math.max(0, digits - 1) * cfg.scoreExtraOffsetStep;
  const availWidth = Math.max(140, cfg.teamNameAvailWidth - scoreExtraOffset);
  const estWidth = estimateBarlowNameWidth(name) * (baseFontSize / 58);
  const fontSize =
    estWidth > availWidth
      ? Math.max(30, Math.floor((availWidth / estWidth) * baseFontSize))
      : baseFontSize;
  const yOffset = cfg.teamNameCenterY + fontSize * 0.36;
  return {
    name,
    fontSize,
    scoreExtraOffset,
    y: Number(yOffset.toFixed(1)),
  };
}

// Only cache the tiny ~11KB UTSD SVG template string (never cache base64 images).
let cachedTemplate = null;
function getTemplate() {
  if (!cachedTemplate) {
    cachedTemplate = fs.readFileSync(UTSD_TEMPLATE_FILE, 'utf8');
  }
  return cachedTemplate;
}

async function buildFullTimeSvg(options) {
  const cfg = UTSD_CONFIG;

  const {
    teamA,
    teamB,
    scoreA,
    scoreB,
    scorersA = [],
    scorersB = [],
    season = cfg.defaultSeason,
    matchweek = 'RODADA 1',
    bgImageUrl,
    leagueLogoPath,
  } = options;

  // Fetch/read sequentially to avoid holding multiple large buffers simultaneously.
  let bgPayload = await fetchImagePayload(bgImageUrl);
  let framing = null;
  if (bgPayload.width && bgPayload.height && options.smartCrop !== false) {
    try {
      framing = analyzeImageFraming(bgPayload.dataUri, bgPayload.width, bgPayload.height, getResvg);
    } catch {
      framing = null;
    }
  }
  const bgCrop = computeSmartCoverCrop(bgPayload.width, bgPayload.height, framing, DEFAULT_FRAME);
  let teamALogoUri = await fetchImageAsDataUri(teamA.logoPath);
  let teamBLogoUri = await fetchImageAsDataUri(teamB.logoPath);
  let leagueLogoUri = await fetchImageAsDataUri(leagueLogoPath);

  const metricsA = computeTeamNameMetrics(teamA.name, scoreA, cfg);
  const metricsB = computeTeamNameMetrics(teamB.name, scoreB, cfg);
  const baseFontSize = cfg.teamNameBaseFontSize;

  let svg = getTemplate();

  if (metricsA.fontSize !== baseFontSize || metricsA.scoreExtraOffset > 0) {
    const { x, y } = cfg.teamNameAnchorA;
    svg = svg.replace(
      new RegExp(`(<text id="team-a-name"[\\s\\S]*?)x="${x}" y="${y}"([\\s\\S]*?)font-size="${baseFontSize}"`),
      `$1x="${x - metricsA.scoreExtraOffset}" y="${metricsA.y}"$2font-size="${metricsA.fontSize}"`
    );
  }
  if (metricsB.fontSize !== baseFontSize || metricsB.scoreExtraOffset > 0) {
    const { x, y } = cfg.teamNameAnchorB;
    svg = svg.replace(
      new RegExp(`(<text id="team-b-name"[\\s\\S]*?)x="${x}" y="${y}"([\\s\\S]*?)font-size="${baseFontSize}"`),
      `$1x="${x + metricsB.scoreExtraOffset}" y="${metricsB.y}"$2font-size="${metricsB.fontSize}"`
    );
  }

  const replacements = {
    '{{BG_X}}': String(bgCrop.x),
    '{{BG_Y}}': String(bgCrop.y),
    '{{BG_WIDTH}}': String(bgCrop.width),
    '{{BG_HEIGHT}}': String(bgCrop.height),
    '{{BG_PAR}}': bgCrop.preserveAspectRatio,
    '{{BG_IMAGE_URI}}': escapeXml(bgPayload.dataUri),
    [cfg.logoPlaceholder]: escapeXml(leagueLogoUri),
    '{{SEASON}}': escapeXml(String(season).trim().toUpperCase()),
    '{{MATCHWEEK}}': escapeXml(String(matchweek).trim().toUpperCase()),
    '{{TEAM_A_LOGO_URI}}': escapeXml(teamALogoUri),
    '{{TEAM_A_NAME}}': escapeXml(metricsA.name),
    '{{SCORE_A}}': escapeXml(scoreA),
    '{{SCORE_B}}': escapeXml(scoreB),
    '{{TEAM_B_NAME}}': escapeXml(metricsB.name),
    '{{TEAM_B_LOGO_URI}}': escapeXml(teamBLogoUri),
    '{{SCORERS_SVG_ROWS}}': buildScorersSvgRows(scorersA, scorersB),
  };

  bgPayload = null;
  teamALogoUri = null;
  teamBLogoUri = null;
  leagueLogoUri = null;

  // Single-pass token replacement avoids allocating ~15 redundant multi-MB SVG string copies.
  svg = svg.replace(/\{\{[A-Z0-9_]+\}\}/g, (token) =>
    Object.prototype.hasOwnProperty.call(replacements, token) ? replacements[token] : token
  );

  return svg;
}

/**
 * Generates a crisp 1920x1080 PNG Buffer and/or standalone SVG string using a
 * single-concurrency queue so peak RAM stays flat even on tiny containers.
 */
async function renderPoster(options, formato = 'png') {
  return runSerialized(async () => {
    let svg = null;
    let resvg = null;
    let rendered = null;
    try {
      svg = await buildFullTimeSvg(options);
      const result = { pngBuffer: null, svgMarkup: null };

      if (formato === 'svg' || formato === 'ambos') {
        result.svgMarkup = svg;
      }

      if (formato === 'png' || formato === 'ambos') {
        const Resvg = getResvg();
        const fontFiles = options.fontFiles || DEFAULT_FONT_FILES;
        resvg = new Resvg(svg, {
          fitTo: { mode: 'width', value: 1920 },
          font: {
            fontFiles,
            loadSystemFonts: false, // Never index OS fonts (saves huge RAM)
            defaultFontFamily: 'Inter',
          },
          imageRendering: 0,
          textRendering: 1,
        });
        rendered = resvg.render();
        result.pngBuffer = rendered.asPng();
      }

      return result;
    } finally {
      svg = null;
      rendered = null;
      resvg = null;
      maybeHintGc();
    }
  });
}

async function generateFullTimePoster(options) {
  const { pngBuffer } = await renderPoster(options, 'png');
  return pngBuffer;
}

module.exports = {
  renderPoster,
  generateFullTimePoster,
  buildFullTimeSvg,
  buildScorersSvgRows,
  loadLocalImageAsDataUri,
  fetchImageAsDataUri,
  detectImageMime,
  validateAndEncodeImage,
  getImageDimensions,
  computeCoverCropRect,
  computeSmartCoverCrop,
  analyzeImageFraming,
  DEFAULT_FRAME,
  buildDiscordJpegProxyUrl,
  escapeXml,
  formatMinute,
};
