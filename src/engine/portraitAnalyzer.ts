import { ASCII_RAMP } from "./glyphAtlas";
import type { PortraitGlyphField, QualityTier } from "./types";

function createRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function boxBlur(src: Float32Array, w: number, h: number, radius: number): Float32Array {
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  const prefix = new Float32Array(Math.max(w, h) + 1);

  for (let y = 0; y < h; y++) {
    const rowOffset = y * w;
    prefix[0] = 0;
    for (let x = 0; x < w; x++) {
      prefix[x + 1] = prefix[x] + src[rowOffset + x];
    }
    for (let x = 0; x < w; x++) {
      const x0 = x - radius < 0 ? 0 : x - radius;
      const x1 = x + radius + 1 > w ? w : x + radius + 1;
      tmp[rowOffset + x] = (prefix[x1] - prefix[x0]) / (x1 - x0);
    }
  }

  for (let x = 0; x < w; x++) {
    prefix[0] = 0;
    for (let y = 0; y < h; y++) {
      prefix[y + 1] = prefix[y] + tmp[y * w + x];
    }
    for (let y = 0; y < h; y++) {
      const y0 = y - radius < 0 ? 0 : y - radius;
      const y1 = y + radius + 1 > h ? h : y + radius + 1;
      out[y * w + x] = (prefix[y1] - prefix[y0]) / (y1 - y0);
    }
  }

  return out;
}

function dilateBinary(src: Uint8Array, w: number, h: number, radius: number): Uint8Array {
  const tmp = new Uint8Array(w * h);
  const out = new Uint8Array(w * h);

  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let hit = 0;
      const x0 = Math.max(0, x - radius);
      const x1 = Math.min(w - 1, x + radius);
      for (let kx = x0; kx <= x1; kx++) {
        if (src[row + kx]) {
          hit = 1;
          break;
        }
      }
      tmp[row + x] = hit;
    }
  }

  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) {
      let hit = 0;
      const y0 = Math.max(0, y - radius);
      const y1 = Math.min(h - 1, y + radius);
      for (let ky = y0; ky <= y1; ky++) {
        if (tmp[ky * w + x]) {
          hit = 1;
          break;
        }
      }
      out[y * w + x] = hit;
    }
  }
  return out;
}

function erodeBinary(src: Uint8Array, w: number, h: number, radius: number): Uint8Array {
  const inv = new Uint8Array(w * h);
  for (let i = 0; i < src.length; i++) inv[i] = src[i] ? 0 : 1;
  const dilated = dilateBinary(inv, w, h, radius);
  const out = new Uint8Array(w * h);
  for (let i = 0; i < src.length; i++) out[i] = dilated[i] ? 0 : 1;
  return out;
}

function keepLargestComponent(src: Uint8Array, w: number, h: number): Uint8Array {
  const visited = new Uint8Array(w * h);
  const queue = new Int32Array(w * h);
  let bestIndices: number[] = [];

  for (let i = 0; i < w * h; i++) {
    if (!src[i] || visited[i]) continue;
    let head = 0;
    let tail = 0;
    queue[tail++] = i;
    visited[i] = 1;
    const comp: number[] = [];

    while (head < tail) {
      const idx = queue[head++];
      comp.push(idx);
      const y = (idx / w) | 0;
      const x = idx - y * w;

      if (x > 0) {
        const n = idx - 1;
        if (src[n] && !visited[n]) {
          visited[n] = 1;
          queue[tail++] = n;
        }
      }
      if (x < w - 1) {
        const n = idx + 1;
        if (src[n] && !visited[n]) {
          visited[n] = 1;
          queue[tail++] = n;
        }
      }
      if (y > 0) {
        const n = idx - w;
        if (src[n] && !visited[n]) {
          visited[n] = 1;
          queue[tail++] = n;
        }
      }
      if (y < h - 1) {
        const n = idx + w;
        if (src[n] && !visited[n]) {
          visited[n] = 1;
          queue[tail++] = n;
        }
      }
    }

    if (comp.length > bestIndices.length) {
      bestIndices = comp;
    }
  }

  const out = new Uint8Array(w * h);
  for (let k = 0; k < bestIndices.length; k++) {
    out[bestIndices[k]] = 1;
  }
  return out;
}

