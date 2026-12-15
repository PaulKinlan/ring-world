// Batched region CarveSet caching and allocation-free standable/leg ground probes for
// `migrationJourneys` (#6092, #6170). Shares pre-gathered `CarveSet` blocks (`512-4096 m`),
// block-level water/gully pruning, Option B span rejection, and per-session memoization while
// matching `probeStandableAbs` and `groundAndWaterAt` 0-ULP bit-for-bit.
import { floorMod, type RingPos, TILE_BASE_M, WATER_KIND_IDS } from '@arcward/core';
import type { RingContext } from '../context/ring-context.ts';
import { TERRAIN_OCTAVES } from '../context/ring-context.ts';
import { MAX_STANDABLE_SLOPE } from '../features/probe.ts';
import {
  isFeatureInOneillOptionBWindow,
  resolveFeatureOptionBBandPairs,
} from '../features/profiles.ts';
import { resolveNonDefaultGenerator } from '../generators/dispatch.ts';
import type { WorldGenerator } from '../generators/types.ts';
import {
  classifyMaterial,
  evalBaseHeightNormalised,
  omittedOctaveBound,
} from '../terrain/layers.ts';
import { resolveTerrainVersion } from '../terrain/v2.ts';
import { carveInSet, emptyWaterInfo, type WaterInfo } from '../water/carve/valley.ts';
import {
  allocateCarveSessionGen,
  CARVE_NONE,
  CARVE_WATER,
  type CarveCacheSlot,
  lookupOrGatherCarveSlot,
  probeMemoGetPos,
  probeMemoRead,
  probeMemoSlotIndex,
  recordMemoHit,
  recordMemoNull,
  releaseCarveSessionSlots,
  resetProbeMemo,
} from './carve-blocks.ts';
import {
  EARLY_WATER_SENTINEL,
  evalBaseMaybeWaterWasm,
  evalBasePairWasm,
  isJourneyWasmAvailable,
} from './wasm/runtime.ts';

const INV_TILE_BASE = 1 / TILE_BASE_M; // 2^-6, exact
const SLOPE_EPS_M = 0.5;
const INV_TWO_SLOPE_EPS = 1 / (2 * SLOPE_EPS_M);
const DRY_CLEARANCE_M = 0.08;
const MAX_STANDABLE_SLOPE_SQ = MAX_STANDABLE_SLOPE * MAX_STANDABLE_SLOPE;
const MAX_U_MARGIN_M = 2.0;

// Exact closed-form omitted-octave error ratio for `oneill-banded-v1` at `octaves = 4`:
// 2 * (sum_{i=4..11} 0.54^i / sum_{i=0..11} 0.54^i) * 0.52.
const BANDED_OCT4_BOUND_FACTOR = (() => {
  let s4 = 0;
  let s12 = 0;
  let g = 1;
  for (let i = 0; i < TERRAIN_OCTAVES; i++) {
    if (i < 4) s4 += g;
    s12 += g;
    g *= 0.54;
  }
  return ((2 * (s12 - s4)) / s12) * 0.52 + 1e-6;
})();

export interface JourneyTerrainSession {
  readonly ctx: RingContext;
  readonly C: number;
  readonly tilesAround0: number;
  readonly customGen: WorldGenerator | null;
  readonly bandedCoarseBound4M: number;
  readonly optionBBandPairs: number;
  readonly hasOptionBWindows: boolean;
  readonly useJourneyWasm: boolean;
  readonly oct4BoundM: number;
  readonly oct6BoundM: number;
  readonly blockM: number;
  readonly gen: number;
  lastSlot: CarveCacheSlot | null;
}

const scratchWater: WaterInfo = emptyWaterInfo();
const pairScratch = new Float64Array(2);
const normOut = { ts0: 0, s: 0 };

