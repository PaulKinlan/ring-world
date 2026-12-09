// Game time: float64 seconds since the ring's epoch. Time scale changes how fast game time
// runs (for day/night, seasons), never how fast the player moves.
import type { Clock } from '../core/types.ts';

/** 100,000x: a 30-hour day passes in about a second. */
export const MAX_TIME_SCALE = 100_000;

export function setTimeScale(clock: Clock, x: number): void {
  if (!clock || typeof clock !== 'object') return;
  clock.scale = Number.isFinite(x) ? Math.min(MAX_TIME_SCALE, Math.max(0, x)) : 1;
}

export function setTime(clock: Clock, timeS: number): void {
  if (!clock || typeof clock !== 'object') return;
  if (Number.isFinite(timeS)) clock.timeS = timeS;
}

export function advanceClock(clock: Clock, dtS: number): void {
  if (!clock || typeof clock !== 'object') return;
  if (!Number.isFinite(dtS) || dtS <= 0) return;
  const scale = Number.isFinite(clock.scale) && clock.scale > 0 ? clock.scale : 0;
  if (scale === 0) return;
  const delta = dtS * scale;
  if (!Number.isFinite(delta)) return;
  const base = Number.isFinite(clock.timeS) ? clock.timeS : 0;
  const next = base + delta;
  if (Number.isFinite(next)) clock.timeS = next;
}
