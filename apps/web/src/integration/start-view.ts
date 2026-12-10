// Start-view search and sector-link feature landing (tasks m1-integration #284 and
// app-sector-link-landing #472).
//
// Behind `?flags=app-sector-link-landing`, a link naming a sector without coordinates
// (`/r/<ring>/<sector>`) lands 50 to 300 m from that sector's best notable feature on
// open, standable ground facing it (trying up to 5 ranked features before falling back
// to the sector centre). A bare ring link (`/r/<ring>`) runs the existing open-start
// search to pick a sector, then applies the same feature landing for that sector.
//
// Consumes `contract-explore` (#456) types from `@arcward/core` and `sectorFeatures` /
// `genSectorFeatures` from `worldgen-notable-features` (#458, `@arcward/worldgen`).
import {
  type Feature,
  floorMod,
  fromAbsS,
  type GenBroadcast,
  type GenJob,
  type GenResult,
  type Ground,
  type MainToGen,
  PROTOCOL_VERSION,
  type RingSpec,
  type SectorFeatures,
  type Water,
  type WorldAddress,
} from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import { resolvePlacement } from '@arcward/sim';
import { JobPool } from '@arcward/transport';
import {
  baseHeightAt,
  createWater,
  groundFor,
  type RingContext,
  ringContext,
  sectorFeatures,
} from '@arcward/worldgen';
import { type Place, sectorOf } from '../world.ts';
import { seedWorkerDetmath } from './detmath-seed.ts';
import { findStartPlace } from './start-view-client.ts';
import {
  applyStartView,
  createAbortError,
  type HeightSample,
  type StartView,
  safeWrappedAbsS,
  yieldToPage,
} from './start-view-search.ts';

export type { Feature, FeatureKind, SectorFeatures } from '@arcward/core';
export { type FindStartPlaceOptions, findStartPlace } from './start-view-client.ts';
export {
  findStartPlaceOnMain,
  type HeightSample,
  OPEN_RAD,
  openStart,
  openStartForRing,
  openStartSteps,
  START_PITCH_RAD,
  type StartView,
} from './start-view-search.ts';

/** Minimal job-pool slice needed to submit `genSectorFeatures` (`JobPool<GenJob, GenResult>` fits). */
export interface SectorFeatureJobPool {
  submit(job: GenJob, priority: number): { id: number; result: Promise<GenResult> };
  cancel(id: number): void;
}

/** Source of ranked sector features (e.g. `sectorFeaturesFromPool` or `@arcward/worldgen` `sectorFeatures`). */
export type SectorFeaturesProvider = (
  spec: RingSpec,
  i: number,
  j: number,
  signal?: AbortSignal,
) => Promise<SectorFeatures> | SectorFeatures;

/** Wraps a worldgen `JobPool<GenJob, GenResult>` to fetch ranked sector features via `genSectorFeatures`. */
export function sectorFeaturesFromPool(
  pool: SectorFeatureJobPool,
  priority = 0,
): SectorFeaturesProvider {
  const safePriority = Number.isFinite(priority) ? priority : 0;
  return async (spec, i, j, signal) => {
    if (signal?.aborted) throw createAbortError();
    const { id, result } = pool.submit(
      { kind: 'genSectorFeatures', ringKey: ringKey(spec), i, j },
      safePriority,
    );
    const onAbort = () => {
      try {
        pool.cancel(id);
      } catch {
        // Ignore cancel errors on already-closed pools.
      }
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const res = await result;
      if (signal?.aborted) throw createAbortError();
      if (!res || typeof res !== 'object' || Array.isArray(res) || res.kind !== 'sectorFeatures') {
        const kind =
          res && typeof res === 'object' && !Array.isArray(res)
            ? String((res as { kind?: unknown }).kind)
            : String(res);
        throw new Error(`unexpected genSectorFeatures result kind: ${kind}`);
      }
      return res.data;
    } catch (err) {
      if (signal?.aborted) throw createAbortError();
      throw err;
    } finally {
      try {
        signal?.removeEventListener('abort', onAbort);
      } catch {
        // Ignore listener removal errors on synthetic signals.
      }
    }
  };
}

