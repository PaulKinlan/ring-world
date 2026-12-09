// Procedural stand-in OverviewData generator (until worldgen-overview delivers real maps)
// plus GPU upload helpers: IEEE 754 float32 -> float16 conversion for core-filterable
// `r16float` height textures, and power-of-2 horizontal downsampling when an overview
// exceeds a device's `maxTextureDimension2D`.
import type { OverviewData, RingSpec } from '@arcward/core';
import {
  runBuildAlbedoMipLevelsWasm,
  runDownsampleOverviewBandWasm,
  runStandInOverviewWasm,
} from './wasm.ts';

const STANDIN_WIDTH = 2048;
const STANDIN_HEIGHT = 64;

function hash2i(ix: number, iy: number, seed: number): number {
  let h = Math.imul(ix, 374761393) ^ Math.imul(iy, 668265263) ^ Math.imul(seed, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Periodic smooth value noise: wraps seamlessly at `periodX` along sNorm. */
function periodicNoise(x: number, y: number, periodX: number, seed: number): number {
  const ix0 = Math.floor(x);
  const iy0 = Math.floor(y);
  const fx = x - ix0;
  const fy = y - iy0;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const wrap = (i: number) => ((i % periodX) + periodX) % periodX;
  const x0 = wrap(ix0);
  const x1 = wrap(ix0 + 1);
  const a = hash2i(x0, iy0, seed);
  const b = hash2i(x1, iy0, seed);
  const c = hash2i(x0, iy0 + 1, seed);
  const d = hash2i(x1, iy0 + 1, seed);
  return a + (b - a) * ux + (c - a + (a - b - c + d) * ux) * uy;
}

function periodicFbm(
  sNorm: number,
  uNorm: number,
  basePeriodS: number,
  aspectU: number,
  octaves: number,
  seed: number,
): number {
  let sum = 0;
  let wSum = 0;
  let amp = 1;
  let period = basePeriodS;
  for (let o = 0; o < octaves; o++) {
    const sx = sNorm * period;
    const uy = (uNorm * 0.5 + 0.5) * period * aspectU + o * 13.7;
    sum += amp * periodicNoise(sx, uy, period, seed + o * 1013);
    wSum += amp;
    period *= 2;
    amp *= 0.52;
  }
  return wSum > 0 ? sum / wSum : 0.5;
}

function clamp01(x: number): number {
  if (!Number.isFinite(x)) return 0;
  return Math.min(1, Math.max(0, x));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep(e0: number, e1: number, x: number): number {
  if (e0 === e1) return x < e0 ? 0 : 1;
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
}

function resolveStandInParams(
  ring: RingSpec,
  width: number,
  height: number,
): {
  safeW: number;
  safeH: number;
  seedLo: number;
  seedHi: number;
  aspectU: number;
  seaLevel: number;
} {
  const safeW = Number.isFinite(width) && width >= 1 ? Math.floor(width) : 1;
  const safeH = Number.isFinite(height) && height >= 1 ? Math.floor(height) : 1;
  const seedLo = Number(ring.seed & 0xffffffffn) ^ 0x51a7c3d1;
  const seedHi = Number((ring.seed >> 32n) & 0xffffffffn) ^ 0x2f9b1e73;

  // Aspect ratio across u vs along s, capped so wide bands and hairlines both have readable
  // continents, archipelagos, and rim-side spill mountain ranges.
  const rawW = Number.isFinite(ring.widthM) && ring.widthM > 0 ? ring.widthM : 1;
  const rawCirc =
    Number.isFinite(ring.circumferenceM) && ring.circumferenceM > 0 ? ring.circumferenceM : 1;
  const physRatio = rawW / Math.max(1, rawCirc);
  const aspectU = Math.min(
    0.35,
    Math.max(0.04, Number.isFinite(physRatio) ? physRatio * 14 : 0.04),
  );
  const oceanFrac = Number.isFinite(ring.oceanFraction) ? clamp01(ring.oceanFraction) : 0.5;
  const seaLevel = lerp(0.28, 0.68, oceanFrac);
  return { safeW, safeH, seedLo, seedHi, aspectU, seaLevel };
}

/** Pure-TypeScript reference generator for seamless stand-in overview maps (WASM fallback). */
export function generateStandInOverviewTs(
  ring: RingSpec,
  width = STANDIN_WIDTH,
  height = STANDIN_HEIGHT,
): OverviewData {
  const { safeW, safeH, seedLo, seedHi, aspectU, seaLevel } = resolveStandInParams(
    ring,
    width,
    height,
  );
  const albedo = new Uint8Array(safeW * safeH * 4);
  const heights = new Float32Array(safeW * safeH);

  for (let row = 0; row < safeH; row++) {
    // Row 0 -> u = -W/2 (uNorm = -1), row safeH-1 -> u = +W/2 (uNorm = +1).
    const uNorm = ((row + 0.5) / safeH) * 2 - 1;
    const rimDist = Math.abs(uNorm);
    // Spill mountains rise near both rim walls (docs/design/03, plan section 7 layer 3).
    const rimBoost = smoothstep(0.74, 0.99, rimDist) * 0.28;

    for (let col = 0; col < safeW; col++) {
      const sNorm = (col + 0.5) / safeW;
      const macro = periodicFbm(sNorm, uNorm, 16, aspectU, 5, seedLo);
      const moisture = periodicFbm(sNorm, uNorm, 12, aspectU, 4, seedHi);
      const ridgeRaw = periodicFbm(sNorm, uNorm, 32, aspectU, 3, seedLo ^ 0x7f4a7c15);
      const ridge = 1 - Math.abs(2 * ridgeRaw - 1);

      const hVal = macro * 0.82 + ridge * 0.18 + rimBoost;
      const idx = row * safeW + col;
      const o = idx * 4;

      let r: number;
      let g: number;
      let b: number;
      let waterAlpha: number;
      let heightM: number;

      if (hVal < seaLevel) {
        const depth = clamp01((seaLevel - hVal) / Math.max(0.05, seaLevel));
        const shelf = smoothstep(0, 0.28, depth);
        // Linear-ish ocean palette: coastal teal shelving into deep navy ocean.
        r = lerp(0.07, 0.014, shelf);
        g = lerp(0.34, 0.075, shelf);
        b = lerp(0.44, 0.22, shelf);
        waterAlpha = Math.round(lerp(205, 255, smoothstep(0, 0.08, depth)));
        heightM = -depth * 4200;
      } else {
        const elev = clamp01((hVal - seaLevel) / Math.max(0.1, 1 - seaLevel));
        // Biome blend: lush emerald/olive lowlands vs warm golden arid steppe.
        const aridMix = smoothstep(0.42, 0.66, moisture);
        const lushR = lerp(0.17, 0.08, smoothstep(0.1, 0.55, elev));
        const lushG = lerp(0.38, 0.22, smoothstep(0.1, 0.55, elev));
        const lushB = lerp(0.14, 0.09, smoothstep(0.1, 0.55, elev));

        const aridR = lerp(0.62, 0.44, smoothstep(0.1, 0.55, elev));
        const aridG = lerp(0.51, 0.31, smoothstep(0.1, 0.55, elev));
        const aridB = lerp(0.32, 0.19, smoothstep(0.1, 0.55, elev));

        r = lerp(lushR, aridR, aridMix);
        g = lerp(lushG, aridG, aridMix);
        b = lerp(lushB, aridB, aridMix);

        // Sandy shoreline
        const coast = smoothstep(0, 0.04, elev);
        r = lerp(0.68, r, coast);
        g = lerp(0.63, g, coast);
        b = lerp(0.48, b, coast);

        // Alpine rock and snow peaks
        const rock = smoothstep(0.48, 0.72, elev);
        r = lerp(r, 0.36, rock);
        g = lerp(g, 0.34, rock);
        b = lerp(b, 0.33, rock);

        const snow = smoothstep(0.74, 0.9, elev);
        r = lerp(r, 0.88, snow);
        g = lerp(g, 0.91, snow);
        b = lerp(b, 0.96, snow);

        waterAlpha = 0;
        heightM = elev * elev * 7500;
      }

      // Subtle cloud-band wisp contrast baked lightly into land/sea micro-detail? Keep albedo pure
      // terrain + water mask (clouds are out of scope for M1 overview; docs/tasks/worldgen-overview.md).
      albedo[o] = Math.round(clamp01(r) * 255);
      albedo[o + 1] = Math.round(clamp01(g) * 255);
      albedo[o + 2] = Math.round(clamp01(b) * 255);
      albedo[o + 3] = waterAlpha;
      heights[idx] = heightM;
    }
  }

  return {
    ringKey: `${ring.gen}:standin:${ring.seed.toString(16)}`,
    width: safeW,
    height: safeH,
    rows: [0, safeH],
    albedo,
    heights,
  };
}

/**
 * Generates a deterministic, seamless stand-in overview map for a ring until
 * `worldgen-overview` streams the real map via `SkyPass.uploadOverview`.
 */
export function generateStandInOverview(
  ring: RingSpec,
  width = STANDIN_WIDTH,
  height = STANDIN_HEIGHT,
): OverviewData {
  const { safeW, safeH, seedLo, seedHi, aspectU, seaLevel } = resolveStandInParams(
    ring,
    width,
    height,
  );
  const wasmResult = runStandInOverviewWasm(
    safeW,
    safeH,
    seedLo,
    seedHi,
    seedLo ^ 0x7f4a7c15,
    aspectU,
    seaLevel,
  );
  if (wasmResult !== null) {
    return {
      ringKey: `${ring.gen}:standin:${ring.seed.toString(16)}`,
      width: safeW,
      height: safeH,
      rows: [0, safeH],
      albedo: wasmResult.albedo,
      heights: wasmResult.heights,
    };
  }
  return generateStandInOverviewTs(ring, width, height);
}

const f32View = new Float32Array(1);
const u32View = new Uint32Array(f32View.buffer);

/** Converts a float32 number to IEEE 754 binary16 (Uint16) for `r16float` textures. */
export function float32ToFloat16(val: number): number {
  if (!Number.isFinite(val)) return 0;
  f32View[0] = val;
  const x = u32View[0] ?? 0;
  const sign = (x >>> 16) & 0x8000;
  const exp = ((x >>> 23) & 0xff) - 127 + 15;
  const mant = x & 0x007fffff;

  if (exp <= 0) {
    if (exp < -10) return sign;
    const shift = 14 - exp;
    // Round-to-nearest; if mantissa overflows 0x03ff -> 0x0400, it carries cleanly into exp = 1.
    const sub = ((mant | 0x00800000) + (1 << (shift - 1))) >>> shift;
    return sign | sub;
  }
  if (exp >= 31) {
    // Clamp overflow to max finite half (65504) rather than Inf, keeping shaders NaN-free.
    return sign | 0x7bff;
  }
  // Add rounded mantissa to shifted exponent so 0x0400 carries cleanly into exponent bits.
  const combined = (exp << 10) + ((mant + 0x00001000) >>> 13);
  if (combined >= 0x7c00) return sign | 0x7bff;
  return sign | combined;
}

export interface PreparedOverviewBand {
  width: number;
  height: number;
  rowStart: number;
  rowCount: number;
  albedo: Uint8Array;
  heightsF16: Uint16Array;
}

function resolveBandParams(
  data: OverviewData,
  maxWidth: number,
): {
  inW: number;
  inH: number;
  rowStart: number;
  rowCount: number;
  factor: number;
  outW: number;
} | null {
  if (
    !Number.isFinite(data.width) ||
    data.width <= 0 ||
    !Number.isFinite(data.height) ||
    data.height <= 0 ||
    !Number.isFinite(maxWidth) ||
    maxWidth <= 0
  ) {
    return null;
  }
  const inW = Math.floor(data.width);
  const inH = Math.floor(data.height);
  const maxW = Math.max(1, Math.floor(maxWidth));
  if (inW <= 0 || inH <= 0) {
    return null;
  }
  const rawStart = Number.isFinite(data.rows[0]) ? Math.floor(data.rows[0]) : 0;
  const rawEnd = Number.isFinite(data.rows[1]) ? Math.floor(data.rows[1]) : 0;
  const rowStart = Math.max(0, Math.min(inH, rawStart));
  const rowEnd = Math.max(rowStart, Math.min(inH, rawEnd));
  const rowCount = rowEnd - rowStart;
  let factor = 1;
  while (Math.ceil(inW / factor) > maxW) factor *= 2;
  const outW = Math.max(1, Math.floor(inW / factor));
  return { inW, inH, rowStart, rowCount, factor, outW };
}

/** Pure-TypeScript reference band preparation (WASM fallback). */
export function prepareOverviewBandTs(data: OverviewData, maxWidth: number): PreparedOverviewBand {
  const params = resolveBandParams(data, maxWidth);
  if (params === null) {
    return {
      width: 1,
      height: 1,
      rowStart: 0,
      rowCount: 0,
      albedo: new Uint8Array(0),
      heightsF16: new Uint16Array(0),
    };
  }
  const { inW, inH, rowStart, rowCount, factor, outW } = params;
  const albedo = new Uint8Array(outW * rowCount * 4);
  const heightsF16 = new Uint16Array(outW * rowCount);

  if (factor === 1) {
    const pxCount = outW * rowCount;
    albedo.set(data.albedo.subarray(0, pxCount * 4));
    for (let i = 0; i < pxCount; i++) {
      heightsF16[i] = float32ToFloat16(data.heights[i] ?? 0);
    }
    return { width: outW, height: inH, rowStart, rowCount, albedo, heightsF16 };
  }

  for (let r = 0; r < rowCount; r++) {
    const srcRow = r * inW;
    const dstRow = r * outW;
    for (let c = 0; c < outW; c++) {
      let sr = 0;
      let sg = 0;
      let sb = 0;
      let sa = 0;
      let sh = 0;
      let hCount = 0;
      const base = srcRow + c * factor;
      for (let k = 0; k < factor; k++) {
        const si = base + k;
        const so = si * 4;
        sr += data.albedo[so] ?? 0;
        sg += data.albedo[so + 1] ?? 0;
        sb += data.albedo[so + 2] ?? 0;
        sa += data.albedo[so + 3] ?? 0;
        const hVal = data.heights[si];
        if (hVal !== undefined && Number.isFinite(hVal)) {
          sh += hVal;
          hCount++;
        }
      }
      const di = dstRow + c;
      const dOff = di * 4;
      albedo[dOff] = Math.round(sr / factor);
      albedo[dOff + 1] = Math.round(sg / factor);
      albedo[dOff + 2] = Math.round(sb / factor);
      albedo[dOff + 3] = Math.round(sa / factor);
      heightsF16[di] = float32ToFloat16(hCount > 0 ? sh / hCount : 0);
    }
  }
  return { width: outW, height: inH, rowStart, rowCount, albedo, heightsF16 };
}

/**
 * Prepares an overview band for upload, downsampling horizontally by a power of 2 if
 * `data.width` exceeds `maxWidth` (e.g. a 16384-wide great-ring overview on an 8192-limit GPU).
 */
export function prepareOverviewBand(data: OverviewData, maxWidth: number): PreparedOverviewBand {
  const params = resolveBandParams(data, maxWidth);
  if (params === null) {
    return {
      width: 1,
      height: 1,
      rowStart: 0,
      rowCount: 0,
      albedo: new Uint8Array(0),
      heightsF16: new Uint16Array(0),
    };
  }
  const { inW, inH, rowStart, rowCount, factor, outW } = params;
  if (factor >= 2) {
    const albedo = new Uint8Array(outW * rowCount * 4);
    const heightsF16 = new Uint16Array(outW * rowCount);
    if (
      runDownsampleOverviewBandWasm(
        data.albedo,
        data.heights,
        inW,
        outW,
        rowCount,
        factor,
        albedo,
        heightsF16,
      )
    ) {
      return { width: outW, height: inH, rowStart, rowCount, albedo, heightsF16 };
    }
  }
  return prepareOverviewBandTs(data, maxWidth);
}

/** Number of mip levels for a 2D texture of size `width x height`. */
export function overviewMipCount(width: number, height: number): number {
  let m = 1;
  let w = Number.isFinite(width) && width >= 1 ? Math.floor(width) : 1;
  let h = Number.isFinite(height) && height >= 1 ? Math.floor(height) : 1;
  while (w > 1 || h > 1) {
    w = Math.max(1, Math.floor(w / 2));
    h = Math.max(1, Math.floor(h / 2));
    m++;
  }
  return m;
}

/** Pure-TypeScript reference mipmap pyramid builder (WASM fallback). */
export function buildAlbedoMipLevelsTs(
  base: Uint8Array,
  width: number,
  height: number,
): readonly { width: number; height: number; data: Uint8Array }[] {
  const levels: { width: number; height: number; data: Uint8Array }[] = [];
  let prev = base;
  let pw = Number.isFinite(width) && width >= 1 ? Math.floor(width) : 0;
  let ph = Number.isFinite(height) && height >= 1 ? Math.floor(height) : 0;
  if (pw <= 0 || ph <= 0) return levels;
  while (pw > 1 || ph > 1) {
    const nw = Math.max(1, Math.floor(pw / 2));
    const nh = Math.max(1, Math.floor(ph / 2));
    const next = new Uint8Array(nw * nh * 4);
    for (let y = 0; y < nh; y++) {
      const sy0 = Math.min(ph - 1, y * 2);
      const sy1 = Math.min(ph - 1, sy0 + 1);
      for (let x = 0; x < nw; x++) {
        const sx0 = (x * 2) % pw;
        const sx1 = (sx0 + 1) % pw;
        const i00 = (sy0 * pw + sx0) * 4;
        const i10 = (sy0 * pw + sx1) * 4;
        const i01 = (sy1 * pw + sx0) * 4;
        const i11 = (sy1 * pw + sx1) * 4;
        const o = (y * nw + x) * 4;
        for (let c = 0; c < 4; c++) {
          next[o + c] =
            (((prev[i00 + c] ?? 0) +
              (prev[i10 + c] ?? 0) +
              (prev[i01 + c] ?? 0) +
              (prev[i11 + c] ?? 0) +
              2) >>
              2) &
            0xff;
        }
      }
    }
    levels.push({ width: nw, height: nh, data: next });
    prev = next;
    pw = nw;
    ph = nh;
  }
  return levels;
}

/**
 * Generates box-filtered mip levels (level 1 .. maxMip) for an RGBA8 overview texture,
 * wrapping horizontally along `sNorm` and clamping vertically along `uNorm`.
 */
export function buildAlbedoMipLevels(
  base: Uint8Array,
  width: number,
  height: number,
): readonly { width: number; height: number; data: Uint8Array }[] {
  const pw = Number.isFinite(width) && width >= 1 ? Math.floor(width) : 0;
  const ph = Number.isFinite(height) && height >= 1 ? Math.floor(height) : 0;
  if (pw <= 0 || ph <= 0) return [];
  const wasmLevels = runBuildAlbedoMipLevelsWasm(base, pw, ph);
  if (wasmLevels !== null) return wasmLevels;
  return buildAlbedoMipLevelsTs(base, width, height);
}
