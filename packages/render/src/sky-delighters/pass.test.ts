import type { RingSpec } from '@arcward/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import {
  createCameraFrustumBasis,
  fillCameraFrustumBasis,
  projectConeNdcBounds,
} from './bounds.ts';
import {
  buildSkyDelightersShaderWgsl,
  createSkyDelightersPass,
  SKY_DELIGHTERS_HDR_CAP,
  SKY_DELIGHTERS_SHADER_F16_WGSL,
  SKY_DELIGHTERS_SHADER_WGSL,
  SkyDelightersPass,
} from './pass.ts';
import {
  computeSisterRings,
  createArchStormPool,
  createCoronaParams,
  createMeteorPool,
  evaluateArchStormsInto,
  evaluateCoronaInto,
  evaluateMeteorsInto,
} from './schedule.ts';

const MOCK_GPU_SHADER_STAGE = { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
const MOCK_GPU_BUFFER_USAGE = { UNIFORM: 64, COPY_DST: 8 };

function makeMockGpu(
  options: {
    failCreatePipeline?: boolean;
    throwOnDraw?: boolean;
    deferAsyncPipeline?: boolean;
    hasF16?: boolean;
  } = {},
) {
  const destroyed: string[] = [];
  const draws: Array<{ vertexCount: number; instanceCount?: number }> = [];
  const viewports: Array<[number, number, number, number, number, number]> = [];
  const scissors: Array<[number, number, number, number]> = [];
  const passDescs: GPURenderPassDescriptor[] = [];
  const writes: Float32Array[] = [];
  let passBegins = 0;
  let passEnds = 0;
  let sharedEnds = 0;
  let resolveAsync: ((pipeline: GPURenderPipeline) => void) | null = null;

  const makePassEncoder = (isShared: boolean) =>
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
      draw: vi.fn((vertexCount: number, instanceCount?: number) => {
        if (options.throwOnDraw) {
          throw new Error('mock draw failure');
        }
        draws.push({ vertexCount, instanceCount });
      }),
      end: vi.fn(() => {
        if (isShared) sharedEnds++;
        else passEnds++;
      }),
    }) as unknown as GPURenderPassEncoder;

  const device = {
    features: {
      has: vi.fn((name: string) => Boolean(options.hasF16 && name === 'shader-f16')),
    },
    createShaderModule: vi.fn(() => ({}) as GPUShaderModule),
    createBindGroupLayout: vi.fn(() => ({}) as GPUBindGroupLayout),
    createPipelineLayout: vi.fn(() => ({}) as GPUPipelineLayout),
    createRenderPipeline: vi.fn(() => {
      if (options.failCreatePipeline) {
        throw new Error('mock pipeline failure');
      }
      return {} as GPURenderPipeline;
    }),
    createRenderPipelineAsync: vi.fn(() => {
      if (options.failCreatePipeline) {
        return Promise.reject(new Error('mock pipeline failure'));
      }
      if (options.deferAsyncPipeline) {
        return new Promise<GPURenderPipeline>((resolve) => {
          resolveAsync = resolve;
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
      yaw?: number;
      pitch?: number;
      fovRad?: number;
      width?: number;
      height?: number;
      internalWidth?: number;
      internalHeight?: number;
      sharedHasDepth?: boolean;
      useShared?: boolean;
    } = {},
  ) => {
    const sharedEncoder = makePassEncoder(true);
    const encoder = {
      beginRenderPass: vi.fn((desc: GPURenderPassDescriptor) => {
        passDescs.push(desc);
        passBegins++;
        return makePassEncoder(false);
      }),
    } as unknown as GPUCommandEncoder;
    const ctx: HifiFrameContext = {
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
              internalWidth: overrides.internalWidth ?? overrides.width ?? 1920,
              internalHeight: overrides.internalHeight ?? overrides.height ?? 1080,
            },
          }
        : {}),
      quality: 'high',
      timeS: 10,
      dtS: 1 / 60,
      frameIndex: 1,
      origin: { absS: 0, ts0: 0, s: 0, u: 0, h: 0 },
      view: {
        ts0: 0,
        s: 0,
        u: 0,
        h: 10,
        yaw: overrides.yaw ?? 0,
        pitch: overrides.pitch ?? Math.PI * 0.45,
        fovRad: overrides.fovRad ?? 1.2,
        timeS: 10,
      },
      ring: debugRing(),
      ...(overrides.useShared
        ? {
            sharedColorPass: {
              encoder: sharedEncoder,
              hasDepth: overrides.sharedHasDepth ?? true,
            },
          }
        : {}),
    } as unknown as HifiFrameContext;
    return { ctx, sharedEncoder };
  };

  return {
    device,
    destroyed,
    draws,
    viewports,
    scissors,
    passDescs,
    writes,
    finishAsyncPipeline: () => resolveAsync?.({} as GPURenderPipeline),
    getPassCounts: () => ({ passBegins, passEnds, sharedEnds }),
    makeCtx,
  };
}

