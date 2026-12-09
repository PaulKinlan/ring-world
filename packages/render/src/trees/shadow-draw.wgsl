// Depth-only CSM shadow vertex shader for instanced tree meshes (#1067).
// Prepended with SHADOW_CASTER_WGSL (group 0) and CYLINDER_MATH_WGSL.
// Runs with `fragment: undefined` for 2x hardware depth-only rasterization on Apple Metal 3.

const SHADOW_BASE_OFFSET: u32 = 512u;

struct ShadowDrawParams {
  // x: wrapped wind time (s), y: wind amplitude multiplier, z: ring radius (m), w: camera height (m)
  windAndRing: vec4<f32>,
};

struct VisibleShadowTree {
  posScale: vec4<f32>,
  // x: cos(yaw), y: sin(yaw), z: precomputed primary wind sway (m, 0 on cascades >= 2), w: reserved
  yawAndSway: vec4<f32>,
};

struct ShadowDrawBucket {
  // x: bucketIndex (cascade * 64 + variantSlot)
  ids: vec4<u32>,
  // x: heightM, y: radiusM, zw: reserved
  dims: vec4<f32>,
};

@group(1) @binding(0) var<uniform> drawParams: ShadowDrawParams;
@group(1) @binding(1) var<storage, read> counters: array<u32>;
@group(1) @binding(2) var<storage, read> visibleInstances: array<VisibleShadowTree>;

@group(2) @binding(0) var<uniform> bucket: ShadowDrawBucket;

struct VIn {
  @location(0) position: vec3<f32>,
  // x: 0 bark / 1 leaf, y: sway weight 0..1 (0 locked at trunk base)
  @location(1) attrs: vec2<f32>,
};

@vertex
fn vsShadow(in: VIn, @builtin(instance_index) instIdx: u32) -> @builtin(position) vec4<f32> {
  let base = counters[SHADOW_BASE_OFFSET + bucket.ids.x];
  let inst = visibleInstances[base + instIdx];
  let scale = inst.posScale.w;

  // Matches trees.wgsl orientation-preserving Y-up -> ring Z-up mapping and precomputed yaw.
  let hx = in.position.x * scale;
  let hy = -in.position.z * scale;
  let lh = in.position.y * scale;
  let cy = inst.yawAndSway.x;
  let sy = inst.yawAndSway.y;
  var ls = hx * cy - hy * sy;
  var lu = hx * sy + hy * cy;

  // Apply primary wind sway precomputed once per instance on cascades 0..1 (skip distant cascades).
  let primaryBase = inst.yawAndSway.z;
  if (primaryBase != 0.0) {
    let sway = clamp(in.attrs.y, 0.0, 1.0);
    if (sway > 0.0) {
      let primary = primaryBase * (sway * sqrt(sway));
      ls += primary * 0.84;
      lu += primary * 0.54;
    }
  }

  let ds = inst.posScale.x + ls;
  let du = inst.posScale.y + lu;
  let h = inst.posScale.z + lh;

  let camRelPos = cylinderCamRelPos(
    ds,
    du,
    h,
    drawParams.windAndRing.w,
    drawParams.windAndRing.z,
  );
  return shadowCasterClip(camRelPos);
}
