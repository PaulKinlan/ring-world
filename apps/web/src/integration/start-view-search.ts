// Where a bare ring link (`/r/<name>`, no sector) puts you, and which way you look (#284).
//
// The start of the ring on the centre line can face a slope a few metres away (a grey
// screen, no horizon, no arch) or lie under the sea. Instead pick, near that start, a dry
// spot the player can stand on exactly, whose view along the ring is open, and look along
// the ring with a slight upward pitch, so the first view shows ground, the horizon and the
// arch rising from it. Deterministic: the same ring always starts at the same place.
//
// To avoid building province water carving networks across dozens of searched provinces
// (#370), `openStartForRing` probes each search square with uncarved `baseHeightAt` first,
// ranks candidate directions best-first, and verifies against full carved `Ground` only
// until the nearest open walkable candidate passes. In browsers `findStartPlace` runs that
// search inside `src/workers/start-view.ts`; `findStartPlaceOnMain` is the sliced fallback.
import {
  absS,
  deltaPosS,
  floorMod,
  fromAbsS,
  type Ground,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { obs } from '@arcward/obs';
import { resolvePlacement } from '@arcward/sim';
import { baseHeightAt, groundFor, type RingContext, ringContext } from '@arcward/worldgen';
import type { Place } from '../world.ts';
import {
  type ArrivalSightlineEnv,
  findArrivalSightlineSteps,
  isStartPosInOptionBWindow,
} from './arrival-sightline.ts';

const DEG = Math.PI / 180;
const TWO_PI = Math.PI * 2;

/**
 * Search squares around the start, tried in turn until one holds an open spot (the start
 * itself is often under the sea, and on a great ring one sea can be thousands of km
 * across): half-sizes from 3 km, four times larger each time, up to the ring's width.
 */
const FIRST_HALF_M = 3000;
const MAX_SQUARES = 12;
/** Expansion multiplier between consecutive search squares (must divide `CELLS`). */
const SQUARE_GROWTH = 4;
/** Candidates per side of a search square: (2 * CELLS + 1)^2 spots. */
const CELLS = 8;
/** A view whose ground rises no higher than this above eye level counts as open. */
export const OPEN_RAD = 2 * DEG;
/** Score floor for blocked views; every open candidate has `nearness <= sqrt(2) * DEG < 1`. */
const OPEN_SCORE_LIMIT = 1;
/** Eye height used for the view test, metres. */
const EYE_M = 1.7;
/**
 * Coarse horizon probe distances (metres) tested before fine intermediate samples so blocked
 * rays short-circuit in a handful of queries (#296). The union with `VIEW_SAMPLES_FINE_M` is
 * the exact 24-bin sample lattice from 1 m to 4,000 m.
 */
const VIEW_SAMPLES_COARSE_M = [5, 20, 90, 320, 1300, 4000] as const;
const VIEW_SAMPLES_FINE_M = [
  1, 2, 3, 7, 10, 15, 30, 40, 55, 70, 110, 160, 230, 450, 640, 900, 1900, 2800,
] as const;
const VIEW_SAMPLE_PASSES_M = [VIEW_SAMPLES_COARSE_M, VIEW_SAMPLES_FINE_M] as const;
/** Directions tested center-first so a wall straight ahead prunes immediately (#296). */
const VIEW_SPREAD_RAD = [0, -20 * DEG, 20 * DEG, -40 * DEG, 40 * DEG] as const;
const VIEW_SPREAD_VEC = VIEW_SPREAD_RAD.map(
  (off) => [Math.cos(off), Math.sin(off)] as readonly [number, number],
);
/** Pitch above the horizon line, so the arch shows above the ground. */
export const START_PITCH_RAD = 8 * DEG;
/** Steepest ground (rise over run, 5 m around) worth testing; sim has the final say. */
const MAX_GRADIENT = 0.35;
/** Longest slice of search work between yields in the main-thread fallback, ms. */
const SLICE_MS = 4;
/** Maximum carved blocked fallback candidates verified once at least one blocked spot stands. */
const MAX_BLOCKED_VERIFY = 32;
/** Default number of spatially separated vistas gathered by `collectOverlooks`. */
export const DEFAULT_OVERLOOK_COUNT = 5;
/** Default minimum surface spacing between distinct overlooks, metres. */
export const DEFAULT_OVERLOOK_SEPARATION_M = 2000;
const MAX_OVERLOOK_COUNT = 24;
/** Emit throttled `boot.start-view.progress` telemetry once main-thread slicing passes 3 slices. */
const PROGRESS_MIN_SLICE = 4;
const PROGRESS_EVERY_SLICES = 4;

/** Height query in normalised `(ts0, s, u)` ring coordinates, metres above datum. */
export type HeightSample = (ts0: number, s: number, u: number) => number;

/** Optional tuning parameters for `openStart` / `openStartSteps`. */
export interface OpenStartOptions {
  /** Ring context enabling Hero Landmark / ruin sightline framing (`#5375`). */
  ctx?: RingContext;
}

/** Tuning parameters for gathering multiple scenic overlooks around a starting point. */
export interface CollectOverlooksOptions {
  /** Maximum number of distinct overlooks to return (default 5, capped at 24). */
  count?: number;
  /** Minimum horizontal spacing between returned overlooks in metres (default 2,000 m). */
  minSeparationM?: number;
  /** Maximum expanding search squares to inspect (default 12). */
  maxSquares?: number;
}

interface Best {
  s: number;
  u: number;
  h: number;
  yaw: number;
  horizon: number;
  score: number;
  pitch?: number;
}

interface ProbeCandidate {
  s: number;
  u: number;
  dir: 1 | -1;
  nearness: number;
  probeScore: number;
  probeHorizon: number;
  order: number;
  spotKey: string;
}

interface CachedDir {
  horizon: number;
  exact: boolean;
}

interface CachedCell {
  readonly h: number;
  pos?: CachedDir;
  neg?: CachedDir;
  standing?: boolean;
}

interface DeferredBlocked {
  s: number;
  u: number;
  h: number;
  eye: number;
  dir: 1 | -1;
  nearness: number;
  order: number;
  spotKey: string;
  cell?: CachedCell;
}

export interface StartView {
  pos: RingPos;
  /** [yaw, pitch] radians: yaw 0 is +s (along the ring), pitch up positive. */
  look: [number, number];
  /** Highest angle of the ground above eye level across the chosen view, radians. */
  horizonRad: number;
}

/**
 * Ranks a view: every open view (ground no higher than OPEN_RAD) beats every blocked one;
 * among open views the one nearer the start wins, among blocked ones the lower horizon.
 */
function scoreOf(horizon: number, nearness: number): number {
  return horizon <= OPEN_RAD ? nearness : OPEN_SCORE_LIMIT + horizon + nearness;
}

function canRepeatInOuterSquare(
  squareIndex: number,
  maxSquares: number,
  i: number,
  j: number,
): boolean {
  return squareIndex < maxSquares - 1 && i % SQUARE_GROWTH === 0 && j % SQUARE_GROWTH === 0;
}

function makeSearchEnv(
  spec: RingSpec,
  ground: Ground,
  waterLevelM: number,
  probeHeight?: HeightSample,
) {
  const c = spec.circumferenceM;
  const halfW = spec.widthM / 2;
  const safeWaterM = Number.isFinite(waterLevelM) ? waterLevelM : 0;
  const cellCache = new Map<string, CachedCell | null>();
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
    });
    return placed.exact && placed.mode === 'walk';
  };
  const checkStanding = (cell: CachedCell | undefined, s: number, u: number) => {
    if (cell?.standing !== undefined) return cell.standing;
    const ok = standsExactly(s, u);
    if (cell) cell.standing = ok;
    return ok;
  };
  return {
    spec,
    c,
    halfW,
    safeWaterM,
    hasProbe: Boolean(probeHeight),
    cellCache,
    groundAt,
    probeAt,
    standsExactly,
    checkStanding,
  };
}

