import { type FrameContext, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { ONEILL_CYLINDER_PRESETS } from '../sky/oneill.ts';
import {
  isMicroLifeOnOneillWindow,
  MICRO_LIFE_HDR_CAP,
  MICRO_LIFE_UNIFORM_FLOATS,
  microLifeOneillBandPairCount,
  packMicroLifeUniforms,
} from './config.ts';
import {
  buildMicroLifeShaderWgsl,
  createMicroLifePass,
  MICRO_LIFE_SHADER_F16_WGSL,
  MICRO_LIFE_SHADER_WGSL,
  MicroLifePass,
} from './pass.ts';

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

  it('compiles hardware shader-f16 with hue-preserving HDR cap, freezes reducedMotion 0-byte, applies standalone 5-arg viewport, and skips Option B glass bays', async () => {
    expect(MICRO_LIFE_SHADER_WGSL).toBe(buildMicroLifeShaderWgsl(false));
    expect(MICRO_LIFE_SHADER_F16_WGSL).toBe(buildMicroLifeShaderWgsl(true));
    expect(MICRO_LIFE_SHADER_WGSL).not.toContain('enable f16;');
    expect(MICRO_LIFE_SHADER_WGSL).toContain('alias mlf16 = f32;');
    expect(MICRO_LIFE_SHADER_F16_WGSL).toContain('enable f16;');
    expect(MICRO_LIFE_SHADER_F16_WGSL).toContain('alias mlf16 = f16;');
    expect(MICRO_LIFE_SHADER_F16_WGSL).toContain('alias mlvec3 = vec3<f16>;');
    expect(MICRO_LIFE_HDR_CAP).toBeCloseTo(2.4, 5);
    for (const wgsl of [MICRO_LIFE_SHADER_WGSL, MICRO_LIFE_SHADER_F16_WGSL]) {
      expect(wgsl).toContain('fn mlClampHdr(');
      expect(wgsl).not.toContain('pow(');
      expect(wgsl).not.toMatch(/\b(dpdx|dpdy|fwidth)\b/);
      expect(wgsl).not.toMatch(/\bmeta\s*:/);
      for (const m of wgsl.matchAll(
        /smoothstep\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,/g,
      )) {
        expect(Number(m[1])).toBeLessThan(Number(m[2]));
      }
    }

    // reducedMotion uniform packing freezes timeS and maxPulseHz to exact 0 bytes across advancing time.
    const uA = new Float32Array(MICRO_LIFE_UNIFORM_FLOATS);
    const uB = new Float32Array(MICRO_LIFE_UNIFORM_FLOATS);
    const wrap = { sFrac: 0.25, uFrac: 0.5, hFrac: 0.1 };
    const blend = { pollenGain: 0.5, fireflyGain: 0.8, debrisGain: 0.3, coolTint: 0.1 };
    packMicroLifeUniforms(uA, wrap, 0.2, 0.1, 12.5, 42, blend, [1, 1, 1], [0, 0, 1], true);
    packMicroLifeUniforms(uB, wrap, 0.2, 0.1, 9876.5, 42, blend, [1, 1, 1], [0, 0, 1], true);
    expect(uA[3]).toBe(0);
    expect(uA[7]).toBe(0);
    expect(new Uint8Array(uA.buffer)).toEqual(new Uint8Array(uB.buffer));

    // O'Neill Option B 3L+3W band normalization & multi-tile absS(pos) glass-bay skip.
    const base = debugRing();
    const banded = ONEILL_CYLINDER_PRESETS['island-three-banded'];
    const optB: RingSpec = {
      ...base,
      radiusM: banded.radiusM,
      widthM: banded.widthM,
      circumferenceM: banded.circumferenceM,
      ends: 'caps',
      bands: 6,
      generator: 'oneill-banded-v1',
    };
    const optBOdd: RingSpec = { ...optB, bands: 3 };
    const optBDefaulted = { ...optB, bands: undefined } as unknown as RingSpec;
    const optA: RingSpec = { ...optB, bands: 1, generator: 'oneill-habitat-v1' };

    expect(microLifeOneillBandPairCount(base)).toBe(0);
    expect(microLifeOneillBandPairCount(optA)).toBe(0);
    expect(microLifeOneillBandPairCount(optB)).toBe(3);
    expect(microLifeOneillBandPairCount(optBOdd)).toBe(3);
    expect(microLifeOneillBandPairCount(optBDefaulted)).toBe(3);

    const posAtNorm = (sNorm: number) => {
      const absSM = sNorm * optB.circumferenceM;
      const ts0 = Math.floor(absSM / TILE_BASE_M);
      return { ts0, s: absSM - ts0 * TILE_BASE_M, u: 0, h: 12 };
    };
    const landPos = posAtNorm(0.083);
    const glassPos = posAtNorm(0.25);
    expect(glassPos.ts0).toBeGreaterThan(10);
    expect(isMicroLifeOnOneillWindow(base, glassPos)).toBe(false);
    expect(isMicroLifeOnOneillWindow(optA, glassPos)).toBe(false);
    expect(isMicroLifeOnOneillWindow(optB, landPos)).toBe(false);
    expect(isMicroLifeOnOneillWindow(optB, glassPos)).toBe(true);
    expect(isMicroLifeOnOneillWindow(optBOdd, glassPos)).toBe(true);
    expect(isMicroLifeOnOneillWindow(optBDefaulted, glassPos)).toBe(true);

    // Hardware shader-f16 pipeline selection, standalone 5-arg viewport, Option B skip, and destroy() reset.
    const shaderCodes: string[] = [];
    const makeF16Device = (hasF16: boolean) =>
      ({
        features: { has: (f: string) => hasF16 && f === 'shader-f16' },
        queue: { writeBuffer() {} },
        createShaderModule: (d: { code: string }) => {
          shaderCodes.push(d.code);
          return {};
        },
        createBindGroupLayout: () => ({}),
        createPipelineLayout: () => ({}),
        createRenderPipelineAsync: async () => ({}),
        createBuffer: () => ({ destroy: () => {} }),
        createBindGroup: () => ({}),
      }) as unknown as GPUDevice;

    const pass = createMicroLifePass({ reducedMotion: true });
    expect(pass.reducedMotion).toBe(true);
    pass.setReducedMotion(false);
    expect(pass.reducedMotion).toBe(false);

    const f16Device = makeF16Device(true);
    await pass.init(f16Device, optB);
    expect(pass.usingF16).toBe(true);
    expect(shaderCodes.at(-1)).toBe(MICRO_LIFE_SHADER_F16_WGSL);
    pass.setDebugOverride({ skyLight: 0.02, sunVisible: 0, gustStrength: 0.5 });

    const stdCalls: string[] = [];
    const stdEncoder = {
      beginRenderPass: () => ({
        setViewport: (x: number, y: number, w: number, h: number) =>
          stdCalls.push(`vp:${x},${y},${w},${h}`),
        setScissorRect: (x: number, y: number, w: number, h: number) =>
          stdCalls.push(`sc:${x},${y},${w},${h}`),
        setPipeline: () => {},
        setBindGroup: () => {},
        draw: () => stdCalls.push('draw'),
        end: () => stdCalls.push('end'),
      }),
    } as unknown as GPUCommandEncoder;

    // Glass bay -> 0 GPU draws.
    pass.encode({
      device: f16Device,
      frameUniforms: {} as GPUBuffer,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      ring: optB,
      origin: { absS: 0, u: 0, h: 12 },
      quality: 'high',
      width: 1920,
      height: 1080,
      timeS: 10,
      view: { ...glassPos, yaw: 0, pitch: 0 },
      encoder: stdEncoder,
      targets: { internalWidth: 960, internalHeight: 540, outputWidth: 1920, outputHeight: 1080 },
    } as unknown as HifiFrameContext);
    expect(pass.lastInstanceCount).toBe(0);
    expect(pass.lastUsedF16).toBe(false);
    expect(stdCalls).toEqual([]);

    // Land strip -> active draw on f16 pipeline with 5-arg standalone internal viewport.
    pass.encode({
      device: f16Device,
      frameUniforms: {} as GPUBuffer,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      ring: optB,
      origin: { absS: 0, u: 0, h: 12 },
      quality: 'high',
      width: 1920,
      height: 1080,
      timeS: 10,
      view: { ...landPos, yaw: 0, pitch: 0 },
      encoder: stdEncoder,
      targets: { internalWidth: 960, internalHeight: 540, outputWidth: 1920, outputHeight: 1080 },
    } as unknown as HifiFrameContext);
    expect(pass.lastInstanceCount).toBeGreaterThan(0);
    expect(pass.lastUsedF16).toBe(true);
    expect(stdCalls).toEqual(['vp:0,0,960,540', 'sc:0,0,960,540', 'draw', 'end']);

    // destroy() resets usingF16 and lastUsedF16 cleanly.
    pass.destroy();
    expect(pass.usingF16).toBe(false);
    expect(pass.lastUsedF16).toBe(false);

    // f32 fallback when shader-f16 is unavailable.
    await pass.init(makeF16Device(false), base);
    expect(pass.usingF16).toBe(false);
    expect(shaderCodes.at(-1)).toBe(MICRO_LIFE_SHADER_WGSL);
    pass.destroy();
  });

  it('packs VOut varyings & fragment/vertex color ALU into shader-f16 with f16->f32 fallback and binary16/FTZ parity (#736)', async () => {
    expect(MICRO_LIFE_SHADER_WGSL).toContain('alias mlvec2 = vec2<f32>;');
    expect(MICRO_LIFE_SHADER_WGSL).toContain('alias mlvec4 = vec4<f32>;');
    expect(MICRO_LIFE_SHADER_F16_WGSL).toContain('alias mlvec2 = vec2<f16>;');
    expect(MICRO_LIFE_SHADER_F16_WGSL).toContain('alias mlvec4 = vec4<f16>;');

    for (const wgsl of [MICRO_LIFE_SHADER_WGSL, MICRO_LIFE_SHADER_F16_WGSL]) {
      const noComments = wgsl.replace(/\/\/[^\n]*/g, '');
      expect(noComments).toContain('@location(0) uv: mlvec2,');
      expect(noComments).toContain('@location(1) @interpolate(flat, either) color: mlvec3,');
      expect(noComments).toContain('@location(2) @interpolate(flat, either) shape: mlf16,');
      expect(noComments).toContain('fn mlSafeF16Vec3(');
      expect(noComments).toContain('(c32 >= vec3<f32>(0.0)) & (c32 <= vec3<f32>(1e20))');
      expect(noComments).not.toMatch(/\b([A-Za-z0-9_.]+)\s*==\s*\1\b/);
      // Zero bare `h`-suffix float literals so f32 fallback compiles cleanly everywhere.
      expect(noComments).not.toMatch(/\b\d+(?:\.\d+)?h\b/);
    }

    // Token-fenced f16 -> f32 compile rejection fallback.
    let compileAttempts = 0;
    const f16FallbackDev = {
      features: { has: (f: string) => f === 'shader-f16' },
      createShaderModule: () => ({}),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createRenderPipelineAsync: async () => {
        compileAttempts += 1;
        if (compileAttempts === 1) throw new Error('simulated micro-life f16 compile rejection');
        return {};
      },
      createBuffer: () => ({ destroy() {} }),
      createBindGroup: () => ({}),
      queue: { writeBuffer() {} },
    } as unknown as GPUDevice;

    const fallbackPass = createMicroLifePass();
    await fallbackPass.init(f16FallbackDev, debugRing());
    expect(fallbackPass.usingF16).toBe(false);
    expect(compileAttempts).toBeGreaterThanOrEqual(2);
    fallbackPass.destroy();

    // Pure IEEE-754 binary16 + FTZ parity check for micro-life polynomial falloff + core & hue-preserving mlSafeF16Vec3.
    const f32View = new Float32Array(1);
    const u32View = new Uint32Array(f32View.buffer);
    const hFtz = (x: number): number => {
      if (!Number.isFinite(x)) return x;
      if (Math.abs(x) < 6.103515625e-5) return 0;
      if (Math.abs(x) > 65504) return Math.sign(x) * Number.POSITIVE_INFINITY;
      f32View[0] = x;
      const bits = u32View[0] ?? 0;
      const sign = (bits >>> 31) & 1;
      const exp = ((bits >>> 23) & 0xff) - 127 + 15;
      const mant = bits & 0x7fffff;
      if (exp <= 0) return 0;
      if (exp >= 31) return (sign ? -1 : 1) * Number.POSITIVE_INFINITY;
      const hMant = (mant + 0x1000) >>> 13;
      const hBits = (sign << 15) | ((exp + (hMant >>> 10)) << 10) | (hMant & 0x3ff);
      const outExp = ((hBits >>> 10) & 0x1f) - 15 + 127;
      const outMant = (hBits & 0x3ff) << 13;
      u32View[0] = ((hBits >>> 15) << 31) | (outExp << 23) | outMant;
      return f32View[0] ?? 0;
    };

    let maxErr = 0;
    for (let i = 0; i <= 50; i++) {
      const r2 = (i / 50) * 0.99;
      for (const isWisp of [false, true]) {
        const w32 = 1 - r2;
        const w2_32 = w32 * w32;
        const w4_32 = w2_32 * w2_32;
        const w8_32 = w4_32 * w4_32;
        const ref = Math.min(
          2,
          (isWisp ? w4_32 : w4_32 * w32) + w8_32 * w4_32 * w2_32 * (isWisp ? 0.38 : 0.75),
        );

        const r2H = hFtz(r2);
        const wH = hFtz(1 - r2H);
        const w2H = hFtz(wH * wH);
        const w4H = hFtz(w2H * w2H);
        const w8H = hFtz(w4H * w4H);
        const fallH = isWisp ? w4H : hFtz(w4H * wH);
        const coreH = hFtz(hFtz(hFtz(w8H * w4H) * w2H) * hFtz(isWisp ? 0.38 : 0.75));
        const got = Math.min(2, hFtz(fallH + coreH));
        maxErr = Math.max(maxErr, Math.abs(got - ref));
      }
    }
    expect(maxErr).toBeLessThan(0.003);

    // Worst-case extreme red star [50000, 10000, 5000] at gain=16 stays < 65504 and preserves R > 2*B hue.
    const rawStar = [50000, 10000, 5000];
    const peak = Math.max(...rawStar);
    const scale = peak > 64 ? 64 / peak : 1;
    const starH = rawStar.map((c) => hFtz(c * scale));
    const maxRawRgb = starH.map((c) => hFtz(hFtz(c * hFtz(16 * 1.93 * 0.85)) * hFtz(2.0)));
    for (const ch of maxRawRgb) {
      expect(Number.isFinite(ch)).toBe(true);
      expect(ch).toBeLessThan(65504);
    }
    expect(maxRawRgb[0]).toBeGreaterThan((maxRawRgb[2] ?? 0) * 4);
  });

  it('scales gains and instances via setSerenityGain, skips draws at <= 0.005, and suppresses fireflies (#6553)', async () => {
    const ring = debugRing();
    const pass = new MicroLifePass();
    const writes: Float32Array[] = [];
    const drawCounts: number[] = [];
    const mock = makeMockDevice();
    mock.device.queue.writeBuffer = (_buf, _off, data) => {
      const view = data as Float32Array;
      writes.push(
        new Float32Array(view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength)),
      );
    };
    await pass.init(mock.device, ring);
    pass.setDebugOverride({ skyLight: 0.22, sunVisible: 0.2, gustStrength: 0.4, altitudeM: 5 });

    const makeCtx = (quality: 'high' | 'low') =>
      ({
        frameUniforms: {} as GPUBuffer,
        colorView: {},
        depthView: {} as GPUTextureView,
        quality,
        timeS: 12,
        view: { ts0: 0, s: 0, u: 0, h: 5, yaw: 0, pitch: 0 },
        encoder: {
          beginRenderPass: () => ({
            setPipeline() {},
            setBindGroup() {},
            draw(_v: number, instances: number) {
              drawCounts.push(instances);
            },
            end() {},
          }),
        },
      }) as unknown as FrameContext;

    // Default (standalone / rich): full 384 instances and unscaled gains.
    pass.encode(makeCtx('high'));
    expect(drawCounts).toEqual([384]);
    expect(pass.lastInstanceCount).toBe(384);
    const base = writes[0];
    expect(base).toBeDefined();
    expect(base?.[21]).toBeGreaterThan(0.1); // fireflyGain
    expect(base?.[22]).toBeGreaterThan(0.1); // debrisGain

    // Serene scaling (0.5 gain, 0.75 density): 288 high / 144 low instances and scaled gains.
    pass.setSerenityGain(0.5, 0.75);
    pass.encode(makeCtx('high'));
    pass.encode(makeCtx('low'));
    expect(drawCounts.slice(1)).toEqual([288, 144]);
    const serene = writes[1];
    expect(serene?.[20]).toBeCloseTo((base?.[20] ?? 0) * 0.5, 5);
    expect(serene?.[21]).toBeCloseTo((base?.[21] ?? 0) * 0.5, 5);
    expect(serene?.[22]).toBeCloseTo((base?.[22] ?? 0) * 0.5, 5);

    // Firefly suppression zeros fireflyGain while preserving debris/pollen.
    pass.setFireflySuppressed(true);
    pass.encode(makeCtx('high'));
    const suppressed = writes[3];
    expect(suppressed?.[21]).toBe(0);
    expect(suppressed?.[22]).toBeCloseTo((base?.[22] ?? 0) * 0.5, 5);

    // Clearing suppression restores fireflyGain.
    pass.setFireflySuppressed(false);
    pass.encode(makeCtx('high'));
    expect(writes[4]?.[21]).toBeCloseTo((base?.[21] ?? 0) * 0.5, 5);

    // Minimal / silent / non-finite: strict 0 draws and 0 buffer writes.
    const writesBefore = writes.length;
    const drawsBefore = drawCounts.length;
    for (const [g, d] of [
      [0, 0],
      [0.005, 1],
      [1, 0],
      [Number.NaN, 1],
      [1, Number.NaN],
    ] as const) {
      pass.setSerenityGain(g, d);
      pass.encode(makeCtx('high'));
      expect(pass.lastInstanceCount).toBe(0);
    }
    expect(writes.length).toBe(writesBefore);
    expect(drawCounts.length).toBe(drawsBefore);

    // Very small gain (> 0.005) that pushes all scaled blend channels <= 0.002 also skips draw.
    pass.setSerenityGain(0.006, 1);
    pass.setDebugOverride({ skyLight: 0.0, sunVisible: 0, gustStrength: 0, altitudeM: 5 });
    pass.setFireflySuppressed(true);
    pass.encode(makeCtx('high'));
    expect(pass.lastInstanceCount).toBe(0);
    expect(writes.length).toBe(writesBefore);
    expect(drawCounts.length).toBe(drawsBefore);
  });
});
