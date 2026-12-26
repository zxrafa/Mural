'use strict';

const fs = require('node:fs');
const path = require('node:path');

// Offline MIT-licensed pico facefinder cascade (239 KB) — zero external dependencies.
const FACEFINDER_PATH = path.join(__dirname, 'models', 'facefinder');

// Inner editorial photo frame inside the 1px white border (x=28.5, y=28.5, w=1863, h=1023).
const DEFAULT_FRAME = Object.freeze({
  x: 29,
  y: 29,
  width: 1862,
  height: 791, // 29..820 (bottom-scrim reaches 100% opaque #040710 at y=788.4)
  safeTopY: 75,
  idealFaceY: 264,
  safeBottomY: 585,
  defaultFocusY: 0.20,
});

function clamp(value, min, max) {
  if (min > max) return min;
  return Math.max(min, Math.min(max, value));
}

/* ── Embedded MIT-licensed pico.js runtime (https://github.com/nenadmarkus/picojs) ── */

function unpackCascade(bytes) {
  const dview = new DataView(new ArrayBuffer(4));
  let p = 8;

  dview.setUint8(0, bytes[p]);
  dview.setUint8(1, bytes[p + 1]);
  dview.setUint8(2, bytes[p + 2]);
  dview.setUint8(3, bytes[p + 3]);
  const tdepth = dview.getInt32(0, true);
  p += 4;

  dview.setUint8(0, bytes[p]);
  dview.setUint8(1, bytes[p + 1]);
  dview.setUint8(2, bytes[p + 2]);
  dview.setUint8(3, bytes[p + 3]);
  const ntrees = dview.getInt32(0, true);
  p += 4;

  const pow2tdepth = 1 << tdepth;
  const codeStride = 4 * pow2tdepth - 4;
  const tcodes = new Int8Array(ntrees * 4 * pow2tdepth);
  const tpreds = new Float32Array(ntrees * pow2tdepth);
  const thresh = new Float32Array(ntrees);

  let tcOff = 0;
  let tpOff = 0;
  for (let t = 0; t < ntrees; t += 1) {
    tcOff += 4; // node 0 padding
    for (let i = 0; i < codeStride; i += 1) {
      tcodes[tcOff + i] = bytes[p + i];
    }
    tcOff += codeStride;
    p += codeStride;

    for (let i = 0; i < pow2tdepth; i += 1) {
      dview.setUint8(0, bytes[p]);
      dview.setUint8(1, bytes[p + 1]);
      dview.setUint8(2, bytes[p + 2]);
      dview.setUint8(3, bytes[p + 3]);
      tpreds[tpOff + i] = dview.getFloat32(0, true);
      p += 4;
    }
    tpOff += pow2tdepth;

    dview.setUint8(0, bytes[p]);
    dview.setUint8(1, bytes[p + 1]);
    dview.setUint8(2, bytes[p + 2]);
    dview.setUint8(3, bytes[p + 3]);
    thresh[t] = dview.getFloat32(0, true);
    p += 4;
  }

  return function classifyRegion(r, c, s, pixels, ldim) {
    const rFixed = 256 * r;
    const cFixed = 256 * c;
    let root = 0;
    let o = 0.0;

    for (let i = 0; i < ntrees; i += 1) {
      let idx = 1;
      for (let j = 0; j < tdepth; j += 1) {
        const base = root + 4 * idx;
        const p1 = pixels[((rFixed + tcodes[base] * s) >> 8) * ldim + ((cFixed + tcodes[base + 1] * s) >> 8)];
        const p2 = pixels[((rFixed + tcodes[base + 2] * s) >> 8) * ldim + ((cFixed + tcodes[base + 3] * s) >> 8)];
        idx = 2 * idx + (p1 <= p2 ? 1 : 0);
      }

      o += tpreds[pow2tdepth * i + idx - pow2tdepth];
      if (o <= thresh[i]) return -1;
      root += 4 * pow2tdepth;
    }
    return o - thresh[ntrees - 1];
  };
}

function runCascade(image, classifyRegion, params) {
  const { pixels, nrows, ncols, ldim } = image;
  const { shiftfactor, minsize, maxsize, scalefactor } = params;
  const detections = [];
  let scale = minsize;

  while (scale <= maxsize) {
    const step = Math.max(shiftfactor * scale, 1) >> 0;
    const offset = (scale / 2 + 1) >> 0;

    for (let r = offset; r <= nrows - offset; r += step) {
      for (let c = offset; c <= ncols - offset; c += step) {
        const q = classifyRegion(r, c, scale, pixels, ldim);
        if (q > 0.0) {
          detections.push([r, c, scale, q]);
        }
      }
    }
    scale *= scalefactor;
  }

  return detections;
}

