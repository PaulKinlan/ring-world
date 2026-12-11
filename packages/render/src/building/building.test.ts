import { TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AmbientResources } from '../ambient/resources.ts';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { ShadowResources } from '../shadows/resources.ts';
import {
  buildBuildingBatchFromItems,
  createBuildingPackScratch,
  generateProceduralSettlementBatch,
  isBuildingPosInOneillWindow,
  packBuildingBatchInto,
  safeBuildingDeltaS,
  wrapBuildingAbsS,
} from './batch.ts';
import { buildAllBuildingMeshes } from './meshes.ts';
import * as localPassModule from './pass.ts';
import {
  BUILDING_HDR_CAP,
  BUILDING_SHADER_F16_WGSL,
  BUILDING_SHADER_WGSL,
  BuildingPass,
  createBuildingPass,
} from './pass.ts';
import {
  BUILDING_FLAG,
  BUILDING_INSTANCE_FLOATS,
  BUILDING_PART_COUNT,
  BUILDING_PART_KINDS,
  BUILDING_PASS_ORDER,
  BUILDING_PREVIEW_BLOCKED,
  BUILDING_PREVIEW_NONE,
  BUILDING_PREVIEW_PLACED,
  BUILDING_PREVIEW_VALID,
  BUILDING_VERTEX_FLOATS,
  MAX_VISIBLE_BUILDINGS,
} from './types.ts';

describe('render-building (#1366, ?flags=building)', () => {
  it('excludes BuildingPass without ?flags=building and registers at order 212', () => {
    const all = [{ id: 'building', module: localPassModule }] satisfies PassEntry[];
    const entry = all.find((p) => p.id === 'building');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(BUILDING_FLAG);

    expect(enabledPasses(all, new Set()).some((p) => p.id === 'building')).toBe(false);
    expect(enabledPasses(all, new Set([BUILDING_FLAG])).some((p) => p.id === 'building')).toBe(
      true,
    );
    expect(BUILDING_PASS_ORDER).toBe(212);
  });

  it('builds valid outward CW meshes for all 5 architectural part kinds', () => {
    const built = buildAllBuildingMeshes();
    expect(built.ranges.length).toBe(BUILDING_PART_COUNT);

    const v = built.vertices;
    const vertCount = v.length / BUILDING_VERTEX_FLOATS;
    for (let i = 0; i < v.length; i += BUILDING_VERTEX_FLOATS) {
      for (let c = 0; c < BUILDING_VERTEX_FLOATS; c++) {
        expect(Number.isFinite(v[i + c])).toBe(true);
      }
      const nx = v[i + 4] ?? 0;
      const ny = v[i + 5] ?? 0;
      const nz = v[i + 6] ?? 0;
      expect(Math.hypot(nx, ny, nz)).toBeCloseTo(1, 3);
    }

    for (let r = 0; r < built.ranges.length; r++) {
      const range = built.ranges[r];
      expect(range).toBeDefined();
      if (!range) continue;
      expect(range.kind).toBe(BUILDING_PART_KINDS[r]);
      expect(range.indexCount).toBeGreaterThanOrEqual(24);
      expect(range.indexCount % 3).toBe(0);

      for (let t = range.firstIndex; t < range.firstIndex + range.indexCount; t += 3) {
        const i0 = (built.indices[t] ?? 0) + range.baseVertex;
        const i1 = (built.indices[t + 1] ?? 0) + range.baseVertex;
        const i2 = (built.indices[t + 2] ?? 0) + range.baseVertex;
        expect(i0).toBeLessThan(vertCount);
        expect(i1).toBeLessThan(vertCount);
        expect(i2).toBeLessThan(vertCount);

        const o0 = i0 * BUILDING_VERTEX_FLOATS;
        const o1 = i1 * BUILDING_VERTEX_FLOATS;
        const o2 = i2 * BUILDING_VERTEX_FLOATS;

        const ax = (v[o1] ?? 0) - (v[o0] ?? 0);
        const ay = (v[o1 + 1] ?? 0) - (v[o0 + 1] ?? 0);
        const az = (v[o1 + 2] ?? 0) - (v[o0 + 2] ?? 0);
        const bx = (v[o2] ?? 0) - (v[o0] ?? 0);
        const by = (v[o2 + 1] ?? 0) - (v[o0 + 1] ?? 0);
        const bz = (v[o2 + 2] ?? 0) - (v[o0 + 2] ?? 0);
        // CW frontFace outward winding in WebGPU: cross(v2 - v0, v1 - v0) points along +normal.
        const cx = by * az - bz * ay;
        const cy = bz * ax - bx * az;
        const cz = bx * ay - by * ax;
        const dot = cx * (v[o0 + 4] ?? 0) + cy * (v[o0 + 5] ?? 0) + cz * (v[o0 + 6] ?? 0);
        expect(dot).toBeGreaterThan(0);
      }
    }
  });

  it('wraps Float64 Great Ring s=0 seam coordinates and clamps province PBR albedo [0.02, 0.65]', () => {
    const greatRing = { ...debugRing(), circumferenceM: 9.6e11, tileCountS: 15_000_000_000 };
    const camTs0 = 15_000_000_000 - 1;
    const cam = { ts0: camTs0, s: 58.0, u: 0, h: 2.0 };
    const scratch = createBuildingPackScratch(MAX_VISIBLE_BUILDINGS);

    const batch = buildBuildingBatchFromItems('great-ring', [
      {
        kind: 'stone-wall',
        ts0: 0,
        s: 4.0,
        u: -2.0,
        h: 2.0,
        yawRad: 0.4,
        tintRgb: [2.0, -0.5, 0.4],
        sheltered: true,
        weathering: 0.3,
      },
      { kind: 'timber-beam', ts0: 0, s: 900.0, u: 0, h: 2.0, yawRad: 0 }, // outside draw dist
    ]);

    const visible = packBuildingBatchInto(batch, cam, greatRing.circumferenceM, scratch);
    expect(visible).toBe(1);
    const out = scratch.instanceData;
    expect(out[0]).toBeCloseTo(10.0, 2); // exact +10 m across 9.6e11 m seam!
    expect(out[1]).toBeCloseTo(-2.0, 2);
    expect(out[8]).toBeCloseTo(0.65, 3); // PBR max clamped
    expect(out[9]).toBeCloseTo(0.02, 3); // PBR min clamped
    expect(out[10]).toBeCloseTo(0.4, 3);
    expect(scratch.partCounts[1]).toBe(1); // stone-wall bucket
  });

  it('packs exact @arcward/sim BuildingPartInstanceBuffer fields (partKindId, scaleX/Y/Z, enclosed, patina, seed) zero-copy', () => {
    const ring = debugRing();
    const cam = { ts0: 0, s: 100, u: 0, h: 2.0 };
    const scratch = createBuildingPackScratch(MAX_VISIBLE_BUILDINGS);

    const simBuffer = {
      capacity: 512,
      count: 1,
      ts0: new Float64Array([0]),
      s: new Float32Array([112]),
      u: new Float64Array([3]),
      h: new Float32Array([2]),
      yawRad: new Float32Array([0.5]),
      partKindId: new Uint8Array([4]),
      scaleX: new Float32Array([1.2]),
      scaleY: new Float32Array([0.8]),
      scaleZ: new Float32Array([1.5]),
      enclosed: new Uint8Array([1]),
      patina: new Float32Array([0.45]),
      seed: new Uint32Array([77]),
    };

    const visible = packBuildingBatchInto(simBuffer, cam, ring.circumferenceM, scratch);
    expect(visible).toBe(1);
    expect(scratch.partCounts[4]).toBe(1);
    const out = scratch.instanceData;
    expect(out[4]).toBeCloseTo(1.2, 4);
    expect(out[5]).toBeCloseTo(0.8, 4);
    expect(out[6]).toBeCloseTo(1.5, 4);
    expect(out[11]).toBe(1); // enclosed
    expect(out[12]).toBe(4); // shelter-beacon
    expect(out[13]).toBeCloseTo(0.45, 4); // patina
  });

  it('packs 1,024 modular building parts within CPU budget via measureBudget', async () => {
    const ring = debugRing();
    const cam = { ts0: 0, s: 100, u: 0, h: 2.5 };
    const batch = generateProceduralSettlementBatch(ring, 'debug-ring', cam, 1024, 320);
    const scratch = createBuildingPackScratch(MAX_VISIBLE_BUILDINGS);

    // Warm up JIT once before measuring.
    let drawn = packBuildingBatchInto(batch, cam, ring.circumferenceM, scratch);
    expect(drawn).toBeGreaterThan(200);

    const m = await measureBudget(() => {
      drawn = packBuildingBatchInto(batch, cam, ring.circumferenceM, scratch);
    });
    expect(scratch.instanceData.length).toBe(MAX_VISIBLE_BUILDINGS * BUILDING_INSTANCE_FLOATS);
    console.info(
      `[render-building #1366] pack 1024 parts (drawn=${drawn}): ${m.ms.toFixed(4)} ms normalised=${m.normalisedMs.toFixed(4)} ms (factor=${m.runnerFactor.toFixed(2)}, real budget=0.250 ms)`,
    );
    expect(m.normalisedMs).toBeLessThan(2.5);
  });
});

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

