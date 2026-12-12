import type { RingSpec } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import {
  createSunShaftsScratch,
  packSunShaftsInto,
  SUN_SHAFTS_FLAG,
  SUN_SHAFTS_MAX_RADIANCE,
  SUN_SHAFTS_PASS_ORDER,
  SUN_SHAFTS_SAMPLE_COUNT,
  SUN_SHAFTS_UNIFORM_BYTES,
  SUN_SHAFTS_UNIFORM_FLOATS,
  sunShaftsGoldenHourFactor,
  wrapSunShaftsAbsS,
} from './model.ts';
import * as localPassModule from './pass.ts';
import {
  buildSunShaftsShaderWgsl,
  flag,
  SUN_SHAFTS_SHADER_F16_WGSL,
  SUN_SHAFTS_SHADER_WGSL,
  SunShaftsPass,
} from './pass.ts';

function makeMockGpu(options: { deferAsync?: boolean; hasF16?: boolean } = {}) {
  const destroyed: string[] = [];
  const draws: number[] = [];
  const writes: Float32Array[] = [];
  const shaderCodes: string[] = [];
  const boundPipelines: GPURenderPipeline[] = [];
  const pipelineDescs: GPURenderPipelineDescriptor[] = [];
  const pipelines: GPURenderPipeline[] = [];
  const passDescs: GPURenderPassDescriptor[] = [];
  let passBegins = 0;
  let passEnds = 0;
  let sharedEnds = 0;
  const resolvers: Array<(p: GPURenderPipeline) => void> = [];

  const makeEncoder = (isShared: boolean) =>
    ({
      setViewport: vi.fn(),
      setScissorRect: vi.fn(),
      setPipeline: vi.fn((p: GPURenderPipeline) => {
        boundPipelines.push(p);
      }),
      setBindGroup: vi.fn(),
      draw: vi.fn((vertexCount: number) => {
        draws.push(vertexCount);
      }),
      end: vi.fn(() => {
        if (isShared) sharedEnds++;
        else passEnds++;
      }),
    }) as unknown as GPURenderPassEncoder;

  const device = {
    features: new Set<string>(options.hasF16 ? ['shader-f16'] : []),
    createShaderModule: vi.fn((desc: { code: string }) => {
      shaderCodes.push(desc.code);
      return {} as GPUShaderModule;
    }),
    createBindGroupLayout: vi.fn(() => ({}) as GPUBindGroupLayout),
    createPipelineLayout: vi.fn(() => ({}) as GPUPipelineLayout),
    createRenderPipeline: vi.fn((desc: GPURenderPipelineDescriptor) => {
      pipelineDescs.push(desc);
      const p = { id: pipelines.length, label: desc.label } as unknown as GPURenderPipeline;
      pipelines.push(p);
      return p;
    }),
    createRenderPipelineAsync: vi.fn((desc: GPURenderPipelineDescriptor) => {
      pipelineDescs.push(desc);
      const p = { id: pipelines.length, label: desc.label } as unknown as GPURenderPipeline;
      pipelines.push(p);
      if (options.deferAsync) {
        return new Promise<GPURenderPipeline>((res) => {
          resolvers.push(res);
        });
      }
      return Promise.resolve(p);
    }),
    createBindGroup: vi.fn(() => ({}) as GPUBindGroup),
    createBuffer: vi.fn((desc: { label?: string }) => ({
      destroy: () => destroyed.push(desc.label ?? 'buf'),
    })),
    queue: {
      writeBuffer: vi.fn(
        (
          _buffer: GPUBuffer,
          _offset: number,
          data: ArrayBufferLike | ArrayBufferView,
          dataOffset = 0,
          size?: number,
        ) => {
          const ab = ArrayBuffer.isView(data) ? data.buffer : data;
          const byteOff = (ArrayBuffer.isView(data) ? data.byteOffset : 0) + dataOffset;
          const byteLen = size ?? ab.byteLength - byteOff;
          writes.push(new Float32Array(ab.slice(byteOff, byteOff + byteLen)));
        },
      ),
    },
  } as unknown as GPUDevice;

  const makeCtx = (
    overrides: {
      yaw?: number;
      pitch?: number;
      frameIndex?: number;
      useShared?: boolean;
      sharedHasDepth?: boolean;
      sharedDepthReadOnly?: boolean;
      width?: number;
      height?: number;
    } = {},
  ): HifiFrameContext => {
    const sharedEncoder = makeEncoder(true);
    const encoder = {
      beginRenderPass: vi.fn((desc: GPURenderPassDescriptor) => {
        passDescs.push(desc);
        passBegins++;
        return makeEncoder(false);
      }),
    } as unknown as GPUCommandEncoder;
    return {
      device,
      encoder,
      frameUniforms: {} as GPUBuffer,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      width: overrides.width ?? 1920,
      height: overrides.height ?? 1080,
      quality: 'high',
      timeS: 100,
      dtS: 1 / 60,
      frameIndex: overrides.frameIndex ?? 7,
      origin: { absS: 0, ts0: 0, s: 0, u: 0, h: 0 },
      view: {
        ts0: 0,
        s: 0,
        u: 0,
        h: 12,
        yaw: overrides.yaw ?? 0,
        pitch: overrides.pitch ?? 0.14,
        fovRad: 1.1,
        timeS: 100,
      },
      ring: debugRing(),
      ...(overrides.useShared
        ? {
            sharedColorPass: {
              encoder: sharedEncoder,
              hasDepth: overrides.sharedHasDepth ?? false,
              hasReadOnlyDepth: overrides.sharedDepthReadOnly ?? false,
            },
          }
        : {}),
    } as unknown as HifiFrameContext;
  };

  return {
    device,
    destroyed,
    draws,
    writes,
    shaderCodes,
    boundPipelines,
    pipelineDescs,
    passDescs,
    finishAsync: () => {
      for (const r of resolvers.splice(0)) r({} as GPURenderPipeline);
    },
    getPassCounts: () => ({ passBegins, passEnds, sharedEnds }),
    makeCtx,
  };
}

