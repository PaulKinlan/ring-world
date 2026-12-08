// Start-view search and sector-link feature landing (tasks m1-integration #284 and
// app-sector-link-landing #472).
//
// Behind `?flags=app-sector-link-landing`, a link naming a sector without coordinates
// (`/r/<ring>/<sector>`) lands 50 to 300 m from that sector's best notable feature on
// open, standable ground facing it (trying up to 5 ranked features before falling back
// to the sector centre). A bare ring link (`/r/<ring>`) runs the existing open-start
// search to pick a sector, then applies the same feature landing for that sector.
//
// Temporary local mirror of `contract-explore` (#456) and `worldgen-notable-features`
// (#458) types/fallback: swap to `@arcward/core` exports and the worldgen job pool's
// `genSectorFeatures` job once #456 and #458 land on `main`.
import {
  absS,
  floorMod,
  fromAbsS,
  type Ground,
  type RingKey,
  type RingPos,
  type RingSpec,
  type WorldAddress,
} from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import { resolvePlacement } from '@arcward/sim';
import { baseHeightAt, groundFor, ringContext } from '@arcward/worldgen';
import { type Place, sectorOf, sectorSizeM } from '../world.ts';
import {
  applyStartView,
  createAbortError,
  type HeightSample,
  OPEN_RAD,
  openStartForRing,
  START_PITCH_RAD,
  type StartView,
} from './start-view-search.ts';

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

/**
 * Local mirror of `FeatureKind` from `docs/tasks/contract-explore.md` (#456).
 * Replace with `@arcward/core` import once #456 merges.
 */
export type FeatureKind = 'peak' | 'ridge' | 'canyon' | 'basin' | 'vista' | 'shore' | 'waterfall';

/**
 * Local mirror of `Feature` from `docs/tasks/contract-explore.md` (#456).
 * Replace with `@arcward/core` import once #456 merges.
 */
export interface Feature {
  id: number;
  kind: FeatureKind;
  pos: RingPos;
  score: number;
  sizeM: number;
  nameSeed: number;
}

/**
 * Local mirror of `SectorFeatures` from `docs/tasks/contract-explore.md` (#456).
 * Replace with `@arcward/core` import once #456 merges.
 */
export interface SectorFeatures {
  ringKey: RingKey;
  i: number;
  j: number;
  features: Feature[];
}

/** Source of ranked sector features (job-pool `genSectorFeatures` once #458 lands). */
export type SectorFeaturesProvider = (
  spec: RingSpec,
  i: number,
  j: number,
  signal?: AbortSignal,
) => Promise<SectorFeatures> | SectorFeatures;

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
  /**
   * Optional provider for ranked sector features (e.g., worldgen job pool `genSectorFeatures`).
   * Defaults to the deterministic local mirror `localSectorFeatures` until #458 merges.
   */
  fetchFeatures?: SectorFeaturesProvider;
  /** Optional custom `Ground` override (primarily for deterministic unit tests). */
  ground?: Ground;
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
/** Steepest ground (rise over run, 5 m around) worth testing (matches `start-view-search.ts`). */
const MAX_GRADIENT = 0.35;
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
  let ds = (toS - fromS) % circumferenceM;
  if (ds > circumferenceM / 2) ds -= circumferenceM;
  if (ds < -circumferenceM / 2) ds += circumferenceM;
  return ds;
}

/**
 * Absolute angular difference in `[0, PI]` between two yaw angles (radians).
 */
export function facingAngleDiffRad(yawA: number, yawB: number): number {
  const diff = Math.abs(floorMod(yawA - yawB + Math.PI, TWO_PI) - Math.PI);
  return diff;
}

/**
 * True when an address should use feature-based landing: either a bare ring link
 * (no sector) or a sector link with no explicit coordinates (`x`, `y`) and no `alt`.
 * A link with coordinates or altitude is always left untouched.
 */
