// Shared constants, types, WGSL shader strings, bound slot helpers, and DynamicResolution wiring for ResolvePass.
import {
  FRAME_BUDGET_MS,
  PASS_ORDER,
  QUALITY_LEVEL_OF,
  QUALITY_PRESET_SETTINGS,
  QUALITY_TIERS,
  type Quality,
  type QualityLevel,
  type QualityPreset,
} from '@arcward/core';
import { obs } from '@arcward/obs';
import { DynamicResolution, type DynResFloorInfo, type DynResStepInfo } from './dynres.ts';
import { MOTION_UNWRITTEN } from './reproject.ts';
import {
  buildResolveComputeWgsl,
  buildResolveSeedWgsl,
  buildResolveWgsl,
  RESOLVE_COMPUTE_MOTION_BODY,
} from './shaders.ts';

export { buildResolveComputeWgsl, buildResolveSeedWgsl, buildResolveWgsl };

/**
 * The pass runs only behind `?flags=taa` until it has been looked at in the deployed
 * page (decision 2026-12-08-temporal-resolve-choices).
 */
export const flag = 'taa';

/** Obs event emitted whenever dynamic resolution changes internal scale (#4573). */
export const RENDER_DYNRES_EVENT = 'render.dynres';
/** Obs event emitted when dynamic resolution stays over budget at its floor (`min`, #4573). */
export const RENDER_TIER_HEAVY_EVENT = 'render.tier-heavy';

export const RESOLVE_PASS_ORDER = PASS_ORDER.resolve;
export const RESOLVE_MAX_RADIANCE = 60_000;
export const RESOLVE_WGSL = buildResolveWgsl(false);
export const RESOLVE_F16_WGSL = buildResolveWgsl(true);
export const RESOLVE_COMPUTE_WGSL = buildResolveComputeWgsl(false);
export const RESOLVE_COMPUTE_F16_WGSL = buildResolveComputeWgsl(true);
export const RESOLVE_SEED_WGSL = buildResolveSeedWgsl(false);
export const RESOLVE_SEED_F16_WGSL = buildResolveSeedWgsl(true);

export const RESOLVE_COMPUTE_MOTION_WGSL = `${RESOLVE_WGSL}\n${RESOLVE_COMPUTE_MOTION_BODY}`;
export const RESOLVE_COMPUTE_MOTION_F16_WGSL = `${RESOLVE_F16_WGSL}\n${RESOLVE_COMPUTE_MOTION_BODY}`;
export const RESOLVE_SEED_MOTION_WGSL = buildResolveSeedWgsl(false).replace(
  'if (params.mode.y <= 0.5)',
  'if (true)',
);
export const RESOLVE_SEED_MOTION_F16_WGSL = buildResolveSeedWgsl(true).replace(
  'if (params.mode.y <= 0.5)',
  'if (true)',
);

/** The value the prepass should clear the `motion` target to: "no vector written here". */
export const MOTION_CLEAR_VALUE: GPUColor = {
  r: MOTION_UNWRITTEN,
  g: MOTION_UNWRITTEN,
  b: 0,
  a: 0,
};

/** Floats in the ResolveParams uniform block of resolve.wgsl: three vec4. */
export const PARAM_FLOATS = 12;
export const SEED_PARAM_FLOATS = 4;
export const WG_SIZE_X = 16;
export const WG_SIZE_Y = 4;
export const SEED_TILE_W = 16;
export const SEED_TILE_H = 4;
export const GPU_STAGE_VERTEX = 0x01;
export const GPU_STAGE_FRAGMENT = 0x02;
export const GPU_STAGE_COMPUTE = 0x04;
export const GPU_BUF_COPY_DST = 0x08;
export const GPU_BUF_UNIFORM = 0x40;
export const GPU_TEX_COPY_DST = 0x02;
export const GPU_TEX_BINDING = 0x04;
export const TEX_STORAGE_BINDING = 0x08;

export interface ResolveOptions {
  /**
   * Sharpness, 0 to 1: how well fine detail survives reprojection while the camera
   * moves (the depth of the history filter's negative lobes). A still image is not
   * affected. Default 0.5.
   */
  sharpness?: number;
  /**
   * Frames a full history holds for a still pixel: each new frame is 1/n of the result.
   * Longer flickers less. Default 24.
   */
  historyFrames?: number;
  /** The same for a pixel that moves a pixel or more per frame: shorter blurs less. Default 8. */
  historyFramesMoving?: number;
  /** Width of the history clamp in standard deviations of the neighbourhood, for a still pixel. Default 1.5. */
  clampStill?: number;
  /** The same for a pixel that moves a pixel or more per frame. Default 1. */
  clampMoving?: number;
  /** How fast a sample's weight falls with distance from the output pixel centre. Default 1.5. */
  sampleFalloff?: number;
  /**
   * Overrides the quality tier's `taa` setting: true or false forces it, undefined (the
   * default) follows the tier. For the workbench and tests.
   */
  taa?: boolean;
  /**
   * WCAG `prefers-reduced-motion` toggle: suppresses sub-pixel camera jitter shimmer and
   * extra negative-lobe sharpening while keeping temporal resolve active. Default false.
   */
  reducedMotion?: boolean;
}

/**
 * What the frame loop asks of the resolve before each frame (render-hifi-integration
 * looks for `frameHooks` on a pass). All three are safe to call every frame: they
 * allocate nothing.
 */