type SearchEnv = ReturnType<typeof makeSearchEnv>;

function readOrProbeCell(
  env: SearchEnv,
  spotKey: string,
  shouldCache: boolean,
  s: number,
  u: number,
): { h: number; cell?: CachedCell } | null {
  if (env.cellCache.has(spotKey)) {
    const cached = env.cellCache.get(spotKey) ?? null;
    return cached ? { h: cached.h, cell: cached } : null;
  }
  if (Math.abs(u) > env.halfW - 50 || isStartPosInOptionBWindow(env.spec, s, env.c)) {
    if (shouldCache) env.cellCache.set(spotKey, null);
    return null;
  }
  const h = env.probeAt(s, u);
  if (h <= env.safeWaterM + 1 || exceedsSlope(env.probeAt, s, u, h)) {
    if (shouldCache) env.cellCache.set(spotKey, null);
    return null;
  }
  if (shouldCache) {
    const cell: CachedCell = { h };
    env.cellCache.set(spotKey, cell);
    return { h, cell };
  }
  return { h };
}

function scanCachedHorizon(
  at: (s: number, u: number) => number,
  cell: CachedCell | undefined,
  dir: 1 | -1,
  s: number,
  u: number,
  eye: number,
  nearness: number,
  limit: number,
): number {
  const prev = cell ? (dir > 0 ? cell.pos : cell.neg) : undefined;
  if (prev && (prev.exact || scoreOf(prev.horizon, nearness) >= limit)) {
    return prev.horizon;
  }
  const horizon = scanHorizon(at, s, u, eye, dir, nearness, limit);
  if (cell) {
    const entry: CachedDir = {
      horizon,
      exact: !Number.isFinite(limit) || scoreOf(horizon, nearness) < limit,
    };
    if (dir > 0) cell.pos = entry;
    else cell.neg = entry;
  }
  return horizon;
}

