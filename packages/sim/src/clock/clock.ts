// Game time: float64 seconds since the ring's epoch. Time scale changes how fast game time
// runs (for day/night, seasons), never how fast the player moves.
//
// Two modes (docs/design/61-ring-time.md):
// - `free` (the default; benches, tests, replays): `timeS` is whatever `setTime` and the
//   scale make it. Exactly the clock as it was before ring time.
// - `real`: ring time is a fixed function of the real clock and the ring (`ringTimeS`), the
//   same on every machine and after every reload. `timeS` is ring time plus a viewing
//   offset; `setTime` and `setTimeScale` act on the offset only (a preview), and
//   `returnToNow` clears it. What counts reads `ringNowS(clock)`, never `timeS`.
import type { RingSpec } from '@arcward/core';
import { dayLengthS } from '@arcward/light';
import type { Clock } from '../core/types.ts';

/** 100,000x: a 30-hour day passes in about a second. */
export const MAX_TIME_SCALE = 100_000;

/** Ring time zero: 2026-01-01T00:00:00Z, Unix milliseconds (61, choice RT4). */
export const RING_EPOCH_MS = Date.UTC(2026, 0, 1);

/** Drift between ticked ring time and the real clock that `syncRingClock` leaves alone. */
export const RING_SYNC_TOLERANCE_S = 0.25;

export type ClockMode = 'free' | 'real';

/**
 * The clock with ring time's fields. They are absent in `free` mode, so a plain
 * `{ timeS, scale }` is a valid free clock and every existing reader is untouched.
 */
export interface RingClock extends Clock {
  mode?: ClockMode;
  /** Ring time now, seconds since `RING_EPOCH_MS` plus the ring's own offset. `real` only. */
  ringNowS?: number;
  /** `timeS - ringNowS`: what pause, speed and jump have added up to. `real` only. */
  offsetS?: number;
  /** True when `timeS` is not ring time: an offset, or a scale other than 1. `real` only. */
  previewing?: boolean;
  /** The ring's fixed offset from the epoch, seconds (so rings do not share one noon). */
  ringOffsetS?: number;
  /** The ring's day length when real time was entered, seconds (0: none). For `setTime`. */
  dayS?: number;
}

function isObject(clock: unknown): clock is RingClock {
  return !!clock && typeof clock === 'object';
}

function safeDayS(spec: Pick<RingSpec, 'seed' | 'light'> | null | undefined): number {
  if (!spec || typeof spec !== 'object') return 0;
  try {
    const dayS = dayLengthS(spec as RingSpec);
    return Number.isFinite(dayS) && dayS > 0 ? dayS : 0;
  } catch {
    return 0;
  }
}

function isReal(clock: RingClock): boolean {
  return clock.mode === 'real' && Number.isFinite(clock.ringNowS);
}

/**
 * A ring's fixed offset from the epoch, in [0, one day): a hash of the seed times the ring's
 * day length (an hour-long day if the ring has none). Pure.
 */
export function ringOffsetS(spec: Pick<RingSpec, 'seed' | 'light'> | null | undefined): number {
  if (!spec || typeof spec !== 'object') return 0;
  const dayS = safeDayS(spec) || 3600;
  let lo = 0;
  let hi = 0;
  try {
    const seed = BigInt.asUintN(64, BigInt(spec.seed));
    lo = Number(seed & 0xffff_ffffn);
    hi = Number(seed >> 32n);
  } catch {
    // A spec without a usable seed gets no offset.
  }
  // murmur3's 32-bit finaliser over both halves: nearby seeds land far apart.
  let h = (lo ^ Math.imul(hi, 0x9e37_79b1)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85eb_ca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2_ae35) >>> 0;
  h = (h ^ (h >>> 16)) >>> 0;
  return (h / 0x1_0000_0000) * dayS;
}

/**
 * Ring time at the real moment `nowMs` (Unix milliseconds): seconds since 2026-01-01T00:00Z
 * plus the ring's own offset. Pure: the same on every machine and after every reload.
 */
