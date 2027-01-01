import { describe, expect, it } from 'vitest';
import {
  parseTierHeavyRecord,
  RENDER_DYNRES_EVENT,
  RENDER_TIER_HEAVY_EVENT,
  shouldEngageLowTierGovernor,
  shouldStepDownPresetOnTierHeavy,
} from './four-tier-quality/runtime.ts';
import {
  backingCanvasSize,
  backingCanvasSizeForPreset,
  detectDefaultQualityPreset,
  effectiveDpr,
  effectiveDprForPreset,
  loadSavedQualityPreset,
  MAX_DPR_HIGH,
  MAX_DPR_LOW,
  nextQualityPresetUrlParam,
  nextQualityUrlParam,
  parseQualityParam,
  parseQualityPresetParam,
  QUALITY_PRESET_BASE,
  QUALITY_PRESET_MAX_DPR,
  QUALITY_PRESET_STORAGE_KEY,
  resolveQuality,
  resolveQualityPresetStart,
  saveQualityPreset,
  scaledCanvasSize,
  startQuality,
  stepDownQualityPreset,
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

  it('ignores mismatched 1x devicePixelContentBoxSize under CDP/DevTools DPR emulation (#243)', () => {
    // 1280x800 at emulated rawDpr = 3 with host 1x deviceBox (1280x800).
    const desktopHigh = scaledCanvasSize(1280, 800, 3, 'high', {
      inlineSize: 1280,
      blockSize: 800,
    });
    expect(desktopHigh).toEqual({ width: 1280, height: 800, dpr: 2 });
    expect(Math.round(desktopHigh.width * desktopHigh.dpr)).toBe(2560);
    expect(Math.round(desktopHigh.height * desktopHigh.dpr)).toBe(1600);

    const desktopLow = scaledCanvasSize(1280, 800, 3, 'low', {
      inlineSize: 1280,
      blockSize: 800,
    });
    expect(desktopLow).toEqual({ width: 1280, height: 800, dpr: 1.5 });
    expect(Math.round(desktopLow.width * desktopLow.dpr)).toBe(1920);
    expect(Math.round(desktopLow.height * desktopLow.dpr)).toBe(1200);

    // 1280x800 at emulated rawDpr = 2 with host 1x deviceBox (1280x800).
    const desktop2x = scaledCanvasSize(1280, 800, 2, 'high', {
      inlineSize: 1280,
      blockSize: 800,
    });
    expect(desktop2x).toEqual({ width: 1280, height: 800, dpr: 2 });
    expect(Math.round(desktop2x.width * desktop2x.dpr)).toBe(2560);
    expect(Math.round(desktop2x.height * desktop2x.dpr)).toBe(1600);

    // 390x844 mobile viewport at emulated rawDpr = 3 with host 1x deviceBox (390x844).
    const mobileHigh = scaledCanvasSize(390, 844, 3, 'high', {
      inlineSize: 390,
      blockSize: 844,
    });
    expect(mobileHigh).toEqual({ width: 390, height: 844, dpr: 2 });
    expect(Math.round(mobileHigh.width * mobileHigh.dpr)).toBe(780);
    expect(Math.round(mobileHigh.height * mobileHigh.dpr)).toBe(1688);

    const mobileLow = scaledCanvasSize(390, 844, 3, 'low', {
      inlineSize: 390,
      blockSize: 844,
    });
    expect(mobileLow).toEqual({ width: 390, height: 844, dpr: 1.5 });
    expect(Math.round(mobileLow.width * mobileLow.dpr)).toBe(585);
    expect(Math.round(mobileLow.height * mobileLow.dpr)).toBe(1266);

    // Sub-pixel snapping within 2 px still uses the exact physical pixel box.
    const snapped = scaledCanvasSize(390, 844, 3, 'high', {
      inlineSize: 1172,
      blockSize: 2530,
    });
    expect(snapped).toEqual({ width: 1172 / 3, height: 2530 / 3, dpr: 2 });
  });

  it('sanitises non-finite or negative CSS and deviceBox sizes (#613)', () => {
    expect(scaledCanvasSize(Number.NaN, 600, 2, 'high')).toEqual({ width: 0, height: 600, dpr: 2 });
    expect(scaledCanvasSize(800, Number.POSITIVE_INFINITY, 2, 'low')).toEqual({
      width: 800,
      height: 0,
      dpr: 1.5,
    });
    expect(scaledCanvasSize(-10, -20, 2, 'high')).toEqual({ width: 0, height: 0, dpr: 2 });
    expect(
      scaledCanvasSize(800, 600, 2, 'high', {
        inlineSize: Number.NaN,
        blockSize: 1200,
      }),
    ).toEqual({ width: 800, height: 600, dpr: 2 });
  });
});

