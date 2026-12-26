'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const { CLUBS } = require('./clubs');
const EMOJIS_RAW = require('./emojis.json');
const {
  UI_EMOJI_IDS,
  CLUB_EMOJI_IDS,
  LEAGUES,
  parseScorers,
  parseScoreString,
  clampLabel,
  encodeId,
  parseCustomId,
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
} = require('./wizard');
const {
  renderPoster,
  detectImageMime,
  validateAndEncodeImage,
  getImageDimensions,
  computeCoverCropRect,
  computeSmartCoverCrop,
  analyzeImageFraming,
  DEFAULT_FRAME,
  buildDiscordJpegProxyUrl,
} = require('./posterGenerator');

const VALID_EMOJI_IDS = new Set([
  ...Object.values(UI_EMOJI_IDS),
  ...Object.values(CLUB_EMOJI_IDS),
]);

const TEST_PHOTO_URL =
  'https://cdn.discordapp.com/ephemeral-attachments/123456789/987654321/match.png?ex=abc&is=def&hm=ghi';
const LOCAL_BG = '/home/antigravity/utsd-poster/assets/real_madrid_celebration_bg.jpg';
const UTSD_LOGO = path.join(__dirname, 'assets', 'utsd-logo.png');

let passed = 0;
function check(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => {
      passed += 1;
      console.log(`  PASS  ${name}`);
    });
}

function validateComponentTree(nodes, ctx, stats = { count: 0, textLen: 0 }) {
  assert.ok(Array.isArray(nodes), `${ctx}: components must be an array`);
  for (const rawNode of nodes) {
    const node = typeof rawNode.toJSON === 'function' ? rawNode.toJSON() : rawNode;
    assert.ok(node && typeof node === 'object', `${ctx}: invalid component node`);
    stats.count += 1;
    assert.ok(stats.count <= 40, `${ctx}: exceeded 40 total components (${stats.count})`);

    if (node.custom_id !== undefined) {
      assert.equal(typeof node.custom_id, 'string', `${ctx}: custom_id must be string`);
      assert.ok(node.custom_id.length >= 1 && node.custom_id.length <= 100, `${ctx}: custom_id length invalid (${node.custom_id.length}): ${node.custom_id}`);
    }

    if (node.type === 10) {
      // TextDisplay
      assert.equal(typeof node.content, 'string', `${ctx}: TextDisplay content must be string`);
      assert.ok(node.content.length > 0, `${ctx}: TextDisplay content cannot be empty`);
      stats.textLen += node.content.length;
      assert.ok(stats.textLen <= 4000, `${ctx}: total TextDisplay length exceeded 4000 (${stats.textLen})`);
    }

    if (node.type === 9) {
      // Section requires 1-3 text displays + 1 accessory
      assert.ok(Array.isArray(node.components) && node.components.length >= 1 && node.components.length <= 3, `${ctx}: Section must have 1-3 children`);
      assert.ok(node.accessory, `${ctx}: Section requires an accessory`);
      validateComponentTree([node.accessory], `${ctx}.accessory`, stats);
    }

    if (node.type === 11) {
      // Thumbnail
      assert.ok(node.media && typeof node.media.url === 'string' && node.media.url.length > 0, `${ctx}: Thumbnail media.url missing`);
    }

    if (node.type === 12) {
      // MediaGallery
      assert.ok(Array.isArray(node.items) && node.items.length >= 1 && node.items.length <= 10, `${ctx}: MediaGallery items invalid`);
      for (const item of node.items) {
        assert.ok(item.media && typeof item.media.url === 'string' && item.media.url.length > 0, `${ctx}: MediaGalleryItem URL missing`);
      }
    }

    if (node.type === 13) {
      // FileBuilder
      assert.ok(node.file && typeof node.file.url === 'string' && node.file.url.startsWith('attachment://'), `${ctx}: FileBuilder URL must be attachment://`);
    }

    if (node.type === 2) {
      // Button
      assert.ok(node.label && node.label.length <= 80, `${ctx}: Button label invalid`);
      assert.ok(
        node.style === 2 || node.style === 4,
        `${ctx}: Button "${node.label}" uses disallowed style ${node.style} (only Secondary=2 or Danger=4 allowed)`
      );
      if (node.emoji?.id) {
        assert.ok(VALID_EMOJI_IDS.has(node.emoji.id), `${ctx}: Button emoji ID ${node.emoji.id} not in emojis.json`);
      }
    }

    if (node.type === 3) {
      // StringSelectMenu
      assert.ok(Array.isArray(node.options) && node.options.length >= 1 && node.options.length <= 25, `${ctx}: SelectMenu options count invalid`);
      for (const opt of node.options) {
        assert.ok(opt.label && opt.label.length <= 100, `${ctx}: option label invalid`);
        assert.ok(opt.value && opt.value.length <= 100, `${ctx}: option value invalid`);
        if (opt.description) assert.ok(opt.description.length <= 100, `${ctx}: option description invalid`);
        if (opt.emoji?.id) {
          assert.ok(VALID_EMOJI_IDS.has(opt.emoji.id), `${ctx}: SelectMenu emoji ID ${opt.emoji.id} not in emojis.json`);
        }
      }
    }

    if (node.type === 1) {
      // ActionRow
      assert.ok(Array.isArray(node.components) && node.components.length >= 1 && node.components.length <= 5, `${ctx}: ActionRow children invalid`);
    }

    if (node.type === 4) {
      // TextInput
      assert.ok(node.label && node.label.length >= 1 && node.label.length <= 45, `${ctx}: TextInput label length invalid (${node.label?.length}): ${node.label}`);
      if (node.value !== undefined) {
        assert.ok(node.value.length >= 1, `${ctx}: TextInput value should not be empty string`);
      }
    }

    if (Array.isArray(node.components)) {
      validateComponentTree(node.components, `${ctx}.components`, stats);
    }
  }
  return stats;
}