export interface SectorFeatureWorkerPool {
  readonly pool: SectorFeatureJobPool;
  dispose(): void;
}

/**
 * Starts a short-lived worldgen worker wrapped in a real `@arcward/transport` `JobPool`
 * so `genSectorFeatures` runs off the UI thread and cancels via `pool.cancel(id)`.
 * Returns `null` when `Worker` is unavailable (e.g. Node unit tests).
 */
export function createSectorFeatureWorkerPool(
  spec: RingSpec,
  flags: readonly string[] = [],
): SectorFeatureWorkerPool | null {
  if (typeof Worker === 'undefined' || typeof MessageChannel === 'undefined') return null;
  let worker: Worker;
  try {
    worker = seedWorkerDetmath(
      new Worker(new URL('../workers/worldgen.ts', import.meta.url), {
        type: 'module',
        name: 'sector-landing-gen',
      }),
    );
  } catch {
    return null;
  }
  const jobsCh = new MessageChannel();
  const obsCh = new MessageChannel();
  const pool = new JobPool<GenJob, GenResult>([jobsCh.port1], { maxInFlightPerWorker: 1 });
  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    for (const step of [
      () => pool.close(),
      () => jobsCh.port1.close(),
      () => obsCh.port1.close(),
      () => worker.terminate(),
    ]) {
      try {
        step();
      } catch {
        // Continue closing remaining resources even if an earlier step throws.
      }
    }
  };
  try {
    worker.addEventListener('error', dispose, { once: true });
    const safeFlags = Array.isArray(flags) ? [...flags] : [];
    const init: MainToGen = {
      v: PROTOCOL_VERSION,
      type: 'init',
      index: 0,
      flags: safeFlags,
      jobs: jobsCh.port2,
      obs: obsCh.port2,
    };
    worker.postMessage(init, [jobsCh.port2, obsCh.port2]);
    const setRing: GenBroadcast = { v: PROTOCOL_VERSION, type: 'setRing', spec };
    pool.broadcast(setRing);
  } catch {
    dispose();
    return null;
  }
  return { pool, dispose };
}

export interface FeatureLandingResult {
  view: StartView;
  /** The feature chosen for landing, or `null` when falling back to the default place. */
  feature: Feature | null;
  /** Horizontal distance from the landing spot to `feature`, metres (`0` on fallback). */
  distanceM: number;
}

export interface FindSectorLandingOptions {
  /** Cancels an in-flight search immediately. */
  signal?: AbortSignal;
  /** Optional worldgen job pool used to dispatch `genSectorFeatures` off the main thread. */
  jobPool?: SectorFeatureJobPool;
  /**
   * Optional provider for ranked sector features (overrides `jobPool` and direct `sectorFeatures`).
   */
  fetchFeatures?: SectorFeaturesProvider;
  /** Optional custom `Ground` override (primarily for deterministic unit tests). */
  ground?: Ground;
  /** Optional local surface `Water` service so inland lakes and rivers above sea level reject landing. */
  water?: Water | null;
  /** Optional custom `baseHeightAt`-style probe height override (for unit tests). */
  probeHeight?: HeightSample;
  /** Optional water level override when passing custom `ground` in tests. */
  waterLevelM?: number;
}

const DEG = Math.PI / 180;
const TWO_PI = Math.PI * 2;

