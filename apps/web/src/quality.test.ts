import { describe, expect, it } from 'vitest';
import {
  effectiveDpr,
  MAX_DPR_HIGH,
  MAX_DPR_LOW,
  parseQualityParam,
  resolveQuality,
  scaledCanvasSize,
} from './quality.ts';

describe('quality and DPR capping', () => {
  it('parses ?q=low|high case-insensitively and ignores invalid values', () => {
    expect(parseQualityParam('')).toBeUndefined();
    expect(parseQualityParam('?t=0.5')).toBeUndefined();
    expect(parseQualityParam('?q=low')).toBe('low');
    expect(parseQualityParam('?t=0.5&q=HIGH')).toBe('high');
    expect(parseQualityParam('?q=medium')).toBeUndefined();
    expect(parseQualityParam('?q=')).toBeUndefined();
  });

  it('resolves quality from override, URL param, or default high', () => {
    expect(resolveQuality('')).toEqual({ quality: 'high' });
    expect(resolveQuality('?q=low')).toEqual({ quality: 'low', urlParam: 'low' });
    expect(resolveQuality('?q=high')).toEqual({ quality: 'high', urlParam: 'high' });
    expect(resolveQuality('?q=low', 'high')).toEqual({ quality: 'high', urlParam: 'low' });
    expect(resolveQuality('', 'low')).toEqual({ quality: 'low' });
  });

  it('caps DPR cleanly for high and low tiers and guards invalid inputs', () => {
    expect(effectiveDpr(1, 'high')).toBe(1);
    expect(effectiveDpr(1.5, 'high')).toBe(1.5);
    expect(effectiveDpr(2, 'high')).toBe(MAX_DPR_HIGH);
    expect(effectiveDpr(3, 'high')).toBe(MAX_DPR_HIGH);

    expect(effectiveDpr(1, 'low')).toBe(1);
    expect(effectiveDpr(1.25, 'low')).toBe(1.25);
    expect(effectiveDpr(2, 'low')).toBe(MAX_DPR_LOW);
    expect(effectiveDpr(3, 'low')).toBe(MAX_DPR_LOW);

    expect(effectiveDpr(0, 'high')).toBe(1);
    expect(effectiveDpr(-2, 'low')).toBe(1);
    expect(effectiveDpr(Number.NaN, 'high')).toBe(1);
    expect(effectiveDpr(undefined, 'high')).toBe(1);
  });

  it('scales canvas size proportionally when DPR is capped and keeps deviceBox exact when uncapped', () => {
    // 2x Retina at high quality: uncapped, uses exact devicePixelContentBoxSize.
    expect(scaledCanvasSize(800, 600, 2, 'high', { inlineSize: 1601, blockSize: 1200 })).toEqual({
      width: 1601,
      height: 1200,
      dpr: 2,
    });

    // 3x mobile display at high quality: capped to 2x (scales 2400x1800 -> 1600x1200).
    expect(scaledCanvasSize(800, 600, 3, 'high', { inlineSize: 2400, blockSize: 1800 })).toEqual({
      width: 1600,
      height: 1200,
      dpr: 2,
    });

    // 2x laptop display at low quality: capped to 1.5x (scales 1600x1200 -> 1200x900).
    expect(scaledCanvasSize(800, 600, 2, 'low', { inlineSize: 1600, blockSize: 1200 })).toEqual({
      width: 1200,
      height: 900,
      dpr: 1.5,
    });

    // Fallback when devicePixelContentBoxSize is unavailable.
    expect(scaledCanvasSize(800, 600, 3, 'low')).toEqual({ width: 1200, height: 900, dpr: 1.5 });
    expect(scaledCanvasSize(0, 0, 2, 'low')).toEqual({ width: 0, height: 0, dpr: 1.5 });
  });
});
