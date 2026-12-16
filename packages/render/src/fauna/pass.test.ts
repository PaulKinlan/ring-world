import { PASS_ORDER } from '@arcward/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { ColorPassCoalescer } from '../frame/coalesce.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import {
  buildFaunaBatchFromItems,
  createFaunaPackScratch,
  FAUNA_LOD_COUNT,
  FAUNA_LOD_DISTANCES_M,
  packFaunaBatchInto,
  partitionFaunaInstancesByLod,
} from './batch.ts';
import { createSampleMorphologyGenome } from './modular/sample-genomes.ts';
import * as localPassModule from './pass.ts';
import createFaunaPass, {
  buildFaunaShaderWgsl,
  FAUNA_SHADER_F16_WGSL,
  FAUNA_SHADER_WGSL,
  FaunaPass,
  flag,
} from './pass.ts';
import { FAUNA_FLAG, FAUNA_PASS_ORDER, type FaunaRenderBatch } from './types.ts';

function stubWebGpuGlobals(): void {
  vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
  vi.stubGlobal('GPUBufferUsage', {
    VERTEX: 0x20,
    INDEX: 0x10,
    UNIFORM: 0x40,
    STORAGE: 0x80,
    COPY_DST: 0x08,
  });
  vi.stubGlobal('GPUTextureUsage', {
    COPY_DST: 0x02,
    TEXTURE_BINDING: 0x04,
    RENDER_ATTACHMENT: 0x10,
  });
}

function makeMockDevice(options: { useF16?: boolean; failAsyncPipeline?: boolean } = {}) {
  const destroyedBuffers: string[] = [];
  let bufSeq = 0;
  const rpEncoder = {
    setViewport: vi.fn(),
    setScissorRect: vi.fn(),
    setPipeline: vi.fn(),
    setBindGroup: vi.fn(),
    setVertexBuffer: vi.fn(),
    setIndexBuffer: vi.fn(),
    draw: vi.fn(),
    drawIndexed: vi.fn(),
    end: vi.fn(),
  };
  const sharedEncoder = {
    setViewport: vi.fn(),
    setScissorRect: vi.fn(),
    setPipeline: vi.fn(),
    setBindGroup: vi.fn(),
    setVertexBuffer: vi.fn(),
    setIndexBuffer: vi.fn(),
    draw: vi.fn(),
    drawIndexed: vi.fn(),
  };

  const device = {
    features: new Set<string>(options.useF16 ? ['shader-f16'] : []),
    createShaderModule: vi.fn(() => ({})),
    createBindGroupLayout: vi.fn(() => ({})),
    createPipelineLayout: vi.fn(() => ({})),
    createRenderPipeline: vi.fn(() => ({})),
    createRenderPipelineAsync: vi.fn(async (_desc?: GPURenderPipelineDescriptor) => {
      if (options.failAsyncPipeline) {
        throw new Error('simulated pipeline compile error');
      }
      return {};
    }),
    createBuffer: vi.fn((desc: { label?: string }) => {
      const label = desc.label ?? `buf-${++bufSeq}`;
      return {
        label,
        destroy: vi.fn(() => {
          destroyedBuffers.push(label);
        }),
      };
    }),
    createTexture: vi.fn(() => ({
      createView: () => ({}),
      destroy: vi.fn(),
    })),
    createSampler: vi.fn(() => ({})),
    createBindGroup: vi.fn(() => ({})),
    queue: {
      writeBuffer: vi.fn(),
      writeTexture: vi.fn(),
    },
  };

  return {
    device: device as unknown as GPUDevice,
    raw: device,
    rpEncoder,
    sharedEncoder,
    destroyedBuffers,
  };
}

function makeBatch(ringKey: FaunaRenderBatch['ringKey']): FaunaRenderBatch {
  return {
    ringKey,
    count: 1,
    ts0: new Float64Array([0]),
    s: new Float64Array([24]),
    u: new Float64Array([0]),
    h: new Float32Array([2]),
    yawRad: new Float32Array([0]),
    speedMps: new Float32Array([4]),
    phaseOffset: new Float32Array([0]),
    speciesId: new Uint16Array([0]),
    species: [
      {
        id: 0,
        bodyPlan: 'grazer',
        bodyLengthM: 2.2,
        shoulderHeightM: 1.1,
        cruiseSpeedMps: 4,
        baseRgb: [0.3, 0.4, 0.25],
        accentRgb: [0.5, 0.35, 0.2],
      },
    ],
  };
}

