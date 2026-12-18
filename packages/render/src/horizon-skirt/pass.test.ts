import { emptyViewState, type FrameContext, type OverviewData } from '@arcward/core';
import { presets, ringKey, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { SKIRT_HDR_CAP, SKIRT_INDEX_COUNT, SKIRT_UNIFORM_FLOATS } from './geometry.ts';
import {
  buildOverviewSkirtShaderWgsl,
  createOverviewSkirtPass,
  OVERVIEW_SKIRT_SHADER_F16_WGSL,
  OVERVIEW_SKIRT_SHADER_WGSL,
  OverviewSkirtPass,
} from './pass.ts';
import skirtBodyWgsl from './skirt.wgsl?raw';

function makeFullOverview(key: string, width: number, height: number): OverviewData {
  return {
    ringKey: key,
    width,
    height,
    rows: [0, height],
    albedo: new Uint8Array(width * height * 4),
    heights: new Float32Array(width * height),
  };
}

function makeMockGpu(opts?: { failTextureOnCall?: number; failSamplerOnCall?: number }) {
  const g = globalThis as {
    GPUShaderStage?: { VERTEX: number; FRAGMENT: number };
    GPUBufferUsage?: { UNIFORM: number; COPY_DST: number; INDEX?: number };
    GPUTextureUsage?: { TEXTURE_BINDING: number; COPY_DST: number };
  };
  const origStage = g.GPUShaderStage;
  const origBuf = g.GPUBufferUsage;
  const origTex = g.GPUTextureUsage;
  g.GPUShaderStage = { VERTEX: 1, FRAGMENT: 2 };
  g.GPUBufferUsage = { UNIFORM: 1, COPY_DST: 2, INDEX: 16 };
  g.GPUTextureUsage = { TEXTURE_BINDING: 4, COPY_DST: 2 };

  let texCall = 0;
  let samplerCall = 0;
  let writeBufferCalls = 0;
  const liveTextures = new Set<number>();
  const liveBuffers = new Set<number>();
  const destroyedTextures: number[] = [];
  const destroyedBuffers: number[] = [];
  const createdPipelines: string[] = [];

  const device = {
    limits: { maxTextureDimension2D: 8192 },
    queue: {
      writeTexture() {},
      writeBuffer() {
        writeBufferCalls++;
      },
    },
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createShaderModule: () => ({}),
    createRenderPipeline: (desc?: { label?: string }) => {
      const label = desc?.label ?? 'pipeline';
      createdPipelines.push(label);
      return { label };
    },
    createBuffer: (desc?: { size?: number }) => {
      const id = liveBuffers.size + destroyedBuffers.length + 1;
      liveBuffers.add(id);
      const backing = new ArrayBuffer(desc?.size ?? 16);
      return {
        id,
        getMappedRange: () => backing,
        unmap() {},
        destroy() {
          if (liveBuffers.delete(id)) destroyedBuffers.push(id);
        },
      };
    },
    createSampler: () => {
      samplerCall++;
      if (opts?.failSamplerOnCall === samplerCall) {
        throw new Error(`mock OOM createSampler #${samplerCall}`);
      }
      return {};
    },
    createTexture: () => {
      texCall++;
      if (opts?.failTextureOnCall === texCall) {
        throw new Error(`mock OOM createTexture #${texCall}`);
      }
      const id = texCall;
      liveTextures.add(id);
      return {
        createView: () => ({ texId: id }),
        destroy() {
          if (liveTextures.delete(id)) destroyedTextures.push(id);
        },
      };
    },
    createBindGroup: () => ({}),
  } as unknown as GPUDevice;

  return {
    device,
    liveTextures,
    liveBuffers,
    destroyedTextures,
    destroyedBuffers,
    createdPipelines,
    get writeBufferCalls() {
      return writeBufferCalls;
    },
    restore() {
      g.GPUShaderStage = origStage;
      g.GPUBufferUsage = origBuf;
      g.GPUTextureUsage = origTex;
    },
  };
}

describe('OverviewSkirtPass OOM & resize lifecycle (#847)', () => {
  it('destroys uniformBuffer on partial init() failure without leaving live allocations', async () => {
    const spec = ringSpecFromName('amber-hollow', presets.small).spec;
    const gpu = makeMockGpu({ failSamplerOnCall: 1 });
    try {
      const pass = new OverviewSkirtPass();
      await expect(pass.init(gpu.device, spec)).rejects.toThrow(/createSampler #1/);
      expect(gpu.liveBuffers.size).toBe(0);
      expect(gpu.destroyedBuffers).toEqual([1]);
    } finally {
      gpu.restore();
    }
  });

  it('destroys partial albedo texture on resized uploadOverview OOM and preserves live state', async () => {
    const spec = ringSpecFromName('amber-hollow', presets.small).spec;
    const key1 = ringKey(spec);
    const gpu = makeMockGpu({ failTextureOnCall: 5 });
    try {
      const pass = new OverviewSkirtPass();
      expect(pass.prepassBackground).toBe(true);
      await pass.init(gpu.device, spec);

      // Initial 64x16 overview succeeds (fallback probe #1, overview textures #2 and #3).
      pass.uploadOverview(makeFullOverview(key1, 64, 16));
      expect(pass.ready).toBe(true);
      expect(gpu.liveTextures).toEqual(new Set([1, 2, 3]));

      // Resized 128x32 overview creates albedo (#4) then throws OOM on heights (#5):
      // #4 must be destroyed cleanly while #1..#3 stay alive (no stale destroyed views).
      expect(() => pass.uploadOverview(makeFullOverview(key1, 128, 32))).toThrow(
        /createTexture #5/,
      );
      expect(gpu.liveTextures).toEqual(new Set([1, 2, 3]));
      expect(gpu.destroyedTextures).toEqual([4]);

      pass.destroy();
      expect(gpu.liveTextures.size).toBe(0);
      expect(gpu.liveBuffers.size).toBe(0);
    } finally {
      gpu.restore();
    }
  });

  it('coalesces into sharedColorPass on M1.5 prepass frames with zero beginRenderPass calls (#1090)', async () => {
    const spec = ringSpecFromName('amber-hollow', presets.small).spec;
    const key1 = ringKey(spec);
    const gpu = makeMockGpu();
    try {
      const pass = new OverviewSkirtPass();
      expect(pass.prepassBackground).toBe(true);
      await pass.init(gpu.device, spec);
      pass.uploadOverview(makeFullOverview(key1, 64, 16));

      const prepassDraws: Array<{ pipeline: string; indexFormat?: string; count: number }> = [];
      const sharedCalls: string[] = [];
      let beginRenderPassCount = 0;
      const openedDescriptors: GPURenderPassDescriptor[] = [];

      const prepassEncoder = {
        setPipeline(p: { label: string }) {
          prepassDraws.push({ pipeline: p.label, count: 0 });
        },
        setBindGroup() {},
        setIndexBuffer(_buf: GPUBuffer, format: string) {
          const last = prepassDraws[prepassDraws.length - 1];
          if (last) last.indexFormat = format;
        },
        drawIndexed(count: number) {
          const last = prepassDraws[prepassDraws.length - 1];
          if (last) last.count = count;
        },
        draw(count: number) {
          const last = prepassDraws[prepassDraws.length - 1];
          if (last) last.count = count;
        },
      } as unknown as GPURenderPassEncoder;

      const sharedEncoder = {
        setViewport(x: number, y: number, w: number, h: number) {
          sharedCalls.push(`vp:${x},${y},${w},${h}`);
        },
        setScissorRect(x: number, y: number, w: number, h: number) {
          sharedCalls.push(`sc:${x},${y},${w},${h}`);
        },
        setPipeline(p: { label: string }) {
          sharedCalls.push(`pipe:${p.label}`);
        },
        setBindGroup() {
          sharedCalls.push('bg');
        },
        setIndexBuffer(_buf: GPUBuffer, format: string) {
          sharedCalls.push(`idx:${format}`);
        },
        drawIndexed(count: number) {
          sharedCalls.push(`drawIndexed:${count}`);
        },
        draw(count: number) {
          sharedCalls.push(`draw:${count}`);
        },
        end() {
          sharedCalls.push('end');
        },
      } as unknown as GPURenderPassEncoder;

      const makeCtx = (extra?: Partial<HifiFrameContext>): HifiFrameContext =>
        ({
          device: gpu.device,
          encoder: {
            beginRenderPass(desc: GPURenderPassDescriptor) {
              beginRenderPassCount++;
              openedDescriptors.push(desc);
              return {
                setPipeline() {},
                setBindGroup() {},
                setIndexBuffer() {},
                drawIndexed() {},
                draw() {},
                end() {},
              };
            },
          } as unknown as GPUCommandEncoder,
          colorView: {} as GPUTextureView,
          depthView: {} as GPUTextureView,
          frameUniforms: {} as GPUBuffer,
          view: { ...emptyViewState(), h: 200 },
          origin: { absS: 0, u: 0, h: 200 },
          ring: spec,
          timeS: 0,
          quality: 'high',
          width: 1440,
          height: 900,
          frameSeq: 7,
          ...extra,
        }) as unknown as HifiFrameContext;

      // 1. M1.5 prepass + coalesced equal-depth encode shares one writeBuffer and opens 0 passes.
      const hifiCtx = makeCtx({
        prepassRan: true,
        sharedColorPass: { encoder: sharedEncoder, hasDepth: true },
      });
      pass.preparePrepass(hifiCtx);
      expect(pass.hasPrepassWork).toBe(true);
      pass.prepass(hifiCtx, prepassEncoder);
      expect(prepassDraws).toEqual([
        {
          pipeline: 'horizon-skirt pipeline.prepass',
          indexFormat: 'uint16',
          count: SKIRT_INDEX_COUNT,
        },
      ]);
      pass.encode(hifiCtx);
      expect(beginRenderPassCount).toBe(0);
      expect(gpu.writeBufferCalls).toBe(1);
      expect(sharedCalls).toEqual([
        'vp:0,0,1440,900',
        'sc:0,0,1440,900',
        'pipe:horizon-skirt pipeline.equal',
        'bg',
        'idx:uint16',
        `drawIndexed:${SKIRT_INDEX_COUNT}`,
      ]);

      // 2. prepassRan without sharedColorPass (or depthless shared pass) opens depthReadOnly pass.
      const readOnlyCtx = makeCtx({
        frameSeq: 8,
        prepassRan: true,
        sharedColorPass: { encoder: sharedEncoder, hasDepth: false },
      });
      pass.encode(readOnlyCtx);
      expect(beginRenderPassCount).toBe(1);
      expect(openedDescriptors[0]?.label).toBe('horizon-skirt.equal');
      expect(openedDescriptors[0]?.depthStencilAttachment?.depthReadOnly).toBe(true);

      // 3. M1 fallback (prepassRan false) opens writable-depth pass even if sharedColorPass exists.
      const m1Ctx: FrameContext = makeCtx({
        frameSeq: 9,
        prepassRan: false,
        sharedColorPass: { encoder: sharedEncoder, hasDepth: true },
      });
      pass.encode(m1Ctx);
      expect(beginRenderPassCount).toBe(2);
      expect(openedDescriptors[1]?.label).toBe('horizon-skirt');
      expect(openedDescriptors[1]?.depthStencilAttachment?.depthStoreOp).toBe('store');

      pass.destroy();
    } finally {
      gpu.restore();
    }
  });

  it('uses targets.internalWidth/Height (with independent fallback) for TAA dynres sharedColorPass viewport/scissor (#1784)', async () => {
    const spec = ringSpecFromName('amber-hollow', presets.small).spec;
    const key1 = ringKey(spec);
    const gpu = makeMockGpu();
    try {
      const pass = new OverviewSkirtPass();
      await pass.init(gpu.device, spec);
      pass.uploadOverview(makeFullOverview(key1, 64, 16));

      const calls: string[] = [];
      const sharedEncoder = {
        setViewport(x: number, y: number, w: number, h: number) {
          calls.push(`vp:${x},${y},${w},${h}`);
        },
        setScissorRect(x: number, y: number, w: number, h: number) {
          calls.push(`sc:${x},${y},${w},${h}`);
        },
        setPipeline() {},
        setBindGroup() {},
        draw() {},
      } as unknown as GPURenderPassEncoder;

      const baseCtx = {
        device: gpu.device,
        encoder: {
          beginRenderPass() {
            throw new Error('should coalesce into sharedColorPass');
          },
        } as unknown as GPUCommandEncoder,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        frameUniforms: {} as GPUBuffer,
        view: { ...emptyViewState(), h: 200 },
        origin: { absS: 0, u: 0, h: 200 },
        ring: spec,
        timeS: 0,
        quality: 'high' as const,
        width: 1920,
        height: 1080,
        prepassRan: true,
        sharedColorPass: { encoder: sharedEncoder, hasDepth: true },
      };

      // Full internal targets under 2x TAA dynamic resolution (960x540 vs 1920x1080 output).
      pass.encode({
        ...baseCtx,
        frameSeq: 1,
        targets: { internalWidth: 960, internalHeight: 540 },
      } as unknown as HifiFrameContext);
      expect(calls).toEqual(['vp:0,0,960,540', 'sc:0,0,960,540']);

      // Partial targets: valid internalWidth + invalid internalHeight falls back independently.
      calls.length = 0;
      pass.encode({
        ...baseCtx,
        frameSeq: 2,
        targets: { internalWidth: 1280, internalHeight: Number.NaN },
      } as unknown as HifiFrameContext);
      expect(calls).toEqual(['vp:0,0,1280,1080', 'sc:0,0,1280,1080']);

      pass.destroy();
    } finally {
      gpu.restore();
    }
  });

  it('clears attachment views when beginRenderPass or pass.end throws (#1784)', async () => {
    const spec = ringSpecFromName('amber-hollow', presets.small).spec;
    const key1 = ringKey(spec);
    const gpu = makeMockGpu();
    try {
      const pass = new OverviewSkirtPass();
      await pass.init(gpu.device, spec);
      pass.uploadOverview(makeFullOverview(key1, 64, 16));

      const capturedDescs: GPURenderPassDescriptor[] = [];
      const makeCtx = (
        mode: 'begin-throws' | 'end-throws',
        prepassRan: boolean,
      ): HifiFrameContext =>
        ({
          device: gpu.device,
          encoder: {
            beginRenderPass(desc: GPURenderPassDescriptor) {
              capturedDescs.push(desc);
              if (mode === 'begin-throws') {
                throw new Error('beginRenderPass boom');
              }
              return {
                setPipeline() {},
                setBindGroup() {},
                draw() {},
                end() {
                  throw new Error('pass.end boom');
                },
              };
            },
          } as unknown as GPUCommandEncoder,
          colorView: { tag: 'color' } as unknown as GPUTextureView,
          depthView: { tag: 'depth' } as unknown as GPUTextureView,
          frameUniforms: {} as GPUBuffer,
          view: { ...emptyViewState(), h: 200 },
          origin: { absS: 0, u: 0, h: 200 },
          ring: spec,
          timeS: 0,
          quality: 'high',
          width: 640,
          height: 360,
          prepassRan,
        }) as unknown as HifiFrameContext;

      // 1. beginRenderPass throws on writable-depth path.
      expect(() => pass.encode(makeCtx('begin-throws', false))).toThrow(/beginRenderPass boom/);
      const desc0 = capturedDescs[0];
      const colorAtt = Array.from(desc0?.colorAttachments ?? [])[0];
      expect(colorAtt?.view).toBeUndefined();
      expect(desc0?.depthStencilAttachment?.view).toBeUndefined();

      // 2. pass.end throws on depthReadOnly path.
      expect(() => pass.encode(makeCtx('end-throws', true))).toThrow(/pass\.end boom/);
      const desc1 = capturedDescs[1];
      const colorAttEq = Array.from(desc1?.colorAttachments ?? [])[0];
      expect(colorAttEq?.view).toBeUndefined();
      expect(desc1?.depthStencilAttachment?.view).toBeUndefined();

      pass.destroy();
    } finally {
      gpu.restore();
    }
  });

  it('commits ready only after mip writes succeed and isolates throwing destroy() calls (#1784)', async () => {
    const spec = ringSpecFromName('amber-hollow', presets.small).spec;
    const key1 = ringKey(spec);
    const gpu = makeMockGpu();
    try {
      const pass = new OverviewSkirtPass();
      await pass.init(gpu.device, spec);

      // Fail on the 3rd writeTexture call (first mip upload after albedo+heights mip 0).
      let writes = 0;
      const origWriteTexture = gpu.device.queue.writeTexture;
      gpu.device.queue.writeTexture = () => {
        writes++;
        if (writes === 3) throw new Error('mock mip writeTexture failure');
      };
      expect(() => pass.uploadOverview(makeFullOverview(key1, 64, 16))).toThrow(
        /mip writeTexture failure/,
      );
      expect(pass.ready).toBe(false);

      // Restore writeTexture and complete upload cleanly.
      gpu.device.queue.writeTexture = origWriteTexture;
      pass.uploadOverview(makeFullOverview(key1, 64, 16));
      expect(pass.ready).toBe(true);

      // Throwing buffer/texture destroy() must not prevent remaining resources from being destroyed.
      const destroyed: string[] = [];
      const throwingDevice = {
        ...gpu.device,
        createBuffer: () => ({
          destroy() {
            destroyed.push('buf');
            throw new Error('lost device buf destroy');
          },
        }),
        createTexture: (desc?: { label?: string }) => ({
          createView: () => ({}),
          destroy() {
            destroyed.push(desc?.label ?? 'tex');
            throw new Error('lost device tex destroy');
          },
        }),
      } as unknown as GPUDevice;
      const pass2 = new OverviewSkirtPass();
      await pass2.init(throwingDevice, spec);
      pass2.uploadOverview(makeFullOverview(key1, 32, 8));
      expect(() => pass2.destroy()).not.toThrow();
      expect(destroyed).toEqual([
        'ocean-probe.fallback',
        'buf',
        'buf',
        'horizon-skirt overview albedo',
        'horizon-skirt overview heights',
      ]);

      pass.destroy();
    } finally {
      gpu.restore();
    }
  });

  it('guards skirt.wgsl against pow(0, y), unguarded cylCosSin normalize(), and inverted clamp bounds (#1784)', () => {
    expect(skirtBodyWgsl).toContain('fn skirtSafeNormalize(');
    expect(skirtBodyWgsl).toContain('inverseSqrt(max(len2, 1e-12))');
    expect(skirtBodyWgsl).not.toContain('pow(');
    expect(OVERVIEW_SKIRT_SHADER_WGSL).toContain(
      'select(0.0, exp2(log2(max(omr, 1e-4)) * 2.2), omr > 1e-4)',
    );
    expect(skirtBodyWgsl).toContain('fn skirtClampHdr(');
    expect(skirtBodyWgsl).not.toMatch(/\b([A-Za-z0-9_.]+)\s*==\s*\1\b/);
    expect(skirtBodyWgsl).toContain('(rgb >= vec3<f32>(0.0)) & (rgb <= vec3<f32>(1e20))');
    expect(skirtBodyWgsl).toContain('(rawSun >= vec3<f32>(0.0)) & (rawSun <= vec3<f32>(1e12))');
    expect(skirtBodyWgsl).toContain('skvec3(min(sunCol, vec3<f32>(16.0)))');
    expect(OVERVIEW_SKIRT_SHADER_WGSL).not.toContain('pow(');
    expect(OVERVIEW_SKIRT_SHADER_F16_WGSL).not.toContain('pow(');
    expect(OVERVIEW_SKIRT_SHADER_F16_WGSL.startsWith('enable f16;\n')).toBe(true);
    expect(OVERVIEW_SKIRT_SHADER_F16_WGSL).toContain('alias skf16 = f16;');
    expect(OVERVIEW_SKIRT_SHADER_F16_WGSL).toContain('alias skvec3 = vec3<f16>;');
    expect(OVERVIEW_SKIRT_SHADER_F16_WGSL).toBe(buildOverviewSkirtShaderWgsl(true));
    expect(SKIRT_HDR_CAP).toBe(8);
    expect(skirtBodyWgsl).toContain('let maxMip = max(skirt.tex.z, 0.0);');
    expect(skirtBodyWgsl).toContain('let uLo = min(skirt.cam.z, skirt.cam.w);');
    expect(skirtBodyWgsl).toContain('let stride = ANGULAR_SEGS + 1u;');
    expect(skirtBodyWgsl).toContain('fn skirtVertexSlopes(');
  });

  it('guards nullish OverviewData and nullish ctx.view cleanly without throwing', async () => {
    const spec = ringSpecFromName('amber-hollow', presets.small).spec;
    const key1 = ringKey(spec);
    const gpu = makeMockGpu();
    try {
      const pass = new OverviewSkirtPass();
      await pass.init(gpu.device, spec);
      expect(() => pass.uploadOverview(null as never)).not.toThrow();
      expect(pass.ready).toBe(false);

      pass.uploadOverview(makeFullOverview(key1, 32, 8));
      expect(pass.ready).toBe(true);
      expect(() => pass.encode(null as never)).not.toThrow();
      expect(() => pass.encode({ ring: spec, view: null } as never)).not.toThrow();
      pass.destroy();
    } finally {
      gpu.restore();
    }
  });

  it('lazily specializes pipelines for air/water masks, cancels stale async compiles on destroy(), and falls back on rejection', async () => {
    const spec = ringSpecFromName('amber-hollow', presets.small).spec;
    const vacuumSpec = {
      ...spec,
      atmosphere: { ...spec.atmosphere, density: 0 },
    };
    const key1 = ringKey(spec);
    const gpu = makeMockGpu();
    try {
      const asyncCalls: Array<{
        label?: string;
        vertexConstants?: Record<string, number>;
        constants?: Record<string, number>;
        resolve: (p: { label: string }) => void;
        reject: (e: Error) => void;
      }> = [];
      (gpu.device as unknown as Record<string, unknown>).createRenderPipelineAsync = (desc: {
        label?: string;
        vertex?: { constants?: Record<string, number> };
        fragment?: { constants?: Record<string, number> };
      }) =>
        new Promise((resolve, reject) => {
          asyncCalls.push({
            label: desc.label,
            vertexConstants: desc.vertex?.constants,
            constants: desc.fragment?.constants,
            resolve,
            reject,
          });
        });

      const pass = new OverviewSkirtPass();
      const initP = pass.init(gpu.device, spec);
      expect(asyncCalls).toHaveLength(3);
      for (const call of asyncCalls.splice(0)) call.resolve({ label: call.label ?? '' });
      await initP;
      // Land-only overview (alpha === 0 everywhere -> SKIRT_HAS_WATER = 0)
      pass.uploadOverview(makeFullOverview(key1, 32, 8));

      const usedPipelines: string[] = [];
      const makeCtx = (rSpec: typeof spec, seq: number, prepassRan = false): HifiFrameContext =>
        ({
          device: gpu.device,
          encoder: {
            beginRenderPass() {
              return {
                setPipeline(p: { label: string }) {
                  usedPipelines.push(p.label);
                },
                setBindGroup() {},
                setIndexBuffer() {},
                drawIndexed() {},
                draw() {},
                end() {},
              };
            },
          } as unknown as GPUCommandEncoder,
          colorView: {} as GPUTextureView,
          depthView: {} as GPUTextureView,
          frameUniforms: {} as GPUBuffer,
          view: { ...emptyViewState(), h: 200 },
          origin: { absS: 0, u: 0, h: 200 },
          ring: rSpec,
          timeS: 0,
          quality: 'high',
          width: 640,
          height: 360,
          frameSeq: seq,
          prepassRan,
        }) as unknown as HifiFrameContext;

      const prepassEnc = {
        setPipeline(p: { label: string }) {
          usedPipelines.push(p.label);
        },
        setBindGroup() {},
        setIndexBuffer() {},
        drawIndexed() {},
        draw() {},
      } as unknown as GPURenderPassEncoder;

      // First frame uses baseline while async specialized compiles launch.
      pass.prepass(makeCtx(spec, 1), prepassEnc);
      pass.encode(makeCtx(spec, 2, true));
      expect(usedPipelines).toEqual([
        'horizon-skirt pipeline.prepass',
        'horizon-skirt pipeline.equal',
      ]);
      expect(asyncCalls.length).toBe(3);
      expect(asyncCalls[0]?.constants).toEqual({
        SKIRT_USE_SPEC: 1,
        SKIRT_HAS_WATER: 0,
        SKIRT_ALLOW_DISCARD: 0,
      });
      expect(asyncCalls[0]?.vertexConstants).toMatchObject({
        SKIRT_USE_SPEC: 1,
        SKIRT_HAS_WATER: 0,
      });
      expect(asyncCalls[1]?.constants).toEqual({
        SKIRT_USE_SPEC: 1,
        SKIRT_HAS_AIR: 1,
        SKIRT_HAS_WATER: 0,
      });
      expect(asyncCalls[2]?.constants).toEqual({
        SKIRT_USE_SPEC: 1,
        SKIRT_HAS_AIR: 1,
        SKIRT_HAS_WATER: 0,
        SKIRT_ALLOW_DISCARD: 0,
      });
      expect(asyncCalls[1]?.vertexConstants?.SKIRT_HAS_AIR).toBeUndefined();

      for (const c of asyncCalls) c.resolve({ label: c.label ?? 'spec' });
      await Promise.resolve();
      await Promise.resolve();

      // Next frame swaps seamlessly to cached specialized pipelines.
      usedPipelines.length = 0;
      pass.prepass(makeCtx(spec, 3), prepassEnc);
      pass.encode(makeCtx(spec, 4, true));
      expect(usedPipelines).toEqual([
        'horizon-skirt pipeline.prepass.spec(0)',
        'horizon-skirt pipeline.equal.spec(2)',
      ]);

      // Rejection on vacuum variant keeps baseline without unhandled rejection.
      const beforeReject = asyncCalls.length;
      pass.encode(makeCtx(vacuumSpec, 5, false));
      expect(asyncCalls.length).toBe(beforeReject + 2);
      for (const c of asyncCalls.slice(beforeReject)) c.reject(new Error('mock compile error'));
      await Promise.resolve();
      await Promise.resolve();
      usedPipelines.length = 0;
      pass.encode(makeCtx(vacuumSpec, 6, false));
      expect(usedPipelines).toEqual(['horizon-skirt pipeline']);

      // Stale in-flight async completion after destroy() is discarded.
      const beforeStale = asyncCalls.length;
      pass.encode(makeCtx(vacuumSpec, 7, false));
      pass.destroy();
      for (const c of asyncCalls.slice(beforeStale)) c.resolve({ label: 'stale-spec' });
      await Promise.resolve();
      await Promise.resolve();
    } finally {
      gpu.restore();
    }
  });

  it('derives terrain-aware inner radius and near floor clamp from resident TerrainPass on ctx.passes', async () => {
    const gpu = makeMockGpu();
    try {
      const pass = new OverviewSkirtPass();
      const spec = ringSpecFromName('delvor-furraszen', presets.small).spec;
      await pass.init(gpu.device, spec);
      pass.uploadOverview(makeFullOverview(ringKey(spec), 64, 16));

      let drawnTiles = 0;
      let selectedTiles = 200;
      let residentRadiusM = 0;
      const mockTerrain = {
        name: 'terrain',
        order: 200,
        get stats() {
          return { selectedTiles, drawnTiles, residentTiles: drawnTiles };
        },
        sampleResidentHeight(_ts0: number, sOffsetM: number, uM: number): number | null {
          const dist = Math.hypot(sOffsetM, uM);
          if (dist > residentRadiusM) return null;
          return dist > 1000 ? -17 : 22;
        },
      };

      const prepassEnc = {
        setPipeline() {},
        setBindGroup() {},
        setIndexBuffer() {},
        drawIndexed() {},
        draw() {},
      } as unknown as GPURenderPassEncoder;

      const makeCtx = (seq: number) =>
        ({
          device: gpu.device,
          encoder: {
            beginRenderPass() {
              return {
                setViewport() {},
                setScissorRect() {},
                setPipeline() {},
                setBindGroup() {},
                setIndexBuffer() {},
                drawIndexed() {},
                draw() {},
                end() {},
              };
            },
          },
          colorView: {},
          depthView: {},
          frameUniforms: {},
          view: { ts0: 0, s: 0, u: 0, h: 229, yaw: 0.25, pitch: -0.2, fovRad: 1.1 },
          origin: { absS: 0, u: 0, h: 229 },
          ring: spec,
          timeS: 0,
          quality: 'high',
          width: 1280,
          height: 720,
          frameSeq: seq,
          prepassRan: false,
          passes: [mockTerrain],
        }) as unknown as Parameters<OverviewSkirtPass['encode']>[0];

      // 1. Cold frame 0: TerrainPass draws 0 tiles during preparePrepass, then streams in before prepass Phase (d).
      const ctx1 = makeCtx(1);
      pass.preparePrepass(ctx1);
      expect(pass.lastTerrainOcclusion).toBeNull();
      const writesBeforePhaseD = gpu.writeBufferCalls;

      // Simulate TerrainPass.prepass() populating 200/200 tiles out to 14 km before Phase (d).
      drawnTiles = 200;
      residentRadiusM = 15_000;
      pass.prepass(ctx1, prepassEnc);
      expect(gpu.writeBufferCalls).toBe(writesBeforePhaseD + 1);
      expect(pass.lastTerrainOcclusion).toEqual({
        innerMinM: 14_000,
        nearFloorH: -267,
        nearReleaseM: 24_000,
      });

      // Reused prepass encode() must preserve lastTerrainOcclusion (not wipe it on prepass frames).
      (ctx1 as unknown as { prepassRan: boolean }).prepassRan = true;
      pass.encode(ctx1);
      expect(pass.lastTerrainOcclusion).toEqual({
        innerMinM: 14_000,
        nearFloorH: -267,
        nearReleaseM: 24_000,
      });

      // 2. Steady state next frame: bit-exact dedup skips redundant uniform writeBuffer (0 bytes).
      const writesBeforeSteady = gpu.writeBufferCalls;
      const ctx2 = makeCtx(2);
      pass.preparePrepass(ctx2);
      pass.prepass(ctx2, prepassEnc);
      expect(gpu.writeBufferCalls).toBe(writesBeforeSteady);
      expect(pass.lastUploadedBytes).toBe(0);

      // 3. Mid-streaming (drawn < selected, resident only to 1.5 km): pulls innerMinM back to cover gaps
      //    while still clamping strictly below sea level (-150 m) and refFloorH - 120 even on a +220 m ridge.
      drawnTiles = 80;
      selectedTiles = 200;
      residentRadiusM = 1_600;
      pass.encode(makeCtx(3));
      expect(pass.lastTerrainOcclusion).toEqual({
        innerMinM: 1500 * 0.85,
        nearFloorH: -167,
        nearReleaseM: 4_000,
      });

      // High-ridge mid-streaming (+220 m hilltops arrive before 0 m lake): nearFloorH stays <= -150 m.
      mockTerrain.sampleResidentHeight = (_ts0: number, sOffsetM: number, uM: number) =>
        Math.hypot(sOffsetM, uM) <= 1_600 ? 220 : null;
      pass.encode(makeCtx(4));
      expect(pass.lastTerrainOcclusion).toEqual({
        innerMinM: 1500 * 0.85,
        nearFloorH: -150,
        nearReleaseM: 4_000,
      });

      pass.destroy();
      expect(pass.lastTerrainOcclusion).toBeNull();
    } finally {
      gpu.restore();
    }
  });

  it('tracks shader-f16 usingF16, reducedMotion, safe numeric WebGPU bitflags, and waitForPendingPipelines()', async () => {
    const spec = ringSpecFromName('delvor-furraszen', presets.small).spec;
    let releaseSpec: () => void = () => {};
    let pendingCount = 0;
    const modules: Array<{ label?: string; code: string }> = [];
    const device = {
      features: new Set<string>(['shader-f16']),
      queue: { writeBuffer() {}, writeTexture() {} },
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createShaderModule: (desc: GPUShaderModuleDescriptor) => {
        modules.push({ label: desc.label, code: desc.code });
        return {};
      },
      createRenderPipeline: () => ({}),
      createRenderPipelineAsync: () =>
        new Promise((resolve) => {
          pendingCount++;
          const prev = releaseSpec;
          releaseSpec = () => {
            prev();
            resolve({});
          };
        }),
      createBuffer: () => ({ destroy() {} }),
      createTexture: () => ({ createView: () => ({}), destroy() {} }),
      createSampler: () => ({}),
      createBindGroup: () => ({}),
    } as unknown as GPUDevice;

    // Works in Node without global GPUShaderStage / GPUBufferUsage / GPUTextureUsage stubs.
    const pass = createOverviewSkirtPass({ reducedMotion: true });
    expect(pass.reducedMotion).toBe(true);
    expect(pass.usingF16).toBe(false);
    expect(pass.pendingSpecializedPipelineCount).toBe(0);
    const initP = pass.init(device, spec);
    expect(pendingCount).toBe(3);
    releaseSpec();
    releaseSpec = () => {};
    pendingCount = 0;
    await initP;
    expect(pass.usingF16).toBe(true);
    expect(
      modules.some(
        (m) => m.label === 'horizon-skirt wgsl.f16' && m.code === OVERVIEW_SKIRT_SHADER_F16_WGSL,
      ),
    ).toBe(true);

    pass.uploadOverview(makeFullOverview(ringKey(spec), 64, 16));
    const ctx = {
      device,
      encoder: {
        beginRenderPass: () => ({
          setViewport() {},
          setScissorRect() {},
          setPipeline() {},
          setBindGroup() {},
          setIndexBuffer() {},
          drawIndexed() {},
          draw() {},
          end() {},
        }),
      } as unknown as GPUCommandEncoder,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      view: { ...emptyViewState(), h: 200 },
      origin: { absS: 0, u: 0, h: 200 },
      ring: spec,
      timeS: 0,
      quality: 'high' as const,
      width: 128,
      height: 72,
    } as FrameContext;

    pass.encode(ctx);
    expect(pendingCount).toBe(2);
    expect(pass.pendingSpecializedPipelineCount).toBe(1);
    const waitP = pass.waitForPendingPipelines();
    releaseSpec();
    await waitP;
    expect(pass.pendingSpecializedPipelineCount).toBe(0);

    pass.setReducedMotion(false);
    expect(pass.reducedMotion).toBe(false);
    pass.destroy();
    expect(pass.usingF16).toBe(false);
    expect(pass.pendingSpecializedPipelineCount).toBe(0);
  });

  it('guards missing frameUniforms or invalid standalone encoders before writeBuffer and coalesces without standalone views', async () => {
    const spec = ringSpecFromName('amber-hollow', presets.small).spec;
    const key = ringKey(spec);
    const gpu = makeMockGpu();
    try {
      const pass = new OverviewSkirtPass();
      await pass.init(gpu.device, spec);
      pass.uploadOverview(makeFullOverview(key, 32, 8));

      const sharedDraw = [] as number[];
      const sharedEncoder = {
        setViewport() {},
        setScissorRect() {},
        setPipeline() {},
        setBindGroup() {},
        setIndexBuffer() {},
        drawIndexed(n: number) {
          sharedDraw.push(n);
        },
        draw(n: number) {
          sharedDraw.push(n);
        },
      } as unknown as GPURenderPassEncoder;

      const base = {
        device: gpu.device,
        encoder: { beginRenderPass: () => sharedEncoder } as unknown as GPUCommandEncoder,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        frameUniforms: {} as GPUBuffer,
        view: { ...emptyViewState(), h: 200 },
        origin: { absS: 0, u: 0, h: 200 },
        ring: spec,
        timeS: 0,
        quality: 'high',
        width: 1280,
        height: 720,
      } as unknown as HifiFrameContext;

      pass.encode({ ...base, frameUniforms: undefined as unknown as GPUBuffer });
      pass.encode({ ...base, colorView: undefined as unknown as GPUTextureView });
      pass.encode({ ...base, encoder: {} as unknown as GPUCommandEncoder });
      expect(gpu.writeBufferCalls).toBe(0);

      pass.encode({
        ...base,
        colorView: undefined as unknown as GPUTextureView,
        depthView: undefined as unknown as GPUTextureView,
        prepassRan: true,
        sharedColorPass: { encoder: sharedEncoder, hasDepth: true },
      } as unknown as HifiFrameContext);
      expect(gpu.writeBufferCalls).toBe(1);
      expect(pass.lastUploadedBytes).toBeGreaterThan(0);
      expect(sharedDraw).toEqual([SKIRT_INDEX_COUNT]);
      pass.destroy();
      expect(pass.lastUploadedBytes).toBe(0);
      expect(pass.lastUsedF16).toBe(false);
    } finally {
      gpu.restore();
    }
  });

  it('falls back from shader-f16 to f32 if f16 pipeline creation throws', async () => {
    const spec = ringSpecFromName('amber-hollow', presets.small).spec;
    const shaderLabels: string[] = [];
    const device = {
      features: new Set<string>(['shader-f16']),
      limits: { maxTextureDimension2D: 8192 },
      queue: { writeBuffer() {}, writeTexture() {} },
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createShaderModule: (desc: GPUShaderModuleDescriptor) => {
        shaderLabels.push(desc.label ?? '');
        return { label: desc.label };
      },
      createRenderPipeline: (desc: GPURenderPipelineDescriptor) => {
        const lbl = (desc.vertex?.module as unknown as { label?: string })?.label ?? '';
        if (lbl.endsWith('.f16')) {
          throw new Error('simulated f16 compile rejection');
        }
        return {} as GPURenderPipeline;
      },
      createBuffer: () => ({
        getMappedRange: () => new ArrayBuffer(SKIRT_INDEX_COUNT * 2),
        unmap() {},
        destroy() {},
      }),
      createSampler: () => ({}),
      createTexture: () => ({ createView: () => ({}), destroy() {} }),
      createBindGroup: () => ({}),
    } as unknown as GPUDevice;

    const pass = new OverviewSkirtPass();
    await pass.init(device, spec);
    expect(pass.usingF16).toBe(false);
    expect(pass.lastUsedF16).toBe(false);
    expect(shaderLabels).toContain('horizon-skirt wgsl.f16');
    expect(shaderLabels).toContain('horizon-skirt wgsl');
    expect(OVERVIEW_SKIRT_SHADER_WGSL).toContain(
      'let pBias = vec2<f32>(0.5 + frame.jitter.x * 0.5, 0.5 - frame.jitter.y * 0.5);',
    );
    expect(OVERVIEW_SKIRT_SHADER_F16_WGSL).toContain('let pBias = vec2<f32>');
    pass.destroy();
  });

  it('executes skirt fsPrepass octEncode and fs lighting/Fresnel blends in FTZ-safe skf16/skvec3 (#736)', () => {
    for (const wgsl of [OVERVIEW_SKIRT_SHADER_WGSL, OVERVIEW_SKIRT_SHADER_F16_WGSL]) {
      expect(wgsl).toContain('fn skirtOctEncodeH(n: skvec3) -> vec2<skf16> {');
      expect(wgsl).toContain('fn skirtWorldNormalFromSlopesH(');
      expect(wgsl).toContain(
        'let sunColLitH = skvec3(sunCol * select(1.0, 1024.0 / max(sunPeak, 1024.0), sunPeak > 1024.0));',
      );
      expect(wgsl).toContain('let unifiedOcean = evaluateUnifiedOceanSurface(');
      expect(wgsl).toContain('return vec4<f32>(skirtClampHdr(vec3<f32>(colourH)), 1.0);');
    }

    const roundF16 = (x: number): number => {
      if (!Number.isFinite(x) || x === 0) return x;
      const sign = x < 0 ? -1 : 1;
      const ax = Math.abs(x);
      if (ax > 65504) return sign * Number.POSITIVE_INFINITY;
      if (ax < 2 ** -24) return sign * 0;
      const exp = Math.max(-14, Math.floor(Math.log2(ax)));
      const scale = 2 ** (10 - exp);
      const scaled = ax * scale;
      const fl = Math.floor(scaled);
      const frac = scaled - fl;
      const rounded = frac > 0.5 || (frac === 0.5 && fl % 2 === 1) ? fl + 1 : fl;
      const out = rounded / scale;
      return out > 65504 ? sign * Number.POSITIVE_INFINITY : sign * out;
    };
    const hFtz = (x: number): number => {
      const y = roundF16(x);
      return Math.abs(y) < 2 ** -14 ? 0 : y;
    };

    const octDecode = (ex: number, ey: number): [number, number, number] => {
      let x = ex * 2 - 1;
      let y = ey * 2 - 1;
      const z = 1 - Math.abs(x) - Math.abs(y);
      if (z < 0) {
        const ox = x;
        x = (1 - Math.abs(y)) * (ox >= 0 ? 1 : -1);
        y = (1 - Math.abs(ox)) * (y >= 0 ? 1 : -1);
      }
      const inv = 1 / Math.hypot(x, y, z);
      return [x * inv, y * inv, z * inv];
    };

    for (const h of [roundF16, hFtz]) {
      // 1. Octahedral encoding stays finite and round-trips to the exact unit normal within 0.002 across full cylinder sweep (incl. south pole theta=PI).
      let maxOctErr = 0;
      for (let i = 0; i < 32; i++) {
        const theta = (i / 32) * Math.PI * 2;
        const nx = -Math.sin(theta);
        const nz = Math.cos(theta);
        const nxH = h(nx);
        const nzH = h(nz);
        const invL1H = h(h(1) / Math.max(h(Math.abs(nxH) + Math.abs(nzH)), h(1e-4)));
        let pxH = h(nxH * invL1H);
        let pyH = h(0);
        if (nzH < 0) {
          const ox = pxH;
          pxH = h(h(h(1) - Math.abs(pyH)) * (ox >= 0 ? h(1) : h(-1)));
          pyH = h(h(h(1) - Math.abs(ox)) * (pyH >= 0 ? h(1) : h(-1)));
        }
        const encX = Math.min(1, Math.max(0, h(h(pxH * h(0.5)) + h(0.5))));
        const encY = Math.min(1, Math.max(0, h(h(pyH * h(0.5)) + h(0.5))));
        expect(Number.isFinite(encX) && Number.isFinite(encY)).toBe(true);
        const [dx, dy, dz] = octDecode(encX, encY);
        const err = Math.hypot(dx - nx, dy, dz - nz);
        maxOctErr = Math.max(maxOctErr, err);
      }
      expect(maxOctErr).toBeLessThan(0.002);

      // 2. Schlick Fresnel & land+glint radiance stay finite and < 0.003 diff from f32.
      let maxFrenErr = 0;
      for (const ndotv of [0.001, 0.05, 0.25, 0.6, 1.0]) {
        const om32 = 1 - ndotv;
        const ref = 0.02 + 0.98 * om32 ** 5;
        const omH = h(h(1) - h(ndotv));
        const om2 = h(omH * omH);
        const got = h(h(0.02) + h(h(0.98) * h(h(om2 * om2) * omH)));
        expect(Number.isFinite(got)).toBe(true);
        maxFrenErr = Math.max(maxFrenErr, Math.abs(ref - got));
      }
      expect(maxFrenErr).toBeLessThan(0.003);

      // Worst-case clamped sunColLitH (1024) + glint (4.0) stays far below 65504.
      const worstLit = h(h(1024) * h(1.1)) + h(h(1024) * h(4.0));
      expect(Number.isFinite(worstLit)).toBe(true);
      expect(worstLit).toBeLessThan(8192);
    }
  });

  it('tracks hifi-sky vs M1 sky mode in uniforms and guards outer arch convergence WGSL (#5361)', async () => {
    for (const f16 of [false, true]) {
      const wgsl = buildOverviewSkirtShaderWgsl(f16);
      expect(wgsl).toContain('arch: vec4<f32>');
      expect(wgsl).toContain('fn lightSampleAtVec4x4(');
      expect(wgsl).toContain('mix(finalH, 0.0, edgeT)');
      expect(wgsl).not.toMatch(/\bpow\s*\(/);
      expect(wgsl).toContain('rawBright >= 0.0 && rawBright <= 1e20');
    }

    const gpu = makeMockGpu();
    try {
      const spec = ringSpecFromName('harza-kelsun-viste', presets.small).spec;
      const pass = new OverviewSkirtPass();
      await pass.init(gpu.device, spec);
      pass.uploadOverview(makeFullOverview(ringKey(spec), 64, 16));

      const writes: Float32Array[] = [];
      const origWriteBuffer = gpu.device.queue.writeBuffer;
      gpu.device.queue.writeBuffer = (
        buf: GPUBuffer,
        offset: number,
        data: GPUAllowSharedBufferSource,
      ): undefined => {
        if (ArrayBuffer.isView(data) && data.byteLength === SKIRT_UNIFORM_FLOATS * 4) {
          writes.push(
            new Float32Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)),
          );
        }
        origWriteBuffer(buf, offset, data);
        return undefined;
      };

      const dummyEncoder = {
        beginRenderPass: () => ({
          setPipeline: () => {},
          setBindGroup: () => {},
          setIndexBuffer: () => {},
          setViewport: () => {},
          setScissorRect: () => {},
          drawIndexed: () => {},
          end: () => {},
        }),
      };
      const baseCtx = {
        device: gpu.device,
        encoder: dummyEncoder,
        colorView: {},
        depthView: {},
        frameUniforms: {},
        view: { ts0: 0, s: 0, u: 0, h: 50_000, yaw: 0, pitch: 0.08, roll: 0 },
        origin: { absS: 0, u: 0, h: 50_000 },
        ring: spec,
        timeS: 0,
        quality: 'high',
        width: 64,
        height: 36,
      };

      pass.encode({ ...baseCtx, passes: [{ name: 'hifi-sky' }] } as unknown as FrameContext);
      expect(writes.length).toBeGreaterThanOrEqual(1);
      const hifiUniforms = writes.at(-1);
      expect(hifiUniforms?.[25]).toBeGreaterThan(1_500_000);
      expect(hifiUniforms?.[27]).toBe(1);

      pass.encode({ ...baseCtx, passes: [{ name: 'sky' }] } as unknown as FrameContext);
      const m1Uniforms = writes.at(-1);
      expect(m1Uniforms?.[27]).toBe(0);
      pass.destroy();
    } finally {
      gpu.restore();
    }
  });

  it('sets SKIRT_ALLOW_DISCARD=0 on equal-depth color & bandless prepass pipelines while preserving discard on banded O’Neill prepasses (#6149)', async () => {
    for (const wgsl of [OVERVIEW_SKIRT_SHADER_WGSL, OVERVIEW_SKIRT_SHADER_F16_WGSL]) {
      expect(wgsl).toContain('override SKIRT_ALLOW_DISCARD: bool = true;');
      expect(wgsl).toContain('if (SKIRT_ALLOW_DISCARD && skirt.band.x > 0.0)');
    }

    const gpu = makeMockGpu();
    try {
      const syncCalls: Array<{
        label?: string;
        constants?: Record<string, number>;
      }> = [];
      const origCreate = gpu.device.createRenderPipeline.bind(gpu.device);
      (gpu.device as unknown as Record<string, unknown>).createRenderPipeline = (desc: {
        label?: string;
        fragment?: { constants?: Record<string, number> };
      }) => {
        syncCalls.push({ label: desc.label, constants: desc.fragment?.constants });
        return origCreate(desc as GPURenderPipelineDescriptor);
      };
      const asyncCalls: Array<{
        label?: string;
        constants?: Record<string, number>;
        resolve: (p: { label: string }) => void;
      }> = [];
      (gpu.device as unknown as Record<string, unknown>).createRenderPipelineAsync = (desc: {
        label?: string;
        fragment?: { constants?: Record<string, number> };
      }) =>
        new Promise((resolve) => {
          asyncCalls.push({ label: desc.label, constants: desc.fragment?.constants, resolve });
        });

      const openSpec = ringSpecFromName('amber-hollow', presets.small).spec;
      const bandedSpec = {
        ...ringSpecFromName('oneill-banded', presets.small).spec,
        ends: 'caps' as const,
        bands: 6,
      };
      const pass = new OverviewSkirtPass();
      const initP = pass.init(gpu.device, openSpec);
      const baseCalls = asyncCalls.splice(0);
      expect(syncCalls).toHaveLength(0);
      expect(baseCalls).toHaveLength(3);
      for (const call of baseCalls) call.resolve({ label: call.label ?? '' });
      await initP;

      expect(baseCalls.find((c) => c.label === 'horizon-skirt pipeline')?.constants).toEqual({
        SKIRT_USE_SPEC: 0,
      });
      expect(baseCalls.find((c) => c.label === 'horizon-skirt pipeline.equal')?.constants).toEqual({
        SKIRT_USE_SPEC: 0,
        SKIRT_ALLOW_DISCARD: 0,
      });
      expect(
        baseCalls.find((c) => c.label === 'horizon-skirt pipeline.prepass')?.constants,
      ).toEqual({ SKIRT_USE_SPEC: 0 });

      const usedPipelines: string[] = [];
      const prepassEnc = {
        setPipeline(p: { label: string }) {
          usedPipelines.push(p.label);
        },
        setBindGroup() {},
        setIndexBuffer() {},
        drawIndexed() {},
        draw() {},
      } as unknown as GPURenderPassEncoder;
      const makeCtx = (ring: typeof openSpec, seq: number): HifiFrameContext =>
        ({
          device: gpu.device,
          encoder: {
            beginRenderPass: () => ({
              setPipeline(p: { label: string }) {
                usedPipelines.push(p.label);
              },
              setBindGroup() {},
              setIndexBuffer() {},
              drawIndexed() {},
              draw() {},
              end() {},
            }),
          } as unknown as GPUCommandEncoder,
          colorView: {} as GPUTextureView,
          depthView: {} as GPUTextureView,
          frameUniforms: {} as GPUBuffer,
          view: { ...emptyViewState(), h: 200 },
          origin: { absS: 0, u: 0, h: 200 },
          ring,
          timeS: 0,
          quality: 'high',
          width: 640,
          height: 360,
          frameSeq: seq,
          prepassRan: true,
        }) as unknown as HifiFrameContext;

      pass.uploadOverview(makeFullOverview(ringKey(openSpec), 32, 8));
      pass.prepass(makeCtx(openSpec, 1), prepassEnc);
      pass.encode(makeCtx(openSpec, 2));
      for (const c of asyncCalls) c.resolve({ label: c.label ?? 'spec' });
      await Promise.resolve();
      await Promise.resolve();

      // Switch to Option B cylinder (bands = 6 > 0): prepass must use a distinct slot with discard enabled,
      // while equal-depth color keeps SKIRT_ALLOW_DISCARD = 0.
      const beforeBanded = asyncCalls.length;
      pass.setRing(bandedSpec);
      pass.uploadOverview(makeFullOverview(ringKey(bandedSpec), 32, 8));
      pass.prepass(makeCtx(bandedSpec, 3), prepassEnc);
      expect(asyncCalls.length).toBe(beforeBanded + 1);
      const bandedPrepass = asyncCalls[beforeBanded];
      expect(bandedPrepass?.label).toBe('horizon-skirt pipeline.prepass.spec(2)');
      expect(bandedPrepass?.constants).toEqual({ SKIRT_USE_SPEC: 1, SKIRT_HAS_WATER: 0 });

      for (const c of asyncCalls.slice(beforeBanded)) c.resolve({ label: c.label ?? 'spec' });
      await Promise.resolve();
      await Promise.resolve();

      usedPipelines.length = 0;
      pass.prepass(makeCtx(bandedSpec, 4), prepassEnc);
      pass.encode(makeCtx(bandedSpec, 5));
      expect(usedPipelines).toEqual([
        'horizon-skirt pipeline.prepass.spec(2)',
        'horizon-skirt pipeline.equal.spec(2)',
      ]);
      pass.destroy();
    } finally {
      gpu.restore();
    }
  });
});