function clusterDetections(dets, iouThreshold) {
  dets.sort((a, b) => b[3] - a[3]);
  const nTotal = dets.length;
  const assignments = new Uint8Array(nTotal);
  const clusters = [];

  for (let i = 0; i < nTotal; i += 1) {
    if (assignments[i] !== 0) continue;
    const d1 = dets[i];
    const r1 = d1[0];
    const c1 = d1[1];
    const s1 = d1[2];
    const r1Min = r1 - s1 / 2;
    const r1Max = r1 + s1 / 2;
    const c1Min = c1 - s1 / 2;
    const c1Max = c1 + s1 / 2;
    const area1 = s1 * s1;

    let sumR = 0;
    let sumC = 0;
    let sumS = 0;
    let sumQ = 0;
    let count = 0;

    for (let j = i; j < nTotal; j += 1) {
      if (assignments[j] !== 0) continue;
      const d2 = dets[j];
      const r2 = d2[0];
      const c2 = d2[1];
      const s2 = d2[2];
      const overr = Math.max(0, Math.min(r1Max, r2 + s2 / 2) - Math.max(r1Min, r2 - s2 / 2));
      if (overr <= 0) continue;
      const overc = Math.max(0, Math.min(c1Max, c2 + s2 / 2) - Math.max(c1Min, c2 - s2 / 2));
      if (overc <= 0) continue;
      const inter = overr * overc;
      const iou = inter / (area1 + s2 * s2 - inter);
      if (iou > iouThreshold) {
        assignments[j] = 1;
        sumR += r2;
        sumC += c2;
        sumS += s2;
        sumQ += d2[3];
        count += 1;
      }
    }

    clusters.push([sumR / count, sumC / count, sumS / count, sumQ]);
  }

  return clusters;
}

// Lazy-loaded once on first poster render to keep idle bot RAM minimal.
let cachedClassifier = null;
function getFaceClassifier() {
  if (!cachedClassifier) {
    const raw = fs.readFileSync(FACEFINDER_PATH);
    const bytes = new Int8Array(raw.buffer, raw.byteOffset, raw.byteLength);
    cachedClassifier = unpackCascade(bytes);
  }
  return cachedClassifier;
}

/**
 * Detects foreground faces from an 8-bit grayscale image buffer.
 * Filters out tiny background stadium crowd faces so only main subjects drive the crop.
 */
function detectFacesFromGrayscale(gray, w, h) {
  if (!gray || w < 24 || h < 24) return [];
  const classifyRegion = getFaceClassifier();
  const minDim = Math.min(w, h);
  const dets = runCascade(
    { pixels: gray, nrows: h, ncols: w, ldim: w },
    classifyRegion,
    {
      shiftfactor: 0.08,
      scalefactor: 1.08,
      minsize: Math.max(18, Math.round(minDim * 0.06)),
      maxsize: Math.round(minDim * 0.72),
    }
  );
  const clusters = clusterDetections(dets, 0.25);

  const minFaceSize = minDim * 0.055;
  const candidates = clusters.filter((d) => d[3] >= 3.0 && d[2] >= minFaceSize);
  if (candidates.length === 0) return [];

  let largestSize = 0;
  for (let i = 0; i < candidates.length; i += 1) {
    if (candidates[i][2] > largestSize) largestSize = candidates[i][2];
  }

  const subjects = candidates
    .filter((d) => d[2] >= largestSize * 0.42)
    .sort((a, b) => b[3] - a[3]);

  return subjects.map(([r, c, s, q]) => ({
    cx: c / w,
    cy: r / h,
    sizeX: s / w,
    sizeY: s / h,
    q,
    headTop: Math.max(0, (r - s * 0.78) / h),
    headBottom: Math.min(1, (r + s * 0.65) / h),
    headLeft: Math.max(0, (c - s * 0.60) / w),
    headRight: Math.min(1, (c + s * 0.60) / w),
  }));
}

/**
 * Lightweight 24x16 grid saliency fallback combining edge contrast, saturation,
 * warm skin-tone presence, and a gentle upper-middle compositional prior.
 */
