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
  buildRiverRapidsShaderWgsl,
  createRiverRapidsPass,
  deviceHasShaderF16,
  flag,
  RIVER_RAPIDS_HDR_CAP,
  RIVER_RAPIDS_PASS_ORDER,
  RIVER_RAPIDS_SHADER_F16_WGSL,
  RIVER_RAPIDS_SHADER_WGSL,
} from './pass.ts';
import {
  isRiverRapidsInOneillWindow,
  isRiverRapidsPosInOneillWindow,
  packRiverRapidsInto,
  RIVER_RAPIDS_FLAG,
  RIVER_RAPIDS_INSTANCE_FLOATS,
  RIVER_RAPIDS_MAX_INSTANCES,
  RIVER_RAPIDS_VERTS_PER_INSTANCE,
  RiverRapidsCellCache,
  type RiverRapidsHeightSampler,
  riverRapidsOneillBandPairCount,
  riverRapidsSkipReason,
  wrapDeltaS,
} from './placement.ts';

/** Straight narrow river channel running along S (`|u| < 24 m` water, flanking banks `+5 m`). */
const riverChannelSampler: RiverRapidsHeightSampler = (_ring, _s, u) =>
  Math.abs(u) < 24 ? -1.8 : 5.0;

/** Wide open ocean (`-3.0 m` everywhere, zero flanking banks). */
const openOceanSampler: RiverRapidsHeightSampler = () => -3.0;

/** Dry upland plateau (`+15.0 m` everywhere). */
const dryUplandSampler: RiverRapidsHeightSampler = () => 15.0;

