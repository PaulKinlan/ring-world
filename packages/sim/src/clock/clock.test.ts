import { describe, expect, it } from 'vitest';
import { createWorld } from '../core/world.ts';
import { advanceClock, MAX_TIME_SCALE, setTime, setTimeScale } from './clock.ts';
import { system } from './system.ts';

describe('clock', () => {
  it('advances game time by dt times the scale', () => {
    const c = { timeS: 0, scale: 1 };
    for (let i = 0; i < 60; i++) advanceClock(c, 1 / 60);
    expect(c.timeS).toBeCloseTo(1, 12);
    setTimeScale(c, 1000);
    for (let i = 0; i < 60; i++) advanceClock(c, 1 / 60);
    expect(c.timeS).toBeCloseTo(1001, 9);
  });

  it('clamps the scale to 0..100,000 and pauses at 0', () => {
    const c = { timeS: 5, scale: 1 };
    setTimeScale(c, 1e9);
    expect(c.scale).toBe(MAX_TIME_SCALE);
    setTimeScale(c, -3);
    expect(c.scale).toBe(0);
    advanceClock(c, 1);
    expect(c.timeS).toBe(5);
    setTimeScale(c, Number.NaN);
    expect(c.scale).toBe(1);
  });

  it('setTime jumps and keeps float64 precision far from zero', () => {
    const c = { timeS: 0, scale: 1 };
    setTime(c, 3.15e9); // a century
    advanceClock(c, 1 / 60);
    expect(c.timeS - 3.15e9).toBeCloseTo(1 / 60, 5);
    setTime(c, Number.POSITIVE_INFINITY);
    expect(Number.isFinite(c.timeS)).toBe(true);
  });

  it('the clock system runs first', () => {
    const w = createWorld();
    system.tick(w, 0.5);
    expect(system.order).toBe(0);
    expect(w.clock.timeS).toBe(0.5);
  });

  it('ignores non-finite and non-positive dtS in advanceClock (#581)', () => {
    const c = { timeS: 12, scale: 1 };
    advanceClock(c, Number.NaN);
    advanceClock(c, Number.POSITIVE_INFINITY);
    advanceClock(c, -1);
    advanceClock(c, 0);
    expect(c.timeS).toBe(12);
  });

  it('guards non-finite/negative scale and float64 overflow in advanceClock (#1812)', () => {
    const c = { timeS: 10, scale: Number.NaN };
    advanceClock(c, 1);
    expect(c.timeS).toBe(10);

    c.scale = -5;
    advanceClock(c, 1);
    expect(c.timeS).toBe(10);

    c.timeS = 1e308;
    c.scale = MAX_TIME_SCALE;
    advanceClock(c, 1e305);
    expect(Number.isFinite(c.timeS)).toBe(true);
    expect(c.timeS).toBe(1e308);
  });

  it('handles non-object clock, +/-Infinity bounds, and -0 scale safely', () => {
    expect(() =>
      setTimeScale(null as unknown as { timeS: number; scale: number }, 2),
    ).not.toThrow();
    expect(() => setTime(null as unknown as { timeS: number; scale: number }, 10)).not.toThrow();
    expect(() =>
      advanceClock(null as unknown as { timeS: number; scale: number }, 1),
    ).not.toThrow();

    const c = { timeS: 42, scale: 1 };
    setTimeScale(c, Number.POSITIVE_INFINITY);
    expect(c.scale).toBe(1);
    setTimeScale(c, -0);
    expect(Object.is(c.scale, 0)).toBe(true);
    setTime(c, Number.NEGATIVE_INFINITY);
    expect(c.timeS).toBe(42);
  });
});