/** Begin a generation-scoped terrain/water `CarveSet` block session for one `migrationJourneys` run. */
export function beginJourneyTerrainSession(ctx: RingContext): JourneyTerrainSession {
  const C = ctx.spec.circumferenceM;
  const blockM = C >= 524_288 ? 4096 : C >= 131_072 ? 2048 : C >= 16_384 ? 1024 : 512;
  const gen = allocateCarveSessionGen();
  if (gen === 1) resetProbeMemo();
  const customGen = resolveNonDefaultGenerator(ctx.spec);
  const optionBBandPairs = resolveFeatureOptionBBandPairs(ctx.spec);
  let bandedCoarseBound4M = 0;
  if (customGen !== null && customGen.id === 'oneill-banded-v1') {
    const r =
      Number.isFinite(ctx.spec.radiusM) && ctx.spec.radiusM > 0 ? ctx.spec.radiusM : 3_259.5;
    const rawAmp = r * 0.026;
    const amp = rawAmp < 42 ? 42 : Math.min(rawAmp, 220);
    bandedCoarseBound4M = amp * BANDED_OCT4_BOUND_FACTOR;
  }
  const useJourneyWasm =
    customGen === null && resolveTerrainVersion(ctx) === 1 && isJourneyWasmAvailable();
  const oct4BoundM = useJourneyWasm ? omittedOctaveBound(ctx, TERRAIN_OCTAVES - 4, 0) : -1;
  const oct6BoundM = useJourneyWasm ? omittedOctaveBound(ctx, TERRAIN_OCTAVES - 6, 0) : -1;
  return {
    ctx,
    C,
    tilesAround0: ctx.tilesAround0,
    customGen,
    bandedCoarseBound4M,
    optionBBandPairs,
    hasOptionBWindows: optionBBandPairs > 0,
    useJourneyWasm,
    oct4BoundM,
    oct6BoundM,
    blockM,
    gen,
    lastSlot: null,
  };
}

/** Release `RingContext` / `ProvinceCarve` references held by active slots while keeping pool capacity. */
export function endJourneyTerrainSession(session: JourneyTerrainSession): void {
  session.lastSlot = null;
  releaseCarveSessionSlots(session.gen);
}

/** Normalise wrapped absolute `wrappedAbsS` in `[0, C)` into `(normOut.ts0, normOut.s)` without allocation. */
function normWrappedAbsSInto(tilesAround0: number, wrappedAbsS: number): void {
  let ts0 = Math.floor(wrappedAbsS * INV_TILE_BASE);
  let s = wrappedAbsS - ts0 * TILE_BASE_M;
  if (s >= TILE_BASE_M) {
    s = 0;
    ts0 += 1;
  } else if (s < 0) {
    s = 0;
  }
  if (ts0 < 0 || ts0 >= tilesAround0) {
    ts0 = floorMod(ts0, tilesAround0);
  }
  normOut.ts0 = ts0;
  normOut.s = s;
}

/** Write canonical normalised `(absS, u, h)` into `out` matching `makeNormPos` bit-for-bit without allocation. */
export function fillNormPosInto(
  session: JourneyTerrainSession,
  absS: number,
  u: number,
  h: number,
  out: { ts0: number; s: number; u: number; h: number },
): void {
  const safeAbsS = Number.isFinite(absS) ? absS : 0;
  const wrapped = safeAbsS >= 0 && safeAbsS < session.C ? safeAbsS : floorMod(safeAbsS, session.C);
  normWrappedAbsSInto(session.tilesAround0, wrapped);
  out.ts0 = normOut.ts0;
  out.s = normOut.s;
  out.u = Number.isFinite(u) ? u : 0;
  out.h = Number.isFinite(h) ? h : 0;
}

/** Match `layers.ts:normaliseTsS` / `walk-probe.ts:normaliseTsSInto` bit-for-bit without allocation. */
function normaliseTsSInto(tilesAround0: number, ts0: number, s: number): void {
  let nTs0 = Number.isFinite(ts0) ? ts0 : 0;
  let nS = Number.isFinite(s) ? s : 0;
  if (nS < 0 || nS >= TILE_BASE_M) {
    let carry = Math.floor(nS / TILE_BASE_M);
    nS -= carry * TILE_BASE_M;
    if (nS >= TILE_BASE_M) {
      nS = 0;
      carry += 1;
    } else if (nS < 0) {
      nS = 0;
    }
    if (carry < 0 || carry >= tilesAround0) {
      carry = floorMod(carry, tilesAround0);
    }
    if (nTs0 < 0 || nTs0 >= tilesAround0) {
      nTs0 = floorMod(nTs0, tilesAround0);
    }
    nTs0 += carry;
  }
  if (nTs0 < 0 || nTs0 >= tilesAround0) {
    nTs0 = floorMod(nTs0, tilesAround0);
  }
  normOut.ts0 = nTs0;
  normOut.s = nS;
}

