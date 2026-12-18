// Lifecycle, GPU leak, bind-group invalidation, descriptor reuse, and non-finite input tests
// (#707) covering SkyPass, SkyDelightersPass, and OverviewSkirtPass.
import { emptyViewState, type FrameContext, type RingSpec } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { OverviewSkirtPass } from '../horizon-skirt/pass.ts';
import { SkyDelightersPass } from '../sky-delighters/pass.ts';
import { SKY_ARTIFICIAL_WGSL } from './artificial/index.ts';
import { createSkyPass, SKY_HDR_CAP, SKY_SHADER_F16_WGSL, SKY_SHADER_WGSL } from './pass.ts';
import skyWgsl from './sky.wgsl?raw';

interface TrackedResource {
  readonly label: string;
  destroyed: boolean;
}

interface RecordedPass {
  desc: GPURenderPassDescriptor;
  draws: number;
}

interface MockHarness {
  readonly device: GPUDevice;
  readonly buffers: TrackedResource[];
  readonly textures: TrackedResource[];
  readonly bindGroups: GPUBindGroup[];
  readonly boundBindGroups: GPUBindGroup[];
  readonly passes: RecordedPass[];
  writeBufferCalls: number;
  flushPipelines(): void;
}

interface MockFailOptions {
  deferAsyncPipelines?: boolean;
  failTextureOnCall?: number;
  failAsyncPipeline?: boolean;
}