describe('startQuality (mobile-quality-tier)', () => {
  const fine = { coarsePointer: false };
  const coarse = { coarsePointer: true };
  it.each([
    ['', fine, undefined, 'high', 'default'],
    ['', coarse, undefined, 'low', 'coarse-pointer'],
    ['?q=high', coarse, undefined, 'high', 'url'],
    ['?q=low', fine, undefined, 'low', 'url'],
    ['?q=bogus', coarse, undefined, 'low', 'coarse-pointer'],
    ['?q=low', coarse, 'high', 'high', 'override'],
    ['', fine, 'low', 'low', 'override'],
  ] as const)('%s coarse=%o override=%s -> %s (%s)', (search, env, override, quality, reason) => {
    expect(startQuality(search, env, override)).toEqual({ quality, reason });
  });

  it('leaves desktop (fine pointer, no ?q=) at the old default', () => {
    expect(startQuality('', fine).quality).toBe(resolveQuality('').quality);
  });
});

describe('backingCanvasSize and nextQualityUrlParam (#300)', () => {
  it('computes rounded clamped backing pixels matching Renderer.resize', () => {
    expect(backingCanvasSize(960, 540, 2, 'high')).toEqual({
      quality: 'high',
      width: 1920,
      height: 1080,
      dpr: 2,
    });
    expect(backingCanvasSize(800.5, 600, 2, 'high')).toEqual({
      quality: 'high',
      width: 1601,
      height: 1200,
      dpr: 2,
    });
    expect(backingCanvasSize(6000, 5000, 2, 'high', 8192)).toEqual({
      quality: 'high',
      width: 8192,
      height: 8192,
      dpr: 2,
    });
    expect(backingCanvasSize(0.1, 0.1, 1, 'low')).toEqual({
      quality: 'low',
      width: 1,
      height: 1,
      dpr: 1,
    });
    expect(backingCanvasSize(0, 600, 1.5, 'low')).toEqual({
      quality: 'low',
      width: 0,
      height: 0,
      dpr: 1.5,
    });
  });

  it('omits ?q= when returning to the clean default, and preserves explicit ?q= links', () => {
    expect(nextQualityUrlParam('low', undefined, 'high')).toBe('low');
    expect(nextQualityUrlParam('high', undefined, 'high')).toBeUndefined();
    expect(nextQualityUrlParam('high', undefined, 'low')).toBe('high');
    expect(nextQualityUrlParam('low', undefined, 'low')).toBeUndefined();
    expect(nextQualityUrlParam('high', 'low', 'low')).toBe('high');
    expect(nextQualityUrlParam('low', 'high', 'high')).toBe('low');
  });

  it('guards non-string search, nullish env, invalid runtime quality overrides, and subnormal DPR overflow (#2087)', () => {
    expect(parseQualityParam(null as unknown as string)).toBeUndefined();
    expect(parseQualityParam(undefined as unknown as string)).toBeUndefined();
    expect(parseQualityParam({ q: 'low' } as unknown as string)).toBeUndefined();

    // Invalid runtime override falls through to URL / default instead of leaking an unknown quality string.
    expect(resolveQuality('?q=low', 'ultra' as unknown as 'high')).toEqual({
      quality: 'low',
      urlParam: 'low',
    });
    expect(resolveQuality('', 'ultra' as unknown as 'high')).toEqual({ quality: 'high' });

    // Nullish env and invalid runtime overrides in startQuality.
    expect(
      startQuality(
        '?q=low',
        null as unknown as { coarsePointer: boolean },
        'ultra' as unknown as 'high',
      ),
    ).toEqual({
      quality: 'low',
      reason: 'url',
    });
    expect(startQuality('', null as unknown as { coarsePointer: boolean })).toEqual({
      quality: 'high',
      reason: 'default',
    });

    // Subnormal rawDpr where deviceBox.inlineSize / raw overflows to Infinity falls back to CSS size.
    const subnormal = scaledCanvasSize(1e308, 1e308, 1e-308, 'high', {
      inlineSize: 2,
      blockSize: 2,
    });
    expect(Number.isFinite(subnormal.width)).toBe(true);
    expect(Number.isFinite(subnormal.height)).toBe(true);
    expect(subnormal).toEqual({ width: 1e308, height: 1e308, dpr: 1e-308 });

    // Invalid runtime quality values in backingCanvasSize and nextQualityUrlParam.
    expect(backingCanvasSize(800, 600, 2, 'ultra' as unknown as 'high')).toEqual({
      quality: 'high',
      width: 1600,
      height: 1200,
      dpr: 2,
    });
    expect(
      nextQualityUrlParam('ultra' as unknown as 'high', 'bogus' as unknown as 'low', 'high'),
    ).toBeUndefined();
    expect(
      nextQualityUrlParam('low', 'bogus' as unknown as 'low', 'ultra' as unknown as 'high'),
    ).toBe('low');

    // Array/primitive deviceBox and safeW*raw overflow fall back to CSS size cleanly.
    expect(
      scaledCanvasSize(
        800,
        600,
        2,
        'high',
        [] as unknown as {
          inlineSize: number;
          blockSize: number;
        },
      ),
    ).toEqual({ width: 800, height: 600, dpr: 2 });
    expect(scaledCanvasSize(1e308, 600, 2, 'high', { inlineSize: 1e308, blockSize: 1200 })).toEqual(
      { width: 1e308, height: 600, dpr: 2 },
    );

    // Inherited coarsePointer on prototype or array env must not trigger coarse-pointer low tier.
    const protoEnv = Object.create({ coarsePointer: true }) as { coarsePointer: boolean };
    expect(startQuality('', protoEnv)).toEqual({ quality: 'high', reason: 'default' });
    expect(startQuality('', [] as unknown as { coarsePointer: boolean })).toEqual({
      quality: 'high',
      reason: 'default',
    });

    // Non-number dimensions in backingCanvasSize return safe 0x0.
    expect(backingCanvasSize('800' as unknown as number, 600, 2, 'high')).toEqual({
      quality: 'high',
      width: 0,
      height: 0,
      dpr: 2,
    });
  });
});