export function needsSectorLanding(address: WorldAddress): boolean {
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
  const maxAllowed = Math.max(targetAngle, 0) + OPEN_RAD;
  let maxAngle = -Math.PI / 2;

  for (const d of SIGHT_SAMPLES_M) {
    if (d >= maxD) break;
    const a = Math.atan2(at(s + cosY * d, u + sinY * d) - eye, d);
    if (a > maxAngle) maxAngle = a;
    if (a > maxAllowed) return { open: false, maxAngle };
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

function rankSpot(maxAngle: number, targetAngle: number, distM: number, yaw: number): number {
  const clearancePenalty = Math.max(0, maxAngle - targetAngle);
  const distPenalty = Math.abs(distM - IDEAL_DIST_M) / 1000;
  // Mild preference for views oriented along the ring so the arch rises behind the feature.
  const archBonus = 0.02 * (1 - Math.abs(Math.cos(yaw)));
  return clearancePenalty + distPenalty + archBonus;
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
): Generator<void, FeatureLandingResult | null, void> {
  const c = spec.circumferenceM;
  const halfW = spec.widthM / 2;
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
      waterLevelM,
    });
    return placed.exact && placed.mode === 'walk';
  };

  const count = Math.min(features.length, MAX_LANDING_FEATURES);
  for (let fIdx = 0; fIdx < count; fIdx++) {
    const feature = features[fIdx] as Feature;
    const featS = absS(feature.pos);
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
        if (h <= waterLevelM + 1) continue;
        const grad = Math.max(Math.abs(probeAt(s + 5, u) - h), Math.abs(probeAt(s, u + 5) - h)) / 5;
        if (grad > MAX_GRADIENT) continue;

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
          probeScore: rankSpot(sight.maxAngle, targetAngle, distM, yaw),
          order: order++,
        });
      }
    }

    candidates.sort((a, b) => a.probeScore - b.probeScore || a.order - b.order);

    const featGroundH = candidates.length > 0 ? Math.max(feature.pos.h, groundAt(featS, featU)) : 0;
    for (const cand of candidates) {
      yield;
      const h = groundAt(cand.s, cand.u);
      if (h <= waterLevelM + 1) continue;
      const grad =
        Math.max(
          Math.abs(groundAt(cand.s + 5, cand.u) - h),
          Math.abs(groundAt(cand.s, cand.u + 5) - h),
        ) / 5;
      if (grad > MAX_GRADIENT) continue;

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

      const rawPitch = Math.atan2(featGroundH + EYE_M - eye, cand.distM) + 4 * DEG;
      const pitch = Math.max(
        -25 * DEG,
        Math.min(35 * DEG, Math.max(rawPitch, START_PITCH_RAD * 0.5)),
      );
      return {
        view: {
          pos: fromAbsS(cand.s, c, cand.u, h),
          look: [cand.yaw, pitch],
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
): FeatureLandingResult | null {
  const it = findFeatureLandingSteps(spec, ground, features, waterLevelM, probeHeight);
  for (;;) {
    const r = it.next();
    if (r.done) return r.value;
  }
}

/**
 * Deterministic local mirror of `worldgen-notable-features` (#458) for staging before #458
 * merges. Samples a 9x9 lattice inside sector `(i, j)` with uncarved `baseHeightAt` and
 * returns up to 8 dry, standable high-prominence/contrast peaks and vistas sorted best-first.
 */
export function localSectorFeatures(spec: RingSpec, i: number, j: number): SectorFeatures {
  const ctx = ringContext(spec);
  const size = sectorSizeM(spec);
  const c = spec.circumferenceM;
  const halfW = spec.widthM / 2;
  const sStart = i * size;
  const sEnd = Math.min(sStart + size, c);
  const uLo = Math.max((j - 0.5) * size, -halfW + 60);
  const uHi = Math.min((j + 0.5) * size, halfW - 60);
  const spanS = Math.max(100, sEnd - sStart);
  const spanU = Math.max(100, uHi - uLo);

  const probe = (s: number, u: number) => {
    const p = fromAbsS(s, c, u, 0);
    return baseHeightAt(ctx, p.ts0, p.s, p.u);
  };

  const gridN = 9;
  const heights = new Float64Array(gridN * gridN);
  const coordsS = new Float64Array(gridN);
  const coordsU = new Float64Array(gridN);
  for (let gx = 0; gx < gridN; gx++) {
    coordsS[gx] = sStart + ((gx + 0.5) / gridN) * spanS;
    coordsU[gx] = uLo + ((gx + 0.5) / gridN) * spanU;
  }
  for (let gy = 0; gy < gridN; gy++) {
    const u = coordsU[gy] as number;
    for (let gx = 0; gx < gridN; gx++) {
      const s = coordsS[gx] as number;
      heights[gy * gridN + gx] = probe(s, u);
    }
  }

  interface RawCandidate {
    s: number;
    u: number;
    h: number;
    kind: FeatureKind;
    score: number;
    idx: number;
  }

  const raw: RawCandidate[] = [];
  for (let gy = 0; gy < gridN; gy++) {
    const u = coordsU[gy] as number;
    for (let gx = 0; gx < gridN; gx++) {
      const s = coordsS[gx] as number;
      const idx = gy * gridN + gx;
      const h = heights[idx] as number;
      if (h <= ctx.waterLevelM + 1) continue;
      const grad = Math.max(Math.abs(probe(s + 5, u) - h), Math.abs(probe(s, u + 5) - h)) / 5;
      if (grad > MAX_GRADIENT) continue;

      let sumN = 0;
      let countN = 0;
      let higher = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = gx + dx;
          const ny = gy + dy;
          if (nx < 0 || nx >= gridN || ny < 0 || ny >= gridN) continue;
          const nh = heights[ny * gridN + nx] as number;
          sumN += nh;
          countN++;
          if (nh > h) higher++;
        }
      }
      const meanN = countN > 0 ? sumN / countN : h;
      const prominence = Math.max(0, h - meanN);
      const aboveWater = Math.max(0, h - ctx.waterLevelM);
      const rawScore = prominence * 0.02 + aboveWater * 0.002 + (higher === 0 ? 0.2 : 0);
      const score = Math.min(1, rawScore / (1 + rawScore));
      const kind: FeatureKind = higher === 0 ? 'peak' : prominence > 5 ? 'ridge' : 'vista';
      raw.push({ s, u, h, kind, score, idx });
    }
  }

  raw.sort((a, b) => b.score - a.score || a.idx - b.idx);
  const minSep = Math.max(400, Math.min(spanS, spanU) / 10);
  const picked: Feature[] = [];
  for (const cand of raw) {
    let tooClose = false;
    for (const kept of picked) {
      const ds = signedRingDeltaS(absS(kept.pos), cand.s, c);
      const du = cand.u - kept.pos.u;
      if (Math.hypot(ds, du) < minSep) {
        tooClose = true;
        break;
      }
    }
    if (tooClose) continue;
    const id = picked.length + 1;
    picked.push({
      id,
      kind: cand.kind,
      pos: fromAbsS(cand.s, c, cand.u, cand.h),
      score: cand.score,
      sizeM: 60,
      nameSeed: ((i * 73856093) ^ (j * 19349663) ^ (id * 83492791)) >>> 0,
    });
    if (picked.length >= 8) break;
  }

  return { ringKey: ringKey(spec), i, j, features: picked };
}

