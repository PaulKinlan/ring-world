// Batched region CarveSet caching and allocation-free standable/leg ground probes for
// `migrationJourneys` (#6092). Shares pre-gathered `CarveSet` blocks (`512-4096 m`) across
// snap rings and leg samples instead of thrashing `carvePoint`'s 64 m `pointBlockCache`, while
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
import { classifyMaterial, evalBaseHeightNormalised, heightAt } from '../terrain/layers.ts';
import {
  type CarveSet,
  carveInSet,
  createCarveSet,
  emptyWaterInfo,
  gatherRegion,
  type WaterInfo,
} from '../water/carve/valley.ts';

const INV_TILE_BASE = 1 / TILE_BASE_M; // 2^-6, exact
const SLOPE_EPS_M = 0.5;
const INV_TWO_SLOPE_EPS = 1 / (2 * SLOPE_EPS_M);
const DRY_CLEARANCE_M = 0.08;
const MAX_STANDABLE_SLOPE_SQ = MAX_STANDABLE_SLOPE * MAX_STANDABLE_SLOPE;
const MAX_U_MARGIN_M = 2.0;

const BLOCK_PAD_M = 1.0;
const BLOCK_COVER_SLACK_M = 0.5;
const CACHE_SETS = 16;
const CACHE_WAYS = 4;
const CACHE_SLOTS = CACHE_SETS * CACHE_WAYS;

interface CarveCacheSlot {
  gen: number;
  bi: number;
  bj: number;
  sMinCov: number;
  sMaxCov: number;
  uMinCov: number;
  uMaxCov: number;
  readonly set: CarveSet;
}

export interface JourneyTerrainSession {
  readonly ctx: RingContext;
  readonly C: number;
  readonly tilesAround0: number;
  readonly customGen: WorldGenerator | null;
  readonly hasOptionBWindows: boolean;
  readonly blockM: number;
  readonly gen: number;
  lastSlot: CarveCacheSlot | null;
}

const slots: Array<CarveCacheSlot | undefined> = new Array(CACHE_SLOTS);
const wayCursor = new Uint8Array(CACHE_SETS);
let nextGen = 1;

const scratchWater: WaterInfo = emptyWaterInfo();
const normOut = { ts0: 0, s: 0 };

/** Begin a generation-scoped terrain/water `CarveSet` block session for one `migrationJourneys` run. */
export function beginJourneyTerrainSession(ctx: RingContext): JourneyTerrainSession {
  const C = ctx.spec.circumferenceM;
  const blockM = C >= 524_288 ? 4096 : C >= 131_072 ? 2048 : C >= 16_384 ? 1024 : 512;
  const gen = nextGen++;
  if (nextGen >= 0x7fff_fff0) {
    for (let i = 0; i < CACHE_SLOTS; i++) {
      const slot = slots[i];
      if (slot) slot.gen = 0;
    }
    nextGen = 1;
  }
  return {
    ctx,
    C,
    tilesAround0: ctx.tilesAround0,
    customGen: resolveNonDefaultGenerator(ctx.spec),
    hasOptionBWindows: resolveFeatureOptionBBandPairs(ctx.spec) > 0,
    blockM,
    gen,
    lastSlot: null,
  };
}

/** Release `RingContext` / `ProvinceCarve` references held by active slots while keeping pool capacity. */
export function endJourneyTerrainSession(session: JourneyTerrainSession): void {
  session.lastSlot = null;
  const gen = session.gen;
  for (let i = 0; i < CACHE_SLOTS; i++) {
    const slot = slots[i];
    if (slot && slot.gen === gen) {
      slot.gen = 0;
      slot.set.ctx = null;
      slot.set.provinces.length = 0;
      slot.set.fineGrid = null;
      slot.set.fineGridBuf.blocks.length = 0;
    }
  }
}