function mb(bytes) {
  return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
}

async function run() {
  console.log('\n=== 1. Syntax checks ===');
  for (const file of ['bot.js', 'wizard.js', 'posterGenerator.js', 'smartFraming.js', 'clubs.js', 'test.js']) {
    await check(`node --check ${file}`, () => {
      execFileSync(process.execPath, ['--check', path.join(__dirname, file)]);
    });
  }

  console.log('\n=== 2. Secret & hygiene scan ===');
  await check('Zero tokens and zero PRF mentions in tracked files', () => {
    const tracked = ['bot.js', 'wizard.js', 'posterGenerator.js', 'smartFraming.js', 'clubs.js', 'package.json', 'README.md', '.env.example', 'emojis.json', 'templates/utsd.svg'];
    for (const rel of tracked) {
      const text = fs.readFileSync(path.join(__dirname, rel), 'utf8');
      assert.ok(!/\b[A-Za-z0-9_-]{24,}\.[A-Za-z0-9_-]{6}\.[A-Za-z0-9_-]{27,}\b/.test(text), `Secret token leaked in ${rel}`);
      assert.ok(!/\bprf\b/i.test(text), `PRF reference found in ${rel}`);
    }
  });

  console.log('\n=== 3. Asset integrity checks ===');
  await check('All 32 club PNGs exist with valid PNG signature and synced emojiId', () => {
    assert.equal(CLUBS.length, 32);
    for (const club of CLUBS) {
      const pngPath = path.join(__dirname, 'assets', 'clubs', `${club.code.toLowerCase()}.png`);
      assert.ok(fs.existsSync(pngPath), `Missing PNG: ${pngPath}`);
      const hdr = fs.readFileSync(pngPath).subarray(0, 4).toString('hex');
      assert.equal(hdr, '89504e47', `Invalid PNG header for ${club.code}`);
      assert.equal(club.emojiId, EMOJIS_RAW.clubs[club.code], `clubs.js emojiId mismatch for ${club.code}`);
    }
  });

  await check('League logo, 3 bundled fonts, template, facefinder model, and 54 emojis exist', () => {
    assert.ok(fs.existsSync(UTSD_LOGO));
    assert.equal(fs.readFileSync(UTSD_LOGO).subarray(0, 4).toString('hex'), '89504e47');
    for (const f of ['BarlowCondensed-ExtraBold.ttf', 'Inter-SemiBold.ttf', 'Inter-Bold.ttf']) {
      const fp = path.join(__dirname, 'fonts', f);
      assert.ok(fs.existsSync(fp) && fs.statSync(fp).size > 50_000, `Missing/corrupt font: ${f}`);
    }
    const ffPath = path.join(__dirname, 'models', 'facefinder');
    assert.ok(fs.existsSync(ffPath) && fs.statSync(ffPath).size > 200_000, 'Missing/corrupt models/facefinder');
    const tpl = fs.readFileSync(path.join(__dirname, 'templates', 'utsd.svg'), 'utf8');
    assert.ok(tpl.includes('{{BG_IMAGE_URI}}') && tpl.includes('{{SCORERS_SVG_ROWS}}'));
    assert.ok(tpl.includes('id="frame-inner-clip"') && tpl.includes('overflow="hidden"'));
    assert.equal(Object.keys(UI_EMOJI_IDS).length, 22);
    assert.equal(Object.keys(CLUB_EMOJI_IDS).length, 32);
  });

  console.log('\n=== 4. parseScorers exhaustive suite ===');
  const scorerCases = [
    ['empty string', '', []],
    ['whitespace', '   ', []],
    ['single goal', 'Mbappé 18', [{ name: 'Mbappé', minute: "18'" }]],
    ['with apostrophe', "Vini Jr. 82'", [{ name: 'Vini Jr.', minute: "82'" }]],
    ['repeated player merges', 'Hulk 9, Hulk 58, Paulinho 61', [{ name: 'Hulk', minute: "9', 58'" }, { name: 'Paulinho', minute: "61'" }]],
    ['space-separated multi-goals', 'Hulk 58 9, Paulinho 61', [{ name: 'Hulk', minute: "9', 58'" }, { name: 'Paulinho', minute: "61'" }]],
    ['parenthesized multi-goals', 'Hulk (9, 58, 90+2)', [{ name: 'Hulk', minute: "9', 58', 90+2'" }]],
    ['stoppage time ordering', 'Salah 90+5 45+2 90 45', [{ name: 'Salah', minute: "45', 45+2', 90', 90+5'" }]],
    ['minute before name', "18' Flaco López | 61' Flaco Lopez | 84' Maurício", [{ name: 'Flaco López', minute: "18', 61'" }, { name: 'Maurício', minute: "84'" }]],
    ['newline & semicolon', 'Haaland 12;\nFoden 34\nHaaland 77', [{ name: 'Haaland', minute: "12', 77'" }, { name: 'Foden', minute: "34'" }]],
    ['missing minute', 'Neymar', [{ name: 'Neymar', minute: '' }]],
    ['xml special chars', `O'Brien & <Silva> "Jr" 33`, [{ name: `O'Brien & <Silva> "Jr"`, minute: "33'" }]],
    ['hat-trick', "Mbappé 12' 45+2' 88'", [{ name: 'Mbappé', minute: "12', 45+2', 88'" }]],
    ['mixed formats', 'Vini Jr 15, 70\' Vini Jr | Rodrygo (42, 90+1)', [{ name: 'Vini Jr', minute: "15', 70'" }, { name: 'Rodrygo', minute: "42', 90+1'" }]],
    ['duplicate with accents', 'João Félix 10, Joao Felix 55', [{ name: 'João Félix', minute: "10', 55'" }]],
    ['numeric only before parens', 'Bellingham (5)', [{ name: 'Bellingham', minute: "5'" }]],
    ['comma-separated extra minutes', 'beicinho 18, 62, nxrafa 90', [{ name: 'beicinho', minute: "18', 62'" }, { name: 'nxrafa', minute: "90'" }]],
    ['comma-separated hat-trick with stoppage', 'Hulk 9, 58, 90+2, Paulinho 70', [{ name: 'Hulk', minute: "9', 58', 90+2'" }, { name: 'Paulinho', minute: "70'" }]],
  ];
  for (const [label, input, expected] of scorerCases) {
    await check(`parseScorers: ${label}`, () => {
      assert.deepEqual(parseScorers(input), expected);
    });
  }

  console.log('\n=== 5. parseScoreString exhaustive suite ===');
  const validScores = [
    ['3x1', { scoreA: 3, scoreB: 1 }],
    ['3 x 1', { scoreA: 3, scoreB: 1 }],
    ['3×1', { scoreA: 3, scoreB: 1 }],
    ['10-0', { scoreA: 10, scoreB: 0 }],
    ['0:0', { scoreA: 0, scoreB: 0 }],
    ['2 1', { scoreA: 2, scoreB: 1 }],
    ['99x99', { scoreA: 99, scoreB: 99 }],
  ];
  for (const [input, expected] of validScores) {
    await check(`parseScoreString valid "${input}"`, () => {
      assert.deepEqual(parseScoreString(input), expected);
    });
  }
  const invalidScores = ['', 'abc', '3', '-1x2', '100x0', '3-1-2', '3xx1', '12x999'];
  for (const input of invalidScores) {
    await check(`parseScoreString invalid "${input}"`, () => {
      assert.equal(parseScoreString(input), null);
    });
  }

  console.log('\n=== 6. customId codec & stateless session recovery ===');
  await check('encodeId / parseCustomId roundtrip stays < 45 chars', () => {
    const s = { id: 'a1b2c3d4', leagueIdx: 3, teamACode: 'NOTT', teamBCode: 'LILLE', scoreA: 12, scoreB: 4 };
    const id = encodeId('pub', s);
    assert.ok(id.length <= 45, `customId too long: ${id} (${id.length})`);
    const parsed = parseCustomId(id);
    assert.deepEqual(parsed, {
      action: 'pub',
      sid: 'a1b2c3d4',
      leagueIdx: 3,
      teamACode: 'NOTT',
      teamBCode: 'LILLE',
      scoreA: 12,
      scoreB: 4,
    });
    const emptyId = encodeId('l10', { id: 'deadbeef', leagueIdx: 0, teamACode: null, teamBCode: null, scoreA: 0, scoreB: 0 });
    const parsedEmpty = parseCustomId(emptyId);
    assert.equal(parsedEmpty.teamACode, null);
    assert.equal(parsedEmpty.teamBCode, null);
  });

  await check('recoverSessionFromMessage works on Steps 1, 2, 3, and 4 with ZERO cache', () => {
    const base = {
      id: 'cafebabe',
      userId: '12345',
      photoUrl: TEST_PHOTO_URL,
      leagueIdx: 1,
      teamACode: 'RMA',
      teamBCode: 'BAR',
      scoreA: 3,
      scoreB: 1,
      rawGoalsA: 'Mbappé 18 64, Vinícius Jr. 82',
      rawGoalsB: 'Lamine Yamal 41',
      season: 'TEMPORADA 9',
      matchweek: 'RODADA 4',
    };

    // Step 1
    const v1 = buildStep1View({ ...base, teamACode: null, teamBCode: null });
    const r1 = recoverSessionFromMessage(parseCustomId(encodeId('l12', { ...base, teamACode: null, teamBCode: null, leagueIdx: 2 })), '12345', { components: v1 });
    assert.ok(r1);
    assert.equal(r1.photoUrl, TEST_PHOTO_URL);
    assert.equal(r1.leagueIdx, 2);

    // Step 2
    const v2 = buildStep2View({ ...base, teamBCode: null });
    const r2 = recoverSessionFromMessage(parseCustomId(encodeId('tb', { ...base, teamBCode: null })), '12345', { components: v2 });
    assert.ok(r2);
    assert.equal(r2.photoUrl, TEST_PHOTO_URL);
    assert.equal(r2.teamACode, 'RMA');

    // Step 3 (full recovery including season, matchweek, AND scorers!)
    const v3 = buildStep3View(base);
    const r3 = recoverSessionFromMessage(parseCustomId(encodeId('gen', base)), '12345', { components: v3 });
    assert.ok(r3);
    assert.equal(r3.photoUrl, TEST_PHOTO_URL);
    assert.equal(r3.teamACode, 'RMA');
    assert.equal(r3.teamBCode, 'BAR');
    assert.equal(r3.scoreA, 3);
    assert.equal(r3.scoreB, 1);
    assert.equal(r3.season, 'TEMPORADA 9');
    assert.equal(r3.matchweek, 'RODADA 4');
    assert.deepEqual(parseScorers(r3.rawGoalsA), parseScorers(base.rawGoalsA));
    assert.deepEqual(parseScorers(r3.rawGoalsB), parseScorers(base.rawGoalsB));

    // Step 4 private card
    const v4 = buildStep4View(base, 'mural-rma-bar.png', false);
    const r4 = recoverSessionFromMessage(parseCustomId(encodeId('pub', base)), '12345', { components: v4 });
    assert.ok(r4);
    assert.equal(r4.photoUrl, TEST_PHOTO_URL);
    assert.equal(r4.season, 'TEMPORADA 9');
    assert.equal(r4.matchweek, 'RODADA 4');
    assert.equal(r4.teamACode, 'RMA');
    assert.equal(r4.teamBCode, 'BAR');

    // Returns null if no thumbnail URL exists at all
    assert.equal(recoverSessionFromMessage(parseCustomId(encodeId('s1', base)), '12345', { components: [] }), null);
  });

  console.log('\n=== 7. Discord Components V2 schema validation (ALL views & ALL 32 clubs) ===');
  await check('Step 1 & Step 2 valid across all 4 leagues (empty & selected)', () => {
    for (let i = 0; i < LEAGUES.length; i += 1) {
      validateComponentTree(buildStep1View({ id: 's1e', photoUrl: TEST_PHOTO_URL, leagueIdx: i, teamACode: null, teamBCode: null }), `Step1-empty-L${i}`);
      validateComponentTree(buildStep1View({ id: 's1s', photoUrl: TEST_PHOTO_URL, leagueIdx: i, teamACode: 'NOTT', teamBCode: null }), `Step1-sel-L${i}`);
      validateComponentTree(buildStep2View({ id: 's2e', photoUrl: TEST_PHOTO_URL, leagueIdx: i, teamACode: 'ATM', teamBCode: null }), `Step2-empty-L${i}`);
      validateComponentTree(buildStep2View({ id: 's2s', photoUrl: TEST_PHOTO_URL, leagueIdx: i, teamACode: 'ATM', teamBCode: 'NOTT' }), `Step2-sel-L${i}`);
    }
  });

  await check('Step 3, Step 4 (private & public), SVG FileBuilder, /times, Info, progressBar', () => {
    const sZero = { id: 'z0', photoUrl: TEST_PHOTO_URL, leagueIdx: 0, teamACode: 'ATM', teamBCode: 'NOTT', scoreA: 0, scoreB: 0, rawGoalsA: '', rawGoalsB: '', season: 'TEMPORADA 8', matchweek: 'RODADA 1' };
    const sFull = { ...sZero, id: 'f1', scoreA: 6, scoreB: 4, rawGoalsA: 'Griezmann 9 58, Álvarez 22 45+2, Morata 77, Koke 90+1', rawGoalsB: 'Wood 14 38, Gibbs-White 66, Hudson-Odoi 88' };
    validateComponentTree(buildStep3View(sZero), 'Step3-0x0');
    validateComponentTree(buildStep3View(sFull), 'Step3-6x4');
    validateComponentTree(buildStep4View(sFull, 'mural-atm-nott.png', false), 'Step4-private');
    validateComponentTree(buildStep4View(sFull, 'mural-atm-nott.png', true), 'Step4-public');
    validateComponentTree(buildSvgFileView('mural-atm-nott.svg'), 'SVG-FileBuilder');
    validateComponentTree(buildClubsDirectoryView(), 'ClubsDirectory');
    validateComponentTree(buildInfoContainer('!', 'Teste de aviso'), 'InfoContainer');
    assert.ok(progressBar(1, 4).includes('Etapa 1/4'));
    assert.ok(progressBar(4, 4).includes('Pronto'));
  });

  await check('buildScoreModal valid for empty values and ALL 32 club names (label <= 45 chars)', () => {
    assert.ok(clampLabel('X'.repeat(80)).length <= 45);
    for (const c of CLUBS) {
      const mEmpty = buildScoreModal({ id: 'me', teamACode: c.code, teamBCode: c.code, scoreA: 0, scoreB: 0, rawGoalsA: '', rawGoalsB: '', season: '', matchweek: '' });
      validateComponentTree([mEmpty], `Modal-empty-${c.code}`);
      const mFull = buildScoreModal({ id: 'mf', teamACode: c.code, teamBCode: c.code, scoreA: 3, scoreB: 2, rawGoalsA: 'A 10', rawGoalsB: 'B 20', season: 'T8', matchweek: 'R1' });
      validateComponentTree([mFull], `Modal-full-${c.code}`);
    }
  });

  console.log('\n=== 8. Image proxy, MIME magic bytes & end-to-end renderPoster ===');
  await check('buildDiscordJpegProxyUrl rewrites CDN/media URLs & skips external/SVG', () => {
    const rewritten = buildDiscordJpegProxyUrl(TEST_PHOTO_URL);
    assert.ok(rewritten.startsWith('https://media.discordapp.net/ephemeral-attachments/'));
    assert.ok(rewritten.includes('format=jpeg'));
    assert.ok(rewritten.includes('ex=abc') && rewritten.includes('hm=ghi'));
    assert.equal(buildDiscordJpegProxyUrl('https://cdn.discordapp.com/a/b/logo.svg?ex=1'), null);
    assert.equal(buildDiscordJpegProxyUrl('https://example.com/photo.jpg'), null);
  });

  await check('detectImageMime identifies PNG/JPEG/GIF/WebP/SVG and rejects WebP cleanly', () => {
    assert.equal(detectImageMime(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a])), 'image/png');
    assert.equal(detectImageMime(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), 'image/jpeg');
    assert.equal(detectImageMime(Buffer.from('GIF89a', 'ascii')), 'image/gif');
    assert.equal(detectImageMime(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>', 'utf8')), 'image/svg+xml');
    const fakeWebp = Buffer.from('RIFF\x1e\x00\x00\x00WEBPVP8 ', 'latin1');
    assert.equal(detectImageMime(fakeWebp), 'image/webp');
    assert.throws(() => validateAndEncodeImage(fakeWebp, 'image/webp'), /WebP/i);
    assert.throws(() => validateAndEncodeImage(Buffer.alloc(0), 'image/png'), /vazia/i);
  });

  if (fs.existsSync(LOCAL_BG)) {
    await check('renderPoster 3x1 multi-goal (PNG + SVG, valid signature, zero unreplaced placeholders)', async () => {
      const r = await renderPoster({
        teamA: { name: 'REAL MADRID', logoPath: path.join(__dirname, 'assets/clubs/rma.png') },
        teamB: { name: 'BARCELONA', logoPath: path.join(__dirname, 'assets/clubs/bar.png') },
        scoreA: 3,
        scoreB: 1,
        scorersA: [{ name: 'Mbappé', minute: [18, 64] }, { name: 'Vinícius Jr.', minute: 82 }],
        scorersB: [{ name: 'Lamine Yamal', minute: 41 }],
        season: 'TEMPORADA 8',
        matchweek: 'RODADA 1',
        bgImageUrl: LOCAL_BG,
        leagueLogoPath: UTSD_LOGO,
      }, 'ambos');
      assert.equal(r.pngBuffer.subarray(0, 4).toString('hex'), '89504e47');
      assert.deepEqual(getImageDimensions(r.pngBuffer), { width: 1920, height: 1080 });
      assert.ok(r.pngBuffer.length > 100_000);
      assert.equal(r.svgMarkup.match(/\{\{[^}]+\}\}/g), null);
      assert.ok(r.svgMarkup.includes("18&apos;, 64&apos;"));
    });

    await check('renderPoster 0x0 clean sheet & 10x0 blowout & XML escaping', async () => {
      const z = await renderPoster({
        teamA: { name: 'INTER', logoPath: path.join(__dirname, 'assets/clubs/int.png') },
        teamB: { name: 'MILAN', logoPath: path.join(__dirname, 'assets/clubs/mil.png') },
        scoreA: 0, scoreB: 0, scorersA: [], scorersB: [],
        bgImageUrl: LOCAL_BG, leagueLogoPath: UTSD_LOGO,
      }, 'svg');
      assert.ok(!z.svgMarkup.includes('id="scorers-spine"'));
      assert.equal(z.svgMarkup.match(/\{\{[^}]+\}\}/g), null);

      const ten = Array.from({ length: 10 }, (_, i) => ({ name: i === 0 ? `O'Brien & <Jr> "X"` : `Jogador ${i + 1}`, minute: i * 9 + 2 }));
      const b = await renderPoster({
        teamA: { name: 'NOTTINGHAM FOREST', logoPath: path.join(__dirname, 'assets/clubs/nott.png') },
        teamB: { name: 'ARSENAL', logoPath: path.join(__dirname, 'assets/clubs/ars.png') },
        scoreA: 10, scoreB: 0, scorersA: ten, scorersB: [],
        bgImageUrl: LOCAL_BG, leagueLogoPath: UTSD_LOGO,
      }, 'ambos');
      assert.equal(b.pngBuffer.subarray(0, 4).toString('hex'), '89504e47');
      assert.deepEqual(getImageDimensions(b.pngBuffer), { width: 1920, height: 1080 });
      assert.ok(b.svgMarkup.includes('&amp;') && b.svgMarkup.includes('&lt;JR&gt;'));
      assert.equal(b.svgMarkup.match(/\{\{[^}]+\}\}/g), null);
    });
  }

  await check('getImageDimensions parses PNG, JPEG, GIF headers and handles invalid buffers', () => {
    // PNG 1920x1080 IHDR header
    const pngHdr = Buffer.alloc(24);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(pngHdr, 0);
    pngHdr.writeUInt32BE(1920, 16);
    pngHdr.writeUInt32BE(1080, 20);
    assert.deepEqual(getImageDimensions(pngHdr), { width: 1920, height: 1080 });

    // GIF 640x480 header
    const gifHdr = Buffer.alloc(10);
    gifHdr.write('GIF89a', 0, 'ascii');
    gifHdr.writeUInt16LE(640, 6);
    gifHdr.writeUInt16LE(480, 8);
    assert.deepEqual(getImageDimensions(gifHdr), { width: 640, height: 480 });

    // Minimal JPEG with APP0 + SOF0 (1280x720)
    const jpgHdr = Buffer.from([
      0xff, 0xd8,
      0xff, 0xe0, 0x00, 0x04, 0x00, 0x00,
      0xff, 0xc0, 0x00, 0x0b, 0x08, 0x02, 0xd0, 0x05, 0x00, 0x01, 0x01, 0x11, 0x00,
      0xff, 0xd9,
    ]);
    assert.deepEqual(getImageDimensions(jpgHdr), { width: 1280, height: 720 });

    // Real PNG asset dimensions
    const logoDims = getImageDimensions(fs.readFileSync(UTSD_LOGO));
    assert.ok(logoDims && logoDims.width > 0 && logoDims.height > 0);

    // Invalid/short buffers
    assert.equal(getImageDimensions(Buffer.alloc(0)), null);
    assert.equal(getImageDimensions(Buffer.from('not an image at all')), null);
  });

  await check('computeCoverCropRect handles inner frame (29,29,1862,791), 21:9, 16:9, 4:3, 1:1, 9:16, and null fallback', () => {
    const assertEsquadro = (rect, imgW, imgH, label) => {
      assert.ok(rect.x <= DEFAULT_FRAME.x + 0.01, `${label}: gap on left (${rect.x})`);
      assert.ok(rect.x + rect.width >= DEFAULT_FRAME.x + DEFAULT_FRAME.width - 0.1, `${label}: gap on right`);
      assert.ok(rect.y <= DEFAULT_FRAME.y + 0.01, `${label}: gap on top (${rect.y})`);
      assert.ok(rect.y + rect.height >= DEFAULT_FRAME.y + DEFAULT_FRAME.height - 0.1, `${label}: gap on bottom`);
      assert.ok(Math.abs(rect.width / rect.height - imgW / imgH) < 0.01, `${label}: aspect ratio distorted`);
    };

    // Exact match for inner frame
    const exact = computeCoverCropRect(1862, 791);
    assert.deepEqual(exact, { x: 29, y: 29, width: 1862, height: 791, preserveAspectRatio: 'none' });
    assertEsquadro(exact, 1862, 791, 'exact');

    // Ultrawide 21:9 (2560x1080) centered horizontally
    const wide = computeCoverCropRect(2560, 1080);
    assert.equal(wide.height, 791);
    assert.ok(wide.x < 29);
    assert.equal(wide.y, 29);
    assertEsquadro(wide, 2560, 1080, '21:9');

    // Standard 16:9 (1920x1080)
    const sixteenNine = computeCoverCropRect(1920, 1080);
    assert.equal(sixteenNine.width, 1862);
    assert.ok(sixteenNine.height > 1040);
    assert.equal(sixteenNine.x, 29);
    assert.ok(sixteenNine.y < 29);
    assertEsquadro(sixteenNine, 1920, 1080, '16:9');

    // Standard 4:3 (1600x1200)
    const fourThree = computeCoverCropRect(1600, 1200);
    assert.equal(fourThree.width, 1862);
    assert.ok(fourThree.height > 1390);
    assertEsquadro(fourThree, 1600, 1200, '4:3');

    // Square 1:1 (900x900)
    const sq = computeCoverCropRect(900, 900);
    assert.equal(sq.width, 1862);
    assert.equal(sq.height, 1862);
    assertEsquadro(sq, 900, 900, '1:1');

    // Portrait 9:16 (900x1600)
    const tall = computeCoverCropRect(900, 1600);
    assert.equal(tall.width, 1862);
    assert.ok(tall.height > 3300);
    assertEsquadro(tall, 900, 1600, '9:16');

    // Fallback when dimensions unknown
    assert.deepEqual(computeCoverCropRect(null, null), {
      x: 29,
      y: 29,
      width: 1862,
      height: 791,
      preserveAspectRatio: 'xMidYMid slice',
    });
  });

  await check('computeSmartCoverCrop protects heads, lifts low groups, centers off-center faces, and keeps esquadro', () => {
    const assertEsquadro = (rect, imgW, imgH, label) => {
      assert.ok(rect.x <= DEFAULT_FRAME.x + 0.01, `${label}: gap left`);
      assert.ok(rect.x + rect.width >= DEFAULT_FRAME.x + DEFAULT_FRAME.width - 0.1, `${label}: gap right`);
      assert.ok(rect.y <= DEFAULT_FRAME.y + 0.01, `${label}: gap top`);
      assert.ok(rect.y + rect.height >= DEFAULT_FRAME.y + DEFAULT_FRAME.height - 0.1, `${label}: gap bottom`);
      assert.ok(Math.abs(rect.width / rect.height - imgW / imgH) < 0.01, `${label}: distortion`);
    };

    // 1 face near top -> must clamp y === 29 so head is NEVER cropped
    const topFace = computeSmartCoverCrop(1920, 1080, {
      faces: [{ cx: 0.5, cy: 0.12, sizeX: 0.08, sizeY: 0.14, q: 40, headTop: 0.01, headBottom: 0.21 }],
    });
    assert.equal(topFace.y, DEFAULT_FRAME.y);
    assertEsquadro(topFace, 1920, 1080, 'topFace');

    // 3 faces low in frame -> must lift faces up (y < 29) above scoreboard
    const lowGroup = computeSmartCoverCrop(1920, 1080, {
      faces: [
        { cx: 0.3, cy: 0.56, sizeX: 0.07, sizeY: 0.12, q: 30, headTop: 0.46, headBottom: 0.64 },
        { cx: 0.5, cy: 0.56, sizeX: 0.08, sizeY: 0.14, q: 50, headTop: 0.45, headBottom: 0.65 },
        { cx: 0.7, cy: 0.56, sizeX: 0.07, sizeY: 0.12, q: 25, headTop: 0.46, headBottom: 0.64 },
      ],
    });
    assert.ok(lowGroup.y < DEFAULT_FRAME.y, `Expected low group lifted (<29), got ${lowGroup.y}`);
    assertEsquadro(lowGroup, 1920, 1080, 'lowGroup');

    // Off-center right faces in 21:9 -> shifts x left to center them
    const offCenter = computeSmartCoverCrop(2560, 1080, {
      faces: [
        { cx: 0.76, cy: 0.30, sizeX: 0.06, sizeY: 0.14, q: 40, headTop: 0.19, headBottom: 0.39 },
        { cx: 0.82, cy: 0.32, sizeX: 0.06, sizeY: 0.14, q: 40, headTop: 0.21, headBottom: 0.41 },
      ],
    });
    const centered219 = computeCoverCropRect(2560, 1080);
    assert.ok(offCenter.x < centered219.x, `Expected shift left for right-side faces (${offCenter.x} vs ${centered219.x})`);
    assertEsquadro(offCenter, 2560, 1080, 'offCenter');

    // Saliency fallback when zero faces detected
    const sal = computeSmartCoverCrop(2560, 1080, { faces: [], saliency: { x: 0.80, y: 0.35 } });
    assert.ok(sal.x < centered219.x);
    assertEsquadro(sal, 2560, 1080, 'saliency');
  });

  if (fs.existsSync(LOCAL_BG)) {
    await check('analyzeImageFraming detects multiple faces in real football squad photo', () => {
      const { Resvg } = require('@resvg/resvg-js');
      const buf = fs.readFileSync(LOCAL_BG);
      const dims = getImageDimensions(buf);
      const uri = `data:image/jpeg;base64,${buf.toString('base64')}`;
      const framing = analyzeImageFraming(uri, dims.width, dims.height, () => Resvg);
      assert.equal(framing.method, 'faces');
      assert.ok(framing.faceCount >= 3, `Expected >= 3 faces, got ${framing.faceCount}`);
    });
  }

  await check('renderPoster crops 16:9, 1:1, and 9:16 images to exact 1920x1080 with pure obsidian outer matte', async () => {
    const { Resvg } = require('@resvg/resvg-js');
    const makeTestPng = (w, h) => {
      const r = Math.min(w, h) * 0.25;
      const cy = Math.round(h * 0.35);
      const s = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="${w}" height="${h}" fill="#183868"/><circle cx="${w / 2}" cy="${cy}" r="${r}" fill="#ffdd00"/></svg>`;
      return new Resvg(s, { font: { loadSystemFonts: false } }).render().asPng();
    };
    const cases = [
      ['16x9', 160, 90],
      ['1x1', 100, 100],
      ['9x16', 90, 160],
    ];
    for (const [label, w, h] of cases) {
      const buf = makeTestPng(w, h);
      const dataUri = `data:image/png;base64,${buf.toString('base64')}`;
      const r = await renderPoster({
        teamA: { name: 'LIVERPOOL', logoPath: path.join(__dirname, 'assets/clubs/liv.png') },
        teamB: { name: 'ARSENAL', logoPath: path.join(__dirname, 'assets/clubs/ars.png') },
        scoreA: 3,
        scoreB: 1,
        scorersA: [{ name: 'Salah', minute: 18 }],
        scorersB: [{ name: 'Saka', minute: 42 }],
        bgImageUrl: dataUri,
        leagueLogoPath: UTSD_LOGO,
      }, 'ambos');
      assert.deepEqual(getImageDimensions(r.pngBuffer), { width: 1920, height: 1080 }, `${label}: output must be 1920x1080`);
      assert.equal(r.svgMarkup.match(/\{\{[^}]+\}\}/g), null, `${label}: unreplaced placeholder`);
      assert.ok(r.svgMarkup.includes(`preserveAspectRatio="none"`), `${label}: explicit cover-crop missing`);
      assert.ok(r.svgMarkup.includes(`clip-path="url(#frame-inner-clip)"`), `${label}: frame-inner-clip missing`);
      assert.ok(r.svgMarkup.includes(`clip-path="url(#bg-photo-clip)"`), `${label}: clipPath missing`);

      // Verify outer 28px matte border is strictly pure #040710 (zero background leak outside esquadro)
      if (label === '16x9') {
        const rendered = new Resvg(r.svgMarkup, { fitTo: { mode: 'width', value: 480 }, font: { loadSystemFonts: false } }).render();
        const px = rendered.pixels;
        for (const [ox, oy] of [[2, 2], [477, 2], [2, 135], [477, 135]]) {
          const i = (oy * rendered.width + ox) * 4;
          assert.ok(
            px[i] <= 6 && px[i + 1] <= 9 && px[i + 2] <= 18,
            `Outer matte leak at (${ox},${oy}): rgb(${px[i]},${px[i + 1]},${px[i + 2]})`
          );
        }
      }
    }
  });

  const rssMb = process.memoryUsage().rss / (1024 * 1024);
  const heapMb = process.memoryUsage().heapUsed / (1024 * 1024);
  console.log(`\n  RAM RSS after renders: ${mb(process.memoryUsage().rss)} (Heap: ${mb(process.memoryUsage().heapUsed)})`);
  assert.ok(heapMb < 35, `JS Heap too high: ${heapMb.toFixed(1)} MB`);
  assert.ok(rssMb < 205, `RSS too high: ${rssMb.toFixed(1)} MB`);

  console.log('\n=== 9. Live Discord REST verification (read-only, no Gateway) ===');
  const envPath = path.join(__dirname, '.env');
  if (fs.existsSync(envPath)) {
    const token = (fs.readFileSync(envPath, 'utf8').match(/^DISCORD_TOKEN=(.+)$/m) || [])[1]?.trim();
    if (token) {
      await check('Global commands empty, guilds have admin-only [placar, times], 54 app emojis live', async () => {
        const headers = { Authorization: 'Bot ' + token };
        const appRes = await fetch('https://discord.com/api/v10/applications/@me', { headers });
        assert.equal(appRes.status, 200, `Discord auth returned ${appRes.status}`);
        const app = await appRes.json();

        const globalCmds = await (await fetch(`https://discord.com/api/v10/applications/${app.id}/commands`, { headers })).json();
        assert.deepEqual(globalCmds.map((c) => c.name), [], 'Expected zero global commands');

        const guilds = await (await fetch('https://discord.com/api/v10/users/@me/guilds', { headers })).json();
        assert.ok(Array.isArray(guilds) && guilds.length > 0, 'Bot has no guilds');
        for (const g of guilds) {
          const cmds = await (await fetch(`https://discord.com/api/v10/applications/${app.id}/guilds/${g.id}/commands`, { headers })).json();
          const names = cmds.map((c) => c.name).sort();
          assert.deepEqual(names, ['placar', 'times'], `Unexpected commands in ${g.name}: ${names}`);
          for (const cmd of cmds) {
            assert.equal(cmd.default_member_permissions, '8', `Command ${cmd.name} in ${g.name} is not Administrator-only`);
          }
        }

        const liveEmojis = await (await fetch(`https://discord.com/api/v10/applications/${app.id}/emojis`, { headers })).json();
        const liveIds = new Set((liveEmojis.items || []).map((e) => e.id));
        for (const eid of VALID_EMOJI_IDS) {
          assert.ok(liveIds.has(eid), `Emoji ${eid} missing from Discord app`);
        }
      });
    }
  }

  console.log(`\nALL ${passed} TESTS PASSED!`);
}

run().catch((err) => {
  console.error('\nTEST FAILED:', err);
  process.exit(1);
});
