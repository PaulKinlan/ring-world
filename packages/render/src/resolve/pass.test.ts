// The parts of the resolve pass that need no GPU: the hooks the frame loop calls before
// it draws (jitter, internal resolution, GPU time).
import { FRAME_BUDGET_MS, PASS_ORDER, QUALITY_TIERS } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { JITTER_PHASES, jitterNdc } from './jitter.ts';
import factory, { flag, MOTION_CLEAR_VALUE, RESOLVE_WGSL, ResolvePass } from './pass.ts';
import { MOTION_UNWRITTEN, MOTION_UNWRITTEN_MIN, TONE_KNEE } from './reproject.ts';

describe('resolve pass', () => {
  it('is the pass at order 800, behind ?flags=taa', () => {
    const p = factory();
    expect(p.name).toBe('resolve');
    expect(p.order).toBe(PASS_ORDER.resolve);
    expect(p.order).toBe(800);
    expect(flag).toBe('taa');
  });

  it('shares its constants with the shader', () => {
    expect(RESOLVE_WGSL).toContain(`const MOTION_UNWRITTEN_MIN: f32 = ${MOTION_UNWRITTEN_MIN};`);
    expect(RESOLVE_WGSL).toContain(`const TONE_KNEE: f32 = ${TONE_KNEE.toFixed(1)};`);
    expect(MOTION_CLEAR_VALUE).toMatchObject({ r: MOTION_UNWRITTEN, g: MOTION_UNWRITTEN });
    // The frame uniforms it reads are the M1.5 ones.
    for (const field of ['prevViewProj', 'jitter', 'exposure']) {
      expect(RESOLVE_WGSL).toContain(`${field}:`);
      expect(RESOLVE_WGSL).toContain(`frame.${field}`);
    }
  });

  it('clamps its options', () => {
    const p = new ResolvePass({ sharpness: 7 });
    expect(p.sharpness).toBe(1);
    p.setSharpness(-1);
    expect(p.sharpness).toBe(0);
  });
});

describe('frame hooks', () => {
  it('jitter is the Halton sequence when the tier has anti-aliasing', () => {
    const p = new ResolvePass();
    const got: [number, number] = [9, 9];
    const want: [number, number] = [0, 0];
    for (const quality of ['laptop', 'hero'] as const) {
      expect(p.taaFor(quality)).toBe(true);
      let sx = 0;
      let sy = 0;
      for (let f = 0; f < JITTER_PHASES; f++) {
        p.frameHooks.jitter(f, 1152, 648, quality, got);
        expect(got).toEqual(jitterNdc(f, 1152, 648, want));
        sx += got[0];
        sy += got[1];
      }
      expect(Math.abs(sx)).toBeLessThan(1e-14);
      expect(Math.abs(sy)).toBeLessThan(1e-14);
    }
  });

  it('jitter is zero when anti-aliasing is off', () => {
    const p = new ResolvePass({ taa: false });
    const out: [number, number] = [9, 9];
    p.frameHooks.jitter(3, 1152, 648, 'hero', out);
    expect(out).toEqual([0, 0]);
    expect(p.taaFor('high')).toBe(false);
    expect(p.taaFor('hero')).toBe(false);
    p.setTaa(undefined);
    p.frameHooks.jitter(3, 1152, 648, 'hero', out);
    expect(out[0]).not.toBe(0);
    // Writes into a typed array too (the frame loop's uniform scratch).
    const f = new Float32Array(4);
    p.frameHooks.jitter(3, 1152, 648, 'hero', f);
    expect(f[0]).not.toBe(0);
    expect(f[2]).toBe(0);
  });

  it('internal scale starts at the top of the tier and follows GPU time inside its limits', () => {
    const p = new ResolvePass();
    const hero = QUALITY_TIERS.hero;
    expect(p.dynamicResolution).toBeNull();
    // A sample before the first frame has nowhere to go, and does no harm.
    p.frameHooks.gpuSample(5);
    expect(p.frameHooks.internalScale('hero', 16.7)).toBe(hero.internalScaleMax);
    expect(p.dynamicResolution?.budgetMs).toBe(FRAME_BUDGET_MS.gpuHero);

    // Far over the hero budget: down to the tier's floor, one step per 30 frames.
    const seen = new Set<number>();
    let last = hero.internalScaleMax;
    let lastChange = -100;
    for (let f = 0; f < 600; f++) {
      if (f % 4 === 0) p.frameHooks.gpuSample(FRAME_BUDGET_MS.gpuHero * 2);
      const s = p.frameHooks.internalScale('hero', 16.7);
      if (s !== last) {
        expect(f - lastChange).toBeGreaterThanOrEqual(30);
        expect(last - s).toBeCloseTo(0.05, 10);
        lastChange = f;
        last = s;
      }
      seen.add(s);
    }
    expect(last).toBe(hero.internalScaleMin);
    expect(Math.min(...seen)).toBe(hero.internalScaleMin);

    // Cheap frames: back up to the top.
    for (let f = 0; f < 600; f++) {
      if (f % 4 === 0) p.frameHooks.gpuSample(1);
      last = p.frameHooks.internalScale('hero', 16.7);
    }
    expect(last).toBe(hero.internalScaleMax);
  });

  it('a change of tier starts again inside the new limits', () => {
    const p = new ResolvePass();
    const laptop = QUALITY_TIERS.laptop;
    expect(p.frameHooks.internalScale('hero', 16.7)).toBe(QUALITY_TIERS.hero.internalScaleMax);
    const s = p.frameHooks.internalScale('laptop', 16.7);
    expect(s).toBe(laptop.internalScaleMax);
    expect(p.dynamicResolution?.min).toBe(laptop.internalScaleMin);
    expect(p.dynamicResolution?.budgetMs).toBe(FRAME_BUDGET_MS.gpu);
    for (let f = 0; f < 400; f++) {
      if (f % 4 === 0) p.frameHooks.gpuSample(40);
      const v = p.frameHooks.internalScale('laptop', 16.7);
      expect(v).toBeGreaterThanOrEqual(laptop.internalScaleMin);
      expect(v).toBeLessThanOrEqual(laptop.internalScaleMax);
    }
    expect(p.frameHooks.internalScale('laptop', 16.7)).toBe(laptop.internalScaleMin);
  });
});
