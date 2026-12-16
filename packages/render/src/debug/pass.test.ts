import { type FrameContext, PASS_ORDER, type RingSpec } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import debugGridFactory, { DEBUG_GRID_ORDER, DEBUG_GRID_WGSL, flag } from './pass.ts';
import { debugRing } from './ring.ts';

describe('DebugGridPass ordering (#455)', () => {
  it('runs after every scene pass and strictly before resolve (800) and post (850)', () => {
    const pass = debugGridFactory();
    expect(flag).toBe('debug-grid');
    expect(pass.name).toBe('debug');
    expect(pass.order).toBe(DEBUG_GRID_ORDER);

    // Strictly after all scene/geometry/water/atmosphere/cloud passes.
    const scenePasses = [
      PASS_ORDER.prepare,
      PASS_ORDER.shadows,
      PASS_ORDER.sky,
      PASS_ORDER.prepass,
      PASS_ORDER.ambient,
      PASS_ORDER.terrain,
      PASS_ORDER.trees,
      PASS_ORDER.groundcover,
      PASS_ORDER.sceneCopy,
      PASS_ORDER.reflections,
      PASS_ORDER.water,
      PASS_ORDER.atmosphere,
      PASS_ORDER.clouds,
    ];
    for (const order of scenePasses) {
      expect(pass.order).toBeGreaterThan(order);
    }

    // Strictly before M1.5 resolve (TAA) and post (tone map / presentation), so HDR
    // `ctx.colorView` output is captured and displayed instead of overwritten or skipped.
    expect(pass.order).toBeLessThan(PASS_ORDER.resolve);
    expect(pass.order).toBeLessThan(PASS_ORDER.post);
    expect(pass.order).toBeLessThan(PASS_ORDER.debug);
  });

  it('rolls back init() on OOM or mid-init destroy and skips non-finite origin/ring in encode() (#896)', async () => {
    const prevStage = globalThis.GPUShaderStage;
    const prevUsage = globalThis.GPUBufferUsage;
    (globalThis as { GPUShaderStage?: unknown }).GPUShaderStage = { FRAGMENT: 2 };
    (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage = {
      UNIFORM: 0x40,
      COPY_DST: 0x08,
    };
    try {
      let resolvePipeline!: (p: GPURenderPipeline) => void;
      const createdBuffers: Array<{ destroyed: boolean }> = [];
      let failBuffer = false;
      const writes: Float32Array[] = [];
      let renderPasses = 0;

      const makeDevice = (asyncPipeline: boolean) =>
        ({
          createBindGroupLayout: () => ({}),
          createShaderModule: () => ({}),
          createPipelineLayout: () => ({}),
          createRenderPipelineAsync: () =>
            asyncPipeline
              ? new Promise<GPURenderPipeline>((res) => {
                  resolvePipeline = res;
                })
              : Promise.resolve({} as GPURenderPipeline),
          createBuffer: () => {
            if (failBuffer) throw new Error('OOM on debug grid params');
            const rec = { destroyed: false };
            createdBuffers.push(rec);
            return {
              destroy() {
                rec.destroyed = true;
              },
            };
          },
          createBindGroup: () => ({}),
          queue: {
            writeBuffer(_buf: GPUBuffer, _offset: number, data: Float32Array) {
              writes.push(new Float32Array(data));
            },
          },
        }) as unknown as GPUDevice;

      const makeCtx = (
        circumferenceM: number,
        origin: { absS: number; u: number; h: number },
      ): FrameContext =>
        ({
          ring: { circumferenceM } as RingSpec,
          origin,
          frameUniforms: {} as GPUBuffer,
          colorView: {} as GPUTextureView,
          depthView: {} as GPUTextureView,
          encoder: {
            beginRenderPass() {
              renderPasses++;
              return {
                setPipeline() {},
                setBindGroup() {},
                draw() {},
                end() {},
              } as unknown as GPURenderPassEncoder;
            },
          } as unknown as GPUCommandEncoder,
        }) as unknown as FrameContext;

      // 1. Mid-init destroy does not allocate or retain params buffer.
      const pass = debugGridFactory();
      const pending = pass.init(makeDevice(true), {} as RingSpec);
      pass.destroy();
      resolvePipeline({} as GPURenderPipeline);
      await pending;
      expect(createdBuffers).toHaveLength(0);

      // 2. OOM on params buffer rolls back cleanly and encode() remains a no-op.
      failBuffer = true;
      await expect(pass.init(makeDevice(false), {} as RingSpec)).rejects.toThrow(
        'OOM on debug grid params',
      );
      pass.encode(makeCtx(1000, { absS: 10, u: 0, h: 5 }));
      expect(writes).toHaveLength(0);
      expect(renderPasses).toBe(0);

      // 3. Successful init skips non-finite / non-positive ring & origin values without writing NaN.
      failBuffer = false;
      await pass.init(makeDevice(false), {} as RingSpec);
      pass.encode(makeCtx(0, { absS: 10, u: 0, h: 5 }));
      pass.encode(makeCtx(-1000, { absS: 10, u: 0, h: 5 }));
      pass.encode(makeCtx(Number.NaN, { absS: 10, u: 0, h: 5 }));
      pass.encode(makeCtx(1000, { absS: Number.POSITIVE_INFINITY, u: 0, h: 5 }));
      pass.encode(makeCtx(1000, { absS: 10, u: Number.NaN, h: 5 }));
      pass.encode(makeCtx(1000, { absS: 10, u: 0, h: Number.NEGATIVE_INFINITY }));
      expect(writes).toHaveLength(0);
      expect(renderPasses).toBe(0);

      // 4. Valid origin uploads finite uniforms and wraps signed distance to s = 0 cleanly.
      pass.encode(makeCtx(1000, { absS: 1800, u: -12.5, h: 42 }));
      expect(writes).toHaveLength(1);
      expect(renderPasses).toBe(1);
      expect(Array.from(writes[0] ?? [])).toEqual([800, 200, -12.5, 42]);

      // 5. Extreme finite circumference / negative absS never overflow `C - absS` into NaN (#966).
      pass.encode(makeCtx(1e308, { absS: -1e308, u: 0, h: 10 }));
      expect(writes).toHaveLength(2);
      expect(Array.from(writes[1] ?? []).every((v) => Number.isFinite(v))).toBe(true);
      expect(writes[1]?.[1]).toBe(0);

      // 6. Throwing during draw() closes the render pass and clears color/depth attachment views (#1333).
      let throwEnds = 0;
      let capturedDesc: GPURenderPassDescriptor | undefined;
      expect(() =>
        pass.encode({
          ring: { circumferenceM: 1000 } as RingSpec,
          origin: { absS: 10, u: 0, h: 5 },
          frameUniforms: {} as GPUBuffer,
          colorView: { tag: 'color' } as unknown as GPUTextureView,
          depthView: { tag: 'depth' } as unknown as GPUTextureView,
          encoder: {
            beginRenderPass(desc: GPURenderPassDescriptor) {
              capturedDesc = desc;
              return {
                setPipeline() {},
                setBindGroup() {},
                draw() {
                  throw new Error('simulated debug grid draw error');
                },
                end() {
                  throwEnds++;
                },
              } as unknown as GPURenderPassEncoder;
            },
          } as unknown as GPUCommandEncoder,
        } as unknown as FrameContext),
      ).toThrow(/simulated debug grid draw error/);
      expect(throwEnds).toBe(1);
      const colorAtt = Array.from(capturedDesc?.colorAttachments ?? [])[0];
      expect(colorAtt?.view).toBeUndefined();
      expect(capturedDesc?.depthStencilAttachment?.view).toBeUndefined();

      // 7. Throwing from beginRenderPass() still clears color/depth attachment views, sync pipeline fallback works, and WGSL avoids eager div-by-zero/normalize UB (#1639).
      let beginThrowDesc: GPURenderPassDescriptor | undefined;
      expect(() =>
        pass.encode({
          ring: { circumferenceM: 1000 } as RingSpec,
          origin: { absS: 10, u: 0, h: 5 },
          frameUniforms: {} as GPUBuffer,
          colorView: { tag: 'color-begin' } as unknown as GPUTextureView,
          depthView: { tag: 'depth-begin' } as unknown as GPUTextureView,
          encoder: {
            beginRenderPass(desc: GPURenderPassDescriptor) {
              beginThrowDesc = desc;
              throw new Error('simulated debug grid beginRenderPass error');
            },
          } as unknown as GPUCommandEncoder,
        } as unknown as FrameContext),
      ).toThrow(/simulated debug grid beginRenderPass error/);
      const beginColorAtt = Array.from(beginThrowDesc?.colorAttachments ?? [])[0];
      expect(beginColorAtt?.view).toBeUndefined();
      expect(beginThrowDesc?.depthStencilAttachment?.view).toBeUndefined();

      let syncCreates = 0;
      const syncDevice = {
        ...makeDevice(false),
        createRenderPipelineAsync: undefined,
        createRenderPipeline: () => {
          syncCreates++;
          return {} as GPURenderPipeline;
        },
      } as unknown as GPUDevice;
      const syncPass = debugGridFactory();
      await syncPass.init(syncDevice, {} as RingSpec);
      expect(syncCreates).toBe(1);
      syncPass.destroy();

      expect(DEBUG_GRID_WGSL).toContain('let safeNegZ = max(-dir.z, 1e-4);');
      expect(DEBUG_GRID_WGSL).toContain('let t = select(camH / safeNegZ, 1.0, miss);');
      expect(DEBUG_GRID_WGSL).toContain('inverseSqrt(max(dirLen2, 1e-8))');
      expect(DEBUG_GRID_WGSL).toContain('let clipValidW = abs(clip.w) > 1e-6;');
      expect(DEBUG_GRID_WGSL).not.toContain('camH / -dir.z');
      expect(DEBUG_GRID_WGSL).not.toContain('normalize(near.xyz / near.w)');

      // 8. Throwing pass.end() clears both color/depth views, nullish ring/origin skips cleanly, and throwing destroy() is isolated.
      let endThrowDesc: GPURenderPassDescriptor | undefined;
      expect(() =>
        pass.encode({
          ring: { circumferenceM: 1000 } as RingSpec,
          origin: { absS: 10, u: 0, h: 5 },
          frameUniforms: {} as GPUBuffer,
          colorView: { tag: 'color-end-throw' } as unknown as GPUTextureView,
          depthView: { tag: 'depth-end-throw' } as unknown as GPUTextureView,
          encoder: {
            beginRenderPass(desc: GPURenderPassDescriptor) {
              endThrowDesc = desc;
              return {
                setPipeline() {},
                setBindGroup() {},
                draw() {},
                end() {
                  throw new Error('simulated debug grid end error');
                },
              } as unknown as GPURenderPassEncoder;
            },
          } as unknown as GPUCommandEncoder,
        } as unknown as FrameContext),
      ).toThrow(/simulated debug grid end error/);
      expect(Array.from(endThrowDesc?.colorAttachments ?? [])[0]?.view).toBeUndefined();
      expect(endThrowDesc?.depthStencilAttachment?.view).toBeUndefined();

      expect(() =>
        pass.encode({
          ring: null,
          origin: null,
        } as unknown as FrameContext),
      ).not.toThrow();

      const throwingDestroyPass = debugGridFactory();
      await throwingDestroyPass.init(
        {
          ...makeDevice(false),
          createBuffer: () => ({
            destroy() {
              throw new Error('lost device');
            },
          }),
        } as unknown as GPUDevice,
        {} as RingSpec,
      );
      expect(() => throwingDestroyPass.destroy()).not.toThrow();
      expect(() => throwingDestroyPass.destroy()).not.toThrow();

      pass.destroy();
      expect(createdBuffers.every((b) => b.destroyed)).toBe(true);
    } finally {
      (globalThis as { GPUShaderStage?: unknown }).GPUShaderStage = prevStage;
      (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage = prevUsage;
    }
  });

  it('keeps debugRing() strictly finite on extreme circumference values (#966)', () => {
    for (const circ of [1e308, Number.MAX_VALUE]) {
      const ring = debugRing(circ);
      expect(Number.isFinite(ring.circumferenceM)).toBe(true);
      expect(ring.circumferenceM).toBeGreaterThan(0);
      expect(Number.isFinite(ring.radiusM)).toBe(true);
      expect(Number.isFinite(ring.spinMps)).toBe(true);
      expect(Number.isFinite(ring.rotationS)).toBe(true);
    }
  });

  it('initializes without browser WebGPU globals, deduplicates steady-state uploads, clamps extreme f32 coords, and uses Metal-3 ordered WGSL guards', async () => {
    const prevStage = globalThis.GPUShaderStage;
    const prevUsage = globalThis.GPUBufferUsage;
    (globalThis as { GPUShaderStage?: unknown }).GPUShaderStage = undefined;
    (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage = undefined;
    try {
      const layoutEntries: GPUBindGroupLayoutEntry[] = [];
      const bufferUsages: number[] = [];
      const writes: Float32Array[] = [];
      let draws = 0;

      const device = {
        createBindGroupLayout(desc: GPUBindGroupLayoutDescriptor) {
          for (const e of desc.entries) layoutEntries.push(e);
          return {};
        },
        createShaderModule: () => ({}),
        createPipelineLayout: () => ({}),
        createRenderPipelineAsync: async () => ({}) as GPURenderPipeline,
        createBuffer(desc: GPUBufferDescriptor) {
          bufferUsages.push(desc.usage);
          return { destroy() {} };
        },
        createBindGroup: () => ({}),
        queue: {
          writeBuffer(_buf: GPUBuffer, _offset: number, data: Float32Array) {
            writes.push(new Float32Array(data));
          },
        },
      } as unknown as GPUDevice;

      const pass = debugGridFactory() as ReturnType<typeof debugGridFactory> & {
        readonly lastUploadedBytes: number;
      };
      await pass.init(device, debugRing());

      // Spec bitflag fallbacks: FRAGMENT = 0x2, UNIFORM | COPY_DST = 0x48.
      expect(layoutEntries.map((e) => e.visibility)).toEqual([0x2, 0x2]);
      expect(bufferUsages).toEqual([0x40 | 0x08]);
      expect(pass.lastUploadedBytes).toBe(0);

      const frameUniforms = {} as GPUBuffer;
      const viewportCalls: number[][] = [];
      const scissorCalls: number[][] = [];
      const makeCtx = (
        circumferenceM: number,
        origin: { absS: number; u: number; h: number },
        extra: {
          width?: number;
          height?: number;
          targets?: { internalWidth?: number; internalHeight?: number };
        } = {},
      ): FrameContext =>
        ({
          ring: { circumferenceM } as RingSpec,
          origin,
          frameUniforms,
          colorView: {} as GPUTextureView,
          depthView: {} as GPUTextureView,
          ...extra,
          encoder: {
            beginRenderPass() {
              return {
                setViewport: (...args: number[]) => {
                  viewportCalls.push(args);
                },
                setScissorRect: (...args: number[]) => {
                  scissorCalls.push(args);
                },
                setPipeline() {},
                setBindGroup() {},
                draw() {
                  draws++;
                },
                end() {},
              } as unknown as GPURenderPassEncoder;
            },
          } as unknown as GPUCommandEncoder,
        }) as unknown as FrameContext;

      // Without explicit dimensions, applySharedColorViewport skips redundant setViewport calls.
      pass.encode(makeCtx(1000, { absS: 250, u: 0, h: 12 }));
      expect(pass.lastUploadedBytes).toBe(16);
      expect(writes).toHaveLength(1);
      expect(draws).toBe(1);
      expect(viewportCalls).toHaveLength(0);
      expect(scissorCalls).toHaveLength(0);

      // Scaled internal target uses internalWidth/Height rather than unscaled ctx dimensions.
      pass.encode(
        makeCtx(
          1000,
          { absS: 250, u: -0, h: 12 },
          { width: 1280, height: 720, targets: { internalWidth: 640, internalHeight: 360 } },
        ),
      );
      expect(pass.lastUploadedBytes).toBe(0);
      expect(writes).toHaveLength(1);
      expect(draws).toBe(2);
      expect(viewportCalls).toEqual([[0, 0, 640, 360, 0, 1]]);
      expect(scissorCalls).toEqual([[0, 0, 640, 360]]);

      // Output dimensions without targets.internalWidth/Height fall back to ctx.width/height.
      pass.encode(makeCtx(1000, { absS: 250, u: -0, h: 12 }, { width: 1280, height: 720 }));
      expect(viewportCalls).toEqual([
        [0, 0, 640, 360, 0, 1],
        [0, 0, 1280, 720, 0, 1],
      ]);
      expect(scissorCalls).toEqual([
        [0, 0, 640, 360],
        [0, 0, 1280, 720],
      ]);

      // Changed origin re-uploads 16 bytes; extreme finite f64 inputs stay finite in f32.
      pass.encode(makeCtx(1e308, { absS: 1e40, u: 1e50, h: -1e50 }));
      expect(pass.lastUploadedBytes).toBe(16);
      expect(writes).toHaveLength(2);
      expect(Array.from(writes[1] ?? []).every((v) => Number.isFinite(v))).toBe(true);

      // Missing encoder / attachments skips cleanly and resets lastUploadedBytes to 0.
      pass.encode({
        ring: { circumferenceM: 1000 } as RingSpec,
        origin: { absS: 0, u: 0, h: 5 },
        frameUniforms,
        colorView: null,
        depthView: null,
        encoder: null,
      } as unknown as FrameContext);
      expect(pass.lastUploadedBytes).toBe(0);

      pass.destroy();
      expect(pass.lastUploadedBytes).toBe(0);

      // Metal-3 fast-math ordered NaN/+Inf guards in WGSL (zero self-equality NaN checks).
      expect(DEBUG_GRID_WGSL).toContain(
        'let hit = (dir.z < -1e-4) && (camH > 0.0) && (camH <= 1e12);',
      );
      expect(DEBUG_GRID_WGSL).toContain('(c >= vec3<f32>(0.0)) & (c <= vec3<f32>(16.0))');
      expect(DEBUG_GRID_WGSL).toContain(
        'let depthFinite = (rawDepth >= -1e20) && (rawDepth <= 1e20);',
      );
      expect(DEBUG_GRID_WGSL).not.toMatch(/\b([A-Za-z0-9_.]+)\s*==\s*\1\b/);
    } finally {
      (globalThis as { GPUShaderStage?: unknown }).GPUShaderStage = prevStage;
      (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage = prevUsage;
    }
  });
});
