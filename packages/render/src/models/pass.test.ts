// Pure-Node lifecycle, TBDR sharedColorPass coalescing, TAA dynamic-resolution viewport/scissor,
// 2-frame deferred instanceBuffer retirement, and initGen/OOM rollback tests for ModelPass (#1432).
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import {
  type DecodedModel,
  emptyViewState,
  MODEL_INSTANCE_FIELD as F,
  FRAME_UNIFORMS_BYTES,
  MODEL_INSTANCE_STRIDE,
  type ModelManifest,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { CascadeShadowPart } from '../shadows/cascade-part.ts';
import {
  CASTER_REACH_M,
  computeCascades,
  createCascadeFrame,
  createCascadeInput,
  SHADOW_DISTANCE_M,
} from '../shadows/cascades.ts';
import { SHADOW_UNIFORM_FLOATS } from '../shadows/layout.ts';
import { ShadowResources } from '../shadows/resources.ts';
import { buildOneillCylinderRingSpec } from '../sky/oneill.ts';
import { skyPresetById } from '../sky/presets.ts';
import { MODEL_MATERIAL_UNIFORM_BYTES } from './material/index.ts';
import { MODEL_MATERIAL_GROUP, MODEL_SHADER_WGSL } from './model.wgsl.ts';
import {
  computeModelShadowCascadeMask,
  createModelPass,
  isModelPlacementInOneillWindow,
  MODEL_ONEILL_SEAM_MARGIN,
  ModelPass,
  modelOneillBandPairCount,
} from './pass.ts';
import {
  createModelMeshState,
  destroyModelMeshResources,
  hasDrawableShadowMesh,
  rebuildModelStore,
  resolveModelRadius,
  storeBuffersFor,
} from './pass-mesh.ts';
import {
  CRAFT_ATTITUDE_PR_IDX,
  CRAFT_ATTITUDE_SLOT_IDX,
  CRAFT_ATTITUDE_YO_IDX,
  pack2x16SnormAnglePair,
} from './pass-shared.ts';

const RING: RingSpec = skyPresetById('tuned').spec;

function makeUnitTriangleModel(): DecodedModel {
  return {
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    normalsOct: new Int16Array([0, 0, 0, 0, 0, 0]),
    uvs: new Uint16Array([0, 0, 0, 0, 0, 0]),
    masks: new Uint8Array(12),
    indices: new Uint16Array([0, 1, 2]),
    lods: [
      { firstIndex: 0, indexCount: 3 },
      { firstIndex: 0, indexCount: 3 },
      { firstIndex: 0, indexCount: 3 },
    ],
    boundsM: { min: [0, 0, 0], max: [1, 1, 0], radius: 1 },
  };
}

function packInstances(count: number): Float32Array {
  const arr = new Float32Array(count * MODEL_INSTANCE_STRIDE);
  for (let i = 0; i < count; i++) {
    const o = i * MODEL_INSTANCE_STRIDE;
    arr[o + F.x] = 20;
    arr[o + F.y] = 0;
    arr[o + F.z] = 0;
    arr[o + F.yaw] = 0;
    arr[o + F.scale] = 1;
    arr[o + F.modelIndex] = 0;
    arr[o + F.tintSeed] = 0.5;
    arr[o + F.fade] = 1;
  }
  return arr;
}

interface TrackedBuf {
  label: string;
  size: number;
  destroyed: boolean;
}

function makeMockGpu(opts?: { deferAsyncPipelines?: boolean; failPipeline?: boolean }) {
  const buffers: TrackedBuf[] = [];
  const writes: Array<{ label: string; bytes: Uint8Array }> = [];
  const sharedCalls: string[] = [];
  const boundGroups: number[] = [];
  const standaloneDescs: GPURenderPassDescriptor[] = [];
  const pendingPipelines: Array<() => void> = [];
  let standaloneEnds = 0;
  let throwOnDraw = false;

  const makeBuf = (desc: GPUBufferDescriptor): GPUBuffer => {
    const rec: TrackedBuf = { label: desc.label ?? '', size: desc.size, destroyed: false };
    buffers.push(rec);
    return {
      label: rec.label,
      size: rec.size,
      destroy: () => {
        rec.destroyed = true;
      },
    } as unknown as GPUBuffer;
  };

  const device = {
    limits: { minUniformBufferOffsetAlignment: 256, maxTextureDimension2D: 8192 },
    createBuffer: (desc: GPUBufferDescriptor) => makeBuf(desc),
    createTexture: (desc: GPUTextureDescriptor) => {
      const sz = desc.size;
      const width = Array.isArray(sz)
        ? (sz[0] ?? 1)
        : typeof sz === 'object' && sz !== null && 'width' in sz
          ? sz.width
          : 1;
      const height = Array.isArray(sz)
        ? (sz[1] ?? 1)
        : typeof sz === 'object' && sz !== null && 'height' in sz
          ? (sz.height ?? 1)
          : 1;
      return {
        label: desc.label ?? '',
        width,
        height,
        createView: () => ({ label: `${desc.label ?? ''}.view` }) as unknown as GPUTextureView,
        destroy: () => {},
      } as unknown as GPUTexture;
    },
    createSampler: () => ({}) as unknown as GPUSampler,
    createShaderModule: () => ({}) as unknown as GPUShaderModule,
    createBindGroupLayout: () => ({}) as unknown as GPUBindGroupLayout,
    createPipelineLayout: () => ({}) as unknown as GPUPipelineLayout,
    createBindGroup: () => ({}) as unknown as GPUBindGroup,
    createRenderPipelineAsync: () => {
      if (opts?.failPipeline) return Promise.reject(new Error('mock pipeline failure'));
      if (!opts?.deferAsyncPipelines) return Promise.resolve({} as GPURenderPipeline);
      return new Promise<GPURenderPipeline>((resolve) => {
        pendingPipelines.push(() => resolve({} as GPURenderPipeline));
      });
    },
    queue: {
      writeBuffer: (
        buf: GPUBuffer,
        _offset: number,
        data: ArrayBufferLike | ArrayBufferView,
        dataOffset = 0,
        size?: number,
      ) => {
        const bytes = ArrayBuffer.isView(data)
          ? new Uint8Array(data.buffer, data.byteOffset + dataOffset, size ?? data.byteLength)
          : new Uint8Array(data, dataOffset, size);
        writes.push({ label: buf.label ?? '', bytes: new Uint8Array(bytes) });
      },
      writeTexture: () => {},
      submit: () => {},
    },
  } as unknown as GPUDevice;

  const sharedEncoder = {
    setViewport(x: number, y: number, w: number, h: number) {
      sharedCalls.push(`vp:${x},${y},${w},${h}`);
    },
    setScissorRect(x: number, y: number, w: number, h: number) {
      sharedCalls.push(`sc:${x},${y},${w},${h}`);
    },
    setPipeline() {},
    setBindGroup(index: number) {
      boundGroups.push(index);
    },
    setVertexBuffer() {},
    setIndexBuffer() {},
    drawIndexed() {
      sharedCalls.push('draw');
    },
    end() {
      sharedCalls.push('end');
    },
  } as unknown as GPURenderPassEncoder;

  const makeEncoder = (): GPUCommandEncoder =>
    ({
      beginRenderPass: (desc: GPURenderPassDescriptor) => {
        standaloneDescs.push(desc);
        return {
          setPipeline() {},
          setBindGroup(index: number) {
            boundGroups.push(index);
          },
          setVertexBuffer() {},
          setIndexBuffer() {},
          drawIndexed() {
            if (throwOnDraw) throw new Error('simulated model draw throw');
          },
          end() {
            standaloneEnds++;
          },
        } as unknown as GPURenderPassEncoder;
      },
    }) as unknown as GPUCommandEncoder;

  const frameUniforms = makeBuf({
    label: 'frameUniforms',
    size: FRAME_UNIFORMS_BYTES,
    usage: 0,
  });
  const colorView = { label: 'scene.color' } as unknown as GPUTextureView;
  const depthView = { label: 'scene.depth' } as unknown as GPUTextureView;

  const makeCtx = (o: {
    frameSeq: number;
    prepassRan?: boolean;
    sharedHasDepth?: boolean;
    width?: number;
    height?: number;
    internalWidth?: number;
    internalHeight?: number;
  }): HifiFrameContext => {
    const w = o.width ?? 1440;
    const h = o.height ?? 900;
    return {
      device,
      encoder: makeEncoder(),
      colorView,
      depthView,
      frameUniforms,
      ring: RING,
      view: { ...emptyViewState(), yaw: 0, pitch: 0, fovRad: 1.0, h: 10 },
      origin: { absS: 0, u: 0, h: 10 },
      width: w,
      height: h,
      timeS: o.frameSeq,
      quality: 'high',
      frameSeq: o.frameSeq,
      prepassRan: o.prepassRan ?? false,
      targets:
        o.internalWidth !== undefined && o.internalHeight !== undefined
          ? ({
              internalWidth: o.internalWidth,
              internalHeight: o.internalHeight,
              outputWidth: w,
              outputHeight: h,
              views: {},
              textures: {},
              requestDepthCopy: () => {},
            } as unknown as HifiFrameContext['targets'])
          : undefined,
      sharedColorPass:
        o.sharedHasDepth !== undefined
          ? { encoder: sharedEncoder, hasDepth: o.sharedHasDepth }
          : undefined,
    };
  };

  return {
    device,
    buffers,
    writes,
    boundGroups,
    sharedCalls,
    standaloneDescs,
    makeCtx,
    flushPipelines() {
      if (opts) opts.deferAsyncPipelines = false;
      while (pendingPipelines.length > 0) pendingPipelines.shift()?.();
    },
    setThrowOnDraw(v: boolean) {
      throwOnDraw = v;
    },
    getStandaloneEnds() {
      return standaloneEnds;
    },
  };
}

describe('ModelPass coalescing, TAA dynres viewport, deferred retirement & lifecycle (#1432)', () => {
  beforeEach(() => {
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', {
      UNIFORM: 64,
      STORAGE: 128,
      COPY_DST: 8,
      COPY_SRC: 4,
      INDEX: 16,
      VERTEX: 32,
    });
    vi.stubGlobal('GPUTextureUsage', {
      COPY_SRC: 1,
      COPY_DST: 2,
      TEXTURE_BINDING: 4,
      STORAGE_BINDING: 8,
      RENDER_ATTACHMENT: 16,
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('rebases world uploads across the seam every frame without moving the chase hull', async () => {
    const gpu = makeMockGpu();
    const model = makeUnitTriangleModel();
    const pass = new ModelPass({ getModel: () => model });
    await pass.init(gpu.device, RING);
    const packed = packInstances(2);
    pass.setInstances(packed, 2, {
      ts0: RING.circumferenceM / TILE_BASE_M - 1,
      s: TILE_BASE_M - 0.25,
      u: 1,
      h: 9,
      worldCount: 1,
    });
    packed.fill(0);
    for (const frameSeq of [1, 2]) {
      const ctx = gpu.makeCtx({ frameSeq });
      ctx.view.s = frameSeq / 4;
      pass.encode(ctx);
      const upload = gpu.writes.filter((w) => w.label === 'models.instances').at(-1);
      if (!upload) throw new Error('Missing world upload');
      const data = new Float32Array(upload.bytes.buffer);
      expect([...data.slice(0, 3)]).toEqual([19.75 - frameSeq / 4, 1, -1]);
      expect([...data.slice(8, 11)]).toEqual([20, 0, 0]);
    }
    pass.setInstances(packInstances(1), 1);
    pass.encode(gpu.makeCtx({ frameSeq: 3 }));
    const last = gpu.writes.filter((w) => w.label === 'models.instances').at(-1);
    if (!last) throw new Error('Missing camera-relative upload');
    expect(new Float32Array(last.bytes.buffer)[0]).toBe(20);
    pass.destroy();
  });

  it('coalesces into depth-attached sharedColorPass with internal TAA dynres viewport/scissor and clears standalone attachment views in try/finally', async () => {
    const gpu = makeMockGpu();
    const model = makeUnitTriangleModel();
    const pass = new ModelPass({ getModel: () => model });
    await pass.init(gpu.device, RING);
    pass.setInstances(packInstances(4), 4);

    // 1. prepassRan + sharedColorPass.hasDepth coalesces with 0 beginRenderPass calls and internal targets size.
    const dynCtx = gpu.makeCtx({
      frameSeq: 1,
      prepassRan: true,
      sharedHasDepth: true,
      width: 1440,
      height: 900,
      internalWidth: 720,
      internalHeight: 450,
    });
    pass.preparePrepass(dynCtx);
    pass.encode(dynCtx);
    expect(gpu.standaloneDescs).toHaveLength(0);
    expect(gpu.sharedCalls[0]).toBe('vp:0,0,720,450');
    expect(gpu.sharedCalls[1]).toBe('sc:0,0,720,450');
    expect(gpu.sharedCalls).toContain('draw');
    expect(gpu.sharedCalls).not.toContain('end');

    // 2. Standalone pass closes cleanly and clears attachment views even when drawing throws.
    gpu.setThrowOnDraw(true);
    expect(() =>
      pass.encode(
        gpu.makeCtx({
          frameSeq: 2,
          prepassRan: false,
          sharedHasDepth: false,
        }),
      ),
    ).toThrow('simulated model draw throw');
    expect(gpu.getStandaloneEnds()).toBe(1);
    const desc = gpu.standaloneDescs[0];
    const colorAtt = Array.isArray(desc?.colorAttachments) ? desc.colorAttachments[0] : undefined;
    expect(colorAtt?.view).toBeUndefined();
    expect(desc?.depthStencilAttachment?.view).toBeUndefined();

    pass.destroy();
  });

  it('defers old instanceBuffer destruction by 2 frames on capacity growth and drains on destroy', async () => {
    const gpu = makeMockGpu();
    const model = makeUnitTriangleModel();
    const pass = new ModelPass({ getModel: () => model });
    await pass.init(gpu.device, RING);

    // Frame 1: initial 256-entry instanceBuffer.
    pass.setInstances(packInstances(10), 10);
    pass.encode(gpu.makeCtx({ frameSeq: 1, prepassRan: true, sharedHasDepth: true }));
    const instBufs1 = gpu.buffers.filter((b) => b.label === 'models.instances');
    expect(instBufs1).toHaveLength(1);
    const firstBuf = instBufs1[0];
    expect(firstBuf?.destroyed).toBe(false);

    // Frame 2: grow beyond 256 entries -> old buffer must NOT be destroyed immediately.
    pass.setInstances(packInstances(300), 300);
    pass.encode(gpu.makeCtx({ frameSeq: 2, prepassRan: true, sharedHasDepth: true }));
    expect(gpu.buffers.filter((b) => b.label === 'models.instances')).toHaveLength(2);
    expect(firstBuf?.destroyed).toBe(false);

    // Frame 3: 1 frame later -> still alive in Prev queue.
    pass.encode(gpu.makeCtx({ frameSeq: 3, prepassRan: true, sharedHasDepth: true }));
    expect(firstBuf?.destroyed).toBe(false);

    // Frame 4: 2 frames later -> retired instanceBuffer is destroyed cleanly.
    pass.encode(gpu.makeCtx({ frameSeq: 4, prepassRan: true, sharedHasDepth: true }));
    expect(firstBuf?.destroyed).toBe(true);

    // Grow again and verify destroy() drains queued retired buffer immediately.
    const secondBuf = gpu.buffers.filter((b) => b.label === 'models.instances')[1];
    pass.setInstances(packInstances(600), 600);
    pass.encode(gpu.makeCtx({ frameSeq: 5, prepassRan: true, sharedHasDepth: true }));
    expect(secondBuf?.destroyed).toBe(false);
    pass.destroy();
    expect(secondBuf?.destroyed).toBe(true);
  });

  it('fences overlapping same-device init() calls via #initGen and cleans up on pipeline rejection', async () => {
    const gpu = makeMockGpu({ deferAsyncPipelines: true });
    const pass = new ModelPass({ getModel: () => makeUnitTriangleModel() });

    const p1 = pass.init(gpu.device, RING);
    const p2 = pass.init(gpu.device, RING);
    gpu.flushPipelines();
    await Promise.all([p1, p2]);
    pass.destroy();

    const failGpu = makeMockGpu({ failPipeline: true });
    await expect(pass.init(failGpu.device, RING)).rejects.toThrow('mock pipeline failure');
    expect(failGpu.buffers.filter((b) => b.label === 'models.material')).toHaveLength(0);
    pass.destroy();
  });

  it('wires colour-free weathering material at @group(3), updates on init/setRing/setMaterial only, and guards WGSL normalizations (#1434)', async () => {
    expect(MODEL_SHADER_WGSL).toContain('var<uniform> modelMaterial: ModelMaterial');
    expect(MODEL_SHADER_WGSL).toContain('inverseSqrt(max(rotLen2, 1e-8))');
    expect(MODEL_SHADER_WGSL).toContain('inverseSqrt(max(nLen2, 1e-8))');
    expect(MODEL_SHADER_WGSL).toContain('inverseSqrt(max(sunLen2, 1e-8))');
    expect(MODEL_SHADER_WGSL).toContain('if (hvLen2 > 1e-8)');
    expect(MODEL_SHADER_WGSL).toContain('frame.viewport.zw');

    const gpu = makeMockGpu();
    const pass = new ModelPass({ getModel: () => makeUnitTriangleModel() });
    await pass.init(gpu.device, RING);

    const matBuf = gpu.buffers.find((b) => b.label === 'models.material');
    expect(matBuf).toBeDefined();
    expect(matBuf?.size).toBe(MODEL_MATERIAL_UNIFORM_BYTES);
    const matWrites = () => gpu.writes.filter((w) => w.label === 'models.material');
    expect(matWrites()).toHaveLength(1);

    pass.setInstances(packInstances(2), 2);
    pass.encode(gpu.makeCtx({ frameSeq: 1, prepassRan: true, sharedHasDepth: true }));
    expect(gpu.boundGroups).toContain(MODEL_MATERIAL_GROUP);
    // Steady-state frames do not re-upload material uniforms.
    expect(matWrites()).toHaveLength(1);

    pass.setRing({ ...RING, condition: 'wrecked', seed: RING.seed + 1n });
    await pass.waitForPendingPipelines();
    expect(matWrites()).toHaveLength(2);
    expect(matWrites()[1]?.bytes).not.toEqual(matWrites()[0]?.bytes);

    pass.setMaterial({ province: 'highland' });
    await pass.waitForPendingPipelines();
    expect(matWrites()).toHaveLength(3);

    pass.destroy();
    expect(matBuf?.destroyed).toBe(true);
  });

  it('merges solid and fading buckets into one draw per (model, lod) when prepass depth equal applies (#736)', async () => {
    const gpu = makeMockGpu();
    const pass = new ModelPass({ getModel: () => makeUnitTriangleModel() });
    await pass.init(gpu.device, RING);

    const mixed = packInstances(2);
    mixed[MODEL_INSTANCE_STRIDE + F.fade] = 0.5;
    pass.setInstances(mixed, 2);

    pass.encode(gpu.makeCtx({ frameSeq: 1, prepassRan: true, sharedHasDepth: true }));
    expect(pass.stats.drawsLit).toBe(1);

    pass.encode(gpu.makeCtx({ frameSeq: 2, prepassRan: false }));
    expect(pass.stats.drawsLit).toBe(2);

    pass.destroy();
  });

  it.each(['reject', 'throw'])(
    'recovers a visible GLB after a fetch %s without rebuilding',
    async (failure) => {
      const dir = resolve(import.meta.dirname, '../../../../assets/models');
      const manifest = JSON.parse(
        readFileSync(resolve(dir, 'manifest.json'), 'utf8'),
      ) as ModelManifest;
      const gpu = makeMockGpu();
      const pass = new ModelPass({ lodBandOctaves: 0 });
      await pass.init(gpu.device, RING);
      let attempts = 0;
      pass.setManifest(manifest, {
        fetchBytes(file) {
          if (++attempts === 1) {
            if (failure === 'throw') throw new Error('offline');
            return Promise.reject(new Error('offline'));
          }
          return Promise.resolve(Uint8Array.from(readFileSync(resolve(dir, file))).buffer);
        },
      });
      pass.setInstances(packInstances(1), 1);
      const clock = vi.spyOn(performance, 'now').mockReturnValue(10);
      try {
        pass.encode(gpu.makeCtx({ frameSeq: 1 }));
        await setImmediate();
        clock.mockReturnValue(1009);
        pass.encode(gpu.makeCtx({ frameSeq: 2 }));
        expect(attempts).toBe(1);
        expect(pass.stats.drawsLit).toBe(0);
        clock.mockReturnValue(1010);
        pass.encode(gpu.makeCtx({ frameSeq: 3 }));
        await setImmediate();
        pass.encode(gpu.makeCtx({ frameSeq: 4 }));
        expect(attempts).toBe(2);
        expect(pass.stats.drawsLit).toBe(1);
      } finally {
        clock.mockRestore();
        pass.destroy();
      }
    },
  );

  it('shares bounded retries across lookups and ignores late failures from replaced stores', async () => {
    const state = createModelMeshState(null);
    state.device = makeMockGpu().device;
    const path = resolve(import.meta.dirname, '../../../../assets/models/manifest.json');
    state.manifest = JSON.parse(readFileSync(path, 'utf8')) as ModelManifest;
    let rejectStale!: (err: Error) => void;
    const stale = new Promise<ArrayBuffer>((_, reject) => {
      rejectStale = reject;
    });
    state.manifestOpts = { fetchBytes: () => stale };
    rebuildModelStore(state);
    resolveModelRadius(state, 0);
    const fetchBytes = vi.fn(async () => {
      throw new Error('offline');
    });
    state.manifestOpts = { fetchBytes };
    rebuildModelStore(state);
    const clock = vi.spyOn(performance, 'now').mockReturnValue(0);
    try {
      storeBuffersFor(state, 0, 1);
      await setImmediate();
      clock.mockReturnValue(500);
      rejectStale(new Error('old store'));
      await setImmediate();
      for (const [attempt, due] of [1000, 3000, 7000].entries()) {
        clock.mockReturnValue(due - 1);
        resolveModelRadius(state, 0);
        expect(fetchBytes).toHaveBeenCalledTimes(attempt + 1);
        clock.mockReturnValue(due);
        hasDrawableShadowMesh(state, 0);
        storeBuffersFor(state, 0, 0);
        await setImmediate();
        expect(fetchBytes).toHaveBeenCalledTimes(attempt + 2);
      }
      clock.mockReturnValue(1_000_000);
      resolveModelRadius(state, 0);
      expect(fetchBytes).toHaveBeenCalledTimes(4);
      rebuildModelStore(state);
      resolveModelRadius(state, 0);
      expect(fetchBytes).toHaveBeenCalledTimes(5);
    } finally {
      clock.mockRestore();
      destroyModelMeshResources(state);
    }
  });

  it('streams real published .glb models via setManifest() + ModelStore and draws directly from GPU buffers (#1434)', async () => {
    const repoRoot = resolve(import.meta.dirname, '../../../..');
    const manifestPath = resolve(repoRoot, 'assets/models/manifest.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as ModelManifest;
    expect(manifest.models.length).toBeGreaterThan(0);

    let fetchCount = 0;
    const gpu = makeMockGpu();
    // Disable cross-fade banding so drawsLit === 1 regardless of which model sorts to manifest.models[0].
    const pass = new ModelPass({ lodBandOctaves: 0 });
    await pass.init(gpu.device, RING);
    pass.setManifest(manifest, {
      fetchBytes: async (file) => {
        fetchCount++;
        const buf = readFileSync(resolve(repoRoot, 'assets/models', file));
        return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
      },
    });
    pass.setInstances(packInstances(1), 1);

    // Frame 1 triggers a single lazy fetch for model 0; draws 0 while loading.
    pass.encode(gpu.makeCtx({ frameSeq: 1, prepassRan: true, sharedHasDepth: true }));
    expect(fetchCount).toBe(1);
    expect(pass.stats.drawsLit).toBe(0);

    // Let the async fetch + GLB decode + upload settle.
    await new Promise((r) => setTimeout(r, 20));

    // Frame 2 draws directly from the resident ModelStore buffers with zero extra fetches.
    pass.encode(gpu.makeCtx({ frameSeq: 2, prepassRan: true, sharedHasDepth: true }));
    expect(fetchCount).toBe(1);
    expect(pass.stats.drawsLit).toBe(1);
    expect(pass.stats.meshes).toBe(1);
    expect(pass.meshBytes).toBeGreaterThan(0);

    pass.destroy();
    expect(pass.meshBytes).toBe(0);
  });

  it('specializes MM_HAS_* pipeline overrides per material mask and deduplicates shared VB/IB binds across LODs (#736)', async () => {
    const gpu = makeMockGpu();
    const labels: string[] = [];
    let active = 0;
    let peak = 0;
    const specCalls: Array<{ label: string; constants?: Record<string, number> }> = [];
    const origCreate = gpu.device.createRenderPipelineAsync.bind(gpu.device);
    (gpu.device as { createRenderPipelineAsync: typeof origCreate }).createRenderPipelineAsync = (
      desc: GPURenderPipelineDescriptor,
    ) => {
      labels.push(desc.label ?? '');
      peak = Math.max(peak, ++active);
      if (desc.fragment?.constants) {
        specCalls.push({
          label: desc.label ?? '',
          constants: desc.fragment.constants as Record<string, number>,
        });
      }
      return origCreate(desc).finally(() => {
        active--;
      });
    };

    const tri = makeUnitTriangleModel();
    const pass = new ModelPass({
      getModel: () => tri,
      material: { condition: 'pristine', province: 'amber-hollow' },
    });
    await pass.init(gpu.device, RING);
    expect(labels).toHaveLength(10);
    expect(labels).toContain('models.shadow');
    expect(labels).toContain('models.shadow.fade');
    expect(peak).toBe(1);
    expect(pass.pendingSpecializedPipelineCount).toBe(0);

    expect(specCalls.length).toBe(8);
    expect(specCalls[0]?.constants).toEqual({
      MM_HAS_STAIN: 0,
      MM_HAS_RUST: 0,
      MM_HAS_HEAVY: 0,
      MM_HAS_DUST: 1,
      MM_HAS_COVER: 1,
    });
    expect(specCalls[5]?.constants).toEqual({
      MM_HAS_STAIN: 0,
      MM_HAS_RUST: 0,
      MM_HAS_HEAVY: 0,
      MM_HAS_DUST: 1,
      MM_HAS_COVER: 1,
      MODEL_MACRO_ONLY: 1,
    });

    // Switch to pristine + bare custom province (all 5 specialization flags = 0 -> mask 0).
    specCalls.length = 0;
    pass.setMaterial({
      condition: 'pristine',
      province: {
        id: 'bare',
        dustRgb: [0.2, 0.2, 0.2],
        dustAmount: 0,
        cover: 'none',
        coverRgb: [0, 0, 0],
        coverRoughness: 1,
      },
    });
    await pass.waitForPendingPipelines();
    expect(specCalls.length).toBe(8);
    expect(specCalls[0]?.constants).toEqual({
      MM_HAS_STAIN: 0,
      MM_HAS_RUST: 0,
      MM_HAS_HEAVY: 0,
      MM_HAS_DUST: 0,
      MM_HAS_COVER: 0,
    });

    // Switch to weathered + redwold (moss cover=1, heavy=0).
    specCalls.length = 0;
    pass.setMaterial({ condition: 'weathered', province: 'redwold' });
    await pass.waitForPendingPipelines();
    expect(specCalls.length).toBe(8);
    expect(specCalls[0]?.constants).toEqual({
      MM_HAS_STAIN: 1,
      MM_HAS_RUST: 1,
      MM_HAS_HEAVY: 0,
      MM_HAS_DUST: 1,
      MM_HAS_COVER: 1,
    });

    // Place 2 instances at distances spanning 2 LODs of the same model/buffers and confirm VB/IB bound once.
    const two = packInstances(2);
    two[MODEL_INSTANCE_STRIDE + F.x] = 200;
    pass.setInstances(two, 2);
    const ctx = gpu.makeCtx({ frameSeq: 1, prepassRan: true, sharedHasDepth: true });
    if (!ctx.sharedColorPass) throw new Error('missing sharedColorPass');
    const sharedPass = ctx.sharedColorPass.encoder;
    const pipeSpy = vi.spyOn(sharedPass, 'setPipeline');
    const vbSpy = vi.spyOn(sharedPass, 'setVertexBuffer');
    const ibSpy = vi.spyOn(sharedPass, 'setIndexBuffer');
    const drawSpy = vi.spyOn(sharedPass, 'drawIndexed');
    pass.encode(ctx);
    expect(pass.stats.drawsLit).toBe(2);
    expect(pipeSpy).toHaveBeenCalledTimes(2); // near bucket -> pLitEqual, distant 200m bucket -> pLitMacroEqual
    expect(vbSpy).toHaveBeenCalledTimes(1);
    expect(ibSpy).toHaveBeenCalledTimes(1);
    expect(drawSpy).toHaveBeenCalledTimes(2);

    // Missing frameUniforms skips cleanly without opening a pass.
    const beginCallsBefore = (gpu.device as unknown as { _beginCount?: number })._beginCount ?? 0;
    pass.encode({
      ...ctx,
      sharedColorPass: undefined,
      frameUniforms: undefined as unknown as GPUBuffer,
    } as HifiFrameContext);
    expect((gpu.device as unknown as { _beginCount?: number })._beginCount ?? 0).toBe(
      beginCallsBefore,
    );

    // Standalone pass applies 5-arg viewport/scissor and clears attachment views even if pass.end() throws.
    const setViewport = vi.fn();
    const setScissorRect = vi.fn();
    let capturedDesc: GPURenderPassDescriptor | undefined;
    const throwingPass = {
      setViewport,
      setScissorRect,
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      setVertexBuffer: vi.fn(),
      setIndexBuffer: vi.fn(),
      drawIndexed: vi.fn(),
      end: vi.fn(() => {
        throw new Error('end boom');
      }),
    };
    const standaloneEnc = {
      beginRenderPass: vi.fn((desc: GPURenderPassDescriptor) => {
        capturedDesc = desc;
        return throwingPass;
      }),
    } as unknown as GPUCommandEncoder;
    expect(() =>
      pass.encode({
        ...ctx,
        frameSeq: 2,
        sharedColorPass: undefined,
        encoder: standaloneEnc,
        targets: { internalWidth: 960, internalHeight: 540 } as HifiFrameContext['targets'],
      } as HifiFrameContext),
    ).toThrow('end boom');
    expect(setViewport).toHaveBeenCalledWith(0, 0, 960, 540, 0, 1);
    expect(setScissorRect).toHaveBeenCalledWith(0, 0, 960, 540);
    expect(capturedDesc?.depthStencilAttachment?.view).toBeUndefined();
    const att0 = capturedDesc?.colorAttachments
      ? Array.from(capturedDesc.colorAttachments)[0]
      : undefined;
    expect(att0?.view).toBeUndefined();

    pass.destroy();
  });

  it('guards multi-tile O’Neill Option B even 6 & odd 3 glass strips with seam margin via isModelPlacementInOneillWindow', () => {
    expect(MODEL_ONEILL_SEAM_MARGIN).toBe(0.015);
    // Open rings never have O'Neill window strips.
    expect(isModelPlacementInOneillWindow(RING, { ts0: 2, s: 500, u: 0, h: 0 })).toBe(false);
    expect(isModelPlacementInOneillWindow(null, { ts0: 0, s: 0, u: 0, h: 0 })).toBe(false);

    const cylEven = buildOneillCylinderRingSpec(RING, 'island-three-banded', { bands: 6 });
    const cylOdd = buildOneillCylinderRingSpec(RING, 'island-three-banded', { bands: 3 });
    const cylDefaultBanded: RingSpec = {
      ...cylEven,
      generator: 'oneill-banded-v1',
      bands: undefined,
    };
    const cylOptionA: RingSpec = {
      ...cylEven,
      generator: 'oneill-solid-v1',
      bands: undefined,
    };
    expect(modelOneillBandPairCount(RING)).toBe(0);
    expect(modelOneillBandPairCount(null)).toBe(0);
    expect(modelOneillBandPairCount(cylOptionA)).toBe(0);
    expect(modelOneillBandPairCount(cylEven)).toBe(3);
    expect(modelOneillBandPairCount(cylOdd)).toBe(3);
    expect(modelOneillBandPairCount(cylDefaultBanded)).toBe(3);
    expect(
      isModelPlacementInOneillWindow(cylOptionA, {
        ts0: 0,
        s: cylOptionA.circumferenceM * 0.25,
        u: 0,
        h: 0,
      }),
    ).toBe(false);

    for (const cyl of [cylEven, cylOdd, cylDefaultBanded]) {
      const c = cyl.circumferenceM;
      const landPos: RingPos = { ts0: 0, s: c * 0.08, u: 0, h: 0 };
      const glassPos: RingPos = { ts0: 0, s: c * 0.25, u: 0, h: 0 };
      const seamPos: RingPos = { ts0: 0, s: c * (1 / 6 - 0.005), u: 0, h: 0 };
      // Multi-tile ts0 > 0 glass strip where bare `pos.s` alone would look like Land Strip.
      const glassAbsS = c * 0.25;
      const glassTs0 = Math.floor(glassAbsS / TILE_BASE_M);
      const multiTileGlass: RingPos = {
        ts0: glassTs0,
        s: glassAbsS - glassTs0 * TILE_BASE_M,
        u: 0,
        h: 10,
      };
      expect(glassTs0).toBeGreaterThan(0);
      expect(isModelPlacementInOneillWindow(cyl, landPos)).toBe(false);
      expect(isModelPlacementInOneillWindow(cyl, glassPos)).toBe(true);
      expect(isModelPlacementInOneillWindow(cyl, seamPos)).toBe(true);
      expect(isModelPlacementInOneillWindow(cyl, multiTileGlass)).toBe(true);
    }
  });

  it('exposes usingF16, pendingSpecializedPipelineCount, and waitForPendingPipelines() including mid-flight destroy()', async () => {
    const deferred: Array<(p: GPURenderPipeline) => void> = [];
    const gpu = makeMockGpu();
    (gpu.device as unknown as { features: Set<string> }).features = new Set(['shader-f16']);
    const origCreate = gpu.device.createRenderPipelineAsync.bind(gpu.device);
    let initDone = false;
    (gpu.device as { createRenderPipelineAsync: typeof origCreate }).createRenderPipelineAsync = (
      desc: GPURenderPipelineDescriptor,
    ) => {
      if (!initDone) return origCreate(desc);
      return new Promise<GPURenderPipeline>((res) => {
        deferred.push(res);
      });
    };

    const pass = new ModelPass({ getModel: () => makeUnitTriangleModel() });
    await pass.init(gpu.device, RING);
    const draw = (frameSeq: number) => {
      const ctx = gpu.makeCtx({ frameSeq, prepassRan: true, sharedHasDepth: true });
      if (!ctx.sharedColorPass) throw new Error('missing sharedColorPass');
      const spy = vi.spyOn(ctx.sharedColorPass.encoder, 'setPipeline');
      spy.mockClear();
      pass.encode(ctx);
      expect(spy).toHaveBeenCalled();
      return spy.mock.calls[0]?.[0];
    };
    pass.setInstances(packInstances(1), 1);
    const initial = draw(1);
    initDone = true;
    expect(pass.usingF16).toBe(true);
    expect(pass.pendingSpecializedPipelineCount).toBe(0);

    // Trigger a distinct specialized mask compile (`pristine`) that waits on `deferred`.
    pass.setMaterial({ condition: 'pristine', province: 'amber-hollow' });
    expect(pass.pendingSpecializedPipelineCount).toBeGreaterThan(0);

    let settled = false;
    const waitP = pass.waitForPendingPipelines().then(() => {
      settled = true;
    });
    expect(settled).toBe(false);
    expect(draw(2)).toBe(initial);
    initDone = false;
    while (deferred.length > 0) deferred.pop()?.({} as GPURenderPipeline);
    await waitP;
    expect(draw(3)).not.toBe(initial);
    initDone = true;
    expect(settled).toBe(true);
    expect(pass.pendingSpecializedPipelineCount).toBe(0);

    // Trigger another distinct specialized compile (`wrecked`) and destroy mid-flight -> wakes cleanly.
    pass.setMaterial({ condition: 'wrecked', province: 'amber-hollow' });
    expect(pass.pendingSpecializedPipelineCount).toBeGreaterThan(0);
    const midDestroyWait = pass.waitForPendingPipelines();
    pass.destroy();
    await midDestroyWait;
    expect(pass.pendingSpecializedPipelineCount).toBe(0);
    expect(pass.usingF16).toBe(false);
    while (deferred.length > 0) deferred.pop()?.({} as GPURenderPipeline);
  });

  it('supports reducedMotion option/setter, createModelPass, and runs init/encode without global GPU* stubs', async () => {
    vi.unstubAllGlobals();
    const pass = createModelPass({
      getModel: () => makeUnitTriangleModel(),
      reducedMotion: true,
    });
    expect(pass.reducedMotion).toBe(true);
    pass.setReducedMotion(false);
    expect(pass.reducedMotion).toBe(false);
    pass.setReducedMotion(true);
    expect(pass.reducedMotion).toBe(true);

    // ShadowResources & AmbientResources still read globals on acquire; stub only those two
    // after verifying ModelPass itself uses numeric bitflag fallbacks everywhere in pass.ts.
    const passSrc = readFileSync(resolve(import.meta.dirname, 'pass.ts'), 'utf8').replace(
      /\/\/[^\n]*/g,
      '',
    );
    expect(passSrc).not.toMatch(/visibility:\s*GPUShaderStage\./);
    expect(passSrc).not.toMatch(/usage:\s*GPUBufferUsage\./);

    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', {
      COPY_DST: 8,
      INDEX: 16,
      VERTEX: 32,
      UNIFORM: 64,
      STORAGE: 128,
    });
    vi.stubGlobal('GPUTextureUsage', {
      TEXTURE_BINDING: 4,
      RENDER_ATTACHMENT: 16,
      COPY_DST: 2,
    });
    const gpu = makeMockGpu();
    await pass.init(gpu.device, RING);
    await pass.waitForPendingPipelines();
    // Unstub globals BEFORE instance buffer + mesh vertex/index buffer allocation in encode().
    vi.unstubAllGlobals();
    pass.setInstances(packInstances(2), 2);
    const enc = {
      beginRenderPass: vi.fn(() => ({
        setViewport: vi.fn(),
        setScissorRect: vi.fn(),
        setPipeline: vi.fn(),
        setBindGroup: vi.fn(),
        setVertexBuffer: vi.fn(),
        setIndexBuffer: vi.fn(),
        drawIndexed: vi.fn(),
        end: vi.fn(),
      })),
    } as unknown as GPUCommandEncoder;
    pass.encode({
      device: gpu.device,
      encoder: enc,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      view: emptyViewState(),
      origin: { absS: 0, u: 0, h: 0 },
      ring: RING,
      timeS: 0,
      quality: 'high',
      width: 640,
      height: 360,
      frameSeq: 1,
    } as HifiFrameContext);
    expect(pass.stats.drawsLit).toBeGreaterThan(0);
    pass.destroy();
  });

  it('falls back to synchronous createRenderPipeline and skips writes when no render pass encoder is available', async () => {
    const gpu = makeMockGpu();
    const createRenderPipeline = vi.fn(() => ({}) as GPURenderPipeline);
    const syncDevice = {
      ...gpu.device,
      createRenderPipelineAsync: undefined,
      createRenderPipeline,
    } as unknown as GPUDevice;

    const model = makeUnitTriangleModel();
    const pass = new ModelPass({ getModel: () => model });
    await pass.init(syncDevice, RING);
    expect(createRenderPipeline.mock.calls.length).toBeGreaterThan(0);
    pass.setInstances(packInstances(4), 4);
    const writesBeforeEncode = gpu.writes.length;

    // No sharedColorPass.encoder and no encoder.beginRenderPass -> skip before #prepare / writeBuffer.
    const noPassCtx = gpu.makeCtx({ frameSeq: 1 });
    (noPassCtx as { encoder: unknown }).encoder = {};
    pass.encode(noPassCtx);
    expect(gpu.writes).toHaveLength(writesBeforeEncode);
    expect(gpu.standaloneDescs).toHaveLength(0);

    // sharedColorPass without .encoder -> fall back to standalone beginRenderPass cleanly.
    const partialSharedCtx = gpu.makeCtx({ frameSeq: 2, sharedHasDepth: true });
    (partialSharedCtx.sharedColorPass as unknown as { encoder?: unknown }).encoder = undefined;
    pass.encode(partialSharedCtx);
    expect(gpu.standaloneDescs).toHaveLength(1);
    expect(gpu.sharedCalls).toHaveLength(0);
    expect(gpu.writes.length).toBeGreaterThan(0);
    pass.destroy();
  });

  it('computes exact per-cascade bitmasks in computeModelShadowCascadeMask (empty, out-of-range, far-only, behind-camera, invalid)', () => {
    const uniforms = new Float32Array(SHADOW_UNIFORM_FLOATS);
    const frame = createCascadeFrame();
    const input = createCascadeInput();
    input.cascades = 4;
    input.mapSize = 2048;
    input.distanceM = SHADOW_DISTANCE_M.hero; // 1200 m
    input.sunX = 0;
    input.sunY = 0;
    input.sunZ = 1;
    input.yaw = 0;
    input.pitch = 0;
    input.fovRad = 1.0;
    input.aspect = 16 / 9;
    expect(computeCascades(input, uniforms, frame)).toBe(4);

    const radii = new Float32Array(4);
    radii[0] = 2;
    const packOne = (x: number, y: number, z: number, scale = 1, fade = 1, model = 0) => {
      const a = new Float32Array(MODEL_INSTANCE_STRIDE);
      a[F.x] = x;
      a[F.y] = y;
      a[F.z] = z;
      a[F.yaw] = 0;
      a[F.scale] = scale;
      a[F.modelIndex] = model;
      a[F.tintSeed] = 0.5;
      a[F.fade] = fade;
      return a;
    };

    // 0 instances -> 0.
    expect(computeModelShadowCascadeMask(new Float32Array(0), 0, radii, frame)).toBe(0);

    // Invalid / faded / zero-scale / non-drawable / out-of-range model -> 0.
    expect(computeModelShadowCascadeMask(packOne(8, 0, 0, 1, 0), 1, radii, frame)).toBe(0);
    expect(computeModelShadowCascadeMask(packOne(8, 0, 0, 0, 1), 1, radii, frame)).toBe(0);
    expect(computeModelShadowCascadeMask(packOne(8, 0, 0, 1, 1, 2), 1, radii, frame)).toBe(0);
    expect(computeModelShadowCascadeMask(packOne(Number.NaN, 0, 0), 1, radii, frame)).toBe(0);
    expect(
      computeModelShadowCascadeMask(
        packOne(8, 0, 0),
        1,
        radii,
        frame,
        CASTER_REACH_M,
        new Uint8Array([0, 1, 1, 1]),
      ),
    ).toBe(0);

    // Far beyond shadow distance (1200 m) -> 0.
    expect(computeModelShadowCascadeMask(packOne(2500, 0, 0), 1, radii, frame)).toBe(0);

    // Near camera -> overlaps all 4 cascades (0..3).
    expect(computeModelShadowCascadeMask(packOne(8, 0, 0), 1, radii, frame)).toBe(0b1111);

    // Placed strictly past cascade 2's sphere but inside cascade 3 -> bit 3 only!
    const far2 = frame.farM[2] as number;
    const far3 = frame.farM[3] as number;
    const farOnlyX = (far2 + far3) * 0.5;
    const farOnlyMask = computeModelShadowCascadeMask(packOne(farOnlyX, 0, 0), 1, radii, frame);
    expect(farOnlyMask & 0b0111).toBe(0);
    expect(farOnlyMask).toBe(0b1000);

    // Upstream reach: beyond CASTER_REACH_M overhead -> 0; within CASTER_REACH_M -> overlaps.
    const c0Radius = frame.sphere[3] as number;
    expect(
      computeModelShadowCascadeMask(
        packOne(8, 0, c0Radius + CASTER_REACH_M + 2000),
        1,
        radii,
        frame,
      ),
    ).toBe(0);
    expect(computeModelShadowCascadeMask(packOne(8, 0, c0Radius + 50), 1, radii, frame) & 1).toBe(
      1,
    );

    // Behind-camera caster casting forward along angled sun ray into cascade 0!
    input.sunX = -0.6;
    input.sunY = 0;
    input.sunZ = 0.8;
    expect(computeCascades(input, uniforms, frame)).toBe(4);
    // Cascade 0 centre shifted upstream along (-0.6, 0, 0.8) by 100 m puts caster at x < 0 (behind camera).
    const c0x = frame.sphere[0] as number;
    const c0y = frame.sphere[1] as number;
    const c0z = frame.sphere[2] as number;
    const bx = c0x - 0.6 * 100;
    const by = c0y;
    const bz = c0z + 0.8 * 100;
    expect(bx).toBeLessThan(0);
    expect(computeModelShadowCascadeMask(packOne(bx, by, bz), 1, radii, frame) & 1).toBe(1);

    // Star below horizon -> 0.
    frame.sun[2] = 0;
    expect(computeModelShadowCascadeMask(packOne(8, 0, 0), 1, radii, frame)).toBe(0);
  });

  it('reports accurate activeCascadeMask to CascadeShadowPart: skips all 4 cascades when 0 models or out of range, opens only overlapped cascades', async () => {
    const gpu = makeMockGpu();
    const resources = ShadowResources.acquire(gpu.device);
    const part = new CascadeShadowPart({
      star: (_ctx, out) => {
        out.x = 0;
        out.y = 0;
        out.z = 1;
        out.visible = 1;
      },
    });
    part.init(gpu.device, RING, resources);

    const model = makeUnitTriangleModel();
    const pass = new ModelPass({ getModel: () => model });
    await pass.init(gpu.device, RING);

    let seq = 1;
    const runShadowFrame = () => {
      const ctx = gpu.makeCtx({ frameSeq: seq++ });
      part.encode(ctx, resources);
      return {
        passes: part.stats.passes,
        cascades: part.stats.cascades,
        mask: pass.shadowCascadeMask,
        drawsShadow: pass.stats.drawsShadow,
      };
    };

    // 1. Zero instances: mask === 0. Frame 1 clears dirty maps; Frame 2+ opens 0 render passes!
    pass.setInstances(new Float32Array(0), 0);
    const empty1 = runShadowFrame();
    expect(empty1.cascades).toBe(4);
    expect(empty1.mask).toBe(0);
    expect(empty1.drawsShadow).toBe(0);
    const empty2 = runShadowFrame();
    expect(empty2.mask).toBe(0);
    expect(empty2.passes).toBe(0);
    expect(empty2.drawsShadow).toBe(0);

    // 2. Out-of-range model (3000 m ahead, well past 1200 m hero shadow distance): mask === 0, 0 passes.
    const farOut = packInstances(1);
    farOut[F.x] = 3000;
    pass.setInstances(farOut, 1);
    const outOfRange = runShadowFrame();
    expect(outOfRange.mask).toBe(0);
    expect(outOfRange.passes).toBe(0);
    expect(outOfRange.drawsShadow).toBe(0);

    // 3. Model in cascade 3 only (past cascade 2's sphere, inside cascade 3): only cascade 3 opens!
    const far2 = part.frame.farM[2] as number;
    const far3 = part.frame.farM[3] as number;
    const outerOnly = packInstances(1);
    outerOnly[F.x] = (far2 + far3) * 0.5;
    pass.setInstances(outerOnly, 1);
    const outerRes = runShadowFrame();
    expect(outerRes.mask).toBe(0b1000);
    expect(outerRes.passes).toBe(1);
    expect(outerRes.drawsShadow).toBe(1);

    // 4. Near model (8 m ahead) with rotated view (invalidating cascade 3 temporal cache): all 4 cascades open.
    const near = packInstances(1);
    near[F.x] = 8;
    pass.setInstances(near, 1);
    const nearCtx = gpu.makeCtx({ frameSeq: seq++ });
    nearCtx.view.yaw = 0.5;
    part.encode(nearCtx, resources);
    expect(pass.shadowCascadeMask).toBe(0b1111);
    expect(part.stats.passes).toBe(4);
    expect(pass.stats.drawsShadow).toBe(4);

    // 5. Back to 0 instances: clears stale shadows once, then 0 steady-state passes again.
    pass.setInstances(new Float32Array(0), 0);
    expect(pass.shadowCascadeMask).toBe(0);
    const clearRes = runShadowFrame();
    expect(clearRes.mask).toBe(0);
    expect(clearRes.passes).toBe(4); // one-time clear of the 4 dirty layers
    expect(clearRes.drawsShadow).toBe(0);
    const idleRes = runShadowFrame();
    expect(idleRes.mask).toBe(0);
    expect(idleRes.passes).toBe(0);
    expect(idleRes.drawsShadow).toBe(0);

    // 6. Empty-LOD model source: mask === 0, 0 passes.
    const emptyLodModel: DecodedModel = { ...model, lods: [] };
    pass.setModelSource(() => emptyLodModel);
    pass.setInstances(near, 1);
    const emptyLodRes = runShadowFrame();
    expect(emptyLodRes.mask).toBe(0);
    expect(emptyLodRes.passes).toBe(0);
    expect(emptyLodRes.drawsShadow).toBe(0);

    pass.destroy();
    expect(pass.shadowCascadeMask).toBe(0);
    part.destroy();
    resources.release();
  });

  it('publishes uniforms only with a complete matching set, including changes during init', async () => {
    const gpu = makeMockGpu();
    const writes = () => gpu.writes.filter((w) => w.label === 'models.material');
    const pass = new ModelPass({ material: { condition: 'pristine', province: 'amber-hollow' } });
    const init = pass.init(gpu.device, RING);
    pass.setMaterial({ condition: 'weathered', province: 'redwold' });
    await init;
    expect(writes()).toHaveLength(1);
    const weathering = () => {
      const last = writes().at(-1);
      if (!last) throw new Error('missing material upload');
      return new Float32Array(last.bytes.buffer)[40];
    };
    expect(weathering()).toBe(0);
    pass.setMaterial({ condition: 'weathered', province: 'redwold', cultureSeed: 33n });
    expect(writes()).toHaveLength(1);
    await pass.waitForPendingPipelines();
    expect(writes()).toHaveLength(2);
    expect(weathering()).toBeGreaterThan(0);
    pass.setMaterial({ condition: 'weathered', province: 'redwold', cultureSeed: 33n });
    expect(writes()).toHaveLength(3);
    expect(writes()[2]?.bytes).toEqual(writes()[1]?.bytes);
    const fail = vi
      .spyOn(gpu.device, 'createRenderPipelineAsync')
      .mockRejectedValue(new Error('compile failed'));
    pass.setMaterial({
      condition: 'pristine',
      province: {
        id: 'bare',
        dustRgb: [0, 0, 0],
        dustAmount: 0,
        cover: 'none',
        coverRgb: [0, 0, 0],
        coverRoughness: 1,
      },
    });
    await pass.waitForPendingPipelines();
    expect(fail).toHaveBeenCalledTimes(2);
    expect(writes()).toHaveLength(3);
    pass.destroy();
  });

  it('shares the all-branches set with mask 31 and ignores late completions after a cache hit', async () => {
    const gpu = makeMockGpu();
    const labels: string[] = [];
    vi.spyOn(gpu.device, 'createRenderPipelineAsync').mockImplementation(async (desc) => {
      labels.push(desc.label ?? '');
      return { label: desc.label } as GPURenderPipeline;
    });
    const pass = new ModelPass({
      getModel: () => makeUnitTriangleModel(),
      material: { province: 'amber-hollow' },
    });
    const ring = { ...RING, condition: 'wrecked' } as const;
    await pass.init(gpu.device, ring);
    expect(labels).toHaveLength(10);
    expect(labels).toContain('models.lit');
    expect(labels).toContain('models.lit.macro.31');
    pass.setRing({ ...ring, condition: 'pristine' });
    pass.setRing({ ...ring, condition: 'pristine' });
    pass.setRing(ring);
    await pass.waitForPendingPipelines();
    expect(labels).toHaveLength(18);
    pass.setInstances(packInstances(1), 1);
    const ctx = gpu.makeCtx({ frameSeq: 1, prepassRan: true, sharedHasDepth: true });
    if (!ctx.sharedColorPass) throw new Error('missing sharedColorPass');
    const spy = vi.spyOn(ctx.sharedColorPass.encoder, 'setPipeline');
    pass.encode(ctx);
    expect(spy.mock.calls[0]?.[0].label).toBe('models.lit.equal');
    pass.destroy();
  });

  it('builds the general set only on specialization failure and reuses it', async () => {
    const gpu = makeMockGpu();
    const labels: string[] = [];
    vi.spyOn(gpu.device, 'createRenderPipelineAsync').mockImplementation(async (desc) => {
      labels.push(desc.label ?? '');
      if (desc.fragment?.constants) throw new Error('override rejected');
      return {} as GPURenderPipeline;
    });
    const pass = new ModelPass({ material: { condition: 'pristine', province: 'amber-hollow' } });
    await pass.init(gpu.device, RING);
    expect(labels).toContain('models.prepass.24');
    expect(labels).toContain('models.lit.equal');
    expect(labels).toHaveLength(8);
    pass.setMaterial({ condition: 'weathered', province: 'redwold' });
    await pass.waitForPendingPipelines();
    expect(labels).toHaveLength(9);
    pass.destroy();
  });

  it('falls back cleanly from shader-f16 to f32 when f16 pipeline compilation fails (#736)', async () => {
    const gpu = makeMockGpu();
    (gpu.device as unknown as { features: Set<string> }).features = new Set(['shader-f16']);
    const moduleLabels: string[] = [];
    const origModule = gpu.device.createShaderModule.bind(gpu.device);
    (gpu.device as { createShaderModule: typeof origModule }).createShaderModule = (desc) => {
      moduleLabels.push(desc.label ?? '');
      return { label: desc.label } as unknown as GPUShaderModule;
    };
    const origPipe = gpu.device.createRenderPipelineAsync.bind(gpu.device);
    (gpu.device as { createRenderPipelineAsync: typeof origPipe }).createRenderPipelineAsync = (
      desc,
    ) => {
      const mod = desc.vertex.module as unknown as { label?: string };
      if (mod?.label === 'models.f16') {
        return Promise.reject(new Error('simulated f16 backend error'));
      }
      return origPipe(desc);
    };

    const pass = new ModelPass({ getModel: () => makeUnitTriangleModel() });
    await pass.init(gpu.device, RING);
    await pass.waitForPendingPipelines();
    expect(pass.usingF16).toBe(false);
    expect(moduleLabels).toEqual(['models.shadow', 'models.f16', 'models']);
    pass.destroy();
  });

  it('does not trigger f32 fallback when destroyed mid-flight during f16 compile rejection (#736)', async () => {
    const gpu = makeMockGpu();
    (gpu.device as unknown as { features: Set<string> }).features = new Set(['shader-f16']);
    const moduleLabels: string[] = [];
    const rejectF16: Array<(err: Error) => void> = [];
    (gpu.device as { createShaderModule: GPUDevice['createShaderModule'] }).createShaderModule = (
      desc,
    ) => {
      moduleLabels.push(desc.label ?? '');
      return { label: desc.label } as unknown as GPUShaderModule;
    };
    const origPipe = gpu.device.createRenderPipelineAsync.bind(gpu.device);
    (gpu.device as { createRenderPipelineAsync: typeof origPipe }).createRenderPipelineAsync = (
      desc,
    ) => {
      const mod = desc.vertex.module as unknown as { label?: string };
      if (mod?.label === 'models.f16') {
        return new Promise<GPURenderPipeline>((_res, rej) => {
          rejectF16.push(rej);
        });
      }
      return origPipe(desc);
    };

    const pass = new ModelPass({ getModel: () => makeUnitTriangleModel() });
    const initP = pass.init(gpu.device, RING);
    // Destroy before f16 pipelines settle -> rejection must NOT spawn a fallback `models` (f32) module.
    pass.destroy();
    for (const rej of rejectF16) rej(new Error('aborted f16'));
    await expect(initP).rejects.toThrow('aborted f16');
    expect(pass.usingF16).toBe(false);
    expect(moduleLabels).toEqual(['models.shadow', 'models.f16']);
  });

  it('packs 3D craft pitch/roll/yawOffset attitude into modelRoles tail and preserves it across material updates (#7184)', async () => {
    const packed = pack2x16SnormAnglePair(0.42, -0.68);
    const lo = ((packed & 0xffff) << 16) >> 16;
    const hi = ((packed >>> 16) << 16) >> 16;
    expect(Math.abs((lo / 32767) * Math.PI - 0.42)).toBeLessThan(2e-4);
    expect(Math.abs((hi / 32767) * Math.PI - -0.68)).toBeLessThan(2e-4);

    const gpu = makeMockGpu();
    const pass = new ModelPass({ getModel: () => makeUnitTriangleModel() });
    await pass.init(gpu.device, RING);
    pass.setInstances(packInstances(1), 1);
    pass.setCraftAttitude(0, 0.35, 0.72, -Math.PI / 2);
    // Updating material roles must preserve the active craft attitude tail words.
    pass.setModelMaterials([{ materials: [] }]);

    const writes: Uint32Array[] = [];
    const origWrite = gpu.device.queue.writeBuffer.bind(gpu.device.queue);
    (gpu.device.queue as { writeBuffer: typeof origWrite }).writeBuffer = (buf, off, data) => {
      if ((buf as { label?: string }).label === 'models.roles' && data instanceof Uint32Array) {
        writes.push(new Uint32Array(data));
      }
      origWrite(buf, off, data);
    };

    pass.encode(gpu.makeCtx({ frameSeq: 1 }));
    expect(writes.length).toBeGreaterThanOrEqual(1);
    const roles = writes.at(-1) as Uint32Array;
    expect(roles[CRAFT_ATTITUDE_SLOT_IDX]).toBe(1);
    expect(roles[CRAFT_ATTITUDE_PR_IDX]).toBe(pack2x16SnormAnglePair(0.35, 0.72));
    expect(roles[CRAFT_ATTITUDE_YO_IDX]).toBe(pack2x16SnormAnglePair(-Math.PI / 2, 0));

    // Clearing craft attitude resets slot index to 0.
    pass.setCraftAttitude(-1, 0, 0, 0);
    pass.encode(gpu.makeCtx({ frameSeq: 2 }));
    expect(writes.at(-1)?.[CRAFT_ATTITUDE_SLOT_IDX]).toBe(0);

    // Only the lazy wing mesh uses a signed opening in place of authored yaw.
    const dir = resolve(import.meta.dirname, '../../../../assets/models');
    const json = readFileSync(resolve(dir, 'manifest.json'), 'utf8');
    const manifest: ModelManifest = JSON.parse(json);
    const wing = manifest.models.findIndex((m) => m.id === 'craft/wing-suit');
    expect(wing).toBeGreaterThan(0);
    const load = (file: string) => new Uint8Array(readFileSync(resolve(dir, file))).buffer;
    const fetchBytes = vi.fn(async (file: string) => load(file));
    pass.setModelSource(null);
    pass.setManifest(manifest, { fetchBytes });
    expect(fetchBytes).not.toHaveBeenCalled();
    const batch = packInstances(1);
    batch[F.modelIndex] = wing;
    pass.setInstances(batch, 1);
    pass.setCraftAttitude(wing, 0, 0, -1);
    pass.encode(gpu.makeCtx({ frameSeq: 3 }));
    expect(pass.stats.drawsLit).toBe(0);
    await setImmediate();
    pass.encode(gpu.makeCtx({ frameSeq: 4 }));
    expect(fetchBytes).toHaveBeenCalledTimes(1);
    expect(pass.stats.drawsLit).toBe(1);
    expect(writes.at(-1)?.[CRAFT_ATTITUDE_YO_IDX]).toBe(pack2x16SnormAnglePair(-1, 1));
    pass.setCraftAttitude(0, 0, 0, -1);
    pass.encode(gpu.makeCtx({ frameSeq: 5 }));
    expect(writes.at(-1)?.[CRAFT_ATTITUDE_YO_IDX]).toBe(pack2x16SnormAnglePair(-1, 0));
    pass.destroy();
  });
});
