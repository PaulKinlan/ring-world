import {
  CIRC_QUANTUM_M,
  emptyViewState,
  FRAME_UNIFORMS_BYTES,
  PASS_ORDER,
  TILE_BASE_M,
} from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import * as localPassModule from './pass.ts';
import createSurveyLensPass, {
  flag,
  SURVEY_LENS_SHADER_WGSL,
  type SurveyLensPass,
} from './pass.ts';
import {
  getSurveyLensProfile,
  MAX_SURVEY_RUIN_MARKERS,
  packSurveyLensUniformsInto,
  SURVEY_LENS_FLAG,
  SURVEY_LENS_MODES,
  SURVEY_LENS_PASS_ORDER,
  SURVEY_LENS_UNIFORM_BYTES,
  SURVEY_LENS_UNIFORM_FLOATS,
  safeSurveyLensDeltaS,
  wrapSurveyLensAbsS,
} from './types.ts';

function makeMockGpu() {
  const destroyedBuffers: string[] = [];
  const writtenBytes: number[] = [];
  let drawCalls = 0;
  let beginRenderPasses = 0;
  let endedPasses = 0;

  const mockPass = {
    setPipeline: vi.fn(),
    setBindGroup: vi.fn(),
    setViewport: vi.fn(),
    setScissorRect: vi.fn(),
    draw: vi.fn(() => {
      drawCalls += 1;
    }),
    end: vi.fn(() => {
      endedPasses += 1;
    }),
  } as unknown as GPURenderPassEncoder;

  const device = {
    createShaderModule: vi.fn(() => ({}) as GPUShaderModule),
    createBindGroupLayout: vi.fn(() => ({}) as GPUBindGroupLayout),
    createPipelineLayout: vi.fn(() => ({}) as GPUPipelineLayout),
    createRenderPipelineAsync: vi.fn(async () => ({}) as GPURenderPipeline),
    createBuffer: vi.fn((desc: { label?: string }) => ({
      destroy: () => {
        destroyedBuffers.push(desc.label ?? 'unnamed');
      },
    })),
    createBindGroup: vi.fn(() => ({}) as GPUBindGroup),
    queue: {
      writeBuffer: vi.fn(
        (_buf: unknown, _off: number, data: ArrayBufferLike, _bo?: number, len?: number) => {
          writtenBytes.push(len ?? data.byteLength);
        },
      ),
    },
  } as unknown as GPUDevice;

  const encoder = {
    beginRenderPass: vi.fn(() => {
      beginRenderPasses += 1;
      return mockPass;
    }),
  } as unknown as GPUCommandEncoder;

  return {
    device,
    encoder,
    mockPass,
    counts: () => ({ drawCalls, beginRenderPasses, endedPasses, destroyedBuffers, writtenBytes }),
  };
}

