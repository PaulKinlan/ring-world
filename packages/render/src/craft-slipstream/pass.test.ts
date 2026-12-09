import { PASS_ORDER } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import createCraftSlipstreamPass, {
  CRAFT_SLIPSTREAM_PASS_ORDER,
  CRAFT_SLIPSTREAM_SHADER_WGSL,
  type CraftSlipstreamPass,
  flag,
} from './pass.ts';
import {
  CRAFT_SLIPSTREAM_STORAGE_FLOATS,
  CRAFT_SLIPSTREAM_UNIFORM_FLOATS,
  MAX_SLIPSTREAM_NODES,
  packCraftSlipstreamInto,
  SLIPSTREAM_ELEMENTS_PER_NODE,
} from './slipstream.ts';

describe('CraftSlipstreamPass (Node unit)', () => {
  it('registers behind ?flags=craft-slipstream at order 346 between clouds and resolve', () => {
    const all = discoverPasses();
    const entry = all.find((p) => p.id === 'craft-slipstream');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(flag);
    expect(CRAFT_SLIPSTREAM_PASS_ORDER).toBe(PASS_ORDER.clouds + 36);
    expect(CRAFT_SLIPSTREAM_PASS_ORDER).toBeLessThan(PASS_ORDER.resolve);
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'craft-slipstream')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'craft-slipstream')).toBe(true);
  });

  it('packs seam-wrapped cylindrical slipstream nodes, skips stationary/vacuum, and enforces WCAG shimmer & reducedMotion', () => {
    const ring = debugRing();
    const C = ring.circumferenceM;
    const uniforms = new Float32Array(CRAFT_SLIPSTREAM_UNIFORM_FLOATS);
    const storage = new Float32Array(CRAFT_SLIPSTREAM_STORAGE_FLOATS);

    const nodes = [
      {
        pos: { ts0: 0, s: 20, u: 0, h: 60 },
        velS: 90,
        velU: 10,
        velH: 2,
        rollRad: 0.25,
        widthM: 5.5,
        lengthM: 60,
        intensity: 0.9,
        boostFactor: 0.8,
      },
      {
        pos: { ts0: 0, s: Number.NaN, u: 0, h: 50 },
        velS: 40,
        velU: 0,
        velH: 0,
        rollRad: 0,
        widthM: 4,
        lengthM: 30,
        intensity: 0.8,
        boostFactor: 0,
      },
    ];

    expect(
      packCraftSlipstreamInto(
        uniforms,
        storage,
        nodes,
        ring,
        { ts0: 0, s: 0, u: 0, h: 55 },
        { tier: 'flycycle', speedMps: 0.4, boostActive: false },
        5,
        false,
      ),
    ).toEqual({ instances: 0, reason: 'stationary' });

    expect(
      packCraftSlipstreamInto(
        uniforms,
        storage,
        nodes,
        { ...ring, atmosphere: { ...ring.atmosphere, density: 0 } },
        { ts0: 0, s: 0, u: 0, h: 55 },
        { tier: 'flycycle', speedMps: 90, boostActive: false },
        5,
        false,
      ),
    ).toEqual({ instances: 0, reason: 'vacuum' });

    const seamRes = packCraftSlipstreamInto(
      uniforms,
      storage,
      nodes,
      ring,
      { ts0: 0, s: C - 15, u: 0, h: 55 },
      { tier: 'ship', speedMps: 420, boostActive: true },
      12,
      true,
    );
    expect(seamRes).toEqual({ instances: SLIPSTREAM_ELEMENTS_PER_NODE, reason: 'ok' });
    expect(storage[0]).toBeCloseTo(35, 2);
    expect(uniforms[2]).toBe(1);
    expect(uniforms[3]).toBe(0);

    const many = Array.from({ length: MAX_SLIPSTREAM_NODES + 4 }, (_, i) => ({
      pos: { ts0: 0, s: i * 15, u: 0, h: 60 },
      velS: 120,
      velU: 0,
      velH: 0,
      rollRad: 0.1,
      widthM: 6,
      lengthM: 50,
      intensity: 0.85,
      boostFactor: 1,
    }));
    const capped = packCraftSlipstreamInto(
      uniforms,
      storage,
      many,
      ring,
      { ts0: 0, s: 0, u: 0, h: 60 },
      { tier: 'ship', speedMps: 500, boostActive: true },
      12,
      false,
    );
    expect(capped.instances).toBe(MAX_SLIPSTREAM_NODES * SLIPSTREAM_ELEMENTS_PER_NODE);
    expect(uniforms[3]).toBeGreaterThan(0);
    expect(uniforms[3]).toBeLessThanOrEqual(0.31);
  });

  it('guards lifecycle, mid-init destroy cancellation, and WGSL cylinderCamRelPos + depthTex bindings', async () => {
    const pass = createCraftSlipstreamPass() as CraftSlipstreamPass;
    expect(CRAFT_SLIPSTREAM_SHADER_WGSL).toContain('cylinderCamRelPos(');
    expect(CRAFT_SLIPSTREAM_SHADER_WGSL).toContain('textureLoad(depthTex');
    expect(CRAFT_SLIPSTREAM_SHADER_WGSL).toContain('fn fs(');

    pass.encode({} as never);
    expect(pass.lastInstanceCount).toBe(0);
    expect(pass.lastSkipReason).toBe('uninitialized');

    pass.setActive(false);
    expect(pass.active).toBe(false);
    pass.setReducedMotion(true);
    expect(pass.reducedMotion).toBe(true);
    pass.setNodes(null as never);
    pass.setCraftState(null);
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
