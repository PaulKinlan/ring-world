// The migration journey generator (idea G8, design 58): for a ring and a year, the journeys
// worth following. Each is one lineage's herd walking from its wintering ground through named
// stages, following the ring's seasonal migration flow. Deterministic: the same ring and year
// give the same journeys on every machine.
//
// The flow comes from the ecology functions (`sampleMigrationFlowInto` on an ecology grid with
// the season of the time asked about). The grid used here is the ring's grid as generated, not
// the one the sim steps, so a journey does not depend on what has happened in a play session.
import {
  absS,
  deltaPosS,
  type Feature,
  type FeatureKind,
  floorMod,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
  WATER_KIND_IDS,
} from '@arcward/core';
import { clamp, dcos, dsin, dsqrt } from '@arcward/detmath';
import { ringKey, sectorSizeM } from '@arcward/ringspec';
import { deriveSeed, hash2, seed32, toUnit } from '@arcward/rng';
import { provinceBlendAt, type RingContext } from '../context/ring-context.ts';
import { ECOLOGY_ROLE_ID, HABITAT_ID } from '../ecology/food-web.ts';
import { createEcologyGrid, type EcologyGrid } from '../ecology/grid.ts';
import { createEcologyMigrationFlow, sampleMigrationFlowInto } from '../ecology/migration.ts';
import { createSeasonForcing, deriveSeasonCycle, evalSeasonForcing } from '../ecology/season.ts';
import { isFeatureInOneillOptionBWindow } from '../features/profiles.ts';
import { featuresNear } from '../features/walking.ts';
import { generateTreeOfLife } from '../life/tree-of-life/index.ts';
import { emptyWaterInfo } from '../water/carve/valley.ts';
import {
  beginJourneyTerrainSession,
  canSnapReachConsider,
  endJourneyTerrainSession,
  evalGroundAndWaterCached,
  fillNormPosInto,
  type JourneyTerrainSession,
  probeStandablePosCached,
  type SnapPruneBounds,
} from './terrain-cache.ts';
import {
  JOURNEY_WITH_HERD_M,
  type Journey,
  type JourneyStage,
  type JourneyStageKind,
  type MigrationJourneysOptions,
} from './types.ts';

const Q16_ONE = 65_536;
const HOUR_S = 3600;
/** Cells in the ecology grid journeys are planned on. Small: planning needs direction, not detail. */
export const JOURNEY_GRID_MAX_CELLS = 4096;
/** How fast the herd walks between stages, m/s. A player on foot keeps up. */
export const HERD_WALK_SPEED_MS = 1.2;
/** Share of the year the herd spends gathered at its stages; the rest it walks. */
const DWELL_SHARE = 0.4;
const MIN_LEG_M = 1500;
const MAX_LEG_M = 40_000;
/** A leg is never longer than this share of the ring's smaller dimension (small cylinders). */
const MAX_LEG_RING_SHARE = 0.2;
/** A leg must go at least this much with the flow (cosine of the angle between them). */
const MIN_ALIGN = 0.2;
const LEG_SAMPLES = 10;
/** A leg may cross open water (sea or lake) at up to this many of its samples: herds swim. */
const MAX_BLOCKED_SAMPLES = 5;
const RIM_MARGIN_M = 100;
/** Air too thin for animals (the same threshold the sim's fauna uses). */
const VACUUM_DENSITY = 0.08;
const FAN_ANGLES_RAD = [0, 0.44, -0.44, 0.87, -0.87, 1.3, -1.3];
const FAN_COS_SIN: readonly (readonly [number, number])[] = FAN_ANGLES_RAD.map((a) => [
  dcos(a),
  dsin(a),
]);
const FAN_LENGTHS = [1, 0.6];
const SNAP_RADII_M = [20, 60, 150, 350, 800];
const START_TRIES = 8;
/** Notable features are looked for this far around where the flow leads (cost grows with area). */
const FEATURE_SEARCH_MAX_M = 1500;
const MAX_LEG_CHECKS = 12;
/** A leg that cannot be walked at full length is tried at these shares of it. */
const LEG_SHARES = [1, 0.5, 0.25];
const MIN_HOP_M = 400;
/**
 * Wintering grounds are looked for on rings this far from the place asked for, nearest first
 * (the landing ground may be out at sea).
 */