function squaresRing(): RingSpec {
  const base = debugRing();
  return {
    ...base,
    seed: 123456789n,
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

describe('SkyDelightersPass unit lifecycle, culling, scissor, and sharedColorPass', () => {
  beforeEach(() => {
    vi.stubGlobal('GPUShaderStage', MOCK_GPU_SHADER_STAGE);
    vi.stubGlobal('GPUBufferUsage', MOCK_GPU_BUFFER_USAGE);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('draws localized instanced quads with clamped scissor rect and reuses sharedColorPass when hasDepth', async () => {
    const gpu = makeMockGpu();
    const pass = new SkyDelightersPass();
    const ring = squaresRing();
    await pass.init(gpu.device, ring);

    // Partial eclipse overhead star visible -> draws localized corona quad (`vertexCount = 6`).
    pass.setDebugOverride({ nightGain: 0, sunVisible: 0.2 });
    const standalone = gpu.makeCtx();
    pass.encode(standalone.ctx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(gpu.draws[0]?.vertexCount).toBe(6);
    expect(gpu.draws[0]?.instanceCount).toBeGreaterThanOrEqual(1);
    expect(gpu.getPassCounts()).toEqual({ passBegins: 1, passEnds: 1, sharedEnds: 0 });
    expect(gpu.scissors.length).toBeGreaterThan(0);

    // Coalesced sharedColorPass (hasDepth: true) must NOT begin/end its own render pass.
    const coalesced = gpu.makeCtx({ useShared: true, sharedHasDepth: true });
    pass.encode(coalesced.ctx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(gpu.getPassCounts()).toEqual({ passBegins: 1, passEnds: 1, sharedEnds: 0 });

    // sharedColorPass without depth falls back safely to standalone depth-tested pass.
    const noDepthShared = gpu.makeCtx({ useShared: true, sharedHasDepth: false });
    pass.encode(noDepthShared.ctx);
    expect(gpu.getPassCounts()).toEqual({ passBegins: 2, passEnds: 2, sharedEnds: 0 });

    // Looking straight down culls all active delighters (`0` draws, `0` render passes).
    const down = gpu.makeCtx({ pitch: -Math.PI * 0.45 });
    pass.encode(down.ctx);
    expect(pass.lastDrawCalls).toBe(0);
    expect(gpu.getPassCounts()).toEqual({ passBegins: 2, passEnds: 2, sharedEnds: 0 });

    pass.destroy();
    expect(gpu.destroyed).toContain('sky-delighters-uniforms');
  });

  it('skips zero-sized/non-finite viewports and non-finite camera yaw/pitch/fovRad without GPU uploads or draws', async () => {
    const gpu = makeMockGpu();
    const pass = new SkyDelightersPass();
    await pass.init(gpu.device, squaresRing());
    pass.setDebugOverride({ nightGain: 1, sunVisible: 0.2 });

    const invalidCases = [
      { width: 0, height: 1080 },
      { width: 1920, height: 0 },
      { width: 0.5, height: 1080 },
      { width: Number.NaN, height: 1080 },
      { width: Number.POSITIVE_INFINITY, height: 1080 },
      { yaw: Number.NaN },
      { pitch: Number.POSITIVE_INFINITY },
      { fovRad: 0 },
      { fovRad: Number.NaN },
    ];

    for (const c of invalidCases) {
      pass.encode(gpu.makeCtx(c).ctx);
      expect(pass.lastDrawCalls).toBe(0);
    }
    expect(gpu.writes.length).toBe(0);
    expect(gpu.draws.length).toBe(0);
    expect(gpu.getPassCounts()).toEqual({ passBegins: 0, passEnds: 0, sharedEnds: 0 });
  });

  it('sanitizes non-finite or out-of-range debug overrides so HDR uniforms never receive Infinity/NaN', async () => {
    const gpu = makeMockGpu();
    const base = squaresRing();
    let seedWithSisters = base.seed;
    for (let s = 1n; s < 50n; s++) {
      if (computeSisterRings(s).length > 0) {
        seedWithSisters = s;
        break;
      }
    }
    const ring = { ...base, seed: seedWithSisters };
    expect(computeSisterRings(ring.seed).length).toBeGreaterThan(0);

    const pass = new SkyDelightersPass();
    await pass.init(gpu.device, ring);

    // nightGain: +Infinity must be sanitized (no Infinity uploaded to sister-ring HDR uniforms).
    pass.setDebugOverride({ nightGain: Number.POSITIVE_INFINITY, sunVisible: 1 });
    for (const pitch of [0.65, -0.65]) {
      for (let yi = 0; yi < 6; yi++) {
        pass.encode(gpu.makeCtx({ yaw: -Math.PI + yi * (Math.PI / 3), pitch }).ctx);
      }
    }
    expect(gpu.writes.length).toBe(0);

    // nightGain > 1 clamps cleanly to finite [0, 1] while keeping corona active when sunVisible = 0.2.
    pass.setDebugOverride({ nightGain: 2.5, sunVisible: 0.2 });
    pass.encode(gpu.makeCtx().ctx);
    expect(gpu.writes.length).toBeGreaterThan(0);
    for (const buf of gpu.writes) {
      for (const v of buf) {
        expect(Number.isFinite(v)).toBe(true);
      }
    }

    // nightGain: NaN / -5 with full sun must skip drawing completely.
    const writesBefore = gpu.writes.length;
    pass.setDebugOverride({ nightGain: Number.NaN, sunVisible: 1 });
    pass.encode(gpu.makeCtx().ctx);
    pass.setDebugOverride({ nightGain: -5, sunVisible: 1 });
    pass.encode(gpu.makeCtx().ctx);
    expect(gpu.writes.length).toBe(writesBefore);
  });

  it('restores clipped sharedColorPass scissor and ends standalone passes via try/finally when draw throws', async () => {
    const gpu = makeMockGpu({ throwOnDraw: true });
    const pass = new SkyDelightersPass();
    await pass.init(gpu.device, squaresRing());
    pass.setDebugOverride({ nightGain: 0, sunVisible: 0.2 });

    expect(() => pass.encode(gpu.makeCtx({ useShared: true, sharedHasDepth: true }).ctx)).toThrow(
      'mock draw failure',
    );
    expect(pass.lastDrawCalls).toBe(0);
    expect(gpu.scissors.length).toBe(3);
    expect(gpu.scissors[0]).toEqual([0, 0, 1920, 1080]);
    expect(gpu.scissors[2]).toEqual([0, 0, 1920, 1080]);
    expect(gpu.getPassCounts()).toEqual({ passBegins: 0, passEnds: 0, sharedEnds: 0 });

    expect(() => pass.encode(gpu.makeCtx({ useShared: false }).ctx)).toThrow('mock draw failure');
    expect(pass.lastDrawCalls).toBe(0);
    expect(gpu.getPassCounts()).toEqual({ passBegins: 1, passEnds: 1, sharedEnds: 0 });
  });

  it('avoids leaking uniform buffer on pipeline failure, cancels stale async init, clamps dynres viewport/scissor, and clears standalone views (#1305)', async () => {
    const gpuFail = makeMockGpu({ failCreatePipeline: true });
    const pass = new SkyDelightersPass();
    const ring = squaresRing();
    await expect(pass.init(gpuFail.device, ring)).rejects.toThrow('mock pipeline failure');
    expect(gpuFail.device.createBuffer).not.toHaveBeenCalled();
    expect(gpuFail.destroyed).toEqual([]);

    pass.setDebugOverride({ nightGain: 1, sunVisible: 0.2 });
    pass.encode(gpuFail.makeCtx().ctx);
    expect(gpuFail.writes.length).toBe(0);
    expect(gpuFail.draws.length).toBe(0);

    // Mid-init destroy() cancels stale async pipeline completion without allocating paramsBuffer.
    const gpuSlow = makeMockGpu({ deferAsyncPipeline: true });
    const pending = pass.init(gpuSlow.device, ring);
    pass.destroy();
    gpuSlow.finishAsyncPipeline();
    await pending;
    expect(gpuSlow.device.createBuffer).not.toHaveBeenCalled();

    // Coalesced sharedColorPass under 2x TAA dynres sizes viewport & scissor from targets.internalWidth/Height.
    const gpuDyn = makeMockGpu();
    await pass.init(gpuDyn.device, ring);
    pass.setDebugOverride({ nightGain: 0, sunVisible: 0.2 });
    pass.encode(
      gpuDyn.makeCtx({
        width: 1920,
        height: 1080,
        internalWidth: 960,
        internalHeight: 540,
        useShared: true,
        sharedHasDepth: true,
      }).ctx,
    );
    expect(gpuDyn.viewports).toEqual([[0, 0, 960, 540, 0, 1]]);
    expect(gpuDyn.scissors.length).toBeGreaterThan(0);
    for (const [x, y, w, h] of gpuDyn.scissors) {
      expect(x).toBeGreaterThanOrEqual(0);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(x + w).toBeLessThanOrEqual(960);
      expect(y + h).toBeLessThanOrEqual(540);
    }
    expect(gpuDyn.scissors.at(-1)).toEqual([0, 0, 960, 540]);

    // Standalone pass clears #color.view and #depth.view in finally.
    pass.encode(gpuDyn.makeCtx({ useShared: false }).ctx);
    const desc = gpuDyn.passDescs.at(-1);
    const colors = Array.from(desc?.colorAttachments ?? []);
    expect(colors[0]?.view).toBeUndefined();
    expect(desc?.depthStencilAttachment?.view).toBeUndefined();
    pass.destroy();
  });

  it('avoids WGSL pow(<0, 2.0) NaN hazard in evalCoronaQuad, 0*Inf in fs/jewelDir normalize, and div-by-zero on nearP.w (#1559)', () => {
    expect(SKY_DELIGHTERS_SHADER_WGSL).not.toMatch(/\bpow\s*\(/);
    expect(SKY_DELIGHTERS_SHADER_WGSL).toContain('inverseSqrt(max(lenRay2, 1e-12))');
    expect(SKY_DELIGHTERS_SHADER_WGSL).toContain('inverseSqrt(max(jewelLen2, 1e-8))');
    expect(SKY_DELIGHTERS_SHADER_WGSL).toContain('select(1.0, nearP.w, validW)');
  });

  it('clears #color.view and #depth.view when standalone beginRenderPass throws (#1559)', async () => {
    const gpu = makeMockGpu();
    const pass = new SkyDelightersPass();
    await pass.init(gpu.device, squaresRing());
    pass.setDebugOverride({ nightGain: 0, sunVisible: 0.2 });

    const { ctx } = gpu.makeCtx({ useShared: false });
    let capturedDesc: GPURenderPassDescriptor | null = null;
    ctx.encoder = {
      beginRenderPass(desc: GPURenderPassDescriptor) {
        capturedDesc = desc;
        throw new Error('simulated beginRenderPass failure');
      },
    } as unknown as GPUCommandEncoder;

    expect(() => pass.encode(ctx)).toThrow('simulated beginRenderPass failure');
    expect(capturedDesc).not.toBeNull();
    const desc = capturedDesc as unknown as GPURenderPassDescriptor;
    const colors = Array.from(desc.colorAttachments);
    expect(colors[0]?.view).toBeUndefined();
    expect(desc.depthStencilAttachment?.view).toBeUndefined();
    pass.destroy();
  });

  it('tightens corona/sister/storm bounds and preserves algebraic Chebyshev corona without atan2 (#794)', async () => {
    expect(SKY_DELIGHTERS_SHADER_WGSL).toContain('cos5Shifted');
    expect(SKY_DELIGHTERS_SHADER_WGSL).toContain('if (hairline + starCore <= 0.0005)');
    expect(SKY_DELIGHTERS_SHADER_WGSL).toContain('if (glow <= 0.001)');

    const gpu = makeMockGpu();
    const base = squaresRing();
    const ring: RingSpec = {
      ...base,
      star: { ...base.star, angularRadiusRad: 0.0046 },
    };
    const pass = new SkyDelightersPass();
    await pass.init(gpu.device, ring);
    pass.setDebugOverride({ nightGain: 0, sunVisible: 0.2 });
    pass.encode(gpu.makeCtx().ctx);
    expect(gpu.writes.length).toBe(1);
    const buf = gpu.writes[0];
    expect(buf).toBeDefined();
    if (buf) {
      const xMin = buf[8] ?? -1;
      const yMin = buf[9] ?? -1;
      const xMax = buf[10] ?? 1;
      const yMax = buf[11] ?? 1;
      // Tight corona rect for 0.0046 rad star covers well under half screen width/height.
      expect(xMax - xMin).toBeLessThan(0.5);
      expect(yMax - yMin).toBeLessThan(0.5);
    }
    pass.destroy();
  });

  it('guards WGSL quad index & u32 casts, skips redundant standalone scissor restore, isolates end()/destroy() throws, and sanitizes schedule overflow/NaN (#1789)', async () => {
    // 1. WGSL guards on array<DelighterQuad, 9> indexing and float-to-u32 cast.
    expect(SKY_DELIGHTERS_SHADER_WGSL).toContain('let quadIdx = min(inst, 8u);');
    expect(SKY_DELIGHTERS_SHADER_WGSL).toContain('let q = u.quads[min(in.quadIdx, 8u)];');
    expect(SKY_DELIGHTERS_SHADER_WGSL).toContain('u32(max(q.d.x + 0.5, 0.0))');

    // 2. Standalone pass does NOT call setScissorRect restore in finally and clears both views even when end() throws.
    const gpu = makeMockGpu();
    const pass = new SkyDelightersPass();
    await pass.init(gpu.device, squaresRing());
    pass.setDebugOverride({ nightGain: 0, sunVisible: 0.2 });

    const { ctx } = gpu.makeCtx({ useShared: false });
    const scissorCalls: Array<[number, number, number, number]> = [];
    let capturedDesc: GPURenderPassDescriptor | null = null;
    ctx.encoder = {
      beginRenderPass(desc: GPURenderPassDescriptor) {
        capturedDesc = desc;
        return {
          setViewport: vi.fn(),
          setScissorRect: vi.fn((x: number, y: number, w: number, h: number) => {
            scissorCalls.push([x, y, w, h]);
          }),
          setPipeline: vi.fn(),
          setBindGroup: vi.fn(),
          draw: vi.fn(),
          end: vi.fn(() => {
            throw new Error('end failed');
          }),
        } as unknown as GPURenderPassEncoder;
      },
    } as unknown as GPUCommandEncoder;

    expect(() => pass.encode(ctx)).toThrow('end failed');
    // applySharedColorViewport sets full rect then tightens to clipped scissor; NO restore runs in finally.
    expect(scissorCalls.length).toBeLessThanOrEqual(2);
    if (scissorCalls.length === 2) {
      expect(scissorCalls[0]).toEqual([0, 0, ctx.width, ctx.height]);
      expect(scissorCalls[1]?.[2]).toBeLessThanOrEqual(ctx.width);
    }
    const desc = capturedDesc as unknown as GPURenderPassDescriptor;
    expect(Array.from(desc.colorAttachments)[0]?.view).toBeUndefined();
    expect(desc.depthStencilAttachment?.view).toBeUndefined();

    // 3. Throwing paramsBuffer.destroy() does not abort destroy() or leak live state.
    const throwDestroy = vi.fn(() => {
      throw new Error('device lost');
    });
    const lostDevice = {
      ...gpu.device,
      createBuffer: vi.fn(() => ({ destroy: throwDestroy })),
    } as unknown as GPUDevice;
    await pass.init(lostDevice, squaresRing());
    expect(() => pass.destroy()).not.toThrow();
    expect(throwDestroy).toHaveBeenCalledTimes(1);

    // 4. schedule.ts guards non-finite star angularRadiusRad/colorRGB, extreme ts0 overflow, and huge timeS=1e308.
    const corona = createCoronaParams();
    const badRing = {
      ...squaresRing(),
      star: {
        ...squaresRing().star,
        angularRadiusRad: Number.NaN,
        colorRGB: [Number.NaN, Number.POSITIVE_INFINITY, -2] as const,
      },
    };
    const strength = evaluateCoronaInto(
      badRing,
      { sunDirLocal: [0, 0, 1], sunVisible: 0.2, skyLight: 0.2 },
      corona,
    );
    expect(strength).toBeGreaterThan(0);
    expect(Number.isFinite(corona.starAlpha)).toBe(true);
    expect(Number.isFinite(corona.r)).toBe(true);
    expect(Number.isFinite(corona.g)).toBe(true);
    expect(Number.isFinite(corona.b)).toBe(true);

    const meteors = createMeteorPool();
    expect(evaluateMeteorsInto(42n, 1e308, 1, meteors)).toBe(0);
    for (const m of meteors) expect(m.active).toBe(false);

    const storms = createArchStormPool();
    const nStorms = evaluateArchStormsInto(squaresRing(), 1e308, 0, 12.5, 1, storms);
    expect(nStorms).toBeGreaterThanOrEqual(0);
    for (const st of storms) {
      expect(Number.isFinite(st.angularRadiusRad)).toBe(true);
      expect(Number.isFinite(st.dirX)).toBe(true);
    }
    expect(evaluateArchStormsInto(squaresRing(), 0, 0, 1e308, 1, storms)).toBe(0);

    // 5. WGSL exp()/atan2()/acos() early-outs + SkyDelightersPass defensive null/NaN guards + capsule meteor bounds.
    expect(SKY_DELIGHTERS_SHADER_WGSL).toContain('ringD2 < lineW2 * 16.0');
    expect(SKY_DELIGHTERS_SHADER_WGSL).toContain('starR2 < starDenom * 16.0');
    expect(SKY_DELIGHTERS_SHADER_WGSL).toContain('if (hairline > 0.0)');
    expect(SKY_DELIGHTERS_SHADER_WGSL).toContain('perp2 < w2 * 16.0');
    expect(SKY_DELIGHTERS_SHADER_WGSL).toContain('headD2 < headW2 * 16.0');
    expect(SKY_DELIGHTERS_SHADER_WGSL).toContain('limbT2 < 16.0');
    expect(SKY_DELIGHTERS_SHADER_WGSL).toContain('cosJewel > 1.0 - 0.5 * jMax * jMax');

    const badGpu = makeMockGpu();
    const guardPass = new SkyDelightersPass();
    await expect(
      guardPass.init(badGpu.device, null as unknown as RingSpec),
    ).resolves.toBeUndefined();
    expect(badGpu.writes.length).toBe(0);
    await guardPass.init(badGpu.device, squaresRing());
    expect(() => guardPass.setRing(null as unknown as RingSpec)).not.toThrow();
    expect(() => guardPass.encode(null as unknown as HifiFrameContext)).not.toThrow();
    guardPass.setDebugOverride({ nightGain: 0, sunVisible: Number.NaN });
    const guardCtx = badGpu.makeCtx().ctx;
    guardPass.encode(guardCtx);
    const guardWrite = badGpu.writes.at(-1);
    if (guardWrite) {
      for (const v of guardWrite) expect(Number.isFinite(v)).toBe(true);
    }

    // Meteor capsule projection produces a tighter NDC rect than an isotropic circular cone along the streak axis.
    const meteorGpu = makeMockGpu();
    const meteorPass = new SkyDelightersPass();
    const mRing = squaresRing();
    await meteorPass.init(meteorGpu.device, mRing);
    meteorPass.setDebugOverride({ nightGain: 1, sunVisible: 0 });
    let capturedMeteorWidth = 1;
    let capturedMeteorHeight = 1;
    let sawMeteorQuad = false;
    for (let t = 0; t < 180; t += 0.25) {
      const pool = createMeteorPool();
      const activeCount = evaluateMeteorsInto(mRing.seed, t, 1, pool);
      const m = pool.find((item) => item.active);
      if (activeCount > 0 && m) {
        const yaw = Math.atan2(m.startY, m.startX);
        const pitch = Math.atan2(m.startZ, Math.hypot(m.startX, m.startY));
        const mCtx = meteorGpu.makeCtx({ yaw, pitch, fovRad: 1.2 }).ctx;
        mCtx.timeS = t;
        mCtx.view.timeS = t;
        meteorPass.encode(mCtx);
        const buf = meteorGpu.writes.at(-1);
        if (buf) {
          const quadCount = Math.min(Math.round(buf[7] ?? 0), 9);
          for (let q = 0; q < quadCount; q++) {
            const base = 8 + q * 20;
            if (Math.round(buf[base + 16] ?? -1) === 1) {
              capturedMeteorWidth = (buf[base + 2] ?? 1) - (buf[base] ?? -1);
              capturedMeteorHeight = (buf[base + 3] ?? 1) - (buf[base + 1] ?? -1);
              sawMeteorQuad = true;
              break;
            }
          }
          if (sawMeteorQuad) break;
        }
      }
    }
    expect(sawMeteorQuad).toBe(true);
    expect(Math.min(capturedMeteorWidth, capturedMeteorHeight)).toBeLessThan(0.25);

    // Edge-straddling meteors where one capsule endpoint exits [-1, 1]^2 must fall back to
    // the full halfSpan sphere instead of truncating at the remaining in-frustum samples (#2275).
    const basis = createCameraFrustumBasis();
    const tmp = new Float32Array(4);
    const fullTmp = new Float32Array(4);
    let verifiedEdgeStraddle = false;
    for (let t = 0; t < 300 && !verifiedEdgeStraddle; t += 0.25) {
      const pool = createMeteorPool();
      const activeCount = evaluateMeteorsInto(mRing.seed, t, 1, pool);
      if (activeCount === 0) continue;
      for (const m of pool) {
        if (!m.active || Math.max(m.r, m.g, m.b) <= 0.001) continue;
        const tailStart = Math.max(0, m.uHead - Math.max(m.tailFrac, 0.05));
        const s0 = (tailStart - 0.08) * m.arcLenRad;
        const s2 = (m.uHead + 0.08) * m.arcLenRad;
        const sMid = 0.5 * (s0 + s2);
        const halfArc = 0.5 * (s2 - s0);
        const rCap = 0.032 + 0.125 * halfArc * halfArc;
        const halfSpan = halfArc + 0.03;

        const baseYaw = Math.atan2(m.startY, m.startX);
        const basePitch = Math.atan2(m.startZ, Math.hypot(m.startX, m.startY));
        const cMid = Math.cos(sMid);
        const sSin = Math.sin(sMid);
        const mx = m.startX * cMid + m.tanX * sSin;
        const my = m.startY * cMid + m.tanY * sSin;
        const mz = m.startZ * cMid + m.tanZ * sSin;

        for (const yawOffset of [-0.95, -0.85, 0.85, 0.95]) {
          const yaw = baseYaw + yawOffset;
          fillCameraFrustumBasis(yaw, basePitch, 1.2, 1920, 1080, basis);
          let missed = false;
          let hit = false;
          for (const ang of [s0, sMid, s2]) {
            const ca = Math.cos(ang);
            const sa = Math.sin(ang);
            if (
              projectConeNdcBounds(
                basis,
                m.startX * ca + m.tanX * sa,
                m.startY * ca + m.tanY * sa,
                m.startZ * ca + m.tanZ * sa,
                rCap,
                tmp,
                0,
              )
            ) {
              hit = true;
            } else {
              missed = true;
            }
          }
          if (!missed || !hit) continue;
          if (!projectConeNdcBounds(basis, mx, my, mz, halfSpan, fullTmp, 0)) continue;

          const edgeCtx = meteorGpu.makeCtx({ yaw, pitch: basePitch, fovRad: 1.2 }).ctx;
          edgeCtx.timeS = t;
          edgeCtx.view.timeS = t;
          meteorPass.encode(edgeCtx);
          const buf = meteorGpu.writes.at(-1);
          if (!buf) continue;
          const quadCount = Math.min(Math.round(buf[7] ?? 0), 9);
          for (let q = 0; q < quadCount; q++) {
            const base = 8 + q * 20;
            if (
              Math.round(buf[base + 16] ?? -1) === 1 &&
              Math.abs((buf[base + 4] ?? 0) - m.startX) < 1e-5 &&
              Math.abs((buf[base + 5] ?? 0) - m.startY) < 1e-5
            ) {
              expect(buf[base]).toBeCloseTo(fullTmp[0] ?? 0, 5);
              expect(buf[base + 1]).toBeCloseTo(fullTmp[1] ?? 0, 5);
              expect(buf[base + 2]).toBeCloseTo(fullTmp[2] ?? 0, 5);
              expect(buf[base + 3]).toBeCloseTo(fullTmp[3] ?? 0, 5);
              verifiedEdgeStraddle = true;
              break;
            }
          }
          if (verifiedEdgeStraddle) break;
        }
        if (verifiedEdgeStraddle) break;
      }
    }
    expect(verifiedEdgeStraddle).toBe(true);

    meteorPass.destroy();
    guardPass.destroy();
  });

  it('packs live eclipse diamondFlare and flips ingress/egress limb from dayFractionAt', async () => {
    expect(SKY_DELIGHTERS_SHADER_WGSL).toContain('penumbraRim');
    expect(SKY_DELIGHTERS_SHADER_WGSL).toContain('burntBloom');
    expect(SKY_DELIGHTERS_SHADER_WGSL).toContain('diffraction');

    const gpu = makeMockGpu();
    const ring = squaresRing(); // dayLengthS = 86_400 / 20 = 4320 s
    const pass = new SkyDelightersPass();
    await pass.init(gpu.device, ring);

    // Dusk ingress (t = 3240 s -> dayFrac = 0.75 >= 0.5 -> +s limb) at peak diamond-ring contact.
    pass.setDebugOverride({ nightGain: 0, sunVisible: 0.12 });
    const duskCtx = gpu.makeCtx().ctx;
    duskCtx.timeS = 3240;
    duskCtx.view.timeS = 3240;
    pass.encode(duskCtx);
    const duskBuf = gpu.writes.at(-1);
    expect(duskBuf).toBeDefined();

    // Dawn egress (t = 1080 s -> dayFrac = 0.25 < 0.5 -> -s limb) at peak diamond-ring contact.
    const dawnCtx = gpu.makeCtx().ctx;
    dawnCtx.timeS = 1080;
    dawnCtx.view.timeS = 1080;
    pass.encode(dawnCtx);
    const dawnBuf = gpu.writes.at(-1);
    expect(dawnBuf).toBeDefined();

    if (duskBuf && dawnBuf) {
      // Corona quad sits at q = 0 (offset 8): c.xyz = diamondDir (12..14), c.w = diamondFlare (15).
      expect(Math.round(duskBuf[8 + 16] ?? -1)).toBe(3);
      expect(Math.round(dawnBuf[8 + 16] ?? -1)).toBe(3);
      expect(duskBuf[8 + 15]).toBeCloseTo(1, 4);
      expect(dawnBuf[8 + 15]).toBeCloseTo(1, 4);
      const dotLimbs =
        (duskBuf[8 + 12] ?? 0) * (dawnBuf[8 + 12] ?? 0) +
        (duskBuf[8 + 13] ?? 0) * (dawnBuf[8 + 13] ?? 0) +
        (duskBuf[8 + 14] ?? 0) * (dawnBuf[8 + 14] ?? 0);
      expect(dotLimbs).toBeCloseTo(-1, 4);
    }

    // Wider partial eclipse keeps penumbra corona active while packing diamondFlare = 0.
    pass.setDebugOverride({ nightGain: 0, sunVisible: 0.65 });
    pass.encode(duskCtx);
    const wideBuf = gpu.writes.at(-1);
    expect(wideBuf).toBeDefined();
    expect(wideBuf?.[8 + 15]).toBe(0);

    // Non-eclipse daylight emits zero draws and zero GPU uploads.
    const writesBeforeDay = gpu.writes.length;
    pass.setDebugOverride({ nightGain: 0, sunVisible: 1 });
    pass.encode(duskCtx);
    expect(pass.lastDrawCalls).toBe(0);
    expect(gpu.writes.length).toBe(writesBeforeDay);
    pass.destroy();
  });

  it('specializes per-kind SD_KIND / SD_ARCH_INSIDE pipelines lazily, groups kind draws, and cancels stale compiles on destroy (#736)', async () => {
    expect(SKY_DELIGHTERS_SHADER_WGSL).toContain('override SD_KIND: u32 = 4u;');
    expect(SKY_DELIGHTERS_SHADER_WGSL).toContain('override SD_ARCH_INSIDE: bool = false;');
    expect(SKY_DELIGHTERS_SHADER_WGSL).toContain('flatA: vec4<f32>');
    expect(SKY_DELIGHTERS_SHADER_WGSL).toContain('flatB: vec4<f32>');
    expect(SKY_DELIGHTERS_SHADER_WGSL).toContain('xGlow >= 6.9077553');
    expect(SKY_DELIGHTERS_SHADER_WGSL).toContain('let offPlane = dot(dir, flatA.xyz);');
    expect(SKY_DELIGHTERS_SHADER_WGSL).toContain('cosThetaDiff');
    expect(SKY_DELIGHTERS_SHADER_WGSL).toContain('if (rNorm > 0.82)');

    const gpu = makeMockGpu();
    const specCalls: Array<{
      label: string;
      vConst?: Record<string, number>;
      fConst?: Record<string, number>;
    }> = [];
    const basePipe = { tag: 'base' } as unknown as GPURenderPipeline;
    const specPipes: GPURenderPipeline[] = [];
    (
      gpu.device as unknown as {
        createRenderPipelineAsync: (
          desc: GPURenderPipelineDescriptor,
        ) => Promise<GPURenderPipeline>;
      }
    ).createRenderPipelineAsync = vi.fn((desc: GPURenderPipelineDescriptor) => {
      if (!desc.fragment?.constants) {
        return Promise.resolve(basePipe);
      }
      const p = { tag: desc.label } as unknown as GPURenderPipeline;
      specCalls.push({
        label: desc.label ?? '',
        vConst: desc.vertex.constants as Record<string, number>,
        fConst: desc.fragment.constants as Record<string, number>,
      });
      specPipes.push(p);
      return Promise.resolve(p);
    });

    let ringWithSisters = squaresRing();
    for (let s = 1n; s < 50n; s++) {
      if (computeSisterRings(s).length > 0) {
        ringWithSisters = { ...ringWithSisters, seed: s };
        break;
      }
    }
    const pass = new SkyDelightersPass();
    await pass.init(gpu.device, ringWithSisters);
    expect(specCalls.length).toBe(0);

    // Find a view showing corona (+z) with archInside=true (h = 10 -> cCyl > 0).
    pass.setDebugOverride({ nightGain: 0, sunVisible: 0.2 });
    const f1 = gpu.makeCtx({ useShared: true, sharedHasDepth: true }).ctx;
    pass.encode(f1);
    // Frame 1 uses base fallback while async corona specialization warms.
    expect(pass.lastDrawCalls).toBe(1);
    expect(specCalls.length).toBe(1);
    expect(specCalls[0]?.vConst).toEqual({ SD_KIND: 3 });
    expect(specCalls[0]?.fConst).toEqual({ SD_KIND: 3 });

    await Promise.resolve();
    await Promise.resolve();

    // Subsequent encode reuses cached corona pipeline (no duplicate compile).
    const f2 = gpu.makeCtx({ useShared: true, sharedHasDepth: true }).ctx;
    const setPipeSpy = vi.spyOn(f2.sharedColorPass?.encoder as GPURenderPassEncoder, 'setPipeline');
    pass.encode(f2);
    expect(specCalls.length).toBe(1);
    expect(setPipeSpy).toHaveBeenCalledWith(specPipes[0]);

    // Trigger sister ring specialization (cCyl >= 0 -> SD_ARCH_INSIDE: 1), then exterior h < -ring.radiusM*2 -> SD_ARCH_INSIDE: 0.
    pass.setDebugOverride({ nightGain: 1, sunVisible: 0 });
    for (const pitch of [0.65, -0.65]) {
      for (let yi = 0; yi < 6; yi++) {
        pass.encode(gpu.makeCtx({ yaw: -Math.PI + yi * (Math.PI / 3), pitch }).ctx);
      }
    }
    const sisterInside = specCalls.find((c) => c.fConst?.SD_KIND === 0);
    expect(sisterInside).toBeDefined();
    expect(sisterInside?.vConst).toEqual({ SD_KIND: 0 });
    expect(sisterInside?.fConst).toEqual({ SD_KIND: 0, SD_ARCH_INSIDE: 1 });

    // Test exterior camera (h = -2R -> cCyl < 0) triggers SD_ARCH_INSIDE: 0 for sister/storm without error.
    specCalls.length = 0;
    const extPass = new SkyDelightersPass();
    await extPass.init(gpu.device, ringWithSisters);
    extPass.setDebugOverride({ nightGain: 1, sunVisible: 0 });
    for (const pitch of [0.65, -0.65]) {
      for (let yi = 0; yi < 6; yi++) {
        const ext = gpu.makeCtx({ yaw: -Math.PI + yi * (Math.PI / 3), pitch }).ctx;
        ext.view.h = -ringWithSisters.radiusM * 2;
        extPass.encode(ext);
      }
    }
    const sisterOutside = specCalls.find((c) => c.fConst?.SD_KIND === 0);
    expect(sisterOutside?.fConst).toEqual({ SD_KIND: 0, SD_ARCH_INSIDE: 0 });

    // Stale specialization promise resolved after destroy() must not throw or re-register.
    const lateResolvers: Array<(p: GPURenderPipeline) => void> = [];
    (
      gpu.device as unknown as {
        createRenderPipelineAsync: (
          desc: GPURenderPipelineDescriptor,
        ) => Promise<GPURenderPipeline>;
      }
    ).createRenderPipelineAsync = vi.fn((desc: GPURenderPipelineDescriptor) => {
      if (!desc.fragment?.constants) return Promise.resolve(basePipe);
      return new Promise<GPURenderPipeline>((res) => {
        lateResolvers.push(res);
      });
    });
    const stalePass = new SkyDelightersPass();
    await stalePass.init(gpu.device, ringWithSisters);
    stalePass.setDebugOverride({ nightGain: 0, sunVisible: 0.2 });
    stalePass.encode(gpu.makeCtx().ctx);
    stalePass.destroy();
    lateResolvers[0]?.({ tag: 'stale' } as unknown as GPURenderPipeline);
    await Promise.resolve();

    extPass.destroy();
    pass.destroy();
  });

  it('selects shader-f16 precision cleanly with pure-f32 fallback and holds tight small-angle corona series error (#794)', async () => {
    const f32Wgsl = buildSkyDelightersShaderWgsl(false);
    const f16Wgsl = buildSkyDelightersShaderWgsl(true);
    expect(f32Wgsl).toBe(SKY_DELIGHTERS_SHADER_WGSL);
    expect(f32Wgsl).toContain('alias sdf16 = f32;');
    expect(f32Wgsl).toContain('alias sdvec3 = vec3<f32>;');
    expect(f32Wgsl).not.toContain('enable f16;');
    expect(f16Wgsl).toContain('enable f16;');
    expect(f16Wgsl).toContain('alias sdf16 = f16;');
    expect(f16Wgsl).toContain('alias sdvec3 = vec3<f16>;');
    expect(f16Wgsl).toContain('dot(jewelDir, quad.c.xyz)');
    expect(f16Wgsl).toContain('baseTint * vec3<f32>(accum16)');
    expect(f16Wgsl).not.toMatch(/\bpow\s*\(/);

    const gpuF16 = makeMockGpu({ hasF16: true });
    const passF16 = new SkyDelightersPass();
    await passF16.init(gpuF16.device, squaresRing());
    expect(gpuF16.device.createShaderModule).toHaveBeenCalledWith(
      expect.objectContaining({ code: f16Wgsl }),
    );
    passF16.destroy();

    const gpuF32 = makeMockGpu({ hasF16: false });
    const passF32 = new SkyDelightersPass();
    await passF32.init(gpuF32.device, squaresRing());
    expect(gpuF32.device.createShaderModule).toHaveBeenCalledWith(
      expect.objectContaining({ code: f32Wgsl }),
    );
    passF32.destroy();

    for (const ang of [0, 0.01, 0.05, 0.15, 0.35, 0.6, 0.8]) {
      const u = 1 - Math.cos(ang);
      const p = 1 + u * (0.08333333 + u * (0.01875 + u * 0.005580357));
      const approx = Math.sqrt(2 * u) * p;
      expect(Math.abs(approx - ang)).toBeLessThan(2e-5);
      expect(Math.abs(2 * u * p * p - ang * ang)).toBeLessThan(2.5e-5);
    }
  });

  it('pins SKY_DELIGHTERS_HDR_CAP, usingF16 lifecycle, waitForPendingPipelines, standalone dynres viewport, and reducedMotion freeze', async () => {
    expect(SKY_DELIGHTERS_HDR_CAP).toBe(6.0);
    expect(SKY_DELIGHTERS_SHADER_F16_WGSL).toBe(buildSkyDelightersShaderWgsl(true));
    expect(SKY_DELIGHTERS_SHADER_WGSL).toContain('clampDelighterHdr');
    expect(SKY_DELIGHTERS_SHADER_WGSL).not.toMatch(/\bpow\s*\(/);
    expect(SKY_DELIGHTERS_SHADER_F16_WGSL).not.toMatch(/\bpow\s*\(/);

    for (const src of [SKY_DELIGHTERS_SHADER_WGSL, SKY_DELIGHTERS_SHADER_F16_WGSL]) {
      for (const m of src.matchAll(
        /smoothstep\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,/g,
      )) {
        expect(Number(m[1])).toBeLessThan(Number(m[2]));
      }
    }

    const resolvers: Array<() => void> = [];
    const gpu = makeMockGpu({ hasF16: true });
    let deferSpec = false;
    gpu.device.createRenderPipelineAsync = vi.fn((desc: GPURenderPipelineDescriptor) => {
      const pipe = { label: desc.label } as unknown as GPURenderPipeline;
      if (deferSpec) {
        return new Promise<GPURenderPipeline>((resolve) => {
          resolvers.push(() => resolve(pipe));
        });
      }
      return Promise.resolve(pipe);
    });

    const pass = createSkyDelightersPass({ reducedMotion: true });
    expect(pass.reducedMotion).toBe(true);
    expect(pass.usingF16).toBe(false);
    expect(pass.pendingSpecializedPipelineCount).toBe(0);

    await pass.init(gpu.device, squaresRing());
    expect(pass.usingF16).toBe(true);

    // Standalone pass with dynres targets applies internalWidth x internalHeight viewport.
    pass.setDebugOverride({ nightGain: 0, sunVisible: 0.2 });
    const { ctx } = gpu.makeCtx({ useShared: false });
    const setViewport = vi.fn();
    ctx.targets = {
      internalWidth: 960,
      internalHeight: 540,
    } as HifiFrameContext['targets'];
    ctx.encoder = {
      beginRenderPass: vi.fn(() => ({
        setViewport,
        setScissorRect: vi.fn(),
        setPipeline: vi.fn(),
        setBindGroup: vi.fn(),
        draw: vi.fn(),
        end: vi.fn(),
      })),
    } as unknown as GPUCommandEncoder;

    deferSpec = true;
    pass.encode(ctx);
    expect(setViewport).toHaveBeenCalledWith(0, 0, 960, 540, 0, 1);
    expect(pass.pendingSpecializedPipelineCount).toBeGreaterThan(0);

    let settled = false;
    const waitP = pass.waitForPendingPipelines().then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    for (const r of resolvers.splice(0)) r();
    await waitP;
    expect(settled).toBe(true);
    expect(pass.pendingSpecializedPipelineCount).toBe(0);

    pass.setReducedMotion(false);
    expect(pass.reducedMotion).toBe(false);

    pass.destroy();
    expect(pass.usingF16).toBe(false);
  });

  it('skips GPU buffer writes and bind group creation when encode inputs are incomplete (#794)', async () => {
    const gpu = makeMockGpu();
    const pass = createSkyDelightersPass();
    await pass.init(gpu.device, squaresRing());
    pass.setDebugOverride({ nightGain: 0.5, sunVisible: 0.2 });

    const createBindGroupSpy = gpu.device.createBindGroup as unknown as ReturnType<typeof vi.fn>;

    // Missing frameUniforms returns before writeBuffer/createBindGroup.
    const noUniforms = gpu.makeCtx({ useShared: false, pitch: Math.PI / 2 - 0.05 });
    noUniforms.ctx.frameUniforms = undefined as unknown as GPUBuffer;
    pass.encode(noUniforms.ctx);
    expect(gpu.writes).toHaveLength(0);
    expect(createBindGroupSpy).not.toHaveBeenCalled();

    // Shared color pass missing encoder returns before writeBuffer/createBindGroup.
    const badShared = gpu.makeCtx({ useShared: true, pitch: Math.PI / 2 - 0.05 });
    badShared.ctx.sharedColorPass = {
      hasDepth: true,
    } as unknown as HifiFrameContext['sharedColorPass'];
    pass.encode(badShared.ctx);
    expect(gpu.writes).toHaveLength(0);
    expect(createBindGroupSpy).not.toHaveBeenCalled();

    // Standalone pass missing colorView/depthView/encoder returns before writeBuffer/createBindGroup.
    const badStandalone = gpu.makeCtx({ useShared: false, pitch: Math.PI / 2 - 0.05 });
    badStandalone.ctx.colorView = undefined as unknown as GPUTextureView;
    pass.encode(badStandalone.ctx);
    expect(gpu.writes).toHaveLength(0);
    expect(createBindGroupSpy).not.toHaveBeenCalled();

    // Valid context with visible corona encodes normally.
    const valid = gpu.makeCtx({ useShared: true, pitch: Math.PI / 2 - 0.05 });
    pass.encode(valid.ctx);
    expect(gpu.writes.length).toBeGreaterThan(0);
    expect(createBindGroupSpy).toHaveBeenCalledTimes(1);
    expect(pass.lastDrawCalls).toBeGreaterThan(0);

    pass.destroy();
  });
});
