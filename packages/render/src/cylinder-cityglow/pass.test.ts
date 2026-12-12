import type { FrameContext, RingSpec, ViewState } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import {
  createCylinderCityglowScratch,
  cylinderCityglowBandPairCount,
  cylinderCityglowLandMask,
  packCylinderCityglowInto,
} from './model.ts';
import * as localPassModule from './pass.ts';
import {
  CYLINDER_CITYGLOW_PASS_ORDER,
  CYLINDER_CITYGLOW_SHADER_F16_WGSL,
  CYLINDER_CITYGLOW_SHADER_WGSL,
  createCylinderCityglowPass,
  flag,
} from './pass.ts';
import {
  CYLINDER_CITYGLOW_MAX_HDR,
  CYLINDER_CITYGLOW_UNIFORM_BYTES,
  CYLINDER_CITYGLOW_UNIFORM_FLOATS,
} from './types.ts';

function islandThreeRing(bands: 1 | 6, overrides: Partial<RingSpec> = {}): RingSpec {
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
    h: 40,
    yaw: 0,
    pitch: Math.PI / 3,
    fovRad: 1.0472,
    timeS: 0,
    ...overrides,
  } as ViewState;
}

function makeMockDevice(opts: { hasF16?: boolean; deferPipeline?: boolean } = {}) {
  let resolvePipeline: ((p: GPURenderPipeline) => void) | null = null;
  let createBufferCount = 0;
  let destroyBufferCount = 0;
  let writeBufferCount = 0;
  const shaderLabels: string[] = [];
  const bindGroupLayouts: unknown[] = [];

  const mockPipeline = { label: 'cylinder-cityglow-pipe' } as unknown as GPURenderPipeline;
  const mockDevice = {
    features: new Set(opts.hasF16 ? ['shader-f16'] : []),
    createShaderModule(desc: { label?: string; code: string }) {
      shaderLabels.push(desc.label ?? '');
      return { code: desc.code } as unknown as GPUShaderModule;
    },
    createBindGroupLayout(desc: unknown) {
      bindGroupLayouts.push(desc);
      return {} as unknown as GPUBindGroupLayout;
    },
    createPipelineLayout() {
      return {} as unknown as GPUPipelineLayout;
    },
    createRenderPipelineAsync() {
      if (opts.deferPipeline) {
        return new Promise<GPURenderPipeline>((res) => {
          resolvePipeline = res;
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
    bindGroupLayouts,
    resolveDeferred: () => resolvePipeline?.(mockPipeline),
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
  let standaloneScissorArgs: number[] | null = null;
  let lastPassDesc: GPURenderPassDescriptor | null = null;

  const standaloneEncoder = {
    setViewport(x: number, y: number, w: number, h: number, minD?: number, maxD?: number) {
      standaloneViewportArgs = [x, y, w, h, minD ?? 0, maxD ?? 1];
    },
    setScissorRect(x: number, y: number, w: number, h: number) {
      standaloneScissorArgs = [x, y, w, h];
    },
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
      beginRenderPass(desc: GPURenderPassDescriptor) {
        lastPassDesc = desc;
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
    stats: () => ({
      standaloneDraws,
      sharedDraws,
      viewportArgs,
      standaloneViewportArgs,
      standaloneScissorArgs,
      lastColorAttachment: () =>
        (lastPassDesc?.colorAttachments as GPURenderPassColorAttachment[] | undefined)?.[0]?.view,
    }),
  };
}

describe('CylinderCityglowPass (Node unit & contract tests)', () => {
  it('auto-discovers cleanly behind ?flags=cylinder-cityglow at unused order 355', () => {
    expect(flag).toBe('cylinder-cityglow');
    expect(CYLINDER_CITYGLOW_PASS_ORDER).toBe(355);

    const discovered = [{ id: 'cylinder-cityglow', module: localPassModule }] satisfies PassEntry[];
    const withoutFlag = enabledPasses(discovered, new Set());
    expect(withoutFlag.some((p) => p.id === 'cylinder-cityglow')).toBe(false);

    const withFlag = enabledPasses(discovered, new Set(['cylinder-cityglow']));
    const entry = withFlag.find((p) => p.id === 'cylinder-cityglow');
    expect(entry).toBeDefined();
    const inst = entry?.module.default();
    expect(inst?.name).toBe('cylinder-cityglow');
    expect(inst?.order).toBe(355);
  });

  it('fast-skips open rings, vacuum, wrecked, bright daytime, and disabled overrides with 0 draws', () => {
    const scratch = createCylinderCityglowScratch();
    const out = new Float32Array(CYLINDER_CITYGLOW_UNIFORM_FLOATS);
    const view = baseView();
    const nightOvr = { daylight: 0.05 };

    // Open ring -> strict 0-draw skip
    expect(
      packCylinderCityglowInto(
        debugRing(),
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
    ).toMatchObject({ active: false, reason: 'open-ring' });

    // Airless cylinder -> 0-draw skip
    expect(
      packCylinderCityglowInto(
        islandThreeRing(6, { atmosphere: { ...debugRing().atmosphere, density: 0.01 } }),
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

    // Wrecked cylinder -> 0-draw skip
    expect(
      packCylinderCityglowInto(
        { ...islandThreeRing(6), condition: 'wrecked' } as unknown as RingSpec,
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

    // Bright daytime (daylight >= 0.45) -> 0-draw skip
    expect(
      packCylinderCityglowInto(
        islandThreeRing(6),
        view,
        0,
        1920,
        1080,
        false,
        { daylight: 0.45 },
        scratch,
        out,
        false,
      ),
    ).toMatchObject({ active: false, reason: 'daytime' });

    // Disabled override -> 0-draw skip
    expect(
      packCylinderCityglowInto(
        islandThreeRing(6),
        view,
        0,
        1920,
        1080,
        false,
        { daylight: 0.05, strength: 0 },
        scratch,
        out,
        false,
      ),
    ).toMatchObject({ active: false, reason: 'disabled' });
  });

  it('masks Option B window strips strictly to 0 while keeping land strips & Option A continuous land active', () => {
    // Option A (bandPairs = 0): continuous land -> 1.0 everywhere
    for (let i = 0; i < 12; i++) {
      expect(cylinderCityglowLandMask(i / 12, 0)).toBe(1);
    }
    // Option B 3+3 Island Three (bandPairs = 3):
    // Land strips at sNorm = 1/12, 5/12, 9/12 (phase = 0.25) -> 1.0
    for (const sLand of [1 / 12, 5 / 12, 9 / 12]) {
      expect(cylinderCityglowLandMask(sLand, 3)).toBeCloseTo(1, 5);
    }
    // Transparent 60° glass window strips at sNorm in [1/6..1/3), [1/2..2/3), [5/6..1.0) -> EXACT 0.0
    for (const sWin of [0.2, 0.25, 0.3, 0.52, 0.5833, 0.64, 0.85, 0.9167, 0.98]) {
      expect(cylinderCityglowLandMask(sWin, 3)).toBe(0);
    }
  });

  it('activates cleanly at twilight/night on Option A & Option B with left-handed Arcward basis, 0.24 HDR cap, and reducedMotion freeze', () => {
    const scratch = createCylinderCityglowScratch();
    const out = new Float32Array(CYLINDER_CITYGLOW_UNIFORM_FLOATS);

    const optB = packCylinderCityglowInto(
      islandThreeRing(6),
      baseView({ yaw: 0, pitch: 0 }),
      42,
      1920,
      1080,
      false,
      { daylight: 0.05 },
      scratch,
      out,
      false,
    );
    expect(optB.active).toBe(true);
    expect(optB.mode).toBe('option-b');
    expect(optB.bandPairs).toBe(3);
    expect(optB.strength).toBeGreaterThan(0.8);
    // Left-handed Arcward camera basis at yaw=0, pitch=0: fwd=(1,0,0), right=(0,1,0), up=(0,0,1)
    expect(out[0]).toBeCloseTo(1, 5);
    expect(out[1]).toBeCloseTo(0, 5);
    expect(out[2]).toBeCloseTo(0, 5);
    expect(out[4]).toBeCloseTo(0, 5);
    expect(out[5]).toBeCloseTo(1, 5);
    expect(out[6]).toBeCloseTo(0, 5);
    expect(out[8]).toBeCloseTo(0, 5);
    expect(out[9]).toBeCloseTo(0, 5);
    expect(out[10]).toBeCloseTo(1, 5);
    expect(out[23]).toBeCloseTo(CYLINDER_CITYGLOW_MAX_HDR, 5);
    expect(out[28]).toBeCloseTo(42, 5);
    expect(out[30]).toBe(0);

    // Option A + reducedMotion freeze + zero-allocation scratch.result reuse (#2890)
    const optA = packCylinderCityglowInto(
      islandThreeRing(1),
      baseView({ yaw: 0, pitch: 0 }),
      42,
      1920,
      1080,
      true,
      { daylight: 0.05 },
      scratch,
      out,
      false,
    );
    expect(optA).toBe(scratch.result);
    expect(optA.active).toBe(true);
    expect(optA.mode).toBe('option-a');
    expect(optA.bandPairs).toBe(0);
    expect(out[28]).toBe(0);
    expect(out[30]).toBe(1);
  });

  it('produces valid WGSL for both f32 and shader-f16 with Option B window mask and zero forbidden builtins', () => {
    for (const [label, wgsl] of [
      ['f32', CYLINDER_CITYGLOW_SHADER_WGSL],
      ['f16', CYLINDER_CITYGLOW_SHADER_F16_WGSL],
    ] as const) {
      expect(wgsl).toContain('fn cgLandMask(');
      expect(wgsl).toContain('fn cgCylinderHit(');
      expect(wgsl).toContain('sceneDepth > 1e-6');
      expect(wgsl).toContain('exp2(');
      expect(wgsl).not.toContain('exp(');
      expect(wgsl).not.toContain('pow(');
      expect(wgsl).not.toContain('dpdx(');
      expect(wgsl).not.toContain('dpdy(');
      expect(wgsl).not.toContain('fwidth(');
      if (label === 'f16') {
        expect(wgsl).toContain('enable f16;');
        expect(wgsl).toContain('alias cg_f = f16;');
      } else {
        expect(wgsl).not.toContain('enable f16;');
        expect(wgsl).toContain('alias cg_f = f32;');
      }
    }
  });

  it('coalesces into depthless and read-only-depth sharedColorPass, falls back on writable depth, and handles dynres + f16 + stale init + destroy', async () => {
    const ring = islandThreeRing(6);
    const view = baseView();

    const f16Mock = makeMockDevice({ hasF16: true });
    const pass = createCylinderCityglowPass();
    await pass.init(f16Mock.device, ring);
    expect(pass.usingF16).toBe(true);
    expect(f16Mock.shaderLabels).toContain('cylinder-cityglow.f16');
    const bglEntries = (
      f16Mock.bindGroupLayouts[0] as { entries?: { binding: number; visibility: number }[] }
    )?.entries;
    expect(bglEntries?.[1]?.visibility).toBe(0x3);

    pass.setDebugOverride({ daylight: 0.05 });

    const depthless = makeMockCtx(ring, view, {
      sharedMode: 'depthless',
      internalWidth: 1280,
      internalHeight: 720,
    });
    pass.encode(depthless.ctx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastMode).toBe('option-b');
    expect(depthless.stats().sharedDraws).toBe(1);
    expect(depthless.stats().standaloneDraws).toBe(0);
    expect(depthless.stats().viewportArgs).toEqual([0, 0, 1280, 720]);

    const roDepth = makeMockCtx(ring, view, { sharedMode: 'readonly-depth' });
    pass.encode(roDepth.ctx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(true);
    expect(roDepth.stats().sharedDraws).toBe(1);

    const rwDepth = makeMockCtx(ring, view, {
      sharedMode: 'writable-depth',
      internalWidth: 640,
      internalHeight: 360,
    });
    pass.encode(rwDepth.ctx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(false);
    expect(rwDepth.stats().sharedDraws).toBe(0);
    expect(rwDepth.stats().standaloneDraws).toBe(1);
    expect(rwDepth.stats().standaloneViewportArgs).toEqual([0, 0, 640, 360, 0, 1]);
    expect(rwDepth.stats().standaloneScissorArgs).toEqual([0, 0, 640, 360]);
    expect(rwDepth.stats().lastColorAttachment()).toBeUndefined();

    // Missing frameUniforms -> clean uninitialized 0-draw guard
    pass.encode({ ...rwDepth.ctx, frameUniforms: undefined as unknown as GPUBuffer });
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('uninitialized');

    // Open ring via ctx.ring -> 0 draws
    const openCtx = makeMockCtx(debugRing(), view, { sharedMode: 'depthless' });
    pass.encode(openCtx.ctx);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('open-ring');
    expect(openCtx.stats().sharedDraws).toBe(0);

    pass.destroy();
    expect(f16Mock.stats().destroyBufferCount).toBe(1);
    pass.encode(depthless.ctx);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('uninitialized');

    const deferredMock = makeMockDevice({ hasF16: false, deferPipeline: true });
    const pass2 = createCylinderCityglowPass();
    const initPromise = pass2.init(deferredMock.device, ring);
    pass2.destroy();
    deferredMock.resolveDeferred();
    await initPromise;
    expect(deferredMock.stats().createBufferCount).toBe(0);
  });

  it('meets Rule-9 CPU packing budget (budget: < 0.05 ms/frame, CI cap 10x = 0.5 ms)', async () => {
    const ring = islandThreeRing(6);
    const view = baseView();
    const scratch = createCylinderCityglowScratch();
    const out = new Float32Array(CYLINDER_CITYGLOW_UNIFORM_FLOATS);
    const override = { daylight: 0.05 };

    const n = 200;
    const m = await measureBudget(() => {
      for (let i = 0; i < n; i++) {
        packCylinderCityglowInto(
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
      `[cylinder-cityglow] packCylinderCityglowInto normalised=${(perFrameMs * 1e6).toFixed(1)} ns/frame (${perFrameMs.toFixed(5)} ms)`,
    );
    expect(perFrameMs).toBeLessThan(0.5);
  });

  it('classifies defaulted Option B 3L+3W, avoids f16 exp2 overflow, uses f32 NaN-safe HDR cap, and uploads 0 B on steady-state reducedMotion', async () => {
    const baseOptB = islandThreeRing(6);
    const defaultedOptB = {
      ...baseOptB,
      ends: 'caps' as const,
      generator: ' ONEILL-BANDED-V1 ',
      bands: undefined,
    } as unknown as RingSpec;
    const nanBandsOptB = { ...defaultedOptB, bands: Number.NaN } as unknown as RingSpec;
    const explicitOptA = { ...defaultedOptB, bands: 1 } as unknown as RingSpec;

    expect(cylinderCityglowBandPairCount(defaultedOptB)).toBe(3);
    expect(cylinderCityglowBandPairCount(nanBandsOptB)).toBe(3);
    expect(cylinderCityglowBandPairCount(explicitOptA)).toBe(0);
    expect(cylinderCityglowBandPairCount(debugRing())).toBe(0);

    const scratch = createCylinderCityglowScratch();
    const out = new Float32Array(CYLINDER_CITYGLOW_UNIFORM_FLOATS);
    const packed = packCylinderCityglowInto(
      defaultedOptB,
      baseView(),
      42,
      1920,
      1080,
      false,
      { daylight: 0.05 },
      scratch,
      out,
      false,
    );
    expect(packed.active).toBe(true);
    expect(packed.mode).toBe('option-b');
    expect(packed.bandPairs).toBe(3);

    for (const src of [CYLINDER_CITYGLOW_SHADER_WGSL, CYLINDER_CITYGLOW_SHADER_F16_WGSL]) {
      expect(src).toContain('fn clampCityglowHdr(');
      expect(src).not.toContain('cg_f(4800.0)');
      expect(src).toContain('min(d2LogF * 4800.0, 40.0)');
    }

    let writeCalls = 0;
    const mock = makeMockDevice({ hasF16: true });
    const origWrite = mock.device.queue.writeBuffer.bind(mock.device.queue);
    mock.device.queue.writeBuffer = (...args: Parameters<GPUQueue['writeBuffer']>) => {
      writeCalls++;
      return origWrite(...args);
    };

    const pass = createCylinderCityglowPass({ reducedMotion: true });
    pass.setDebugOverride({ daylight: 0.05 });
    await pass.init(mock.device, defaultedOptB);
    expect(pass.usingF16).toBe(true);
    expect(pass.lastUsedF16).toBe(true);

    let sharedDraws = 0;
    const sharedEnc = {
      setViewport: () => {},
      setScissorRect: () => {},
      setPipeline: () => {},
      setBindGroup: () => {},
      draw: () => {
        sharedDraws++;
      },
    } as unknown as GPURenderPassEncoder;

    const sharedCtx = {
      device: mock.device,
      encoder: undefined as unknown as GPUCommandEncoder,
      colorView: undefined as unknown as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      view: baseView(),
      ring: defaultedOptB,
      timeS: 10,
      width: 1280,
      height: 720,
      quality: 'high',
      sharedColorPass: { encoder: sharedEnc, hasDepth: true, hasReadOnlyDepth: true },
    } as unknown as FrameContext;

    pass.encode(sharedCtx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastMode).toBe('option-b');
    expect(pass.lastUploadedBytes).toBe(CYLINDER_CITYGLOW_UNIFORM_BYTES);
    expect(writeCalls).toBe(1);

    // Frame 2 under reducedMotion with large advancing timeS draws with 0 bytes uploaded!
    pass.encode({ ...sharedCtx, timeS: 40_000 } as unknown as FrameContext);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(writeCalls).toBe(1);
    expect(sharedDraws).toBe(2);

    // Turning reducedMotion off immediately resumes uniform upload.
    pass.setReducedMotion(false);
    pass.encode({ ...sharedCtx, timeS: 20 } as unknown as FrameContext);
    expect(pass.lastUploadedBytes).toBe(CYLINDER_CITYGLOW_UNIFORM_BYTES);
    expect(writeCalls).toBe(2);

    pass.destroy();
    expect(pass.usingF16).toBe(false);
    expect(pass.lastUsedF16).toBe(false);
    expect(pass.lastUploadedBytes).toBe(0);
  });
});
