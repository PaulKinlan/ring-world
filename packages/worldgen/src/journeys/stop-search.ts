// Allocation-free migration stop search, terrain snapping, leg passability checks, and exact
// branch-and-bound pruning for `migrationJourneys` (design 58, #6170).
import {
  deltaPosS,
  type Feature,
  type FeatureKind,
  floorMod,
  type RingPos,
  WATER_KIND_IDS,
} from '@arcward/core';
import { clamp, dcos, dsin, dsqrt } from '@arcward/detmath';
import type { RingContext } from '../context/ring-context.ts';
import type { EcologyGrid } from '../ecology/grid.ts';
import { createEcologyMigrationFlow, sampleMigrationFlowInto } from '../ecology/migration.ts';
import { createSeasonForcing, evalSeasonForcing } from '../ecology/season.ts';
import {
  isFeatureInOneillOptionBWindow,
  isFeatureSpanEntirelyInOptionBWindow,
} from '../features/profiles.ts';
import { featuresNear } from '../features/walking.ts';
import { emptyWaterInfo } from '../water/carve/valley.ts';
import {
  evalGroundAndWaterCached,
  fillNormPosInto,
  type JourneyTerrainSession,
  probeStandablePosCached,
  type SnapPruneBounds,
  snapGeomUpperBound,
} from './terrain-cache.ts';

export interface Spot {
  /** Along the ring, metres, not wrapped: differences are true distances. */
  readonly s: number;
  readonly u: number;
  readonly pos: RingPos;
}

export interface Stop {
  readonly spot: Spot;
  readonly feature?: Feature;
  /** The way here crosses water of any kind. */
  readonly wet: boolean;
  /** The way here fords a river or stream. */
  readonly river: boolean;
}

interface CandidateSlot {
  spot: Spot | null;
  feature: Feature | undefined;
  score: number;
  seq: number;
}

interface SnapTargetSlot {
  seq: number;
  s: number;
  u: number;
  maxRadiusM: number;
  upperScore: number;
  feature: Feature | undefined;
}

const MIN_ALIGN = 0.2;
const LEG_SAMPLES = 10;
const LEG_FRACS: readonly number[] = Array.from(
  { length: LEG_SAMPLES },
  (_, idx) => (idx + 1) / (LEG_SAMPLES + 1),
);
const MAX_BLOCKED_SAMPLES = 5;
const RIM_MARGIN_M = 100;
const FAN_ANGLES_RAD = [0, 0.44, -0.44, 0.87, -0.87, 1.3, -1.3];
const FAN_COS_SIN: readonly (readonly [number, number])[] = FAN_ANGLES_RAD.map((a) => [
  dcos(a),
  dsin(a),
]);
const FAN_LENGTHS = [1, 0.6];
const SNAP_RADII_M = [20, 60, 150, 350, 800];
const FEATURE_SEARCH_MAX_M = 1500;
const MAX_LEG_CHECKS = 12;
const LEG_SHARES = [1, 0.5, 0.25];
const MIN_HOP_M = 400;

const LEG_FAIL = -1;
const LEG_WET_BIT = 1;
const LEG_RIVER_BIT = 2;

const KIND_WEIGHT: Readonly<Record<FeatureKind, number>> = {
  shore: 1,
  waterfall: 1,
  ridge: 0.9,
  vista: 0.9,
  peak: 0.8,
  basin: 0.8,
  canyon: 0.7,
};

const DIR8: readonly (readonly [number, number])[] = [
  [1, 0],
  [Math.SQRT1_2, Math.SQRT1_2],
  [0, 1],
  [-Math.SQRT1_2, Math.SQRT1_2],
  [-1, 0],
  [-Math.SQRT1_2, -Math.SQRT1_2],
  [0, -1],
  [Math.SQRT1_2, -Math.SQRT1_2],
];

const flow = createEcologyMigrationFlow();
const forcing = createSeasonForcing();
const water = emptyWaterInfo();
const featureQueryPos = { ts0: 0, s: 0, u: 0, h: 0 };

const earlierSpotsPool: { s: number; u: number }[] = [];
const sharedEarlierView: { s: number; u: number }[] = [];
const sharedBounds: {
  fromS: number;
  fromU: number;
  dirS: number;
  dirU: number;
  dirNorm: number;
  minLen: number;
  maxLen: number;
  maxSafeU: number;
  minEarlierDist: number;
  minAlign: number;
  earlierSpots: { s: number; u: number }[];
} = {
  fromS: 0,
  fromU: 0,
  dirS: 0,
  dirU: 0,
  dirNorm: 0,
  minLen: 0,
  maxLen: 0,
  maxSafeU: 0,
  minEarlierDist: 0,
  minAlign: MIN_ALIGN,
  earlierSpots: sharedEarlierView,
};

