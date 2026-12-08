// The one uniform block every render pass can read (bind group 0, binding 0).
// Offsets follow WGSL uniform layout rules: mat4x4<f32> and vec4<f32> align to 16 bytes.

export const FRAME_UNIFORMS_WGSL = /* wgsl */ `
struct FrameUniforms {
  viewProj: mat4x4<f32>,      // camera-relative: the camera is at the origin
  invViewProj: mat4x4<f32>,
  originToCamera: vec4<f32>,  // xyz: camera minus floating origin (m, local frame); w: camera height above ground (m)
  ring: vec4<f32>,            // radiusM, widthM, rimWallHeightM, gravityG
  cameraRing: vec4<f32>,      // camera angle round the ring (rad, [0, 2pi)), u (m), h (m), sNorm in [0, 1)
  sunDir: vec4<f32>,          // xyz: unit direction to the star, local frame; w: sunVisible 0..1
  sunColor: vec4<f32>,        // rgb: linear radiance; w: star angular radius (rad)
  light: array<vec4<f32>, 4>, // scheme-specific, packed by @arcward/light lightUniforms
  viewport: vec4<f32>,        // width, height, 1/width, 1/height (px)
  time: vec4<f32>,            // seconds into the local day, day fraction 0..1, frame index, exposure
};
`;

/** Float offsets (multiply by 4 for bytes) into the uniform buffer. */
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
} as const;
export const FRAME_UNIFORM_FLOATS = 76;
export const FRAME_UNIFORMS_BYTES = FRAME_UNIFORM_FLOATS * 4; // 304
/** Floats in the light block that @arcward/light fills. */
export const LIGHT_BLOCK_FLOATS = 16;

type V4 = readonly [number, number, number, number];

/** Values for one frame. Matrices are column-major Float32Array(16) or number[16]. */
export interface FrameUniformValues {
  viewProj: ArrayLike<number>;
  invViewProj: ArrayLike<number>;
  originToCamera: V4;
  ring: V4;
  cameraRing: V4;
  sunDir: V4;
  sunColor: V4;
  /** LIGHT_BLOCK_FLOATS floats. */
  light: ArrayLike<number>;
  viewport: V4;
  time: V4;
}

function put(out: Float32Array, at: number, src: ArrayLike<number>, n: number): void {
  for (let i = 0; i < n; i++) out[at + i] = src[i] ?? 0;
}

/** Writes all values into `out` (FRAME_UNIFORM_FLOATS long). Allocates nothing. */
export function writeFrameUniforms(v: FrameUniformValues, out: Float32Array): void {
  const O = FRAME_UNIFORM_OFFSETS;
  put(out, O.viewProj, v.viewProj, 16);
  put(out, O.invViewProj, v.invViewProj, 16);
  put(out, O.originToCamera, v.originToCamera, 4);
  put(out, O.ring, v.ring, 4);
  put(out, O.cameraRing, v.cameraRing, 4);
  put(out, O.sunDir, v.sunDir, 4);
  put(out, O.sunColor, v.sunColor, 4);
  put(out, O.light, v.light, LIGHT_BLOCK_FLOATS);
  put(out, O.viewport, v.viewport, 4);
  put(out, O.time, v.time, 4);
}
