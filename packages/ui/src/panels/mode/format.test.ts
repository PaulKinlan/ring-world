import { describe, expect, it } from 'vitest';
import {
  clampFlySpeedLog10,
  DEFAULT_FLY_SPEED_LOG10,
  formatModeAltitude,
  formatModeReadout,
  formatModeSpeed,
  stepFlySpeedLog10,
} from './format.ts';

describe('mode panel readout formatters (#250)', () => {
  it('formats speeds deterministically without 1000 m/s rounding glitches', () => {
    expect(formatModeSpeed(Number.NaN)).toBe('0 m/s');
    expect(formatModeSpeed(-5)).toBe('0 m/s');
    expect(formatModeSpeed(0)).toBe('0 m/s');
    expect(formatModeSpeed(42.4)).toBe('42 m/s');
    expect(formatModeSpeed(999.6)).toBe('1.0 km/s');
    expect(formatModeSpeed(1_500)).toBe('1.5 km/s');
    expect(formatModeSpeed(9_960)).toBe('10 km/s');
    expect(formatModeSpeed(1_000_000)).toBe('1,000 km/s');
  });

  it('formats altitudes cleanly across negatives, zero, metres, and kilometres', () => {
    expect(formatModeAltitude(Number.POSITIVE_INFINITY)).toBe('0 m');
    expect(formatModeAltitude(-0.2)).toBe('0 m');
    expect(formatModeAltitude(-14.2)).toBe('-14 m');
    expect(formatModeAltitude(1.65)).toBe('2 m');
    expect(formatModeAltitude(180)).toBe('180 m');
    expect(formatModeAltitude(999.7)).toBe('1.0 km');
    expect(formatModeAltitude(24_540)).toBe('24.5 km');
    expect(formatModeAltitude(99_960)).toBe('100 km');
    expect(formatModeAltitude(-2_500)).toBe('-2.5 km');
  });

  it('builds compact inline readouts for walk and fly modes', () => {
    expect(formatModeReadout({ mode: 'walk' })).toBe('');
    expect(formatModeReadout({ mode: 'walk', sector: 'bar-ba' })).toBe('bar-ba');
    expect(formatModeReadout({ mode: 'walk', altitudeM: 1.7 })).toBe('h 2 m');
    expect(formatModeReadout({ mode: 'walk', sector: 'bar-ba', altitudeM: 1.7 })).toBe(
      'bar-ba · 2 m',
    );
    expect(formatModeReadout({ mode: 'fly', speedMps: 42, altitudeM: 180, sector: 'bar-ba' })).toBe(
      '42 m/s · h 180 m · bar-ba',
    );
    // The unboosted target stays visible both at hover and under Shift.
    expect(formatModeReadout({ mode: 'fly', speedMps: 100, flySpeedLog10: 1 })).toBe(
      'Target 10 m/s · 100 m/s',
    );
    expect(
      formatModeReadout({ mode: 'fly', speedMps: 0, flySpeedLog10: 4, altitudeM: 24_500 }),
    ).toBe('Target 10 km/s · h 24.5 km');
    expect(formatModeReadout({ mode: 'fly', speedMps: 0, altitudeM: 50 })).toBe('0 m/s · h 50 m');
  });

  it('clamps and steps fly speed log10 exponents across [0, 6]', () => {
    expect(clampFlySpeedLog10(Number.NaN)).toBe(DEFAULT_FLY_SPEED_LOG10);
    expect(clampFlySpeedLog10(-3)).toBe(0);
    expect(clampFlySpeedLog10(9)).toBe(6);
    expect(stepFlySpeedLog10(null, 1)).toBe(DEFAULT_FLY_SPEED_LOG10 + 1);
    expect(stepFlySpeedLog10(0, -1)).toBe(0);
    expect(stepFlySpeedLog10(6, 1)).toBe(6);
    expect(stepFlySpeedLog10(2, 1)).toBe(3);
    expect(stepFlySpeedLog10(2, -1)).toBe(1);
    expect(stepFlySpeedLog10(4, Number.NaN as unknown as 1)).toBe(4);
    expect(stepFlySpeedLog10(undefined as unknown as null, 1)).toBe(DEFAULT_FLY_SPEED_LOG10 + 1);
  });

  it('bounds extreme finite speed/altitude formatting and strips control chars / malformed readout inputs', () => {
    expect(formatModeSpeed(1e308).length).toBeLessThan(24);
    expect(formatModeAltitude(1e308).length).toBeLessThan(24);
    expect(formatModeAltitude(-1e308).startsWith('-')).toBe(true);
    expect(formatModeReadout(null as unknown as Parameters<typeof formatModeReadout>[0])).toBe('');
    expect(
      formatModeReadout({
        mode: 'walk',
        sector: `bar\u0000\u001b-ba\u007f${'x'.repeat(80)}`,
      }),
    ).toBe(`bar-ba${'x'.repeat(42)}`);
    expect(
      formatModeReadout({
        mode: 'walk',
        sector: 42 as unknown as string,
        altitudeM: 10,
      }),
    ).toBe('h 10 m');

    // Normalizes -0 in clampFlySpeedLog10, rejects arrays/prototype-inherited inputs, and truncates surrogate pairs safely.
    expect(Object.is(clampFlySpeedLog10(-0), 0)).toBe(true);
    expect(
      formatModeReadout(
        Object.assign([], { mode: 'walk', sector: 'arr' }) as unknown as Parameters<
          typeof formatModeReadout
        >[0],
      ),
    ).toBe('');
    expect(
      formatModeReadout(
        Object.create({ mode: 'walk', sector: 'proto', altitudeM: 50 }) as Parameters<
          typeof formatModeReadout
        >[0],
      ),
    ).toBe('');
    const emojiSector = formatModeReadout({ mode: 'walk', sector: `${'a'.repeat(47)}🪐tail` });
    expect(emojiSector.length).toBe(47);
  });
});
