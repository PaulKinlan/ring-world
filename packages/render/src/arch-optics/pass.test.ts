import type { RingSpec } from '@arcward/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import {
  ARCH_OPTICS_FLAG,
  ARCH_OPTICS_PASS_ORDER,
  ARCH_OPTICS_UNIFORM_BYTES,
  ARCH_OPTICS_UNIFORM_FLOATS,
  archOceanGlint,
  archSeedPhaseRad,
  archTerminatorWarmth,
  packArchOpticsUniforms,
  shouldSkipArchOptics,
} from './model.ts';
import {
  ARCH_OPTICS_SHADER_F16_WGSL,
  ARCH_OPTICS_SHADER_WGSL,
  ArchOpticsPass,
  buildArchOpticsShaderWgsl,
  flag,
} from './pass.ts';

const MOCK_GPU_SHADER_STAGE = { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
const MOCK_GPU_BUFFER_USAGE = { UNIFORM: 64, COPY_DST: 8 };

function squaresRing(): RingSpec {
  const base = debugRing();
  return {
    ...base,
    seed: 987654321n,
    oceanFraction: 0.45,
    light: {
      kind: 'squares',
      plates: {
        count: 20,
        plateRadiusM: base.radiusM * 0.28,
        angularLength: Math.PI / 20,
        periodS: 86_400,
        phase: 0,
      },
    },
  };
}

function makeMockGpu(options: { deferAsync?: boolean; failPipeline?: boolean } = {}) {
  const destroyed: string[] = [];
  const draws: number[] = [];
  const writes: Float32Array[] = [];
  const viewports: Array<[number, number, number, number, number, number]> = [];
  const scissors: Array<[number, number, number, number]> = [];
  const passDescs: GPURenderPassDescriptor[] = [];
  let passBegins = 0;
  let passEnds = 0;
  let sharedEnds = 0;
  let resolveAsync: ((pipeline: GPURenderPipeline) => void) | null = null;

  const makeEncoder = (isShared: boolean) =>
    ({
      setViewport: vi.fn(
        (x: number, y: number, w: number, h: number, minD: number, maxD: number) => {
          viewports.push([x, y, w, h, minD, maxD]);
        },
      ),
      setScissorRect: vi.fn((x: number, y: number, w: number, h: number) => {
        scissors.push([x, y, w, h]);
      }),
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      draw: vi.fn((vertexCount: number) => {
        draws.push(vertexCount);
      }),
      end: vi.fn(() => {
        if (isShared) sharedEnds++;
        else passEnds++;
      }),
    }) as unknown as GPURenderPassEncoder;

  const device = {
    createShaderModule: vi.fn(() => ({}) as GPUShaderModule),
    createBindGroupLayout: vi.fn(() => ({}) as GPUBindGroupLayout),
    createPipelineLayout: vi.fn(() => ({}) as GPUPipelineLayout),
    createRenderPipeline: vi.fn(() => {
      if (options.failPipeline) throw new Error('pipeline failed');
      return {} as GPURenderPipeline;
    }),
    createRenderPipelineAsync: vi.fn(() => {
      if (options.failPipeline) return Promise.reject(new Error('pipeline failed'));
      if (options.deferAsync) {
        return new Promise<GPURenderPipeline>((res) => {
          resolveAsync = res;
        });
      }
      return Promise.resolve({} as GPURenderPipeline);
    }),
    createBindGroup: vi.fn(() => ({}) as GPUBindGroup),
    createBuffer: vi.fn((desc: { label?: string }) => ({
      destroy: () => destroyed.push(desc.label ?? 'buf'),
    })),
    queue: {
      writeBuffer: vi.fn(
        (
          _buffer: GPUBuffer,
          _offset: number,
          data: ArrayBufferLike | ArrayBufferView,
          dataOffset = 0,
          size?: number,
        ) => {
          const ab = ArrayBuffer.isView(data) ? data.buffer : data;
          const byteOff = (ArrayBuffer.isView(data) ? data.byteOffset : 0) + dataOffset;
          const byteLen = size ?? ab.byteLength - byteOff;
          writes.push(new Float32Array(ab.slice(byteOff, byteOff + byteLen)));
        },
      ),
    },
  } as unknown as GPUDevice;

  const makeCtx = (
    overrides: {
      timeS?: number;
      useShared?: boolean;
      sharedHasDepth?: boolean;
      width?: number;
      height?: number;
      internalWidth?: number;
      internalHeight?: number;
    } = {},
  ): HifiFrameContext => {
    const sharedEncoder = makeEncoder(true);
    const encoder = {
      beginRenderPass: vi.fn((desc: GPURenderPassDescriptor) => {
        passDescs.push(desc);
        passBegins++;
        return makeEncoder(false);
      }),
    } as unknown as GPUCommandEncoder;
    const t = overrides.timeS ?? 120;
    return {
      device,
      encoder,
      frameUniforms: {} as GPUBuffer,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      width: overrides.width ?? 1920,
      height: overrides.height ?? 1080,
      ...(overrides.internalWidth !== undefined || overrides.internalHeight !== undefined
        ? {
            targets: {
              internalWidth: overrides.internalWidth ?? 960,
              internalHeight: overrides.internalHeight ?? 540,
            },
          }
        : {}),
      quality: 'high',
      timeS: t,
      dtS: 1 / 60,
      frameIndex: 1,
      origin: { absS: 0, ts0: 0, s: 0, u: 0, h: 0 },
      view: {
        ts0: 0,
        s: 0,
        u: 0,
        h: 10,
        yaw: 0,
        pitch: 0.9,
        fovRad: 1.1,
        timeS: t,
      },
      ring: squaresRing(),
      ...(overrides.useShared
        ? {
            sharedColorPass: {
              encoder: sharedEncoder,
              hasDepth: overrides.sharedHasDepth ?? true,
            },
          }
        : {}),
    } as unknown as HifiFrameContext;
  };

  return {
    device,
    destroyed,
    draws,
    writes,
    viewports,
    scissors,
    passDescs,
    finishAsync: () => resolveAsync?.({} as GPURenderPipeline),
    getPassCounts: () => ({ passBegins, passEnds, sharedEnds }),
    makeCtx,
  };
}

describe('ArchOpticsPass model, WGSL invariants, and lifecycle (?flags=arch-optics)', () => {
  beforeEach(() => {
    vi.stubGlobal('GPUShaderStage', MOCK_GPU_SHADER_STAGE);
    vi.stubGlobal('GPUBufferUsage', MOCK_GPU_BUFFER_USAGE);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('auto-discovers strictly behind ?flags=arch-optics at order 262 between sky (260) and delighters (265)', () => {
    const all = discoverPasses();
    const entry = all.find((p) => p.id === 'arch-optics');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(ARCH_OPTICS_FLAG);
    expect(flag).toBe('arch-optics');
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'arch-optics')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'arch-optics')).toBe(true);
    const pass = new ArchOpticsPass();
    expect(pass.order).toBe(ARCH_OPTICS_PASS_ORDER);
    expect(pass.order).toBe(262);
  });

  it('computes deterministic seed phase, terminator warmth bell, and sub-solar ocean glint mirrors', () => {
    const pA = archSeedPhaseRad(42n);
    const pB = archSeedPhaseRad(42n);
    expect(pA).toBe(pB);
    expect(pA).toBeGreaterThanOrEqual(0);
    expect(pA).toBeLessThan(Math.PI * 2);

    // Terminator warmth strictly 0 in deep night and full noon, peaking along shadow-square edges.
    expect(archTerminatorWarmth(0, 0.02)).toBe(0);
    expect(archTerminatorWarmth(0.015, 0.03)).toBe(0);
    expect(archTerminatorWarmth(0.27, 0.3)).toBe(1);
    expect(archTerminatorWarmth(0, 0.25)).toBeGreaterThan(0.7);
    expect(archTerminatorWarmth(0.95, 0.96)).toBe(0);
    expect(archTerminatorWarmth(1, 1)).toBe(0);
    expect(archTerminatorWarmth(Number.NaN)).toBe(0);

    // Sub-solar ocean glint scales cleanly with waterMask, sunVisible, and half-vector alignment.
    expect(archOceanGlint(1, 0.2, 0, 1, 0.8)).toBe(0);
    expect(archOceanGlint(1, 0.2, 1, 0, 0.8)).toBe(0);
    const aligned = archOceanGlint(0.99, 0.25, 1, 1, 0.8);
    const offAxis = archOceanGlint(0.4, 0.25, 1, 1, 0.8);
    expect(aligned).toBeGreaterThan(0.15);
    expect(aligned).toBeGreaterThan(offAxis * 20);
  });

  it('skips O-Neill cylinders (ends === caps) and dry airless rings with 0 GPU draws', async () => {
    const ring = squaresRing();
    const cylinder: RingSpec = { ...ring, ends: 'caps' };
    const dryAirless: RingSpec = {
      ...ring,
      oceanFraction: 0,
      atmosphere: { ...ring.atmosphere, density: 0 },
    };
    expect(shouldSkipArchOptics(ring)).toBe(false);
    expect(shouldSkipArchOptics(cylinder)).toBe(true);
    expect(shouldSkipArchOptics(dryAirless)).toBe(true);
    expect(shouldSkipArchOptics(null)).toBe(true);

    const gpu = makeMockGpu();
    const pass = new ArchOpticsPass();
    await pass.init(gpu.device, cylinder);
    pass.encode(gpu.makeCtx());
    expect(pass.lastDrawCalls).toBe(0);
    expect(gpu.writes.length).toBe(0);
    expect(gpu.draws.length).toBe(0);

    pass.setRing(dryAirless);
    pass.encode(gpu.makeCtx());
    expect(pass.lastDrawCalls).toBe(0);
    expect(gpu.writes.length).toBe(0);

    pass.destroy();
  });

  it('coalesces into sharedColorPass, freezes drift under reducedMotion, and enforces WGSL invariants', async () => {
    // WGSL safety: zero pow(), uniform-flow dpdx/dpdy, Metal-3-safe lightSampleAtVec4x4,
    // exterior-hull rejection (`cCyl < 0`) and cancellation-free inner root.
    expect(ARCH_OPTICS_SHADER_WGSL).not.toMatch(/\bpow\s*\(/);
    expect(ARCH_OPTICS_SHADER_WGSL).toContain('lightSampleAtVec4x4(');
    expect(ARCH_OPTICS_SHADER_WGSL).toContain('let ddx = dpdx(dir);');
    expect(ARCH_OPTICS_SHADER_WGSL).toContain('let ddy = dpdy(dir);');
    expect(ARCH_OPTICS_SHADER_WGSL).toContain('let tNear = (-cCyl) / max(b + sDisc, 1e-30);');
    expect(ARCH_OPTICS_SHADER_WGSL).toContain(
      'select(cCyl / max(sDisc - b, 1e-30), (b + sDisc) / a, b >= 0.0)',
    );

    const gpu = makeMockGpu();
    const pass = new ArchOpticsPass();
    const ring = squaresRing();
    await pass.init(gpu.device, ring);

    // Coalesced sharedColorPass (hasDepth: true) draws fullscreen triangle without own begin/end.
    pass.encode(
      gpu.makeCtx({
        timeS: 420,
        useShared: true,
        sharedHasDepth: true,
        internalWidth: 960,
        internalHeight: 540,
      }),
    );
    expect(pass.lastDrawCalls).toBe(1);
    expect(gpu.draws).toEqual([3]);
    expect(gpu.getPassCounts()).toEqual({ passBegins: 0, passEnds: 0, sharedEnds: 0 });
    expect(gpu.viewports).toEqual([[0, 0, 960, 540, 0, 1]]);
    expect(gpu.scissors).toEqual([[0, 0, 960, 540]]);
    expect(gpu.writes[0]?.byteLength).toBe(ARCH_OPTICS_UNIFORM_BYTES);
    expect(gpu.writes[0]?.[11]).toBe(420);

    // Below-datum basin height (`h = -15 m`) must be clamped via `clampSkyBasinHeightM` so
    // `cCyl` stays strictly positive (never flipping into exterior-hull branch).
    const basinCtx = gpu.makeCtx({ useShared: true, sharedHasDepth: true });
    basinCtx.view.h = -15;
    pass.encode(basinCtx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(gpu.writes.at(-1)?.[3]).toBeGreaterThan(0);

    // reducedMotion freezes driftS to exact 0 across advancing timeS.
    pass.setReducedMotion(true);
    pass.encode(gpu.makeCtx({ timeS: 9_999, useShared: true, sharedHasDepth: true }));
    expect(gpu.writes.at(-1)?.[11]).toBe(0);
    expect(gpu.writes.at(-1)?.[15]).toBe(1);

    // Standalone pass clears views in finally and cancels stale async init on destroy.
    pass.encode(gpu.makeCtx({ useShared: false }));
    expect(gpu.getPassCounts()).toEqual({ passBegins: 1, passEnds: 1, sharedEnds: 0 });
    const desc = gpu.passDescs.at(-1);
    expect(Array.from(desc?.colorAttachments ?? [])[0]?.view).toBeUndefined();
    expect(desc?.depthStencilAttachment?.view).toBeUndefined();
    pass.destroy();
    expect(gpu.destroyed).toContain('arch-optics-uniforms');

    // Stale async init cancelled cleanly without allocating buffer.
    const slowGpu = makeMockGpu({ deferAsync: true });
    const slowPass = new ArchOpticsPass();
    const pending = slowPass.init(slowGpu.device, ring);
    slowPass.destroy();
    slowGpu.finishAsync();
    await pending;
    expect(slowGpu.device.createBuffer).not.toHaveBeenCalled();

    // Non-finite skyCam input rejected safely.
    const scratch = new Float32Array(16);
    scratch[2] = Number.NaN;
    const out = new Float32Array(ARCH_OPTICS_UNIFORM_FLOATS);
    expect(packArchOpticsUniforms(ring, scratch, 10, false, null, out)).toBe(false);
  });

  it('builds conditional shader-f16/pure-f32 shaders, toggles usingF16 lifecycle, and guards encode before GPU writes', async () => {
    expect(buildArchOpticsShaderWgsl(false)).toBe(ARCH_OPTICS_SHADER_WGSL);
    expect(buildArchOpticsShaderWgsl(true)).toBe(ARCH_OPTICS_SHADER_F16_WGSL);
    expect(ARCH_OPTICS_SHADER_F16_WGSL).toContain('enable f16;');
    expect(ARCH_OPTICS_SHADER_WGSL).not.toContain('enable f16;');
    for (const wgsl of [ARCH_OPTICS_SHADER_WGSL, ARCH_OPTICS_SHADER_F16_WGSL]) {
      expect(wgsl).toContain('ARCH_NEAR_EXP2_K');
      expect(wgsl).toContain('if (outAtten <= 1e-4)');
      expect(wgsl).toContain('if (zonalEnv > 0.42)');
      expect(wgsl).not.toMatch(/\bpow\s*\(/);
    }

    const gpuF16 = makeMockGpu();
    (gpuF16.device as unknown as { features: Set<string> }).features = new Set(['shader-f16']);
    const passF16 = new ArchOpticsPass();
    await passF16.init(gpuF16.device, squaresRing());
    expect(passF16.usingF16).toBe(true);

    // Pre-write guards reject missing frameUniforms/encoder/views cleanly with zero buffer writes.
    const writesBefore = gpuF16.writes.length;
    const baseCtx = gpuF16.makeCtx({ useShared: false });
    passF16.encode({ ...baseCtx, frameUniforms: undefined } as unknown as HifiFrameContext);
    passF16.encode({ ...baseCtx, encoder: undefined } as unknown as HifiFrameContext);
    passF16.encode({ ...baseCtx, colorView: undefined } as unknown as HifiFrameContext);
    passF16.encode({ ...baseCtx, depthView: undefined } as unknown as HifiFrameContext);
    passF16.encode({
      ...baseCtx,
      encoder: {} as GPUCommandEncoder,
    } as unknown as HifiFrameContext);
    passF16.encode({
      ...baseCtx,
      sharedColorPass: { hasDepth: true, encoder: undefined },
      colorView: undefined,
    } as unknown as HifiFrameContext);
    expect(gpuF16.writes.length).toBe(writesBefore);
    expect(passF16.lastDrawCalls).toBe(0);

    // Standalone pass applies 5-arg viewport/scissor cleanly.
    passF16.encode(gpuF16.makeCtx({ useShared: false, internalWidth: 960, internalHeight: 540 }));
    expect(passF16.lastDrawCalls).toBe(1);
    expect(gpuF16.viewports.at(-1)).toEqual([0, 0, 960, 540, 0, 1]);
    expect(gpuF16.scissors.at(-1)).toEqual([0, 0, 960, 540]);

    passF16.destroy();
    expect(passF16.usingF16).toBe(false);
  });
});