function baseView(overrides: Partial<ViewState> = {}): ViewState {
  return {
    ...emptyViewState(),
    h: 45,
    yaw: 0,
    pitch: -0.25,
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

describe('RiverRapidsPass (?flags=river-rapids, order 369)', () => {
  it('is auto-discovered behind ?flags=river-rapids at unused order PASS_ORDER.clouds + 59 (369)', () => {
    expect(flag).toBe(RIVER_RAPIDS_FLAG);
    expect(RIVER_RAPIDS_PASS_ORDER).toBe(PASS_ORDER.clouds + 59);
    expect(RIVER_RAPIDS_PASS_ORDER).toBe(369);

    const all = [{ id: 'river-rapids', module: localPassModule }] satisfies PassEntry[];
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'river-rapids')).toBe(false);
    expect(
      enabledPasses(all, new Set([RIVER_RAPIDS_FLAG])).some((p) => p.id === 'river-rapids'),
    ).toBe(true);

    const pass = createRiverRapidsPass();
    expect(pass.name).toBe('river-rapids');
    expect(pass.order).toBe(369);
  });

  it('detects narrow bank-flanked channels with warm 0-probe cache, rejects wide open ocean & dry uplands, and excludes O’Neill Option B window strips (even 6 & odd 3 bands)', () => {
    const ring = debugRing();
    const vacuumRing: RingSpec = { ...ring, atmosphere: { ...ring.atmosphere, density: 0 } };
    const wreckedRing: RingSpec = { ...ring, condition: 'wrecked' };

    expect(riverRapidsSkipReason(ring, 50, false)).toBe('inactive');
    expect(riverRapidsSkipReason(null, 50, true)).toBe('inactive');
    expect(riverRapidsSkipReason(vacuumRing, 50, true)).toBe('vacuum');
    expect(riverRapidsSkipReason(wreckedRing, 50, true)).toBe('wrecked');
    expect(riverRapidsSkipReason(ring, 1500, true)).toBe('high-altitude');
    expect(riverRapidsSkipReason(ring, 50, true)).toBe('ok');

    // Wrap-safe delta across s = 0 / C seam.
    expect(wrapDeltaS(ring.circumferenceM - 25, 10, ring.circumferenceM)).toBeCloseTo(-35, 5);
    expect(wrapDeltaS(10, ring.circumferenceM - 25, ring.circumferenceM)).toBeCloseTo(35, 5);

    const out = new Float32Array(RIVER_RAPIDS_MAX_INSTANCES * RIVER_RAPIDS_INSTANCE_FLOATS);
    const cache = new RiverRapidsCellCache();

    // 1. Wide open ocean -> strictly 0 instances (no-channels).
    const oceanRes = packRiverRapidsInto(ring, 0, 0, 40, true, openOceanSampler, cache, out, {
      spawnChance: 1,
    });
    expect(oceanRes.skipReason).toBe('no-channels');
    expect(oceanRes.visibleCount).toBe(0);

    // 2. Dry uplands -> strictly 0 instances (no-channels).
    const dryRes = packRiverRapidsInto(ring, 0, 0, 40, true, dryUplandSampler, cache, out, {
      spawnChance: 1,
    });
    expect(dryRes.skipReason).toBe('no-channels');
    expect(dryRes.visibleCount).toBe(0);

    // 3. Narrow bank-flanked river channel -> populates cleanly; 2nd frame hits cache with 0 probes!
    const cold = packRiverRapidsInto(ring, 0, 0, 40, true, riverChannelSampler, cache, out, {
      spawnChance: 1,
    });
    expect(cold.skipReason).toBe('ok');
    expect(cold.visibleCount).toBeGreaterThan(8);
    expect(cold.cacheHit).toBe(false);
    expect(cold.probesThisFrame).toBeGreaterThan(0);

    const warm = packRiverRapidsInto(ring, 12, 2, 40, true, riverChannelSampler, cache, out, {
      spawnChance: 1,
    });
    expect(warm.skipReason).toBe('ok');
    expect(warm.visibleCount).toBeGreaterThan(8);
    expect(warm.cacheHit).toBe(true);
    expect(warm.probesThisFrame).toBe(0);

    // 4. O'Neill Option B glass window-strip exclusion for even (6), odd (3), and defaulted `oneill-banded-v1`.
    const defB: RingSpec = {
      ...ring,
      radiusM: 3200,
      circumferenceM: 2 * Math.PI * 3200,
      widthM: 24000,
      ends: 'caps',
      generator: 'oneill-banded-v1',
    };
    const optA: RingSpec = { ...defB, generator: 'ring-v1', bands: undefined };
    expect(riverRapidsOneillBandPairCount(ring)).toBe(0);
    expect(riverRapidsOneillBandPairCount(optA)).toBe(0);
    expect(riverRapidsOneillBandPairCount({ ...defB, bands: 1 })).toBe(0);
    expect(riverRapidsOneillBandPairCount({ ...defB, bands: 3 })).toBe(3);
    expect(riverRapidsOneillBandPairCount({ ...defB, bands: 6 })).toBe(3);
    expect(riverRapidsOneillBandPairCount(defB)).toBe(3);

    for (const oneillRing of [{ ...defB, bands: 6 }, { ...defB, bands: 3 }, defB] as RingSpec[]) {
      const circ = oneillRing.circumferenceM;
      // 3L+3W -> 6 alternating strips (1/6 circ each): land at sNorm ~ 1/12, window at sNorm ~ 3/12.
      const landS = circ * (1 / 12);
      const windowS = circ * (3 / 12);
      expect(isRiverRapidsInOneillWindow(oneillRing, landS)).toBe(false);
      expect(isRiverRapidsInOneillWindow(oneillRing, windowS)).toBe(true);
      expect(
        isRiverRapidsPosInOneillWindow(oneillRing, {
          ts0: 2,
          s: windowS - 2 * TILE_BASE_M,
          u: 0,
          h: 0,
        }),
      ).toBe(true);

      const oneillCache = new RiverRapidsCellCache();
      const winRes = packRiverRapidsInto(
        oneillRing,
        windowS,
        0,
        40,
        true,
        riverChannelSampler,
        oneillCache,
        out,
        { gridRadius: 4, spawnChance: 1 },
      );
      expect(winRes.visibleCount).toBe(0);
      expect(winRes.skipReason).toBe('no-channels');

      const landRes = packRiverRapidsInto(
        oneillRing,
        landS,
        0,
        40,
        true,
        riverChannelSampler,
        oneillCache,
        out,
        { gridRadius: 4, spawnChance: 1 },
      );
      expect(landRes.skipReason).toBe('ok');
      expect(landRes.visibleCount).toBeGreaterThan(0);
    }

    // Switching Option A -> defaulted Option B at identical (s, u) invalidates cache cleanly.
    const transCache = new RiverRapidsCellCache();
    const winS = defB.circumferenceM * (3 / 12);
    expect(
      packRiverRapidsInto(optA, winS, 0, 40, true, riverChannelSampler, transCache, out, {
        gridRadius: 4,
        spawnChance: 1,
      }).visibleCount,
    ).toBeGreaterThan(0);
    const transRes = packRiverRapidsInto(
      defB,
      winS,
      0,
      40,
      true,
      riverChannelSampler,
      transCache,
      out,
      { gridRadius: 4, spawnChance: 1 },
    );
    expect(transRes.cacheHit).toBe(false);
    expect(transRes.visibleCount).toBe(0);
  });

  it('composes shader-f16 and f32 WGSL cleanly with Early-Z zero-discard, NaN-safe HDR clamp, cylinderCamRelPos, zero pow(), and zero derivatives', () => {
    const f32Wgsl = buildRiverRapidsShaderWgsl(false);
    const f16Wgsl = buildRiverRapidsShaderWgsl(true);

    expect(RIVER_RAPIDS_HDR_CAP).toBeCloseTo(0.34, 6);
    expect(RIVER_RAPIDS_SHADER_WGSL).toBe(f32Wgsl);
    expect(RIVER_RAPIDS_SHADER_F16_WGSL).toBe(f16Wgsl);
    expect(f32Wgsl).not.toContain('enable f16;');
    expect(f32Wgsl).toContain('alias rrf16 = f32;');
    expect(f16Wgsl).toContain('enable f16;');
    expect(f16Wgsl).toContain('alias rrf16 = f16;');
    expect(f16Wgsl).toContain('alias rrvec4 = vec4<f16>;');

    for (const src of [f32Wgsl, f16Wgsl]) {
      const code = stripWgslComments(src);
      expect(code).toContain('cylinderCamRelPos(');
      expect(code).toContain('RR_HDR_CAP');
      expect(code).toContain('clampRiverRapidHdr(');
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
    const ring = debugRing();
    const { device, destroyed, writeBuffer } = makeMockDevice(true);
    const pass = createRiverRapidsPass({
      heightSampler: riverChannelSampler,
      packOptions: { spawnChance: 1 },
    });
    await pass.init(device, ring);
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
      RIVER_RAPIDS_VERTS_PER_INSTANCE,
      pass.stats.visibleCount,
      0,
      0,
    );

    // 2. Depthless sharedColorPass must fall back to standalone pass with depthReadOnly: true.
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

    // 2b. Zero-allocation reuse of packRiverRapidsInto result & cache.sync stats across frames (#3023).
    const reuseCache = new RiverRapidsCellCache();
    const reuseOut = new Float32Array(RIVER_RAPIDS_MAX_INSTANCES * RIVER_RAPIDS_INSTANCE_FLOATS);
    const rA = packRiverRapidsInto(
      ring,
      0,
      0,
      45,
      true,
      riverChannelSampler,
      reuseCache,
      reuseOut,
      {
        spawnChance: 1,
      },
    );
    const rB = packRiverRapidsInto(
      ring,
      0,
      0,
      45,
      true,
      riverChannelSampler,
      reuseCache,
      reuseOut,
      {
        spawnChance: 1,
      },
    );
    expect(rA).toBe(rB);
    expect(rB.cacheHit).toBe(true);
    expect(rB.probesThisFrame).toBe(0);
    const syncA = reuseCache.sync(ring, riverChannelSampler, 0, 0, 36, 12, 36, 1);
    const syncB = reuseCache.sync(ring, riverChannelSampler, 0, 0, 36, 12, 36, 1);
    expect(syncA).toBe(syncB);

    // 3. Steady-state reducedMotion skips redundant GPU uploads (exact 0 bytes, 0 writeBuffer calls).
    pass.setReducedMotion(true);
    pass.setDebugOverride({ sunDir: [0.85, 0.2, 0.48], sunVisible: 1.0, skyLight: 0.9 });
    pass.encode({ ...ctx1, timeS: 10 });
    writeBuffer.mockClear();
    pass.encode({ ...ctx1, timeS: 50 });
    expect(pass.stats.lastUploadedBytes).toBe(0);
    expect(writeBuffer).not.toHaveBeenCalled();

    // 4. High-altitude fast-skip issues 0 draws and 0 writeBuffer calls.
    writeBuffer.mockClear();
    pass.encode({ ...ctx1, view: baseView({ h: 1800 }) } as unknown as HifiFrameContext);
    expect(pass.stats.drawCalls).toBe(0);
    expect(pass.stats.lastUsedF16).toBe(false);
    expect(pass.stats.lastSkipReason).toBe('high-altitude');
    expect(writeBuffer).not.toHaveBeenCalled();

    pass.destroy();
    expect(pass.usingF16).toBe(false);
    expect(pass.stats.lastUsedF16).toBe(false);
    expect(destroyed).toContain('river-rapids.uniforms');
    expect(destroyed).toContain('river-rapids.instances');
    expect(pass.stats.lastSkipReason).toBe('uninitialized');

    // 5. Async pipeline rejection falls back cleanly to createRenderPipeline.
    const fbMock = makeMockDevice(false, { rejectAsyncPipeline: true });
    expect(deviceHasShaderF16(fbMock.device)).toBe(false);
    expect(deviceHasShaderF16(null)).toBe(false);
    const fbPass = createRiverRapidsPass({
      heightSampler: riverChannelSampler,
      packOptions: { spawnChance: 1 },
    });
    await fbPass.init(fbMock.device, ring);
    expect(fbMock.createRenderPipeline).toHaveBeenCalledTimes(1);
    expect(fbPass.usingF16).toBe(false);
    fbPass.destroy();

    // 6. Mid-init destroy() aborts cleanly without leaking buffers.
    let resolvePipe!: (v: { label: string }) => void;
    const slowDevice = makeMockDevice(false);
    slowDevice.createRenderPipelineAsync.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvePipe = resolve;
        }),
    );
    const pass2 = createRiverRapidsPass();
    const initPromise = pass2.init(slowDevice.device, ring);
    pass2.destroy();
    resolvePipe({ label: 'stale' });
    await initPromise;
    expect(pass2.stats.lastSkipReason).toBe('uninitialized');
    expect(slowDevice.buffers.length).toBe(0);

    // 5. Coalesced hasReadOnlyDepth without standalone views succeeds; malformed standalone skips with 0 writes.
    const pass3 = createRiverRapidsPass({
      heightSampler: riverChannelSampler,
      packOptions: { spawnChance: 1 },
    });
    const m3 = makeMockDevice(true);
    await pass3.init(m3.device, ring);
    const sharedRoEnc = makeMockPassEncoder();
    const cmdEnc3 = { beginRenderPass: vi.fn() };
    pass3.encode({
      encoder: cmdEnc3 as unknown as GPUCommandEncoder,
      frameUniforms,
      width: 1280,
      height: 720,
      timeS: 12,
      ring,
      view: baseView(),
      sharedColorPass: {
        encoder: sharedRoEnc as unknown as GPURenderPassEncoder,
        hasDepth: false,
        hasReadOnlyDepth: true,
      },
    } as unknown as HifiFrameContext);
    expect(pass3.stats.lastCoalesced).toBe(true);
    expect(pass3.stats.drawCalls).toBe(1);
    expect(cmdEnc3.beginRenderPass).not.toHaveBeenCalled();

    m3.writeBuffer.mockClear();
    pass3.encode({
      encoder: {} as unknown as GPUCommandEncoder,
      frameUniforms,
      colorView,
      depthView,
      width: 1280,
      height: 720,
      timeS: 12,
      ring,
      view: baseView(),
    } as unknown as HifiFrameContext);
    expect(pass3.stats.lastSkipReason).toBe('uninitialized');
    expect(m3.writeBuffer).not.toHaveBeenCalled();
    pass3.destroy();
  });
});
