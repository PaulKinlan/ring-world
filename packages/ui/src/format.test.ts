import { describe, expect, it } from 'vitest';
import {
  formatBytes,
  formatDayClock,
  formatDuration,
  formatGravity,
  formatLength,
  formatMs,
  formatScale,
  scaleToSlider,
  sliderToScale,
} from './format.ts';

describe('formatLength', () => {
  it('picks m, km and million km and preserves decimal half-expand rounding', () => {
    expect(formatLength(250)).toBe('250 m');
    expect(formatLength(1500)).toBe('1.5 km');
    expect(formatLength(1_000_000)).toBe('1,000 km');
    expect(formatLength(9.53e10)).toBe('95.3 million km');
    expect(formatLength(1.496e11)).toBe('150 million km');
    expect(formatLength(1.005)).toBe('1.01 m');
    expect(formatLength(999.5)).toBe('1,000 m');
    expect(formatLength(0)).toBe('0 m');
    expect(formatLength(-1250)).toBe('-1.25 km');
    expect(formatLength(-1.005)).toBe('-1.01 m');
  });
});

describe('formatDuration', () => {
  it('picks s, min, h, days and matches Intl.NumberFormat boundary rounding', () => {
    expect(formatDuration(45)).toBe('45 s');
    expect(formatDuration(90 * 60)).toBe('90 min');
    expect(formatDuration(30 * 3600)).toBe('30 h');
    expect(formatDuration(7.5 * 86400)).toBe('7.5 days');
    expect(formatDuration(2.675)).toBe('2.68 s');
    expect(formatDuration(0.09995)).toBe('0.1 s');
    expect(formatDuration(0.0001005)).toBe('0.000101 s');
    expect(formatDuration(0.0000123)).toBe('0.0000123 s');
  });

  it('matches Intl.NumberFormat(en, maximumSignificantDigits:3) across boundary values', () => {
    const intl = new Intl.NumberFormat('en', { maximumSignificantDigits: 3 });
    for (const v of [
      0.0001, 0.0001004, 0.0001005, 0.0009995, 0.009995, 0.09995, 0.9995, 1.005, 1.225, 1.235,
      1.245, 2.675, 9.995, 99.95, 999.4, 999.5, 1004, 1005, 1234, 1235, 1245, -1.005, -2.675,
    ]) {
      if (Math.abs(v) < 1000) {
        expect(formatLength(v)).toBe(`${intl.format(v)} m`);
      } else {
        expect(formatLength(v * 1000)).toBe(`${intl.format(v)} km`);
      }
    }
  });
});

describe('small formats', () => {
  it('formats gravity, scale, ms and bytes', () => {
    expect(formatGravity(0.98123)).toBe('0.98 g');
    expect(formatScale(0)).toBe('paused');
    expect(formatScale(1)).toBe('×1');
    expect(formatScale(2.5)).toBe('×2.5');
    expect(formatScale(100_000)).toBe('×100,000');
    expect(formatMs(0.123)).toBe('0.12 ms');
    expect(formatMs(16.66)).toBe('16.7 ms');
    expect(formatMs(-0)).toBe('0.00 ms');
    expect(formatMs(-16.66)).toBe('-16.7 ms');
    expect(formatMs(-2.345)).toBe('-2.35 ms');
    expect(formatBytes(5_300_000)).toBe('5.3 MB');
    expect(formatBytes(2.5e9)).toBe('2.50 GB');
  });

  it('shows the day fraction as a 24-hour clock', () => {
    expect(formatDayClock(0)).toBe('00:00');
    expect(formatDayClock(0.5)).toBe('12:00');
    expect(formatDayClock(0.75)).toBe('18:00');
    expect(formatDayClock(0.9999)).toBe('00:00');
    expect(formatDayClock(-0.25)).toBe('18:00');
  });
});

describe('speed slider', () => {
  it('covers 1x to 100,000x on snapped steps', () => {
    expect(sliderToScale(0)).toBe(1);
    expect(sliderToScale(5)).toBe(100_000);
    expect(sliderToScale(Math.log10(2.4))).toBe(2.5);
    expect(sliderToScale(Math.log10(480))).toBe(500);
    expect(sliderToScale(Math.log10(9000))).toBe(10_000);
  });

  it('round-trips through the slider position', () => {
    for (const x of [1, 2.5, 5, 10, 250, 1000, 50_000, 100_000]) {
      expect(sliderToScale(scaleToSlider(x))).toBe(x);
    }
  });

  it('handles NaN, Infinity, and out-of-range values safely (#580)', () => {
    expect(formatLength(Number.NaN)).toBe('—');
    expect(formatLength(Number.POSITIVE_INFINITY)).toBe('—');
    expect(formatDuration(Number.NaN)).toBe('—');
    expect(formatGravity(Number.NaN)).toBe('—');
    expect(formatScale(Number.NaN)).toBe('paused');
    expect(formatScale(Number.POSITIVE_INFINITY)).toBe('paused');
    expect(formatScale(-5)).toBe('paused');
    expect(formatDayClock(Number.NaN)).toBe('00:00');
    expect(formatDayClock(Number.POSITIVE_INFINITY)).toBe('00:00');
    expect(formatMs(Number.NaN)).toBe('—');
    expect(formatBytes(Number.NaN)).toBe('—');
    expect(formatBytes(-100)).toBe('0.0 MB');
    expect(sliderToScale(Number.NaN)).toBe(1);
    expect(sliderToScale(Number.POSITIVE_INFINITY)).toBe(1);
    expect(sliderToScale(-2)).toBe(1);
    expect(sliderToScale(99)).toBe(100_000);
    expect(scaleToSlider(Number.NaN)).toBe(0);
    expect(scaleToSlider(-10)).toBe(0);
    expect(scaleToSlider(Number.POSITIVE_INFINITY)).toBe(0);
  });

  it('eliminates -0, tiny negative rounding -0.00, and exponent artifacts across extreme inputs', () => {
    expect(formatLength(-0)).toBe('0 m');
    expect(formatLength(-5e-324)).not.toBe('-0 m');
    expect(formatDuration(-0)).toBe('0 s');
    expect(formatDuration(-5e-324)).not.toBe('-0 s');
    expect(formatGravity(-0.001)).toBe('0 g');
    expect(formatGravity(-0)).toBe('0 g');
    expect(formatScale(-0)).toBe('paused');
    expect(formatMs(-0)).toBe('0.00 ms');
    expect(formatMs(-0.001)).toBe('0.00 ms');
    expect(formatMs(-50)).toBe('-50.0 ms');
    expect(formatMs(Number.NEGATIVE_INFINITY)).toBe('—');
    expect(formatBytes(-0)).toBe('0.0 MB');
    expect(formatBytes(1e22)).not.toContain('e+');
    expect(formatGravity(1e25)).not.toContain('e+');
  });
});