describe('SunShaftsPass model, fast-skips, WGSL invariants, and lifecycle (?flags=sun-shafts)', () => {
  it('auto-discovers strictly behind ?flags=sun-shafts at order 343 between arch-sunbeams (342) and resolve (350)', () => {
    const all = [{ id: 'sun-shafts', module: localPassModule }] satisfies PassEntry[];
    const entry = all.find((p) => p.id === 'sun-shafts');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(SUN_SHAFTS_FLAG);
    expect(flag).toBe('sun-shafts');
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'sun-shafts')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'sun-shafts')).toBe(true);
    const pass = new SunShaftsPass();
    expect(pass.order).toBe(SUN_SHAFTS_PASS_ORDER);
    expect(pass.order).toBe(343);
    expect(SUN_SHAFTS_SAMPLE_COUNT).toBe(12);
  });

  it('peaks cleanly during golden dawn/dusk and fast-skips airless, night, high-noon, below-horizon, and behind-camera views', () => {
    expect(sunShaftsGoldenHourFactor(0)).toBe(0);
    expect(sunShaftsGoldenHourFactor(0.005)).toBe(0);
    expect(sunShaftsGoldenHourFactor(0.18)).toBe(1);
    expect(sunShaftsGoldenHourFactor(0.55)).toBe(0);
    expect(sunShaftsGoldenHourFactor(0.9)).toBe(0);
    expect(sunShaftsGoldenHourFactor(Number.NaN)).toBe(0);

    const ring = debugRing();
    const scratch = createSunShaftsScratch();
    const out = new Float32Array(SUN_SHAFTS_UNIFORM_FLOATS);
    const baseView = {
      ts0: 0,
      s: 0,
      u: 0,
      h: 12,
      yaw: 0,
      pitch: 0.14,
      fovRad: 1.1,
      timeS: 100,
    };

    // Golden dawn straight ahead (+x, sunZ = 0.16) -> active with warm amber-gold tint & WCAG cap.
    const golden = packSunShaftsInto(
      ring,
      baseView,
      100,
      1920,
      1080,
      5,
      false,
      { sunDirLocal: [0.987, 0, 0.16], sunVisible: 0.9 },
      scratch,
      out,
      false,
    );
    expect(golden.active).toBe(true);
    expect(golden.reason).toBe('ok');
    expect(golden.strength).toBeGreaterThan(0.5);
    expect(out[8]).toBeGreaterThan(out[9] ?? 0);
    expect(out[9]).toBeGreaterThan(out[10] ?? 0);
    expect(out[11]).toBeCloseTo(SUN_SHAFTS_MAX_RADIANCE, 5);
    expect(out[14]).toBe(5);

    // Sun behind camera (yaw = Math.PI) -> 0-draw fast-skip.
    const behind = packSunShaftsInto(
      ring,
      { ...baseView, yaw: Math.PI },
      100,
      1920,
      1080,
      5,
      false,
      { sunDirLocal: [0.987, 0, 0.16], sunVisible: 0.9 },
      scratch,
      out,
      false,
    );
    expect(behind.active).toBe(false);
    expect(behind.reason).toBe('behind-camera');

    // Deep night -> skip.
    const night = packSunShaftsInto(
      ring,
      baseView,
      100,
      1920,
      1080,
      5,
      false,
      { sunDirLocal: [0.987, 0, 0.16], sunVisible: 0.03 },
      scratch,
      out,
      false,
    );
    expect(night.active).toBe(false);
    expect(night.reason).toBe('night');

    // High noon (sunZ > 0.55) -> skip.
    const noon = packSunShaftsInto(
      ring,
      baseView,
      100,
      1920,
      1080,
      5,
      false,
      { sunDirLocal: [0.5, 0, 0.866], sunVisible: 1.0 },
      scratch,
      out,
      false,
    );
    expect(noon.active).toBe(false);
    expect(noon.reason).toBe('high-noon');

    // Airless ring -> skip.
    const airlessRing: RingSpec = {
      ...ring,
      atmosphere: { ...ring.atmosphere, density: 0 },
    };
    const airless = packSunShaftsInto(
      airlessRing,
      baseView,
      100,
      1920,
      1080,
      5,
      false,
      { sunDirLocal: [0.987, 0, 0.16], sunVisible: 1.0 },
      scratch,
      out,
      false,
    );
    expect(airless.active).toBe(false);
    expect(airless.reason).toBe('airless');
  });

  it('enforces WGSL zero-pow & 12-sample IGN invariants, coalesces sharedColorPass, and freezes jitter under reducedMotion', async () => {
    expect(SUN_SHAFTS_SHADER_WGSL).not.toMatch(/\bpow\s*\(/);
    expect(SUN_SHAFTS_SHADER_WGSL).toContain('const SS_SAMPLES: u32 = 12u;');
    expect(SUN_SHAFTS_SHADER_WGSL).toContain('fn ssIgn(');
    expect(SUN_SHAFTS_SHADER_WGSL).toContain('textureLoad(depthTex, px, 0)');

    const gpu = makeMockGpu();
    const pass = new SunShaftsPass();
    const ring = debugRing();
    await pass.init(gpu.device, ring);

    // Behind-camera view emits 0 GPU uploads and 0 draws.
    pass.setDebugOverride({ sunDirLocal: [0.987, 0, 0.16], sunVisible: 0.9 });
    pass.encode(gpu.makeCtx({ yaw: Math.PI }));
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('behind-camera');
    expect(gpu.writes.length).toBe(0);

    // Forward view coalesces cleanly into sharedColorPass (both color-only & read-only-depth).
    pass.encode(gpu.makeCtx({ yaw: 0, frameIndex: 19, useShared: true, sharedHasDepth: false }));
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(true);
    expect(gpu.draws).toEqual([3]);
    expect(gpu.writes[0]?.byteLength).toBe(SUN_SHAFTS_UNIFORM_BYTES);
    expect(gpu.writes[0]?.[14]).toBe(19);
    expect(gpu.getPassCounts()).toEqual({ passBegins: 0, passEnds: 0, sharedEnds: 0 });

    pass.encode(
      gpu.makeCtx({
        yaw: 0,
        frameIndex: 20,
        useShared: true,
        sharedHasDepth: true,
        sharedDepthReadOnly: true,
      }),
    );
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(true);

    // reducedMotion pins jitterPhase to 0 across advancing frameIndex and deduplicates steady-state uploads.
    pass.setReducedMotion(true);
    pass.encode(gpu.makeCtx({ yaw: 0, frameIndex: 47, useShared: true, sharedHasDepth: false }));
    expect(gpu.writes.at(-1)?.[14]).toBe(0);
    expect(gpu.writes.at(-1)?.[15]).toBe(1);
    expect(pass.lastUploadedBytes).toBe(SUN_SHAFTS_UNIFORM_BYTES);
    const writesAfterRm1 = gpu.writes.length;

    // Second reducedMotion frame with advancing frameIndex -> 0 bytes uploaded!
    pass.encode(gpu.makeCtx({ yaw: 0, frameIndex: 48, useShared: true, sharedHasDepth: false }));
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(gpu.writes.length).toBe(writesAfterRm1);

    // Standalone pass clears attachment view in finally and destroys cleanly.
    pass.encode(gpu.makeCtx({ yaw: 0, useShared: false }));
    expect(gpu.getPassCounts()).toEqual({ passBegins: 1, passEnds: 1, sharedEnds: 0 });
    expect(Array.from(gpu.passDescs[0]?.colorAttachments ?? [])[0]?.view).toBeUndefined();
    pass.destroy();
    expect(gpu.destroyed).toContain('sun-shafts-uniforms');

    // Stale async init cancelled without leaking paramsBuffer.
    const slowGpu = makeMockGpu({ deferAsync: true });
    const slowPass = new SunShaftsPass();
    const pending = slowPass.init(slowGpu.device, ring);
    slowPass.destroy();
    slowGpu.finishAsync();
    await pending;
    expect(slowGpu.device.createBuffer).not.toHaveBeenCalled();
  });

  it('conditionally enables shader-f16 with pure-f32 fallback, reuses scratch.result without allocation, and selects SS_SUN_IN_BOUNDS specialization', async () => {
    const wgslF32 = buildSunShaftsShaderWgsl(false);
    const wgslF16 = buildSunShaftsShaderWgsl(true);
    expect(wgslF32).toBe(SUN_SHAFTS_SHADER_WGSL);
    expect(wgslF32).not.toContain('enable f16;');
    expect(wgslF32).toContain('alias sf16 = f32;');
    expect(wgslF32).toContain('override SS_SUN_IN_BOUNDS: bool = false;');
    expect(wgslF16.startsWith('enable f16;\n')).toBe(true);
    expect(wgslF16).toContain('alias sf16 = f16;');
    expect(wgslF16).toContain('alias svec3 = vec3<f16>;');
    expect(wgslF16).not.toMatch(/\bpow\s*\(/);

    // Zero-alloc packSunShaftsInto returns scratch.result across active & skip paths.
    const ring = debugRing();
    const scratch = createSunShaftsScratch();
    const out = new Float32Array(SUN_SHAFTS_UNIFORM_FLOATS);
    const view = {
      ts0: 0,
      s: 0,
      u: 0,
      h: 12,
      yaw: 0,
      pitch: 0.14,
      fovRad: 1.1,
      timeS: 100,
    };
    const rIn = packSunShaftsInto(
      ring,
      view,
      100,
      1920,
      1080,
      1,
      false,
      { sunDirLocal: [0.987, 0, 0.16], sunVisible: 0.9 },
      scratch,
      out,
      false,
    );
    expect(rIn).toBe(scratch.result);
    expect(rIn.active).toBe(true);
    expect(rIn.sunInBounds).toBe(true);

    const rOff = packSunShaftsInto(
      ring,
      { ...view, yaw: -0.92 },
      100,
      1920,
      1080,
      2,
      false,
      { sunDirLocal: [0.987, 0, 0.16], sunVisible: 0.9 },
      scratch,
      out,
      false,
    );
    expect(rOff).toBe(scratch.result);
    expect(rOff.active).toBe(true);
    expect(rOff.sunInBounds).toBe(false);

    // Device without shader-f16 compiles pure-f32; device with shader-f16 compiles enable f16;.
    const gpuF32 = makeMockGpu({ hasF16: false });
    const passF32 = new SunShaftsPass();
    await passF32.init(gpuF32.device, ring);
    expect(gpuF32.shaderCodes[0]).not.toContain('enable f16;');
    expect(gpuF32.pipelineDescs.map((d) => d.fragment?.constants?.SS_SUN_IN_BOUNDS)).toEqual([
      0, 1, 0, 1,
    ]);
    passF32.destroy();

    const gpuF16 = makeMockGpu({ hasF16: true });
    const passF16 = new SunShaftsPass();
    await passF16.init(gpuF16.device, ring);
    expect(gpuF16.shaderCodes[0]?.startsWith('enable f16;\n')).toBe(true);

    passF16.setDebugOverride({ sunDirLocal: [0.987, 0, 0.16], sunVisible: 0.9 });
    // On-screen sun uses SS_SUN_IN_BOUNDS specialized pipeline (depthless & read-only-depth).
    passF16.encode(gpuF16.makeCtx({ yaw: 0, useShared: true, sharedHasDepth: false }));
    expect(passF16.lastSunInBounds).toBe(true);
    expect((gpuF16.boundPipelines.at(-1) as unknown as { label: string }).label).toBe(
      'sun-shafts-in-bounds',
    );
    passF16.encode(
      gpuF16.makeCtx({ yaw: 0, useShared: true, sharedHasDepth: true, sharedDepthReadOnly: true }),
    );
    expect(passF16.lastSunInBounds).toBe(true);
    expect((gpuF16.boundPipelines.at(-1) as unknown as { label: string }).label).toBe(
      'sun-shafts-in-bounds (ro-depth)',
    );

    // Off-screen sun falls back to general nValid ray-box pipeline.
    passF16.encode(gpuF16.makeCtx({ yaw: -0.92, useShared: true, sharedHasDepth: false }));
    expect(passF16.lastSunInBounds).toBe(false);
    expect((gpuF16.boundPipelines.at(-1) as unknown as { label: string }).label).toBe('sun-shafts');

    // Missing frameUniforms skips cleanly and standalone fallback applies HiFi-TAA dynres viewport.
    const missingUniformCtx = gpuF16.makeCtx({ yaw: 0, useShared: false });
    (missingUniformCtx as unknown as { frameUniforms: unknown }).frameUniforms = undefined;
    passF16.encode(missingUniformCtx);
    expect(passF16.lastDrawCalls).toBe(0);
    expect(passF16.lastSkipReason).toBe('uninitialized');

    let capturedRp: GPURenderPassEncoder | null = null;
    const standaloneCtx = gpuF16.makeCtx({ yaw: 0, useShared: false });
    const origBegin = standaloneCtx.encoder.beginRenderPass;
    standaloneCtx.encoder.beginRenderPass = vi.fn((desc: GPURenderPassDescriptor) => {
      capturedRp = origBegin(desc);
      return capturedRp;
    });
    (
      standaloneCtx as unknown as { targets: { internalWidth: number; internalHeight: number } }
    ).targets = { internalWidth: 960, internalHeight: 540 };
    passF16.encode(standaloneCtx);
    expect(passF16.lastDrawCalls).toBe(1);
    expect(
      (capturedRp as unknown as { setViewport: ReturnType<typeof vi.fn> })?.setViewport,
    ).toHaveBeenCalledWith(0, 0, 960, 540, 0, 1);
    expect(
      (capturedRp as unknown as { setScissorRect: ReturnType<typeof vi.fn> })?.setScissorRect,
    ).toHaveBeenCalledWith(0, 0, 960, 540);
    passF16.destroy();
  });

  it('hardens ts0=1e305 wrap, hue-preserving f32 HDR cap, shader-f16->f32 fallback, sharedColorPass without standalone views, and missing beginRenderPass before writeBuffer', async () => {
    const ring = debugRing();
    const wrappedHuge = wrapSunShaftsAbsS({ ts0: 1e305, s: 18.25 }, ring.circumferenceM);
    expect(Number.isFinite(wrappedHuge)).toBe(true);
    expect(wrappedHuge).toBeGreaterThanOrEqual(0);
    expect(wrappedHuge).toBeLessThan(ring.circumferenceM);
    expect(Object.is(wrapSunShaftsAbsS({ ts0: 0, s: -0 }, ring.circumferenceM), 0)).toBe(true);

    // Extreme ts0 = 1e305 packs finite uniforms without NaN/Inf.
    const scratch = createSunShaftsScratch();
    const out = new Float32Array(SUN_SHAFTS_UNIFORM_FLOATS);
    const packedHuge = packSunShaftsInto(
      ring,
      { ts0: 1e305, s: 18.25, u: 0, h: 12, yaw: 0, pitch: 0.14, fovRad: 1.1 },
      100,
      1920,
      1080,
      3,
      false,
      { sunDirLocal: [0.987, 0, 0.16], sunVisible: 0.9 },
      scratch,
      out,
      false,
    );
    expect(packedHuge.active).toBe(true);
    for (let i = 0; i < out.length; i++) {
      expect(Number.isFinite(out[i])).toBe(true);
    }

    // WGSL exports f16 variant & uses Metal-3 ordered finite hue-preserving clampSunShaftsHdr.
    expect(SUN_SHAFTS_SHADER_F16_WGSL).toBe(buildSunShaftsShaderWgsl(true));
    for (const src of [SUN_SHAFTS_SHADER_WGSL, SUN_SHAFTS_SHADER_F16_WGSL]) {
      expect(src).toContain('fn ssIsFinite(');
      expect(src).toContain('fn clampSunShaftsHdr(');
      expect(src).not.toContain('discard;');
    }

    // shader-f16 compile failure cleanly falls back to pure f32.
    const codes: string[] = [];
    const writeBuffer = vi.fn();
    let f16Failed = false;
    const fallbackDevice = {
      features: new Set(['shader-f16']),
      createShaderModule: (d: { code: string }) => {
        codes.push(d.code);
        return { isF16: d.code.includes('enable f16;') };
      },
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createRenderPipelineAsync: async (desc: { vertex?: { module?: { isF16?: boolean } } }) => {
        if (desc.vertex?.module?.isF16 && !f16Failed) {
          f16Failed = true;
          throw new Error('f16 pipeline compile failed');
        }
        return { label: 'ss-fallback' };
      },
      createBuffer: () => ({ destroy: vi.fn() }),
      createBindGroup: () => ({}),
      queue: { writeBuffer },
    } as unknown as GPUDevice;

    const pass = new SunShaftsPass({ reducedMotion: true });
    await pass.init(fallbackDevice, ring);
    expect(pass.usedF16).toBe(false);
    expect(pass.usingF16).toBe(false);
    expect(codes.length).toBe(2);
    expect(codes[0]?.startsWith('enable f16;\n')).toBe(true);
    expect(codes[1]?.startsWith('enable f16;\n')).toBe(false);

    // Missing beginRenderPass without sharedColorPass skips BEFORE writeBuffer.
    pass.setDebugOverride({ sunDirLocal: [0.987, 0, 0.16], sunVisible: 0.9 });
    pass.encode({
      width: 1920,
      height: 1080,
      timeS: 100,
      quality: 'high',
      frameUniforms: {} as GPUBuffer,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      encoder: {} as GPUCommandEncoder,
      view: { ts0: 0, s: 0, u: 0, h: 12, yaw: 0, pitch: 0.14, fovRad: 1.1, timeS: 100 },
    } as unknown as HifiFrameContext);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('uninitialized');
    expect(writeBuffer).not.toHaveBeenCalled();

    // Coalesces into sharedColorPass cleanly without standalone colorView/encoder, and deduplicates
    // steady-state reducedMotion frames to 0 bytes even as ctx.timeS advances.
    const sharedDraw = vi.fn();
    const sharedCtx = {
      width: 1920,
      height: 1080,
      timeS: 100,
      quality: 'high',
      frameUniforms: {} as GPUBuffer,
      depthView: {} as GPUTextureView,
      view: { ts0: 1e305, s: 18.25, u: 0, h: 12, yaw: 0, pitch: 0.14, fovRad: 1.1, timeS: 100 },
      sharedColorPass: {
        hasDepth: false,
        encoder: {
          setViewport: vi.fn(),
          setScissorRect: vi.fn(),
          setPipeline: vi.fn(),
          setBindGroup: vi.fn(),
          draw: sharedDraw,
        },
      },
    } as unknown as HifiFrameContext;

    pass.encode(sharedCtx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastUploadedBytes).toBe(SUN_SHAFTS_UNIFORM_BYTES);
    expect(writeBuffer).toHaveBeenCalledTimes(1);

    pass.encode({ ...sharedCtx, timeS: 145 } as unknown as HifiFrameContext);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(writeBuffer).toHaveBeenCalledTimes(1);
    expect(sharedDraw).toHaveBeenCalledTimes(2);
    pass.destroy();
  });

  it('skips writeBuffer and createBindGroup when no render pass encoder is available and falls back when sharedColorPass omits encoder', async () => {
    const gpu = makeMockGpu({ hasF16: true });
    const pass = new SunShaftsPass();
    await pass.init(gpu.device, debugRing());
    pass.setDebugOverride({ sunDirLocal: [0.987, 0, 0.16], sunVisible: 0.9 });

    const noPassCtx = gpu.makeCtx({ useShared: false });
    (noPassCtx as { encoder: unknown }).encoder = {};
    pass.encode(noPassCtx);
    expect(pass.lastDrawCalls).toBe(0);
    expect(gpu.writes.length).toBe(0);
    expect((gpu.device.createBindGroup as ReturnType<typeof vi.fn>).mock.calls.length).toBe(0);

    // sharedColorPass without .encoder must fall back to standalone beginRenderPass.
    const partialSharedCtx = gpu.makeCtx({ useShared: true, sharedHasDepth: false });
    (partialSharedCtx.sharedColorPass as unknown as { encoder?: unknown }).encoder = undefined;
    pass.encode(partialSharedCtx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(gpu.writes.length).toBe(1);
    expect(gpu.draws.length).toBe(1);
    expect(gpu.getPassCounts()).toEqual({ passBegins: 1, passEnds: 1, sharedEnds: 0 });
    pass.destroy();
  });
});
