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
  for (let i = start; i < end; i += 1) {
    c = (c >>> 8) ^ (CRC_TABLE[(c ^ (bytes[i] ?? 0)) & 0xff] ?? 0);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i += 1) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out, 4, 8 + data.length), false);
  return out;
}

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
const GLYPHS: Readonly<Record<string, readonly number[]>> = {
  A: [0x7e, 0x09, 0x09, 0x09, 0x7e],
  B: [0x7f, 0x49, 0x49, 0x49, 0x36],
  C: [0x3e, 0x41, 0x41, 0x41, 0x22],
  D: [0x7f, 0x41, 0x41, 0x22, 0x1c],
  E: [0x7f, 0x49, 0x49, 0x49, 0x41],
  F: [0x7f, 0x09, 0x09, 0x09, 0x01],
  G: [0x3e, 0x41, 0x49, 0x49, 0x7a],
  H: [0x7f, 0x08, 0x08, 0x08, 0x7f],
  I: [0x00, 0x41, 0x7f, 0x41, 0x00],
  J: [0x20, 0x40, 0x41, 0x3f, 0x01],
  K: [0x7f, 0x08, 0x14, 0x22, 0x41],
  L: [0x7f, 0x40, 0x40, 0x40, 0x40],
  M: [0x7f, 0x02, 0x0c, 0x02, 0x7f],
  N: [0x7f, 0x04, 0x08, 0x10, 0x7f],
  O: [0x3e, 0x41, 0x41, 0x41, 0x3e],
  P: [0x7f, 0x09, 0x09, 0x09, 0x06],
  Q: [0x3e, 0x41, 0x51, 0x21, 0x5e],
  R: [0x7f, 0x09, 0x19, 0x29, 0x46],
  S: [0x46, 0x49, 0x49, 0x49, 0x31],
  T: [0x01, 0x01, 0x7f, 0x01, 0x01],
  U: [0x3f, 0x40, 0x40, 0x40, 0x3f],
  V: [0x1f, 0x20, 0x40, 0x20, 0x1f],
  W: [0x3f, 0x40, 0x38, 0x40, 0x3f],
  X: [0x63, 0x14, 0x08, 0x14, 0x63],
  Y: [0x07, 0x08, 0x70, 0x08, 0x07],
  Z: [0x61, 0x51, 0x49, 0x45, 0x43],
  '0': [0x3e, 0x51, 0x49, 0x45, 0x3e],
  '1': [0x00, 0x42, 0x7f, 0x40, 0x00],
  '2': [0x42, 0x61, 0x51, 0x49, 0x46],
  '3': [0x21, 0x41, 0x45, 0x4b, 0x31],
  '4': [0x18, 0x14, 0x12, 0x7f, 0x10],
  '5': [0x27, 0x45, 0x45, 0x45, 0x39],
  '6': [0x3c, 0x4a, 0x49, 0x49, 0x30],
  '7': [0x01, 0x71, 0x09, 0x05, 0x03],
  '8': [0x36, 0x49, 0x49, 0x49, 0x36],
  '9': [0x06, 0x49, 0x49, 0x29, 0x1e],
  '-': [0x08, 0x08, 0x08, 0x08, 0x08],
  ':': [0x00, 0x36, 0x36, 0x00, 0x00],
  '.': [0x00, 0x60, 0x60, 0x00, 0x00],
  '/': [0x20, 0x10, 0x08, 0x04, 0x02],
  ' ': [0x00, 0x00, 0x00, 0x00, 0x00],
};

const PALETTE_IDX_AMBER = 208;
const PALETTE_IDX_TEXT = 209;
const PALETTE_IDX_DIM = 210;

