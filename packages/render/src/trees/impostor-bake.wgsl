// Offscreen orthographic bake shader for 8 x 2 (128 px tile) tree impostor atlas layers.
// Output 0 (rgba8unorm-srgb): linear unlit albedo in RGB, coverage mask (1.0) in A.
// Output 1 (rgba8unorm): yaw-unrotated Z-up local outward normal * 0.5 + 0.5 in RGB,
//                        normalized ortho depth (1/255 back .. 1.0 front) in A.

struct BakeUniforms {
  // xyz: ortho right axis (Z-up local frame), w: bounding sphere centerZ (m)
  rightAndCenterZ: vec4<f32>,
  // xyz: ortho up axis (Z-up local frame), w: enclosing halfExtent (m)
  upAndHalfExtent: vec4<f32>,
  // xyz: unit vector from tree center toward bake camera, w: species index (integer stored as f32)
  viewDirAndSpecies: vec4<f32>,
  pad: vec4<f32>,
};

struct SpeciesColor {
  bark: vec4<f32>,
  leafA: vec4<f32>,
  leafB: vec4<f32>,
};

struct SpeciesPalette {
  entries: array<SpeciesColor, 64>,
};

@group(0) @binding(0) var<uniform> bake: BakeUniforms;
@group(0) @binding(1) var<uniform> palette: SpeciesPalette;

struct VIn {
  @location(0) position: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) attrs: vec2<f32>,
};

struct VOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) localNormal: vec3<f32>,
  // x: isLeaf (0 bark, 1 leaf), y: normalized depth in (0, 1]
  @location(1) leafDepth: vec2<f32>,
};

struct FOut {
  @location(0) albedo: vec4<f32>,
  @location(1) normalDepth: vec4<f32>,
};

@vertex
fn vs(in: VIn) -> VOut {
  // Orientation-preserving map (det = +1) from TreeMesh Y-up to ring tangent Z-up.
  let localPos = vec3<f32>(in.position.x, -in.position.z, in.position.y);
  let localN = vec3<f32>(in.normal.x, -in.normal.z, in.normal.y);
  let center = vec3<f32>(0.0, 0.0, bake.rightAndCenterZ.w);
  let rel = localPos - center;
  let invHalf = 1.0 / max(1e-4, bake.upAndHalfExtent.w);

  let ndcX = dot(rel, bake.rightAndCenterZ.xyz) * invHalf;
  let ndcY = dot(rel, bake.upAndHalfExtent.xyz) * invHalf;
  let depth01 = clamp(0.5 + 0.5 * dot(rel, bake.viewDirAndSpecies.xyz) * invHalf, 0.0, 1.0);

  var out: VOut;
  out.clipPos = vec4<f32>(ndcX, ndcY, depth01, 1.0);
  out.localNormal = localN;
  out.leafDepth = vec2<f32>(in.attrs.x, depth01);
  return out;
}

@fragment
fn fs(in: VOut) -> FOut {
  let spIdx = min(u32(max(0.0, bake.viewDirAndSpecies.w + 0.5)), 63u);
  let colors = palette.entries[spIdx];
  let midLeaf = 0.5 * (colors.leafA.rgb + colors.leafB.rgb);
  let albedo = mix(colors.bark.rgb, midLeaf, clamp(in.leafDepth.x, 0.0, 1.0));

  let nLen = length(in.localNormal);
  let n = select(vec3<f32>(0.0, 0.0, 1.0), in.localNormal / nLen, nLen > 1e-5);
  let encodedDepth = clamp(in.leafDepth.y, 1.0 / 255.0, 1.0);

  var out: FOut;
  out.albedo = vec4<f32>(albedo, 1.0);
  out.normalDepth = vec4<f32>(n * 0.5 + 0.5, encodedDepth);
  return out;
}
