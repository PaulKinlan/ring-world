import type { FrameContext, RingSpec, ViewState } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import {
  createAnticrepuscularRaysScratch,
  packAnticrepuscularRaysInto,
  wrapAnticrepuscularRaysAbsS,
} from './model.ts';
import * as localPassModule from './pass.ts';
import {
  ANTICREPUSCULAR_RAYS_PASS_ORDER,
  ANTICREPUSCULAR_RAYS_SHADER_F16_WGSL,
  ANTICREPUSCULAR_RAYS_SHADER_WGSL,
  createAnticrepuscularRaysPass,
  flag,
} from './pass.ts';
import { ANTICREPUSCULAR_RAYS_MAX_HDR, ANTICREPUSCULAR_RAYS_UNIFORM_FLOATS } from './types.ts';

function openTwilightRing(overrides: Partial<RingSpec> = {}): RingSpec {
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
    yaw: Math.PI,
    pitch: 0.28,
    fovRad: 1.0472,
    timeS: 0,
    ...overrides,
  } as ViewState;
}

function makeMockDevice(
  opts: { hasF16?: boolean; deferPipeline?: boolean; failF16?: boolean; failAsync?: boolean } = {},
) {
  const pendingResolvers: Array<(p: GPURenderPipeline) => void> = [];
  let createBufferCount = 0;
  let destroyBufferCount = 0;
  let writeBufferCount = 0;
  const shaderLabels: string[] = [];

  const mockPipeline = { label: 'anticrepuscular-rays-pipe' } as unknown as GPURenderPipeline;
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
    createRenderPipelineAsync() {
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

  const standaloneEncoder = {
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
    stats: () => ({ standaloneDraws, sharedDraws, viewportArgs }),
  };
}

describe('AnticrepuscularRaysPass (Node unit & contract tests)', () => {
  it('auto-discovers cleanly behind ?flags=anticrepuscular-rays at unused order 359', () => {
    expect(flag).toBe('anticrepuscular-rays');
    expect(ANTICREPUSCULAR_RAYS_PASS_ORDER).toBe(359);

    const discovered = [
      { id: 'anticrepuscular-rays', module: localPassModule },
    ] satisfies PassEntry[];
    const withoutFlag = enabledPasses(discovered, new Set());
    expect(withoutFlag.some((p) => p.id === 'anticrepuscular-rays')).toBe(false);

    const withFlag = enabledPasses(discovered, new Set(['anticrepuscular-rays']));
    const entry = withFlag.find((p) => p.id === 'anticrepuscular-rays');
    expect(entry).toBeDefined();
    const inst = entry?.module.default();
    expect(inst?.name).toBe('anticrepuscular-rays');
    expect(inst?.order).toBe(359);
  });

  it('fast-skips cylinders, vacuum, wrecked, deep-night, high-sun, away-from-antisolar, and disabled overrides with 0 draws', () => {
    const scratch = createAnticrepuscularRaysScratch();
    const out = new Float32Array(ANTICREPUSCULAR_RAYS_UNIFORM_FLOATS);
    const view = baseView();
    const activeOvr = { sunElevRad: 0.03, sunAzRad: 0 };

    expect(
      packAnticrepuscularRaysInto(
        cylinderRing(),
        view,
        0,
        1920,
        1080,
        false,
        activeOvr,
        scratch,
        out,
        false,
      ),
    ).toMatchObject({ active: false, reason: 'cylinder' });

    expect(
      packAnticrepuscularRaysInto(
        openTwilightRing({ atmosphere: { ...debugRing().atmosphere, density: 0.01 } }),
        view,
        0,
        1920,
        1080,
        false,
        activeOvr,
        scratch,
        out,
        false,
      ),
    ).toMatchObject({ active: false, reason: 'vacuum' });

    expect(
      packAnticrepuscularRaysInto(
        { ...openTwilightRing(), condition: '  WReCkEd  ' } as unknown as RingSpec,
        view,
        0,
        1920,
        1080,
        false,
        activeOvr,
        scratch,
        out,
        false,
      ),
    ).toMatchObject({ active: false, reason: 'wrecked' });

    // Overflow-safe wrapAnticrepuscularRaysAbsS stays finite at extreme ts0 and normalizes -0 -> 0
    const circ = openTwilightRing().circumferenceM;
    const extremeS = wrapAnticrepuscularRaysAbsS({ ts0: 1e305, s: 55.25 }, circ);
    expect(Number.isFinite(extremeS)).toBe(true);
    expect(extremeS).toBeGreaterThanOrEqual(0);
    expect(extremeS).toBeLessThan(circ);
    expect(Object.is(wrapAnticrepuscularRaysAbsS({ ts0: 0, s: -0 }, circ), 0)).toBe(true);
    expect(
      packAnticrepuscularRaysInto(
        openTwilightRing(),
        baseView({ ts0: 1e305, s: 55.25 }),
        0,
        1920,
        1080,
        false,
        activeOvr,
        scratch,
        out,
        false,
      ).active,
    ).toBe(true);

    expect(
      packAnticrepuscularRaysInto(
        openTwilightRing(),
        view,
        0,
        1920,
        1080,
        false,
        { sunElevRad: -0.1, sunAzRad: 0 },
        scratch,
        out,
        false,
      ),
    ).toMatchObject({ active: false, reason: 'deep-night' });

    expect(
      packAnticrepuscularRaysInto(
        openTwilightRing(),
        view,
        0,
        1920,
        1080,
        false,
        { sunElevRad: 0.3, sunAzRad: 0 },
        scratch,
        out,
        false,
      ),
    ).toMatchObject({ active: false, reason: 'high-sun' });

    // Looking directly toward the sun (opposite anti-solar hemisphere) with 60° FOV -> 0-draw skip
    expect(
      packAnticrepuscularRaysInto(
        openTwilightRing(),
        baseView({ yaw: 0, pitch: 0.1, fovRad: 1.0 }),
        0,
        1920,
        1080,
        false,
        activeOvr,
        scratch,
        out,
        false,
      ),
    ).toMatchObject({ active: false, reason: 'away-from-antisolar' });

    expect(
      packAnticrepuscularRaysInto(
        openTwilightRing(),
        view,
        0,
        1920,
        1080,
        false,
        { sunElevRad: 0.03, sunAzRad: 0, strength: 0 },
        scratch,
        out,
        false,
      ),
    ).toMatchObject({ active: false, reason: 'disabled' });
  });

  it('activates cleanly in twilight with orthonormal anti-solar tangent basis, left-handed camera basis, 0.20 HDR cap, and reducedMotion freeze', () => {
    const scratch = createAnticrepuscularRaysScratch();
    const out = new Float32Array(ANTICREPUSCULAR_RAYS_UNIFORM_FLOATS);
    const ring = openTwilightRing();

    const res = packAnticrepuscularRaysInto(
      ring,
      baseView({ yaw: 0, pitch: 0 }),
      42,
      1920,
      1080,
      false,
      { sunElevRad: 0.04, sunAzRad: Math.PI },
      scratch,
      out,
      false,
    );
    expect(res.active).toBe(true);
    expect(res.reason).toBe('active');
    expect(res.strength).toBeGreaterThan(0.8);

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
    expect(out[11]).toBeCloseTo(ANTICREPUSCULAR_RAYS_MAX_HDR, 5);

    // Anti-solar orthonormal basis check: antiSun (12..14), antiRight (16..18), antiUp (20..22)
    const at = (idx: number): number => out[idx] ?? 0;
    const dotSR = at(12) * at(16) + at(13) * at(17) + at(14) * at(18);
    const dotSU = at(12) * at(20) + at(13) * at(21) + at(14) * at(22);
    const dotRU = at(16) * at(20) + at(17) * at(21) + at(18) * at(22);
    expect(dotSR).toBeCloseTo(0, 5);
    expect(dotSU).toBeCloseTo(0, 5);
    expect(dotRU).toBeCloseTo(0, 5);
    expect(Math.hypot(at(12), at(13), at(14))).toBeCloseTo(1, 5);
    expect(Math.hypot(at(16), at(17), at(18))).toBeCloseTo(1, 5);
    expect(Math.hypot(at(20), at(21), at(22))).toBeCloseTo(1, 5);
    expect(out[19]).toBeCloseTo(42, 5);
    expect(out[26]).toBe(0);

    // reducedMotion freezes animTimeS to exact 0 and reuses scratch.result with 0 heap allocations (#2928)
    const frozen = packAnticrepuscularRaysInto(
      ring,
      baseView({ yaw: 0, pitch: 0 }),
      42,
      1920,
      1080,
      true,
      { sunElevRad: 0.04, sunAzRad: Math.PI },
      scratch,
      out,
      false,
    );
    expect(frozen).toBe(scratch.result);
    expect(frozen).toBe(res);
    expect(frozen.active).toBe(true);
    expect(out[19]).toBe(0);
    expect(out[26]).toBe(1);
  });

  it('produces valid WGSL for both f32 and shader-f16 with open-sky depth gate and zero forbidden builtins', () => {
    for (const [label, wgsl] of [
      ['f32', ANTICREPUSCULAR_RAYS_SHADER_WGSL],
      ['f16', ANTICREPUSCULAR_RAYS_SHADER_F16_WGSL],
    ] as const) {
      expect(wgsl).toContain('sceneDepth > 1e-6');
      expect(wgsl).toContain('override AR_HW_DEPTH: bool = false;');
      expect(wgsl).toContain('fn clampAnticrepuscularRaysHdr(');
      expect(wgsl).toContain('maxHdr / max(peak, 1e-6)');
      expect(wgsl).toContain('select(ndc.x, 2.0, inactive)');
      expect(wgsl).not.toMatch(/\bdiscard\b/i);
      expect(wgsl).not.toMatch(/\b([a-zA-Z_]\w*)\s*==\s*\1\b/);
      expect(wgsl).not.toMatch(/\bnormalize\s*\(/);
      expect(wgsl).not.toContain('pow(');
      expect(wgsl).not.toContain('dpdx(');
      expect(wgsl).not.toContain('dpdy(');
      expect(wgsl).not.toContain('fwidth(');
      if (label === 'f16') {
        expect(wgsl).toContain('enable f16;');
        expect(wgsl).toContain('alias ar_f = f16;');
      } else {
        expect(wgsl).not.toContain('enable f16;');
        expect(wgsl).toContain('alias ar_f = f32;');
      }
    }
  });

  it('coalesces into depthless and read-only-depth sharedColorPass, falls back on writable depth, and handles dynres + f16 + stale init + destroy', async () => {
    const ring = openTwilightRing();
    const view = baseView();

    const f16Mock = makeMockDevice({ hasF16: true });
    const pass = createAnticrepuscularRaysPass();
    await pass.init(f16Mock.device, ring);
    expect(f16Mock.shaderLabels).toHaveLength(0);
    await pass.warmupGpu();
    expect(pass.usingF16).toBe(true);
    expect(f16Mock.shaderLabels).toContain('anticrepuscular-rays.f16');

    pass.setDebugOverride({ sunElevRad: 0.03, sunAzRad: 0 });

    const depthless = makeMockCtx(ring, view, {
      sharedMode: 'depthless',
      internalWidth: 1280,
      internalHeight: 720,
    });
    pass.encode(depthless.ctx);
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

    const rwDepth = makeMockCtx(ring, view, { sharedMode: 'writable-depth' });
    pass.encode(rwDepth.ctx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(false);
    expect(rwDepth.stats().sharedDraws).toBe(0);
    expect(rwDepth.stats().standaloneDraws).toBe(1);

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
    const pass2 = createAnticrepuscularRaysPass();
    await pass2.init(deferredMock.device, ring);
    const warmupPromise = pass2.warmupGpu();
    pass2.destroy();
    deferredMock.resolveDeferred();
    await warmupPromise;
    expect(deferredMock.stats().createBufferCount).toBe(0);

    // shader-f16 failure falls back cleanly to f32, and async pipeline rejection falls back to sync
    const fallbackMock = makeMockDevice({ hasF16: true, failF16: true, failAsync: true });
    const pass3 = createAnticrepuscularRaysPass();
    await pass3.init(fallbackMock.device, ring);
    await pass3.warmupGpu();
    expect(pass3.usingF16).toBe(false);
    expect(fallbackMock.shaderLabels).toContain('anticrepuscular-rays.f16');
    expect(fallbackMock.shaderLabels).toContain('anticrepuscular-rays');
    pass3.destroy();
  });

  it('meets Rule-9 CPU packing budget (budget: < 0.05 ms/frame, CI cap 10x = 0.5 ms)', async () => {
    const ring = openTwilightRing();
    const view = baseView();
    const scratch = createAnticrepuscularRaysScratch();
    const out = new Float32Array(ANTICREPUSCULAR_RAYS_UNIFORM_FLOATS);
    const override = { sunElevRad: 0.03, sunAzRad: 0 };

    const n = 200;
    const m = await measureBudget(() => {
      for (let i = 0; i < n; i++) {
        packAnticrepuscularRaysInto(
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
      `[anticrepuscular-rays] packAnticrepuscularRaysInto normalised=${(perFrameMs * 1e6).toFixed(1)} ns/frame (${perFrameMs.toFixed(5)} ms)`,
    );
    expect(perFrameMs).toBeLessThan(0.5);
  });

  it('wires AR_HW_DEPTH, VERTEX|FRAGMENT BGL, standalone 640x360/fallback viewport, guards, and throw cleanup', async () => {
    const bglEntries: GPUBindGroupLayoutEntry[][] = [];
    const pipelineDescs: GPURenderPipelineDescriptor[] = [];
    let writeCount = 0;
    let lastPassDesc: GPURenderPassDescriptor | null = null;
    const readPassDesc = () => lastPassDesc as GPURenderPassDescriptor | null;
    let rpViewport: number[] | null = null;
    let rpScissor: number[] | null = null;
    let rpEndCount = 0;
    let throwOnDraw = false;
    let drawnPipe: GPURenderPipeline | null = null;
    const readDrawnLabel = () => (drawnPipe as GPURenderPipeline | null)?.label;
    let sharedPipe: GPURenderPipeline | null = null;
    const readSharedLabel = () => (sharedPipe as GPURenderPipeline | null)?.label;

    const rpEnc = {
      setViewport(x: number, y: number, w: number, h: number) {
        rpViewport = [x, y, w, h];
      },
      setScissorRect(x: number, y: number, w: number, h: number) {
        rpScissor = [x, y, w, h];
      },
      setPipeline(p: GPURenderPipeline) {
        drawnPipe = p;
      },
      setBindGroup() {},
      draw() {
        if (throwOnDraw) throw new Error('boom-draw');
      },
      end() {
        rpEndCount++;
      },
    } as unknown as GPURenderPassEncoder;

    const device = {
      features: new Set(['shader-f16']),
      createShaderModule() {
        return {} as GPUShaderModule;
      },
      createBindGroupLayout(d: GPUBindGroupLayoutDescriptor) {
        bglEntries.push([...d.entries]);
        return {} as GPUBindGroupLayout;
      },
      createPipelineLayout() {
        return {} as GPUPipelineLayout;
      },
      createRenderPipelineAsync(d: GPURenderPipelineDescriptor) {
        pipelineDescs.push(d);
        return Promise.resolve({ label: d.label } as unknown as GPURenderPipeline);
      },
      createBuffer() {
        return { destroy() {} } as unknown as GPUBuffer;
      },
      createBindGroup() {
        return {} as GPUBindGroup;
      },
      queue: {
        writeBuffer() {
          writeCount++;
        },
      },
    } as unknown as GPUDevice;

    const pass = createAnticrepuscularRaysPass();
    pass.setDebugOverride({ sunElevRad: 0.03, sunAzRad: 0, strength: 1.0, timeS: 20 });
    await pass.init(device, openTwilightRing());
    await pass.warmupGpu();

    expect(bglEntries).toHaveLength(1);
    expect(bglEntries[0]?.every((e) => (e.visibility & 0x3) === 0x3)).toBe(true);
    expect(pipelineDescs).toHaveLength(2);
    expect(pipelineDescs[0]?.vertex?.constants?.AR_HW_DEPTH).toBe(0);
    expect(pipelineDescs[0]?.fragment?.constants?.AR_HW_DEPTH).toBe(0);
    expect(pipelineDescs[0]?.depthStencil).toBeUndefined();
    expect(pipelineDescs[1]?.vertex?.constants?.AR_HW_DEPTH).toBe(1);
    expect(pipelineDescs[1]?.fragment?.constants?.AR_HW_DEPTH).toBe(1);
    expect(pipelineDescs[1]?.depthStencil?.depthCompare).toBe('greater-equal');
    expect(pipelineDescs[1]?.depthStencil?.depthWriteEnabled).toBe(false);

    const view = baseView();
    const baseCtx = {
      ring: openTwilightRing(),
      view,
      timeS: 20,
      width: 640,
      height: 360,
      frameUniforms: {} as GPUBuffer,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      encoder: {
        beginRenderPass(d: GPURenderPassDescriptor) {
          lastPassDesc = d;
          return rpEnc;
        },
      } as unknown as GPUCommandEncoder,
      targets: { internalWidth: 320, internalHeight: 180 },
    } as unknown as FrameContext;

    // 1. Standalone uses ro-depth HW Early-Z pipeline, depthReadOnly, and internal viewport
    pass.encode(baseCtx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(readDrawnLabel()).toBe('anticrepuscular-rays (ro-depth)');
    expect(rpViewport).toEqual([0, 0, 320, 180]);
    expect(rpScissor).toEqual([0, 0, 320, 180]);
    const descAfterDraw = readPassDesc();
    expect(descAfterDraw?.depthStencilAttachment?.depthReadOnly).toBe(true);
    expect(
      (descAfterDraw?.colorAttachments as GPURenderPassColorAttachment[] | undefined)?.[0]?.view,
    ).toBeUndefined();
    expect(descAfterDraw?.depthStencilAttachment?.view).toBeUndefined();

    // 2. Invalid internal dims fall back cleanly to 640x360 on standalone & coalesced
    pass.encode({
      ...baseCtx,
      targets: { internalWidth: Number.NaN, internalHeight: 0 },
    } as unknown as FrameContext);
    expect(rpViewport).toEqual([0, 0, 640, 360]);
    expect(rpScissor).toEqual([0, 0, 640, 360]);

    let sharedVp: number[] | null = null;
    pass.encode({
      ...baseCtx,
      colorView: undefined,
      targets: { internalWidth: 0, internalHeight: Number.NaN },
      sharedColorPass: {
        encoder: {
          setViewport(x: number, y: number, w: number, h: number) {
            sharedVp = [x, y, w, h];
          },
          setScissorRect() {},
          setPipeline(p: GPURenderPipeline) {
            sharedPipe = p;
          },
          setBindGroup() {},
          draw() {},
        },
        hasDepth: true,
        hasReadOnlyDepth: true,
      },
    } as unknown as FrameContext);
    expect(pass.lastCoalesced).toBe(true);
    expect(sharedVp).toEqual([0, 0, 640, 360]);
    expect(readSharedLabel()).toBe('anticrepuscular-rays (ro-depth)');

    // 3. Guards skip cleanly before writeBuffer
    const writesBeforeGuard = writeCount;
    pass.encode({ ...baseCtx, frameUniforms: undefined } as unknown as FrameContext);
    expect(pass.lastSkipReason).toBe('uninitialized');
    expect(pass.lastDrawCalls).toBe(0);
    pass.encode({ ...baseCtx, colorView: undefined } as unknown as FrameContext);
    expect(pass.lastSkipReason).toBe('uninitialized');
    pass.encode({ ...baseCtx, encoder: {} } as unknown as FrameContext);
    expect(pass.lastSkipReason).toBe('uninitialized');
    expect(writeCount).toBe(writesBeforeGuard);

    // 4. Standalone draw throw still calls rp.end() and clears attachment views
    throwOnDraw = true;
    const endsBefore = rpEndCount;
    expect(() => pass.encode(baseCtx)).toThrow('boom-draw');
    expect(rpEndCount).toBe(endsBefore + 1);
    const descAfterThrow = readPassDesc();
    expect(
      (descAfterThrow?.colorAttachments as GPURenderPassColorAttachment[] | undefined)?.[0]?.view,
    ).toBeUndefined();
    expect(descAfterThrow?.depthStencilAttachment?.view).toBeUndefined();
    pass.destroy();
  });
});
