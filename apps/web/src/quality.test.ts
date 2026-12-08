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

  it('returns CSS-equivalent resize dimensions so Renderer.resize (width * dpr) hits exact capped pixels', () => {
    // 2x Retina at high quality: uncapped, Renderer.resize produces exact devicePixelContentBoxSize.
    const retinaHigh = scaledCanvasSize(800, 600, 2, 'high', {
      inlineSize: 1601,
      blockSize: 1200,
    });
    expect(retinaHigh).toEqual({ width: 800.5, height: 600, dpr: 2 });
    expect(Math.round(retinaHigh.width * retinaHigh.dpr)).toBe(1601);
    expect(Math.round(retinaHigh.height * retinaHigh.dpr)).toBe(1200);

    // 3x mobile display at high quality: capped to 2x (Renderer.resize -> 1600x1200).
    const mobileHigh = scaledCanvasSize(800, 600, 3, 'high', {
      inlineSize: 2400,
      blockSize: 1800,
    });
    expect(mobileHigh).toEqual({ width: 800, height: 600, dpr: 2 });
    expect(Math.round(mobileHigh.width * mobileHigh.dpr)).toBe(1600);
    expect(Math.round(mobileHigh.height * mobileHigh.dpr)).toBe(1200);

    // 2x laptop display at low quality: capped to 1.5x (Renderer.resize -> 1200x900).
    const laptopLow = scaledCanvasSize(800, 600, 2, 'low', {
      inlineSize: 1600,
      blockSize: 1200,
    });
    expect(laptopLow).toEqual({ width: 800, height: 600, dpr: 1.5 });
    expect(Math.round(laptopLow.width * laptopLow.dpr)).toBe(1200);
    expect(Math.round(laptopLow.height * laptopLow.dpr)).toBe(900);

    // Fallback when devicePixelContentBoxSize is unavailable.
    const fallbackLow = scaledCanvasSize(800, 600, 3, 'low');
    expect(fallbackLow).toEqual({ width: 800, height: 600, dpr: 1.5 });
    expect(Math.round(fallbackLow.width * fallbackLow.dpr)).toBe(1200);
    expect(Math.round(fallbackLow.height * fallbackLow.dpr)).toBe(900);
  });
});
