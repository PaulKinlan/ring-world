// Node unit & contract tests for `?flags=green-flash`
// (Sunset & Sunrise Atmospheric Dispersion Emerald Green Flash).
import { type FrameContext, PASS_ORDER, type RingSpec, type ViewState } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import {
  createGreenFlashScratch,
  isGreenFlashInFrustum,
  packGreenFlashInto,
  wrapGreenFlashAbsS,
} from './model.ts';
import * as localPassModule from './pass.ts';
import {
  createGreenFlashPass,
  flag,
  GREEN_FLASH_PASS_ORDER,
  GREEN_FLASH_SHADER_F16_WGSL,
  GREEN_FLASH_SHADER_WGSL,
} from './pass.ts';
import { GREEN_FLASH_FLAG, GREEN_FLASH_MAX_HDR, GREEN_FLASH_UNIFORM_FLOATS } from './types.ts';

function openRingSpec(overrides: Partial<RingSpec> = {}): RingSpec {
  const base = debugRing();
  return {
    ...base,
    seed: 20261209n,
    atmosphere: { ...base.atmosphere, density: 1.0 },
    ...overrides,
  };
}

function baseView(overrides: Partial<ViewState> = {}): ViewState {
  return {
    ts0: 0,
    s: 0,
    u: 0,
    h: 50,
    yaw: 0, // looking straight spinward (`+s`) at the horizon
    pitch: 0.01,
    fovRad: Math.PI / 3,
    timeS: 100,
    ...overrides,
  } as ViewState;
}

