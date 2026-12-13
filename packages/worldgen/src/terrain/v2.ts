// Versioned organic smooth-terrain v2 model (Wave 45-A, #5876).
// Preserves legacy v1 /w/ worlds bit-for-bit identically when terrainVersion !== 2.
import { clamp, dsin, smoothstep } from '@arcward/detmath';
import { fbm2, smoothRidged2 } from '@arcward/noise';
import {
  BUILDER_HEIGHT_SCALE_M,
  evalBuilderRaw,
  LOCAL_CELL0_M,
  LOCAL_GAIN,
  LOCAL_TILES_PER_CELL0,
  type ProvinceStyleEntry,
  type RingContext,
  TERRACE_STRENGTH,
  TERRAIN_OCTAVES,
} from '../context/ring-context.ts';
import {
  getLatticeGradTables,
  hashLane32,
  hashY32,
  LOCAL_OCTAVE_NORM,
  octaveStartH0,
  wrapPos,
} from './wasm/shared.ts';

export type TerrainVersion = 1 | 2;

export const SMOOTH_RIDGE_K = 0.14;
export const SMOOTH_RIDGE_K2 = SMOOTH_RIDGE_K * SMOOTH_RIDGE_K;
export const V2_WARP_STRENGTH = 0.24;
export const V2_WARP_OCTAVES_END = 2;
export const V2_TALUS_SLOPE = 0.72;
export const V2_TALUS_RATE = 0.16;
export const V2_CREST_RATE = 0.12;
export const V2_TALUS_PASSES = 2;
export const V2_STENCIL_PAD = V2_TALUS_PASSES;
export const V2_GRID_SAMPLES = 67 + 2 * V2_STENCIL_PAD; // 71x71 -> 69x69 -> 67x67

const WARP_X_SEED_SALT = 0x5752_5058;
const WARP_Y_SEED_SALT = 0x5752_5059;
const TWO_PI = 2 * Math.PI;
const INV_TWO_PI = 1 / TWO_PI;
const INV_LOCAL_TILES = 1 / LOCAL_TILES_PER_CELL0;
const INV_LOCAL_CELL0 = 1 / LOCAL_CELL0_M;
const INV_TILE_BASE = 1 / 64;

/**
 * Resolves the active terrain generator version (`1` = legacy bit-exact `v1`, `2` = organic smooth `v2`).
 * Specs without explicit `terrainVersion: 2` (or `generator: 'ring-v2'`) stay on `1` for `/w/` safety.
 */
export function resolveTerrainVersion(ctx: RingContext | null | undefined): TerrainVersion {
  if (!ctx || typeof ctx !== 'object') return 1;
  const spec = ctx.spec as
    | (RingContext['spec'] & { readonly terrainVersion?: unknown })
    | undefined;
  if (!spec || typeof spec !== 'object') return 1;
  if (spec.terrainVersion === 2) return 2;
  if (spec.terrainVersion === 1) return 1;
  if (typeof spec.generator === 'string' && spec.generator.trim().toLowerCase() === 'ring-v2') {
    return 2;
  }
  return 1;
}

/** Deterministic 32-bit warp seed X derived from `fbmSeed`. */
export function v2WarpSeedX(fbmSeed: number): number {
  return (fbmSeed ^ WARP_X_SEED_SALT) | 0;
}

/** Deterministic 32-bit warp seed Y derived from `ridgedSeed`. */
export function v2WarpSeedY(ridgedSeed: number): number {
  return (ridgedSeed ^ WARP_Y_SEED_SALT) | 0;
}

/** Precomputed xxHash32 octave-0 start states for the 2D periodic warp fields. */
export function v2WarpStartH0(ctx: RingContext): { readonly hx: number; readonly hy: number } {
  return {
    hx: octaveStartH0(v2WarpSeedX(ctx.fbmSeed), 0),
    hy: octaveStartH0(v2WarpSeedY(ctx.ridgedSeed), 0),
  };
}

/** Smooth altitude/ridge multifractal octave weight in `[0.25, 1.15]` computed from octave 0. */
export function evalV2OctaveEnvelope(mix0: number): number {
  const t = clamp((mix0 + 0.35) * (1 / 0.9), 0, 1);
  return 0.25 + 0.9 * t * t * (3 - 2 * t);
}

