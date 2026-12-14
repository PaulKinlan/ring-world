// Unit tests for render-caves-lighting CPU packing, seam wrap, fast-path skip, dynres viewport, and cleanup.
import { TILE_BASE_M } from '@arcward/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import {
  CAVES_LIGHTING_COMPOSITE_SHADER_WGSL,
  CAVES_LIGHTING_PASS_ORDER,
  CAVES_LIGHTING_SHADER_F16_WGSL,
  CAVES_LIGHTING_SHADER_WGSL,
  CavesLightingPass,
  flag,
  wrapCavesLightingAbsS,
} from './pass.ts';
import {
  CAVES_LIGHTING_FLAG,
  CAVES_LIGHTING_UNIFORM_FLOATS,
  computeSubterraneanSkyVeil,
  createCaveLightingPackResult,
  deltaAbsS,
  MAX_CAVE_POINT_LIGHTS,
  MAX_CAVE_PULSE_HZ,
  MAX_CAVE_SHAFTS,
  packCaveLightingUniformsInto,
} from './types.ts';

function stubWebGpuGlobals(): void {
  vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
  vi.stubGlobal('GPUBufferUsage', {
    UNIFORM: 64,
    COPY_DST: 8,
  });
}

function makeMockDevice(options: { failBuffer?: boolean; delayPipeline?: Promise<void> } = {}) {
  const destroyedBuffers: string[] = [];
  let seq = 0;
  const rpEncoder = {
    setPipeline: vi.fn(),
    setBindGroup: vi.fn(),
    draw: vi.fn(),
    end: vi.fn(),
  };
  const device = {
    createShaderModule: vi.fn(() => ({})),
    createBindGroupLayout: vi.fn(() => ({})),
    createPipelineLayout: vi.fn(() => ({})),
    createRenderPipelineAsync: vi.fn(async () => {
      await options.delayPipeline;
      return {};
    }),
    createBindGroup: vi.fn(() => ({})),
    createBuffer: vi.fn((desc: { label?: string }) => {
      if (options.failBuffer) throw new Error('OOM');
      const label = `${desc.label ?? 'buf'}-${++seq}`;
      return {
        destroy: vi.fn(() => {
          destroyedBuffers.push(label);
        }),
      };
    }),
    queue: { writeBuffer: vi.fn() },
  };
  return {
    device: device as unknown as GPUDevice,
    raw: device,
    rpEncoder,
    destroyedBuffers,
  };
}