export function ringTimeS(
  spec: Pick<RingSpec, 'seed' | 'light'> | null | undefined,
  nowMs: number,
): number {
  const ms = Number.isFinite(nowMs) ? nowMs : RING_EPOCH_MS;
  return (ms - RING_EPOCH_MS) / 1000 + ringOffsetS(spec);
}

/** The real moment (Unix milliseconds) at which a ring's time is `ringS`. Inverse of `ringTimeS`. */
export function realTimeMsOfRingTime(
  spec: Pick<RingSpec, 'seed' | 'light'> | null | undefined,
  ringS: number,
): number {
  return (ringS - ringOffsetS(spec)) * 1000 + RING_EPOCH_MS;
}

export function clockMode(clock: Clock): ClockMode {
  return isObject(clock) && isReal(clock) ? 'real' : 'free';
}

/** The time that counts. Ring time in `real` mode; `timeS` in `free` mode (there is no other). */
export function ringNowS(clock: Clock): number {
  if (!isObject(clock)) return 0;
  if (isReal(clock)) return clock.ringNowS as number;
  return Number.isFinite(clock.timeS) ? clock.timeS : 0;
}

/** True when `timeS` is a preview: not what ring time is right now. Always false in `free`. */
export function isPreviewing(clock: Clock): boolean {
  return isObject(clock) && isReal(clock) && clock.previewing === true;
}

function settle(clock: RingClock): void {
  const now = clock.ringNowS as number;
  const offset = Number.isFinite(clock.offsetS) ? (clock.offsetS as number) : 0;
  clock.offsetS = offset;
  const t = now + offset;
  if (Number.isFinite(t)) clock.timeS = t;
  clock.previewing = offset !== 0 || clock.scale !== 1;
}

/**
 * True when `prev` and `next` share the same ring identity and timing geometry for real-clock
 * anchoring. A same-seed class swap or lighting/geometry change alters `circumferenceM`,
 * `widthM`, `spinMps`, `dayLengthS`, or `ringOffsetS` and returns `false` so real time
 * re-anchors; only an identical (or structured-cloned) ring re-sent returns `true`.
 */
export function isSameRingForClock(
  prev:
    | (Pick<RingSpec, 'seed' | 'circumferenceM' | 'widthM' | 'spinMps' | 'light'> & {
        readonly ringClass?: RingSpec['ringClass'];
      })
    | null
    | undefined,
  next:
    | (Pick<RingSpec, 'seed' | 'circumferenceM' | 'widthM' | 'spinMps' | 'light'> & {
        readonly ringClass?: RingSpec['ringClass'];
      })
    | null
    | undefined,
): boolean {
  if (!prev || !next) return false;
  if (prev === next) return true;
  return (
    prev.seed === next.seed &&
    prev.ringClass === next.ringClass &&
    prev.circumferenceM === next.circumferenceM &&
    prev.widthM === next.widthM &&
    prev.spinMps === next.spinMps &&
    safeDayS(prev) === safeDayS(next) &&
    ringOffsetS(prev) === ringOffsetS(next)
  );
}

/**
 * Put the clock in `real` mode for this ring at the real moment `nowMs`. Any preview is
 * dropped: the clock shows now, at scale 1.
 */
export function enterRealTime(
  clock: Clock,
  spec: Pick<RingSpec, 'seed' | 'light'> | null | undefined,
  nowMs: number,
): void {
  if (!isObject(clock)) return;
  const c: RingClock = clock;
  c.mode = 'real';
  c.ringOffsetS = ringOffsetS(spec);
  c.ringNowS = ringTimeS(spec, nowMs);
  c.dayS = safeDayS(spec);
  c.offsetS = 0;
  c.scale = 1;
  settle(c);
}