function exceedsSlope(
  at: (s: number, u: number) => number,
  s: number,
  u: number,
  h: number,
): boolean {
  if (Math.abs(at(s + 5, u) - h) / 5 > MAX_GRADIENT) return true;
  return Math.abs(at(s, u + 5) - h) / 5 > MAX_GRADIENT;
}

function toStartView(
  s: number,
  u: number,
  h: number,
  yaw: number,
  horizon: number,
  circumferenceM: number,
  pitchOverride?: number,
): StartView {
  return {
    pos: fromAbsS(s, circumferenceM, u, h),
    look: [floorMod(yaw, TWO_PI), pitchOverride ?? Math.max(horizon, 0) + START_PITCH_RAD],
    horizonRad: horizon,
  };
}

function scanHorizonRayBasis(
  at: (s: number, u: number) => number,
  s: number,
  u: number,
  eye: number,
  cosYaw: number,
  sinYaw: number,
  nearness: number,
  limit: number,
  legacyMirror?: boolean,
): number {
  let horizon = -Math.PI / 2;
  for (const distances of VIEW_SAMPLE_PASSES_M) {
    for (const [cosOff, sinOff] of VIEW_SPREAD_VEC) {
      const ds = legacyMirror ? cosYaw * cosOff : cosYaw * cosOff - sinYaw * sinOff;
      const du = legacyMirror ? sinOff : sinYaw * cosOff + cosYaw * sinOff;
      for (const d of distances) {
        const a = Math.atan2(at(s + ds * d, u + du * d) - eye, d);
        if (a > horizon) {
          horizon = a;
          if (scoreOf(horizon, nearness) >= limit) return horizon;
        }
      }
    }
  }
  return horizon;
}

function scanHorizon(
  at: (s: number, u: number) => number,
  s: number,
  u: number,
  eye: number,
  dir: 1 | -1,
  nearness: number,
  limit: number,
): number {
  return scanHorizonRayBasis(at, s, u, eye, dir, 0, nearness, limit, true);
}

function scanHorizonYaw(
  at: (s: number, u: number) => number,
  s: number,
  u: number,
  eye: number,
  yaw: number,
  limit: number,
): number {
  return scanHorizonRayBasis(at, s, u, eye, Math.cos(yaw), Math.sin(yaw), 0, limit, false);
}

function makeProbeCandidate(
  s: number,
  u: number,
  dir: 1 | -1,
  nearness: number,
  horizon: number,
  order: number,
  spotKey: string,
): ProbeCandidate {
  return {
    s,
    u,
    dir,
    nearness,
    probeScore: scoreOf(horizon, nearness),
    probeHorizon: horizon,
    order,
    spotKey,
  };
}

function makeDeferred(
  s: number,
  u: number,
  h: number,
  dir: 1 | -1,
  nearness: number,
  order: number,
  spotKey: string,
  cell?: CachedCell,
): DeferredBlocked {
  return { s, u, h, eye: h + EYE_M, dir, nearness, order, spotKey, cell };
}

