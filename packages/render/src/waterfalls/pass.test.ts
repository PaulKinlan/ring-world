// Lifecycle, re-init/mid-init cancellation, partial-throw cleanup, and non-finite guards (#746).
import type { FrameContext } from '@arcward/core';
import { timeForDayFraction } from '@arcward/light';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { cullWaterfallsInto, evaluateWaterfallVisibility, type VisibleWaterfall } from './cull.ts';
import { buildWaterfallPreset, WATERFALL_RAPIDS_TUNING } from './features.ts';
import {
  fillMistBillboardsInto,
  fillMistVolumesInto,
  MIST_BILLBOARD_INSTANCE_FLOATS,
  MIST_VOLUME_INSTANCE_FLOATS,
  mistLifecycleAlpha,
} from './mist.ts';
import {
  buildBillboardOctagonMesh,
  buildWaterfallsShaderWgsl,
  createWaterfallsPass,
  isWaterfallOnOneillWindow,
  WATERFALLS_HDR_CAP,
  WATERFALLS_SHADER_F16_WGSL,
  WATERFALLS_SHADER_WGSL,
  waterfallsOneillBandPairCount,
} from './pass.ts';
import { buildRibbonMesh, ribbonLipOverlapM, ribbonPlungeSinkM } from './ribbon.ts';
import waterfallsBodyWgsl from './waterfalls.wgsl?raw';

interface FakeBuffer {
  label: string;
  destroyed: boolean;
  destroy: () => void;
}

function makeFakeDevice(
  opts: {
    failBufferAt?: number;
    failPipelineAt?: number;
    pipelineDeferreds?: Array<{ resolve: (p: GPURenderPipeline) => void }>;
  } = {},
) {
  const buffers: FakeBuffer[] = [];
  let createdCount = 0;
  let pipelineIndex = 0;

  const device = {
    createBindGroupLayout: vi.fn(() => ({}) as GPUBindGroupLayout),
    createPipelineLayout: vi.fn(() => ({}) as GPUPipelineLayout),
    createShaderModule: vi.fn(() => ({}) as GPUShaderModule),
    createBindGroup: vi.fn(() => ({}) as GPUBindGroup),
    createBuffer: vi.fn((desc: GPUBufferDescriptor) => {
      createdCount++;
      if (opts.failBufferAt !== undefined && createdCount === opts.failBufferAt) {
        throw new Error(`simulated createBuffer OOM at #${createdCount}`);
      }
      const buf: FakeBuffer = {
        label: desc.label ?? '',
        destroyed: false,
        destroy() {
          this.destroyed = true;
        },
      };
      buffers.push(buf);
      return buf as unknown as GPUBuffer;
    }),
    createRenderPipelineAsync: vi.fn(() => {
      const idx = pipelineIndex++;
      if (opts.failPipelineAt !== undefined && idx + 1 === opts.failPipelineAt) {
        return Promise.reject(new Error(`simulated pipeline failure #${idx + 1}`));
      }
      if (opts.pipelineDeferreds) {
        return new Promise<GPURenderPipeline>((resolve) => {
          opts.pipelineDeferreds?.push({ resolve });
        });
      }
      return Promise.resolve({ id: idx } as unknown as GPURenderPipeline);
    }),
    queue: {
      writeBuffer: vi.fn(),
    },
  } as unknown as GPUDevice;

  return { device, buffers };
}

const savedBufferUsage = (globalThis as Record<string, unknown>).GPUBufferUsage;
const savedShaderStage = (globalThis as Record<string, unknown>).GPUShaderStage;

beforeEach(() => {
  if (!('GPUBufferUsage' in globalThis)) {
    (globalThis as Record<string, unknown>).GPUBufferUsage = {
      VERTEX: 0x20,
      INDEX: 0x10,
      UNIFORM: 0x40,
      STORAGE: 0x80,
      COPY_DST: 0x08,
    };
  }
  if (!('GPUShaderStage' in globalThis)) {
    (globalThis as Record<string, unknown>).GPUShaderStage = {
      VERTEX: 1,
      FRAGMENT: 2,
      COMPUTE: 4,
    };
  }
});

afterEach(() => {
  if (savedBufferUsage === undefined) {
    delete (globalThis as Record<string, unknown>).GPUBufferUsage;
  } else {
    (globalThis as Record<string, unknown>).GPUBufferUsage = savedBufferUsage;
  }
  if (savedShaderStage === undefined) {
    delete (globalThis as Record<string, unknown>).GPUShaderStage;
  } else {
    (globalThis as Record<string, unknown>).GPUShaderStage = savedShaderStage;
  }
});

