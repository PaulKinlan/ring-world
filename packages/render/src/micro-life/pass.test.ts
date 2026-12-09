import type { FrameContext } from '@arcward/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { MICRO_LIFE_SHADER_WGSL, MicroLifePass } from './pass.ts';

function makeMockDevice(opts: { throwOnPipeline?: boolean } = {}) {
  const createdBuffers: string[] = [];
  const destroyedBuffers: string[] = [];
  const bindGroupBufferIds: number[] = [];
  const bindGroupDepthViews: unknown[] = [];
  let bufferId = 0;

  const device = {
    queue: { writeBuffer() {} },
    createShaderModule: () => ({}),
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createBuffer(desc: { label?: string }) {
      const id = ++bufferId;
      const label = `${desc.label ?? 'buf'}-${id}`;
      createdBuffers.push(label);
      return {
        __id: id,
        destroy: () => destroyedBuffers.push(label),
      };
    },
    createRenderPipeline() {
      if (opts.throwOnPipeline) throw new Error('pipeline failed');
      return {};
    },
    createBindGroup(desc: { entries: Array<{ binding: number; resource: unknown }> }) {
      const entry = desc.entries.find((e) => e.binding === 1);
      const res = entry?.resource as { buffer?: { __id?: number } } | undefined;
      bindGroupBufferIds.push(res?.buffer?.__id ?? -1);
      const depthEntry = desc.entries.find((e) => e.binding === 2);
      bindGroupDepthViews.push(depthEntry?.resource);
      return {};
    },
  } as unknown as GPUDevice;

  return { device, createdBuffers, destroyedBuffers, bindGroupBufferIds, bindGroupDepthViews };
}

