import type { RingSpec } from '@arcward/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import {
  ARCH_OPTICS_FLAG,
  ARCH_OPTICS_HDR_CAP,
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
    expect(gpu.writes[0]?.[19]).toBeCloseTo(ARCH_OPTICS_HDR_CAP, 5);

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

    // Standalone pass applies 5-arg dynamic viewport, clears views in finally, and cancels stale async init on destroy.
    pass.encode(gpu.makeCtx({ useShared: false, internalWidth: 800, internalHeight: 450 }));
    expect(gpu.getPassCounts()).toEqual({ passBegins: 1, passEnds: 1, sharedEnds: 0 });
    expect(gpu.viewports.at(-1)).toEqual([0, 0, 800, 450, 0, 1]);
    expect(gpu.scissors.at(-1)).toEqual([0, 0, 800, 450]);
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

  it('composes shader-f16 and f32 WGSL with strictly ordered smoothstep bounds, tracks usingF16, and skips O-Neill Option A & Option B', async () => {
    const f32Wgsl = buildArchOpticsShaderWgsl(false);
    const f16Wgsl = buildArchOpticsShaderWgsl(true);
    expect(f32Wgsl).toBe(ARCH_OPTICS_SHADER_WGSL);
    expect(f16Wgsl).toBe(ARCH_OPTICS_SHADER_F16_WGSL);
    expect(f32Wgsl).toContain('alias aof16 = f32;');
    expect(f32Wgsl).not.toContain('enable f16;');
    expect(f16Wgsl).toContain('enable f16;');
    expect(f16Wgsl).toContain('alias aof16 = f16;');
    expect(f16Wgsl).toContain('alias aovec3 = vec3<f16>;');

    for (const src of [f32Wgsl, f16Wgsl]) {
      expect(src).not.toMatch(/\bpow\s*\(/);
      expect(src).not.toMatch(/\bmeta\s*:/);
      expect(src).toContain('aoClampHdr(');
      const smoothsteps = [
        ...src.matchAll(/smoothstep\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,/g),
      ];
      expect(smoothsteps.length).toBeGreaterThanOrEqual(8);
      for (const m of smoothsteps) {
        expect(Number(m[1])).toBeLessThan(Number(m[2]));
      }
    }

    // O'Neill Option A (bands: 1) and Option B (even 6 & odd 3 -> 3L+3W) all fast-skip cleanly.
    const base = squaresRing();
    expect(shouldSkipArchOptics({ ...base, ends: 'caps', bands: 1 })).toBe(true);
    expect(shouldSkipArchOptics({ ...base, ends: 'caps', bands: 6 })).toBe(true);
    expect(shouldSkipArchOptics({ ...base, ends: 'caps', bands: 3 })).toBe(true);

    // Hardware shader-f16 selection vs f32 fallback + destroy() reset.
    const codes: string[] = [];
    const makeFeatDevice = (hasF16: boolean) => {
      const gpu = makeMockGpu();
      const dev = gpu.device as unknown as Record<string, unknown>;
      dev.features = new Set(hasF16 ? ['shader-f16'] : []);
      dev.createShaderModule = vi.fn((d: { code: string }) => {
        codes.push(d.code);
        return {} as GPUShaderModule;
      });
      return gpu.device;
    };

    const pass = new ArchOpticsPass({ reducedMotion: true });
    expect(pass.reducedMotion).toBe(true);
    await pass.init(makeFeatDevice(true), base);
    expect(pass.usingF16).toBe(true);
    expect(pass.lastUsedF16).toBe(true);
    expect(codes[0]).toContain('enable f16;');

    pass.destroy();
    expect(pass.usingF16).toBe(false);
    expect(pass.lastUsedF16).toBe(false);

    await pass.init(makeFeatDevice(false), base);
    expect(pass.usingF16).toBe(false);
    expect(pass.lastUsedF16).toBe(false);
    expect(codes[1]).toContain('alias aof16 = f32;');
    expect(codes[1]).not.toContain('enable f16;');
    pass.destroy();
  });

  it('hardens negative timeS wrap, Metal-3 ordered f32 HDR cap, shader-f16->f32 fallback, read-only-depth coalescing, pre-writeBuffer guard, and 0-byte upload dedup', async () => {
    const ring: RingSpec = {
      ...squaresRing(),
      light: {
        kind: 'orbital',
        orbit: { dayLengthS: 1e14, phase: Math.PI, tiltRad: 0.15 },
      },
    };

    // Negative timeS wraps cleanly into [0, 86400).
    const skyCam = new Float32Array(16);
    skyCam[2] = 1;
    const out = new Float32Array(ARCH_OPTICS_UNIFORM_FLOATS);
    expect(packArchOpticsUniforms(ring, skyCam, -120, false, null, out)).toBe(true);
    expect(out[11]).toBeGreaterThanOrEqual(0);
    expect(out[11]).toBeLessThan(86_400);

    // WGSL uses Metal-3 ordered finite helpers & f32 hue-preserving aoClampHdr.
    for (const src of [ARCH_OPTICS_SHADER_WGSL, ARCH_OPTICS_SHADER_F16_WGSL]) {
      expect(src).toContain('fn aoIsFinite(');
      expect(src).toContain('fn aoClampHdr(rgb: vec3<f32>');
      expect(src).not.toContain('discard;');
    }

    // shader-f16 compile failure cleanly falls back to f32.
    const codes: string[] = [];
    const writeBuffer = vi.fn();
    let f16Failed = false;
    const fallbackDevice = {
      features: new Set(['shader-f16']),
      createShaderModule: (d: { code: string }) => {
        codes.push(d.code);
        return { isF16: d.code.includes('enable f16;') };
      },
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createRenderPipelineAsync: async (desc: { vertex?: { module?: { isF16?: boolean } } }) => {
        if (desc.vertex?.module?.isF16 && !f16Failed) {
          f16Failed = true;
          throw new Error('f16 pipeline compile failed');
        }
        return { label: 'ao-f32' };
      },
      createBuffer: () => ({ destroy: vi.fn() }),
      createBindGroup: () => ({}),
      queue: { writeBuffer },
    } as unknown as GPUDevice;

    const pass = new ArchOpticsPass({ reducedMotion: true });
    await pass.init(fallbackDevice, ring);
    expect(pass.usedF16).toBe(false);
    expect(pass.usingF16).toBe(false);
    expect(codes.length).toBe(2);
    expect(codes[0]).toContain('enable f16;');
    expect(codes[1]).not.toContain('enable f16;');

    // Missing beginRenderPass without valid sharedColorPass aborts BEFORE writeBuffer.
    pass.encode({
      width: 1920,
      height: 1080,
      timeS: 100,
      quality: 'high',
      frameUniforms: {} as GPUBuffer,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      encoder: {} as GPUCommandEncoder,
      view: { ts0: 0, s: 0, u: 0, h: 12, yaw: 0, pitch: 0.65, fovRad: 1.1, timeS: 100 },
    } as unknown as HifiFrameContext);
    expect(pass.lastDrawCalls).toBe(0);
    expect(writeBuffer).not.toHaveBeenCalled();

    // Coalesces into read-only-depth sharedColorPass without standalone views and deduplicates
    // bit-exact steady-state reducedMotion frames to 0 uploaded bytes.
    const sharedDraw = vi.fn();
    const roCtx = {
      width: 1920,
      height: 1080,
      timeS: 100,
      quality: 'high',
      frameUniforms: {} as GPUBuffer,
      view: { ts0: 0, s: 0, u: 0, h: 12, yaw: 0, pitch: 0.65, fovRad: 1.1, timeS: 100 },
      sharedColorPass: {
        hasDepth: false,
        hasReadOnlyDepth: true,
        encoder: {
          setViewport: vi.fn(),
          setScissorRect: vi.fn(),
          setPipeline: vi.fn(),
          setBindGroup: vi.fn(),
          draw: sharedDraw,
        },
      },
    } as unknown as HifiFrameContext;

    pass.encode(roCtx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastUploadedBytes).toBe(ARCH_OPTICS_UNIFORM_BYTES);
    expect(writeBuffer).toHaveBeenCalledTimes(1);

    pass.encode({ ...roCtx, timeS: 100 } as unknown as HifiFrameContext);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(writeBuffer).toHaveBeenCalledTimes(1);
    expect(sharedDraw).toHaveBeenCalledTimes(2);
    pass.destroy();
  });
});