describe('render-caves-lighting CPU packing and pass lifecycle', () => {
  beforeEach(() => stubWebGpuGlobals());
  afterEach(() => vi.unstubAllGlobals());

  it('skips above ground at zero draw cost when no point light or enclosure is active', () => {
    const out = new Float32Array(CAVES_LIGHTING_UNIFORM_FLOATS);
    const res = createCaveLightingPackResult();

    packCaveLightingUniformsInto(
      out,
      {
        camAbsS: 1000,
        camU: 0,
        camH: 25,
        camFwdX: 1,
        camFwdY: 0,
        camFwdZ: 0,
        circumferenceM: 100_000_000,
        ringRadiusM: 15_915_494,
        timeS: 120,
        depthBelowM: 0,
        enclosure: 0,
        skyLight: 1,
        sunVisible: 1,
        sunRgb: [1, 0.96, 0.9],
        shafts: [{ kind: 'sinkhole', absS: 1020, u: 5, surfaceH: 20, floorH: -40, radiusM: 14 }],
        pointLights: [],
        headlamp: { enabled: false, radiusM: 28, intensity: 1.4, colorRgb: [1, 1, 1] },
      },
      res,
    );

    expect(res.shouldDraw).toBe(false);
    expect(res.activeShaftCount).toBe(0);
    expect(res.activePointCount).toBe(0);
  });

  it('wraps shaft and point light positions cleanly across the ring s=0 seam and clamps counts/pulse', () => {
    const out = new Float32Array(CAVES_LIGHTING_UNIFORM_FLOATS);
    const res = createCaveLightingPackResult();
    const circ = 100_000_000;

    expect(deltaAbsS(circ - 15, 25, circ)).toBeCloseTo(40, 6);
    expect(deltaAbsS(15, circ - 25, circ)).toBeCloseTo(-40, 6);

    const manyShafts = Array.from({ length: 12 }, (_, idx) => ({
      kind: idx === 0 ? ('starwell' as const) : ('sinkhole' as const),
      absS: 15 + idx * 8,
      u: 2,
      surfaceH: 40,
      floorH: -80,
      radiusM: 16,
    }));
    const manyLights = Array.from({ length: 6 }, (_, idx) => ({
      absS: 20 + idx * 4,
      u: 0,
      h: -20,
      radiusM: 18,
      colorRgb: [1, 0.7, 0.3] as const,
      intensity: 1.5,
    }));

    packCaveLightingUniformsInto(
      out,
      {
        camAbsS: circ - 15,
        camU: 0,
        camH: -20,
        camFwdX: 1,
        camFwdY: 0,
        camFwdZ: 0,
        circumferenceM: circ,
        ringRadiusM: 15_915_494,
        timeS: 600,
        depthBelowM: 60,
        enclosure: 0.9,
        skyLight: 0.95,
        sunVisible: 1,
        sunRgb: [1, 0.96, 0.9],
        shafts: manyShafts,
        pointLights: manyLights,
        headlamp: { enabled: true, radiusM: 32, intensity: 1.6, colorRgb: [1, 0.95, 0.88] },
      },
      res,
    );

    expect(res.shouldDraw).toBe(true);
    expect(res.activeShaftCount).toBe(MAX_CAVE_SHAFTS);
    expect(res.activePointCount).toBe(MAX_CAVE_POINT_LIGHTS);
    // Shaft 0 wrapped across s = 0 seam: ds = 15 - (circ - 15) = +30 m.
    expect(out[12]).toBeCloseTo(30, 5);
    expect(out[46]).toBe(1); // starwell flag set for shaft 0
    // Pulse Hz strictly capped inside WCAG 2.2 threshold.
    expect(out[7]).toBeCloseTo(MAX_CAVE_PULSE_HZ, 5);
    expect(MAX_CAVE_PULSE_HZ).toBeLessThanOrEqual(0.5);
  });

  it('uses internal TAA dynres targets for sharedColorPass viewport/scissor and clears attachment view in finally', async () => {
    expect(flag).toBe(CAVES_LIGHTING_FLAG);
    expect(CAVES_LIGHTING_PASS_ORDER).toBe(324);

    const { device, raw } = makeMockDevice();
    const pass = new CavesLightingPass();
    await pass.init(device, debugRing());
    pass.setCaveContext(50, 0.85);
    pass.setSuitHeadlamp({ enabled: true, radiusM: 30, intensity: 1.5 });

    const setViewport = vi.fn();
    const setScissorRect = vi.fn();
    const sharedEnc = {
      setViewport,
      setScissorRect,
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      draw: vi.fn(),
    } as unknown as GPURenderPassEncoder;

    const baseCtx: HifiFrameContext = {
      frame: 1,
      timeS: 400,
      width: 1920,
      height: 1080,
      quality: 'high',
      ring: debugRing(),
      view: {
        ts0: 0,
        s: 10,
        u: 0,
        h: -10,
        yaw: 0,
        pitch: 0,
        fovRad: 1,
      },
      flags: new Set([flag]),
      encoder: { beginRenderPass: vi.fn() } as unknown as GPUCommandEncoder,
      colorView: { label: 'swap' } as unknown as GPUTextureView,
      depthView: { label: 'depth' } as unknown as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      sharedColorPass: { encoder: sharedEnc, hasDepth: false },
      targets: { internalWidth: 960, internalHeight: 540 } as HifiFrameContext['targets'],
    } as unknown as HifiFrameContext;

    pass.encode(baseCtx);
    expect(pass.lastActive).toBe(true);
    expect(pass.lastCoalesced).toBe(true);
    expect(setViewport).toHaveBeenCalledWith(0, 0, 960, 540, 0, 1);
    expect(setScissorRect).toHaveBeenCalledWith(0, 0, 960, 540);
    expect(sharedEnc.draw).toHaveBeenCalledWith(3);

    // Standalone pass path clears cached attachment view even if draw throws.
    let capturedDesc: GPURenderPassDescriptor | undefined;
    const throwingRp = {
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      draw: vi.fn(() => {
        throw new Error('gpu error');
      }),
      end: vi.fn(),
    };
    const standaloneEncoder = {
      beginRenderPass: vi.fn((desc: GPURenderPassDescriptor) => {
        capturedDesc = desc;
        return throwingRp;
      }),
    } as unknown as GPUCommandEncoder;

    expect(() =>
      pass.encode({
        ...baseCtx,
        sharedColorPass: undefined,
        targets: undefined,
        encoder: standaloneEncoder,
      } as unknown as HifiFrameContext),
    ).toThrow('gpu error');
    expect(throwingRp.end).toHaveBeenCalledTimes(1);
    const firstAtt = capturedDesc?.colorAttachments
      ? Array.from(capturedDesc.colorAttachments)[0]
      : undefined;
    expect(firstAtt?.view).toBeUndefined();

    // Above-ground frame with lamp disabled skips GPU draws cleanly.
    pass.setCaveContext(0, 0);
    pass.setSuitHeadlamp({ enabled: false });
    pass.encode({
      ...baseCtx,
      view: { ...baseCtx.view, h: 15 },
      sharedColorPass: undefined,
    } as unknown as HifiFrameContext);
    expect(pass.lastActive).toBe(false);
    // Frame 1 uploaded once; frame 2 had bit-identical uniforms (deduped) and frame 3 fast-skipped.
    expect(raw.queue.writeBuffer).toHaveBeenCalledTimes(1);

    pass.destroy();
  });

  it('cancels stale async init cleanly on destroy and cleans up on buffer error', async () => {
    let resolvePipe!: () => void;
    const delayPipeline = new Promise<void>((r) => {
      resolvePipe = r;
    });
    const slow = makeMockDevice({ delayPipeline });
    const pass = new CavesLightingPass();
    const initP = pass.init(slow.device, debugRing());
    pass.destroy();
    resolvePipe();
    await initP;
    expect(slow.raw.createBuffer).not.toHaveBeenCalled();

    const fail = makeMockDevice({ failBuffer: true });
    await expect(pass.init(fail.device, debugRing())).rejects.toThrow('OOM');
  });

  it('guards singular clip.w, zero-length normalizations, decayM divisor, and partial targets fallback (#1497)', async () => {
    expect(CAVES_LIGHTING_SHADER_WGSL).toContain('if (abs(clip.w) <= 1e-6)');
    expect(CAVES_LIGHTING_SHADER_WGSL).toContain('fn safeNormalize(');
    expect(CAVES_LIGHTING_SHADER_WGSL).toContain(
      'let rayDir = safeNormalize(rayWorld, vec3<f32>(1.0, 0.0, 0.0));',
    );
    expect(CAVES_LIGHTING_SHADER_WGSL).not.toContain('inverseSqrt(rayLen2)');
    expect(CAVES_LIGHTING_SHADER_WGSL).not.toContain('normalize(-pC)');
    expect(CAVES_LIGHTING_SHADER_WGSL).not.toContain(
      'normalize(vec3<f32>(shOrig.x - pC.x, shOrig.y - pC.y, topH - pC.z))',
    );
    expect(CAVES_LIGHTING_SHADER_WGSL).toContain('let decayM = max(shMeta.y, 1e-3);');

    const { device } = makeMockDevice();
    const pass = new CavesLightingPass();
    await pass.init(device, debugRing());
    pass.setCaveContext(50, 0.85);
    pass.setSuitHeadlamp({ enabled: true, radiusM: 30, intensity: 1.5 });

    const setViewport = vi.fn();
    const setScissorRect = vi.fn();
    const sharedEnc = {
      setViewport,
      setScissorRect,
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      draw: vi.fn(),
    } as unknown as GPURenderPassEncoder;

    // Partial targets lacking internalWidth/internalHeight falls back cleanly to ctx.width/ctx.height.
    pass.encode({
      frame: 1,
      timeS: 400,
      width: 1280,
      height: 720,
      quality: 'high',
      ring: debugRing(),
      view: { ts0: 0, s: 10, u: 0, h: -10, yaw: 0, pitch: 0, fovRad: 1 },
      flags: new Set([flag]),
      encoder: { beginRenderPass: vi.fn() } as unknown as GPUCommandEncoder,
      colorView: { label: 'swap' } as unknown as GPUTextureView,
      depthView: { label: 'depth' } as unknown as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      sharedColorPass: { encoder: sharedEnc, hasDepth: false },
      targets: {} as HifiFrameContext['targets'],
    } as unknown as HifiFrameContext);
    expect(setViewport).toHaveBeenCalledWith(0, 0, 1280, 720, 0, 1);
    expect(setScissorRect).toHaveBeenCalledWith(0, 0, 1280, 720);
    pass.destroy();
  });

  it('guards WGSL u32/smoothstep bounds, non-finite packing, sync pipeline fallback, zero/NaN targets, throwing end(), and throwing destroy() (#1773)', async () => {
    // 1. WGSL guards against negative float->u32 UB and degenerate radiusM smoothstep(low >= high) UB.
    expect(CAVES_LIGHTING_SHADER_WGSL).toContain('u32(max(cl.counts.x + 0.5, 0.0))');
    expect(CAVES_LIGHTING_SHADER_WGSL).toContain('u32(max(cl.counts.y + 0.5, 0.0))');
    expect(CAVES_LIGHTING_SHADER_WGSL).toContain('if (shOrig.w <= 1e-4)');
    expect(CAVES_LIGHTING_SHADER_WGSL).toContain('let radiusM = max(shOrig.w, 1e-3);');

    // 2. Non-finite radii/intensities/colors and underflowing tiny radii never emit NaN/Infinity uniforms.
    const out = new Float32Array(CAVES_LIGHTING_UNIFORM_FLOATS);
    const res = createCaveLightingPackResult();
    packCaveLightingUniformsInto(
      out,
      {
        camAbsS: 100,
        camU: 0,
        camH: -15,
        camFwdX: 1,
        camFwdY: 0,
        camFwdZ: 0,
        circumferenceM: 100_000_000,
        ringRadiusM: 15_915_494,
        timeS: 10,
        depthBelowM: 20,
        enclosure: 0.8,
        skyLight: 0.5,
        sunVisible: 0.5,
        sunRgb: [1, 1, 1],
        shafts: [
          {
            kind: 'sinkhole',
            absS: 105,
            u: 0,
            surfaceH: 5,
            floorH: -20,
            radiusM: Number.POSITIVE_INFINITY,
          },
        ],
        pointLights: [
          {
            absS: 102,
            u: 0,
            h: -15,
            radiusM: Number.POSITIVE_INFINITY,
            colorRgb: [1, 1, 1],
            intensity: 1,
          },
          {
            absS: 102,
            u: 0,
            h: -15,
            radiusM: 10,
            colorRgb: [1, 1, 1],
            intensity: Number.POSITIVE_INFINITY,
          },
          {
            absS: 102,
            u: 0,
            h: -15,
            radiusM: 1e-200,
            colorRgb: [0, Number.NaN, -5],
            intensity: 1.5,
          },
        ],
        headlamp: {
          enabled: true,
          radiusM: Number.POSITIVE_INFINITY,
          intensity: 1,
          colorRgb: [1, 1, 1],
        },
      },
      res,
    );
    expect(res.activeShaftCount).toBe(0);
    // Headlamp + first two point lights rejected; only the third finite point light is packed.
    expect(res.activePointCount).toBe(1);
    for (let i = 0; i < out.length; i++) {
      expect(Number.isFinite(out[i])).toBe(true);
    }
    // Legitimate 0 red channel preserved, NaN/negative green & blue sanitized to defaults.
    expect(out[92]).toBe(0);
    expect(out[93]).toBeCloseTo(0.65 * 1.5, 5);
    expect(out[94]).toBeCloseTo(0.28 * 1.5, 5);

    // 3. Synchronous createRenderPipeline fallback + throwing destroy() + throwing rp.end() + zero/NaN targets.
    const throwingBufDestroy = vi.fn(() => {
      throw new Error('device lost');
    });
    const syncDevice = {
      createShaderModule: vi.fn(() => ({})),
      createBindGroupLayout: vi.fn(() => ({})),
      createPipelineLayout: vi.fn(() => ({})),
      createRenderPipeline: vi.fn(() => ({})),
      createBindGroup: vi.fn(() => ({})),
      createBuffer: vi.fn(() => ({ destroy: throwingBufDestroy })),
      queue: { writeBuffer: vi.fn() },
    };
    const pass = new CavesLightingPass();
    await pass.init(syncDevice as unknown as GPUDevice, debugRing());
    expect(syncDevice.createRenderPipeline).toHaveBeenCalledTimes(1);

    pass.setCaveContext(50, 0.85);
    pass.setSuitHeadlamp({ enabled: true, radiusM: 30, intensity: 1.5 });

    // Zero/NaN internal targets fall back to ctx.width/ctx.height.
    const setViewport = vi.fn();
    const setScissorRect = vi.fn();
    const sharedEnc = {
      setViewport,
      setScissorRect,
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      draw: vi.fn(),
    } as unknown as GPURenderPassEncoder;
    const baseCtx = {
      frame: 1,
      timeS: 400,
      width: 1024,
      height: 576,
      quality: 'high',
      ring: debugRing(),
      view: { ts0: 0, s: 10, u: 0, h: -10, yaw: 0, pitch: 0, fovRad: 1 },
      flags: new Set([flag]),
      encoder: { beginRenderPass: vi.fn() } as unknown as GPUCommandEncoder,
      colorView: { label: 'swap' } as unknown as GPUTextureView,
      depthView: { label: 'depth' } as unknown as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      sharedColorPass: { encoder: sharedEnc, hasDepth: false },
      targets: { internalWidth: 0, internalHeight: Number.NaN } as HifiFrameContext['targets'],
    } as unknown as HifiFrameContext;

    pass.encode(baseCtx);
    expect(setViewport).toHaveBeenCalledWith(0, 0, 1024, 576, 0, 1);
    expect(setScissorRect).toHaveBeenCalledWith(0, 0, 1024, 576);

    // Throwing rp.end() still clears cached #colorAttachment.view.
    let capturedDesc: GPURenderPassDescriptor | undefined;
    const endThrowEncoder = {
      beginRenderPass: vi.fn((desc: GPURenderPassDescriptor) => {
        capturedDesc = desc;
        return {
          setPipeline: vi.fn(),
          setBindGroup: vi.fn(),
          draw: vi.fn(),
          end: vi.fn(() => {
            throw new Error('end failed');
          }),
        };
      }),
    } as unknown as GPUCommandEncoder;
    expect(() =>
      pass.encode({
        ...baseCtx,
        sharedColorPass: undefined,
        targets: undefined,
        encoder: endThrowEncoder,
      } as unknown as HifiFrameContext),
    ).toThrow('end failed');
    const firstAtt = capturedDesc?.colorAttachments
      ? Array.from(capturedDesc.colorAttachments)[0]
      : undefined;
    expect(firstAtt?.view).toBeUndefined();

    // Degenerate ring skips cleanly without calling writeBuffer.
    const writesBefore = syncDevice.queue.writeBuffer.mock.calls.length;
    pass.setRing({ ...debugRing(), circumferenceM: 0 });
    pass.encode(baseCtx);
    expect(pass.lastActive).toBe(false);
    expect(syncDevice.queue.writeBuffer).toHaveBeenCalledTimes(writesBefore);

    // Throwing paramsBuffer.destroy() does not abort destroy() or leave stale handles live.
    pass.setRing(debugRing());
    expect(() => pass.destroy()).not.toThrow();
    expect(throwingBufDestroy).toHaveBeenCalledTimes(1);
    pass.encode(baseCtx);
    expect(pass.lastActive).toBe(false);
    expect(syncDevice.queue.writeBuffer).toHaveBeenCalledTimes(writesBefore);
  });

  it('checks bounceGain (#uniforms[2]) rather than skyRgb.g (#uniforms[5]) for mouth-bounce draw skip (#2135)', async () => {
    const writeBuffer = vi.fn();
    const draw = vi.fn();
    const mockDevice = {
      createShaderModule: vi.fn(() => ({})),
      createBindGroupLayout: vi.fn(() => ({})),
      createPipelineLayout: vi.fn(() => ({})),
      createRenderPipeline: vi.fn(() => ({})),
      createBindGroup: vi.fn(() => ({})),
      createBuffer: vi.fn(() => ({ destroy: vi.fn() })),
      queue: { writeBuffer },
    };
    const pass = new CavesLightingPass();
    const baseRing = debugRing();
    // Case 1: tiny star green channel (uniforms[5] <= 0.002) at cave mouth depthBelowM=2 (uniforms[2] > 0.002) must still draw.
    const ringLowGreen = {
      ...baseRing,
      star: { ...baseRing.star, colorRGB: [1, 1e-4, 1] as [number, number, number] },
    };
    await pass.init(mockDevice as unknown as GPUDevice, ringLowGreen);
    pass.setCaveContext(2, 0.8);
    pass.encode({
      frame: 1,
      timeS: 400,
      width: 1024,
      height: 576,
      quality: 'high',
      ring: ringLowGreen,
      view: { ts0: 0, s: 10, u: 0, h: -2, yaw: 0, pitch: 0, fovRad: 1 },
      flags: new Set([flag]),
      encoder: {
        beginRenderPass: vi.fn(() => ({
          setPipeline: vi.fn(),
          setBindGroup: vi.fn(),
          draw,
          end: vi.fn(),
        })),
      } as unknown as GPUCommandEncoder,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
    } as unknown as HifiFrameContext);
    expect(pass.lastActive).toBe(true);
    expect(writeBuffer).toHaveBeenCalledTimes(1);
    expect(draw).toHaveBeenCalledTimes(1);

    // Case 2: surface enclosure (depthBelowM=0 -> bounceGain uniforms[2] === 0) with culled shaft & green star (uniforms[5] > 0.002) must skip.
    const ringGreen = {
      ...baseRing,
      star: { ...baseRing.star, colorRGB: [0.1, 1, 0.1] as [number, number, number] },
    };
    pass.setRing(ringGreen);
    pass.setCaveContext(0, 0.8);
    pass.setShafts([{ kind: 'sinkhole', absS: -40, u: 0, surfaceH: 10, floorH: -20, radiusM: 10 }]);
    pass.encode({
      frame: 2,
      timeS: 400,
      width: 1024,
      height: 576,
      quality: 'high',
      ring: ringGreen,
      view: { ts0: 0, s: 10, u: 0, h: 0, yaw: 0, pitch: 0, fovRad: 1 },
      flags: new Set([flag]),
      encoder: {
        beginRenderPass: vi.fn(() => ({
          setPipeline: vi.fn(),
          setBindGroup: vi.fn(),
          draw,
          end: vi.fn(),
        })),
      } as unknown as GPUCommandEncoder,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
    } as unknown as HifiFrameContext);
    expect(pass.lastActive).toBe(false);
    expect(writeBuffer).toHaveBeenCalledTimes(1);
    expect(draw).toHaveBeenCalledTimes(1);
    pass.destroy();
  });

  it('declares compile-time pipeline override constants and upfront bounce normal gating', () => {
    expect(CAVES_LIGHTING_SHADER_WGSL).toContain('override CL_USE_SPEC: bool = false;');
    expect(CAVES_LIGHTING_SHADER_WGSL).toContain('override CL_HAS_POINTS: bool = true;');
    expect(CAVES_LIGHTING_SHADER_WGSL).toContain('override CL_SHAFT_MODE: u32 = 2u;');
    expect(CAVES_LIGHTING_SHADER_WGSL).toContain('override CL_HAS_BOUNCE: bool = true;');
    expect(CAVES_LIGHTING_SHADER_WGSL).toContain('override CL_HAS_STARWELL: bool = true;');
    expect(CAVES_LIGHTING_SHADER_WGSL).toContain('if (CL_USE_SPEC && CL_HAS_BOUNCE)');
    expect(CAVES_LIGHTING_SHADER_WGSL).toContain('!(CL_USE_SPEC && CL_HAS_BOUNCE)');
  });

  it('specializes async pipelines lazily per active light/shaft/bounce/starwell combination without blocking', async () => {
    const basePipeline = { tag: 'base' } as unknown as GPURenderPipeline;
    const specPipe1 = { tag: 'spec-1' } as unknown as GPURenderPipeline;
    const specPipe2 = { tag: 'spec-2' } as unknown as GPURenderPipeline;
    const pendingResolvers = new Map<string, (p: GPURenderPipeline) => void>();
    const createRenderPipelineAsync = vi.fn((desc: GPURenderPipelineDescriptor) => {
      if (!desc.fragment?.constants) {
        return Promise.resolve(basePipeline);
      }
      if (desc.label === 'caves-lighting-1-1-1-0' || desc.label === 'caves-lighting-0-2-1-1') {
        const key = desc.label;
        return new Promise<GPURenderPipeline>((r) => {
          pendingResolvers.set(key, r);
        });
      }
      return Promise.resolve({ tag: desc.label } as unknown as GPURenderPipeline);
    });

    const { device, raw, rpEncoder } = makeMockDevice();
    (
      raw as unknown as { createRenderPipelineAsync: typeof createRenderPipelineAsync }
    ).createRenderPipelineAsync = createRenderPipelineAsync;

    const ring = debugRing(9);
    const pass = new CavesLightingPass();
    await pass.init(device, ring);

    pass.setCaveContext(35, 0.8);
    pass.setShafts([
      { absS: 20, u: 0, surfaceH: 40, floorH: -40, radiusM: 12, kind: 'sinkhole', intensity: 1 },
    ]);
    pass.setSuitHeadlamp({ enabled: true, radiusM: 24, intensity: 1.5 });

    const ctx = {
      device,
      timeS: 10,
      width: 1280,
      height: 720,
      quality: 'high',
      ring,
      view: { ts0: 0, s: 0, u: 0, h: -20, yaw: 0, pitch: 0, fovRad: 1 },
      flags: new Set([flag]),
      encoder: {
        beginRenderPass: vi.fn(() => rpEncoder),
      } as unknown as GPUCommandEncoder,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
    } as unknown as HifiFrameContext;

    // Two frames before async resolves: falls back cleanly to base pipeline and deduplicates compile calls.
    pass.encode(ctx);
    pass.encode(ctx);
    expect(rpEncoder.setPipeline).toHaveBeenNthCalledWith(1, basePipeline);
    expect(rpEncoder.setPipeline).toHaveBeenNthCalledWith(2, basePipeline);
    expect(createRenderPipelineAsync).toHaveBeenCalledTimes(2);
    expect(createRenderPipelineAsync.mock.calls[1]?.[0].fragment?.constants).toEqual({
      CL_USE_SPEC: 1,
      CL_HAS_POINTS: 1,
      CL_SHAFT_MODE: 1,
      CL_HAS_BOUNCE: 1,
      CL_HAS_STARWELL: 0,
    });

    pendingResolvers.get('caves-lighting-1-1-1-0')?.(specPipe1);
    await Promise.resolve();
    await Promise.resolve();

    pass.encode(ctx);
    expect(rpEncoder.setPipeline).toHaveBeenNthCalledWith(3, specPipe1);
    expect(createRenderPipelineAsync).toHaveBeenCalledTimes(2);

    // Switch to 6 shafts incl. starwell and no point lights -> CL_SHAFT_MODE=2, CL_HAS_STARWELL=1, CL_HAS_POINTS=0.
    pass.setSuitHeadlamp({ enabled: false });
    pass.setShafts(
      Array.from({ length: 6 }, (_, i) => ({
        absS: 18 + i * 10,
        u: 0,
        surfaceH: 40,
        floorH: -40,
        radiusM: 12,
        kind: i === 0 ? ('starwell' as const) : ('sinkhole' as const),
        intensity: 1,
      })),
    );
    pass.encode(ctx);
    expect(rpEncoder.setPipeline).toHaveBeenNthCalledWith(4, basePipeline);
    expect(createRenderPipelineAsync).toHaveBeenCalledTimes(3);
    expect(createRenderPipelineAsync.mock.calls[2]?.[0].fragment?.constants).toEqual({
      CL_USE_SPEC: 1,
      CL_HAS_POINTS: 0,
      CL_SHAFT_MODE: 2,
      CL_HAS_BOUNCE: 1,
      CL_HAS_STARWELL: 1,
    });

    pendingResolvers.get('caves-lighting-0-2-1-1')?.(specPipe2);
    await Promise.resolve();
    await Promise.resolve();
    pass.encode(ctx);
    expect(rpEncoder.setPipeline).toHaveBeenNthCalledWith(5, specPipe2);
    // Destroy discards stale async results safely if a late promise settles afterward.
    pass.destroy();
    pass.setShafts([
      { absS: 18, u: 0, surfaceH: 40, floorH: -40, radiusM: 12, kind: 'sinkhole', intensity: 1 },
    ]);
    await pass.init(device, ring);
    pass.destroy();
  });

  it('uses sync createRenderPipeline fallback and ignores stale specialization completions across destroy()', async () => {
    const baseSync = { tag: 'sync-base' } as unknown as GPURenderPipeline;
    const specSync = { tag: 'sync-spec' } as unknown as GPURenderPipeline;
    const createRenderPipeline = vi.fn((desc: GPURenderPipelineDescriptor) =>
      desc.fragment?.constants ? specSync : baseSync,
    );
    const { raw, device, rpEncoder } = makeMockDevice();
    raw.createRenderPipelineAsync = undefined as unknown as typeof raw.createRenderPipelineAsync;
    (raw as unknown as { createRenderPipeline: typeof createRenderPipeline }).createRenderPipeline =
      createRenderPipeline;

    const ring = debugRing(11);
    const pass = new CavesLightingPass();
    await pass.init(device, ring);
    pass.setCaveContext(0, 0);
    pass.setSuitHeadlamp({ enabled: true, radiusM: 20, intensity: 1.5 });

    const ctx = {
      device,
      timeS: 4,
      width: 1280,
      height: 720,
      quality: 'high',
      ring,
      view: { ts0: 0, s: 0, u: 0, h: 4, yaw: 0, pitch: 0, fovRad: 1 },
      flags: new Set([flag]),
      encoder: { beginRenderPass: vi.fn(() => rpEncoder) } as unknown as GPUCommandEncoder,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
    } as unknown as HifiFrameContext;

    pass.encode(ctx);
    expect(rpEncoder.setPipeline).toHaveBeenCalledWith(specSync);
    expect(createRenderPipeline).toHaveBeenCalledTimes(2);
    expect(createRenderPipeline.mock.calls[1]?.[0].fragment?.constants).toEqual({
      CL_USE_SPEC: 1,
      CL_HAS_POINTS: 1,
      CL_SHAFT_MODE: 0,
      CL_HAS_BOUNCE: 0,
      CL_HAS_STARWELL: 0,
    });

    // Now test stale async resolution across destroy/re-init.
    const staleResolvers: Array<(p: GPURenderPipeline) => void> = [];
    const staleSpec = { tag: 'stale-spec' } as unknown as GPURenderPipeline;
    const asyncDevice = makeMockDevice();
    const staleAsyncCreate = vi.fn((desc: GPURenderPipelineDescriptor) => {
      if (!desc.fragment?.constants) {
        return Promise.resolve(baseSync);
      }
      return new Promise<GPURenderPipeline>((r) => {
        staleResolvers.push(r);
      });
    });
    (
      asyncDevice.raw as unknown as { createRenderPipelineAsync: typeof staleAsyncCreate }
    ).createRenderPipelineAsync = staleAsyncCreate;

    const asyncCtx = {
      ...ctx,
      device: asyncDevice.device,
      encoder: {
        beginRenderPass: vi.fn(() => asyncDevice.rpEncoder),
      } as unknown as GPUCommandEncoder,
    } as unknown as HifiFrameContext;

    await pass.init(asyncDevice.device, ring);
    pass.encode(asyncCtx);
    expect(staleResolvers).toHaveLength(1);
    pass.destroy();
    await pass.init(asyncDevice.device, ring);
    staleResolvers[0]?.(staleSpec);
    await Promise.resolve();
    await Promise.resolve();

    pass.encode(asyncCtx);
    // After re-init, the second pass instance should still request a fresh specialization rather than using staleSpec.
    expect(asyncDevice.rpEncoder.setPipeline).toHaveBeenLastCalledWith(baseSync);
    pass.destroy();
  });

  it('forwards suit headlamp focus after distance sorting, freezes torch pulse under reducedMotion, enables shader-f16, and applies standalone viewport', async () => {
    const writes: Float32Array[] = [];
    const setViewport = vi.fn();
    const setScissorRect = vi.fn();
    const rpEncoder = {
      setViewport,
      setScissorRect,
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      draw: vi.fn(),
      end: vi.fn(),
    };
    const shaderCodes: string[] = [];
    const device = {
      features: new Set<string>(['shader-f16']),
      createShaderModule: vi.fn((desc: { code: string }) => {
        shaderCodes.push(desc.code);
        return {};
      }),
      createBindGroupLayout: vi.fn(() => ({})),
      createPipelineLayout: vi.fn(() => ({})),
      createRenderPipelineAsync: vi.fn(async () => ({})),
      createBindGroup: vi.fn(() => ({})),
      createBuffer: vi.fn(() => ({ destroy: vi.fn() })),
      queue: {
        writeBuffer: vi.fn((_buf: unknown, _off: number, data: Float32Array) => {
          writes.push(new Float32Array(data));
        }),
      },
    } as unknown as GPUDevice;

    const ring = debugRing(13);
    const pass = new CavesLightingPass({ reducedMotion: true });
    expect(pass.reducedMotion).toBe(true);
    await pass.init(device, ring);
    expect(pass.usingF16).toBe(true);
    expect(shaderCodes[0]?.startsWith('enable f16;\n')).toBe(true);

    pass.setCaveContext(40, 0.9);
    pass.setSuitHeadlamp({ enabled: true, radiusM: 32, intensity: 1.6, focus: 0.85 });
    pass.setPointLights([
      {
        absS: 8,
        u: 0,
        h: -20,
        radiusM: 20,
        colorRgb: [1.0, 0.6, 0.25],
        intensity: 1.8,
        phaseRad: 1.2,
      },
    ]);

    const makeCtx = (timeS: number) =>
      ({
        device,
        timeS,
        width: 1920,
        height: 1080,
        targets: { internalWidth: 960, internalHeight: 540 },
        quality: 'high',
        ring,
        view: { ts0: 0, s: 0, u: 0, h: -20, yaw: 0, pitch: 0, fovRad: 1.1 },
        flags: new Set([flag]),
        encoder: { beginRenderPass: vi.fn(() => rpEncoder) } as unknown as GPUCommandEncoder,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        frameUniforms: {} as GPUBuffer,
      }) as unknown as HifiFrameContext;

    pass.encode(makeCtx(10));
    pass.encode(makeCtx(610));
    // Bit-exact Uint32Array uniform dedup skips the redundant second upload under reducedMotion (+600 s frozen).
    expect(writes).toHaveLength(1);
    expect(pass.lastUploadedBytes).toBe(0);

    // Standalone beginRenderPass pairs with applySharedColorViewport at scaled internal target dimensions.
    expect(setViewport).toHaveBeenCalledWith(0, 0, 960, 540, 0, 1);
    expect(setScissorRect).toHaveBeenCalledWith(0, 0, 960, 540);

    // lampFwd = (1, 0, 0, 1) and exactly one point-light lane carries headlamp focus 0.85 while torch carries 0.
    const u0 = writes[0] as Float32Array;
    expect(u0[136]).toBeCloseTo(1, 5);
    expect(u0[137]).toBeCloseTo(0, 5);
    expect(u0[138]).toBeCloseTo(0, 5);
    expect(u0[139]).toBe(1);
    const focuses = [u0[140], u0[141], u0[142], u0[143]].sort((a, b) => (b ?? 0) - (a ?? 0));
    expect(focuses[0]).toBeCloseTo(0.85, 5);
    expect(focuses[1]).toBe(0);

    // Disabling reducedMotion lets torch pulse vary smoothly across time.
    pass.setReducedMotion(false);
    pass.encode(makeCtx(10));
    pass.encode(makeCtx(11.4));
    expect(writes).toHaveLength(3);
    expect(Array.from(writes[1] ?? [])).not.toEqual(Array.from(writes[2] ?? []));

    await pass.waitForPendingPipelines();
    pass.destroy();
    expect(pass.usingF16).toBe(false);
  });

  it('veils subterranean backface/sky gaps monotonically with enclosure & depth while remaining exact 0 above ground (#3346)', async () => {
    expect(computeSubterraneanSkyVeil(Number.NaN, 20)).toBe(0);
    expect(computeSubterraneanSkyVeil(-0.5, 20)).toBe(0);
    expect(computeSubterraneanSkyVeil(0, 20)).toBe(0);
    expect(computeSubterraneanSkyVeil(0.05, 20)).toBe(0);
    expect(computeSubterraneanSkyVeil(1.0, 0)).toBe(0);
    expect(computeSubterraneanSkyVeil(1.0, 0.5)).toBe(0);
    const midVeil = computeSubterraneanSkyVeil(0.5, 20);
    expect(midVeil).toBeGreaterThan(0.35);
    expect(midVeil).toBeLessThan(0.75);
    expect(computeSubterraneanSkyVeil(0.95, 20)).toBeCloseTo(0.985, 5);
    expect(computeSubterraneanSkyVeil(1.0, 23)).toBeCloseTo(0.985, 5);

    // Deep subterranean cavern (-23 m, enclosure=1) with headlamp OFF and 0 shafts must still draw so sky veil runs.
    const out = new Float32Array(CAVES_LIGHTING_UNIFORM_FLOATS);
    const res = createCaveLightingPackResult();
    packCaveLightingUniformsInto(
      out,
      {
        camAbsS: 100,
        camU: 0,
        camH: -23,
        camFwdX: 1,
        camFwdY: 0,
        camFwdZ: 0,
        circumferenceM: 100_000_000,
        ringRadiusM: 15_915_494,
        timeS: 10,
        depthBelowM: 23,
        enclosure: 1.0,
        skyLight: 0,
        sunVisible: 0,
        sunRgb: [1, 1, 1],
        shafts: [],
        pointLights: [],
        headlamp: { enabled: false, radiusM: 28, intensity: 1.4, colorRgb: [1, 1, 1] },
      },
      res,
    );
    expect(res.shouldDraw).toBe(true);

    // Above-ground threshold (enclosure <= 0.05) or surface enclosure (depthBelowM = 0) with 0 lights skips completely.
    packCaveLightingUniformsInto(
      out,
      {
        camAbsS: 100,
        camU: 0,
        camH: 10,
        camFwdX: 1,
        camFwdY: 0,
        camFwdZ: 0,
        circumferenceM: 100_000_000,
        ringRadiusM: 15_915_494,
        timeS: 10,
        depthBelowM: 0,
        enclosure: 0.05,
        skyLight: 1,
        sunVisible: 1,
        sunRgb: [1, 1, 1],
        shafts: [],
        pointLights: [],
        headlamp: { enabled: false, radiusM: 28, intensity: 1.4, colorRgb: [1, 1, 1] },
      },
      res,
    );
    expect(res.shouldDraw).toBe(false);

    // Pass uses premultiplied-alpha superset blend and packs veil vec4 at offsets 144..147.
    const writes: Float32Array[] = [];
    const pipelineDescs: GPURenderPipelineDescriptor[] = [];
    const { device, raw, rpEncoder } = makeMockDevice();
    (
      raw as unknown as {
        createRenderPipelineAsync: (desc: GPURenderPipelineDescriptor) => Promise<unknown>;
      }
    ).createRenderPipelineAsync = vi.fn(async (desc: GPURenderPipelineDescriptor) => {
      pipelineDescs.push(desc);
      return {};
    });
    raw.queue.writeBuffer = vi.fn((_buf: unknown, _off: number, data: Float32Array) => {
      writes.push(new Float32Array(data));
    });

    const ring = debugRing(17);
    const pass = new CavesLightingPass();
    await pass.init(device, ring);
    expect(pipelineDescs[0]?.fragment?.targets?.[0]?.blend?.color).toEqual({
      srcFactor: 'one',
      dstFactor: 'one-minus-src-alpha',
      operation: 'add',
    });

    pass.setCaveContext(0, 1.0);
    pass.setSuitHeadlamp({ enabled: false });
    pass.encode({
      device,
      timeS: 12,
      width: 1280,
      height: 720,
      quality: 'high',
      ring,
      view: { ts0: 0, s: 0, u: 0, h: -23, yaw: 0, pitch: 0, fovRad: 1.1 },
      flags: new Set([flag]),
      encoder: { beginRenderPass: vi.fn(() => rpEncoder) } as unknown as GPUCommandEncoder,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
    } as unknown as HifiFrameContext);

    expect(pass.lastActive).toBe(true);
    expect(rpEncoder.draw).toHaveBeenCalledTimes(1);
    const u = writes[0] as Float32Array;
    expect(u.length).toBe(148);
    expect(u[144]).toBeCloseTo(1.0, 5);
    expect(u[145]).toBeCloseTo(0.985, 5);
    expect(u[146]).toBeCloseTo(23, 5);
    expect(CAVES_LIGHTING_SHADER_WGSL).toContain('veil: vec4<f32>');
    pass.destroy();
  });

  it('guards missing frameUniforms, depthView, or standalone targets/encoder before queue.writeBuffer and falls back via 5-arg viewport', async () => {
    const { device, raw } = makeMockDevice();
    const writeBuffer = vi.fn();
    raw.queue.writeBuffer = writeBuffer;
    const setViewport = vi.fn();
    const setScissorRect = vi.fn();
    const rpEncoder = {
      setViewport,
      setScissorRect,
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      draw: vi.fn(),
      end: vi.fn(),
    } as unknown as GPURenderPassEncoder;

    const ring = debugRing(17);
    const pass = new CavesLightingPass();
    await pass.init(device, ring);

    pass.setCaveContext(0, 1.0);
    pass.setSuitHeadlamp({ enabled: false });

    const baseCtx = {
      device,
      timeS: 12,
      width: 1280,
      height: 720,
      quality: 'high',
      ring,
      view: { ts0: 0, s: 0, u: 0, h: -23, yaw: 0, pitch: 0, fovRad: 1.1 },
      flags: new Set([flag]),
      encoder: { beginRenderPass: vi.fn(() => rpEncoder) } as unknown as GPUCommandEncoder,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
    } as unknown as HifiFrameContext;

    pass.encode({ ...baseCtx, frameUniforms: undefined as unknown as GPUBuffer });
    pass.encode({ ...baseCtx, depthView: undefined as unknown as GPUTextureView });
    pass.encode({ ...baseCtx, colorView: undefined as unknown as GPUTextureView });
    pass.encode({
      ...baseCtx,
      colorView: undefined as unknown as GPUTextureView,
      sharedColorPass: {
        encoder: undefined as unknown as GPURenderPassEncoder,
        hasDepth: false,
      },
    } as unknown as HifiFrameContext);
    pass.encode({ ...baseCtx, encoder: {} as unknown as GPUCommandEncoder });
    expect(writeBuffer).not.toHaveBeenCalled();
    expect(pass.lastActive).toBe(false);

    // Invalid internalWidth/internalHeight falls back cleanly to ctx.width/ctx.height via 5-arg applySharedColorViewport.
    pass.encode({
      ...baseCtx,
      targets: { internalWidth: Number.NaN, internalHeight: 0 } as HifiFrameContext['targets'],
    });
    expect(writeBuffer).toHaveBeenCalledTimes(1);
    expect(setViewport).toHaveBeenCalledWith(0, 0, 1280, 720, 0, 1);
    expect(setScissorRect).toHaveBeenCalledWith(0, 0, 1280, 720);
    expect(pass.lastActive).toBe(true);

    pass.destroy();
  });

  it('runs without WebGPU globals, falls back shader-f16 -> f32, stays finite at extreme ts0, and enforces Metal-3 ordered HDR clamp', async () => {
    vi.unstubAllGlobals();
    // 1. Metal-3 ordered finite WGSL guards across f32 & f16 shaders (zero self-equality).
    for (const [label, code] of [
      ['f32', CAVES_LIGHTING_SHADER_WGSL],
      ['f16', CAVES_LIGHTING_SHADER_F16_WGSL],
    ] as const) {
      expect(code, `${label} must not use self-equality NaN check`).not.toMatch(
        /\b([a-zA-Z_]\w*(?:\.\w+)?)\s*([=!]=)\s*\1\b/,
      );
      expect(code, `${label} must include clampCaveHdr`).toContain('fn clampCaveHdr(');
      expect(code, `${label} must include caveSafeF16Vec3`).toContain('fn caveSafeF16Vec3(');
    }

    // 2. Overflow-safe wrapCavesLightingAbsS at extreme ts0 = 5 * 2 ** 1018.
    const circ = 320 * TILE_BASE_M;
    const hugeTs0 = 5 * 2 ** 1018;
    expect(wrapCavesLightingAbsS({ ts0: hugeTs0, s: 256.25 }, circ)).toBeCloseTo(256.25, 6);
    expect(Object.is(wrapCavesLightingAbsS({ ts0: hugeTs0, s: -0 }, circ), -0)).toBe(false);
    expect(wrapCavesLightingAbsS({ ts0: Number.NaN, s: 12 }, circ)).toBe(0);

    // 3. Init without GPUShaderStage/GPUBufferUsage globals + shader-f16 -> f32 compile fallback.
    const shaderLabels: string[] = [];
    const writeBuffer = vi.fn();
    const rpEncoder = {
      setViewport: vi.fn(),
      setScissorRect: vi.fn(),
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      draw: vi.fn(),
      end: vi.fn(),
    };
    const device = {
      features: new Set(['shader-f16']),
      createShaderModule: (desc: GPUShaderModuleDescriptor) => {
        shaderLabels.push(desc.label ?? '');
        return { label: desc.label };
      },
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createRenderPipelineAsync: vi.fn(async (desc: GPURenderPipelineDescriptor) => {
        const modLabel = (desc.vertex.module as unknown as { label?: string }).label;
        if (modLabel === 'caves-lighting.f16') {
          throw new Error('simulated f16 compile failure');
        }
        return { label: desc.label } as unknown as GPURenderPipeline;
      }),
      createBuffer: () => ({ destroy() {} }),
      createBindGroup: () => ({}),
      queue: { writeBuffer },
    } as unknown as GPUDevice;

    const ring = { ...debugRing(), circumferenceM: circ };
    const pass = new CavesLightingPass({ reducedMotion: true });
    await pass.init(device, ring);
    expect(pass.usingF16).toBe(false);
    expect(shaderLabels).toEqual(['caves-lighting.f16', 'caves-lighting']);

    pass.setCaveContext(0, 1.0);
    const makeCtx = (timeS: number) =>
      ({
        device,
        timeS,
        width: 1280,
        height: 720,
        quality: 'high',
        ring,
        view: { ts0: hugeTs0, s: 100, u: 0, h: -20, yaw: 0, pitch: 0, fovRad: 1.1 },
        flags: new Set([flag]),
        encoder: { beginRenderPass: vi.fn(() => rpEncoder) } as unknown as GPUCommandEncoder,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        frameUniforms: {} as GPUBuffer,
      }) as unknown as HifiFrameContext;

    pass.encode(makeCtx(10));
    expect(pass.lastUploadedBytes).toBe(592);
    expect(writeBuffer).toHaveBeenCalledTimes(1);

    // Steady-state frame with identical reducedMotion frozen uniforms skips writeBuffer.
    pass.encode(makeCtx(120));
    expect(pass.lastUploadedBytes).toBe(0);
    expect(writeBuffer).toHaveBeenCalledTimes(1);

    pass.destroy();
    expect(pass.lastUploadedBytes).toBe(0);
  });

  it('expands shader-f16 clv4 SOA lighting & veil blends with 0 h-suffixes and IEEE binary16/FTZ parity (#736)', () => {
    expect(CAVES_LIGHTING_SHADER_WGSL).toContain('alias clv4 = vec4<f32>;');
    expect(CAVES_LIGHTING_SHADER_WGSL).not.toContain('enable f16;');
    expect(CAVES_LIGHTING_SHADER_F16_WGSL).toContain('enable f16;');
    expect(CAVES_LIGHTING_SHADER_F16_WGSL).toContain('alias clv4 = vec4<f16>;');
    for (const src of [CAVES_LIGHTING_SHADER_WGSL, CAVES_LIGHTING_SHADER_F16_WGSL]) {
      expect(src).toContain('fn caveSafeF16Vec4(');
      expect(src).toContain('let w = clv4(');
      expect(src).toContain('let ptRgb = clv3(');
      expect(src).not.toMatch(/\b\d+(?:\.\d+)?h\b/);
    }

    // IEEE-754 binary16 + Metal 3 FTZ quantizer (overflow -> Infinity, subnormal -> 0).
    const quantF16 = (x: number): number => {
      if (!Number.isFinite(x)) return x;
      const ax = Math.abs(x);
      if (ax < 6.103515625e-5) return 0;
      if (ax > 65504) return Math.sign(x) * Number.POSITIVE_INFINITY;
      const exp = Math.floor(Math.log2(ax));
      const scale = 2 ** (10 - exp);
      return Math.round(x * scale) / scale;
    };
    const ss = (e0: number, e1: number, x: number): number => {
      const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
      return t * t * (3 - 2 * t);
    };

    // Deterministic sweep across 4-lane point-light & shaft-beam weights + extreme 1e6 radiance.
    let maxDiff = 0;
    for (let i = 0; i <= 40; i++) {
      const t = i / 40;
      const viewAlign = -1 + 2 * t;
      const atten = (1 - t * 0.85) ** 2;
      const ndl = -0.5 + 1.5 * t;
      const focus = t;
      const ptCol = 0.5 + 1.5 * t;
      const f32W =
        atten *
        Math.max(0.2, 0.35 + 0.65 * ndl) *
        (1 +
          focus * (0.22 + 0.78 * ss(-0.15, 0.92, viewAlign) - 1) +
          focus * 0.55 * ss(0.84, 0.995, viewAlign));
      const f32Rgb = ptCol * f32W;

      const attenH = quantF16(atten);
      const ndlH = quantF16(Math.max(-1, Math.min(1, ndl)));
      const ndotlH = Math.max(
        quantF16(0.2),
        quantF16(quantF16(0.35) + quantF16(quantF16(0.65) * ndlH)),
      );
      const vaH = quantF16(viewAlign);
      const focH = quantF16(focus);
      const spillH = quantF16(
        1 +
          quantF16(
            focH *
              quantF16(
                quantF16(0.22) + quantF16(quantF16(0.78) * quantF16(ss(-0.15, 0.92, vaH))) - 1,
              ),
          ),
      );
      const coneH = quantF16(
        spillH + quantF16(focH * quantF16(quantF16(0.55) * quantF16(ss(0.84, 0.995, vaH)))),
      );
      const wH = quantF16(quantF16(attenH * ndotlH) * coneH);
      const f16Rgb = quantF16(quantF16(ptCol) * wH);
      expect(Number.isFinite(f16Rgb)).toBe(true);
      maxDiff = Math.max(maxDiff, Math.abs(f16Rgb - f32Rgb));
    }
    expect(maxDiff).toBeLessThan(0.005);

    // Worst-case 4-lane clamped gain & sky (1024 * 60 = 61440 < 65504) never overflows binary16.
    const worstShaft = quantF16(quantF16(1024) * quantF16(60));
    const worstPt = quantF16(4 * quantF16(quantF16(1024) * quantF16(1.55)));
    expect(Number.isFinite(worstShaft)).toBe(true);
    expect(Number.isFinite(worstPt)).toBe(true);
    expect(worstShaft).toBeLessThanOrEqual(65504);
    expect(worstPt).toBeLessThanOrEqual(65504);
  });

  it('uses hybrid quad-derivative normals, normalized shaft smoothsteps, starwell mask guards, and 3D shaft minDist (#5271)', async () => {
    for (const [label, src] of [
      ['f32', CAVES_LIGHTING_SHADER_WGSL],
      ['f16', CAVES_LIGHTING_SHADER_F16_WGSL],
    ] as const) {
      expect(src, `${label} hybrid normal helper`).toContain('fn tryQuadSurfaceNormal(');
      expect(src, `${label} uniform quad derivatives`).toContain('dpdxFine(pCQuad)');
      expect(src, `${label} uniform quad derivatives`).toContain('dpdyFine(pCQuad)');
      expect(src, `${label} normalized beam smoothstep`).toContain(
        'let uBeam = min(sqrt(beamPerp2) / max(radiusM, 1e-3), 4.0);',
      );
      expect(src, `${label} normalized spot smoothstep`).toContain(
        'let uSpot = min(sqrt(horiz2) / expandR, 4.0);',
      );
      // Shafts run per active lane in scalar form (#5956): Apple GPUs have no vector ALU, so a
      // vec4 batch holding 1 shaft wasted 3/4 of its math.
      expect(src, `${label} active-lane shaft loop`).toContain('for (var i = 0; i < lanes; i++) {');
      expect(src, `${label} batch 0 lane count`).toContain('i32(min(runtimeShafts, 4u)),');
      expect(src, `${label} batch 1 lane count`).toContain('i32(min(runtimeShafts, 8u)) - 4,');
      expect(src, `${label} per-lane dist guard`).toContain('if (surfDist < b.minSurfDist[i]) {');
      expect(src, `${label} per-lane fwd mask`).toContain(
        '(rayDotShaft > 0.0 || camInsideHoriz) && perpRay2 < maxSpotR2 && beamGain > 0.0',
      );
      expect(src, `${label} runtime starwell guard`).toContain(
        'let isStarwell = (!CL_USE_SPEC || CL_HAS_STARWELL) && starwell > 0.0;',
      );
      expect(src, `${label} headlamp cone guard`).toContain('if (cl.lampFwd.w > 0.5)');
    }

    // Exact mathematical parity between scale-normalized and unnormalized shaft smoothsteps.
    const ss = (e0: number, e1: number, x: number): number => {
      const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
      return t * t * (3 - 2 * t);
    };
    for (const r of [0.5, 4, 14, 32]) {
      for (let i = 0; i <= 20; i++) {
        const d = (i / 20) * (r * 2.0);
        const u = d / r;
        expect(Math.abs(ss(0.2, 1.4, u) - ss(r * 0.2, r * 1.4, d))).toBeLessThan(1e-6);
        expect(Math.abs(ss(0.08, 0.52, u) - ss(r * 0.08, r * 0.52, d))).toBeLessThan(1e-6);
        expect(Math.abs(ss(0.45, 1.8, u) - ss(r * 0.45, r * 1.8, d))).toBeLessThan(1e-6);
        expect(Math.abs(ss(0.16, 0.82, u) - ss(r * 0.16, r * 0.82, d))).toBeLessThan(1e-6);
      }
    }

    // 3D vertical cylinder distance tightens shaft minSurfDist when camera is well below bottomH.
    const writes: Float32Array[] = [];
    const { device, raw, rpEncoder } = makeMockDevice();
    raw.queue.writeBuffer = vi.fn((_buf: unknown, _off: number, data: Float32Array) => {
      writes.push(new Float32Array(data));
    });
    const ring = debugRing(19);
    const pass = new CavesLightingPass();
    await pass.init(device, ring);
    pass.setCaveContext(40, 0.85);
    // Camera at h = -60, shaft floorH = -20 (bottomH = +40, so dVert = 40 - 6 = 34 m), ds = 10, r = 5 -> dHoriz = 0.
    pass.setShafts([
      { kind: 'sinkhole', absS: 10, u: 0, surfaceH: 40, floorH: -20, radiusM: 5, intensity: 1 },
    ]);
    pass.encode({
      device,
      timeS: 10,
      width: 1280,
      height: 720,
      quality: 'high',
      ring,
      view: { ts0: 0, s: 0, u: 0, h: -60, yaw: 0, pitch: 0.7, fovRad: 1.2 },
      flags: new Set([flag]),
      encoder: { beginRenderPass: vi.fn(() => rpEncoder) } as unknown as GPUCommandEncoder,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
    } as unknown as HifiFrameContext);

    expect(pass.lastActiveShafts).toBe(1);
    const u = writes[0] as Float32Array;
    // b0.minSurfDist.x sits at SOA_BATCH0_OFFSET (40) + 36 = 76.
    expect(u[76]).toBeCloseTo(34, 2);
    pass.destroy();
  });

  it('coalesces into readOnlyDepth sharedColorPass once ro pipeline compiles while falling back cleanly on writable depth (#5714)', async () => {
    const { device, raw, rpEncoder } = makeMockDevice();
    const pipelineDescs: GPURenderPipelineDescriptor[] = [];
    (
      raw as unknown as {
        createRenderPipelineAsync: (
          desc: GPURenderPipelineDescriptor,
        ) => Promise<GPURenderPipeline>;
      }
    ).createRenderPipelineAsync = vi.fn(async (desc: GPURenderPipelineDescriptor) => {
      pipelineDescs.push(desc);
      return { tag: desc.label } as unknown as GPURenderPipeline;
    });
    const sharedRp = {
      setViewport: vi.fn(),
      setScissorRect: vi.fn(),
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      draw: vi.fn(),
      end: vi.fn(),
    } as unknown as GPURenderPassEncoder;

    const ring = debugRing(11);
    const pass = new CavesLightingPass();
    await pass.init(device, ring);
    pass.setCaveContext(35, 0.9);
    pass.setSuitHeadlamp({ enabled: true, radiusM: 32, intensity: 1.8 });

    const roSharedCtx = {
      device,
      timeS: 10,
      width: 1280,
      height: 720,
      quality: 'high',
      ring,
      view: { ts0: 0, s: 0, u: 0, h: -20, yaw: 0, pitch: 0, fovRad: 1.1 },
      flags: new Set([flag]),
      encoder: { beginRenderPass: vi.fn(() => rpEncoder) } as unknown as GPUCommandEncoder,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      sharedColorPass: { encoder: sharedRp, hasDepth: true, hasReadOnlyDepth: true },
    } as unknown as HifiFrameContext;

    // Frame 1 triggers async -ro compilation and falls back to standalone (never mismatches depth-stencil).
    pass.encode(roSharedCtx);
    expect(pass.lastActive).toBe(true);
    expect(pass.lastCoalesced).toBe(false);
    expect(rpEncoder.draw).toHaveBeenCalledTimes(1);
    const roDesc = pipelineDescs.find((d) => d.label?.includes('-ro'));
    expect(roDesc).toBeDefined();
    expect(roDesc?.depthStencil?.depthWriteEnabled).toBe(false);

    // Once ro pipeline settles, subsequent hasReadOnlyDepth frames coalesce directly into sharedColorPass.
    await pass.waitForPendingPipelines();
    pass.encode(roSharedCtx);
    expect(pass.lastActive).toBe(true);
    expect(pass.lastCoalesced).toBe(true);
    expect(sharedRp.draw).toHaveBeenCalledTimes(1);

    // Writable depth (hasReadOnlyDepth = false) must still decline coalescing and use standalone pass.
    pass.encode({
      ...roSharedCtx,
      sharedColorPass: { encoder: sharedRp, hasDepth: true, hasReadOnlyDepth: false },
    } as unknown as HifiFrameContext);
    expect(pass.lastActive).toBe(true);
    expect(pass.lastCoalesced).toBe(false);
    expect(rpEncoder.draw).toHaveBeenCalledTimes(2);
    pass.destroy();
  });

  it('uses pooled half-resolution lighting + bilateral composite on standalone >720p frames with zero steady-state allocations and clean resize/destroy (#5714)', async () => {
    expect(CAVES_LIGHTING_COMPOSITE_SHADER_WGSL).toContain('textureSampleLevel(halfLitTex');
    expect(CAVES_LIGHTING_COMPOSITE_SHADER_WGSL).toContain('textureLoad(halfLitTex');
    expect(CAVES_LIGHTING_COMPOSITE_SHADER_WGSL).toContain('sameSurf');
    expect(CAVES_LIGHTING_COMPOSITE_SHADER_WGSL).toContain('discard;');
    expect(CAVES_LIGHTING_COMPOSITE_SHADER_WGSL).not.toMatch(/\b\d+\.\d+h\b/);

    const writes: Float32Array[] = [];
    const passDescs: GPURenderPassDescriptor[] = [];
    const destroyedTextures: string[] = [];
    const createdTextures: Array<{
      width: number;
      height: number;
      destroy: ReturnType<typeof vi.fn>;
    }> = [];
    const compRp = {
      setViewport: vi.fn(),
      setScissorRect: vi.fn(),
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      draw: vi.fn(),
      end: vi.fn(),
    };
    const { device, raw } = makeMockDevice();
    raw.queue.writeBuffer = vi.fn((_buf: unknown, _off: number, data: Float32Array) => {
      writes.push(new Float32Array(data));
    });
    (
      raw as unknown as {
        createRenderPipeline: (desc: GPURenderPipelineDescriptor) => GPURenderPipeline;
        createSampler: () => GPUSampler;
        createTexture: (desc: { size: { width: number; height: number } }) => GPUTexture;
      }
    ).createRenderPipeline = vi.fn(
      (desc: GPURenderPipelineDescriptor) => ({ tag: desc.label }) as unknown as GPURenderPipeline,
    );
    (
      raw as unknown as {
        createSampler: () => GPUSampler;
      }
    ).createSampler = vi.fn(() => ({}) as GPUSampler);
    (
      raw as unknown as {
        createTexture: (desc: { size: { width: number; height: number } }) => GPUTexture;
      }
    ).createTexture = vi.fn((desc: { size: { width: number; height: number } }) => {
      const idx = createdTextures.length;
      const entry = {
        width: desc.size.width,
        height: desc.size.height,
        destroy: vi.fn(() => {
          destroyedTextures.push(`${entry.width}x${entry.height}#${idx}`);
        }),
      };
      createdTextures.push(entry);
      return {
        createView: vi.fn(() => ({ texIdx: idx })),
        destroy: entry.destroy,
      } as unknown as GPUTexture;
    });

    const ring = debugRing(13);
    const pass = new CavesLightingPass();
    await pass.init(device, ring);
    pass.setCaveContext(35, 0.92);
    pass.setSuitHeadlamp({ enabled: true, radiusM: 35, intensity: 2.0 });

    const depthView = {} as GPUTextureView;
    const colorView = {} as GPUTextureView;
    const frameUniforms = {} as GPUBuffer;
    const makeCtx = (width: number, height: number, timeS: number): HifiFrameContext =>
      ({
        device,
        timeS,
        width,
        height,
        quality: 'high',
        ring,
        view: { ts0: 0, s: 0, u: 0, h: -20, yaw: 0, pitch: 0, fovRad: 1.1 },
        flags: new Set([flag]),
        encoder: {
          beginRenderPass: vi.fn((desc: GPURenderPassDescriptor) => {
            passDescs.push(desc);
            return compRp;
          }),
        } as unknown as GPUCommandEncoder,
        colorView,
        depthView,
        frameUniforms,
      }) as unknown as HifiFrameContext;

    // 1. Standalone 2560x1440 uses 1280x720 half-res clear pass + 2560x1440 composite pass.
    pass.encode(makeCtx(2560, 1440, 10));
    expect(pass.lastActive).toBe(true);
    expect(pass.lastHalfRes).toBe(true);
    expect(pass.lastCoalesced).toBe(false);
    expect(createdTextures.map((t) => `${t.width}x${t.height}`)).toEqual(['1280x720']);
    expect(passDescs.map((d) => d.label)).toEqual(['caves-lighting-half', 'caves-lighting']);
    expect(compRp.setViewport).toHaveBeenNthCalledWith(1, 0, 0, 1280, 720, 0, 1);
    expect(compRp.setViewport).toHaveBeenNthCalledWith(2, 0, 0, 2560, 1440, 0, 1);
    expect(writes[0]?.[147]).toBe(2);

    // 2. Steady-state 2560x1440 reuses halfTex & compBindGroup with zero extra allocations.
    const bgCallsAfterF1 = raw.createBindGroup.mock.calls.length;
    pass.encode(makeCtx(2560, 1440, 10.1));
    expect(createdTextures).toHaveLength(1);
    expect(raw.createBindGroup.mock.calls.length).toBe(bgCallsAfterF1);

    // 3. Resize to 1920x1080 destroys old 1280x720 texture and creates 960x540.
    pass.encode(makeCtx(1920, 1080, 10.2));
    expect(pass.lastHalfRes).toBe(true);
    expect(destroyedTextures).toEqual(['1280x720#0']);
    expect(createdTextures.map((t) => `${t.width}x${t.height}`)).toEqual(['1280x720', '960x540']);

    // 4. destroy() cleans up pooled 960x540 texture.
    pass.destroy();
    expect(destroyedTextures).toEqual(['1280x720#0', '960x540#1']);
  });
});
