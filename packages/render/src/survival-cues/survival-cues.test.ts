// Pure Node unit tests for SurvivalCuesPass (`?flags=survival`, #5964) and its headless workbench controller.
import { emptyViewState, PASS_ORDER } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { discoverPasses, enabledLazyPasses } from '../frame/passes.ts';
import { discoverLazyPasses, PASS_METADATA } from '../frame/passes-lazy.ts';
import { SCENE_COLOR_FORMAT } from '../frame/targets.ts';
import {
  createSurvivalCuesPass,
  flag,
  SURVIVAL_CUES_SHADER_WGSL,
  SurvivalCuesPass,
} from './pass.ts';
import {
  type CpuSurvivalCueSample,
  clampCueUnit,
  evalSurvivalCueMask,
  isLinearTargetFormat,
  isSurvivalCuesIdle,
  packSurvivalCuesUniformsInto,
  SURVIVAL_CUES_FLAG,
  SURVIVAL_CUES_PASS_NAME,
  SURVIVAL_CUES_PASS_ORDER,
  SURVIVAL_CUES_UNIFORM_BYTES,
  SURVIVAL_CUES_UNIFORM_FLOATS,
} from './types.ts';
import {
  buildCueValuesForLevel,
  createSurvivalCuesWorkbenchController,
  mountSurvivalCuesWorkbench,
  parseSurvivalCuesWorkbenchQuery,
  SURVIVAL_CUES_WORKBENCH_LEVELS,
} from './workbench.ts';

function makeFakeDevice() {
  let writeCount = 0;
  let bindGroupCount = 0;
  let pipelineCount = 0;
  const entryPoints: string[] = [];
  const writtenBytes: number[] = [];

  const device = {
    createBindGroupLayout: () => ({}) as GPUBindGroupLayout,
    createPipelineLayout: () => ({}) as GPUPipelineLayout,
    createShaderModule: () => ({}) as GPUShaderModule,
    createBuffer: (desc: GPUBufferDescriptor) =>
      ({ label: desc.label, size: desc.size, destroy() {} }) as unknown as GPUBuffer,
    createRenderPipeline: (desc: GPURenderPipelineDescriptor) => {
      pipelineCount++;
      if (desc.fragment?.entryPoint) entryPoints.push(desc.fragment.entryPoint);
      return { label: desc.label } as unknown as GPURenderPipeline;
    },
    createRenderPipelineAsync: async (desc: GPURenderPipelineDescriptor) => {
      pipelineCount++;
      if (desc.fragment?.entryPoint) entryPoints.push(desc.fragment.entryPoint);
      return { label: desc.label } as unknown as GPURenderPipeline;
    },
    createBindGroup: () => {
      bindGroupCount++;
      return {} as GPUBindGroup;
    },
    queue: {
      writeBuffer: (
        _buf: GPUBuffer,
        _offset: number,
        _src: ArrayBufferLike,
        _srcOff: number,
        len?: number,
      ) => {
        writeCount++;
        writtenBytes.push(len ?? 0);
      },
      submit() {},
    },
  } as unknown as GPUDevice;

  return {
    device,
    stats: () => ({ writeCount, bindGroupCount, pipelineCount, entryPoints, writtenBytes }),
  };
}

function makeFakeEncoder() {
  let passCount = 0;
  let drawCount = 0;
  let viewportCount = 0;
  let scissorCount = 0;

  const encoder = {
    beginRenderPass: () => {
      passCount++;
      return {
        setViewport() {
          viewportCount++;
        },
        setScissorRect() {
          scissorCount++;
        },
        setPipeline() {},
        setBindGroup() {},
        draw() {
          drawCount++;
        },
        end() {},
      } as unknown as GPURenderPassEncoder;
    },
  } as unknown as GPUCommandEncoder;

  return {
    encoder,
    stats: () => ({ passCount, drawCount, viewportCount, scissorCount }),
  };
}

