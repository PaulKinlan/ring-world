import { INPUT_BUTTONS } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { createTapLatch, TAP_LATCH_MS } from './tap-latch.ts';

describe('createTapLatch', () => {
  it('latches fast discrete taps for the remaining window and clears on expiry', () => {
    const latch = createTapLatch(4, 25);
    latch.onPress(0, INPUT_BUTTONS.survey, 100);
    // Released 4 ms later -> 21 ms remaining on wall clock now = 500.
    expect(latch.onRelease(0, INPUT_BUTTONS.survey, 104, 500)).toBe(true);
    expect(latch.activeMask(500)).toBe(INPUT_BUTTONS.survey);
    expect(latch.activeMask(520)).toBe(INPUT_BUTTONS.survey);
    expect(latch.nextExpiry()).toBe(521);
    // At expiry, activeMask prunes it cleanly.
    expect(latch.activeMask(521)).toBe(0);
    expect(latch.nextExpiry()).toBe(Number.POSITIVE_INFINITY);
  });

  it('clears immediately without latching when held >= latchMs', () => {
    const latch = createTapLatch(4, TAP_LATCH_MS);
    latch.onPress(0, INPUT_BUTTONS.flyToggle, 0);
    expect(latch.onRelease(0, INPUT_BUTTONS.flyToggle, TAP_LATCH_MS, 1000)).toBe(false);
    expect(latch.activeMask(1000)).toBe(0);
    expect(latch.nextExpiry()).toBe(Number.POSITIVE_INFINITY);
  });

  it('never latches continuous actions like run or crouch', () => {
    const latch = createTapLatch(4, 25);
    latch.onPress(0, INPUT_BUTTONS.run, 10);
    expect(latch.onRelease(0, INPUT_BUTTONS.run, 11, 100)).toBe(false);
    latch.onPress(1, INPUT_BUTTONS.crouch, 10);
    expect(latch.onRelease(1, INPUT_BUTTONS.crouch, 11, 100)).toBe(false);
    expect(latch.activeMask(100)).toBe(0);
  });

  it('tracks multiple overlapping discrete taps independently and expires in order', () => {
    const latch = createTapLatch(4, 25);
    latch.onPress(0, INPUT_BUTTONS.survey, 100);
    latch.onRelease(0, INPUT_BUTTONS.survey, 100, 100); // expires at 125
    latch.onPress(1, INPUT_BUTTONS.jump, 110);
    latch.onRelease(1, INPUT_BUTTONS.jump, 110, 110); // expires at 135

    expect(latch.activeMask(115)).toBe(INPUT_BUTTONS.survey | INPUT_BUTTONS.jump);
    expect(latch.nextExpiry()).toBe(125);
    expect(latch.activeMask(125)).toBe(INPUT_BUTTONS.jump);
    expect(latch.nextExpiry()).toBe(135);
    expect(latch.activeMask(135)).toBe(0);
    expect(latch.nextExpiry()).toBe(Number.POSITIVE_INFINITY);
  });

  it('clears an active latch on re-press and on reset()', () => {
    const latch = createTapLatch(4, 25);
    latch.onPress(0, INPUT_BUTTONS.survey, 100);
    latch.onRelease(0, INPUT_BUTTONS.survey, 100, 100);
    expect(latch.activeMask(105)).toBe(INPUT_BUTTONS.survey);

    // Re-pressing clears the pending latch (held state owns the bit now).
    latch.onPress(0, INPUT_BUTTONS.survey, 105);
    expect(latch.activeMask(105)).toBe(0);

    latch.onRelease(0, INPUT_BUTTONS.survey, 106, 106);
    expect(latch.activeMask(106)).toBe(INPUT_BUTTONS.survey);
    latch.reset();
    expect(latch.activeMask(106)).toBe(0);
    expect(latch.nextExpiry()).toBe(Number.POSITIVE_INFINITY);
  });

  it('supports latchMs = 0 to disable latching', () => {
    const latch = createTapLatch(4, 0);
    latch.onPress(0, INPUT_BUTTONS.jump, 100);
    expect(latch.onRelease(0, INPUT_BUTTONS.jump, 100, 100)).toBe(false);
    expect(latch.activeMask(100)).toBe(0);
  });
});