function fillInteriorHoles(fg: Uint8Array, w: number, h: number): Uint8Array {
  const extBg = new Uint8Array(w * h);
  const queue = new Int32Array(w * h);
  let head = 0;
  let tail = 0;

  const seed = (idx: number) => {
    if (!fg[idx] && !extBg[idx]) {
      extBg[idx] = 1;
      queue[tail++] = idx;
    }
  };

  for (let x = 0; x < w; x++) seed(x);
  for (let y = 0; y < h; y++) {
    seed(y * w);
    seed(y * w + (w - 1));
  }

  while (head < tail) {
    const idx = queue[head++];
    const y = (idx / w) | 0;
    const x = idx - y * w;
    if (x > 0) seed(idx - 1);
    if (x < w - 1) seed(idx + 1);
    if (y > 0) seed(idx - w);
    if (y < h - 1) seed(idx + w);
  }

  const solid = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    solid[i] = extBg[i] ? 0 : 1;
  }
  return solid;
}

export function loadPortraitImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.decoding = "async";
    img.onload = () => resolve(img);
    img.onerror = (err) => reject(err);
    img.src = src;
  });
}

/**
 * Real-time client-side image analysis engine.
 * - Extracts luminance, Sobel edges, multi-scale local contrast, and foreground matte
 * - Removes pale pencil-paper background, ceiling shading, and watermarks cleanly
 * - Optically centers the segmented couple vertically for balanced gallery framing
 * - Applies cinematic studio face key-lighting and 3D sculpted facial relief
 */