function buildPalette(params: OgRenderParams): {
  plte: Uint8Array;
  dayFactor: number;
  twilightFactor: number;
} {
  const plte = new Uint8Array(256 * 3);
  const setColor = (idx: number, r: number, g: number, b: number) => {
    const o = idx * 3;
    plte[o] = clampByte(r);
    plte[o + 1] = clampByte(g);
    plte[o + 2] = clampByte(b);
  };

  // Smooth noon peak at t=0.5, night at t=0.0/1.0, dusk/dawn near 0.25/0.75.
  const sunCos = -Math.cos(params.t * Math.PI * 2);
  const dayFactor = clamp01((sunCos + 0.15) / 1.15);
  const twilightFactor = Math.exp(-(((sunCos - 0.05) / 0.28) ** 2));
  const atmo = clamp01(params.atmosphereDensity);
  const [sr, sg, sb] = params.starRgb;

  // 0..63: Sky vertical gradient (zenith -> horizon)
  const nightZenith: readonly [number, number, number] = [6, 9, 18];
  const nightHoriz: readonly [number, number, number] = [14, 22, 38];
  const dayZenith: readonly [number, number, number] = [
    lerp(8, 34 * (sr / 255), atmo),
    lerp(12, 88 * (sg / 255), atmo),
    lerp(22, 168 * (sb / 255), atmo),
  ];
  const dayHoriz: readonly [number, number, number] = [
    lerp(16, 155 * (sr / 255), atmo),
    lerp(24, 198 * (sg / 255), atmo),
    lerp(40, 238 * (sb / 255), atmo),
  ];
  const duskHoriz: readonly [number, number, number] = [
    190 * (sr / 255) * atmo,
    92 * (sg / 255) * atmo,
    58 * (sb / 255) * atmo,
  ];

  for (let i = 0; i < 64; i += 1) {
    const v = i / 63;
    const hPow = v ** 1.55;
    const zr = lerp(nightZenith[0], dayZenith[0], dayFactor);
    const zg = lerp(nightZenith[1], dayZenith[1], dayFactor);
    const zb = lerp(nightZenith[2], dayZenith[2], dayFactor);
    const hr = lerp(nightHoriz[0], dayHoriz[0], dayFactor) + duskHoriz[0] * twilightFactor * 0.65;
    const hg = lerp(nightHoriz[1], dayHoriz[1], dayFactor) + duskHoriz[1] * twilightFactor * 0.55;
    const hb = lerp(nightHoriz[2], dayHoriz[2], dayFactor) + duskHoriz[2] * twilightFactor * 0.4;
    setColor(i, lerp(zr, hr, hPow), lerp(zg, hg, hPow), lerp(zb, hb, hPow));
  }

  // 64..111: Overhead Ring Arch tones (dark shadow rim -> lit ocean/land band -> luminous glare)
  for (let i = 0; i < 48; i += 1) {
    const v = i / 47;
    const oceanMix = params.oceanFraction * (0.4 + 0.6 * Math.sin(v * Math.PI));
    const baseR = lerp(24, lerp(110, 74, oceanMix) * (sr / 255), v);
    const baseG = lerp(30, lerp(136, 138, oceanMix) * (sg / 255), v);
    const baseB = lerp(44, lerp(150, 206, oceanMix) * (sb / 255), v);
    const lit = 0.28 + 0.72 * Math.max(dayFactor, 0.2);
    setColor(64 + i, baseR * lit, baseG * lit, baseB * lit);
  }

  // 112..143: Terrain hills / ocean horizon silhouette
  for (let i = 0; i < 32; i += 1) {
    const v = i / 31;
    const waterTint = v > 0.5 ? params.oceanFraction : 0;
    const r = lerp(12, 46 + 18 * dayFactor, v) * (1 - waterTint * 0.25);
    const g = lerp(18, 66 + 42 * dayFactor, v);
    const b = lerp(28, 52 + 60 * dayFactor, v) + waterTint * (40 + 70 * dayFactor);
    setColor(112 + i, r, g, b);
  }

  // 144..175: Soft radial star/solar halo blending smoothly from mid sky into bright star core
  const skyMidR = lerp(nightHoriz[0], lerp(dayZenith[0], dayHoriz[0], 0.48), dayFactor);
  const skyMidG = lerp(nightHoriz[1], lerp(dayZenith[1], dayHoriz[1], 0.48), dayFactor);
  const skyMidB = lerp(nightHoriz[2], lerp(dayZenith[2], dayHoriz[2], 0.48), dayFactor);
  for (let i = 0; i < 32; i += 1) {
    const v = i / 31;
    const core = v * v;
    setColor(
      144 + i,
      lerp(skyMidR, sr, core * 0.85 + v * 0.15),
      lerp(skyMidG, sg, core * 0.85 + v * 0.15),
      lerp(skyMidB, sb, core * 0.85 + v * 0.15),
    );
  }

  // 176..207: Scrim bottom card bar (#070a10 gradient)
  for (let i = 0; i < 32; i += 1) {
    const v = i / 31;
    setColor(176 + i, lerp(14, 7, v), lerp(20, 10, v), lerp(32, 16, v));
  }

  setColor(PALETTE_IDX_AMBER, 232, 184, 109);
  setColor(PALETTE_IDX_TEXT, 246, 248, 252);
  setColor(PALETTE_IDX_DIM, 198, 208, 224);

  // 211..223: Starfield intensities
  for (let i = 0; i < 13; i += 1) {
    const lum = 120 + i * 11;
    setColor(211 + i, lum * (sr / 255), lum * (sg / 255), lum);
  }

  return { plte, dayFactor, twilightFactor };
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
  const upper = text.toUpperCase();
  let cursorX = startX;
  for (let c = 0; c < upper.length; c += 1) {
    const ch = upper[c] ?? ' ';
    const glyph = Object.hasOwn(GLYPHS, ch) ? GLYPHS[ch] : GLYPHS[' '];
    if (!glyph) continue;
    for (let gx = 0; gx < 5; gx += 1) {
      const col = glyph[gx] ?? 0;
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
  const ringClass = normalizePreviewRingClass(p?.ringClass);
  const rawT = typeof p?.t === 'number' && Number.isFinite(p.t) ? p.t : 0.5;
  const t = ((rawT % 1) + 1) % 1;
  const radiusKm =
    typeof p?.radiusKm === 'number' && Number.isFinite(p.radiusKm) && p.radiusKm > 0
      ? Math.max(1, Math.min(10_000_000, p.radiusKm))
      : 347_000;
  const widthKm =
    typeof p?.widthKm === 'number' && Number.isFinite(p.widthKm) && p.widthKm > 0
      ? Math.max(1, Math.min(1_000_000, p.widthKm))
      : 14_400;
  const rawRgb = p?.starRgb;
  const starRgb: readonly [number, number, number] =
    Array.isArray(rawRgb) && rawRgb.length >= 3
      ? [
          typeof rawRgb[0] === 'number' && Number.isFinite(rawRgb[0]) ? clampByte(rawRgb[0]) : 255,
          typeof rawRgb[1] === 'number' && Number.isFinite(rawRgb[1]) ? clampByte(rawRgb[1]) : 240,
          typeof rawRgb[2] === 'number' && Number.isFinite(rawRgb[2]) ? clampByte(rawRgb[2]) : 210,
        ]
      : [255, 240, 210];
  const atmosphereDensity =
    typeof p?.atmosphereDensity === 'number' && Number.isFinite(p.atmosphereDensity)
      ? Math.max(0, Math.min(2, p.atmosphereDensity))
      : 1;
  const oceanFraction =
    typeof p?.oceanFraction === 'number' && Number.isFinite(p.oceanFraction)
      ? Math.max(0, Math.min(1, p.oceanFraction))
      : 0.45;
  const seed = typeof p?.seed === 'number' && Number.isFinite(p.seed) ? p.seed >>> 0 : 0x1a2b3c4d;
  const verifiedTitle =
    typeof p?.verifiedTitle === 'string' && p.verifiedTitle.length > 0 ? p.verifiedTitle : null;
  return {
    ringClass,
    t,
    radiusKm,
    widthKm,
    starRgb,
    atmosphereDensity,
    oceanFraction,
    seed,
    verifiedTitle,
  };
}

/**
 * Renders a deterministic `1200×630` Open Graph preview PNG directly in memory from `RingSpec`
 * atmospheric, solar, orbital geometry, and clock inputs.
 */
export async function renderOgCardPng(rawParams: OgRenderParams): Promise<Uint8Array> {
  const params = sanitizeRenderParams(rawParams);
  const { plte, dayFactor } = buildPalette(params);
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

  // Build valid IHDR (13B) + PLTE (768B) + IDAT + IEND chunks.
  const ihdr = new Uint8Array(13);
  const ihdrDv = new DataView(ihdr.buffer);
  ihdrDv.setUint32(0, CARD_WIDTH, false);
  ihdrDv.setUint32(4, CARD_HEIGHT, false);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 3; // indexed color (PLTE)
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const idatBytes = await zlibCompress(raw);
  const chunks = [
    PNG_SIG,
    makeChunk('IHDR', ihdr),
    makeChunk('PLTE', plte),
    makeChunk('IDAT', idatBytes),
    makeChunk('IEND', new Uint8Array(0)),
  ];
  let total = 0;
  for (const ch of chunks) total += ch.length;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const ch of chunks) {
    out.set(ch, pos);
    pos += ch.length;
  }
  return out;
}
