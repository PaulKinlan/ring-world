// Deterministic sculpted ring foundation depth and vertical subsurface stratification
// (docs/tasks/m2-digging-volume.md, docs/design/10-digging-and-building.md).
// Depth envelope constants mirror design 10's proposed figures and stay isolated here for tuning.
import { floorMod, type MaterialId, TILE_BASE_M } from '@arcward/core';
import { clamp, smoothstep } from '@arcward/detmath';
import { fbm2 } from '@arcward/noise';
import { LOCAL_CELL0_M, LOCAL_TILES_PER_CELL0, type RingContext } from '../context/ring-context.ts';
import { evalBaseHeightNormalised, materialAt } from '../terrain/layers.ts';
import { resolveVolumeOptionBBandPairs } from './profiles.ts';
import { normaliseSU } from './types.ts';
import { evalBaseFoundationWasm, evalHeightFast, evalMaterialFast } from './wasm/index.ts';

/** Proposed cover thickness bounds (metres, design 10 "How deep: down to the ring"). */
export const FOUNDATION_SEA_COVER_MIN_M = 3;
export const FOUNDATION_SEA_COVER_MAX_M = 12;
export const FOUNDATION_PLAIN_COVER_MIN_M = 50;
export const FOUNDATION_PLAIN_COVER_MAX_M = 300;
export const FOUNDATION_MOUNTAIN_COVER_MAX_M = 1800;

/** Thickness of the surface material skin before transitioning to subsurface rock (metres). */
export const SURFACE_SKIN_DEPTH_M = 2;
/** Margin above `foundationHeightAt` classified as the exposed ring foundation material (metres). */
export const FOUNDATION_SHELL_MARGIN_M = 0.5;

const FOUNDATION_NOISE_SALT = 0x5f3759df;
const FOUNDATION_NOISE_OCTAVES = 3;
const FOUNDATION_SLOPE_SPAN_M = 8;
const INV_SLOPE_SPAN = 1 / FOUNDATION_SLOPE_SPAN_M;
const REGIONAL_OCTAVES = 6;
const MOUNTAIN_COVER_START_M = 350;
const MOUNTAIN_COVER_FULL_M = 1600;
const INV_TILE_BASE = 1 / TILE_BASE_M; // 2^-6, exact
const INV_LOCAL_TILES = 1 / LOCAL_TILES_PER_CELL0; // 2^-6, exact
const INV_LOCAL_CELL0 = 1 / LOCAL_CELL0_M; // 2^-12, exact

function evalNormalisedRegionalHeight(ctx: RingContext, ts0: number, s: number, u: number): number {
  let nTs0 = ts0;
  let nS = s;
  if (nS >= TILE_BASE_M) {
    nS -= TILE_BASE_M;
    nTs0 = nTs0 + 1 >= ctx.tilesAround0 ? 0 : nTs0 + 1;
  } else if (nS < 0) {
    nS += TILE_BASE_M;
    nTs0 = nTs0 === 0 ? ctx.tilesAround0 - 1 : nTs0 - 1;
  }
  return evalBaseHeightNormalised(ctx, nTs0, nS, u, REGIONAL_OCTAVES);
}

function evalRegionalSlope(ctx: RingContext, nTs0: number, nS: number, u: number): number {
  const regH = evalBaseHeightNormalised(ctx, nTs0, nS, u, REGIONAL_OCTAVES);
  const regHS = evalNormalisedRegionalHeight(ctx, nTs0, nS + FOUNDATION_SLOPE_SPAN_M, u);
  const regHU = evalBaseHeightNormalised(
    ctx,
    nTs0,
    nS,
    u + FOUNDATION_SLOPE_SPAN_M,
    REGIONAL_OCTAVES,
  );
  const ds = (regHS - regH) * INV_SLOPE_SPAN;
  const du = (regHU - regH) * INV_SLOPE_SPAN;
  return Math.sqrt(ds * ds + du * du);
}

/**
 * Pure foundation elevation using an already-known `groundH` (metres) at `(ts0, s, u)` so callers
 * that already evaluated terrain height do not trigger redundant `heightAt` / water-carving lookups.
 * Always returns a finite value `<= groundH`.
 */
