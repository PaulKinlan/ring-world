import { readFileSync } from 'node:fs';
import { emptyViewState, PASS_ORDER, type RingSpec, type ViewState } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import * as localPassModule from './pass.ts';
import {
  buildSaltMirageShaderWgsl,
  createSaltMiragePass,
  flag,
  SALT_MIRAGE_PASS_ORDER,
  SALT_MIRAGE_SHADER_F16_WGSL,
  SALT_MIRAGE_SHADER_WGSL,
} from './pass.ts';
import {
  createPackSaltMirageResult,
  isSaltMirageInOneillWindow,
  isSaltMiragePosInOneillWindow,
  packSaltMirageInto,
  SALT_MIRAGE_FLAG,
  SALT_MIRAGE_INSTANCE_FLOATS,
  SALT_MIRAGE_MAX_INSTANCES,
  SALT_MIRAGE_VERTS_PER_INSTANCE,
  SaltMirageCellCache,
  type SaltMirageHeightSampler,
  saltMirageBiomeMode,
  saltMirageOneillBandPairCount,
  saltMirageSkipReason,
  wrapDeltaS,
  wrapSaltMirageAbsS,
} from './placement.ts';

/** Flat dry Salar salt pan (h = +1.2 m everywhere, slope = 0). */
const flatSalarSampler: SaltMirageHeightSampler = () => 1.2;

/** Steep rugged mountain range (slope = 0.65 > 0.14): must produce 0 mirage pools. */
const steepHillsSampler: SaltMirageHeightSampler = (_ring, s, u) => 50 + s * 0.45 + u * 0.45;

/** Open ocean (h = -4.0 m < 0.2 m): must produce 0 mirage pools. */
const openOceanSampler: SaltMirageHeightSampler = () => -4.0;

