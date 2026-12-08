import { GPU_PASS_BUDGETS_MS, PASS_ORDER, RENDER_TARGETS, renderTargetExtent } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import createReflectionsPass, { flag, REFLECTION_AT_WGSL, ReflectionsPass } from './pass.ts';

describe('ReflectionsPass contract', () => {
  it('registers behind flag "render-reflections" at PASS_ORDER.reflections = 275', () => {
    expect(flag).toBe('render-reflections');
    const pass = createReflectionsPass();
    expect(pass).toBeInstanceOf(ReflectionsPass);
    expect(pass.name).toBe('reflections');
    expect(pass.order).toBe(275);
    expect(pass.order).toBe(PASS_ORDER.reflections);
    expect(RENDER_TARGETS.reflection.format).toBe('rgba16float');
    expect(GPU_PASS_BUDGETS_MS.laptop.sceneCopyAndReflections).toBeGreaterThanOrEqual(0.2);
    expect(GPU_PASS_BUDGETS_MS.hero.sceneCopyAndReflections).toBeGreaterThanOrEqual(0.5);
    expect(renderTargetExtent(1920, 0.5)).toBe(960);
    expect(renderTargetExtent(1081, 0.5)).toBe(541);
    pass.destroy();
  });

  it('exports the reflectionAt(...) WGSL include for the water pass at order 280', () => {
    expect(REFLECTION_AT_WGSL).toContain('fn reflectionAt(');
    expect(REFLECTION_AT_WGSL).toContain('fn sampleReflectionProbe(');
  });
});
