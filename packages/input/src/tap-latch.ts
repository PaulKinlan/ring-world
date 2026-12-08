// Discrete tap latch for edge-triggered actions (issue #230).
//
// `InputSnapshot.buttons` is a level-triggered bitmask polled by the sim worker at 60 Hz
// (16.67 ms/tick). Fast key/mouse/pad taps (< 16.7 ms) for discrete edge actions (`survey`,
// `flyToggle`, `jump`) can press and release between two ticks and be missed completely.
//
// `createTapLatch` holds a discrete action's button bit high for at least `latchMs` (default
// 25 ms, ~1.5 ticks) from the moment it was pressed. Holds lasting `>= latchMs` clear
// immediately on release with zero timer overhead. Continuous actions (`run`, `crouch`) and
// axes are never latched.
import { INPUT_BUTTONS } from '@arcward/core';

/** Default minimum pulse duration (ms) for discrete button taps (~1.5 sim ticks at 60 Hz). */
export const TAP_LATCH_MS = 25;

/** Button bits that represent discrete edge-triggered actions and should be tap-latched. */
export const DISCRETE_BUTTON_MASK =
  INPUT_BUTTONS.jump | INPUT_BUTTONS.flyToggle | INPUT_BUTTONS.survey;

export interface TapLatch {
  /** Record that action `index` (with button bit `bit`) transitioned from released to pressed at `eventTimeMs`. */
  onPress(index: number, bit: number, eventTimeMs: number): void;
  /**
   * Record that action `index` transitioned from pressed to released at `eventTimeMs` (wall clock `nowMs`).
   * Returns true if the action's button bit remains latched beyond release.
   */
  onRelease(index: number, bit: number, eventTimeMs: number, nowMs: number): boolean;
  /** True while at least one discrete action has a pending tap latch. */
  hasActive(): boolean;
  /**
   * Clear any latches whose expiry `<= nowMs` and return the currently active latched button mask.
   */
  activeMask(nowMs: number): number;
  /** Earliest active expiry timestamp in `nowMs` coordinates, or `Infinity` if nothing is latched. */
  nextExpiry(): number;
  /** Immediately clear all latches and press timestamps (on blur, hidden, setBindings, stop). */
  reset(): void;
}

export function createTapLatch(actionCount: number, latchMs = TAP_LATCH_MS): TapLatch {
  const minHoldMs = Math.max(0, latchMs);
  const pressedAt = new Float64Array(actionCount);
  const latchedUntil = new Float64Array(actionCount);
  const latchedBits = new Int32Array(actionCount);
  let activeCount = 0;

  pressedAt.fill(Number.NEGATIVE_INFINITY);

  return {
    onPress(index: number, bit: number, eventTimeMs: number): void {
      if ((bit & DISCRETE_BUTTON_MASK) === 0) return;
      pressedAt[index] = eventTimeMs;
      if ((latchedUntil[index] ?? 0) > 0) {
        latchedUntil[index] = 0;
        latchedBits[index] = 0;
        activeCount--;
      }
    },

    onRelease(index: number, bit: number, eventTimeMs: number, nowMs: number): boolean {
      if (minHoldMs <= 0 || (bit & DISCRETE_BUTTON_MASK) === 0) return false;
      const start = pressedAt[index] ?? Number.NEGATIVE_INFINITY;
      pressedAt[index] = Number.NEGATIVE_INFINITY;
      const heldMs = Number.isFinite(start) ? Math.max(0, eventTimeMs - start) : minHoldMs;
      const remaining = minHoldMs - heldMs;
      if (remaining <= 0) return false;
      if ((latchedUntil[index] ?? 0) <= 0) activeCount++;
      latchedUntil[index] = nowMs + remaining;
      latchedBits[index] = bit;
      return true;
    },

    hasActive(): boolean {
      return activeCount > 0;
    },

    activeMask(nowMs: number): number {
      if (activeCount === 0) return 0;
      let mask = 0;
      for (let i = 0; i < actionCount; i++) {
        const until = latchedUntil[i] ?? 0;
        if (until <= 0) continue;
        if (until <= nowMs) {
          latchedUntil[i] = 0;
          latchedBits[i] = 0;
          activeCount--;
        } else {
          mask |= latchedBits[i] ?? 0;
        }
      }
      return mask;
    },

    nextExpiry(): number {
      if (activeCount === 0) return Number.POSITIVE_INFINITY;
      let earliest = Number.POSITIVE_INFINITY;
      for (let i = 0; i < actionCount; i++) {
        const until = latchedUntil[i] ?? 0;
        if (until > 0 && until < earliest) earliest = until;
      }
      return earliest;
    },

    reset(): void {
      pressedAt.fill(Number.NEGATIVE_INFINITY);
      latchedUntil.fill(0);
      latchedBits.fill(0);
      activeCount = 0;
    },
  };
}
