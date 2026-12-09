import type { RingSpec } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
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
} from './model.ts';
import { flag, SUN_SHAFTS_SHADER_WGSL, SunShaftsPass } from './pass.ts';

function makeMockGpu(options: { deferAsync?: boolean } = {}) {
  const destroyed: string[] = [];
  const draws: number[] = [];
  const writes: Float32Array[] = [];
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
      setPipeline: vi.fn(),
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
    createShaderModule: vi.fn(() => ({}) as GPUShaderModule),
    createBindGroupLayout: vi.fn(() => ({}) as GPUBindGroupLayout),
    createPipelineLayout: vi.fn(() => ({}) as GPUPipelineLayout),
    createRenderPipeline: vi.fn(() => {
      const p = { id: pipelines.length } as unknown as GPURenderPipeline;
      pipelines.push(p);
      return p;
    }),
    createRenderPipelineAsync: vi.fn(() => {
      const p = { id: pipelines.length } as unknown as GPURenderPipeline;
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
    const all = discoverPasses();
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

    // reducedMotion pins jitterPhase to 0 across advancing frameIndex.
    pass.setReducedMotion(true);
    pass.encode(gpu.makeCtx({ yaw: 0, frameIndex: 47, useShared: true, sharedHasDepth: false }));
    expect(gpu.writes.at(-1)?.[14]).toBe(0);
    expect(gpu.writes.at(-1)?.[15]).toBe(1);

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
});
