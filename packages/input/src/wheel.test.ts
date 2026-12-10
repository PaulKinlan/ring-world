import { describe, expect, it } from 'vitest';
import { SPEED_STEP } from './bindings.ts';
import { createWheelLimiter, WHEEL_MAX_BURST_PX, WHEEL_MAX_RATE_PX_PER_MS } from './wheel.ts';

describe('wheel limiter', () => {
  it('preserves discrete mouse wheel notches at normal scroll cadence', () => {
    const w = createWheelLimiter();
    let total = 0;
    // 4 clicks of -100 px spaced 250 ms apart -> 4 full notches (1 decade).
    for (let i = 0; i < 4; i++) {
      total += w.apply(-100, 0, i * 250);
    }
    expect(total).toBe(4 * SPEED_STEP);
  });

  it('preserves gentle trackpad scrolling unmodified', () => {
    const w = createWheelLimiter();
    let total = 0;
    // 30 frames at 16 ms with gentle 4 px/frame (= 250 px/s < 500 px/s cap).
    for (let i = 0; i < 30; i++) {
      total += w.apply(-4, 0, i * 16);
    }
    expect(total).toBeCloseTo(120, 9);
  });

  it('caps a fast macOS trackpad swipe + inertia instead of jumping to 1,000 km/s', () => {
    const w = createWheelLimiter();
    let total = 0;
    // 50 events at 16 ms (~0.8 s) of -120 px each = 6,000 px raw (15 decades without limiter).
    for (let i = 0; i < 50; i++) {
      total += w.apply(-120, 0, i * 16);
    }
    // Bounded to at most 1 burst notch + rate * elapsed (~492 px ≈ 4.9 notches ≈ 1.2 decades).
    const maxExpected = WHEEL_MAX_BURST_PX + WHEEL_MAX_RATE_PX_PER_MS * (49 * 16);
    expect(total).toBeCloseTo(maxExpected, 6);
    expect(total).toBeLessThan(600);
  });

  it('clamps single large pixel or page-mode events to one notch', () => {
    const w = createWheelLimiter();
    expect(w.apply(-800, 0, 0)).toBe(WHEEL_MAX_BURST_PX);
    w.reset();
    expect(w.apply(1, 2, 0)).toBe(-WHEEL_MAX_BURST_PX); // deltaMode=2 (page = 800 px)
  });

  it('reverses direction immediately and cannot be exploited by 1 px jitter', () => {
    const w = createWheelLimiter();
    expect(w.apply(-100, 0, 0)).toBe(100);
    // Immediate reversal in the same millisecond works cleanly.
    expect(w.apply(3, 1, 0)).toBe(-48); // 3 lines * 16 px = 48 px
    // Jitter exploit test: after saturating at +100, alternating -1 and +100 at dt=0 nets +100.
    w.reset();
    let sum = 0;
    sum += w.apply(-100, 0, 100);
    for (let i = 0; i < 20; i++) {
      sum += w.apply(1, 0, 100);
      sum += w.apply(-100, 0, 100);
    }
    expect(sum).toBe(100);
  });

  it('handles zero, non-finite deltas, and non-monotonic timestamps safely', () => {
    const w = createWheelLimiter();
    expect(w.apply(0, 0, 10)).toBe(0);
    expect(w.apply(Number.NaN, 0, 10)).toBe(0);
    expect(w.apply(Number.POSITIVE_INFINITY, 0, 10)).toBe(0);
    expect(w.apply(-100, 0, 100)).toBe(100);
    // Out-of-order earlier timestamp does not grant negative decay or move the clock backwards.
    expect(w.apply(-100, 0, 50)).toBe(0);
    expect(w.apply(-100, 0, 100)).toBe(0);
  });

  it('falls back to valid defaults when maxBurstPx or maxRatePxPerMs are invalid (#740)', () => {
    for (const badBurst of [0, -10, Number.NaN, Number.POSITIVE_INFINITY]) {
      const w = createWheelLimiter(badBurst, 0.5);
      expect(w.apply(-100, 0, 0)).toBe(WHEEL_MAX_BURST_PX);
    }
    for (const badRate of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const w = createWheelLimiter(100, badRate);
      expect(w.apply(-100, 0, 0)).toBe(100);
      expect(w.apply(-100, 0, 200)).toBe(100);
    }
  });

  it('guards zero-rate Infinity*0 NaN decay on extreme timestamps and non-standard deltaMode (#1040)', () => {
    const w = createWheelLimiter(100, 0);
    expect(w.apply(-50, 0, -1e308)).toBe(50);
    // timeMs - lastMs overflows to Infinity; with rate=0 this must stay finite (not Infinity*0=NaN).
    const next = w.apply(-25, 0, 1e308);
    expect(Number.isFinite(next)).toBe(true);
    expect(next).toBe(25);
    expect(w.apply(-10, 'toString' as unknown as number, 1e308)).toBe(10);
  });

  it('decays across valid negative timestamps without returning -0', () => {
    const w = createWheelLimiter(100, 0.5);
    expect(w.apply(-100, 0, -500)).toBe(100);
    // Out-of-order earlier negative timestamp must not grant decay or move clock backwards.
    expect(Object.is(w.apply(-100, 0, -600), 0)).toBe(true);
    // 200 ms elapsed from -500 to -300 decays the full 100 px burst at 0.5 px/ms.
    expect(w.apply(-100, 0, -300)).toBe(100);
  });
});
