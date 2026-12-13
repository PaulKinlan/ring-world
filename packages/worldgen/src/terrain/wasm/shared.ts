// Shared deterministic hash, gradient-table, base64, and RingContext table helpers
// for @arcward/worldgen terrain TS and WASM runtimes (Design 64 / 70, Refs #5376).
import { dcos, dsin } from '@arcward/detmath';
import { LOCAL_GAIN, type RingContext, TERRAIN_OCTAVES } from '../../context/ring-context.ts';

export const MAX_PROVINCE_STYLES = 64;
export const BUILDER_OCTAVE_COUNT = 3;
export const BUILDER_GAIN = 0.5;
export const MAX_PROVINCE_PERIOD_S = 0x7fff_ffff;

// xxHash32 constants matching @arcward/rng & @arcward/noise bit-for-bit.
const P2 = 0x85eb_ca77;
const P3 = 0xc2b2_ae3d;
const P4 = 0x27d4_eb2f;
const P5 = 0x1656_67b1;
const OCTAVE_TAG = 0x6f63_7476;

/** Clamp `v` to `[-1, 1]` matching `@arcward/noise` `clampUnit`. */
export function clampUnit(v: number): number {
  return v < -1 ? -1 : v > 1 ? 1 : v;
}

/** Quintic fade `6t^5 - 15t^4 + 10t^3` matching `@arcward/noise` `fade`. */
export function fade(t: number): number {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

/** Periodic wrap into `[0, period)` matching `@arcward/noise` `wrap`. */
export function wrapPos(x: number, period: number): number {
  if (period === 0) return x + 0;
  if (x >= 0 && x < period) return x + 0;
  const k = Math.floor(x / period);
  let r = x - k * period;
  if (r < 0) r += period;
  if (r >= period) r -= period;
  return r + 0;
}

/** Initial xxHash32 state for two-lane `(x, y)` seed hashing. */
export function hashSeed32(seed32: number): number {
  return (seed32 + P5 + 8) | 0;
}

/** Single xxHash32 lane mix matching `@arcward/rng` bit-for-bit. */
export function hashLane32(h: number, v: number): number {
  const next = (h + Math.imul(v, P3)) | 0;
  return Math.imul((next << 17) | (next >>> 15), P4);
}

/** Final xxHash32 lane mix + avalanche returning uint32. */
export function hashY32(h: number, y: number): number {
  let acc = hashLane32(h, y);
  acc ^= acc >>> 15;
  acc = Math.imul(acc, P2);
  acc ^= acc >>> 13;
  acc = Math.imul(acc, P3);
  acc ^= acc >>> 16;
  return acc >>> 0;
}

/** Precomputed xxHash32 start state for `octaveIndex` under `seed32`. */
export function octaveStartH0(seed32: number, octaveIndex: number): number {
  const octSeed = hashY32(hashLane32(hashSeed32(seed32 | 0), octaveIndex), OCTAVE_TAG) | 0;
  return hashSeed32(octSeed);
}

/** Total octave amplitude norm matching `@arcward/noise` `fbm2` / `ridged2` bit-for-bit. */
export const LOCAL_OCTAVE_NORM = (() => {
  let norm = 0;
  let amp = 1;
  for (let i = 0; i < TERRAIN_OCTAVES; i++) {
    norm += amp;
    amp *= LOCAL_GAIN;
  }
  return norm;
})();

/** Decode a base64 string into a fresh `Uint8Array<ArrayBuffer>`. */
export function decodeWasmBase64(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function populateLatticeGradTables(gx: Float64Array, gy: Float64Array): void {
  const gradLen = Math.SQRT2;
  for (let i = 0; i < 256; i++) {
    const a = (i * 2 * Math.PI) / 256;
    gx[i] = dcos(a) * gradLen;
    gy[i] = dsin(a) * gradLen;
  }
}

/** Populates 16-byte-aligned interleaved `[gx0, gy0, gx1, gy1, ...]` gradient table (`512` f64s). */
export function populateInterleavedGradTables(gxy: Float64Array): void {
  const gradLen = Math.SQRT2;
  for (let i = 0; i < 256; i++) {
    const a = (i * 2 * Math.PI) / 256;
    gxy[i * 2] = dcos(a) * gradLen;
    gxy[i * 2 + 1] = dsin(a) * gradLen;
  }
}

let lazyGx: Float64Array | null = null;
let lazyGy: Float64Array | null = null;

/** Lazily computes and returns shared 256-entry Pure-TS lattice gradient tables. */
export function getLatticeGradTables(): { readonly gx: Float64Array; readonly gy: Float64Array } {
  if (lazyGx !== null && lazyGy !== null) return { gx: lazyGx, gy: lazyGy };
  const gx = new Float64Array(256);
  const gy = new Float64Array(256);
  populateLatticeGradTables(gx, gy);
  lazyGx = gx;
  lazyGy = gy;
  return { gx, gy };
}

/**
 * Validates `ctx` invariants and populates octave start hashes + province style tables.
 * Returns `styleCount` (>= 1) on success, or `0` if `ctx` fails validation (leaving no partial writes).
 */
export function validateAndWriteRingTables(
  ctx: RingContext,
  octH0Builder: Int32Array,
  octH0Fbm: Int32Array,
  octH0Ridged: Int32Array,
  provCdf: Float64Array,
  styleAmp: Float64Array,
  styleRidge: Float64Array,
  styleTerrace: Float64Array,
): number {
  if (
    !ctx ||
    typeof ctx !== 'object' ||
    !Array.isArray(ctx.provinceStyles) ||
    !ctx.provinceCdf ||
    !ctx.builderOctaves ||
    typeof ctx.builderOctaves !== 'object' ||
    !ctx.localOctaves ||
    typeof ctx.localOctaves !== 'object'
  ) {
    return 0;
  }
  const styleCount = ctx.provinceStyles.length;
  if (
    styleCount === 0 ||
    styleCount > MAX_PROVINCE_STYLES ||
    ctx.provinceCdf.length < styleCount ||
    !Number.isInteger(ctx.builderPeriodS) ||
    ctx.builderPeriodS <= 0 ||
    !Number.isInteger(ctx.provincePeriodS) ||
    ctx.provincePeriodS <= 0 ||
    ctx.provincePeriodS > MAX_PROVINCE_PERIOD_S ||
    !Number.isInteger(ctx.localPeriodS) ||
    ctx.localPeriodS <= 0 ||
    !Number.isFinite(ctx.invTilesAround0) ||
    ctx.invTilesAround0 <= 0 ||
    !Number.isFinite(ctx.invHalfWidthM) ||
    ctx.invHalfWidthM <= 0 ||
    !Number.isFinite(ctx.builderSeaOffset) ||
    !Number.isFinite(ctx.builderSkew) ||
    !Number.isFinite(ctx.builderBandPhase) ||
    !Number.isFinite(ctx.builderBandAmp) ||
    ctx.builderOctaves.octaves !== BUILDER_OCTAVE_COUNT ||
    ctx.builderOctaves.gain !== BUILDER_GAIN ||
    ctx.builderOctaves.firstPeriodY !== 0 ||
    ctx.localOctaves.octaves !== TERRAIN_OCTAVES ||
    ctx.localOctaves.gain !== LOCAL_GAIN ||
    ctx.localOctaves.firstPeriodY !== 0
  ) {
    return 0;
  }

  const styles = ctx.provinceStyles;
  const cdf = ctx.provinceCdf;
  for (let i = 0; i < styleCount; i++) {
    const s = styles[i];
    const cVal = cdf[i];
    if (
      !s ||
      typeof s !== 'object' ||
      !Number.isFinite(cVal) ||
      !Number.isFinite(s.heightAmplitudeM) ||
      !Number.isFinite(s.ridgeWeight) ||
      !Number.isFinite(s.terraceStepM)
    ) {
      return 0;
    }
  }

  for (let i = 0; i < BUILDER_OCTAVE_COUNT; i++) {
    octH0Builder[i] = octaveStartH0(ctx.builderSeed, i);
  }
  for (let i = 0; i < TERRAIN_OCTAVES; i++) {
    octH0Fbm[i] = octaveStartH0(ctx.fbmSeed, i);
    octH0Ridged[i] = octaveStartH0(ctx.ridgedSeed, i);
  }
  for (let i = 0; i < styleCount; i++) {
    const s = styles[i] as NonNullable<(typeof styles)[number]>;
    provCdf[i] = cdf[i] as number;
    styleAmp[i] = s.heightAmplitudeM;
    styleRidge[i] = s.ridgeWeight;
    styleTerrace[i] = s.terraceStepM;
  }
  return styleCount;
}
