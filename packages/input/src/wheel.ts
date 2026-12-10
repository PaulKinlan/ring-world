// Wheel delta normalisation and rate limiting for fly speed (#163).
//
// Discrete mouse wheels send ~100 px per detent (4 notches = 1 decade in sim's fly camera,
// decision 2026-12-08-fly-camera-controls). macOS trackpads send 60–120 Hz streams of pixel
// deltas plus inertia totalling thousands of pixels per swipe, which jumped fly speed
// straight to 1,000 km/s.
//
// A per-event clamp plus a signed leaky-bucket limiter preserves discrete wheel notches and
// gentle trackpad adjustments while capping sustained swipes to a controllable rate, with
// immediate response on direction reversal and no jitter exploit.
import { SPEED_STEP } from './bindings.ts';

/** WheelEvent.deltaMode (0 = pixel, 1 = line, 2 = page) to nominal pixels. */
export const WHEEL_SCALE = [1, 16, 800] as const;

/** Maximum change one event or instant burst may contribute (one notch = 100 px). */
export const WHEEL_MAX_BURST_PX = SPEED_STEP;

/** Maximum sustained wheel rate in nominal pixels per ms (500 px/s = 5 notches/s = 1.25 decades/s). */
export const WHEEL_MAX_RATE_PX_PER_MS = 0.5;

export interface WheelLimiter {
  /**
   * Converts a DOM WheelEvent's `(deltaY, deltaMode, timeMs)` into a bounded `wheelAccum`
   * increment (positive = wheel rolled away from the player = faster).
   */
  apply(deltaY: number, deltaMode: number, timeMs: number): number;
  /** Resets the limiter window (e.g. on blur or stop). */
  reset(): void;
}

export function createWheelLimiter(
  maxBurstPx = WHEEL_MAX_BURST_PX,
  maxRatePxPerMs = WHEEL_MAX_RATE_PX_PER_MS,
): WheelLimiter {
  const burstPx = Number.isFinite(maxBurstPx) && maxBurstPx > 0 ? maxBurstPx : WHEEL_MAX_BURST_PX;
  const ratePxPerMs =
    Number.isFinite(maxRatePxPerMs) && maxRatePxPerMs >= 0
      ? maxRatePxPerMs
      : WHEEL_MAX_RATE_PX_PER_MS;
  let net = 0;
  let lastMs = Number.NaN;

  return {
    apply(deltaY: number, deltaMode: number, timeMs: number): number {
      if (!Number.isFinite(deltaY) || deltaY === 0) return 0;
      const scale =
        deltaMode === 0
          ? WHEEL_SCALE[0]
          : deltaMode === 1
            ? WHEEL_SCALE[1]
            : deltaMode === 2
              ? WHEEL_SCALE[2]
              : 1;
      // Positive = rolled away from the player (up), which means faster.
      const raw = Math.min(burstPx, Math.max(-burstPx, -deltaY * scale));
      if (raw === 0) return 0;

      if (Number.isFinite(timeMs)) {
        if (!Number.isNaN(lastMs) && timeMs > lastMs) {
          if (ratePxPerMs > 0) {
            const elapsed = timeMs - lastMs;
            const decay = Number.isFinite(elapsed)
              ? elapsed * ratePxPerMs
              : Number.POSITIVE_INFINITY;
            if (net > 0) net = Math.max(0, net - decay);
            else if (net < 0) net = Math.min(0, net + decay);
          }
        }
        if (Number.isNaN(lastMs) || timeMs > lastMs) lastMs = timeMs;
      }

      const next = Math.min(burstPx, Math.max(-burstPx, net + raw));
      const applied = next - net;
      net = next;
      return applied === 0 ? 0 : applied;
    },
    reset(): void {
      net = 0;
      lastMs = Number.NaN;
    },
  };
}
