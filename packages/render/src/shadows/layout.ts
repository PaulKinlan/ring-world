// What the shadow code shares with every pass that calls `shadowAt(...)`: one uniform
// block, the textures beside it, and their binding numbers. `cascades.ts` and
// `heightfield.ts` fill their own parts of the block; `shadow-at.wgsl` reads all of it.
//
// Positions are in the local frame of the frame uniforms: x is +s, y is +u, z is up,
// metres, relative to the camera (docs/shaders/00-conventions.md).

/** Most cascades any tier uses (hero). The laptop tier fills the first two. */
export const MAX_CASCADES = 4;
/** Most height-field shadow levels. Level i covers twice the ground of level i - 1. */
export const MAX_HF_LEVELS = 8;

/** Cascade depth: one array layer per cascade. Depth 0 is nearest the star, compare 'less'. */
export const SHADOW_MAP_FORMAT: GPUTextureFormat = 'depth32float';
/**
 * Height-field shadow: one array layer per level. r is how much of the star is visible
 * (1 is fully lit); g is the same counting only distant ground, which the next finer level
 * multiplies in. rgba8unorm because a compute pass can write it and a sampler can filter it.
 */
export const HF_SHADOW_FORMAT: GPUTextureFormat = 'rgba8unorm';

export const SHADOW_UNIFORMS_WGSL = /* wgsl */ `
struct ShadowUniforms {
  cascadeViewProj: array<mat4x4<f32>, 4>, // camera-relative position to cascade clip space: xy in -1..1, z in 0..1 (0 nearest the star)
  cascadeFar: vec4<f32>,                  // distance from the camera (m) at which each cascade ends
  cascadeInfo: vec4<f32>,                 // cascade count, texels per side, 1 / texels, distance (m) over which the last cascade fades out
  hfLevel: array<vec4<f32>, 8>,           // per level: xy: centre minus camera along s and u (m), z: half the side (m), w: 1 when the level holds data
  hfInfo: vec4<f32>,                      // level count, texels per side, ring radius (m), camera height above the datum (m)
};
`;

/** Float offsets (multiply by 4 for bytes) into the shadow uniform block. */
export const SHADOW_UNIFORM_OFFSETS = {
  cascadeViewProj: 0,
  cascadeFar: 64,
  cascadeInfo: 68,
  hfLevel: 72,
  hfInfo: 104,
} as const;
export const SHADOW_UNIFORM_FLOATS = 108;
export const SHADOW_UNIFORMS_BYTES = SHADOW_UNIFORM_FLOATS * 4; // 432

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
} as const;
