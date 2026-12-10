import { PASS_ORDER } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import {
  buildRimLightningShaderWgsl,
  createRimLightningPass,
  flag,
  RIM_LIGHTNING_HDR_CAP,
  RIM_LIGHTNING_PASS_ORDER,
  RIM_LIGHTNING_SHADER_F16_WGSL,
  RIM_LIGHTNING_SHADER_WGSL,
  type RimLightningPass,
} from './pass.ts';
import { LIGHTNING_SEGMENTS_PER_CELL } from './placement.ts';

describe('RimLightningPass (Node unit)', () => {
  it('registers via auto-discovery behind ?flags=rim-lightning at order 343 between clouds and resolve', () => {
    const all = discoverPasses();
    const entry = all.find((p) => p.id === 'rim-lightning');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(flag);
    expect(RIM_LIGHTNING_PASS_ORDER).toBe(PASS_ORDER.clouds + 33);
    expect(RIM_LIGHTNING_PASS_ORDER).toBeLessThan(PASS_ORDER.resolve);
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'rim-lightning')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'rim-lightning')).toBe(true);
  });

  it('enforces WGSL invariants (cylinderCamRelPos, Early-Z, zero pow/discard, <= 0.28 HDR cap, conditional f16)', () => {
    expect(RIM_LIGHTNING_HDR_CAP).toBe(0.28);
    expect(RIM_LIGHTNING_SHADER_WGSL).toContain('cylinderCamRelPos(');
    expect(RIM_LIGHTNING_SHADER_WGSL).toContain('textureLoad(depthTex');
    expect(RIM_LIGHTNING_SHADER_WGSL).toContain('RL_USE_HW_EARLY_Z');
    expect(RIM_LIGHTNING_SHADER_WGSL).toContain('rlSinT2(');
    expect(RIM_LIGHTNING_SHADER_WGSL).toContain('RL_MAX_HDR_CAP: f32 = 0.28');
    expect(RIM_LIGHTNING_SHADER_WGSL).not.toMatch(/\bpow\s*\(/);
    expect(RIM_LIGHTNING_SHADER_WGSL).not.toMatch(/\bdiscard\s*;/);
    expect(RIM_LIGHTNING_SHADER_WGSL).not.toContain('enable f16;');

    const f16Wgsl = buildRimLightningShaderWgsl(true);
    expect(f16Wgsl).toBe(RIM_LIGHTNING_SHADER_F16_WGSL);
    expect(f16Wgsl).toContain('enable f16;');
    expect(f16Wgsl).toContain('vec4<f16>');
    expect(f16Wgsl).toContain('vec3<f16>');
    expect(f16Wgsl).not.toMatch(/\bpow\s*\(/);
    expect(f16Wgsl).not.toMatch(/\bdiscard\s*;/);
  });

  it('guards lifecycle, mid-init destroy cancellation, pre-writeBuffer encoder checks, and sync pipeline fallback', async () => {
    const pass = createRimLightningPass() as RimLightningPass;
    pass.encode({} as never);
    expect(pass.lastInstanceCount).toBe(0);
    expect(pass.lastSkipReason).toBe('uninitialized');

    pass.setActive(false);
    expect(pass.active).toBe(false);
    pass.setReducedMotion(true);
    expect(pass.reducedMotion).toBe(true);
    pass.setCells(null as never);
    pass.setActivity(null);
    pass.destroy();
    pass.destroy();

    const ring = debugRing();
    const pendingResolves: Array<() => void> = [];
    const fakeAsyncDevice = {
      createShaderModule: () => ({}),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createRenderPipelineAsync: () =>
        new Promise<Record<string, unknown>>((resolve) => {
          pendingResolves.push(() => resolve({}));
        }),
      createBuffer: () => ({ destroy: () => {} }),
    } as unknown as GPUDevice;

    const initPromise = pass.init(fakeAsyncDevice, ring);
    pass.destroy();
    while (pendingResolves.length > 0) pendingResolves.pop()?.();
    await initPromise;
    pass.encode({} as never);
    expect(pass.lastInstanceCount).toBe(0);
    expect(pass.lastSkipReason).toBe('uninitialized');

    // Sync createRenderPipeline fallback + zero writeBuffer/createBindGroup on {} encoder or sharedColorPass without encoder.
    const writeBuffer = vi.fn();
    const createBindGroup = vi.fn(() => ({}));
    const syncDevice = {
      createShaderModule: () => ({}),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createRenderPipeline: (desc: { label?: string }) => ({ label: desc?.label }),
      createBuffer: () => ({ destroy: () => {} }),
      createBindGroup,
      queue: { writeBuffer },
    } as unknown as GPUDevice;

    const syncPass = createRimLightningPass() as RimLightningPass;
    await syncPass.init(syncDevice, ring);
    syncPass.setCells([
      {
        pos: { ts0: 0, s: 800, u: 0, h: 0 },
        spanS: 2600,
        sheetHeightM: 1200,
        baseAltitudeM: 1400,
        intensity: 0.9,
        palette: 'ice-violet',
      },
    ]);
    syncPass.setActivity({ skyLight: 0.25, stormIntensity: 0.9, eclipseBoost: 0.2, pulseHz: 0.2 });

    syncPass.encode({
      ring,
      view: { ts0: 0, s: 0, u: 0, h: 50, yaw: 0, pitch: 0.1, fovRad: 1.1, timeS: 10 },
      width: 1280,
      height: 720,
      timeS: 10,
      frameUniforms: {} as GPUBuffer,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      encoder: {} as GPUCommandEncoder,
      sharedColorPass: { hasDepth: false },
    } as never);

    expect(syncPass.lastSkipReason).toBe('uninitialized');
    expect(writeBuffer).not.toHaveBeenCalled();
    expect(createBindGroup).not.toHaveBeenCalled();
    syncPass.destroy();
  });

  it('coalesces depthless/ro-depth pipelines cleanly with 5-arg viewport, standalone fallback, and f16 toggle', async () => {
    const pass = createRimLightningPass() as RimLightningPass;
    const ring = debugRing();
    const viewports: number[][] = [];
    const scissors: number[][] = [];
    const draws: number[][] = [];
    const selectedLabels: string[] = [];

    const fakeDevice = {
      features: new Set(['shader-f16']),
      createShaderModule: () => ({}),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createRenderPipelineAsync: async (desc: { label?: string }) => ({ label: desc?.label }),
      createBuffer: () => ({ destroy: () => {} }),
      createBindGroup: () => ({}),
      queue: { writeBuffer: () => {} },
    } as unknown as GPUDevice;

    await pass.init(fakeDevice, ring);
    expect(pass.lastUsedF16).toBe(true);
    expect(pass.usingF16).toBe(true);
    pass.setCells([
      {
        pos: { ts0: 0, s: 800, u: 0, h: 0 },
        spanS: 2600,
        sheetHeightM: 1200,
        baseAltitudeM: 1400,
        intensity: 0.9,
        palette: 'cobalt-cyan',
      },
    ]);
    pass.setActivity({ skyLight: 0.2, stormIntensity: 0.9, eclipseBoost: 0.3, pulseHz: 0.22 });

    pass.encode({
      ring,
      view: { ts0: 0, s: 0, u: 0, h: 50, yaw: 0, pitch: 0.1, fovRad: 1.1, timeS: 10 },
      width: 1280,
      height: 720,
      timeS: 10,
      frameUniforms: {} as GPUBuffer,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      encoder: {} as GPUCommandEncoder,
      targets: { internalWidth: 640, internalHeight: 360 },
      sharedColorPass: {
        hasDepth: false,
        encoder: {
          setViewport: (...args: number[]) => viewports.push(args),
          setScissorRect: (...args: number[]) => scissors.push(args),
          setPipeline: (p: { label?: string }) => selectedLabels.push(p?.label ?? ''),
          setBindGroup: () => {},
          draw: (...args: number[]) => draws.push(args),
        },
      },
    } as never);

    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastInstanceCount).toBe(LIGHTNING_SEGMENTS_PER_CELL);
    expect(selectedLabels).toEqual(['rim-lightning (depthless)']);
    expect(viewports).toEqual([[0, 0, 640, 360, 0, 1]]);
    expect(scissors).toEqual([[0, 0, 640, 360]]);
    expect(draws).toEqual([[4, LIGHTNING_SEGMENTS_PER_CELL]]);

    selectedLabels.length = 0;
    pass.encode({
      ring,
      view: { ts0: 0, s: 0, u: 0, h: 50, yaw: 0, pitch: 0.1, fovRad: 1.1, timeS: 10 },
      width: 1280,
      height: 720,
      timeS: 10,
      frameUniforms: {} as GPUBuffer,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      encoder: {} as GPUCommandEncoder,
      sharedColorPass: {
        hasDepth: true,
        hasReadOnlyDepth: true,
        encoder: {
          setViewport: () => {},
          setScissorRect: () => {},
          setPipeline: (p: { label?: string }) => selectedLabels.push(p?.label ?? ''),
          setBindGroup: () => {},
          draw: () => {},
        },
      },
    } as never);
    expect(pass.lastCoalesced).toBe(true);
    expect(selectedLabels).toEqual(['rim-lightning (early-z)']);

    // sharedColorPass missing .encoder cleanly falls back to standalone render pass.
    selectedLabels.length = 0;
    const rpEnd = vi.fn();
    pass.encode({
      ring,
      view: { ts0: 0, s: 0, u: 0, h: 50, yaw: 0, pitch: 0.1, fovRad: 1.1, timeS: 10 },
      width: 1280,
      height: 720,
      timeS: 10,
      frameUniforms: {} as GPUBuffer,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      encoder: {
        beginRenderPass: () => ({
          setViewport: () => {},
          setScissorRect: () => {},
          setPipeline: (p: { label?: string }) => selectedLabels.push(p?.label ?? ''),
          setBindGroup: () => {},
          draw: () => {},
          end: rpEnd,
        }),
      },
      sharedColorPass: { hasDepth: false },
    } as never);
    expect(pass.lastCoalesced).toBe(false);
    expect(pass.lastSkipReason).toBe('ok');
    expect(selectedLabels).toEqual(['rim-lightning (early-z)']);
    expect(rpEnd).toHaveBeenCalledTimes(1);
    pass.destroy();
  });
});