function* hydrateDeferredBlocked(
  env: SearchEnv,
  deferred: DeferredBlocked[],
  out: ProbeCandidate[],
): Generator<void, void, void> {
  for (const item of deferred) {
    yield;
    const horizon = scanCachedHorizon(
      env.probeAt,
      item.cell,
      item.dir,
      item.s,
      item.u,
      item.eye,
      item.nearness,
      Number.POSITIVE_INFINITY,
    );
    out.push(
      makeProbeCandidate(
        item.s,
        item.u,
        item.dir,
        item.nearness,
        horizon,
        item.order,
        item.spotKey,
      ),
    );
  }
  deferred.length = 0;
}

function compareCandidates(a: ProbeCandidate, b: ProbeCandidate): number {
  return a.probeScore - b.probeScore || a.order - b.order;
}

function compareOverlookCandidates(a: ProbeCandidate, b: ProbeCandidate): number {
  return a.probeScore - b.probeScore || a.probeHorizon - b.probeHorizon || a.order - b.order;
}

function isFinitePos(pos: RingPos | null | undefined): pos is RingPos {
  return pos != null && [pos.ts0, pos.s, pos.u, pos.h].every(Number.isFinite);
}

function isValidRingDimensions(spec: RingSpec | null | undefined): spec is RingSpec {
  return (
    spec != null &&
    [spec.radiusM, spec.widthM, spec.circumferenceM].every((v) => Number.isFinite(v) && v > 0)
  );
}

function safeWrappedAbsS(pos: RingPos, circumferenceM: number): number {
  const raw = absS(pos);
  if (Number.isFinite(raw) && Math.abs(pos.ts0) <= 1e12) return raw;
  const tiles = circumferenceM / TILE_BASE_M;
  if (!Number.isFinite(tiles) || !(tiles > 0)) return 0;
  const s = floorMod(pos.ts0, tiles) * TILE_BASE_M + pos.s;
  return Number.isFinite(s) ? floorMod(s, circumferenceM) : 0;
}

function isSeparated(
  picked: readonly StartView[],
  pos: RingPos,
  circumferenceM: number,
  minSepSq: number,
): boolean {
  if (minSepSq <= 0 || Number.isNaN(minSepSq)) return true;
  for (const existing of picked) {
    const ds = deltaPosS(existing.pos, pos, circumferenceM);
    const du = existing.pos.u - pos.u;
    if (Number.isFinite(ds) && Number.isFinite(du) && ds * ds + du * du < minSepSq) return false;
  }
  return true;
}

function* scanSquareCells(
  env: SearchEnv,
  s0: number,
  u0: number,
  step: number,
  mul: number,
  k: number,
  maxSquares: number,
  nextOrder: () => number,
  openCandidates: ProbeCandidate[],
  deferredBlocked: DeferredBlocked[],
  directLimit: () => number,
  onDirectHorizon: (
    s: number,
    u: number,
    h: number,
    dir: 1 | -1,
    nearness: number,
    horizon: number,
    spotKey: string,
    cell: CachedCell | undefined,
  ) => void,
): Generator<void, void, void> {
  for (let i = -CELLS; i <= CELLS; i++) {
    for (let j = -CELLS; j <= CELLS; j++) {
      yield;
      const s = s0 + i * step;
      const u = u0 + j * step;
      const spotKey = `${i * mul}:${j * mul}`;
      const probed = readOrProbeCell(
        env,
        spotKey,
        canRepeatInOuterSquare(k, maxSquares, i, j),
        s,
        u,
      );
      if (!probed) continue;
      const { h, cell } = probed;
      const eye = h + EYE_M;
      const nearness = (Math.hypot(i, j) / CELLS) * DEG;
      for (const dir of [1, -1] as const) {
        const at = env.hasProbe ? env.probeAt : env.groundAt;
        const limit = env.hasProbe ? OPEN_SCORE_LIMIT : directLimit();
        const horizon = scanCachedHorizon(at, cell, dir, s, u, eye, nearness, limit);
        if (!env.hasProbe) {
          onDirectHorizon(s, u, h, dir, nearness, horizon, spotKey, cell);
        } else if (horizon <= OPEN_RAD) {
          openCandidates.push(
            makeProbeCandidate(s, u, dir, nearness, horizon, nextOrder(), spotKey),
          );
        } else {
          deferredBlocked.push(makeDeferred(s, u, h, dir, nearness, nextOrder(), spotKey, cell));
        }
      }
    }
  }
}

