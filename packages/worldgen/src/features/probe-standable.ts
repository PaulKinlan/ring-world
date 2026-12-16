// Standable ground probe and local WASM/TS nudge search (`probeStandableAbs`, `snapToStandableNear`).
import { clamp } from '@arcward/detmath';
import {
  createProvinceBlend,
  type RingContext,
  sampleProvinceInto,
  TERRAIN_OCTAVES,
} from '../context/ring-context.ts';
import { resolveNonDefaultGenerator } from '../generators/dispatch.ts';
import { classifyMaterial, groundAndWaterAt, heightAt } from '../terrain/layers.ts';
import { emptyWaterInfo, type WaterInfo } from '../water/carve/valley.ts';
import {
  baseHeightAtAbsTs,
  DIR8_COS,
  DIR8_SIN,
  DRY_CLEARANCE_M,
  INV_TILE_BASE,
  INV_TWO_SLOPE_EPS,
  MAX_STANDABLE_SLOPE,
  MAX_U_MARGIN_M,
  makeNormPos,
  posToAbsS,
  SLOPE_EPS_M,
  type StandableProbe,
} from './probe-coords.ts';
import { isFeatureInOneillOptionBWindow, resolveFeatureOptionBBandPairs } from './profiles.ts';
import { snapFindBaseCandidateWasm } from './wasm/runtime.ts';

// Module-level transient scratch buffers overwritten before every single read (zero leak across calls).
const scratchWater: WaterInfo = emptyWaterInfo();
const scratchBlend = createProvinceBlend();
const snapCoordsScratch = new Float64Array(2);

/**
 * Probe `(absS, u)` at full terrain detail and return standable ground metadata, or `null`
 * if submerged in sea/river/lake or steeper than `MAX_STANDABLE_SLOPE`.
 */
export function probeStandableAbs(
  ctx: RingContext,
  absS: number,
  u: number,
): StandableProbe | null {
  if (
    !Number.isFinite(absS) ||
    !Number.isFinite(u) ||
    Math.abs(u) > ctx.halfWidthM - MAX_U_MARGIN_M
  ) {
    return null;
  }
  if (ctx.spec.ends === 'caps' && isFeatureInOneillOptionBWindow(ctx.spec, absS)) {
    return null;
  }
  const pos = makeNormPos(ctx, absS, u, 0);
  const customGen = resolveNonDefaultGenerator(ctx.spec);
  const h = customGen
    ? customGen.heightAt(ctx, pos.ts0, pos.s, pos.u)
    : groundAndWaterAt(ctx, pos.ts0, pos.s, pos.u, scratchWater);
  if (!Number.isFinite(h) || h <= ctx.waterLevelM + DRY_CLEARANCE_M) return null;
  if (customGen === null && scratchWater.kind !== 0 && scratchWater.surfaceM > h + 0.01) {
    return null;
  }

  const hPS = heightAt(ctx, pos.ts0, pos.s + SLOPE_EPS_M, pos.u);
  const hMS = heightAt(ctx, pos.ts0, pos.s - SLOPE_EPS_M, pos.u);
  const dhds = (hPS - hMS) * INV_TWO_SLOPE_EPS;
  if (!Number.isFinite(dhds) || dhds > MAX_STANDABLE_SLOPE || dhds < -MAX_STANDABLE_SLOPE) {
    return null;
  }

  const hPU = heightAt(ctx, pos.ts0, pos.s, pos.u + SLOPE_EPS_M);
  const hMU = heightAt(ctx, pos.ts0, pos.s, pos.u - SLOPE_EPS_M);
  const dhdu = (hPU - hMU) * INV_TWO_SLOPE_EPS;
  const slopeSq = dhds * dhds + dhdu * dhdu;
  if (!Number.isFinite(slopeSq) || slopeSq > MAX_STANDABLE_SLOPE * MAX_STANDABLE_SLOPE) return null;

  const slope = Math.sqrt(slopeSq);
  const uAbs = (u < 0 ? -u : u) * ctx.invHalfWidthM;
  const surfaceM =
    customGen === null && scratchWater.kind !== 0 ? scratchWater.surfaceM : Number.NaN;
  const matId = customGen
    ? customGen.materialAt(ctx, pos.ts0, pos.s, pos.u, h)
    : classifyMaterial(ctx, h, slope, uAbs, surfaceM);
  if (matId === ctx.materialIds.water || matId === ctx.materialIds.foundation) return null;

  let sNorm = (pos.ts0 + pos.s * INV_TILE_BASE) * ctx.invTilesAround0;
  if (sNorm >= 1) sNorm = 0;
  sampleProvinceInto(ctx, sNorm, u * ctx.invHalfWidthM, scratchBlend);

  return {
    pos: { ts0: pos.ts0, s: pos.s, u: pos.u, h },
    absS: posToAbsS(pos),
    slope,
    matId,
    maxAmpM: scratchBlend.heightAmplitudeM,
    ridgeWeight: scratchBlend.ridgeWeight,
  };
}

