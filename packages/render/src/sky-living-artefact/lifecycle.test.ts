import type { Condition, RingSpec } from '@arcward/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import {
  composeSkyLivingArtefactWgsl,
  createSkyLivingArtefactPass,
  SKY_LIVING_ARTEFACT_HDR_CAP,
  SKY_LIVING_ARTEFACT_SHADER_F16_WGSL,
  SKY_LIVING_ARTEFACT_SHADER_WGSL,
  SkyLivingArtefactPass,
} from './pass.ts';

const MOCK_GPU_SHADER_STAGE = { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
const MOCK_GPU_BUFFER_USAGE = { UNIFORM: 64, COPY_DST: 8 };

function makeMockGpu(
  options: { failPipeline?: boolean; failDraw?: boolean; failBeginPass?: boolean } = {},
) {
  const destroyed: string[] = [];
  const draws: Array<{ vertexCount: number; instanceCount?: number }> = [];
  const viewports: Array<[number, number, number, number, number, number]> = [];
  const scissors: Array<[number, number, number, number]> = [];
  const passDescs: GPURenderPassDescriptor[] = [];
  let passBegins = 0;
  let passEnds = 0;
  let sharedEnds = 0;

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
        if (options.failDraw) throw new Error('mock draw failure');
        draws.push({ vertexCount, instanceCount });
      }),
      end: vi.fn(() => {
        if (isShared) sharedEnds++;
        else passEnds++;
      }),
    }) as unknown as GPURenderPassEncoder;

  let resolveAsync: ((pipeline: GPURenderPipeline) => void) | null = null;
  const device = {
    createShaderModule: vi.fn(() => ({}) as GPUShaderModule),
    createBindGroupLayout: vi.fn(() => ({}) as GPUBindGroupLayout),
    createPipelineLayout: vi.fn(() => ({}) as GPUPipelineLayout),
    createRenderPipeline: vi.fn(() => ({}) as GPURenderPipeline),
    createRenderPipelineAsync: vi.fn(() => {
      if (options.failPipeline) {
        return Promise.reject(new Error('pipeline compile failed'));
      }
      return new Promise<GPURenderPipeline>((resolve) => {
        resolveAsync = resolve;
      });
    }),
    createBindGroup: vi.fn(() => ({}) as GPUBindGroup),
    createBuffer: vi.fn((desc: { label?: string }) => ({
      destroy: () => destroyed.push(desc.label ?? 'buf'),
    })),
    queue: { writeBuffer: vi.fn() },
  } as unknown as GPUDevice;

  const makeCtx = (
    overrides: {
      yaw?: number;
      pitch?: number;
      fovRad?: number;
      h?: number;
      width?: number;
      height?: number;
      internalWidth?: number;
      internalHeight?: number;
      sharedHasDepth?: boolean;
      useShared?: boolean;
      ring?: RingSpec;
    } = {},
  ) => {
    const sharedEncoder = makePassEncoder(true);
    const encoder = {
      beginRenderPass: vi.fn((desc: GPURenderPassDescriptor) => {
        passDescs.push(desc);
        if (options.failBeginPass) throw new Error('mock beginRenderPass failure');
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
        h: overrides.h ?? 10,
        yaw: overrides.yaw ?? 0,
        pitch: overrides.pitch ?? Math.PI * 0.45,
        fovRad: overrides.fovRad ?? 1.2,
        timeS: 10,
      },
      ring: overrides.ring ?? debugRing(),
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
    finishAsyncPipeline: () => resolveAsync?.({} as GPURenderPipeline),
    getPassCounts: () => ({ passBegins, passEnds, sharedEnds }),
    makeCtx,
  };
}

function makeSquaresRing(condition: Condition): RingSpec {
  const base = debugRing();
  return {
    ...base,
    seed: 5659365706050884342n,
    condition,
    light: {
      kind: 'squares',
      plates: {
        count: 20,
        plateRadiusM: base.radiusM * 0.24,
        angularLength: Math.PI / 20,
        periodS: 86_400,
        phase: 0,
      },
    },
  };
}

describe('SkyLivingArtefactPass lifecycle, fast-skip, scissor, and sharedColorPass (#180)', () => {
  beforeEach(() => {
    vi.stubGlobal('GPUShaderStage', MOCK_GPU_SHADER_STAGE);
    vi.stubGlobal('GPUBufferUsage', MOCK_GPU_BUFFER_USAGE);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('fast-skips pristine rings, draws clamped instanced quads on wrecked rings, and reuses sharedColorPass', async () => {
    const gpu = makeMockGpu();
    const pass = new SkyLivingArtefactPass();
    const pristine = makeSquaresRing('pristine');
    const wrecked = makeSquaresRing('wrecked');

    const initP = pass.init(gpu.device, pristine);
    gpu.finishAsyncPipeline();
    await initP;

    // 1. Pristine ring emits 0 draws and 0 render passes.
    const cPristine = gpu.makeCtx({ ring: pristine });
    pass.encode(cPristine.ctx);
    expect(pass.lastDrawCalls).toBe(0);
    expect(gpu.getPassCounts()).toEqual({ passBegins: 0, passEnds: 0, sharedEnds: 0 });

    // 2. Wrecked ring via setRing() draws active visible quads with clamped scissor rect.
    pass.setRing(wrecked);
    const cWreck = gpu.makeCtx({ ring: wrecked, yaw: 0, pitch: 0.45 });
    pass.encode(cWreck.ctx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(gpu.draws[0]?.vertexCount).toBe(6);
    expect(gpu.draws[0]?.instanceCount).toBeGreaterThanOrEqual(1);
    expect(gpu.getPassCounts()).toEqual({ passBegins: 1, passEnds: 1, sharedEnds: 0 });
    expect(gpu.scissors.length).toBeGreaterThan(0);

    // 3. Reuses sharedColorPass when hasDepth === true, falls back otherwise.
    const cShared = gpu.makeCtx({
      ring: wrecked,
      pitch: 0.45,
      useShared: true,
      sharedHasDepth: true,
    });
    pass.encode(cShared.ctx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(gpu.getPassCounts()).toEqual({ passBegins: 1, passEnds: 1, sharedEnds: 0 });

    const cNoDepth = gpu.makeCtx({
      ring: wrecked,
      pitch: 0.45,
      useShared: true,
      sharedHasDepth: false,
    });
    pass.encode(cNoDepth.ctx);
    expect(gpu.getPassCounts()).toEqual({ passBegins: 2, passEnds: 2, sharedEnds: 0 });

    // 4. Resize / non-finite / down-looking camera culling & clean destroy.
    const cSmall = gpu.makeCtx({ ring: wrecked, width: 1280, height: 720, pitch: 0.45 });
    pass.encode(cSmall.ctx);
    expect(pass.lastDrawCalls).toBe(1);

    pass.destroy();
    expect(gpu.destroyed).toContain('sky-living-artefact-uniforms');

    // Encode after destroy is a clean no-op.
    pass.encode(cWreck.ctx);
    expect(pass.lastDrawCalls).toBe(0);
  });

  it('aborts cleanly with zero zombie resources on stale #initToken or rejected pipeline', async () => {
    const gpuSlow = makeMockGpu();
    const pass = new SkyLivingArtefactPass();
    const pending = pass.init(gpuSlow.device, makeSquaresRing('failing'));
    pass.destroy();
    gpuSlow.finishAsyncPipeline();
    await pending;
    expect(gpuSlow.destroyed).toEqual([]);
    const c = gpuSlow.makeCtx();
    pass.encode(c.ctx);
    expect(pass.lastDrawCalls).toBe(0);

    const gpuFail = makeMockGpu({ failPipeline: true });
    await expect(pass.init(gpuFail.device, makeSquaresRing('failing'))).rejects.toThrow(
      'pipeline compile failed',
    );
    expect(gpuFail.destroyed).toEqual([]);
  });

  it('skips non-finite/sub-pixel viewports, non-finite camera angles, and float32-overflow altitudes (#937)', async () => {
    const gpu = makeMockGpu();
    const pass = new SkyLivingArtefactPass();
    const wrecked = makeSquaresRing('wrecked');
    const initP = pass.init(gpu.device, wrecked);
    gpu.finishAsyncPipeline();
    await initP;

    const badCases = [
      { ring: wrecked, width: 0, height: 1080, pitch: 0.45 },
      { ring: wrecked, width: 0.5, height: 1080, pitch: 0.45 },
      { ring: wrecked, width: Number.NaN, height: 1080, pitch: 0.45 },
      { ring: wrecked, yaw: Number.NaN, pitch: 0.45 },
      { ring: wrecked, pitch: Number.POSITIVE_INFINITY },
      { ring: wrecked, fovRad: Number.NaN, pitch: 0.45 },
      { ring: wrecked, h: 1e25, pitch: 0.45 },
    ];
    for (const c of badCases) {
      pass.encode(gpu.makeCtx(c).ctx);
      expect(pass.lastDrawCalls).toBe(0);
    }
    expect(gpu.draws.length).toBe(0);
    expect(gpu.getPassCounts()).toEqual({ passBegins: 0, passEnds: 0, sharedEnds: 0 });
    expect(gpu.device.queue.writeBuffer).not.toHaveBeenCalled();
    pass.destroy();
  });

  it('restores shared scissor rect and ends owned render pass if draw throws (#937)', async () => {
    const gpu = makeMockGpu({ failDraw: true });
    const pass = new SkyLivingArtefactPass();
    const wrecked = makeSquaresRing('wrecked');
    const initP = pass.init(gpu.device, wrecked);
    gpu.finishAsyncPipeline();
    await initP;

    // 1. Throwing inside a shared coalesced pass must still restore full-framebuffer scissor.
    const cShared = gpu.makeCtx({
      ring: wrecked,
      width: 1920,
      height: 1080,
      pitch: 0.45,
      useShared: true,
      sharedHasDepth: true,
    });
    expect(() => pass.encode(cShared.ctx)).toThrow('mock draw failure');
    expect(gpu.scissors.length).toBeGreaterThanOrEqual(2);
    expect(gpu.scissors[gpu.scissors.length - 1]).toEqual([0, 0, 1920, 1080]);
    expect(gpu.getPassCounts()).toEqual({ passBegins: 0, passEnds: 0, sharedEnds: 0 });

    // 2. Throwing inside an owned render pass must still call pass.end().
    const cOwn = gpu.makeCtx({ ring: wrecked, width: 1920, height: 1080, pitch: 0.45 });
    expect(() => pass.encode(cOwn.ctx)).toThrow('mock draw failure');
    expect(gpu.getPassCounts()).toEqual({ passBegins: 1, passEnds: 1, sharedEnds: 0 });
    pass.destroy();
  });

  it('sizes coalesced viewport/scissor from internal targets under 2x TAA dynres and clears standalone views in finally (#1305)', async () => {
    const gpu = makeMockGpu();
    const pass = new SkyLivingArtefactPass();
    const wrecked = makeSquaresRing('wrecked');
    const initP = pass.init(gpu.device, wrecked);
    gpu.finishAsyncPipeline();
    await initP;

    pass.encode(
      gpu.makeCtx({
        ring: wrecked,
        pitch: 0.45,
        width: 1920,
        height: 1080,
        internalWidth: 960,
        internalHeight: 540,
        useShared: true,
        sharedHasDepth: true,
      }).ctx,
    );
    expect(pass.lastDrawCalls).toBe(1);
    expect(gpu.viewports).toEqual([[0, 0, 960, 540, 0, 1]]);
    expect(gpu.scissors.length).toBeGreaterThan(0);
    for (const [x, y, w, h] of gpu.scissors) {
      expect(x).toBeGreaterThanOrEqual(0);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(x + w).toBeLessThanOrEqual(960);
      expect(y + h).toBeLessThanOrEqual(540);
    }
    expect(gpu.scissors.at(-1)).toEqual([0, 0, 960, 540]);

    pass.encode(gpu.makeCtx({ ring: wrecked, pitch: 0.45, useShared: false }).ctx);
    const desc = gpu.passDescs.at(-1);
    const colors = Array.from(desc?.colorAttachments ?? []);
    expect(colors[0]?.view).toBeUndefined();
    expect(desc?.depthStencilAttachment?.view).toBeUndefined();
    pass.destroy();
  });

  it('clears #color.view and #depth.view when standalone beginRenderPass throws and guards signals.wgsl bounds/nearP.w/u32', async () => {
    const gpu = makeMockGpu({ failBeginPass: true });
    const pass = new SkyLivingArtefactPass();
    const wrecked = makeSquaresRing('wrecked');
    const initP = pass.init(gpu.device, wrecked);
    gpu.finishAsyncPipeline();
    await initP;

    expect(() =>
      pass.encode(gpu.makeCtx({ ring: wrecked, pitch: 0.45, useShared: false }).ctx),
    ).toThrow('mock beginRenderPass failure');
    expect(gpu.getPassCounts()).toEqual({ passBegins: 0, passEnds: 0, sharedEnds: 0 });
    const desc = gpu.passDescs.at(-1);
    const colors = Array.from(desc?.colorAttachments ?? []);
    expect(colors[0]?.view).toBeUndefined();
    expect(desc?.depthStencilAttachment?.view).toBeUndefined();
    pass.destroy();

    expect(SKY_LIVING_ARTEFACT_SHADER_WGSL).toContain('override SIG_KIND_MASK: u32 = 15u;');
    expect(SKY_LIVING_ARTEFACT_SHADER_WGSL).toContain('@interpolate(flat, either) pixAng: f32,');
    expect(SKY_LIVING_ARTEFACT_SHADER_WGSL).toContain('coreArg >= 16.0');
    expect(SKY_LIVING_ARTEFACT_SHADER_WGSL).toContain('let quadIdx = min(inst, 15u);');
    expect(SKY_LIVING_ARTEFACT_SHADER_WGSL).toContain('let validW = abs(nearP.w) > 1e-6;');
    expect(SKY_LIVING_ARTEFACT_SHADER_WGSL).toContain('let safeW = select(1.0, nearP.w, validW);');
    expect(SKY_LIVING_ARTEFACT_SHADER_WGSL).toContain('let q = u.quads[min(in.quadIdx, 15u)];');
    expect(SKY_LIVING_ARTEFACT_SHADER_WGSL).toContain('let kind = u32(max(q.d.x + 0.5, 0.0));');
  });

  it('guards nullish ctx/ctx.view and isolates throwing paramsBuffer.destroy() during teardown', async () => {
    const gpu = makeMockGpu();
    const throwingDevice = {
      ...gpu.device,
      createBuffer: () => ({
        destroy() {
          throw new Error('lost device params destroy');
        },
      }),
    } as unknown as GPUDevice;
    const pass = new SkyLivingArtefactPass();
    const initP = pass.init(throwingDevice, makeSquaresRing('wrecked'));
    gpu.finishAsyncPipeline();
    await initP;

    expect(() => pass.encode(null as never)).not.toThrow();
    expect(() => pass.encode({ view: null } as never)).not.toThrow();
    expect(pass.lastDrawCalls).toBe(0);
    expect(() => pass.destroy()).not.toThrow();
    expect(() => pass.encode(gpu.makeCtx({ ring: makeSquaresRing('wrecked') }).ctx)).not.toThrow();
    expect(pass.lastDrawCalls).toBe(0);
  });

  it('specializes pipelines by active SIG_KIND_MASK with async dedupe, retry, cancel, and sync fallback', async () => {
    const pipeCalls: Array<{
      desc: GPURenderPipelineDescriptor;
      resolve: (p: GPURenderPipeline) => void;
      reject: (e: unknown) => void;
    }> = [];
    const basePipeline = { label: 'base-15' } as unknown as GPURenderPipeline;
    const boundPipelines: GPURenderPipeline[] = [];
    let failNextSpec = false;

    const device = {
      createShaderModule: vi.fn(() => ({}) as GPUShaderModule),
      createBindGroupLayout: vi.fn(() => ({}) as GPUBindGroupLayout),
      createPipelineLayout: vi.fn(() => ({}) as GPUPipelineLayout),
      createRenderPipeline: vi.fn((desc: GPURenderPipelineDescriptor) => ({
        label: `sync:${desc.label ?? 'unnamed'}`,
      })),
      createRenderPipelineAsync: vi.fn((desc: GPURenderPipelineDescriptor) => {
        if (pipeCalls.length === 0) {
          return Promise.resolve(basePipeline);
        }
        return new Promise<GPURenderPipeline>((resolve, reject) => {
          pipeCalls.push({ desc, resolve, reject });
        });
      }),
      createBindGroup: vi.fn(() => ({}) as GPUBindGroup),
      createBuffer: vi.fn(() => ({ destroy: vi.fn() })),
      queue: { writeBuffer: vi.fn() },
    } as unknown as GPUDevice;
    // Track initial init() call separately so pipeCalls captures specialization requests cleanly.
    const createAsyncMock = device.createRenderPipelineAsync as ReturnType<typeof vi.fn>;
    createAsyncMock.mockImplementation((desc: GPURenderPipelineDescriptor) => {
      if (desc.label === 'sky-living-artefact') {
        return Promise.resolve(basePipeline);
      }
      if (failNextSpec) {
        failNextSpec = false;
        return Promise.reject(new Error('transient spec compile error'));
      }
      return new Promise<GPURenderPipeline>((resolve, reject) => {
        pipeCalls.push({ desc, resolve, reject });
      });
    });

    const gpu = makeMockGpu();
    const makeCtxWithSpy = (ring: RingSpec, pitch = 0.45) => {
      const { ctx, sharedEncoder } = gpu.makeCtx({ ring, pitch, useShared: true });
      const origSetPipeline = sharedEncoder.setPipeline as ReturnType<typeof vi.fn>;
      origSetPipeline.mockImplementation((p: GPURenderPipeline) => {
        boundPipelines.push(p);
      });
      return ctx;
    };

    // Beacon-only ring (`rimWallHeightM: 0`, orbital sun): `SIG_KIND_MASK = 4`
    const beaconOnlyRing: RingSpec = {
      ...debugRing(),
      seed: 5659365706050884342n,
      condition: 'wrecked',
      rimWallHeightM: 0,
      light: { kind: 'orbital', orbit: { tiltRad: 0.1, dayLengthS: 86_400, phase: 0 } },
    };
    const squaresRing = makeSquaresRing('wrecked'); // `1 | 2 | 4 = 7`

    const pass = new SkyLivingArtefactPass();
    await pass.init(device, squaresRing);

    // 1. Transient rejection resets pending state so a later frame retries, still drawing with fallback.
    failNextSpec = true;
    pass.encode(makeCtxWithSpy(squaresRing));
    expect(pass.lastDrawCalls).toBe(1);
    expect(boundPipelines.at(-1)).toBe(basePipeline);
    await Promise.resolve();
    await Promise.resolve();

    // 2. Subsequent frame queues exactly one async specialization for mask 6 (vents + beacons at t=10s) despite repeated encodes.
    pass.encode(makeCtxWithSpy(squaresRing));
    pass.encode(makeCtxWithSpy(squaresRing));
    expect(pipeCalls.length).toBe(1);
    expect(pipeCalls[0]?.desc.fragment?.constants).toEqual({ SIG_KIND_MASK: 6 });
    expect(boundPipelines.at(-1)).toBe(basePipeline);

    const spec6 = { label: 'spec-6' } as unknown as GPURenderPipeline;
    pipeCalls[0]?.resolve(spec6);
    await Promise.resolve();
    await Promise.resolve();

    pass.encode(makeCtxWithSpy(squaresRing));
    expect(boundPipelines.at(-1)).toBe(spec6);

    // 3. Stale async specialization completing after destroy() is ignored cleanly.
    pass.setRing(beaconOnlyRing);
    pass.encode(makeCtxWithSpy(beaconOnlyRing));
    expect(pipeCalls.length).toBe(2);
    expect(pipeCalls[1]?.desc.fragment?.constants).toEqual({ SIG_KIND_MASK: 4 });
    pass.destroy();
    const staleSpec4 = { label: 'stale-4' } as unknown as GPURenderPipeline;
    pipeCalls[1]?.resolve(staleSpec4);
    await Promise.resolve();

    // 4. Sync fallback device (no `createRenderPipelineAsync`) binds specialized mask on frame 0.
    const syncDevice = {
      ...device,
      createRenderPipelineAsync: undefined,
    } as unknown as GPUDevice;
    await pass.init(syncDevice, beaconOnlyRing);
    boundPipelines.length = 0;
    pass.encode(makeCtxWithSpy(beaconOnlyRing));
    expect(pass.lastDrawCalls).toBe(1);
    expect((boundPipelines.at(-1) as unknown as { label?: string })?.label).toBe(
      'sync:sky-living-artefact-spec-4',
    );
    pass.destroy();
  });

  it('supports shader-f16 selection, HDR clamp WGSL invariants, standalone dynres viewport, reducedMotion freeze, and waitForPendingPipelines', async () => {
    expect(SKY_LIVING_ARTEFACT_HDR_CAP).toBe(6);
    expect(SKY_LIVING_ARTEFACT_SHADER_WGSL).toContain('alias sigf16 = f32;');
    expect(SKY_LIVING_ARTEFACT_SHADER_WGSL).toContain('fn clampSignalHdr(');
    expect(SKY_LIVING_ARTEFACT_SHADER_WGSL).not.toContain('enable f16;');
    expect(SKY_LIVING_ARTEFACT_SHADER_WGSL).not.toMatch(/\b(pow|dpdx|dpdy)\s*\(/);
    expect(SKY_LIVING_ARTEFACT_SHADER_F16_WGSL).toContain('enable f16;');
    expect(SKY_LIVING_ARTEFACT_SHADER_F16_WGSL).toContain('alias sigf16 = f16;');
    expect(SKY_LIVING_ARTEFACT_SHADER_F16_WGSL).toContain('alias sigvec3 = vec3<f16>;');
    expect(composeSkyLivingArtefactWgsl(true)).toBe(SKY_LIVING_ARTEFACT_SHADER_F16_WGSL);
    expect(composeSkyLivingArtefactWgsl(false)).toBe(SKY_LIVING_ARTEFACT_SHADER_WGSL);

    // 1. Works without stubbed GPUShaderStage / GPUBufferUsage globals and detects shader-f16.
    vi.unstubAllGlobals();
    const gpuF16 = makeMockGpu();
    (gpuF16.device as unknown as { features: ReadonlySet<string> }).features = new Set([
      'shader-f16',
    ]);
    const shaderCodes: string[] = [];
    (gpuF16.device.createShaderModule as ReturnType<typeof vi.fn>).mockImplementation(
      (desc: { code: string }) => {
        shaderCodes.push(desc.code);
        return {} as GPUShaderModule;
      },
    );
    const passF16 = createSkyLivingArtefactPass({ reducedMotion: true });
    expect(passF16.reducedMotion).toBe(true);
    expect(passF16.usingF16).toBe(false);
    const initF16 = passF16.init(gpuF16.device, makeSquaresRing('wrecked'));
    gpuF16.finishAsyncPipeline();
    await initF16;
    expect(passF16.usingF16).toBe(true);
    expect(shaderCodes[0]).toContain('enable f16;');

    // 2. Standalone HiFi-TAA dynres applies 5-arg applySharedColorViewport onto internal sub-rect.
    const cDynStandalone = gpuF16.makeCtx({
      ring: makeSquaresRing('wrecked'),
      pitch: 0.45,
      width: 1920,
      height: 1080,
      internalWidth: 960,
      internalHeight: 540,
      useShared: false,
    });
    passF16.encode(cDynStandalone.ctx);
    expect(passF16.lastDrawCalls).toBe(1);
    expect(gpuF16.viewports).toEqual([[0, 0, 960, 540, 0, 1]]);

    // 3. reducedMotion freezes uniform buffer uploads bit-exact across +60 s.
    const writes: Uint8Array[] = [];
    (gpuF16.device.queue.writeBuffer as ReturnType<typeof vi.fn>).mockImplementation(
      (_buf: unknown, _off: number, data: ArrayBuffer, byteOffset: number, byteLen: number) => {
        writes.push(new Uint8Array(data.slice(byteOffset, byteOffset + byteLen)));
      },
    );
    const cT0 = gpuF16.makeCtx({ ring: makeSquaresRing('wrecked'), pitch: 0.45 });
    cT0.ctx.timeS = 10;
    cT0.ctx.view.timeS = 10;
    passF16.encode(cT0.ctx);
    const cT60 = gpuF16.makeCtx({ ring: makeSquaresRing('wrecked'), pitch: 0.45 });
    cT60.ctx.timeS = 70;
    cT60.ctx.view.timeS = 70;
    passF16.encode(cT60.ctx);
    expect(writes.length).toBe(2);
    expect(writes[0]).toEqual(writes[1]);

    // Toggling reducedMotion off resumes temporal evolution cleanly.
    passF16.setReducedMotion(false);
    expect(passF16.reducedMotion).toBe(false);
    passF16.encode(cT60.ctx);
    expect(writes.length).toBe(3);
    expect(writes[2]).not.toEqual(writes[0]);

    // 4. destroy() resets usingF16 and unblocks waitForPendingPipelines() immediately.
    expect(passF16.pendingSpecializedPipelineCount).toBeGreaterThanOrEqual(0);
    const waitP = passF16.waitForPendingPipelines();
    passF16.destroy();
    await waitP;
    expect(passF16.usingF16).toBe(false);
    expect(passF16.pendingSpecializedPipelineCount).toBe(0);
  });
});