function toBestView(best: Best, c: number): StartView {
  return toStartView(best.s, best.u, best.h, best.yaw, best.horizon, c, best.pitch);
}

function yawOf(dir: 1 | -1): number {
  return dir > 0 ? 0 : Math.PI;
}

function pickBest(
  cur: Best | undefined,
  s: number,
  u: number,
  h: number,
  dir: 1 | -1,
  horizon: number,
  nearness: number,
  canStand: () => boolean,
): Best | undefined {
  const score = scoreOf(horizon, nearness);
  if ((!cur || score < cur.score) && canStand()) {
    return { s, u, h, yaw: yawOf(dir), horizon, score };
  }
  return cur;
}

/**
 * The search, one candidate per step: `next()` until done gives the open start near `from`.
 */
export function* openStartSteps(
  spec: RingSpec,
  ground: Ground,
  from: RingPos,
  waterLevelM: number,
  probeHeight?: HeightSample,
  opts?: OpenStartOptions,
): Generator<void, StartView, void> {
  const fallbackFrom = isFinitePos(from) ? from : { ts0: 0, s: 0, u: 0, h: 0 };
  if (!isValidRingDimensions(spec) || !isFinitePos(from)) {
    return { pos: fallbackFrom, look: [0, START_PITCH_RAD], horizonRad: 0 };
  }
  const env = makeSearchEnv(spec, ground, waterLevelM, probeHeight);
  const s0 = safeWrappedAbsS(from, env.c);
  const found: { best?: Best } = {};
  const blocked: ProbeCandidate[] = [];
  const deferredBlocked: DeferredBlocked[] = [];
  let order = 0;

  function* verifyCandidates(
    candidates: ProbeCandidate[],
    orderedByNearness: boolean,
    maxAfterHit?: number,
  ): Generator<void, void, void> {
    candidates.sort(compareCandidates);
    let verified = 0;
    for (const cand of candidates) {
      if (found.best && found.best.horizon <= OPEN_RAD && cand.nearness >= found.best.score) {
        if (orderedByNearness) break;
        continue;
      }
      if (found.best && maxAfterHit !== undefined && verified >= maxAfterHit) break;
      yield;
      verified++;
      const h = env.groundAt(cand.s, cand.u);
      if (h <= env.safeWaterM + 1 || exceedsSlope(env.groundAt, cand.s, cand.u, h)) continue;
      const limit = found.best?.score ?? Number.POSITIVE_INFINITY;
      const horizon = scanHorizon(
        env.groundAt,
        cand.s,
        cand.u,
        h + EYE_M,
        cand.dir,
        cand.nearness,
        limit,
      );
      found.best = pickBest(found.best, cand.s, cand.u, h, cand.dir, horizon, cand.nearness, () =>
        env.standsExactly(cand.s, cand.u),
      );
    }
  }

  for (
    let k = 0, mul = 1, half = FIRST_HALF_M;
    k < MAX_SQUARES;
    k++, mul *= SQUARE_GROWTH, half *= SQUARE_GROWTH
  ) {
    const openCandidates: ProbeCandidate[] = [];
    yield* scanSquareCells(
      env,
      s0,
      from.u,
      half / CELLS,
      mul,
      k,
      MAX_SQUARES,
      () => order++,
      openCandidates,
      deferredBlocked,
      () => found.best?.score ?? Number.POSITIVE_INFINITY,
      (s, u, h, dir, nearness, horizon, _spotKey, cell) => {
        found.best = pickBest(found.best, s, u, h, dir, horizon, nearness, () =>
          env.checkStanding(cell, s, u),
        );
      },
    );
    if (env.hasProbe) {
      if (openCandidates.length > 0) yield* verifyCandidates(openCandidates, true);
      if (
        (!found.best || found.best.horizon > OPEN_RAD) &&
        (half > spec.widthM || k === MAX_SQUARES - 1) &&
        (deferredBlocked.length > 0 || blocked.length > 0)
      ) {
        yield* hydrateDeferredBlocked(env, deferredBlocked, blocked);
        yield* verifyCandidates(blocked, false, MAX_BLOCKED_VERIFY);
        blocked.length = 0;
      }
    }
    if (found.best && found.best.horizon <= OPEN_RAD) break;
    if (half > spec.widthM && found.best) break;
  }
  let best = found.best;
  if (!best) return { pos: from, look: [0, START_PITCH_RAD], horizonRad: 0 };
  if (opts?.ctx && best.horizon <= OPEN_RAD) {
    const sightlineEnv: ArrivalSightlineEnv = {
      ...env,
      eyeM: EYE_M,
      openRad: OPEN_RAD,
      openScoreLimit: OPEN_SCORE_LIMIT,
      startPitchRad: START_PITCH_RAD,
      exceedsSlope,
      scanHorizonYaw,
    };
    const upgraded = yield* findArrivalSightlineSteps(
      sightlineEnv,
      opts.ctx,
      best.s,
      best.u,
      best.h,
    );
    if (upgraded) best = upgraded;
  }
  return toBestView(best, env.c);
}

