import { describe, expect, it } from 'vitest';
import { formatBackingResolution } from './quality.ts';

describe('perf-hud quality readout formatting (#300)', () => {
  it('formats integer backing resolution and quality tier cleanly', () => {
    expect(formatBackingResolution({ quality: 'high', width: 1920, height: 1080, dpr: 2 })).toBe(
      '1920×1080 · high',
    );
    expect(
      formatBackingResolution({ quality: 'low', width: 1440.4, height: 809.6, dpr: 1.5 }),
    ).toBe('1440×810 · low');
  });

  it('falls back to tier label when dimensions are not yet known, and empty when absent', () => {
    expect(formatBackingResolution({ quality: 'low', width: 0, height: 0, dpr: 1.5 })).toBe('low');
    expect(
      formatBackingResolution({ quality: 'high', width: Number.NaN, height: 1080, dpr: 1 }),
    ).toBe('high');
    expect(formatBackingResolution(null)).toBe('');
    expect(formatBackingResolution(undefined)).toBe('');
    expect(
      formatBackingResolution([] as unknown as Parameters<typeof formatBackingResolution>[0]),
    ).toBe('');
    expect(
      formatBackingResolution({
        quality: 'high\u0000\u001b' as unknown as 'high',
        width: 1280,
        height: 720,
        dpr: 1,
      }),
    ).toBe('1280×720 · high');
    expect(
      formatBackingResolution({
        quality: 42 as unknown as 'high',
        width: 1280,
        height: 720,
        dpr: 1,
      }),
    ).toBe('1280×720');

    // Prototype-inherited quality/dimensions must not leak into the readout.
    expect(
      formatBackingResolution(
        Object.create({ quality: 'high', width: 1920, height: 1080, dpr: 2 }),
      ),
    ).toBe('');
  });
});