function yieldToPage(): Promise<void> {
  return new Promise((resolve) => {
    const ch = new MessageChannel();
    ch.port1.onmessage = () => {
      ch.port1.close();
      resolve();
    };
    ch.port2.postMessage(0);
  });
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
 * Runs in short slices (`SLICE_MS = 4` ms) so no main-thread task exceeds 50 ms.
 */
export async function findSectorLandingPlace(
  spec: RingSpec,
  address: WorldAddress,
  place: Place,
  opts: FindSectorLandingOptions = {},
): Promise<{ place: Place; feature: Feature | null; distanceM: number }> {
  if (opts.signal?.aborted) throw createAbortError();
  if (!needsSectorLanding(address)) {
    return { place, feature: null, distanceM: 0 };
  }

  const t0 = performance.now();
  let busyMs = 0;
  let slices = 0;
  let sliceStart = performance.now();
  const maybeYield = async () => {
    if (opts.signal?.aborted) throw createAbortError();
    if (performance.now() - sliceStart < SLICE_MS) return;
    busyMs += performance.now() - sliceStart;
    slices++;
    await yieldToPage();
    if (opts.signal?.aborted) throw createAbortError();
    sliceStart = performance.now();
  };

  const linkHasLook = address.look !== undefined;
  let basePlace = place;
  if (address.sector === undefined) {
    const startView = openStartForRing(spec, place.pos);
    basePlace = applyStartView(place, startView, linkHasLook);
    await maybeYield();
  }

  const sector = sectorOf(spec, basePlace.pos);
  const fetchFeatures = opts.fetchFeatures ?? localSectorFeatures;
  const sectorList = await fetchFeatures(spec, sector.i, sector.j, opts.signal);
  if (opts.signal?.aborted) throw createAbortError();
  sliceStart = performance.now();

  let ground = opts.ground;
  let waterLevelM = opts.waterLevelM;
  let probeHeight = opts.probeHeight;
  if (!ground || waterLevelM === undefined) {
    const ctx = ringContext(spec);
    ground ??= groundFor(ctx);
    waterLevelM ??= ctx.waterLevelM;
    probeHeight ??= (ts0, s, u) => baseHeightAt(ctx, ts0, s, u);
  }
  await maybeYield();

  const it = findFeatureLandingSteps(spec, ground, sectorList.features, waterLevelM, probeHeight);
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

  obs.event('boot.sector-landing', {
    ms: performance.now() - t0,
    busyMs,
    slices: slices + 1,
    sector: sector.sector,
    found: landed !== null,
    featureId: landed?.feature?.id ?? 0,
    distanceM: landed?.distanceM ?? 0,
  });

  if (!landed) {
    return { place: basePlace, feature: null, distanceM: 0 };
  }
  return {
    place: applyStartView(basePlace, landed.view, linkHasLook),
    feature: landed.feature,
    distanceM: landed.distanceM,
  };
}