export const JOURNEY_START_SEARCH_M: readonly number[] = [0, 5000, 10_000, 20_000, 40_000];
/** Wintering grounds tried before giving up on a ring. */
const MAX_START_BUILDS = 6;
/** A journey is worth following when the herd stops in at least this many different places. */
const MIN_PLACES = 3;
/** What makes a stop worth seeing, by kind of place. */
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
const gridCache = new WeakMap<RingContext, EcologyGrid>();

function assertCtx(ctx: RingContext, who: string): void {
  if (!ctx || typeof ctx !== 'object' || !ctx.spec || !(ctx.spec.circumferenceM > 0)) {
    throw new RangeError(`${who}: invalid RingContext`);
  }
}

/**
 * The ecology grid journeys are planned on: the ring's grid as generated (warmed up, never
 * stepped), at `JOURNEY_GRID_MAX_CELLS`. One per ring context. Do not step or change it.
 */
export function journeyEcologyGrid(ctx: RingContext): EcologyGrid {
  assertCtx(ctx, 'journeyEcologyGrid');
  let grid = gridCache.get(ctx);
  if (!grid) {
    grid = createEcologyGrid(ctx, generateTreeOfLife(ctx.spec), {
      maxCells: JOURNEY_GRID_MAX_CELLS,
    });
    gridCache.set(ctx, grid);
  }
  return grid;
}

/** When a ring's year `year` starts (the moment spring starts), ring time in seconds. */
export function journeyYearStartS(spec: RingSpec, year: number): number {
  const cycle = deriveSeasonCycle(spec);
  return (year - (cycle.phaseOffsetQ16 & 0xffff) / Q16_ONE) * cycle.periodGameS;
}

/** The ring's year that holds ring time `timeS`. */
export function journeyYearAt(spec: RingSpec, timeS: number): number {
  const cycle = deriveSeasonCycle(spec);
  const t = Number.isFinite(timeS) ? timeS : 0;
  return Math.floor(t / cycle.periodGameS + (cycle.phaseOffsetQ16 & 0xffff) / Q16_ONE);
}

/** Stages in a year, set from how long the year is in real time (design 58, "Limits"). */
function stageCountFor(periodS: number): number {
  if (periodS <= 12 * HOUR_S) return 4;
  if (periodS <= 36 * HOUR_S) return 5;
  return 6;
}

function isSterile(spec: RingSpec): boolean {
  if (spec.condition === 'wrecked') return true;
  const density = spec.atmosphere?.density;
  return typeof density === 'number' && Number.isFinite(density) && density < VACUUM_DENSITY;
}

interface Spot {
  /** Along the ring, metres, not wrapped: differences are true distances. */
  readonly s: number;
  readonly u: number;
  readonly pos: RingPos;
}

const LEG_FAIL = -1;
const LEG_WET_BIT = 1;
const LEG_RIVER_BIT = 2;

function probe(session: JourneyTerrainSession, s: number, u: number): Spot | null {
  if (Math.abs(u) > session.ctx.halfWidthM - RIM_MARGIN_M) return null;
  const pos = probeStandablePosCached(session, floorMod(s, session.C), u);
  return pos ? { s, u, pos } : null;
}