describe('WaterfallsPass lifecycle & guards (#746)', () => {
  const ring = ringSpecFromName('amber-falls', presets.small).spec;

  it('destroys prior GPU buffers on re-init and on destroy()', async () => {
    const pass = createWaterfallsPass();
    const first = makeFakeDevice();
    await pass.init(first.device, ring);
    expect(first.buffers.length).toBe(10);
    expect(first.buffers.every((b) => !b.destroyed)).toBe(true);

    // Re-init on the same device must destroy all 10 prior buffers first.
    await pass.init(first.device, ring);
    expect(first.buffers.length).toBe(20);
    expect(first.buffers.slice(0, 10).every((b) => b.destroyed)).toBe(true);
    expect(first.buffers.slice(10).every((b) => !b.destroyed)).toBe(true);

    pass.destroy();
    expect(first.buffers.every((b) => b.destroyed)).toBe(true);
  });

  it('allocates zero GPU buffers when destroyed mid-init during async pipeline compilation', async () => {
    const pass = createWaterfallsPass();
    const deferreds: Array<{ resolve: (p: GPURenderPipeline) => void }> = [];
    const fake = makeFakeDevice({ pipelineDeferreds: deferreds });

    const pending = pass.init(fake.device, ring);
    expect(deferreds.length).toBe(3);
    expect(fake.buffers.length).toBe(0);

    // Destroy mid-init before pipelines resolve.
    pass.destroy();
    for (const d of deferreds) d.resolve({} as GPURenderPipeline);
    await pending;

    expect(fake.buffers.length).toBe(0);
  });

  it('destroys already-allocated buffers if createBuffer throws mid-init', async () => {
    const pass = createWaterfallsPass();
    const fake = makeFakeDevice({ failBufferAt: 5 });

    await expect(pass.init(fake.device, ring)).rejects.toThrow(/simulated createBuffer OOM/);
    expect(fake.buffers.length).toBe(4);
    expect(fake.buffers.every((b) => b.destroyed)).toBe(true);
  });

  it('guards cull, mist, and ribbon helpers against non-finite and out-of-range inputs', () => {
    const preset = buildWaterfallPreset('cataract-300m', ring);
    const feat = preset.features[0];
    expect(feat).toBeDefined();
    if (!feat) return;
    const validCam = {
      camTs0: feat.ts0,
      camS: feat.s + 300,
      camU: feat.u,
      camH: feat.lipH - feat.dropM * 0.5,
      yaw: Math.PI,
      pitch: 0,
      fovRad: 1.0,
      aspect: 16 / 9,
      heightPx: 720,
    };

    expect(
      evaluateWaterfallVisibility(
        feat,
        { ...validCam, camU: Number.NaN },
        ring.circumferenceM,
        ring.radiusM,
        true,
      ),
    ).toBeNull();
    expect(
      evaluateWaterfallVisibility(
        { ...feat, dropM: Number.NaN },
        validCam,
        ring.circumferenceM,
        ring.radiusM,
        true,
      ),
    ).toBeNull();

    const pool: VisibleWaterfall[] = [];
    const vis: VisibleWaterfall[] = [];
    expect(
      cullWaterfallsInto(
        [feat],
        validCam,
        ring.circumferenceM,
        ring.radiusM,
        true,
        Number.NaN,
        pool,
        vis,
      ),
    ).toBe(0);

    expect(mistLifecycleAlpha(Number.NaN)).toBe(0);
    expect(mistLifecycleAlpha(Number.POSITIVE_INFINITY)).toBe(0);

    const bOut = new Float32Array(MIST_BILLBOARD_INSTANCE_FLOATS * 4);
    const vOut = new Float32Array(MIST_VOLUME_INSTANCE_FLOATS * 2);
    expect(fillMistBillboardsInto(vis, Number.NaN, ring.radiusM, 0, 0, 0, 4, bOut)).toBe(0);
    expect(fillMistVolumesInto(vis, 0, 0, 2, vOut)).toBe(0);

    expect(() => buildRibbonMesh(0, 4, 24)).toThrow(RangeError);
    expect(() => buildRibbonMesh(Number.NaN, 4, 24)).toThrow(RangeError);
    expect(() => buildRibbonMesh(300, 100, 200)).toThrow(RangeError);
    expect(ribbonLipOverlapM(Number.NaN, Number.POSITIVE_INFINITY)).toBe(2.5);
    expect(ribbonPlungeSinkM(Number.NaN)).toBe(0.6);
  });

  it('cleans up device state on pipeline rejection and sanitizes non-finite timeS/ring/widthM in encode (#950)', async () => {
    const failFake = makeFakeDevice({ failPipelineAt: 2 });
    const failedPass = createWaterfallsPass();
    await expect(failedPass.init(failFake.device, ring)).rejects.toThrow(
      /simulated pipeline failure #2/,
    );
    expect(failFake.buffers.length).toBe(0);

    const preset = buildWaterfallPreset('cataract-300m', ring);
    const feat = preset.features[0];
    if (!feat) throw new Error('missing preset feature');

    const fake = makeFakeDevice();
    const pass = createWaterfallsPass({
      initialFeatures: [feat],
      rapidsTuning: {
        ...WATERFALL_RAPIDS_TUNING,
        foamBrightness: Number.NaN,
        foamGain: Number.NaN,
      },
    });
    await pass.init(fake.device, ring);

    const beginRenderPass = vi.fn(() => ({
      setBindGroup: vi.fn(),
      setPipeline: vi.fn(),
      setVertexBuffer: vi.fn(),
      setIndexBuffer: vi.fn(),
      drawIndexed: vi.fn(),
      end: vi.fn(),
    }));
    const badRing = {
      ...ring,
      gravityG: Number.NaN,
      atmosphere: {
        ...ring.atmosphere,
        density: Number.NaN,
        tintRGB: [Number.NaN, 0.5, Number.POSITIVE_INFINITY] as [number, number, number],
      },
      star: {
        ...ring.star,
        colorRGB: [Number.NaN, 1, Number.NaN] as [number, number, number],
      },
    };
    const ctx = {
      device: fake.device,
      encoder: { beginRenderPass } as unknown as GPUCommandEncoder,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      ring: badRing,
      quality: 'high' as const,
      width: 1280,
      height: 720,
      timeS: Number.NaN,
      view: {
        ts0: feat.ts0,
        s: feat.s - 300,
        u: feat.u,
        h: feat.lipH - feat.dropM * 0.5,
        yaw: 0,
        pitch: 0,
        fovRad: 1.0,
        timeS: 0,
      },
      origin: { absS: feat.ts0 * 64 + feat.s - 300, u: feat.u, h: 0 },
    } as unknown as FrameContext;

    pass.encode(ctx);
    expect(pass.stats.drawnRibbons).toBe(1);
    expect(beginRenderPass).toHaveBeenCalledTimes(1);

    const writeCalls = (fake.device.queue.writeBuffer as ReturnType<typeof vi.fn>).mock.calls;
    // Skip first 6 mesh writes during init(); inspect per-frame uniform & instance buffer writes.
    for (const call of writeCalls.slice(6)) {
      const buf = call[2] as ArrayBuffer;
      const offset = call[3] as number;
      const bytes = call[4] as number;
      const view = new Float32Array(buf, offset, bytes / 4);
      for (let i = 0; i < view.length; i++) {
        expect(Number.isFinite(view[i])).toBe(true);
      }
    }

    // Non-positive widthM/radiusM must reset drawn stats and skip drawing.
    pass.encode({ ...ctx, ring: { ...ring, widthM: 0 } });
    expect(pass.stats.drawnRibbons).toBe(0);
    expect(pass.stats.drawnVolumes).toBe(0);
    expect(pass.stats.drawnBillboards).toBe(0);

    pass.destroy();
  });

  it('coalesces into depthless sharedColorPass with zero beginRenderPass calls and cleans up standalone passes via try/finally (#1147)', async () => {
    const preset = buildWaterfallPreset('cataract-300m', ring);
    const feat = preset.features[0];
    if (!feat) throw new Error('missing preset feature');

    const fake = makeFakeDevice();
    const pass = createWaterfallsPass({ initialFeatures: [feat] });
    await pass.init(fake.device, ring);

    const sharedCalls: string[] = [];
    const sharedEncoder = {
      setViewport(x: number, y: number, w: number, h: number) {
        sharedCalls.push(`vp:${x},${y},${w},${h}`);
      },
      setScissorRect(x: number, y: number, w: number, h: number) {
        sharedCalls.push(`sc:${x},${y},${w},${h}`);
      },
      setBindGroup() {
        sharedCalls.push('bg');
      },
      setPipeline() {
        sharedCalls.push('pipe');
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

    const openedDescs: GPURenderPassDescriptor[] = [];
    let standaloneEnds = 0;
    let shouldThrow = false;
    const beginRenderPass = vi.fn((desc: GPURenderPassDescriptor) => {
      openedDescs.push(desc);
      return {
        setBindGroup: vi.fn(),
        setPipeline: vi.fn(),
        setVertexBuffer: vi.fn(),
        setIndexBuffer: vi.fn(),
        drawIndexed: vi.fn(() => {
          if (shouldThrow) throw new Error('simulated draw throw');
        }),
        end: vi.fn(() => {
          standaloneEnds++;
        }),
      };
    });

    const baseCtx: HifiFrameContext = {
      device: fake.device,
      encoder: { beginRenderPass } as unknown as GPUCommandEncoder,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      ring,
      quality: 'high',
      width: 1440,
      height: 900,
      timeS: 1,
      view: {
        ts0: feat.ts0,
        s: feat.s - 300,
        u: feat.u,
        h: feat.lipH - feat.dropM * 0.5,
        yaw: 0,
        pitch: 0,
        fovRad: 1.0,
        timeS: 1,
        mode: 0,
      },
      origin: { absS: feat.ts0 * 64 + feat.s - 300, u: feat.u, h: 0 },
    } as unknown as HifiFrameContext;

    // 1. Depthless sharedColorPass coalesces with 0 beginRenderPass calls and never calls end().
    const depthlessCtx: HifiFrameContext = {
      ...baseCtx,
      sharedColorPass: { encoder: sharedEncoder, hasDepth: false },
    };
    pass.encode(depthlessCtx);
    expect(beginRenderPass).toHaveBeenCalledTimes(0);
    expect(pass.stats.drawnRibbons).toBe(1);
    expect(sharedCalls[0]).toBe('vp:0,0,1440,900');
    expect(sharedCalls[1]).toBe('sc:0,0,1440,900');
    expect(sharedCalls).toContain('draw');
    expect(sharedCalls).not.toContain('end');

    // 1b. Under 2x TAA dynres (1440x900 output / 720x450 internal) -> viewport/scissor use internal targets (#1354).
    sharedCalls.length = 0;
    const dynresCtx: HifiFrameContext = {
      ...baseCtx,
      targets: {
        internalWidth: 720,
        internalHeight: 450,
        outputWidth: 1440,
        outputHeight: 900,
        views: {},
      } as unknown as HifiFrameContext['targets'],
      sharedColorPass: { encoder: sharedEncoder, hasDepth: false },
    };
    pass.encode(dynresCtx);
    expect(beginRenderPass).toHaveBeenCalledTimes(0);
    expect(sharedCalls[0]).toBe('vp:0,0,720,450');
    expect(sharedCalls[1]).toBe('sc:0,0,720,450');

    // 2. Depth-attached sharedColorPass falls back to a standalone depthless pass.
    const withDepthCtx: HifiFrameContext = {
      ...baseCtx,
      sharedColorPass: { encoder: sharedEncoder, hasDepth: true },
    };
    pass.encode(withDepthCtx);
    expect(beginRenderPass).toHaveBeenCalledTimes(1);
    expect(openedDescs[0]?.depthStencilAttachment).toBeUndefined();
    expect(standaloneEnds).toBe(1);

    // 3. Throwing during standalone draw still closes the pass via try/finally.
    shouldThrow = true;
    expect(() => pass.encode(baseCtx)).toThrow(/simulated draw throw/);
    expect(standaloneEnds).toBe(2);

    // 4. Partial targets with invalid internalWidth/Height fall back to ctx.width/height (#1571).
    sharedCalls.length = 0;
    const partialTargetsCtx: HifiFrameContext = {
      ...baseCtx,
      targets: {
        internalWidth: 0,
        internalHeight: Number.NaN,
        outputWidth: 1440,
        outputHeight: 900,
        views: {},
      } as unknown as HifiFrameContext['targets'],
      sharedColorPass: { encoder: sharedEncoder, hasDepth: false },
    };
    pass.encode(partialTargetsCtx);
    expect(sharedCalls[0]).toBe('vp:0,0,1440,900');
    expect(sharedCalls[1]).toBe('sc:0,0,1440,900');

    // 5. Throwing in standalone beginRenderPass still clears #colorAttachment.view (#1571).
    let thrownDesc: GPURenderPassDescriptor | null = null;
    const throwBeginEncoder = {
      beginRenderPass: vi.fn((desc: GPURenderPassDescriptor) => {
        thrownDesc = desc;
        throw new Error('simulated beginRenderPass throw');
      }),
    } as unknown as GPUCommandEncoder;
    const throwBeginCtx: HifiFrameContext = {
      ...baseCtx,
      encoder: throwBeginEncoder,
      sharedColorPass: undefined,
    };
    expect(() => pass.encode(throwBeginCtx)).toThrow(/simulated beginRenderPass throw/);
    const thrownAtt = [
      ...((thrownDesc as GPURenderPassDescriptor | null)?.colorAttachments ?? []),
    ][0];
    expect(thrownAtt?.view).toBeUndefined();

    // 6. WGSL eliminates pow(0, non-int) UB cleanly via exp2/log2 + algebraic x^2.5, guards depthTex dims > 0, and wallDist / max(absDy, 1e-9) (#1571).
    expect(waterfallsBodyWgsl).toContain('exp2(log2(max(v, 1e-6)) * 1.85)');
    expect(waterfallsBodyWgsl).toContain('backDot * backDot * sqrt(backDot)');
    expect(waterfallsBodyWgsl).toContain('if (dims.x <= 0 || dims.y <= 0)');
    expect(waterfallsBodyWgsl).toContain('wallDist / max(absDy, 1e-9)');

    // 7. WGSL fsVolume uses strictly ascending smoothstep(low < high, x) edges (#1741).
    expect(waterfallsBodyWgsl).toContain('1.0 - smoothstep(0.35, 0.96, q.z)');
    expect(waterfallsBodyWgsl).toContain('1.0 - smoothstep(0.25, 0.96, abs(q.z))');
    expect(waterfallsBodyWgsl).toContain('1.0 - smoothstep(0.18, 0.94, radXY)');
    expect(waterfallsBodyWgsl).not.toContain('smoothstep(0.96, 0.35');
    expect(waterfallsBodyWgsl).not.toContain('smoothstep(0.96, 0.25');
    expect(waterfallsBodyWgsl).not.toContain('smoothstep(0.94, 0.18');

    // 8. WGSL optimization invariants: single depth read per billboard fragment & hoisted lighting (#736).
    const fsBillboardSrc = waterfallsBodyWgsl.slice(waterfallsBodyWgsl.indexOf('fn fsBillboard('));
    expect(fsBillboardSrc).toContain('sampleDepthRaw(');
    expect(fsBillboardSrc).not.toContain('occludedBySceneDepth(');
    expect(fsBillboardSrc).not.toContain('readSceneDistM(');
    expect(fsBillboardSrc).not.toContain('cos(in.');
    expect(fsBillboardSrc).not.toContain('sin(in.');
    const fsRibbonSrc = waterfallsBodyWgsl.slice(
      waterfallsBodyWgsl.indexOf('fn fsRibbon('),
      waterfallsBodyWgsl.indexOf('struct VolumeVIn'),
    );
    expect(fsRibbonSrc).not.toContain('evalLightAtRing(');

    pass.destroy();
  });

  it('builds circumscribed octagon billboard mesh strictly enclosing the unit circle with ~17% less area (#736)', () => {
    const oct = buildBillboardOctagonMesh();
    expect(oct.vertices.length).toBe(8 * 4);
    expect(oct.indexCount).toBe(18);
    expect(oct.indices.length).toBe(18);

    // Every edge must be tangent to or outside the unit circle (edge midpoint distance == 1).
    let area = 0;
    for (let t = 0; t < oct.indexCount; t += 3) {
      const i0 = (oct.indices[t] ?? 0) * 4;
      const i1 = (oct.indices[t + 1] ?? 0) * 4;
      const i2 = (oct.indices[t + 2] ?? 0) * 4;
      const x0 = oct.vertices[i0] ?? 0;
      const y0 = oct.vertices[i0 + 1] ?? 0;
      const x1 = oct.vertices[i1] ?? 0;
      const y1 = oct.vertices[i1 + 1] ?? 0;
      const x2 = oct.vertices[i2] ?? 0;
      const y2 = oct.vertices[i2 + 1] ?? 0;
      area += Math.abs((x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0)) * 0.5;
    }
    expect(area).toBeGreaterThan(Math.PI);
    expect(area).toBeLessThan(3.4);

    for (let i = 0; i < 8; i++) {
      const j = (i + 1) % 8;
      const mx = 0.5 * ((oct.vertices[i * 4] ?? 0) + (oct.vertices[j * 4] ?? 0));
      const my = 0.5 * ((oct.vertices[i * 4 + 1] ?? 0) + (oct.vertices[j * 4 + 1] ?? 0));
      expect(Math.hypot(mx, my)).toBeCloseTo(1, 5);
    }
  });

  it('builds conditional shader-f16 variant only when device supports shader-f16 and preserves f32 fallback (#736)', async () => {
    expect(buildWaterfallsShaderWgsl(false)).toBe(WATERFALLS_SHADER_WGSL);
    expect(WATERFALLS_SHADER_WGSL).not.toContain('enable f16;');

    const f16Src = buildWaterfallsShaderWgsl(true);
    expect(f16Src.startsWith('enable f16;\n')).toBe(true);
    expect(f16Src).toContain('vec3<f16>(pertN)');
    expect(f16Src).toContain('f16(foamMask)');

    const fakeNoF16 = makeFakeDevice();
    const passNoF16 = createWaterfallsPass();
    await passNoF16.init(fakeNoF16.device, ring);
    const modNoF16 = (fakeNoF16.device.createShaderModule as ReturnType<typeof vi.fn>).mock
      .calls[0]?.[0] as { code: string };
    expect(modNoF16.code).toBe(WATERFALLS_SHADER_WGSL);
    passNoF16.destroy();

    const fakeF16 = makeFakeDevice();
    (fakeF16.device as unknown as { features: Set<string> }).features = new Set(['shader-f16']);
    const passF16 = createWaterfallsPass();
    await passF16.init(fakeF16.device, ring);
    const modF16 = (fakeF16.device.createShaderModule as ReturnType<typeof vi.fn>).mock
      .calls[0]?.[0] as { code: string };
    expect(modF16.code.startsWith('enable f16;\n')).toBe(true);
    expect(fakeF16.buffers.length).toBe(10);
    expect(
      (fakeF16.device.createRenderPipelineAsync as ReturnType<typeof vi.fn>).mock.calls.length,
    ).toBe(3);
    passF16.destroy();
  });

  it('specializes WF_HAS_ATMOS/WF_SUN_LIT lazily after init and ignores stale resolutions across destroy (#736)', async () => {
    const preset = buildWaterfallPreset('cataract-300m', ring);
    const feat = preset.features[0];
    if (!feat) throw new Error('missing preset feature');

    const deferreds: Array<{ resolve: (p: GPURenderPipeline) => void }> = [];
    const pipelineCalls: Array<Record<string, unknown>> = [];
    const fake = makeFakeDevice();
    const createPipeMock = vi.fn((desc: Record<string, unknown>) => {
      pipelineCalls.push(desc);
      if (pipelineCalls.length <= 3 || pipelineCalls.length >= 7) {
        return Promise.resolve({ id: pipelineCalls.length } as unknown as GPURenderPipeline);
      }
      return new Promise<GPURenderPipeline>((resolve) => {
        deferreds.push({ resolve });
      });
    });
    (fake.device as unknown as { createRenderPipelineAsync: unknown }).createRenderPipelineAsync =
      createPipeMock;

    const pass = createWaterfallsPass({ initialFeatures: [feat] });
    await pass.init(fake.device, ring);
    expect(createPipeMock).toHaveBeenCalledTimes(3);

    const usedPipelines: unknown[] = [];
    const sharedEncoder = {
      setViewport: vi.fn(),
      setScissorRect: vi.fn(),
      setBindGroup: vi.fn(),
      setPipeline: vi.fn((p: unknown) => {
        usedPipelines.push(p);
      }),
      setVertexBuffer: vi.fn(),
      setIndexBuffer: vi.fn(),
      drawIndexed: vi.fn(),
    };

    const vacuumNightRing = {
      ...ring,
      atmosphere: { ...ring.atmosphere, density: 0 },
    };
    const nightTimeS = timeForDayFraction(vacuumNightRing, feat.ts0 * 64 + feat.s, 0.02);

    const ctx = {
      device: fake.device,
      encoder: { beginRenderPass: vi.fn() } as unknown as GPUCommandEncoder,
      frame: 1,
      dt: 1 / 60,
      width: 1280,
      height: 720,
      quality: 'high' as const,
      ring: vacuumNightRing,
      frameUniforms: {} as GPUBuffer,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      timeS: nightTimeS,
      view: {
        ts0: feat.ts0,
        s: feat.s - 250,
        u: feat.u,
        h: feat.lipH + 20,
        yaw: 0,
        pitch: -0.05,
        fovRad: 1.0,
        timeS: nightTimeS,
      },
      origin: { absS: feat.ts0 * 64 + feat.s - 250, u: feat.u, h: 0 },
      sharedColorPass: {
        encoder: sharedEncoder as unknown as GPURenderPassEncoder,
        hasDepth: false,
      },
    } as unknown as FrameContext & HifiFrameContext;

    // First frame triggers async specialization for (hasAtmos=false, sunLit=false) while drawing with base triplet.
    pass.encode(ctx);
    expect(createPipeMock).toHaveBeenCalledTimes(6);
    expect(usedPipelines).toEqual([{ id: 1 }, { id: 2 }]);

    const specVertex = (
      pipelineCalls[3]?.vertex as { constants?: Record<string, number> } | undefined
    )?.constants;
    const specFrag = (
      pipelineCalls[3]?.fragment as { constants?: Record<string, number> } | undefined
    )?.constants;
    expect(specVertex).toEqual({ WF_HAS_ATMOS: 0 });
    expect(specFrag).toEqual({ WF_HAS_DEPTH: 1, WF_SUN_LIT: 0 });

    // Resolving deferreds switches subsequent frames cleanly onto the specialized triplet.
    deferreds[0]?.resolve({ id: 101 } as unknown as GPURenderPipeline);
    deferreds[1]?.resolve({ id: 102 } as unknown as GPURenderPipeline);
    deferreds[2]?.resolve({ id: 103 } as unknown as GPURenderPipeline);
    await Promise.resolve();
    await Promise.resolve();

    usedPipelines.length = 0;
    pass.encode(ctx);
    expect(usedPipelines).toEqual([{ id: 101 }, { id: 102 }]);
    expect(createPipeMock).toHaveBeenCalledTimes(6);

    // Destroy + re-init must invalidate prior pending specialization cleanly.
    pass.destroy();
    await pass.init(fake.device, ring);
    pass.destroy();
  });

  it('pins Phase 2 override specializations, cylinder active-step bounds, and billboard VS hoisting (#736)', () => {
    expect(waterfallsBodyWgsl).toContain('override WF_HAS_DEPTH: bool = true;');
    expect(waterfallsBodyWgsl).toContain('override WF_HAS_ATMOS: bool = true;');
    expect(waterfallsBodyWgsl).toContain('override WF_SUN_LIT: bool = true;');
    expect(waterfallsBodyWgsl).toContain('var accumWeight: f32 = 0.0;');
    expect(waterfallsBodyWgsl).toContain('let accumLight = mistBaseCol * accumWeight;');
    expect(waterfallsBodyWgsl).toContain('localAndDrift: vec4<f32>');
    expect(waterfallsBodyWgsl).toContain('let cXY = dot(roLocal.xy, roLocal.xy) - 0.8836;');
    expect(waterfallsBodyWgsl).toContain('fn evalMistRainbow(');
    expect(waterfallsBodyWgsl).toContain('fn evalWarmMistRim(');
    expect(waterfallsBodyWgsl).toContain('let accelStretch = 1.0 / (1.0 + 0.52 * vDown);');
    expect(waterfallsBodyWgsl).toContain('let ledgeBurst =');
    expect(waterfallsBodyWgsl).toContain('let plumeCurl =');
    // Preserve #2439 shader-f16 snippet replacement and Phase 3 Metal 3 noise/loop guards cleanly.
    expect(buildWaterfallsShaderWgsl(false)).toContain('alias wf16 = f32;');
    expect(buildWaterfallsShaderWgsl(false).startsWith('enable f16;\n')).toBe(false);
    expect(buildWaterfallsShaderWgsl(true)).toContain('enable f16;');
    expect(buildWaterfallsShaderWgsl(true)).toContain('alias wf16 = f16;');
    expect(buildWaterfallsShaderWgsl(true)).toContain('let ndotl16 = max(dot(vec3<f16>(pertN)');
    expect(waterfallsBodyWgsl).toContain('radialFalloff * densityScale <= 0.002');
    expect(waterfallsBodyWgsl).toContain('if (basePlumeMask > 0.0)');
  });

  it('freezes animation time and packs reducedMotion flag into camForward.w without altering lighting', async () => {
    const fake = makeFakeDevice();
    const feat = buildWaterfallPreset('cataract-300m', ring).features[0];
    if (!feat) throw new Error('missing cataract feature');
    const pass = createWaterfallsPass({ initialFeatures: [feat], reducedMotion: true });
    expect(pass.reducedMotion).toBe(true);
    await pass.init(fake.device, ring);

    const writeMock = fake.device.queue.writeBuffer as unknown as ReturnType<typeof vi.fn>;
    const sharedEncoder = {
      setViewport: () => {},
      setScissorRect: () => {},
      setPipeline: () => {},
      setBindGroup: () => {},
      setVertexBuffer: () => {},
      setIndexBuffer: () => {},
      drawIndexed: () => {},
    };
    const ctx = {
      device: fake.device,
      encoder: {} as GPUCommandEncoder,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      ring,
      timeS: 123.4,
      quality: 'high',
      width: 1280,
      height: 720,
      view: {
        ts0: feat.ts0,
        s: feat.s - 250,
        u: feat.u,
        h: feat.lipH + 20,
        yaw: 0,
        pitch: -0.05,
        fovRad: 1.0,
        timeS: 123.4,
      },
      origin: { absS: feat.ts0 * 64 + feat.s - 250, u: feat.u, h: 0 },
      sharedColorPass: {
        encoder: sharedEncoder as unknown as GPURenderPassEncoder,
        hasDepth: false,
      },
    } as unknown as FrameContext & HifiFrameContext;

    pass.encode(ctx);
    const paramsCallFrozen = writeMock.mock.calls.find(
      (c) => (c[0] as FakeBuffer).label === 'waterfalls.params',
    );
    expect(paramsCallFrozen).toBeDefined();
    const frozenFloats = new Float32Array(
      paramsCallFrozen?.[2] as ArrayBuffer,
      paramsCallFrozen?.[3] as number,
      (paramsCallFrozen?.[4] as number) / 4,
    );
    expect(frozenFloats[15]).toBe(0); // slab1.w animTimeS frozen
    expect(frozenFloats[51]).toBe(1); // camForward.w reducedMotion active

    writeMock.mockClear();
    pass.setReducedMotion(false);
    expect(pass.reducedMotion).toBe(false);
    pass.encode(ctx);
    const paramsCallLive = writeMock.mock.calls.find(
      (c) => (c[0] as FakeBuffer).label === 'waterfalls.params',
    );
    const liveFloats = new Float32Array(
      paramsCallLive?.[2] as ArrayBuffer,
      paramsCallLive?.[3] as number,
      (paramsCallLive?.[4] as number) / 4,
    );
    expect(liveFloats[15]).toBeCloseTo(123.4, 3);
    expect(liveFloats[51]).toBe(0);
    pass.destroy();
  });

  it('coalesces into read-only-depth sharedColorPass with WF_HW_DEPTH=1, uses standalone ro-depth, and keeps zero discard (#736)', async () => {
    // 1. WGSL invariants: WF_HW_DEPTH override, zero discard in fsVolume & only !WF_HW_DEPTH fallback discards, exp2, deferred mistBaseCol.
    expect(waterfallsBodyWgsl).toContain('override WF_HW_DEPTH: bool = false;');
    const fsVolumeSrc = waterfallsBodyWgsl.slice(
      waterfallsBodyWgsl.indexOf('fn fsVolume('),
      waterfallsBodyWgsl.indexOf('struct BillboardVIn'),
    );
    expect(fsVolumeSrc).not.toMatch(/\bdiscard\s*;/);
    // Every remaining discard is strictly inside a `!WF_HW_DEPTH` branch (eliminated by Tint when WF_HW_DEPTH=1).
    for (const m of waterfallsBodyWgsl.matchAll(/\bdiscard\s*;/g)) {
      const idx = m.index ?? 0;
      expect(waterfallsBodyWgsl.slice(Math.max(0, idx - 120), idx)).toContain('!WF_HW_DEPTH');
    }
    expect(waterfallsBodyWgsl).toContain('exp2(-stepTau * 1.44269504)');
    expect(waterfallsBodyWgsl).toContain('exp2(-max(0.0, q.z + 0.45) * 2.01977306)');
    expect(waterfallsBodyWgsl.indexOf('let mistBaseCol =')).toBeGreaterThan(
      waterfallsBodyWgsl.indexOf('transmittance = transmittance * stepT;'),
    );

    const feat = buildWaterfallPreset('cataract-300m', ring).features[0];
    if (!feat) throw new Error('missing cataract feature');

    const pipeDescs: Array<Record<string, unknown>> = [];
    const deferreds: Array<{ resolve: (p: GPURenderPipeline) => void }> = [];
    const fake = makeFakeDevice();
    let nextId = 1;
    const createPipeMock = vi.fn((desc: Record<string, unknown>) => {
      pipeDescs.push(desc);
      const id = nextId++;
      if (id <= 3) return Promise.resolve({ id } as unknown as GPURenderPipeline);
      return new Promise<GPURenderPipeline>((resolve) => {
        deferreds.push({ resolve });
      });
    });
    (fake.device as unknown as { createRenderPipelineAsync: unknown }).createRenderPipelineAsync =
      createPipeMock;

    const pass = createWaterfallsPass({ initialFeatures: [feat] });
    await pass.init(fake.device, ring);
    expect(createPipeMock).toHaveBeenCalledTimes(3);

    const usedSharedPipes: unknown[] = [];
    const sharedCalls: string[] = [];
    const sharedEncoder = {
      setViewport(x: number, y: number, w: number, h: number) {
        sharedCalls.push(`vp:${x},${y},${w},${h}`);
      },
      setScissorRect(x: number, y: number, w: number, h: number) {
        sharedCalls.push(`sc:${x},${y},${w},${h}`);
      },
      setBindGroup: vi.fn(),
      setPipeline: vi.fn((p: unknown) => {
        usedSharedPipes.push(p);
      }),
      setVertexBuffer: vi.fn(),
      setIndexBuffer: vi.fn(),
      drawIndexed: vi.fn(),
    } as unknown as GPURenderPassEncoder;

    const openedDescs: GPURenderPassDescriptor[] = [];
    let shouldThrow = false;
    const beginRenderPass = vi.fn((desc: GPURenderPassDescriptor) => {
      openedDescs.push(desc);
      return {
        setViewport: vi.fn(),
        setScissorRect: vi.fn(),
        setBindGroup: vi.fn(),
        setPipeline: vi.fn(),
        setVertexBuffer: vi.fn(),
        setIndexBuffer: vi.fn(),
        drawIndexed: vi.fn(() => {
          if (shouldThrow) throw new Error('ro-depth draw throw');
        }),
        end: vi.fn(),
      };
    });

    const depthView = { tag: 'depth' } as unknown as GPUTextureView;
    const colorView = { tag: 'color' } as unknown as GPUTextureView;
    const baseCtx: HifiFrameContext = {
      device: fake.device,
      encoder: { beginRenderPass } as unknown as GPUCommandEncoder,
      colorView,
      depthView,
      frameUniforms: {} as GPUBuffer,
      ring,
      quality: 'high',
      width: 1280,
      height: 720,
      timeS: 1,
      view: {
        ts0: feat.ts0,
        s: feat.s - 300,
        u: feat.u,
        h: feat.lipH - feat.dropM * 0.5,
        yaw: 0,
        pitch: 0,
        fovRad: 1.0,
        timeS: 1,
        mode: 0,
      },
      origin: { absS: feat.ts0 * 64 + feat.s - 300, u: feat.u, h: 0 },
    } as unknown as HifiFrameContext;

    // Guards: missing frameUniforms/depthView/beginRenderPass skip cleanly with zero draw calls.
    pass.encode({ ...baseCtx, frameUniforms: undefined as unknown as GPUBuffer });
    pass.encode({ ...baseCtx, depthView: undefined as unknown as GPUTextureView });
    pass.encode({ ...baseCtx, encoder: {} as unknown as GPUCommandEncoder });
    expect(beginRenderPass).toHaveBeenCalledTimes(0);

    // Frame 1 on ro-depth sharedColorPass warms ro-depth triplet (depthCompare:'greater', WF_HW_DEPTH:1)
    // and falls back safely to standalone depthless pass until async compilation finishes.
    const roSharedCtx: HifiFrameContext = {
      ...baseCtx,
      sharedColorPass: { encoder: sharedEncoder, hasDepth: true, hasReadOnlyDepth: true },
    };
    pass.encode(roSharedCtx);
    expect(beginRenderPass).toHaveBeenCalledTimes(1);
    expect(openedDescs[0]?.depthStencilAttachment).toBeUndefined();
    expect(createPipeMock).toHaveBeenCalledTimes(6);
    for (let i = 3; i < 6; i++) {
      const ds = pipeDescs[i]?.depthStencil as GPUDepthStencilState | undefined;
      const fc = (pipeDescs[i]?.fragment as { constants?: Record<string, number> } | undefined)
        ?.constants;
      expect(ds).toEqual({
        format: 'depth32float',
        depthWriteEnabled: false,
        depthCompare: 'greater',
      });
      if (pipeDescs[i]?.label === 'waterfalls.volume.ro-depth') {
        expect(fc?.WF_HW_DEPTH).toBeUndefined();
      } else {
        expect(fc?.WF_HW_DEPTH).toBe(1);
      }
    }

    // Resolve ro-depth triplet -> Frame 2 coalesces into ro-depth sharedColorPass with 0 beginRenderPass calls!
    deferreds[0]?.resolve({ id: 201 } as unknown as GPURenderPipeline);
    deferreds[1]?.resolve({ id: 202 } as unknown as GPURenderPipeline);
    deferreds[2]?.resolve({ id: 203 } as unknown as GPURenderPipeline);
    await Promise.resolve();
    await Promise.resolve();

    pass.encode(roSharedCtx);
    expect(beginRenderPass).toHaveBeenCalledTimes(1);
    expect(sharedCalls[0]).toBe('vp:0,0,1280,720');
    expect(sharedCalls[1]).toBe('sc:0,0,1280,720');
    expect(usedSharedPipes).toContainEqual({ id: 201 });

    // Standalone pass now uses read-only depthStencilAttachment and clears both attachment views on throw.
    shouldThrow = true;
    expect(() => pass.encode(baseCtx)).toThrow(/ro-depth draw throw/);
    expect(beginRenderPass).toHaveBeenCalledTimes(2);
    const roDesc = openedDescs[1];
    expect(roDesc?.depthStencilAttachment?.depthReadOnly).toBe(true);
    expect(roDesc?.depthStencilAttachment?.view).toBeUndefined();
    expect([...(roDesc?.colorAttachments ?? [])][0]?.view).toBeUndefined();

    pass.destroy();
  });

  it('exposes pow-free WGSL, wfClampHdr, prebuilt F16, race-free usingF16, waitForPendingPipelines, and Option B glass-bay exclusion', async () => {
    expect(WATERFALLS_HDR_CAP).toBe(16);
    expect(WATERFALLS_SHADER_F16_WGSL).toBe(buildWaterfallsShaderWgsl(true));
    expect(WATERFALLS_SHADER_F16_WGSL.startsWith('enable f16;\n')).toBe(true);
    expect(WATERFALLS_SHADER_WGSL).toContain('const WATERFALLS_HDR_CAP: f32 = 16.0;');
    expect(WATERFALLS_SHADER_WGSL).toContain('fn wfClampHdr(');
    expect(WATERFALLS_SHADER_F16_WGSL).toContain('fn wfClampHdr(');

    for (const src of [WATERFALLS_SHADER_WGSL, WATERFALLS_SHADER_F16_WGSL]) {
      const stripped = src.replace(/\/\/[^\n]*/g, '');
      expect(stripped).not.toMatch(/\bpow\s*\(/);
      expect(stripped).not.toMatch(/\b(dpdx|dpdy|fwidth)\w*\s*\(/);
      expect(stripped).not.toContain('meta:');
    }

    // 1. O'Neill Option B 3L+3W multi-tile absS(pos) glass-bay normalization (even 6, odd 3, omitted bands).
    const openRing = ringSpecFromName('wf-open', presets.small).spec;
    const optionARing = { ...openRing, ends: 'caps' as const, bands: 1 };
    const optionB6 = { ...openRing, ends: 'caps' as const, bands: 6 };
    const optionB3 = { ...openRing, ends: 'caps' as const, bands: 3 };
    const optionBDefaulted = {
      ...openRing,
      ends: 'caps' as const,
      bands: undefined,
      generator: 'oneill-banded-v1',
    };
    expect(waterfallsOneillBandPairCount(openRing)).toBe(0);
    expect(waterfallsOneillBandPairCount(optionARing)).toBe(0);
    expect(waterfallsOneillBandPairCount(optionB6)).toBe(3);
    expect(waterfallsOneillBandPairCount(optionB3)).toBe(3);
    expect(waterfallsOneillBandPairCount(optionBDefaulted)).toBe(3);

    const C = openRing.circumferenceM;
    // With 3 pairs (6 strips): strip 0 is land [0, 1/6), strip 1 is window [1/6, 2/6).
    const landAbsS = C * (0.5 / 6);
    const windowAbsS = C * (1.5 / 6);
    const landPos = {
      ts0: Math.floor(landAbsS / 64),
      s: landAbsS - Math.floor(landAbsS / 64) * 64,
    };
    const winPos = {
      ts0: Math.floor(windowAbsS / 64),
      s: windowAbsS - Math.floor(windowAbsS / 64) * 64,
    };
    expect(isWaterfallOnOneillWindow(openRing, winPos)).toBe(false);
    expect(isWaterfallOnOneillWindow(optionARing, winPos)).toBe(false);
    expect(isWaterfallOnOneillWindow(optionB6, landPos)).toBe(false);
    expect(isWaterfallOnOneillWindow(optionB6, winPos)).toBe(true);
    expect(isWaterfallOnOneillWindow(optionB3, winPos)).toBe(true);
    expect(isWaterfallOnOneillWindow(optionBDefaulted, winPos)).toBe(true);
    // Multi-tile negative/wrapped absS parity.
    const wrappedWinAbsS = windowAbsS + C;
    expect(
      isWaterfallOnOneillWindow(optionB6, {
        ts0: Math.floor(wrappedWinAbsS / 64),
        s: wrappedWinAbsS - Math.floor(wrappedWinAbsS / 64) * 64,
      }),
    ).toBe(true);

    // 2. Race-free usingF16, pendingSpecializedPipelineCount / waitForPendingPipelines, and Option B encode filtering.
    const deferreds: Array<{ resolve: (p: GPURenderPipeline) => void }> = [];
    let nextPipeId = 0;
    const makeDev = (hasF16: boolean, deferSpec = false) =>
      ({
        features: { has: (f: string) => hasF16 && f === 'shader-f16' },
        createBindGroupLayout: () => ({}),
        createPipelineLayout: () => ({}),
        createShaderModule: () => ({}),
        createRenderPipelineAsync: (desc: GPURenderPipelineDescriptor) => {
          const id = ++nextPipeId;
          if (deferSpec && desc.depthStencil) {
            return new Promise<GPURenderPipeline>((resolve) => {
              deferreds.push({ resolve });
            });
          }
          return Promise.resolve({ id } as unknown as GPURenderPipeline);
        },
        createBuffer: () => ({ destroy: vi.fn() }),
        createBindGroup: () => ({}),
        queue: { writeBuffer: vi.fn() },
      }) as unknown as GPUDevice;

    const pass = createWaterfallsPass();
    expect(pass.usingF16).toBe(false);
    expect(pass.pendingSpecializedPipelineCount).toBe(0);

    await pass.init(makeDev(false), openRing);
    expect(pass.usingF16).toBe(false);

    const devF16 = makeDev(true, true);
    await pass.init(devF16, optionB6);
    expect(pass.usingF16).toBe(true);

    const baseFeat = buildWaterfallPreset('cataract-300m', optionB6).features[0];
    if (!baseFeat) throw new Error('missing cataract-300m preset feature');
    const winFeat = {
      ...baseFeat,
      id: 'wf-on-window',
      ts0: winPos.ts0,
      s: winPos.s,
      u: 0,
      lipH: 180,
      dropM: 90,
      widthM: 32,
    };
    const landFeat = {
      ...winFeat,
      id: 'wf-on-land',
      ts0: landPos.ts0,
      s: landPos.s,
    };

    const drawCalls: number[] = [];
    const makeCtx = (camPos: { ts0: number; s: number }) =>
      ({
        device: devF16,
        encoder: {
          beginRenderPass: () => ({
            setViewport: vi.fn(),
            setScissorRect: vi.fn(),
            setBindGroup: vi.fn(),
            setPipeline: vi.fn(),
            setVertexBuffer: vi.fn(),
            setIndexBuffer: vi.fn(),
            drawIndexed: (_idx: number, inst: number) => drawCalls.push(inst),
            end: vi.fn(),
          }),
        },
        colorView: {},
        depthView: {},
        frameUniforms: {},
        width: 1280,
        height: 720,
        quality: 'high',
        ring: optionB6,
        timeS: 1,
        view: {
          ts0: camPos.ts0,
          s: camPos.s - 300,
          u: 0,
          h: 140,
          yaw: 0,
          pitch: 0,
          fovRad: 1.0,
          timeS: 1,
          mode: 0,
        },
        origin: { absS: camPos.ts0 * 64 + camPos.s - 300, u: 0, h: 0 },
      }) as unknown as FrameContext;

    // Waterfall on Option B glass window strip is excluded with 0 GPU draws!
    pass.setFeatures([winFeat]);
    pass.encode(makeCtx(winPos));
    expect(pass.stats.drawnRibbons).toBe(0);
    expect(pass.stats.excludedOptionB).toBe(1);
    expect(drawCalls).toHaveLength(0);

    // Waterfall on Option B land strip draws normally and tracks ro-depth async pipeline settlement!
    pass.setFeatures([landFeat]);
    pass.encode(makeCtx(landPos));
    expect(pass.stats.drawnRibbons).toBe(1);
    expect(pass.stats.excludedOptionB).toBe(0);
    expect(pass.pendingSpecializedPipelineCount).toBe(1);
    expect(deferreds).toHaveLength(3);

    let settled = false;
    const waitP = pass.waitForPendingPipelines().then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    for (const d of deferreds) d.resolve({ id: 999 } as unknown as GPURenderPipeline);
    await waitP;
    expect(settled).toBe(true);
    expect(pass.pendingSpecializedPipelineCount).toBe(0);

    pass.destroy();
    expect(pass.usingF16).toBe(false);
    expect(pass.pendingSpecializedPipelineCount).toBe(0);
    await pass.waitForPendingPipelines();
  });

  it('converts ribbon/volume/billboard shading to wf16/wf16v3 with overflow-safe wfSafeH3 guards (#736)', () => {
    const f32Src = buildWaterfallsShaderWgsl(false);
    const f16Src = buildWaterfallsShaderWgsl(true);

    expect(f32Src).toContain('alias wf16v3 = vec3<f32>;');
    expect(f16Src).toContain('alias wf16v3 = vec3<f16>;');
    expect(f16Src).not.toContain('alias wf16v3 = vec3<f32>;');
    expect(waterfallsBodyWgsl).toContain('fn wfSafeH3(v: vec3<f32>, maxVal: f32) -> wf16v3');
    expect(waterfallsBodyWgsl).toContain('let bodyRgbH = waterLookH * wf16(1.45)');
    expect(waterfallsBodyWgsl).toContain(
      'let mistStarH = wfSafeH3(in.mistStarAndIsRim.xyz, 256.0);',
    );
    expect(waterfallsBodyWgsl).toContain('let baseLitH = wfSafeH3(in.baseLitColor, 256.0);');

    // Verify worst-case clamped binary16 intermediates across ribbon, volume & billboard stay << 65504.
    const maxRibbonFoam = 4 * 4 * (256 * (0.58 + 0.92 + 0.83) + 256 * 2.1);
    expect(maxRibbonFoam).toBeLessThan(65504);
    const maxRibbonBody = 4 * 1.45 * (256 * 1.26 + 256 * 2.2);
    expect(maxRibbonBody).toBeLessThan(65504);
    const maxVolumeCol = 256 * (0.72 + 16 * 2.4) + 256 + 256 + 256;
    expect(maxVolumeCol).toBeLessThan(65504);
    const maxBillboardCol = (256 + 256 * 16 + 256 + 256) * (0.88 + 0.26);
    expect(maxBillboardCol).toBeLessThan(65504);
  });
});
