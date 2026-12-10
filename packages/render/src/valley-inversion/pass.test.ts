import { readFileSync } from 'node:fs';
import { emptyViewState, PASS_ORDER, type RingSpec, type ViewState } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import * as localPassModule from './pass.ts';
import {
  buildValleyInversionShaderWgsl,
  createValleyInversionPass,
  flag,
  VALLEY_INVERSION_PASS_ORDER,
  VALLEY_INVERSION_SHADER_F16_WGSL,
  VALLEY_INVERSION_SHADER_WGSL,
} from './pass.ts';
import {
  isValleyInversionInOneillWindow,
  isValleyInversionPosInOneillWindow,
  packValleyInversionInto,
  VALLEY_INVERSION_FLAG,
  VALLEY_INVERSION_INSTANCE_FLOATS,
  VALLEY_INVERSION_MAX_INSTANCES,
  VALLEY_INVERSION_VERTS_PER_INSTANCE,
  ValleyInversionCellCache,
  type ValleyInversionHeightSampler,
  valleyInversionOneillBandPairCount,
  valleyInversionSkipReason,
  valleyInversionTwilightStrength,
  wrapDeltaS,
  wrapValleyInversionAbsS,
} from './placement.ts';

/** Smooth enclosed parabolic inland mountain valley (floor 60 m at u=0, ridges 200 m at |u|>=125 m). */
const inlandValleySampler: ValleyInversionHeightSampler = (_ring, _s, u) =>
  60 + Math.min(140, u * u * 0.009);

/** Flat coastal plain (30 m everywhere, 0 m relief): must produce 0 valley basins. */
const flatPlainSampler: ValleyInversionHeightSampler = () => 30;

/** Open ocean (-10 m everywhere): must produce 0 valley basins. */
const openOceanSampler: ValleyInversionHeightSampler = () => -10;

function baseView(overrides: Partial<ViewState> = {}): ViewState {
  return {
    ...emptyViewState(),
    h: 185,
    yaw: 0,
    pitch: -0.16,
    fovRad: 1.15,
    timeS: 12,
    ...overrides,
  };
}