export interface ResolveFrameHooks {
  /**
   * This frame's sub-pixel jitter in NDC for an internal resolution of `width` x
   * `height`, into `out[0..1]`: for `frame.jitter.xy`, and applied to the projection as
   * `clip.xy += jitter * clip.w`. Zero when anti-aliasing is off.
   */
  jitter(
    frameIndex: number,
    width: number,
    height: number,
    quality: QualityLevel,
    out: { [i: number]: number },
  ): void;
  /**
   * The internal resolution for this frame as a fraction of the output, per axis, inside
   * the tier's limits. Call once per frame; `intervalMs` is the time since the last one.
   */
  internalScale(quality: QualityLevel, intervalMs: number): number;
  recordSize(pixels: number, mobilePinned: boolean): void;
  /** A measured GPU time for one whole frame, ms. Need not be every frame, may be late. */
  gpuSample(ms: number): void;
  /** Optional 4-tier quality preset synchronization (#4603). */
  setQualityPreset?(preset: QualityPreset | null): void;
}

export interface ResolveStats {
  /** Frames resolved with history. */
  resolved: number;
  /** Frames that were a plain upscale (`taa: false`). */
  upscaled: number;
  /** Frames with no targets on the context: nothing done. */
  skipped: number;
  /** Bind groups made. Steady state makes none. */
  bindGroups: number;
}

export interface BoundSlot {
  color: GPUTextureView | null;
  depth: GPUTextureView | null;
  motion: GPUTextureView | null;
  history: GPUTextureView | null;
  reactive: GPUTextureView | null;
  uniforms: GPUBuffer | null;
  group: GPUBindGroup | null;
  writeTex: GPUTexture | null;
  csGroup: GPUBindGroup | null;
  seedGroup: GPUBindGroup | null;
  seedWriteTex: GPUTexture | null;
  seedTex: GPUTexture | null;
  /** Frame it was last used, to pick which to replace. */
  used: number;
}

function emptyBoundSlot(): BoundSlot {
  return {
    color: null,
    depth: null,
    motion: null,
    history: null,
    reactive: null,
    uniforms: null,
    group: null,
    writeTex: null,
    csGroup: null,
    seedGroup: null,
    seedWriteTex: null,
    seedTex: null,
    used: -1,
  };
}

export function createResolveBoundPair(): [BoundSlot, BoundSlot] {
  return [emptyBoundSlot(), emptyBoundSlot()];
}

export function clearBoundSlot(b: BoundSlot): void {
  b.group = null;
  b.csGroup = null;
  b.writeTex = null;
  b.seedGroup = null;
  b.seedWriteTex = null;
  b.seedTex = null;
  b.color = b.depth = b.motion = b.history = b.reactive = null;
  b.uniforms = null;
  b.used = -1;
}

function roundScale(v: number): number {
  return Math.round(v * 1000) / 1000;
}

function roundMs(v: number): number {
  return Math.round(v * 100) / 100;
}

function safeObsEvent(name: string, data: Record<string, string | number | boolean>): void {
  try {
    obs.event(name, data);
  } catch {
    // Telemetry errors must never disrupt the render pass.
  }
}

export function clamp01(v: number, fallback = 0): number {
  if (!Number.isFinite(v)) return fallback;
  return Math.min(1, Math.max(0, v));
}

export function finiteMin(v: number, min: number, fallback: number): number {
  if (!Number.isFinite(v)) return fallback;
  return Math.max(min, v);
}

export function toQualityLevel(quality: Quality | QualityLevel): QualityLevel {
  return quality === 'laptop' || quality === 'hero' ? quality : QUALITY_LEVEL_OF[quality];
}

export function tierBaseGpuBudgetMs(
  level: QualityLevel,
  preset: QualityPreset | null = null,
): number {
  if (preset === 'low') return FRAME_BUDGET_MS.gpu;
  if (preset === 'medium') return (FRAME_BUDGET_MS.gpu + FRAME_BUDGET_MS.gpuHero) * 0.5;
  if (preset === 'high' || preset === 'ultra') return FRAME_BUDGET_MS.gpuHero;
  return level === 'hero' ? FRAME_BUDGET_MS.gpuHero : FRAME_BUDGET_MS.gpu;
}

export function createDynResController(
  level: QualityLevel,
  preset: QualityPreset | null,
  budgetOverrideMs: number | null,
  getOnTierHeavy: () => ((info: DynResFloorInfo) => void) | null,
): DynamicResolution {
  const tier = preset !== null ? QUALITY_PRESET_SETTINGS[preset] : QUALITY_TIERS[level];
  return new DynamicResolution({
    min: tier.internalScaleMin,
    max: tier.internalScaleMax,
    budgetMs: budgetOverrideMs ?? tierBaseGpuBudgetMs(level, preset),
    tier: preset ?? level,
    onStep: (step: DynResStepInfo) => {
      safeObsEvent(RENDER_DYNRES_EVENT, {
        tier: step.tier,
        from: roundScale(step.from),
        to: roundScale(step.to),
        gpuMs: roundMs(step.gpuMs),
        intervalP95Ms: roundMs(step.intervalP95Ms),
        statMs: roundMs(step.statMs),
        budgetMs: roundMs(step.budgetMs),
        usesGpuTime: step.usesGpuTime,
      });
    },
    onFloorOverBudget: (info: DynResFloorInfo) => {
      safeObsEvent(RENDER_TIER_HEAVY_EVENT, {
        tier: info.tier,
        scale: roundScale(info.scale),
        gpuMs: roundMs(info.gpuMs),
        statMs: roundMs(info.statMs),
        budgetMs: roundMs(info.budgetMs),
        usesGpuTime: info.usesGpuTime,
        streak: info.streak,
      });
      getOnTierHeavy()?.(info);
    },
  });
}
