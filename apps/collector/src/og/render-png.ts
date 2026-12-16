// Deterministic zero-dependency 1200x630 Open Graph PNG card generator (#175).
// Uses indexed 256-color PNG scanlines + Web-standard CompressionStream('deflate') so every
// render finishes in a few milliseconds (< 15 ms CPU budget) and compresses well under 40 KiB.
import {
  CARD_HEIGHT,
  CARD_WIDTH,
  isVerifiedPreviewRingName,
  normalizePreviewRingClass,
} from './moderate.ts';

export { CARD_HEIGHT, CARD_WIDTH };

export interface OgRenderParams {
  readonly ringClass: string;
  readonly t: number;
  readonly radiusKm: number;
  readonly widthKm: number;
  readonly starRgb: readonly [number, number, number];
  readonly atmosphereDensity: number;
  readonly oceanFraction: number;
  readonly seed: number;
  readonly verifiedTitle: string | null;
}

const PNG_SIG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array, start = 0, end = bytes.length): number {
  let c = 0xffffffff;
  const table = CRC_TABLE;
  let i = start;
  const limit4 = end - 3;
  while (i < limit4) {
    c = (c >>> 8) ^ (table[(c ^ (bytes[i] as number)) & 0xff] as number);
    c = (c >>> 8) ^ (table[(c ^ (bytes[i + 1] as number)) & 0xff] as number);
    c = (c >>> 8) ^ (table[(c ^ (bytes[i + 2] as number)) & 0xff] as number);
    c = (c >>> 8) ^ (table[(c ^ (bytes[i + 3] as number)) & 0xff] as number);
    i += 4;
  }
  while (i < end) {
    c = (c >>> 8) ^ (table[(c ^ (bytes[i] as number)) & 0xff] as number);
    i += 1;
  }
  return (c ^ 0xffffffff) >>> 0;
}

function writeBe32(out: Uint8Array, offset: number, val: number): void {
  out[offset] = (val >>> 24) & 0xff;
  out[offset + 1] = (val >>> 16) & 0xff;
  out[offset + 2] = (val >>> 8) & 0xff;
  out[offset + 3] = val & 0xff;
}

function makeStaticChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  writeBe32(out, 0, data.length);
  for (let i = 0; i < 4; i += 1) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  writeBe32(out, 8 + data.length, crc32(out, 4, 8 + data.length));
  return out;
}

const IHDR_CHUNK = (() => {
  const ihdr = new Uint8Array(13);
  writeBe32(ihdr, 0, CARD_WIDTH);
  writeBe32(ihdr, 4, CARD_HEIGHT);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 3; // indexed color (PLTE)
  return makeStaticChunk('IHDR', ihdr);
})();

const IEND_CHUNK = makeStaticChunk('IEND', new Uint8Array(0));

function clamp01(v: number): number {
  return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0;
}

