import type { RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import {
  computeGalacticBandVisibility,
  evaluateGalacticOpenSpaceMask,
  galacticBandOrientationFromSeed,
  packGalacticBandUniforms,
  shouldSkipGalacticBand,
} from './model.ts';
import {
  buildGalacticBandShaderWgsl,
  createGalacticBandPass,
  flag,
  GALACTIC_BAND_PASS_ORDER,
  GALACTIC_BAND_SHADER_WGSL,
  GalacticBandPass,
} from './pass.ts';
import {
  GALACTIC_BAND_FLAG,
  GALACTIC_BAND_MAX_DAY_SUN_VIS,
  GALACTIC_BAND_MAX_HDR,
  GALACTIC_BAND_UNIFORM_BYTES,
  GALACTIC_BAND_UNIFORM_FLOATS,
  GALACTIC_BAND_VACUUM_DENSITY,
} from './types.ts';

const MOCK_GPU_SHADER_STAGE = { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
const MOCK_GPU_BUFFER_USAGE = { UNIFORM: 64, COPY_DST: 8 };

function nightOrbitalRing(): RingSpec {
  const base = debugRing();
  return {
    ...base,
    seed: 135792468n,
    atmosphere: { ...base.atmosphere, density: 1.0 },
    light: { kind: 'orbital', orbit: { dayLengthS: 86_400, phase: 0, tiltRad: 0 } },
  };
}

function airlessRing(): RingSpec {
  const base = nightOrbitalRing();
  return {
    ...base,
    atmosphere: { ...base.atmosphere, density: 0 },
  };
}

function oneillOptionARing(): RingSpec {
  const base = nightOrbitalRing();
  return {
    ...base,
    ends: 'caps',
    bands: 1,
  };
}

function oneillOptionBRing(): RingSpec {
  const base = nightOrbitalRing();
  return {
    ...base,
    ends: 'caps',
    bands: 3,
  };
}

function dot3(a: readonly [number, number, number], b: readonly [number, number, number]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross3(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
): [number, number, number] {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function makeMockGpu(options: { deferAsync?: boolean } = {}) {
  const destroyed: string[] = [];
  const draws: number[] = [];
  const writes: Float32Array[] = [];
  const passDescs: GPURenderPassDescriptor[] = [];
  let passBegins = 0;
  let passEnds = 0;
  let sharedEnds = 0;
  let resolveAsync: ((pipeline: GPURenderPipeline) => void) | null = null;

  const standaloneViewports: Array<[number, number, number, number]> = [];
  const makeEncoder = (isShared: boolean) =>
    ({
      setViewport: vi.fn((x: number, y: number, w: number, h: number) => {
        if (!isShared) standaloneViewports.push([x, y, w, h]);
      }),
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
    createRenderPipeline: vi.fn(() => ({}) as GPURenderPipeline),
    createRenderPipelineAsync: vi.fn(() => {
      if (options.deferAsync) {
        return new Promise<GPURenderPipeline>((res) => {
          resolveAsync = res;
        });
      }
      return Promise.resolve({} as GPURenderPipeline);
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

  const frameUniforms = { label: 'frame' } as unknown as GPUBuffer;

  const makeCtx = (
    ring: RingSpec,
    overrides: {
      timeS?: number;
      s?: number;
      useShared?: boolean;
      sharedHasDepth?: boolean;
      width?: number;
      height?: number;
    } = {},
  ): HifiFrameContext => {
    const sharedEnc = makeEncoder(true);
    const standaloneEnc = makeEncoder(false);
    const width = overrides.width ?? 1920;
    const height = overrides.height ?? 1080;
    const timeS = overrides.timeS ?? 0;
    return {
      ring,
      device,
      encoder: {
        beginRenderPass: vi.fn((desc: GPURenderPassDescriptor) => {
          passBegins++;
          passDescs.push(desc);
          return standaloneEnc;
        }),
      } as unknown as GPUCommandEncoder,
      colorView: { label: 'color' } as unknown as GPUTextureView,
      depthView: { label: 'depth' } as unknown as GPUTextureView,
      frameUniforms,
      width,
      height,
      timeS,
      dtS: 1 / 60,
      quality: 'high',
      view: {
        ts0: 0,
        s: overrides.s ?? 0,
        u: 0,
        h: 40,
        yaw: 0,
        pitch: 0.45,
        fovRad: 1.1,
        timeS,
      },
      sharedColorPass: overrides.useShared
        ? {
            encoder: sharedEnc,
            hasDepth: overrides.sharedHasDepth ?? true,
          }
        : undefined,
    } as unknown as HifiFrameContext;
  };

  return {
    device,
    makeCtx,
    destroyed,
    draws,
    writes,
    passDescs,
    standaloneViewports,
    getPassBegins: () => passBegins,
    getPassEnds: () => passEnds,
    getSharedEnds: () => sharedEnds,
    resolveAsync: () => resolveAsync?.({} as GPURenderPipeline),
  };
}

describe('GalacticBandPass (?flags=galactic-band)', () => {
  beforeEach(() => {
    vi.stubGlobal('GPUShaderStage', MOCK_GPU_SHADER_STAGE);
    vi.stubGlobal('GPUBufferUsage', MOCK_GPU_BUFFER_USAGE);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('auto-discovers behind ?flags=galactic-band at order 263 (after sky 260, before sceneCopy 270)', () => {
    const all = discoverPasses();
    const off = enabledPasses(all, new Set());
    const on = enabledPasses(all, new Set([GALACTIC_BAND_FLAG]));
    expect(off.some((p) => p.id === 'galactic-band')).toBe(false);
    const found = on.find((p) => p.id === 'galactic-band');
    expect(found).toBeDefined();
    const inst = found?.module.default();
    expect(inst?.name).toBe('galactic-band');
    expect(inst?.order).toBe(GALACTIC_BAND_PASS_ORDER);
    expect(GALACTIC_BAND_PASS_ORDER).toBe(263);
    expect(flag).toBe(GALACTIC_BAND_FLAG);
  });

  it('produces deterministic right-handed orthonormal oblique bases per ring seed', () => {
    const a1 = galacticBandOrientationFromSeed(12345n);
    const a2 = galacticBandOrientationFromSeed(12345n);
    const b = galacticBandOrientationFromSeed(987654321n);
    expect(a1).toEqual(a2);
    expect(b.galN).not.toEqual(a1.galN);

    for (const o of [a1, b, galacticBandOrientationFromSeed(0n)]) {
      expect(dot3(o.galX, o.galX)).toBeCloseTo(1, 6);
      expect(dot3(o.galY, o.galY)).toBeCloseTo(1, 6);
      expect(dot3(o.galN, o.galN)).toBeCloseTo(1, 6);
      expect(Math.abs(dot3(o.galX, o.galY))).toBeLessThan(1e-6);
      expect(Math.abs(dot3(o.galX, o.galN))).toBeLessThan(1e-6);
      expect(Math.abs(dot3(o.galY, o.galN))).toBeLessThan(1e-6);
      // Right-handed: galN x galX == galY
      const nx = cross3(o.galN, o.galX);
      expect(nx[0]).toBeCloseTo(o.galY[0], 6);
      expect(nx[1]).toBeCloseTo(o.galY[1], 6);
      expect(nx[2]).toBeCloseTo(o.galY[2], 6);
      // Oblique inclination in [28°, 72°] => cos(inc) = galN.z in [cos(72°), cos(28°)]
      expect(o.galN[2]).toBeGreaterThanOrEqual(Math.cos((72 * Math.PI) / 180) - 1e-6);
      expect(o.galN[2]).toBeLessThanOrEqual(Math.cos((28 * Math.PI) / 180) + 1e-6);
      expect(o.hueMix).toBeGreaterThanOrEqual(0);
      expect(o.hueMix).toBeLessThan(1);
    }
  });

  it('enforces strict 0-draw fast-skip gates on bright daylight & Option A, while staying active on airless, night, and Option B', () => {
    const open = nightOrbitalRing();
    const airless = airlessRing();
    const optA = oneillOptionARing();
    const optB = oneillOptionBRing();

    // Bright atmospheric daylight skips
    expect(shouldSkipGalacticBand(open, 0.9)).toBe(true);
    expect(shouldSkipGalacticBand(open, GALACTIC_BAND_MAX_DAY_SUN_VIS + 0.01)).toBe(true);
    expect(computeGalacticBandVisibility(open, 0.9, 1)).toBe(0);

    // Night & twilight active on open ring
    expect(shouldSkipGalacticBand(open, 0)).toBe(false);
    expect(shouldSkipGalacticBand(open, 0.12)).toBe(false);
    expect(computeGalacticBandVisibility(open, 0, 0.02)).toBeGreaterThan(0.95);
    expect(computeGalacticBandVisibility(open, 0.12, 0.25)).toBeGreaterThan(0.2);

    // Airless ring stays active even at full noon!
    expect(airless.atmosphere.density).toBeLessThanOrEqual(GALACTIC_BAND_VACUUM_DENSITY);
    expect(shouldSkipGalacticBand(airless, 1.0)).toBe(false);
    expect(computeGalacticBandVisibility(airless, 1.0, 1.0)).toBe(1);

    // Option A continuous-land cylinder always skips; Option B windows draw at night
    expect(shouldSkipGalacticBand(optA, 0)).toBe(true);
    expect(shouldSkipGalacticBand(optB, 0)).toBe(false);
    expect(shouldSkipGalacticBand(optB, 0.8)).toBe(true);

    // Debug override forces draw or skip cleanly
    expect(shouldSkipGalacticBand(open, 1.0, { visibility: 0.8 })).toBe(false);
    expect(shouldSkipGalacticBand(open, 0.0, { visibility: 0 })).toBe(true);
  });

  it('sanitizes non-finite inputs, freezes reducedMotion time, and stays well within CPU budget', async () => {
    const out = new Float32Array(GALACTIC_BAND_UNIFORM_FLOATS);
    expect(out.byteLength).toBe(GALACTIC_BAND_UNIFORM_BYTES);
    const orientation = galacticBandOrientationFromSeed(42n);
    packGalacticBandUniforms(out, {
      orientation,
      visibility: Number.NaN,
      inertialAngleRad: Number.POSITIVE_INFINITY,
      animTimeS: 123.45,
      reducedMotion: true,
      rc: Number.NaN,
      u0Norm: Number.NaN,
      halfWOverR: -1,
      rOverHalfW: Number.NaN,
      cCyl: Number.NaN,
      isCapped: false,
      bandPairs: -2,
      camSNorm: Number.NaN,
      widthPx: 0,
      heightPx: Number.NaN,
      fovRad: 100,
      atmosDensity: Number.NaN,
    });
    for (let i = 0; i < out.length; i++) {
      expect(Number.isFinite(out[i])).toBe(true);
    }
    expect(out[7]).toBeCloseTo(GALACTIC_BAND_MAX_HDR, 6);
    expect(out[14]).toBe(0);
    expect(out[15]).toBe(1);

    // Rule 9 CPU budget check: real budget < 0.05 ms/frame, test cap = 10x (0.5 ms/frame).
    const n = 200;
    const stats = await measureBudget(() => {
      for (let i = 0; i < n; i++) {
        packGalacticBandUniforms(out, {
          orientation,
          visibility: 0.92,
          inertialAngleRad: 1.25,
          animTimeS: 42.5,
          reducedMotion: false,
          rc: 0.9999,
          u0Norm: 0.05,
          halfWOverR: 0.01,
          rOverHalfW: 100,
          cCyl: 0.0002,
          isCapped: false,
          bandPairs: 0,
          camSNorm: 0.25,
          widthPx: 1920,
          heightPx: 1080,
          fovRad: 1.1,
          atmosDensity: 1.0,
        });
      }
    });
    const perFrameMs = stats.normalisedMs / n;
    console.info(
      `[galactic-band] packGalacticBandUniforms normalised=${(perFrameMs * 1e6).toFixed(1)} ns/frame (raw=${((stats.ms / n) * 1e6).toFixed(1)} ns/frame)`,
    );
    expect(perFrameMs).toBeLessThan(0.5);
  });

  it('enforces WGSL safety invariants (no pow, no fragment derivatives, reversed-Z sky plane, f16 fallback, Option B end-cap occlusion)', () => {
    const f16Wgsl = buildGalacticBandShaderWgsl(true);
    expect(f16Wgsl).toContain('enable f16;');
    expect(GALACTIC_BAND_SHADER_WGSL).not.toContain('enable f16;');
    for (const wgsl of [GALACTIC_BAND_SHADER_WGSL, f16Wgsl]) {
      expect(wgsl).not.toContain('pow(');
      expect(wgsl).not.toContain('dpdx(');
      expect(wgsl).not.toContain('dpdy(');
      expect(wgsl).not.toContain('fwidth(');
      expect(wgsl).toContain('vec4<f32>(ndc, 0.0, 1.0)');
      expect(wgsl).toContain('fn gbOpenSpaceMask(');
      expect(wgsl).toContain('fn gbCubeStarLayer(');
      expect(wgsl).toContain('override GB_IS_CAPPED: bool');
      expect(wgsl).toContain('override GB_HAS_AIR: bool');
      // Regression #2681: axial rays (a <= 1e-12) inside capped O'Neill cylinders must occlude before returning 1.0.
      expect(wgsl).toContain('if (isCapped && abs(u0Norm) <= 1.0 && cCyl >= 0.0)');
      // Factored value-noise hash & tight dust/nebula weight cutoffs.
      expect(wgsl).toContain('let saltK = salt * 2246822519u;');
      expect(wgsl).toContain('let bandVis = visibility * spaceMask * horizonVis;');
      expect(wgsl).toContain('if (gn2 < 0.24 && nebWeight > 0.0035)');
    }

    const cappedInterior = {
      rc: 0.99,
      u0Norm: 0.1,
      halfWOverR: 4.0,
      rOverHalfW: 0.25,
      cCyl: 1 - 0.99 * 0.99,
      isCapped: true,
      bandPairs: 3,
      camSNorm: 0.0,
    };
    // Exact axial rays (+y / -y, a = 0) and near-axial rays (a <= 1e-12) must hit the solid end-cap (0.0).
    expect(evaluateGalacticOpenSpaceMask([0, 1, 0], cappedInterior)).toBe(0);
    expect(evaluateGalacticOpenSpaceMask([0, -1, 0], cappedInterior)).toBe(0);
    expect(evaluateGalacticOpenSpaceMask([1e-7, 1, 0], cappedInterior)).toBe(0);
    expect(evaluateGalacticOpenSpaceMask([0, 1, 1e-7], cappedInterior)).toBe(0);
    // Boundary camera right on u0Norm = +/-1 looking into cap must also return 0.0.
    expect(evaluateGalacticOpenSpaceMask([0.001, 1, 0], { ...cappedInterior, u0Norm: 1.0 })).toBe(
      0,
    );
    // Open Ringworld (isCapped = false) and exterior deep-space camera (cCyl < 0) stay open (1.0).
    expect(evaluateGalacticOpenSpaceMask([0, 1, 0], { ...cappedInterior, isCapped: false })).toBe(
      1,
    );
    expect(evaluateGalacticOpenSpaceMask([0, 1, 0], { ...cappedInterior, cCyl: -0.25 })).toBe(1);
    // Off-axis upward ray through a window strip (camSNorm = 0.08, opposite side sNorm = 0.58 => phase = 0.74) opens to deep space.
    expect(
      evaluateGalacticOpenSpaceMask([0, 0, 1], { ...cappedInterior, camSNorm: 0.08 }),
    ).toBeGreaterThan(0.95);
    // Same geometry looking straight into a land strip (camSNorm = 0.25, opposite sNorm = 0.75 => phase = 0.25) is opaque.
    expect(evaluateGalacticOpenSpaceMask([0, 0, 1], { ...cappedInterior, camSNorm: 0.25 })).toBe(0);
  });

  it('coalesces into sharedColorPass, falls back to depthReadOnly standalone pass, and cancels stale async init', async () => {
    const gpu = makeMockGpu();
    const ring = nightOrbitalRing();
    const pass = createGalacticBandPass();
    await pass.init(gpu.device, ring);

    // Bright noon (s = 0, timeS = 0 on tilt=0 ring => sun overhead, sunVisible = 1) => 0 draws
    pass.encode(gpu.makeCtx(ring, { s: 0, timeS: 0, useShared: true }));
    expect(pass.lastDrawn).toBe(false);
    expect(gpu.draws.length).toBe(0);

    // Midnight (s = circumferenceM / 2 => sun below ring, sunVisible = 0) => coalesces into sharedColorPass
    const halfCirc = ring.circumferenceM * 0.5;
    pass.encode(
      gpu.makeCtx(ring, { s: halfCirc, timeS: 0, useShared: true, sharedHasDepth: true }),
    );
    expect(pass.lastDrawn).toBe(true);
    expect(pass.lastCoalesced).toBe(true);
    expect(gpu.draws).toEqual([3]);
    expect(gpu.getPassBegins()).toBe(0);
    expect(gpu.getSharedEnds()).toBe(0);

    // Standalone fallback uses depthReadOnly: true, applies viewport, and closes cleanly
    pass.encode(gpu.makeCtx(ring, { s: halfCirc, timeS: 0, useShared: false }));
    expect(pass.lastDrawn).toBe(true);
    expect(pass.lastCoalesced).toBe(false);
    expect(gpu.getPassBegins()).toBe(1);
    expect(gpu.getPassEnds()).toBe(1);
    expect(gpu.passDescs[0]?.depthStencilAttachment?.depthReadOnly).toBe(true);
    expect(gpu.standaloneViewports).toEqual([[0, 0, 1920, 1080]]);

    // Destroy cleans up buffer
    pass.destroy();
    expect(gpu.destroyed).toContain('galactic-band-uniforms');

    // Stale async init cancelled by destroy() never commits GPU state
    const deferredGpu = makeMockGpu({ deferAsync: true });
    const pass2 = new GalacticBandPass();
    const initPromise = pass2.init(deferredGpu.device, ring);
    pass2.destroy();
    deferredGpu.resolveAsync();
    await initPromise;
    pass2.encode(deferredGpu.makeCtx(ring, { s: halfCirc, timeS: 0, useShared: true }));
    expect(pass2.lastDrawn).toBe(false);
    expect(deferredGpu.draws.length).toBe(0);
  });

  it('guards nullish ctx/frameUniforms/encoder/views before writeBuffer and clears views when rp.end() throws', async () => {
    const gpu = makeMockGpu();
    const ring = nightOrbitalRing();
    const halfCirc = ring.circumferenceM * 0.5;
    const pass = createGalacticBandPass();
    await pass.init(gpu.device, ring);

    const writesBefore = gpu.writes.length;
    const valid = gpu.makeCtx(ring, { s: halfCirc, timeS: 0, useShared: false });
    pass.encode(null as never);
    pass.encode({ ...valid, view: undefined } as unknown as HifiFrameContext);
    pass.encode({ ...valid, frameUniforms: undefined } as unknown as HifiFrameContext);
    pass.encode({ ...valid, encoder: undefined } as unknown as HifiFrameContext);
    pass.encode({ ...valid, colorView: undefined } as unknown as HifiFrameContext);
    pass.encode({ ...valid, depthView: undefined } as unknown as HifiFrameContext);
    pass.encode({ ...valid, encoder: {} as GPUCommandEncoder } as unknown as HifiFrameContext);
    pass.encode({
      ...valid,
      sharedColorPass: { hasDepth: true, encoder: undefined },
      colorView: undefined,
    } as unknown as HifiFrameContext);
    expect(gpu.writes.length).toBe(writesBefore);
    expect(pass.lastDrawn).toBe(false);

    // Even when rp.end() throws in standalone mode, nested try/finally clears attachment views.
    const throwCtx = gpu.makeCtx(ring, { s: halfCirc, timeS: 0, useShared: false });
    (
      throwCtx.encoder as unknown as {
        beginRenderPass: (desc: GPURenderPassDescriptor) => unknown;
      }
    ).beginRenderPass = (desc: GPURenderPassDescriptor) => {
      gpu.passDescs.push(desc);
      return {
        setViewport: vi.fn(),
        setScissorRect: vi.fn(),
        setPipeline: vi.fn(),
        setBindGroup: vi.fn(),
        draw: vi.fn(),
        end: () => {
          throw new Error('mock rp.end failure');
        },
      };
    };
    expect(() => pass.encode(throwCtx)).toThrow('mock rp.end failure');
    const lastDesc = gpu.passDescs.at(-1);
    expect(Array.from(lastDesc?.colorAttachments ?? [])[0]?.view).toBeUndefined();
    expect(lastDesc?.depthStencilAttachment?.view).toBeUndefined();
    pass.destroy();
  });
});
