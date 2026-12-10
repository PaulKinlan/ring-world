// Instanced tree mesh shader for Band 0 (LOD 0 full) and Band 1 (LOD 1 simplified).
// Prepended with tf16/tvec2/tvec3 aliases (f16 under `shader-f16`, f32 fallback),
// FRAME_UNIFORMS_WGSL, CYLINDER_MATH_WGSL, and TREE_LIGHTING_WGSL.

const BASE_OFFSET: u32 = 640u;

struct TreeParams {
  // x: wrapped simulation time (s), y: wind amplitude multiplier, zw: reserved
  wind: vec4<f32>,
};

struct SpeciesColor {
  bark: vec4<f32>,
  leafA: vec4<f32>,
  leafB: vec4<f32>,
};

struct SpeciesPalette {
  entries: array<SpeciesColor, 64>,
};

struct VisibleTree {
  posScale: vec4<f32>,
  yawTintFadePhase: vec4<f32>,
};

struct DrawBucket {
  // x: bucketIndex (0..255; bit 6 set for LOD 1 simplified buckets), y: speciesIndex (0..63), z: variantSlot (0..63), w: reserved
  ids: vec4<u32>,
  // x: heightM, y: radiusM, z: boundHalfExtentM, w: reserved
  dims: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> treeParams: TreeParams;
@group(0) @binding(2) var<uniform> palette: SpeciesPalette;
@group(0) @binding(3) var<storage, read> counters: array<u32>;
@group(0) @binding(4) var<storage, read> visibleInstances: array<VisibleTree>;
@group(0) @binding(5) var<storage, read> visibleAux: array<vec4<f32>>;

@group(1) @binding(0) var<uniform> bucket: DrawBucket;

struct VIn {
  @location(0) position: vec3<f32>,
  @location(1) normal: vec3<f32>,
  // x: 0 bark / 1 leaf, y: sway weight 0..1 (0 locked at trunk base)
  @location(2) attrs: vec2<f32>,
};

// Bounded shading varyings ride in tf16/tvec* (36 B -> 18 B per fragment under `shader-f16`):
// unit normals, [0, 4]-guarded albedo, isLeaf/backScatter in [0, 1], and the signed fade code in
// [-1, 1] (already computed in cf16 by cull.wgsl). Clip position stays f32.
struct VOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) worldNormal: tvec3,
  @location(1) shadedAlbedo: tvec3,
  // x: isLeaf, y: precomputed backScatter
  @location(2) shadeData: tvec2,
  @location(4) @interpolate(flat) fadeCode: tf16,
};

struct TreeMeshGeom {
  inst: VisibleTree,
  aux0: vec4<f32>,
  aux1: vec4<f32>,
  camRelPos: vec3<f32>,
  worldNormal: vec3<f32>,
  baseLs: f32,
  baseLu: f32,
  lh: f32,
  sway: f32,
};

fn computeTreeMeshGeom(in: VIn, instIdx: u32) -> TreeMeshGeom {
  let base = counters[BASE_OFFSET + bucket.ids.x];
  let absIdx = base + instIdx;
  let inst = visibleInstances[absIdx];
  let aux0 = visibleAux[absIdx * 2u];
  let aux1 = visibleAux[absIdx * 2u + 1u];
  let scale = inst.posScale.w;
  let phase = inst.yawTintFadePhase.w;

  // Orientation-preserving map (det = +1) from TreeMesh Y-up to ring tangent Z-up, then yaw.
  let hx = in.position.x * scale;
  let hy = -in.position.z * scale;
  let lh = in.position.y * scale;
  let cy = aux0.x;
  let sy = aux0.y;
  let baseLs = hx * cy - hy * sy;
  let baseLu = hx * sy + hy * cy;
  var ls = baseLs;
  var lu = baseLu;

  // Wind sway driven strictly by attrs.y (trunk base stays pinned at attrs.y = 0).
  // Skip sub-pixel leaf flutter on Band 1 (LOD 1 distant simplified meshes: bit 6 set).
  let sway = clamp(in.attrs.y, 0.0, 1.0);
  if (sway > 0.0 && treeParams.wind.y > 0.0) {
    let t = treeParams.wind.x;
    let amp = treeParams.wind.y * max(0.4, scale * (bucket.dims.x * 0.06));
    let bend = sway * sqrt(sway);
    let primary = aux0.z * bend;
    let secondary = cos(t * 1.87 + phase * 1.7 + lh * 0.22) * (0.13 * amp * sway * sway);
    var flutter = 0.0;
    if ((bucket.ids.x & 64u) == 0u && in.attrs.x > 0.0) {
      flutter = sin(t * 4.3 + phase * 3.1 + in.position.x * 1.9 + in.position.z * 2.3) *
        (0.06 * treeParams.wind.y * sway * in.attrs.x);
    }
    ls += primary * 0.84 - secondary * 0.54 + flutter;
    lu += primary * 0.54 + secondary * 0.84 - flutter * 0.6;
  }

  let ds = inst.posScale.x + ls;
  let du = inst.posScale.y + lu;
  let h = inst.posScale.z + lh;

  // Share cylinder trig once across both position placement and normal rotation.
  let R = max(1000.0, frame.ring.x);
  let theta = ds / R;
  let halfTheta = 0.5 * theta;
  let s1 = treeSincSafe(theta);
  let s2 = treeSincSafe(halfTheta);
  let sinTheta = theta * s1;
  let sinHalf = halfTheta * s2;
  let twoSinHalfSq = 2.0 * sinHalf * sinHalf;
  let cosTheta = 1.0 - twoSinHalfSq;
  let camRelPos = vec3<f32>(
    ds * s1 - h * sinTheta,
    du,
    (h - frame.cameraRing.z) + ds * (s2 * sinHalf) - h * twoSinHalfSq,
  );

  let nhx = in.normal.x;
  let nhy = -in.normal.z;
  let nTanX = nhx * cy - nhy * sy;
  let nTanY = nhx * sy + nhy * cy;
  let worldNormal = vec3<f32>(
    nTanX * cosTheta - in.normal.y * sinTheta,
    nTanY,
    nTanX * sinTheta + in.normal.y * cosTheta,
  );

  var geom: TreeMeshGeom;
  geom.inst = inst;
  geom.aux0 = aux0;
  geom.aux1 = aux1;
  geom.camRelPos = camRelPos;
  geom.worldNormal = worldNormal;
  geom.baseLs = baseLs;
  geom.baseLu = baseLu;
  geom.lh = lh;
  geom.sway = sway;
  return geom;
}

