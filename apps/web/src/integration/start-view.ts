// Where a bare ring link (`/r/<name>`, no sector) puts you, and which way you look (#284).
//
// The start of the ring on the centre line can face a slope a few metres away (a grey
// screen, no horizon, no arch) or lie under the sea. Instead pick, near that start, a dry
// spot the player can stand on exactly, whose view along the ring is open, and look along
// the ring with a slight upward pitch, so the first view shows ground, the horizon and the
// arch rising from it. Deterministic: the same ring always starts at the same place.
//
// The search runs on the main thread in short slices that yield between them
// (`findStartPlace`), so it never blocks the page for long (budget: 50 ms per task).
import { absS, fromAbsS, type Ground, type RingPos, type RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { resolvePlacement } from '@arcward/sim';
import { groundFor, ringContext } from '@arcward/worldgen';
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
/** Longest slice of search work between yields, ms. */
const SLICE_MS = 4;

interface Best {
  s: number;
  u: number;
  h: number;
  yaw: number;
  horizon: number;
  score: number;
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

/**
 * The search, one candidate per step: `next()` until done gives the open start near `from`
 * (the ring's default place). `look` points along the ring: the arch rises ahead in either
 * direction.
 */
export function* openStartSteps(
  spec: RingSpec,
  ground: Ground,
  from: RingPos,
  waterLevelM: number,
): Generator<void, StartView, void> {
  const c = spec.circumferenceM;
  const halfW = spec.widthM / 2;
  const s0 = absS(from);
  const at = (s: number, u: number) => {
    const p = fromAbsS(s, c, u, 0);
    return ground.heightAt(p.ts0, p.s, p.u);
  };
  const standsExactly = (s: number, u: number) => {
    const placed = resolvePlacement(ground, fromAbsS(s, c, u, 0), {
      circumferenceM: c,
      widthM: spec.widthM,
      waterLevelM,
    });
    return placed.exact && placed.mode === 'walk';
  };

  const found: { best?: Best } = {};
  for (let k = 0, half = FIRST_HALF_M; k < MAX_SQUARES; k++, half *= 4) {
    const step = half / CELLS;
    for (let i = -CELLS; i <= CELLS; i++) {
      for (let j = -CELLS; j <= CELLS; j++) {
        yield;
        const s = s0 + i * step;
        const u = from.u + j * step;
        if (Math.abs(u) > halfW - 50) continue;
        const h = at(s, u);
        if (h <= waterLevelM + 1) continue;
        const grad = Math.max(Math.abs(at(s + 5, u) - h), Math.abs(at(s, u + 5) - h)) / 5;
        if (grad > MAX_GRADIENT) continue;
        const eye = h + EYE_M;
        const nearness = (Math.hypot(i, j) / CELLS) * DEG;
        for (const dir of [1, -1]) {
          // Stop sampling a view once it cannot beat the best so far.
          const limit = found.best?.score ?? Number.POSITIVE_INFINITY;
          let horizon = -Math.PI / 2;
          scan: for (const off of VIEW_SPREAD_RAD) {
            const ds = dir * Math.cos(off);
            const du = Math.sin(off);
            for (const d of VIEW_SAMPLES_M) {
              const a = Math.atan2(at(s + ds * d, u + du * d) - eye, d);
              if (a > horizon) {
                horizon = a;
                if (scoreOf(horizon, nearness) >= limit) break scan;
              }
            }
          }
          const score = scoreOf(horizon, nearness);
          // Only a spot sim will put the player on as asked: otherwise sim moves the
          // player and the view tested here is not the one they get.
          if ((!found.best || score < found.best.score) && standsExactly(s, u)) {
            found.best = { s, u, h, yaw: dir > 0 ? 0 : Math.PI, horizon, score };
          }
        }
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
): StartView {
  const it = openStartSteps(spec, ground, from, waterLevelM);
  for (;;) {
    const r = it.next();
    if (r.done) return r.value;
  }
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
 * The place for a link without a sector: the open start near the ring's default place, and
 * its view unless the link gave a `look=`. Runs in slices of at most SLICE_MS, yielding to
 * the page between them. A link with a sector keeps its exact place (do not call this).
 */
export async function findStartPlace(
  spec: RingSpec,
  place: Place,
  linkHasLook: boolean,
): Promise<Place> {
  const t0 = performance.now();
  let busyMs = 0;
  let slices = 0;
  let sliceStart = performance.now();
  const maybeYield = async () => {
    const elapsed = performance.now() - sliceStart;
    if (elapsed < SLICE_MS) return;
    busyMs += elapsed;
    slices++;
    await yieldToPage();
    sliceStart = performance.now();
  };
  const ctx = ringContext(spec);
  await maybeYield();
  const it = openStartSteps(spec, groundFor(ctx), place.pos, ctx.waterLevelM);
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
    horizonDeg: (v.horizonRad * 180) / Math.PI,
  });
  const out: Place = { ...place, pos: { ...v.pos, h: 0 } };
  if (!linkHasLook) out.look = v.look;
  return out;
}
