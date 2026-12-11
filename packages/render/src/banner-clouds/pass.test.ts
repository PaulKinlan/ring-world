// Node unit & contract tests for `?flags=banner-clouds`
// (Summit Lee-Side Orographic Banner Cloud Plumes).
import { type FrameContext, PASS_ORDER, type RingSpec, type ViewState } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import * as localPassModule from './pass.ts';
import {
  BANNER_CLOUDS_PASS_ORDER,
  BANNER_CLOUDS_SHADER_F16_WGSL,
  BANNER_CLOUDS_SHADER_WGSL,
  createBannerCloudsPass,
  flag,
} from './pass.ts';
import {
  BannerCloudsCellCache,
  isBannerCloudInOneillWindow,
  packBannerCloudsInto,
  shortestDeltaS,
  wrapBannerCloudsAbsS,
} from './placement.ts';
import {
  BANNER_CLOUDS_FLAG,
  BANNER_CLOUDS_INSTANCE_FLOATS,
  BANNER_CLOUDS_MAX_INSTANCES,
  type BannerCloudsHeightSampler,
} from './types.ts';

function alpinePeakSampler(peakS: number, peakU: number, peakH = 540): BannerCloudsHeightSampler {
  return (ring, sM, uM) => {
    const ds = shortestDeltaS(sM, peakS, ring.circumferenceM);
    const du = uM - peakU;
    const r2 = ds * ds + du * du;
    return 120 + (peakH - 120) * Math.exp(-r2 / (95 * 95));
  };
}

function flatPlateauSampler(h = 450): BannerCloudsHeightSampler {
  return () => h;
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
    ...overrides,
  };
}