function computeSaliencyFocus(rgba, w, h) {
  if (!rgba || w < 16 || h < 16) return null;
  const gridX = 24;
  const gridY = 16;
  const cellScores = new Float32Array(gridX * gridY);
  const cellCounts = new Uint32Array(gridX * gridY);

  const stepX = w > 240 ? 2 : 1;
  const stepY = h > 160 ? 2 : 1;
  const rowStride = w * 4;

  for (let y = 0; y < h - 1; y += stepY) {
    const gy = Math.min(gridY - 1, Math.floor((y / h) * gridY));
    const rowOff = y * rowStride;
    for (let x = 0; x < w - 1; x += stepX) {
      const i = rowOff + x * 4;
      const r = rgba[i];
      const g = rgba[i + 1];
      const b = rgba[i + 2];

      const lum = r * 0.299 + g * 0.587 + b * 0.114;
      const iRight = i + 4;
      const iDown = i + rowStride;
      const lumR = rgba[iRight] * 0.299 + rgba[iRight + 1] * 0.587 + rgba[iRight + 2] * 0.114;
      const lumD = rgba[iDown] * 0.299 + rgba[iDown + 1] * 0.587 + rgba[iDown + 2] * 0.114;
      const edge = Math.abs(lum - lumR) + Math.abs(lum - lumD);

      const maxC = r > g ? (r > b ? r : b) : (g > b ? g : b);
      const minC = r < g ? (r < b ? r : b) : (g < b ? g : b);
      const sat = maxC > 0 ? (maxC - minC) / maxC : 0;

      // Subtle warm skin-tone cue (YCbCr approximation in RGB)
      const isSkin = r > 80 && g > 35 && b > 20 && r > g && r > b && r - Math.min(g, b) > 15;
      const skinBoost = isSkin ? 28 : 0;

      const gx = Math.min(gridX - 1, Math.floor((x / w) * gridX));
      const idx = gy * gridX + gx;
      cellScores[idx] += edge + sat * 18 + skinBoost;
      cellCounts[idx] += 1;
    }
  }

  const weighted = new Float32Array(gridX * gridY);
  let maxScore = 0;
  for (let gy = 0; gy < gridY; gy += 1) {
    const ny = (gy + 0.5) / gridY;
    const yPrior = ny >= 0.15 && ny <= 0.65 ? 1.25 : 0.72;
    for (let gx = 0; gx < gridX; gx += 1) {
      const nx = (gx + 0.5) / gridX;
      const xPrior = nx >= 0.20 && nx <= 0.80 ? 1.20 : 0.80;
      const idx = gy * gridX + gx;
      const count = cellCounts[idx] || 1;
      const score = (cellScores[idx] / count) * yPrior * xPrior;
      weighted[idx] = score;
      if (score > maxScore) maxScore = score;
    }
  }

  if (maxScore <= 1e-4) return null;

  // Keep top 20% highest-energy cells
  const sorted = Array.from(weighted).sort((a, b) => b - a);
  const cutoff = Math.max(sorted[Math.floor(sorted.length * 0.2)] || 0, maxScore * 0.45);

  let sumW = 0;
  let sumX = 0;
  let sumY = 0;
  for (let gy = 0; gy < gridY; gy += 1) {
    const ny = (gy + 0.5) / gridY;
    for (let gx = 0; gx < gridX; gx += 1) {
      const val = weighted[gy * gridX + gx];
      if (val < cutoff) continue;
      const nx = (gx + 0.5) / gridX;
      sumW += val;
      sumX += nx * val;
      sumY += ny * val;
    }
  }

  if (sumW <= 1e-4) return null;
  return {
    x: clamp(sumX / sumW, 0, 1),
    y: clamp(sumY / sumW, 0, 1),
  };
}

/**
 * Downscales the image via Resvg (maxDim=420) and runs multi-face detection
 * with a lightweight saliency fallback. Frees all temporary buffers promptly.
 */