function makeMockDevice(optionsOrDefer: boolean | MockFailOptions = false): MockHarness {
  const opts =
    typeof optionsOrDefer === 'boolean' ? { deferAsyncPipelines: optionsOrDefer } : optionsOrDefer;
  const deferAsyncPipelines = opts.deferAsyncPipelines ?? false;
  const g = globalThis as Record<string, unknown>;
  g.GPUShaderStage ??= { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
  g.GPUBufferUsage ??= {
    MAP_READ: 1,
    MAP_WRITE: 2,
    COPY_SRC: 4,
    COPY_DST: 8,
    INDEX: 16,
    VERTEX: 32,
    UNIFORM: 64,
    STORAGE: 128,
    INDIRECT: 256,
    QUERY_RESOLVE: 512,
  };
  g.GPUTextureUsage ??= {
    COPY_SRC: 1,
    COPY_DST: 2,
    TEXTURE_BINDING: 4,
    STORAGE_BINDING: 8,
    RENDER_ATTACHMENT: 16,
  };

  const buffers: TrackedResource[] = [];
  const textures: TrackedResource[] = [];
  const bindGroups: GPUBindGroup[] = [];
  const boundBindGroups: GPUBindGroup[] = [];
  const passes: RecordedPass[] = [];
  const pending: Array<() => void> = [];
  let texCall = 0;

  const harness: MockHarness = {
    device: null as unknown as GPUDevice,
    buffers,
    textures,
    bindGroups,
    boundBindGroups,
    passes,
    writeBufferCalls: 0,
    flushPipelines(): void {
      while (pending.length > 0) {
        pending.shift()?.();
      }
    },
  };

  const device = {
    limits: { maxTextureDimension2D: 8192 },
    createBuffer(desc: GPUBufferDescriptor): GPUBuffer {
      const rec: TrackedResource = { label: desc.label ?? 'buffer', destroyed: false };
      buffers.push(rec);
      return {
        label: rec.label,
        destroy() {
          rec.destroyed = true;
        },
      } as unknown as GPUBuffer;
    },
    createTexture(desc: GPUTextureDescriptor): GPUTexture {
      texCall++;
      if (opts.failTextureOnCall === texCall) {
        throw new Error(`mock OOM createTexture #${texCall}`);
      }
      const rec: TrackedResource = { label: desc.label ?? 'texture', destroyed: false };
      textures.push(rec);
      return {
        label: rec.label,
        createView() {
          return {} as GPUTextureView;
        },
        destroy() {
          rec.destroyed = true;
        },
      } as unknown as GPUTexture;
    },
    createSampler: () => ({}) as GPUSampler,
    createShaderModule: () => ({}) as GPUShaderModule,
    createBindGroupLayout: () => ({}) as GPUBindGroupLayout,
    createPipelineLayout: () => ({}) as GPUPipelineLayout,
    createBindGroup: () => {
      const bg = {} as GPUBindGroup;
      bindGroups.push(bg);
      return bg;
    },
    createRenderPipeline: () => ({}) as GPURenderPipeline,
    createRenderPipelineAsync: () => {
      if (opts.failAsyncPipeline) {
        return Promise.reject(new Error('mock pipeline compilation failure'));
      }
      if (!deferAsyncPipelines) return Promise.resolve({} as GPURenderPipeline);
      return new Promise<GPURenderPipeline>((resolve) => {
        pending.push(() => resolve({} as GPURenderPipeline));
      });
    },
    queue: {
      writeBuffer() {
        harness.writeBufferCalls++;
      },
      writeTexture() {},
      submit() {},
    },
  } as unknown as GPUDevice;

  (harness as { device: GPUDevice }).device = device;
  return harness;
}

function makeFrameContext(
  harness: MockHarness,
  ring: RingSpec,
  overrides?: Partial<FrameContext>,
): FrameContext {
  const encoder = {
    beginRenderPass(desc: GPURenderPassDescriptor) {
      const rec: RecordedPass = { desc, draws: 0 };
      harness.passes.push(rec);
      return {
        setPipeline() {},
        setBindGroup(_index: number, group: GPUBindGroup) {
          harness.boundBindGroups.push(group);
        },
        draw() {
          rec.draws++;
        },
        end() {},
      };
    },
  } as unknown as GPUCommandEncoder;

  return {
    device: harness.device,
    encoder,
    colorView: {} as GPUTextureView,
    depthView: {} as GPUTextureView,
    frameUniforms: {} as GPUBuffer,
    view: {
      ...emptyViewState(),
      h: 1.7,
      fovRad: 1,
      timeS: 100,
    },
    origin: { absS: 0, u: 0, h: 0 },
    ring,
    timeS: 100,
    quality: 'high',
    width: 1280,
    height: 720,
    ...overrides,
  };
}

describe('sky, sky-delighters, and horizon-skirt lifecycle & NaN guards (#707)', () => {
  it('destroys prior GPU resources on SkyPass re-init, fences async destroy, and rebuilds bind group', async () => {
    const h = makeMockDevice(true);
    const ring = debugRing();
    const pass = createSkyPass();

    // Start init and destroy while pipeline creation is still awaiting.
    const pendingInit = pass.init(h.device, ring);
    expect(h.buffers.length).toBeGreaterThan(0);
    expect(h.textures.length).toBe(2);
    pass.destroy();
    expect(h.buffers.every((b) => b.destroyed)).toBe(true);
    expect(h.textures.every((t) => t.destroyed)).toBe(true);
    h.flushPipelines();
    await pendingInit;
    pass.encode(makeFrameContext(h, ring));
    expect(h.passes.length).toBe(0);

    // Full init -> encode -> re-init must destroy batch 1 resources and rebuild bind group.
    const syncH = makeMockDevice(false);
    await pass.init(syncH.device, ring);
    const frameUniforms = {} as GPUBuffer;
    pass.encode(makeFrameContext(syncH, ring, { frameUniforms }));
    expect(syncH.passes.length).toBe(1);
    expect(syncH.bindGroups.length).toBe(1);
    const firstBufCount = syncH.buffers.length;
    const firstTexCount = syncH.textures.length;

    await pass.init(syncH.device, ring);
    for (let i = 0; i < firstBufCount; i++) expect(syncH.buffers[i]?.destroyed).toBe(true);
    for (let i = 0; i < firstTexCount; i++) expect(syncH.textures[i]?.destroyed).toBe(true);

    pass.encode(makeFrameContext(syncH, ring, { frameUniforms }));
    expect(syncH.passes.length).toBe(2);
    expect(syncH.bindGroups.length).toBe(2);
    expect(syncH.boundBindGroups[1]).toBe(syncH.bindGroups[1]);

    // Non-finite inputs must not write uniforms or encode passes.
    const writesBeforeBad = syncH.writeBufferCalls;
    pass.encode(makeFrameContext(syncH, ring, { timeS: Number.NaN }));
    pass.encode(makeFrameContext(syncH, { ...ring, radiusM: 0 }));
    expect(syncH.writeBufferCalls).toBe(writesBeforeBad);
    expect(syncH.passes.length).toBe(2);

    pass.destroy();
    expect(syncH.buffers.every((b) => b.destroyed)).toBe(true);
    expect(syncH.textures.every((t) => t.destroyed)).toBe(true);
  });

  it('destroys prior SkyDelightersPass buffer on re-init, reuses descriptor, and ignores post-destroy/NaN encode', async () => {
    const h = makeMockDevice(false);
    const ring = debugRing();
    const pass = new SkyDelightersPass();
    pass.setDebugOverride({ nightGain: 1 });
    const frameUniforms = {} as GPUBuffer;

    await pass.init(h.device, ring);
    pass.encode(makeFrameContext(h, ring, { frameUniforms }));
    pass.encode(makeFrameContext(h, ring, { frameUniforms }));
    expect(h.passes.length).toBe(2);
    expect(h.passes[1]?.desc).toBe(h.passes[0]?.desc);
    expect(h.passes[1]?.desc.colorAttachments).toBe(h.passes[0]?.desc.colorAttachments);
    expect(h.bindGroups.length).toBe(1);

    // Re-init must destroy first buffer and invalidate bindGroup.
    await pass.init(h.device, ring);
    expect(h.buffers[0]?.destroyed).toBe(true);
    pass.encode(makeFrameContext(h, ring, { frameUniforms }));
    expect(h.bindGroups.length).toBe(2);
    expect(h.boundBindGroups[2]).toBe(h.bindGroups[1]);

    const writesBeforeBad = h.writeBufferCalls;
    pass.encode(makeFrameContext(h, ring, { timeS: Number.NaN }));
    expect(h.writeBufferCalls).toBe(writesBeforeBad);

    pass.destroy();
    expect(h.buffers.every((b) => b.destroyed)).toBe(true);
    pass.encode(makeFrameContext(h, ring, { frameUniforms }));
    expect(h.passes.length).toBe(3);
  });

  it('destroys prior OverviewSkirtPass resources on re-init and guards non-finite inputs', async () => {
    const h = makeMockDevice(false);
    const ring = debugRing();
    const pass = new OverviewSkirtPass();
    const frameUniforms = {} as GPUBuffer;
    const overview = {
      ringKey: 'k1',
      width: 16,
      height: 4,
      rows: [0, 4] as [number, number],
      albedo: new Uint8Array(16 * 4 * 4).fill(128),
      heights: new Float32Array(16 * 4).fill(50),
    };

    await pass.init(h.device, ring);
    pass.uploadOverview(overview);
    pass.encode(makeFrameContext(h, ring, { frameUniforms }));
    expect(h.passes.length).toBe(1);
    expect(h.bindGroups.length).toBe(1);

    // Re-init must destroy old uniformBuffer, fallback probe, & overview textures and not draw until new upload.
    const prevTexCount = h.textures.length;
    await pass.init(h.device, ring);
    expect(h.buffers[0]?.destroyed).toBe(true);
    expect(h.textures.slice(0, prevTexCount).every((t) => t.destroyed)).toBe(true);
    pass.encode(makeFrameContext(h, ring, { frameUniforms }));
    expect(h.passes.length).toBe(1);

    pass.uploadOverview(overview);
    const writesBeforeBad = h.writeBufferCalls;
    pass.encode(
      makeFrameContext(h, ring, {
        frameUniforms,
        view: { ...makeFrameContext(h, ring).view, u: Number.NaN },
      }),
    );
    expect(h.writeBufferCalls).toBe(writesBeforeBad);

    pass.encode(makeFrameContext(h, ring, { frameUniforms }));
    expect(h.passes.length).toBe(2);
    expect(h.bindGroups.length).toBe(2);

    pass.destroy();
    expect(h.buffers.every((b) => b.destroyed)).toBe(true);
    expect(h.textures.every((t) => t.destroyed)).toBe(true);
  });

  it('destroys partial SkyPass GPU resources on init() OOM, pipeline error, and resized uploadOverview OOM (#852)', async () => {
    const ring = debugRing();

    // 1. OOM creating heights texture during init() destroys #paramsBuffer and albedo texture.
    {
      const h = makeMockDevice({ failTextureOnCall: 2 });
      const pass = createSkyPass();
      await expect(pass.init(h.device, ring)).rejects.toThrow(/createTexture #2/);
      expect(h.buffers.every((b) => b.destroyed)).toBe(true);
      expect(h.textures.every((t) => t.destroyed)).toBe(true);
    }

    // 2. Async pipeline compilation rejection destroys #paramsBuffer and both stand-in textures.
    {
      const h = makeMockDevice({ failAsyncPipeline: true });
      const pass = createSkyPass();
      await expect(pass.init(h.device, ring)).rejects.toThrow(/pipeline compilation failure/);
      expect(h.buffers.every((b) => b.destroyed)).toBe(true);
      expect(h.textures.every((t) => t.destroyed)).toBe(true);
    }

    // 3. OOM on resized uploadOverview() heights texture destroys replacement albedo while keeping old textures live.
    {
      const h = makeMockDevice({ failTextureOnCall: 4 });
      const pass = createSkyPass();
      await pass.init(h.device, ring);
      expect(h.textures).toHaveLength(2);
      expect(h.textures.every((t) => !t.destroyed)).toBe(true);

      const resized = {
        ringKey: 'k-big',
        width: 128,
        height: 32,
        rows: [0, 32] as [number, number],
        albedo: new Uint8Array(128 * 32 * 4),
        heights: new Float32Array(128 * 32),
      };
      expect(() => pass.uploadOverview(resized)).toThrow(/createTexture #4/);
      expect(h.textures).toHaveLength(3);
      expect(h.textures[0]?.destroyed).toBe(false);
      expect(h.textures[1]?.destroyed).toBe(false);
      expect(h.textures[2]?.destroyed).toBe(true);

      pass.destroy();
      expect(h.buffers.every((b) => b.destroyed)).toBe(true);
      expect(h.textures.every((t) => t.destroyed)).toBe(true);
    }
  });

  it('coalesces SkyPass into depth-attached sharedColorPass and falls back cleanly otherwise (#1219)', async () => {
    const h = makeMockDevice(false);
    const ring = debugRing();
    const pass = createSkyPass();
    await pass.init(h.device, ring);

    const sharedCalls: string[] = [];
    const sharedEncoder = {
      setViewport(x: number, y: number, w: number, hPx: number) {
        sharedCalls.push(`vp:${x},${y},${w},${hPx}`);
      },
      setScissorRect(x: number, y: number, w: number, hPx: number) {
        sharedCalls.push(`sc:${x},${y},${w},${hPx}`);
      },
      setPipeline() {
        sharedCalls.push('pipe');
      },
      setBindGroup() {
        sharedCalls.push('bg');
      },
      draw(count: number) {
        sharedCalls.push(`draw:${count}`);
      },
      end() {
        sharedCalls.push('end');
      },
    } as unknown as GPURenderPassEncoder;

    // 1. With sharedColorPass.hasDepth === true -> draws into shared pass with 0 beginRenderPass calls.
    const coalescedCtx = {
      ...makeFrameContext(h, ring),
      sharedColorPass: { encoder: sharedEncoder, hasDepth: true },
    } as HifiFrameContext;
    pass.encode(coalescedCtx);
    expect(h.passes).toHaveLength(0);
    expect(sharedCalls).toEqual(['vp:0,0,1280,720', 'sc:0,0,1280,720', 'pipe', 'bg', 'draw:3']);

    // 1b. Under 2x TAA dynres (1280x720 output / 640x360 internal) -> viewport/scissor use internal targets (#1354).
    sharedCalls.length = 0;
    const dynresCtx = {
      ...makeFrameContext(h, ring),
      targets: {
        internalWidth: 640,
        internalHeight: 360,
        outputWidth: 1280,
        outputHeight: 720,
        views: {},
      },
      sharedColorPass: { encoder: sharedEncoder, hasDepth: true },
    } as unknown as HifiFrameContext;
    pass.encode(dynresCtx);
    expect(h.passes).toHaveLength(0);
    expect(sharedCalls).toEqual(['vp:0,0,640,360', 'sc:0,0,640,360', 'pipe', 'bg', 'draw:3']);

    // 1c. Resizing overview defers previous overview texture destruction by 2 frames (#1354).
    const initialTex0 = h.textures[0];
    const initialTex1 = h.textures[1];
    pass.uploadOverview({
      ringKey: 'k-resize',
      width: 64,
      height: 16,
      rows: [0, 16] as [number, number],
      albedo: new Uint8Array(64 * 16 * 4),
      heights: new Float32Array(64 * 16),
    });
    expect(initialTex0?.destroyed).toBe(false);
    expect(initialTex1?.destroyed).toBe(false);
    pass.encode(dynresCtx);
    expect(initialTex0?.destroyed).toBe(false);
    expect(initialTex1?.destroyed).toBe(false);
    pass.encode(dynresCtx);
    expect(initialTex0?.destroyed).toBe(true);
    expect(initialTex1?.destroyed).toBe(true);

    // 2. With sharedColorPass.hasDepth === false -> falls back to standalone depthReadOnly pass.
    const depthlessCtx = {
      ...makeFrameContext(h, ring),
      sharedColorPass: { encoder: sharedEncoder, hasDepth: false },
    } as HifiFrameContext;
    pass.encode(depthlessCtx);
    expect(h.passes).toHaveLength(1);
    expect(h.passes[0]?.desc.depthStencilAttachment?.depthReadOnly).toBe(true);
    expect(h.passes[0]?.draws).toBe(1);

    // 3. Standalone pass still calls end() via try/finally when draw throws.
    let ended = 0;
    const throwCtx = makeFrameContext(h, ring, {
      encoder: {
        beginRenderPass: () => ({
          setPipeline() {},
          setBindGroup() {},
          draw() {
            throw new Error('simulated sky draw throw');
          },
          end() {
            ended++;
          },
        }),
      } as unknown as GPUCommandEncoder,
    });
    expect(() => pass.encode(throwCtx)).toThrow(/simulated sky draw throw/);
    expect(ended).toBe(1);

    // 4. Guards nearP.w division in sky.wgsl, falls back partial targets viewport, and clears
    //    views cleanly even if beginRenderPass itself throws (#1594).
    expect(skyWgsl).toMatch(/abs\(nearP\.w\)\s*>\s*1e-6/);
    sharedCalls.length = 0;
    const partialTargetsCtx = {
      ...makeFrameContext(h, ring),
      targets: {
        internalWidth: 0,
        internalHeight: Number.NaN,
      },
      sharedColorPass: { encoder: sharedEncoder, hasDepth: true },
    } as unknown as HifiFrameContext;
    pass.encode(partialTargetsCtx);
    expect(sharedCalls).toEqual(['vp:0,0,1280,720', 'sc:0,0,1280,720', 'pipe', 'bg', 'draw:3']);

    let capturedDesc: GPURenderPassDescriptor | undefined;
    const beginThrowCtx = makeFrameContext(h, ring, {
      encoder: {
        beginRenderPass(desc: GPURenderPassDescriptor) {
          capturedDesc = desc;
          throw new Error('simulated beginRenderPass throw');
        },
      } as unknown as GPUCommandEncoder,
    });
    expect(() => pass.encode(beginThrowCtx)).toThrow(/simulated beginRenderPass throw/);
    const colorAtt = Array.from(capturedDesc?.colorAttachments ?? [])[0];
    expect(colorAtt?.view).toBeUndefined();
    expect(capturedDesc?.depthStencilAttachment?.view).toBeUndefined();

    pass.destroy();
  });

  it('guards WGSL vacuum smoothstep/shift>=32/atan2(0,0), supports sync pipeline fallback, rejects prototype condition keys, and isolates destroy()/pass.end() throws (#1932)', async () => {
    const ring = debugRing();

    // 1. WGSL invariants: non-eager vacuum rim-wall airOverR > 1e-12 branch, smoothstep edge guards,
    //    clamped overview max mip, non-eager skySafeAtan2/skyArtSafeAtan2, and shift >= 32u guard.
    expect(skyWgsl).toContain('if (airOverR > 1e-12)');
    expect(skyWgsl).toContain('let safeAlpha = max(alpha, 1e-5);');
    expect(skyWgsl).toContain('let safeTwHalf = max(twilightHalf, 1e-5);');
    expect(skyWgsl).toContain('let safeTwHi = max(twilightHi, twilightLo + 1e-5);');
    expect(skyWgsl).toContain('max(sky.overview.z, 0.0)');
    expect(skyWgsl).toContain('fn skySafeAtan2(y: f32, x: f32) -> f32');
    expect(skyWgsl).toContain('atan2(y, select(1.0, x, ok))');
    expect(skyWgsl).toContain('skySafeAtan2(cOff.y, cOff.x)');
    expect(SKY_ARTIFICIAL_WGSL).toContain('if (idx >= 32u)');
    expect(SKY_ARTIFICIAL_WGSL).toContain('u32(round(max(segCountF, 1.0)))');
    expect(SKY_ARTIFICIAL_WGSL).toContain('u32(max(floor(scaled), 0.0)) % segCount');
    expect(SKY_ARTIFICIAL_WGSL).toContain('fn skyArtSafeAtan2(y: f32, x: f32) -> f32');
    expect(SKY_ARTIFICIAL_WGSL).toContain('atan2(y, select(1.0, x, ok))');

    // 2. Sync createRenderPipeline fallback (no createRenderPipelineAsync), prototype condition key ('toString'),
    //    isolated destroy() throws across retired + active resources, and view clearing when pass.end() throws.
    const destroyed: string[] = [];
    const writtenUniforms: Float32Array[] = [];
    let syncPipelines = 0;
    const g = globalThis as Record<string, unknown>;
    g.GPUShaderStage ??= { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
    g.GPUBufferUsage ??= {
      MAP_READ: 1,
      COPY_SRC: 4,
      COPY_DST: 8,
      INDEX: 16,
      VERTEX: 32,
      UNIFORM: 64,
      STORAGE: 128,
      QUERY_RESOLVE: 512,
    };
    g.GPUTextureUsage ??= { COPY_DST: 2, TEXTURE_BINDING: 4 };

    const syncDevice = {
      limits: { maxTextureDimension2D: 8192 },
      createBuffer: (desc: GPUBufferDescriptor) => ({
        label: desc.label ?? 'buf',
        destroy() {
          destroyed.push(desc.label ?? 'buf');
          throw new Error('paramsBuffer destroy failed');
        },
      }),
      createTexture: (desc: GPUTextureDescriptor) => ({
        label: desc.label ?? 'tex',
        createView: () => ({}) as GPUTextureView,
        destroy() {
          destroyed.push(desc.label ?? 'tex');
          if (desc.label === 'sky overview albedo') {
            throw new Error('albedo destroy failed');
          }
        },
      }),
      createSampler: () => ({}) as GPUSampler,
      createShaderModule: () => ({}) as GPUShaderModule,
      createBindGroupLayout: () => ({}) as GPUBindGroupLayout,
      createPipelineLayout: () => ({}) as GPUPipelineLayout,
      createRenderPipeline: () => {
        syncPipelines += 1;
        return {} as GPURenderPipeline;
      },
      createBindGroup: () => ({}) as GPUBindGroup,
      queue: {
        writeBuffer(
          _buf: GPUBuffer,
          _off: number,
          src: ArrayBufferLike,
          byteOff = 0,
          byteLen?: number,
        ) {
          writtenUniforms.push(new Float32Array(src, byteOff, (byteLen ?? 304) / 4).slice());
        },
        writeTexture() {},
      },
    } as unknown as GPUDevice;

    const pass = createSkyPass();
    await pass.init(syncDevice, ring);
    expect(syncPipelines).toBeGreaterThanOrEqual(1);

    let capturedDesc: GPURenderPassDescriptor | undefined;
    const protoRing = { ...ring, condition: 'toString' as unknown as RingSpec['condition'] };
    const endThrowCtx = {
      device: syncDevice,
      encoder: {
        beginRenderPass(desc: GPURenderPassDescriptor) {
          capturedDesc = desc;
          return {
            setPipeline() {},
            setBindGroup() {},
            draw() {},
            end() {
              throw new Error('sky pass.end() boom');
            },
          };
        },
      } as unknown as GPUCommandEncoder,
      frameUniforms: {} as GPUBuffer,
      colorView: { tag: 'c' } as unknown as GPUTextureView,
      depthView: { tag: 'd' } as unknown as GPUTextureView,
      width: 1280,
      height: 720,
      quality: 'high' as const,
      timeS: 0,
      dtS: 1 / 60,
      frameIndex: 1,
      origin: { absS: 0, ts0: 0, s: 0, u: 0, h: 0 },
      view: emptyViewState(),
      ring: protoRing,
    } as unknown as FrameContext;

    expect(() => pass.encode(endThrowCtx)).toThrow(/sky pass\.end\(\) boom/);
    expect(writtenUniforms[0]?.[19]).toBe(1);
    expect(Number.isFinite(writtenUniforms[0]?.[19])).toBe(true);
    expect(Array.from(capturedDesc?.colorAttachments ?? [])[0]?.view).toBeUndefined();
    expect(capturedDesc?.depthStencilAttachment?.view).toBeUndefined();

    // Even when paramsBuffer.destroy() and albedoTex.destroy() throw, heightsTex must still be destroyed.
    expect(() => pass.destroy()).not.toThrow();
    expect(destroyed).toContain('sky uniforms');
    expect(destroyed).toContain('sky overview albedo');
    expect(destroyed).toContain('sky overview heights');
  });

  it('exports SKY_HDR_CAP and SKY_SHADER_F16_WGSL, tracks usingF16 and waitForPendingPipelines, and freezes time under reducedMotion', async () => {
    expect(SKY_HDR_CAP).toBe(42.0);
    expect(SKY_SHADER_F16_WGSL.startsWith('enable f16;\n')).toBe(true);
    expect(SKY_SHADER_F16_WGSL).toContain('alias hf = f16;');
    expect(SKY_SHADER_WGSL.startsWith('enable f16;\n')).toBe(false);
    for (const wgsl of [SKY_SHADER_WGSL, SKY_SHADER_F16_WGSL]) {
      expect(wgsl).toContain('fn skyHdrClamp(');
      expect(wgsl).toContain('rgb >= vec3<f32>(0.0)');
      expect(wgsl).toContain('42.0 / max(peak, 1e-4)');
      expect(wgsl).toContain('fn sanitizeSkyF16Rgb(');
      expect(wgsl).toContain('stratLimb');
      expect(wgsl).not.toMatch(/\bpow\s*\(/);
    }

    const ring = debugRing();
    const writtenUniforms: Float32Array[] = [];
    const prewarmGates: Array<() => void> = [];
    let asyncCallCount = 0;
    const f16Device = {
      features: new Set<string>(['shader-f16']),
      limits: { maxTextureDimension2D: 4096 },
      createBuffer: () => ({ destroy() {} }),
      createTexture: () => ({ createView: () => ({}) as GPUTextureView, destroy() {} }),
      createSampler: () => ({}) as GPUSampler,
      createShaderModule: () => ({}) as GPUShaderModule,
      createBindGroupLayout: () => ({}) as GPUBindGroupLayout,
      createPipelineLayout: () => ({}) as GPUPipelineLayout,
      createRenderPipeline: () => ({}) as GPURenderPipeline,
      createRenderPipelineAsync: () => {
        asyncCallCount++;
        if (asyncCallCount === 1) return Promise.resolve({} as GPURenderPipeline);
        return new Promise<GPURenderPipeline>((resolve) => {
          prewarmGates.push(() => resolve({} as GPURenderPipeline));
        });
      },
      createBindGroup: () => ({}) as GPUBindGroup,
      queue: {
        writeBuffer(
          _buf: GPUBuffer,
          _off: number,
          src: ArrayBufferLike,
          byteOff = 0,
          byteLen?: number,
        ) {
          writtenUniforms.push(new Float32Array(src, byteOff, (byteLen ?? 304) / 4).slice());
        },
        writeTexture() {},
      },
    } as unknown as GPUDevice;

    const pass = createSkyPass({ reducedMotion: true });
    expect(pass.usingF16).toBe(false);
    expect(pass.lastUsedF16).toBe(false);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(pass.reducedMotion).toBe(true);
    await pass.init(f16Device, ring);
    expect(pass.usingF16).toBe(true);
    expect(pass.lastUsedF16).toBe(true);
    expect(pass.pendingSpecializedPipelineCount).toBe(2);

    const waitPromise = pass.waitForPendingPipelines();
    for (const release of prewarmGates.splice(0)) release();
    await waitPromise;
    expect(pass.pendingSpecializedPipelineCount).toBe(0);

    const makeCtx = (timeS: number): FrameContext =>
      ({
        device: f16Device,
        encoder: {
          beginRenderPass: () => ({
            setViewport() {},
            setScissorRect() {},
            setPipeline() {},
            setBindGroup() {},
            draw() {},
            end() {},
          }),
        } as unknown as GPUCommandEncoder,
        frameUniforms: {} as GPUBuffer,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        width: 1280,
        height: 720,
        quality: 'high' as const,
        timeS,
        dtS: 1 / 60,
        frameIndex: 1,
        origin: { absS: 0, ts0: 0, s: 0, u: 0, h: 0 },
        view: { ...emptyViewState(), timeS },
        ring,
      }) as unknown as FrameContext;

    // Under reducedMotion, advancing timeS keeps all sky uniform floats bit-identical and skips
    // redundant writeBuffer uploads cleanly (0 bytes uploaded on steady-state frame).
    pass.encode(makeCtx(120));
    expect(writtenUniforms).toHaveLength(1);
    expect(pass.lastUploadedBytes).toBe(304);
    pass.encode(makeCtx(14_400));
    expect(writtenUniforms).toHaveLength(1);
    expect(pass.lastUploadedBytes).toBe(0);

    // Disabling reducedMotion resumes live timeS evolution and uploads updated uniforms.
    pass.setReducedMotion(false);
    expect(pass.reducedMotion).toBe(false);
    pass.encode(makeCtx(14_400));
    expect(writtenUniforms).toHaveLength(2);
    expect(pass.lastUploadedBytes).toBe(304);
    expect(writtenUniforms[1]).not.toEqual(writtenUniforms[0]);

    pass.destroy();
    expect(pass.usingF16).toBe(false);
    expect(pass.lastUsedF16).toBe(false);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(pass.pendingSpecializedPipelineCount).toBe(0);
  });

  it('runs without global WebGPU enum stubs and falls back cleanly from rejected shader-f16 pipeline compilation to f32', async () => {
    vi.unstubAllGlobals();
    const ring = debugRing();
    const shaderLabels: string[] = [];
    const device = {
      features: new Set<string>(['shader-f16']),
      limits: { maxTextureDimension2D: 4096 },
      createBuffer: () => ({ destroy() {} }),
      createTexture: () => ({ createView: () => ({}) as GPUTextureView, destroy() {} }),
      createSampler: () => ({}) as GPUSampler,
      createShaderModule: (desc: GPUShaderModuleDescriptor) => {
        shaderLabels.push(desc.label ?? '');
        return { label: desc.label ?? '' } as unknown as GPUShaderModule;
      },
      createBindGroupLayout: () => ({}) as GPUBindGroupLayout,
      createPipelineLayout: () => ({}) as GPUPipelineLayout,
      createRenderPipeline: () => ({}) as GPURenderPipeline,
      createRenderPipelineAsync: (desc: GPURenderPipelineDescriptor) => {
        const mod = desc.vertex.module as unknown as { label?: string };
        if (mod.label?.includes('(f16)')) {
          return Promise.reject(new Error('simulated sky f16 pipeline failure'));
        }
        return Promise.resolve({} as GPURenderPipeline);
      },
      createBindGroup: () => ({}) as GPUBindGroup,
      queue: {
        writeBuffer() {},
        writeTexture() {},
      },
    } as unknown as GPUDevice;

    const pass = createSkyPass();
    await pass.init(device, ring);
    await pass.waitForPendingPipelines();
    expect(shaderLabels).toEqual(['sky (f16)', 'sky']);
    expect(pass.usingF16).toBe(false);
    expect(pass.lastUsedF16).toBe(false);

    pass.encode({
      device,
      encoder: {
        beginRenderPass: () => ({
          setViewport() {},
          setScissorRect() {},
          setPipeline() {},
          setBindGroup() {},
          draw() {},
          end() {},
        }),
      } as unknown as GPUCommandEncoder,
      frameUniforms: {} as GPUBuffer,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      width: 1280,
      height: 720,
      quality: 'high' as const,
      timeS: 120,
      dtS: 1 / 60,
      frameIndex: 1,
      origin: { absS: 0, ts0: 0, s: 0, u: 0, h: 0 },
      view: { ...emptyViewState(), timeS: 120 },
      ring,
    } as unknown as FrameContext);
    expect(pass.lastUploadedBytes).toBe(304);

    pass.destroy();
    expect(pass.lastUploadedBytes).toBe(0);
    expect(pass.lastUsedF16).toBe(false);
  });
});
