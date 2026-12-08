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
import { absS, fromAbsS, type Ground, type RingPos, type RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { resolvePlacement } from '@arcward/sim';
import { baseHeightAt, groundFor, ringContext } from '@arcward/worldgen';
import type { Place } from '../world.ts';

const DEG = Math.PI / 180;

/**
 * Search squares around the start, tried in turn until one holds an open spot (the start
 * itself is often under the sea, and on a great ring one sea can be thousands of km
 * across): half-sizes from 3 km, four times larger each time, up to the ring's width.
 */
const FIRST_HALF_M = 3000;
const MAX_SQUARES = 12;
/** Candidates per side of a search square: (2 * CELLS + 1)^2 spots. */
const CELLS = 8;
/** A view whose ground rises no higher than this above eye level counts as open. */
export const OPEN_RAD = 2 * DEG;
/** Eye height used for the view test, metres. */
const EYE_M = 1.7;
/**
 * Distances along the view at which the ground is sampled, metres: close in too, because
 * terrain has detail down to 2 m and a ridge a few metres away can fill the view.
 */
const VIEW_SAMPLES_M = [
  1, 2, 3, 5, 7, 10, 15, 20, 30, 40, 55, 70, 90, 110, 160, 230, 320, 450, 640, 900, 1300, 1900,
  2800, 4000,
];
/** Directions either side of straight along the ring that must be open too: the view is wide. */
const VIEW_SPREAD_RAD = [-40 * DEG, -20 * DEG, 0, 20 * DEG, 40 * DEG];
/** Pitch above the horizon line, so the arch shows above the ground. */
export const START_PITCH_RAD = 8 * DEG;
/** Steepest ground (rise over run, 5 m around) worth testing; sim has the final say. */
const MAX_GRADIENT = 0.35;
/** Longest slice of search work between yields in the main-thread fallback, ms. */
const SLICE_MS = 4;
/** Maximum carved blocked fallback candidates verified once at least one blocked spot stands. */
const MAX_BLOCKED_VERIFY = 32;

/** Height query in normalised `(ts0, s, u)` ring coordinates, metres above datum. */
export type HeightSample = (ts0: number, s: number, u: number) => number;

interface Best {
  s: number;
  u: number;
  h: number;
  yaw: number;
  horizon: number;
  score: number;
}

interface ProbeCandidate {
  s: number;
  u: number;
  dir: 1 | -1;
  nearness: number;
  probeScore: number;
  order: number;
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
  return horizon <= OPEN_RAD ? nearness : 1 + horizon + nearness;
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
  let horizon = -Math.PI / 2;
  for (const off of VIEW_SPREAD_RAD) {
    const ds = dir * Math.cos(off);
    const du = Math.sin(off);
    for (const d of VIEW_SAMPLES_M) {
      const a = Math.atan2(at(s + ds * d, u + du * d) - eye, d);
      if (a > horizon) {
        horizon = a;
        if (scoreOf(horizon, nearness) >= limit) return horizon;
      }
    }
  }
  return horizon;
}

function compareCandidates(a: ProbeCandidate, b: ProbeCandidate): number {
  return a.probeScore - b.probeScore || a.order - b.order;
}

/**
 * The search, one candidate per step: `next()` until done gives the open start near `from`
 * (the ring's default place). `look` points along the ring: the arch rises ahead in either
 * direction.
 *
 * When `probeHeight` is passed (for example uncarved `baseHeightAt`), each square is
 * screened without touching `ground`, and `ground` is queried only to verify ranked
 * candidates in ascending score order (deferring blocked candidates unless no open spot
 * is found across the ring width).
 */
export function* openStartSteps(
  spec: RingSpec,
  ground: Ground,
  from: RingPos,
  waterLevelM: number,
  probeHeight?: HeightSample,
): Generator<void, StartView, void> {
  const c = spec.circumferenceM;
  const halfW = spec.widthM / 2;
  const s0 = absS(from);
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

  const found: { best?: Best } = {};
  const blocked: ProbeCandidate[] = [];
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
        // For probe-open candidates, probeScore === nearness so ascending order guarantees no
        // later entry can win; probe-blocked entries are ordered by horizon too, so skip only.
        if (orderedByNearness) break;
        continue;
      }
      if (found.best && maxAfterHit !== undefined && verified >= maxAfterHit) break;
      yield;
      verified++;
      const h = groundAt(cand.s, cand.u);
      if (h <= waterLevelM + 1) continue;
      const grad =
        Math.max(
          Math.abs(groundAt(cand.s + 5, cand.u) - h),
          Math.abs(groundAt(cand.s, cand.u + 5) - h),
        ) / 5;
      if (grad > MAX_GRADIENT) continue;
      const limit = found.best?.score ?? Number.POSITIVE_INFINITY;
      const horizon = scanHorizon(
        groundAt,
        cand.s,
        cand.u,
        h + EYE_M,
        cand.dir,
        cand.nearness,
        limit,
      );
      const score = scoreOf(horizon, cand.nearness);
      // Only a spot sim will put the player on as asked: otherwise sim moves the
      // player and the view tested here is not the one they get.
      if ((!found.best || score < found.best.score) && standsExactly(cand.s, cand.u)) {
        found.best = { s: cand.s, u: cand.u, h, yaw: cand.dir > 0 ? 0 : Math.PI, horizon, score };
      }
    }
  }

  for (let k = 0, half = FIRST_HALF_M; k < MAX_SQUARES; k++, half *= 4) {
    const step = half / CELLS;
    const openCandidates: ProbeCandidate[] = [];
    for (let i = -CELLS; i <= CELLS; i++) {
      for (let j = -CELLS; j <= CELLS; j++) {
        yield;
        const s = s0 + i * step;
        const u = from.u + j * step;
        if (Math.abs(u) > halfW - 50) continue;
        const h = probeAt(s, u);
        if (h <= waterLevelM + 1) continue;
        const grad = Math.max(Math.abs(probeAt(s + 5, u) - h), Math.abs(probeAt(s, u + 5) - h)) / 5;
        if (grad > MAX_GRADIENT) continue;
        const eye = h + EYE_M;
        const nearness = (Math.hypot(i, j) / CELLS) * DEG;
        for (const dir of [1, -1] as const) {
          if (probeHeight) {
            const horizon = scanHorizon(
              probeAt,
              s,
              u,
              eye,
              dir,
              nearness,
              Number.POSITIVE_INFINITY,
            );
            const probeScore = scoreOf(horizon, nearness);
            const cand: ProbeCandidate = { s, u, dir, nearness, probeScore, order: order++ };
            if (horizon <= OPEN_RAD) openCandidates.push(cand);
            else blocked.push(cand);
          } else {
            // Stop sampling a view once it cannot beat the best so far.
            const limit = found.best?.score ?? Number.POSITIVE_INFINITY;
            const horizon = scanHorizon(groundAt, s, u, eye, dir, nearness, limit);
            const score = scoreOf(horizon, nearness);
            // Only a spot sim will put the player on as asked: otherwise sim moves the
            // player and the view tested here is not the one they get.
            if ((!found.best || score < found.best.score) && standsExactly(s, u)) {
              found.best = { s, u, h, yaw: dir > 0 ? 0 : Math.PI, horizon, score };
            }
          }
        }
      }
    }
    if (probeHeight) {
      if (openCandidates.length > 0) {
        yield* verifyCandidates(openCandidates, true);
      }
      if (
        (!found.best || found.best.horizon > OPEN_RAD) &&
        (half > spec.widthM || k === MAX_SQUARES - 1) &&
        blocked.length > 0
      ) {
        yield* verifyCandidates(blocked, false, MAX_BLOCKED_VERIFY);
        blocked.length = 0;
      }
    }
    if (found.best && found.best.horizon <= OPEN_RAD) break;
    if (half > spec.widthM && found.best) break;
  }
  const best = found.best;
  if (!best) return { pos: from, look: [0, START_PITCH_RAD], horizonRad: 0 };
  const pitch = Math.max(best.horizon, 0) + START_PITCH_RAD;
  return {
    pos: fromAbsS(best.s, c, best.u, best.h),
    look: [best.yaw, pitch],
    horizonRad: best.horizon,
  };
}

