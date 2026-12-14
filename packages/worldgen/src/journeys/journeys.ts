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
  type Feature,
  floorMod,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { clamp, dcos, dsin } from '@arcward/detmath';
import { ringKey, sectorSizeM } from '@arcward/ringspec';
import { deriveSeed, hash2, seed32, toUnit } from '@arcward/rng';
import { provinceBlendAt, type RingContext } from '../context/ring-context.ts';
import { ECOLOGY_ROLE_ID, HABITAT_ID } from '../ecology/food-web.ts';
import { createEcologyGrid, type EcologyGrid } from '../ecology/grid.ts';
import { deriveSeasonCycle } from '../ecology/season.ts';
import { generateTreeOfLife } from '../life/tree-of-life/index.ts';
import { nextStop, type Spot, type Stop, snapSpot } from './stop-search.ts';
import { beginJourneyTerrainSession, endJourneyTerrainSession } from './terrain-cache.ts';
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
const RIM_MARGIN_M = 100;
/** Air too thin for animals (the same threshold the sim's fauna uses). */
const VACUUM_DENSITY = 0.08;
const START_TRIES = 8;
/**
 * Wintering grounds are looked for on rings this far from the place asked for, nearest first
 * (the landing ground may be out at sea).
 */
export const JOURNEY_START_SEARCH_M: readonly number[] = [0, 5000, 10_000, 20_000, 40_000];
/** Wintering grounds tried before giving up on a ring. */
const MAX_START_BUILDS = 6;
/** A journey is worth following when the herd stops in at least this many different places. */
const MIN_PLACES = 3;

const gridCache = new WeakMap<RingContext, EcologyGrid>();
const ringKeyCache = new WeakMap<RingSpec, string>();

function cachedRingKey(spec: RingSpec): string {
  let key = ringKeyCache.get(spec);
  if (key === undefined) {
    key = ringKey(spec);
    ringKeyCache.set(spec, key);
  }
  return key;
}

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
  const specKey = cachedRingKey(spec);

  const journeys: Journey[] = [];
  const taken = new Set<number>();
  const usedStarts: Spot[] = [];
  const mids = new Array<number>(n);
  for (let i = 0; i < n; i++) mids[i] = (i * (dwellS + legS) + dwellS / 2) / periodS;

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
        const start = snapSpot(
          session,
          nearS + dcos(angle) * radiusM,
          nearU + dsin(angle) * radiusM,
          800,
        );
        if (!start) continue;
        let tooClose = false;
        for (let uIdx = 0; uIdx < usedStarts.length; uIdx++) {
          const p = usedStarts[uIdx] as Spot;
          const ds = p.s - start.s;
          const du = p.u - start.u;
          if (ds * ds + du * du < 1e6) {
            tooClose = true;
            break;
          }
        }
        if (tooClose) continue;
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

        const kinds = stageKinds(stops, mids);
        const stages: JourneyStage[] = new Array(n);
        for (let i = 0; i < n; i++) {
          const stop = stops[i] as Stop;
          const startS = yearStartS + i * (dwellS + legS);
          const { ts0, s, u, h } = stop.spot.pos;
          const stage: JourneyStage = stop.feature
            ? {
                index: i,
                kind: kinds[i] as JourneyStageKind,
                pos: { ts0, s, u, h },
                startS,
                endS: i === n - 1 ? yearStartS + periodS : startS + dwellS,
                province: provinceName(ctx, stop.spot.pos),
                crossesWater: stop.wet,
                feature: featureRef(ctx, stop.feature),
                featureKind: stop.feature.kind,
                nameSeed: stop.feature.nameSeed,
              }
            : {
                index: i,
                kind: kinds[i] as JourneyStageKind,
                pos: { ts0, s, u, h },
                startS,
                // The last window ends exactly with the year.
                endS: i === n - 1 ? yearStartS + periodS : startS + dwellS,
                province: provinceName(ctx, stop.spot.pos),
                crossesWater: stop.wet,
              };
          stages[i] = stage;
        }
        journeys.push({
          v: 1,
          id: `y${year}-${species.id}`,
          ringKey: specKey,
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
