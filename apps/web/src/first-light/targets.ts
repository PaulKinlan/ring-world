// Pure deterministic landmark target selection and Option B window geometry for
// `?flags=first-light` (docs/design/31-onboarding.md). Zero DOM dependencies.
import {
  deltaPosS,
  type Feature,
  type FeatureKind,
  floorMod,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import {
  featuresNear,
  type HeroLandmarkKind,
  type HeroLandmarkSite,
  heroLandmarksNear,
  MODEL_SITE_TILE_LEVEL,
  modelSitesFor,
  type RingContext,
} from '@arcward/worldgen';
import { seedAncientEchoStones } from '../echo-stones/ancient-seed.ts';

/** Default search radius (metres) for a nearby visible landmark on arrival. */
export const FIRST_LIGHT_SEARCH_RADIUS_M = 1_800;

/** Walking-reach distance threshold (metres) beyond which monument source priority smoothly decays. */
export const FIRST_LIGHT_WALK_REACH_M = 550;

/** Conservative seam margin (fraction of one Option B pair) around glass window bays. */
export const FIRST_LIGHT_OPTION_B_SEAM_MARGIN = 0.04;

/** Minimum horizontal separation (metres) so the beacon target is distinct from spawn. */
const MIN_TARGET_DIST_M = 45;

/** Gentle upward pitch framing both the horizon ridge and the rising ring arch (radians). */
export const FIRST_LIGHT_ARCH_PITCH_RAD = (12 * Math.PI) / 180;

export type FirstLightTargetKind = FeatureKind | HeroLandmarkKind | 'ruin' | 'station';
export type FirstLightTargetSource = 'hero-landmark' | 'model-site' | 'echo-stone' | 'feature';

export interface FirstLightTarget {
  readonly kind: FirstLightTargetKind;
  readonly label: string;
  readonly pos: RingPos;
  readonly distanceM: number;
  readonly sizeM: number;
  readonly score: number;
  readonly yawRad: number;
  readonly pitchRad: number;
  readonly source?: FirstLightTargetSource;
}

const FEATURE_KIND_LABEL: Readonly<Record<FirstLightTargetKind, string>> = {
  peak: 'highland peak',
  ridge: 'scenic ridge',
  canyon: 'canyon rim',
  basin: 'valley basin',
  vista: 'overlook vista',
  shore: 'bright shoreline',
  waterfall: 'waterfall',
  monolith: 'monolith',
  portal: 'portal arch',
  spire: 'trailhead spire',
  ruin: 'ancient ruin',
  station: 'waystation',
};

const LANDMARK_PRIORITY: Readonly<Record<FirstLightTargetKind, number>> = {
  monolith: 0.2,
  portal: 0.18,
  spire: 0.16,
  ruin: 0.15,
  station: 0.13,
  vista: 0.14,
  peak: 0.12,
  ridge: 0.1,
  waterfall: 0.12,
  canyon: 0.08,
  shore: 0.05,
  basin: 0.04,
};

export function isFiniteRingPos(pos: RingPos | null | undefined): pos is RingPos {
  return (
    pos != null &&
    typeof pos === 'object' &&
    !Array.isArray(pos) &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

/**
 * Resolves O'Neill Option B land/window pair count (`3` for `bands: 6`, odd `bands: 3`, or
 * omitted/non-finite `bands` on `ends === 'caps'` + trimmed lowercase `oneill-banded-v1`),
 * returning `0` on open rings (`ends !== 'caps'`) and explicit Option A (`bands < 2`).
 */
export function resolveFirstLightOptionBPairs(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): number {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec) || spec.ends !== 'caps') return 0;
  const raw = spec.bands;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    if (raw < 2) return 0;
    const n = Math.floor(raw);
    return n % 2 === 0 ? Math.min(12, Math.floor(n / 2)) : Math.min(12, n);
  }
  const gen = typeof spec.generator === 'string' ? spec.generator.trim().toLowerCase() : '';
  return gen === 'oneill-banded-v1' ? 3 : 0;
}

function mulModFinite(a: number, b: number, m: number): number {
  if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(m) || m <= 0) return 0;
  let x = a % m;
  const y = b % m;
  const direct = x * y;
  if (Number.isFinite(direct)) {
    const r = direct % m;
    return r === 0 ? 0 : r;
  }
  const sign = x < 0 ? -1 : 1;
  x = Math.abs(x);
  let intPart = Math.floor(x);
  let acc = ((x - intPart) * y) % m;
  let add = y;
  while (intPart > 0) {
    if (intPart % 2 === 1) acc = (acc + add) % m;
    add = (add + add) % m;
    intPart = Math.floor(intPart / 2);
  }
  return acc === 0 ? 0 : sign * acc;
}