/** Evaluates 1-octave periodic gradient noise at `(x, y)` using an octave start state `h0`. */
export function evalGradOctavePair(
  h0A: number,
  h0B: number,
  x: number,
  y: number,
  px: number,
  gx: Float64Array,
  gy: Float64Array,
  out: [number, number],
): void {
  const wx = wrapPos(x, px);
  const fx = Math.floor(wx);
  const fy = Math.floor(y);
  const tx = wx - fx;
  const ty = y - fy;
  let x1 = fx + 1;
  if (x1 === px) x1 = 0;
  const y1 = fy + 1;
  const fxI = fx | 0;
  const x1I = x1 | 0;
  const fyI = fy | 0;
  const y1I = y1 | 0;
  const sx = tx - 1;
  const sy = ty - 1;
  const u = tx * tx * tx * (tx * (tx * 6 - 15) + 10);
  const v = ty * ty * ty * (ty * (ty * 6 - 15) + 10);

  const hx0A = hashLane32(h0A, fxI);
  const hx1A = hashLane32(h0A, x1I);
  const a00 = hashY32(hx0A, fyI) >>> 24;
  const a10 = hashY32(hx1A, fyI) >>> 24;
  const a01 = hashY32(hx0A, y1I) >>> 24;
  const a11 = hashY32(hx1A, y1I) >>> 24;
  const ad00 = (gx[a00] as number) * tx + (gy[a00] as number) * ty;
  const ad10 = (gx[a10] as number) * sx + (gy[a10] as number) * ty;
  const ad01 = (gx[a01] as number) * tx + (gy[a01] as number) * sy;
  const ad11 = (gx[a11] as number) * sx + (gy[a11] as number) * sy;
  const aa = ad00 + u * (ad10 - ad00);
  const ab = ad01 + u * (ad11 - ad01);
  out[0] = aa + v * (ab - aa);

  const hx0B = hashLane32(h0B, fxI);
  const hx1B = hashLane32(h0B, x1I);
  const b00 = hashY32(hx0B, fyI) >>> 24;
  const b10 = hashY32(hx1B, fyI) >>> 24;
  const b01 = hashY32(hx0B, y1I) >>> 24;
  const b11 = hashY32(hx1B, y1I) >>> 24;
  const bd00 = (gx[b00] as number) * tx + (gy[b00] as number) * ty;
  const bd10 = (gx[b10] as number) * sx + (gy[b10] as number) * ty;
  const bd01 = (gx[b01] as number) * tx + (gy[b01] as number) * sy;
  const bd11 = (gx[b11] as number) * sx + (gy[b11] as number) * sy;
  const ba = bd00 + u * (bd10 - bd00);
  const bb = bd01 + u * (bd11 - bd01);
  out[1] = ba + v * (bb - ba);
}

const pairScratch: [number, number] = [0, 0];