function clampByte(v: number): number {
  return Number.isFinite(v) ? Math.max(0, Math.min(255, Math.round(v))) : 0;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function parseHexColor(raw: string | null): readonly [number, number, number] {
  if (typeof raw !== 'string' || !/^[0-9a-f]{6}$/i.test(raw)) return [255, 240, 210];
  return [
    Number.parseInt(raw.slice(0, 2), 16),
    Number.parseInt(raw.slice(2, 4), 16),
    Number.parseInt(raw.slice(4, 6), 16),
  ];
}

function parseFiniteNum(raw: string | null, fallback: number, min: number, max: number): number {
  if (typeof raw !== 'string' || raw.trim() === '') return fallback;
  const v = Number(raw);
  if (!Number.isFinite(v)) return fallback;
  return Math.max(min, Math.min(max, v));
}

function sanitizeRingClassLabel(raw: string | null): string {
  return normalizePreviewRingClass(raw);
}

/** Sanitizes untrusted query parameters for `/_/og/card.png`. */
export function parseCardParams(searchParams: URLSearchParams): OgRenderParams {
  const sp =
    searchParams && typeof searchParams.get === 'function' ? searchParams : new URLSearchParams();
  const ringClass = sanitizeRingClassLabel(sp.get('c') ?? sp.get('class'));
  const tRaw = parseFiniteNum(sp.get('t'), 0.5, -100, 100);
  const t = ((tRaw % 1) + 1) % 1;
  const radiusKm = parseFiniteNum(sp.get('rad'), 347_000, 1, 10_000_000);
  const widthKm = parseFiniteNum(sp.get('w'), 14_400, 1, 1_000_000);
  const starRgb = parseHexColor(sp.get('star'));
  const atmosphereDensity = parseFiniteNum(sp.get('atmo'), 1, 0, 2);
  const oceanFraction = parseFiniteNum(sp.get('ocean'), 0.45, 0, 1);
  const seedHex = sp.get('seed') ?? '1a2b3c4d';
  const parsedSeed = Number.parseInt(
    seedHex.replace(/[^0-9a-f]/gi, '').slice(0, 8) || '1a2b3c4d',
    16,
  );
  const rawV = (sp.get('v') ?? '').trim().toLowerCase();
  const verifiedTitle = rawV && isVerifiedPreviewRingName(rawV) ? rawV : null;

  return {
    ringClass,
    t,
    radiusKm,
    widthKm,
    starRgb,
    atmosphereDensity,
    oceanFraction,
    seed: Number.isFinite(parsedSeed) ? parsedSeed >>> 0 : 0x1a2b3c4d,
    verifiedTitle,
  };
}

// 5x7 uppercase ASCII bitmap font (columns packed as 7-bit bitmasks, MSB=bottom) for the bottom label.
// biome-ignore format: compact 5x7 bitmap glyph table
const GLYPHS: Readonly<Record<string, readonly number[]>> = {
  A: [0x7e, 0x09, 0x09, 0x09, 0x7e], B: [0x7f, 0x49, 0x49, 0x49, 0x36], C: [0x3e, 0x41, 0x41, 0x41, 0x22],
  D: [0x7f, 0x41, 0x41, 0x22, 0x1c], E: [0x7f, 0x49, 0x49, 0x49, 0x41], F: [0x7f, 0x09, 0x09, 0x09, 0x01],
  G: [0x3e, 0x41, 0x49, 0x49, 0x7a], H: [0x7f, 0x08, 0x08, 0x08, 0x7f], I: [0x00, 0x41, 0x7f, 0x41, 0x00],
  J: [0x20, 0x40, 0x41, 0x3f, 0x01], K: [0x7f, 0x08, 0x14, 0x22, 0x41], L: [0x7f, 0x40, 0x40, 0x40, 0x40],
  M: [0x7f, 0x02, 0x0c, 0x02, 0x7f], N: [0x7f, 0x04, 0x08, 0x10, 0x7f], O: [0x3e, 0x41, 0x41, 0x41, 0x3e],
  P: [0x7f, 0x09, 0x09, 0x09, 0x06], Q: [0x3e, 0x41, 0x51, 0x21, 0x5e], R: [0x7f, 0x09, 0x19, 0x29, 0x46],
  S: [0x46, 0x49, 0x49, 0x49, 0x31], T: [0x01, 0x01, 0x7f, 0x01, 0x01], U: [0x3f, 0x40, 0x40, 0x40, 0x3f],
  V: [0x1f, 0x20, 0x40, 0x20, 0x1f], W: [0x3f, 0x40, 0x38, 0x40, 0x3f], X: [0x63, 0x14, 0x08, 0x14, 0x63],
  Y: [0x07, 0x08, 0x70, 0x08, 0x07], Z: [0x61, 0x51, 0x49, 0x45, 0x43], '0': [0x3e, 0x51, 0x49, 0x45, 0x3e],
  '1': [0x00, 0x42, 0x7f, 0x40, 0x00], '2': [0x42, 0x61, 0x51, 0x49, 0x46], '3': [0x21, 0x41, 0x45, 0x4b, 0x31],
  '4': [0x18, 0x14, 0x12, 0x7f, 0x10], '5': [0x27, 0x45, 0x45, 0x45, 0x39], '6': [0x3c, 0x4a, 0x49, 0x49, 0x30],
  '7': [0x01, 0x71, 0x09, 0x05, 0x03], '8': [0x36, 0x49, 0x49, 0x49, 0x36], '9': [0x06, 0x49, 0x49, 0x29, 0x1e],
  '-': [0x08, 0x08, 0x08, 0x08, 0x08], ':': [0x00, 0x36, 0x36, 0x00, 0x00], '.': [0x00, 0x60, 0x60, 0x00, 0x00],
  '/': [0x20, 0x10, 0x08, 0x04, 0x02], ' ': [0x00, 0x00, 0x00, 0x00, 0x00],
};

const PALETTE_IDX_AMBER = 208;
const PALETTE_IDX_TEXT = 209;
const PALETTE_IDX_DIM = 210;

const GLYPH_LUT = (() => {
  const lut = new Uint8Array(128 * 5);
  for (const [ch, cols] of Object.entries(GLYPHS)) {
    const code = ch.charCodeAt(0);
    if (code < 128) {
      for (let gx = 0; gx < 5; gx += 1) lut[code * 5 + gx] = cols[gx] ?? 0;
    }
  }
  return lut;
})();

function writePaletteInto(
  plte: Uint8Array,
  params: OgRenderParams,
): {
  dayFactor: number;
  twilightFactor: number;
} {
  // Smooth noon peak at t=0.5, night at t=0.0/1.0, dusk/dawn near 0.25/0.75.
  const sunCos = -Math.cos(params.t * Math.PI * 2);
  const dayFactor = clamp01((sunCos + 0.15) / 1.15);
  const twilightFactor = Math.exp(-(((sunCos - 0.05) / 0.28) ** 2));
  const atmo = clamp01(params.atmosphereDensity);
  const sr = params.starRgb[0];
  const sg = params.starRgb[1];
  const sb = params.starRgb[2];
  const srNorm = sr / 255;
  const sgNorm = sg / 255;
  const sbNorm = sb / 255;

  // 0..63: Sky vertical gradient (zenith -> horizon)
  const dzR = lerp(8, 34 * srNorm, atmo);
  const dzG = lerp(12, 88 * sgNorm, atmo);
  const dzB = lerp(22, 168 * sbNorm, atmo);
  const dhR = lerp(16, 155 * srNorm, atmo);
  const dhG = lerp(24, 198 * sgNorm, atmo);
  const dhB = lerp(40, 238 * sbNorm, atmo);
  const zr = lerp(6, dzR, dayFactor);
  const zg = lerp(9, dzG, dayFactor);
  const zb = lerp(18, dzB, dayFactor);
  const hr = lerp(14, dhR, dayFactor) + 190 * srNorm * atmo * twilightFactor * 0.65;
  const hg = lerp(22, dhG, dayFactor) + 92 * sgNorm * atmo * twilightFactor * 0.55;
  const hb = lerp(38, dhB, dayFactor) + 58 * sbNorm * atmo * twilightFactor * 0.4;

  for (let i = 0; i < 64; i += 1) {
    const hPow = (i / 63) ** 1.55;
    const o = i * 3;
    plte[o] = clampByte(lerp(zr, hr, hPow));
    plte[o + 1] = clampByte(lerp(zg, hg, hPow));
    plte[o + 2] = clampByte(lerp(zb, hb, hPow));
  }

  // 64..111: Overhead Ring Arch tones (dark shadow rim -> lit ocean/land band -> luminous glare)
  const lit = 0.28 + 0.72 * Math.max(dayFactor, 0.2);
  for (let i = 0; i < 48; i += 1) {
    const v = i / 47;
    const oceanMix = params.oceanFraction * (0.4 + 0.6 * Math.sin(v * Math.PI));
    const o = (64 + i) * 3;
    plte[o] = clampByte(lerp(24, lerp(110, 74, oceanMix) * srNorm, v) * lit);
    plte[o + 1] = clampByte(lerp(30, lerp(136, 138, oceanMix) * sgNorm, v) * lit);
    plte[o + 2] = clampByte(lerp(44, lerp(150, 206, oceanMix) * sbNorm, v) * lit);
  }

  // 112..143: Terrain hills / ocean horizon silhouette
  for (let i = 0; i < 32; i += 1) {
    const v = i / 31;
    const waterTint = v > 0.5 ? params.oceanFraction : 0;
    const o = (112 + i) * 3;
    plte[o] = clampByte(lerp(12, 46 + 18 * dayFactor, v) * (1 - waterTint * 0.25));
    plte[o + 1] = clampByte(lerp(18, 66 + 42 * dayFactor, v));
    plte[o + 2] = clampByte(lerp(28, 52 + 60 * dayFactor, v) + waterTint * (40 + 70 * dayFactor));
  }

  // 144..175: Soft radial star/solar halo blending smoothly from mid sky into bright star core
  const skyMidR = lerp(14, lerp(dzR, dhR, 0.48), dayFactor);
  const skyMidG = lerp(22, lerp(dzG, dhG, 0.48), dayFactor);
  const skyMidB = lerp(38, lerp(dzB, dhB, 0.48), dayFactor);
  for (let i = 0; i < 32; i += 1) {
    const v = i / 31;
    const tCore = v * v * 0.85 + v * 0.15;
    const o = (144 + i) * 3;
    plte[o] = clampByte(lerp(skyMidR, sr, tCore));
    plte[o + 1] = clampByte(lerp(skyMidG, sg, tCore));
    plte[o + 2] = clampByte(lerp(skyMidB, sb, tCore));
  }

  // 176..207: Scrim bottom card bar (#070a10 gradient)
  for (let i = 0; i < 32; i += 1) {
    const v = i / 31;
    const o = (176 + i) * 3;
    plte[o] = clampByte(lerp(14, 7, v));
    plte[o + 1] = clampByte(lerp(20, 10, v));
    plte[o + 2] = clampByte(lerp(32, 16, v));
  }

  plte[PALETTE_IDX_AMBER * 3] = 232;
  plte[PALETTE_IDX_AMBER * 3 + 1] = 184;
  plte[PALETTE_IDX_AMBER * 3 + 2] = 109;
  plte[PALETTE_IDX_TEXT * 3] = 246;
  plte[PALETTE_IDX_TEXT * 3 + 1] = 248;
  plte[PALETTE_IDX_TEXT * 3 + 2] = 252;
  plte[PALETTE_IDX_DIM * 3] = 198;
  plte[PALETTE_IDX_DIM * 3 + 1] = 208;
  plte[PALETTE_IDX_DIM * 3 + 2] = 224;

  // 211..223: Starfield intensities
  for (let i = 0; i < 13; i += 1) {
    const lum = 120 + i * 11;
    const o = (211 + i) * 3;
    plte[o] = clampByte(lum * srNorm);
    plte[o + 1] = clampByte(lum * sgNorm);
    plte[o + 2] = clampByte(lum);
  }

  return { dayFactor, twilightFactor };
}

function drawTextBitmap(
  scanlines: Uint8Array,
  rowStride: number,
  text: string,
  startX: number,
  startY: number,
  scale: number,
  colorIdx: number,
): void {
  let cursorX = startX;
  for (let c = 0; c < text.length; c += 1) {
    let code = text.charCodeAt(c);
    if (code >= 97 && code <= 122) code -= 32;
    const base = code < 128 ? code * 5 : 32 * 5;
    for (let gx = 0; gx < 5; gx += 1) {
      const col = GLYPH_LUT[base + gx] ?? 0;
      if (col === 0) continue;
      for (let gy = 0; gy < 7; gy += 1) {
        if ((col & (1 << gy)) === 0) continue;
        for (let sy = 0; sy < scale; sy += 1) {
          const py = startY + gy * scale + sy;
          if (py < 0 || py >= CARD_HEIGHT) continue;
          const rowBase = py * rowStride + 1;
          for (let sx = 0; sx < scale; sx += 1) {
            const px = cursorX + gx * scale + sx;
            if (px >= 0 && px < CARD_WIDTH) scanlines[rowBase + px] = colorIdx;
          }
        }
      }
    }
    cursorX += 6 * scale;
  }
}

async function zlibCompress(raw: Uint8Array): Promise<Uint8Array> {
  const cs = new CompressionStream('deflate');
  const writer = cs.writable.getWriter();
  const readPromise = new Response(cs.readable).arrayBuffer();
  const writePromise = writer.write(raw as Uint8Array<ArrayBuffer>).then(() => writer.close());
  const [ab] = await Promise.all([readPromise, writePromise]);
  return new Uint8Array(ab);
}

function sanitizeRenderParams(raw: OgRenderParams | null | undefined): OgRenderParams {
  const p = raw && typeof raw === 'object' ? raw : undefined;
  const rawT = typeof p?.t === 'number' && Number.isFinite(p.t) ? p.t : 0.5;
  const rawRgb = p?.starRgb;
  return {
    ringClass: normalizePreviewRingClass(p?.ringClass),
    t: ((rawT % 1) + 1) % 1,
    radiusKm:
      typeof p?.radiusKm === 'number' && Number.isFinite(p.radiusKm) && p.radiusKm > 0
        ? Math.max(1, Math.min(10_000_000, p.radiusKm))
        : 347_000,
    widthKm:
      typeof p?.widthKm === 'number' && Number.isFinite(p.widthKm) && p.widthKm > 0
        ? Math.max(1, Math.min(1_000_000, p.widthKm))
        : 14_400,
    starRgb:
      Array.isArray(rawRgb) && rawRgb.length >= 3
        ? [
            typeof rawRgb[0] === 'number' && Number.isFinite(rawRgb[0])
              ? clampByte(rawRgb[0])
              : 255,
            typeof rawRgb[1] === 'number' && Number.isFinite(rawRgb[1])
              ? clampByte(rawRgb[1])
              : 240,
            typeof rawRgb[2] === 'number' && Number.isFinite(rawRgb[2])
              ? clampByte(rawRgb[2])
              : 210,
          ]
        : [255, 240, 210],
    atmosphereDensity:
      typeof p?.atmosphereDensity === 'number' && Number.isFinite(p.atmosphereDensity)
        ? Math.max(0, Math.min(2, p.atmosphereDensity))
        : 1,
    oceanFraction:
      typeof p?.oceanFraction === 'number' && Number.isFinite(p.oceanFraction)
        ? Math.max(0, Math.min(1, p.oceanFraction))
        : 0.45,
    seed: typeof p?.seed === 'number' && Number.isFinite(p.seed) ? p.seed >>> 0 : 0x1a2b3c4d,
    verifiedTitle:
      typeof p?.verifiedTitle === 'string' && p.verifiedTitle.length > 0 ? p.verifiedTitle : null,
  };
}

/**
 * Renders a deterministic `1200×630` Open Graph preview PNG directly in memory from `RingSpec`
 * atmospheric, solar, orbital geometry, and clock inputs.
 */
export async function renderOgCardPng(rawParams: OgRenderParams): Promise<Uint8Array> {
  const params = sanitizeRenderParams(rawParams);
  const plte = new Uint8Array(256 * 3);
  const { dayFactor } = writePaletteInto(plte, params);
  const rowStride = 1 + CARD_WIDTH;
  const raw = new Uint8Array(rowStride * CARD_HEIGHT);

  const horizonY = Math.round(CARD_HEIGHT * 0.72);
  const barTopY = Math.round(CARD_HEIGHT * 0.855);

  // 1. Sky vertical gradient (fastest path: whole-row fill)
  for (let y = 0; y < horizonY; y += 1) {
    const rowOff = y * rowStride;
    raw[rowOff] = 0;
    const skyIdx = Math.min(63, Math.floor((y / horizonY) * 63));
    raw.fill(skyIdx, rowOff + 1, rowOff + rowStride);
  }

  // 2. Solar / star bloom when above horizon (soft quadratic radial halo, zero hard disc cutoff)
  if (dayFactor > 0.08) {
    const starX = Math.round(CARD_WIDTH * (0.28 + 0.44 * params.t));
    const starY = Math.round(horizonY * (0.78 - 0.36 * dayFactor));
    const radius = 148;
    const r2 = radius * radius;
    const invR2 = 1 / r2;
    const minNorm = Math.cbrt(0.04 / dayFactor);
    const maxGlowD2 = r2 * (1 - minNorm);
    if (maxGlowD2 > 0) {
      const dyMax = Math.min(radius, Math.floor(Math.sqrt(maxGlowD2)));
      const y0 = Math.max(0, starY - dyMax);
      const y1 = Math.min(horizonY - 1, starY + dyMax);
      for (let y = y0; y <= y1; y += 1) {
        const dy = y - starY;
        const dy2 = dy * dy;
        const dxBound = Math.floor(Math.sqrt(maxGlowD2 - dy2));
        const rowBase = y * rowStride + 1;
        const cNorm = 1 - dy2 * invR2;
        const cStrength = cNorm * cNorm * cNorm * dayFactor;
        if (cStrength > 0.04 && starX >= 0 && starX < CARD_WIDTH) {
          raw[rowBase + starX] = 144 + Math.min(31, (cStrength * 31) | 0);
        }
        for (let dx = 1; dx <= dxBound; dx += 1) {
          const d2 = dx * dx + dy2;
          const norm = 1 - d2 * invR2;
          const strength = norm * norm * norm * dayFactor;
          if (strength <= 0.04) break;
          const glowIdx = 144 + Math.min(31, (strength * 31) | 0);
          const xr = starX + dx;
          const xl = starX - dx;
          if (xr < CARD_WIDTH) raw[rowBase + xr] = glowIdx;
          if (xl >= 0) raw[rowBase + xl] = glowIdx;
        }
      }
    }
  }

  // 3. Deterministic starfield at night or thin atmosphere
  const starVisibility = Math.max(1 - dayFactor, 1 - clamp01(params.atmosphereDensity * 1.4));
  if (starVisibility > 0.25) {
    let s = params.seed || 0x9e3779b9;
    const count = Math.round(starVisibility * 110);
    for (let i = 0; i < count; i += 1) {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      const sx = s % CARD_WIDTH;
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      const sy = s % Math.max(1, horizonY - 24);
      const idx = 211 + (i % 13);
      raw[sy * rowStride + 1 + sx] = idx;
    }
  }

  // 4. Overhead Ring Arch drawn smoothly across sky columns (zero zenith seam)
  const ratio = params.widthKm / Math.max(1, params.radiusKm);
  const halfThickPx = Math.max(10, Math.min(48, Math.round(11 + Math.sqrt(ratio) * 65)));
  const spanX = Math.max(360, Math.min(585, Math.round(565 - Math.min(180, ratio * 150))));
  const apexY = Math.round(CARD_HEIGHT * 0.095);
  const archSpanY = Math.max(1, horizonY - apexY);
  const cx = CARD_WIDTH * 0.5;
  const archX0 = Math.max(0, Math.floor(cx - spanX));
  const archX1 = Math.min(CARD_WIDTH - 1, Math.ceil(cx + spanX));
  const hasOceanBand = params.oceanFraction > 0.25;
  for (let x = archX0; x <= archX1; x += 1) {
    const dx = (x - cx) / spanX;
    const dx2 = dx * dx;
    if (dx2 > 1) continue;
    const centerY = apexY + dx2 * archSpanY;
    const ht = halfThickPx * (0.72 + 0.58 * dx2);
    const y0 = Math.max(0, Math.floor(centerY - ht));
    const y1 = Math.min(horizonY - 1, Math.ceil(centerY + ht));
    if (y1 <= y0) continue;
    const rim = Math.max(2, (ht * 0.16) | 0);
    const bandTone = 64 + Math.min(47, Math.floor((1 - dx2 * 0.55) * 42));
    const topRimEnd = Math.min(y1, y0 + rim - 1);
    const botRimStart = Math.max(topRimEnd + 1, y1 - rim + 1);
    const bodyStart = topRimEnd + 1;
    const bodyEnd = botRimStart - 1;
    const colOff = 1 + x;
    for (let y = y0; y <= topRimEnd; y += 1) {
      raw[y * rowStride + colOff] = 66;
    }
    if (bodyStart <= bodyEnd) {
      for (let y = bodyStart; y <= bodyEnd; y += 1) {
        raw[y * rowStride + colOff] = bandTone;
      }
      if (hasOceanBand) {
        const halfOcean = ht * params.oceanFraction * 0.42;
        const oceanTone = Math.min(111, bandTone + 6);
        const oStart = Math.max(bodyStart, Math.floor(centerY - halfOcean) + 1);
        const oEnd = Math.min(bodyEnd, Math.ceil(centerY + halfOcean) - 1);
        for (let y = oStart; y <= oEnd; y += 1) {
          raw[y * rowStride + colOff] = oceanTone;
        }
      }
    }
    for (let y = botRimStart; y <= y1; y += 1) {
      raw[y * rowStride + colOff] = 66;
    }
  }

  // 5. Distant horizon basin/ocean & layered ridge silhouette down to bottom bar
  for (let y = horizonY; y < barTopY; y += 1) {
    const rowOff = y * rowStride;
    raw[rowOff] = 0;
    const frac = (y - horizonY) / Math.max(1, barTopY - horizonY);
    const idx = 112 + Math.min(31, Math.floor((1 - frac * 0.65) * 31));
    raw.fill(idx, rowOff + 1, rowOff + rowStride);
  }
  const ridgeSeed = (params.seed & 0xffff) * 0.001;
  for (let x = 0; x < CARD_WIDTH; x += 1) {
    const nx = x / CARD_WIDTH;
    const hillH =
      Math.round(
        18 * Math.sin(nx * 7.2 + ridgeSeed) +
          10 * Math.cos(nx * 19.5 - ridgeSeed * 2) +
          5 * Math.sin(nx * 41.0 + ridgeSeed),
      ) + 18;
    const topY = Math.max(horizonY - 40, horizonY - hillH);
    const baseEdgeY = Math.min(barTopY - 1, horizonY + Math.round(hillH * 0.35));
    for (let y = topY; y <= baseEdgeY; y += 1) {
      const frac = (y - topY) / Math.max(1, baseEdgeY - topY);
      const idx = 112 + Math.min(20, Math.floor((1 - frac) * 18));
      raw[y * rowStride + 1 + x] = idx;
    }
  }

  // 6. Dark bottom metadata bar + amber accent stripe + safe bitmap caption
  for (let y = barTopY; y < CARD_HEIGHT; y += 1) {
    const rowOff = y * rowStride;
    raw[rowOff] = 0;
    const barIdx = 176 + Math.min(31, Math.floor(((y - barTopY) / (CARD_HEIGHT - barTopY)) * 31));
    raw.fill(barIdx, rowOff + 1, rowOff + rowStride);
  }
  const stripeY = barTopY + 1;
  raw.fill(PALETTE_IDX_AMBER, stripeY * rowStride + 1 + 48, stripeY * rowStride + 1 + 144);
  raw.fill(
    PALETTE_IDX_AMBER,
    (stripeY + 1) * rowStride + 1 + 48,
    (stripeY + 1) * rowStride + 1 + 144,
  );

  const totalMinutes = Math.floor(params.t * 1440) % 1440;
  const hh = String(Math.floor(totalMinutes / 60)).padStart(2, '0');
  const mm = String(totalMinutes % 60).padStart(2, '0');
  const leftLabel = params.verifiedTitle
    ? `${params.verifiedTitle} / ${params.ringClass} ring`
    : `${params.ringClass} ring`;
  const rightLabel = `arcward ${hh}:${mm}`;
  drawTextBitmap(raw, rowStride, leftLabel, 48, barTopY + 26, 3, PALETTE_IDX_TEXT);
  drawTextBitmap(
    raw,
    rowStride,
    rightLabel,
    CARD_WIDTH - 48 - rightLabel.length * 12,
    barTopY + 32,
    2,
    PALETTE_IDX_DIM,
  );

  // Build valid PNG directly into final output buffer (PNG_SIG + IHDR + PLTE + IDAT + IEND).
  const idatBytes = await zlibCompress(raw);
  const plteLen = plte.length;
  const idatLen = idatBytes.byteLength;
  const out = new Uint8Array(
    8 + IHDR_CHUNK.length + 12 + plteLen + 12 + idatLen + IEND_CHUNK.length,
  );
  let pos = 0;
  out.set(PNG_SIG, pos);
  pos += PNG_SIG.length;
  out.set(IHDR_CHUNK, pos);
  pos += IHDR_CHUNK.length;

  writeBe32(out, pos, plteLen);
  out.set([80, 76, 84, 69], pos + 4);
  out.set(plte, pos + 8);
  writeBe32(out, pos + 8 + plteLen, crc32(out, pos + 4, pos + 8 + plteLen));
  pos += 12 + plteLen;

  writeBe32(out, pos, idatLen);
  out.set([73, 68, 65, 84], pos + 4);
  out.set(idatBytes, pos + 8);
  writeBe32(out, pos + 8 + idatLen, crc32(out, pos + 4, pos + 8 + idatLen));
  pos += 12 + idatLen;

  out.set(IEND_CHUNK, pos);
  return out;
}
