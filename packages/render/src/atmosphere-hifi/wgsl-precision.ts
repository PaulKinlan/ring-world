const HIFI_PRECISION_HELPERS = [
  'const HIFI_F16_MAX: f32 = 65504.0;',
  'fn hifiToF16Rgb(v: vec3<f32>) -> fvec3 {',
  '  let nonNeg = select(vec3<f32>(0.0), v, v >= vec3<f32>(0.0));',
  '  return fvec3(min(nonNeg, vec3<f32>(HIFI_F16_MAX)));',
  '}',
  'fn hifiToF16CappedRgb(v: vec3<f32>, maxVal: f32) -> fvec3 {',
  '  let nonNeg = select(vec3<f32>(0.0), v, v >= vec3<f32>(0.0));',
  '  return fvec3(min(nonNeg, vec3<f32>(maxVal)));',
  '}',
  'fn hifiToF16HueRgb(v: vec3<f32>, maxPeak: f32) -> fvec3 {',
  '  let nonNeg = select(vec3<f32>(0.0), v, v >= vec3<f32>(0.0));',
  '  let clean = min(nonNeg, vec3<f32>(1e20));',
  '  let peak = max(clean.r, max(clean.g, clean.b));',
  '  let scale = select(1.0, maxPeak / max(peak, 1e-4), peak > maxPeak);',
  '  return fvec3(clean * scale);',
  '}',
  'fn hifiToF16Trans(v: f32) -> ff16 {',
  '  return ff16(select(1.0, clamp(v, 0.0, 1.0), v >= 0.0));',
  '}',
].join('\n');

const HIFI_F32_ALIASES = [
  'alias ff16 = f32;',
  'alias fvec2 = vec2<f32>;',
  'alias fvec3 = vec3<f32>;',
  'alias fvec4 = vec4<f32>;',
  HIFI_PRECISION_HELPERS,
].join('\n');

const HIFI_F16_ALIASES = [
  'enable f16;',
  'alias ff16 = f16;',
  'alias fvec2 = vec2<f16>;',
  'alias fvec3 = vec3<f16>;',
  'alias fvec4 = vec4<f16>;',
  HIFI_PRECISION_HELPERS,
].join('\n');

/**
 * Returns WGSL type aliases (`ff16`, `fvec2..fvec4`) and overflow-safe HDR clamping helpers
 * backed by `f16` when the active WebGPU device enables `shader-f16`, or `f32` otherwise.
 */
export function hifiPrecisionHeaderWgsl(useF16: boolean): string {
  return useF16 ? HIFI_F16_ALIASES : HIFI_F32_ALIASES;
}
