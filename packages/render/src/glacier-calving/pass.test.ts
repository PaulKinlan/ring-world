import {
  emptyViewState,
  PASS_ORDER,
  type RingSpec,
  TILE_BASE_M,
  type ViewState,
} from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import * as localPassModule from './pass.ts';
import {
  buildGlacierCalvingShaderWgsl,
  createGlacierCalvingPass,
  deviceHasShaderF16,
  flag,
  GLACIER_CALVING_HDR_CAP,
  GLACIER_CALVING_PASS_ORDER,
  GLACIER_CALVING_SHADER_F16_WGSL,
  GLACIER_CALVING_SHADER_WGSL,
} from './pass.ts';
import {
  GLACIER_CALVING_FLAG,
  GLACIER_CALVING_INSTANCE_FLOATS,
  GLACIER_CALVING_MAX_INSTANCES,
  GLACIER_CALVING_VERTS_PER_INSTANCE,
  GlacierCalvingCellCache,
  type GlacierCalvingHeightSampler,
  glacierCalvingBiomeMode,
  glacierCalvingOneillBandPairCount,
  glacierCalvingSkipReason,
  isGlacierCalvingInOneillWindow,
  isGlacierCalvingPosInOneillWindow,
  packGlacierCalvingInto,
  wrapDeltaS,
} from './placement.ts';

/** Steep tidewater glacier ice-wall meeting cold fjord sea along S (slope = 0.75 across u in [10..38 m]). */
const fjordIceCliffSampler: GlacierCalvingHeightSampler = (_ring, _s, u) =>
  Math.max(-22, Math.min(40, (u - 16) * 0.75));

/** Gentle sandy beach (slope = 0.08 < 0.35): must produce 0 glacier calving plumes. */
const gentleBeachSampler: GlacierCalvingHeightSampler = (_ring, _s, u) => u * 0.08;

/** Dry inland highland cliff (min neighbor > 1.5 m): must produce 0 glacier calving plumes. */
const dryInlandCliffSampler: GlacierCalvingHeightSampler = (_ring, _s, u) =>
  Math.max(10, Math.min(80, 10 + (u - 16) * 0.9));

function baseView(overrides: Partial<ViewState> = {}): ViewState {
  return {
    ...emptyViewState(),
    h: 55,
    yaw: 0,
    pitch: -0.18,
    fovRad: 1.15,
    timeS: 12,
    ...overrides,
  };
}

function stripWgslComments(wgsl: string): string {
  return wgsl.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
}

function makeMockDevice(useF16 = true, opts?: { rejectAsyncPipeline?: boolean }) {
  const destroyed: string[] = [];
  const buffers: Array<{ label: string; destroy: ReturnType<typeof vi.fn> }> = [];
  const writeBuffer = vi.fn();
  const createRenderPipelineAsync = vi.fn(async (desc: GPURenderPipelineDescriptor) => {
    if (opts?.rejectAsyncPipeline) throw new Error('async pipeline rejected');
    return { label: desc.label ?? 'pipe' };
  });
  const createRenderPipeline = vi.fn((desc: GPURenderPipelineDescriptor) => ({
    label: desc.label ?? 'pipe',
  }));
  const device = {
    features: {
      has: (feat: string) => feat === 'shader-f16' && useF16,
    },
    createBindGroupLayout: vi.fn((desc: GPUBindGroupLayoutDescriptor) => ({ label: desc.label })),
    createPipelineLayout: vi.fn((desc: GPUPipelineLayoutDescriptor) => ({ label: desc.label })),
    createShaderModule: vi.fn((desc: GPUShaderModuleDescriptor) => ({
      label: desc.label,
      code: desc.code,
    })),
    createRenderPipelineAsync,
    createRenderPipeline,
    createBuffer: vi.fn((desc: GPUBufferDescriptor) => {
      const b = {
        label: desc.label ?? 'buf',
        destroy: vi.fn(() => {
          destroyed.push(desc.label ?? 'buf');
        }),
      };
      buffers.push(b);
      return b;
    }),
    createBindGroup: vi.fn((desc: GPUBindGroupDescriptor) => ({ label: desc.label })),
    queue: { writeBuffer },
  } as unknown as GPUDevice;
  return {
    device,
    destroyed,
    buffers,
    writeBuffer,
    createRenderPipelineAsync,
    createRenderPipeline,
  };
}

