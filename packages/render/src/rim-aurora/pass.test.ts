import { PASS_ORDER } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import {
  AURORA_SEGMENTS_PER_CURTAIN,
  MAX_AURORA_CURTAINS,
  packAuroraCurtainsInto,
  RIM_AURORA_STORAGE_FLOATS,
  RIM_AURORA_UNIFORM_FLOATS,
} from './aurora.ts';
import createRimAuroraPass, {
  flag,
  RIM_AURORA_PASS_ORDER,
  RIM_AURORA_SHADER_WGSL,
  type RimAuroraPass,
} from './pass.ts';

describe('RimAuroraPass (Node unit)', () => {
  it('registers behind ?flags=rim-aurora at order 340 between clouds and resolve', () => {
    const all = discoverPasses();
    const entry = all.find((p) => p.id === 'rim-aurora');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(flag);
    expect(RIM_AURORA_PASS_ORDER).toBe(PASS_ORDER.clouds + 30);
    expect(RIM_AURORA_PASS_ORDER).toBeLessThan(PASS_ORDER.resolve);
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'rim-aurora')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'rim-aurora')).toBe(true);
  });

  it('packs seam-wrapped cylindrical aurora curtains, skips bright noon / vacuum, and enforces WCAG shimmer & reducedMotion', () => {
    const ring = debugRing();
    const C = ring.circumferenceM;
    const uniforms = new Float32Array(RIM_AURORA_UNIFORM_FLOATS);
    const storage = new Float32Array(RIM_AURORA_STORAGE_FLOATS);

    const sampleCurtains = [
      {
        pos: { ts0: 0, s: 40, u: 1200, h: 0 },
        spanS: 4200,
        ribbonHeightM: 1800,
        baseAltitudeM: 1600,
        intensity: 0.9,
        palette: 'violet-magenta' as const,
      },
      {
        pos: { ts0: 0, s: Number.NaN, u: 0, h: 0 },
        spanS: 1000,
        ribbonHeightM: 1000,
        baseAltitudeM: 1200,
        intensity: 0.8,
        palette: 'emerald-teal' as const,
      },
    ];

    // Vacuum ring skips cleanly.
    const vac = packAuroraCurtainsInto(
      uniforms,
      storage,
      sampleCurtains,
      { ...ring, atmosphere: { ...ring.atmosphere, density: 0 } },
      { ts0: 0, s: 0, u: 0, h: 50 },
      { skyLight: 0.2, eclipseBoost: 0, activityLevel: 0.8 },
      10,
      false,
    );
    expect(vac).toEqual({ instances: 0, reason: 'vacuum' });

    // Bright midday skips cleanly when eclipseBoost <= 0.15.
    const noon = packAuroraCurtainsInto(
      uniforms,
      storage,
      sampleCurtains,
      ring,
      { ts0: 0, s: 0, u: 0, h: 50 },
      { skyLight: 0.99, eclipseBoost: 0, activityLevel: 0.5 },
      10,
      false,
    );
    expect(noon).toEqual({ instances: 0, reason: 'bright-noon' });

    // Total eclipse overrides bright noon and wraps ds across s = 0 seam cleanly.
    const eclipseRes = packAuroraCurtainsInto(
      uniforms,
      storage,
      sampleCurtains,
      ring,
      { ts0: 0, s: C - 30, u: 0, h: 50 },
      { skyLight: 0.98, eclipseBoost: 0.85, activityLevel: 1.0 },
      10,
      true,
    );
    expect(eclipseRes).toEqual({ instances: AURORA_SEGMENTS_PER_CURTAIN, reason: 'ok' });
    expect(storage[0]).toBeCloseTo(70, 2);
    expect(uniforms[2]).toBe(1);
    expect(uniforms[3]).toBe(0);

    // Overflow clamps cleanly at MAX_AURORA_CURTAINS * AURORA_SEGMENTS_PER_CURTAIN.
    const many = Array.from({ length: MAX_AURORA_CURTAINS + 4 }, (_, i) => ({
      pos: { ts0: 0, s: i * 150, u: 800, h: 0 },
      spanS: 2200,
      ribbonHeightM: 1200,
      baseAltitudeM: 1500,
      intensity: 0.85,
      palette: 'solar-storm' as const,
    }));
    const capped = packAuroraCurtainsInto(
      uniforms,
      storage,
      many,
      ring,
      { ts0: 0, s: 0, u: 0, h: 50 },
      { skyLight: 0.25, eclipseBoost: 0.4, activityLevel: 0.9 },
      10,
      false,
    );
    expect(capped.instances).toBe(MAX_AURORA_CURTAINS * AURORA_SEGMENTS_PER_CURTAIN);
    expect(uniforms[3]).toBeGreaterThan(0);
    expect(uniforms[3]).toBeCloseTo(0.3, 5);
    expect(uniforms[3]).toBeLessThanOrEqual(0.4);
  });

  it('guards lifecycle, mid-init destroy cancellation, and WGSL cylinderCamRelPos + depthTex bindings', async () => {
    const pass = createRimAuroraPass() as RimAuroraPass;
    expect(RIM_AURORA_SHADER_WGSL).toContain('cylinderCamRelPos(');
    expect(RIM_AURORA_SHADER_WGSL).toContain('textureLoad(depthTex');
    expect(RIM_AURORA_SHADER_WGSL).toContain('fn fs(');

    pass.encode({} as never);
    expect(pass.lastInstanceCount).toBe(0);
    expect(pass.lastSkipReason).toBe('uninitialized');

    pass.setActive(false);
    expect(pass.active).toBe(false);
    pass.setReducedMotion(true);
    expect(pass.reducedMotion).toBe(true);
    pass.setCurtains(null as never);
    pass.setActivity(null);
    pass.destroy();
    pass.destroy();

    const ring = debugRing();
    let triggerResolve: () => void = () => {};
    const fakeDevice = {
      createShaderModule: () => ({}),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createRenderPipelineAsync: () =>
        new Promise<Record<string, unknown>>((resolve) => {
          triggerResolve = () => resolve({});
        }),
      createBuffer: () => ({ destroy: () => {} }),
    } as unknown as GPUDevice;

    const initPromise = pass.init(fakeDevice, ring);
    pass.destroy();
    triggerResolve();
    await initPromise;
    pass.encode({} as never);
    expect(pass.lastInstanceCount).toBe(0);
    expect(pass.lastSkipReason).toBe('uninitialized');
  });
});
