// shadowAt(worldPos, normal): how much of the star's direct light reaches a point, from
// 0 (in shadow) to 1 (lit). The one include every pass that lights a surface uses, so
// terrain, trees, ground cover and water all agree on where the shadows are.
//
// Include it with `shadowAtWgsl(group)` (shadow-at.ts), which puts the bindings below
// at the bind group index the pass has free, and bind `ShadowResources.bindGroup` there.
// `worldPos` is the position relative to the camera in the local frame of the frame
// uniforms (x +s, y +u, z up, metres): what the terrain shader calls `camRelPos`.
// `normal` is the unit surface normal in the same frame.
//
// It combines, by multiplying:
//  - the height-field terrain shadow (hills and ridges, out to the horizon),
//  - the cascaded shadow maps (trees, props, structures, near the camera),
//  - the cloud shadow map, when the cloud pass provides one.
//
// SHADOW_UNIFORMS_WGSL (layout.ts) must come before this text.

@group(1) @binding(0) var<uniform> shadowU: ShadowUniforms;
@group(1) @binding(1) var shadowCascadeMap: texture_depth_2d_array;
@group(1) @binding(2) var shadowCompare: sampler_comparison;
@group(1) @binding(3) var shadowHf: texture_2d_array<f32>;
@group(1) @binding(4) var shadowLinear: sampler;
@group(1) @binding(5) var shadowCloud: texture_2d<f32>;

// Fraction of a level's half side inside which it is trusted, and where it starts to
// hand over to the level above: (128 - 24) / 128 texels, and a little inside that.
const SHADOW_HF_USABLE: f32 = 0.8125;
const SHADOW_HF_BLEND_FROM: f32 = 0.65;

// Where a camera-relative point is on the ring, in metres along s and across u from the
// camera. The floor is the inside of a cylinder, so this undoes the terrain shader's
// cylinderCamRelPos: theta = atan2(x, (R - camH) - z).
fn shadowRingOffset(worldPos: vec3<f32>) -> vec2<f32> {
  let radius = max(1000.0, shadowU.hfInfo.z);
  let toAxis = radius - shadowU.hfInfo.w;
  return vec2<f32>(atan2(worldPos.x, toAxis - worldPos.z) * radius, worldPos.y);
}

// One level of the height-field shadow at a ring offset. x: visibility; y: how far the
// point is towards the level's edge, 0 at the centre and 1 at the edge.
fn shadowHfLevel(offset: vec2<f32>, level: i32) -> vec2<f32> {
  let lv = shadowU.hfLevel[level];
  let d = (offset - lv.xy) / lv.z;
  let edge = max(abs(d.x), abs(d.y));
  let texels = shadowU.hfInfo.y;
  // Texel k stands for the point (k - texels / 2) texels from the centre.
  let uv = (d * 0.5 * texels + 0.5 * texels + 0.5) / texels;
  let v = textureSampleLevel(shadowHf, shadowLinear, uv, level, 0.0).r;
  return vec2<f32>(v, edge);
}

// The height-field terrain shadow: the finest level that covers the point, blended
// into the next one towards its edge so there is no line where levels meet.
fn shadowHeightfieldAt(worldPos: vec3<f32>) -> f32 {
  let count = i32(shadowU.hfInfo.x);
  if (count <= 0) {
    return 1.0;
  }
  let offset = shadowRingOffset(worldPos);
  var result = 1.0;
  var weight = 1.0;
  for (var i = 0; i < count; i++) {
    if (shadowU.hfLevel[i].w < 0.5) {
      continue;
    }
    let s = shadowHfLevel(offset, i);
    if (s.y >= SHADOW_HF_USABLE) {
      continue;
    }
    // This level takes all the weight that is left, less what it hands on near its edge.
    let keep = 1.0 - smoothstep(SHADOW_HF_BLEND_FROM, SHADOW_HF_USABLE, s.y);
    result = result - weight * keep * (1.0 - s.x);
    weight = weight * (1.0 - keep);
    if (weight <= 0.001) {
      break;
    }
  }
  return clamp(result, 0.0, 1.0);
}

// One cascade, filtered over 3 x 3 texels. `clip` is the point in that cascade's clip space.
fn shadowCascadeSample(clip: vec3<f32>, cascade: i32) -> f32 {
  let uv = clip.xy * vec2<f32>(0.5, -0.5) + 0.5;
  let texel = shadowU.cascadeInfo.z;
  var lit = 0.0;
  for (var y = -1; y <= 1; y++) {
    for (var x = -1; x <= 1; x++) {
      let at = uv + vec2<f32>(f32(x), f32(y)) * texel;
      lit += textureSampleCompareLevel(shadowCascadeMap, shadowCompare, at, cascade, clip.z);
    }
  }
  return lit / 9.0;
}

// The cascaded shadow maps: the first cascade that contains the point. The last one
// fades out over the distance in cascadeInfo.w, so shadows do not end on a line.
fn shadowCascadesAt(worldPos: vec3<f32>, normal: vec3<f32>) -> f32 {
  let count = i32(shadowU.cascadeInfo.x);
  if (count <= 0) {
    return 1.0;
  }
  let dist = length(worldPos);
  for (var i = 0; i < count; i++) {
    let m = shadowU.cascadeViewProj[i];
    // Push the point off the surface by about a texel of this cascade, against acne.
    // The first row of an orthographic matrix is 1 / half-width, so a texel is 2 / (|row| * texels).
    let rowLen = length(vec3<f32>(m[0][0], m[1][0], m[2][0]));
    let texelM = 2.0 * shadowU.cascadeInfo.z / max(rowLen, 1e-9);
    let p = worldPos + normal * (texelM * 1.5);
    let clip = (m * vec4<f32>(p, 1.0)).xyz;
    let inside = all(abs(clip.xy) < vec2<f32>(0.96)) && clip.z > 0.0 && clip.z < 1.0;
    if (!inside || dist > shadowU.cascadeFar[i]) {
      continue;
    }
    let v = shadowCascadeSample(clip, i);
    if (i == count - 1) {
      let fade = smoothstep(shadowU.cascadeFar[i] - shadowU.cascadeInfo.w, shadowU.cascadeFar[i], dist);
      return mix(v, 1.0, fade);
    }
    return v;
  }
  return 1.0;
}

fn shadowAt(worldPos: vec3<f32>, normal: vec3<f32>) -> f32 {
  var v = shadowHeightfieldAt(worldPos);
  if (v > 0.0) {
    v = v * shadowCascadesAt(worldPos, normal);
  }
  return v;
}
