// The parts of the resolve pass that need no GPU: the hooks the frame loop calls before
// it draws (jitter, internal resolution, GPU time).
import {
  FRAME_BUDGET_MS,
  type FrameContext,
  PASS_ORDER,
  QUALITY_TIERS,
  type RingSpec,
} from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import { PrepassPass } from '../prepass/pass.ts';
import { SceneCopyPass } from '../scene-copy/pass.ts';
import { JITTER_PHASES, jitterNdc } from './jitter.ts';
import factory, {
  buildResolveComputeWgsl,
  buildResolveWgsl,
  flag,
  MOTION_CLEAR_VALUE,
  RESOLVE_COMPUTE_F16_WGSL,
  RESOLVE_COMPUTE_WGSL,
  RESOLVE_F16_WGSL,
  RESOLVE_MAX_RADIANCE,
  RESOLVE_WGSL,
  ResolvePass,
} from './pass.ts';
import { MOTION_UNWRITTEN, MOTION_UNWRITTEN_MIN, TONE_KNEE } from './reproject.ts';

describe('resolve pass', () => {
  it('is the pass at order 800, behind ?flags=taa', () => {
    const p = factory();
    expect(p.name).toBe('resolve');
    expect(p.order).toBe(PASS_ORDER.resolve);
    expect(p.order).toBe(800);
    expect(flag).toBe('taa');
  });

  it('shares its constants with the shader', () => {
    expect(RESOLVE_WGSL).toContain(`const MOTION_UNWRITTEN_MIN: f32 = ${MOTION_UNWRITTEN_MIN};`);
    expect(RESOLVE_WGSL).toContain(`const TONE_KNEE: f32 = ${TONE_KNEE.toFixed(1)};`);
    expect(MOTION_CLEAR_VALUE).toMatchObject({ r: MOTION_UNWRITTEN, g: MOTION_UNWRITTEN });
    // The frame uniforms it reads are the M1.5 ones.
    for (const field of ['prevViewProj', 'jitter', 'exposure']) {
      expect(RESOLVE_WGSL).toContain(`${field}:`);
      expect(RESOLVE_WGSL).toContain(`frame.${field}`);
    }
  });

  it('clamps its options and ignores non-finite values', () => {
    const p = new ResolvePass({
      sharpness: 7,
      historyFrames: Number.NaN,
      historyFramesMoving: Number.POSITIVE_INFINITY,
      clampStill: Number.NaN,
      clampMoving: Number.NEGATIVE_INFINITY,
      sampleFalloff: Number.POSITIVE_INFINITY,
    });
    expect(p.sharpness).toBe(1);
    p.setSharpness(-1);
    expect(p.sharpness).toBe(0);
    p.setSharpness(Number.NaN);
    expect(p.sharpness).toBe(0);
    p.setSharpness(Number.POSITIVE_INFINITY);
    expect(p.sharpness).toBe(0);
    p.setTuning({
      historyFrames: Number.NaN,
      historyFramesMoving: Number.POSITIVE_INFINITY,
      clampStill: Number.NaN,
      clampMoving: Number.NaN,
      sampleFalloff: Number.POSITIVE_INFINITY,
    });
    expect(p.sharpness).toBe(0);
  });

  it('destroys previous GPU resources on re-init, cancels stale async init, and guards non-finite output sizes', async () => {
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', { UNIFORM: 64, COPY_DST: 8 });
    vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 4, COPY_DST: 2 });
    try {
      const destroyedBuffers: number[] = [];
      const destroyedTextures: number[] = [];
      const uploadedParams: Float32Array[] = [];
      let bufId = 0;
      let texId = 0;
      const resolvePipelineGates: Array<() => void> = [];

      const makeDevice = (deferPipeline = false): GPUDevice =>
        ({
          createBindGroupLayout: () => ({}),
          createShaderModule: () => ({}),
          createPipelineLayout: () => ({}),
          createRenderPipelineAsync: () =>
            deferPipeline
              ? new Promise((res) => {
                  resolvePipelineGates.push(() => res({}));
                })
              : Promise.resolve({}),
          createSampler: () => ({}),
          createBuffer: () => {
            const id = ++bufId;
            return {
              destroy: () => {
                destroyedBuffers.push(id);
              },
            };
          },
          createTexture: () => {
            const id = ++texId;
            return {
              createView: () => ({ id }),
              destroy: () => {
                destroyedTextures.push(id);
              },
            };
          },
          createBindGroup: () => ({}),
          queue: {
            writeTexture: () => {},
            writeBuffer: (_buf: unknown, _off: number, data: ArrayBufferLike) => {
              uploadedParams.push(new Float32Array(data.slice(0)));
            },
          },
        }) as unknown as GPUDevice;

      const pass = new ResolvePass({
        sharpness: Number.NaN,
        historyFrames: Number.NaN,
        sampleFalloff: Number.POSITIVE_INFINITY,
      });
      const ring = {} as RingSpec;
      const device = makeDevice();
      await pass.init(device, ring);
      expect(bufId).toBe(1);
      expect(texId).toBe(1);

      // Re-init must destroy the first buffer and blank texture instead of leaking them.
      await pass.init(device, ring);
      expect(destroyedBuffers).toEqual([1]);
      expect(destroyedTextures).toEqual([1]);
      expect(bufId).toBe(2);
      expect(texId).toBe(2);

      // Encode with non-finite outputWidth/outputHeight must still upload strictly finite params.
      const fakePass = {
        setPipeline: vi.fn(),
        setBindGroup: vi.fn(),
        draw: vi.fn(),
        end: vi.fn(),
      };
      pass.encode({
        device,
        encoder: { beginRenderPass: () => fakePass },
        colorView: {},
        depthView: {},
        frameUniforms: {},
        quality: 'hero',
        targets: {
          historyWrite: {},
          views: { history: {} },
          internalWidth: 64,
          internalHeight: 64,
          outputWidth: Number.NaN,
          outputHeight: 0,
        },
      } as unknown as FrameContext);
      expect(uploadedParams).toHaveLength(1);
      const params = uploadedParams[0] as Float32Array;
      expect(Array.from(params).every((v) => Number.isFinite(v))).toBe(true);
      expect(params[8]).toBe(1);
      expect(params[9]).toBe(1);
      expect(params[10]).toBe(1);
      expect(params[11]).toBe(1);

      // Partial OOM during post-await resource creation destroys already-allocated buffer.
      const oomDevice = {
        ...makeDevice(),
        createTexture: () => {
          throw new Error('oom');
        },
      } as unknown as GPUDevice;
      await expect(pass.init(oomDevice, ring)).rejects.toThrow('oom');
      expect(bufId).toBe(3);
      expect(destroyedBuffers).toEqual([1, 2, 3]);
      expect(destroyedTextures).toEqual([1, 2]);

      // destroy() called while an async init() is still awaiting parallel render+compute pipelines
      // must fence post-await installation and not leak new buffers (#6555).
      const computeCreateSpy = vi.fn(() => Promise.resolve({}));
      const deferred = {
        ...makeDevice(true),
        createComputePipelineAsync: computeCreateSpy,
      } as unknown as GPUDevice;
      const pending = pass.init(deferred, ring);
      expect(computeCreateSpy).toHaveBeenCalledTimes(2);
      pass.destroy();
      for (const resolve of resolvePipelineGates) resolve();
      await pending;
      expect(bufId).toBe(3);
      expect(texId).toBe(2);
      expect(destroyedBuffers).toEqual([1, 2, 3]);
      expect(destroyedTextures).toEqual([1, 2]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('PrepassPass marks water surface dirty even on drawer throw and SceneCopyPass skips self-copy', () => {
    const prepass = new PrepassPass();
    let waterPassCount = 0;
    const encoder = {
      beginRenderPass: (desc: GPURenderPassDescriptor) => {
        if (desc.label === 'prepass.waterSurface') waterPassCount++;
        return { end: vi.fn() };
      },
    };
    const views = {
      normalRoughness: {} as GPUTextureView,
      motion: {} as GPUTextureView,
      waterDepth: {} as GPUTextureView,
      waterSurface: {} as GPUTextureView,
    };
    const throwingWater = {
      name: 'water',
      order: 280,
      prepassKind: 'waterSurface' as const,
      init: async () => {},
      setRing: () => {},
      encode: () => {},
      destroy: () => {},
      prepass: () => {
        throw new Error('boom');
      },
    };
    expect(() =>
      prepass.encode({
        encoder,
        depthView: {},
        targets: { views },
        passes: [prepass, throwingWater],
      } as unknown as FrameContext),
    ).toThrow('boom');
    expect(waterPassCount).toBe(1);

    // After the throwing water drawer is removed, PrepassPass still runs one clear pass.
    prepass.encode({
      encoder,
      depthView: {},
      targets: { views },
      passes: [prepass],
    } as unknown as FrameContext);
    expect(waterPassCount).toBe(2);
    prepass.destroy();

    const copyPass = new SceneCopyPass();
    const copySpy = vi.fn();
    const sharedTex = { width: 64, height: 64 } as GPUTexture;
    copyPass.encode({
      encoder: { copyTextureToTexture: copySpy },
      targets: {
        sceneColorTexture: sharedTex,
        textures: { sceneCopy: sharedTex },
        sceneDepthTexture: sharedTex,
        depthCopyTexture: sharedTex,
      },
    } as unknown as FrameContext);
    expect(copySpy).not.toHaveBeenCalled();
    copyPass.destroy();
  });
});

describe('frame hooks', () => {
  it('jitter is the Halton sequence when the tier has anti-aliasing', () => {
    const p = new ResolvePass();
    const got: [number, number] = [9, 9];
    const want: [number, number] = [0, 0];
    for (const quality of ['laptop', 'hero'] as const) {
      expect(p.taaFor(quality)).toBe(true);
      let sx = 0;
      let sy = 0;
      for (let f = 0; f < JITTER_PHASES; f++) {
        p.frameHooks.jitter(f, 1152, 648, quality, got);
        expect(got).toEqual(jitterNdc(f, 1152, 648, want));
        sx += got[0];
        sy += got[1];
      }
      expect(Math.abs(sx)).toBeLessThan(1e-14);
      expect(Math.abs(sy)).toBeLessThan(1e-14);
    }
  });

  it('jitter is zero when anti-aliasing is off', () => {
    const p = new ResolvePass({ taa: false });
    const out: [number, number] = [9, 9];
    p.frameHooks.jitter(3, 1152, 648, 'hero', out);
    expect(out).toEqual([0, 0]);
    expect(p.taaFor('high')).toBe(false);
    expect(p.taaFor('hero')).toBe(false);
    p.setTaa(undefined);
    p.frameHooks.jitter(3, 1152, 648, 'hero', out);
    expect(out[0]).not.toBe(0);
    // Writes into a typed array too (the frame loop's uniform scratch).
    const f = new Float32Array(4);
    p.frameHooks.jitter(3, 1152, 648, 'hero', f);
    expect(f[0]).not.toBe(0);
    expect(f[2]).toBe(0);
  });

  it('internal scale starts at the top of the tier and follows GPU time inside its limits', () => {
    const p = new ResolvePass();
    const hero = QUALITY_TIERS.hero;
    expect(p.dynamicResolution).toBeNull();
    // A sample before the first frame has nowhere to go, and does no harm.
    p.frameHooks.gpuSample(5);
    expect(p.frameHooks.internalScale('hero', 16.7)).toBe(hero.internalScaleMax);
    expect(p.dynamicResolution?.budgetMs).toBe(FRAME_BUDGET_MS.gpuHero);

    // Moderately over the hero budget: down to the tier's floor, one step per 30 frames.
    const seen = new Set<number>();
    let last = hero.internalScaleMax;
    let lastChange = -100;
    for (let f = 0; f < 600; f++) {
      if (f % 4 === 0) p.frameHooks.gpuSample(FRAME_BUDGET_MS.gpuHero * 1.5);
      const s = p.frameHooks.internalScale('hero', 16.7);
      if (s !== last) {
        expect(f - lastChange).toBeGreaterThanOrEqual(30);
        expect(last - s).toBeCloseTo(0.05, 10);
        lastChange = f;
        last = s;
      }
      seen.add(s);
    }
    expect(last).toBe(hero.internalScaleMin);
    expect(Math.min(...seen)).toBe(hero.internalScaleMin);

    // Cheap frames: back up to the top.
    for (let f = 0; f < 600; f++) {
      if (f % 4 === 0) p.frameHooks.gpuSample(1);
      last = p.frameHooks.internalScale('hero', 16.7);
    }
    expect(last).toBe(hero.internalScaleMax);
  });

  it('a change of tier starts again inside the new limits', () => {
    const p = new ResolvePass();
    const laptop = QUALITY_TIERS.laptop;
    expect(p.frameHooks.internalScale('hero', 16.7)).toBe(QUALITY_TIERS.hero.internalScaleMax);
    const s = p.frameHooks.internalScale('laptop', 16.7);
    expect(s).toBe(laptop.internalScaleMax);
    expect(p.dynamicResolution?.min).toBe(laptop.internalScaleMin);
    expect(p.dynamicResolution?.budgetMs).toBe(FRAME_BUDGET_MS.gpu);
    for (let f = 0; f < 400; f++) {
      if (f % 4 === 0) p.frameHooks.gpuSample(40);
      const v = p.frameHooks.internalScale('laptop', 16.7);
      expect(v).toBeGreaterThanOrEqual(laptop.internalScaleMin);
      expect(v).toBeLessThanOrEqual(laptop.internalScaleMax);
    }
    expect(p.frameHooks.internalScale('laptop', 16.7)).toBe(laptop.internalScaleMin);
  });

  it('dispatches barrier-free 16x4 compute when STORAGE_BINDING is present and falls back cleanly otherwise', async () => {
    const computeCode = RESOLVE_COMPUTE_WGSL.replace(/\/\/.*$/gm, '');
    expect(computeCode).toContain('fn csResolve');
    expect(computeCode).toContain('fn csUpscale');
    expect(computeCode).toContain('@workgroup_size(16, 4, 1)');
    expect(computeCode).not.toContain('var<workgroup>');
    expect(computeCode).not.toContain('workgroupBarrier');
    expect(computeCode).toContain('@binding(7) var historyOut');

    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', { UNIFORM: 64, COPY_DST: 8 });
    vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 4, COPY_DST: 2, STORAGE_BINDING: 8 });
    try {
      const computeCalls: Array<{ x: number; y: number; pipeline: string }> = [];
      const computeDescs: unknown[] = [];
      const renderCalls: Array<{ pipeline: string }> = [];
      const makePipeline = (label: string) => ({ label });
      const device = {
        createBindGroupLayout: () => ({}),
        createShaderModule: () => ({}),
        createPipelineLayout: () => ({}),
        createRenderPipelineAsync: (d: GPURenderPipelineDescriptor) =>
          Promise.resolve(makePipeline(d.label ?? 'render')),
        createComputePipelineAsync: (d: GPUComputePipelineDescriptor) =>
          Promise.resolve(makePipeline(d.label ?? 'compute')),
        createSampler: () => ({}),
        createBuffer: () => ({ destroy: () => {} }),
        createTexture: () => ({ createView: () => ({}), destroy: () => {} }),
        createBindGroup: () => ({}),
        queue: { writeTexture: () => {}, writeBuffer: () => {} },
      } as unknown as GPUDevice;

      const pass = new ResolvePass();
      await pass.init(device, {} as RingSpec);

      const histA = { usage: 8 | 4, createView: () => ({}) } as unknown as GPUTexture;
      const histB = { usage: 8 | 4, createView: () => ({}) } as unknown as GPUTexture;
      const viewA = {} as GPUTextureView;
      const viewB = {} as GPUTextureView;
      const noStorageTex = { usage: 4, createView: () => ({}) } as unknown as GPUTexture;
      const colorView = {} as GPUTextureView;
      const depthView = {} as GPUTextureView;
      const uniforms = {} as GPUBuffer;

      const makeEncoder = () => {
        let curPipe = '';
        return {
          beginComputePass: (desc?: unknown) => {
            computeDescs.push(desc);
            return {
              setPipeline: (p: { label: string }) => {
                curPipe = p.label;
              },
              setBindGroup: () => {},
              dispatchWorkgroups: (x: number, y = 1) =>
                computeCalls.push({ x, y, pipeline: curPipe }),
              end: () => {},
            };
          },
          beginRenderPass: () => ({
            setPipeline: (p: { label: string }) => {
              curPipe = p.label;
            },
            setBindGroup: () => {},
            draw: () => renderCalls.push({ pipeline: curPipe }),
            end: () => {},
          }),
        };
      };

      const run = (
        w: number,
        h: number,
        outW: number,
        outH: number,
        readView: GPUTextureView,
        writeView: GPUTextureView,
        writeTex: GPUTexture,
        quality: 'low' | 'hero' = 'hero',
      ) => {
        pass.encode({
          device,
          encoder: makeEncoder(),
          colorView,
          depthView,
          frameUniforms: uniforms,
          quality,
          width: w,
          height: h,
          targets: {
            historyWrite: writeView,
            historyWriteTexture: writeTex,
            views: { history: readView },
            internalWidth: w,
            internalHeight: h,
            outputWidth: outW,
            outputHeight: outH,
          },
        } as unknown as FrameContext);
      };

      // Ping-pong frames 0..3 keep compute steady-state at 2 cached bind groups.
      run(1440, 810, 1920, 1080, viewB, viewA, histA, 'hero');
      run(1440, 810, 1920, 1080, viewA, viewB, histB, 'hero');
      run(1440, 810, 1920, 1080, viewB, viewA, histA, 'hero');
      run(1440, 810, 1920, 1080, viewA, viewB, histB, 'hero');
      expect(computeCalls).toHaveLength(4);
      expect(computeCalls[0]).toEqual({ x: 120, y: 270, pipeline: 'resolve csResolve' });
      // Pre-allocated descriptor reused across frames (0 per-frame allocations).
      expect(computeDescs[0]).toBe(computeDescs[1]);
      expect(computeDescs[1]).toBe(computeDescs[3]);
      expect(renderCalls).toHaveLength(0);
      expect(pass.stats.bindGroups).toBe(2);

      // taa: false dispatches csUpscale compute path cleanly, then restores TAA.
      pass.setTaa(false);
      run(1440, 810, 1920, 1080, viewB, viewA, histA, 'hero');
      expect(computeCalls.at(-1)).toEqual({ x: 120, y: 270, pipeline: 'resolve csUpscale' });
      pass.setTaa(true);

      // Missing STORAGE_BINDING, supersampling, <= 0 ctx dimensions, or internalWidth > outW
      // all fall back cleanly to fsResolve.
      run(1440, 810, 1920, 1080, viewA, viewB, noStorageTex, 'hero');
      run(2000, 1200, 1920, 1080, viewB, viewA, histA, 'hero');
      run(0, 810, 1920, 1080, viewA, viewB, histB, 'hero');
      pass.encode({
        device,
        encoder: makeEncoder(),
        colorView,
        depthView,
        frameUniforms: uniforms,
        quality: 'hero',
        width: 1440,
        height: 810,
        targets: {
          historyWrite: viewA,
          historyWriteTexture: histA,
          views: { history: viewB },
          internalWidth: 2560,
          internalHeight: 810,
          outputWidth: 1920,
          outputHeight: 1080,
        },
      } as unknown as FrameContext);
      expect(renderCalls).toHaveLength(4);
      expect(renderCalls.every((c) => c.pipeline === 'resolve fsResolve')).toBe(true);

      // OOM during #computeGroupFor on writeTex swap must not leave slot.writeTex stale (#1000).
      const histC = {
        usage: 0x08 | 0x04,
        createView: vi.fn(() => ({ label: 'histC' })),
      } as unknown as GPUTexture;
      const origCreateBindGroup = device.createBindGroup;
      let failNextBg = true;
      (device as unknown as { createBindGroup: typeof device.createBindGroup }).createBindGroup =
        vi.fn((desc: GPUBindGroupDescriptor) => {
          if (failNextBg) {
            failNextBg = false;
            throw new Error('simulated compute bindGroup OOM');
          }
          return origCreateBindGroup(desc);
        });
      const bgCountBefore = pass.stats.bindGroups;
      expect(() => run(1440, 810, 1920, 1080, viewB, viewA, histC, 'hero')).toThrow(
        /simulated compute bindGroup OOM/,
      );
      expect(pass.stats.bindGroups).toBe(bgCountBefore);
      // Retry must build the new bind group for histC rather than returning the stale histA group.
      run(1440, 810, 1920, 1080, viewB, viewA, histC, 'hero');
      expect(pass.stats.bindGroups).toBe(bgCountBefore + 1);

      // Compute & render passes still call end() via try/finally when draw/dispatch throws (#1000).
      const endSpy = vi.fn();
      const throwingEncoder = {
        beginComputePass: () => ({
          setPipeline: vi.fn(),
          setBindGroup: vi.fn(),
          dispatchWorkgroups: () => {
            throw new Error('dispatch boom');
          },
          end: endSpy,
        }),
        beginRenderPass: () => ({
          setPipeline: vi.fn(),
          setBindGroup: vi.fn(),
          draw: () => {
            throw new Error('draw boom');
          },
          end: endSpy,
        }),
      } as unknown as GPUCommandEncoder;
      expect(() =>
        pass.encode({
          device,
          encoder: throwingEncoder,
          colorView,
          depthView,
          frameUniforms: uniforms,
          quality: 'hero',
          width: 1440,
          height: 810,
          targets: {
            historyWrite: viewA,
            historyWriteTexture: histC,
            views: { history: viewB },
            internalWidth: 1440,
            internalHeight: 810,
            outputWidth: 1920,
            outputHeight: 1080,
          },
        } as unknown as FrameContext),
      ).toThrow(/dispatch boom/);
      expect(() =>
        pass.encode({
          device,
          encoder: throwingEncoder,
          colorView,
          depthView,
          frameUniforms: uniforms,
          quality: 'hero',
          width: 1440,
          height: 810,
          targets: {
            historyWrite: viewA,
            historyWriteTexture: noStorageTex,
            views: { history: viewB },
            internalWidth: 1440,
            internalHeight: 810,
            outputWidth: 1920,
            outputHeight: 1080,
          },
        } as unknown as FrameContext),
      ).toThrow(/draw boom/);
      expect(endSpy).toHaveBeenCalledTimes(2);

      pass.destroy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('retries #written after writeBuffer failure, floors output size, clears #color.view on beginRenderPass throw, and clamps WGSL texture bounds (#1528)', async () => {
    expect(RESOLVE_WGSL).toContain(
      'let histDim = max(vec2<i32>(textureDimensions(historyTex)), vec2<i32>(1));',
    );
    expect(RESOLVE_WGSL).toContain(
      'let mDim = max(vec2<i32>(textureDimensions(motionTex)), vec2<i32>(1));',
    );
    expect(RESOLVE_COMPUTE_WGSL).toContain(
      'let storageDim = vec2<i32>(textureDimensions(historyOut));',
    );

    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', { UNIFORM: 64, COPY_DST: 8 });
    vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 4, COPY_DST: 2 });

    try {
      let failFirstWrite = true;
      let writeCalls = 0;
      let lastWrittenFloats: number[] = [];

      const device = {
        createBindGroupLayout: () => ({}) as GPUBindGroupLayout,
        createShaderModule: () => ({}) as GPUShaderModule,
        createPipelineLayout: () => ({}) as GPUPipelineLayout,
        createRenderPipelineAsync: () => Promise.resolve({} as GPURenderPipeline),
        createComputePipelineAsync: () => Promise.resolve({} as GPUComputePipeline),
        createSampler: () => ({}) as GPUSampler,
        createBuffer: () => ({ destroy: vi.fn() }) as unknown as GPUBuffer,
        createTexture: () =>
          ({
            createView: () => ({ id: 'blank-view' }) as unknown as GPUTextureView,
            destroy: vi.fn(),
          }) as unknown as GPUTexture,
        createBindGroup: () => ({}) as GPUBindGroup,
        queue: {
          writeTexture: vi.fn(),
          writeBuffer: (_buf: GPUBuffer, _off: number, data: ArrayBufferLike) => {
            writeCalls++;
            lastWrittenFloats = Array.from(new Float32Array(data));
            if (failFirstWrite) {
              failFirstWrite = false;
              throw new Error('transient writeBuffer error');
            }
          },
        },
      } as unknown as GPUDevice;

      const pass = new ResolvePass();
      await pass.init(device, {} as RingSpec);

      let lastDesc: GPURenderPassDescriptor | null = null;
      const outView = { id: 'history-write' } as unknown as GPUTextureView;
      const makeCtx = (throwOnBegin: boolean) =>
        ({
          device,
          encoder: {
            beginRenderPass: (desc: GPURenderPassDescriptor) => {
              lastDesc = desc;
              if (throwOnBegin) throw new Error('simulated beginRenderPass throw');
              return {
                setPipeline: vi.fn(),
                setBindGroup: vi.fn(),
                draw: vi.fn(),
                end: vi.fn(),
              } as unknown as GPURenderPassEncoder;
            },
          } as unknown as GPUCommandEncoder,
          colorView: { id: 'c' } as unknown as GPUTextureView,
          depthView: { id: 'd' } as unknown as GPUTextureView,
          frameUniforms: { id: 'fu' } as unknown as GPUBuffer,
          quality: 'high',
          width: 1280,
          height: 720,
          targets: {
            historyWrite: outView,
            views: { history: { id: 'h' } as unknown as GPUTextureView },
            internalWidth: 1280,
            internalHeight: 720,
            outputWidth: 1280.7,
            outputHeight: 720.9,
          },
        }) as unknown as FrameContext;

      // 1. First encode throws in writeBuffer -> #written must NOT be poisoned, so retry uploads.
      expect(() => pass.encode(makeCtx(false))).toThrow('transient writeBuffer error');
      expect(writeCalls).toBe(1);
      pass.encode(makeCtx(false));
      expect(writeCalls).toBe(2);
      expect(lastWrittenFloats[8]).toBe(1280);
      expect(lastWrittenFloats[9]).toBe(720);

      // 2. Throwing in beginRenderPass must still clear #color.view in finally.
      expect(() => pass.encode(makeCtx(true))).toThrow('simulated beginRenderPass throw');
      const colorAtt = [
        ...((lastDesc as GPURenderPassDescriptor | null)?.colorAttachments ?? []),
      ][0];
      expect(colorAtt?.view).toBeUndefined();

      pass.destroy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('preserves pending TAA resets across encode throws, falls back to sync pipelines, and isolates destroy() throws (#1744)', async () => {
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', { UNIFORM: 64, COPY_DST: 8 });
    vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 4, COPY_DST: 2 });
    try {
      const renderSync = vi.fn((desc: GPURenderPipelineDescriptor) => ({ label: desc.label }));
      const computeSync = vi.fn((desc: GPUComputePipelineDescriptor) => ({ label: desc.label }));
      const blankDestroy = vi.fn();
      const uploadedModeX: number[] = [];

      const device = {
        createBindGroupLayout: () => ({}),
        createShaderModule: () => ({}),
        createPipelineLayout: () => ({}),
        createRenderPipeline: renderSync,
        createComputePipeline: computeSync,
        createSampler: () => ({}),
        createBuffer: () => ({
          destroy: () => {
            throw new Error('lost-device buffer destroy');
          },
        }),
        createTexture: () => ({
          createView: () => ({ id: 'blank-view' }),
          destroy: blankDestroy,
        }),
        createBindGroup: () => ({}),
        queue: {
          writeTexture: vi.fn(),
          writeBuffer: (_buf: GPUBuffer, _off: number, data: ArrayBufferLike) => {
            uploadedModeX.push(new Float32Array(data)[4] ?? Number.NaN);
          },
        },
      } as unknown as GPUDevice;

      const pass = new ResolvePass();
      await pass.init(device, {} as RingSpec);
      expect(renderSync).toHaveBeenCalledTimes(2);
      expect(computeSync).toHaveBeenCalledTimes(2);

      const computeDispatches: string[] = [];
      const histTex = {
        usage: 0x08 | 0x04,
        createView: () => ({ id: 'out-storage' }),
      } as unknown as GPUTexture;
      const makeCtx = (throwOnBegin: boolean, quality: 'low' | 'hero' = 'hero') =>
        ({
          device,
          encoder: {
            beginComputePass: () => {
              if (throwOnBegin) throw new Error('simulated compute begin throw');
              let cur = '';
              return {
                setPipeline: (p: { label: string }) => {
                  cur = p.label;
                },
                setBindGroup: vi.fn(),
                dispatchWorkgroups: () => {
                  computeDispatches.push(cur);
                },
                end: vi.fn(),
              } as unknown as GPUComputePassEncoder;
            },
            beginRenderPass: () => {
              if (throwOnBegin) throw new Error('simulated render begin throw');
              return {
                setPipeline: vi.fn(),
                setBindGroup: vi.fn(),
                draw: vi.fn(),
                end: vi.fn(),
              } as unknown as GPURenderPassEncoder;
            },
          } as unknown as GPUCommandEncoder,
          colorView: { id: 'c' } as unknown as GPUTextureView,
          depthView: { id: 'd' } as unknown as GPUTextureView,
          frameUniforms: { id: 'fu' } as unknown as GPUBuffer,
          quality,
          width: 640,
          height: 360,
          targets: {
            historyWrite: { id: 'hw' } as unknown as GPUTextureView,
            historyWriteTexture: histTex,
            views: { history: { id: 'h' } as unknown as GPUTextureView },
            internalWidth: 640,
            internalHeight: 360,
            outputWidth: 640,
            outputHeight: 360,
          },
        }) as unknown as FrameContext;

      // 1. Throwing on the initial TAA reset frame preserves #reset so the retry still resets.
      expect(() => pass.encode(makeCtx(true))).toThrow('simulated compute begin throw');
      expect(uploadedModeX.at(-1)).toBe(1);
      pass.encode(makeCtx(false));
      expect(computeDispatches).toEqual(['resolve csResolve']);
      // Subsequent steady-state frame clears reset (mode.x === 0).
      pass.encode(makeCtx(false));
      expect(uploadedModeX.at(-1)).toBe(0);

      // 2. Plain upscale -> TAA transition throwing on first TAA frame still resets on retry.
      pass.setTaa(false);
      pass.encode(makeCtx(false));
      pass.setTaa(true);
      expect(() => pass.encode(makeCtx(true))).toThrow('simulated compute begin throw');
      expect(uploadedModeX.at(-1)).toBe(1);
      // Force dirty upload by changing sharpness so retry writes params and verifies mode.x === 1.
      pass.setSharpness(0.75);
      pass.encode(makeCtx(false));
      expect(uploadedModeX.at(-1)).toBe(1);

      // 3. Throwing #paramsBuffer.destroy() in destroy() still destroys #blank and resets state.
      expect(() => pass.destroy()).not.toThrow();
      expect(blankDestroy).toHaveBeenCalledTimes(1);
      const skippedBefore = pass.stats.skipped;
      pass.encode(makeCtx(false));
      expect(pass.stats.skipped).toBe(skippedBefore + 1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('specializes steady-state csResolve pipelines asynchronously for motion/scale while keeping fallback safe', async () => {
    expect(RESOLVE_COMPUTE_WGSL).toContain('override R_USE_SPEC: bool = false;');
    expect(RESOLVE_COMPUTE_WGSL).toContain('override R_NEED_RESET: bool = false;');
    expect(RESOLVE_COMPUTE_WGSL).toContain('override R_SCALE_ONE: bool = false;');
    expect(RESOLVE_COMPUTE_WGSL).toContain('override R_HAS_REACTIVE: bool = true;');
    expect(RESOLVE_COMPUTE_WGSL).toContain('override R_LOW_QUALITY: bool = false;');
    expect(RESOLVE_COMPUTE_WGSL).toContain('if (params.mode.y <= 0.5)');
    const motionIdx = RESOLVE_COMPUTE_WGSL.indexOf('textureLoad(motionTex');
    const workIdx = RESOLVE_COMPUTE_WGSL.indexOf('let centre = toWorkFast(');
    expect(motionIdx).toBeGreaterThan(-1);
    expect(workIdx).toBeGreaterThan(motionIdx);

    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', { UNIFORM: 64, COPY_DST: 8 });
    vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 4, COPY_DST: 2, STORAGE_BINDING: 8 });
    try {
      const modules: Array<{ label: string; code: string }> = [];
      const asyncDescs: Array<{
        constants?: Record<string, number>;
        moduleLabel: string;
        resolve: (p: GPUComputePipeline) => void;
      }> = [];
      const dispatched: unknown[] = [];

      const device = {
        createBindGroupLayout: () => ({}),
        createShaderModule: (d: GPUShaderModuleDescriptor) => {
          const mod = { label: d.label ?? '', code: d.code };
          modules.push(mod);
          return mod;
        },
        createPipelineLayout: () => ({}),
        createRenderPipelineAsync: (d: GPURenderPipelineDescriptor) =>
          Promise.resolve({ kind: 'render', label: d.label }),
        createComputePipelineAsync: (d: GPUComputePipelineDescriptor) => {
          const mod = d.compute.module as unknown as { label: string };
          if (!d.compute.constants) {
            return Promise.resolve({ kind: 'base', entry: d.compute.entryPoint, label: d.label });
          }
          return new Promise<GPUComputePipeline>((resolve) => {
            asyncDescs.push({
              constants: d.compute.constants as Record<string, number>,
              moduleLabel: mod.label,
              resolve,
            });
          });
        },
        createSampler: () => ({}),
        createBuffer: () => ({ destroy: vi.fn() }),
        createTexture: () => ({ createView: () => ({}), destroy: vi.fn() }),
        createBindGroup: () => ({}),
        queue: { writeTexture: vi.fn(), writeBuffer: vi.fn() },
      } as unknown as GPUDevice;

      const pass = new ResolvePass();
      await pass.init(device, {} as RingSpec);
      expect(modules.filter((m) => m.label === 'resolve compute')).toHaveLength(1);

      const histTex = { usage: 8 | 4, createView: () => ({}) } as unknown as GPUTexture;
      const run = (
        inW: number,
        outW: number,
        hasMotion: boolean,
        quality: 'hero' | 'low' = 'hero',
      ) => {
        pass.encode({
          device,
          encoder: {
            beginComputePass: () => ({
              setPipeline: (p: unknown) => dispatched.push(p),
              setBindGroup: vi.fn(),
              dispatchWorkgroups: vi.fn(),
              end: vi.fn(),
            }),
            beginRenderPass: vi.fn(),
          },
          colorView: {},
          depthView: {},
          frameUniforms: {},
          quality,
          width: inW,
          height: 360,
          targets: {
            historyWrite: {},
            historyWriteTexture: histTex,
            views: hasMotion ? { history: {}, motion: {} } : { history: {} },
            internalWidth: inW,
            internalHeight: 360,
            outputWidth: outW,
            outputHeight: 360,
          },
        } as unknown as FrameContext);
      };

      // Frame 0 resets: keeps fallback and does not specialize a one-shot reset pipeline.
      run(640, 640, false);
      expect(asyncDescs).toHaveLength(0);

      // Frame 1 steady state (no motion, 1:1 scale, no reactive mask): kicks off async specialization.
      run(640, 640, false);
      expect(asyncDescs).toHaveLength(1);
      expect(asyncDescs[0]?.constants).toEqual({
        R_USE_SPEC: 1,
        R_NEED_RESET: 0,
        R_SCALE_ONE: 1,
        R_HAS_REACTIVE: 0,
        R_LOW_QUALITY: 0,
      });
      expect(asyncDescs[0]?.moduleLabel).toBe('resolve compute');

      // Frame 2 while pending does not duplicate compiles; resolves & switches cleanly on frame 3.
      run(640, 640, false);
      expect(asyncDescs).toHaveLength(1);
      const specNoMotion = {
        kind: 'spec-no-motion',
        label: 'resolve csResolve',
      } as unknown as GPUComputePipeline;
      asyncDescs[0]?.resolve(specNoMotion);
      await Promise.resolve();
      run(640, 640, false);
      expect(dispatched.at(-1)).toBe(specNoMotion);

      // With motion target + upscaling: compiles resolve-compute-motion module once with R_SCALE_ONE = 0.
      run(480, 640, true);
      expect(asyncDescs).toHaveLength(2);
      expect(asyncDescs[1]?.moduleLabel).toBe('resolve compute motion');
      expect(asyncDescs[1]?.constants).toEqual({
        R_USE_SPEC: 1,
        R_NEED_RESET: 0,
        R_SCALE_ONE: 0,
        R_HAS_REACTIVE: 0,
        R_LOW_QUALITY: 0,
      });
      // Binding a reactive mask specializes a separate pipeline with R_HAS_REACTIVE = 1.
      pass.setReactiveMaskView({} as GPUTextureView);
      run(480, 640, true);
      expect(asyncDescs).toHaveLength(3);
      expect(asyncDescs[2]?.constants).toEqual({
        R_USE_SPEC: 1,
        R_NEED_RESET: 0,
        R_SCALE_ONE: 0,
        R_HAS_REACTIVE: 1,
        R_LOW_QUALITY: 0,
      });
      pass.setReactiveMaskView(null);
      // Low quality (?q=low) specializes a separate 5-tap / bilinear-history pipeline (#5838).
      run(480, 640, true, 'low');
      expect(asyncDescs).toHaveLength(4);
      expect(asyncDescs[3]?.constants).toEqual({
        R_USE_SPEC: 1,
        R_NEED_RESET: 0,
        R_SCALE_ONE: 0,
        R_HAS_REACTIVE: 0,
        R_LOW_QUALITY: 1,
      });
      const motionMod = modules.find((m) => m.label === 'resolve compute motion');
      const csBody = motionMod?.code.slice(motionMod.code.indexOf('fn resolveAt')) ?? '';
      expect(csBody).toContain('if (true)');
      expect(csBody).not.toContain('if (params.mode.y <= 0.5)');

      // Destroying invalidates in-flight compiles so stale promises do not populate #csSpecs.
      pass.destroy();
      const staleMotion = { kind: 'stale' } as unknown as GPUComputePipeline;
      asyncDescs[1]?.resolve(staleMotion);
      await Promise.resolve();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('gates shader-f16, tracks pendingSpecializedPipelineCount/retry, cleans view on end() throw, and honors reducedMotion', async () => {
    expect(RESOLVE_MAX_RADIANCE).toBe(60_000);
    expect(RESOLVE_WGSL).toBe(buildResolveWgsl(false));
    expect(RESOLVE_F16_WGSL).toBe(buildResolveWgsl(true));
    expect(RESOLVE_COMPUTE_WGSL).toBe(buildResolveComputeWgsl(false));
    expect(RESOLVE_COMPUTE_F16_WGSL).toBe(buildResolveComputeWgsl(true));

    expect(RESOLVE_WGSL.startsWith('enable f16;')).toBe(false);
    expect(RESOLVE_WGSL).toContain('alias hf = f32;');
    expect(RESOLVE_F16_WGSL.startsWith('enable f16;\n')).toBe(true);
    expect(RESOLVE_F16_WGSL).toContain('alias hf = f16;');
    expect(RESOLVE_F16_WGSL).toContain('alias hvec3 = vec3<f16>;');
    expect(RESOLVE_F16_WGSL).not.toContain('alias hf = f32;');
    expect(RESOLVE_COMPUTE_F16_WGSL.startsWith('enable f16;\n')).toBe(true);
    expect(RESOLVE_WGSL).toContain(
      'min(select(vec3<f32>(0.0), c, c >= vec3<f32>(0.0)), vec3<f32>(MAX_RADIANCE))',
    );
    expect(RESOLVE_WGSL).not.toMatch(/\b([A-Za-z0-9_.]+)\s*==\s*\1\b/);
    expect(RESOLVE_WGSL).toContain('select(0.0, clamp(h.a, 0.0, 1.0), h.a >= 0.0 && h.a <= 1.0)');

    for (const src of [
      RESOLVE_WGSL,
      RESOLVE_F16_WGSL,
      RESOLVE_COMPUTE_WGSL,
      RESOLVE_COMPUTE_F16_WGSL,
    ]) {
      const stripped = src.replace(/\/\/[^\n]*/g, '');
      expect(stripped).not.toMatch(/\bpow\s*\(/);
      expect(stripped).not.toMatch(/\b(dpdx|dpdy|fwidth)\w*\s*\(/);
      expect(stripped).not.toContain('meta:');
    }

    // Safe numeric WebGPU bitflags work without stubbing GPUShaderStage/GPUBufferUsage/GPUTextureUsage.
    const shaderCodes: Array<{ label: string; code: string }> = [];
    const uploadedParams: Float32Array[] = [];
    const asyncSpecs: Array<{
      resolve: (p: GPUComputePipeline) => void;
      reject: (e: Error) => void;
    }> = [];
    const makeDevice = (hasF16: boolean) =>
      ({
        features: { has: (f: string) => hasF16 && f === 'shader-f16' },
        createBindGroupLayout: () => ({}),
        createShaderModule: (d: GPUShaderModuleDescriptor) => {
          shaderCodes.push({ label: d.label ?? '', code: d.code });
          return { label: d.label ?? '' };
        },
        createPipelineLayout: () => ({}),
        createRenderPipelineAsync: async () => ({ kind: 'render' }),
        createComputePipelineAsync: (d: GPUComputePipelineDescriptor) => {
          if (!d.compute.constants) return Promise.resolve({ kind: 'base' });
          return new Promise<GPUComputePipeline>((resolve, reject) => {
            asyncSpecs.push({ resolve, reject });
          });
        },
        createSampler: () => ({}),
        createBuffer: () => ({ destroy: vi.fn() }),
        createTexture: () => ({ createView: () => ({}), destroy: vi.fn() }),
        createBindGroup: () => ({}),
        queue: {
          writeTexture: vi.fn(),
          writeBuffer: (_buf: unknown, _off: number, data: ArrayBufferLike) => {
            uploadedParams.push(new Float32Array(data.slice(0)));
          },
        },
      }) as unknown as GPUDevice;

    const pass = new ResolvePass({ sharpness: 0.7, reducedMotion: true });
    expect(pass.usingF16).toBe(false);
    expect(pass.reducedMotion).toBe(true);
    expect(pass.pendingSpecializedPipelineCount).toBe(0);

    // reducedMotion zeroes sub-pixel camera jitter even on hero TAA.
    const j = [9, 9];
    pass.frameHooks.jitter(3, 1280, 720, 'hero', j);
    expect(j).toEqual([0, 0]);

    // 1. f32 device -> usingF16 stays false.
    await pass.init(makeDevice(false), {} as RingSpec);
    expect(pass.usingF16).toBe(false);
    expect(shaderCodes.some((s) => s.code.startsWith('enable f16;\n'))).toBe(false);

    // 2. Cancelled f16 init -> usingF16 stays false.
    const pendingRender: Array<() => void> = [];
    const cancelF16 = {
      ...makeDevice(true),
      createRenderPipelineAsync: () =>
        new Promise((res) => {
          pendingRender.push(() => res({}));
        }),
    } as unknown as GPUDevice;
    const initP = pass.init(cancelF16, {} as RingSpec);
    pass.destroy();
    for (const r of pendingRender) r();
    await initP;
    expect(pass.usingF16).toBe(false);

    // 3. Active f16 device -> usingF16 === true, uses f16 modules.
    shaderCodes.length = 0;
    const devF16 = makeDevice(true);
    await pass.init(devF16, {} as RingSpec);
    expect(pass.usingF16).toBe(true);
    expect(shaderCodes.every((s) => s.code.startsWith('enable f16;\n'))).toBe(true);

    // 4. Render-pass fallback applies 5-arg viewport/scissor and clears #color.view even if pass.end() throws!
    let capturedDesc: GPURenderPassDescriptor | undefined;
    const viewports: Array<readonly number[]> = [];
    const scissors: Array<readonly number[]> = [];
    expect(() =>
      pass.encode({
        device: devF16,
        encoder: {
          beginRenderPass: (desc: GPURenderPassDescriptor) => {
            capturedDesc = desc;
            return {
              setViewport: (...args: number[]) => viewports.push(args),
              setScissorRect: (...args: number[]) => scissors.push(args),
              setPipeline: vi.fn(),
              setBindGroup: vi.fn(),
              draw: vi.fn(),
              end: () => {
                throw new Error('simulated end() throw');
              },
            };
          },
        },
        colorView: {},
        depthView: {},
        frameUniforms: {},
        quality: 'hero',
        width: 1920,
        height: 1080,
        targets: {
          historyWrite: { tag: 'out-view' },
          views: { history: {} },
          internalWidth: 1280,
          internalHeight: 720,
          outputWidth: 1920,
          outputHeight: 1080,
        },
      } as unknown as FrameContext),
    ).toThrow(/simulated end\(\) throw/);
    expect(viewports).toEqual([[0, 0, 1920, 1080, 0, 1]]);
    expect(scissors).toEqual([[0, 0, 1920, 1080]]);
    expect(Array.from(capturedDesc?.colorAttachments ?? [])[0]?.view).toBeUndefined();
    // Under reducedMotion, uploaded sharpness (p[0]) is clamped to 0.
    expect(uploadedParams.at(-1)?.[0]).toBe(0);

    // 5. Async specialized compute pipeline: pending count, transient rejection retry, and waitForPendingPipelines().
    const histTex = { usage: 8 | 4, createView: () => ({}) } as unknown as GPUTexture;
    const runCompute = () =>
      pass.encode({
        device: devF16,
        encoder: {
          beginComputePass: () => ({
            setPipeline: vi.fn(),
            setBindGroup: vi.fn(),
            dispatchWorkgroups: vi.fn(),
            end: vi.fn(),
          }),
        },
        colorView: {},
        depthView: {},
        frameUniforms: {},
        quality: 'hero',
        width: 640,
        height: 360,
        targets: {
          historyWrite: {},
          historyWriteTexture: histTex,
          views: { history: {}, motion: {} },
          internalWidth: 640,
          internalHeight: 360,
          outputWidth: 640,
          outputHeight: 360,
        },
      } as unknown as FrameContext);

    // Frame 0 resets (no async specialization); Frame 1 queues specialization.
    runCompute();
    expect(pass.pendingSpecializedPipelineCount).toBe(0);
    runCompute();
    expect(pass.pendingSpecializedPipelineCount).toBe(1);
    expect(asyncSpecs).toHaveLength(1);
    // Transient failure clears pending count so the next frame retries cleanly!
    asyncSpecs[0]?.reject(new Error('transient compile error'));
    await pass.waitForPendingPipelines();
    expect(pass.pendingSpecializedPipelineCount).toBe(0);

    runCompute();
    expect(pass.pendingSpecializedPipelineCount).toBe(1);
    expect(asyncSpecs).toHaveLength(2);
    let waitSettled = false;
    const waitP = pass.waitForPendingPipelines().then(() => {
      waitSettled = true;
    });
    await Promise.resolve();
    expect(waitSettled).toBe(false);
    asyncSpecs[1]?.resolve({ kind: 'spec-ok' } as unknown as GPUComputePipeline);
    await waitP;
    expect(waitSettled).toBe(true);
    expect(pass.pendingSpecializedPipelineCount).toBe(0);

    // 6. Disabling reducedMotion restores sharpness, re-enables jitter, and triggers history reset.
    pass.setReducedMotion(false);
    expect(pass.reducedMotion).toBe(false);
    pass.frameHooks.jitter(3, 1280, 720, 'hero', j);
    expect(Math.abs(j[0] ?? 0) + Math.abs(j[1] ?? 0)).toBeGreaterThan(0);
    runCompute();
    expect(uploadedParams.at(-1)?.[0]).toBeCloseTo(0.7, 5);
    expect(uploadedParams.at(-1)?.[4]).toBe(1); // reset triggered

    pass.destroy();
    expect(pass.usingF16).toBe(false);
    expect(pass.lastUsedF16).toBe(false);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(pass.pendingSpecializedPipelineCount).toBe(0);
    await pass.waitForPendingPipelines();
  });

  it('falls back from shader-f16 to f32 if f16 pipeline compilation rejects and reports lastUploadedBytes', async () => {
    const shaderCodes: string[] = [];
    const device = {
      features: { has: (f: string) => f === 'shader-f16' },
      createBindGroupLayout: () => ({}),
      createShaderModule: (d: GPUShaderModuleDescriptor) => {
        shaderCodes.push(d.code);
        return { isF16: d.code.startsWith('enable f16;\n') };
      },
      createPipelineLayout: () => ({}),
      createRenderPipelineAsync: (d: GPURenderPipelineDescriptor) => {
        const mod = d.vertex.module as unknown as { isF16?: boolean };
        if (mod.isF16) return Promise.reject(new Error('simulated f16 compile rejection'));
        return Promise.resolve({ kind: 'render-f32' } as unknown as GPURenderPipeline);
      },
      createComputePipelineAsync: (d: GPUComputePipelineDescriptor) => {
        const mod = d.compute.module as unknown as { isF16?: boolean };
        if (mod.isF16) return Promise.reject(new Error('simulated f16 compute rejection'));
        return Promise.resolve({ kind: 'compute-f32' } as unknown as GPUComputePipeline);
      },
      createSampler: () => ({}),
      createBuffer: () => ({ destroy: vi.fn() }),
      createTexture: () => ({ createView: () => ({}), destroy: vi.fn() }),
      createBindGroup: () => ({}),
      queue: { writeTexture: vi.fn(), writeBuffer: vi.fn() },
    } as unknown as GPUDevice;

    const pass = new ResolvePass({ taa: true });
    await pass.init(device, {} as RingSpec);
    expect(pass.usingF16).toBe(false);
    expect(pass.lastUsedF16).toBe(false);
    expect(shaderCodes.some((c) => c.startsWith('enable f16;\n'))).toBe(true);
    expect(shaderCodes.some((c) => !c.startsWith('enable f16;\n'))).toBe(true);

    const histTex = { usage: 0x08, createView: () => ({}) } as unknown as GPUTexture;
    const runFrame = () =>
      pass.encode({
        device,
        encoder: {
          beginComputePass: () => ({
            setPipeline: () => {},
            setBindGroup: () => {},
            dispatchWorkgroups: () => {},
            end: () => {},
          }),
          beginRenderPass: () => ({
            setPipeline: () => {},
            setBindGroup: () => {},
            draw: () => {},
            end: () => {},
          }),
        },
        colorView: {},
        depthView: {},
        frameUniforms: {},
        quality: 'high',
        width: 640,
        height: 360,
        targets: {
          historyWrite: {},
          historyWriteTexture: histTex,
          views: { history: {}, motion: {} },
          internalWidth: 640,
          internalHeight: 360,
          outputWidth: 640,
          outputHeight: 360,
        },
      } as unknown as FrameContext);

    runFrame();
    expect(pass.lastUploadedBytes).toBe(48);
    runFrame();
    expect(pass.lastUploadedBytes).toBe(48); // reset flag flipped 1 -> 0
    runFrame();
    expect(pass.lastUploadedBytes).toBe(0); // steady state deduplicated

    pass.destroy();
    expect(pass.lastUploadedBytes).toBe(0);
    expect(pass.lastUsedF16).toBe(false);
  });

  it('skips mobile floor no-ops and uses paced intervals with actual target sizes', async () => {
    const { resolveInternalSize } = await import('../frame/hifi-hooks.ts');
    const size = new Int32Array(2);
    for (const [width, fps, down, up] of [
      [798, 60, 0, 0],
      [1600, 60, 1, 1],
      [1600, 120, 3, 0],
    ] as const) {
      const p = new ResolvePass();
      p.setGpuBudgetMs(8, fps);
      const reports: number[] = [];
      p.setOnTierHeavy((info) => reports.push(info.streak));
      for (let i = 0; i < 150; i++) {
        p.frameHooks.gpuSample(8.2);
        resolveInternalSize(
          width,
          width === 798 ? 358 : 900,
          'laptop',
          p.frameHooks,
          16.7,
          8192,
          size,
        );
      }
      expect(p.dynamicResolution?.steps).toEqual([down, up]);
      expect(reports).toEqual(fps === 120 ? [1] : []);
    }
  });

  it('supports pacing GPU budget overrides via setGpuBudgetMs and forwards GPU samples cleanly (#4574)', () => {
    const p = new ResolvePass();
    const seen: number[] = [];
    p.setOnGpuSample((ms) => {
      seen.push(ms);
      if (ms > 10) throw new Error('observer error');
    });
    // Override set before dynres creation applies to initial DynamicResolution.
    p.setGpuBudgetMs(6.5);
    expect(p.frameHooks.internalScale('hero', 8.33)).toBe(QUALITY_TIERS.hero.internalScaleMax);
    expect(p.dynamicResolution?.budgetMs).toBe(6.5);

    // Ignores invalid budgets while forwarding GPU samples and isolating listener throws.
    p.setGpuBudgetMs(Number.NaN);
    p.setGpuBudgetMs(-1);
    expect(p.dynamicResolution?.budgetMs).toBe(6.5);

    p.frameHooks.gpuSample(4.25);
    p.frameHooks.gpuSample(15);
    expect(seen).toEqual([4.25, 15]);

    // Passing null restores the active tier's default budget (12 ms hero / 8 ms laptop).
    p.setGpuBudgetMs(null);
    expect(p.dynamicResolution?.budgetMs).toBe(FRAME_BUDGET_MS.gpuHero);
    p.frameHooks.internalScale('laptop', 16.7);
    expect(p.dynamicResolution?.budgetMs).toBe(FRAME_BUDGET_MS.gpu);

    p.setOnGpuSample(null);
    p.frameHooks.gpuSample(3.5);
    expect(seen).toEqual([4.25, 15]);
  });
});