/** Minimum and maximum horizontal landing distance from the chosen feature, metres. */
export const FEATURE_LANDING_MIN_DIST_M = 50;
export const FEATURE_LANDING_MAX_DIST_M = 300;
/** Preferred framing distance from the chosen feature, metres. */
const IDEAL_DIST_M = 150;
/** Maximum number of ranked sector features tried before falling back. */
export const MAX_LANDING_FEATURES = 5;
/** Candidate ring radii tried around each feature (all strictly in [50, 300] m). */
const LANDING_RADII_M = [120, 180, 80, 240, 55, 290] as const;
/** Evenly spaced azimuths around each feature. */
const LANDING_ANGLES = 16;
/** Eye height used for line-of-sight checks, metres (matches `start-view-search.ts`). */
const EYE_M = 1.7;
/** Steepest ground (rise over run, 5 m around) worth testing (~40 deg, within sim's 45 deg walkable limit). */
const MAX_GRADIENT = 0.85;
/** Sightline distances sampled between the candidate spot and the feature, metres. */
const SIGHT_SAMPLES_M = [2, 5, 10, 20, 35, 55, 80, 120, 170, 230, 280] as const;
/** Side-clearance offsets sampled close in so the landing never faces a nearby wall. */
const SIDE_SPREAD_RAD = [-15 * DEG, 15 * DEG] as const;
const SIDE_SAMPLES_M = [2, 5, 10, 20, 35] as const;
/** Longest slice of main-thread search work before yielding, ms (well under 50 ms budget). */
const SLICE_MS = 4;

/**
 * Signed shortest along-ring delta `toS - fromS` on a ring of circumference `circumferenceM`,
 * wrapped into `[-circumferenceM / 2, circumferenceM / 2]`.
 */
export function signedRingDeltaS(fromS: number, toS: number, circumferenceM: number): number {
  if (
    !Number.isFinite(fromS) ||
    !Number.isFinite(toS) ||
    !Number.isFinite(circumferenceM) ||
    !(circumferenceM > 0)
  ) {
    return 0;
  }
  const rawDiff = toS - fromS;
  let ds: number;
  if (Number.isFinite(rawDiff)) {
    ds = rawDiff % circumferenceM;
  } else {
    const a = floorMod(fromS, circumferenceM);
    const b = floorMod(toS, circumferenceM);
    ds = (b - a) % circumferenceM;
  }
  const half = circumferenceM / 2;
  if (ds > half) ds -= circumferenceM;
  if (ds < -half) ds += circumferenceM;
  return ds === 0 ? 0 : ds;
}

/**
 * Absolute angular difference in `[0, PI]` between two yaw angles (radians).
 */
export function facingAngleDiffRad(yawA: number, yawB: number): number {
  if (!Number.isFinite(yawA) || !Number.isFinite(yawB)) return Math.PI;
  const diff = Math.abs(floorMod(yawA - yawB + Math.PI, TWO_PI) - Math.PI);
  return diff === 0 ? 0 : diff;
}

/**
 * True when an address should use feature-based landing: either a bare ring link
 * (no sector) or a sector link with no explicit coordinates (`x`, `y`) and no `alt`.
 * A link with coordinates or altitude is always left untouched.
 */
export function needsSectorLanding(address: WorldAddress): boolean {
  if (!address || typeof address !== 'object' || Array.isArray(address)) return false;
  if (address.alt !== undefined) return false;
  if (address.sector === undefined) return true;
  return address.x === undefined && address.y === undefined;
}

interface CandidateSpot {
  s: number;
  u: number;
  yaw: number;
  distM: number;
  probeScore: number;
  order: number;
}

function yawToFeature(
  fromS: number,
  fromU: number,
  featS: number,
  featU: number,
  c: number,
): number {
  const ds = signedRingDeltaS(fromS, featS, c);
  const du = featU - fromU;
  return floorMod(Math.atan2(du, ds), TWO_PI);
}

