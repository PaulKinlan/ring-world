// TEMPORARY LOCAL CONTRACT MIRROR for task `render-reflections` (#160).
// Mirrors the additive M1.5 contracts from `contract-render-hifi` (#151, PR #334) and the
// shared target view hook from `render-hifi-integration` (#152) so `render-reflections` can
// stage in parallel inside `packages/render/src/reflections/**`.
//
// DELETE THIS FILE once #151 and #152 merge onto `main`, replacing imports with `@arcward/core`.
import type { FrameContext, Quality } from '@arcward/core';

/** Mirrors `PASS_ORDER.reflections` from `contract-render-hifi` (PR #334, design 34). */
export const PASS_ORDER_REFLECTIONS = 275 as const;

/** Mirrors `RENDER_TARGETS.reflection.format` (PR #334). */
export const REFLECTION_FORMAT: GPUTextureFormat = 'rgba16float';

/** Mirrors `QualityLevel` and `QUALITY_LEVEL_OF` from `packages/core/src/quality.ts` (PR #334). */
export type QualityLevel = 'laptop' | 'hero';

export const QUALITY_LEVEL_OF: Readonly<Record<Quality, QualityLevel>> = {
  low: 'laptop',
  high: 'hero',
};

/** Mirrors `QUALITY_TIERS[level].reflectionScale` (design 34, PR #334). */
export const REFLECTION_SCALE: Readonly<Record<QualityLevel, number>> = {
  laptop: 0.5,
  hero: 1.0,
};

/** Mirrors `QUALITY_TIERS[level].ssrOpaque` (design 34, PR #334). */
export const REFLECTION_SSR_OPAQUE: Readonly<Record<QualityLevel, boolean>> = {
  laptop: false,
  hero: true,
};

/** Reflections GPU time budgets from `docs/tasks/render-reflections.md` ("Needs a real GPU"). */
export const REFLECTIONS_GPU_BUDGET_MS: Readonly<Record<QualityLevel, number>> = {
  laptop: 0.2,
  hero: 0.5,
};

/** Mirrors `renderTargetExtent` from `packages/core/src/render-targets.ts` (PR #334). */
export function renderTargetExtent(basisPx: number, scale: number): number {
  return Math.max(1, Math.ceil(basisPx * scale));
}

/** Subset of `FrameTargets` from `packages/core/src/render-targets.ts` (PR #334). */
export interface ReflectionTargetsMirror {
  views: Readonly<{
    normalRoughness?: GPUTextureView;
    motion?: GPUTextureView;
    sceneCopy?: GPUTextureView;
    waterSurface?: GPUTextureView;
    reflection?: GPUTextureView;
  }>;
  /**
   * Optional full-precision `depth32float` water surface depth (option 1 of issue #349).
   * When omitted, ray origins come from exact analytic water-cylinder / plane intersection
   * (`waterHeightCamRelM`), never from half-precision `waterSurface.r`.
   */
  waterDepth?: GPUTextureView;
  /** Optional `COPY_DST` destination handle if the frame loop owns the `reflection` texture. */
  reflectionTexture?: GPUTexture;
  internalWidth: number;
  internalHeight: number;
  outputWidth: number;
  outputHeight: number;
}

/** Extended `FrameContext` accepted by `ReflectionsPass.encode(ctx)` while staged. */
export interface ReflectionFrameContext extends FrameContext {
  targets?: ReflectionTargetsMirror;
  /** Camera-relative water level in metres (`waterLevelM - camH`), computed in float64 (#349). */
  waterHeightCamRelM?: number;
  /** Optional sun direction override when not read directly from `@arcward/light`. */
  sunDir?: readonly [number, number, number];
  /** Optional normalized day sky-light intensity (0 = night, 1 = noon). */
  skyLight?: number;
  /** Optional twilight warmth factor in `[0, 1]`. */
  warmth?: number;
  /** Art-dial multiplier for the lit arch inside the probe (default 1). */
  archBrightness?: number;
  /** Clears temporal history on cuts / teleports. */
  resetHistory?: boolean;
}
