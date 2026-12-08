// TEMPORARY LOCAL CONTRACT MIRROR for task `render-post` (#155).
// Mirrors the additive M1.5 contracts from `contract-render-hifi` (#151, PR #334) and the
// planned output hand-over context from `render-hifi-integration` (#152) so `render-post`
// can stage in parallel inside `packages/render/src/post/**`.
//
// DELETE THIS FILE once #151 and #152 merge onto `main`, replacing imports with
// `@arcward/core` and `../frame/`.
import type { FrameContext, Quality } from '@arcward/core';
import type { PostToneMapHook } from '../frame/tonemap.ts';

/** Mirrors `PASS_ORDER.post` from `contract-render-hifi` (PR #334, design 34). */
export const PASS_ORDER_POST = 850 as const;

/** Mirrors `ART_DIAL` lane indices inside `FrameUniforms.artDials` (PR #334). */
export const ART_DIAL = {
  hazeScale: 0,
  archBrightness: 1,
  bloom: 2,
  grain: 3,
} as const;

/** Mirrors `ART_DIAL_DEFAULTS` (multiplier semantics: 1 = designed look, 0 = off). */
export const ART_DIAL_DEFAULTS = [1, 1, 1, 1] as const;

/** Mirrors extended `FrameUniforms` size after `contract-render-hifi` merges (PR #334). */
export const EXTENDED_FRAME_UNIFORM_FLOATS = 132;
export const EXTENDED_FRAME_UNIFORMS_BYTES = EXTENDED_FRAME_UNIFORM_FLOATS * 4; // 528

/** Mirrors `QualityLevel` and `QUALITY_LEVEL_OF` from `packages/core/src/quality.ts` (PR #334). */
export type QualityLevel = 'laptop' | 'hero';

export const QUALITY_LEVEL_OF: Readonly<Record<Quality, QualityLevel>> = {
  low: 'laptop',
  high: 'hero',
};

/** Post pass GPU time budgets from `docs/tasks/render-post.md` ("Needs a real GPU"). */
export const POST_GPU_BUDGET_MS: Readonly<Record<QualityLevel, number>> = {
  laptop: 0.3,
  hero: 0.25,
};

/** Subset of `FrameTargets` from `packages/core/src/render-targets.ts` (PR #334). */
export interface FrameTargetsMirror {
  views: Readonly<{
    history?: GPUTextureView;
  }>;
  /** Output written by the temporal resolve pass (order 800) for the current frame. */
  historyWrite?: GPUTextureView;
  internalWidth: number;
  internalHeight: number;
  outputWidth: number;
  outputHeight: number;
}

/**
 * Extended `FrameContext` expected when `render-hifi-integration` (#152) hands the final
 * output step over to the pass at `PASS_ORDER.post` (850). Every field is optional so M1
 * `FrameContext` callers remain type-compatible while staged.
 */
export interface PostFrameContext extends FrameContext {
  targets?: FrameTargetsMirror;
  outputView?: GPUTextureView;
  outputTexture?: GPUTexture;
  outputFormat?: GPUTextureFormat;
  postToneMapHooks?: readonly PostToneMapHook[];
  /** Optional explicit real-time frame delta in seconds (for deterministic tests/benches). */
  dtS?: number;
  /** Optional frame art-dial multipliers `[hazeScale, archBrightness, bloom, grain]`. */
  artDials?: readonly [number, number, number, number];
  /** Optional exposure compensation override in EV stops. */
  exposureCompensationStops?: number;
}