/** The whole search at once (tests and tools; the page uses `findStartPlace`). */
export function openStart(
  spec: RingSpec,
  ground: Ground,
  from: RingPos,
  waterLevelM: number,
  probeHeight?: HeightSample,
): StartView {
  const it = openStartSteps(spec, ground, from, waterLevelM, probeHeight);
  for (;;) {
    const r = it.next();
    if (r.done) return r.value;
  }
}

/** Deterministic two-phase search for a real ring: uncarved `baseHeightAt` probe, carved `groundFor` verify. */
export function openStartForRing(spec: RingSpec, from: RingPos): StartView {
  const ctx = ringContext(spec);
  return openStart(spec, groundFor(ctx), from, ctx.waterLevelM, (ts0, s, u) =>
    baseHeightAt(ctx, ts0, s, u),
  );
}

/** Build the resolved `Place` from a `StartView`, keeping the URL's explicit `look=` if supplied. */
export function applyStartView(place: Place, view: StartView, linkHasLook: boolean): Place {
  const out: Place = { ...place, pos: { ...view.pos, h: 0 } };
  if (!linkHasLook) out.look = view.look;
  return out;
}

/** Standard abort error compatible with both Node and browsers without extra DOM assumptions. */
export function createAbortError(): Error {
  const err = new Error('Start view search aborted');
  err.name = 'AbortError';
  return err;
}

/** A new task, so input, rendering and timers run between slices (not a timer: pages under fake timers still boot). */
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
  const it = openStartSteps(spec, groundFor(ctx), place.pos, ctx.waterLevelM, (ts0, s, u) =>
    baseHeightAt(ctx, ts0, s, u),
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