/** Overflow-safe multi-tile wrap of `pos` into `[0, circumferenceM)`. */
export function wrapFirstLightAbsS(
  pos: Pick<RingPos, 'ts0' | 's'> | null | undefined,
  circumferenceM: number,
): number {
  if (
    !pos ||
    typeof pos !== 'object' ||
    Array.isArray(pos) ||
    !Number.isFinite(circumferenceM) ||
    circumferenceM <= 0
  ) {
    return 0;
  }
  const ts0 = Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const s = Number.isFinite(pos.s) ? pos.s : 0;
  const raw = ts0 * TILE_BASE_M + s;
  if (Number.isFinite(raw)) {
    const w = floorMod(raw, circumferenceM);
    return w === 0 ? 0 : w;
  }
  const tileMod = floorMod(TILE_BASE_M, circumferenceM);
  const tsPart = mulModFinite(ts0 % circumferenceM, tileMod, circumferenceM);
  const w = floorMod(tsPart + (s % circumferenceM), circumferenceM);
  return !Number.isFinite(w) || w === 0 ? 0 : w;
}

/** True when `pos` lies inside an O'Neill Option B glass window strip or seam margin. */
export function isFirstLightPosInOptionBWindow(
  spec: Pick<RingSpec, 'circumferenceM' | 'ends' | 'bands' | 'generator'> | null | undefined,
  pos: Pick<RingPos, 'ts0' | 's'> | null | undefined,
  margin = FIRST_LIGHT_OPTION_B_SEAM_MARGIN,
): boolean {
  const pairs = resolveFirstLightOptionBPairs(spec);
  if (
    pairs <= 0 ||
    !spec ||
    !pos ||
    typeof pos !== 'object' ||
    Array.isArray(pos) ||
    !Number.isFinite(spec.circumferenceM) ||
    spec.circumferenceM <= 0
  ) {
    return false;
  }
  const safeMargin = Number.isFinite(margin) ? Math.max(0, Math.min(0.2, margin)) : 0;
  const sAbs = wrapFirstLightAbsS(pos, spec.circumferenceM);
  const phase = floorMod((sAbs / spec.circumferenceM) * pairs, 1);
  return phase >= 0.5 - safeMargin || phase < safeMargin;
}

export function safeFirstLightDeltaS(a: RingPos, b: RingPos, circ: number): number {
  try {
    const ds = deltaPosS(a, b, circ);
    if (Number.isFinite(ds)) return ds;
  } catch {
    // Fall through to overflow-safe modular delta.
  }
  if (!Number.isFinite(circ) || circ <= 0) return Number.NaN;
  let d = floorMod(wrapFirstLightAbsS(b, circ) - wrapFirstLightAbsS(a, circ), circ);
  if (d > circ * 0.5) d -= circ;
  return d;
}

interface CandidateEntry {
  kind: FirstLightTargetKind;
  pos: RingPos;
  score: number;
  sizeM: number;
  source: FirstLightTargetSource;
  sourceBonus: number;
}

/** Base rank ceiling (`score * 0.7 + kindBonus`) across `modelSitesFor` ruins/stations. */
const MAX_MODEL_SITE_SCORED_BASE = 0.92 * 0.7 + LANDMARK_PRIORITY.ruin;

/** Rank ceiling across `worldgen` terrain features (`score <= 1`, `sweetSpot <= 1`, `sourceBonus = 0`). */
const MAX_WORLDGEN_FEATURE_RANK = 1.0 * 0.7 + 0.35 + LANDMARK_PRIORITY.monolith;

function walkReachExcess(distM: number, safeRadius: number): number {
  if (distM <= FIRST_LIGHT_WALK_REACH_M) return 0;
  const falloffSpan = Math.max(250, safeRadius - FIRST_LIGHT_WALK_REACH_M);
  return Math.min(1, (distM - FIRST_LIGHT_WALK_REACH_M) / falloffSpan);
}

function reachSourceScale(distM: number, safeRadius: number): number {
  const t = 1 - walkReachExcess(distM, safeRadius);
  return t * t;
}

function walkReachPenalty(distM: number, safeRadius: number): number {
  return walkReachExcess(distM, safeRadius) * 0.65;
}

function minModularDeltaAbs(a: number, b: number, circ: number): number {
  let d = floorMod(b - a, circ);
  if (d > circ * 0.5) d -= circ;
  return Math.abs(d);
}