describe('MicroLifePass lifecycle & guards (#709, #736)', () => {
  let origStage: unknown;
  let origBuf: unknown;

  beforeEach(() => {
    const g = globalThis as Record<string, unknown>;
    origStage = g.GPUShaderStage;
    origBuf = g.GPUBufferUsage;
    g.GPUShaderStage = { VERTEX: 1, FRAGMENT: 2 };
    g.GPUBufferUsage = { UNIFORM: 1, COPY_DST: 2 };
  });

  afterEach(() => {
    const g = globalThis as Record<string, unknown>;
    g.GPUShaderStage = origStage;
    g.GPUBufferUsage = origBuf;
  });

  it('destroys prior paramsBuffer, rebuilds bindGroup on re-init or depthView resize, omits depthStencilAttachment, and cleans up on pipeline failure', async () => {
    const ring = debugRing();
    const pass = new MicroLifePass();
    const mock = makeMockDevice();
    await pass.init(mock.device, ring);

    const sharedFrameUniforms = {} as GPUBuffer;
    const depthView1 = { tag: 'depth-1' } as unknown as GPUTextureView;
    const depthView2 = { tag: 'depth-2' } as unknown as GPUTextureView;
    const passDescs: GPURenderPassDescriptor[] = [];
    const drawCalls: Array<[number, number]> = [];
    const fakeCtx = {
      frameUniforms: sharedFrameUniforms,
      colorView: {},
      depthView: depthView1,
      quality: 'high',
      timeS: 10,
      view: { ts0: 0, s: 0, u: 0, h: 10, yaw: 0, pitch: 0 },
      encoder: {
        beginRenderPass: (desc: GPURenderPassDescriptor) => {
          passDescs.push(desc);
          return {
            setPipeline() {},
            setBindGroup() {},
            draw(vertexCount: number, instanceCount: number) {
              drawCalls.push([vertexCount, instanceCount]);
            },
            end() {},
          };
        },
      },
    } as unknown as FrameContext;

    pass.encode(fakeCtx);
    expect(mock.bindGroupBufferIds).toEqual([1]);
    expect(mock.bindGroupDepthViews).toEqual([depthView1]);
    expect(passDescs[0]?.depthStencilAttachment).toBeUndefined();
    expect(drawCalls[0]).toEqual([4, 384]);

    // Depth view replacement (e.g. viewport resize) must rebuild the bind group with the new view.
    (fakeCtx as { depthView: GPUTextureView }).depthView = depthView2;
    pass.encode(fakeCtx);
    expect(mock.bindGroupBufferIds).toEqual([1, 1]);
    expect(mock.bindGroupDepthViews).toEqual([depthView1, depthView2]);

    // Re-init must destroy buffer 1 and invalidate the cached bindGroup so encode binds buffer 2.
    await pass.init(mock.device, ring);
    expect(mock.destroyedBuffers).toEqual(['micro-life-uniforms-1']);
    pass.encode(fakeCtx);
    expect(mock.bindGroupBufferIds).toEqual([1, 1, 2]);
    expect(mock.bindGroupDepthViews).toEqual([depthView1, depthView2, depthView2]);

    // Pipeline creation error must fail before allocating any paramsBuffer (0 VRAM leaked).
    const failing = makeMockDevice({ throwOnPipeline: true });
    await expect(pass.init(failing.device, ring)).rejects.toThrow('pipeline failed');
    expect(failing.createdBuffers).toEqual([]);
    expect(failing.destroyedBuffers).toEqual([]);
    pass.destroy();
  });

  it('coalesces into depthless sharedColorPass (with viewport/scissor reset) and falls back when shared.hasDepth is true', async () => {
    const ring = debugRing();
    const pass = new MicroLifePass();
    pass.setDebugOverride({ skyLight: 0.02, sunVisible: 0, gustStrength: 0.5 });
    const mock = makeMockDevice();
    await pass.init(mock.device, ring);

    let beginRenderPassCount = 0;
    const sharedCalls: string[] = [];
    const sharedPass = {
      setViewport(x: number, y: number, w: number, h: number) {
        sharedCalls.push(`viewport:${x},${y},${w},${h}`);
      },
      setScissorRect(x: number, y: number, w: number, h: number) {
        sharedCalls.push(`scissor:${x},${y},${w},${h}`);
      },
      setPipeline() {
        sharedCalls.push('pipe');
      },
      setBindGroup() {
        sharedCalls.push('bind');
      },
      draw(v: number, inst?: number) {
        sharedCalls.push(`draw:${v}x${inst ?? 1}`);
      },
      end() {
        sharedCalls.push('ERROR_CALLED_END');
      },
    } as unknown as GPURenderPassEncoder;

    const baseCtx: HifiFrameContext = {
      device: mock.device,
      frameUniforms: {} as GPUBuffer,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      ring,
      origin: { absS: 0, u: 0, h: 10 },
      quality: 'high',
      width: 2560,
      height: 1440,
      timeS: 10,
      view: { ts0: 0, s: 0, u: 0, h: 10, yaw: 0, pitch: 0 } as FrameContext['view'],
      encoder: {
        beginRenderPass: () => {
          beginRenderPassCount++;
          return { setPipeline() {}, setBindGroup() {}, draw() {}, end() {} };
        },
      } as unknown as GPUCommandEncoder,
      sharedColorPass: { encoder: sharedPass, hasDepth: false },
    };

    // Depthless host pass (e.g. CloudsPass composite): coalesces cleanly with 0 beginRenderPass calls.
    pass.encode(baseCtx);
    expect(beginRenderPassCount).toBe(0);
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastInstanceCount).toBe(384);
    expect(sharedCalls).toEqual([
      'viewport:0,0,2560,1440',
      'scissor:0,0,2560,1440',
      'pipe',
      'bind',
      'draw:4x384',
    ]);

    // Depth-attached host pass (hasDepth=true, writable): falls back to its own depthless render pass cleanly.
    sharedCalls.length = 0;
    baseCtx.sharedColorPass = { encoder: sharedPass, hasDepth: true };
    pass.encode(baseCtx);
    expect(beginRenderPassCount).toBe(1);
    expect(pass.lastCoalesced).toBe(false);
    expect(pass.lastInstanceCount).toBe(384);
    expect(sharedCalls).toEqual([]);

    // Read-only depth host pass (e.g. AtmospherePass): coalesces cleanly with 0 extra beginRenderPass calls (#2080).
    baseCtx.sharedColorPass = { encoder: sharedPass, hasDepth: true, hasReadOnlyDepth: true };
    pass.encode(baseCtx);
    expect(beginRenderPassCount).toBe(1);
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastInstanceCount).toBe(384);
    expect(sharedCalls).toEqual([
      'viewport:0,0,2560,1440',
      'scissor:0,0,2560,1440',
      'pipe',
      'bind',
      'draw:4x384',
    ]);

    pass.destroy();
  });

  it('sanitizes non-finite view coordinates, timeS, and invalid ring width without NaN uniforms', async () => {
    const writes: Float32Array[] = [];
    const mock = makeMockDevice();
    (
      mock.device.queue as { writeBuffer: (_b: GPUBuffer, _o: number, data: Float32Array) => void }
    ).writeBuffer = (_buf: GPUBuffer, _off: number, data: Float32Array) => {
      writes.push(new Float32Array(data));
    };
    const pass = new MicroLifePass();
    const ring = { ...debugRing(), widthM: Number.NaN };
    await pass.init(mock.device, ring);
    pass.setDebugOverride({ skyLight: 0.9, sunVisible: 1.0, gustStrength: 0.4 });

    const sharedPass = {
      setViewport() {},
      setScissorRect() {},
      setPipeline() {},
      setBindGroup() {},
      draw() {},
    } as unknown as GPURenderPassEncoder;

    pass.encode({
      device: mock.device,
      frameUniforms: {} as GPUBuffer,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      ring,
      origin: { absS: 0, u: 0, h: 10 },
      quality: 'high',
      width: 1280,
      height: 720,
      timeS: Number.NaN,
      view: {
        ts0: Number.NaN,
        s: Number.POSITIVE_INFINITY,
        u: Number.NaN,
        h: Number.NEGATIVE_INFINITY,
        yaw: Number.NaN,
        pitch: Number.NaN,
      } as FrameContext['view'],
      encoder: {} as GPUCommandEncoder,
      sharedColorPass: { encoder: sharedPass, hasDepth: false },
    } as HifiFrameContext);

    expect(writes).toHaveLength(1);
    for (const v of writes[0] as Float32Array) {
      expect(Number.isFinite(v)).toBe(true);
    }
    pass.destroy();
  });

  it('skips drawing at high altitude (520 m) and underwater (-2 m) (#1177)', async () => {
    const ring = debugRing();
    const pass = new MicroLifePass();
    const mock = makeMockDevice();
    await pass.init(mock.device, ring);

    let beginRenderPassCount = 0;
    const drawCalls: Array<[number, number]> = [];
    const makeCtx = (h: number) =>
      ({
        frameUniforms: {} as GPUBuffer,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        quality: 'high',
        timeS: 10,
        view: { ts0: 0, s: 0, u: 0, h, yaw: 0, pitch: 0 },
        encoder: {
          beginRenderPass: () => {
            beginRenderPassCount++;
            return {
              setPipeline() {},
              setBindGroup() {},
              draw(v: number, inst: number) {
                drawCalls.push([v, inst]);
              },
              end() {},
            };
          },
        },
      }) as unknown as FrameContext;

    // High altitude (520 m, e.g. flying over Kulnon at 837 m): zero-draw fast path.
    pass.encode(makeCtx(520));
    expect(beginRenderPassCount).toBe(0);
    expect(drawCalls).toHaveLength(0);
    expect(pass.lastInstanceCount).toBe(0);

    // Underwater (-2 m): zero-draw fast path.
    pass.encode(makeCtx(-2));
    expect(beginRenderPassCount).toBe(0);
    expect(drawCalls).toHaveLength(0);
    expect(pass.lastInstanceCount).toBe(0);

    // Ground level (10 m): draws normally.
    pass.encode(makeCtx(10));
    expect(beginRenderPassCount).toBe(1);
    expect(drawCalls).toEqual([[4, 384]]);
    expect(pass.lastInstanceCount).toBe(384);

    pass.destroy();
  });

  it('sizes coalesced viewport/scissor from internal targets under TAA dynres, cancels stale async init, and closes standalone pass on throw (#1290)', async () => {
    const ring = debugRing();
    const pass = new MicroLifePass();

    // 1. Stale async pipeline compilation destroyed mid-flight allocates zero paramsBuffers.
    let resolveStale!: (p: GPURenderPipeline) => void;
    const staleCreated: string[] = [];
    const asyncDevice = {
      queue: { writeBuffer() {} },
      createShaderModule: () => ({}),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createBuffer(desc: { label?: string }) {
        staleCreated.push(desc.label ?? 'buf');
        return {
          destroy: () => {},
        };
      },
      createRenderPipelineAsync() {
        return new Promise<GPURenderPipeline>((res) => {
          resolveStale = res;
        });
      },
      createBindGroup: () => ({}),
    } as unknown as GPUDevice;

    const pendingInit = pass.init(asyncDevice, ring);
    pass.destroy();
    resolveStale({} as GPURenderPipeline);
    await pendingInit;
    expect(staleCreated).toEqual([]);

    // 2. Coalesced sharedColorPass uses targets.internalWidth/Height instead of output ctx.width/Height.
    const mock = makeMockDevice();
    await pass.init(mock.device, ring);
    pass.setDebugOverride({ skyLight: 0.02, sunVisible: 0, gustStrength: 0.5 });
    const sharedCalls: string[] = [];
    const sharedPass = {
      setViewport(x: number, y: number, w: number, h: number) {
        sharedCalls.push(`viewport:${x},${y},${w},${h}`);
      },
      setScissorRect(x: number, y: number, w: number, h: number) {
        sharedCalls.push(`scissor:${x},${y},${w},${h}`);
      },
      setPipeline() {},
      setBindGroup() {},
      draw() {},
      end() {},
    } as unknown as GPURenderPassEncoder;

    pass.encode({
      device: mock.device,
      frameUniforms: {} as GPUBuffer,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      ring,
      origin: { absS: 0, u: 0, h: 10 },
      quality: 'high',
      width: 2560,
      height: 1440,
      timeS: 10,
      view: { ts0: 0, s: 0, u: 0, h: 10, yaw: 0, pitch: 0 },
      encoder: {} as GPUCommandEncoder,
      targets: { internalWidth: 1280, internalHeight: 720, outputWidth: 2560, outputHeight: 1440 },
      sharedColorPass: { encoder: sharedPass, hasDepth: false },
    } as unknown as HifiFrameContext);
    expect(sharedCalls).toEqual(['viewport:0,0,1280,720', 'scissor:0,0,1280,720']);

    // 3. Standalone beginRenderPass closes the pass and clears #colorAttachment.view on draw throw.
    let ended = 0;
    let lastDesc: GPURenderPassDescriptor | undefined;
    expect(() =>
      pass.encode({
        device: mock.device,
        frameUniforms: {} as GPUBuffer,
        colorView: { tag: 'color' } as unknown as GPUTextureView,
        depthView: {} as GPUTextureView,
        ring,
        origin: { absS: 0, u: 0, h: 10 },
        quality: 'high',
        width: 1280,
        height: 720,
        timeS: 10,
        view: { ts0: 0, s: 0, u: 0, h: 10, yaw: 0, pitch: 0 },
        encoder: {
          beginRenderPass(desc: GPURenderPassDescriptor) {
            lastDesc = desc;
            return {
              setPipeline() {},
              setBindGroup() {},
              draw() {
                throw new Error('simulated draw throw');
              },
              end() {
                ended++;
              },
            };
          },
        } as unknown as GPUCommandEncoder,
      } as unknown as FrameContext),
    ).toThrow(/simulated draw throw/);
    expect(ended).toBe(1);
    const att = Array.from(lastDesc?.colorAttachments ?? [])[0];
    expect(att?.view).toBeUndefined();

    // 4. Partial/invalid `targets` falls back to ctx.width/ctx.height, and beginRenderPass throw clears #colorAttachment.view (#1608).
    sharedCalls.length = 0;
    pass.encode({
      device: mock.device,
      frameUniforms: {} as GPUBuffer,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      ring,
      origin: { absS: 0, u: 0, h: 10 },
      quality: 'high',
      width: 1920,
      height: 1080,
      timeS: 10,
      view: { ts0: 0, s: 0, u: 0, h: 10, yaw: 0, pitch: 0 },
      encoder: {} as GPUCommandEncoder,
      targets: {
        internalWidth: Number.NaN,
        internalHeight: 0,
      } as unknown as HifiFrameContext['targets'],
      sharedColorPass: { encoder: sharedPass, hasDepth: false },
    } as unknown as HifiFrameContext);
    expect(sharedCalls).toEqual(['viewport:0,0,1920,1080', 'scissor:0,0,1920,1080']);

    let throwDesc: GPURenderPassDescriptor | undefined;
    expect(() =>
      pass.encode({
        device: mock.device,
        frameUniforms: {} as GPUBuffer,
        colorView: { tag: 'color-throw' } as unknown as GPUTextureView,
        depthView: {} as GPUTextureView,
        ring,
        origin: { absS: 0, u: 0, h: 10 },
        quality: 'high',
        width: 1280,
        height: 720,
        timeS: 10,
        view: { ts0: 0, s: 0, u: 0, h: 10, yaw: 0, pitch: 0 },
        encoder: {
          beginRenderPass(desc: GPURenderPassDescriptor) {
            throwDesc = desc;
            throw new Error('simulated beginRenderPass throw');
          },
        } as unknown as GPUCommandEncoder,
      } as unknown as FrameContext),
    ).toThrow(/simulated beginRenderPass throw/);
    const throwAtt = Array.from(throwDesc?.colorAttachments ?? [])[0];
    expect(throwAtt?.view).toBeUndefined();

    // 5. WGSL guards box divisors, singular centerClip.w, empty depthDims, u32 cast & freq clamp (#1608).
    expect(MICRO_LIFE_SHADER_WGSL).toContain('max(ml.box.x, 1e-4)');
    expect(MICRO_LIFE_SHADER_WGSL).toContain('max(ml.box.y, 1e-4)');
    expect(MICRO_LIFE_SHADER_WGSL).toContain('centerClip.w <= 1e-6');
    expect(MICRO_LIFE_SHADER_WGSL).toContain('depthDims.x > 0 && depthDims.y > 0');
    expect(MICRO_LIFE_SHADER_WGSL).toContain('dims.x <= 0 || dims.y <= 0');
    expect(MICRO_LIFE_SHADER_WGSL).toContain('u32(clamp(ml.box.z, 0.0, 1.0) * 65535.0)');
    expect(MICRO_LIFE_SHADER_WGSL).toContain('clamp(ml.box.w / 0.55, 0.0, 1.0)');
    expect(MICRO_LIFE_SHADER_WGSL).toContain('override ML_HAS_POLLEN: bool = true;');
    expect(MICRO_LIFE_SHADER_WGSL).toContain('override ML_HAS_FIREFLY: bool = true;');
    expect(MICRO_LIFE_SHADER_WGSL).toContain('override ML_HAS_DEBRIS: bool = true;');
    expect(MICRO_LIFE_SHADER_WGSL).toContain('@location(1) @interpolate(flat) color: vec3<f32>,');
    expect(MICRO_LIFE_SHADER_WGSL).toContain('ML_HAS_DEBRIS && shape > 0.5');

    // 6. Throwing rp.end() clears #colorAttachment.view, extreme ts0 wraps finitely, and throwing destroy() is isolated.
    let endThrowDesc: GPURenderPassDescriptor | undefined;
    expect(() =>
      pass.encode({
        device: mock.device,
        frameUniforms: {} as GPUBuffer,
        colorView: { tag: 'color-end-throw' } as unknown as GPUTextureView,
        depthView: {} as GPUTextureView,
        ring,
        origin: { absS: 0, u: 0, h: 10 },
        quality: 'high',
        width: 1280,
        height: 720,
        timeS: 10,
        view: { ts0: 1e308, s: 14, u: 0, h: 10, yaw: 0, pitch: 0 },
        encoder: {
          beginRenderPass(desc: GPURenderPassDescriptor) {
            endThrowDesc = desc;
            return {
              setPipeline() {},
              setBindGroup() {},
              draw() {},
              end() {
                throw new Error('simulated rp.end throw');
              },
            };
          },
        } as unknown as GPUCommandEncoder,
      } as unknown as FrameContext),
    ).toThrow(/simulated rp\.end throw/);
    expect(Array.from(endThrowDesc?.colorAttachments ?? [])[0]?.view).toBeUndefined();

    const throwingDestroyDevice = {
      ...mock.device,
      createBuffer: () => ({
        destroy() {
          throw new Error('device lost');
        },
      }),
    } as unknown as GPUDevice;
    await pass.init(throwingDestroyDevice, ring);
    expect(() => pass.destroy()).not.toThrow();
    expect(() => pass.destroy()).not.toThrow();
  });

  it('lazily compiles and caches specialized override pipelines asynchronously with zero frame stalls and #initToken cancellation', async () => {
    const ring = debugRing();
    const pass = new MicroLifePass();
    const compiled: Array<{
      constants?: Record<string, number>;
      readOnlyDepth: boolean;
      pipeline: GPURenderPipeline;
    }> = [];
    const deferred: Array<{
      constants?: Record<string, number>;
      resolve: (p: GPURenderPipeline) => void;
    }> = [];
    let deferNonDefault = true;

    const asyncDevice = {
      queue: { writeBuffer() {} },
      createShaderModule: () => ({}),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createBuffer: () => ({ destroy: () => {} }),
      createBindGroup: () => ({}),
      createRenderPipelineAsync(desc: GPURenderPipelineDescriptor) {
        const readOnlyDepth = Boolean(desc.depthStencil);
        const constants = desc.vertex.constants as Record<string, number> | undefined;
        const pipeline = {
          tag: `p-${compiled.length}`,
          constants,
          readOnlyDepth,
        } as unknown as GPURenderPipeline;
        compiled.push({ constants, readOnlyDepth, pipeline });
        const isDefault =
          constants?.ML_HAS_POLLEN === 1 &&
          constants?.ML_HAS_FIREFLY === 1 &&
          constants?.ML_HAS_DEBRIS === 1;
        if (!deferNonDefault || isDefault) {
          return Promise.resolve(pipeline);
        }
        return new Promise<GPURenderPipeline>((resolve) => {
          deferred.push({ constants, resolve: () => resolve(pipeline) });
        });
      },
    } as unknown as GPUDevice;

    await pass.init(asyncDevice, ring);
    // init() compiles only the default key=7 (1,1,1) depthless + read-only-depth pair.
    expect(compiled).toHaveLength(2);
    expect(compiled[0]?.constants).toEqual({
      ML_HAS_POLLEN: 1,
      ML_HAS_FIREFLY: 1,
      ML_HAS_DEBRIS: 1,
    });
    expect(compiled[0]?.readOnlyDepth).toBe(false);
    expect(compiled[1]?.readOnlyDepth).toBe(true);

    const usedPipelines: unknown[] = [];
    const sharedFrameUniforms = {} as GPUBuffer;
    const depthView = {} as GPUTextureView;
    const makeCtx = (readOnlyShared = false): FrameContext =>
      ({
        frameUniforms: sharedFrameUniforms,
        colorView: {},
        depthView,
        quality: 'high',
        width: 1280,
        height: 720,
        timeS: 10,
        view: { ts0: 0, s: 0, u: 0, h: 10, yaw: 0, pitch: 0 },
        ...(readOnlyShared
          ? {
              sharedColorPass: {
                hasDepth: true,
                hasReadOnlyDepth: true,
                encoder: {
                  setViewport() {},
                  setScissorRect() {},
                  setPipeline(p: unknown) {
                    usedPipelines.push(p);
                  },
                  setBindGroup() {},
                  draw() {},
                },
              },
            }
          : {}),
        encoder: {
          beginRenderPass: () => ({
            setPipeline(p: unknown) {
              usedPipelines.push(p);
            },
            setBindGroup() {},
            draw() {},
            end() {},
          }),
        },
      }) as unknown as FrameContext;

    // Bright daylight -> specKey = 5 (ML_HAS_POLLEN=1, ML_HAS_FIREFLY=0, ML_HAS_DEBRIS=1).
    pass.setDebugOverride({ skyLight: 0.9, sunVisible: 1, gustStrength: 0.35, altitudeM: 4 });
    pass.encode(makeCtx(false));
    pass.encode(makeCtx(false)); // Deduplicated while key=5 compile is pending.
    expect(compiled).toHaveLength(3); // Only depthless started sequentially inside createSharedColorPipelines.
    expect(compiled[2]?.constants).toEqual({
      ML_HAS_POLLEN: 1,
      ML_HAS_FIREFLY: 0,
      ML_HAS_DEBRIS: 1,
    });
    // Both pending frames fall back cleanly to default key=7 depthless pipeline without stalling.
    expect(usedPipelines).toEqual([compiled[0]?.pipeline, compiled[0]?.pipeline]);

    // Finish both depthless + readOnlyDepth stages of key=5 compilation.
    deferred.shift()?.resolve({} as GPURenderPipeline);
    await Promise.resolve();
    await Promise.resolve();
    expect(compiled).toHaveLength(4);
    deferred.shift()?.resolve({} as GPURenderPipeline);
    await Promise.resolve();
    await Promise.resolve();

    usedPipelines.length = 0;
    pass.encode(makeCtx(false));
    pass.encode(makeCtx(true));
    // Now uses cached specialized depthless + readOnlyDepth slot=5 with zero new compiles.
    expect(compiled).toHaveLength(4);
    expect(usedPipelines).toEqual([compiled[2]?.pipeline, compiled[3]?.pipeline]);

    // Twilight (all 3 active, key=7) hits cached default slot without compiling.
    usedPipelines.length = 0;
    pass.setDebugOverride({ skyLight: 0.28, sunVisible: 1, gustStrength: 0.3, altitudeM: 4 });
    pass.encode(makeCtx(false));
    expect(compiled).toHaveLength(4);
    expect(usedPipelines).toEqual([compiled[0]?.pipeline]);

    // Night (key=3: ML_HAS_POLLEN=0, ML_HAS_FIREFLY=1, ML_HAS_DEBRIS=1) cancelled mid-compile on destroy().
    pass.setDebugOverride({ skyLight: 0.05, sunVisible: 0, gustStrength: 0.25, altitudeM: 4 });
    pass.encode(makeCtx(false));
    expect(compiled).toHaveLength(5);
    pass.destroy();
    deferred.shift()?.resolve({} as GPURenderPipeline);
    await Promise.resolve();
    await Promise.resolve();
    expect(compiled).toHaveLength(5);

    // Re-init after destroy starts with clean cache and resolves synchronously when not deferred.
    deferNonDefault = false;
    await pass.init(asyncDevice, ring);
    pass.setDebugOverride({ skyLight: 0.9, sunVisible: 1, gustStrength: 0.35, altitudeM: 4 });
    pass.encode(makeCtx(false));
    await Promise.resolve();
    await Promise.resolve();
    usedPipelines.length = 0;
    pass.encode(makeCtx(false));
    expect(usedPipelines).toHaveLength(1);
    expect(usedPipelines[0]).not.toBe(compiled[0]?.pipeline);
    pass.destroy();
  });
});
