import type { FrameContext, RingSpec, ViewState } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import {
  createArchEarthshineScratch,
  packArchEarthshineInto,
  wrapArchEarthshineAbsS,
} from './model.ts';
import * as localPassModule from './pass.ts';
import {
  ARCH_EARTHSHINE_PASS_ORDER,
  ARCH_EARTHSHINE_SHADER_F16_WGSL,
  ARCH_EARTHSHINE_SHADER_WGSL,
  createArchEarthshinePass,
  flag,
} from './pass.ts';
import { ARCH_EARTHSHINE_MAX_HDR, ARCH_EARTHSHINE_UNIFORM_FLOATS } from './types.ts';

function openNightRing(overrides: Partial<RingSpec> = {}): RingSpec {
  const base = debugRing();
  return {
    ...base,
    seed: 20261209n,
    radiusM: 2_000_000,
    circumferenceM: 2_000_000 * 2 * Math.PI,
    ends: undefined,
    atmosphere: { ...base.atmosphere, density: 1.0 },
    light: { kind: 'orbital', orbit: { dayLengthS: 86_400, phase: 0, tiltRad: 0 } },
    ...overrides,
  };
}

function cylinderRing(): RingSpec {
  const base = debugRing();
  return {
    ...base,
    seed: 20261209n,
    radiusM: 3_200,
    circumferenceM: 20_480,
    widthM: 32_000,
    rimWallHeightM: 0,
    ends: 'caps',
    bands: 6,
    atmosphere: { ...base.atmosphere, density: 1.0 },
    light: { kind: 'orbital', orbit: { dayLengthS: 86_400, phase: 0, tiltRad: 0 } },
  };
}

function baseView(overrides: Partial<ViewState> = {}): ViewState {
  return {
    ts0: 0,
    s: 0,
    u: 0,
    h: 150,
    yaw: 0,
    pitch: 0.85,
    fovRad: 1.0472,
    timeS: 0,
    ...overrides,
  } as ViewState;
}

function makeMockDevice(
  opts: {
    hasF16?: boolean;
    deferPipeline?: boolean;
    failF16?: boolean;
    failAsync?: boolean;
    syncOnly?: boolean;
  } = {},
) {
  const pendingResolvers: Array<(p: GPURenderPipeline) => void> = [];
  let createBufferCount = 0;
  let destroyBufferCount = 0;
  let writeBufferCount = 0;
  const shaderLabels: string[] = [];

  const mockPipeline = { label: 'arch-earthshine-pipe' } as unknown as GPURenderPipeline;
  const mockDevice = {
    features: new Set(opts.hasF16 ? ['shader-f16'] : []),
    createShaderModule(desc: { label?: string; code: string }) {
      shaderLabels.push(desc.label ?? '');
      if (opts.failF16 && desc.label?.includes('.f16')) {
        throw new Error('simulated f16 shader compile failure');
      }
      return { code: desc.code } as unknown as GPUShaderModule;
    },
    createBindGroupLayout() {
      return {} as unknown as GPUBindGroupLayout;
    },
    createPipelineLayout() {
      return {} as unknown as GPUPipelineLayout;
    },
    createRenderPipeline() {
      return mockPipeline;
    },
    createRenderPipelineAsync: opts.syncOnly
      ? undefined
      : () => {
          if (opts.failAsync) {
            return Promise.reject(new Error('simulated async pipeline failure'));
          }
          if (opts.deferPipeline) {
            return new Promise<GPURenderPipeline>((res) => {
              pendingResolvers.push(res);
            });
          }
          return Promise.resolve(mockPipeline);
        },
    createBuffer() {
      createBufferCount++;
      return {
        destroy() {
          destroyBufferCount++;
        },
      } as unknown as GPUBuffer;
    },
    createBindGroup() {
      return {} as unknown as GPUBindGroup;
    },
    queue: {
      writeBuffer() {
        writeBufferCount++;
      },
    },
  } as unknown as GPUDevice;

  return {
    device: mockDevice,
    shaderLabels,
    resolveDeferred: () => {
      while (pendingResolvers.length > 0) {
        pendingResolvers.shift()?.(mockPipeline);
      }
    },
    stats: () => ({ createBufferCount, destroyBufferCount, writeBufferCount }),
  };
}

