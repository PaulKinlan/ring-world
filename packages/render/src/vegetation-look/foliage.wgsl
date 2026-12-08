// Neutral foliage-shading stub provided by render-hifi-integration (#152).
// Replaced by render-vegetation-look (#162), keeping this signature stable so the tree and
// ground-cover passes do not change.
// `thickness` is in [0, 1] (`>= 1.0` opaque, returns `baseLit`); adds direct wrap/backlit light
// only and never rescales ambient/AO. Stub returns `baseLit` unchanged (pixel-identical to M1).
fn shadeFoliage(
  baseLit: vec3<f32>,
  albedo: vec3<f32>,
  normal: vec3<f32>,
  viewDir: vec3<f32>,
  sunDir: vec3<f32>,
  sunColor: vec3<f32>,
  thickness: f32,
  shadow: f32,
) -> vec3<f32> {
  _ = albedo;
  _ = normal;
  _ = viewDir;
  _ = sunDir;
  _ = sunColor;
  _ = thickness;
  _ = shadow;
  return baseLit;
}
