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
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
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
  SURVEY_LENS_UNIFORM_FLOATS,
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
    const all = discoverPasses();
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

  it('pins optimized lens.wgsl specialization overrides and normal/radius fast paths', () => {
    expect(SURVEY_LENS_SHADER_WGSL).toContain('override SL_USE_SPEC: bool = false;');
    expect(SURVEY_LENS_SHADER_WGSL).toContain('override SL_MARKER_COUNT: u32 = 4u;');
    expect(SURVEY_LENS_SHADER_WGSL).toContain('override SL_REDUCED_MOTION: bool = false;');
    expect(SURVEY_LENS_SHADER_WGSL).toContain('override SL_HAS_VIGNETTE: bool = true;');
    expect(SURVEY_LENS_SHADER_WGSL).toContain('abs(nRaw.z)');
    expect(SURVEY_LENS_SHADER_WGSL).toContain('dist2 < rangeM * rangeM');
    expect(SURVEY_LENS_SHADER_WGSL).not.toMatch(/\bdiscard\s*;/);
    expect(SURVEY_LENS_SHADER_WGSL).not.toMatch(/\b(dpdx|dpdy|fwidth)\s*\(/);
  });

  it('lazily warms specialized (markers, reducedMotion, vignette) pipelines without stalling encode', async () => {
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', { UNIFORM: 64, COPY_DST: 8 });
    const pendingSpec: Array<{
      desc: GPURenderPipelineDescriptor;
      resolve: (pipe: GPURenderPipeline) => void;
    }> = [];
    const pipelineCalls: GPURenderPipelineDescriptor[] = [];
    const baseDepthless = { id: 'base-depthless' } as unknown as GPURenderPipeline;
    const baseRoDepth = { id: 'base-ro' } as unknown as GPURenderPipeline;
    let specIdx = 0;

    const setPipelineCalls: GPURenderPipeline[] = [];
    const mockPass = {
      setPipeline: vi.fn((p: GPURenderPipeline) => {
        setPipelineCalls.push(p);
      }),
      setBindGroup: vi.fn(),
      setViewport: vi.fn(),
      setScissorRect: vi.fn(),
      draw: vi.fn(),
      end: vi.fn(),
    } as unknown as GPURenderPassEncoder;

    const device = {
      createShaderModule: vi.fn(() => ({}) as GPUShaderModule),
      createBindGroupLayout: vi.fn(() => ({}) as GPUBindGroupLayout),
      createPipelineLayout: vi.fn(() => ({}) as GPUPipelineLayout),
      createRenderPipelineAsync: vi.fn((desc: GPURenderPipelineDescriptor) => {
        pipelineCalls.push(desc);
        if (!desc.fragment?.constants) {
          return Promise.resolve(desc.depthStencil ? baseRoDepth : baseDepthless);
        }
        return new Promise<GPURenderPipeline>((resolve) => {
          pendingSpec.push({ desc, resolve });
        });
      }),
      createBuffer: vi.fn(() => ({ destroy: vi.fn() })),
      createBindGroup: vi.fn(() => ({}) as GPUBindGroup),
      queue: { writeBuffer: vi.fn() },
    } as unknown as GPUDevice;

    const encoder = {
      beginRenderPass: vi.fn(() => mockPass),
    } as unknown as GPUCommandEncoder;

    const pass = createSurveyLensPass() as SurveyLensPass;
    const ring = debugRing();
    try {
      await pass.init(device, ring);
      // Baseline init compiles only the unspecialized (depthless + ro-depth) pair.
      expect(pipelineCalls.length).toBe(2);
      expect(pipelineCalls[0]?.fragment?.constants).toBeUndefined();
      expect(pipelineCalls[1]?.fragment?.constants).toBeUndefined();

      const ctx: HifiFrameContext = {
        device,
        encoder,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        frameUniforms: { size: FRAME_UNIFORMS_BYTES } as unknown as GPUBuffer,
        view: emptyViewState(),
        origin: { absS: 0, u: 0, h: 0 },
        ring,
        timeS: 1,
        dtS: 1 / 60,
        quality: 'high',
        width: 1280,
        height: 720,
      };

      // Frame 1 (0 markers, motion enabled, vignette > 0): draws with baseline, queues 1 spec compile.
      pass.setLensState({ active: true, mode: 'standard', vignetteWeight: 0.4 });
      pass.encode(ctx);
      expect(setPipelineCalls[0]).toBe(baseDepthless);
      expect(pendingSpec.length).toBe(1);
      expect(pendingSpec[0]?.desc.fragment?.constants).toEqual({
        SL_USE_SPEC: 1,
        SL_MARKER_COUNT: 0,
        SL_REDUCED_MOTION: 0,
        SL_HAS_VIGNETTE: 1,
      });

      // Frame 2 before promise settles: deduplicates and keeps baseline.
      pass.encode(ctx);
      expect(setPipelineCalls[1]).toBe(baseDepthless);
      expect(pendingSpec.length).toBe(1);

      // Finish depthless spec compile -> sequential read-only depth spec compile starts.
      const spec0Depthless = { id: `spec-${specIdx++}` } as unknown as GPURenderPipeline;
      const spec0RoDepth = { id: `spec-${specIdx++}` } as unknown as GPURenderPipeline;
      pendingSpec[0]?.resolve(spec0Depthless);
      await Promise.resolve();
      await Promise.resolve();
      expect(pendingSpec.length).toBe(2);
      pendingSpec[1]?.resolve(spec0RoDepth);
      await Promise.resolve();
      await Promise.resolve();

      // Frame 3 & 4: uses cached specialized depthless & readOnlyDepth with 0 new compiles.
      const sharedRoCtx: HifiFrameContext = {
        ...ctx,
        sharedColorPass: { encoder: mockPass, hasDepth: true, hasReadOnlyDepth: true },
      };
      pass.encode(ctx);
      pass.encode(sharedRoCtx);
      expect(setPipelineCalls[2]).toBe(spec0Depthless);
      expect(setPipelineCalls[3]).toBe(spec0RoDepth);
      expect(pendingSpec.length).toBe(2);

      // Distinct variant (4 markers, reducedMotion=true, vignetteWeight=0) warms a separate slot;
      // verify destroy() drops any unresolved in-flight specialization safely.
      pass.setReducedMotion(true);
      pass.setLensState({
        active: true,
        mode: 'script-decoder',
        vignetteWeight: 0,
        ruinMarkers: [
          { camRelPosM: [10, 0, 0], radiusM: 40 },
          { camRelPosM: [20, 0, 0], radiusM: 40 },
          { camRelPosM: [30, 0, 0], radiusM: 40 },
          { camRelPosM: [40, 0, 0], radiusM: 40 },
        ],
      });
      pass.encode(ctx);
      expect(pendingSpec.length).toBe(3);
      expect(pendingSpec[2]?.desc.fragment?.constants).toEqual({
        SL_USE_SPEC: 1,
        SL_MARKER_COUNT: 4,
        SL_REDUCED_MOTION: 1,
        SL_HAS_VIGNETTE: 0,
      });

      expect(setPipelineCalls.length).toBe(5);
      pass.destroy();
      const stalePipe = { id: 'stale-spec' } as unknown as GPURenderPipeline;
      pendingSpec[2]?.resolve(stalePipe);
      await Promise.resolve();
      expect(pendingSpec.length).toBe(3);
      pass.encode(ctx);
      expect(setPipelineCalls.length).toBe(5);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

function SURVEY_SHADER_NOT_EMPTY(src: string): boolean {
  return src.includes('reconstructLensNormalFast') && src.includes('unprojectReversedZ');
}