export function analyzePortraitImage(
  img: HTMLImageElement,
  tier: QualityTier
): PortraitGlyphField {
  const cols = tier.cols;
  const rows = tier.rows;
  const rawAspect = img.naturalWidth > 0 ? img.naturalWidth / img.naturalHeight : 0.7512;

  const sampleCanvas = document.createElement("canvas");
  sampleCanvas.width = cols;
  sampleCanvas.height = rows;
  const ctx = sampleCanvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) {
    throw new Error("Unable to initialize 2D context for portrait analysis");
  }

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, 0, 0, cols, rows);

  const imgData = ctx.getImageData(0, 0, cols, rows).data;
  const total = cols * rows;

  const lum = new Float32Array(total);
  for (let i = 0; i < total; i++) {
    const p = i * 4;
    lum[i] =
      0.299 * (imgData[p] / 255) +
      0.587 * (imgData[p + 1] / 255) +
      0.114 * (imgData[p + 2] / 255);
  }

  const grad = new Float32Array(total);
  for (let y = 1; y < rows - 1; y++) {
    const row = y * cols;
    for (let x = 1; x < cols - 1; x++) {
      const idx = row + x;
      const dx = (lum[idx + 1] - lum[idx - 1]) * 0.5;
      const dy = (lum[idx + cols] - lum[idx - cols]) * 0.5;
      grad[idx] = Math.hypot(dx, dy);
    }
  }

  const gradSmooth = boxBlur(grad, cols, rows, 1);

  // 1. Real-time paper background flood-fill from top & upper-side borders
  const isBg = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;

  const isPaperPixel = (x: number, y: number): boolean => {
    const idx = y * cols + x;
    const l = lum[idx];
    const g = gradSmooth[idx];
    const yn = y / rows;

    if (yn < 0.105) return l > 0.865;
    if (yn < 0.55 && l > 0.892 && g < 0.026) return true;
    if (l > 0.94 && g < 0.022) return true;
    return false;
  };

  const trySeedBg = (x: number, y: number) => {
    const idx = y * cols + x;
    if (!isBg[idx] && isPaperPixel(x, y)) {
      isBg[idx] = 1;
      queue[tail++] = idx;
    }
  };

  for (let x = 0; x < cols; x++) trySeedBg(x, 0);
  const sideLimit = Math.floor(rows * 0.66);
  for (let y = 0; y < sideLimit; y++) {
    trySeedBg(0, y);
    trySeedBg(cols - 1, y);
  }

  while (head < tail) {
    const idx = queue[head++];
    const y = (idx / cols) | 0;
    const x = idx - y * cols;
    if (x > 0) trySeedBg(x - 1, y);
    if (x < cols - 1) trySeedBg(x + 1, y);
    if (y > 0) trySeedBg(x, y - 1);
    if (y < rows - 1) trySeedBg(x, y + 1);
  }

  const fgRaw = new Uint8Array(total);
  for (let i = 0; i < total; i++) fgRaw[i] = isBg[i] ? 0 : 1;

  // 2. Morphological silhouette refinement (removes isolated ceiling/watermark blobs & halos)
  const fgOpened = dilateBinary(erodeBinary(fgRaw, cols, rows, 1), cols, rows, 1);
  const fgMain = keepLargestComponent(fgOpened, cols, rows);
  const fgTight = dilateBinary(
    erodeBinary(dilateBinary(fgMain, cols, rows, 2), cols, rows, 3),
    cols,
    rows,
    1
  );
  const fgSolid = fillInteriorHoles(fgTight, cols, rows);

  // Measure vertical bounding box of the segmented couple so we can optically center them
  let minFgRow = rows - 1;
  let maxFgRow = 0;
  for (let y = 0; y < rows; y++) {
    const rowOff = y * cols;
    for (let x = 0; x < cols; x++) {
      if (fgSolid[rowOff + x]) {
        if (y < minFgRow) minFgRow = y;
        if (y > maxFgRow) maxFgRow = y;
      }
    }
  }
  const fgMinYn = minFgRow / (rows - 1);
  const fgMaxYn = maxFgRow / (rows - 1);
  const fgSpanY = Math.max(0.55, fgMaxYn - fgMinYn);
  const fgCenterYn = (fgMinYn + fgMaxYn) * 0.5;
  // Scale coordinates cleanly so the segmented portrait spans 1.0 unit vertically
  const normScaleY = 1.0 / fgSpanY;
  const effectiveAspect = rawAspect * normScaleY;

  const fgFloat = new Float32Array(total);
  for (let i = 0; i < total; i++) fgFloat[i] = fgSolid[i];

  const maskBlur = boxBlur(fgFloat, cols, rows, 2);
  const outerBlur = boxBlur(fgFloat, cols, rows, 4);

  // 3. Multi-scale local contrast & photographic tonal sculpting
  const blurMid = boxBlur(boxBlur(lum, cols, rows, 4), cols, rows, 4);
  const blurFine = boxBlur(lum, cols, rows, 1);
  const reliefBlur = boxBlur(boxBlur(lum, cols, rows, 3), cols, rows, 3);

  const finalMask = new Float32Array(total);
  const finalTone = new Float32Array(total);
  const edgeDissolve = new Float32Array(total);
  const featureLock = new Float32Array(total);
  const reliefDepth = new Float32Array(total);

  for (let y = 0; y < rows; y++) {
    const yn = y / (rows - 1);
    const bottomFade = smoothstep(0.0, 0.14, 1.0 - yn);

    for (let x = 0; x < cols; x++) {
      const xn = x / (cols - 1);
      const idx = y * cols + x;

      if (!fgSolid[idx]) {
        finalMask[idx] = 0;
        continue;
      }

      // Inward-only feather keeps boundary strictly inside hair & shoulders
      let m = Math.min(fgFloat[idx], maskBlur[idx]);

      // Suppress residual 1-2px pale paper specks along upper hair silhouette
      const perim = clamp(1.0 - outerBlur[idx], 0, 1);
      if (yn < 0.58 && (m < 0.90 || perim > 0.16) && lum[idx] > 0.83) {
        const paperAtten = clamp((0.895 - lum[idx]) / 0.065, 0, 1);
        m *= paperAtten;
      }

      const sideFade = smoothstep(0.0, 0.065, 0.5 - Math.abs(xn - 0.5));
      const vignette = (0.04 + 0.96 * bottomFade) * (0.16 + 0.84 * sideFade);
      m *= vignette;
      finalMask[idx] = m;

      const bottomDissolve = (1.0 - bottomFade) * 0.85;
      const sideDissolve = (1.0 - sideFade) * 0.7;
      edgeDissolve[idx] = clamp(Math.max(perim * 1.35, bottomDissolve, sideDissolve), 0, 1);

      // Photorealistic monochrome silver-gelatin tonal curve
      const l = lum[idx];
      const g = grad[idx];
      const localContrast = (l - blurMid[idx]) * 1.18 + (l - blurFine[idx]) * 0.58;
      const norm = clamp((l - 0.21) / (0.955 - 0.21), 0, 1);
      let tone = Math.pow(norm, 1.38) + localContrast * 0.76;

      // Delicate silver filament sheen on textured dark hair so volume reads naturally on black
      const isUpperHairZone = yn < 0.48 && l < 0.62;
      const hairLift = isUpperHairZone ? 0.11 * (1.0 - perim * 0.45) : 0;
      const strandSheen =
        clamp((g - 0.01) * 4.0, 0, 0.28) * (1.0 - norm * 0.72) + hairLift;

      // Subtle cinematic studio key-light centered over both faces & bow necklace
      // Gently tempers distracting peak highlights on outer jacket/shoulder edges
      const dFaceL = Math.hypot((xn - 0.31) * 1.3, (yn - 0.43) * 1.25);
      const dFaceR = Math.hypot((xn - 0.65) * 1.3, (yn - 0.52) * 1.25);
      const faceSpotlight = Math.max(
        Math.exp(-dFaceL * dFaceL * 5.2),
        Math.exp(-dFaceR * dFaceR * 5.4)
      );
      const keyLight = 0.84 + 0.24 * faceSpotlight;

      tone = clamp((tone + strandSheen) * keyLight, 0, 1);
      finalTone[idx] = tone * m;

      // High-precision facial feature lock (eyes, eyebrows, lips, teeth, nose, necklace)
      const inLeftFace =
        xn > 0.14 && xn < 0.50 && yn > 0.26 && yn < 0.62 ? 1.0 : 0.0;
      const inRightFace =
        xn > 0.47 && xn < 0.86 && yn > 0.36 && yn < 0.70 ? 1.0 : 0.0;
      const faceRegion = Math.max(inLeftFace, inRightFace);
      const microEdge = clamp(g * 9.5, 0, 1);
      featureLock[idx] = clamp(faceRegion * 0.68 + microEdge * 0.55, 0, 1);

      // Sculpted 3D facial relief depth
      const faceDome =
        Math.exp(-dFaceL * dFaceL * 6.8) * 0.64 + Math.exp(-dFaceR * dFaceR * 7.2) * 0.68;
      const lumRelief = (reliefBlur[idx] - 0.45) * 0.34;
      const edgeRecess = -perim * 0.22;
      reliefDepth[idx] = clamp(faceDome + lumRelief + edgeRecess, -0.35, 0.96);
    }
  }

  // 4. Pack active portrait glyphs + subtle atmospheric silver dust particles
  const activeIndices: number[] = [];
  for (let i = 0; i < total; i++) {
    if (finalMask[i] >= 0.035 && finalTone[i] >= 0.025) {
      activeIndices.push(i);
    }
  }

  const ambientCount = tier.ambientCount;
  const count = activeIndices.length + ambientCount;
  const rng = createRng(20261207);

  const homePos = new Float32Array(count * 3);
  const scatterPos = new Float32Array(count * 3);
  const glyphMeta = new Float32Array(count * 4);
  const animMeta = new Float32Array(count * 4);
  const flowMeta = new Float32Array(count * 4);

  const rampMax = ASCII_RAMP.length - 1;

  for (let k = 0; k < activeIndices.length; k++) {
    const idx = activeIndices[k];
    const y = (idx / cols) | 0;
    const x = idx - y * cols;
    const xn = x / (cols - 1);
    const yn = y / (rows - 1);

    // Optically centered portrait coordinates: vertical silhouette spans [-0.5, +0.5]
    const px = (xn - 0.5) * effectiveAspect;
    const py = (fgCenterYn - yn) * normScaleY;
    const pz = reliefDepth[idx] * 0.24;

    const i3 = k * 3;
    const i4 = k * 4;

    homePos[i3] = px;
    homePos[i3 + 1] = py;
    homePos[i3 + 2] = pz;

    // 3D scattered cloud for Formation choreography
    const theta = rng() * Math.PI * 2;
    const phi = Math.acos(2 * rng() - 1);
    const radius = 0.55 + Math.pow(rng(), 0.72) * 1.35;
    scatterPos[i3] = px * 1.6 + Math.sin(phi) * Math.cos(theta) * radius * effectiveAspect;
    scatterPos[i3 + 1] = py * 1.45 + Math.sin(phi) * Math.sin(theta) * radius;
    scatterPos[i3 + 2] = pz + (rng() - 0.35) * 1.85;

    const tone = finalTone[idx];
    const m = finalMask[idx];
    const glyphIndex = clamp(Math.round(tone * rampMax), 0, rampMax);

    // Optical glyph sizing: balanced typographic rhythm across highlights & midtones
    const scale = 0.84 + Math.pow(tone, 0.72) * 0.34;
    const alpha = clamp(m * (0.36 + 0.64 * Math.pow(tone, 0.72)), 0.06, 1.0);

    glyphMeta[i4] = tone;
    glyphMeta[i4 + 1] = glyphIndex;
    glyphMeta[i4 + 2] = scale;
    glyphMeta[i4 + 3] = alpha;

    animMeta[i4] = edgeDissolve[idx];
    animMeta[i4 + 1] = featureLock[idx];
    animMeta[i4 + 2] = rng();
    animMeta[i4 + 3] = 0.0;

    const radialAngle = Math.atan2(py, px) + (rng() - 0.5) * 0.85;
    flowMeta[i4] = Math.cos(radialAngle);
    flowMeta[i4 + 1] = Math.sin(radialAngle);
    const distFromCenter = Math.hypot(px / effectiveAspect, py);
    flowMeta[i4 + 2] = clamp(distFromCenter * 0.55 + rng() * 0.35, 0, 1);
    flowMeta[i4 + 3] = clamp(grad[idx] * 6.0, 0, 1);
  }

  // Delicate drifting silver ambient symbols in 3D space around the couple
  for (let a = 0; a < ambientCount; a++) {
    const k = activeIndices.length + a;
    const i3 = k * 3;
    const i4 = k * 4;

    const angle = rng() * Math.PI * 2;
    const dist = 0.38 + Math.pow(rng(), 0.65) * 0.76;
    const px = Math.cos(angle) * dist * effectiveAspect * 1.15;
    const py = Math.sin(angle) * dist * 0.82;
    const pz = (rng() - 0.5) * 0.68;

    homePos[i3] = px;
    homePos[i3 + 1] = py;
    homePos[i3 + 2] = pz;

    scatterPos[i3] = px * 1.65 + (rng() - 0.5) * 0.6;
    scatterPos[i3 + 1] = py * 1.65 + (rng() - 0.5) * 0.6;
    scatterPos[i3 + 2] = pz + (rng() - 0.5) * 1.4;

    const tone = 0.18 + rng() * 0.34;
    const glyphIndex = Math.floor(rng() * 5);
    const scale = 0.62 + rng() * 0.48;
    const alpha = 0.12 + rng() * 0.24;

    glyphMeta[i4] = tone;
    glyphMeta[i4 + 1] = glyphIndex;
    glyphMeta[i4 + 2] = scale;
    glyphMeta[i4 + 3] = alpha;

    animMeta[i4] = 1.0;
    animMeta[i4 + 1] = 0.0;
    animMeta[i4 + 2] = rng();
    animMeta[i4 + 3] = 1.0;

    flowMeta[i4] = Math.cos(angle);
    flowMeta[i4 + 1] = Math.sin(angle);
    flowMeta[i4 + 2] = 0.4 + rng() * 0.6;
    flowMeta[i4 + 3] = 0.0;
  }

  // Effective vertical row span after cropping empty paper so cell size matches world units
  const effectiveRows = Math.round(rows * fgSpanY);

  return {
    cols,
    rows: effectiveRows,
    aspect: effectiveAspect,
    count,
    homePos,
    scatterPos,
    glyphMeta,
    animMeta,
    flowMeta,
  };
}