function clampOptInt(value: number | undefined, fallback: number, max: number): number {
  const n = value !== undefined && Number.isFinite(value) ? value : fallback;
  return Math.max(1, Math.min(max, Math.floor(n)));
}

/**
 * Incrementally collects up to `count` deterministic, walkable, open scenic overlooks spaced
 * at least `minSeparationM` apart.
 */
export function* collectOverlooksSteps(
  spec: RingSpec,
  ground: Ground,
  from: RingPos,
  waterLevelM: number,
  probeHeight?: HeightSample,
  opts: CollectOverlooksOptions = {},
): Generator<void, StartView[], void> {
  if (!isValidRingDimensions(spec) || !isFinitePos(from)) return [];
  if (opts.count !== undefined && (!Number.isFinite(opts.count) || opts.count <= 0)) return [];
  const targetCount = clampOptInt(opts.count, DEFAULT_OVERLOOK_COUNT, MAX_OVERLOOK_COUNT);
  const minSepM =
    opts.minSeparationM !== undefined &&
    Number.isFinite(opts.minSeparationM) &&
    opts.minSeparationM >= 0
      ? opts.minSeparationM
      : DEFAULT_OVERLOOK_SEPARATION_M;
  const minSepSq = minSepM * minSepM;
  const maxSquares = clampOptInt(opts.maxSquares, MAX_SQUARES, MAX_SQUARES);

  const env = makeSearchEnv(spec, ground, waterLevelM, probeHeight);
  const s0 = safeWrappedAbsS(from, env.c);
  const picked: StartView[] = [];
  const seenSpots = new Set<string>();
  const blocked: ProbeCandidate[] = [];
  const deferredBlocked: DeferredBlocked[] = [];
  const carvedBlockedFallback: DeferredBlocked[] = [];
  const carvedCache = new Map<string, CachedCell>();
  let bestBlocked: Best | undefined;
  let order = 0;

  function* verifyOverlookList(
    list: ProbeCandidate[],
    isOpenPass: boolean,
  ): Generator<void, void, void> {
    list.sort(compareOverlookCandidates);
    let verified = 0;
    for (const cand of list) {
      if (picked.length >= targetCount) break;
      if (seenSpots.has(cand.spotKey)) continue;
      if (isOpenPass || picked.length > 0) {
        if (!isSeparated(picked, fromAbsS(cand.s, env.c, cand.u, 0), env.c, minSepSq)) continue;
      } else if (bestBlocked && verified >= MAX_BLOCKED_VERIFY) {
        break;
      }
      yield;
      verified++;
      const h = env.groundAt(cand.s, cand.u);
      if (
        h <= env.safeWaterM + 1 ||
        ((!isOpenPass || env.hasProbe) && exceedsSlope(env.groundAt, cand.s, cand.u, h))
      ) {
        continue;
      }
      const limit =
        isOpenPass || picked.length > 0
          ? OPEN_SCORE_LIMIT
          : (bestBlocked?.score ?? Number.POSITIVE_INFINITY);
      const horizon =
        isOpenPass && !env.hasProbe
          ? cand.probeHorizon
          : scanHorizon(env.groundAt, cand.s, cand.u, h + EYE_M, cand.dir, cand.nearness, limit);
      if (horizon <= OPEN_RAD) {
        if (env.standsExactly(cand.s, cand.u)) {
          seenSpots.add(cand.spotKey);
          picked.push(toStartView(cand.s, cand.u, h, yawOf(cand.dir), horizon, env.c));
        }
        continue;
      }
      if (picked.length > 0) continue;
      if (isOpenPass && env.hasProbe) {
        const cell = carvedCache.get(cand.spotKey) ?? { h };
        if (!carvedCache.has(cand.spotKey)) carvedCache.set(cand.spotKey, cell);
        carvedBlockedFallback.push(
          makeDeferred(cand.s, cand.u, h, cand.dir, cand.nearness, cand.order, cand.spotKey, cell),
        );
      } else if (!isOpenPass) {
        bestBlocked = pickBest(
          bestBlocked,
          cand.s,
          cand.u,
          h,
          cand.dir,
          horizon,
          cand.nearness,
          () => env.standsExactly(cand.s, cand.u),
        );
      }
    }
  }

  for (
    let k = 0, mul = 1, half = FIRST_HALF_M;
    k < maxSquares;
    k++, mul *= SQUARE_GROWTH, half *= SQUARE_GROWTH
  ) {
    const openCandidates: ProbeCandidate[] = [];
    yield* scanSquareCells(
      env,
      s0,
      from.u,
      half / CELLS,
      mul,
      k,
      maxSquares,
      () => order++,
      openCandidates,
      deferredBlocked,
      () =>
        picked.length > 0 ? OPEN_SCORE_LIMIT : (bestBlocked?.score ?? Number.POSITIVE_INFINITY),
      (s, u, h, dir, nearness, horizon, spotKey, cell) => {
        if (horizon <= OPEN_RAD) {
          openCandidates.push(makeProbeCandidate(s, u, dir, nearness, horizon, order++, spotKey));
        } else if (picked.length === 0) {
          bestBlocked = pickBest(bestBlocked, s, u, h, dir, horizon, nearness, () =>
            env.checkStanding(cell, s, u),
          );
        }
      },
    );

    if (openCandidates.length > 0) yield* verifyOverlookList(openCandidates, true);
    if (picked.length >= targetCount) break;
    if (
      env.hasProbe &&
      picked.length === 0 &&
      (half > spec.widthM || k === maxSquares - 1) &&
      (deferredBlocked.length > 0 || blocked.length > 0 || carvedBlockedFallback.length > 0)
    ) {
      yield* hydrateDeferredBlocked(env, deferredBlocked, blocked);
      yield* verifyOverlookList(blocked, false);
      blocked.length = 0;
      if (picked.length === 0) {
        for (const item of carvedBlockedFallback) {
          yield;
          const limit = bestBlocked?.score ?? Number.POSITIVE_INFINITY;
          const horizon = scanCachedHorizon(
            env.groundAt,
            item.cell,
            item.dir,
            item.s,
            item.u,
            item.eye,
            item.nearness,
            limit,
          );
          bestBlocked = pickBest(
            bestBlocked,
            item.s,
            item.u,
            item.h,
            item.dir,
            horizon,
            item.nearness,
            () => env.checkStanding(item.cell, item.s, item.u),
          );
        }
      }
      carvedBlockedFallback.length = 0;
    }
    if (half > spec.widthM && (picked.length > 0 || bestBlocked)) break;
  }

  if (picked.length > 0) return picked;
  return bestBlocked ? [toBestView(bestBlocked, env.c)] : [];
}