function makeMockCtx(
  ring: RingSpec,
  view: ViewState,
  extra: {
    sharedMode?: 'none' | 'depthless' | 'readonly-depth' | 'writable-depth';
    internalWidth?: number;
    internalHeight?: number;
  } = {},
) {
  let standaloneDraws = 0;
  let sharedDraws = 0;
  let viewportArgs: number[] | null = null;
  let standaloneViewportArgs: number[] | null = null;

  const standaloneEncoder = {
    setViewport(x: number, y: number, w: number, h: number) {
      standaloneViewportArgs = [x, y, w, h];
    },
    setScissorRect() {},
    setPipeline() {},
    setBindGroup() {},
    draw() {
      standaloneDraws++;
    },
    end() {},
  };

  const sharedEncoder = {
    setViewport(x: number, y: number, w: number, h: number) {
      viewportArgs = [x, y, w, h];
    },
    setPipeline() {},
    setBindGroup() {},
    draw() {
      sharedDraws++;
    },
  };

  const sharedColorPass =
    extra.sharedMode === 'depthless'
      ? { encoder: sharedEncoder, hasDepth: false, hasReadOnlyDepth: false }
      : extra.sharedMode === 'readonly-depth'
        ? { encoder: sharedEncoder, hasDepth: true, hasReadOnlyDepth: true }
        : extra.sharedMode === 'writable-depth'
          ? { encoder: sharedEncoder, hasDepth: true, hasReadOnlyDepth: false }
          : undefined;

  const ctx = {
    ring,
    view,
    timeS: view.timeS,
    width: 1920,
    height: 1080,
    frameUniforms: { id: 'frame-u' } as unknown as GPUBuffer,
    colorView: { id: 'color-v' } as unknown as GPUTextureView,
    depthView: { id: 'depth-v' } as unknown as GPUTextureView,
    encoder: {
      beginRenderPass() {
        return standaloneEncoder;
      },
    } as unknown as GPUCommandEncoder,
    targets:
      extra.internalWidth !== undefined && extra.internalHeight !== undefined
        ? { internalWidth: extra.internalWidth, internalHeight: extra.internalHeight }
        : undefined,
    sharedColorPass,
  } as unknown as FrameContext;

  return {
    ctx,
    stats: () => ({ standaloneDraws, sharedDraws, viewportArgs, standaloneViewportArgs }),
  };
}