function sightlineObstruction(
  at: (s: number, u: number) => number,
  s: number,
  u: number,
  eye: number,
  yaw: number,
  distM: number,
  targetAngle: number,
): { open: boolean; maxAngle: number } {
  const cosY = Math.cos(yaw);
  const sinY = Math.sin(yaw);
  const maxD = distM * 0.9;
  let maxAngle = -Math.PI / 2;

  for (const d of SIGHT_SAMPLES_M) {
    if (d >= maxD) break;
    const a = Math.atan2(at(s + cosY * d, u + sinY * d) - eye, d);
    if (a > maxAngle) maxAngle = a;
    if (a > targetAngle) return { open: false, maxAngle };
  }

  const sideLimit = Math.max(targetAngle + 8 * DEG, 12 * DEG);
  const sideMaxD = Math.min(35, distM * 0.6);
  for (const off of SIDE_SPREAD_RAD) {
    const cs = Math.cos(yaw + off);
    const sn = Math.sin(yaw + off);
    for (const d of SIDE_SAMPLES_M) {
      if (d >= sideMaxD) break;
      const a = Math.atan2(at(s + cs * d, u + sn * d) - eye, d);
      if (a > sideLimit) return { open: false, maxAngle: Math.max(maxAngle, a) };
    }
  }

  return { open: true, maxAngle };
}

function rankSpot(
  maxAngle: number,
  targetAngle: number,
  distM: number,
  yaw: number,
  grad: number,
): number {
  const clearancePenalty = Math.max(0, maxAngle - targetAngle);
  const distPenalty = Math.abs(distM - IDEAL_DIST_M) / 1000;
  // Mild preference for gentler footing and views oriented along the ring so the arch rises behind.
  const slopePenalty = grad * 0.05;
  const archBonus = 0.02 * (1 - Math.abs(Math.cos(yaw)));
  return clearancePenalty + distPenalty + slopePenalty + archBonus;
}

/**
 * Sliced generator searching for an open, standable spot 50 to 300 m from one of the
 * top `MAX_LANDING_FEATURES` ranked features, facing it. Screens candidates with
 * `probeHeight` (uncarved `baseHeightAt`) first and verifies ranked open candidates
 * against carved `ground` and `resolvePlacement`.
 */
