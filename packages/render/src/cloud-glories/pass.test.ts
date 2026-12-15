import { PASS_ORDER, type RingSpec, type ViewState } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { packCloudGloriesInto, wrapCloudGloriesAbsS } from './model.ts';
import * as localPassModule from './pass.ts';
import {
  buildCloudGloriesShaderWgsl,
  CLOUD_GLORIES_HDR_CAP,
  CLOUD_GLORIES_PASS_ORDER,
  CLOUD_GLORIES_SHADER_F16_WGSL,
  CLOUD_GLORIES_SHADER_WGSL,
  createCloudGloriesPass,
  flag,
} from './pass.ts';
import {
  CLOUD_GLORIES_UNIFORM_FLOATS,
  cloudGloriesOneillBandPairCount,
  createCloudGloriesPackResult,
  createCloudGloriesScratch,
  isCloudGloriesVacuum,
  isCloudGloryInOneillWindow,
  resolveCloudGloriesHabitatMode,
} from './types.ts';

function makeView(overrides: Partial<ViewState> = {}): ViewState {
  return {
    ts0: 0,
    s: 1200,
    u: 0,
    h: 1200,
    yaw: 0,
    pitch: -0.65,
    fovRad: 1.15,
    timeS: 10.0,
    ...overrides,
  } as unknown as ViewState;
}

function makeMockDevice(hasF16: boolean) {
  const createdShaders: string[] = [];
  const destroyed: string[] = [];
  const device = {
    features: new Set<string>(hasF16 ? ['shader-f16'] : []),
    createBindGroupLayout: vi.fn(() => ({ label: 'bgl' })),
    createPipelineLayout: vi.fn(() => ({ label: 'pl' })),
    createShaderModule: vi.fn((desc: { code: string }) => {
      createdShaders.push(desc.code);
      return { label: 'sm' };
    }),
    createRenderPipelineAsync: vi.fn(async (desc: { label?: string }) => ({
      label: desc.label ?? 'rp',
    })),
    createBuffer: vi.fn((desc: { label?: string; size: number }) => ({
      label: desc.label ?? 'buf',
      size: desc.size,
      destroy: () => destroyed.push(desc.label ?? 'buf'),
    })),
    createBindGroup: vi.fn(() => ({ label: 'bg' })),
    queue: { writeBuffer: vi.fn() },
  };
  return { device: device as unknown as GPUDevice, createdShaders, destroyed };
}

