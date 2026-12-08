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
  it('picks m, km and million km', () => {
    expect(formatLength(250)).toBe('250 m');
    expect(formatLength(1500)).toBe('1.5 km');
    expect(formatLength(1_000_000)).toBe('1,000 km');
    expect(formatLength(9.53e10)).toBe('95.3 million km');
    expect(formatLength(1.496e11)).toBe('150 million km');
    expect(formatLength(0)).toBe('0 m');
    expect(formatLength(-1250)).toBe('-1.25 km');
  });
});

describe('formatDuration', () => {
  it('picks s, min, h, days', () => {
    expect(formatDuration(45)).toBe('45 s');
    expect(formatDuration(90 * 60)).toBe('90 min');
    expect(formatDuration(30 * 3600)).toBe('30 h');
    expect(formatDuration(7.5 * 86400)).toBe('7.5 days');
    expect(formatDuration(0.0000123)).toBe('0.0000123 s');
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
});
