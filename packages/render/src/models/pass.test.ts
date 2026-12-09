// Unit tests for ModelPass coalescing, deferred instance-buffer retirement, standalone
// pass cleanup, and async init cancellation/rollback (#1431).
import {
  type DecodedModel,
  emptyViewState,
  MODEL_INSTANCE_STRIDE,
  type RingSpec,
} from '@arcward/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AmbientResources } from '../ambient/resources.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { shadowCasters } from '../shadows/casters.ts';
import { ShadowResources } from '../shadows/resources.ts';
import { ModelPass } from './pass.ts';

const ring = {
  radiusM: 1e6,
  widthM: 50_000,
  circumferenceM: 64 * 100_000,
  rimWallHeightM: 1000,
  gravityG: 1,
  star: { colorRGB: [1, 0.96, 0.9], angularRadiusRad: 0.005 },
} as unknown as RingSpec;

function stubWebGpuGlobals(): void {
  vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
  vi.stubGlobal('GPUBufferUsage', {
    VERTEX: 32,
    INDEX: 16,
    UNIFORM: 64,
    STORAGE: 128,
    COPY_DST: 8,
  });
  vi.stubGlobal('GPUTextureUsage', {
    TEXTURE_BINDING: 4,
    COPY_DST: 2,
    RENDER_ATTACHMENT: 16,
  });
}

function makeTinyModel(): DecodedModel {
  return {
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    normalsOct: new Int16Array([0, 0, 0, 0, 0, 0]),
    uvs: new Uint16Array([0, 0, 65535, 0, 0, 65535]),
    masks: new Uint8Array([0, 255, 0, 0, 0, 255, 0, 0, 0, 255, 0, 0]),
    indices: new Uint16Array([0, 1, 2]),
    lods: [
      { firstIndex: 0, indexCount: 3 },
      { firstIndex: 0, indexCount: 3 },
      { firstIndex: 0, indexCount: 3 },
    ],
    boundsM: { min: [0, 0, 0], max: [1, 1, 0], radius: 1 },
  };
}

function makeInstances(count: number): Float32Array {
  const out = new Float32Array(count * MODEL_INSTANCE_STRIDE);
  for (let i = 0; i < count; i++) {
    // Placed close in front of camera (+x = +s when yaw=0, pitch=0) for solid LOD 0 with scale=1, fade=1.
    out.set([3 + i * 0.001, 0, 0, 0, 1, 0, 0.5, 1], i * MODEL_INSTANCE_STRIDE);
  }
  return out;
}

interface MockBufferRecord {
  label: string;
  size: number;
  destroyed: boolean;
  handle: GPUBuffer;
}

function makeMockDevice(opts?: {
  deferPipelines?: boolean;
  failPipelineOnCall?: number;
  failInstanceBufferOnCall?: number;
}) {
  const buffers: MockBufferRecord[] = [];
  const resolveGates: Array<() => void> = [];
  let pipelineCalls = 0;
  let instanceBufCalls = 0;

  const device = {
    createBindGroupLayout: vi.fn((desc?: { label?: string }) => ({ label: desc?.label })),
    createPipelineLayout: vi.fn((desc?: { label?: string }) => ({ label: desc?.label })),
    createShaderModule: vi.fn((desc?: { label?: string }) => ({ label: desc?.label })),
    createSampler: vi.fn((desc?: { label?: string }) => ({ label: desc?.label })),
    createTexture: vi.fn((desc?: { label?: string }) => {
      const tex = {
        label: desc?.label ?? '',
        destroyed: false,
        createView: vi.fn(() => ({ label: `${desc?.label ?? 'tex'}.view` }) as GPUTextureView),
        destroy: vi.fn(() => {
          tex.destroyed = true;
        }),
      };
      return tex as unknown as GPUTexture;
    }),
    createRenderPipelineAsync: vi.fn(async (desc?: { label?: string }) => {
      pipelineCalls++;
      if (opts?.failPipelineOnCall && pipelineCalls === opts.failPipelineOnCall) {
        throw new Error(`pipeline failure #${pipelineCalls}`);
      }
      if (opts?.deferPipelines) {
        await new Promise<void>((resolve) => {
          resolveGates.push(resolve);
        });
      }
      return { label: desc?.label ?? 'pipeline' } as unknown as GPURenderPipeline;
    }),
    createBindGroup: vi.fn((desc?: { label?: string }) => ({ label: desc?.label })),
    createBuffer: vi.fn((desc: { label?: string; size: number }) => {
      if (desc.label === 'models.instances') {
        instanceBufCalls++;
        if (opts?.failInstanceBufferOnCall && instanceBufCalls === opts.failInstanceBufferOnCall) {
          throw new Error('instance buffer oom');
        }
      }
      const rec: MockBufferRecord = {
        label: desc.label ?? '',
        size: desc.size,
        destroyed: false,
        handle: null as unknown as GPUBuffer,
      };
      rec.handle = {
        size: desc.size,
        destroy: vi.fn(() => {
          rec.destroyed = true;
        }),
      } as unknown as GPUBuffer;
      buffers.push(rec);
      return rec.handle;
    }),
    queue: {
      writeBuffer: vi.fn(),
      writeTexture: vi.fn(),
    },
  } as unknown as GPUDevice;

  return { device, buffers, resolveGates };
}

