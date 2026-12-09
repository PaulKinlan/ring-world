import { emptyViewState } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import { buildSystemSpaceUniformsInto } from './scene.ts';
import {
  SYSTEM_SPACE_FLAG,
  SYSTEM_SPACE_PASS_ORDER,
  SYSTEM_SPACE_UNIFORM_FLOATS,
} from './types.ts';

describe('render-system-space (#1394, ?flags=system-space)', () => {
  it('excludes SystemSpacePass without ?flags=system-space and registers at order 335', () => {
    const all = discoverPasses();
    const entry = all.find((p) => p.id === 'system-space');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(SYSTEM_SPACE_FLAG);

    expect(enabledPasses(all, new Set()).some((p) => p.id === 'system-space')).toBe(false);
    expect(
      enabledPasses(all, new Set([SYSTEM_SPACE_FLAG])).some((p) => p.id === 'system-space'),
    ).toBe(true);
    expect(SYSTEM_SPACE_PASS_ORDER).toBe(335);
  });

  it('normalizes 1 AU Great Ring coordinates cleanly in Float64 without float32 overflow', () => {
    const greatRing = {
      ...debugRing(),
      radiusM: 1.496e11,
      circumferenceM: 2 * Math.PI * 1.496e11,
      widthM: 1.6e9,
      rimWallHeightM: 1.6e6,
      condition: 'wrecked' as const,
    };
    const out = new Float32Array(SYSTEM_SPACE_UNIFORM_FLOATS);
    const view = emptyViewState();
    view.fovRad = 1.1;

    // Position camera 0.5 AU above +Z looking back at the whole star-centered ring.
    const ok = buildSystemSpaceUniformsInto(
      greatRing,
      view,
      1920,
      1080,
      {
        active: true,
        camStarPosM: [1.496e11 * 1.4, -0.4 * 1.496e11, 0.55 * 1.496e11],
        camForward: [-0.8, 0.25, -0.4],
        camRight: [-0.25, -0.9, 0],
        camUp: [0.35, -0.1, 0.92],
        launchArcProgress: 0.8,
      },
      false,
      out,
    );

    expect(ok).toBe(true);
    expect(out[0]).toBeCloseTo(1.4, 4);
    expect(out[1]).toBeCloseTo(-0.4, 4);
    expect(out[2]).toBeCloseTo(0.55, 4);
    expect(out[3]).toBe(1);
    expect(out[22]).toBeGreaterThan(0.5); // wrecked breach amount
    expect(out[35]).toBe(1); // gate 0 enabled
    expect(out[51]).toBeGreaterThan(0); // launch arc enabled

    // Inactive snapshot returns false without modifying active output.
    expect(
      buildSystemSpaceUniformsInto(greatRing, view, 1920, 1080, { active: false }, false, out),
    ).toBe(false);
  });

  it('computes star-centered uniforms cleanly under CPU budget via measureBudget', async () => {
    const ring = debugRing();
    const out = new Float32Array(SYSTEM_SPACE_UNIFORM_FLOATS);
    const view = emptyViewState();
    const snap = {
      active: true,
      camStarPosM: [ring.radiusM * 1.8, 0, ring.radiusM * 0.65] as const,
      camForward: [-0.94, 0, -0.34] as const,
      camRight: [0, 1, 0] as const,
      camUp: [-0.34, 0, 0.94] as const,
    };

    const m = await measureBudget(() => {
      for (let i = 0; i < 100; i++) {
        buildSystemSpaceUniformsInto(ring, view, 2560, 1440, snap, false, out);
      }
    });
    const perCallNorm = m.normalisedMs / 100;
    console.info(
      `[render-system-space #1394] uniform build: ${(m.ms / 100).toFixed(4)} ms norm=${perCallNorm.toFixed(4)} ms/call (factor=${m.runnerFactor.toFixed(2)}, real budget=0.050 ms)`,
    );
    expect(perCallNorm).toBeLessThan(0.5);
  });
});