const targetPool: SnapTargetSlot[] = [];
const sortedTargets: SnapTargetSlot[] = [];
const candidatePool: CandidateSlot[] = [];
const orderedCandidates: CandidateSlot[] = [];

function allocTarget(i: number): SnapTargetSlot {
  let slot = targetPool[i];
  if (!slot) {
    slot = { seq: 0, s: 0, u: 0, maxRadiusM: 0, upperScore: 0, feature: undefined };
    targetPool[i] = slot;
  }
  return slot;
}

function allocCandidate(i: number): CandidateSlot {
  let slot = candidatePool[i];
  if (!slot) {
    slot = { spot: null, feature: undefined, score: 0, seq: 0 };
    candidatePool[i] = slot;
  }
  return slot;
}

export function probeSpot(session: JourneyTerrainSession, s: number, u: number): Spot | null {
  if (Math.abs(u) > session.ctx.halfWidthM - RIM_MARGIN_M) return null;
  const pos = probeStandablePosCached(session, floorMod(s, session.C), u);
  return pos ? { s, u, pos } : null;
}

/** The nearest standable ground to `(s, u)`: there, or on rings of eight spots around it. */
export function snapSpot(
  session: JourneyTerrainSession,
  s: number,
  u: number,
  maxRadiusM: number,
): Spot | null {
  if ((u < 0 ? -u : u) - maxRadiusM - 1e-3 > session.ctx.halfWidthM - RIM_MARGIN_M) return null;
  if (
    session.optionBBandPairs > 0 &&
    isFeatureSpanEntirelyInOptionBWindow(
      s - maxRadiusM,
      s + maxRadiusM,
      session.C,
      session.optionBBandPairs,
    )
  ) {
    return null;
  }
  const direct = probeSpot(session, s, u);
  if (direct) return direct;
  for (let i = 0; i < SNAP_RADII_M.length; i++) {
    const r = SNAP_RADII_M[i] as number;
    if (r > maxRadiusM) break;
    for (let d = 0; d < DIR8.length; d++) {
      const dir = DIR8[d] as readonly [number, number];
      const hit = probeSpot(session, s + dir[0] * r, u + dir[1] * r);
      if (hit) return hit;
    }
  }
  return null;
}

/** The land flow at a place and ring time. False when nothing migrates there then. */
function flowAt(ctx: RingContext, grid: EcologyGrid, s: number, u: number, timeS: number): boolean {
  evalSeasonForcing(grid.season, timeS, 1, forcing);
  sampleMigrationFlowInto(grid, floorMod(s, ctx.spec.circumferenceM), u, flow, {
    seasonForcing: forcing,
    habitat: 'land',
    ring: ctx.spec,
  });
  return flow.dominantSlot >= 0 && flow.intensity > 0.01;
}

/**
 * Whether the herd can walk straight from `a` to `b`, and whether it gets its feet wet.
 * Returns `LEG_FAIL` when impassable, or bitmask `LEG_WET_BIT | LEG_RIVER_BIT`.
 */
function legCheck(session: JourneyTerrainSession, a: Spot, b: Spot): number {
  let blocked = 0;
  let flags = 0;
  const ds = b.s - a.s;
  const du = b.u - a.u;
  const checkOptB = session.hasOptionBWindows;
  const spec = session.ctx.spec;
  const seaId = WATER_KIND_IDS.sea;
  const lakeId = WATER_KIND_IDS.lake;
  const riverId = WATER_KIND_IDS.river;
  const streamId = WATER_KIND_IDS.stream;
  for (let k = 0; k < LEG_SAMPLES; k++) {
    const f = LEG_FRACS[k] as number;
    const s = a.s + ds * f;
    const u = a.u + du * f;
    if (checkOptB && isFeatureInOneillOptionBWindow(spec, s)) return LEG_FAIL;
    const ground = evalGroundAndWaterCached(session, s, u, water);
    if (!Number.isFinite(ground)) return LEG_FAIL;
    const kind = water.kind;
    if (kind === seaId || kind === lakeId) {
      if (water.surfaceM > ground + 0.5) {
        flags |= LEG_WET_BIT;
        if (++blocked > MAX_BLOCKED_SAMPLES) return LEG_FAIL;
      }
    } else if (kind === riverId || kind === streamId) {
      if (water.surfaceM > ground + 0.01) {
        flags |= LEG_WET_BIT | LEG_RIVER_BIT;
      }
    }
  }
  return flags;
}