describe('ArchEarthshinePass (Node unit & contract tests)', () => {
  it('auto-discovers cleanly behind ?flags=arch-earthshine at unused order 367', () => {
    expect(flag).toBe('arch-earthshine');
    expect(ARCH_EARTHSHINE_PASS_ORDER).toBe(367);

    const discovered = [{ id: 'arch-earthshine', module: localPassModule }] satisfies PassEntry[];
    const withoutFlag = enabledPasses(discovered, new Set());
    expect(withoutFlag.some((p) => p.id === 'arch-earthshine')).toBe(false);

    const withFlag = enabledPasses(discovered, new Set(['arch-earthshine']));
    const entry = withFlag.find((p) => p.id === 'arch-earthshine');
    expect(entry).toBeDefined();
    const inst = entry?.module.default();
    expect(inst?.name).toBe('arch-earthshine');
    expect(inst?.order).toBe(367);
  });

  it('fast-skips closed cylinders, vacuum, wrecked, un-eclipsed daylight, zero-viewport, and disabled overrides with 0 draws', () => {
    const scratch = createArchEarthshineScratch();
    const out = new Float32Array(ARCH_EARTHSHINE_UNIFORM_FLOATS);
    const view = baseView();
    const nightOvr = { sunElevRad: -0.25, sunVisible: 0 };

    expect(
      packArchEarthshineInto(
        cylinderRing(),
        view,
        0,
        1920,
        1080,
        false,
        nightOvr,
        scratch,
        out,
        false,
      ),
    ).toMatchObject({ active: false, reason: 'cylinder' });

    expect(
      packArchEarthshineInto(
        openNightRing({ atmosphere: { ...debugRing().atmosphere, density: 0.01 } }),
        view,
        0,
        1920,
        1080,
        false,
        nightOvr,
        scratch,
        out,
        false,
      ),
    ).toMatchObject({ active: false, reason: 'vacuum' });

    expect(
      packArchEarthshineInto(
        { ...openNightRing(), condition: '  WReCkEd  ' } as unknown as RingSpec,
        view,
        0,
        1920,
        1080,
        false,
        nightOvr,
        scratch,
        out,
        false,
      ),
    ).toMatchObject({ active: false, reason: 'wrecked' });

    // Overflow-safe wrapArchEarthshineAbsS stays finite at extreme ts0 and normalizes -0 -> 0
    const circ = openNightRing().circumferenceM;
    const extremeS = wrapArchEarthshineAbsS({ ts0: 1e305, s: 123.5 }, circ);
    expect(Number.isFinite(extremeS)).toBe(true);
    expect(extremeS).toBeGreaterThanOrEqual(0);
    expect(extremeS).toBeLessThan(circ);
    expect(Object.is(wrapArchEarthshineAbsS({ ts0: 0, s: -0 }, circ), 0)).toBe(true);
    expect(
      packArchEarthshineInto(
        openNightRing(),
        baseView({ ts0: 1e305, s: 123.5 }),
        0,
        1920,
        1080,
        false,
        nightOvr,
        scratch,
        out,
        false,
      ).active,
    ).toBe(true);

    // Un-eclipsed daylight (> 0.05 rad and sunVisible > 0.05) -> 0-draw skip
    expect(
      packArchEarthshineInto(
        openNightRing(),
        view,
        0,
        1920,
        1080,
        false,
        { sunElevRad: 0.35, sunVisible: 1.0 },
        scratch,
        out,
        false,
      ),
    ).toMatchObject({ active: false, reason: 'daylight' });

    expect(
      packArchEarthshineInto(
        openNightRing(),
        view,
        0,
        0,
        1080,
        false,
        nightOvr,
        scratch,
        out,
        false,
      ),
    ).toMatchObject({ active: false, reason: 'zero-viewport' });

    expect(
      packArchEarthshineInto(
        openNightRing(),
        view,
        0,
        1920,
        1080,
        false,
        { sunElevRad: -0.25, sunVisible: 0, strength: 0 },
        scratch,
        out,
        false,
      ),
    ).toMatchObject({ active: false, reason: 'disabled' });
  });

  it('activates cleanly at night & shadow-square eclipse totality, scales with atmospheric density & opposite-arch illumination, and freezes under reducedMotion', () => {
    const scratch = createArchEarthshineScratch();
    const out = new Float32Array(ARCH_EARTHSHINE_UNIFORM_FLOATS);

    // Shadow-square eclipse totality activates even when rawSunElev > 0.05
    const eclipsed = packArchEarthshineInto(
      openNightRing(),
      baseView({ yaw: 0, pitch: 0 }),
      42,
      1920,
      1080,
      false,
      { sunElevRad: 0.45, sunVisible: 0.0, oppArchIllum: 1.0 },
      scratch,
      out,
      false,
    );
    expect(eclipsed.active).toBe(true);
    expect(eclipsed.reason).toBe('active');
    expect(eclipsed.strength).toBeGreaterThan(0.8);
    // Left-handed Arcward camera basis at yaw=0, pitch=0: fwd=(1,0,0), right=(0,1,0), up=(0,0,1)
    expect(out[0]).toBeCloseTo(1, 5);
    expect(out[4]).toBeCloseTo(0, 5);
    expect(out[5]).toBeCloseTo(1, 5);
    expect(out[10]).toBeCloseTo(1, 5);
    expect(out[11]).toBeCloseTo(ARCH_EARTHSHINE_MAX_HDR, 5);
    expect(out[13]).toBeCloseTo(42, 5);
    expect(out[15]).toBe(0);

    // Thin air vs dense air Rayleigh scatter scaling
    const thin = packArchEarthshineInto(
      openNightRing({ atmosphere: { ...debugRing().atmosphere, density: 0.12 } }),
      baseView(),
      42,
      1920,
      1080,
      false,
      { sunElevRad: -0.25, sunVisible: 0, oppArchIllum: 1.0 },
      scratch,
      out,
      false,
    );
    const dense = packArchEarthshineInto(
      openNightRing({ atmosphere: { ...debugRing().atmosphere, density: 1.2 } }),
      baseView(),
      42,
      1920,
      1080,
      true,
      { sunElevRad: -0.25, sunVisible: 0, oppArchIllum: 1.0 },
      scratch,
      out,
      false,
    );
    expect(thin.active).toBe(true);
    expect(dense.active).toBe(true);
    expect(dense.strength).toBeGreaterThan(thin.strength);
    // reducedMotion freezes animTimeS to exact 0
    expect(out[13]).toBe(0);
    expect(out[15]).toBe(1);
  });

  it('produces valid WGSL for both f32 and shader-f16 with open-sky depth gate and zero forbidden builtins', () => {
    for (const [label, wgsl] of [
      ['f32', ARCH_EARTHSHINE_SHADER_WGSL],
      ['f16', ARCH_EARTHSHINE_SHADER_F16_WGSL],
    ] as const) {
      expect(wgsl).toContain('sceneDepth > 1e-6');
      expect(wgsl).toContain('override AE_HW_DEPTH: bool = false;');
      expect(wgsl).toContain('fn clampArchEarthshineHdr(');
      expect(wgsl).toContain('maxHdr / max(peak, 1e-6)');
      expect(wgsl).toContain('select(2.0, ndc.x, hasDepthTex)');
      expect(wgsl).not.toMatch(/\bdiscard\b/i);
      expect(wgsl).not.toMatch(/\b([a-zA-Z_]\w*)\s*==\s*\1\b/);
      expect(wgsl).not.toMatch(/\bnormalize\s*\(/);
      expect(wgsl).not.toContain('atan2(');
      expect(wgsl).not.toContain('pow(');
      expect(wgsl).not.toContain('dpdx(');
      expect(wgsl).not.toContain('dpdy(');
      expect(wgsl).not.toContain('fwidth(');
      if (label === 'f16') {
        expect(wgsl).toContain('enable f16;');
        expect(wgsl).toContain('alias ae_f = f16;');
      } else {
        expect(wgsl).not.toContain('enable f16;');
        expect(wgsl).toContain('alias ae_f = f32;');
      }
    }
  });

  it('coalesces into depthless and read-only-depth sharedColorPass, falls back on writable depth, and handles dynres + f16 + stale init + destroy', async () => {
    const ring = openNightRing();
    const view = baseView();

    const f16Mock = makeMockDevice({ hasF16: true });
    const pass = createArchEarthshinePass();
    await pass.init(f16Mock.device, ring);
    expect(f16Mock.shaderLabels).toHaveLength(0);
    await pass.warmupGpu();
    expect(pass.usingF16).toBe(true);
    expect(f16Mock.shaderLabels).toContain('arch-earthshine.f16');

    pass.setDebugOverride({ sunElevRad: -0.25, sunVisible: 0 });

    const depthless = makeMockCtx(ring, view, {
      sharedMode: 'depthless',
      internalWidth: 1280,
      internalHeight: 720,
    });
    // Coalesced draw works cleanly even without standalone colorView or encoder.beginRenderPass
    pass.encode({
      ...depthless.ctx,
      colorView: undefined,
      encoder: {} as GPUCommandEncoder,
    } as unknown as FrameContext);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastUploadedBytes).toBeGreaterThan(0);
    expect(depthless.stats().sharedDraws).toBe(1);
    expect(depthless.stats().standaloneDraws).toBe(0);
    expect(depthless.stats().viewportArgs).toEqual([0, 0, 1280, 720]);

    // Second identical frame skips redundant queue.writeBuffer via bit-exact dedup
    const writesAfterFirst = f16Mock.stats().writeBufferCount;
    pass.encode(depthless.ctx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(f16Mock.stats().writeBufferCount).toBe(writesAfterFirst);

    const roDepth = makeMockCtx(ring, view, { sharedMode: 'readonly-depth' });
    pass.encode(roDepth.ctx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(true);
    expect(roDepth.stats().sharedDraws).toBe(1);

    const rwDepth = makeMockCtx(ring, view, {
      sharedMode: 'writable-depth',
      internalWidth: 960,
      internalHeight: 540,
    });
    pass.encode(rwDepth.ctx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(false);
    expect(rwDepth.stats().sharedDraws).toBe(0);
    expect(rwDepth.stats().standaloneDraws).toBe(1);
    expect(rwDepth.stats().standaloneViewportArgs).toEqual([0, 0, 960, 540]);

    // Missing frameUniforms safely fast-skips as uninitialized with 0 draws.
    pass.encode({ ...rwDepth.ctx, frameUniforms: undefined } as unknown as FrameContext);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('uninitialized');

    const cylCtx = makeMockCtx(cylinderRing(), view, { sharedMode: 'depthless' });
    pass.encode(cylCtx.ctx);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('cylinder');
    expect(cylCtx.stats().sharedDraws).toBe(0);

    pass.destroy();
    expect(f16Mock.stats().destroyBufferCount).toBe(1);
    pass.encode(depthless.ctx);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('uninitialized');

    const deferredMock = makeMockDevice({ hasF16: false, deferPipeline: true });
    const pass2 = createArchEarthshinePass();
    await pass2.init(deferredMock.device, ring);
    const warmupPromise = pass2.warmupGpu();
    pass2.destroy();
    deferredMock.resolveDeferred();
    await warmupPromise;
    expect(deferredMock.stats().createBufferCount).toBe(0);

    // shader-f16 failure falls back cleanly to f32, and async pipeline rejection falls back to sync
    const fallbackMock = makeMockDevice({ hasF16: true, failF16: true, failAsync: true });
    const pass3 = createArchEarthshinePass();
    await pass3.init(fallbackMock.device, ring);
    await pass3.warmupGpu();
    expect(pass3.usingF16).toBe(false);
    expect(fallbackMock.shaderLabels).toContain('arch-earthshine.f16');
    expect(fallbackMock.shaderLabels).toContain('arch-earthshine');
    pass3.destroy();
  });

  it('meets Rule-9 CPU packing budget (budget: < 0.05 ms/frame, CI cap 10x = 0.5 ms)', async () => {
    const ring = openNightRing();
    const view = baseView();
    const scratch = createArchEarthshineScratch();
    const out = new Float32Array(ARCH_EARTHSHINE_UNIFORM_FLOATS);
    const override = { sunElevRad: -0.25, sunVisible: 0 };

    const n = 200;
    const m = await measureBudget(() => {
      for (let i = 0; i < n; i++) {
        packArchEarthshineInto(
          ring,
          view,
          42 + i * 0.016,
          1920,
          1080,
          false,
          override,
          scratch,
          out,
          false,
        );
      }
    });
    const perFrameMs = m.normalisedMs / n;
    // Real budget: < 0.05 ms/frame (50,000 ns); CI cap is 10x = 0.5 ms per Rule 9.
    console.info(
      `[arch-earthshine] packArchEarthshineInto normalised=${(perFrameMs * 1e6).toFixed(1)} ns/frame (${perFrameMs.toFixed(5)} ms)`,
    );
    expect(perFrameMs).toBeLessThan(0.5);
  });
});