@vertex
fn vs(in: VIn, @builtin(instance_index) instIdx: u32) -> VOut {
  let g = computeTreeMeshGeom(in, instIdx);
  let inst = g.inst;
  let camRelPos = g.camRelPos;
  let worldNormal = g.worldNormal;

  // Precompute palette lookup, organic canopy/bark depth, distance calming, brightTrim, and
  // backlit scatter per vertex (isLeaf is 0 or 1 per triangle).
  let spIdx = min(bucket.ids.y, 63u);
  let colors = palette.entries[spIdx];
  let isLeaf = clamp(in.attrs.x, 0.0, 1.0);
  let albedo = shadeTreeVertexAlbedo(
    in.position,
    in.normal.y,
    bucket.dims.x,
    bucket.dims.y,
    isLeaf,
    clamp(inst.yawTintFadePhase.y, 0.0, 1.0),
    colors.bark.rgb,
    colors.leafA.rgb,
    colors.leafB.rgb,
  );
  let rawLuma = dot(albedo, vec3<f32>(0.2126, 0.7152, 0.0722));
  let distM = length(camRelPos);
  let distCalm = clamp((distM - 500.0) * (1.0 / 3500.0), 0.0, 0.22);
  let calmedAlbedo = mix(albedo, vec3<f32>(rawLuma), distCalm);
  let brightTrim = mix(1.0, 0.72, smoothstep(0.28, 0.52, rawLuma));
  let shadedAlbedo = calmedAlbedo * brightTrim;

  var backScatter = 0.0;
  if (isLeaf > 0.0) {
    let viewDir = -camRelPos / max(distM, 1e-4);
    let sunLen = length(frame.sunDir.xyz);
    let L = select(vec3<f32>(0.0, 0.0, 1.0), frame.sunDir.xyz / max(sunLen, 1e-6), sunLen > 1e-6);
    let bs = clamp(dot(viewDir, -L), 0.0, 1.0);
    backScatter = (bs * bs * bs) * isLeaf * 0.28;
  }

  // Ordered (NaN/Inf-safe under Metal fast-math) guards before narrowing to tf16.
  let safeAlbedo = select(
    vec3<f32>(0.0),
    shadedAlbedo,
    (shadedAlbedo >= vec3<f32>(0.0)) & (shadedAlbedo <= vec3<f32>(4.0)),
  );
  let rawFade = inst.yawTintFadePhase.z;

  var out: VOut;
  out.clipPos = frame.viewProj * vec4<f32>(camRelPos, 1.0);
  out.worldNormal = tvec3(worldNormal);
  out.shadedAlbedo = tvec3(safeAlbedo);
  out.shadeData = tvec2(tf16(isLeaf), tf16(backScatter));
  out.fadeCode = tf16(select(1.0, rawFade, rawFade >= -1.0 && rawFade <= 1.0));
  return out;
}

// Discard-free entry point for non-fading trees so hardware HSR and early-Z stay enabled.
@fragment
fn fsOpaque(in: VOut) -> @location(0) vec4<f32> {
  return vec4<f32>(shadeTreeLit(vec3<f32>(in.shadedAlbedo), vec3<f32>(in.worldNormal), f32(in.shadeData.x), f32(in.shadeData.y)), 1.0);
}

// Dithered cross-fade entry point used strictly inside the 20% band transition zones.
@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  if (!treeDitherKeep(in.clipPos.xy, f32(in.fadeCode))) {
    discard;
  }
  return vec4<f32>(shadeTreeLit(vec3<f32>(in.shadedAlbedo), vec3<f32>(in.worldNormal), f32(in.shadeData.x), f32(in.shadeData.y)), 1.0);
}