function makeFakeDevice(opts: { hasF16?: boolean; deferPipeline?: boolean } = {}) {
  const pendingResolvers: Array<(p: GPURenderPipeline) => void> = [];
  const writeBuffer = vi.fn();
  const destroyBuffer = vi.fn();
  const createBindGroup = vi.fn(() => ({ label: 'bg' }) as unknown as GPUBindGroup);
  const device = {
    features: new Set(opts.hasF16 ? ['shader-f16'] : []),
    createBindGroupLayout: vi.fn(() => ({}) as unknown as GPUBindGroupLayout),
    createShaderModule: vi.fn(() => ({}) as unknown as GPUShaderModule),
    createPipelineLayout: vi.fn(() => ({}) as unknown as GPUPipelineLayout),
    createRenderPipeline: vi.fn(
      (desc: GPURenderPipelineDescriptor) =>
        ({ label: desc.label ?? 'pipe' }) as unknown as GPURenderPipeline,
    ),
    createRenderPipelineAsync: vi.fn(
      (desc: GPURenderPipelineDescriptor) =>
        new Promise<GPURenderPipeline>((resolve) => {
          const pipe = { label: desc.label ?? 'pipe' } as unknown as GPURenderPipeline;
          if (opts.deferPipeline) {
            pendingResolvers.push(resolve);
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
    finishPipeline: () => {
      while (pendingResolvers.length > 0) {
        pendingResolvers.shift()?.({ label: 'deferred' } as unknown as GPURenderPipeline);
      }
    },
  };
}

describe('GreenFlashPass (Node unit & contract tests)', () => {
  it('auto-discovers behind ?flags=green-flash at unused order 379 (PASS_ORDER.clouds + 69)', () => {
    expect(flag).toBe(GREEN_FLASH_FLAG);
    expect(GREEN_FLASH_PASS_ORDER).toBe(PASS_ORDER.clouds + 69);
    expect(GREEN_FLASH_PASS_ORDER).toBe(379);

    const all = [{ id: 'green-flash', module: localPassModule }] satisfies PassEntry[];
    expect(enabledPasses(all, new Set()).some((p) => p.id === GREEN_FLASH_FLAG)).toBe(false);
    const active = enabledPasses(all, new Set([GREEN_FLASH_FLAG]));
    const entry = active.find((p) => p.id === GREEN_FLASH_FLAG);
    expect(entry).toBeDefined();
    const pass = entry?.module.default();
    expect(pass?.name).toBe('green-flash');
    expect(pass?.order).toBe(379);
  });

  it('activates inside sunElevRad [-0.018, +0.028] on atmospheric open rings and skips out-of-window, cylinder, vacuum, wrecked, away-from-sun, zero-viewport, and disabled', () => {
    const out = new Float32Array(GREEN_FLASH_UNIFORM_FLOATS);
    const scratch = createGreenFlashScratch();
    const ring = openRingSpec();
    const view = baseView({ yaw: 0, pitch: 0.01 });

    // Peak horizon-kissing Green Flash (`sunElevRad = +0.005`, `sunVisible = 0.8`, `sunAzimuthRad = 0`)
    const ok = packGreenFlashInto(
      ring,
      view,
      100,
      1280,
      720,
      false,
      { sunElevRad: 0.005, sunVisible: 0.8, sunAzimuthRad: 0 },
      scratch,
      out,
      false,
    );
    expect(ok.active).toBe(true);
    expect(ok.reason).toBe('active');
    expect(ok.strength).toBeGreaterThan(0.8);
    expect(out[19]).toBeCloseTo(GREEN_FLASH_MAX_HDR, 6);
    const reused = packGreenFlashInto(
      ring,
      view,
      100,
      1280,
      720,
      false,
      { sunElevRad: -0.025, sunVisible: 0.8, sunAzimuthRad: 0 },
      scratch,
      out,
      false,
    );
    expect(reused).toBe(ok);
    expect(reused.reason).toBe('out-of-window');

    // Out-of-window skips: below -0.018, above +0.028, or eclipsed (`sunVisible <= 0.05`)
    expect(
      packGreenFlashInto(
        ring,
        view,
        100,
        1280,
        720,
        false,
        { sunElevRad: -0.025, sunVisible: 0.8, sunAzimuthRad: 0 },
        scratch,
        out,
        false,
      ).reason,
    ).toBe('out-of-window');
    expect(
      packGreenFlashInto(
        ring,
        view,
        100,
        1280,
        720,
        false,
        { sunElevRad: 0.05, sunVisible: 0.8, sunAzimuthRad: 0 },
        scratch,
        out,
        false,
      ).reason,
    ).toBe('out-of-window');
    expect(
      packGreenFlashInto(
        ring,
        view,
        100,
        1280,
        720,
        false,
        { sunElevRad: 0.005, sunVisible: 0.02, sunAzimuthRad: 0 },
        scratch,
        out,
        false,
      ).reason,
    ).toBe('out-of-window');

    // Closed O'Neill cylinder -> strict 0-draw skip
    const cyl = openRingSpec({ ends: 'caps', bands: 6 });
    expect(
      packGreenFlashInto(
        cyl,
        view,
        100,
        1280,
        720,
        false,
        { sunElevRad: 0.005, sunVisible: 0.8, sunAzimuthRad: 0 },
        scratch,
        out,
        false,
      ).reason,
    ).toBe('cylinder');

    // Airless vacuum ring -> strict 0-draw skip
    const vac = openRingSpec({ atmosphere: { ...ring.atmosphere, density: 0.01 } });
    expect(
      packGreenFlashInto(
        vac,
        view,
        100,
        1280,
        720,
        false,
        { sunElevRad: 0.005, sunVisible: 0.8, sunAzimuthRad: 0 },
        scratch,
        out,
        false,
      ).reason,
    ).toBe('vacuum');

    // Wrecked ring -> strict 0-draw skip
    const wrecked = { ...ring, condition: 'wrecked' } as RingSpec;
    expect(
      packGreenFlashInto(
        wrecked,
        view,
        100,
        1280,
        720,
        false,
        { sunElevRad: 0.005, sunVisible: 0.8, sunAzimuthRad: 0 },
        scratch,
        out,
        false,
      ).reason,
    ).toBe('wrecked');

    // Looking opposite the rising/setting sun (`yaw = PI` vs `sunAzimuthRad = 0`) -> away-from-sun skip
    expect(
      packGreenFlashInto(
        ring,
        baseView({ yaw: Math.PI, pitch: 0.01 }),
        100,
        1280,
        720,
        false,
        { sunElevRad: 0.005, sunVisible: 0.8, sunAzimuthRad: 0 },
        scratch,
        out,
        false,
      ).reason,
    ).toBe('away-from-sun');

    // Zero viewport & disabled strength
    expect(
      packGreenFlashInto(
        ring,
        view,
        100,
        0,
        720,
        false,
        { sunElevRad: 0.005, sunVisible: 0.8, sunAzimuthRad: 0 },
        scratch,
        out,
        false,
      ).reason,
    ).toBe('zero-viewport');
    expect(
      packGreenFlashInto(
        ring,
        view,
        100,
        1280,
        720,
        false,
        { sunElevRad: 0.005, sunVisible: 0.8, sunAzimuthRad: 0, strength: 0 },
        scratch,
        out,
        false,
      ).reason,
    ).toBe('disabled');
  });

  it('uses conservative frustum check and freezes uniforms byte-for-byte under reducedMotion', () => {
    expect(isGreenFlashInFrustum(1, 0, 0, 1.0, 0.577, 1, 0, 0.013)).toBe(true);
    expect(isGreenFlashInFrustum(-1, 0, 0, 1.0, 0.577, 1, 0, 0.013)).toBe(false);
    expect(isGreenFlashInFrustum(0, 0, 1, 0.5, 0.5, 1, 0, 0.013)).toBe(false);

    const ring = openRingSpec();
    const view = baseView({ yaw: 0, pitch: 0.01 });
    const scratch = createGreenFlashScratch();
    const out1 = new Float32Array(GREEN_FLASH_UNIFORM_FLOATS);
    const out2 = new Float32Array(GREEN_FLASH_UNIFORM_FLOATS);
    packGreenFlashInto(
      ring,
      view,
      100,
      1280,
      720,
      true,
      { sunElevRad: 0.005, sunVisible: 0.85, sunAzimuthRad: 0, timeS: 10 },
      scratch,
      out1,
      false,
    );
    packGreenFlashInto(
      ring,
      view,
      100,
      1280,
      720,
      true,
      { sunElevRad: 0.005, sunVisible: 0.85, sunAzimuthRad: 0, timeS: 950 },
      scratch,
      out2,
      false,
    );
    expect(Array.from(out1)).toEqual(Array.from(out2));
    expect(out1[17]).toBe(0);
  });

  it('satisfies WGSL static safety invariants (f16 + f32, zero pow/derivatives, lo < hi smoothstep, horizon & azimuth early-outs before depth load)', () => {
    for (const src of [GREEN_FLASH_SHADER_WGSL, GREEN_FLASH_SHADER_F16_WGSL]) {
      const codeOnly = src.replace(/\/\/[^\n]*/g, '');
      expect(codeOnly).toContain('clampGreenFlashHdr(');
      expect(codeOnly).not.toMatch(/\bpow\s*\(/);
      expect(codeOnly).not.toMatch(/\b(dpdx|dpdy|fwidth)\b/);
      const horizonIdx = codeOnly.indexOf('if (absZ > 0.09)');
      const azIdx = codeOnly.indexOf('if (azDot < 0.965)');
      const depthIdx = codeOnly.indexOf('textureLoad(depthTex');
      expect(horizonIdx).toBeGreaterThan(0);
      expect(azIdx).toBeGreaterThan(horizonIdx);
      expect(depthIdx).toBeGreaterThan(azIdx);

      const smoothstepMatches = codeOnly.matchAll(/smoothstep\(\s*([-0-9.]+)\s*,\s*([-0-9.]+)/g);
      let count = 0;
      for (const m of smoothstepMatches) {
        count++;
        const lo = Number(m[1]);
        const hi = Number(m[2]);
        expect(lo).toBeLessThan(hi);
      }
      expect(count).toBeGreaterThanOrEqual(2);
    }
    expect(GREEN_FLASH_SHADER_F16_WGSL).toContain('enable f16;');
    expect(GREEN_FLASH_SHADER_WGSL).not.toContain('enable f16;');
  });

  it('coalesces into sharedColorPass with dynres viewport, skips writeBuffer when inactive, and handles stale init / destroy', async () => {
    const { device, writeBuffer, destroyBuffer } = makeFakeDevice({ hasF16: true });
    const pass = createGreenFlashPass();
    await pass.init(device);
    await pass.warmupGpu();
    expect(pass.usingF16).toBe(true);

    pass.setRing(openRingSpec());
    pass.setDebugOverride({ sunElevRad: 0.005, sunVisible: 0.85, sunAzimuthRad: 0 });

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
      timeS: 100,
      view: baseView({ yaw: 0, pitch: 0.01 }),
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
    expect(setViewport).toHaveBeenCalledWith(0, 0, 960, 540, 0, 1);
    expect(setScissorRect).toHaveBeenCalledWith(0, 0, 960, 540);
    expect(draw).toHaveBeenCalledWith(3, 1);
    expect(writeBuffer).toHaveBeenCalledTimes(1);

    // Away-from-sun frame must emit 0 draws and 0 writeBuffers
    const awayCtx = {
      ...baseCtx,
      view: baseView({ yaw: Math.PI, pitch: 0.01 }),
    } as unknown as FrameContext;
    pass.encode(awayCtx);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('away-from-sun');
    expect(writeBuffer).toHaveBeenCalledTimes(1);

    // Missing frameUniforms skips safely without drawing or rebuilding bind group.
    const noFuCtx = { ...baseCtx, frameUniforms: undefined } as unknown as FrameContext;
    pass.encode(noFuCtx);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('uninitialized');
    expect(writeBuffer).toHaveBeenCalledTimes(1);

    // Standalone fallback applies 5-arg HiFi-TAA viewport and reuses #passDesc across calls.
    const saViewport = vi.fn();
    const saScissor = vi.fn();
    const saDraw = vi.fn();
    const saDescs: GPURenderPassDescriptor[] = [];
    const saCtx = {
      ...baseCtx,
      sharedColorPass: undefined,
      encoder: {
        beginRenderPass: vi.fn((desc: GPURenderPassDescriptor) => {
          saDescs.push(desc);
          return {
            setViewport: saViewport,
            setScissorRect: saScissor,
            setPipeline: vi.fn(),
            setBindGroup: vi.fn(),
            draw: saDraw,
            end: vi.fn(),
          } as unknown as GPURenderPassEncoder;
        }),
      } as unknown as GPUCommandEncoder,
    } as unknown as FrameContext;
    pass.encode(saCtx);
    expect(pass.lastUploadedBytes).toBe(0);
    pass.encode(saCtx);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(writeBuffer).toHaveBeenCalledTimes(1);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(false);
    expect(saViewport).toHaveBeenCalledWith(0, 0, 960, 540, 0, 1);
    expect(saScissor).toHaveBeenCalledWith(0, 0, 960, 540);
    expect(saDraw).toHaveBeenCalledTimes(2);
    expect(saDescs).toHaveLength(2);
    expect(saDescs[0]).toBe(saDescs[1]);

    // Destroy cleans buffer and prevents further draws
    pass.destroy();
    expect(destroyBuffer).toHaveBeenCalledTimes(1);
    pass.encode(baseCtx);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('uninitialized');

    // Stale warmup cancellation after destroy()
    const deferred = makeFakeDevice({ hasF16: false, deferPipeline: true });
    const pass2 = createGreenFlashPass();
    await pass2.init(deferred.device);
    const warmupPromise = pass2.warmupGpu();
    pass2.destroy();
    deferred.finishPipeline();
    await warmupPromise;
    pass2.encode(baseCtx);
    expect(pass2.lastDrawCalls).toBe(0);
    expect(pass2.lastSkipReason).toBe('uninitialized');
  });

  it('meets Rule-9 CPU packing budget (budget: < 0.05 ms/frame, CI cap 10x = 0.5 ms)', async () => {
    const ring = openRingSpec();
    const view = baseView({ yaw: 0, pitch: 0.01 });
    const scratch = createGreenFlashScratch();
    const out = new Float32Array(GREEN_FLASH_UNIFORM_FLOATS);

    const sample = await measureBudget(() => {
      packGreenFlashInto(
        ring,
        view,
        100,
        1920,
        1080,
        false,
        { sunElevRad: 0.005, sunVisible: 0.85, sunAzimuthRad: 0 },
        scratch,
        out,
        false,
      );
    });

    console.log(
      `[green-flash] packGreenFlashInto normalised=${(sample.normalisedMs * 1e6).toFixed(1)} ns/frame (${sample.normalisedMs.toFixed(5)} ms)`,
    );
    // Real budget: 0.05 ms/frame; CI threshold 10x = 0.5 ms/frame per AGENTS.md rule 9.
    expect(sample.normalisedMs).toBeLessThan(0.5);
  });

  it('compiles GF_HW_DEPTH Early-Z pipeline, binds depthReadOnly standalone with 5-arg 640x360 fallback, guards invalid encoder, and cleans views on throw', async () => {
    expect(GREEN_FLASH_SHADER_WGSL).toContain('override GF_HW_DEPTH: bool = false');
    expect(GREEN_FLASH_SHADER_WGSL).toContain('if (!GF_HW_DEPTH)');
    expect(GREEN_FLASH_SHADER_F16_WGSL).toContain('textureDimensions(depthTex, 0)');
    expect(GREEN_FLASH_SHADER_F16_WGSL).not.toContain('discard;');

    const bglVis: number[] = [];
    const pipeDescs: GPURenderPipelineDescriptor[] = [];
    let throwInEnd = false;
    let lastPassDesc: GPURenderPassDescriptor | null = null;
    const saCalls: string[] = [];

    const dev = {
      features: new Set(['shader-f16']),
      createShaderModule: () => ({}) as GPUShaderModule,
      createBindGroupLayout: (desc: GPUBindGroupLayoutDescriptor) => {
        for (const entry of desc.entries) bglVis.push(entry.visibility);
        return {} as GPUBindGroupLayout;
      },
      createPipelineLayout: () => ({}) as GPUPipelineLayout,
      createRenderPipelineAsync: async (desc: GPURenderPipelineDescriptor) => {
        pipeDescs.push(desc);
        return { label: desc.label } as unknown as GPURenderPipeline;
      },
      createBuffer: () => ({ destroy() {} }) as unknown as GPUBuffer,
      createBindGroup: () => ({}) as GPUBindGroup,
      queue: { writeBuffer() {} },
    } as unknown as GPUDevice;

    const ring = openRingSpec();
    const pass = createGreenFlashPass();
    await pass.init(dev);
    await pass.warmupGpu();
    pass.setRing(ring);
    pass.setDebugOverride({ sunElevRad: 0.005, sunVisible: 0.85, sunAzimuthRad: 0 });

    expect(bglVis).toEqual([0x3, 0x3, 0x3]);
    expect(pipeDescs).toHaveLength(2);
    expect(pipeDescs[0]?.vertex.constants).toEqual({ GF_HW_DEPTH: 0 });
    expect(pipeDescs[0]?.fragment?.constants).toEqual({ GF_HW_DEPTH: 0 });
    expect(pipeDescs[0]?.depthStencil).toBeUndefined();
    expect(pipeDescs[1]?.vertex.constants).toEqual({ GF_HW_DEPTH: 1 });
    expect(pipeDescs[1]?.fragment?.constants).toEqual({ GF_HW_DEPTH: 1 });
    expect(pipeDescs[1]?.depthStencil).toMatchObject({
      depthWriteEnabled: false,
      depthCompare: 'greater-equal',
    });

    const mkSaCtx = (
      opts: { iw?: number; ih?: number; badEnc?: boolean; noColor?: boolean } = {},
    ) =>
      ({
        ring,
        view: baseView({ yaw: 0, pitch: 0.01 }),
        timeS: 100,
        width: 1280,
        height: 720,
        frameUniforms: {} as GPUBuffer,
        colorView: opts.noColor ? undefined : ({ id: 'c' } as unknown as GPUTextureView),
        depthView: { id: 'd' } as unknown as GPUTextureView,
        targets:
          opts.iw !== undefined || opts.ih !== undefined
            ? { internalWidth: opts.iw, internalHeight: opts.ih }
            : undefined,
        encoder: (opts.badEnc
          ? {}
          : {
              beginRenderPass(desc: GPURenderPassDescriptor) {
                lastPassDesc = desc;
                return {
                  setViewport(x: number, y: number, w: number, h: number, mn: number, mx: number) {
                    saCalls.push(`vp:${x},${y},${w},${h},${mn},${mx}`);
                  },
                  setScissorRect(x: number, y: number, w: number, h: number) {
                    saCalls.push(`sc:${x},${y},${w},${h}`);
                  },
                  setPipeline(p: GPURenderPipeline) {
                    saCalls.push(`pipe:${p.label}`);
                  },
                  setBindGroup() {},
                  draw(vc: number, ic: number) {
                    saCalls.push(`draw:${vc},${ic}`);
                  },
                  end() {
                    if (throwInEnd) throw new Error('boom');
                  },
                };
              },
            }) as unknown as GPUCommandEncoder,
      }) as unknown as FrameContext;

    pass.encode(mkSaCtx({ noColor: true }));
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('uninitialized');

    pass.encode(mkSaCtx({ badEnc: true }));
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('uninitialized');

    pass.encode(mkSaCtx({ iw: 640, ih: 360 }));
    expect(pass.lastDrawCalls).toBe(1);
    expect(saCalls).toEqual([
      'vp:0,0,640,360,0,1',
      'sc:0,0,640,360',
      'pipe:green-flash (ro-depth)',
      'draw:3,1',
    ]);
    const readPassDesc = () => lastPassDesc as GPURenderPassDescriptor | null;
    expect(Array.from(readPassDesc()?.colorAttachments ?? [])[0]?.view).toBeUndefined();
    expect(readPassDesc()?.depthStencilAttachment?.depthReadOnly).toBe(true);
    expect(readPassDesc()?.depthStencilAttachment?.view).toBeUndefined();

    saCalls.length = 0;
    pass.encode(mkSaCtx({ iw: Number.NaN, ih: 0 }));
    expect(saCalls.slice(0, 2)).toEqual(['vp:0,0,1280,720,0,1', 'sc:0,0,1280,720']);

    throwInEnd = true;
    expect(() => pass.encode(mkSaCtx({ iw: 640, ih: 360 }))).toThrow('boom');
    expect(Array.from(readPassDesc()?.colorAttachments ?? [])[0]?.view).toBeUndefined();
    expect(readPassDesc()?.depthStencilAttachment?.view).toBeUndefined();
  });

  it('handles extreme ts0 overflow, trimmed mixed-case wrecked, non-bigint seed, and shader-f16->f32 fallback', async () => {
    const ring = openRingSpec();
    const wrapped = wrapGreenFlashAbsS({ ts0: 1e305, s: 77.5 }, ring.circumferenceM);
    expect(Number.isFinite(wrapped)).toBe(true);
    expect(wrapped).toBeGreaterThanOrEqual(0);
    expect(wrapped).toBeLessThan(ring.circumferenceM);

    const out = new Float32Array(GREEN_FLASH_UNIFORM_FLOATS);
    const scratch = createGreenFlashScratch();
    const numSeedRing = { ...ring, seed: 42 } as unknown as RingSpec;
    const res = packGreenFlashInto(
      numSeedRing,
      baseView({ ts0: 1e305, s: 77.5, yaw: 0, pitch: 0.01 }),
      -12.5,
      1280,
      720,
      false,
      { sunElevRad: 0.005, sunVisible: 0.85, sunAzimuthRad: 0 },
      scratch,
      out,
      false,
    );
    expect(res.active).toBe(true);
    expect(Number.isFinite(out[17])).toBe(true);
    expect(Number.isFinite(out[18])).toBe(true);

    const wreckedMixed = { ...ring, condition: ' WRECKED ' } as unknown as RingSpec;
    expect(
      packGreenFlashInto(
        wreckedMixed,
        baseView(),
        100,
        1280,
        720,
        false,
        { sunElevRad: 0.005, sunVisible: 0.85, sunAzimuthRad: 0 },
        scratch,
        out,
        false,
      ).reason,
    ).toBe('wrecked');

    let attempts = 0;
    const f16RejectDev = {
      features: new Set(['shader-f16']),
      createShaderModule: ({ code }: { code: string }) => ({ code }) as unknown as GPUShaderModule,
      createBindGroupLayout: () => ({}) as GPUBindGroupLayout,
      createPipelineLayout: () => ({}) as GPUPipelineLayout,
      createRenderPipelineAsync: async (desc: { vertex: { module: { code: string } } }) => {
        attempts++;
        if (desc.vertex.module.code.includes('enable f16;')) {
          throw new Error('simulated f16 compile rejection');
        }
        return { label: 'f32-fallback' } as unknown as GPURenderPipeline;
      },
      createBuffer: () => ({ destroy() {} }) as unknown as GPUBuffer,
      createBindGroup: () => ({}) as GPUBindGroup,
      queue: { writeBuffer: vi.fn() },
    } as unknown as GPUDevice;

    const pass = createGreenFlashPass();
    await pass.init(f16RejectDev);
    await pass.warmupGpu();
    expect(attempts).toBe(4); // 2 parallel rejected f16 + 2 f32 pipelines
    expect(pass.usingF16).toBe(false);
    pass.destroy();
  });
});