function makePassEncoder(opts?: { throwOnDraw?: boolean }) {
  return {
    setViewport: vi.fn(),
    setScissorRect: vi.fn(),
    setPipeline: vi.fn(),
    setBindGroup: vi.fn(),
    setVertexBuffer: vi.fn(),
    setIndexBuffer: vi.fn(),
    drawIndexed: vi.fn(() => {
      if (opts?.throwOnDraw) throw new Error('draw failure');
    }),
    end: vi.fn(),
  } as unknown as GPURenderPassEncoder;
}

function makeFrameContext(opts: {
  encoder: GPUCommandEncoder;
  frameUniforms: GPUBuffer;
  frameSeq?: number;
  prepassRan?: boolean;
  sharedColorPass?: HifiFrameContext['sharedColorPass'];
  width?: number;
  height?: number;
  internalWidth?: number;
  internalHeight?: number;
}): HifiFrameContext {
  const view = emptyViewState();
  view.yaw = 0;
  view.pitch = 0;
  view.fovRad = 1.2;
  return {
    encoder: opts.encoder,
    frameUniforms: opts.frameUniforms,
    colorView: { label: 'color' } as unknown as GPUTextureView,
    depthView: { label: 'depth' } as unknown as GPUTextureView,
    width: opts.width ?? 1920,
    height: opts.height ?? 1080,
    quality: 'high',
    timeS: 0,
    ring,
    origin: { absS: 0, u: 0, h: 0 },
    view,
    frameSeq: opts.frameSeq,
    prepassRan: opts.prepassRan,
    sharedColorPass: opts.sharedColorPass,
    targets:
      opts.internalWidth !== undefined && opts.internalHeight !== undefined
        ? ({
            internalWidth: opts.internalWidth,
            internalHeight: opts.internalHeight,
          } as unknown as HifiFrameContext['targets'])
        : undefined,
  } as unknown as HifiFrameContext;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('ModelPass sharedColorPass coalescing, deferred retirement, and lifecycle (#1431)', () => {
  it('coalesces into sharedColorPass with hasDepth under TAA dynres internal dimensions without opening a new pass', async () => {
    stubWebGpuGlobals();
    const { device } = makeMockDevice();
    const model = makeTinyModel();
    const pass = new ModelPass({ getModel: () => model });
    await pass.init(device, ring);
    pass.setInstances(makeInstances(4), 4);

    const sharedEncoder = makePassEncoder();
    const ownPass = makePassEncoder();
    const encoder = {
      beginRenderPass: vi.fn(() => ownPass),
    } as unknown as GPUCommandEncoder;
    const frameUniforms = {} as GPUBuffer;

    const ctx = makeFrameContext({
      encoder,
      frameUniforms,
      frameSeq: 1,
      prepassRan: true,
      sharedColorPass: { encoder: sharedEncoder, hasDepth: true },
      width: 1920,
      height: 1080,
      internalWidth: 960,
      internalHeight: 540,
    });

    pass.encode(ctx);

    expect(encoder.beginRenderPass).not.toHaveBeenCalled();
    expect(sharedEncoder.end).not.toHaveBeenCalled();
    expect(sharedEncoder.setViewport).toHaveBeenCalledWith(0, 0, 960, 540, 0, 1);
    expect(sharedEncoder.setScissorRect).toHaveBeenCalledWith(0, 0, 960, 540);
    expect(sharedEncoder.setPipeline).toHaveBeenCalledWith(
      expect.objectContaining({ label: 'models.lit.equal' }),
    );
    expect(sharedEncoder.setBindGroup).toHaveBeenCalledTimes(3);
    expect(sharedEncoder.drawIndexed).toHaveBeenCalledTimes(1);
    expect(pass.stats.drawsLit).toBe(1);

    // Without prepassRan (or with hasDepth=false), ModelPass opens a standalone pass safely.
    const ctxNoPrepass = makeFrameContext({
      encoder: { beginRenderPass: vi.fn(() => ownPass) } as unknown as GPUCommandEncoder,
      frameUniforms,
      frameSeq: 2,
      prepassRan: false,
      sharedColorPass: { encoder: sharedEncoder, hasDepth: true },
    });
    pass.encode(ctxNoPrepass);
    expect(ctxNoPrepass.encoder.beginRenderPass).toHaveBeenCalledTimes(1);
    expect(ownPass.end).toHaveBeenCalledTimes(1);

    const ctxDepthlessShared = makeFrameContext({
      encoder: { beginRenderPass: vi.fn(() => ownPass) } as unknown as GPUCommandEncoder,
      frameUniforms,
      frameSeq: 3,
      prepassRan: true,
      sharedColorPass: { encoder: sharedEncoder, hasDepth: false },
    });
    pass.encode(ctxDepthlessShared);
    expect(ctxDepthlessShared.encoder.beginRenderPass).toHaveBeenCalledTimes(1);
    expect(ownPass.end).toHaveBeenCalledTimes(2);

    pass.destroy();
  });

  it('closes standalone render pass and clears cached attachment views even if draw throws', async () => {
    stubWebGpuGlobals();
    const { device } = makeMockDevice();
    const model = makeTinyModel();
    const pass = new ModelPass({ getModel: () => model });
    await pass.init(device, ring);
    pass.setInstances(makeInstances(2), 2);

    let capturedDesc: GPURenderPassDescriptor | undefined;
    const throwingPass = makePassEncoder({ throwOnDraw: true });
    const encoder = {
      beginRenderPass: vi.fn((desc: GPURenderPassDescriptor) => {
        capturedDesc = desc;
        return throwingPass;
      }),
    } as unknown as GPUCommandEncoder;

    const ctx = makeFrameContext({
      encoder,
      frameUniforms: {} as GPUBuffer,
      frameSeq: 1,
      prepassRan: true,
    });

    expect(() => pass.encode(ctx)).toThrow('draw failure');
    expect(throwingPass.end).toHaveBeenCalledTimes(1);
    const colorAtt = Array.from(capturedDesc?.colorAttachments ?? [])[0];
    expect(colorAtt?.view).toBeUndefined();
    expect(capturedDesc?.depthStencilAttachment?.view).toBeUndefined();

    pass.destroy();
  });

  it('defers instance-buffer retirement across 2 frames (including reused GPU-timer proxy) and survives OOM', async () => {
    stubWebGpuGlobals();
    const { device, buffers } = makeMockDevice({ failInstanceBufferOnCall: 3 });
    const model = makeTinyModel();
    const pass = new ModelPass({ getModel: () => model });
    await pass.init(device, ring);

    const frameUniforms = {} as GPUBuffer;
    const proxyEncoder = {
      beginRenderPass: vi.fn(() => makePassEncoder()),
    } as unknown as GPUCommandEncoder;
    const prepassEncoder = makePassEncoder();

    // Frame 1: prepass allocates initial 256-entry instance buffer.
    pass.setInstances(makeInstances(2), 2);
    const f1 = makeFrameContext({
      encoder: proxyEncoder,
      frameUniforms,
      frameSeq: 1,
      prepassRan: true,
    });
    pass.prepass(f1, prepassEncoder);

    const instBufs = () => buffers.filter((b) => b.label === 'models.instances');
    expect(instBufs()).toHaveLength(1);
    const firstBuf = instBufs()[0] as MockBufferRecord;
    expect(firstBuf.destroyed).toBe(false);

    // Mid-frame growth on the SAME frame (same encoder + same frameSeq): old buffer stays alive!
    pass.setInstances(makeInstances(300), 300);
    pass.encode(f1);
    expect(instBufs()).toHaveLength(2);
    const secondBuf = instBufs()[1] as MockBufferRecord;
    expect(firstBuf.destroyed).toBe(false);
    expect(secondBuf.destroyed).toBe(false);

    // Frame 2 (same reused GPU-timer proxyEncoder, frameSeq advances to 2): moves to prev slot, still alive.
    const f2 = makeFrameContext({
      encoder: proxyEncoder,
      frameUniforms,
      frameSeq: 2,
      prepassRan: true,
    });
    pass.encode(f2);
    expect(firstBuf.destroyed).toBe(false);

    // Frame 3 (frameSeq advances to 3): now 2 frames past retirement -> destroyed.
    const f3 = makeFrameContext({
      encoder: proxyEncoder,
      frameUniforms,
      frameSeq: 3,
      prepassRan: true,
    });
    pass.encode(f3);
    expect(firstBuf.destroyed).toBe(true);
    expect(secondBuf.destroyed).toBe(false);

    // OOM on 3rd instance-buffer allocation (growing beyond 512 entries): keeps secondBuf intact.
    pass.setInstances(makeInstances(600), 600);
    const f4 = makeFrameContext({
      encoder: proxyEncoder,
      frameUniforms,
      frameSeq: 4,
      prepassRan: true,
    });
    expect(() => pass.encode(f4)).toThrow('instance buffer oom');
    expect(secondBuf.destroyed).toBe(false);

    // Back within existing capacity: still draws cleanly using secondBuf.
    pass.setInstances(makeInstances(10), 10);
    const f5 = makeFrameContext({
      encoder: proxyEncoder,
      frameUniforms,
      frameSeq: 5,
      prepassRan: true,
    });
    pass.encode(f5);
    expect(pass.stats.drawsLit).toBe(1);

    // destroy() drains all live + retired buffers cleanly.
    pass.destroy();
    expect(buffers.every((b) => b.destroyed || b.label !== 'models.instances')).toBe(true);
  });

  it('cancels stale concurrent init() and releases shared ShadowResources/AmbientResources on destroy or pipeline failure', async () => {
    stubWebGpuGlobals();

    // 1. Mid-init destroy() cancels stale init without registering a shadow caster or leaking refs.
    const deferred = makeMockDevice({ deferPipelines: true });
    const shadows1 = ShadowResources.for(deferred.device);
    const ambient1 = AmbientResources.for(deferred.device);
    const pass1 = new ModelPass();
    const p1 = pass1.init(deferred.device, ring);
    expect(deferred.resolveGates.length).toBeGreaterThan(0);
    pass1.destroy();
    for (const r of deferred.resolveGates) r();
    await p1;
    expect(shadowCasters(deferred.device)).toHaveLength(0);
    expect(shadows1.destroyed).toBe(true);
    expect(ambient1.destroyed).toBe(true);

    // 2. Overlapping same-device init() keeps exactly one active shadow caster and releases the stale call.
    const overlap = makeMockDevice({ deferPipelines: true });
    const shadows2 = ShadowResources.for(overlap.device);
    const ambient2 = AmbientResources.for(overlap.device);
    const pass2 = new ModelPass();
    const firstInit = pass2.init(overlap.device, ring);
    const firstBatch = overlap.resolveGates.splice(0);
    const secondInit = pass2.init(overlap.device, ring);
    const secondBatch = overlap.resolveGates.splice(0);
    for (const r of secondBatch) r();
    await secondInit;
    for (const r of firstBatch) r();
    await firstInit;
    expect(shadowCasters(overlap.device)).toHaveLength(1);
    expect(shadows2.destroyed).toBe(false);
    expect(ambient2.destroyed).toBe(false);
    pass2.destroy();
    expect(shadowCasters(overlap.device)).toHaveLength(0);
    expect(shadows2.destroyed).toBe(true);
    expect(ambient2.destroyed).toBe(true);

    // 3. Pipeline compilation failure rolls back both ShadowResources and AmbientResources cleanly.
    const failing = makeMockDevice({ failPipelineOnCall: 3 });
    const shadows3 = ShadowResources.for(failing.device);
    const ambient3 = AmbientResources.for(failing.device);
    const pass3 = new ModelPass();
    await expect(pass3.init(failing.device, ring)).rejects.toThrow('pipeline failure #3');
    expect(shadowCasters(failing.device)).toHaveLength(0);
    expect(shadows3.destroyed).toBe(true);
    expect(ambient3.destroyed).toBe(true);
  });
});