function makeFrameCtx(
  device: GPUDevice,
  encoder: GPUCommandEncoder,
  opts: {
    readonly width?: number;
    readonly height?: number;
    readonly timeS?: number;
    readonly quality?: 'low' | 'high';
    readonly withOutputOverlay?: boolean;
    readonly outputFormat?: GPUTextureFormat;
  } = {},
): HifiFrameContext {
  const frameUniforms = {} as GPUBuffer;
  const colorView = {} as GPUTextureView;
  const depthView = {} as GPUTextureView;
  const outputView = opts.withOutputOverlay ? ({} as GPUTextureView) : undefined;
  return {
    device,
    encoder,
    colorView,
    depthView,
    frameUniforms,
    view: emptyViewState(),
    origin: { absS: 0, u: 0, h: 0 },
    ring: debugRing(),
    timeS: opts.timeS ?? 1.25,
    quality: opts.quality ?? 'low',
    width: opts.width ?? 1280,
    height: opts.height ?? 720,
    ...(outputView ? { outputView, outputFormat: opts.outputFormat ?? 'bgra8unorm' } : {}),
  };
}

describe('packages/render/survival-cues pass & metadata', () => {
  it('registers behind ?flags=survival at post-tonemap overlay order with strict lazy parity', () => {
    expect(flag).toBe('survival');
    expect(SURVIVAL_CUES_FLAG).toBe('survival');
    expect(SURVIVAL_CUES_PASS_NAME).toBe('survival-cues');
    expect(SURVIVAL_CUES_PASS_ORDER).toBe(PASS_ORDER.post + 10);
    expect(SURVIVAL_CUES_PASS_ORDER).toBeGreaterThan(PASS_ORDER.post);
    expect(SURVIVAL_CUES_PASS_ORDER).toBeLessThan(PASS_ORDER.debug);
    expect(PASS_METADATA['survival-cues']).toEqual({ flag: 'survival' });

    const eager = discoverPasses().find((e) => e.id === 'survival-cues');
    const lazy = discoverLazyPasses().find((e) => e.id === 'survival-cues');
    expect(eager?.module.flag).toBe('survival');
    expect(lazy?.meta).toEqual({ flag: 'survival' });

    const exploreIds = enabledLazyPasses(discoverLazyPasses(), new Set(['render-sky'])).map(
      (e) => e.id,
    );
    const survivalIds = enabledLazyPasses(
      discoverLazyPasses(),
      new Set(['render-sky', 'survival']),
    ).map((e) => e.id);
    expect(exploreIds).not.toContain('survival-cues');
    expect(survivalIds).toContain('survival-cues');
  });

  it('composes FrameUniforms and SurvivalCuesUniforms with Metal 3 finite guards', () => {
    expect(SURVIVAL_CUES_SHADER_WGSL).toContain('struct FrameUniforms');
    expect(SURVIVAL_CUES_SHADER_WGSL).toContain('struct SurvivalCuesUniforms');
    expect(SURVIVAL_CUES_SHADER_WGSL).toContain('fn fsLinearTarget');
    expect(SURVIVAL_CUES_SHADER_WGSL).toContain('fn fsSrgbEncode');
  });

  it('supports createSurvivalCuesPass(device, opts) and encodes zero work when all cues are zero or disabled', () => {
    const fake = makeFakeDevice();
    const enc = makeFakeEncoder();
    const pass = createSurvivalCuesPass(fake.device, { quality: 'low' });
    expect(pass).toBeInstanceOf(SurvivalCuesPass);
    expect(pass.getState()).toEqual({
      cold: 0,
      thirst: 0,
      air: 0,
      enabled: true,
      reducedMotion: false,
    });

    const ctx = makeFrameCtx(fake.device, enc.encoder);
    pass.encode(ctx);
    expect(pass.stats.lastDrawn).toBe(false);
    expect(pass.stats.lastSkipReason).toBe('idle');
    expect(enc.stats()).toEqual({ passCount: 0, drawCount: 0, viewportCount: 0, scissorCount: 0 });
    expect(fake.stats().writeCount).toBe(0);

    // Non-finite and negative inputs must clamp cleanly to idle 0 with zero draws.
    pass.set({ cold: Number.NaN, thirst: -0.5, air: Number.NEGATIVE_INFINITY });
    pass.encode(ctx);
    expect(pass.stats.lastDrawn).toBe(false);
    expect(enc.stats().drawCount).toBe(0);

    // Off switch stops drawing immediately even when cues are > 0.
    pass.set({ cold: 0.9, thirst: 0.8, air: 0.7, enabled: false });
    pass.encode(ctx);
    expect(pass.stats.lastDrawn).toBe(false);
    expect(pass.stats.lastSkipReason).toBe('disabled');
    expect(enc.stats().drawCount).toBe(0);
    pass.destroy();
  });

  it('reuses cached bind groups, skips redundant uniform uploads, and routes sRGB vs linear targets cleanly', async () => {
    const fake = makeFakeDevice();
    const enc = makeFakeEncoder();
    const pass = createSurvivalCuesPass();
    await pass.init(fake.device, debugRing());
    const initPipelines = fake.stats().pipelineCount;
    expect(initPipelines).toBeGreaterThanOrEqual(3);
    expect(fake.stats().entryPoints).toContain('fsSrgbEncode');
    expect(fake.stats().entryPoints).toContain('fsLinearTarget');

    pass.set({ cold: 0.5, thirst: 0.25, air: 0.4, reducedMotion: true });
    const ctxOverlay = makeFrameCtx(fake.device, enc.encoder, {
      withOutputOverlay: true,
      outputFormat: 'bgra8unorm',
      timeS: 4,
    });
    pass.encode(ctxOverlay);
    expect(pass.stats.lastDrawn).toBe(true);
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(pass.stats.lastTargetFormat).toBe('bgra8unorm');
    expect(pass.stats.lastUploadedBytes).toBe(SURVIVAL_CUES_UNIFORM_BYTES);
    expect(enc.stats()).toEqual({ passCount: 1, drawCount: 1, viewportCount: 1, scissorCount: 1 });
    expect(fake.stats().writeCount).toBe(1);
    expect(fake.stats().bindGroupCount).toBe(1);

    // Second frame with identical reducedMotion state and same frameUniforms uploads 0 bytes & allocates 0 bind groups.
    const ctxOverlayNext = { ...ctxOverlay, timeS: 9.5 };
    pass.encode(ctxOverlayNext);
    expect(pass.stats.lastDrawn).toBe(true);
    expect(pass.stats.lastUploadedBytes).toBe(0);
    expect(fake.stats().writeCount).toBe(1);
    expect(fake.stats().bindGroupCount).toBe(1);

    // Color-view fallback routes cleanly to SCENE_COLOR_FORMAT (`rgba16float`).
    const ctxFallback = makeFrameCtx(fake.device, enc.encoder, {
      withOutputOverlay: false,
      quality: 'high',
    });
    pass.encode(ctxFallback);
    expect(pass.stats.lastTargetFormat).toBe(SCENE_COLOR_FORMAT);
    expect(pass.stats.lastHeroMode).toBe(true);
    expect(isLinearTargetFormat(SCENE_COLOR_FORMAT)).toBe(true);

    pass.destroy();
    pass.encode(ctxOverlay);
    expect(pass.stats.lastSkipReason).toBe('destroyed');
  });

  it('packs 32-byte uniforms safely and obeys reducedMotion time freeze', () => {
    const buf = new Float32Array(SURVIVAL_CUES_UNIFORM_FLOATS);
    packSurvivalCuesUniformsInto(
      buf,
      { cold: 2.5, thirst: -1, air: 0.6, enabled: true, reducedMotion: true },
      { width: 1920, height: 1080, timeS: 12.5, quality: 'low' },
    );
    expect(buf[0]).toBe(1);
    expect(buf[1]).toBe(0);
    expect(buf[2]).toBeCloseTo(0.6, 5);
    expect(buf[3]).toBe(0);
    expect(buf[4]).toBe(1);
    expect(buf[5]).toBe(1);
    expect(buf[6]).toBeCloseTo(1920 / 1080, 4);
    expect(buf[7]).toBe(0);

    expect(clampCueUnit(Number.POSITIVE_INFINITY)).toBe(0);
    expect(isSurvivalCuesIdle({ cold: 0, thirst: 0, air: 0, enabled: true })).toBe(true);
    expect(isSurvivalCuesIdle({ cold: 0.5, thirst: 0, air: 0, enabled: false })).toBe(true);
  });

  it('keeps screen center clear while scaling frost/vignette monotonically across four cue levels and freezing animation under reducedMotion', () => {
    const cornerSamples: number[] = [];
    for (const lvl of SURVIVAL_CUES_WORKBENCH_LEVELS) {
      const s = { cold: lvl, thirst: 0, air: 0, enabled: true, reducedMotion: true };
      const center: CpuSurvivalCueSample = evalSurvivalCueMask(0.5, 0.5, s);
      const corner: CpuSurvivalCueSample = evalSurvivalCueMask(0.03, 0.04, s);
      expect(center.alpha).toBe(0);
      cornerSamples.push(corner.frostAlpha);
    }
    expect(cornerSamples[0]).toBe(0);
    for (let i = 1; i < cornerSamples.length; i++) {
      expect(cornerSamples[i] as number).toBeGreaterThanOrEqual(cornerSamples[i - 1] as number);
    }
    expect(cornerSamples[4]).toBeGreaterThan(0.3);

    const thirstCorner = evalSurvivalCueMask(0.04, 0.04, {
      cold: 0,
      thirst: 0.75,
      air: 0,
      enabled: true,
      reducedMotion: false,
    });
    const thirstCenter = evalSurvivalCueMask(0.5, 0.5, {
      cold: 0,
      thirst: 0.75,
      air: 0,
      enabled: true,
      reducedMotion: false,
    });
    expect(thirstCenter.alpha).toBe(0);
    expect(thirstCorner.vignetteAlpha).toBeGreaterThan(0.2);

    const staticAir0 = evalSurvivalCueMask(
      0.08,
      0.08,
      {
        cold: 0,
        thirst: 0,
        air: 0.85,
        enabled: true,
        reducedMotion: true,
      },
      { timeS: 0 },
    );
    const staticAir1 = evalSurvivalCueMask(
      0.08,
      0.08,
      {
        cold: 0,
        thirst: 0,
        air: 0.85,
        enabled: true,
        reducedMotion: true,
      },
      { timeS: 1.7 },
    );
    expect(staticAir0.alpha).toBe(staticAir1.alpha);
  });

  it('provides deterministic workbench presets across 4 active levels plus URL query parsing', () => {
    expect(SURVIVAL_CUES_WORKBENCH_LEVELS).toEqual([0, 0.25, 0.5, 0.75, 1]);
    expect(buildCueValuesForLevel('cold', 0.5)).toEqual({ cold: 0.5, thirst: 0, air: 0 });
    expect(buildCueValuesForLevel('thirst', 0.25)).toEqual({ cold: 0, thirst: 0.25, air: 0 });
    expect(buildCueValuesForLevel('air', 1)).toEqual({ cold: 0, thirst: 0, air: 1 });

    const parsed = parseSurvivalCuesWorkbenchQuery('?cue=air&level=0.5&reduced=1&quality=high');
    expect(parsed.cue).toBe('air');
    expect(parsed.quality).toBe('high');
    expect(parsed.state).toEqual({
      cold: 0,
      thirst: 0,
      air: 0.5,
      reducedMotion: true,
      enabled: true,
    });

    const pass = createSurvivalCuesPass();
    const ctrl = createSurvivalCuesWorkbenchController(pass, {
      ring: debugRing(),
      initialCue: 'cold',
      initialLevel: 0.25,
    });
    expect(ctrl.snapshot().state.cold).toBe(0.25);
    ctrl.applyCueLevel('combined', 0.75);
    expect(ctrl.snapshot().state.cold).toBe(0.75);
    expect(ctrl.snapshot().state.air).toBeCloseTo(0.6375, 4);
    expect(typeof mountSurvivalCuesWorkbench).toBe('function');
    ctrl.setQuality('high');
    expect(ctrl.formatStats(0.042)).toContain('0.042 ms');
  });
});