function makeMockPassEncoder() {
  return {
    setViewport: vi.fn(),
    setScissorRect: vi.fn(),
    setPipeline: vi.fn(),
    setBindGroup: vi.fn(),
    draw: vi.fn(),
    end: vi.fn(),
  };
}

describe('GlacierCalvingPass (?flags=glacier-calving, order 373)', () => {
  it('is auto-discovered behind ?flags=glacier-calving at unused order PASS_ORDER.clouds + 63 (373)', () => {
    expect(flag).toBe(GLACIER_CALVING_FLAG);
    expect(GLACIER_CALVING_PASS_ORDER).toBe(PASS_ORDER.clouds + 63);
    expect(GLACIER_CALVING_PASS_ORDER).toBe(373);

    const all = [{ id: 'glacier-calving', module: localPassModule }] satisfies PassEntry[];
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'glacier-calving')).toBe(false);
    expect(
      enabledPasses(all, new Set([GLACIER_CALVING_FLAG])).some((p) => p.id === 'glacier-calving'),
    ).toBe(true);

    const pass = createGlacierCalvingPass();
    expect(pass.name).toBe('glacier-calving');
    expect(pass.order).toBe(373);
  });

  it('enforces generator-aware glacial gating, detects steep tidewater cliffs with warm 0-probe cache, rejects gentle beaches & dry inland cliffs, and excludes O’Neill Option B windows (even 6 & odd 3 bands)', () => {
    const base = debugRing();
    const glacialRing: RingSpec = { ...base, generator: 'glacial-icecap-v1' };
    const fjordRing: RingSpec = { ...base, generator: 'alpine-fjord-v1' };
    const desertRing: RingSpec = { ...base, generator: 'desert-dunes-v1' };
    const atollRing: RingSpec = { ...base, generator: 'coral-atoll-v1' };
    const mesaRing: RingSpec = { ...base, generator: 'mesa-buttes-v1' };
    const calderaRing: RingSpec = { ...base, generator: 'volcanic-caldera-v1' };
    const vacuumRing: RingSpec = {
      ...glacialRing,
      atmosphere: { ...glacialRing.atmosphere, density: 0 },
    };
    const wreckedRing: RingSpec = { ...glacialRing, condition: 'wrecked' };

    expect(glacierCalvingBiomeMode(glacialRing)).toBe('glacial-rich');
    expect(glacierCalvingBiomeMode(fjordRing)).toBe('glacial-rich');
    expect(glacierCalvingBiomeMode({ ...base, generator: 'bioluminescent-fjords-v1' })).toBe(
      'glacial-rich',
    );
    expect(glacierCalvingBiomeMode(desertRing)).toBe('non-glacial');
    expect(glacierCalvingBiomeMode(atollRing)).toBe('non-glacial');
    expect(glacierCalvingBiomeMode(mesaRing)).toBe('non-glacial');
    expect(glacierCalvingBiomeMode(calderaRing)).toBe('non-glacial');

    expect(glacierCalvingSkipReason(glacialRing, 50, false)).toBe('inactive');
    expect(glacierCalvingSkipReason(null, 50, true)).toBe('inactive');
    expect(glacierCalvingSkipReason(vacuumRing, 50, true)).toBe('vacuum');
    expect(glacierCalvingSkipReason(wreckedRing, 50, true)).toBe('wrecked');
    expect(glacierCalvingSkipReason(desertRing, 50, true)).toBe('non-glacial');
    expect(glacierCalvingSkipReason(atollRing, 50, true)).toBe('non-glacial');
    expect(glacierCalvingSkipReason(mesaRing, 50, true)).toBe('non-glacial');
    expect(glacierCalvingSkipReason(calderaRing, 50, true)).toBe('non-glacial');
    expect(glacierCalvingSkipReason(glacialRing, 1500, true)).toBe('high-altitude');
    expect(glacierCalvingSkipReason(glacialRing, 50, true)).toBe('ok');

    // Wrap-safe delta across s = 0 / C seam.
    expect(wrapDeltaS(glacialRing.circumferenceM - 20, 15, glacialRing.circumferenceM)).toBeCloseTo(
      -35,
      5,
    );

    const out = new Float32Array(GLACIER_CALVING_MAX_INSTANCES * GLACIER_CALVING_INSTANCE_FLOATS);
    const cache = new GlacierCalvingCellCache();

    // 1. Gentle sandy beach & dry inland cliff -> strictly 0 plumes (no-glaciers).
    const beachRes = packGlacierCalvingInto(
      glacialRing,
      0,
      0,
      50,
      true,
      gentleBeachSampler,
      cache,
      out,
      { spawnChance: 1 },
    );
    expect(beachRes.skipReason).toBe('no-glaciers');
    expect(beachRes.visibleCount).toBe(0);

    const dryRes = packGlacierCalvingInto(
      glacialRing,
      0,
      0,
      50,
      true,
      dryInlandCliffSampler,
      cache,
      out,
      { spawnChance: 1 },
    );
    expect(dryRes.skipReason).toBe('no-glaciers');
    expect(dryRes.visibleCount).toBe(0);

    // 2. Steep tidewater fjord ice-cliff -> populates cleanly; 2nd frame hits cache with 0 probes!
    const cold = packGlacierCalvingInto(
      glacialRing,
      0,
      0,
      50,
      true,
      fjordIceCliffSampler,
      cache,
      out,
      { spawnChance: 1 },
    );
    expect(cold.skipReason).toBe('ok');
    expect(cold.visibleCount).toBeGreaterThan(8);
    expect(cold.cacheHit).toBe(false);
    expect(cold.probesThisFrame).toBeGreaterThan(0);

    const warm = packGlacierCalvingInto(
      glacialRing,
      8,
      2,
      50,
      true,
      fjordIceCliffSampler,
      cache,
      out,
      { spawnChance: 1 },
    );
    expect(warm.skipReason).toBe('ok');
    expect(warm.visibleCount).toBeGreaterThan(8);
    expect(warm.cacheHit).toBe(true);
    expect(warm.probesThisFrame).toBe(0);

    // 3. O'Neill Option B glass window-strip exclusion for even (6), odd (3), and defaulted `oneill-banded-v1`.
    const defB: RingSpec = {
      ...glacialRing,
      radiusM: 3200,
      circumferenceM: 2 * Math.PI * 3200,
      widthM: 24000,
      ends: 'caps',
      generator: 'oneill-banded-v1',
    };
    const optA: RingSpec = { ...defB, generator: 'glacial-icecap-v1', bands: undefined };
    expect(glacierCalvingOneillBandPairCount(glacialRing)).toBe(0);
    expect(glacierCalvingOneillBandPairCount(optA)).toBe(0);
    expect(glacierCalvingOneillBandPairCount({ ...defB, bands: 1 })).toBe(0);
    expect(glacierCalvingOneillBandPairCount({ ...defB, bands: 3 })).toBe(3);
    expect(glacierCalvingOneillBandPairCount({ ...defB, bands: 6 })).toBe(3);
    expect(glacierCalvingOneillBandPairCount(defB)).toBe(3);

    for (const oneillRing of [
      {
        ...glacialRing,
        radiusM: 3200,
        circumferenceM: 2 * Math.PI * 3200,
        widthM: 24000,
        ends: 'caps',
        bands: 6,
      },
      {
        ...glacialRing,
        radiusM: 3200,
        circumferenceM: 2 * Math.PI * 3200,
        widthM: 24000,
        ends: 'caps',
        bands: 3,
      },
      defB,
    ] as RingSpec[]) {
      const circ = oneillRing.circumferenceM;
      const landS = circ * (1 / 12);
      const windowS = circ * (3 / 12);
      expect(isGlacierCalvingInOneillWindow(oneillRing, landS)).toBe(false);
      expect(isGlacierCalvingInOneillWindow(oneillRing, windowS)).toBe(true);
      expect(
        isGlacierCalvingPosInOneillWindow(oneillRing, {
          ts0: 2,
          s: windowS - 2 * TILE_BASE_M,
          u: 0,
          h: 0,
        }),
      ).toBe(true);

      const oneillCache = new GlacierCalvingCellCache();
      const winRes = packGlacierCalvingInto(
        oneillRing,
        windowS,
        0,
        50,
        true,
        fjordIceCliffSampler,
        oneillCache,
        out,
        { gridRadius: 4, spawnChance: 1 },
      );
      expect(winRes.visibleCount).toBe(0);
      expect(winRes.skipReason).toBe('no-glaciers');

      const landRes = packGlacierCalvingInto(
        oneillRing,
        landS,
        0,
        50,
        true,
        fjordIceCliffSampler,
        oneillCache,
        out,
        { gridRadius: 4, spawnChance: 1 },
      );
      expect(landRes.skipReason).toBe('ok');
      expect(landRes.visibleCount).toBeGreaterThan(0);
    }

    // Switching Option A -> defaulted Option B at identical (s, u) invalidates cache cleanly.
    const transCache = new GlacierCalvingCellCache();
    const winS = defB.circumferenceM * (3 / 12);
    expect(
      packGlacierCalvingInto(optA, winS, 0, 50, true, fjordIceCliffSampler, transCache, out, {
        gridRadius: 4,
        spawnChance: 1,
      }).visibleCount,
    ).toBeGreaterThan(0);
    const transRes = packGlacierCalvingInto(
      defB,
      winS,
      0,
      50,
      true,
      fjordIceCliffSampler,
      transCache,
      out,
      { gridRadius: 4, spawnChance: 1 },
    );
    expect(transRes.cacheHit).toBe(false);
    expect(transRes.visibleCount).toBe(0);
  });

  it('composes shader-f16 and f32 WGSL cleanly with Early-Z zero-discard, NaN-safe HDR clamp, cylinderCamRelPos, zero pow(), and zero derivatives', () => {
    const f32Wgsl = buildGlacierCalvingShaderWgsl(false);
    const f16Wgsl = buildGlacierCalvingShaderWgsl(true);

    expect(GLACIER_CALVING_HDR_CAP).toBeCloseTo(0.36, 6);
    expect(GLACIER_CALVING_SHADER_WGSL).toBe(f32Wgsl);
    expect(GLACIER_CALVING_SHADER_F16_WGSL).toBe(f16Wgsl);
    expect(f32Wgsl).not.toContain('enable f16;');
    expect(f32Wgsl).toContain('alias gcf16 = f32;');
    expect(f16Wgsl).toContain('enable f16;');
    expect(f16Wgsl).toContain('alias gcf16 = f16;');
    expect(f16Wgsl).toContain('alias gcvec4 = vec4<f16>;');

    for (const src of [f32Wgsl, f16Wgsl]) {
      const code = stripWgslComments(src);
      expect(code).toContain('cylinderCamRelPos(');
      expect(code).toContain('GC_HDR_CAP');
      expect(code).toContain('clampGlacierCalvingHdr(');
      expect(code).not.toMatch(/\bdiscard\s*;/);
      expect(code).not.toMatch(/\bpow\s*\(/);
      expect(code).not.toMatch(/\b(dpdx|dpdy|fwidth)\w*\s*\(/);
      expect(code).not.toContain('meta:');
      for (const m of code.matchAll(
        /\bsmoothstep\s*\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,/g,
      )) {
        expect(Number(m[1])).toBeLessThan(Number(m[2]));
      }
    }
  });

  it('coalesces into depth-attached sharedColorPass with HiFi-TAA internal viewport, falls back cleanly when depthless, skips with 0 writeBuffer calls, and handles mid-init destroy()', async () => {
    const ring: RingSpec = { ...debugRing(), generator: 'glacial-icecap-v1' };
    const { device, destroyed, writeBuffer } = makeMockDevice(true);
    const pass = createGlacierCalvingPass({
      heightSampler: fjordIceCliffSampler,
      packOptions: { spawnChance: 1 },
    });
    await pass.init(device, ring);
    // Lazy boot: init() compiles 0 GPU resources until warmupGpu() or first active encode().
    expect(pass.stats.usedF16).toBe(false);
    await pass.warmupGpu();
    expect(pass.stats.usedF16).toBe(true);

    const depthView = { label: 'depth' } as unknown as GPUTextureView;
    const colorView = { label: 'color' } as unknown as GPUTextureView;
    const frameUniforms = { label: 'frameUniforms' } as unknown as GPUBuffer;

    // 1. Depth-attached sharedColorPass with HiFi-TAA dynres internal 640x360 vs output 1280x720.
    const sharedEnc1 = makeMockPassEncoder();
    const cmdEnc1 = { beginRenderPass: vi.fn() };
    const ctx1 = {
      encoder: cmdEnc1 as unknown as GPUCommandEncoder,
      colorView,
      depthView,
      frameUniforms,
      width: 1280,
      height: 720,
      timeS: 12,
      ring,
      view: baseView(),
      targets: { internalWidth: 640, internalHeight: 360 },
      sharedColorPass: {
        encoder: sharedEnc1 as unknown as GPURenderPassEncoder,
        hasDepth: true,
        hasReadOnlyDepth: true,
      },
    } as unknown as HifiFrameContext;

    pass.encode(ctx1);
    expect(pass.usingF16).toBe(true);
    expect(pass.stats.lastUsedF16).toBe(true);
    expect(pass.stats.lastUploadedBytes).toBeGreaterThan(0);
    expect(pass.stats.drawCalls).toBe(1);
    expect(pass.stats.visibleCount).toBeGreaterThan(0);
    expect(pass.stats.lastCoalesced).toBe(true);
    expect(cmdEnc1.beginRenderPass).not.toHaveBeenCalled();
    expect(sharedEnc1.setViewport).toHaveBeenCalledWith(0, 0, 640, 360, 0, 1);
    expect(sharedEnc1.setScissorRect).toHaveBeenCalledWith(0, 0, 640, 360);
    expect(sharedEnc1.draw).toHaveBeenCalledWith(
      GLACIER_CALVING_VERTS_PER_INSTANCE,
      pass.stats.visibleCount,
      0,
      0,
    );

    // 2. Depthless sharedColorPass falls back to standalone pass with depthReadOnly: true.
    const fallbackEnc = makeMockPassEncoder();
    const cmdEnc2 = { beginRenderPass: vi.fn(() => fallbackEnc) };
    const ctx2 = {
      ...ctx1,
      encoder: cmdEnc2 as unknown as GPUCommandEncoder,
      sharedColorPass: {
        encoder: makeMockPassEncoder() as unknown as GPURenderPassEncoder,
        hasDepth: false,
        hasReadOnlyDepth: false,
      },
    } as unknown as HifiFrameContext;
    pass.encode(ctx2);
    expect(pass.stats.drawCalls).toBe(1);
    expect(pass.stats.lastCoalesced).toBe(false);
    expect(cmdEnc2.beginRenderPass).toHaveBeenCalledTimes(1);
    expect(fallbackEnc.setViewport).toHaveBeenCalledWith(0, 0, 640, 360, 0, 1);
    expect(fallbackEnc.setScissorRect).toHaveBeenCalledWith(0, 0, 640, 360);
    expect(fallbackEnc.end).toHaveBeenCalledTimes(1);

    // 3. Steady-state reducedMotion skips redundant GPU uploads (exact 0 bytes, 0 writeBuffer calls).
    pass.setReducedMotion(true);
    pass.setDebugOverride({ sunDir: [0.92, 0.22, 0.32], sunVisible: 1.0, skyLight: 0.9 });
    pass.encode({ ...ctx1, timeS: 10 });
    writeBuffer.mockClear();
    pass.encode({ ...ctx1, timeS: 50 });
    expect(pass.stats.lastUploadedBytes).toBe(0);
    expect(writeBuffer).not.toHaveBeenCalled();

    // 3b. Read-only depth coalescing succeeds even when standalone colorView/depthView are omitted.
    const sharedRoEnc = makeMockPassEncoder();
    const cmdEncRo = { beginRenderPass: vi.fn() };
    pass.encode({
      ...ctx1,
      encoder: cmdEncRo as unknown as GPUCommandEncoder,
      colorView: undefined,
      depthView: undefined,
      sharedColorPass: {
        encoder: sharedRoEnc as unknown as GPURenderPassEncoder,
        hasDepth: false,
        hasReadOnlyDepth: true,
      },
    } as unknown as HifiFrameContext);
    expect(pass.stats.lastCoalesced).toBe(true);
    expect(pass.stats.drawCalls).toBe(1);
    expect(cmdEncRo.beginRenderPass).not.toHaveBeenCalled();

    // 4. Non-glacial desert world fast-skips with 0 draws and 0 writeBuffer calls.
    writeBuffer.mockClear();
    pass.encode({
      ...ctx1,
      ring: { ...ring, generator: 'desert-dunes-v1' },
    } as unknown as HifiFrameContext);
    expect(pass.stats.drawCalls).toBe(0);
    expect(pass.stats.lastUsedF16).toBe(false);
    expect(pass.stats.lastSkipReason).toBe('non-glacial');
    expect(writeBuffer).not.toHaveBeenCalled();

    pass.destroy();
    expect(pass.usingF16).toBe(false);
    expect(pass.stats.lastUsedF16).toBe(false);
    expect(destroyed).toContain('glacier-calving.uniforms');
    expect(destroyed).toContain('glacier-calving.instances');
    expect(pass.stats.lastSkipReason).toBe('uninitialized');

    // 4b. Async pipeline rejection falls back cleanly to createRenderPipeline.
    const fbMock = makeMockDevice(false, { rejectAsyncPipeline: true });
    expect(deviceHasShaderF16(fbMock.device)).toBe(false);
    expect(deviceHasShaderF16(null)).toBe(false);
    const fbPass = createGlacierCalvingPass({
      heightSampler: fjordIceCliffSampler,
      packOptions: { spawnChance: 1 },
    });
    await fbPass.init(fbMock.device, ring);
    expect(fbMock.createRenderPipeline).toHaveBeenCalledTimes(0);
    await fbPass.warmupGpu();
    expect(fbMock.createRenderPipeline).toHaveBeenCalledTimes(1);
    expect(fbPass.usingF16).toBe(false);
    fbPass.destroy();

    // 5. Mid-warmup destroy() aborts cleanly without leaking buffers.
    let resolvePipe!: (v: { label: string }) => void;
    const slowDevice = makeMockDevice(false);
    slowDevice.createRenderPipelineAsync.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvePipe = resolve;
        }),
    );
    const pass2 = createGlacierCalvingPass();
    await pass2.init(slowDevice.device, ring);
    const warmupPromise = pass2.warmupGpu();
    pass2.destroy();
    resolvePipe({ label: 'stale' });
    await warmupPromise;
    expect(pass2.stats.lastSkipReason).toBe('uninitialized');
    expect(slowDevice.buffers.length).toBe(0);

    // 5. Missing beginRenderPass on non-coalesced encoder skips cleanly before writeBuffer, and sync fallback works.
    const syncDevice = {
      features: { has: () => true },
      createBindGroupLayout: vi.fn(() => ({ label: 'bgl' })),
      createPipelineLayout: vi.fn(() => ({ label: 'pl' })),
      createShaderModule: vi.fn(() => ({ label: 'mod' })),
      createRenderPipeline: vi.fn(() => ({ label: 'sync-pipe' })),
      createBuffer: slowDevice.device.createBuffer,
      createBindGroup: vi.fn(() => ({ label: 'bg' })),
      queue: { writeBuffer: slowDevice.writeBuffer },
    } as unknown as GPUDevice;
    const syncPass = createGlacierCalvingPass({
      heightSampler: fjordIceCliffSampler,
      packOptions: { spawnChance: 1 },
    });
    await syncPass.init(syncDevice, ring);
    await syncPass.warmupGpu();
    expect(syncPass.stats.usedF16).toBe(true);
    slowDevice.writeBuffer.mockClear();
    syncPass.encode({
      ...ctx1,
      device: syncDevice,
      sharedColorPass: undefined,
      encoder: {} as unknown as GPUCommandEncoder,
    } as unknown as HifiFrameContext);
    expect(syncPass.stats.drawCalls).toBe(0);
    expect(slowDevice.writeBuffer).not.toHaveBeenCalled();
    syncPass.destroy();
  });
});