/** Back to the free clock, keeping the time on show. The ring-time fields are removed. */
export function enterFreeTime(clock: Clock): void {
  if (!isObject(clock)) return;
  const c: RingClock = clock;
  delete c.mode;
  delete c.ringNowS;
  delete c.offsetS;
  delete c.previewing;
  delete c.ringOffsetS;
  delete c.dayS;
}

/**
 * Pull ticked ring time back to the real clock when it has drifted by more than
 * `toleranceS` (a hidden tab, a slept laptop, dropped ticks). The viewing offset is kept.
 * Returns true if it moved the clock. Ticks alone never read the real clock, so a replay
 * that records the `nowMs` values it was given is deterministic.
 */
export function syncRingClock(
  clock: Clock,
  nowMs: number,
  toleranceS: number = RING_SYNC_TOLERANCE_S,
): boolean {
  if (!isObject(clock) || !isReal(clock) || !Number.isFinite(nowMs)) return false;
  const offset = Number.isFinite(clock.ringOffsetS) ? (clock.ringOffsetS as number) : 0;
  const want = (nowMs - RING_EPOCH_MS) / 1000 + offset;
  if (Math.abs(want - (clock.ringNowS as number)) <= toleranceS) return false;
  clock.ringNowS = want;
  settle(clock);
  return true;
}

/** Leave the preview: no offset, scale 1, `timeS === ringNowS`. Does nothing in `free`. */
export function returnToNow(clock: Clock): void {
  if (!isObject(clock) || !isReal(clock)) return;
  clock.offsetS = 0;
  clock.scale = 1;
  settle(clock);
}

export function setTimeScale(clock: Clock, x: number): void {
  if (!clock || typeof clock !== 'object') return;
  clock.scale = Number.isFinite(x) ? Math.min(MAX_TIME_SCALE, Math.max(0, x)) : 1;
  if (isReal(clock)) settle(clock);
}

/**
 * `free`: the clock is set to `timeS`. `real`: the view jumps to `timeS` (a preview). Every
 * caller written before ring time asks for a time of day as seconds into the ring's first day
 * (`timeForT` in the page), which in ring time is months ago; so a time more than a day
 * behind now is taken as a time of day and moved forward by whole days to its next
 * occurrence, in `[now, now + one day)`. A time within a day of now, or ahead, is literal.
 */
export function setTime(clock: Clock, timeS: number): void {
  if (!clock || typeof clock !== 'object') return;
  if (!Number.isFinite(timeS)) return;
  if (isReal(clock)) {
    const c: RingClock = clock;
    const now = c.ringNowS as number;
    const dayS = Number.isFinite(c.dayS) ? (c.dayS as number) : 0;
    let t = timeS;
    if (dayS > 0 && t < now - dayS) t += Math.ceil((now - t) / dayS) * dayS;
    c.offsetS = t - now;
    settle(c);
    return;
  }
  clock.timeS = timeS;
}

export function advanceClock(clock: Clock, dtS: number): void {
  if (!clock || typeof clock !== 'object') return;
  if (!Number.isFinite(dtS) || dtS <= 0) return;
  if (isReal(clock)) {
    // Ring time runs at the real rate whatever the scale; the scale moves only the offset.
    const c: RingClock = clock;
    const scale = Number.isFinite(c.scale) && c.scale > 0 ? c.scale : 0;
    const now = (c.ringNowS as number) + dtS;
    if (!Number.isFinite(now)) return;
    c.ringNowS = now;
    if (scale !== 1) {
      const offset = (Number.isFinite(c.offsetS) ? (c.offsetS as number) : 0) + dtS * (scale - 1);
      if (Number.isFinite(offset)) c.offsetS = offset;
    }
    settle(c);
    return;
  }
  const scale = Number.isFinite(clock.scale) && clock.scale > 0 ? clock.scale : 0;
  if (scale === 0) return;
  const delta = dtS * scale;
  if (!Number.isFinite(delta)) return;
  const base = Number.isFinite(clock.timeS) ? clock.timeS : 0;
  const next = base + delta;
  if (Number.isFinite(next)) clock.timeS = next;
}