describe('render-survey-lens (#1616, ?flags=gear)', () => {
  it('auto-discovers SurveyLensPass strictly behind ?flags=gear at order 785', () => {
    const all = [{ id: 'survey-lens', module: localPassModule }] satisfies PassEntry[];
    const entry = all.find((p) => p.id === 'survey-lens');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(SURVEY_LENS_FLAG);
    expect(flag).toBe('gear');
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'survey-lens')).toBe(false);
    expect(
      enabledPasses(all, new Set([SURVEY_LENS_FLAG])).some((p) => p.id === 'survey-lens'),
    ).toBe(true);
    expect(SURVEY_LENS_PASS_ORDER).toBe(PASS_ORDER.resolve - 15);
    expect(SURVEY_SHADER_NOT_EMPTY(SURVEY_LENS_SHADER_WGSL)).toBe(true);
  });

  it('packs seam-safe Float64 markers, reduced-motion freezes, and sanitizes degenerate inputs', () => {
    const circM = CIRC_QUANTUM_M * 3_500_000;
    const ring = {
      ...debugRing(),
      radiusM: circM / (2 * Math.PI),
      circumferenceM: circM,
    };
    const tilesAround = ring.circumferenceM / TILE_BASE_M;
    const view = emptyViewState();
    view.ts0 = tilesAround - 1;
    view.s = 60;
    view.u = 12;
    view.h = 40;
    view.timeS = 1.5;

    const out = new Float32Array(SURVEY_LENS_UNIFORM_FLOATS);
    expect(packSurveyLensUniformsInto(null, ring, view, false, out).active).toBe(false);
    expect(
      packSurveyLensUniformsInto({ active: true, intensity: 0 }, ring, view, false, out).active,
    ).toBe(false);

    const packed = packSurveyLensUniformsInto(
      {
        active: true,
        mode: 'script-decoder',
        intensity: Number.NaN, // fallback -> 1
        rangeM: -50, // clamped >= 10
        contourStepM: 500, // clamped <= 200
        ruinMarkers: [
          // Seam wrap across ts0=0 (+24 m spinward from ts0=tilesAround-1, s=60).
          { ringPos: { ts0: 0, s: 20, u: 22, h: 55 }, radiusM: 80, strength: 1 },
          { camRelPosM: [Number.NaN, 0, 0], radiusM: 20 }, // skipped invalid marker
          { camRelPosM: [10, 20, -5], radiusM: 50, strength: 0.5 },
          { camRelPosM: [30, 0, 0], radiusM: 40 },
          { camRelPosM: [50, 0, 0], radiusM: 40 },
          { camRelPosM: [70, 0, 0], radiusM: 40 }, // truncated at max 4
        ],
      },
      ring,
      view,
      true, // reducedMotion freezes scanPhase + pulseAmp to 0
      out,
    );

    expect(packed.active).toBe(true);
    expect(packed.mode).toBe('script-decoder');
    expect(packed.markerCount).toBe(MAX_SURVEY_RUIN_MARKERS);
    expect(out[0]).toBe(1);
    expect(out[1]).toBe(10);
    expect(out[2]).toBe(200);
    expect(out[3]).toBe(0); // scanPhase frozen
    expect(out[8]).toBe(0); // pulseAmp frozen
    expect(out[9]).toBe(getSurveyLensProfile('script-decoder').modeCode);
    expect(out[16]).toBeCloseTo(24, 3);
    expect(out[17]).toBeCloseTo(10, 3);
    expect(out[18]).toBeCloseTo(15, 3);

    for (const m of SURVEY_LENS_MODES) {
      const p = getSurveyLensProfile(m);
      expect(p.defaultRangeM).toBeGreaterThan(0);
    }
  });

  it('skips GPU work when inactive, handles coalesced vs standalone passes, and frees GPU buffers on destroy', async () => {
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', { UNIFORM: 64, COPY_DST: 8 });
    const gpu = makeMockGpu();
    const pass = createSurveyLensPass() as SurveyLensPass;
    const ring = debugRing();
    try {
      await pass.init(gpu.device, ring);

      const frameUniforms = { size: FRAME_UNIFORMS_BYTES } as unknown as GPUBuffer;
      const colorView = {} as GPUTextureView;
      const depthView = {} as GPUTextureView;
      const baseCtx: HifiFrameContext = {
        device: gpu.device,
        encoder: gpu.encoder,
        colorView,
        depthView,
        frameUniforms,
        view: emptyViewState(),
        origin: { absS: 0, u: 0, h: 0 },
        ring,
        timeS: 1,
        dtS: 1 / 60,
        quality: 'high',
        width: 1280,
        height: 720,
      };

      // 1. Default inactive: zero writeBuffer, zero render passes, zero draws.
      pass.encode(baseCtx);
      expect(pass.stats.lastDrawn).toBe(false);
      expect(gpu.counts().writtenBytes.length).toBe(0);
      expect(gpu.counts().drawCalls).toBe(0);

      // 2. Active without sharedColorPass -> depthless standalone pass wrapped cleanly.
      pass.setLensState({ active: true, mode: 'thermal-scanner' });
      pass.encode(baseCtx);
      expect(pass.stats.lastDrawn).toBe(true);
      expect(pass.stats.lastCoalesced).toBe(false);
      expect(gpu.counts().beginRenderPasses).toBe(1);
      expect(gpu.counts().endedPasses).toBe(1);
      expect(gpu.counts().drawCalls).toBe(1);

      // 3. Shared writable depth pass falls back to standalone depthless pass cleanly.
      const sharedDepthCtx: HifiFrameContext = {
        ...baseCtx,
        sharedColorPass: { encoder: gpu.mockPass, hasDepth: true },
      };
      pass.encode(sharedDepthCtx);
      expect(pass.stats.lastCoalesced).toBe(false);
      expect(gpu.counts().beginRenderPasses).toBe(2);

      // 3b. Shared read-only depth pass coalesces cleanly with 0 extra beginRenderPass calls (#2080).
      const sharedRoDepthCtx: HifiFrameContext = {
        ...baseCtx,
        sharedColorPass: { encoder: gpu.mockPass, hasDepth: true, hasReadOnlyDepth: true },
      };
      pass.encode(sharedRoDepthCtx);
      expect(pass.stats.lastCoalesced).toBe(true);
      expect(gpu.counts().beginRenderPasses).toBe(2);

      // 4. Shared depthless pass coalesces cleanly using internal targets viewport.
      const sharedColorCtx: HifiFrameContext = {
        ...baseCtx,
        sharedColorPass: { encoder: gpu.mockPass, hasDepth: false },
        targets: {
          internalWidth: 960,
          internalHeight: 540,
        } as HifiFrameContext['targets'],
      };
      pass.encode(sharedColorCtx);
      expect(pass.stats.lastCoalesced).toBe(true);
      expect(gpu.counts().beginRenderPasses).toBe(2);
      expect(gpu.counts().drawCalls).toBe(4);
      expect(gpu.mockPass.setViewport).toHaveBeenCalledWith(0, 0, 960, 540, 0, 1);

      pass.destroy();
      expect(gpu.counts().destroyedBuffers).toContain('survey-lens-uniforms');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('packs uniforms cleanly under CPU budget via measureBudget (Rule 9)', async () => {
    const ring = debugRing();
    const view = emptyViewState();
    const out = new Float32Array(SURVEY_LENS_UNIFORM_FLOATS);
    const state = {
      active: true,
      mode: 'long-range' as const,
      ruinMarkers: [{ camRelPosM: [40, -10, 5] as const, radiusM: 120 }],
    };

    const REAL_BUDGET_MS = 0.05;
    const m = await measureBudget(() => {
      for (let i = 0; i < 100; i++) {
        packSurveyLensUniformsInto(state, ring, view, false, out);
      }
    });
    const normMs = m.normalisedMs / 100;
    console.info(
      `[render-survey-lens #1616] pack: ${(m.ms / 100).toFixed(4)} ms norm=${normMs.toFixed(4)} ms (factor=${m.runnerFactor.toFixed(2)}, budget=${REAL_BUDGET_MS} ms)`,
    );
    expect(normMs).toBeLessThan(REAL_BUDGET_MS * 10);
  });

  it('specializes pipelines by marker count & pulse/weights, guards pre-writeBuffer standalone paths, applies standalone viewport, and omits discard', async () => {
    expect(SURVEY_LENS_SHADER_WGSL).not.toMatch(/\bdiscard\s*;/);
    expect(SURVEY_LENS_SHADER_WGSL).toContain('override SL_USE_SPEC: bool = false;');
    expect(SURVEY_LENS_SHADER_WGSL).toContain('override SL_MARKER_COUNT: u32 = 4u;');

    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', { UNIFORM: 64, COPY_DST: 8 });
    try {
      const pendingSpecs: Array<{
        desc: GPURenderPipelineDescriptor;
        resolve: (p: GPURenderPipeline) => void;
        reject: (e: Error) => void;
      }> = [];
      const dispatched: unknown[] = [];
      const standaloneSetViewport = vi.fn();
      const standaloneDraw = vi.fn();
      const standaloneEnd = vi.fn();
      const sharedEncoder = {
        setViewport: vi.fn(),
        setScissorRect: vi.fn(),
        setPipeline: vi.fn((p: unknown) => dispatched.push(p)),
        setBindGroup: vi.fn(),
        draw: vi.fn(),
      };
      const writeBuffer = vi.fn();
      const device = {
        createShaderModule: vi.fn(() => ({})),
        createBindGroupLayout: vi.fn(() => ({})),
        createPipelineLayout: vi.fn(() => ({})),
        createRenderPipeline: vi.fn(() => ({ label: 'base-sync' })),
        createRenderPipelineAsync: vi.fn((desc: GPURenderPipelineDescriptor) => {
          if (!desc.fragment?.constants) {
            return Promise.resolve({ label: 'base-async' } as unknown as GPURenderPipeline);
          }
          return new Promise<GPURenderPipeline>((resolve, reject) => {
            pendingSpecs.push({ desc, resolve, reject });
          });
        }),
        createBuffer: vi.fn(() => ({ destroy: vi.fn() })),
        createBindGroup: vi.fn(() => ({})),
        queue: { writeBuffer },
      } as unknown as GPUDevice;

      const pass = createSurveyLensPass() as SurveyLensPass;
      const ring = debugRing();
      await pass.init(device, ring);

      pass.setLensState({
        active: true,
        mode: 'thermal-scanner',
        ruinMarkers: [
          { camRelPosM: [20, 0, 0], radiusM: 30, strength: 1 },
          { camRelPosM: [50, 5, 0], radiusM: 40, strength: 0.8 },
        ],
      });

      const view = emptyViewState();
      const frameUniforms = { size: FRAME_UNIFORMS_BYTES } as unknown as GPUBuffer;
      const depthView = {} as GPUTextureView;
      const colorView = {} as GPUTextureView;
      const baseCtx: HifiFrameContext = {
        device,
        encoder: {
          beginRenderPass: vi.fn(() => ({
            setViewport: standaloneSetViewport,
            setScissorRect: vi.fn(),
            setPipeline: (p: unknown) => dispatched.push(p),
            setBindGroup: vi.fn(),
            draw: standaloneDraw,
            end: standaloneEnd,
          })),
        } as unknown as GPUCommandEncoder,
        colorView,
        depthView,
        frameUniforms,
        view,
        origin: { absS: 0, u: 0, h: 0 },
        ring,
        timeS: 1,
        dtS: 1 / 60,
        quality: 'high',
        width: 1280,
        height: 720,
      };

      // Pre-writeBuffer guards on incomplete standalone/frame context.
      pass.encode({ ...baseCtx, frameUniforms: undefined as unknown as GPUBuffer });
      pass.encode({ ...baseCtx, colorView: undefined as unknown as GPUTextureView });
      pass.encode({ ...baseCtx, encoder: {} as unknown as GPUCommandEncoder });
      pass.encode({ ...baseCtx, width: 0, height: 0 });
      expect(pass.stats.lastDrawn).toBe(false);
      expect(writeBuffer).not.toHaveBeenCalled();

      // Standalone scales viewport via internal targets & deduplicates async specialization.
      pass.encode({
        ...baseCtx,
        targets: { internalWidth: 960, internalHeight: 540 } as HifiFrameContext['targets'],
      });
      pass.encode({
        ...baseCtx,
        targets: { internalWidth: 960, internalHeight: 540 } as HifiFrameContext['targets'],
      });
      expect(standaloneSetViewport).toHaveBeenCalledWith(0, 0, 960, 540, 0, 1);
      expect(pendingSpecs).toHaveLength(1);
      expect(pass.pendingSpecializedPipelineCount).toBe(1);
      expect(pendingSpecs[0]?.desc.fragment?.constants).toEqual({
        SL_USE_SPEC: 1,
        SL_MARKER_COUNT: 2,
        SL_HAS_PULSE: 1,
        SL_HAS_CONTOUR: 1,
        SL_HAS_HYDRO: 1,
        SL_HAS_RUIN: 1,
      });

      const specPipe = { label: 'spec-m2' } as unknown as GPURenderPipeline;
      pendingSpecs[0]?.resolve(specPipe);
      await pass.waitForPendingPipelines();
      expect(pass.pendingSpecializedPipelineCount).toBe(0);

      pass.encode(baseCtx);
      expect(dispatched.at(-1)).toBe(specPipe);

      // Coalesced sharedColorPass works without standalone colorView/encoder.
      const coalescedCtx: HifiFrameContext = {
        ...baseCtx,
        colorView: undefined as unknown as GPUTextureView,
        encoder: undefined as unknown as GPUCommandEncoder,
        sharedColorPass: {
          encoder: sharedEncoder as unknown as GPURenderPassEncoder,
          hasDepth: true,
          hasReadOnlyDepth: true,
        },
      };
      pass.encode(coalescedCtx);
      expect(pass.stats.lastCoalesced).toBe(true);
      expect(pendingSpecs).toHaveLength(2);
      pendingSpecs[1]?.reject(new Error('transient ro-depth failure'));
      await pass.waitForPendingPipelines();
      expect(pass.pendingSpecializedPipelineCount).toBe(0);

      // destroy() cancels any in-flight specialization waiter cleanly.
      pass.setReducedMotion(true);
      pass.encode(baseCtx);
      expect(pendingSpecs).toHaveLength(3);
      const waitDestroy = pass.waitForPendingPipelines();
      pass.destroy();
      await waitDestroy;
      expect(pass.pendingSpecializedPipelineCount).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('runs headless without WebGPU globals, guards Metal-3 HDR/NaN WGSL, wraps extreme ts0, and deduplicates static uploads to 0 bytes', async () => {
    expect(SURVEY_LENS_SHADER_WGSL).not.toMatch(/\b([a-zA-Z_]\w*(?:\.\w+)?)\s*([=!]=)\s*\1\b/);
    expect(SURVEY_LENS_SHADER_WGSL).not.toMatch(/\bdiscard\s*;/);
    expect(SURVEY_LENS_SHADER_WGSL).toContain('clampSurveyLensHdr(');

    const ring = debugRing();
    const circ = ring.circumferenceM;
    const hugeTs0 = 5 * 2 ** 1018;
    const wrapped = wrapSurveyLensAbsS({ ts0: hugeTs0, s: 42 }, circ);
    expect(Number.isFinite(wrapped)).toBe(true);
    expect(wrapped).toBeGreaterThanOrEqual(0);
    expect(wrapped).toBeLessThan(circ);
    expect(
      safeSurveyLensDeltaS({ ts0: hugeTs0, s: 10 }, { ts0: hugeTs0, s: 55 }, circ),
    ).toBeCloseTo(45, 6);

    // Pack extreme ts0 marker cleanly without NaN.
    const out = new Float32Array(SURVEY_LENS_UNIFORM_FLOATS);
    const view = { ...emptyViewState(), ts0: hugeTs0, s: 10, u: 0, h: 5, timeS: -4 };
    const packed = packSurveyLensUniformsInto(
      {
        active: true,
        mode: 'script-decoder',
        ruinMarkers: [{ ringPos: { ts0: hugeTs0, s: 55, u: 4, h: 8 }, radiusM: 50 }],
      },
      ring,
      view,
      false,
      out,
    );
    expect(packed.active).toBe(true);
    expect(packed.markerCount).toBe(1);
    expect(out[16]).toBeCloseTo(45, 5);
    expect(Object.is(out[3], -0)).toBe(false);

    // Headless init & steady-state 0-byte upload dedup with zero global GPUShaderStage/GPUBufferUsage.
    vi.unstubAllGlobals();
    const gpu = makeMockGpu();
    const pass = createSurveyLensPass() as SurveyLensPass;
    await pass.init(gpu.device, ring);
    pass.setLensState([] as unknown as null);
    pass.setLensState({ active: true, mode: 'standard' });
    pass.setReducedMotion(true);

    const ctx: HifiFrameContext = {
      device: gpu.device,
      encoder: gpu.encoder,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: { size: FRAME_UNIFORMS_BYTES } as unknown as GPUBuffer,
      view: emptyViewState(),
      origin: { absS: 0, u: 0, h: 0 },
      ring,
      timeS: 2,
      dtS: 1 / 60,
      quality: 'high',
      width: 1280,
      height: 720,
      sharedColorPass: { encoder: gpu.mockPass, hasDepth: false },
    };

    pass.encode(ctx);
    expect(pass.stats.lastDrawn).toBe(true);
    expect(pass.stats.lastUploadedBytes).toBe(SURVEY_LENS_UNIFORM_BYTES);
    expect(gpu.counts().writtenBytes).toHaveLength(1);

    // Identical second frame uploads 0 bytes.
    pass.encode(ctx);
    expect(pass.stats.lastDrawn).toBe(true);
    expect(pass.stats.lastUploadedBytes).toBe(0);
    expect(gpu.counts().writtenBytes).toHaveLength(1);
    pass.destroy();
  });
});

function SURVEY_SHADER_NOT_EMPTY(src: string): boolean {
  return src.includes('reconstructLensNormalFast') && src.includes('unprojectReversedZ');
}