describe('tier-heavy dynres floor signal parsing (#4573)', () => {
  it('validates render.tier-heavy obs records, guards prototype pollution/NaN, and gates desktop low-tier governor', () => {
    expect(RENDER_DYNRES_EVENT).toBe('render.dynres');
    expect(RENDER_TIER_HEAVY_EVENT).toBe('render.tier-heavy');

    const valid = parseTierHeavyRecord({
      k: 'event',
      n: 'render.tier-heavy',
      th: 'render',
      t: 1000,
      d: {
        tier: 'hero',
        scale: 0.75,
        gpuMs: 18.4,
        statMs: 18.4,
        budgetMs: 12,
        usesGpuTime: true,
        streak: 2,
      },
    });
    expect(valid).toEqual({
      tier: 'hero',
      scale: 0.75,
      gpuMs: 18.4,
      statMs: 18.4,
      budgetMs: 12,
      usesGpuTime: true,
      streak: 2,
    });

    // Rejects non-render threads, other events, NaN/non-positive numbers, and inherited properties.
    expect(
      parseTierHeavyRecord({
        k: 'event',
        n: 'render.tier-heavy',
        th: 'sim',
        d: valid,
      }),
    ).toBeUndefined();
    expect(
      parseTierHeavyRecord({
        k: 'event',
        n: 'render.tier-heavy',
        th: 'render',
        d: { ...valid, scale: Number.NaN },
      }),
    ).toBeUndefined();
    const inheritedD = Object.create(valid as object);
    expect(
      parseTierHeavyRecord({
        k: 'event',
        n: 'render.tier-heavy',
        th: 'render',
        d: inheritedD,
      }),
    ).toBeUndefined();

    if (!valid) throw new Error('expected valid signal');
    expect(shouldEngageLowTierGovernor('high', { ...valid, tier: 'low' })).toBe(false);
    expect(shouldEngageLowTierGovernor('low', valid)).toBe(false);
    expect(shouldEngageLowTierGovernor('low', { ...valid, tier: 'low' })).toBe(true);
    expect(shouldEngageLowTierGovernor('low', { ...valid, tier: 'laptop' })).toBe(true);
  });
});