function baseView(overrides: Partial<ViewState> = {}): ViewState {
  return {
    ts0: 0,
    s: 0,
    u: 0,
    h: 500,
    yaw: 0,
    pitch: 0,
    fovRad: 1.05,
    timeS: 43_200,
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

describe('BannerCloudsPass (Node unit & contract tests)', () => {
  it('auto-discovers behind ?flags=banner-clouds at unused order 387 (PASS_ORDER.clouds + 77)', () => {
    expect(flag).toBe(BANNER_CLOUDS_FLAG);
    expect(BANNER_CLOUDS_PASS_ORDER).toBe(PASS_ORDER.clouds + 77);
    expect(BANNER_CLOUDS_PASS_ORDER).toBe(387);

    const all = [{ id: 'banner-clouds', module: localPassModule }] satisfies PassEntry[];
    expect(enabledPasses(all, new Set()).some((p) => p.id === BANNER_CLOUDS_FLAG)).toBe(false);
    const active = enabledPasses(all, new Set([BANNER_CLOUDS_FLAG]));
    const entry = active.find((p) => p.id === BANNER_CLOUDS_FLAG);
    expect(entry).toBeDefined();
    const pass = entry?.module.default();
    expect(pass?.name).toBe('banner-clouds');
    expect(pass?.order).toBe(387);
  });

  it('detects prominent high peaks (>= 360 m), achieves warm 0-probe cache hits, rejects flat plateaus, and enforces all strict 0-draw skips', () => {
    const ring = debugRing();
    const cache = new BannerCloudsCellCache();
    const out = new Float32Array(BANNER_CLOUDS_MAX_INSTANCES * BANNER_CLOUDS_INSTANCE_FLOATS);
    const sampler = alpinePeakSampler(220, 0, 560);

    // Cold frame finds prominent peak and populates cache
    const cold = packBannerCloudsInto(
      ring,
      0,
      0,
      500,
      1280,
      720,
      true,
      1.0,
      10.0,
      0.0,
      sampler,
      cache,
      out,
    );
    expect(cold.skipReason).toBe('ok');
    expect(cold.visibleCount).toBeGreaterThanOrEqual(1);
    expect(cold.probesThisFrame).toBeGreaterThan(0);
    const coldVisible = cold.visibleCount;

    // Warm frame hits cache with exact 0 terrain probes
    const warm = packBannerCloudsInto(
      ring,
      10,
      5,
      500,
      1280,
      720,
      true,
      1.0,
      10.0,
      0.0,
      sampler,
      cache,
      out,
    );
    expect(warm).toBe(cache.result);
    expect(warm.skipReason).toBe('ok');
    expect(warm.cacheHit).toBe(true);
    expect(warm.probesThisFrame).toBe(0);
    expect(warm.visibleCount).toBe(coldVisible);

    // Flat 450 m plateau lacks prominence -> strict 0-draw 'no-summits' skip
    const flatCache = new BannerCloudsCellCache();
    expect(
      packBannerCloudsInto(
        ring,
        0,
        0,
        500,
        1280,
        720,
        true,
        1.0,
        10.0,
        0.0,
        flatPlateauSampler(450),
        flatCache,
        out,
      ).skipReason,
    ).toBe('no-summits');

    // Calm wind (`< 2.5 m/s`), vacuum (`<= 0.02`), wrecked, disabled, zero-viewport -> strict 0-draw skips
    expect(
      packBannerCloudsInto(ring, 0, 0, 500, 1280, 720, true, 1.0, 1.0, 0.0, sampler, cache, out)
        .skipReason,
    ).toBe('calm-wind');
    const vacRing = { ...ring, atmosphere: { ...ring.atmosphere, density: 0.01 } };
    expect(
      packBannerCloudsInto(vacRing, 0, 0, 500, 1280, 720, true, 1.0, 10.0, 0.0, sampler, cache, out)
        .skipReason,
    ).toBe('vacuum');
    const wreckedRing = { ...ring, condition: 'wrecked' } as RingSpec;
    expect(
      packBannerCloudsInto(
        wreckedRing,
        0,
        0,
        500,
        1280,
        720,
        true,
        1.0,
        10.0,
        0.0,
        sampler,
        cache,
        out,
      ).skipReason,
    ).toBe('wrecked');
    expect(
      packBannerCloudsInto(ring, 0, 0, 500, 1280, 720, false, 1.0, 10.0, 0.0, sampler, cache, out)
        .skipReason,
    ).toBe('disabled');
    expect(
      packBannerCloudsInto(ring, 0, 0, 500, 0, 720, true, 1.0, 10.0, 0.0, sampler, cache, out)
        .skipReason,
    ).toBe('zero-viewport');
  });

  it('excludes O Neill Option B glass window strips for both even (6) and odd (3) bands and wraps cleanly across s = 0 / C', () => {
    const optB6 = islandThreeRing(6);
    const optB3 = islandThreeRing(3);
    const landCenterS = optB6.circumferenceM / 12; // sNorm = 1/12 (Land Strip 0)
    const winCenterS = (optB6.circumferenceM * 3) / 12; // sNorm = 3/12 (Window Strip 0)

    expect(isBannerCloudInOneillWindow(optB6, landCenterS, landCenterS + 200)).toBe(false);
    expect(isBannerCloudInOneillWindow(optB3, landCenterS, landCenterS + 200)).toBe(false);
    expect(isBannerCloudInOneillWindow(optB6, winCenterS, winCenterS + 200)).toBe(true);
    expect(isBannerCloudInOneillWindow(optB3, winCenterS, winCenterS + 200)).toBe(true);
    // Peak on Land Strip 0 whose downwind plume tip crosses into Window Strip 0 is also excluded!
    expect(
      isBannerCloudInOneillWindow(
        optB6,
        optB6.circumferenceM / 6 - 40,
        optB6.circumferenceM / 6 + 180,
      ),
    ).toBe(true);

    // Wrap-safe shortestDeltaS across s = 0 / C seam
    expect(shortestDeltaS(100, optB6.circumferenceM - 100, optB6.circumferenceM)).toBeCloseTo(
      200,
      5,
    );
    expect(shortestDeltaS(optB6.circumferenceM - 100, 100, optB6.circumferenceM)).toBeCloseTo(
      -200,
      5,
    );
  });

  it('satisfies WGSL static safety invariants (f16 + f32, cylinderCamRelPos, zero pow/derivatives, lo < hi smoothstep)', () => {
    for (const src of [BANNER_CLOUDS_SHADER_WGSL, BANNER_CLOUDS_SHADER_F16_WGSL]) {
      const codeOnly = src.replace(/\/\/[^\n]*/g, '');
      expect(codeOnly).not.toMatch(/\bpow\s*\(/);
      expect(codeOnly).not.toMatch(/\b(dpdx|dpdy|fwidth)\b/);
      expect(codeOnly).toContain('cylinderCamRelPos(');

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
    expect(BANNER_CLOUDS_SHADER_F16_WGSL).toContain('enable f16;');
    expect(BANNER_CLOUDS_SHADER_WGSL).not.toContain('enable f16;');
  });

  it('coalesces into depth-attached sharedColorPass with HiFi-TAA dynres viewport, skips writeBuffer on skip, and handles stale init / destroy', async () => {
    const { device, writeBuffer, destroyBuffer } = makeFakeDevice({ hasF16: true });
    const pass = createBannerCloudsPass({ heightSampler: alpinePeakSampler(220, 0, 560) });
    await pass.init(device);
    expect(pass.usingF16).toBe(true);

    pass.setRing(debugRing());
    pass.setDebugOverride({ windSpeedMps: 10, windDirRad: 0 });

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
      timeS: 43_200,
      view: baseView(),
      frameUniforms: {} as GPUBuffer,
      depthView: {} as GPUTextureView,
      colorView: {} as GPUTextureView,
      encoder: { beginRenderPass: vi.fn() } as unknown as GPUCommandEncoder,
      targets: { internalWidth: 960, internalHeight: 540 },
      sharedColorPass: { encoder: sharedEnc, hasDepth: true, hasReadOnlyDepth: true },
    } as unknown as HifiFrameContext;

    pass.encode(baseCtx);
    expect(pass.lastStats.drawCalls).toBe(1);
    expect(pass.lastStats.lastCoalesced).toBe(true);
    expect(setViewport).toHaveBeenCalledWith(0, 0, 960, 540, 0, 1);
    expect(setScissorRect).toHaveBeenCalledWith(0, 0, 960, 540);
    expect(draw).toHaveBeenCalledTimes(1);
    expect(writeBuffer).toHaveBeenCalledTimes(2);

    // Standalone fallback path also configures dynres viewport/scissor cleanly
    const standaloneViewport = vi.fn();
    const standaloneScissor = vi.fn();
    const standaloneDraw = vi.fn();
    pass.encode({
      ...baseCtx,
      sharedColorPass: undefined,
      encoder: {
        beginRenderPass: vi.fn(() => ({
          setViewport: standaloneViewport,
          setScissorRect: standaloneScissor,
          setPipeline: vi.fn(),
          setBindGroup: vi.fn(),
          draw: standaloneDraw,
          end: vi.fn(),
        })),
      } as unknown as GPUCommandEncoder,
    } as unknown as FrameContext);
    expect(pass.lastStats.drawCalls).toBe(1);
    expect(pass.lastStats.lastCoalesced).toBe(false);
    expect(standaloneViewport).toHaveBeenCalledWith(0, 0, 960, 540, 0, 1);
    expect(standaloneScissor).toHaveBeenCalledWith(0, 0, 960, 540);
    expect(standaloneDraw).toHaveBeenCalledTimes(1);

    // Calm wind skips with exact 0 draws and 0 extra writeBuffers (and identical standalone frame uploaded 0 bytes via dedup)
    expect(pass.lastStats.lastUploadedBytes).toBe(0);
    pass.setDebugOverride({ windSpeedMps: 0.5, windDirRad: 0 });
    pass.encode(baseCtx as unknown as FrameContext);
    expect(pass.lastStats.drawCalls).toBe(0);
    expect(pass.lastStats.lastSkipReason).toBe('calm-wind');
    expect(pass.lastStats.lastUploadedBytes).toBe(0);
    expect(writeBuffer).toHaveBeenCalledTimes(2);

    // Destroy cleans both uniform & instance buffers and blocks subsequent encodes
    pass.destroy();
    expect(destroyBuffer).toHaveBeenCalledTimes(2);
    pass.encode(baseCtx as unknown as FrameContext);
    expect(pass.lastStats.drawCalls).toBe(0);
    expect(pass.lastStats.lastSkipReason).toBe('uninitialized');

    // Stale init cancellation after destroy()
    const deferred = makeFakeDevice({ hasF16: false, deferPipeline: true });
    const pass2 = createBannerCloudsPass();
    const initPromise = pass2.init(deferred.device);
    pass2.destroy();
    deferred.finishPipeline();
    await initPromise;
    pass2.encode(baseCtx as unknown as FrameContext);
    expect(pass2.lastStats.drawCalls).toBe(0);
    expect(pass2.lastStats.lastSkipReason).toBe('uninitialized');
  });

  it('meets Rule-9 warm CPU packing budget (budget: < 0.05 ms/frame, CI cap 10x = 0.5 ms)', async () => {
    const ring = debugRing();
    const cache = new BannerCloudsCellCache();
    const out = new Float32Array(BANNER_CLOUDS_MAX_INSTANCES * BANNER_CLOUDS_INSTANCE_FLOATS);
    const sampler = alpinePeakSampler(220, 0, 560);

    // Warm the cache once before timing warm-frame 0-probe packing
    packBannerCloudsInto(ring, 0, 0, 500, 1920, 1080, true, 1.0, 10.0, 0.0, sampler, cache, out);

    const sample = await measureBudget(() => {
      packBannerCloudsInto(ring, 0, 0, 500, 1920, 1080, true, 1.0, 10.0, 0.0, sampler, cache, out);
    });

    console.log(
      `[banner-clouds] warm packBannerCloudsInto normalised=${(sample.normalisedMs * 1e6).toFixed(1)} ns/frame (${sample.normalisedMs.toFixed(5)} ms)`,
    );
    // Real budget: 0.05 ms/frame; CI threshold 10x = 0.5 ms/frame per AGENTS.md rule 9.
    expect(sample.normalisedMs).toBeLessThan(0.5);
  });

  it('guards missing beginRenderPass on standalone fallback without crashing', async () => {
    const ring = debugRing();
    const { device } = makeFakeDevice({ hasF16: true });
    const pass = createBannerCloudsPass({ heightSampler: alpinePeakSampler(220, 0, 560) });
    await pass.init(device);
    pass.setRing(ring);
    pass.setDebugOverride({ windSpeedMps: 10, windDirRad: 0 });
    pass.encode({
      view: { ts0: 0, s: 0, u: 0, h: 500, yaw: 0, pitch: 0, fovRad: 1.1 },
      width: 1280,
      height: 720,
      timeS: 10,
      frameUniforms: {} as GPUBuffer,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      encoder: {} as GPUCommandEncoder,
    } as unknown as FrameContext);
    expect(pass.lastStats.drawCalls).toBe(0);
    expect(pass.lastStats.lastSkipReason).toBe('uninitialized');
    pass.destroy();
  });

  it('hardens wrapBannerCloudsAbsS at ts0=1e305, trimmed wrecked & numeric seed, Metal-3 HDR cap, f16->f32 fallback, pre-writeBuffer guard, and 0-byte upload dedup', async () => {
    const ring = debugRing();
    const circ = ring.circumferenceM;

    const hugeWrapped = wrapBannerCloudsAbsS({ ts0: 1e305, s: 42.5 }, circ);
    expect(Number.isFinite(hugeWrapped)).toBe(true);
    expect(hugeWrapped).toBeGreaterThanOrEqual(0);
    expect(hugeWrapped).toBeLessThan(circ);
    expect(Object.is(wrapBannerCloudsAbsS({ ts0: 0, s: -0 }, circ), 0)).toBe(true);

    const cache = new BannerCloudsCellCache();
    const out = new Float32Array(BANNER_CLOUDS_MAX_INSTANCES * BANNER_CLOUDS_INSTANCE_FLOATS);
    const sampler = alpinePeakSampler(220, 0, 560);
    expect(
      packBannerCloudsInto(
        { ...ring, condition: '  Wrecked  ' } as unknown as RingSpec,
        0,
        0,
        500,
        1280,
        720,
        true,
        1,
        10,
        0,
        sampler,
        cache,
        out,
      ).skipReason,
    ).toBe('wrecked');
    expect(
      packBannerCloudsInto(
        { ...ring, wrecked: true } as unknown as RingSpec,
        0,
        0,
        500,
        1280,
        720,
        true,
        1,
        10,
        0,
        sampler,
        cache,
        out,
      ).skipReason,
    ).toBe('wrecked');
    expect(
      packBannerCloudsInto(
        { ...ring, seed: 4242 as unknown as bigint },
        0,
        0,
        500,
        1280,
        720,
        true,
        1,
        10,
        0,
        sampler,
        cache,
        out,
      ).skipReason,
    ).toBe('ok');
    expect(isBannerCloudInOneillWindow(ring, Number.NaN, 100)).toBe(false);

    // Static Metal-3 WGSL safety: offscreen cull, safeBannerUnit, clampBannerHdr, zero bare normalize/self-equality.
    for (const src of [BANNER_CLOUDS_SHADER_WGSL, BANNER_CLOUDS_SHADER_F16_WGSL]) {
      expect(src).toContain('vec4<f32>(2.0, 2.0, 0.0, 1.0)');
      expect(src).toContain('fn safeBannerUnit');
      expect(src).toContain('fn clampBannerHdr');
      expect(src).toContain('cap / max(peak, 1e-6)');
      expect(src).not.toMatch(/\bnormalize\s*\(/);
      expect(src).not.toMatch(/\b([A-Za-z_]\w*)\s*==\s*\1\b/);
    }

    // shader-f16 -> f32 compile fallback, pre-writeBuffer standalone guard, coalesced-without-standalone, and 0-byte dedup.
    const compiledCodes: string[] = [];
    let attempt = 0;
    const writeBuffer = vi.fn();
    const fallbackDevice = {
      features: new Set(['shader-f16']),
      createBindGroupLayout: vi.fn(() => ({}) as unknown as GPUBindGroupLayout),
      createPipelineLayout: vi.fn(() => ({}) as unknown as GPUPipelineLayout),
      createShaderModule: vi.fn(({ code }: { code: string }) => {
        compiledCodes.push(code);
        return {} as unknown as GPUShaderModule;
      }),
      createRenderPipelineAsync: vi.fn(async () => {
        attempt += 1;
        if (attempt === 1) throw new Error('simulated-f16-compile-error');
        return {} as unknown as GPURenderPipeline;
      }),
      createRenderPipeline: vi.fn(() => {
        if (attempt === 1) throw new Error('simulated-f16-sync-error');
        return {} as unknown as GPURenderPipeline;
      }),
      createBuffer: vi.fn(() => ({ destroy: vi.fn() }) as unknown as GPUBuffer),
      createBindGroup: vi.fn(() => ({}) as unknown as GPUBindGroup),
      queue: { writeBuffer },
    } as unknown as GPUDevice;

    const hugeCamS = wrapBannerCloudsAbsS({ ts0: 1e305, s: 0 }, circ);
    const pass = createBannerCloudsPass({
      heightSampler: alpinePeakSampler(hugeCamS + 220, 0, 560),
    });
    await pass.init(fallbackDevice);
    expect(pass.usingF16).toBe(false);
    expect(compiledCodes.length).toBe(2);
    expect(compiledCodes[0]).toContain('enable f16;');
    expect(compiledCodes[1]).not.toContain('enable f16;');
    pass.setRing(ring);
    pass.setDebugOverride({ windSpeedMps: 10, windDirRad: 0 });

    // Unusable standalone encoder skips BEFORE writeBuffer!
    pass.encode({
      view: baseView({ ts0: 1e305 }),
      width: 1280,
      height: 720,
      timeS: -20,
      frameUniforms: {} as GPUBuffer,
      encoder: {} as GPUCommandEncoder,
    } as unknown as FrameContext);
    expect(pass.lastStats.lastSkipReason).toBe('uninitialized');
    expect(pass.lastStats.lastUploadedBytes).toBe(0);
    expect(writeBuffer).toHaveBeenCalledTimes(0);

    // Coalesced read-only depth draw works without standalone views, and reducedMotion 2nd frame uploads 0 bytes!
    const sharedEnc = {
      setViewport: vi.fn(),
      setScissorRect: vi.fn(),
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      draw: vi.fn(),
    } as unknown as GPURenderPassEncoder;
    const frameUniforms = {} as GPUBuffer;
    pass.setReducedMotion(true);
    pass.encode({
      view: baseView({ ts0: 1e305 }),
      width: 1280,
      height: 720,
      timeS: 10,
      frameUniforms,
      sharedColorPass: { encoder: sharedEnc, hasDepth: false, hasReadOnlyDepth: true },
    } as unknown as FrameContext);
    expect(pass.lastStats.drawCalls).toBe(1);
    expect(pass.lastStats.lastCoalesced).toBe(true);
    expect(pass.lastStats.lastUploadedBytes).toBeGreaterThan(0);
    expect(writeBuffer).toHaveBeenCalledTimes(2);

    writeBuffer.mockClear();
    pass.encode({
      view: baseView({ ts0: 1e305 }),
      width: 1280,
      height: 720,
      timeS: 888,
      frameUniforms,
      sharedColorPass: { encoder: sharedEnc, hasDepth: false, hasReadOnlyDepth: true },
    } as unknown as FrameContext);
    expect(pass.lastStats.drawCalls).toBe(1);
    expect(pass.lastStats.lastUploadedBytes).toBe(0);
    expect(writeBuffer).toHaveBeenCalledTimes(0);
    pass.destroy();
  });

  it('resolves warm-frame empty and active summit neighborhoods in O(1) with 0-ULP parity', () => {
    const ring = debugRing();
    const peakS = 320;
    const peakU = 40;
    const sampler = alpinePeakSampler(peakS, peakU, 560);
    const cacheWarm = new BannerCloudsCellCache();
    const outWarm = new Float32Array(BANNER_CLOUDS_MAX_INSTANCES * BANNER_CLOUDS_INSTANCE_FLOATS);
    const outFresh = new Float32Array(BANNER_CLOUDS_MAX_INSTANCES * BANNER_CLOUDS_INSTANCE_FLOATS);

    // Warm cell with summit peak.
    const c1 = packBannerCloudsInto(
      ring,
      10,
      5,
      500,
      1280,
      720,
      true,
      1,
      10,
      0,
      sampler,
      cacheWarm,
      outWarm,
    );
    expect(c1.skipReason).toBe('ok');
    expect(c1.visibleCount).toBeGreaterThan(0);

    const w2 = packBannerCloudsInto(
      ring,
      45,
      22,
      500,
      1280,
      720,
      true,
      1,
      12,
      0,
      sampler,
      cacheWarm,
      outWarm,
    );
    const f2 = packBannerCloudsInto(
      ring,
      45,
      22,
      500,
      1280,
      720,
      true,
      1,
      12,
      0,
      sampler,
      new BannerCloudsCellCache(),
      outFresh,
    );
    expect(w2.cacheHit).toBe(true);
    expect(w2.probesThisFrame).toBe(0);
    expect(w2.visibleCount).toBe(f2.visibleCount);
    expect(outWarm.subarray(0, w2.visibleCount * BANNER_CLOUDS_INSTANCE_FLOATS)).toEqual(
      outFresh.subarray(0, f2.visibleCount * BANNER_CLOUDS_INSTANCE_FLOATS),
    );

    // Flat barren terrain caches empty window -> 0 probes & 0 lookups on warm frames.
    const flatCache = new BannerCloudsCellCache();
    const flat = flatPlateauSampler(450);
    const b1 = packBannerCloudsInto(
      ring,
      0,
      0,
      500,
      1280,
      720,
      true,
      1,
      10,
      0,
      flat,
      flatCache,
      outWarm,
    );
    expect(b1.skipReason).toBe('no-summits');
    const b2 = packBannerCloudsInto(
      ring,
      20,
      15,
      500,
      1280,
      720,
      true,
      1,
      10,
      0,
      flat,
      flatCache,
      outWarm,
    );
    expect(b2.skipReason).toBe('no-summits');
    expect(b2.cacheHit).toBe(true);
    expect(b2.probesThisFrame).toBe(0);
  });
});
