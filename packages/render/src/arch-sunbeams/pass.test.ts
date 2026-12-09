import { PASS_ORDER } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import createArchSunbeamsPass, {
  ARCH_SUNBEAMS_PASS_ORDER,
  ARCH_SUNBEAMS_SHADER_WGSL,
  type ArchSunbeamsPass,
  flag,
} from './pass.ts';
import {
  ARCH_SUNBEAMS_STORAGE_FLOATS,
  ARCH_SUNBEAMS_UNIFORM_FLOATS,
  MAX_SUNBEAM_SHAFTS,
  packSunbeamShaftsInto,
} from './sunbeams.ts';

describe('ArchSunbeamsPass (Node unit)', () => {
  it('registers behind ?flags=arch-sunbeams at order 342 between clouds and resolve', () => {
    const all = discoverPasses();
    const entry = all.find((p) => p.id === 'arch-sunbeams');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(flag);
    expect(ARCH_SUNBEAMS_PASS_ORDER).toBe(PASS_ORDER.clouds + 32);
    expect(ARCH_SUNBEAMS_PASS_ORDER).toBeLessThan(PASS_ORDER.resolve);
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'arch-sunbeams')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'arch-sunbeams')).toBe(true);
  });

  it('packs seam-wrapped cylindrical sunbeam shafts, skips full eclipse / vacuum, and enforces WCAG drift & reducedMotion', () => {
    const ring = debugRing();
    const C = ring.circumferenceM;
    const uniforms = new Float32Array(ARCH_SUNBEAMS_UNIFORM_FLOATS);
    const storage = new Float32Array(ARCH_SUNBEAMS_STORAGE_FLOATS);

    const sampleShafts = [
      {
        pos: { ts0: 0, s: 25, u: 0, h: 0 },
        radiusM: 45,
        lengthM: 600,
        intensity: 0.9,
        palette: 'amber-gold' as const,
      },
      {
        pos: { ts0: 0, s: Number.NaN, u: 0, h: 0 },
        radiusM: 30,
        lengthM: 300,
        intensity: 0.7,
        palette: 'zenith-crisp' as const,
      },
    ];

    expect(
      packSunbeamShaftsInto(
        uniforms,
        storage,
        sampleShafts,
        { ...ring, atmosphere: { ...ring.atmosphere, density: 0 } },
        { ts0: 0, s: 0, u: 0, h: 40 },
        { skyLight: 0.5, sunVisible: true, sunDirLocal: [0.2, 0.1, 0.95], penumbraFactor: 0.8 },
        10,
        false,
      ),
    ).toEqual({ instances: 0, reason: 'vacuum' });

    expect(
      packSunbeamShaftsInto(
        uniforms,
        storage,
        sampleShafts,
        ring,
        { ts0: 0, s: 0, u: 0, h: 40 },
        { skyLight: 0.01, sunVisible: false, sunDirLocal: [0.2, 0.1, 0.95], penumbraFactor: 0 },
        10,
        false,
      ),
    ).toEqual({ instances: 0, reason: 'full-eclipse' });

    const seamRes = packSunbeamShaftsInto(
      uniforms,
      storage,
      sampleShafts,
      ring,
      { ts0: 0, s: C - 25, u: 0, h: 40 },
      { skyLight: 0.45, sunVisible: true, sunDirLocal: [0.3, 0.05, 0.95], penumbraFactor: 0.95 },
      12,
      true,
    );
    expect(seamRes).toEqual({ instances: 1, reason: 'ok' });
    expect(storage[0]).toBeCloseTo(50, 2);
    expect(uniforms[2]).toBe(1);
    expect(uniforms[3]).toBe(0);

    const many = Array.from({ length: MAX_SUNBEAM_SHAFTS + 5 }, (_, i) => ({
      pos: { ts0: 0, s: i * 120, u: 0, h: 0 },
      radiusM: 40,
      lengthM: 500,
      intensity: 0.85,
      palette: 'zenith-crisp' as const,
    }));
    const capped = packSunbeamShaftsInto(
      uniforms,
      storage,
      many,
      ring,
      { ts0: 0, s: 0, u: 0, h: 40 },
      { skyLight: 0.7, sunVisible: true, sunDirLocal: [0.1, 0, 0.99], penumbraFactor: 0.5 },
      12,
      false,
    );
    expect(capped.instances).toBe(MAX_SUNBEAM_SHAFTS);
    expect(uniforms[3]).toBeGreaterThan(0);
    expect(uniforms[3]).toBeLessThanOrEqual(0.25);
  });

  it('guards lifecycle, mid-init destroy cancellation, and WGSL cylinderCamRelPos + depthTex bindings', async () => {
    const pass = createArchSunbeamsPass() as ArchSunbeamsPass;
    expect(ARCH_SUNBEAMS_SHADER_WGSL).toContain('cylinderCamRelPos(');
    expect(ARCH_SUNBEAMS_SHADER_WGSL).toContain('textureLoad(depthTex');
    expect(ARCH_SUNBEAMS_SHADER_WGSL).toContain('fn fs(');

    pass.encode({} as never);
    expect(pass.lastInstanceCount).toBe(0);
    expect(pass.lastSkipReason).toBe('uninitialized');

    pass.setActive(false);
    expect(pass.active).toBe(false);
    pass.setReducedMotion(true);
    expect(pass.reducedMotion).toBe(true);
    pass.setShafts(null as never);
    pass.setLighting(null);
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
