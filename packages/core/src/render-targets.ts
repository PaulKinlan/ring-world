// The shared render targets of the M1.5 frame: names, formats, sizes and lifetimes
// (docs/design/34-rendering-pipeline.md, "Targets"). The frame loop allocates them and
// hands them to passes by name through `FrameContext.targets`, so no pass creates a
// target that another pass reads.
//
// Scene colour (rgba16float) and depth (depth32float, reversed Z) are M1's and stay on
// FrameContext as `colorView` and `depthView`.
import type { QualityLevel } from './quality.ts';
import { PASS_ORDER } from './render-pass.ts';

export type RenderTargetName =
  | 'normalRoughness'
  | 'motion'
  | 'ambient'
  | 'waterSurface'
  | 'sceneCopy'
  | 'reflection'
  | 'history';

export interface RenderTargetSpec {
  format: GPUTextureFormat;
  /**
   * The size it follows: `internal` is the resolution the scene is drawn at, which
   * dynamic resolution changes from frame to frame; `output` is the size after upscaling.
   */
  basis: 'internal' | 'output';
  /**
   * Fraction of that size, per axis, for each tier (1 is full, 0.5 is half). 0 means the
   * tier does not have this target, and `FrameContext.targets.views` has no entry for it.
   */
  scale: Readonly<Record<QualityLevel, number>>;
  /** How many textures are kept: 2 for a pair that swaps every frame. */
  count: 1 | 2;
  /** The PASS_ORDER value of the pass that writes it. */
  writtenAt: number;
  /**
   * `frame`: holds this frame's data from `writtenAt` until the frame ends, and nothing
   * before that. `history`: kept from one frame to the next.
   */
  lifetime: 'frame' | 'history';
}

export const RENDER_TARGETS: Readonly<Record<RenderTargetName, RenderTargetSpec>> = {
  /** rg: octahedral normal in the local frame; b: roughness; a: material flags. */
  normalRoughness: {
    format: 'rgba8unorm',
    basis: 'internal',
    scale: { laptop: 1, hero: 1 },
    count: 1,
    writtenAt: PASS_ORDER.prepass,
    lifetime: 'frame',
  },
  /**
   * rg: where the pixel is now minus where it was last frame, in uv (0..1 across the
   * target), with jitter removed from both. Last frame's uv is `uv - motion`.
   */
  motion: {
    format: 'rg16float',
    basis: 'internal',
    scale: { laptop: 1, hero: 1 },
    count: 1,
    writtenAt: PASS_ORDER.prepass,
    lifetime: 'frame',
  },
  /** r: ambient occlusion, 1 is open sky. Scales the ambient term only, never direct light. */
  ambient: {
    format: 'r8unorm',
    basis: 'internal',
    scale: { laptop: 0, hero: 0.5 },
    count: 1,
    writtenAt: PASS_ORDER.ambient,
    lifetime: 'frame',
  },
  /**
   * The visible water surface, written before the water pass shades it so that
   * reflections can start from it: view depth, octahedral normal and flags (34), with
   * flags 0 where there is no water. The exact layout of the channels belongs to the
   * water task (35).
   *
   * A 16-bit float holds about 1 part in 2,000 and overflows above 65,504, so the depth
   * here is coarse: half a metre at a kilometre, and it must be stored in a unit that
   * cannot overflow at ring scale. It is good enough to tell where water is and roughly
   * how far. It is not good enough to place the start of a reflection ray; that point
   * has to come from a full-precision source (issue #349).
   */
  waterSurface: {
    format: 'rgba16float',
    basis: 'internal',
    scale: { laptop: 1, hero: 1 },
    count: 1,
    writtenAt: PASS_ORDER.prepass,
    lifetime: 'frame',
  },
  /** Scene colour as it stands after the opaque passes: water refraction and reflections read it. */
  sceneCopy: {
    format: 'rgba16float',
    basis: 'internal',
    scale: { laptop: 1, hero: 1 },
    count: 1,
    writtenAt: PASS_ORDER.sceneCopy,
    lifetime: 'frame',
  },
  /** Reflected light for the water surface, read by the water pass through `reflectionAt(...)`. */
  reflection: {
    format: 'rgba16float',
    basis: 'internal',
    scale: { laptop: 0.5, hero: 1 },
    count: 1,
    writtenAt: PASS_ORDER.reflections,
    lifetime: 'frame',
  },
  /** The resolved image of the last frame and the one being written, for temporal anti-aliasing. */
  history: {
    format: 'rgba16float',
    basis: 'output',
    scale: { laptop: 1, hero: 1 },
    count: 2,
    writtenAt: PASS_ORDER.resolve,
    lifetime: 'history',
  },
};

export const RENDER_TARGET_NAMES = Object.keys(RENDER_TARGETS) as readonly RenderTargetName[];

/**
 * Size in px of one side of a target, given the same side of the size it follows. The
 * frame loop and every pass that sizes something to match a target use this, so they
 * agree on the rounding.
 */
export function renderTargetExtent(basisPx: number, scale: number): number {
  return Math.max(1, Math.ceil(basisPx * scale));
}

/** The targets of the current frame, on `FrameContext.targets`. */
export interface FrameTargets {
  /**
   * Views by name. A target this tier does not have is missing. `history` is the image
   * resolved last frame, for reading.
   */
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
