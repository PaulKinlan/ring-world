// Node unit & contract tests for `?flags=galactic-rift`
// (Nocturnal Galactic Plane Star-Cloud Band & Dark Interstellar Dust Rift).
import { type FrameContext, PASS_ORDER, type RingSpec, type ViewState } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import {
  createGalacticRiftScratch,
  galacticRiftOneillBandPairCount,
  galacticRiftWindowMask,
  packGalacticRiftInto,
  wrapGalacticRiftAbsS,
} from './model.ts';
import * as localPassModule from './pass.ts';
import {
  createGalacticRiftPass,
  flag,
  GALACTIC_RIFT_PASS_ORDER,
  GALACTIC_RIFT_SHADER_F16_WGSL,
  GALACTIC_RIFT_SHADER_WGSL,
} from './pass.ts';
import {
  GALACTIC_RIFT_FLAG,
  GALACTIC_RIFT_MAX_HDR,
  GALACTIC_RIFT_UNIFORM_FLOATS,
} from './types.ts';

function openRingSpec(atmosDensity = 1.0, overrides: Partial<RingSpec> = {}): RingSpec {
  const base = debugRing();
  return {
    ...base,
    seed: 20261209n,
    atmosphere: { ...base.atmosphere, density: atmosDensity },
    ...overrides,
  };
}

function islandThreeRing(bands: 1 | 3 | 6, overrides: Partial<RingSpec> = {}): RingSpec {
  const base = debugRing();
  return {
    ...base,
    seed: 20261209n,
    radiusM: 3_200,
    circumferenceM: 20_480,
    widthM: 32_000,
    rimWallHeightM: 0,
    ends: 'caps',
    bands,
    atmosphere: { ...base.atmosphere, density: 1.0 },
    light: { kind: 'orbital', orbit: { dayLengthS: 86_400, phase: 0, tiltRad: 0 } },
    ...overrides,
  };
}

function baseView(overrides: Partial<ViewState> = {}): ViewState {
  return {
    ts0: 0,
    s: 20_480 / 12,
    u: 0,
    h: 50,
    yaw: 0,
    pitch: Math.PI / 6,
    fovRad: Math.PI / 3,
    timeS: 0,
    ...overrides,
  } as ViewState;
}

function makeFakeDevice(opts: { hasF16?: boolean; deferPipeline?: boolean } = {}) {
  let resolvePipeline: ((p: GPURenderPipeline) => void) | null = null;
  const writeBuffer = vi.fn();
  const destroyBuffer = vi.fn();
  const createBindGroup = vi.fn(() => ({ label: 'bg' }) as unknown as GPUBindGroup);
  const device = {
    features: new Set(opts.hasF16 ? ['shader-f16'] : []),
    createBindGroupLayout: vi.fn(() => ({}) as unknown as GPUBindGroupLayout),
    createShaderModule: vi.fn(() => ({}) as unknown as GPUShaderModule),
    createPipelineLayout: vi.fn(() => ({}) as unknown as GPUPipelineLayout),
    createRenderPipelineAsync: vi.fn(
      (desc: GPURenderPipelineDescriptor) =>
        new Promise<GPURenderPipeline>((resolve) => {
          const pipe = { label: desc.label ?? 'pipe' } as unknown as GPURenderPipeline;
          if (opts.deferPipeline) {
            resolvePipeline = resolve;
          } else {
            resolve(pipe);
          }
        }),
    ),
    createBuffer: vi.fn(() => ({ destroy: destroyBuffer }) as unknown as GPUBuffer),
    createBindGroup,
    queue: { writeBuffer },
  } as unknown as GPUDevice;
  return {
    device,
    writeBuffer,
    destroyBuffer,
    createBindGroup,
    finishPipeline: () => resolvePipeline?.({ label: 'deferred' } as unknown as GPURenderPipeline),
  };
}

