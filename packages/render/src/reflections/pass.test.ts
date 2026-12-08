import { describe, expect, it } from 'vitest';
import {
  PASS_ORDER_REFLECTIONS,
  REFLECTION_FORMAT,
  REFLECTIONS_GPU_BUDGET_MS,
  renderTargetExtent,
} from './contract-mirror.ts';
import createReflectionsPass, { flag, REFLECTION_AT_WGSL, ReflectionsPass } from './pass.ts';

describe('ReflectionsPass contract', () => {
  it('registers behind flag "render-reflections" at PASS_ORDER.reflections = 275', () => {
    expect(flag).toBe('render-reflections');
    const pass = createReflectionsPass();
    expect(pass).toBeInstanceOf(ReflectionsPass);
    expect(pass.name).toBe('reflections');
    expect(pass.order).toBe(275);
    expect(pass.order).toBe(PASS_ORDER_REFLECTIONS);
    expect(REFLECTION_FORMAT).toBe('rgba16float');
    expect(REFLECTIONS_GPU_BUDGET_MS).toEqual({ laptop: 0.2, hero: 0.5 });
    expect(renderTargetExtent(1920, 0.5)).toBe(960);
    expect(renderTargetExtent(1081, 0.5)).toBe(541);
    pass.destroy();
  });

  it('exports the reflectionAt(...) WGSL include for the water pass at order 280', () => {
    expect(REFLECTION_AT_WGSL).toContain('fn reflectionAt(');
    expect(REFLECTION_AT_WGSL).toContain('fn sampleReflectionProbe(');
  });
});