function getCarveSlotFor(
  session: JourneyTerrainSession,
  absNormS: number,
  u: number,
): CarveCacheSlot {
  const slot = lookupOrGatherCarveSlot(
    session.ctx,
    session.C,
    session.blockM,
    session.gen,
    session.lastSlot,
    absNormS,
    u,
  );
  session.lastSlot = slot;
  return slot;
}

function evalBaseUnchecked(
  session: JourneyTerrainSession,
  ts0: number,
  ns: number,
  u: number,
): number {
  if (session.useJourneyWasm) {
    const h = evalBaseMaybeWaterWasm(session.ctx, ts0, ns, u, Number.NEGATIVE_INFINITY, -1, -1);
    if (h !== null) return h;
  }
  return evalBaseHeightNormalised(session.ctx, ts0, ns, u, TERRAIN_OCTAVES);
}

function evalCarvedNormalised(
  session: JourneyTerrainSession,
  nTs0: number,
  nS: number,
  uSafe: number,
  info: WaterInfo | null,
): number {
  const base = evalBaseUnchecked(session, nTs0, nS, uSafe);
  const absNormS = nTs0 * TILE_BASE_M + nS;
  const slot = getCarveSlotFor(session, absNormS, uSafe);
  const set = slot.set;
  if (slot.waterMask === CARVE_NONE || (set.provinces.length === 0 && !set.fineGrid)) {
    if (info) {
      if (base < session.ctx.waterLevelM) {
        info.kind = WATER_KIND_IDS.sea;
        info.surfaceM = session.ctx.waterLevelM;
      } else {
        info.kind = WATER_KIND_IDS.none;
        info.surfaceM = Number.NaN;
      }
      info.flowS = 0;
      info.flowU = 0;
    }
    return base;
  }
  return carveInSet(set, absNormS, uSafe, base, true, info);
}

function evalCarvedPoint(
  session: JourneyTerrainSession,
  ts0: number,
  s: number,
  u: number,
  info: WaterInfo | null,
): number {
  normaliseTsSInto(session.tilesAround0, ts0, s);
  return evalCarvedNormalised(session, normOut.ts0, normOut.s, Number.isFinite(u) ? u : 0, info);
}

/**
 * Evaluate ground height and water metadata at unwrapped `absS` (same semantics as
 * `makeNormPos` + `groundAndWaterAt`), sharing the session's `CarveSet` blocks.
 */
export function evalGroundAndWaterCached(
  session: JourneyTerrainSession,
  absS: number,
  u: number,
  info: WaterInfo,
): number {
  const ctx = session.ctx;
  const safeU = Number.isFinite(u) ? u : 0;
  const safeAbsS = Number.isFinite(absS) ? absS : 0;
  const wrapped = safeAbsS >= 0 && safeAbsS < session.C ? safeAbsS : floorMod(safeAbsS, session.C);
  normWrappedAbsSInto(session.tilesAround0, wrapped);
  const ts0 = normOut.ts0;
  const ns = normOut.s;

  const customGen = session.customGen;
  if (customGen !== null) {
    const h = customGen.heightAt(ctx, ts0, ns, safeU);
    if (
      Number.isFinite(h) &&
      h < ctx.waterLevelM &&
      customGen.materialAt(ctx, ts0, ns, safeU, h) !== ctx.materialIds.foundation
    ) {
      info.kind = WATER_KIND_IDS.sea;
      info.surfaceM = ctx.waterLevelM;
    } else {
      info.kind = WATER_KIND_IDS.none;
      info.surfaceM = Number.NaN;
    }
    info.flowS = 0;
    info.flowU = 0;
    return h;
  }
  return evalCarvedNormalised(session, ts0, ns, safeU, info);
}

/**
 * Probe `(wrappedAbsS, u)` at full terrain detail using batched `CarveSet` blocks and return
 * a normalised standable `RingPos` matching `probeStandableAbs(ctx, wrappedAbsS, u)?.pos`, or `null`.
 */
