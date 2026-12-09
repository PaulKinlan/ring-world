// Unit tests for render-caves-lighting CPU packing, seam wrap, fast-path skip, dynres viewport, and cleanup.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import {
  CAVES_LIGHTING_PASS_ORDER,
  CAVES_LIGHTING_SHADER_WGSL,
  CavesLightingPass,
  flag,
} from './pass.ts';
import {
  CAVES_LIGHTING_FLAG,
  CAVES_LIGHTING_UNIFORM_FLOATS,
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
    expect(raw.queue.writeBuffer).toHaveBeenCalledTimes(2);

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
});