function minTileDistFromPos(
  sAbs: number,
  u: number,
  circ: number,
  sMin: number,
  sMax: number,
  uMin: number,
  uMax: number,
): number {
  const wrapsContainS =
    (sAbs >= sMin && sAbs <= sMax) ||
    (sAbs + circ >= sMin && sAbs + circ <= sMax) ||
    (sAbs - circ >= sMin && sAbs - circ <= sMax);
  const minDs = wrapsContainS
    ? 0
    : Math.min(minModularDeltaAbs(sAbs, sMin, circ), minModularDeltaAbs(sAbs, sMax, circ));
  const minDu = u < uMin ? uMin - u : u > uMax ? u - uMax : 0;
  return Math.hypot(minDs, minDu);
}

function maxSweetSpotAtMinDist(minDistM: number, safeRadius: number): number {
  if (minDistM <= 320) return 1;
  return 1 - Math.min(1, (minDistM - 320) / safeRadius);
}

/**
 * Finds the best nearby monolith, ruin, or notable terrain vista within `radiusM` of `pos`
 * and computes a wrap-safe arrival look bearing framing both the target and the rising ring arch.
 */
export function pickFirstLightTarget(
  spec: RingSpec,
  ctx: RingContext | null,
  pos: RingPos,
  radiusM = FIRST_LIGHT_SEARCH_RADIUS_M,
): FirstLightTarget | null {
  if (!spec || !ctx || !isFiniteRingPos(pos)) return null;
  const circ = spec.circumferenceM;
  if (!Number.isFinite(circ) || circ <= 0) return null;
  const safeRadius = Number.isFinite(radiusM) && radiusM > MIN_TARGET_DIST_M ? radiusM : 1_800;

  let best: FirstLightTarget | null = null;
  let bestRank = Number.NEGATIVE_INFINITY;

  const consider = (cand: CandidateEntry): void => {
    if (isFirstLightPosInOptionBWindow(spec, cand.pos)) return;
    const ds = safeFirstLightDeltaS(pos, cand.pos, circ);
    const du = cand.pos.u - pos.u;
    if (!Number.isFinite(ds) || !Number.isFinite(du)) return;
    const dist = Math.hypot(ds, du);
    if (!Number.isFinite(dist) || dist < MIN_TARGET_DIST_M || dist > safeRadius) return;

    const sweetSpot = 1 - Math.min(1, Math.abs(dist - 320) / safeRadius);
    const kindBonus = Object.hasOwn(LANDMARK_PRIORITY, cand.kind)
      ? LANDMARK_PRIORITY[cand.kind]
      : 0;
    const effectiveSourceBonus = cand.sourceBonus * reachSourceScale(dist, safeRadius);
    const rank =
      cand.score * 0.7 +
      sweetSpot * 0.35 +
      kindBonus +
      effectiveSourceBonus -
      walkReachPenalty(dist, safeRadius);
    if (rank <= bestRank) return;

    bestRank = rank;
    const yawRad = Math.atan2(du, ds);
    const elevPitch = Math.atan2(cand.pos.h - pos.h, dist);
    const pitchRad = Math.max(FIRST_LIGHT_ARCH_PITCH_RAD * 0.8, Math.min(0.32, elevPitch + 0.14));
    best = {
      kind: cand.kind,
      label: Object.hasOwn(FEATURE_KIND_LABEL, cand.kind)
        ? FEATURE_KIND_LABEL[cand.kind]
        : 'nearby landmark',
      pos: cand.pos,
      distanceM: dist,
      sizeM: cand.sizeM,
      score: cand.score,
      yawRad: Number.isFinite(yawRad) ? yawRad : 0,
      pitchRad: Number.isFinite(pitchRad) ? pitchRad : FIRST_LIGHT_ARCH_PITCH_RAD,
      source: cand.source,
    };
  };

  try {
    const heroSites: HeroLandmarkSite[] = heroLandmarksNear(
      ctx,
      pos,
      Math.min(8_000, safeRadius),
      16,
    );
    for (const site of heroSites) {
      if (!site || !isFiniteRingPos(site.pos)) continue;
      consider({
        kind: site.kind,
        pos: site.pos,
        score: 0.96,
        sizeM: 42,
        source: 'hero-landmark',
        sourceBonus: 0.65,
      });
    }
  } catch {
    // Isolate partial mock contexts in unit tests.
  }

  // Visit model-site tiles nearest-first with exact branch-and-bound pruning: once `bestRank`
  // equals or exceeds a tile's distance-bounded ceiling (including across hero landmarks), no
  // remaining tile can beat `best` so outer WASM candidate queries are skipped cleanly.
  if (bestRank < MAX_MODEL_SITE_SCORED_BASE + 0.42 + 0.35) {
    try {
      const tileSizeM = TILE_BASE_M * (1 << MODEL_SITE_TILE_LEVEL);
      const tileRadius = Math.min(4, Math.max(1, Math.ceil(safeRadius / tileSizeM)));
      const tilesAround = Math.max(1, Math.round(circ / tileSizeM));
      const sAbs = wrapFirstLightAbsS(pos, circ);
      const cTs = Math.floor(sAbs / tileSizeM);
      const cTu = Math.floor(pos.u / tileSizeM);
      const halfWidthM = Number.isFinite(ctx.halfWidthM)
        ? ctx.halfWidthM
        : Number.POSITIVE_INFINITY;

      const tileOrder: Array<{ ts: number; tu: number; minDist: number }> = [];
      const seenTiles = new Set<string>();
      for (let dtu = -tileRadius; dtu <= tileRadius; dtu++) {
        const tu = cTu + dtu;
        const uMin = tu * tileSizeM;
        const uMax = uMin + tileSizeM;
        if (uMax <= -halfWidthM || uMin >= halfWidthM) continue;
        for (let dts = -tileRadius; dts <= tileRadius; dts++) {
          const ts = floorMod(cTs + dts, tilesAround);
          const tileKey = `${ts}:${tu}`;
          if (seenTiles.has(tileKey)) continue;
          seenTiles.add(tileKey);
          const sMin = ts * tileSizeM;
          const minDist = minTileDistFromPos(sAbs, pos.u, circ, sMin, sMin + tileSizeM, uMin, uMax);
          if (minDist > safeRadius) continue;
          tileOrder.push({ ts, tu, minDist });
        }
      }
      tileOrder.sort((a, b) => a.minDist - b.minDist);

      for (const tile of tileOrder) {
        const tileUpperBound =
          MAX_MODEL_SITE_SCORED_BASE +
          0.42 * reachSourceScale(tile.minDist, safeRadius) +
          maxSweetSpotAtMinDist(tile.minDist, safeRadius) * 0.35 -
          walkReachPenalty(tile.minDist, safeRadius);
        if (bestRank >= tileUpperBound) break;

        const res = modelSitesFor(ctx, {
          level: MODEL_SITE_TILE_LEVEL,
          ts: tile.ts,
          tu: tile.tu,
        });
        for (const site of res.sites) {
          if (
            (site.modelKind !== 'ruin' && site.modelKind !== 'station') ||
            !isFiniteRingPos(site.pos)
          ) {
            continue;
          }
          consider({
            kind: site.modelKind,
            pos: site.pos,
            score: site.modelKind === 'ruin' ? 0.92 : 0.88,
            sizeM: site.modelKind === 'ruin' ? 38 : 34,
            source: 'model-site',
            sourceBonus: 0.42,
          });
        }
      }
    } catch {
      // Isolate partial mock contexts in unit tests.
    }
  }

  // Terrain features have sourceBonus = 0 and score <= 1 (worldgen probe ceiling 1.25): skip
  // `featuresNear` whenever a hero landmark or model-site candidate already clears that ceiling.
  if (bestRank < MAX_WORLDGEN_FEATURE_RANK) {
    try {
      const nearby: Feature[] = featuresNear(ctx, pos, safeRadius);
      for (const f of nearby) {
        if (!f || !isFiniteRingPos(f.pos)) continue;
        consider({
          kind: f.kind,
          pos: f.pos,
          score: Number.isFinite(f.score) ? f.score : 0.5,
          sizeM: Number.isFinite(f.sizeM) && f.sizeM > 0 ? f.sizeM : 55,
          source: 'feature',
          sourceBonus: 0,
        });
      }
    } catch {
      // Isolate partial mock contexts in unit tests.
    }
  }

  // When no landmark or feature was found within walking reach (<= 550 m), fall back to
  // deterministic Ancient Echo-Stone monoliths (~75% of rings within 300 m, #6415 / #5375).
  if (best === null || best.distanceM > FIRST_LIGHT_WALK_REACH_M) {
    try {
      const stones = seedAncientEchoStones(ctx, pos);
      for (const stone of stones) {
        if (!stone || !isFiniteRingPos(stone.pos)) continue;
        consider({
          kind: 'monolith',
          pos: stone.pos,
          score: 0.9,
          sizeM: 28,
          source: 'echo-stone',
          sourceBonus: 0.45,
        });
      }
    } catch {
      // Isolate partial mock contexts in unit tests.
    }
  }

  return best;
}
