import { INPUT_BUTTONS } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { createTapLatch, TAP_LATCH_MS } from './tap-latch.ts';

describe('createTapLatch', () => {
  it('latches fast discrete taps for the remaining window and clears on expiry', () => {
    const latch = createTapLatch(4, 25);
    const down = [false, false, false, false];
    const isDown = (i: number) => down[i] ?? false;

    down[0] = true;
    latch.onPress(0, INPUT_BUTTONS.survey, 100, 500);
    // Released 4 ms later -> 21 ms remaining on wall clock now = 504.
    down[0] = false;
    expect(latch.onRelease(0, INPUT_BUTTONS.survey, 104, 504)).toBe(true);
    expect(latch.apply(0, isDown, 504)).toBe(INPUT_BUTTONS.survey);
    expect(latch.apply(0, isDown, 524)).toBe(INPUT_BUTTONS.survey);
    expect(latch.nextExpiry()).toBe(525);
    // At expiry, apply prunes it cleanly.
    expect(latch.apply(0, isDown, 525)).toBe(0);
    expect(latch.hasActive()).toBe(false);
    expect(latch.nextExpiry()).toBe(Number.POSITIVE_INFINITY);
  });

  it('clears immediately without latching when held >= latchMs', () => {
    const latch = createTapLatch(4, TAP_LATCH_MS);
    latch.onPress(0, INPUT_BUTTONS.flyToggle, 0, 1000);
    expect(latch.onRelease(0, INPUT_BUTTONS.flyToggle, TAP_LATCH_MS, 1000)).toBe(false);
    expect(latch.hasActive()).toBe(false);
    expect(latch.nextExpiry()).toBe(Number.POSITIVE_INFINITY);
  });

  it('never latches continuous actions like run or crouch', () => {
    const latch = createTapLatch(4, 25);
    latch.onPress(0, INPUT_BUTTONS.run, 10, 100);
    expect(latch.onRelease(0, INPUT_BUTTONS.run, 11, 101)).toBe(false);
    latch.onPress(1, INPUT_BUTTONS.crouch, 10, 100);
    expect(latch.onRelease(1, INPUT_BUTTONS.crouch, 11, 101)).toBe(false);
    expect(latch.hasActive()).toBe(false);
  });

  it('inserts a sim-observable low gap when re-pressed and held before latch expiry', () => {
    const latch = createTapLatch(4, 25);
    const down = [false, false, false, false];
    const isDown = (i: number) => down[i] ?? false;

    // F down at 0 ms, up at 1 ms -> latched until 25 ms.
    down[0] = true;
    latch.onPress(0, INPUT_BUTTONS.flyToggle, 0, 0);
    down[0] = false;
    expect(latch.onRelease(0, INPUT_BUTTONS.flyToggle, 1, 1)).toBe(true);
    expect(latch.apply(0, isDown, 10)).toBe(INPUT_BUTTONS.flyToggle);

    // Re-pressed at 20 ms and held: stays high until 25 ms, drops LOW for 25..50 ms, then rises HIGH at 50 ms.
    down[0] = true;
    latch.onPress(0, INPUT_BUTTONS.flyToggle, 20, 20);
    expect(latch.apply(INPUT_BUTTONS.flyToggle, isDown, 20)).toBe(INPUT_BUTTONS.flyToggle);

    // At 25 ms -> forced LOW gap (25..50 ms) even though physically held, guaranteeing a falling edge.
    expect(latch.apply(INPUT_BUTTONS.flyToggle, isDown, 25)).toBe(0);
    expect(latch.nextExpiry()).toBe(50);
    expect(latch.apply(INPUT_BUTTONS.flyToggle, isDown, 49)).toBe(0);

    // At 50 ms -> gap ends, returns to IDLE with bit HIGH (second rising edge!).
    expect(latch.apply(INPUT_BUTTONS.flyToggle, isDown, 50)).toBe(INPUT_BUTTONS.flyToggle);
    expect(latch.hasActive()).toBe(false);

    // Releasing after holding >= 25 ms from 50 ms clears immediately.
    down[0] = false;
    expect(latch.onRelease(0, INPUT_BUTTONS.flyToggle, 80, 80)).toBe(false);
  });

  it('delivers both taps with a low gap when double-tapped quickly', () => {
    const latch = createTapLatch(4, 25);
    const isDown = () => false;

    // Tap 1: 0..1 ms (latched 1..25 ms).
    latch.onPress(0, INPUT_BUTTONS.survey, 0, 0);
    latch.onRelease(0, INPUT_BUTTONS.survey, 1, 1);
    // Tap 2: 10..11 ms while Tap 1 is still latched.
    latch.onPress(0, INPUT_BUTTONS.survey, 10, 10);
    expect(latch.onRelease(0, INPUT_BUTTONS.survey, 11, 11)).toBe(true);

    expect(latch.apply(0, isDown, 20)).toBe(INPUT_BUTTONS.survey); // tap 1
    expect(latch.apply(0, isDown, 25)).toBe(0); // forced low gap 25..50
    expect(latch.apply(0, isDown, 49)).toBe(0);
    expect(latch.apply(0, isDown, 50)).toBe(INPUT_BUTTONS.survey); // tap 2 pulse 50..75
    expect(latch.apply(0, isDown, 74)).toBe(INPUT_BUTTONS.survey);
    expect(latch.apply(0, isDown, 75)).toBe(0); // idle
    expect(latch.hasActive()).toBe(false);
  });

  it('tracks multiple overlapping discrete taps independently and expires in order', () => {
    const latch = createTapLatch(4, 25);
    const isDown = () => false;
    latch.onPress(0, INPUT_BUTTONS.survey, 100, 100);
    latch.onRelease(0, INPUT_BUTTONS.survey, 100, 100); // expires at 125
    latch.onPress(1, INPUT_BUTTONS.jump, 110, 110);
    latch.onRelease(1, INPUT_BUTTONS.jump, 110, 110); // expires at 135

    expect(latch.apply(0, isDown, 115)).toBe(INPUT_BUTTONS.survey | INPUT_BUTTONS.jump);
    expect(latch.nextExpiry()).toBe(125);
    expect(latch.apply(0, isDown, 125)).toBe(INPUT_BUTTONS.jump);
    expect(latch.nextExpiry()).toBe(135);
    expect(latch.apply(0, isDown, 135)).toBe(0);
    expect(latch.nextExpiry()).toBe(Number.POSITIVE_INFINITY);
  });

  it('clears all phases on reset() and supports latchMs = 0', () => {
    const latch = createTapLatch(4, 25);
    const isDown = () => false;
    latch.onPress(0, INPUT_BUTTONS.survey, 100, 100);
    latch.onRelease(0, INPUT_BUTTONS.survey, 100, 100);
    latch.onPress(0, INPUT_BUTTONS.survey, 105, 105);
    latch.reset();
    expect(latch.hasActive()).toBe(false);
    expect(latch.apply(0, isDown, 106)).toBe(0);
    expect(latch.nextExpiry()).toBe(Number.POSITIVE_INFINITY);

    const disabled = createTapLatch(4, 0);
    disabled.onPress(0, INPUT_BUTTONS.jump, 100, 100);
    expect(disabled.onRelease(0, INPUT_BUTTONS.jump, 100, 100)).toBe(false);
    expect(disabled.hasActive()).toBe(false);
  });
});