export function* findFeatureLandingSteps(
  spec: RingSpec,
  ground: Ground,
  features: readonly Feature[],
  waterLevelM: number,
  probeHeight?: HeightSample,
  water?: Water | null,
): Generator<void, FeatureLandingResult | null, void> {
  if (
    !spec ||
    typeof spec !== 'object' ||
    Array.isArray(spec) ||
    !Number.isFinite(spec.circumferenceM) ||
    !(spec.circumferenceM > 0) ||
    !Number.isFinite(spec.widthM) ||
    !(spec.widthM > 0) ||
    !ground ||
    typeof ground.heightAt !== 'function' ||
    !Array.isArray(features)
  ) {
    return null;
  }
  const c = spec.circumferenceM;
  const halfW = spec.widthM / 2;
  const safeWaterM = Number.isFinite(waterLevelM) ? waterLevelM : 0;
  const groundAt = (s: number, u: number) => {
    const p = fromAbsS(s, c, u, 0);
    return ground.heightAt(p.ts0, p.s, p.u);
  };
  const probeAt = probeHeight
    ? (s: number, u: number) => {
        const p = fromAbsS(s, c, u, 0);
        return probeHeight(p.ts0, p.s, p.u);
      }
    : groundAt;
  const standsExactly = (s: number, u: number) => {
    const placed = resolvePlacement(ground, fromAbsS(s, c, u, 0), {
      circumferenceM: c,
      widthM: spec.widthM,
      waterLevelM: safeWaterM,
      water,
    });
    return placed.exact && placed.mode === 'walk';
  };

  const count = Math.min(features.length, MAX_LANDING_FEATURES);
  for (let fIdx = 0; fIdx < count; fIdx++) {
    const feature = features[fIdx];
    if (
      !feature ||
      typeof feature !== 'object' ||
      !feature.pos ||
      typeof feature.pos !== 'object' ||
      Array.isArray(feature.pos) ||
      !Number.isFinite(feature.pos.ts0) ||
      !Number.isFinite(feature.pos.s) ||
      !Number.isFinite(feature.pos.u) ||
      !Number.isFinite(feature.pos.h)
    ) {
      continue;
    }
    const featS = safeWrappedAbsS(feature.pos, c);
    const featU = feature.pos.u;
    const featProbeH = Math.max(feature.pos.h, probeAt(featS, featU));

    const candidates: CandidateSpot[] = [];
    let order = 0;
    for (const r of LANDING_RADII_M) {
      for (let aIdx = 0; aIdx < LANDING_ANGLES; aIdx++) {
        yield;
        const theta = (aIdx / LANDING_ANGLES) * TWO_PI;
        const s = featS + Math.cos(theta) * r;
        const u = featU + Math.sin(theta) * r;
        if (Math.abs(u) > halfW - 50) continue;

        const h = probeAt(s, u);
        if (!Number.isFinite(h) || h <= safeWaterM + 1) continue;
        const grad = Math.max(Math.abs(probeAt(s + 5, u) - h), Math.abs(probeAt(s, u + 5) - h)) / 5;
        if (!Number.isFinite(grad) || grad > MAX_GRADIENT) continue;

        const ds = signedRingDeltaS(s, featS, c);
        const du = featU - u;
        const distM = Math.hypot(ds, du);
        if (distM < FEATURE_LANDING_MIN_DIST_M || distM > FEATURE_LANDING_MAX_DIST_M) continue;

        const yaw = yawToFeature(s, u, featS, featU, c);
        const eye = h + EYE_M;
        const targetAngle = Math.atan2(featProbeH + EYE_M - eye, distM);
        const sight = sightlineObstruction(probeAt, s, u, eye, yaw, distM, targetAngle);
        if (!sight.open) continue;

        candidates.push({
          s,
          u,
          yaw,
          distM,
          probeScore: rankSpot(sight.maxAngle, targetAngle, distM, yaw, grad),
          order: order++,
        });
      }
    }

    candidates.sort((a, b) => a.probeScore - b.probeScore || a.order - b.order);

    const featGroundH = candidates.length > 0 ? Math.max(feature.pos.h, groundAt(featS, featU)) : 0;
    for (const cand of candidates) {
      yield;
      const h = groundAt(cand.s, cand.u);
      if (!Number.isFinite(h) || h <= safeWaterM + 1) continue;
      const grad =
        Math.max(
          Math.abs(groundAt(cand.s + 5, cand.u) - h),
          Math.abs(groundAt(cand.s, cand.u + 5) - h),
        ) / 5;
      if (!Number.isFinite(grad) || grad > MAX_GRADIENT) continue;

      const eye = h + EYE_M;
      const targetAngle = Math.atan2(featGroundH + EYE_M - eye, cand.distM);
      const sight = sightlineObstruction(
        groundAt,
        cand.s,
        cand.u,
        eye,
        cand.yaw,
        cand.distM,
        targetAngle,
      );
      if (!sight.open) continue;
      if (!standsExactly(cand.s, cand.u)) continue;

      const rawPitch = Math.atan2(featGroundH + EYE_M - eye, cand.distM) + 2 * DEG;
      const pitch = Math.max(-25 * DEG, Math.min(35 * DEG, rawPitch));
      return {
        view: {
          pos: fromAbsS(cand.s, c, cand.u, h),
          look: [cand.yaw === 0 ? 0 : cand.yaw, pitch === 0 ? 0 : pitch],
          horizonRad: sight.maxAngle,
        },
        feature,
        distanceM: cand.distM,
      };
    }
  }

  return null;
}

/** Synchronous feature landing helper (for unit tests and worker callers). */
export function findFeatureLanding(
  spec: RingSpec,
  ground: Ground,
  features: readonly Feature[],
  waterLevelM: number,
  probeHeight?: HeightSample,
  water?: Water | null,
): FeatureLandingResult | null {
  const it = findFeatureLandingSteps(spec, ground, features, waterLevelM, probeHeight, water);
  for (;;) {
    const r = it.next();
    if (r.done) return r.value;
  }
}