/** Synchronously collects spatially separated open overlooks around `from` (#296). */
export function collectOverlooks(
  spec: RingSpec,
  ground: Ground,
  from: RingPos,
  waterLevelM: number,
  probeHeight?: HeightSample,
  opts?: CollectOverlooksOptions,
): StartView[] {
  const it = collectOverlooksSteps(spec, ground, from, waterLevelM, probeHeight, opts);
  for (;;) {
    const r = it.next();
    if (r.done) return r.value;
  }
}

/** Deterministic two-phase scenic overlook search for a real ring (`baseHeightAt` probe, carved verify). */
export function collectOverlooksForRing(
  spec: RingSpec,
  from: RingPos,
  opts?: CollectOverlooksOptions,
): StartView[] {
  const ctx = ringContext(spec);
  return collectOverlooks(
    spec,
    groundFor(ctx),
    from,
    ctx.waterLevelM,
    (ts0, s, u) => baseHeightAt(ctx, ts0, s, u),
    opts,
  );
}

/** The whole search at once (tests and tools; the page uses `findStartPlace`). */
export function openStart(
  spec: RingSpec,
  ground: Ground,
  from: RingPos,
  waterLevelM: number,
  probeHeight?: HeightSample,
  opts?: OpenStartOptions,
): StartView {
  const it = openStartSteps(spec, ground, from, waterLevelM, probeHeight, opts);
  for (;;) {
    const r = it.next();
    if (r.done) return r.value;
  }
}