/** Normalise wrapped absolute `wrappedAbsS` in `[0, C)` into `(normOut.ts0, normOut.s)` without allocation. */
export function normWrappedAbsSInto(tilesAround0: number, wrappedAbsS: number): void {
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

function getCarveSetFor(session: JourneyTerrainSession, absNormS: number, u: number): CarveSet {
  const last = session.lastSlot;
  if (
    last !== null &&
    absNormS >= last.sMinCov &&
    absNormS <= last.sMaxCov &&
    u >= last.uMinCov &&
    u <= last.uMaxCov
  ) {
    return last.set;
  }
  const blockM = session.blockM;
  const bi = Math.floor(absNormS / blockM);
  const bj = Math.floor(u / blockM);
  const setIdx = ((Math.imul(bi, 73_856_093) ^ Math.imul(bj, 19_349_663)) >>> 0) & (CACHE_SETS - 1);
  const baseIdx = setIdx * CACHE_WAYS;
  const gen = session.gen;

  let freeSlotIdx = -1;
  for (let w = 0; w < CACHE_WAYS; w++) {
    const slot = slots[baseIdx + w];
    if (!slot) {
      freeSlotIdx = baseIdx + w;
      break;
    }
    if (slot.gen === gen && slot.bi === bi && slot.bj === bj) {
      session.lastSlot = slot;
      return slot.set;
    }
    if (slot.gen !== gen && freeSlotIdx < 0) {
      freeSlotIdx = baseIdx + w;
    }
  }

  let pickIdx = freeSlotIdx;
  if (pickIdx < 0) {
    const nextWay = ((wayCursor[setIdx] as number) + 1) & (CACHE_WAYS - 1);
    wayCursor[setIdx] = nextWay;
    pickIdx = baseIdx + nextWay;
  }
  let slot = slots[pickIdx];
  if (!slot) {
    slot = {
      gen: 0,
      bi: 0,
      bj: 0,
      sMinCov: 0,
      sMaxCov: 0,
      uMinCov: 0,
      uMaxCov: 0,
      set: createCarveSet(),
    };
    slots[pickIdx] = slot;
  }

  const s0 = bi * blockM;
  const s1 = s0 + blockM;
  const u0 = bj * blockM;
  const u1 = u0 + blockM;
  slot.gen = 0;
  gatherRegion(
    session.ctx,
    s0 + blockM * 0.5,
    blockM * 0.5 + BLOCK_PAD_M,
    u0 - BLOCK_PAD_M,
    u1 + BLOCK_PAD_M,
    slot.set,
  );
  slot.gen = gen;
  slot.bi = bi;
  slot.bj = bj;
  slot.sMinCov = s0 - BLOCK_COVER_SLACK_M;
  slot.sMaxCov = s1 + BLOCK_COVER_SLACK_M;
  slot.uMinCov = u0 - BLOCK_COVER_SLACK_M;
  slot.uMaxCov = u1 + BLOCK_COVER_SLACK_M;
  session.lastSlot = slot;
  return slot.set;
}

function evalCarvedNormalised(
  session: JourneyTerrainSession,
  nTs0: number,
  nS: number,
  uSafe: number,
  info: WaterInfo | null,
): number {
  const base = evalBaseHeightNormalised(session.ctx, nTs0, nS, uSafe, TERRAIN_OCTAVES);
  const absNormS = nTs0 * TILE_BASE_M + nS;
  const set = getCarveSetFor(session, absNormS, uSafe);
  if (set.provinces.length === 0 && !set.fineGrid) {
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
  normWrappedAbsSInto(session.tilesAround0, safeWrapped);
  const ts0 = normOut.ts0;
  const ns = normOut.s;

  const customGen = session.customGen;
  if (customGen !== null) {
    const h = customGen.heightAt(ctx, ts0, ns, u);
    if (!Number.isFinite(h) || h <= ctx.waterLevelM + DRY_CLEARANCE_M) return null;
    const hPS = heightAt(ctx, ts0, ns + SLOPE_EPS_M, u);
    const hMS = heightAt(ctx, ts0, ns - SLOPE_EPS_M, u);
    const dhds = (hPS - hMS) * INV_TWO_SLOPE_EPS;
    if (!Number.isFinite(dhds) || dhds > MAX_STANDABLE_SLOPE || dhds < -MAX_STANDABLE_SLOPE) {
      return null;
    }
    const hPU = heightAt(ctx, ts0, ns, u + SLOPE_EPS_M);
    const hMU = heightAt(ctx, ts0, ns, u - SLOPE_EPS_M);
    const dhdu = (hPU - hMU) * INV_TWO_SLOPE_EPS;
    const slopeSq = dhds * dhds + dhdu * dhdu;
    if (!Number.isFinite(slopeSq) || slopeSq > MAX_STANDABLE_SLOPE_SQ) return null;
    const matId = customGen.materialAt(ctx, ts0, ns, u, h);
    if (matId === ctx.materialIds.water || matId === ctx.materialIds.foundation) return null;
    return { ts0, s: ns, u, h };
  }

  const absNormS = ts0 * TILE_BASE_M + ns;
  const set = getCarveSetFor(session, absNormS, u);
  const slot = session.lastSlot;
  const noCarve = set.provinces.length === 0 && !set.fineGrid;
  const fastNeighbors =
    slot !== null &&
    ns >= SLOPE_EPS_M &&
    ns < TILE_BASE_M - SLOPE_EPS_M &&
    absNormS >= slot.sMinCov + SLOPE_EPS_M &&
    absNormS <= slot.sMaxCov - SLOPE_EPS_M &&
    u >= slot.uMinCov + SLOPE_EPS_M &&
    u <= slot.uMaxCov - SLOPE_EPS_M;

  const base = evalBaseHeightNormalised(ctx, ts0, ns, u, TERRAIN_OCTAVES);
  let h: number;
  let surfaceM: number;
  if (noCarve) {
    if (!Number.isFinite(base) || base <= ctx.waterLevelM + DRY_CLEARANCE_M) return null;
    h = base;
    surfaceM = Number.NaN;
  } else {
    h = carveInSet(set, absNormS, u, base, true, scratchWater);
    if (!Number.isFinite(h) || h <= ctx.waterLevelM + DRY_CLEARANCE_M) return null;
    if (scratchWater.kind !== 0 && scratchWater.surfaceM > h + 0.01) return null;
    surfaceM = scratchWater.kind !== 0 ? scratchWater.surfaceM : Number.NaN;
  }

  let dhds: number;
  let dhdu: number;
  if (fastNeighbors) {
    const bPS = evalBaseHeightNormalised(ctx, ts0, ns + SLOPE_EPS_M, u, TERRAIN_OCTAVES);
    const bMS = evalBaseHeightNormalised(ctx, ts0, ns - SLOPE_EPS_M, u, TERRAIN_OCTAVES);
    const hPS = noCarve ? bPS : carveInSet(set, absNormS + SLOPE_EPS_M, u, bPS, true, null);
    const hMS = noCarve ? bMS : carveInSet(set, absNormS - SLOPE_EPS_M, u, bMS, true, null);
    dhds = (hPS - hMS) * INV_TWO_SLOPE_EPS;
    if (!Number.isFinite(dhds) || dhds > MAX_STANDABLE_SLOPE || dhds < -MAX_STANDABLE_SLOPE) {
      return null;
    }
    const bPU = evalBaseHeightNormalised(ctx, ts0, ns, u + SLOPE_EPS_M, TERRAIN_OCTAVES);
    const bMU = evalBaseHeightNormalised(ctx, ts0, ns, u - SLOPE_EPS_M, TERRAIN_OCTAVES);
    const hPU = noCarve ? bPU : carveInSet(set, absNormS, u + SLOPE_EPS_M, bPU, true, null);
    const hMU = noCarve ? bMU : carveInSet(set, absNormS, u - SLOPE_EPS_M, bMU, true, null);
    dhdu = (hPU - hMU) * INV_TWO_SLOPE_EPS;
  } else {
    const hPS = evalCarvedPoint(session, ts0, ns + SLOPE_EPS_M, u, null);
    const hMS = evalCarvedPoint(session, ts0, ns - SLOPE_EPS_M, u, null);
    dhds = (hPS - hMS) * INV_TWO_SLOPE_EPS;
    if (!Number.isFinite(dhds) || dhds > MAX_STANDABLE_SLOPE || dhds < -MAX_STANDABLE_SLOPE) {
      return null;
    }
    const hPU = evalCarvedPoint(session, ts0, ns, u + SLOPE_EPS_M, null);
    const hMU = evalCarvedPoint(session, ts0, ns, u - SLOPE_EPS_M, null);
    dhdu = (hPU - hMU) * INV_TWO_SLOPE_EPS;
  }

  const slopeSq = dhds * dhds + dhdu * dhdu;
  if (!Number.isFinite(slopeSq) || slopeSq > MAX_STANDABLE_SLOPE_SQ) return null;

  const slope = Math.sqrt(slopeSq);
  const uAbs = (u < 0 ? -u : u) * ctx.invHalfWidthM;
  const matId = classifyMaterial(ctx, h, slope, uAbs, surfaceM);
  if (matId === ctx.materialIds.water || matId === ctx.materialIds.foundation) return null;

  return { ts0, s: ns, u, h };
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
  if (
    ds * bounds.dirS + du * bounds.dirU + rSlack * bounds.dirNorm <
    bounds.minAlign * minPossibleLen
  ) {
    return false;
  }
  if (bounds.minEarlierDist > rSlack) {
    const thresh = bounds.minEarlierDist - rSlack;
    const threshSq = thresh * thresh;
    for (let i = 0; i < bounds.earlierSpots.length; i++) {
      const stop = bounds.earlierSpots[i] as { readonly s: number; readonly u: number };
      const es = tx - stop.s;
      const eu = tu - stop.u;
      if (es * es + eu * eu < threshSq) return false;
    }
  }
  return true;
}