describe('CloudGloriesPass (?flags=cloud-glories, order 314)', () => {
  it('registers behind ?flags=cloud-glories at verified-unused order PASS_ORDER.clouds + 4 (314)', () => {
    const all = [{ id: 'cloud-glories', module: localPassModule }] satisfies PassEntry[];
    expect(flag).toBe('cloud-glories');
    expect(CLOUD_GLORIES_PASS_ORDER).toBe(PASS_ORDER.clouds + 4);
    expect(CLOUD_GLORIES_PASS_ORDER).toBe(314);
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'cloud-glories')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'cloud-glories')).toBe(true);
    expect(CLOUD_GLORIES_HDR_CAP).toBeLessThanOrEqual(0.6);
  });

  it('keeps WGSL power-free, derivative-free, strictly ordered smoothstep(lo < hi), and dual f16/f32 clean', () => {
    const f32Code = buildCloudGloriesShaderWgsl(false);
    const f16Code = buildCloudGloriesShaderWgsl(true);
    expect(f32Code).toBe(CLOUD_GLORIES_SHADER_WGSL);
    expect(f16Code).toBe(CLOUD_GLORIES_SHADER_F16_WGSL);
    expect(f32Code).not.toContain('enable f16;');
    expect(f16Code).toContain('enable f16;');
    expect(f16Code).toContain('alias cgf16 = f16;');
    expect(f32Code).toContain('alias cgf16 = f32;');

    for (const src of [f32Code, f16Code]) {
      expect(src).toContain('fn clampCloudGloriesHdr(');
      expect(src).toContain('safeCap / max(peak, 1e-6)');
      expect(src).toContain('vec4<f32>(2.0, 2.0, 0.0, 1.0)');
      expect(src).not.toMatch(/\bdiscard\b/i);
      expect(src).not.toMatch(/\b([a-zA-Z_]\w*)\s*==\s*\1\b/);
      expect(src).not.toMatch(/\bnormalize\s*\(/);
      expect(src).not.toMatch(/\bpow\s*\(/);
      expect(src).not.toMatch(/\b(dpdx|dpdy|fwidth)\w*\s*\(/);
      expect(src).not.toMatch(/\bmeta\s*:/);
      const matches = src.matchAll(/smoothstep\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,/g);
      let checked = 0;
      for (const m of matches) {
        expect(Number(m[1])).toBeLessThan(Number(m[2]));
        checked++;
      }
      expect(checked).toBeGreaterThanOrEqual(3);
    }
  });

  it('normalizes O’Neill Option B even 6 & odd 3 Land-Strip moisture zones', () => {
    const base = debugRing();
    const optionA: RingSpec = {
      ...base,
      radiusM: 3200,
      circumferenceM: 2 * Math.PI * 3200,
      widthM: 24_000,
      ends: 'caps',
      bands: 0,
    };
    const optionB6: RingSpec = { ...optionA, bands: 6 };
    const optionB3: RingSpec = { ...optionA, bands: 3 };
    const circ = optionB6.circumferenceM;

    expect(resolveCloudGloriesHabitatMode(base)).toBe('open-ring');
    expect(resolveCloudGloriesHabitatMode(optionA)).toBe('oneill-option-a');
    expect(resolveCloudGloriesHabitatMode(optionB6)).toBe('oneill-option-b');
    expect(resolveCloudGloriesHabitatMode(optionB3)).toBe('oneill-option-b');

    for (const r of [optionB6, optionB3]) {
      expect(isCloudGloryInOneillWindow(r, circ * (1 / 12))).toBe(false);
      expect(isCloudGloryInOneillWindow(r, circ * (3 / 12))).toBe(true);
      expect(isCloudGloryInOneillWindow(r, circ * (7 / 12))).toBe(true);
    }

    // Defaulted `oneill-banded-v1` (bands omitted) resolves to 3 pairs & option-b; caps at 12; Option A -> 0
    const defaultedBanded = {
      ...optionA,
      bands: undefined,
      generator: 'oneill-banded-v1',
    } as unknown as RingSpec;
    expect(cloudGloriesOneillBandPairCount(defaultedBanded)).toBe(3);
    expect(resolveCloudGloriesHabitatMode(defaultedBanded)).toBe('oneill-option-b');
    expect(isCloudGloryInOneillWindow(defaultedBanded, circ * (1 / 12))).toBe(false);
    expect(isCloudGloryInOneillWindow(defaultedBanded, circ * (3 / 12))).toBe(true);
    expect(cloudGloriesOneillBandPairCount({ ...optionA, bands: 30 })).toBe(12);
    expect(cloudGloriesOneillBandPairCount(optionA)).toBe(0);
  });

  it('enforces night, vacuum, underground, space, looking-away & wrecked fast-skips and packs within CPU budget', async () => {
    const ring = debugRing();
    const vacuumRing: RingSpec = {
      ...ring,
      atmosphere: { ...ring.atmosphere, density: 0.03 },
    };
    const wreckedRing = { ...ring, condition: '  WReCkEd  ' } as unknown as RingSpec;
    expect(isCloudGloriesVacuum(ring)).toBe(false);
    expect(isCloudGloriesVacuum(vacuumRing)).toBe(true);

    // Overflow-safe wrapCloudGloriesAbsS stays finite at extreme ts0 and normalizes -0 -> 0
    const extremeS = wrapCloudGloriesAbsS({ ts0: 1e305, s: 77.5 }, ring.circumferenceM);
    expect(Number.isFinite(extremeS)).toBe(true);
    expect(extremeS).toBeGreaterThanOrEqual(0);
    expect(extremeS).toBeLessThan(ring.circumferenceM);
    expect(Object.is(wrapCloudGloriesAbsS({ ts0: 0, s: -0 }, ring.circumferenceM), 0)).toBe(true);

    const scratch = createCloudGloriesScratch();
    const res = createCloudGloriesPackResult();
    const uniforms = new Float32Array(CLOUD_GLORIES_UNIFORM_FLOATS);
    // Sun behind camera & high (+z), anti-solar point directly ahead & downward (+x, -z).
    const sunBehind = { sunDir: [-0.72, 0.0, 0.69] as const, sunVisible: 1.0, skyLight: 1.0 };

    // Night skip (sun below horizon)
    packCloudGloriesInto(
      ring,
      makeView(),
      10,
      1920,
      1080,
      true,
      false,
      { sunDir: [-0.7, 0, -0.3], sunVisible: 0 },
      scratch,
      res,
      uniforms,
      false,
    );
    expect(res.active).toBe(false);
    expect(res.skipReason).toBe('night');

    // Vacuum skip
    packCloudGloriesInto(
      vacuumRing,
      makeView(),
      10,
      1920,
      1080,
      true,
      false,
      sunBehind,
      scratch,
      res,
      uniforms,
      false,
    );
    expect(res.active).toBe(false);
    expect(res.skipReason).toBe('vacuum');

    // Underground skip (< -2 m)
    packCloudGloriesInto(
      ring,
      makeView({ h: -5 }),
      10,
      1920,
      1080,
      true,
      false,
      sunBehind,
      scratch,
      res,
      uniforms,
      false,
    );
    expect(res.active).toBe(false);
    expect(res.skipReason).toBe('underground');

    // Space skip (> 18 km)
    packCloudGloriesInto(
      ring,
      makeView({ h: 20_000 }),
      10,
      1920,
      1080,
      true,
      false,
      sunBehind,
      scratch,
      res,
      uniforms,
      false,
    );
    expect(res.active).toBe(false);
    expect(res.skipReason).toBe('space');

    // Wrecked skip
    packCloudGloriesInto(
      wreckedRing,
      makeView(),
      10,
      1920,
      1080,
      true,
      false,
      sunBehind,
      scratch,
      res,
      uniforms,
      false,
    );
    expect(res.active).toBe(false);
    expect(res.skipReason).toBe('wrecked');

    // Looking away from anti-solar hemisphere (yaw = PI, pitch = +0.8 looking toward sun!)
    packCloudGloriesInto(
      ring,
      makeView({ yaw: Math.PI, pitch: 0.75 }),
      10,
      1920,
      1080,
      true,
      false,
      sunBehind,
      scratch,
      res,
      uniforms,
      false,
    );
    expect(res.active).toBe(false);
    expect(res.skipReason).toBe('looking-away');

    // Active downward anti-solar view packs within CPU budget (< 0.05 ms real; 10x CI = 0.50 ms).
    const N = 200;
    const view = makeView({ yaw: 0, pitch: -0.75, h: 1200 });
    const budget = await measureBudget(
      () => {
        for (let k = 0; k < N; k++) {
          packCloudGloriesInto(
            ring,
            view,
            10 + k * 0.016,
            1920,
            1080,
            true,
            false,
            sunBehind,
            scratch,
            res,
            uniforms,
            false,
          );
        }
      },
      { rounds: 5, warmups: 2, pauseMs: 10 },
    );
    expect(res.active).toBe(true);
    expect(res.skipReason).toBe('ok');
    expect(res.strength).toBeGreaterThan(0.5);
    const perFrameRaw = budget.ms / N;
    const perFrameNorm = budget.normalisedMs / N;
    console.info(
      `packCloudGloriesInto raw=${perFrameRaw.toFixed(4)}ms norm=${perFrameNorm.toFixed(4)}ms (factor=${budget.runnerFactor.toFixed(2)})`,
    );
    expect(perFrameNorm).toBeLessThan(0.5);
  });

  it('compiles shader-f16 & f32 fallback, applies scaled viewport on coalesced & standalone paths, freezes reducedMotion, and cleans up in destroy()', async () => {
    const ring = debugRing();
    for (const hasF16 of [true, false]) {
      const { device, createdShaders, destroyed } = makeMockDevice(hasF16);
      const pass = createCloudGloriesPass();
      pass.setDebugOverride({ sunDir: [-0.72, 0.0, 0.69], sunVisible: 1.0, skyLight: 1.0 });
      await pass.init(device, ring);
      await pass.warmupGpu();
      expect(pass.usingF16).toBe(hasF16);
      expect(pass.getStats().usingF16).toBe(hasF16);
      expect(createdShaders[0]?.includes('enable f16;')).toBe(hasF16);

      const sharedSetViewport = vi.fn();
      const sharedDraw = vi.fn();
      const sharedPass = {
        setViewport: sharedSetViewport,
        setScissorRect: vi.fn(),
        setPipeline: vi.fn(),
        setBindGroup: vi.fn(),
        draw: sharedDraw,
      };
      const baseCtx: HifiFrameContext = {
        device,
        encoder: {
          beginRenderPass: vi.fn(() => {
            throw new Error('should coalesce');
          }),
        } as unknown as GPUCommandEncoder,
        colorView: { label: 'color' } as unknown as GPUTextureView,
        depthView: { label: 'depth' } as unknown as GPUTextureView,
        frameUniforms: { label: 'frame' } as unknown as GPUBuffer,
        width: 1920,
        height: 1080,
        timeS: 44.0,
        dtS: 0.016,
        quality: 'high',
        origin: { absS: 1200, u: 0, h: 1200 },
        ring,
        view: makeView({ yaw: 0, pitch: -0.75, h: 1200, timeS: 44.0 }),
        targets: { internalWidth: 1280, internalHeight: 720 } as HifiFrameContext['targets'],
        sharedColorPass: {
          encoder: sharedPass as unknown as GPURenderPassEncoder,
          hasDepth: true,
          hasReadOnlyDepth: true,
        },
      };

      pass.encode(baseCtx);
      expect(sharedSetViewport).toHaveBeenCalledWith(0, 0, 1280, 720, 0, 1);
      expect(sharedDraw).toHaveBeenCalledWith(6, 1);
      expect(pass.getStats().lastCoalesced).toBe(true);
      expect(pass.lastUploadedBytes).toBeGreaterThan(0);
      expect(pass.getLastUniforms()[20]).toBeCloseTo(44.0, 4);

      // Coalesced draw works without standalone colorView/encoder and skips redundant writeBuffer on identical frame
      const writesBeforeDedup = (device.queue.writeBuffer as ReturnType<typeof vi.fn>).mock.calls
        .length;
      pass.encode({
        ...baseCtx,
        colorView: undefined as unknown as GPUTextureView,
        encoder: {} as unknown as GPUCommandEncoder,
      });
      expect(pass.lastUploadedBytes).toBe(0);
      expect(device.queue.writeBuffer).toHaveBeenCalledTimes(writesBeforeDedup);

      pass.setReducedMotion(true);
      const standaloneSetViewport = vi.fn();
      const standaloneDraw = vi.fn();
      const standaloneEnd = vi.fn();
      const standaloneCtx: HifiFrameContext = {
        ...baseCtx,
        sharedColorPass: undefined,
        encoder: {
          beginRenderPass: vi.fn(() => ({
            setViewport: standaloneSetViewport,
            setScissorRect: vi.fn(),
            setPipeline: vi.fn(),
            setBindGroup: vi.fn(),
            draw: standaloneDraw,
            end: standaloneEnd,
          })),
        } as unknown as GPUCommandEncoder,
      };
      pass.encode(standaloneCtx);
      expect(standaloneSetViewport).toHaveBeenCalledWith(0, 0, 1280, 720, 0, 1);
      expect(standaloneDraw).toHaveBeenCalledWith(6, 1);
      expect(standaloneEnd).toHaveBeenCalledTimes(1);
      expect(pass.getStats().lastCoalesced).toBe(false);
      expect(pass.getLastUniforms()[20]).toBe(0);
      expect(pass.getLastUniforms()[21]).toBe(1);

      pass.destroy();
      expect(pass.usingF16).toBe(false);
      expect(destroyed).toContain('cloud-glories.uniforms');
    }
  });

  it('compiles CG_EARLY_Z less read-only depth pipeline, eliminates discard, and handles sync fallback & abort', async () => {
    for (const src of [CLOUD_GLORIES_SHADER_WGSL, CLOUD_GLORIES_SHADER_F16_WGSL]) {
      expect(src).toContain('override CG_EARLY_Z: bool = false;');
      expect(src).not.toMatch(/\bdiscard\s*;/);
      expect(src).toContain('cgIncludeBoundPt');
    }

    const pipelineDescs: GPURenderPipelineDescriptor[] = [];
    const syncDevice = {
      features: new Set<string>(),
      createBindGroupLayout: () => ({ label: 'bgl' }),
      createPipelineLayout: () => ({ label: 'pl' }),
      createShaderModule: () => ({ label: 'sm' }),
      createRenderPipeline: (desc: GPURenderPipelineDescriptor) => {
        pipelineDescs.push(desc);
        return { label: desc.label };
      },
      createBuffer: () => ({ destroy: () => {} }),
      createBindGroup: () => ({ label: 'bg' }),
      queue: { writeBuffer: () => {} },
    } as unknown as GPUDevice;

    const ring = debugRing();
    const pass = createCloudGloriesPass();
    await pass.init(syncDevice, ring);
    expect(pipelineDescs).toHaveLength(0);
    await pass.warmupGpu();
    expect(pipelineDescs).toHaveLength(2);
    expect(pipelineDescs[0]?.depthStencil).toBeUndefined();
    expect(pipelineDescs[1]?.depthStencil).toMatchObject({
      depthWriteEnabled: false,
      depthCompare: 'less',
    });
    expect(pipelineDescs[1]?.vertex.constants).toEqual({ CG_EARLY_Z: 1 });
    expect(pipelineDescs[1]?.fragment?.constants).toEqual({ CG_EARLY_Z: 1 });
    pass.destroy();

    let resolvePipe!: (v: unknown) => void;
    const pendingDevice = {
      features: new Set<string>(),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createShaderModule: () => ({}),
      createRenderPipelineAsync: () =>
        new Promise((r) => {
          resolvePipe = r;
        }),
      createBuffer: () => ({ destroy: () => {} }),
      createBindGroup: () => ({}),
      queue: { writeBuffer: () => {} },
    } as unknown as GPUDevice;
    const abortedPass = createCloudGloriesPass();
    await abortedPass.init(pendingDevice, ring);
    const warmupPromise = abortedPass.warmupGpu();
    abortedPass.destroy();
    resolvePipe({});
    await warmupPromise;
    expect(abortedPass.getStats().lastSkipReason).toBe('uninitialized');

    // shader-f16 compile failure falls back cleanly to f32, and async pipeline rejection falls back to sync
    const fbLabels: string[] = [];
    const fbDevice = {
      features: new Set<string>(['shader-f16']),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createShaderModule: (d: { label?: string }) => {
        fbLabels.push(d.label ?? '');
        if (d.label?.includes('f16')) throw new Error('simulated f16 compile fail');
        return {};
      },
      createRenderPipeline: (desc: GPURenderPipelineDescriptor) => ({ label: desc.label }),
      createRenderPipelineAsync: () => Promise.reject(new Error('simulated async fail')),
      createBuffer: () => ({ destroy: () => {} }),
      createBindGroup: () => ({}),
      queue: { writeBuffer: () => {} },
    } as unknown as GPUDevice;
    const fbPass = createCloudGloriesPass();
    await fbPass.init(fbDevice, ring);
    await fbPass.warmupGpu();
    expect(fbPass.usingF16).toBe(false);
    expect(fbLabels).toContain('cloud-glories-f16');
    expect(fbLabels).toContain('cloud-glories-f32');
    fbPass.destroy();
  });

  it('defers GPU pipeline compilation out of init() and compiles lazily on encode() (#5009)', async () => {
    const ring = debugRing();
    const { device: asyncDevice, createdShaders: asyncShaders } = makeMockDevice(false);
    const createdSyncShaders: string[] = [];
    const destroyed: string[] = [];
    const device = {
      ...asyncDevice,
      createShaderModule: vi.fn((desc: { code: string }) => {
        createdSyncShaders.push(desc.code);
        return { label: 'sm' };
      }),
      createRenderPipeline: vi.fn((desc: { label?: string }) => ({ label: desc.label ?? 'rp' })),
      createBuffer: vi.fn((desc: { label?: string; size: number }) => ({
        label: desc.label ?? 'buf',
        size: desc.size,
        destroy: () => destroyed.push(desc.label ?? 'buf'),
      })),
    } as unknown as GPUDevice;
    const pass = createCloudGloriesPass();
    await pass.init(device, ring);
    expect(createdSyncShaders).toHaveLength(0);
    expect(asyncShaders).toHaveLength(0);

    // Night skip compiles 0 shaders/pipelines.
    pass.setDebugOverride({ sunDir: [-0.7, 0, -0.3], sunVisible: 0 });
    pass.encode({
      device,
      encoder: { beginRenderPass: vi.fn() } as unknown as GPUCommandEncoder,
      colorView: {} as unknown as GPUTextureView,
      depthView: {} as unknown as GPUTextureView,
      frameUniforms: {} as unknown as GPUBuffer,
      width: 1280,
      height: 720,
      timeS: 10,
      dtS: 0.016,
      quality: 'high',
      ring,
      view: makeView({ yaw: 0, pitch: -0.75, h: 1200 }),
    } as unknown as HifiFrameContext);
    expect(createdSyncShaders).toHaveLength(0);
    expect(pass.getStats().lastSkipReason).toBe('night');

    // First active frame lazily compiles once and frees cleanly in destroy().
    pass.setDebugOverride({ sunDir: [-0.72, 0.0, 0.69], sunVisible: 1.0, skyLight: 1.0 });
    pass.encode({
      device,
      encoder: {} as unknown as GPUCommandEncoder,
      colorView: {} as unknown as GPUTextureView,
      depthView: {} as unknown as GPUTextureView,
      frameUniforms: {} as unknown as GPUBuffer,
      width: 1280,
      height: 720,
      timeS: 10,
      dtS: 0.016,
      quality: 'high',
      ring,
      view: makeView({ yaw: 0, pitch: -0.75, h: 1200 }),
      sharedColorPass: {
        encoder: {
          setViewport: vi.fn(),
          setScissorRect: vi.fn(),
          setPipeline: vi.fn(),
          setBindGroup: vi.fn(),
          draw: vi.fn(),
        } as unknown as GPURenderPassEncoder,
        hasDepth: true,
        hasReadOnlyDepth: true,
      },
    } as unknown as HifiFrameContext);
    expect(createdSyncShaders).toHaveLength(1);
    expect(pass.getStats().drawCalls).toBe(1);
    pass.destroy();
    expect(destroyed).toContain('cloud-glories.uniforms');
  });
});