describe('4-tier quality presets & smart GPU default (#4603)', () => {
  it('parses ?q=low|medium|high|ultra, persists presets safely, and resolves DPR/URL params', () => {
    expect(parseQualityPresetParam('')).toBeUndefined();
    expect(parseQualityPresetParam('?q=low')).toBe('low');
    expect(parseQualityPresetParam('?q=medium')).toBe('medium');
    expect(parseQualityPresetParam('?q=HIGH')).toBe('high');
    expect(parseQualityPresetParam('?q=Ultra')).toBe('ultra');
    expect(parseQualityPresetParam('?q=extreme')).toBeUndefined();

    expect(QUALITY_PRESET_BASE).toEqual({
      low: 'low',
      medium: 'low',
      high: 'high',
      ultra: 'high',
    });
    expect(effectiveDprForPreset(3, 'low')).toBe(QUALITY_PRESET_MAX_DPR.low);
    expect(effectiveDprForPreset(3, 'medium')).toBe(QUALITY_PRESET_MAX_DPR.medium);
    expect(effectiveDprForPreset(3, 'high')).toBe(QUALITY_PRESET_MAX_DPR.high);
    expect(effectiveDprForPreset(3, 'ultra')).toBe(QUALITY_PRESET_MAX_DPR.ultra);

    expect(backingCanvasSizeForPreset(1000, 500, 1.5, 'medium')).toEqual({
      quality: 'low',
      preset: 'medium',
      width: 1500,
      height: 750,
      dpr: 1.5,
    });

    expect(nextQualityPresetUrlParam('medium', undefined, 'medium')).toBeUndefined();
    expect(nextQualityPresetUrlParam('high', undefined, 'medium')).toBe('high');
    expect(nextQualityPresetUrlParam('ultra', 'medium', 'medium')).toBe('ultra');

    const map = new Map<string, string>();
    const storage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => {
        map.set(k, v);
      },
    };
    expect(loadSavedQualityPreset(storage)).toBeUndefined();
    expect(saveQualityPreset('medium', storage)).toBe(true);
    expect(map.get(QUALITY_PRESET_STORAGE_KEY)).toBe('medium');
    expect(loadSavedQualityPreset(storage)).toBe('medium');
    map.set(QUALITY_PRESET_STORAGE_KEY, 'invalid-tier');
    expect(loadSavedQualityPreset(storage)).toBeUndefined();
    expect(
      saveQualityPreset('ultra', {
        setItem() {
          throw new Error('quota');
        },
      }),
    ).toBe(false);
    expect(
      loadSavedQualityPreset({
        getItem() {
          throw new Error('denied');
        },
      }),
    ).toBeUndefined();
  });

  it('detects smart GPU defaults (mobile -> low, Apple Silicon/integrated -> medium, discrete -> high) and preserves bare / default without smartDefaultEnabled', () => {
    expect(detectDefaultQualityPreset({ coarsePointer: true })).toEqual({
      preset: 'low',
      reason: 'smart-mobile',
    });
    expect(detectDefaultQualityPreset({ isFallbackAdapter: true })).toEqual({
      preset: 'low',
      reason: 'smart-mobile',
    });
    expect(detectDefaultQualityPreset({ gpuDescription: 'ANGLE (Google, SwiftShader)' })).toEqual({
      preset: 'low',
      reason: 'smart-mobile',
    });
    expect(
      detectDefaultQualityPreset({
        platform: 'MacIntel',
        gpuVendor: 'apple',
        gpuDescription: 'Apple M1 Pro',
      }),
    ).toEqual({ preset: 'medium', reason: 'smart-integrated' });
    expect(
      detectDefaultQualityPreset({
        gpuVendor: 'intel',
        gpuDescription: 'Intel(R) Iris(R) Xe Graphics',
      }),
    ).toEqual({ preset: 'medium', reason: 'smart-integrated' });
    expect(detectDefaultQualityPreset({ platform: 'MacIntel' })).toEqual({
      preset: 'medium',
      reason: 'smart-integrated',
    });
    expect(
      detectDefaultQualityPreset({
        platform: 'Win32',
        gpuVendor: 'nvidia',
        gpuDescription: 'NVIDIA GeForce RTX 4080',
      }),
    ).toEqual({ preset: 'high', reason: 'smart-discrete' });
    expect(
      detectDefaultQualityPreset({
        platform: 'Linux x86_64',
        gpuVendor: 'amd',
        gpuDescription: 'AMD Radeon RX 7900 XT',
      }),
    ).toEqual({ preset: 'high', reason: 'smart-discrete' });

    const protoEnv = Object.create({ coarsePointer: true, gpuVendor: 'nvidia' });
    expect(detectDefaultQualityPreset(protoEnv)).toEqual({
      preset: 'medium',
      reason: 'smart-integrated',
    });

    // Without smartDefaultEnabled (bare /): default remains 'high' / 'low', while explicit ?q=medium|ultra still apply.
    expect(resolveQualityPresetStart('', { platform: 'MacIntel', gpuVendor: 'apple' })).toEqual({
      preset: 'high',
      quality: 'high',
      reason: 'default',
    });
    expect(resolveQualityPresetStart('?q=medium', { coarsePointer: false })).toEqual({
      preset: 'medium',
      quality: 'low',
      reason: 'url',
      urlParam: 'medium',
    });
    expect(resolveQualityPresetStart('?q=ultra', { coarsePointer: false })).toEqual({
      preset: 'ultra',
      quality: 'high',
      reason: 'url',
      urlParam: 'ultra',
    });

    // With smartDefaultEnabled (?flags=four-tier-quality): smart GPU default + saved preset activate cleanly.
    expect(
      resolveQualityPresetStart(
        '',
        { platform: 'MacIntel', gpuVendor: 'apple' },
        { smartDefaultEnabled: true, storage: null },
      ),
    ).toEqual({
      preset: 'medium',
      quality: 'low',
      reason: 'smart-integrated',
    });
  });

  it('steps down ultra -> high -> medium -> low -> null cleanly on matching render.tier-heavy signals', () => {
    expect(stepDownQualityPreset('ultra')).toBe('high');
    expect(stepDownQualityPreset('high')).toBe('medium');
    expect(stepDownQualityPreset('medium')).toBe('low');
    expect(stepDownQualityPreset('low')).toBeNull();

    const sig = {
      tier: 'ultra',
      scale: 0.85,
      gpuMs: 18,
      statMs: 18,
      budgetMs: 12,
      usesGpuTime: true,
      streak: 2,
    };
    expect(shouldStepDownPresetOnTierHeavy('ultra', sig)).toBe('high');
    expect(shouldStepDownPresetOnTierHeavy('high', { ...sig, tier: 'hero' })).toBe('medium');
    expect(shouldStepDownPresetOnTierHeavy('medium', { ...sig, tier: 'medium' })).toBe('low');
    expect(shouldStepDownPresetOnTierHeavy('low', { ...sig, tier: 'low' })).toBeNull();
    expect(shouldStepDownPresetOnTierHeavy('high', { ...sig, tier: 'laptop' })).toBeNull();
  });
});