function isBaseWalkableAbs(ctx: RingContext, absS: number, u: number): boolean {
  if (ctx.spec.ends === 'caps' && isFeatureInOneillOptionBWindow(ctx.spec, absS)) return false;
  const h = baseHeightAtAbsTs(ctx, absS, u, TERRAIN_OCTAVES);
  if (!Number.isFinite(h) || h <= ctx.waterLevelM + DRY_CLEARANCE_M) return false;
  const hPS = baseHeightAtAbsTs(ctx, absS + SLOPE_EPS_M, u, TERRAIN_OCTAVES);
  const hMS = baseHeightAtAbsTs(ctx, absS - SLOPE_EPS_M, u, TERRAIN_OCTAVES);
  const dhds = (hPS - hMS) * INV_TWO_SLOPE_EPS;
  if (dhds > MAX_STANDABLE_SLOPE || dhds < -MAX_STANDABLE_SLOPE) return false;
  const hPU = baseHeightAtAbsTs(ctx, absS, u + SLOPE_EPS_M, TERRAIN_OCTAVES);
  const hMU = baseHeightAtAbsTs(ctx, absS, u - SLOPE_EPS_M, TERRAIN_OCTAVES);
  const dhdu = (hPU - hMU) * INV_TWO_SLOPE_EPS;
  return dhds * dhds + dhdu * dhdu <= MAX_STANDABLE_SLOPE * MAX_STANDABLE_SLOPE;
}

/** Pure-TS local nudge helper matching `snapToStandableNear` bit-for-bit. */
export function snapToStandableNearTs(
  ctx: RingContext,
  absS: number,
  u: number,
  sMin: number,
  sMax: number,
  uMin: number,
  uMax: number,
  radiusM: number,
): StandableProbe | null {
  if (
    !Number.isFinite(absS) ||
    !Number.isFinite(u) ||
    !Number.isFinite(sMin) ||
    !Number.isFinite(sMax) ||
    !Number.isFinite(uMin) ||
    !Number.isFinite(uMax) ||
    !Number.isFinite(radiusM) ||
    radiusM < 0 ||
    sMax < sMin ||
    uMax < uMin
  ) {
    return null;
  }
  const sPad = Math.min(0.5, (sMax - sMin) * 0.5);
  const uPad = Math.min(0.5, (uMax - uMin) * 0.5);
  const sLo = sMin + sPad;
  const sHi = sMax - sPad;
  const uLo = uMin + uPad;
  const uHi = uMax - uPad;
  const sSafe = clamp(absS, sLo, sHi);
  const uSafe = clamp(u, uLo, uHi);
  if (isBaseWalkableAbs(ctx, sSafe, uSafe)) {
    const direct = probeStandableAbs(ctx, sSafe, uSafe);
    if (direct) return direct;
  }

  // Filter candidate radial probes on fast base height + slope before invoking carved water queries.
  const radii = [radiusM * 0.25, radiusM * 0.55, radiusM];
  for (let rIdx = 0; rIdx < radii.length; rIdx++) {
    const r = radii[rIdx] as number;
    for (let dIdx = 0; dIdx < DIR8_COS.length; dIdx++) {
      const cs = clamp(sSafe + (DIR8_COS[dIdx] as number) * r, sLo, sHi);
      const cu = clamp(uSafe + (DIR8_SIN[dIdx] as number) * r, uLo, uHi);
      if (!isBaseWalkableAbs(ctx, cs, cu)) continue;
      const hit = probeStandableAbs(ctx, cs, cu);
      if (hit) return hit;
    }
  }
  return null;
}

/** Deterministic local nudge on base terrain first (zero water-network cost) before full-detail standable confirmation. */
export function snapToStandableNear(
  ctx: RingContext,
  absS: number,
  u: number,
  sMin: number,
  sMax: number,
  uMin: number,
  uMax: number,
  radiusM: number,
): StandableProbe | null {
  if (
    !Number.isFinite(absS) ||
    !Number.isFinite(u) ||
    !Number.isFinite(sMin) ||
    !Number.isFinite(sMax) ||
    !Number.isFinite(uMin) ||
    !Number.isFinite(uMax) ||
    !Number.isFinite(radiusM) ||
    radiusM < 0 ||
    sMax < sMin ||
    uMax < uMin
  ) {
    return null;
  }
  const sPad = Math.min(0.5, (sMax - sMin) * 0.5);
  const uPad = Math.min(0.5, (uMax - uMin) * 0.5);
  const sLo = sMin + sPad;
  const sHi = sMax - sPad;
  const uLo = uMin + uPad;
  const uHi = uMax - uPad;
  const sSafe = clamp(absS, sLo, sHi);
  const uSafe = clamp(u, uLo, uHi);

  if (
    resolveNonDefaultGenerator(ctx.spec) === null &&
    resolveFeatureOptionBBandPairs(ctx.spec) === 0
  ) {
    let k = 0;
    let usedWasm = false;
    while (k <= 24) {
      const foundK = snapFindBaseCandidateWasm(
        ctx,
        k,
        sSafe,
        uSafe,
        sLo,
        sHi,
        uLo,
        uHi,
        radiusM,
        snapCoordsScratch,
      );
      if (foundK === null) break;
      usedWasm = true;
      if (foundK < 0) return null;
      const hit = probeStandableAbs(
        ctx,
        snapCoordsScratch[0] as number,
        snapCoordsScratch[1] as number,
      );
      if (hit) return hit;
      k = foundK + 1;
    }
    if (usedWasm) return null;
  }

  return snapToStandableNearTs(ctx, absS, u, sMin, sMax, uMin, uMax, radiusM);
}