function makeCtx(
  rpEncoder: ReturnType<typeof makeMockDevice>['rpEncoder'],
  overrides: Partial<HifiFrameContext> = {},
): HifiFrameContext {
  return {
    device: {} as GPUDevice,
    encoder: {
      beginRenderPass: vi.fn(() => rpEncoder),
    } as unknown as GPUCommandEncoder,
    colorView: {} as GPUTextureView,
    depthView: {} as GPUTextureView,
    frameUniforms: {} as GPUBuffer,
    view: {
      ts0: 0,
      s: 0,
      u: 0,
      h: 2,
      yaw: 0,
      pitch: 0,
      fovRad: 1.15,
      timeS: 1,
      prevTs0: 0,
      prevS: 0,
      prevU: 0,
      prevH: 2,
      tick: 1,
      tickTimeMs: 0,
    },
    origin: { ts0: 0, s: 0, u: 0, h: 2 },
    ring: debugRing(),
    timeS: 1,
    quality: 'high',
    width: 1280,
    height: 720,
    ...overrides,
  } as HifiFrameContext;
}

describe('FaunaPass discovery, pre-writeBuffer guards, coalescing, and lifecycle', () => {
  beforeEach(() => stubWebGpuGlobals());
  afterEach(() => vi.unstubAllGlobals());

  it('isolates the fauna timestamp from downstream shared draws only when profiling (#5715)', async () => {
    const mock = makeMockDevice();
    const pass = new FaunaPass();
    await pass.init(mock.device, debugRing());
    pass.setFaunaBatch(makeBatch('debug-ring'));
    const ctx = makeCtx(mock.rpEncoder, { prepassRan: true });
    const coalescer = new ColorPassCoalescer();
    const raw = Object.assign(ctx.encoder, { insertDebugMarker: vi.fn() });
    const encoder = coalescer.begin(raw, ctx.colorView, ctx.depthView);
    coalescer.setEligible(true);
    pass.encode({ ...ctx, encoder });
    // The sky fullscreen triangle can still land inside the host's timestamp pair.
    const host = coalescer.currentSharedPass();
    expect(host?.hasReadOnlyDepth).toBe(false);
    host?.encoder.draw(3);
    expect(mock.rpEncoder.end).not.toHaveBeenCalled();
    pass.encode({ ...ctx, encoder, sharedColorPass: host } as HifiFrameContext);
    expect(pass.stats.lastCoalesced).toBe(true);
    pass.setIsolatedTiming(true);
    pass.encode({ ...ctx, encoder, sharedColorPass: host } as HifiFrameContext);
    expect(pass.stats.lastCoalesced).toBe(false);
    expect(coalescer.currentSharedPass()).toBeUndefined();
    expect(mock.rpEncoder.end).toHaveBeenCalledTimes(2);
    pass.setIsolatedTiming(false);
    pass.encode({ ...ctx, encoder });
    expect(coalescer.currentSharedPass()).toBeDefined();
    coalescer.flush();
    pass.destroy();
  });

  it('only reuses depth from this frame, with one upload and no prepass contacts (#5715)', async () => {
    const mock = makeMockDevice();
    const pass = new FaunaPass();
    await pass.init(mock.device, debugRing());
    pass.setFaunaBatch(makeBatch('debug-ring'));
    const ctx = makeCtx(mock.rpEncoder, {
      frameSeq: 10,
      sharedColorPass: {
        encoder: mock.sharedEncoder as unknown as GPURenderPassEncoder,
        hasDepth: true,
        hasReadOnlyDepth: true,
      },
    });
    pass.prepass(ctx, mock.rpEncoder as unknown as GPURenderPassEncoder);
    expect(mock.rpEncoder.drawIndexed).toHaveBeenCalledTimes(1);
    expect(mock.rpEncoder.draw).not.toHaveBeenCalled();
    // Shared shadow uniforms may flush in the lit phase. Neither fauna buffer may.
    const uploads = mock.raw.queue.writeBuffer.mock.calls.slice(-2).map((args) => args[0]);
    mock.raw.queue.writeBuffer.mockClear();
    ctx.prepassRan = true;
    pass.encode(ctx);
    for (const args of mock.raw.queue.writeBuffer.mock.calls)
      expect(uploads).not.toContain(args[0]);
    expect(pass.stats.lastUploadedBytes).toBe(80);
    expect(mock.sharedEncoder.draw).toHaveBeenCalledTimes(1);
    expect(mock.sharedEncoder.drawIndexed).toHaveBeenCalledTimes(1);
    expect(ctx.encoder.beginRenderPass).not.toHaveBeenCalled();
    pass.prepass(ctx, mock.rpEncoder as unknown as GPURenderPassEncoder);
    ctx.frameSeq = 11;
    pass.encode(ctx);
    expect(ctx.encoder.beginRenderPass).toHaveBeenCalledTimes(1);
    pass.destroy();
  });

  it('budgets dense herds globally after culling, prioritizing close animals across plans (#5715)', () => {
    const cam = { ts0: 0, s: 0, u: 0, h: 2 };
    const animal = { u: 0, h: 2, yawRad: 0, speedMps: 3, bodyPlan: 'grazer' } as const;
    const batch = buildFaunaBatchFromItems('debug-ring', [
      ...Array.from({ length: 520 }, () => ({ ...animal, s: 150 })),
      ...Array.from({ length: 80 }, () => ({ ...animal, s: 25 })),
      ...Array.from({ length: 16 }, () => ({ ...animal, s: 1, u: 20 })),
      { ...animal, s: 5, bodyPlan: 'construct' },
    ]);
    const scratch = createFaunaPackScratch();
    const repack = () => packFaunaBatchInto(batch, cam, 0, debugRing(), scratch);
    const frustum = { fwdS: 1, fwdU: 0, tanHalfFovX: 1 };
    repack();
    expect(partitionFaunaInstancesByLod(scratch, 2, 35, 90, null, frustum)).toBe(512);
    expect(Array.from(scratch.lodLens.slice(0, 3))).toEqual([15, 48, 448]);
    expect(scratch.lodLens[12]).toBe(1);
    expect(scratch.bucketOffsets[4]).toBe(511);
    expect(scratch.lodInstances[511 * 16]).toBe(5);
    repack();
    expect(partitionFaunaInstancesByLod(scratch, 2, 35, 90, 0, frustum)).toBe(601);
  });

  it('also budgets the modular atlas path before computing instance offsets (#5715)', async () => {
    const mock = makeMockDevice();
    const pass = new FaunaPass();
    await pass.init(mock.device, debugRing());
    const batch = buildFaunaBatchFromItems(
      'debug-ring',
      Array.from({ length: 600 }, () => ({
        s: 20,
        u: 0,
        h: 2,
        yawRad: 0,
        speedMps: 3,
        bodyPlan: 'grazer' as const,
      })),
    );
    pass.setFaunaBatch({
      ...batch,
      species: batch.species.map((spec) => ({
        ...spec,
        morphology: createSampleMorphologyGenome('grazer', 101, { gravityG: 0.35 }),
      })),
    });
    pass.encode(makeCtx(mock.rpEncoder));
    expect(pass.modularAtlasStats?.activeSlots).toBe(1);
    expect(pass.stats.lastVisibleCount).toBe(512);
    expect(mock.rpEncoder.draw).toHaveBeenCalledWith(6, 64, 0, 0);
    expect(mock.rpEncoder.drawIndexed.mock.calls.map((args) => [args[1], args[4]])).toEqual([
      [16, 0],
      [48, 16],
      [448, 64],
    ]);
    pass.destroy();
  });

  it('auto-discovers behind ?flags=fauna and builds f32/f16 WGSL variants', () => {
    const all = [{ id: 'fauna', module: localPassModule }] satisfies PassEntry[];
    const entry = all.find((p) => p.id === 'fauna');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(FAUNA_FLAG);
    expect(flag).toBe(FAUNA_FLAG);
    expect(FAUNA_PASS_ORDER).toBeGreaterThan(PASS_ORDER.groundcover);
    expect(FAUNA_PASS_ORDER).toBeLessThan(PASS_ORDER.sceneCopy);
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'fauna')).toBe(false);
    expect(enabledPasses(all, new Set([FAUNA_FLAG])).some((p) => p.id === 'fauna')).toBe(true);
    expect(buildFaunaShaderWgsl(false)).toBe(FAUNA_SHADER_WGSL);
    expect(buildFaunaShaderWgsl(true)).toBe(FAUNA_SHADER_F16_WGSL);
    expect(FAUNA_SHADER_F16_WGSL).toContain('enable f16;');
    expect(FAUNA_SHADER_WGSL).toContain('fn vsFauna');
    expect(FAUNA_SHADER_WGSL).toContain('fn fsFauna');
  });

  it('guards null ctx, missing view/targets/encoder, and non-coalescible passes before writing buffers', async () => {
    const mock = makeMockDevice({ useF16: true });
    const ring = debugRing();
    const pass = createFaunaPass() as FaunaPass;
    await pass.init(mock.device, ring);
    expect(pass.usingF16).toBe(true);
    pass.setFaunaBatch(makeBatch('debug-ring' as FaunaRenderBatch['ringKey']));

    const initWrites = mock.raw.queue.writeBuffer.mock.calls.length;
    const initBindGroups = mock.raw.createBindGroup.mock.calls.length;

    // 1. Null/partial ctx, missing view, non-coalesced missing views/encoder skip before writeBuffer or bindGroup creation.
    pass.encode(null as unknown as HifiFrameContext);
    pass.encode(
      makeCtx(mock.rpEncoder, { view: undefined as unknown as HifiFrameContext['view'] }),
    );
    pass.encode(
      makeCtx(mock.rpEncoder, {
        colorView: undefined as unknown as GPUTextureView,
        sharedColorPass: undefined,
      }),
    );
    pass.encode(
      makeCtx(mock.rpEncoder, {
        depthView: undefined as unknown as GPUTextureView,
        sharedColorPass: undefined,
      }),
    );
    pass.encode(
      makeCtx(mock.rpEncoder, {
        prepassRan: true,
        colorView: undefined as unknown as GPUTextureView,
        sharedColorPass: {
          encoder: mock.sharedEncoder as unknown as GPURenderPassEncoder,
          hasDepth: true,
        },
      }),
    );
    pass.encode(
      makeCtx(mock.rpEncoder, {
        encoder: {} as unknown as GPUCommandEncoder,
        sharedColorPass: undefined,
      }),
    );
    pass.encode(makeCtx(mock.rpEncoder, { width: 0, height: 720 }));

    expect(mock.raw.queue.writeBuffer).toHaveBeenCalledTimes(initWrites);
    expect(mock.raw.createBindGroup).toHaveBeenCalledTimes(initBindGroups);
    expect(pass.stats.lastBindGroupRebuilds).toBe(0);
    expect(pass.stats.lastVisibleCount).toBe(0);
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(pass.stats.lastCoalesced).toBe(false);

    // 2. Writable-depth sharedColorPass coalesces with 5-arg viewport fallback when prepassRan !== true.
    pass.encode(
      makeCtx(mock.rpEncoder, {
        colorView: undefined as unknown as GPUTextureView,
        depthView: undefined as unknown as GPUTextureView,
        targets: {
          internalWidth: 0,
          internalHeight: Number.NaN,
          outputWidth: 1280,
          outputHeight: 720,
        } as unknown as HifiFrameContext['targets'],
        sharedColorPass: {
          encoder: mock.sharedEncoder as unknown as GPURenderPassEncoder,
          hasDepth: true,
        },
      }),
    );
    expect(pass.stats.lastCoalesced).toBe(true);
    expect(pass.stats.lastVisibleCount).toBe(1);
    // 1 contact-shadow draw (grazer is grounded) + 1 LOD0 body draw = 2 draw calls.
    expect(pass.stats.lastDrawCalls).toBe(2);
    expect(mock.sharedEncoder.draw).toHaveBeenCalledWith(6, 1, 0, 0);
    expect(mock.sharedEncoder.drawIndexed).toHaveBeenCalledTimes(1);
    expect(mock.sharedEncoder.setViewport).toHaveBeenCalledWith(0, 0, 1280, 720, 0, 1);
    expect(mock.sharedEncoder.setScissorRect).toHaveBeenCalledWith(0, 0, 1280, 720);

    // Disabling contact shadows leaves only the body draw call.
    pass.setContactShadowsEnabled(false);
    pass.encode(
      makeCtx(mock.rpEncoder, {
        colorView: undefined as unknown as GPUTextureView,
        depthView: undefined as unknown as GPUTextureView,
        sharedColorPass: {
          encoder: mock.sharedEncoder as unknown as GPURenderPassEncoder,
          hasDepth: true,
        },
      }),
    );
    expect(pass.stats.lastDrawCalls).toBe(1);

    pass.destroy();
  });

  it('marks failed init destroyed cleanly, clears standalone attachments on draw error, and destroys idempotently', async () => {
    const failMock = makeMockDevice({ failAsyncPipeline: true });
    const failPass = new FaunaPass();
    await expect(failPass.init(failMock.device, debugRing())).rejects.toThrow(
      'simulated pipeline compile error',
    );
    expect(failMock.destroyedBuffers).toEqual([
      'shadow uniforms',
      'ambient sample params',
      'fauna-skin-params',
    ]);
    failPass.encode(makeCtx(failMock.rpEncoder));
    expect(failPass.stats.lastDrawCalls).toBe(0);

    const mock = makeMockDevice();
    let capturedDesc: GPURenderPassDescriptor | undefined;
    mock.rpEncoder.drawIndexed.mockImplementation(() => {
      throw new Error('simulated fauna draw error');
    });
    const encoder = {
      beginRenderPass: vi.fn((desc: GPURenderPassDescriptor) => {
        capturedDesc = desc;
        return mock.rpEncoder;
      }),
    } as unknown as GPUCommandEncoder;

    const ring = debugRing();
    const pass = new FaunaPass();
    await pass.init(mock.device, ring);
    pass.setFaunaBatch(makeBatch('debug-ring' as FaunaRenderBatch['ringKey']));

    expect(() =>
      pass.encode(
        makeCtx(mock.rpEncoder, {
          encoder,
          sharedColorPass: undefined,
          targets: {
            internalWidth: 960,
            internalHeight: 540,
            outputWidth: 1280,
            outputHeight: 720,
          } as unknown as HifiFrameContext['targets'],
        }),
      ),
    ).toThrow('simulated fauna draw error');
    expect(mock.rpEncoder.setViewport).toHaveBeenCalledWith(0, 0, 960, 540, 0, 1);
    expect(mock.rpEncoder.end).toHaveBeenCalledTimes(1);
    expect(Array.from(capturedDesc?.colorAttachments ?? [])[0]?.view).toBeUndefined();
    expect(capturedDesc?.depthStencilAttachment?.view).toBeUndefined();

    expect(() => pass.destroy()).not.toThrow();
    expect(() => pass.destroy()).not.toThrow();
    expect(mock.destroyedBuffers).toEqual([
      'fauna-vertices',
      'fauna-indices',
      'fauna-instances',
      'fauna-params',
      'shadow uniforms',
      'ambient sample params',
      'fauna-skin-params',
    ]);
  });

  it('switches between preview and distance clocks without repacking identical instances', async () => {
    const mock = makeMockDevice();
    const pass = new FaunaPass();
    await pass.init(mock.device, debugRing());
    const preview = makeBatch('debug-ring' as FaunaRenderBatch['ringKey']);
    const { phaseOffset, ...common } = preview;
    const live = { ...common, gaitPhase: new Float32Array([0]) };
    const encode = (batch: FaunaRenderBatch) => {
      pass.setFaunaBatch(batch);
      pass.encode(makeCtx(mock.rpEncoder, { timeS: 10 }));
      return pass.stats.lastUploadedBytes;
    };
    expect(encode(preview)).toBe(80);
    expect(encode(live)).toBe(16);
    expect(encode(live)).toBe(0);
    expect(encode({ ...live, ...preview })).toBe(16);
    expect(encode(preview)).toBe(0);
    pass.setReducedMotion(true);
    expect(encode(preview)).toBe(16);
    expect(encode(live)).toBe(0);
    pass.destroy();
  });

  it('initializes with zero browser WebGPU globals, falls back f16->f32, uploads 0 bytes steady-state under reducedMotion, and uses Metal-3 ordered WGSL guards', async () => {
    const prevStage = globalThis.GPUShaderStage;
    const prevBuf = globalThis.GPUBufferUsage;
    (globalThis as { GPUShaderStage?: unknown }).GPUShaderStage = undefined;
    (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage = undefined;
    try {
      const mock = makeMockDevice();
      let attempts = 0;
      const devWithF16 = {
        ...mock.device,
        features: { has: (f: string) => f === 'shader-f16' },
        createRenderPipelineAsync: vi.fn(async () => {
          attempts++;
          if (attempts === 1) throw new Error('simulated f16 rejection');
          return {} as GPURenderPipeline;
        }),
      } as unknown as GPUDevice;

      const pass = new FaunaPass({ reducedMotion: true });
      await pass.init(devWithF16, debugRing());
      expect(pass.usingF16).toBe(false);
      // Near/far × (standalone, prepass, equal) + shadow, first f16 then f32.
      expect(attempts).toBe(14);
      expect(pass.stats.lastUploadedBytes).toBe(0);

      pass.setFaunaBatch(makeBatch('debug-ring' as FaunaRenderBatch['ringKey']));
      // Frame 1 uploads params (16 B) + 1 instance (64 B) = 80 B.
      pass.encode(makeCtx(mock.rpEncoder, { timeS: 10 }));
      expect(pass.stats.lastUploadedBytes).toBe(80);
      // Frame 2 with advancing timeS under reducedMotion freezes animTime and uploads 0 bytes.
      pass.encode(makeCtx(mock.rpEncoder, { timeS: 25 }));
      expect(pass.stats.lastUploadedBytes).toBe(0);

      pass.destroy();
      expect(pass.stats.lastUploadedBytes).toBe(0);

      expect(FAUNA_SHADER_WGSL).toContain(
        'distFade = select(0.0, distFade, (distFade > 0.0) && (distFade <= 1e20));',
      );
      expect(FAUNA_SHADER_WGSL).toContain('(color >= vec3<f32>(0.0)) & (color <= vec3<f32>(1e20))');
      expect(FAUNA_SHADER_WGSL).toContain('fn vsFaunaShadow');
      expect(FAUNA_SHADER_WGSL).toContain('fn fsFaunaShadow');
      expect(FAUNA_SHADER_WGSL).toContain('@location(2) uvAoMat');
      expect(FAUNA_SHADER_WGSL).not.toMatch(/\b([A-Za-z0-9_.]+)\s*==\s*\1\b/);
    } finally {
      (globalThis as { GPUShaderStage?: unknown }).GPUShaderStage = prevStage;
      (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage = prevBuf;
    }
  });

  it('partitions instances cleanly across LOD0 (<35 m), LOD1 (35–90 m), and LOD2 (>90 m) and honors setForcedLod (#5229)', () => {
    const ring = debugRing();
    const batch = buildFaunaBatchFromItems('debug-ring', [
      // 3 grazers at 15 m (LOD0), 55 m (LOD1), 130 m (LOD2)
      { s: 15, u: 0, h: 2, yawRad: 0, speedMps: 3, bodyPlan: 'grazer' },
      { s: 55, u: 0, h: 2, yawRad: 0, speedMps: 3, bodyPlan: 'grazer' },
      { s: 130, u: 0, h: 2, yawRad: 0, speedMps: 3, bodyPlan: 'grazer' },
      // 2 constructs at 20 m (LOD0) and 110 m (LOD2)
      { s: 20, u: 2, h: 2, yawRad: 0, speedMps: 2, bodyPlan: 'construct' },
      { s: 110, u: -2, h: 2, yawRad: 0, speedMps: 2, bodyPlan: 'construct' },
    ]);
    const scratch = createFaunaPackScratch(32);
    const cam = { ts0: 0, s: 0, u: 0, h: 2 };
    const packed = packFaunaBatchInto(batch, cam, 0, ring, scratch, 420, 32);
    expect(packed).toBe(5);

    const outCount = partitionFaunaInstancesByLod(
      scratch,
      cam.h,
      FAUNA_LOD_DISTANCES_M[0],
      FAUNA_LOD_DISTANCES_M[1],
      null,
    );
    expect(outCount).toBe(5);
    // Grazer (plan 0): 1 in LOD0, 1 in LOD1, 1 in LOD2; contiguous under bucketOffsets[0] = 0.
    expect(Array.from(scratch.lodLens.subarray(0, FAUNA_LOD_COUNT))).toEqual([1, 1, 1]);
    expect(scratch.bucketOffsets[0]).toBe(0);
    expect(scratch.bucketLens[0]).toBe(3);
    // Construct (plan 4): 1 in LOD0, 0 in LOD1, 1 in LOD2; contiguous under bucketOffsets[4] = 3.
    const cBase = 4 * FAUNA_LOD_COUNT;
    expect(Array.from(scratch.lodLens.subarray(cBase, cBase + FAUNA_LOD_COUNT))).toEqual([1, 0, 1]);
    expect(scratch.bucketOffsets[4]).toBe(3);
    expect(scratch.bucketLens[4]).toBe(2);

    // Forced LOD1 routes every visible instance of each plan into its LOD1 bucket.
    packFaunaBatchInto(batch, cam, 0, ring, scratch, 420, 32);
    partitionFaunaInstancesByLod(scratch, cam.h, 35, 90, 1);
    expect(Array.from(scratch.lodLens.subarray(0, FAUNA_LOD_COUNT))).toEqual([0, 3, 0]);
    expect(Array.from(scratch.lodLens.subarray(cBase, cBase + FAUNA_LOD_COUNT))).toEqual([0, 2, 0]);
  });

  it('supports setPlanOverride(planId, override) for GLB fauna overrides and destroys override buffers cleanly (#5229/#5230)', async () => {
    const mock = makeMockDevice();
    const pass = new FaunaPass();
    await pass.init(mock.device, debugRing());
    pass.setContactShadowsEnabled(false);

    const lodRange = {
      planId: 0,
      firstIndex: 0,
      indexCount: 6,
      baseVertex: 0,
      vertexCount: 4,
    };
    pass.setPlanOverride(0, {
      vertices: new Float32Array(4 * 12),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
      lodRanges: [lodRange, lodRange, lodRange],
    });
    pass.setFaunaBatch(makeBatch('debug-ring' as FaunaRenderBatch['ringKey']));
    pass.encode(
      makeCtx(mock.rpEncoder, {
        sharedColorPass: {
          encoder: mock.sharedEncoder as unknown as GPURenderPassEncoder,
          hasDepth: true,
        },
      }),
    );
    expect(mock.sharedEncoder.drawIndexed).toHaveBeenCalledWith(6, 1, 0, 0, 0);

    // Clearing the override destroys its GPU buffers and falls back to the procedural atlas.
    pass.setPlanOverride(0, null);
    expect(mock.destroyedBuffers).toContain('fauna-override-vb-0');
    expect(mock.destroyedBuffers).toContain('fauna-override-ib-0');
    pass.destroy();
  });

  it('culls off-screen horizontal frustum instances, skips LOD2 contact shadows, and routes LOD2 through fauna-far (#5270)', async () => {
    const ring = debugRing();
    const batch = buildFaunaBatchFromItems('debug-ring', [
      // On-screen LOD0 grazer (20 m ahead)
      { s: 20, u: 0, h: 2, yawRad: 0, speedMps: 3, bodyPlan: 'grazer' },
      // On-screen LOD2 grazer (140 m ahead, beyond 85 m contact shadow cutoff)
      { s: 140, u: 10, h: 2, yawRad: 0, speedMps: 3, bodyPlan: 'grazer' },
      // Far off-screen left grazer (10 m ahead, 120 m left -> strictly outside horizontal FOV)
      { s: 10, u: 120, h: 2, yawRad: 0, speedMps: 3, bodyPlan: 'grazer' },
      // Close-by side grazer (0 m ahead, 10 m left -> kept by >= 14 m close-by pad)
      { s: 0, u: 10, h: 2, yawRad: 0, speedMps: 3, bodyPlan: 'grazer' },
    ]);

    const scratch = createFaunaPackScratch(32);
    const cam = { ts0: 0, s: 0, u: 0, h: 2 };
    expect(packFaunaBatchInto(batch, cam, 0, ring, scratch, 420, 32)).toBe(4);
    const kept = partitionFaunaInstancesByLod(scratch, cam.h, 35, 90, null, {
      fwdS: 1,
      fwdU: 0,
      tanHalfFovX: 1.2,
    });
    expect(kept).toBe(3); // off-screen u=120 culled; u=10 kept by pad; s=20 & s=140 kept
    expect(Array.from(scratch.lodLens.subarray(0, FAUNA_LOD_COUNT))).toEqual([2, 0, 1]);

    // Verify FaunaPass skips LOD2 contact shadows (draws only the 2 LOD0+LOD1 instances) and routes LOD2 to fauna-far.
    const mock = makeMockDevice({ useF16: true });
    mock.raw.createRenderPipelineAsync.mockImplementation(
      async (desc?: GPURenderPipelineDescriptor) =>
        ({ label: desc?.label }) as unknown as GPURenderPipeline,
    );
    const pass = new FaunaPass();
    await pass.init(mock.device, ring);
    pass.setFaunaBatch(batch);
    pass.encode(
      makeCtx(mock.rpEncoder, {
        sharedColorPass: {
          encoder: mock.sharedEncoder as unknown as GPURenderPassEncoder,
          hasDepth: true,
        },
      }),
    );

    expect(pass.stats.lastVisibleCount).toBe(3);
    // 1 contact shadow draw (2 LOD0 grazers only, excluding LOD2 @ 140 m) + 1 LOD0 draw + 1 LOD2 far draw = 3 draws.
    expect(pass.stats.lastDrawCalls).toBe(3);
    expect(mock.sharedEncoder.draw).toHaveBeenCalledTimes(1);
    expect(mock.sharedEncoder.draw).toHaveBeenCalledWith(6, 2, 0, 0);
    const boundLabels = mock.sharedEncoder.setPipeline.mock.calls.map(
      (c) => (c[0] as { label?: string }).label,
    );
    expect(boundLabels).toEqual(['fauna-contact-shadow', 'fauna', 'fauna-far']);
    expect(FAUNA_SHADER_WGSL).toContain('override FAUNA_IS_FAR: bool = false;');
    expect(FAUNA_SHADER_F16_WGSL).toContain('alias sh_f = f16;');
    pass.destroy();
  });

  it('compiles and draws per-species modular MorphologyGenome meshes alongside @group(3) skins, deduplicates warm frames, and supports no-modular-fauna fallback + ring-switch VRAM cleanup (#5675)', async () => {
    const ring = debugRing();
    const mock = makeMockDevice({ useF16: true });
    mock.raw.createRenderPipelineAsync.mockImplementation(
      async (desc?: GPURenderPipelineDescriptor) =>
        ({ label: desc?.label }) as unknown as GPURenderPipeline,
    );
    const pass = new FaunaPass();
    await pass.init(mock.device, ring);

    const makeModularBatch = (ringKey: string): FaunaRenderBatch => ({
      ringKey: ringKey as FaunaRenderBatch['ringKey'],
      count: 3,
      ts0: new Float64Array([0, 0, 0]),
      s: new Float64Array([20, 22, 130]),
      u: new Float64Array([-2, 2, 0]),
      h: new Float32Array([2, 2, 2]),
      yawRad: new Float32Array([0, 0.2, 0]),
      speedMps: new Float32Array([3, 2, 4]),
      speciesId: new Uint16Array([0, 1, 2]),
      species: [
        {
          id: 0,
          bodyPlan: 'grazer',
          morphology: createSampleMorphologyGenome('grazer', 101, { gravityG: 0.35 }),
          bodyLengthM: 2.8,
          shoulderHeightM: 2.1,
          cruiseSpeedMps: 4,
          baseRgb: [0.32, 0.28, 0.22],
          accentRgb: [0.18, 0.48, 0.42],
        },
        {
          id: 1,
          bodyPlan: 'grazer',
          morphology: createSampleMorphologyGenome('grazer', 202, { gravityG: 1.8 }),
          bodyLengthM: 3.1,
          shoulderHeightM: 1.6,
          cruiseSpeedMps: 3,
          baseRgb: [0.24, 0.22, 0.26],
          accentRgb: [0.52, 0.26, 0.14],
        },
        {
          id: 2,
          bodyPlan: 'glider',
          bodyLengthM: 2.4,
          shoulderHeightM: 0.9,
          cruiseSpeedMps: 8,
          baseRgb: [0.22, 0.34, 0.44],
          accentRgb: [0.45, 0.52, 0.3],
        },
      ],
    });

    const batchA = makeModularBatch('ring-a');
    pass.setFaunaBatch(batchA);
    const statsA = pass.modularAtlasStats;
    expect(statsA?.activeSlots).toBe(2);
    expect(statsA?.totalCompiles).toBe(2);
    expect(statsA?.totalGpuBytes).toBeGreaterThan(0);

    const ctx = makeCtx(mock.rpEncoder, {
      sharedColorPass: {
        encoder: mock.sharedEncoder as unknown as GPURenderPassEncoder,
        hasDepth: true,
      },
    });
    pass.encode(ctx);
    expect(pass.stats.lastVisibleCount).toBe(3);
    // 2 contact shadow draws (species 0 + species 1 grazers) + 2 LOD0 modular draws + 1 LOD2 legacy glider far draw = 5 draws.
    expect(pass.stats.lastDrawCalls).toBe(5);
    const boundVbs = mock.sharedEncoder.setVertexBuffer.mock.calls.map(
      (c) => (c[1] as { label?: string }).label ?? '',
    );
    expect(boundVbs.some((l) => l.startsWith('fauna-modular-vb-s0-'))).toBe(true);
    expect(boundVbs.some((l) => l.startsWith('fauna-modular-vb-s1-'))).toBe(true);
    expect(boundVbs).toContain('fauna-vertices');
    // @group(3) Wave 39 fauna skin bindGroup remains bound across modular + fallback draws.
    const boundGroups = mock.sharedEncoder.setBindGroup.mock.calls.map((c) => c[0]);
    expect(boundGroups).toContain(3);

    // Warm second frame: 0 recompiles and 0 redundant GPU instance/param uploads!
    pass.encode(ctx);
    expect(pass.modularAtlasStats?.totalCompiles).toBe(2);
    expect(pass.stats.lastUploadedBytes).toBe(0);

    // ?flags=no-modular-fauna fallback destroys modular buffers and falls back to legacy 5-plan draws.
    pass.setModularFaunaEnabled(false);
    expect(pass.modularFaunaEnabled).toBe(false);
    expect(pass.modularAtlasStats?.activeSlots).toBe(0);
    expect(mock.destroyedBuffers.some((l) => l.startsWith('fauna-modular-vb-s0-'))).toBe(true);
    mock.sharedEncoder.setVertexBuffer.mockClear();
    pass.encode(ctx);
    const fallbackVbs = mock.sharedEncoder.setVertexBuffer.mock.calls.map(
      (c) => (c[1] as { label?: string }).label ?? '',
    );
    expect(fallbackVbs).toEqual(['fauna-vertices']);

    // Re-enabling modular fauna + ring hop destroys prior ring buffers cleanly with 0 leaks.
    pass.setModularFaunaEnabled(true);
    pass.encode(ctx);
    expect(pass.modularAtlasStats?.activeSlots).toBe(2);
    const destroyedBeforeHop = mock.destroyedBuffers.length;
    pass.setFaunaBatch(makeModularBatch('ring-b'));
    expect(mock.destroyedBuffers.length).toBeGreaterThan(destroyedBeforeHop);
    expect(pass.modularAtlasStats?.activeRingKey).toBe('ring-b');
    expect(pass.modularAtlasStats?.activeSlots).toBe(2);

    pass.destroy();
    expect(pass.modularAtlasStats).toBeNull();
  });
});
