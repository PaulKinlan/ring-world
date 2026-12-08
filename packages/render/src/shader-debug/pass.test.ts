import { PASS_ORDER } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { NEAR_M } from '../frame/camera.ts';
import {
  evalDepthColor,
  evalDepthHeatmap,
  SHADER_DEBUG_ORDER,
  type ShaderDebugMode,
  ShaderDebugPass,
  shaderDebugModeIndex,
} from './pass.ts';

describe('shader-debug pure math', () => {
  it('places all modes strictly after debug-grid (790) and before resolve/post (800/850)', () => {
    const modes: readonly ShaderDebugMode[] = ['split', 'depth', 'normals', 'distance'];
    expect(SHADER_DEBUG_ORDER).toBe(PASS_ORDER.resolve - 5);
    for (const mode of modes) {
      const pass = new ShaderDebugPass({ mode });
      expect(pass.order).toBeGreaterThan(790);
      expect(pass.order).toBeLessThan(PASS_ORDER.resolve);
      expect(pass.order).toBeLessThan(PASS_ORDER.post);
    }
  });

  it('maps modes to stable shader uniform indices', () => {
    expect(shaderDebugModeIndex('split')).toBe(0);
    expect(shaderDebugModeIndex('depth')).toBe(1);
    expect(shaderDebugModeIndex('normals')).toBe(2);
    expect(shaderDebugModeIndex('distance')).toBe(3);
  });

  it('returns distinct sky indigo at depth = 0 and smooth near-to-far heatmap ramp', () => {
    const sky = evalDepthColor(0);
    expect(sky).toEqual([0.02, 0.025, 0.06]);

    const near = evalDepthColor(NEAR_M / 0.2);
    const mid = evalDepthColor(NEAR_M / 50);
    const far = evalDepthColor(NEAR_M / 50_000);
    // Near is warm yellow-gold (high R), far is cool deep blue (high B relative to R).
    expect(near[0]).toBeGreaterThan(0.7);
    expect(mid[1]).toBeGreaterThan(0.5);
    expect(far[2]).toBeGreaterThan(far[0]);

    // Clamping outside [0, 1] stays bounded.
    expect(evalDepthHeatmap(-5)).toEqual(evalDepthHeatmap(0));
    expect(evalDepthHeatmap(5)).toEqual(evalDepthHeatmap(1));
  });
});