/**
 * Resolves the landing place for a link under `?flags=app-sector-link-landing`:
 * - Links with explicit coordinates (`x`, `y`) or `alt` are returned untouched.
 * - Bare ring links (no sector) run the existing open-start search to find the starting
 *   sector, then look up that sector's notable features and pick an open, standable spot
 *   50 to 300 m in front of the best usable feature (trying up to 5) before falling back.
 * - Sector links without coordinates look up that sector's notable features directly,
 *   falling back to `place` (sector centre) when no feature has a usable spot.
 *
 * Uses `jobPool` (`genSectorFeatures`) when supplied, falling back to `@arcward/worldgen`
 * `sectorFeatures`. Runs in short slices (`SLICE_MS = 4` ms) so no main-thread task
 * exceeds 50 ms.
 */
export async function findSectorLandingPlace(
  spec: RingSpec,
  address: WorldAddress,
  place: Place,
  opts: FindSectorLandingOptions = {},
): Promise<{ place: Place; feature: Feature | null; distanceM: number }> {
  const safeOpts = opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : undefined;
  const signal = safeOpts?.signal;
  if (signal?.aborted) throw createAbortError();
  if (!needsSectorLanding(address)) {
    return { place, feature: null, distanceM: 0 };
  }

  const t0 = performance.now();
  let busyMs = 0;
  let slices = 0;
  let sliceStart = performance.now();
  const maybeYield = async () => {
    if (signal?.aborted) throw createAbortError();
    if (performance.now() - sliceStart < SLICE_MS) return;
    busyMs += performance.now() - sliceStart;
    slices++;
    await yieldToPage();
    if (signal?.aborted) throw createAbortError();
    sliceStart = performance.now();
  };

  const linkHasLook = address.look !== undefined;
  let basePlace = place;
  if (address.sector === undefined) {
    basePlace = await findStartPlace(spec, place, linkHasLook, { signal });
    if (signal?.aborted) throw createAbortError();
    sliceStart = performance.now();
  }

  let ringCtx: RingContext | undefined;
  const getCtx = (): RingContext => {
    ringCtx ??= ringContext(spec);
    return ringCtx;
  };

  const sector = sectorOf(spec, basePlace.pos);
  let sectorList: SectorFeatures | null | undefined;
  if (safeOpts?.fetchFeatures) {
    sectorList = await safeOpts.fetchFeatures(spec, sector.i, sector.j, signal);
  } else if (safeOpts?.jobPool) {
    sectorList = await sectorFeaturesFromPool(safeOpts.jobPool)(spec, sector.i, sector.j, signal);
  } else {
    sectorList = sectorFeatures(getCtx(), sector.i, sector.j);
  }
  if (signal?.aborted) throw createAbortError();
  sliceStart = performance.now();

  let ground = safeOpts?.ground;
  let water = safeOpts?.water;
  let waterLevelM = safeOpts?.waterLevelM;
  let probeHeight = safeOpts?.probeHeight;
  if (!ground || waterLevelM === undefined) {
    const ctx = getCtx();
    if (!ground) {
      ground = groundFor(ctx);
      if (water === undefined) water = createWater(ctx);
    }
    waterLevelM ??= ctx.waterLevelM;
    probeHeight ??= (ts0, s, u) => baseHeightAt(ctx, ts0, s, u);
  }
  await maybeYield();

  const featureList = Array.isArray(sectorList?.features) ? sectorList.features : [];
  const it = findFeatureLandingSteps(spec, ground, featureList, waterLevelM, probeHeight, water);
  let landed: FeatureLandingResult | null;
  for (;;) {
    const r = it.next();
    if (r.done) {
      landed = r.value;
      break;
    }
    await maybeYield();
  }
  busyMs += performance.now() - sliceStart;

  try {
    obs.event('boot.sector-landing', {
      ms: performance.now() - t0,
      busyMs,
      slices: slices + 1,
      sector: sector.sector,
      found: landed !== null,
      featureId: landed?.feature?.id ?? 0,
      distanceM: landed?.distanceM ?? 0,
    });
  } catch {
    // Never fail sector landing if observability throws.
  }

  if (!landed) {
    return { place: basePlace, feature: null, distanceM: 0 };
  }
  return {
    place: applyStartView(basePlace, landed.view, linkHasLook),
    feature: landed.feature,
    distanceM: landed.distanceM,
  };
}
