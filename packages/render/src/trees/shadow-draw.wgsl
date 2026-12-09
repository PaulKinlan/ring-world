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
  yawAndPhase: vec4<f32>,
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
  @location(1) normal: vec3<f32>,
  // x: 0 bark / 1 leaf, y: sway weight 0..1 (0 locked at trunk base)
  @location(2) attrs: vec2<f32>,
};

@vertex
fn vsShadow(in: VIn, @builtin(instance_index) instIdx: u32) -> @builtin(position) vec4<f32> {
  let base = counters[SHADOW_BASE_OFFSET + bucket.ids.x];
  let inst = visibleInstances[base + instIdx];
  let scale = inst.posScale.w;
  let yaw = inst.yawAndPhase.x;
  let phase = inst.yawAndPhase.y;

  // Matches trees.wgsl orientation-preserving Y-up -> ring Z-up mapping and yaw.
  let hx = in.position.x * scale;
  let hy = -in.position.z * scale;
  let lh = in.position.y * scale;
  let cy = cos(yaw);
  let sy = sin(yaw);
  var ls = hx * cy - hy * sy;
  var lu = hx * sy + hy * cy;

  // Match trees.wgsl primary + secondary wind sway (skip sub-pixel leaf flutter).
  let sway = clamp(in.attrs.y, 0.0, 1.0);
  if (sway > 0.0 && drawParams.windAndRing.y > 0.0) {
    let t = drawParams.windAndRing.x;
    let amp = drawParams.windAndRing.y * max(0.4, scale * (bucket.dims.x * 0.06));
    let bend = sway * sqrt(sway);
    let primary = sin(t * 1.15 + phase) * (0.28 * amp * bend);
    let secondary = cos(t * 1.87 + phase * 1.7 + lh * 0.22) * (0.13 * amp * sway * sway);
    ls += primary * 0.84 - secondary * 0.54;
    lu += primary * 0.54 + secondary * 0.84;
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