function makeMockDevice(opts?: { deferPipelines?: boolean }) {
  const buffers: Array<{ label: string; destroyed: boolean }> = [];
  const resolveGates: Array<() => void> = [];
  const device = {
    createBindGroupLayout: vi.fn((desc?: { label?: string }) => ({ label: desc?.label })),
    createPipelineLayout: vi.fn((desc?: { label?: string }) => ({ label: desc?.label })),
    createShaderModule: vi.fn((desc?: { label?: string }) => ({ label: desc?.label })),
    createSampler: vi.fn((desc?: { label?: string }) => ({ label: desc?.label })),
    createTexture: vi.fn((desc?: { label?: string }) => {
      const tex = {
        label: desc?.label ?? '',
        createView: vi.fn(() => ({ label: `${desc?.label ?? 'tex'}.view` }) as GPUTextureView),
        destroy: vi.fn(),
      };
      return tex as unknown as GPUTexture;
    }),
    createRenderPipelineAsync: vi.fn(async () => {
      if (opts?.deferPipelines) {
        await new Promise<void>((resolve) => {
          resolveGates.push(resolve);
        });
      }
      return { label: 'building' } as unknown as GPURenderPipeline;
    }),
    createBindGroup: vi.fn(() => ({}) as GPUBindGroup),
    createBuffer: vi.fn((desc: { label?: string }) => {
      const rec = { label: desc.label ?? '', destroyed: false };
      buffers.push(rec);
      return {
        label: rec.label,
        destroy: vi.fn(() => {
          rec.destroyed = true;
        }),
      } as unknown as GPUBuffer;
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
      if (opts?.throwOnDraw) throw new Error('building draw failure');
    }),
    end: vi.fn(),
  } as unknown as GPURenderPassEncoder;
}

