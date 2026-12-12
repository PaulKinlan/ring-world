// Pure-Node contract, neutral-identity, colour, snow-burial culling, and WGSL-parity tests
// for ground cover through the year (`#5209`, Design 62).
import { NEUTRAL_SEASON_LOOK } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import groundcoverWgsl from './groundcover.wgsl?raw';
import {
  buildGroundCoverScatterShaderWgsl,
  buildGroundCoverShaderWgsl,
  GROUNDCOVER_SCATTER_SHADER_F16_WGSL,
  GROUNDCOVER_SCATTER_SHADER_WGSL,
  GROUNDCOVER_SHADER_F16_WGSL,
  GROUNDCOVER_SHADER_WGSL,
} from './pass.ts';
import scatterWgsl from './scatter.wgsl?raw';
import {
  GC_LEAF_POLLEN_MIN,
  GC_SNOW_FULL_BURIAL,
  GC_SNOW_LITTER_BURIAL,
  GC_SNOW_POLLEN_MAX,
  GC_SNOW_REED_FULL_BURIAL,
  GROUNDCOVER_SEASON_PRESETS,
  groundCoverBloomAccent,
  groundCoverClumpBuried,
  groundCoverLocalSnow,
  groundCoverPollenAllowed,
  groundCoverSnowVisibility,
  groundCoverStrawTint,
  groundCoverVertexSeasonColor,
} from './season.ts';

