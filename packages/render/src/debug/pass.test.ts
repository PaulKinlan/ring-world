import { PASS_ORDER } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import debugGridFactory, { DEBUG_GRID_ORDER, flag } from './pass.ts';

describe('DebugGridPass ordering (#455)', () => {
  it('runs after every scene pass and strictly before resolve (800) and post (850)', () => {
    const pass = debugGridFactory();
    expect(flag).toBe('debug-grid');
    expect(pass.name).toBe('debug');
    expect(pass.order).toBe(DEBUG_GRID_ORDER);

    // Strictly after all scene/geometry/water/atmosphere/cloud passes.
    const scenePasses = [
      PASS_ORDER.prepare,
      PASS_ORDER.shadows,
      PASS_ORDER.sky,
      PASS_ORDER.prepass,
      PASS_ORDER.ambient,
      PASS_ORDER.terrain,
      PASS_ORDER.trees,
      PASS_ORDER.groundcover,
      PASS_ORDER.sceneCopy,
      PASS_ORDER.reflections,
      PASS_ORDER.water,
      PASS_ORDER.atmosphere,
      PASS_ORDER.clouds,
    ];
    for (const order of scenePasses) {
      expect(pass.order).toBeGreaterThan(order);
    }

    // Strictly before M1.5 resolve (TAA) and post (tone map / presentation), so HDR
    // `ctx.colorView` output is captured and displayed instead of overwritten or skipped.
    expect(pass.order).toBeLessThan(PASS_ORDER.resolve);
    expect(pass.order).toBeLessThan(PASS_ORDER.post);
    expect(pass.order).toBeLessThan(PASS_ORDER.debug);
  });
});
