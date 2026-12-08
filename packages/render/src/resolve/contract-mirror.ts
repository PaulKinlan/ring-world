// TEMPORARY LOCAL MIRROR. Delete this file when `contract-render-hifi` (#151, PR #334)
// is on `main`, and import the same names from `@arcward/core` instead.
//
// AGENTS.md, "Stage downstream tasks in parallel with local mirrors": render-taa (#157)
// builds against the contract while its pull request is in flight. Everything here is a
// copy of PR #334 at 529ab93 (`packages/core/src/{render-pass,render-targets,
// frame-uniforms,quality,budgets}.ts`), cut down to what `resolve/` reads. Nothing in
// this file is a design of its own, and nothing outside `resolve/` may import it.
import type { FrameContext, Quality } from '@arcward/core';

/** core `PASS_ORDER.resolve`. */
export const PASS_ORDER_RESOLVE = 800;

/** core `quality.ts`. */
export type QualityLevel = 'laptop' | 'hero';

export const QUALITY_LEVEL_OF: Readonly<Record<Quality, QualityLevel>> = {
  low: 'laptop',
  high: 'hero',
};

/** The fields of core `QualityTierSettings` that the resolve reads. */
export interface ResolveTierSettings {
  /** Lowest fraction of the output, per axis, that dynamic resolution may use. */
  internalScaleMin: number;
  /** Highest fraction of the output, per axis. */
  internalScaleMax: number;
  /** Temporal anti-aliasing with upscaling; false falls back to a plain upscale. */
  taa: boolean;
}

export const QUALITY_TIERS: Readonly<Record<QualityLevel, Readonly<ResolveTierSettings>>> = {
  laptop: { internalScaleMin: 0.6, internalScaleMax: 0.75, taa: true },
  hero: { internalScaleMin: 0.75, internalScaleMax: 1, taa: true },
};

/** core `FRAME_BUDGET_MS.gpu` and `.gpuHero`, by tier. */
export const GPU_FRAME_BUDGET_MS: Readonly<Record<QualityLevel, number>> = {
  laptop: 8,
  hero: 12,
};

/** core `renderTargetExtent`: a scaled target's size rounds up, never to zero. */
export function renderTargetExtent(basisPx: number, scale: number): number {
  return Math.max(1, Math.ceil(basisPx * scale));
}

/** The targets of core `RenderTargetName` that the resolve reads. */
export type RenderTargetName = 'motion' | 'history';

/** core `RENDER_TARGETS[name].format`. */
export const RENDER_TARGET_FORMAT: Readonly<Record<RenderTargetName, GPUTextureFormat>> = {
  motion: 'rg16float',
  history: 'rgba16float',
};

/** core `FrameTargets`. */
export interface FrameTargets {
  /** Views by name. `history` is the image resolved last frame, for reading. */
  views: Partial<Record<RenderTargetName, GPUTextureView>>;
  /** The history texture that the resolve pass writes this frame; next frame it is `views.history`. */
  historyWrite?: GPUTextureView;
  /** Size in px that the scene is drawn at this frame (the size of `colorView` and `depthView`). */
  internalWidth: number;
  internalHeight: number;
  /** Size in px of the image after upscaling. */
  outputWidth: number;
  outputHeight: number;
}

/** core `FrameContext` once it has `targets`. */
export type HifiFrameContext = FrameContext & { targets?: FrameTargets };

/** core `FRAME_UNIFORMS_WGSL` with the M1.5 fields. */
export const FRAME_UNIFORMS_WGSL = /* wgsl */ `
struct FrameUniforms {
  viewProj: mat4x4<f32>,      // camera-relative: the camera is at the origin. Includes this frame's jitter.
  invViewProj: mat4x4<f32>,
  originToCamera: vec4<f32>,  // xyz: camera minus floating origin (m, local frame); w: camera height above ground (m)
  ring: vec4<f32>,            // radiusM, widthM, rimWallHeightM, gravityG
  cameraRing: vec4<f32>,      // camera angle round the ring (rad, [0, 2pi)), u (m), h (m), sNorm in [0, 1)
  sunDir: vec4<f32>,          // xyz: unit direction to the star, local frame; w: sunVisible 0..1
  sunColor: vec4<f32>,        // rgb: linear radiance; w: star angular radius (rad)
  light: array<vec4<f32>, 4>, // scheme-specific, packed by @arcward/light lightUniforms
  viewport: vec4<f32>,        // width, height, 1/width, 1/height (px) of the targets the scene is drawn into
  time: vec4<f32>,            // seconds into the local day, day fraction 0..1, frame index, exposure
  prevViewProj: mat4x4<f32>,  // this frame's camera-relative position to last frame's clip space, without jitter
  cloudShadow: mat4x4<f32>,   // camera-relative position to cloud shadow map uv (xy in 0..1); identity when there is no map
  jitter: vec4<f32>,          // xy: this frame's sub-pixel jitter (NDC, already in viewProj: clip.xy += jitter.xy * clip.w); zw: last frame's
  internalSize: vec4<f32>,    // width, height, 1/width, 1/height (px) of the internal resolution
  outputSize: vec4<f32>,      // width, height, 1/width, 1/height (px) of the output after upscaling
  exposure: vec4<f32>,        // this frame's exposure (same as time.w), last frame's, compensation (stops), unused
  wind: vec4<f32>,            // xy: wind velocity along +s and +u (m/s); z: gust strength 0..1; w: wind time (s)
  artDials: vec4<f32>,        // hazeScale, archBrightness, bloom, grain: multipliers, 1 is the designed look
};
`;

/** core `FRAME_UNIFORM_OFFSETS`: float offsets (multiply by 4 for bytes). */
export const FRAME_UNIFORM_OFFSETS = {
  viewProj: 0,
  invViewProj: 16,
  originToCamera: 32,
  ring: 36,
  cameraRing: 40,
  sunDir: 44,
  sunColor: 48,
  light: 52,
  viewport: 68,
  time: 72,
  prevViewProj: 76,
  cloudShadow: 92,
  jitter: 108,
  internalSize: 112,
  outputSize: 116,
  exposure: 120,
  wind: 124,
  artDials: 128,
} as const;
export const FRAME_UNIFORM_FLOATS = 132;
export const FRAME_UNIFORMS_BYTES = FRAME_UNIFORM_FLOATS * 4; // 528