describe('render-groundcover-seasons (#5209, Design 62)', () => {
  it('is an exact identity at NEUTRAL_SEASON_LOOK (zero pixel drift when flag is off)', () => {
    const green: readonly [number, number, number] = [0.14, 0.36, 0.08];
    const neutral = NEUTRAL_SEASON_LOOK;

    expect(groundCoverLocalSnow(neutral, 0, 0)).toBe(0);
    expect(groundCoverSnowVisibility(0, 0.25)).toBe(1);
    expect(groundCoverClumpBuried(neutral, 0, 0, 0.2)).toBe(false);
    expect(groundCoverStrawTint(neutral, green, true)).toEqual(green);
    expect(groundCoverStrawTint(neutral, green, false)).toEqual(green);
    expect(groundCoverBloomAccent(neutral, 0.2, 0.5, 1.0)).toBeCloseTo(0.2, 12);
    expect(groundCoverVertexSeasonColor(neutral, green, green, 0.9, 1.0, 0)).toEqual(green);
    expect(groundCoverPollenAllowed(neutral, 0, 0)).toBe(true);
  });

  it('tints blades toward brightness-matched straw by dry and low leaf, preserving evergreen resilience', () => {
    const green: readonly [number, number, number] = [0.12, 0.42, 0.09];
    const dryRgb = groundCoverStrawTint(GROUNDCOVER_SEASON_PRESETS.drySummer, green, true);
    // Dry summer raises red relative to green (shifting lush green toward warm straw).
    expect(dryRgb[0] / dryRgb[1]).toBeGreaterThan((green[0] / green[1]) * 2.5);
    // Luminance stays preserved by seasonDryTint.
    const luma = (c: readonly [number, number, number]) =>
      0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    expect(luma(dryRgb)).toBeCloseTo(luma(green), 5);

    // Dormant autumn/winter (`leaf = 0, dry = 0`) browns deciduous blades strongly and evergreens gently.
    const dormant = { ...NEUTRAL_SEASON_LOOK, leaf: 0 };
    const decRgb = groundCoverStrawTint(dormant, green, true);
    const evgRgb = groundCoverStrawTint(dormant, green, false);
    expect(decRgb[0] / decRgb[1]).toBeGreaterThan(evgRgb[0] / evgRgb[1]);
    expect(evgRgb[0] / evgRgb[1]).toBeGreaterThan(green[0] / green[1]);
  });

  it('shows vibrant flower accents on upper tips during spring bloom', () => {
    const meadowFoliage: readonly [number, number, number] = [0.46, 0.14, 0.58];
    const bladeTip: readonly [number, number, number] = [0.2, 0.35, 0.14];
    const springBloom = groundCoverBloomAccent(GROUNDCOVER_SEASON_PRESETS.spring, 0.1, 0.6, 1.0);
    const neutralBloom = groundCoverBloomAccent(NEUTRAL_SEASON_LOOK, 0.1, 0.6, 1.0);
    expect(springBloom).toBeGreaterThan(neutralBloom + 0.5);

    const rootCol = groundCoverVertexSeasonColor(
      GROUNDCOVER_SEASON_PRESETS.spring,
      bladeTip,
      meadowFoliage,
      0.1,
      springBloom,
      0,
    );
    const tipCol = groundCoverVertexSeasonColor(
      GROUNDCOVER_SEASON_PRESETS.spring,
      bladeTip,
      meadowFoliage,
      0.95,
      springBloom,
      0,
    );
    // Root stays green; upper tip lifts into bright blossom accent.
    expect(rootCol).toEqual(bladeTip);
    expect(tipCol[0]).toBeGreaterThan(bladeTip[0] + 0.25);
    expect(tipCol[2]).toBeGreaterThan(bladeTip[2] + 0.25);
  });

  it('shortens blades under shallow snow, culls all buried clumps in deep winter, and keeps cliffs snow-free', () => {
    const shallow = GROUNDCOVER_SEASON_PRESETS.shallowSnow;
    const winter = GROUNDCOVER_SEASON_PRESETS.deepWinter;

    // Shallow snow shortens short blades more than tall tufts without culling everything.
    const localShallow = groundCoverLocalSnow(shallow, 0, 0);
    expect(localShallow).toBeCloseTo(0.45, 5);
    const shortVis = groundCoverSnowVisibility(localShallow, 0.2);
    const tallVis = groundCoverSnowVisibility(localShallow, 0.9);
    expect(shortVis).toBeGreaterThan(0);
    expect(shortVis).toBeLessThan(tallVis);
    expect(tallVis).toBeLessThan(1);

    // Partially buried blade roots blend toward snow tint while tips keep straw colour.
    const straw: readonly [number, number, number] = [0.32, 0.26, 0.14];
    const rootFrosted = groundCoverVertexSeasonColor(shallow, straw, straw, 0.05, 0, localShallow);
    const tipBare = groundCoverVertexSeasonColor(shallow, straw, straw, 0.9, 0, localShallow);
    expect(rootFrosted[2]).toBeGreaterThan(tipBare[2] + 0.18);

    // Deep winter on flat ground buries & culls every groundcover clump (short or tall).
    for (const h of [0.15, 0.35, 0.75, 1.35]) {
      expect(groundCoverClumpBuried(winter, 0, 0, h)).toBe(true);
    }
    expect(groundCoverPollenAllowed(winter, 0, 0)).toBe(false);

    // Steep slopes (slopeTan = 0.85 -> slopeSin ~ 0.65 > 0.5) shed snow so hardy tufts survive.
    expect(groundCoverLocalSnow(winter, 0.85, 0)).toBe(0);
    expect(groundCoverClumpBuried(winter, 0.85, 0, 0.3)).toBe(false);
  });

  it('composes SEASON_LOOK helpers into scatter.wgsl and groundcover.wgsl with matching thresholds and zero pow()', () => {
    for (const src of [
      GROUNDCOVER_SCATTER_SHADER_WGSL,
      GROUNDCOVER_SCATTER_SHADER_F16_WGSL,
      buildGroundCoverScatterShaderWgsl(false, true),
      buildGroundCoverScatterShaderWgsl(true, true),
    ]) {
      expect(src).toContain('fn seasonSnowOnFlat(');
      expect(src).toContain('fn seasonDryTint(');
      expect(src).toContain('fn seasonLeaf(');
      expect(src).toContain('fn seasonBloom(');
      expect(src).not.toMatch(/\bpow\s*\(/);
    }
    for (const src of [
      GROUNDCOVER_SHADER_WGSL,
      GROUNDCOVER_SHADER_F16_WGSL,
      buildGroundCoverShaderWgsl(false),
      buildGroundCoverShaderWgsl(true),
    ]) {
      expect(src).toContain('fn seasonSnowOnFlat(');
      expect(src).toContain('fn seasonBloom(');
      expect(src).not.toMatch(/\bpow\s*\(/);
    }

    // Verify WGSL snow-burial constants match the CPU mirror in season.ts.
    expect(scatterWgsl).toContain(`const GC_SNOW_FULL_BURIAL: f32 = ${GC_SNOW_FULL_BURIAL};`);
    expect(scatterWgsl).toContain(
      `const GC_SNOW_REED_FULL_BURIAL: f32 = ${GC_SNOW_REED_FULL_BURIAL.toFixed(1)};`,
    );
    expect(scatterWgsl).toContain(
      `const GC_SNOW_LITTER_BURIAL: f32 = ${GC_SNOW_LITTER_BURIAL.toFixed(1)};`,
    );
    expect(scatterWgsl).toContain(
      `const GC_SNOW_POLLEN_MAX: f32 = ${GC_SNOW_POLLEN_MAX.toFixed(1)};`,
    );
    expect(scatterWgsl).toContain(`const GC_LEAF_POLLEN_MIN: f32 = ${GC_LEAF_POLLEN_MIN};`);
    expect(groundcoverWgsl).toContain('seasonBloom()');
    expect(groundcoverWgsl).toContain('seasonSnowOnFlat(');
  });
});
