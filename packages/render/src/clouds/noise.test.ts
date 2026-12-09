import { describe, expect, it } from 'vitest';
import {
  archCloudAt,
  remapWeatherCoverage,
  WEATHER_PERIOD_M,
  weatherAtStandIn,
  weatherSeedFromRing,
  wrapPeriod,
} from './wgsl-common.ts';

describe('clouds stand-in weather and arch helper', () => {
  it('wraps negative and great-ring coordinates cleanly into [0, period)', () => {
    expect(wrapPeriod(0, WEATHER_PERIOD_M)).toBe(0);
    expect(wrapPeriod(-1, WEATHER_PERIOD_M)).toBe(WEATHER_PERIOD_M - 1);
    expect(wrapPeriod(WEATHER_PERIOD_M * 3 + 1234.5, WEATHER_PERIOD_M)).toBeCloseTo(1234.5, 6);
    const greatS = 6e12;
    const wrapped = wrapPeriod(greatS, WEATHER_PERIOD_M);
    expect(wrapped).toBeGreaterThanOrEqual(0);
    expect(wrapped).toBeLessThan(WEATHER_PERIOD_M);
  });

  it('derives deterministic 32-bit unsigned seeds from bigint ring seeds', () => {
    const a = weatherSeedFromRing(0x1234_5678_9abc_def0n);
    const b = weatherSeedFromRing(0x1234_5678_9abc_def0n);
    const c = weatherSeedFromRing(0x1234_5678_9abc_def1n);
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(Number.isInteger(a) && a >= 0 && a <= 0xffff_ffff).toBe(true);
  });

  it('remapWeatherCoverage is exact at endpoints and monotonically non-decreasing in both axes', () => {
    const steps = 64;
    for (let i = 0; i <= steps; i++) {
      const f = i / steps;
      expect(remapWeatherCoverage(0, f)).toBe(0);
      expect(remapWeatherCoverage(1, f)).toBe(1);
    }
    for (let i = 0; i <= steps; i++) {
      const f = i / steps;
      let prev = -1;
      for (let j = 0; j <= steps; j++) {
        const v = remapWeatherCoverage(j / steps, f);
        expect(v).toBeGreaterThanOrEqual(prev);
        prev = v;
      }
    }
    for (let j = 0; j <= steps; j++) {
      const c = j / steps;
      let prev = -1;
      for (let i = 0; i <= steps; i++) {
        const v = remapWeatherCoverage(c, i / steps);
        expect(v).toBeGreaterThanOrEqual(prev);
        prev = v;
      }
    }
  });

  it('weatherAtStandIn tiles seamlessly across WEATHER_PERIOD_M and shifts cleanly with wind', () => {
    const seed = 42;
    const base = weatherAtStandIn(12_340, -5_670, 800, -300, 0.45, seed);
    const shiftedPeriod = weatherAtStandIn(
      12_340 + WEATHER_PERIOD_M * 4,
      -5_670 - WEATHER_PERIOD_M * 2,
      800,
      -300,
      0.45,
      seed,
    );
    expect(shiftedPeriod.coverage).toBeCloseTo(base.coverage, 10);
    expect(shiftedPeriod.cloudType).toBeCloseTo(base.cloudType, 10);
    expect(shiftedPeriod.densityScale).toBeCloseTo(base.densityScale, 10);

    const movedWind = weatherAtStandIn(11_340, -5_170, 1_800, -800, 0.45, seed);
    expect(movedWind.coverage).toBeCloseTo(base.coverage, 10);
    expect(movedWind.cloudType).toBeCloseTo(base.cloudType, 10);
    expect(movedWind.densityScale).toBeCloseTo(base.densityScale, 10);
  });

  it('weatherAtStandIn spans both clear gaps and cloudy patches at mid coverage', () => {
    let minCov = 1;
    let maxCov = 0;
    let sumCov = 0;
    const n = 24;
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const s = weatherAtStandIn(
          (x / n) * WEATHER_PERIOD_M,
          (y / n) * WEATHER_PERIOD_M,
          0,
          0,
          0.5,
          1337,
        );
        expect(s.coverage).toBeGreaterThanOrEqual(0);
        expect(s.coverage).toBeLessThanOrEqual(1);
        expect(s.cloudType).toBeGreaterThanOrEqual(0);
        expect(s.cloudType).toBeLessThanOrEqual(1);
        expect(s.densityScale).toBeGreaterThanOrEqual(0.75);
        expect(s.densityScale).toBeLessThanOrEqual(1);
        minCov = Math.min(minCov, s.coverage);
        maxCov = Math.max(maxCov, s.coverage);
        sumCov += s.coverage;
      }
    }
    const mean = sumCov / (n * n);
    expect(minCov).toBeLessThan(0.15);
    expect(maxCov).toBeGreaterThan(0.75);
    expect(mean).toBeGreaterThan(0.15);
    expect(mean).toBeLessThan(0.85);
  });

  it('archCloudAt tracks the same weather function and dims at night or eclipse', () => {
    const day = archCloudAt(
      40_000,
      20_000,
      0,
      0,
      0.85,
      1,
      99,
      0.8,
      1,
      [1, 0.9, 0.8],
      [0.2, 0.4, 1],
    );
    const night = archCloudAt(
      40_000,
      20_000,
      0,
      0,
      0.85,
      1,
      99,
      -0.3,
      0,
      [1, 0.9, 0.8],
      [0.2, 0.4, 1],
    );
    const clear = archCloudAt(40_000, 20_000, 0, 0, 0, 1, 99, 0.8, 1, [1, 0.9, 0.8], [0.2, 0.4, 1]);
    expect(clear.cover).toBe(0);
    expect(day.cover).toBeGreaterThan(0.5);
    expect(day.cover).toBeCloseTo(night.cover, 10);
    expect(day.color[0]).toBeGreaterThan(night.color[0] * 5);
    expect(day.color[1]).toBeGreaterThan(night.color[1] * 5);
  });

  it('guards non-finite and non-positive inputs in wrapPeriod, weatherAtStandIn, and archCloudAt (#984)', () => {
    expect(wrapPeriod(Number.NaN, WEATHER_PERIOD_M)).toBe(0);
    expect(wrapPeriod(Number.POSITIVE_INFINITY, WEATHER_PERIOD_M)).toBe(0);
    expect(wrapPeriod(100, 0)).toBe(0);
    expect(wrapPeriod(100, -10)).toBe(0);
    expect(wrapPeriod(100, Number.NaN)).toBe(0);
    expect(Object.is(wrapPeriod(-WEATHER_PERIOD_M, WEATHER_PERIOD_M), 0)).toBe(true);

    const w = weatherAtStandIn(Number.NaN, Number.POSITIVE_INFINITY, Number.NaN, 0, 0.5, 42);
    expect(Number.isFinite(w.coverage)).toBe(true);
    expect(Number.isFinite(w.cloudType)).toBe(true);
    expect(Number.isFinite(w.densityScale)).toBe(true);

    const arch = archCloudAt(
      Number.NaN,
      0,
      0,
      0,
      0.5,
      Number.NaN,
      42,
      Number.NaN,
      Number.NaN,
      [Number.NaN, 1, 1],
      [1, Number.NaN, 1],
    );
    expect(Number.isFinite(arch.cover)).toBe(true);
    expect(arch.color.every((c) => Number.isFinite(c))).toBe(true);
  });
});