/** The nearest standable ground to `(s, u)`: there, or on rings of eight spots around it. */
function snap(
  session: JourneyTerrainSession,
  s: number,
  u: number,
  maxRadiusM: number,
): Spot | null {
  if ((u < 0 ? -u : u) - maxRadiusM - 1e-3 > session.ctx.halfWidthM - RIM_MARGIN_M) return null;
  const direct = probe(session, s, u);
  if (direct) return direct;
  for (let i = 0; i < SNAP_RADII_M.length; i++) {
    const r = SNAP_RADII_M[i] as number;
    if (r > maxRadiusM) break;
    for (let d = 0; d < DIR8.length; d++) {
      const dir = DIR8[d] as readonly [number, number];
      const hit = probe(session, s + dir[0] * r, u + dir[1] * r);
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
  for (let k = 1; k <= LEG_SAMPLES; k++) {
    const f = k / (LEG_SAMPLES + 1);
    const s = a.s + ds * f;
    const u = a.u + du * f;
    if (checkOptB && isFeatureInOneillOptionBWindow(spec, s)) return LEG_FAIL;
    const ground = evalGroundAndWaterCached(session, s, u, water);
    if (!Number.isFinite(ground)) return LEG_FAIL;
    if (water.kind === WATER_KIND_IDS.sea || water.kind === WATER_KIND_IDS.lake) {
      if (water.surfaceM > ground + 0.5) {
        flags |= LEG_WET_BIT;
        if (++blocked > MAX_BLOCKED_SAMPLES) return LEG_FAIL;
      }
    } else if (water.kind === WATER_KIND_IDS.river || water.kind === WATER_KIND_IDS.stream) {
      if (water.surfaceM > ground + 0.01) {
        flags |= LEG_WET_BIT | LEG_RIVER_BIT;
      }
    }
  }
  return flags;
}

interface Candidate {
  readonly spot: Spot;
  readonly feature?: Feature;
  readonly score: number;
}

/** Sector indices of a feature, as `FeatureRef` wants them (the sector the feature lies in). */
function featureRef(ctx: RingContext, feature: Feature): { i: number; j: number; id: number } {
  const S = sectorSizeM(ctx.spec);
  const countS = Math.max(1, Math.ceil(ctx.spec.circumferenceM / S));
  const i = clamp(Math.floor(absS(feature.pos) / S), 0, countS - 1);
  // `+ 0`: never -0, which JSON would turn into 0.
  return { i, j: Math.round(feature.pos.u / S) + 0, id: feature.id };
}

function provinceName(ctx: RingContext, pos: RingPos): string {
  try {
    const blend = provinceBlendAt(ctx, pos.ts0, pos.s, pos.u);
    const name = ctx.provinceStyles[blend.dominantIndex]?.data.name;
    if (typeof name === 'string' && name.length > 0) return name;
  } catch {
    // Fall through to the plain word.
  }
  return 'open country';
}

interface Stop {
  readonly spot: Spot;
  readonly feature?: Feature;
  /** The way here crosses water of any kind. */
  readonly wet: boolean;
  /** The way here fords a river or stream. */
  readonly river: boolean;
}

/**
 * Where the herd goes next from `from`, during the leg whose middle is `midS`: the most
 * interesting reachable place about `legM` down the flow, or failing that half or a quarter as
 * far (an island may not be `legM` long). Null when nothing migrates here then or nowhere down
 * the flow can be walked to; the herd stays where it is.
 */
function nextStop(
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
  const bounds: SnapPruneBounds = {
    fromS: from.s,
    fromU: from.u,
    dirS,
    dirU,
    dirNorm: dsqrt(dirS * dirS + dirU * dirU),
    minLen,
    maxLen,
    maxSafeU,
    minEarlierDist,
    minAlign: MIN_ALIGN,
    earlierSpots: earlier.map((stop) => stop.spot),
  };
  const candidates: Candidate[] = [];
  const consider = (spot: Spot, feature?: Feature): void => {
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
    const score = interest + 0.6 * align + 0.3 * (1 - Math.abs(len - legM) / legM);
    candidates.push(feature ? { spot, feature, score } : { spot, score });
  };

  const endS = from.s + dirS * legM;
  const endU = clamp(from.u + dirU * legM, -maxSafeU, maxSafeU);
  let features: Feature[] = [];
  try {
    fillNormPosInto(session, endS, endU, 0, featureQueryPos);
    features = featuresNear(ctx, featureQueryPos, clamp(legM * 0.3, 400, FEATURE_SEARCH_MAX_M));
  } catch {
    features = [];
  }
  for (let i = 0; i < features.length; i++) {
    const feature = features[i] as Feature;
    // The feature's place along the ring, unwrapped onto the herd's side of the seam.
    const fs = from.s + deltaPosS(from.pos, feature.pos, C);
    if (!canSnapReachConsider(fs, feature.pos.u, 150, bounds, dsqrt)) continue;
    const spot = snap(session, fs, feature.pos.u, 150);
    if (spot) consider(spot, feature);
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
      if (!canSnapReachConsider(s, u, snapM, bounds, dsqrt)) continue;
      const spot = snap(session, s, u, snapM);
      if (spot) consider(spot);
    }
  }
  // Best first; ties keep the order found, which is fixed.
  candidates.sort((a, b) => b.score - a.score);
  for (let k = 0; k < candidates.length && k < MAX_LEG_CHECKS; k++) {
    const cand = candidates[k] as Candidate;
    const legFlags = legCheck(session, from, cand.spot);
    if (legFlags === LEG_FAIL) continue;
    const wet = (legFlags & LEG_WET_BIT) !== 0;
    const river = (legFlags & LEG_RIVER_BIT) !== 0;
    return cand.feature
      ? { spot: cand.spot, feature: cand.feature, wet, river }
      : { spot: cand.spot, wet, river };
  }
  return null;
}

/** The species that travels from a place: the land grazer or browser the grid holds most of. */
function travellerAt(grid: EcologyGrid, s: number, u: number, taken: ReadonlySet<number>): number {
  const { cols, rows, speciesCount, circumferenceM, widthM } = grid.layout;
  const col = floorMod(Math.floor((floorMod(s, circumferenceM) / circumferenceM) * cols), cols);
  const row = clamp(Math.floor(((u + widthM / 2) / widthM) * rows), 0, rows - 1);
  const base = (col * rows + row) * speciesCount;
  const web = grid.foodWeb;
  const pick = (herbivoresOnly: boolean): number => {
    let best = -1;
    let bestWeight = 0;
    for (let slot = 0; slot < speciesCount; slot++) {
      if (taken.has(slot) || web.habitatIds[slot] !== HABITAT_ID.land) continue;
      const role = web.roleIds[slot];
      const herbivore = role === ECOLOGY_ROLE_ID.grazer || role === ECOLOGY_ROLE_ID.browser;
      if (herbivoresOnly ? !herbivore : role === ECOLOGY_ROLE_ID.producer) continue;
      const mobility = web.migrationRateQ16[slot] ?? 0;
      if (mobility <= 0) continue;
      // A little weight even where the grid holds none here: the lineage still passes through.
      const weight = mobility * (1 + (grid.current[base + slot] ?? 0));
      if (weight > bestWeight) {
        bestWeight = weight;
        best = slot;
      }
    }
    return best;
  };
  const herbivore = pick(true);
  return herbivore >= 0 ? herbivore : pick(false);
}

function stageKinds(stops: readonly Stop[], mids: readonly number[]): JourneyStageKind[] {
  const n = stops.length;
  // The summer grounds are the stop nearest the height of summer (0.4 of the way through the year).
  let summer = 1;
  for (let i = 1; i < n - 1; i++) {
    if (Math.abs((mids[i] as number) - 0.4) < Math.abs((mids[summer] as number) - 0.4)) summer = i;
  }
  return stops.map((stop, i) => {
    if (i === 0) return 'wintering';
    if (i === n - 1) return 'winter-refuge';
    if (i === summer) return 'summer-grounds';
    const kind = stop.feature?.kind;
    if (stop.river || kind === 'shore' || kind === 'waterfall') return 'crossing';
    const h = stop.spot.pos.h;
    const before = (stops[i - 1] as Stop).spot.pos.h;
    const after = (stops[i + 1] as Stop).spot.pos.h;
    if (kind === 'peak' || kind === 'ridge' || kind === 'vista') return 'pass';
    if (h > before + 20 && h > after + 20) return 'pass';
    return 'gathering';
  });
}

/**
 * The journeys worth following on a ring in year `year` (a whole number; `journeyYearAt` gives
 * the year of a ring time). One or two, each of another lineage, each starting near
 * `opts.near`. Empty on a ring nothing lives on. Pure and deterministic.
 *
 * A journey fills its year: the herd is at the first stage when spring starts and at the last
 * when winter ends. The next year's journey starts again from the wintering ground.
 */
export function migrationJourneys(
  ctx: RingContext,
  year: number,
  opts: MigrationJourneysOptions = {},
): Journey[] {
  assertCtx(ctx, 'migrationJourneys');
  if (!Number.isSafeInteger(year)) {
    throw new RangeError(`migrationJourneys: year (${year}) must be a whole number`);
  }
  const spec = ctx.spec;
  if (isSterile(spec)) return [];
  const grid = journeyEcologyGrid(ctx);
  if (grid.layout.speciesCount <= 0) return [];

  const periodS = grid.season.periodGameS;
  const yearStartS = journeyYearStartS(spec, year);
  const n = stageCountFor(periodS);
  const dwellS = (periodS * DWELL_SHARE) / n;
  const legS = (periodS * (1 - DWELL_SHARE)) / (n - 1);
  const legM = clamp(
    HERD_WALK_SPEED_MS * legS,
    MIN_LEG_M,
    Math.min(MAX_LEG_M, Math.min(spec.circumferenceM, spec.widthM) * MAX_LEG_RING_SHARE),
  );

  const near = opts.near;
  const nearS =
    near && Number.isFinite(near.ts0) && Number.isFinite(near.s)
      ? floorMod(near.ts0 * TILE_BASE_M + near.s, spec.circumferenceM)
      : 0;
  const nearU =
    near && Number.isFinite(near.u)
      ? clamp(near.u, -ctx.halfWidthM + RIM_MARGIN_M, ctx.halfWidthM - RIM_MARGIN_M)
      : 0;
  const maxJourneys = clamp(Math.floor(opts.maxJourneys ?? 2), 1, 2);
  // The wintering grounds do not move from year to year: the seed leaves the year out.
  const seed = seed32(deriveSeed(spec.seed, 'migration-journey'));
  const baseAngle = toUnit(hash2(seed, 0, 0x6a)) * 2 * Math.PI;
  const startRadiusM = Math.min(legM * 0.5, 2500);

  const journeys: Journey[] = [];
  const taken = new Set<number>();
  const usedStarts: Spot[] = [];
  const session = beginJourneyTerrainSession(ctx);
  try {
    let builds = 0;
    search: for (const ringM of JOURNEY_START_SEARCH_M) {
      const radiusM = ringM === 0 ? startRadiusM : ringM;
      for (let turn = 0; turn < START_TRIES; turn++) {
        if (journeys.length >= maxJourneys || builds >= MAX_START_BUILDS) break search;
        // The second journey is looked for on the other side of the landing ground first.
        const angle =
          baseAngle + journeys.length * Math.PI + (turn * 2 * Math.PI) / START_TRIES + ringM;
        const start = snap(
          session,
          nearS + dcos(angle) * radiusM,
          nearU + dsin(angle) * radiusM,
          800,
        );
        if (!start) continue;
        if (
          usedStarts.some((p) => {
            const ds = p.s - start.s;
            const du = p.u - start.u;
            return ds * ds + du * du < 1e6;
          })
        ) {
          continue;
        }
        usedStarts.push(start);
        const slot = travellerAt(grid, start.s, start.u, taken);
        const species = grid.foodWeb.species[slot];
        if (slot < 0 || !species) break search;
        builds++;

        const stops: Stop[] = [{ spot: start, wet: false, river: false }];
        let places = 1;
        for (let i = 1; i < n; i++) {
          const from = (stops[i - 1] as Stop).spot;
          const legStartS = yearStartS + (i - 1) * (dwellS + legS) + dwellS;
          const next = nextStop(session, grid, from, stops, legM, legStartS + legS / 2);
          if (next) places++;
          // Nowhere to go this leg: the herd stays, and the stage is here again.
          stops.push(next ?? { spot: from, wet: false, river: false });
        }
        if (places < MIN_PLACES) continue;
        taken.add(slot);

        const mids = stops.map((_, i) => (i * (dwellS + legS) + dwellS / 2) / periodS);
        const kinds = stageKinds(stops, mids);
        const stages: JourneyStage[] = stops.map((stop, i) => {
          const startS = yearStartS + i * (dwellS + legS);
          const { ts0, s, u, h } = stop.spot.pos;
          return {
            index: i,
            kind: kinds[i] as JourneyStageKind,
            pos: { ts0, s, u, h },
            startS,
            // The last window ends exactly with the year.
            endS: i === n - 1 ? yearStartS + periodS : startS + dwellS,
            province: provinceName(ctx, stop.spot.pos),
            crossesWater: stop.wet,
            ...(stop.feature
              ? {
                  feature: featureRef(ctx, stop.feature),
                  featureKind: stop.feature.kind,
                  nameSeed: stop.feature.nameSeed,
                }
              : {}),
          };
        });
        journeys.push({
          v: 1,
          id: `y${year}-${species.id}`,
          ringKey: ringKey(spec),
          year,
          speciesId: species.id,
          lineageIndex: species.lineageIndex,
          startS: yearStartS,
          endS: yearStartS + periodS,
          periodS,
          circumferenceM: spec.circumferenceM,
          withinM: JOURNEY_WITH_HERD_M,
          stages,
        });
      }
    }
  } finally {
    endJourneyTerrainSession(session);
  }
  return journeys;
}