/** Pointwise v2 base height evaluation at normalised `(ts0, s, u)` matching tile base synthesis. */
export function evalBaseHeightV2Normalised(
  ctx: RingContext,
  ts0: number,
  s: number,
  u: number,
  octaveEnd: number,
  evalRimHeightFn: (uAbs: number, builderRaw: number) => number,
  sampleProvinceFn: (
    ctx: RingContext,
    sNorm: number,
    uNorm: number,
  ) => {
    readonly amp: number;
    readonly ridgeW: number;
    readonly count: number;
    readonly weights: Float64Array;
    readonly styleIndices: Int32Array;
  },
): number {
  const ts0Safe = Number.isFinite(ts0) ? ts0 : 0;
  const sSafe = Number.isFinite(s) ? s : 0;
  const uSafe = Number.isFinite(u) ? u : 0;
  const tilePosS = ts0Safe + sSafe * INV_TILE_BASE;
  let sNorm = tilePosS * ctx.invTilesAround0;
  if (sNorm >= 1) sNorm = 0;
  const uNorm = uSafe * ctx.invHalfWidthM;
  const uAbs = uNorm < 0 ? -uNorm : uNorm;

  const builderRaw = evalBuilderRaw(
    ctx.builderSeed,
    ctx.builderPeriodS,
    ctx.builderSkew,
    ctx.builderBandPhase,
    ctx.builderBandAmp,
    ctx.builderOctaves,
    sNorm,
    uNorm,
  );
  const macroH = (builderRaw - ctx.builderSeaOffset) * BUILDER_HEIGHT_SCALE_M;
  const rimH = evalRimHeightFn(uAbs, builderRaw);
  const baseMacro = macroH + rimH;
  if (octaveEnd <= 0) return baseMacro;

  const prov = sampleProvinceFn(ctx, sNorm, uNorm);
  const amp = prov.amp;
  const ridgeW = prov.ridgeW;

  let xL = tilePosS * INV_LOCAL_TILES;
  if (xL >= ctx.localPeriodS) xL = 0;
  const yL = uSafe * INV_LOCAL_CELL0;

  const { gx, gy } = getLatticeGradTables();
  const { hx: warpHx, hy: warpHy } = v2WarpStartH0(ctx);
  const canWarpDirect =
    Math.abs(uSafe) < 1e9 &&
    Number.isInteger(ctx.localPeriodS) &&
    ctx.localPeriodS > 0 &&
    ctx.localOctaves.octaves === TERRAIN_OCTAVES &&
    ctx.localOctaves.gain === LOCAL_GAIN &&
    ctx.localOctaves.firstPeriodY === 0;

  if (!canWarpDirect) {
    const fbmV = fbm2(ctx.fbmSeed, xL, yL, ctx.localOctaves, 0, octaveEnd);
    const srV =
      ridgeW > 0
        ? smoothRidged2(ctx.ridgedSeed, xL, yL, ctx.localOctaves, 0, octaveEnd, SMOOTH_RIDGE_K)
        : 0;
    return baseMacro + amp * ((1 - ridgeW) * fbmV + ridgeW * srV);
  }

  // Low-frequency periodic domain warp (octave 0 at 4,096 m scale).
  evalGradOctavePair(warpHx, warpHy, xL, yL, ctx.localPeriodS, gx, gy, pairScratch);
  const wxL = wrapPos(xL + V2_WARP_STRENGTH * pairScratch[0], ctx.localPeriodS);
  const wyL = yL + V2_WARP_STRENGTH * pairScratch[1];

  // Octave 0 at warped coordinate.
  const h0F0 = octaveStartH0(ctx.fbmSeed, 0);
  const h0R0 = octaveStartH0(ctx.ridgedSeed, 0);
  evalGradOctavePair(h0F0, h0R0, wxL, wyL, ctx.localPeriodS, gx, gy, pairScratch);
  const nF0 = pairScratch[0];
  const rn0 = pairScratch[1];
  const r0 = 1 - (Math.sqrt(rn0 * rn0 + SMOOTH_RIDGE_K2) - SMOOTH_RIDGE_K);
  const nSr0 = 2 * r0 * r0 - 1;
  const mix0 = (1 - ridgeW) * nF0 + ridgeW * nSr0;
  const env = evalV2OctaveEnvelope(mix0);

  let h = baseMacro + amp * (mix0 / LOCAL_OCTAVE_NORM);

  // Province terracing applied to warped octave-0 elevation identically to v1.
  const styles = ctx.provinceStyles;
  for (let i = 0; i < prov.count; i++) {
    const style = styles[prov.styleIndices[i] as number] as ProvinceStyleEntry | undefined;
    const step = style ? style.terraceStepM : 0;
    if (step > 0) {
      const w = prov.weights[i] as number;
      h += w * (-TERRACE_STRENGTH * (step * INV_TWO_PI) * dsin((TWO_PI * h) / step));
    }
  }

  if (octaveEnd <= 1) return h;

  // Octave 1 at warped coordinate, weighted by multifractal envelope.
  const h0F1 = octaveStartH0(ctx.fbmSeed, 1);
  const h0R1 = octaveStartH0(ctx.ridgedSeed, 1);
  evalGradOctavePair(
    h0F1,
    h0R1,
    wrapPos(wxL * 2, ctx.localPeriodS * 2),
    wyL * 2,
    ctx.localPeriodS * 2,
    gx,
    gy,
    pairScratch,
  );
  const nF1 = pairScratch[0];
  const rn1 = pairScratch[1];
  const r1 = 1 - (Math.sqrt(rn1 * rn1 + SMOOTH_RIDGE_K2) - SMOOTH_RIDGE_K);
  const nSr1 = 2 * r1 * r1 - 1;
  const mix1 = (1 - ridgeW) * nF1 + ridgeW * nSr1;
  h += amp * env * ((LOCAL_GAIN * mix1) / LOCAL_OCTAVE_NORM);

  if (octaveEnd <= 2) return h;

  // Fine octaves [2, octaveEnd) weighted smoothly by altitude/ridge envelope.
  const fbmRest = fbm2(ctx.fbmSeed, xL, yL, ctx.localOctaves, 2, octaveEnd);
  const srRest =
    ridgeW > 0
      ? smoothRidged2(ctx.ridgedSeed, xL, yL, ctx.localOctaves, 2, octaveEnd, SMOOTH_RIDGE_K)
      : 0;
  return h + amp * env * ((1 - ridgeW) * fbmRest + ridgeW * srRest);
}