function analyzeImageFraming(dataUri, imgW, imgH, getResvgFn) {
  if (!dataUri || !imgW || !imgH || imgW <= 0 || imgH <= 0) {
    return { faces: [], faceCount: 0, saliency: null, method: 'default' };
  }

  const maxDim = 420;
  const scale = Math.min(1, maxDim / Math.max(imgW, imgH));
  const w = Math.max(32, Math.round(imgW * scale));
  const h = Math.max(32, Math.round(imgH * scale));

  let resvg = null;
  let rendered = null;
  let rgba = null;
  let gray = null;

  try {
    const Resvg = getResvgFn();
    const miniSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><image width="${w}" height="${h}" preserveAspectRatio="none" href="${dataUri}" /></svg>`;
    resvg = new Resvg(miniSvg, { font: { loadSystemFonts: false } });
    rendered = resvg.render();
    rgba = rendered.pixels;

    const pixelCount = w * h;
    gray = new Uint8Array(pixelCount);
    for (let i = 0, j = 0; i < pixelCount; i += 1, j += 4) {
      gray[i] = Math.round(rgba[j] * 0.299 + rgba[j + 1] * 0.587 + rgba[j + 2] * 0.114);
    }

    const faces = detectFacesFromGrayscale(gray, w, h);
    if (faces.length > 0) {
      return { faces, faceCount: faces.length, saliency: null, method: 'faces' };
    }

    const saliency = computeSaliencyFocus(rgba, w, h);
    return {
      faces: [],
      faceCount: 0,
      saliency,
      method: saliency ? 'saliency' : 'default',
    };
  } finally {
    gray = null;
    rgba = null;
    rendered = null;
    resvg = null;
  }
}

/**
 * Computes undistorted cover-crop geometry strictly clamped inside `frame` (zero gaps,
 * zero background leaking outside the border frame / esquadro).
 */
function computeSmartCoverCrop(imgW, imgH, analysis = null, frame = DEFAULT_FRAME) {
  const f = { ...DEFAULT_FRAME, ...(frame || {}) };
  if (!imgW || !imgH || imgW <= 0 || imgH <= 0) {
    return {
      x: f.x,
      y: f.y,
      width: f.width,
      height: f.height,
      preserveAspectRatio: 'xMidYMid slice',
    };
  }

  const scale = Math.max(f.width / imgW, f.height / imgH);
  const drawW = imgW * scale;
  const drawH = imgH * scale;
  const minX = f.x + f.width - drawW;
  const maxX = f.x;
  const minY = f.y + f.height - drawH;
  const maxY = f.y;

  let x;
  let y;

  const faces = analysis && Array.isArray(analysis.faces) ? analysis.faces : [];
  if (faces.length > 0) {
    let groupTop = 1;
    let groupBottom = 0;
    let totalW = 0;
    let sumCx = 0;
    let sumCy = 0;

    for (let i = 0; i < faces.length; i += 1) {
      const fc = faces[i];
      if (fc.headTop < groupTop) groupTop = fc.headTop;
      if (fc.headBottom > groupBottom) groupBottom = fc.headBottom;
      const weight = Math.max(0.0001, fc.sizeX * fc.sizeY) * Math.sqrt(Math.max(1, fc.q || 1));
      totalW += weight;
      sumCx += fc.cx * weight;
      sumCy += fc.cy * weight;
    }

    const groupCx = totalW > 0 ? sumCx / totalW : 0.5;
    const groupCy = totalW > 0 ? sumCy / totalW : 0.35;

    x = clamp(f.x + f.width / 2 - groupCx * drawW, minX, maxX);
    y = f.idealFaceY - groupCy * drawH;

    // Rule 1: lift group above the lower scoreboard when possible
    if (y + groupBottom * drawH > f.safeBottomY) {
      y = f.safeBottomY - groupBottom * drawH;
    }
    // Rule 2 (highest priority): never slice off the top of the highest head
    if (y + groupTop * drawH < f.safeTopY) {
      y = f.safeTopY - groupTop * drawH;
    }
    // Rule 3: strict esquadro clamp (zero gap / zero overflow)
    y = clamp(y, minY, maxY);
  } else if (analysis && analysis.saliency) {
    x = clamp(f.x + f.width / 2 - analysis.saliency.x * drawW, minX, maxX);
    y = clamp(f.y + f.height * 0.38 - analysis.saliency.y * drawH, minY, maxY);
  } else {
    x = clamp(f.x + (f.width - drawW) / 2, minX, maxX);
    y = clamp(f.y - (drawH - f.height) * f.defaultFocusY, minY, maxY);
  }

  return {
    x: Number(x.toFixed(2)),
    y: Number(y.toFixed(2)),
    width: Number(drawW.toFixed(2)),
    height: Number(drawH.toFixed(2)),
    preserveAspectRatio: 'none',
  };
}

module.exports = {
  DEFAULT_FRAME,
  FACEFINDER_PATH,
  detectFacesFromGrayscale,
  computeSaliencyFocus,
  analyzeImageFraming,
  computeSmartCoverCrop,
};
