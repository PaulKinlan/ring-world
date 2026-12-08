// Discrete tap latch for edge-triggered actions (issue #230).
//
// `InputSnapshot.buttons` is a level-triggered bitmask polled by the sim worker at 60 Hz
// (16.67 ms/tick). Fast key/mouse/pad taps (< 16.7 ms) for discrete edge actions (`survey`,
// `flyToggle`, `jump`) can press and release between two ticks and be missed completely.
//
// `createTapLatch` uses a per-action 3-phase state machine (IDLE -> LATCHED -> GAP) backed by
// fixed-size typed arrays (zero hot-path allocations):
// - A fast release (`heldMs < latchMs`) enters LATCHED, holding the bit high for the remaining
//   window so at least one 60 Hz sim tick observes it.
// - A re-press while LATCHED queues the second press; once the first latch expires, the action
//   enters GAP (forced LOW for `latchMs`) so sim observes a clean falling edge before the second
//   rising edge (either held or pulsed for `latchMs` if also released quickly).
// - Holds lasting `>= latchMs` clear immediately on release with zero timer overhead.
// - Continuous actions (`run`, `crouch`) and axes are never latched.
import { INPUT_BUTTONS } from '@arcward/core';

/** Default minimum pulse and inter-tap gap duration (ms, ~1.5 sim ticks at 60 Hz). */
export const TAP_LATCH_MS = 25;

/** Button bits that represent discrete edge-triggered actions and should be tap-latched. */
export const DISCRETE_BUTTON_MASK =
  INPUT_BUTTONS.jump | INPUT_BUTTONS.flyToggle | INPUT_BUTTONS.survey;

const PHASE_IDLE = 0;
const PHASE_LATCHED = 1;
const PHASE_GAP = 2;

export interface TapLatch {
  /**
   * Record that action `index` (button bit `bit`) transitioned from released to pressed.
   * `clockMs` measures physical hold duration; `nowMs` is the wall clock for latch expiry.
   */
  onPress(index: number, bit: number, clockMs: number, nowMs?: number): void;
  /**
   * Record that action `index` transitioned from pressed to released.
   * Returns true if the action remains in an active latch/gap phase requiring a timer.
   */
  onRelease(index: number, bit: number, clockMs: number, nowMs?: number): boolean;
  /** True while at least one discrete action has an active latch or inter-tap gap. */
  hasActive(): boolean;
  /**
   * Advance expired phases up to `nowMs` and apply active LATCHED (force high) / GAP (force low)
   * overrides onto `buttons`.
   */
  apply(buttons: number, isDown: (index: number) => boolean, nowMs: number): number;
  /** Earliest active phase expiry timestamp in `nowMs` coordinates, or `Infinity` when idle. */
  nextExpiry(): number;
  /** Immediately clear all latches, queued taps, and press timestamps (blur, hidden, rebind, stop). */
  reset(): void;
}

export function createTapLatch(actionCount: number, latchMs = TAP_LATCH_MS): TapLatch {
  const minHoldMs = Math.max(0, latchMs);
  const phase = new Uint8Array(actionCount);
  const queued = new Uint8Array(actionCount);
  const pressedAt = new Float64Array(actionCount);
  const until = new Float64Array(actionCount);
  const bits = new Int32Array(actionCount);
  let activeCount = 0;

  pressedAt.fill(Number.NEGATIVE_INFINITY);

  function advance(index: number, isDown: boolean, nowMs: number): void {
    const p = phase[index] ?? PHASE_IDLE;
    if (p === PHASE_IDLE || (until[index] ?? 0) > nowMs) return;

    if (p === PHASE_LATCHED) {
      if ((queued[index] ?? 0) !== 0) {
        // First pulse finished; force a sim-observable low gap before the queued second press.
        phase[index] = PHASE_GAP;
        until[index] = nowMs + minHoldMs;
      } else {
        phase[index] = PHASE_IDLE;
        until[index] = 0;
        activeCount--;
      }
      return;
    }

    // PHASE_GAP finished: deliver the queued second press.
    queued[index] = 0;
    if (isDown) {
      // Still physically held: return to IDLE and treat `nowMs` as the new press start.
      phase[index] = PHASE_IDLE;
      until[index] = 0;
      pressedAt[index] = nowMs;
      activeCount--;
    } else {
      // Already released during the latch/gap: emit the queued tap as a full pulse.
      phase[index] = PHASE_LATCHED;
      until[index] = nowMs + minHoldMs;
    }
  }

  return {
    onPress(index: number, bit: number, clockMs: number, nowMs = clockMs): void {
      if (minHoldMs <= 0 || (bit & DISCRETE_BUTTON_MASK) === 0) return;
      bits[index] = bit;
      if ((phase[index] ?? PHASE_IDLE) !== PHASE_IDLE && (until[index] ?? 0) <= nowMs) {
        advance(index, false, nowMs);
      }
      if ((phase[index] ?? PHASE_IDLE) === PHASE_IDLE) {
        pressedAt[index] = clockMs;
      } else {
        queued[index] = 1;
      }
    },

    onRelease(index: number, bit: number, clockMs: number, nowMs = clockMs): boolean {
      if (minHoldMs <= 0 || (bit & DISCRETE_BUTTON_MASK) === 0) return false;
      if ((phase[index] ?? PHASE_IDLE) !== PHASE_IDLE && (until[index] ?? 0) <= nowMs) {
        advance(index, true, nowMs);
      }
      if ((phase[index] ?? PHASE_IDLE) !== PHASE_IDLE) {
        // Still finishing an earlier latch or low gap; `queued` preserves any second press.
        return true;
      }
      const start = pressedAt[index] ?? Number.NEGATIVE_INFINITY;
      pressedAt[index] = Number.NEGATIVE_INFINITY;
      const heldMs = Number.isFinite(start) ? Math.max(0, clockMs - start) : minHoldMs;
      const remaining = minHoldMs - heldMs;
      if (remaining <= 0) return false;
      phase[index] = PHASE_LATCHED;
      until[index] = nowMs + remaining;
      bits[index] = bit;
      activeCount++;
      return true;
    },

    hasActive(): boolean {
      return activeCount > 0;
    },

    apply(buttons: number, isDown: (index: number) => boolean, nowMs: number): number {
      if (activeCount === 0) return buttons;
      let out = buttons;
      for (let i = 0; i < actionCount; i++) {
        let p = phase[i] ?? PHASE_IDLE;
        if (p === PHASE_IDLE) continue;
        if ((until[i] ?? 0) <= nowMs) {
          advance(i, isDown(i), nowMs);
          p = phase[i] ?? PHASE_IDLE;
        }
        const bit = bits[i] ?? 0;
        if (p === PHASE_LATCHED) out |= bit;
        else if (p === PHASE_GAP) out &= ~bit;
      }
      return out;
    },

    nextExpiry(): number {
      if (activeCount === 0) return Number.POSITIVE_INFINITY;
      let earliest = Number.POSITIVE_INFINITY;
      for (let i = 0; i < actionCount; i++) {
        if ((phase[i] ?? PHASE_IDLE) === PHASE_IDLE) continue;
        const u = until[i] ?? 0;
        if (u < earliest) earliest = u;
      }
      return earliest;
    },

    reset(): void {
      phase.fill(PHASE_IDLE);
      queued.fill(0);
      pressedAt.fill(Number.NEGATIVE_INFINITY);
      until.fill(0);
      bits.fill(0);
      activeCount = 0;
    },
  };
}