export function probeStandablePosCached(
  session: JourneyTerrainSession,
  wrappedAbsS: number,
  u: number,
): RingPos | null {
  const ctx = session.ctx;
  if (
    !Number.isFinite(wrappedAbsS) ||
    !Number.isFinite(u) ||
    Math.abs(u) > ctx.halfWidthM - MAX_U_MARGIN_M
  ) {
    return null;
  }
  if (session.hasOptionBWindows && isFeatureInOneillOptionBWindow(ctx.spec, wrappedAbsS)) {
    return null;
  }

  const safeWrapped =
    wrappedAbsS >= 0 && wrappedAbsS < session.C ? wrappedAbsS : floorMod(wrappedAbsS, session.C);
  const mKeyS = safeWrapped === 0 ? 0 : safeWrapped;
  const mKeyU = u === 0 ? 0 : u;
  const mSlot = probeMemoSlotIndex(mKeyS, mKeyU);
  const gen = session.gen;
  const mState = probeMemoRead(mSlot, gen, mKeyS, mKeyU);
  if (mState === 1) return null;
  if (mState === 2) return probeMemoGetPos(mSlot, mKeyU);

  normWrappedAbsSInto(session.tilesAround0, safeWrapped);
  const ts0 = normOut.ts0;
  const ns = normOut.s;
  const dryFloor = ctx.waterLevelM + DRY_CLEARANCE_M;

  const customGen = session.customGen;
  if (customGen !== null) {
    const coarseBound = session.bandedCoarseBound4M;
    if (coarseBound > 0) {
      const h4 = customGen.heightAt(ctx, ts0, ns, u, 4);
      if (!Number.isFinite(h4) || h4 + coarseBound <= dryFloor) {
        return recordMemoNull(mSlot, gen, mKeyS, mKeyU);
      }
    }
    const h = customGen.heightAt(ctx, ts0, ns, u);
    if (!Number.isFinite(h) || h <= dryFloor) {
      return recordMemoNull(mSlot, gen, mKeyS, mKeyU);
    }
    // Material classification is independent of surface slope on custom generators; reject
    // window mullions and water before evaluating four 12-octave neighbor heights.
    const matId = customGen.materialAt(ctx, ts0, ns, u, h);
    if (matId === ctx.materialIds.water || matId === ctx.materialIds.foundation) {
      return recordMemoNull(mSlot, gen, mKeyS, mKeyU);
    }
    const dhds =
      (customGen.heightAt(ctx, ts0, ns + SLOPE_EPS_M, u) -
        customGen.heightAt(ctx, ts0, ns - SLOPE_EPS_M, u)) *
      INV_TWO_SLOPE_EPS;
    if (!Number.isFinite(dhds) || dhds > MAX_STANDABLE_SLOPE || dhds < -MAX_STANDABLE_SLOPE) {
      return recordMemoNull(mSlot, gen, mKeyS, mKeyU);
    }
    const dhdu =
      (customGen.heightAt(ctx, ts0, ns, u + SLOPE_EPS_M) -
        customGen.heightAt(ctx, ts0, ns, u - SLOPE_EPS_M)) *
      INV_TWO_SLOPE_EPS;
    const slopeSq = dhds * dhds + dhdu * dhdu;
    if (!Number.isFinite(slopeSq) || slopeSq > MAX_STANDABLE_SLOPE_SQ) {
      return recordMemoNull(mSlot, gen, mKeyS, mKeyU);
    }
    return recordMemoHit(mSlot, gen, mKeyS, mKeyU, ts0, ns, u, h);
  }

  const absNormS = ts0 * TILE_BASE_M + ns;
  const slot = getCarveSlotFor(session, absNormS, u);
  const set = slot.set;
  const emptySet = set.provinces.length === 0 && !set.fineGrid;
  const waterMask = emptySet ? CARVE_NONE : slot.waterMask;
  const noWaterInBlock = waterMask !== CARVE_WATER;
  const fastNeighbors =
    ns >= SLOPE_EPS_M &&
    ns < TILE_BASE_M - SLOPE_EPS_M &&
    absNormS >= slot.sMinCov + SLOPE_EPS_M &&
    absNormS <= slot.sMaxCov - SLOPE_EPS_M &&
    u >= slot.uMinCov + SLOPE_EPS_M &&
    u <= slot.uMaxCov - SLOPE_EPS_M;
  const noCarve = waterMask === CARVE_NONE && (fastNeighbors || emptySet);

  let base: number;
  if (session.useJourneyWasm) {
    const wh = evalBaseMaybeWaterWasm(
      ctx,
      ts0,
      ns,
      u,
      noWaterInBlock ? dryFloor : Number.NEGATIVE_INFINITY,
      noWaterInBlock ? session.oct4BoundM : -1,
      noWaterInBlock ? session.oct6BoundM : -1,
    );
    if (wh !== null) {
      if (wh <= EARLY_WATER_SENTINEL) {
        return recordMemoNull(mSlot, gen, mKeyS, mKeyU);
      }
      base = wh;
    } else {
      base = evalBaseHeightNormalised(ctx, ts0, ns, u, TERRAIN_OCTAVES);
    }
  } else {
    base = evalBaseHeightNormalised(ctx, ts0, ns, u, TERRAIN_OCTAVES);
  }
  let h: number;
  let surfaceM: number;
  if (noCarve || (noWaterInBlock && (!Number.isFinite(base) || base <= dryFloor))) {
    // Gullies (`CARVE_GULLY_ONLY`) only lower `base` (`g >= 0`), so any `base <= dryFloor` fails.
    if (!Number.isFinite(base) || base <= dryFloor) {
      return recordMemoNull(mSlot, gen, mKeyS, mKeyU);
    }
    h = base;
    surfaceM = Number.NaN;
  } else {
    h = carveInSet(set, absNormS, u, base, true, scratchWater);
    if (
      !Number.isFinite(h) ||
      h <= dryFloor ||
      (scratchWater.kind !== 0 && scratchWater.surfaceM > h + 0.01)
    ) {
      return recordMemoNull(mSlot, gen, mKeyS, mKeyU);
    }
    surfaceM = scratchWater.kind !== 0 ? scratchWater.surfaceM : Number.NaN;
  }

  let dhds: number;
  let dhdu: number;
  if (fastNeighbors) {
    let bPS: number;
    let bMS: number;
    if (
      session.useJourneyWasm &&
      evalBasePairWasm(ctx, ts0, ns + SLOPE_EPS_M, u, ts0, ns - SLOPE_EPS_M, u, pairScratch)
    ) {
      bPS = pairScratch[0] as number;
      bMS = pairScratch[1] as number;
    } else {
      bPS = evalBaseUnchecked(session, ts0, ns + SLOPE_EPS_M, u);
      bMS = evalBaseUnchecked(session, ts0, ns - SLOPE_EPS_M, u);
    }
    const hPS = noCarve ? bPS : carveInSet(set, absNormS + SLOPE_EPS_M, u, bPS, true, null);
    const hMS = noCarve ? bMS : carveInSet(set, absNormS - SLOPE_EPS_M, u, bMS, true, null);
    dhds = (hPS - hMS) * INV_TWO_SLOPE_EPS;
    if (!Number.isFinite(dhds) || dhds > MAX_STANDABLE_SLOPE || dhds < -MAX_STANDABLE_SLOPE) {
      return recordMemoNull(mSlot, gen, mKeyS, mKeyU);
    }
    let bPU: number;
    let bMU: number;
    if (
      session.useJourneyWasm &&
      evalBasePairWasm(ctx, ts0, ns, u + SLOPE_EPS_M, ts0, ns, u - SLOPE_EPS_M, pairScratch)
    ) {
      bPU = pairScratch[0] as number;
      bMU = pairScratch[1] as number;
    } else {
      bPU = evalBaseUnchecked(session, ts0, ns, u + SLOPE_EPS_M);
      bMU = evalBaseUnchecked(session, ts0, ns, u - SLOPE_EPS_M);
    }
    const hPU = noCarve ? bPU : carveInSet(set, absNormS, u + SLOPE_EPS_M, bPU, true, null);
    const hMU = noCarve ? bMU : carveInSet(set, absNormS, u - SLOPE_EPS_M, bMU, true, null);
    dhdu = (hPU - hMU) * INV_TWO_SLOPE_EPS;
  } else {
    const hPS = evalCarvedPoint(session, ts0, ns + SLOPE_EPS_M, u, null);
    const hMS = evalCarvedPoint(session, ts0, ns - SLOPE_EPS_M, u, null);
    dhds = (hPS - hMS) * INV_TWO_SLOPE_EPS;
    if (!Number.isFinite(dhds) || dhds > MAX_STANDABLE_SLOPE || dhds < -MAX_STANDABLE_SLOPE) {
      return recordMemoNull(mSlot, gen, mKeyS, mKeyU);
    }
    const hPU = evalCarvedPoint(session, ts0, ns, u + SLOPE_EPS_M, null);
    const hMU = evalCarvedPoint(session, ts0, ns, u - SLOPE_EPS_M, null);
    dhdu = (hPU - hMU) * INV_TWO_SLOPE_EPS;
  }

  const slopeSq = dhds * dhds + dhdu * dhdu;
  if (!Number.isFinite(slopeSq) || slopeSq > MAX_STANDABLE_SLOPE_SQ) {
    return recordMemoNull(mSlot, gen, mKeyS, mKeyU);
  }

  const slope = Math.sqrt(slopeSq);
  const uAbs = (u < 0 ? -u : u) * ctx.invHalfWidthM;
  const matId = classifyMaterial(ctx, h, slope, uAbs, surfaceM);
  if (matId === ctx.materialIds.water || matId === ctx.materialIds.foundation) {
    return recordMemoNull(mSlot, gen, mKeyS, mKeyU);
  }

  return recordMemoHit(mSlot, gen, mKeyS, mKeyU, ts0, ns, u, h);
}

