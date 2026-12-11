import { describe, expect, it } from 'vitest';
import {
  CALM_HOLD_MS,
  CRITICAL_HOLD_MS,
  type PressureHistorySample,
  pressureAdvice,
  SERIOUS_HOLD_MS,
} from './advice.ts';

describe('pressureAdvice (Design 45)', () => {
  it('returns 0 when history is empty, non-finite, or below every threshold', () => {
    expect(pressureAdvice([], 10_000)).toBe(0);
    expect(pressureAdvice([{ state: 'serious', at: 0 }], Number.NaN)).toBe(0);
    expect(pressureAdvice([{ state: 'serious', at: 1 }], SERIOUS_HOLD_MS)).toBe(0);
    expect(pressureAdvice([{ state: 'critical', at: 1 }], CRITICAL_HOLD_MS)).toBe(0);
    expect(pressureAdvice([{ state: 'nominal', at: 1 }], CALM_HOLD_MS)).toBe(0);
    expect(pressureAdvice([{ state: 'fair', at: 1 }], CALM_HOLD_MS)).toBe(0);
  });

  it('returns -1 after 10 s of sustained serious pressure', () => {
    const history: PressureHistorySample[] = [
      { state: 'nominal', at: 0 },
      { state: 'serious', at: 5_000 },
    ];
    expect(pressureAdvice(history, 14_999)).toBe(0);
    expect(pressureAdvice(history, 15_000)).toBe(-1);
    expect(pressureAdvice(history, 25_000)).toBe(-1);
  });

  it('returns -2 after 3 s of sustained critical pressure, or -1 if escalated past 10 s total heavy load', () => {
    const quickCritical: PressureHistorySample[] = [
      { state: 'fair', at: 1_000 },
      { state: 'critical', at: 4_000 },
    ];
    expect(pressureAdvice(quickCritical, 6_999)).toBe(0);
    expect(pressureAdvice(quickCritical, 7_000)).toBe(-2);

    // 9 s of serious + 1.5 s of critical = 10.5 s >= serious threshold, < 3 s critical threshold
    const escalated: PressureHistorySample[] = [
      { state: 'serious', at: 0 },
      { state: 'critical', at: 9_000 },
    ];
    expect(pressureAdvice(escalated, 10_500)).toBe(-1);
    expect(pressureAdvice(escalated, 12_000)).toBe(-2);
  });

  it('returns +1 only after 60 s of sustained nominal or fair calm', () => {
    const history: PressureHistorySample[] = [
      { state: 'serious', at: 0 },
      { state: 'fair', at: 10_000 },
      { state: 'nominal', at: 35_000 },
      { state: 'fair', at: 55_000 },
    ];
    expect(pressureAdvice(history, 69_999)).toBe(0);
    expect(pressureAdvice(history, 70_000)).toBe(1);
  });

  it('resets streaks when calm briefly drops to serious/critical so 60 s calm must restart', () => {
    const interrupted: PressureHistorySample[] = [
      { state: 'nominal', at: 0 },
      { state: 'serious', at: 40_000 },
      { state: 'nominal', at: 42_000 },
    ];
    expect(pressureAdvice(interrupted, 99_000)).toBe(0);
    expect(pressureAdvice(interrupted, 101_999)).toBe(0);
    expect(pressureAdvice(interrupted, 102_000)).toBe(1);
  });

  it('never oscillates or misfires across fast or mid-length square-wave signals', () => {
    const squareWave: PressureHistorySample[] = [];
    for (let t = 0; t < 240_000; t += 2_000) {
      squareWave.push({ state: (t / 2_000) % 2 === 0 ? 'critical' : 'nominal', at: t });
      expect(pressureAdvice(squareWave, t + 1_999)).toBe(0);
    }

    const mediumWave: PressureHistorySample[] = [];
    for (let t = 0; t < 300_000; t += 9_000) {
      mediumWave.push({ state: (t / 9_000) % 2 === 0 ? 'serious' : 'fair', at: t });
      expect(pressureAdvice(mediumWave, t + 8_999)).toBe(0);
    }
  });

  it('handles dense 1 Hz samples, unsorted timestamps, and malformed/future entries safely', () => {
    const denseSerious: PressureHistorySample[] = [];
    for (let s = 0; s <= 10; s++) {
      denseSerious.push({ state: 'serious', at: s * 1_000 });
    }
    expect(pressureAdvice(denseSerious, 9_999)).toBe(0);
    expect(pressureAdvice(denseSerious, 10_000)).toBe(-1);

    const unsortedAndBad: PressureHistorySample[] = [
      { state: 'nominal', at: Number.NaN },
      { state: 'bogus' as 'nominal', at: 500 },
      { state: 'nominal', at: 50_000 },
      { state: 'critical', at: 1_000 },
      { state: 'serious', at: 1_000 },
    ];
    expect(pressureAdvice(unsortedAndBad, 4_000)).toBe(0);
    expect(pressureAdvice(unsortedAndBad, 11_000)).toBe(-1);
    expect(pressureAdvice(unsortedAndBad, 60_000)).toBe(0);
    expect(pressureAdvice(unsortedAndBad, 110_000)).toBe(1);
  });
});
