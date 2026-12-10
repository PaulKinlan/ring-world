const HIFI_F32_ALIASES = [
  'alias ff16 = f32;',
  'alias fvec2 = vec2<f32>;',
  'alias fvec3 = vec3<f32>;',
  'alias fvec4 = vec4<f32>;',
].join('\n');

const HIFI_F16_ALIASES = [
  'enable f16;',
  'alias ff16 = f16;',
  'alias fvec2 = vec2<f16>;',
  'alias fvec3 = vec3<f16>;',
  'alias fvec4 = vec4<f16>;',
].join('\n');

/**
 * Returns WGSL type aliases (`ff16`, `fvec2..fvec4`) backed by `f16` when the
 * active WebGPU device enables `shader-f16`, or `f32` otherwise.
 */
export function hifiPrecisionHeaderWgsl(useF16: boolean): string {
  return useF16 ? HIFI_F16_ALIASES : HIFI_F32_ALIASES;
}