export interface SnapPruneBounds {
  readonly fromS: number;
  readonly fromU: number;
  readonly dirS: number;
  readonly dirU: number;
  readonly dirNorm: number;
  readonly minLen: number;
  readonly maxLen: number;
  readonly maxSafeU: number;
  readonly minEarlierDist: number;
  readonly minAlign: number;
  readonly earlierSpots: readonly { readonly s: number; readonly u: number }[];
}

/**
 * Triangle-inequality necessary condition for any point within `maxRadiusM` of `(tx, tu)` to
 * satisfy `consider()` (rim, distance annulus, alignment cone, and earlier-stop separation).
 */
export function canSnapReachConsider(
  tx: number,
  tu: number,
  maxRadiusM: number,
  bounds: SnapPruneBounds,
  distFn: (x: number) => number,
): boolean {
  const rSlack = maxRadiusM + 1e-3;
  if ((tu < 0 ? -tu : tu) - rSlack > bounds.maxSafeU) return false;
  const ds = tx - bounds.fromS;
  const du = tu - bounds.fromU;
  const dTarget = distFn(ds * ds + du * du);
  if (dTarget + rSlack < bounds.minLen || dTarget - rSlack > bounds.maxLen) return false;
  const minPossibleLen = dTarget > rSlack ? dTarget - rSlack : 0;
  const dot = ds * bounds.dirS + du * bounds.dirU;
  if (dot + rSlack * bounds.dirNorm < bounds.minAlign * minPossibleLen) {
    return false;
  }
  if (bounds.minEarlierDist > rSlack) {
    const thresh = bounds.minEarlierDist - rSlack;
    const threshSq = thresh * thresh;
    const stops = bounds.earlierSpots;
    for (let i = 0; i < stops.length; i++) {
      const stop = stops[i] as { readonly s: number; readonly u: number };
      const es = tx - stop.s;
      const eu = tu - stop.u;
      if (es * es + eu * eu < threshSq) return false;
    }
  }
  return true;
}

