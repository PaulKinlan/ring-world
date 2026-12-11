// One-off saved-timestamp epoch normalization between the legacy `free` sim clock
// (small timestamps near day 0) and real ring time (`ringNowS`, ~3e7 s since 2026-01-01Z).
// See `docs/decisions/2026-12-11-ring-time-saved-timestamps.md` and issue #5080.
import type { Clock } from '../core/types.ts';
import { clockMode, ringNowS } from './clock.ts';

/**
 * Threshold separating legacy free-clock timestamps (seconds into the first few days)
 * from real ring-time timestamps (`ringTimeS` >= ~1.5e7 s from mid-2026 onward, ~3e7 s in Dec 2026).
 * 10,000,000 s (~115.7 days) sits cleanly above multi-week free-clock tests and well below real time.
 */
export const RING_REAL_TIME_STAMP_THRESHOLD_S = 10_000_000;

/**
 * Computes the additive timestamp shift (seconds) to apply when loading a saved snapshot
 * under `clock`, anchoring the newest saved stamp to `ringNowS(clock)` only when crossing
 * between the `free` epoch (`< 1e7`) and the `real` ring-time epoch (`>= 1e7`).
 *
 * Returns `0` whenever the snapshot and `clock` are already in the same epoch (including
 * all normal `free -> free` and `real -> real` loads), leaving timestamps untouched.
 */
export function computeSimTimestampShiftS(stamps: Iterable<number>, clock: Clock): number {
  const mode = clockMode(clock);
  const nowS = ringNowS(clock);
  if (!Number.isFinite(nowS)) return 0;

  let maxStampS = Number.NEGATIVE_INFINITY;
  for (const s of stamps) {
    if (Number.isFinite(s) && s > maxStampS) {
      maxStampS = s;
    }
  }
  if (!Number.isFinite(maxStampS)) return 0;

  // Legacy free-clock save opened in real ring time: anchor newest stamp to `nowS` (age 0).
  if (
    mode === 'real' &&
    nowS >= RING_REAL_TIME_STAMP_THRESHOLD_S &&
    maxStampS < RING_REAL_TIME_STAMP_THRESHOLD_S
  ) {
    return nowS - maxStampS;
  }

  // Real ring-time save opened back in free-clock mode: anchor newest stamp to `nowS`
  // so saved items do not appear months in the future (breaking recharge / aging).
  if (
    mode === 'free' &&
    nowS < RING_REAL_TIME_STAMP_THRESHOLD_S &&
    maxStampS >= RING_REAL_TIME_STAMP_THRESHOLD_S
  ) {
    return nowS - maxStampS;
  }

  return 0;
}

/** Applies a shift computed by `computeSimTimestampShiftS`, clamping to non-negative finite seconds. */
export function shiftSimTimestamp(stampS: number, shiftS: number): number {
  if (!Number.isFinite(stampS) || shiftS === 0) return stampS;
  const shifted = stampS + shiftS;
  if (!Number.isFinite(shifted) || shifted <= 0) return 0;
  return shifted;
}