function baseView(overrides: Partial<ViewState> = {}): ViewState {
  return {
    ...emptyViewState(),
    h: 14,
    yaw: 0,
    pitch: -0.05,
    fovRad: 1.15,
    timeS: 10,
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

describe('SaltMiragePass (?flags=salt-mirage, order 381)', () => {
  it('is auto-discovered behind ?flags=salt-mirage at unused order PASS_ORDER.clouds + 71 (381)', () => {
    expect(flag).toBe(SALT_MIRAGE_FLAG);
    expect(SALT_MIRAGE_PASS_ORDER).toBe(PASS_ORDER.clouds + 71);
    expect(SALT_MIRAGE_PASS_ORDER).toBe(381);

    const all = [{ id: 'salt-mirage', module: localPassModule }] satisfies PassEntry[];
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'salt-mirage')).toBe(false);
    expect(
      enabledPasses(all, new Set([SALT_MIRAGE_FLAG])).some((p) => p.id === 'salt-mirage'),
    ).toBe(true);

    const pass = createSaltMiragePass();
    expect(pass.name).toBe('salt-mirage');
    expect(pass.order).toBe(381);
  });

  it('enforces generator gating, detects flat dry basins with warm 0-probe cell & AGL cache, rejects steep hills & oceans, and excludes O’Neill Option B windows (even 6 & odd 3 bands)', () => {
    const base = debugRing();
    const salarRing: RingSpec = { ...base, generator: 'salt-flats-v1' };
    const desertRing: RingSpec = { ...base, generator: 'desert-dunes-v1' };
    const mesaRing: RingSpec = { ...base, generator: 'mesa-buttes-v1' };
    const badlandsRing: RingSpec = { ...base, generator: 'badlands-hoodoos-v1' };
    const glacialRing: RingSpec = { ...base, generator: 'glacial-icecap-v1' };
    const glacialLagoonRing: RingSpec = { ...base, generator: 'glacial-lagoons-v1' };
    const fjordRing: RingSpec = { ...base, generator: 'alpine-fjord-v1' };
    const atollRing: RingSpec = { ...base, generator: 'coral-atoll-v1' };
    const deltaRing: RingSpec = { ...base, generator: 'braided-delta-v1' };
    const tepuiRing: RingSpec = { ...base, generator: 'cloud-forest-v1' };

    expect(saltMirageBiomeMode(badlandsRing)).toBe('mirage-rich');
    expect(saltMirageBiomeMode(glacialLagoonRing)).toBe('non-arid');
    const vacuumRing: RingSpec = {
      ...salarRing,
      atmosphere: { ...salarRing.atmosphere, density: 0 },
    };
    const wreckedRing: RingSpec = { ...salarRing, condition: 'wrecked' };

    expect(saltMirageBiomeMode(salarRing)).toBe('mirage-rich');
    expect(saltMirageBiomeMode(desertRing)).toBe('mirage-rich');
    expect(saltMirageBiomeMode(mesaRing)).toBe('mirage-rich');
    expect(saltMirageBiomeMode(glacialRing)).toBe('non-arid');
    expect(saltMirageBiomeMode(fjordRing)).toBe('non-arid');
    expect(saltMirageBiomeMode(atollRing)).toBe('non-arid');
    expect(saltMirageBiomeMode(deltaRing)).toBe('non-arid');
    expect(saltMirageBiomeMode(tepuiRing)).toBe('non-arid');

    expect(saltMirageSkipReason(salarRing, 0.65, 1, 20, false)).toBe('inactive');
    expect(saltMirageSkipReason(null, 0.65, 1, 20, true)).toBe('inactive');
    expect(saltMirageSkipReason(vacuumRing, 0.65, 1, 20, true)).toBe('vacuum');
    expect(saltMirageSkipReason(wreckedRing, 0.65, 1, 20, true)).toBe('wrecked');
    expect(saltMirageSkipReason(glacialRing, 0.65, 1, 20, true)).toBe('non-arid');
    expect(saltMirageSkipReason(atollRing, 0.65, 1, 20, true)).toBe('non-arid');
    expect(saltMirageSkipReason(tepuiRing, 0.65, 1, 20, true)).toBe('non-arid');
    expect(saltMirageSkipReason(salarRing, 0.12, 1, 20, true)).toBe('low-sun');
    expect(saltMirageSkipReason(salarRing, 0.65, 0.05, 20, true)).toBe('low-sun');
    expect(saltMirageSkipReason(salarRing, 0.65, 1, 200, true)).toBe('high-altitude');
    expect(saltMirageSkipReason(salarRing, 0.65, 1, 20, true)).toBe('ok');

    expect(wrapDeltaS(salarRing.circumferenceM - 20, 15, salarRing.circumferenceM)).toBeCloseTo(
      -35,
      5,
    );

    const out = new Float32Array(SALT_MIRAGE_MAX_INSTANCES * SALT_MIRAGE_INSTANCE_FLOATS);
    const cache = new SaltMirageCellCache();

    // 1. Steep hills & open ocean -> strictly 0 mirage pools (no-flats).
    const hillRes = packSaltMirageInto(
      salarRing,
      0,
      0,
      70,
      0.65,
      1,
      true,
      steepHillsSampler,
      cache,
      out,
      { spawnChance: 1 },
    );
    expect(hillRes.skipReason).toBe('no-flats');
    expect(hillRes.visibleCount).toBe(0);

    const oceanRes = packSaltMirageInto(
      salarRing,
      0,
      0,
      14,
      0.65,
      1,
      true,
      openOceanSampler,
      cache,
      out,
      { spawnChance: 1 },
    );
    expect(oceanRes.skipReason).toBe('no-flats');
    expect(oceanRes.visibleCount).toBe(0);

    // 2. Flat dry Salar pan -> populates cleanly; 2nd frame hits warm 0-probe cell & AGL cache!
    const cold = packSaltMirageInto(
      salarRing,
      0,
      0,
      14,
      0.65,
      1,
      true,
      flatSalarSampler,
      cache,
      out,
      { spawnChance: 1 },
    );
    expect(cold.skipReason).toBe('ok');
    expect(cold.visibleCount).toBeGreaterThan(20);
    expect(cold.cacheHit).toBe(false);
    expect(cold.probesThisFrame).toBeGreaterThan(0);

    const warm = packSaltMirageInto(
      salarRing,
      4,
      2,
      14,
      0.65,
      1,
      true,
      flatSalarSampler,
      cache,
      out,
      { spawnChance: 1 },
    );
    expect(warm.skipReason).toBe('ok');
    expect(warm.visibleCount).toBeGreaterThan(20);
    expect(warm.cacheHit).toBe(true);
    expect(warm.probesThisFrame).toBe(0);

    // 3. O'Neill Option B glass window-strip exclusion for BOTH even (6) and odd (3) bands (center & span edges).
    for (const bands of [6, 3]) {
      const oneillRing: RingSpec = {
        ...salarRing,
        radiusM: 3200,
        circumferenceM: 2 * Math.PI * 3200,
        widthM: 24000,
        ends: 'caps',
        bands,
      };
      const circ = oneillRing.circumferenceM;
      const landS = circ * (1 / 12);
      const windowS = circ * (3 / 12);
      const nearBoundaryS = circ * (1 / 6) - 40;
      expect(isSaltMirageInOneillWindow(oneillRing, landS, 70)).toBe(false);
      expect(isSaltMirageInOneillWindow(oneillRing, windowS, 70)).toBe(true);
      expect(isSaltMirageInOneillWindow(oneillRing, nearBoundaryS, 70)).toBe(true);

      const oneillCache = new SaltMirageCellCache();
      const winRes = packSaltMirageInto(
        oneillRing,
        windowS,
        0,
        14,
        0.65,
        1,
        true,
        flatSalarSampler,
        oneillCache,
        out,
        { gridRadius: 4, spawnChance: 1 },
      );
      expect(winRes.visibleCount).toBe(0);
      expect(winRes.skipReason).toBe('no-flats');

      const landRes = packSaltMirageInto(
        oneillRing,
        landS,
        0,
        14,
        0.65,
        1,
        true,
        flatSalarSampler,
        oneillCache,
        out,
        { gridRadius: 4, spawnChance: 1 },
      );
      expect(landRes.skipReason).toBe('ok');
      expect(landRes.visibleCount).toBeGreaterThan(0);
    }
  });

  it('composes shader-f16 and f32 WGSL cleanly with cylinderCamRelPos, zero pow(), and zero derivatives', () => {
    const f32Wgsl = buildSaltMirageShaderWgsl(false);
    const f16Wgsl = buildSaltMirageShaderWgsl(true);

    expect(SALT_MIRAGE_SHADER_WGSL).toBe(f32Wgsl);
    expect(SALT_MIRAGE_SHADER_F16_WGSL).toBe(f16Wgsl);
    const rawWgsl = readFileSync(new URL('./salt-mirage.wgsl', import.meta.url), 'utf8');
    expect(rawWgsl).not.toMatch(/\bdiscard\b/);
    expect(rawWgsl).toContain('fn clampSaltMirageHdr(');
    expect(rawWgsl).not.toMatch(/\b([a-zA-Z_]\w*)\s*==\s*\1\b/);
    expect(f32Wgsl).not.toContain('enable f16;');
    expect(f32Wgsl).toContain('alias smf16 = f32;');
    expect(f16Wgsl).toContain('enable f16;');
    expect(f16Wgsl).toContain('alias smf16 = f16;');
    expect(f16Wgsl).toContain('alias smvec4 = vec4<f16>;');
    expect(f32Wgsl).toContain('cylinderCamRelPos(');
    expect(f32Wgsl).not.toMatch(/\bpow\s*\(/);
    expect(f32Wgsl).not.toMatch(/\b(dpdx|dpdy|fwidth)\s*\(/);
  });

  it('coalesces into depth-attached sharedColorPass with HiFi-TAA internal viewport, falls back cleanly when depthless, skips with 0 writeBuffer calls, and handles mid-init destroy()', async () => {
    const ring: RingSpec = { ...debugRing(), generator: 'salt-flats-v1' };
    const { device, destroyed, writeBuffer } = makeMockDevice(true);
    const pass = createSaltMiragePass({
      heightSampler: flatSalarSampler,
      packOptions: { spawnChance: 1 },
    });
    pass.setDebugOverride({ sunDir: [0.75, 0, 0.66], sunVisible: 1, skyLight: 0.95 });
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
      timeS: 10,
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
      SALT_MIRAGE_VERTS_PER_INSTANCE,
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

    // Zero-alloc resultOut object reuse across ok and skip paths.
    const reuseOut = createPackSaltMirageResult();
    const reuseCache = new SaltMirageCellCache();
    const reuseBuf = new Float32Array(SALT_MIRAGE_MAX_INSTANCES * SALT_MIRAGE_INSTANCE_FLOATS);
    const okRes = packSaltMirageInto(
      ring,
      0,
      0,
      14,
      0.65,
      1,
      true,
      flatSalarSampler,
      reuseCache,
      reuseBuf,
      { spawnChance: 1 },
      reuseOut,
    );
    expect(okRes).toBe(reuseOut);
    expect(okRes.skipReason).toBe('ok');
    const skipRes = packSaltMirageInto(
      { ...ring, generator: 'glacial-icecap-v1' },
      0,
      0,
      14,
      0.65,
      1,
      true,
      flatSalarSampler,
      reuseCache,
      reuseBuf,
      { spawnChance: 1 },
      reuseOut,
    );
    expect(skipRes).toBe(reuseOut);
    expect(skipRes.skipReason).toBe('non-arid');

    // 3. Non-arid glacier world & high-altitude (> 160 m AGL) skip with 0 draws and 0 writeBuffer calls.
    writeBuffer.mockClear();
    pass.encode({
      ...ctx1,
      ring: { ...ring, generator: 'glacial-icecap-v1' },
    } as unknown as HifiFrameContext);
    expect(pass.stats.drawCalls).toBe(0);
    expect(pass.stats.lastSkipReason).toBe('non-arid');
    expect(writeBuffer).not.toHaveBeenCalled();

    pass.encode({ ...ctx1, view: baseView({ h: 240 }) } as unknown as HifiFrameContext);
    expect(pass.stats.drawCalls).toBe(0);
    expect(pass.stats.lastSkipReason).toBe('high-altitude');
    expect(writeBuffer).not.toHaveBeenCalled();

    pass.destroy();
    expect(destroyed).toContain('salt-mirage.uniforms');
    expect(destroyed).toContain('salt-mirage.instances');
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
    const pass2 = createSaltMiragePass();
    const initPromise = pass2.init(slowDevice.device, ring);
    pass2.destroy();
    resolvePipe({ label: 'stale' });
    await initPromise;
    expect(pass2.stats.lastSkipReason).toBe('uninitialized');
    expect(slowDevice.buffers.length).toBe(0);
  });

  it('normalizes Option B pairs, wraps extreme ts0 = 1e305, falls back f16 -> f32, supports viewless read-only-depth coalescing, and deduplicates steady-state GPU uploads to 0 bytes', async () => {
    expect(saltMirageOneillBandPairCount({ ends: 'rim', bands: 6 })).toBe(0);
    expect(saltMirageOneillBandPairCount({ ends: 'caps', bands: 1 })).toBe(0);
    expect(saltMirageOneillBandPairCount({ ends: 'caps', bands: 3 })).toBe(3);
    expect(saltMirageOneillBandPairCount({ ends: 'caps', bands: 6 })).toBe(3);
    expect(saltMirageOneillBandPairCount({ ends: 'caps', bands: 100 })).toBe(12);
    expect(saltMirageOneillBandPairCount({ ends: 'caps', generator: '  Oneill-Banded-V1 ' })).toBe(
      3,
    );
    expect(
      saltMirageOneillBandPairCount({ ends: 'caps', bands: 1, generator: 'oneill-banded-v1' }),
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
      isSaltMirageInOneillWindow(defaultedCyl, defaultedCyl.circumferenceM * (3 / 12), 70),
    ).toBe(true);
    expect(
      isSaltMirageInOneillWindow(defaultedCyl, defaultedCyl.circumferenceM * (1 / 12), 70),
    ).toBe(false);

    const wrappedExtreme = wrapSaltMirageAbsS({ ts0: 1e305, s: 12.5 }, 20_480);
    expect(Number.isFinite(wrappedExtreme)).toBe(true);
    expect(wrappedExtreme).toBeGreaterThanOrEqual(0);
    expect(wrappedExtreme).toBeLessThan(20_480);
    expect(typeof isSaltMiragePosInOneillWindow(defaultedCyl, { ts0: 1e305, s: 12.5 }, 70)).toBe(
      'boolean',
    );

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

    const ring: RingSpec = { ...debugRing(), generator: 'salt-flats-v1' };
    const pass = createSaltMiragePass({
      reducedMotion: true,
      heightSampler: flatSalarSampler,
      packOptions: { spawnChance: 1 },
    });
    pass.setDebugOverride({ sunDir: [0.75, 0, 0.66], sunVisible: 1, skyLight: 0.95 });
    await pass.init(fallbackDevice, ring);
    expect(pass.stats.usedF16).toBe(false);
    expect(attempts).toBe(2);

    // Coalescing with hasReadOnlyDepth: true succeeds even without colorView, depthView, or ctx.encoder.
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