function stopResult(spot: Spot, feature: Feature | undefined, legFlags: number): Stop {
  const wet = (legFlags & LEG_WET_BIT) !== 0;
  const river = (legFlags & LEG_RIVER_BIT) !== 0;
  return feature ? { spot, feature, wet, river } : { spot, wet, river };
}

function releaseSearchRefs(candCount: number, targetCount: number): void {
  for (let i = 0; i < candCount; i++) {
    const c = orderedCandidates[i];
    if (c) {
      c.spot = null;
      c.feature = undefined;
    }
  }
  orderedCandidates.length = 0;
  for (let i = 0; i < targetCount; i++) {
    const t = targetPool[i];
    if (t) t.feature = undefined;
  }
  sortedTargets.length = 0;
}

function stopAlong(
  session: JourneyTerrainSession,
  from: Spot,
  earlier: readonly Stop[],
  legM: number,
  dirS: number,
  dirU: number,
): Stop | null {
  const ctx = session.ctx;
  const C = session.C;
  const maxSafeU = ctx.halfWidthM - RIM_MARGIN_M;
  const minLen = legM * 0.35;
  const maxLen = legM * 1.35;
  const minEarlierDist = legM * 0.3;
  const minEarlierSq = legM * legM * 0.09;

  sharedEarlierView.length = earlier.length;
  for (let i = 0; i < earlier.length; i++) {
    const spot = (earlier[i] as Stop).spot;
    let slot = earlierSpotsPool[i];
    if (!slot) {
      slot = { s: 0, u: 0 };
      earlierSpotsPool[i] = slot;
    }
    slot.s = spot.s;
    slot.u = spot.u;
    sharedEarlierView[i] = slot;
  }
  sharedBounds.fromS = from.s;
  sharedBounds.fromU = from.u;
  sharedBounds.dirS = dirS;
  sharedBounds.dirU = dirU;
  sharedBounds.dirNorm = dsqrt(dirS * dirS + dirU * dirU);
  sharedBounds.minLen = minLen;
  sharedBounds.maxLen = maxLen;
  sharedBounds.maxSafeU = maxSafeU;
  sharedBounds.minEarlierDist = minEarlierDist;
  const bounds: SnapPruneBounds = sharedBounds;

  const endS = from.s + dirS * legM;
  const endU = clamp(from.u + dirU * legM, -maxSafeU, maxSafeU);
  let features: Feature[] = [];
  try {
    fillNormPosInto(session, endS, endU, 0, featureQueryPos);
    features = featuresNear(ctx, featureQueryPos, clamp(legM * 0.3, 400, FEATURE_SEARCH_MAX_M));
  } catch {
    features = [];
  }

  let targetCount = 0;
  let seqCounter = 0;
  for (let i = 0; i < features.length; i++) {
    const feature = features[i] as Feature;
    const fs = from.s + deltaPosS(from.pos, feature.pos, C);
    const fu = feature.pos.u;
    const geomBound = snapGeomUpperBound(fs, fu, 150, legM, bounds, dsqrt);
    if (geomBound < 0) continue;
    const interest = 0.5 + 0.5 * feature.score * KIND_WEIGHT[feature.kind];
    const t = allocTarget(targetCount++);
    t.seq = seqCounter++;
    t.s = fs;
    t.u = fu;
    t.maxRadiusM = 150;
    t.upperScore = interest + geomBound;
    t.feature = feature;
  }

  const snapM = clamp(legM * 0.15, 150, 800);
  for (let l = 0; l < FAN_LENGTHS.length; l++) {
    const lengthShare = FAN_LENGTHS[l] as number;
    for (let a = 0; a < FAN_COS_SIN.length; a++) {
      const pair = FAN_COS_SIN[a] as readonly [number, number];
      const ca = pair[0];
      const sa = pair[1];
      const s = from.s + (dirS * ca - dirU * sa) * legM * lengthShare;
      const u = from.u + (dirS * sa + dirU * ca) * legM * lengthShare;
      const geomBound = snapGeomUpperBound(s, u, snapM, legM, bounds, dsqrt);
      if (geomBound < 0) continue;
      const t = allocTarget(targetCount++);
      t.seq = seqCounter++;
      t.s = s;
      t.u = u;
      t.maxRadiusM = snapM;
      t.upperScore = geomBound;
      t.feature = undefined;
    }
  }

  sortedTargets.length = targetCount;
  for (let i = 0; i < targetCount; i++) sortedTargets[i] = targetPool[i] as SnapTargetSlot;
  sortedTargets.sort((a, b) => b.upperScore - a.upperScore || a.seq - b.seq);

  let candCount = 0;
  orderedCandidates.length = 0;
  const invLegM = 1 / legM;
  const consider = (spot: Spot, seq: number, feature: Feature | undefined): void => {
    const ds = spot.s - from.s;
    const du = spot.u - from.u;
    const len = dsqrt(ds * ds + du * du);
    if (len < minLen || len > maxLen) return;
    const align = (ds * dirS + du * dirU) / len;
    if (align < MIN_ALIGN) return;
    for (let i = 0; i < earlier.length; i++) {
      const stop = earlier[i] as Stop;
      const es = spot.s - stop.spot.s;
      const eu = spot.u - stop.spot.u;
      if (es * es + eu * eu < minEarlierSq) return;
    }
    const interest = feature ? 0.5 + 0.5 * feature.score * KIND_WEIGHT[feature.kind] : 0;
    const lenDiff = len - legM;
    const score = interest + 0.6 * align + 0.3 * (1 - (lenDiff < 0 ? -lenDiff : lenDiff) * invLegM);
    const entry = allocCandidate(candCount);
    entry.spot = spot;
    entry.feature = feature;
    entry.score = score;
    entry.seq = seq;
    let pos = candCount;
    while (pos > 0) {
      const prev = orderedCandidates[pos - 1] as CandidateSlot;
      if (prev.score > score || (prev.score === score && prev.seq < seq)) break;
      orderedCandidates[pos] = prev;
      pos--;
    }
    orderedCandidates[pos] = entry;
    candCount++;
  };

  let checkedCount = 0;
  for (let t = 0; t < targetCount; t++) {
    const target = sortedTargets[t] as SnapTargetSlot;
    while (checkedCount < candCount) {
      if (checkedCount >= MAX_LEG_CHECKS) {
        releaseSearchRefs(candCount, targetCount);
        return null;
      }
      const cand = orderedCandidates[checkedCount] as CandidateSlot;
      if (!(target.upperScore < cand.score)) break;
      const candSpot = cand.spot as Spot;
      const legFlags = legCheck(session, from, candSpot);
      checkedCount++;
      if (legFlags !== LEG_FAIL) {
        const res = stopResult(candSpot, cand.feature, legFlags);
        releaseSearchRefs(candCount, targetCount);
        return res;
      }
    }
    if (checkedCount >= MAX_LEG_CHECKS) {
      releaseSearchRefs(candCount, targetCount);
      return null;
    }
    const spot = snapSpot(session, target.s, target.u, target.maxRadiusM);
    if (spot) consider(spot, target.seq, target.feature);
  }

  while (checkedCount < candCount && checkedCount < MAX_LEG_CHECKS) {
    const cand = orderedCandidates[checkedCount] as CandidateSlot;
    const candSpot = cand.spot as Spot;
    const legFlags = legCheck(session, from, candSpot);
    checkedCount++;
    if (legFlags !== LEG_FAIL) {
      const res = stopResult(candSpot, cand.feature, legFlags);
      releaseSearchRefs(candCount, targetCount);
      return res;
    }
  }
  releaseSearchRefs(candCount, targetCount);
  return null;
}

/**
 * Where the herd goes next from `from`, during the leg whose middle is `midS`: the most
 * interesting reachable place about `legM` down the flow, or failing that half or a quarter as
 * far (an island may not be `legM` long). Null when nothing migrates here then or nowhere down
 * the flow can be walked to; the herd stays where it is.
 */
export function nextStop(
  session: JourneyTerrainSession,
  grid: EcologyGrid,
  from: Spot,
  earlier: readonly Stop[],
  legM: number,
  midS: number,
): Stop | null {
  if (!flowAt(session.ctx, grid, from.s, from.u, midS)) return null;
  const dirS = flow.dirS;
  const dirU = flow.dirU;
  for (const share of LEG_SHARES) {
    const stop = stopAlong(session, from, earlier, legM * share, dirS, dirU);
    if (stop) return stop;
    if (legM * share <= MIN_HOP_M) break;
  }
  return null;
}
