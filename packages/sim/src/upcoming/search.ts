// Coarse-then-fine search over a function of time (#4904). The coarse pass samples on a grid
// aligned to absolute multiples of the step, not to the window start, so the same events come
// back whatever moment the caller asks from. The fine pass is a bisection between two samples.

/** A moment where `f` crosses `level` between two coarse samples. */
export interface Crossing {
  readonly t: number;
  readonly rising: boolean;
}

/** Bisects `predicate` from `a` (where it is false) to `b` (where it is true) down to `tolS`. */
export function bisectTime(
  predicate: (t: number) => boolean,
  a: number,
  b: number,
  tolS: number,
): number {
  let lo = a;
  let hi = b;
  // 64 halvings is far more than float64 can resolve; the guard only stops a bad tolerance.
  for (let i = 0; i < 64 && hi - lo > tolS; i++) {
    const mid = lo + (hi - lo) * 0.5;
    if (mid <= lo || mid >= hi) break;
    if (predicate(mid)) hi = mid;
    else lo = mid;
  }
  return hi;
}

/** First grid time at or before `t` for a grid of absolute multiples of `stepS`. */
export function gridFloor(t: number, stepS: number): number {
  return Math.floor(t / stepS) * stepS;
}

/**
 * Samples `f` from `t0` in `count` steps of `stepS` and returns every crossing of `level`,
 * refined to `tolS`. A crossing's time is the first moment `f` is on the far side.
 */
export function levelCrossings(
  f: (t: number) => number,
  t0: number,
  stepS: number,
  count: number,
  level: number,
  tolS: number,
  out: Crossing[] = [],
): Crossing[] {
  let prevT = t0;
  let prevAbove = f(t0) >= level;
  for (let i = 1; i <= count; i++) {
    const t = t0 + i * stepS;
    const above = f(t) >= level;
    if (above !== prevAbove) {
      const rising = above;
      out.push({ t: bisectTime((x) => f(x) >= level === rising, prevT, t, tolS), rising });
    }
    prevT = t;
    prevAbove = above;
  }
  return out;
}

/** A stretch of time for which a condition holds. */
export interface Span {
  readonly startS: number;
  readonly endS: number;
}

/**
 * Stretches for which `on(t)` holds, found on an absolute grid of `stepS` between `fromS` and
 * `toS` (looking up to `reachS` either side for the true start and end), edges refined to `tolS`.
 * Only stretches overlapping the window are returned, at most `max` of them.
 */
export function spansWhere(
  on: (t: number) => boolean,
  fromS: number,
  toS: number,
  stepS: number,
  reachS: number,
  tolS: number,
  max: number,
): Span[] {
  const spans: Span[] = [];
  const first = gridFloor(fromS, stepS);
  const reachSteps = Math.max(1, Math.ceil(reachS / stepS));
  let t = first;
  let state = on(t);
  let startS = Number.NaN;
  if (state) {
    // Already on at the window's start: walk back to where it began.
    let b = t;
    let found = false;
    for (let i = 1; i <= reachSteps; i++) {
      const a = first - i * stepS;
      if (!on(a)) {
        startS = bisectTime(on, a, b, tolS);
        found = true;
        break;
      }
      b = a;
    }
    if (!found) startS = b;
  }
  const lastStep = Math.ceil((toS - first) / stepS) + reachSteps;
  for (let i = 1; i <= lastStep; i++) {
    const next = first + i * stepS;
    const nextState = on(next);
    if (nextState !== state) {
      if (nextState) {
        if (t >= toS) break;
        startS = bisectTime(on, t, next, tolS);
      } else {
        const endS = bisectTime((x) => !on(x), t, next, tolS);
        if (endS > fromS && startS < toS) spans.push({ startS, endS });
        if (spans.length >= max) return spans;
        startS = Number.NaN;
      }
      state = nextState;
    } else if (!state && next >= toS) {
      break;
    }
    t = next;
  }
  // Still on at the end of the reach: report it as lasting that long.
  if (state && Number.isFinite(startS) && startS < toS && spans.length < max) {
    spans.push({ startS, endS: first + lastStep * stepS });
  }
  return spans;
}
