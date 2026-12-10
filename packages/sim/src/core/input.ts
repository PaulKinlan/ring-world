import type { TickInput } from './types.ts';

/** Monotonic wrapping uint32 discrete press-counter fields on `InputState`. */
export type PressCounterKey = 'jumpPresses' | 'flyTogglePresses' | 'surveyPresses';

/**
 * Number of discrete button presses between `input.prev` and `input.cur`.
 *
 * Uses the wrapping `uint32` monotonic counter from `InputSnapshot` whenever it advances so
 * fast sub-tick taps and multiple taps inside one 60 Hz interval are preserved without
 * latching `buttons`. When the counter is unchanged, falls back to the `buttons` rising edge
 * so direct `stepWorld` callers and fixtures that populate only bitmasks still trigger once
 * without double-counting real `@arcward/input` snapshots (which update both fields atomically
 * in the same write).
 */
export function discretePressCount(
  input: TickInput,
  bit: number,
  counter: PressCounterKey,
): number {
  if (!input?.cur || !input.prev) return 0;
  const curCount = input.cur[counter];
  const prevCount = input.prev[counter];
  if (Number.isFinite(curCount) && Number.isFinite(prevCount)) {
    const delta = (curCount - prevCount) >>> 0;
    if (delta > 0) return delta;
  }
  return (input.cur.buttons & bit) !== 0 && (input.prev.buttons & bit) === 0 ? 1 : 0;
}
