import { PASS_ORDER } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import createThermalPlumesPass, {
  flag,
  THERMAL_PLUMES_PASS_ORDER,
  THERMAL_PLUMES_SHADER_WGSL,
  type ThermalPlumesPass,
} from './pass.ts';
import {
  MAX_THERMAL_PLUMES,
  packThermalPlumesInto,
  THERMAL_PLUMES_STORAGE_FLOATS,
  THERMAL_PLUMES_UNIFORM_FLOATS,
  THERMAL_RIBBONS_PER_PLUME,
} from './plumes.ts';

describe('ThermalPlumesPass (Node unit)', () => {
  it('registers behind ?flags=thermal-plumes at order 338 between clouds and resolve', () => {
    const all = discoverPasses();
    const entry = all.find((p) => p.id === 'thermal-plumes');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(flag);
    expect(THERMAL_PLUMES_PASS_ORDER).toBe(PASS_ORDER.clouds + 28);
    expect(THERMAL_PLUMES_PASS_ORDER).toBeLessThan(PASS_ORDER.resolve);
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'thermal-plumes')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'thermal-plumes')).toBe(true);
  });

  it('packs seam-wrapped float64 coordinates cleanly, skips vacuum/empty, and clamps WCAG pulse in reducedMotion', () => {
    const ring = debugRing();
    const C = ring.circumferenceM;
    const uniforms = new Float32Array(THERMAL_PLUMES_UNIFORM_FLOATS);
    const storage = new Float32Array(THERMAL_PLUMES_STORAGE_FLOATS);

    expect(
      packThermalPlumesInto(
        uniforms,
        storage,
        [],
        { ts0: 0, s: 0, u: 0, h: 50 },
        C,
        1,
        10,
        0,
        0,
        false,
      ),
    ).toBe(0);

    expect(
      packThermalPlumesInto(
        uniforms,
        storage,
        [
          {
            pos: { ts0: 0, s: 50, u: 0, h: 10 },
            radiusM: 40,
            heightM: 200,
            peakLiftMps: 5,
            kind: 'spire',
          },
        ],
        { ts0: 0, s: 0, u: 0, h: 50 },
        C,
        0,
        10,
        0,
        0,
        false,
      ),
    ).toBe(0);

    // Seam-wrapping across s = C - 20 -> s = +15 yields +35 m deltaS.
    const countInstances = packThermalPlumesInto(
      uniforms,
      storage,
      [
        {
          pos: { ts0: 0, s: 15, u: 10, h: 20 },
          radiusM: 32,
          heightM: 180,
          peakLiftMps: 6,
          kind: 'waterfall',
        },
        {
          pos: { ts0: 0, s: Number.NaN, u: 0, h: 0 },
          radiusM: 20,
          heightM: 100,
          peakLiftMps: 4,
          kind: 'cascade',
        },
      ],
      { ts0: 0, s: C - 20, u: 10, h: 20 },
      C,
      1.0,
      12.5,
      0,
      0,
      true,
    );
    expect(countInstances).toBe(THERMAL_RIBBONS_PER_PLUME);
    expect(storage[0]).toBeCloseTo(35, 3);
    expect(uniforms[2]).toBe(1);
    expect(uniforms[3]).toBe(0);

    // Overflow plume count clamps cleanly at MAX_THERMAL_PLUMES * THERMAL_RIBBONS_PER_PLUME.
    const many = Array.from({ length: MAX_THERMAL_PLUMES + 6 }, (_, i) => ({
      pos: { ts0: 0, s: i * 100, u: 0, h: 10 },
      radiusM: 24,
      heightM: 160,
      peakLiftMps: 4,
      kind: 'spire' as const,
    }));
    const capped = packThermalPlumesInto(
      uniforms,
      storage,
      many,
      { ts0: 0, s: 0, u: 0, h: 10 },
      C,
      1.0,
      5.0,
      0,
      0,
      false,
    );
    expect(capped).toBe(MAX_THERMAL_PLUMES * THERMAL_RIBBONS_PER_PLUME);
    expect(uniforms[3]).toBeGreaterThan(0);
    expect(uniforms[3]).toBeLessThanOrEqual(0.4);
  });

  it('guards lifecycle, dormant/empty encode, mid-init destroy cancellation, and WGSL bindings', async () => {
    const pass = createThermalPlumesPass() as ThermalPlumesPass;
    expect(THERMAL_PLUMES_SHADER_WGSL).toContain('fn vs(');
    expect(THERMAL_PLUMES_SHADER_WGSL).toContain('fn fs(');
    expect(THERMAL_PLUMES_SHADER_WGSL).toContain('textureLoad(depthTex');

    pass.encode({} as never);
    expect(pass.lastInstanceCount).toBe(0);
    expect(pass.lastSkipReason).toBe('uninitialized');

    pass.setActive(false);
    expect(pass.active).toBe(false);
    pass.setReducedMotion(true);
    expect(pass.reducedMotion).toBe(true);
    pass.setPlumes(null as never);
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
