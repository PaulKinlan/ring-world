// Linear sRGB light to what the extended canvas expects (docs/design/42-hdr-sky.md).
//
// The extended canvas is `rgba16float` with `colorSpace: 'display-p3'`. The browser reads
// its numbers as Display P3 *encoded* values: P3 primaries, the sRGB transfer curve, and
// the curve simply continues above 1 (and is mirrored below 0). So 1.0 is standard white
// and `hdrEncodeExtended(H)` is a highlight H times brighter than white in linear light.
// Kept in step with encode.ts, which is the reference the tests check this against.

// Linear sRGB to linear Display P3 (both D65). Columns are the P3 coordinates of the sRGB
// primaries; every row sums to 1, so white stays white.
const HDR_SRGB_TO_P3: mat3x3<f32> = mat3x3<f32>(
  vec3<f32>(0.8224621, 0.0331941, 0.0170827),
  vec3<f32>(0.1775380, 0.9668058, 0.0723974),
  vec3<f32>(0.0000000, 0.0000000, 0.9105199),
);

fn hdrLinearSrgbToDisplayP3(c: vec3<f32>) -> vec3<f32> {
  return HDR_SRGB_TO_P3 * c;
}

// The sRGB transfer curve (IEC 61966-2-1), not clamped: continued above 1, odd below 0.
fn hdrEncodeExtended(c: vec3<f32>) -> vec3<f32> {
  let a = abs(c);
  let lo = a * 12.92;
  // max() keeps log2 away from 0; select() evaluates both sides.
  let hi = 1.055 * exp2(log2(max(a, vec3<f32>(0.0031308))) * (1.0 / 2.4)) - 0.055;
  return sign(c) * select(hi, lo, a <= vec3<f32>(0.0031308));
}

// Linear sRGB (1.0 is standard white, more is brighter) to the extended canvas.
fn hdrEncodeCanvas(c: vec3<f32>) -> vec3<f32> {
  return hdrEncodeExtended(hdrLinearSrgbToDisplayP3(c));
}