function makeMockDevice(useF16 = true) {
  const destroyed: string[] = [];
  const buffers: Array<{ label: string; destroy: ReturnType<typeof vi.fn> }> = [];
  const writeBuffer = vi.fn();
  const createRenderPipelineAsync = vi.fn(async (desc: GPURenderPipelineDescriptor) => ({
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
    createRenderPipeline: vi.fn((desc: GPURenderPipelineDescriptor) => ({
      label: desc.label ?? 'pipe',
    })),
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
  return { device, destroyed, buffers, writeBuffer, createRenderPipelineAsync };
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

describe('ValleyInversionPass (?flags=valley-inversion, order 378)', () => {
  it('is auto-discovered behind ?flags=valley-inversion at unused order PASS_ORDER.clouds + 68 (378)', () => {
    expect(flag).toBe(VALLEY_INVERSION_FLAG);
    expect(VALLEY_INVERSION_PASS_ORDER).toBe(PASS_ORDER.clouds + 68);
    expect(VALLEY_INVERSION_PASS_ORDER).toBe(378);

    const all = [{ id: 'valley-inversion', module: localPassModule }] satisfies PassEntry[];
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'valley-inversion')).toBe(false);
    expect(
      enabledPasses(all, new Set([VALLEY_INVERSION_FLAG])).some((p) => p.id === 'valley-inversion'),
    ).toBe(true);

    const pass = createValleyInversionPass();
    expect(pass.name).toBe('valley-inversion');
    expect(pass.order).toBe(378);
  });

  it('enforces all fast-skip gates, detects enclosed inland valley basins with warm 0-probe cache, rejects oceans & flat plains, and excludes O’Neill Option B windows (even 6 & odd 3 bands, center & span edge)', () => {
    const ring: RingSpec = { ...debugRing(), generator: 'karst-towers-v1' };
    const desertRing: RingSpec = { ...ring, generator: 'desert-dunes-v1' };
    const mesaRing: RingSpec = { ...ring, generator: 'mesa-buttes-v1' };
    const vacuumRing: RingSpec = { ...ring, atmosphere: { ...ring.atmosphere, density: 0 } };
    const wreckedRing: RingSpec = { ...ring, condition: 'wrecked' };

    expect(valleyInversionSkipReason(ring, 0.1, 180, false)).toBe('inactive');
    expect(valleyInversionSkipReason(null, 0.1, 180, true)).toBe('inactive');
    expect(valleyInversionSkipReason(vacuumRing, 0.1, 180, true)).toBe('vacuum');
    expect(valleyInversionSkipReason(wreckedRing, 0.1, 180, true)).toBe('wrecked');
    expect(valleyInversionSkipReason(desertRing, 0.1, 180, true)).toBe('arid');
    expect(valleyInversionSkipReason(mesaRing, 0.1, 180, true)).toBe('arid');
    expect(valleyInversionSkipReason(ring, 0.5, 180, true)).toBe('high-sun');
    expect(valleyInversionSkipReason(ring, -0.12, 180, true)).toBe('deep-night');
    expect(valleyInversionSkipReason(ring, 0.1, 2600, true)).toBe('high-altitude');
    expect(valleyInversionSkipReason(ring, 0.1, 180, true)).toBe('ok');

    expect(valleyInversionTwilightStrength(0.1)).toBeGreaterThan(0.9);
    expect(valleyInversionTwilightStrength(0.35)).toBe(0);
    expect(valleyInversionTwilightStrength(-0.08)).toBe(0);

    // Wrap-safe delta across s = 0 / C seam.
    expect(wrapDeltaS(ring.circumferenceM - 30, 15, ring.circumferenceM)).toBeCloseTo(-45, 5);

    const out = new Float32Array(VALLEY_INVERSION_MAX_INSTANCES * VALLEY_INVERSION_INSTANCE_FLOATS);
    const cache = new ValleyInversionCellCache();

    // 1. Flat plain & open ocean -> strictly 0 basins (no-basins).
    const plainRes = packValleyInversionInto(
      ring,
      0,
      0,
      180,
      0.1,
      true,
      flatPlainSampler,
      cache,
      out,
      { spawnChance: 1 },
    );
    expect(plainRes.skipReason).toBe('no-basins');
    expect(plainRes.visibleCount).toBe(0);

    const oceanRes = packValleyInversionInto(
      ring,
      0,
      0,
      180,
      0.1,
      true,
      openOceanSampler,
      cache,
      out,
      { spawnChance: 1 },
    );
    expect(oceanRes.skipReason).toBe('no-basins');
    expect(oceanRes.visibleCount).toBe(0);

    // 2. Enclosed inland valley -> populates cleanly; 2nd frame hits warm cache with 0 probes!
    const cold = packValleyInversionInto(
      ring,
      0,
      0,
      180,
      0.1,
      true,
      inlandValleySampler,
      cache,
      out,
      { spawnChance: 1 },
    );
    expect(cold.skipReason).toBe('ok');
    expect(cold.visibleCount).toBeGreaterThan(8);
    expect(cold.cacheHit).toBe(false);
    expect(cold.probesThisFrame).toBeGreaterThan(0);

    const warm = packValleyInversionInto(
      ring,
      18,
      4,
      180,
      0.1,
      true,
      inlandValleySampler,
      cache,
      out,
      { spawnChance: 1 },
    );
    expect(warm).toBe(cold);
    expect(warm.skipReason).toBe('ok');
    expect(warm.visibleCount).toBeGreaterThan(8);
    expect(warm.cacheHit).toBe(true);
    expect(warm.probesThisFrame).toBe(0);

    const syncA = cache.sync(ring, inlandValleySampler, 0, 0, 120, 4, 140, 1);
    const syncB = cache.sync(ring, inlandValleySampler, 0, 0, 120, 4, 140, 1);
    expect(syncB).toBe(syncA);
    expect(syncB.cacheHit).toBe(true);
    expect(syncB.probes).toBe(0);

    // 3. O'Neill Option B glass window-strip exclusion for BOTH even (6) and odd (3) bands (center & span edges).
    for (const bands of [6, 3]) {
      const oneillRing: RingSpec = {
        ...ring,
        radiusM: 3200,
        circumferenceM: 2 * Math.PI * 3200,
        widthM: 24000,
        ends: 'caps',
        bands,
      };
      const circ = oneillRing.circumferenceM;
      const landS = circ * (1 / 12);
      const windowS = circ * (3 / 12);
      // Land edge right next to window boundary (1/6 circ) must be excluded when halfSpanM reaches window!
      const nearBoundaryS = circ * (1 / 6) - 60;
      expect(isValleyInversionInOneillWindow(oneillRing, landS, 120)).toBe(false);
      expect(isValleyInversionInOneillWindow(oneillRing, windowS, 120)).toBe(true);
      expect(isValleyInversionInOneillWindow(oneillRing, nearBoundaryS, 120)).toBe(true);

      const oneillCache = new ValleyInversionCellCache();
      const winRes = packValleyInversionInto(
        oneillRing,
        windowS,
        0,
        180,
        0.1,
        true,
        inlandValleySampler,
        oneillCache,
        out,
        { gridRadius: 3, spawnChance: 1 },
      );
      expect(winRes.visibleCount).toBe(0);
      expect(winRes.skipReason).toBe('no-basins');

      const landRes = packValleyInversionInto(
        oneillRing,
        landS,
        0,
        180,
        0.1,
        true,
        inlandValleySampler,
        oneillCache,
        out,
        { gridRadius: 3, spawnChance: 1 },
      );
      expect(landRes.skipReason).toBe('ok');
      expect(landRes.visibleCount).toBeGreaterThan(0);
    }
  });

  it('composes shader-f16 and f32 WGSL cleanly with cylinderCamRelPos, zero pow(), and zero derivatives', () => {
    const f32Wgsl = buildValleyInversionShaderWgsl(false);
    const f16Wgsl = buildValleyInversionShaderWgsl(true);

    expect(VALLEY_INVERSION_SHADER_WGSL).toBe(f32Wgsl);
    expect(VALLEY_INVERSION_SHADER_F16_WGSL).toBe(f16Wgsl);
    const rawWgsl = readFileSync(new URL('./valley-inversion.wgsl', import.meta.url), 'utf8');
    expect(rawWgsl).not.toMatch(/\bdiscard\b/);
    expect(rawWgsl).toContain('fn clampValleyInversionHdr(');
    expect(rawWgsl).not.toMatch(/\b([a-zA-Z_]\w*)\s*==\s*\1\b/);
    expect(f32Wgsl).not.toContain('enable f16;');
    expect(f32Wgsl).toContain('alias vif16 = f32;');
    expect(f16Wgsl).toContain('enable f16;');
    expect(f16Wgsl).toContain('alias vif16 = f16;');
    expect(f16Wgsl).toContain('alias vivec4 = vec4<f16>;');
    expect(f32Wgsl).toContain('cylinderCamRelPos(');
    expect(f32Wgsl).not.toMatch(/\bpow\s*\(/);
    expect(f32Wgsl).not.toMatch(/\b(dpdx|dpdy|fwidth)\s*\(/);
  });

  it('coalesces into depth-attached sharedColorPass with HiFi-TAA internal viewport, falls back cleanly when depthless, skips with 0 writeBuffer calls, and handles mid-init destroy()', async () => {
    const ring: RingSpec = { ...debugRing(), generator: 'karst-towers-v1' };
    const { device, destroyed, writeBuffer } = makeMockDevice(true);
    const pass = createValleyInversionPass({
      heightSampler: inlandValleySampler,
      packOptions: { spawnChance: 1 },
    });
    pass.setDebugOverride({
      sunDir: [Math.cos(0.1), 0, Math.sin(0.1)],
      sunVisible: 1,
      skyLight: 0.9,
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
    expect(pass.stats.drawCalls).toBe(1);
    expect(pass.stats.visibleCount).toBeGreaterThan(0);
    expect(pass.stats.lastCoalesced).toBe(true);
    expect(cmdEnc1.beginRenderPass).not.toHaveBeenCalled();
    expect(sharedEnc1.setViewport).toHaveBeenCalledWith(0, 0, 640, 360, 0, 1);
    expect(sharedEnc1.setScissorRect).toHaveBeenCalledWith(0, 0, 640, 360);
    expect(sharedEnc1.draw).toHaveBeenCalledWith(
      VALLEY_INVERSION_VERTS_PER_INSTANCE,
      pass.stats.visibleCount,
      0,
      0,
    );

    // 2. Depthless sharedColorPass falls back to standalone pass with depthReadOnly: true & 5-arg viewport.
    const fallbackEnc = makeMockPassEncoder();
    const standaloneDescs: GPURenderPassDescriptor[] = [];
    const cmdEnc2 = {
      beginRenderPass: vi.fn((desc: GPURenderPassDescriptor) => {
        standaloneDescs.push(desc);
        return fallbackEnc;
      }),
    };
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

    // Repeat standalone pass & verify descriptor object reuse + nested try/finally cleanup on draw throw.
    const throwingEnc = makeMockPassEncoder();
    throwingEnc.draw.mockImplementation(() => {
      throw new Error('boom');
    });
    const cmdEnc3 = {
      beginRenderPass: vi.fn((desc: GPURenderPassDescriptor) => {
        standaloneDescs.push(desc);
        return throwingEnc;
      }),
    };
    expect(() =>
      pass.encode({ ...ctx2, encoder: cmdEnc3 as unknown as GPUCommandEncoder }),
    ).toThrow('boom');
    expect(standaloneDescs[0]).toBe(standaloneDescs[1]);
    expect(throwingEnc.end).toHaveBeenCalledTimes(1);
    expect(
      (standaloneDescs[0]?.colorAttachments as GPURenderPassColorAttachment[])?.[0]?.view,
    ).toBeUndefined();
    expect(standaloneDescs[0]?.depthStencilAttachment?.view).toBeUndefined();

    // 3. Arid desert world & midday high-sun fast-skip with 0 draws and 0 writeBuffer calls.
    writeBuffer.mockClear();
    pass.encode({
      ...ctx1,
      ring: { ...ring, generator: 'desert-dunes-v1' },
    } as unknown as HifiFrameContext);
    expect(pass.stats.drawCalls).toBe(0);
    expect(pass.stats.lastSkipReason).toBe('arid');
    expect(writeBuffer).not.toHaveBeenCalled();

    pass.setDebugOverride({ sunDir: [Math.cos(0.75), 0, Math.sin(0.75)] });
    pass.encode(ctx1);
    expect(pass.stats.drawCalls).toBe(0);
    expect(pass.stats.lastSkipReason).toBe('high-sun');
    expect(writeBuffer).not.toHaveBeenCalled();

    pass.destroy();
    expect(destroyed).toContain('valley-inversion.uniforms');
    expect(destroyed).toContain('valley-inversion.instances');
    expect(pass.stats.lastSkipReason).toBe('uninitialized');

    // 4. Mid-init destroy() aborts cleanly without leaking buffers.
    let resolvePipe!: (v: { label: string }) => void;
    const slowDevice = makeMockDevice(false);
    slowDevice.createRenderPipelineAsync.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvePipe = resolve;
        }),
    );
    const pass2 = createValleyInversionPass();
    const initPromise = pass2.init(slowDevice.device, ring);
    pass2.destroy();
    resolvePipe({ label: 'stale' });
    await initPromise;
    expect(pass2.stats.lastSkipReason).toBe('uninitialized');
    expect(slowDevice.buffers.length).toBe(0);
  });

  it('guards missing standalone encoder/colorView before queue.writeBuffer and rejects post-destroy encode()', async () => {
    const ring: RingSpec = { ...debugRing(), generator: 'karst-towers-v1' };
    const { device, writeBuffer } = makeMockDevice(true);
    const pass = createValleyInversionPass({
      heightSampler: inlandValleySampler,
      packOptions: { spawnChance: 1 },
    });
    pass.setDebugOverride({
      sunDir: [Math.cos(0.1), 0, Math.sin(0.1)],
      sunVisible: 1,
      skyLight: 0.9,
    });
    await pass.init(device, ring);

    const baseCtx = {
      encoder: {} as unknown as GPUCommandEncoder,
      colorView: { label: 'color' } as unknown as GPUTextureView,
      depthView: { label: 'depth' } as unknown as GPUTextureView,
      frameUniforms: { label: 'frameUniforms' } as unknown as GPUBuffer,
      width: 1280,
      height: 720,
      timeS: 12,
      ring,
      view: baseView(),
    } as unknown as HifiFrameContext;

    pass.encode(baseCtx);
    pass.encode({
      ...baseCtx,
      colorView: undefined as unknown as GPUTextureView,
      encoder: { beginRenderPass: vi.fn() } as unknown as GPUCommandEncoder,
    });
    expect(writeBuffer).not.toHaveBeenCalled();
    expect(pass.stats.lastSkipReason).toBe('uninitialized');

    pass.destroy();
    pass.encode({
      ...baseCtx,
      encoder: {
        beginRenderPass: vi.fn(() => makeMockPassEncoder()),
      } as unknown as GPUCommandEncoder,
    });
    expect(writeBuffer).not.toHaveBeenCalled();
    expect(pass.stats.lastSkipReason).toBe('uninitialized');
  });

  it('normalizes Option B pairs, wraps extreme ts0 = 1e305, falls back f16 -> f32, supports viewless read-only-depth coalescing, and deduplicates steady-state GPU uploads to 0 bytes', async () => {
    expect(valleyInversionOneillBandPairCount({ ends: 'rim', bands: 6 })).toBe(0);
    expect(valleyInversionOneillBandPairCount({ ends: 'caps', bands: 1 })).toBe(0);
    expect(valleyInversionOneillBandPairCount({ ends: 'caps', bands: 3 })).toBe(3);
    expect(valleyInversionOneillBandPairCount({ ends: 'caps', bands: 6 })).toBe(3);
    expect(valleyInversionOneillBandPairCount({ ends: 'caps', bands: 100 })).toBe(12);
    expect(
      valleyInversionOneillBandPairCount({ ends: 'caps', generator: '  Oneill-Banded-V1 ' }),
    ).toBe(3);
    expect(
      valleyInversionOneillBandPairCount({ ends: 'caps', bands: 1, generator: 'oneill-banded-v1' }),
    ).toBe(0);

    const defaultedCyl: RingSpec = {
      ...debugRing(),
      ends: 'caps',
      bands: undefined,
      generator: '  oneill-banded-v1 ',
      radiusM: 3200,
      circumferenceM: 2 * Math.PI * 3200,
      widthM: 24000,
    };
    expect(
      isValleyInversionInOneillWindow(defaultedCyl, defaultedCyl.circumferenceM * (3 / 12), 100),
    ).toBe(true);
    expect(
      isValleyInversionInOneillWindow(defaultedCyl, defaultedCyl.circumferenceM * (1 / 12), 100),
    ).toBe(false);

    const wrappedExtreme = wrapValleyInversionAbsS({ ts0: 1e305, s: 12.5 }, 20_480);
    expect(Number.isFinite(wrappedExtreme)).toBe(true);
    expect(wrappedExtreme).toBeGreaterThanOrEqual(0);
    expect(wrappedExtreme).toBeLessThan(20_480);
    expect(
      typeof isValleyInversionPosInOneillWindow(defaultedCyl, { ts0: 1e305, s: 12.5 }, 80),
    ).toBe('boolean');

    // shader-f16 -> f32 compile fallback when f16 pipeline compilation rejects.
    const mock = makeMockDevice(true);
    let attempts = 0;
    const fallbackDevice = {
      ...mock.device,
      createRenderPipeline: undefined,
      createRenderPipelineAsync: vi.fn(async (desc: GPURenderPipelineDescriptor) => {
        attempts++;
        if (attempts === 1) throw new Error('f16 unsupported');
        return { label: desc.label ?? 'f32-pipe' };
      }),
    } as unknown as GPUDevice;

    const ring: RingSpec = { ...debugRing(), generator: 'karst-towers-v1' };
    const pass = createValleyInversionPass({
      reducedMotion: true,
      heightSampler: inlandValleySampler,
      packOptions: { spawnChance: 1 },
    });
    pass.setDebugOverride({
      sunDir: [Math.cos(0.1), 0, Math.sin(0.1)],
      sunVisible: 1,
      skyLight: 0.9,
    });
    await pass.init(fallbackDevice, ring);
    expect(pass.stats.usedF16).toBe(false);
    expect(attempts).toBe(2);

    // Coalescing with hasReadOnlyDepth: true succeeds even without colorView, depthView, or ctx.encoder!
    const sharedEnc = makeMockPassEncoder();
    const roCtx = {
      frameUniforms: { label: 'frameUniforms' } as unknown as GPUBuffer,
      width: 1280,
      height: 720,
      timeS: 10,
      ring,
      view: baseView({ timeS: 10 }),
      sharedColorPass: {
        encoder: sharedEnc as unknown as GPURenderPassEncoder,
        hasDepth: false,
        hasReadOnlyDepth: true,
      },
    } as unknown as HifiFrameContext;

    pass.encode(roCtx);
    expect(pass.stats.drawCalls).toBe(1);
    expect(pass.stats.lastCoalesced).toBe(true);
    expect(pass.stats.lastUploadedBytes).toBeGreaterThan(0);
    const writesAfterFirst = mock.writeBuffer.mock.calls.length;

    // Repeated steady-state reducedMotion frame uploads 0 bytes even across large timeS jump.
    pass.encode({ ...roCtx, timeS: 999, view: baseView({ timeS: 999 }) });
    expect(pass.stats.drawCalls).toBe(1);
    expect(pass.stats.lastUploadedBytes).toBe(0);
    expect(mock.writeBuffer.mock.calls.length).toBe(writesAfterFirst);
    pass.destroy();
  });
});