/**
 * Computes the geometric score upper bound (`0.6 * maxAlign + 0.3 * maxLenTerm + 1e-9`) for any
 * reachable point inside `maxRadiusM` of `(tx, tu)`, or `-1` when the disk is prunable.
 */
export function snapGeomUpperBound(
  tx: number,
  tu: number,
  maxRadiusM: number,
  legM: number,
  bounds: SnapPruneBounds,
  distFn: (x: number) => number,
): number {
  if (!canSnapReachConsider(tx, tu, maxRadiusM, bounds, distFn)) return -1;
  const rSlack = maxRadiusM + 1e-3;
  const ds = tx - bounds.fromS;
  const du = tu - bounds.fromU;
  const dTarget = distFn(ds * ds + du * du);
  const minPossibleLen = dTarget > rSlack ? dTarget - rSlack : 0;
  const dot = ds * bounds.dirS + du * bounds.dirU;
  const lenLo = Math.max(minPossibleLen, bounds.minLen);
  const maxPossibleLen = dTarget + rSlack;
  const lenHi = Math.min(maxPossibleLen, bounds.maxLen);
  let maxAlign = bounds.dirNorm;
  if (bounds.dirNorm > 0 && lenLo > 0) {
    const rawAlign = (dot + rSlack * bounds.dirNorm) / lenLo;
    maxAlign = rawAlign < 0 ? 0 : Math.min(rawAlign, bounds.dirNorm);
  }
  let minDistToLeg = 0;
  if (legM < lenLo) minDistToLeg = lenLo - legM;
  else if (legM > lenHi) minDistToLeg = legM - lenHi;
  const maxLenTerm = legM > 0 ? 1 - minDistToLeg / legM : 1;
  return 0.6 * maxAlign + 0.3 * maxLenTerm + 1e-9;
}
