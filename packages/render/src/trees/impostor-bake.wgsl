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
  // x: heightM, y: radiusM, zw: reserved (matches DrawBucket.dims.xy for Band 0/1 parity)
  dims: vec4<f32>,
};

struct SpeciesColor {
  bark: vec4<f32>,
  leafA: vec4<f32>,
  leafB: vec4<f32>,
  autumn: vec4<f32>,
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
  // Model Y-up position for organic canopy/bark shading matching trees.wgsl
  @location(2) modelPos: vec3<f32>,
};

struct FOut {
  @location(0) albedo: vec4<f32>,
  @location(1) normalDepth: vec4<f32>,
};

// Matches shadeTreeVertexAlbedo in lighting.ts so Band 2 impostors cross-fade seamlessly with Band 0/1 meshes.
fn shadeBakeAlbedo(
  modelPos: vec3<f32>,
  modelNormalY: f32,
  heightM: f32,
  radiusM: f32,
  isLeaf: f32,
  instTint: f32,
  bark: vec3<f32>,
  leafA: vec3<f32>,
  leafB: vec3<f32>,
) -> vec3<f32> {
  let safeH = max(heightM, 0.1);
  let safeR = max(radiusM, 0.1);
  let hNorm = clamp(modelPos.y / safeH, 0.0, 1.0);
  let rSq = modelPos.x * modelPos.x + modelPos.z * modelPos.z;
  let rNorm = clamp(sqrt(rSq) / safeR, 0.0, 1.0);
  let upN = clamp(modelNormalY, -1.0, 1.0);

  let lobeWave = sin(modelPos.x * 1.35 + modelPos.y * 0.95 - modelPos.z * 1.15) *
    cos(modelPos.z * 1.25 - modelPos.x * 0.85 + modelPos.y * 0.65);
  let leafMix = clamp(instTint + lobeWave * 0.16, 0.0, 1.0);
  let leafCol = mix(leafA, leafB, leafMix);

  let crownExposure = clamp(
    0.36 * hNorm + 0.34 * rNorm + 0.30 * (0.5 + 0.5 * upN),
    0.0,
    1.0,
  );
  let leafShade = mix(0.64, 1.12, crownExposure);

  let soilContact = mix(0.48, 1.0, smoothstep(-0.18, 0.26, modelPos.y));
  let rootCollar = soilContact * mix(0.76, 1.0, smoothstep(0.0, 0.14, hNorm));
  let underCanopy = 1.0 - 0.18 * smoothstep(0.45, 0.85, hNorm) * (1.0 - 0.5 * rNorm);
  let hasAngle = rSq > 1e-8;
  let angle = select(0.0, atan2(modelPos.z, select(1.0, modelPos.x, hasAngle)), hasAngle);
  let furrow = sin(angle * 7.0 + modelPos.y * 0.45) * 0.65 +
    cos(angle * 13.0 - modelPos.y * 0.9) * 0.35;
  let soilBand = 1.0 - smoothstep(-0.08, 0.52, modelPos.y);
  let mossFade = 1.0 - smoothstep(0.0, 1.4, max(modelPos.y, 0.0));
  let upFlare = clamp(upN, 0.0, 1.0);
  let mossWeight = mossFade * (0.18 + 0.52 * upFlare) * (0.78 + 0.22 * clamp(furrow, -1.0, 1.0));
  let soilTone = vec3<f32>(0.088, 0.074, 0.054);
  let mossTone = mix(vec3<f32>(0.082, 0.108, 0.052), leafA * 0.42, 0.32);
  let collarBark = mix(
    mix(bark, mossTone, clamp(mossWeight * 0.55, 0.0, 0.55)),
    soilTone,
    soilBand * 0.45,
  );
  let barkFurrow = 0.98 + 0.10 * furrow;
  let barkShade = rootCollar * underCanopy * barkFurrow;

  let baseCol = mix(collarBark, leafCol, isLeaf);
  let shadeFactor = mix(barkShade, leafShade, isLeaf);
  return clamp(baseCol * shadeFactor, vec3<f32>(0.0), vec3<f32>(1.0));
}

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
  out.modelPos = in.position;
  return out;
}

@fragment
fn fs(in: VOut) -> FOut {
  // Clip subterranean root-collar skirt so Band-2 impostor billboards never bake underground geometry.
  if (in.modelPos.y < -0.05) {
    discard;
  }
  let spIdx = min(u32(max(0.0, bake.viewDirAndSpecies.w + 0.5)), 63u);
  let colors = palette.entries[spIdx];

  let nLen = length(in.localNormal);
  let n = select(vec3<f32>(0.0, 0.0, 1.0), in.localNormal / max(nLen, 1e-5), nLen > 1e-5);
  let albedo = shadeBakeAlbedo(
    in.modelPos,
    n.z,
    bake.dims.x,
    bake.dims.y,
    clamp(in.leafDepth.x, 0.0, 1.0),
    0.5,
    colors.bark.rgb,
    colors.leafA.rgb,
    colors.leafB.rgb,
  );
  let encodedDepth = clamp(in.leafDepth.y, 1.0 / 255.0, 1.0);

  var out: FOut;
  out.albedo = vec4<f32>(albedo, 1.0);
  out.normalDepth = vec4<f32>(n * 0.5 + 0.5, encodedDepth);
  return out;
}