describe('GalacticRiftPass (Node unit & contract tests)', () => {
  it('auto-discovers behind ?flags=galactic-rift at unused order 382 (PASS_ORDER.clouds + 72)', () => {
    expect(flag).toBe(GALACTIC_RIFT_FLAG);
    expect(GALACTIC_RIFT_PASS_ORDER).toBe(PASS_ORDER.clouds + 72);
    expect(GALACTIC_RIFT_PASS_ORDER).toBe(382);

    const all = [{ id: 'galactic-rift', module: localPassModule }] satisfies PassEntry[];
    expect(enabledPasses(all, new Set()).some((p) => p.id === GALACTIC_RIFT_FLAG)).toBe(false);
    const active = enabledPasses(all, new Set([GALACTIC_RIFT_FLAG]));
    const entry = active.find((p) => p.id === GALACTIC_RIFT_FLAG);
    expect(entry).toBeDefined();
    const pass = entry?.module.default();
    expect(pass?.name).toBe('galactic-rift');
    expect(pass?.order).toBe(382);
  });

  it('activates on open rings (airless > dense clarity), shadow-square eclipses, and Option B cylinders (even 6 & odd 3 bands); skips Option A, daylight, wrecked, zero-viewport, and disabled', () => {
    const out = new Float32Array(GALACTIC_RIFT_UNIFORM_FLOATS);
    const scratch = createGalacticRiftScratch();
    const view = baseView();

    // Open ring deep night — airless clarity strictly exceeds dense atmosphere clarity
    const airless = {
      ...packGalacticRiftInto(
        openRingSpec(0.0),
        view,
        0,
        1280,
        720,
        false,
        { daylight: 0, sunElevRad: -0.4, sunVisible: 0 },
        scratch,
        out,
        false,
      ),
    };
    expect(airless.active).toBe(true);
    expect(airless.mode).toBe('open-ring');
    expect(airless.atmoClarity).toBeCloseTo(1.0, 5);
    expect(out[31]).toBeCloseTo(GALACTIC_RIFT_MAX_HDR, 6);

    const dense = {
      ...packGalacticRiftInto(
        openRingSpec(1.0),
        view,
        0,
        1280,
        720,
        false,
        { daylight: 0, sunElevRad: -0.4, sunVisible: 0 },
        scratch,
        out,
        false,
      ),
    };
    expect(dense.active).toBe(true);
    expect(dense.atmoClarity).toBeLessThan(airless.atmoClarity);
    expect(dense.strength).toBeLessThan(airless.strength);

    // Shadow-square eclipse during geometric daytime (`sunElevRad = +0.5, sunVisible = 0, daylight = 0.04`) -> ACTIVE!
    const eclipse = packGalacticRiftInto(
      openRingSpec(1.0),
      view,
      0,
      1280,
      720,
      false,
      { daylight: 0.04, sunElevRad: 0.5, sunVisible: 0 },
      scratch,
      out,
      false,
    );
    expect(eclipse.active).toBe(true);
    expect(eclipse.mode).toBe('open-ring');

    // Option B banded cylinders (even bands = 6 & odd bands = 3 -> both normalized to 3 pairs)
    const optB6 = packGalacticRiftInto(
      islandThreeRing(6),
      view,
      0,
      1280,
      720,
      false,
      { daylight: 0, sunElevRad: -0.4, sunVisible: 0 },
      scratch,
      out,
      false,
    );
    expect(optB6.active).toBe(true);
    expect(optB6.mode).toBe('oneill-option-b');
    expect(optB6.bandPairs).toBe(3);

    const optB3 = packGalacticRiftInto(
      islandThreeRing(3),
      view,
      0,
      1280,
      720,
      false,
      { daylight: 0, sunElevRad: -0.4, sunVisible: 0 },
      scratch,
      out,
      false,
    );
    expect(optB3.active).toBe(true);
    expect(optB3.bandPairs).toBe(3);

    // Defaulted `oneill-banded-v1` (bands omitted) defaults to 3 pairs, caps at 12, Option A -> 0
    expect(
      galacticRiftOneillBandPairCount({
        ...islandThreeRing(6),
        bands: undefined,
        generator: 'oneill-banded-v1',
      }),
    ).toBe(3);
    expect(galacticRiftOneillBandPairCount({ ...islandThreeRing(6), bands: 30 })).toBe(12);
    expect(galacticRiftOneillBandPairCount(islandThreeRing(1))).toBe(0);

    // Overflow-safe wrapGalacticRiftAbsS stays finite at extreme ts0 and normalizes -0 -> 0
    const circ = openRingSpec(1.0).circumferenceM;
    const extremeS = wrapGalacticRiftAbsS({ ts0: 1e305, s: 88.25 }, circ);
    expect(Number.isFinite(extremeS)).toBe(true);
    expect(extremeS).toBeGreaterThanOrEqual(0);
    expect(extremeS).toBeLessThan(circ);
    expect(Object.is(wrapGalacticRiftAbsS({ ts0: 0, s: -0 }, circ), 0)).toBe(true);

    // Option A solid cylinder -> strict 0-draw skip
    expect(
      packGalacticRiftInto(
        islandThreeRing(1),
        view,
        0,
        1280,
        720,
        false,
        { daylight: 0, sunElevRad: -0.4, sunVisible: 0 },
        scratch,
        out,
        false,
      ).reason,
    ).toBe('option-a');

    // Bright daylight -> strict 0-draw skip
    expect(
      packGalacticRiftInto(
        openRingSpec(1.0),
        view,
        0,
        1280,
        720,
        false,
        { daylight: 0.85, sunElevRad: 0.5, sunVisible: 1 },
        scratch,
        out,
        false,
      ).reason,
    ).toBe('daylight');

    // Wrecked, zero viewport, disabled
    const wrecked = { ...openRingSpec(1.0), condition: '  WReCkEd  ' } as unknown as RingSpec;
    expect(
      packGalacticRiftInto(
        wrecked,
        view,
        0,
        1280,
        720,
        false,
        { daylight: 0, sunElevRad: -0.4, sunVisible: 0 },
        scratch,
        out,
        false,
      ).reason,
    ).toBe('wrecked');
    expect(
      packGalacticRiftInto(
        openRingSpec(1.0),
        view,
        0,
        0,
        720,
        false,
        { daylight: 0, sunElevRad: -0.4, sunVisible: 0 },
        scratch,
        out,
        false,
      ).reason,
    ).toBe('zero-viewport');
    expect(
      packGalacticRiftInto(
        openRingSpec(1.0),
        view,
        0,
        1280,
        720,
        false,
        { daylight: 0, sunElevRad: -0.4, sunVisible: 0, strength: 0 },
        scratch,
        out,
        false,
      ).reason,
    ).toBe('disabled');
  });

  it('masks Option B land strips to exact 0, emits orthonormal galactic basis, and freezes uniforms byte-for-byte under reducedMotion', () => {
    // 3+3 Option B strips: Land = [0..1/6), [2/6..3/6), [4/6..5/6); Window = [1/6..2/6), [3/6..4/6), [5/6..1)
    expect(galacticRiftWindowMask(1 / 12, 3)).toBe(0);
    expect(galacticRiftWindowMask(5 / 12, 3)).toBe(0);
    expect(galacticRiftWindowMask(9 / 12, 3)).toBe(0);
    expect(galacticRiftWindowMask(3 / 12, 3)).toBeGreaterThan(0.99);
    expect(galacticRiftWindowMask(7 / 12, 3)).toBeGreaterThan(0.99);
    expect(galacticRiftWindowMask(11 / 12, 3)).toBeGreaterThan(0.99);

    const ring = openRingSpec(0.5);
    const view = baseView();
    const scratch = createGalacticRiftScratch();
    const out1 = new Float32Array(GALACTIC_RIFT_UNIFORM_FLOATS);
    const out2 = new Float32Array(GALACTIC_RIFT_UNIFORM_FLOATS);
    packGalacticRiftInto(
      ring,
      view,
      0,
      1280,
      720,
      true,
      { daylight: 0, sunElevRad: -0.4, sunVisible: 0, timeS: 15 },
      scratch,
      out1,
      false,
    );
    packGalacticRiftInto(
      ring,
      view,
      0,
      1280,
      720,
      true,
      { daylight: 0, sunElevRad: -0.4, sunVisible: 0, timeS: 915 },
      scratch,
      out2,
      false,
    );
    expect(Array.from(out1)).toEqual(Array.from(out2));
    expect(out1[32]).toBe(0);

    // Check galactic basis orthonormality
    const at = (i: number) => out1[i] ?? 0;
    const lenF = Math.hypot(at(12), at(13), at(14));
    const lenR = Math.hypot(at(16), at(17), at(18));
    const lenP = Math.hypot(at(20), at(21), at(22));
    expect(lenF).toBeCloseTo(1, 5);
    expect(lenR).toBeCloseTo(1, 5);
    expect(lenP).toBeCloseTo(1, 5);
    expect(Math.abs(at(12) * at(16) + at(13) * at(17) + at(14) * at(18))).toBeLessThan(1e-5);
    expect(Math.abs(at(12) * at(20) + at(13) * at(21) + at(14) * at(22))).toBeLessThan(1e-5);
    expect(Math.abs(at(16) * at(20) + at(17) * at(21) + at(18) * at(22))).toBeLessThan(1e-5);
  });

  it('satisfies WGSL static safety invariants (f16 + f32, zero pow/derivatives, lo < hi smoothstep, latitude & habitat early-outs before depth load)', () => {
    for (const src of [GALACTIC_RIFT_SHADER_WGSL, GALACTIC_RIFT_SHADER_F16_WGSL]) {
      expect(src).not.toMatch(/\bdiscard\b/i);
      const codeOnly = src.replace(/\/\/[^\n]*/g, '');
      expect(codeOnly).toContain('fn clampGalacticRiftHdr(');
      expect(codeOnly).toContain('safeCap / max(peak, 1e-6)');
      expect(codeOnly).toContain('vec4<f32>(2.0, 2.0, 0.0, 1.0)');
      expect(codeOnly).not.toContain('vec4<f32>(2.0, 2.0, 2.0, 1.0)');
      expect(codeOnly).not.toMatch(/\b([a-zA-Z_]\w*)\s*==\s*\1\b/);
      expect(codeOnly).not.toMatch(/\bnormalize\s*\(/);
      expect(codeOnly).not.toMatch(/\bpow\s*\(/);
      expect(codeOnly).not.toMatch(/\b(dpdx|dpdy|fwidth)\b/);
      const latIdx = codeOnly.indexOf('if (absLat > 0.34)');
      const optBIdx = codeOnly.indexOf('grOptionBWindowFactor');
      const depthIdx = codeOnly.indexOf('textureLoad(depthTex');
      expect(latIdx).toBeGreaterThan(0);
      expect(optBIdx).toBeGreaterThan(0);
      expect(depthIdx).toBeGreaterThan(latIdx);

      const smoothstepMatches = codeOnly.matchAll(/smoothstep\(\s*([-0-9.]+)\s*,\s*([-0-9.]+)/g);
      let count = 0;
      for (const m of smoothstepMatches) {
        count++;
        const lo = Number(m[1]);
        const hi = Number(m[2]);
        expect(lo).toBeLessThan(hi);
      }
      expect(count).toBeGreaterThanOrEqual(4);
    }
    expect(GALACTIC_RIFT_SHADER_F16_WGSL).toContain('enable f16;');
    expect(GALACTIC_RIFT_SHADER_F16_WGSL).toContain('override GR_HW_DEPTH: bool = false;');
    expect(GALACTIC_RIFT_SHADER_WGSL).not.toContain('enable f16;');
    expect(GALACTIC_RIFT_SHADER_WGSL).toContain('override GR_HW_DEPTH: bool = false;');
  });

  it('coalesces into sharedColorPass with dynres viewport, skips writeBuffer when inactive, and handles stale init / destroy', async () => {
    const { device, writeBuffer, destroyBuffer } = makeFakeDevice({ hasF16: true });
    const pass = createGalacticRiftPass();
    await pass.init(device);
    expect(pass.usingF16).toBe(true);

    pass.setRing(islandThreeRing(6));
    pass.setDebugOverride({ daylight: 0, sunElevRad: -0.4, sunVisible: 0 });

    const setViewport = vi.fn();
    const setScissorRect = vi.fn();
    const setPipeline = vi.fn();
    const setBindGroup = vi.fn();
    const draw = vi.fn();
    const sharedEnc = {
      setViewport,
      setScissorRect,
      setPipeline,
      setBindGroup,
      draw,
    } as unknown as GPURenderPassEncoder;

    const baseCtx = {
      width: 1920,
      height: 1080,
      timeS: 0,
      view: baseView(),
      frameUniforms: {} as GPUBuffer,
      depthView: {} as GPUTextureView,
      colorView: {} as GPUTextureView,
      encoder: { beginRenderPass: vi.fn() } as unknown as GPUCommandEncoder,
      targets: { internalWidth: 960, internalHeight: 540 },
      sharedColorPass: { encoder: sharedEnc, hasDepth: true, hasReadOnlyDepth: true },
    } as unknown as HifiFrameContext;

    pass.encode(baseCtx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastUploadedBytes).toBeGreaterThan(0);
    expect(pass.lastMode).toBe('oneill-option-b');
    expect(setViewport).toHaveBeenCalledWith(0, 0, 960, 540, 0, 1);
    expect(setScissorRect).toHaveBeenCalledWith(0, 0, 960, 540);
    expect(draw).toHaveBeenCalledWith(6, 1);
    expect(writeBuffer).toHaveBeenCalledTimes(1);

    // Identical coalesced frame skips redundant writeBuffer (0 uploaded bytes) even without standalone colorView/encoder
    pass.encode({
      ...baseCtx,
      colorView: undefined as unknown as GPUTextureView,
      encoder: {} as unknown as GPUCommandEncoder,
    });
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(writeBuffer).toHaveBeenCalledTimes(1);

    // Standalone fallback also invokes 5-arg applySharedColorViewport and uses ro-depth Early-Z pipeline (new timeS -> 2nd writeBuffer)
    const standaloneSetViewport = vi.fn();
    const standaloneSetScissorRect = vi.fn();
    const standaloneSetPipeline = vi.fn();
    const standaloneDraw = vi.fn();
    const standaloneEnd = vi.fn();
    const standaloneBeginRenderPass = vi.fn(() => ({
      setViewport: standaloneSetViewport,
      setScissorRect: standaloneSetScissorRect,
      setPipeline: standaloneSetPipeline,
      setBindGroup: vi.fn(),
      draw: standaloneDraw,
      end: standaloneEnd,
    }));
    const standaloneCtx = {
      ...baseCtx,
      timeS: 10,
      sharedColorPass: undefined,
      encoder: {
        beginRenderPass: standaloneBeginRenderPass,
      } as unknown as GPUCommandEncoder,
    } as unknown as HifiFrameContext;
    pass.encode(standaloneCtx);
    expect(pass.lastCoalesced).toBe(false);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastUploadedBytes).toBeGreaterThan(0);
    expect(standaloneSetViewport).toHaveBeenCalledWith(0, 0, 960, 540, 0, 1);
    expect(standaloneSetScissorRect).toHaveBeenCalledWith(0, 0, 960, 540);
    expect(standaloneDraw).toHaveBeenCalledWith(6, 1);
    expect(standaloneSetPipeline).toHaveBeenCalledWith(
      expect.objectContaining({ label: 'galactic-rift (ro-depth)' }),
    );
    expect(standaloneBeginRenderPass).toHaveBeenCalledWith(
      expect.objectContaining({
        depthStencilAttachment: expect.objectContaining({ depthReadOnly: true }),
      }),
    );
    expect(standaloneEnd).toHaveBeenCalledTimes(1);

    // Missing beginRenderPass on non-coalesced encoder skips cleanly before writeBuffer
    pass.encode({
      ...baseCtx,
      sharedColorPass: undefined,
      encoder: {} as unknown as GPUCommandEncoder,
    } as unknown as HifiFrameContext);
    expect(pass.lastDrawCalls).toBe(0);
    expect(writeBuffer).toHaveBeenCalledTimes(2);

    // Option A cylinder must emit 0 draws and 0 writeBuffers (still 2 writes from coalesced + standalone above)
    pass.setRing(islandThreeRing(1));
    pass.encode(baseCtx as unknown as FrameContext);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('option-a');
    expect(writeBuffer).toHaveBeenCalledTimes(2);

    // Destroy cleans buffer and prevents further draws
    pass.destroy();
    expect(destroyBuffer).toHaveBeenCalledTimes(1);
    pass.encode(baseCtx as unknown as FrameContext);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('uninitialized');

    // Stale init cancellation after destroy()
    const deferred = makeFakeDevice({ hasF16: false, deferPipeline: true });
    const pass2 = createGalacticRiftPass();
    const initPromise = pass2.init(deferred.device);
    pass2.destroy();
    deferred.finishPipeline();
    await initPromise;
    pass2.encode(baseCtx as unknown as FrameContext);
    expect(pass2.lastDrawCalls).toBe(0);
    expect(pass2.lastSkipReason).toBe('uninitialized');

    // shader-f16 compile failure falls back cleanly to f32, and async pipeline rejection falls back to sync
    const fbLabels: string[] = [];
    const fbDevice = {
      features: new Set(['shader-f16']),
      createBindGroupLayout: vi.fn(() => ({})),
      createPipelineLayout: vi.fn(() => ({})),
      createShaderModule: vi.fn((d: { label?: string }) => {
        fbLabels.push(d.label ?? '');
        if (d.label?.includes('f16')) throw new Error('simulated f16 compile fail');
        return {};
      }),
      createRenderPipeline: vi.fn((d: GPURenderPipelineDescriptor) => ({ label: d.label })),
      createRenderPipelineAsync: vi.fn(() => Promise.reject(new Error('simulated async fail'))),
      createBuffer: vi.fn(() => ({ destroy: vi.fn() })),
      createBindGroup: vi.fn(() => ({})),
      queue: { writeBuffer: vi.fn() },
    } as unknown as GPUDevice;
    const fbPass = createGalacticRiftPass();
    await fbPass.init(fbDevice);
    expect(fbPass.usingF16).toBe(false);
    expect(fbLabels).toContain('galactic-rift-f16');
    expect(fbLabels).toContain('galactic-rift-f32');
    fbPass.destroy();
  });

  it('meets Rule-9 CPU packing budget (budget: < 0.05 ms/frame, CI cap 10x = 0.5 ms)', async () => {
    const ring = islandThreeRing(6);
    const view = baseView();
    const scratch = createGalacticRiftScratch();
    const out = new Float32Array(GALACTIC_RIFT_UNIFORM_FLOATS);

    const sampleRes = packGalacticRiftInto(
      ring,
      view,
      0,
      1920,
      1080,
      false,
      { daylight: 0, sunElevRad: -0.4, sunVisible: 0 },
      scratch,
      out,
      false,
    );
    expect(sampleRes).toBe(scratch.result);

    const sample = await measureBudget(() => {
      packGalacticRiftInto(
        ring,
        view,
        0,
        1920,
        1080,
        false,
        { daylight: 0, sunElevRad: -0.4, sunVisible: 0 },
        scratch,
        out,
        false,
      );
    });

    console.log(
      `[galactic-rift] packGalacticRiftInto normalised=${(sample.normalisedMs * 1e6).toFixed(1)} ns/frame (${sample.normalisedMs.toFixed(5)} ms)`,
    );
    // Real budget: 0.05 ms/frame; CI threshold 10x = 0.5 ms/frame per AGENTS.md rule 9.
    expect(sample.normalisedMs).toBeLessThan(0.5);
  });
});
