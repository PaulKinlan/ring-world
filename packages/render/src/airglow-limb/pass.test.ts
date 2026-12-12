import type { FrameContext, RingSpec, ViewState } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { createAirglowLimbScratch, packAirglowLimbInto, wrapAirglowLimbAbsS } from './model.ts';
import * as localPassModule from './pass.ts';
import {
  AIRGLOW_LIMB_PASS_ORDER,
  AIRGLOW_LIMB_SHADER_F16_WGSL,
  AIRGLOW_LIMB_SHADER_WGSL,
  createAirglowLimbPass,
  flag,
} from './pass.ts';
import {
  AIRGLOW_LIMB_MAX_HDR,
  AIRGLOW_LIMB_UNIFORM_BYTES,
  AIRGLOW_LIMB_UNIFORM_FLOATS,
} from './types.ts';

function openRing(overrides: Partial<RingSpec> = {}): RingSpec {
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
    h: 120,
    yaw: 0,
    pitch: 0.08,
    fovRad: 1.0472,
    timeS: 0,
    ...overrides,
  } as ViewState;
}

function makeMockDevice(opts: { hasF16?: boolean; deferPipeline?: boolean } = {}) {
  const pendingResolvers: Array<(p: GPURenderPipeline) => void> = [];
  let createBufferCount = 0;
  let destroyBufferCount = 0;
  let writeBufferCount = 0;
  let createBindGroupCount = 0;
  const shaderLabels: string[] = [];

  const mockPipeline = { label: 'airglow-limb-pipe' } as unknown as GPURenderPipeline;
  const mockDevice = {
    features: new Set(opts.hasF16 ? ['shader-f16'] : []),
    createShaderModule(desc: { label?: string; code: string }) {
      shaderLabels.push(desc.label ?? '');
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
      createBindGroupCount++;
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
    stats: () => ({
      createBufferCount,
      destroyBufferCount,
      writeBufferCount,
      createBindGroupCount,
    }),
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

describe('AirglowLimbPass (Node unit & contract tests)', () => {
  it('auto-discovers cleanly behind ?flags=airglow-limb at unused order 352', () => {
    expect(flag).toBe('airglow-limb');
    expect(AIRGLOW_LIMB_PASS_ORDER).toBe(352);

    const discovered = [{ id: 'airglow-limb', module: localPassModule }] satisfies PassEntry[];
    const withoutFlag = enabledPasses(discovered, new Set());
    expect(withoutFlag.some((p) => p.id === 'airglow-limb')).toBe(false);

    const withFlag = enabledPasses(discovered, new Set(['airglow-limb']));
    const entry = withFlag.find((p) => p.id === 'airglow-limb');
    expect(entry).toBeDefined();
    const inst = entry?.module.default();
    expect(inst?.name).toBe('airglow-limb');
    expect(inst?.order).toBe(352);
  });

  it('fast-skips closed O’Neill cylinders, vacuum, wrecked rings, daylight, and disabled overrides with 0 draws', () => {
    const scratch = createAirglowLimbScratch();
    const out = new Float32Array(AIRGLOW_LIMB_UNIFORM_FLOATS);
    const view = baseView();

    const cyl = packAirglowLimbInto(
      cylinderRing(),
      view,
      0,
      1920,
      1080,
      false,
      { sunElevRad: -0.35 },
      scratch,
      out,
      false,
    );
    expect(cyl.active).toBe(false);
    expect(cyl.reason).toBe('cylinder');

    const vac = packAirglowLimbInto(
      openRing({ atmosphere: { ...debugRing().atmosphere, density: 0.01 } }),
      view,
      0,
      1920,
      1080,
      false,
      { sunElevRad: -0.35 },
      scratch,
      out,
      false,
    );
    expect(vac.active).toBe(false);
    expect(vac.reason).toBe('vacuum');

    const wrecked = packAirglowLimbInto(
      { ...openRing(), condition: 'wrecked' } as unknown as RingSpec,
      view,
      0,
      1920,
      1080,
      false,
      { sunElevRad: -0.35 },
      scratch,
      out,
      false,
    );
    expect(wrecked.active).toBe(false);
    expect(wrecked.reason).toBe('wrecked');

    const day = packAirglowLimbInto(
      openRing(),
      view,
      0,
      1920,
      1080,
      false,
      { sunElevRad: 0.45 },
      scratch,
      out,
      false,
    );
    expect(day.active).toBe(false);
    expect(day.reason).toBe('daylight');

    const disabled = packAirglowLimbInto(
      openRing(),
      view,
      0,
      1920,
      1080,
      false,
      { sunElevRad: -0.35, strength: 0 },
      scratch,
      out,
      false,
    );
    expect(disabled.active).toBe(false);
    expect(disabled.reason).toBe('disabled');
  });

  it('activates cleanly at night with left-handed Arcward camera basis, altitude boost, and reducedMotion freeze', () => {
    const scratch = createAirglowLimbScratch();
    const outLow = new Float32Array(AIRGLOW_LIMB_UNIFORM_FLOATS);
    const outHigh = new Float32Array(AIRGLOW_LIMB_UNIFORM_FLOATS);
    const ring = openRing();

    const low = packAirglowLimbInto(
      ring,
      baseView({ h: 50, yaw: 0, pitch: 0 }),
      42,
      1920,
      1080,
      false,
      { sunElevRad: -0.35 },
      scratch,
      outLow,
      false,
    );
    expect(low.active).toBe(true);
    expect(low.reason).toBe('active');
    expect(low.strength).toBeGreaterThan(0.5);
    // Left-handed Arcward basis at yaw=0, pitch=0: fwd=(1,0,0), right=(0,1,0), up=(0,0,1)
    expect(outLow[0]).toBeCloseTo(1, 5);
    expect(outLow[1]).toBeCloseTo(0, 5);
    expect(outLow[2]).toBeCloseTo(0, 5);
    expect(outLow[4]).toBeCloseTo(0, 5);
    expect(outLow[5]).toBeCloseTo(1, 5);
    expect(outLow[6]).toBeCloseTo(0, 5);
    expect(outLow[8]).toBeCloseTo(0, 5);
    expect(outLow[9]).toBeCloseTo(0, 5);
    expect(outLow[10]).toBeCloseTo(1, 5);
    expect(outLow[11]).toBeCloseTo(AIRGLOW_LIMB_MAX_HDR, 5);
    expect(outLow[13]).toBeCloseTo(42, 5);
    expect(outLow[15]).toBe(0);

    // High altitude boosts limb prominence; reducedMotion freezes animTimeS to exact 0
    const high = packAirglowLimbInto(
      ring,
      baseView({ h: 10_000, yaw: 0, pitch: 0 }),
      42,
      1920,
      1080,
      true,
      { sunElevRad: -0.35, strength: 0.7 },
      scratch,
      outHigh,
      false,
    );
    expect(high.active).toBe(true);
    expect(outHigh[13]).toBe(0);
    expect(outHigh[15]).toBe(1);
    const highStrength = high.strength;

    const lowScaled = packAirglowLimbInto(
      ring,
      baseView({ h: 50, yaw: 0, pitch: 0 }),
      42,
      1920,
      1080,
      true,
      { sunElevRad: -0.35, strength: 0.7 },
      scratch,
      outLow,
      false,
    );
    expect(highStrength).toBeGreaterThan(lowScaled.strength);
  });

  it('produces valid WGSL for both f32 and shader-f16 with open-sky depth gate and zero forbidden builtins', () => {
    for (const [label, wgsl] of [
      ['f32', AIRGLOW_LIMB_SHADER_WGSL],
      ['f16', AIRGLOW_LIMB_SHADER_F16_WGSL],
    ] as const) {
      expect(wgsl).toContain('sceneDepth > 1e-6');
      expect(wgsl).toContain('clampAirglowLimbHdr');
      expect(wgsl).toContain('out.pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);');
      expect(wgsl).not.toContain('out.pos = vec4<f32>(2.0, 2.0, 2.0, 1.0);');
      expect(wgsl).not.toContain('pow(');
      expect(wgsl).not.toContain('dpdx(');
      expect(wgsl).not.toContain('dpdy(');
      expect(wgsl).not.toContain('fwidth(');
      expect(wgsl).not.toMatch(/\bdiscard\b/);
      expect(wgsl).not.toMatch(/\b([a-zA-Z_]\w*)\s*==\s*\1\b/);
      expect(wgsl).toContain('@vertex');
      expect(wgsl).toContain('@fragment');
      if (label === 'f16') {
        expect(wgsl).toContain('enable f16;');
        expect(wgsl).toContain('alias ag_f = f16;');
      } else {
        expect(wgsl).not.toContain('enable f16;');
        expect(wgsl).toContain('alias ag_f = f32;');
      }
    }
  });

  it('coalesces into depthless and read-only-depth sharedColorPass, falls back on writable depth, and handles dynres + f16 + stale init + destroy', async () => {
    const ring = openRing();
    const view = baseView();

    // 1. Lazy boot: 0 shader modules on init(), compiles shader-f16 on warmupGpu() or first active draw
    const f16Mock = makeMockDevice({ hasF16: true });
    const pass = createAirglowLimbPass();
    await pass.init(f16Mock.device, ring);
    expect(f16Mock.shaderLabels).toHaveLength(0);
    await pass.warmupGpu();
    expect(pass.usingF16).toBe(true);
    expect(f16Mock.shaderLabels).toContain('airglow-limb.f16');

    pass.setDebugOverride({ sunElevRad: -0.35 });

    // Depthless shared pass with dynres internal viewport
    const depthless = makeMockCtx(ring, view, {
      sharedMode: 'depthless',
      internalWidth: 1280,
      internalHeight: 720,
    });
    pass.encode(depthless.ctx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(true);
    expect(depthless.stats().sharedDraws).toBe(1);
    expect(depthless.stats().standaloneDraws).toBe(0);
    expect(depthless.stats().viewportArgs).toEqual([0, 0, 1280, 720]);

    // Read-only-depth shared pass
    const roDepth = makeMockCtx(ring, view, { sharedMode: 'readonly-depth' });
    pass.encode(roDepth.ctx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(true);
    expect(roDepth.stats().sharedDraws).toBe(1);

    // Writable-depth shared pass MUST NOT coalesce (avoids sampling writable depth attachment)
    const rwDepth = makeMockCtx(ring, view, { sharedMode: 'writable-depth' });
    pass.encode(rwDepth.ctx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(false);
    expect(rwDepth.stats().sharedDraws).toBe(0);
    expect(rwDepth.stats().standaloneDraws).toBe(1);

    // Cylinder ring passed via ctx.ring overrides cached open ring cleanly -> 0 draws
    const cylCtx = makeMockCtx(cylinderRing(), view, { sharedMode: 'depthless' });
    pass.encode(cylCtx.ctx);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('cylinder');
    expect(cylCtx.stats().sharedDraws).toBe(0);

    // Destroy cleans up GPU buffer and disables subsequent encodes
    pass.destroy();
    expect(f16Mock.stats().destroyBufferCount).toBe(1);
    pass.encode(depthless.ctx);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('uninitialized');

    // 2. Stale async warmup cancelled cleanly by destroy() before pipeline resolves
    const deferredMock = makeMockDevice({ hasF16: false, deferPipeline: true });
    const pass2 = createAirglowLimbPass();
    await pass2.init(deferredMock.device, ring);
    const warmupPromise = pass2.warmupGpu();
    pass2.destroy();
    deferredMock.resolveDeferred();
    await warmupPromise;
    expect(deferredMock.stats().createBufferCount).toBe(0);
  });

  it('meets Rule-9 CPU packing budget (budget: < 0.05 ms/frame, CI cap 10x = 0.5 ms)', async () => {
    const ring = openRing();
    const view = baseView();
    const scratch = createAirglowLimbScratch();
    const out = new Float32Array(AIRGLOW_LIMB_UNIFORM_FLOATS);
    const override = { sunElevRad: -0.35 };

    const n = 200;
    const m = await measureBudget(() => {
      for (let i = 0; i < n; i++) {
        packAirglowLimbInto(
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
      `[airglow-limb] packAirglowLimbInto normalised=${(perFrameMs * 1e6).toFixed(1)} ns/frame (${perFrameMs.toFixed(5)} ms)`,
    );
    expect(perFrameMs).toBeLessThan(0.5);
  });

  it('wires AG_HW_DEPTH, VERTEX|FRAGMENT BGL, standalone 640x360/fallback viewport, guards, and throw cleanup', async () => {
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
    let lastVertexCount = 0;
    let sharedPipe: GPURenderPipeline | null = null;
    const readSharedLabel = () => (sharedPipe as GPURenderPipeline | null)?.label;
    let sharedVertexCount = 0;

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
      draw(vc: number) {
        lastVertexCount = vc;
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

    const pass = createAirglowLimbPass();
    pass.setDebugOverride({ sunElevRad: -0.35, strength: 1.0, timeS: 20 });
    await pass.init(device, openRing());
    await pass.warmupGpu();

    expect(bglEntries).toHaveLength(1);
    expect(bglEntries[0]?.every((e) => (e.visibility & 0x3) === 0x3)).toBe(true);
    expect(pipelineDescs).toHaveLength(2);
    expect(pipelineDescs[0]?.vertex?.constants?.AG_HW_DEPTH).toBe(0);
    expect(pipelineDescs[0]?.fragment?.constants?.AG_HW_DEPTH).toBe(0);
    expect(pipelineDescs[0]?.depthStencil).toBeUndefined();
    expect(pipelineDescs[1]?.vertex?.constants?.AG_HW_DEPTH).toBe(1);
    expect(pipelineDescs[1]?.fragment?.constants?.AG_HW_DEPTH).toBe(1);
    expect(pipelineDescs[1]?.depthStencil?.depthCompare).toBe('greater-equal');
    expect(pipelineDescs[1]?.depthStencil?.depthWriteEnabled).toBe(false);

    const view = baseView();
    const baseCtx = {
      ring: openRing(),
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

    // 1. Standalone uses ro-depth HW Early-Z pipeline, depthReadOnly, 6-vert quad, and internal viewport
    pass.encode(baseCtx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(lastVertexCount).toBe(6);
    expect(readDrawnLabel()).toBe('airglow-limb (ro-depth)');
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
          draw(vc: number) {
            sharedVertexCount = vc;
          },
        },
        hasDepth: true,
        hasReadOnlyDepth: true,
      },
    } as unknown as FrameContext);
    expect(pass.lastCoalesced).toBe(true);
    expect(sharedVertexCount).toBe(6);
    expect(sharedVp).toEqual([0, 0, 640, 360]);
    expect(readSharedLabel()).toBe('airglow-limb (ro-depth)');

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

  it('handles overflow-safe ts0 wrap, mixed-case wrecked, 0-byte steady-state uniform dedup, and async-to-sync + shader-f16 fallback', async () => {
    const ring = openRing();
    const wrapped = wrapAirglowLimbAbsS({ ts0: 1e305, s: 17.75 }, ring.circumferenceM);
    expect(Number.isFinite(wrapped)).toBe(true);
    expect(wrapped).toBeGreaterThanOrEqual(0);
    expect(wrapped).toBeLessThan(ring.circumferenceM);
    expect(Object.is(wrapAirglowLimbAbsS({ ts0: 0, s: -0 }, ring.circumferenceM), 0)).toBe(true);

    const scratch = createAirglowLimbScratch();
    const out = new Float32Array(AIRGLOW_LIMB_UNIFORM_FLOATS);
    expect(
      packAirglowLimbInto(
        { ...ring, condition: '  WRECKED ' } as unknown as RingSpec,
        baseView(),
        0,
        1920,
        1080,
        false,
        { sunElevRad: -0.35 },
        scratch,
        out,
        false,
      ),
    ).toMatchObject({ active: false, reason: 'wrecked' });

    const shaderLabels: string[] = [];
    let writeCount = 0;
    let syncAttempts = 0;
    const fbDevice = {
      features: new Set(['shader-f16']),
      createShaderModule: (desc: { label?: string }) => {
        shaderLabels.push(desc.label ?? '');
        return {} as GPUShaderModule;
      },
      createBindGroupLayout: () => ({}) as GPUBindGroupLayout,
      createPipelineLayout: () => ({}) as GPUPipelineLayout,
      createRenderPipelineAsync: async () => {
        throw new Error('async failed');
      },
      createRenderPipeline: () => {
        syncAttempts += 1;
        if (syncAttempts === 1) throw new Error('f16 rejected');
        return {} as GPURenderPipeline;
      },
      createBuffer: () => ({ destroy: () => {} }) as unknown as GPUBuffer,
      createBindGroup: () => ({}) as GPUBindGroup,
      queue: {
        writeBuffer: () => {
          writeCount += 1;
        },
      },
    } as unknown as GPUDevice;

    const pass = createAirglowLimbPass({ reducedMotion: true });
    await pass.init(fbDevice, ring);
    await pass.warmupGpu();
    expect(pass.usingF16).toBe(false);
    expect(shaderLabels).toEqual(['airglow-limb.f16', 'airglow-limb']);

    pass.setDebugOverride({ sunElevRad: -0.35 });
    const ctxA = makeMockCtx(ring, baseView({ timeS: 10 }), { sharedMode: 'readonly-depth' });
    pass.encode(ctxA.ctx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastUploadedBytes).toBe(AIRGLOW_LIMB_UNIFORM_BYTES);
    expect(writeCount).toBe(1);

    const ctxB = makeMockCtx(ring, baseView({ timeS: 600 }), { sharedMode: 'readonly-depth' });
    pass.encode(ctxB.ctx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(writeCount).toBe(1);
    pass.destroy();
  });
});