/** Deterministic two-phase search for a real ring: uncarved `baseHeightAt` probe, carved `groundFor` verify. */
export function openStartForRing(spec: RingSpec, from: RingPos): StartView {
  const ctx = ringContext(spec);
  return openStart(
    spec,
    groundFor(ctx),
    from,
    ctx.waterLevelM,
    (ts0, s, u) => baseHeightAt(ctx, ts0, s, u),
    { ctx },
  );
}

/** Build the resolved `Place` from a `StartView`, keeping the URL's explicit `look=` if supplied. */
export function applyStartView(place: Place, view: StartView, linkHasLook: boolean): Place {
  const safePos = isFinitePos(view?.pos) ? { ...view.pos, h: 0 } : { ...place.pos, h: 0 };
  const out: Place = { ...place, pos: safePos };
  if (!linkHasLook) {
    const yaw = Array.isArray(view?.look) && Number.isFinite(view.look[0]) ? view.look[0] : 0;
    const pitch =
      Array.isArray(view?.look) && Number.isFinite(view.look[1]) ? view.look[1] : START_PITCH_RAD;
    out.look = [yaw, pitch];
  }
  return out;
}

/** Standard abort error compatible with both Node and browsers without extra DOM assumptions. */
export function createAbortError(): Error {
  const err = new Error('Start view search aborted');
  err.name = 'AbortError';
  return err;
}

/** A new task, so input, rendering and timers run between slices (not a timer: pages under fake timers still boot). */
export function yieldToPage(): Promise<void> {
  return new Promise((resolve) => {
    const ch = new MessageChannel();
    ch.port1.onmessage = () => {
      ch.port1.close();
      ch.port2.close();
      resolve();
    };
    ch.port2.postMessage(0);
  });
}

/**
 * Sliced fallback executed when `Worker` is unavailable (Node tests) or cannot start.
 * Uses `baseHeightAt` pre-filtering so only the ranked candidate(s) build carved water networks.
 */
export async function findStartPlaceOnMain(
  spec: RingSpec,
  place: Place,
  linkHasLook: boolean,
  signal?: AbortSignal,
): Promise<Place> {
  const t0 = performance.now();
  let busyMs = 0;
  let slices = 0;
  let sliceStart = performance.now();
  const yieldSlice = async () => {
    busyMs += performance.now() - sliceStart;
    slices++;
    if (
      slices >= PROGRESS_MIN_SLICE &&
      (slices - PROGRESS_MIN_SLICE) % PROGRESS_EVERY_SLICES === 0
    ) {
      obs.event('boot.start-view.progress', {
        slices,
        busyMs,
        elapsedMs: performance.now() - t0,
      });
    }
    await yieldToPage();
    if (signal?.aborted) throw createAbortError();
    sliceStart = performance.now();
  };
  const maybeYield = async () => {
    if (signal?.aborted) throw createAbortError();
    if (performance.now() - sliceStart < SLICE_MS) return;
    await yieldSlice();
  };
  if (signal?.aborted) throw createAbortError();
  const ctx = ringContext(spec);
  await maybeYield();
  const it = openStartSteps(
    spec,
    groundFor(ctx),
    place.pos,
    ctx.waterLevelM,
    (ts0, s, u) => baseHeightAt(ctx, ts0, s, u),
    { ctx },
  );
  let v: StartView;
  for (;;) {
    const r = it.next();
    if (r.done) {
      v = r.value;
      break;
    }
    await maybeYield();
  }
  busyMs += performance.now() - sliceStart;
  obs.event('boot.start-view', {
    ms: performance.now() - t0,
    busyMs,
    slices: slices + 1,
    offThread: false,
    horizonDeg: (v.horizonRad * 180) / Math.PI,
  });
  return applyStartView(place, v, linkHasLook);
}
