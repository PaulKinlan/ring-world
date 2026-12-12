// What the shadow code shares with every pass that calls `shadowAt(...)`: one uniform
// block, the textures beside it, and their binding numbers. `cascades.ts` and
// `heightfield.ts` fill their own parts of the block; `shadow-sample.wgsl` reads all of it.
//
// Positions are in the local frame of the frame uniforms: x is +s, y is +u, z is up,
// metres, relative to the camera (docs/shaders/00-conventions.md).

import shadowAtBody from './shadow-sample.wgsl?raw';

/** Most cascades any tier uses (hero). The laptop tier fills the first two. */
export const MAX_CASCADES = 4;
/** Most height-field shadow levels. Level i covers twice the ground of level i - 1. */
export const MAX_HF_LEVELS = 8;

/** Cascade depth: one array layer per cascade. Depth 0 is nearest the star, compare 'less'. */
export const SHADOW_MAP_FORMAT: GPUTextureFormat = 'depth32float';
/**
 * Height-field shadow: one array layer per level.
 * r: how much of the star is visible at the ground surface (1 is fully lit);
 * g: height ceiling (metres above ring datum) below which a receiver sees ground shadow;
 * b: height ceiling (metres above ring datum) above which a receiver clears terrain occlusion;
 * a: far-reach ground visibility from the outer half of the march.
 * rgba16float so elevation ceilings store metric heights across the full terrain range and
 * still filter linearly in hardware while supporting write-only storage writes.
 */
export const HF_SHADOW_FORMAT: GPUTextureFormat = 'rgba16float';

const structMatch = /struct ShadowUniforms \{[\s\S]*?\};/.exec(shadowAtBody);
if (!structMatch) throw new Error('ShadowUniforms struct missing from shadow-sample.wgsl');
export const SHADOW_UNIFORMS_WGSL = `${structMatch[0]}\n`;

/** Float offsets (multiply by 4 for bytes) into the shadow uniform block. */
export const SHADOW_UNIFORM_OFFSETS = {
  cascadeViewProj: 0,
  cascadeFar: 64,
  cascadeInfo: 68,
  hfLevel: 72,
  hfInfo: 104,
  contactInfo: 108,
  cascadeNormalBias: 112,
  hfInvHalf: 116,
  hfMeta: 124,
} as const;
export const SHADOW_UNIFORM_FLOATS = 128;
export const SHADOW_UNIFORMS_BYTES = SHADOW_UNIFORM_FLOATS * 4; // 512

/** Writes `Math.fround(next)` into `u[idx]` when different, returning true on change. */
export function writeSlotIfChanged(u: Float32Array, idx: number, next: number): boolean {
  const f = Math.fround(next);
  if (u[idx] === f) return false;
  u[idx] = f;
  return true;
}

/**
 * Binding numbers inside the bind group that `shadowAt(...)` reads. A lit pass puts this
 * group at whichever group index it has free and passes that index to `shadowAtWgsl`.
 */
export const SHADOW_BINDING = {
  /** ShadowUniforms. */
  uniforms: 0,
  /** texture_depth_2d_array, SHADOW_MAP_FORMAT, one layer per cascade. */
  cascadeMap: 1,
  /** sampler_comparison, compare 'less', linear. */
  cascadeSampler: 2,
  /** texture_2d_array<f32>, HF_SHADOW_FORMAT, one layer per height-field level. */
  hfShadow: 3,
  /** sampler, linear, clamp to edge. */
  linearSampler: 4,
  /** texture_2d<f32>: the cloud shadow map (1 is lit), or a 1 x 1 white texture when there is none. */
  cloudShadow: 5,
  /** texture_2d<f32>: screen-space contact shadow (1 is lit), or 1 x 1 white when disabled. */
  contactShadow: 6,
} as const;