describe('BuildingPass depthReadOnly safety, TAA dynres viewport, re-init, and WGSL NaN guards (#1463)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('coalesces writable non-prepass sharedColorPass with internal TAA dynres viewport, but avoids depthReadOnly sharedColorPass when prepassRan is true', async () => {
    stubWebGpuGlobals();
    const { device } = makeMockDevice();
    const ring = debugRing();
    const shadows = ShadowResources.for(device);
    const flushSpy = vi.spyOn(shadows, 'flush');

    const pass = new BuildingPass();
    await pass.init(device, ring);
    pass.setBuildingBatch(
      buildBuildingBatchFromItems('debug-ring', [
        { kind: 'stone-wall', ts0: 0, s: 112, u: 0, h: 2.0, yawRad: 0 },
      ]),
    );

    const sharedEncoder = makePassEncoder();
    const ownPass = makePassEncoder();
    const encoder1 = {
      beginRenderPass: vi.fn(() => ownPass),
    } as unknown as GPUCommandEncoder;
    const frameUniforms = {} as GPUBuffer;

    const baseCtx = {
      encoder: encoder1,
      frameUniforms,
      colorView: { label: 'color' } as unknown as GPUTextureView,
      depthView: { label: 'depth' } as unknown as GPUTextureView,
      width: 1920,
      height: 1080,
      quality: 'high',
      timeS: 0,
      ring,
      origin: { absS: 0, u: 0, h: 0 },
      view: { ts0: 0, s: 100, u: 0, h: 2.5, yaw: 0, pitch: 0, fovRad: 1.1 },
      sharedColorPass: { encoder: sharedEncoder, hasDepth: true },
      targets: { internalWidth: 960, internalHeight: 540 },
    } as unknown as HifiFrameContext;

    // 1. Non-prepass writable sharedColorPass coalesces and resets internal TAA dynres viewport/scissor.
    pass.encode(baseCtx);
    expect(flushSpy).toHaveBeenCalledTimes(1);
    expect(encoder1.beginRenderPass).not.toHaveBeenCalled();
    expect(sharedEncoder.end).not.toHaveBeenCalled();
    expect(sharedEncoder.setViewport).toHaveBeenCalledWith(0, 0, 960, 540, 0, 1);
    expect(sharedEncoder.setScissorRect).toHaveBeenCalledWith(0, 0, 960, 540);
    expect(sharedEncoder.drawIndexed).toHaveBeenCalledTimes(1);
    expect(pass.stats.lastCoalesced).toBe(true);

    // 2. Under M1.5 HiFi prepassRan=true, sharedColorPass is depthReadOnly -> MUST open standalone writable pass.
    let capturedDesc: GPURenderPassDescriptor | undefined;
    const encoder2 = {
      beginRenderPass: vi.fn((desc: GPURenderPassDescriptor) => {
        capturedDesc = desc;
        return ownPass;
      }),
    } as unknown as GPUCommandEncoder;
    pass.encode({ ...baseCtx, encoder: encoder2, prepassRan: true } as HifiFrameContext);
    expect(encoder2.beginRenderPass).toHaveBeenCalledTimes(1);
    expect(ownPass.drawIndexed).toHaveBeenCalledTimes(1);
    expect(ownPass.end).toHaveBeenCalledTimes(1);
    expect(pass.stats.lastCoalesced).toBe(false);
    expect(Array.from(capturedDesc?.colorAttachments ?? [])[0]?.view).toBeUndefined();
    expect(capturedDesc?.depthStencilAttachment?.view).toBeUndefined();

    // 3. Clearing attachment views holds even when beginRenderPass or drawIndexed throws.
    const throwingPass = makePassEncoder({ throwOnDraw: true });
    const encoder3 = {
      beginRenderPass: vi.fn((desc: GPURenderPassDescriptor) => {
        capturedDesc = desc;
        return throwingPass;
      }),
    } as unknown as GPUCommandEncoder;
    expect(() =>
      pass.encode({ ...baseCtx, encoder: encoder3, prepassRan: true } as HifiFrameContext),
    ).toThrow('building draw failure');
    expect(throwingPass.end).toHaveBeenCalledTimes(1);
    expect(Array.from(capturedDesc?.colorAttachments ?? [])[0]?.view).toBeUndefined();
    expect(capturedDesc?.depthStencilAttachment?.view).toBeUndefined();

    const encoder4 = {
      beginRenderPass: vi.fn((desc: GPURenderPassDescriptor) => {
        capturedDesc = desc;
        throw new Error('beginRenderPass failure');
      }),
    } as unknown as GPUCommandEncoder;
    expect(() =>
      pass.encode({ ...baseCtx, encoder: encoder4, prepassRan: true } as HifiFrameContext),
    ).toThrow('beginRenderPass failure');
    expect(Array.from(capturedDesc?.colorAttachments ?? [])[0]?.view).toBeUndefined();
    expect(capturedDesc?.depthStencilAttachment?.view).toBeUndefined();

    pass.destroy();
  });

  it('supports re-init after destroy(), fences mid-init destroy(), and guards WGSL normalizations against zero vectors', async () => {
    stubWebGpuGlobals();
    const ring = debugRing();

    // 1. Mid-init destroy() aborts before creating GPU buffers and releases shared refs.
    const deferred = makeMockDevice({ deferPipelines: true });
    const shadows1 = ShadowResources.for(deferred.device);
    const ambient1 = AmbientResources.for(deferred.device);
    const pass1 = new BuildingPass();
    const pending = pass1.init(deferred.device, ring);
    expect(deferred.resolveGates).toHaveLength(1);
    pass1.destroy();
    deferred.resolveGates[0]?.();
    await pending;
    expect(deferred.buffers.filter((b) => b.label.startsWith('building-'))).toHaveLength(0);
    expect(shadows1.destroyed).toBe(true);
    expect(ambient1.destroyed).toBe(true);

    // 2. Re-init after destroy() succeeds cleanly instead of staying locked out by #destroyed.
    const ok = makeMockDevice();
    await pass1.init(ok.device, ring);
    pass1.setBuildingBatch(
      buildBuildingBatchFromItems('debug-ring', [
        { kind: 'timber-beam', ts0: 0, s: 112, u: 0, h: 2.0, yawRad: 0 },
      ]),
    );
    const ownPass = makePassEncoder();
    const enc = { beginRenderPass: vi.fn(() => ownPass) } as unknown as GPUCommandEncoder;
    pass1.encode({
      encoder: enc,
      frameUniforms: {} as GPUBuffer,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      width: 640,
      height: 360,
      quality: 'high',
      timeS: 0,
      ring,
      origin: { absS: 0, u: 0, h: 0 },
      view: { ts0: 0, s: 100, u: 0, h: 2.5, yaw: 0, pitch: 0, fovRad: 1.1 },
    } as unknown as HifiFrameContext);
    expect(ownPass.drawIndexed).toHaveBeenCalledTimes(1);
    pass1.destroy();
    expect(
      ok.buffers.filter((b) => b.label.startsWith('building-')).every((b) => b.destroyed),
    ).toBe(true);

    // 3. WGSL contains zero-length normalize guards for sunDir, half-vector L+V, and normals.
    expect(BUILDING_SHADER_WGSL).toContain('sunLen2 > 1e-8');
    expect(BUILDING_SHADER_WGSL).toContain('hvLen2 > 1e-8');
    expect(BUILDING_SHADER_WGSL).toContain('nLen2 > 1e-8');
    expect(BUILDING_SHADER_WGSL).toContain(
      'frame.internalSize.x > 0.5 && frame.internalSize.y > 0.5',
    );
    expect(BUILDING_SHADER_WGSL).toContain(
      'let fadeStart = min(max(40.0, bParams.config.y), drawDist - 1.0);',
    );
    expect(BUILDING_SHADER_WGSL).toContain(
      'let specLobe = mix(ndh8, ndh32, smoothstep(0.2, 0.9, oneMinusRough));',
    );
    expect(BUILDING_SHADER_WGSL).toContain('if (distFade <= 0.01)');
    expect(BUILDING_SHADER_WGSL).toContain('ambientSampleParams.x > 0.0');
    expect(BUILDING_SHADER_WGSL).toContain('if (in.matMeta.y > 1e-4)');
    expect(BUILDING_SHADER_WGSL).not.toContain('discard;');
    expect(BUILDING_SHADER_WGSL).not.toContain('pow(ndoth, specPow)');
  });

  it('re-uploads building-params after destroy()->re-init(), ignores non-finite setDrawDistance, and falls back to sync createRenderPipeline', async () => {
    stubWebGpuGlobals();
    const ring = debugRing();
    const pass = new BuildingPass();

    // 1. Sync createRenderPipeline fallback works when createRenderPipelineAsync is absent.
    const dev1 = makeMockDevice();
    (dev1.device as unknown as Record<string, unknown>).createRenderPipelineAsync = undefined;
    (dev1.device as unknown as Record<string, unknown>).createRenderPipeline = vi.fn(
      () => ({ label: 'building-sync' }) as unknown as GPURenderPipeline,
    );
    await pass.init(dev1.device, ring);

    // Non-finite setDrawDistance must be ignored instead of poisoning #drawDistanceM with NaN.
    pass.setDrawDistance(240);
    pass.setDrawDistance(Number.NaN);
    pass.setDrawDistance(Number.POSITIVE_INFINITY);

    pass.setBuildingBatch(
      buildBuildingBatchFromItems('debug-ring', [
        { kind: 'stone-wall', ts0: 0, s: 112, u: 0, h: 2.0, yawRad: 0 },
      ]),
    );
    const enc1 = {
      beginRenderPass: vi.fn(() => makePassEncoder()),
    } as unknown as GPUCommandEncoder;
    const makeCtx = (encoder: GPUCommandEncoder) =>
      ({
        encoder,
        frameUniforms: {} as GPUBuffer,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        width: 640,
        height: 360,
        quality: 'high',
        timeS: 0,
        ring,
        origin: { absS: 0, u: 0, h: 0 },
        view: { ts0: 0, s: 100, u: 0, h: 2.5, yaw: 0, pitch: 0, fovRad: 1.1 },
      }) as unknown as HifiFrameContext;

    pass.encode(makeCtx(enc1));
    const writes1 = (dev1.device.queue.writeBuffer as ReturnType<typeof vi.fn>).mock.calls;
    const paramsUpload1 = writes1.find(
      (c) => (c[0] as { label?: string })?.label === 'building-params',
    );
    expect(paramsUpload1).toBeDefined();
    const data1 = paramsUpload1?.[2] as Float32Array | undefined;
    expect(data1?.[0]).toBe(240);

    // 2. Device-loss destroy() -> re-init() on a fresh device MUST upload building-params again.
    pass.destroy();
    const dev2 = makeMockDevice();
    await pass.init(dev2.device, ring);
    const enc2 = {
      beginRenderPass: vi.fn(() => makePassEncoder()),
    } as unknown as GPUCommandEncoder;
    pass.encode(makeCtx(enc2));
    const writes2 = (dev2.device.queue.writeBuffer as ReturnType<typeof vi.fn>).mock.calls;
    const paramsUpload2 = writes2.find(
      (c) => (c[0] as { label?: string })?.label === 'building-params',
    );
    expect(paramsUpload2).toBeDefined();
    const data2 = paramsUpload2?.[2] as Float32Array | undefined;
    expect(data2?.[0]).toBe(240);
    expect(data2?.[1]).toBeCloseTo(240 * 0.88, 3);

    // 3. fadeStart = 240 * 0.88 = 211.2 is not exact in f32: unchanged params must still hit
    // the cache instead of re-uploading every frame.
    const countParams = () =>
      (dev2.device.queue.writeBuffer as ReturnType<typeof vi.fn>).mock.calls.filter(
        (c) => (c[0] as { label?: string })?.label === 'building-params',
      ).length;
    const before = countParams();
    pass.encode(makeCtx(enc2));
    pass.encode(makeCtx(enc2));
    expect(countParams()).toBe(before);

    pass.destroy();
  });

  it('specializes 64-slot BLDG_* pipelines lazily, detects scale/pitch/weather/beacon/ambient/ring flags, and guards destroy() races', async () => {
    stubWebGpuGlobals();
    const ring = debugRing();
    const smallRing = { ...ring, radiusM: 50_000 };
    const greatRing = { ...ring, radiusM: 1.5e7 };

    let holdDeferred = false;
    const deferred: Array<() => void> = [];
    const asyncDescs: GPURenderPipelineDescriptor[] = [];

    const { device } = makeMockDevice();
    (device as unknown as Record<string, unknown>).createRenderPipelineAsync = vi.fn(
      async (desc: GPURenderPipelineDescriptor) => {
        asyncDescs.push(desc);
        if (holdDeferred) {
          await new Promise<void>((resolve) => deferred.push(resolve));
        }
        return {
          label: desc.label,
          vertexConstants: desc.vertex.constants,
          fragmentConstants: desc.fragment?.constants,
        } as unknown as GPURenderPipeline;
      },
    );

    expect(BUILDING_SHADER_WGSL).toContain('override BLDG_HAS_AMBIENT: bool = true;');
    expect(BUILDING_SHADER_WGSL).toContain('override BLDG_HAS_WEATHERING: bool = true;');
    expect(BUILDING_SHADER_WGSL).toContain('override BLDG_HAS_BEACON: bool = true;');
    expect(BUILDING_SHADER_WGSL).toContain('override BLDG_HAS_PITCH: bool = true;');
    expect(BUILDING_SHADER_WGSL).toContain('override BLDG_UNIFORM_SCALE: bool = false;');
    expect(BUILDING_SHADER_WGSL).toContain('override BLDG_LARGE_RING: bool = false;');
    expect(BUILDING_SHADER_WGSL).toContain('approxDistSq');

    const pass = new BuildingPass();
    await pass.init(device, smallRing);
    expect(asyncDescs.length).toBe(1);

    const makeCtx = (r = smallRing) => {
      const rp = makePassEncoder();
      const encoder = { beginRenderPass: vi.fn(() => rp) } as unknown as GPUCommandEncoder;
      return {
        rp,
        ctx: {
          encoder,
          frameUniforms: {} as GPUBuffer,
          colorView: {} as GPUTextureView,
          depthView: {} as GPUTextureView,
          width: 1280,
          height: 720,
          quality: 'high',
          timeS: 0,
          ring: r,
          origin: { absS: 0, u: 0, h: 0 },
          view: { ts0: 0, s: 100, u: 0, h: 2.5, yaw: 0, pitch: 0, fovRad: 1.1 },
        } as unknown as HifiFrameContext,
      };
    };

    const lastPipe = (rp: GPURenderPassEncoder) =>
      (rp.setPipeline as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[0];

    // 1. Clean stone-wall (ambient=0, weather=0, beacon=0, pitch=0, uniformScale=1, largeRing=0 -> slot 16)
    pass.setBuildingBatch(
      buildBuildingBatchFromItems('debug-ring', [
        { kind: 'stone-wall', ts0: 0, s: 112, u: 0, h: 2.0, yawRad: 0, weathering: 0 },
      ]),
    );
    const f1 = makeCtx();
    pass.encode(f1.ctx);
    expect(lastPipe(f1.rp)).toMatchObject({ label: 'building' });
    // Second frame while warming must deduplicate without extra createRenderPipelineAsync.
    const f2 = makeCtx();
    pass.encode(f2.ctx);
    for (let i = 0; i < 6; i++) await Promise.resolve();
    expect(asyncDescs.length).toBe(2);
    expect(asyncDescs[1]?.label).toBe('building-s16');
    expect(asyncDescs[1]?.vertex.constants).toEqual({
      BLDG_HAS_BEACON: 0,
      BLDG_HAS_PITCH: 0,
      BLDG_UNIFORM_SCALE: 1,
      BLDG_LARGE_RING: 0,
    });
    expect(asyncDescs[1]?.fragment?.constants).toEqual({
      BLDG_HAS_AMBIENT: 0,
      BLDG_HAS_WEATHERING: 0,
      BLDG_HAS_BEACON: 0,
    });

    const f3 = makeCtx();
    pass.encode(f3.ctx);
    expect(lastPipe(f3.rp)).toMatchObject({ label: 'building-s16' });

    // 2. Non-uniform scale + pitch + beacon + weathering + active GTAO + large ring -> slot 47.
    const aoView = { tag: 'ao' } as unknown as GPUTextureView;
    AmbientResources.for(device).setPacked(aoView, 0.8);
    pass.setRing(greatRing);
    pass.setBuildingBatch({
      count: 1,
      ts0: new Float64Array([0]),
      s: new Float32Array([112]),
      u: new Float64Array([0]),
      h: new Float32Array([2.0]),
      yawRad: new Float32Array([0]),
      pitchRad: new Float32Array([0.2]),
      scaleX: new Float32Array([1.5]),
      scaleY: new Float32Array([0.8]),
      scaleZ: new Float32Array([1.0]),
      kindId: new Uint8Array([4]),
      weathering: new Float32Array([0.4]),
    });

    holdDeferred = true;
    const f4 = makeCtx(greatRing);
    pass.encode(f4.ctx);
    expect(asyncDescs.length).toBe(3);
    expect(asyncDescs[2]?.label).toBe('building-s47');
    expect(asyncDescs[2]?.vertex.constants).toEqual({
      BLDG_HAS_BEACON: 1,
      BLDG_HAS_PITCH: 1,
      BLDG_UNIFORM_SCALE: 0,
      BLDG_LARGE_RING: 1,
    });
    expect(asyncDescs[2]?.fragment?.constants).toEqual({
      BLDG_HAS_AMBIENT: 1,
      BLDG_HAS_WEATHERING: 1,
      BLDG_HAS_BEACON: 1,
    });

    // 3. Stale deferred resolve across destroy()->init() must NOT pollute the new instance slot.
    pass.destroy();
    holdDeferred = false;
    await pass.init(device, greatRing);
    AmbientResources.for(device).setPacked(aoView, 0.8);
    deferred.shift()?.();
    for (let i = 0; i < 6; i++) await Promise.resolve();
    const f5 = makeCtx(greatRing);
    pass.encode(f5.ctx);
    expect(lastPipe(f5.rp)).toMatchObject({ label: 'building' });
    pass.destroy();
  });

  it('anchors weathering to world-locked object coordinates (zero camRel swimming), enables shader-f16, settles waitForPendingPipelines, and sets standalone viewport', async () => {
    stubWebGpuGlobals();
    // Static shader contract: object-space localMeta weathering, zero camRel swimming, warm sheltered bounce.
    expect(BUILDING_SHADER_WGSL).toContain('in.localMeta.xyz');
    expect(BUILDING_SHADER_WGSL).not.toContain('floor(camRel.xy');
    expect(BUILDING_SHADER_WGSL).toContain('shelterWarmth');

    const ring = debugRing();
    const { device } = makeMockDevice();
    const shaderCodes: string[] = [];
    (device as unknown as { features: Set<string> }).features = new Set(['shader-f16']);
    const origCreateShader = device.createShaderModule;
    (device as unknown as Record<string, unknown>).createShaderModule = vi.fn(
      (desc: { code: string }) => {
        shaderCodes.push(desc.code);
        return origCreateShader(desc as GPUShaderModuleDescriptor);
      },
    );

    const pass = new BuildingPass();
    await pass.init(device, ring);
    expect(pass.usingF16).toBe(true);
    expect(shaderCodes[0]?.startsWith('enable f16;\n')).toBe(true);

    pass.setBuildingBatch(
      buildBuildingBatchFromItems('debug-ring', [
        {
          kind: 'stone-wall',
          ts0: 0,
          s: 112,
          u: 0,
          h: 2.0,
          yawRad: 0,
          weathering: 0.75,
          sheltered: true,
        },
      ]),
    );

    const rp = makePassEncoder();
    const encoder = { beginRenderPass: vi.fn(() => rp) } as unknown as GPUCommandEncoder;
    const ctx = {
      encoder,
      frameUniforms: {} as GPUBuffer,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      width: 1920,
      height: 1080,
      targets: { internalWidth: 960, internalHeight: 540 },
      quality: 'high',
      timeS: 0,
      ring,
      origin: { absS: 0, u: 0, h: 0 },
      view: { ts0: 0, s: 100, u: 0, h: 2.5, yaw: 0, pitch: 0, fovRad: 1.1 },
    } as unknown as HifiFrameContext;

    pass.encode(ctx);
    await pass.waitForPendingPipelines();
    expect(rp.setViewport).toHaveBeenCalledWith(0, 0, 960, 540, 0, 1);
    expect(rp.setScissorRect).toHaveBeenCalledWith(0, 0, 960, 540);
    pass.destroy();
    expect(pass.usingF16).toBe(false);
  });

  it('enforces power-free specular & bevel rim, hue-preserving HDR cap, Option B multi-tile glass-strip exclusion, reducedMotion & pendingSpecializedPipelineCount', async () => {
    stubWebGpuGlobals();
    expect(BUILDING_HDR_CAP).toBe(3.2);
    for (const [label, code] of [
      ['f32', BUILDING_SHADER_WGSL],
      ['f16', BUILDING_SHADER_F16_WGSL],
    ] as const) {
      expect(code, `${label} must be power-free`).not.toMatch(/\bpow\s*\(/);
      expect(code, `${label} must be derivative-free`).not.toMatch(
        /\b(dpdx|dpdy|fwidth)(Fine|Coarse)?\s*\(/,
      );
      expect(code, `${label} must include clampBuildingHdr`).toContain('fn clampBuildingHdr(');
      expect(code, `${label} must include sunRim`).toContain('var sunRim');
      const ssMatches = code.matchAll(
        /smoothstep\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,/g,
      );
      for (const m of ssMatches) {
        expect(Number(m[1]), `${label} smoothstep(${m[1]}, ${m[2]})`).toBeLessThan(Number(m[2]));
      }
    }
    expect(BUILDING_SHADER_WGSL).not.toContain('enable f16;');
    expect(BUILDING_SHADER_F16_WGSL).toContain('enable f16;');

    // Multi-tile absS(pos) O'Neill Option B 3L+3W exclusion (even 6, odd 3, defaulted oneill-banded-v1; Open Ring & Option A unaffected).
    const circ = 60_000;
    const openRing = { ...debugRing(), ends: 'rim' as const, circumferenceM: circ };
    const optionA = { ...debugRing(), ends: 'caps' as const, bands: 1, circumferenceM: circ };
    const optionB6 = { ...debugRing(), ends: 'caps' as const, bands: 6, circumferenceM: circ };
    const optionB3 = { ...debugRing(), ends: 'caps' as const, bands: 3, circumferenceM: circ };
    const optionBDefault = {
      ...debugRing(),
      ends: 'caps' as const,
      bands: undefined,
      generator: 'oneill-banded-v1',
      circumferenceM: circ,
    };

    // Strip width = 10,000 m: Land [0..10k), Window [10k..20k). Multi-tile ts0 = 200 -> 12,800 m (inside Window 0).
    const multiTileWindow = { ts0: 200, s: 0 };
    const multiTileLand = { ts0: 50, s: 0 }; // 3,200 m (inside Land 0).
    expect(isBuildingPosInOneillWindow(openRing, multiTileWindow)).toBe(false);
    expect(isBuildingPosInOneillWindow(optionA, multiTileWindow)).toBe(false);
    expect(isBuildingPosInOneillWindow(optionB6, multiTileWindow)).toBe(true);
    expect(isBuildingPosInOneillWindow(optionB3, multiTileWindow)).toBe(true);
    expect(isBuildingPosInOneillWindow(optionBDefault, multiTileWindow)).toBe(true);
    expect(isBuildingPosInOneillWindow(optionB6, multiTileLand)).toBe(false);

    // packBuildingBatchInto filters Option B window-bay structures cleanly while preserving Land-Strip structures.
    const batch = buildBuildingBatchFromItems('option-b-ring', [
      { kind: 'stone-wall', ts0: 200, s: 10, u: 0, h: 2.0, yawRad: 0 }, // 12,810 m -> Window (filtered)
      { kind: 'shelter-beacon', ts0: 50, s: 10, u: 0, h: 2.0, yawRad: 0 }, // 3,210 m -> Land (kept)
    ]);
    const scratch = createBuildingPackScratch(16);
    const camAtWindow = { ts0: 200, s: 0, u: 0, h: 2.0 };
    expect(packBuildingBatchInto(batch, camAtWindow, circ, scratch, 300, optionB6)).toBe(0);
    expect(packBuildingBatchInto(batch, camAtWindow, circ, scratch, 300, openRing)).toBe(1);
    const camAtLand = { ts0: 50, s: 0, u: 0, h: 2.0 };
    expect(packBuildingBatchInto(batch, camAtLand, circ, scratch, 300, optionB6)).toBe(1);

    // BuildingPassOptions + reducedMotion getter + pendingSpecializedPipelineCount tracking.
    let resolveSpec!: (p: GPURenderPipeline) => void;
    const { device } = makeMockDevice();
    let callCount = 0;
    (device as unknown as Record<string, unknown>).createRenderPipelineAsync = vi.fn(
      (desc: GPURenderPipelineDescriptor) => {
        callCount++;
        if (callCount === 1) {
          return Promise.resolve({ label: desc.label } as unknown as GPURenderPipeline);
        }
        return new Promise<GPURenderPipeline>((resolve) => {
          resolveSpec = resolve;
        });
      },
    );

    const pass = createBuildingPass({ reducedMotion: true, drawDistanceM: 320 });
    expect(pass.reducedMotion).toBe(true);
    expect(pass.pendingSpecializedPipelineCount).toBe(0);
    await pass.init(device, openRing);
    pass.setBuildingBatch(
      buildBuildingBatchFromItems('debug-ring', [
        { kind: 'stone-wall', ts0: 0, s: 112, u: 0, h: 2.0, yawRad: 0, weathering: 0 },
      ]),
    );
    const rp = makePassEncoder();
    const encoder = { beginRenderPass: vi.fn(() => rp) } as unknown as GPUCommandEncoder;
    pass.encode({
      encoder,
      frameUniforms: {} as GPUBuffer,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      width: 1280,
      height: 720,
      quality: 'high',
      timeS: 0,
      ring: openRing,
      origin: { absS: 0, u: 0, h: 0 },
      view: { ts0: 0, s: 100, u: 0, h: 2.5, yaw: 0, pitch: 0, fovRad: 1.1 },
    } as unknown as HifiFrameContext);
    expect(pass.pendingSpecializedPipelineCount).toBe(1);
    const waiter = pass.waitForPendingPipelines();
    resolveSpec({ label: 'building-s16' } as unknown as GPURenderPipeline);
    await waiter;
    expect(pass.pendingSpecializedPipelineCount).toBe(0);

    pass.setReducedMotion(false);
    expect(pass.reducedMotion).toBe(false);
    pass.destroy();
    expect(pass.pendingSpecializedPipelineCount).toBe(0);
  });

  it('guards missing frameUniforms or invalid standalone encoders before writeBuffer and coalesces without standalone views', async () => {
    stubWebGpuGlobals();
    try {
      const ring = { ...debugRing(), radiusM: 50_000 };
      const { device } = makeMockDevice();
      const writeSpy = vi.spyOn(device.queue, 'writeBuffer');
      const pass = new BuildingPass();
      await pass.init(device, ring);

      pass.setBuildingBatch(
        buildBuildingBatchFromItems('guard-test', [
          { kind: 'stone-wall', ts0: 0, s: 112, u: 0, h: 2.0, yawRad: 0 },
        ]),
      );
      const writesAfterInit = writeSpy.mock.calls.length;
      const baseCtx = {
        encoder: {
          beginRenderPass: vi.fn(() => makePassEncoder()),
        } as unknown as GPUCommandEncoder,
        frameUniforms: {} as GPUBuffer,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        width: 1280,
        height: 720,
        quality: 'high',
        timeS: 0,
        ring,
        origin: { absS: 0, u: 0, h: 0 },
        view: { ts0: 0, s: 100, u: 0, h: 2.5, yaw: 0, pitch: 0, fovRad: 1.1 },
      } as unknown as HifiFrameContext;

      pass.encode({ ...baseCtx, frameUniforms: undefined as unknown as GPUBuffer });
      pass.encode({ ...baseCtx, colorView: undefined as unknown as GPUTextureView });
      pass.encode({ ...baseCtx, encoder: {} as unknown as GPUCommandEncoder });
      expect(writeSpy.mock.calls.length).toBe(writesAfterInit);

      // Coalesced writable-depth sharedColorPass draws without standalone views.
      const sharedRp = makePassEncoder();
      pass.encode({
        ...baseCtx,
        colorView: undefined as unknown as GPUTextureView,
        depthView: undefined as unknown as GPUTextureView,
        prepassRan: false,
        sharedColorPass: { encoder: sharedRp, hasDepth: true },
      } as unknown as HifiFrameContext);
      expect(pass.stats.lastCoalesced).toBe(true);
      expect(sharedRp.drawIndexed).toHaveBeenCalled();
      pass.destroy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('falls back from shader-f16 to f32 on compile failure, deduplicates steady-state instance uploads, and stays finite at extreme ts0', async () => {
    stubWebGpuGlobals();
    try {
      // 1. Metal-3 ordered finite WGSL guards (no x == x / != NaN idioms) + zero-init dead VOut + pre-f16 clamps.
      for (const [label, code] of [
        ['f32', BUILDING_SHADER_WGSL],
        ['f16', BUILDING_SHADER_F16_WGSL],
      ] as const) {
        expect(code, `${label} must not use self-equality NaN check`).not.toMatch(
          /\b(\w+(?:\.\w+)?)\s*([=!]=)\s*\1\b/,
        );
        expect(code, `${label} clampBuildingHdr must use ordered 1e20 ceiling`).toContain(
          '<= 1e20',
        );
        expect(code, `${label} must zero-init culled VOut`).toContain('var dead: VOut;');
      }

      // 2. Overflow-safe wrapBuildingAbsS / safeBuildingDeltaS & trimmed lowercase oneill-banded-v1 at extreme ts0.
      const circ = 320 * TILE_BASE_M; // 20,480 m, exact multiple of TILE_BASE_M = 64
      const hugeTs0 = 5 * 2 ** 1018; // exact multiple of 320, hugeTs0 * 64 overflows to Infinity
      const optBTrimmed = {
        ...debugRing(),
        ends: 'caps' as const,
        bands: undefined,
        generator: '  ONEILL-BANDED-V1  ',
        circumferenceM: circ,
      };
      const optBExplicitZero = {
        ...debugRing(),
        ends: 'caps' as const,
        bands: 0,
        generator: '  ONEILL-BANDED-V1  ',
        circumferenceM: circ,
      };
      // Strip width = circ / 6 = 3413.33 m: Land [0..3413), Window [3413..6826).
      const hugeLand = { ts0: hugeTs0, s: 1200, u: 0, h: 2 };
      const hugeWindow = { ts0: hugeTs0, s: 5000, u: 0, h: 2 };
      expect(wrapBuildingAbsS(hugeLand, circ)).toBeCloseTo(1200, 6);
      expect(wrapBuildingAbsS(hugeWindow, circ)).toBeCloseTo(5000, 6);
      expect(safeBuildingDeltaS(hugeLand, { ts0: hugeTs0, s: 1225 }, circ)).toBeCloseTo(25, 6);
      expect(isBuildingPosInOneillWindow(optBTrimmed, hugeLand)).toBe(false);
      expect(isBuildingPosInOneillWindow(optBTrimmed, hugeWindow)).toBe(true);
      expect(isBuildingPosInOneillWindow(optBExplicitZero, hugeWindow)).toBe(false);

      const extremeBatch = buildBuildingBatchFromItems('extreme-ts0', [
        { kind: 'stone-wall', ts0: hugeTs0, s: 1212, u: 0, h: 2, yawRad: 0 },
        { kind: 'stone-wall', ts0: hugeTs0, s: 5012, u: 0, h: 2, yawRad: 0 },
      ]);
      const scratch = createBuildingPackScratch(8);
      expect(packBuildingBatchInto(extremeBatch, hugeLand, circ, scratch, 300, optBTrimmed)).toBe(
        1,
      );
      expect(packBuildingBatchInto(extremeBatch, hugeWindow, circ, scratch, 300, optBTrimmed)).toBe(
        0,
      );

      // 3. shader-f16 -> f32 compile fallback when createRenderPipelineAsync rejects on f16 module.
      const ring = debugRing();
      const { device } = makeMockDevice();
      (device as unknown as { features: Set<string> }).features = new Set(['shader-f16']);
      const shaderLabels: string[] = [];
      const origCreateShader = device.createShaderModule.bind(device);
      (device as unknown as Record<string, unknown>).createShaderModule = vi.fn(
        (desc: GPUShaderModuleDescriptor) => {
          shaderLabels.push(desc.label ?? '');
          const mod = origCreateShader(desc);
          return Object.assign(mod, { label: desc.label });
        },
      );
      (device as unknown as Record<string, unknown>).createRenderPipelineAsync = vi.fn(
        async (desc: GPURenderPipelineDescriptor) => {
          const modLabel = (desc.vertex.module as unknown as { label?: string }).label;
          if (modLabel === 'building.f16') {
            throw new Error('simulated f16 compile failure');
          }
          return { label: desc.label } as unknown as GPURenderPipeline;
        },
      );

      const writeSpy = vi.spyOn(device.queue, 'writeBuffer');
      const pass = new BuildingPass();
      await pass.init(device, ring);
      expect(pass.usingF16).toBe(false);
      expect(shaderLabels).toEqual(['building.f16', 'building']);

      // 4. Bit-exact Uint32Array instance upload dedup + stats.lastUploadedBytes tracking.
      pass.setBuildingBatch(
        buildBuildingBatchFromItems('dedup-test', [
          { kind: 'stone-wall', ts0: 0, s: 112, u: 0, h: 2.0, yawRad: 0 },
        ]),
      );
      const writesAfterInit = writeSpy.mock.calls.length;
      const makeCtx = (camS: number) =>
        ({
          encoder: {
            beginRenderPass: vi.fn(() => makePassEncoder()),
          } as unknown as GPUCommandEncoder,
          frameUniforms: {} as GPUBuffer,
          colorView: {} as GPUTextureView,
          depthView: {} as GPUTextureView,
          width: 1280,
          height: 720,
          quality: 'high',
          timeS: 0,
          ring,
          origin: { absS: 0, u: 0, h: 0 },
          view: { ts0: 0, s: camS, u: 0, h: 2.5, yaw: 0, pitch: 0, fovRad: 1.1 },
        }) as unknown as HifiFrameContext;

      pass.encode(makeCtx(100));
      const expectedInstanceBytes = BUILDING_INSTANCE_FLOATS * 4;
      expect(pass.stats.lastUploadedBytes).toBe(expectedInstanceBytes + 16);
      const writesAfterFirst = writeSpy.mock.calls.length;
      expect(writesAfterFirst).toBeGreaterThanOrEqual(writesAfterInit + 2);

      // Identical steady-state second frame skips both instance and params buffer writes.
      pass.encode(makeCtx(100));
      expect(pass.stats.lastUploadedBytes).toBe(0);
      expect(writeSpy.mock.calls.length).toBe(writesAfterFirst);

      // Moving camera re-uploads only the instance buffer (params stay cached).
      pass.encode(makeCtx(101));
      expect(pass.stats.lastUploadedBytes).toBe(expectedInstanceBytes);
      expect(writeSpy.mock.calls.length).toBe(writesAfterFirst + 1);

      pass.destroy();
      expect(pass.stats.lastUploadedBytes).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('packs bounded VOut varyings and specular/weathering shading into shader-f16 with bounded binary16+FTZ parity', () => {
    expect(BUILDING_SHADER_WGSL).toContain('alias b_v2 = vec2<f32>;');
    expect(BUILDING_SHADER_WGSL).toContain('alias b_v4 = vec4<f32>;');
    expect(BUILDING_SHADER_F16_WGSL).toContain('alias b_v2 = vec2<f16>;');
    expect(BUILDING_SHADER_F16_WGSL).toContain('alias b_v4 = vec4<f16>;');
    expect(BUILDING_SHADER_F16_WGSL).not.toContain('alias b_v4 = vec4<f32>;');
    for (const code of [BUILDING_SHADER_WGSL, BUILDING_SHADER_F16_WGSL]) {
      expect(code).toContain('@location(0) worldNormal: b_v3');
      expect(code).toContain('@location(1) camRelPos: vec3<f32>');
      expect(code).toContain('@location(2) albedo: b_v3');
      expect(code).toContain('@location(3) matMeta: b_v4');
      expect(code).toContain('@location(4) localMeta: vec4<f32>');
      expect(code).toContain('let ndoth = clamp(dot(Nh, b_v3(H)), b_f(0.0), b_f(1.0));');
    }

    // IEEE binary16 + FTZ quantizer verifying specular lobe, bevel rim, weathering & overflow bounds.
    const f16 = (val: number): number => {
      if (!Number.isFinite(val)) return Number.isNaN(val) ? Number.NaN : Math.sign(val) * 65504;
      if (val === 0) return 0;
      const sign = val < 0 ? -1 : 1;
      const abs = Math.abs(val);
      if (abs >= 65520) return sign * Number.POSITIVE_INFINITY;
      if (abs < 2 ** -14) return 0;
      const exp = Math.floor(Math.log2(abs));
      const scale = 2 ** (10 - exp);
      return sign * (Math.round(abs * scale) / scale);
    };
    const smoothstep = (e0: number, e1: number, x: number): number => {
      const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
      return t * t * (3 - 2 * t);
    };

    let maxDiff = 0;
    let maxRadiant = 0;
    for (let i = 0; i <= 20; i++) {
      const ndoth = i / 20;
      for (const rough of [0.15, 0.45, 0.85]) {
        const omr32 = 1 - rough;
        const n2_32 = ndoth * ndoth;
        const n4_32 = n2_32 * n2_32;
        const n8_32 = n4_32 * n4_32;
        const n16_32 = n8_32 * n8_32;
        const n32_32 = n16_32 * n16_32;
        const spec32 =
          (n8_32 + (n32_32 - n8_32) * smoothstep(0.2, 0.9, omr32)) * omr32 * 0.28 * 1.0;

        const omr16 = f16(1 - f16(rough));
        const ndh16 = f16(ndoth);
        const n2_16 = f16(ndh16 * ndh16);
        const n4_16 = f16(n2_16 * n2_16);
        const n8_16 = f16(n4_16 * n4_16);
        const n16_16 = f16(n8_16 * n8_16);
        const n32_16 = f16(n16_16 * n16_16);
        const t16 = f16(smoothstep(0.2, 0.9, omr16));
        const lobe16 = f16(n8_16 + f16(f16(n32_16 - n8_16) * t16));
        const spec16 = f16(f16(lobe16 * omr16) * f16(0.28));

        expect(Number.isFinite(spec16)).toBe(true);
        maxDiff = Math.max(maxDiff, Math.abs(spec32 - spec16));
        maxRadiant = Math.max(maxRadiant, f16(64 * spec16));
      }
    }
    expect(maxDiff).toBeLessThanOrEqual(4e-3);
    expect(maxRadiant).toBeLessThan(65504);
  });

  it('draws translucent green/red ghost previews after opaque parts on a lazy blended ghost pipeline without shadows/patina (#4839)', async () => {
    stubWebGpuGlobals();
    try {
      const ring = { ...debugRing(), radiusM: 50_000 };
      const { device } = makeMockDevice();
      const createdDescs: GPURenderPipelineDescriptor[] = [];
      (device as unknown as Record<string, unknown>).createRenderPipeline = vi.fn(
        (desc: GPURenderPipelineDescriptor) => {
          createdDescs.push(desc);
          return { label: desc.label } as unknown as GPURenderPipeline;
        },
      );
      (device as unknown as Record<string, unknown>).createRenderPipelineAsync = vi.fn(
        async (desc: GPURenderPipelineDescriptor) => {
          createdDescs.push(desc);
          return { label: desc.label } as unknown as GPURenderPipeline;
        },
      );

      const pass = new BuildingPass();
      await pass.init(device, ring);
      // 1. No ghost pipeline compiled during init() or solid-only draws.
      expect(createdDescs).toHaveLength(1);
      pass.setBuildingBatch(
        buildBuildingBatchFromItems('solid-only', [
          { kind: 'stone-wall', ts0: 0, s: 110, u: 0, h: 2.0, yawRad: 0 },
        ]),
      );
      const rp1 = makePassEncoder();
      const makeCtx = (rp: GPURenderPassEncoder, activeRing = ring) =>
        ({
          encoder: { beginRenderPass: vi.fn(() => rp) } as unknown as GPUCommandEncoder,
          frameUniforms: {} as GPUBuffer,
          colorView: {} as GPUTextureView,
          depthView: {} as GPUTextureView,
          width: 1280,
          height: 720,
          quality: 'high',
          timeS: 0,
          ring: activeRing,
          origin: { absS: 0, u: 0, h: 0 },
          view: { ts0: 0, s: 100, u: 0, h: 2.5, yaw: 0, pitch: 0, fovRad: 1.1 },
        }) as unknown as HifiFrameContext;

      pass.encode(makeCtx(rp1));
      expect(createdDescs.some((d) => d.label?.startsWith('building-ghost'))).toBe(false);

      // 2. Mixed batch (ghost precedes solid in input) compiles building-ghost lazily and draws solids before ghosts.
      pass.setBuildingBatch(
        buildBuildingBatchFromItems('mixed-preview', [
          {
            kind: 'timber-beam',
            ts0: 0,
            s: 112,
            u: 1,
            h: 2.0,
            yawRad: 0,
            preview: BUILDING_PREVIEW_VALID,
          },
          {
            kind: 'stone-wall',
            ts0: 0,
            s: 110,
            u: 0,
            h: 2.0,
            yawRad: 0,
            preview: BUILDING_PREVIEW_PLACED,
          },
          {
            kind: 'roof-slate',
            ts0: 0,
            s: 114,
            u: -1,
            h: 2.0,
            yawRad: 0,
            preview: BUILDING_PREVIEW_BLOCKED,
          },
          {
            kind: 'alloy-strut',
            ts0: 0,
            s: 115,
            u: 0,
            h: 2.0,
            yawRad: 0,
            preview: BUILDING_PREVIEW_NONE,
          },
        ]),
      );
      const rp2 = makePassEncoder();
      pass.encode(makeCtx(rp2));

      const ghostDesc = createdDescs.find((d) => d.label === 'building-ghost');
      expect(ghostDesc).toBeDefined();
      const target = Array.from(ghostDesc?.fragment?.targets ?? [])[0];
      expect(target?.blend).toEqual({
        color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
        alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
      });
      expect(ghostDesc?.depthStencil).toMatchObject({
        depthWriteEnabled: false,
        depthCompare: 'greater-equal',
      });
      expect(ghostDesc?.fragment?.constants).toEqual({
        BLDG_HAS_AMBIENT: 0,
        BLDG_HAS_WEATHERING: 0,
        BLDG_HAS_BEACON: 0,
      });

      const pipelines = (rp2.setPipeline as ReturnType<typeof vi.fn>).mock.calls.map(
        (c) => (c[0] as { label?: string }).label,
      );
      expect(pipelines).toEqual(['building', 'building-ghost']);
      const drawOffsets = (rp2.drawIndexed as ReturnType<typeof vi.fn>).mock.calls.map(
        (c) => c[4] as number,
      );
      // Two solid parts (slots 0, 1) drawn before two ghost parts (slots 2, 3).
      expect(drawOffsets).toEqual([0, 1, 2, 3]);

      // 3. Option B glass window strip drops solid placed parts while still allowing blocked red ghosts.
      const optBRing = { ...ring, ends: 'caps' as const, bands: 6, circumferenceM: 60_000 };
      pass.setRing(optBRing);
      pass.setBuildingBatch(
        buildBuildingBatchFromItems('opt-b-ghost', [
          { kind: 'stone-wall', ts0: 200, s: 10, u: 0, h: 2.0, yawRad: 0 },
          {
            kind: 'stone-wall',
            ts0: 200,
            s: 10,
            u: 0,
            h: 2.0,
            yawRad: 0,
            preview: BUILDING_PREVIEW_BLOCKED,
          },
        ]),
      );
      const rp3 = makePassEncoder();
      const winCtx = {
        ...makeCtx(rp3, optBRing),
        view: { ts0: 200, s: 0, u: 0, h: 2.5, yaw: 0, pitch: 0, fovRad: 1.1 },
      } as unknown as HifiFrameContext;
      pass.encode(winCtx);
      expect(pass.stats.lastVisibleCount).toBe(1);
      expect(pass.stats.lastDrawCalls).toBe(1);

      // 4. Both WGSL variants declare previewMeta at @location(5).
      for (const code of [BUILDING_SHADER_WGSL, BUILDING_SHADER_F16_WGSL]) {
        expect(code).toContain('@location(5) previewMeta: b_v2');
      }
      pass.destroy();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
