// Instanced tree mesh shader for Band 0 (LOD 0 full) and Band 1 (LOD 1 simplified).
// Prepended with FRAME_UNIFORMS_WGSL, CYLINDER_MATH_WGSL, and TREE_LIGHTING_WGSL.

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
  // x: bucketIndex (0..191), y: speciesIndex (0..63), z: variantSlot (0..63), w: reserved
  ids: vec4<u32>,
  // x: heightM, y: radiusM, z: boundHalfExtentM, w: reserved
  dims: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> treeParams: TreeParams;
@group(0) @binding(2) var<uniform> palette: SpeciesPalette;
@group(0) @binding(3) var<storage, read> counters: array<u32>;
@group(0) @binding(4) var<storage, read> visibleInstances: array<VisibleTree>;

@group(1) @binding(0) var<uniform> bucket: DrawBucket;

struct VIn {
  @location(0) position: vec3<f32>,
  @location(1) normal: vec3<f32>,
  // x: 0 bark / 1 leaf, y: sway weight 0..1 (0 locked at trunk base)
  @location(2) attrs: vec2<f32>,
};

struct VOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) camRelPos: vec3<f32>,
  @location(1) worldNormal: vec3<f32>,
  // x: signed fadeCode, y: isLeaf, z: tint
  @location(2) shadeData: vec3<f32>,
};

@vertex
fn vs(in: VIn, @builtin(instance_index) instIdx: u32) -> VOut {
  let base = counters[BASE_OFFSET + bucket.ids.x];
  let inst = visibleInstances[base + instIdx];
  let scale = inst.posScale.w;
  let yaw = inst.yawTintFadePhase.x;
  let phase = inst.yawTintFadePhase.w;

  // Orientation-preserving map (det = +1) from TreeMesh Y-up to ring tangent Z-up, then yaw.
  let hx = in.position.x * scale;
  let hy = -in.position.z * scale;
  let lh = in.position.y * scale;
  let cy = cos(yaw);
  let sy = sin(yaw);
  var ls = hx * cy - hy * sy;
  var lu = hx * sy + hy * cy;

  // Wind sway driven strictly by attrs.y (trunk base stays pinned at attrs.y = 0).
  let sway = clamp(in.attrs.y, 0.0, 1.0);
  if (sway > 0.0 && treeParams.wind.y > 0.0) {
    let t = treeParams.wind.x;
    let amp = treeParams.wind.y * max(0.4, scale * (bucket.dims.x * 0.06));
    let bend = sway * sqrt(sway);
    let primary = sin(t * 1.15 + phase) * (0.28 * amp * bend);
    let secondary = cos(t * 1.87 + phase * 1.7 + lh * 0.22) * (0.13 * amp * sway * sway);
    let flutter = sin(t * 4.3 + phase * 3.1 + in.position.x * 1.9 + in.position.z * 2.3) *
      (0.06 * treeParams.wind.y * sway * in.attrs.x);
    ls += primary * 0.84 - secondary * 0.54 + flutter;
    lu += primary * 0.54 + secondary * 0.84 - flutter * 0.6;
  }

  let ds = inst.posScale.x + ls;
  let du = inst.posScale.y + lu;
  let h = inst.posScale.z + lh;
  let camRelPos = cylinderCamRelPos(ds, du, h, frame.cameraRing.z, frame.ring.x);

  let nhx = in.normal.x;
  let nhy = -in.normal.z;
  let localN = vec3<f32>(nhx * cy - nhy * sy, nhx * sy + nhy * cy, in.normal.y);
  let worldNormal = cylinderRotateNormal(localN, ds, frame.ring.x);

  var out: VOut;
  out.clipPos = frame.viewProj * vec4<f32>(camRelPos, 1.0);
  out.camRelPos = camRelPos;
  out.worldNormal = worldNormal;
  out.shadeData = vec3<f32>(inst.yawTintFadePhase.z, in.attrs.x, inst.yawTintFadePhase.y);
  return out;
}

fn shadeMeshFragment(in: VOut) -> vec4<f32> {
  let spIdx = min(bucket.ids.y, 63u);
  let colors = palette.entries[spIdx];
  let leafCol = mix(colors.leafA.rgb, colors.leafB.rgb, clamp(in.shadeData.z, 0.0, 1.0));
  let isLeaf = clamp(in.shadeData.y, 0.0, 1.0);
  let albedo = mix(colors.bark.rgb, leafCol, isLeaf);

  let distM = length(in.camRelPos);
  let viewDir = -in.camRelPos / max(distM, 1e-4);
  let color = shadeTreeSurface(albedo, in.worldNormal, viewDir, distM, isLeaf);
  return vec4<f32>(color, 1.0);
}

// Discard-free entry point for non-fading trees so hardware HSR and early-Z stay enabled.
@fragment
fn fsOpaque(in: VOut) -> @location(0) vec4<f32> {
  return shadeMeshFragment(in);
}

// Dithered cross-fade entry point used strictly inside the 20% band transition zones.
@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  if (!treeDitherKeep(in.clipPos.xy, in.shadeData.x)) {
    discard;
  }
  return shadeMeshFragment(in);
}