export function baseFoundationHeightAt(
  ctx: RingContext,
  ts0: number,
  s: number,
  u: number,
  groundH: number,
  rawSurfaceMat?: MaterialId,
): number {
  const safeGroundH = Number.isFinite(groundH) ? groundH : 0;
  if (!ctx || !Number.isFinite(ctx.tilesAround0) || ctx.tilesAround0 <= 0) {
    return safeGroundH - FOUNDATION_PLAIN_COVER_MIN_M;
  }
  const safeTs0 = Number.isFinite(ts0) ? ts0 : 0;
  const safeS = Number.isFinite(s) ? s : 0;
  const safeU = Number.isFinite(u) ? u : 0;
  const wasmF = evalBaseFoundationWasm(ctx, safeTs0, safeS, safeU, safeGroundH, rawSurfaceMat);
  if (wasmF !== null) return wasmF;

  const norm = normaliseSU(ctx.tilesAround0, safeTs0, safeS);
  const nTs0 = norm.ts0;
  const nS = norm.s;
  const optionB = resolveVolumeOptionBBandPairs(ctx.spec) > 0;
  if (
    (optionB || (ctx.foundationBandM > 0 && safeGroundH <= ctx.foundationBandM)) &&
    (rawSurfaceMat ?? materialAt(ctx, nTs0, nS, safeU)) === ctx.materialIds.foundation
  ) {
    return safeGroundH;
  }

  const mountainT = smoothstep(MOUNTAIN_COVER_START_M, MOUNTAIN_COVER_FULL_M, safeGroundH);
  const slope = mountainT > 0 ? evalRegionalSlope(ctx, nTs0, nS, safeU) : 0;

  const tilePosS = nTs0 + nS * INV_TILE_BASE;
  let xL = tilePosS * INV_LOCAL_TILES;
  if (xL >= ctx.localPeriodS) xL = floorMod(xL, ctx.localPeriodS);
  const yL = safeU * INV_LOCAL_CELL0;
  const seed = (ctx.fbmSeed ^ FOUNDATION_NOISE_SALT) >>> 0;
  const rawN = fbm2(seed, xL, yL, ctx.localOctaves, 0, FOUNDATION_NOISE_OCTAVES);
  const n = clamp(0.5 + 0.5 * rawN, 0, 1);

  const seaDepth =
    FOUNDATION_SEA_COVER_MIN_M + n * (FOUNDATION_SEA_COVER_MAX_M - FOUNDATION_SEA_COVER_MIN_M);
  const plainDepth =
    FOUNDATION_PLAIN_COVER_MIN_M +
    n * (FOUNDATION_PLAIN_COVER_MAX_M - FOUNDATION_PLAIN_COVER_MIN_M);
  const seaToPlain = smoothstep(ctx.waterLevelM, ctx.waterLevelM + 25, safeGroundH);
  const ridgeThin = mountainT > 0 ? 1 - 0.72 * smoothstep(0.65, 1.5, slope) : 1;
  const coverM =
    seaDepth +
    (plainDepth - seaDepth) * seaToPlain +
    mountainT * ridgeThin * (FOUNDATION_MOUNTAIN_COVER_MAX_M - plainDepth);

  return Math.min(safeGroundH - coverM, safeGroundH);
}

/**
 * Deterministic elevation (metres above datum) of the unbreakable sculpted ring foundation at
 * `(ts0, s, u)`. Guaranteed `<= heightAt(ctx, ts0, s, u)` and periodic across `ts0 = 0`.
 */
export function foundationHeightAt(ctx: RingContext, ts0: number, s: number, u: number): number {
  if (!ctx || !Number.isFinite(ctx.tilesAround0) || ctx.tilesAround0 <= 0) {
    return -FOUNDATION_PLAIN_COVER_MIN_M;
  }
  const safeTs0 = Number.isFinite(ts0) ? ts0 : 0;
  const safeS = Number.isFinite(s) ? s : 0;
  const safeU = Number.isFinite(u) ? u : 0;
  const groundH = evalHeightFast(ctx, safeTs0, safeS, safeU);
  return baseFoundationHeightAt(ctx, safeTs0, safeS, safeU, groundH);
}

/**
 * Maps a raw surface `materialAt` classification to a solid terrain skin material, keeping water
 * occupancy separate so submerged sea, lake, and river beds classify as sediment (`sand`) rather
 * than `water`.
 */
export function solidSurfaceMaterial(ctx: RingContext, rawSurface: MaterialId): MaterialId {
  return rawSurface === ctx.materialIds.water ? ctx.materialIds.sand : rawSurface;
}

/**
 * Deterministic vertical stratification reusing existing `@arcward/content` material ids via
 * `ctx.materialIds`: exposed `foundation` at the bottom shell, solid surface skin across the top
 * `SURFACE_SKIN_DEPTH_M` (substituting `sand` where `materialAt` reports `water` on submerged
 * beds), and `rock` through the deep mantle.
 */
export function subsurfaceMaterialAt(
  ctx: RingContext,
  ts0: number,
  s: number,
  u: number,
  h: number,
  groundH?: number,
  foundationH?: number,
  surfaceMat?: MaterialId,
): MaterialId {
  if (!ctx?.materialIds) return 0 as MaterialId;
  const safeTs0 = Number.isFinite(ts0) ? ts0 : 0;
  const safeS = Number.isFinite(s) ? s : 0;
  const safeU = Number.isFinite(u) ? u : 0;
  const g =
    groundH !== undefined && Number.isFinite(groundH)
      ? groundH
      : evalHeightFast(ctx, safeTs0, safeS, safeU);
  const safeH = Number.isFinite(h) ? h : g;
  const safeFound =
    foundationH !== undefined && Number.isFinite(foundationH) ? foundationH : undefined;
  // Since `baseFoundationHeightAt` is always <= `g`, and <= `g - FOUNDATION_SEA_COVER_MIN_M` (3 m)
  // whenever neither Option B hull strips nor `ctx.foundationBandM` can expose foundation at `g`,
  // heights strictly above the foundation shell margin skip foundation noise completely.
  const foundationCouldReachSkin =
    resolveVolumeOptionBBandPairs(ctx.spec) > 0 ||
    (ctx.foundationBandM > 0 && g <= ctx.foundationBandM);
  if (
    safeFound === undefined &&
    (safeH > g + FOUNDATION_SHELL_MARGIN_M ||
      (safeH >= g - SURFACE_SKIN_DEPTH_M && !foundationCouldReachSkin))
  ) {
    return solidSurfaceMaterial(ctx, surfaceMat ?? evalMaterialFast(ctx, safeTs0, safeS, safeU));
  }
  const f = safeFound ?? baseFoundationHeightAt(ctx, safeTs0, safeS, safeU, g, surfaceMat);
  if (safeH <= f + FOUNDATION_SHELL_MARGIN_M) return ctx.materialIds.foundation;
  if (safeH >= g - SURFACE_SKIN_DEPTH_M) {
    return solidSurfaceMaterial(ctx, surfaceMat ?? evalMaterialFast(ctx, safeTs0, safeS, safeU));
  }
  return ctx.materialIds.rock;
}
