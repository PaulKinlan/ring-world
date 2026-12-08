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
// Including shaders must declare the frame uniforms as `frame` (`FRAME_UNIFORMS_WGSL` at
// group 0, binding 0), as every pass does: `shadowCloudAt` reads `frame.cloudShadow` and
// `shadowContactAt` projects `worldPos` with `frame.viewProj`.

struct ShadowUniforms {
  cascadeViewProj: array<mat4x4<f32>, 4>, // camera-relative position to cascade clip space: xy in -1..1, z in 0..1 (0 nearest the star)
  cascadeFar: vec4<f32>,                  // distance from the camera (m) at which each cascade ends
  cascadeInfo: vec4<f32>,                 // cascade count, texels per side, 1 / texels, distance (m) over which the last cascade fades out
  hfLevel: array<vec4<f32>, 8>,           // per level: xy: centre minus camera along s and u (m), z: half the side (m), w: 1 when the level holds data
  hfInfo: vec4<f32>,                      // level count, texels per side, ring radius (m), camera height above the datum (m)
  contactInfo: vec4<f32>,                 // x: 1 when screen-space contact shadows are active, y: fadeStartM, z: fadeEndM, w: unused
};

@group(1) @binding(0) var<uniform> shadowU: ShadowUniforms;
@group(1) @binding(1) var shadowCascadeMap: texture_depth_2d_array;
@group(1) @binding(2) var shadowCompare: sampler_comparison;
@group(1) @binding(3) var shadowHf: texture_2d_array<f32>;
@group(1) @binding(4) var shadowLinear: sampler;
@group(1) @binding(5) var shadowCloud: texture_2d<f32>;
@group(1) @binding(6) var shadowContact: texture_2d<f32>;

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

// One cascade at a point: filtered depth compare, with the point pushed off its surface
// along the normal to absorb adjacent-texel PCF offsets without detaching shadows at low
// star elevations (the cascades leave four texels of margin round what the camera sees).
fn shadowCascadeOne(worldPos: vec3<f32>, normal: vec3<f32>, cascade: i32) -> f32 {
  let m = shadowU.cascadeViewProj[cascade];
  // The first row of an orthographic matrix is 1 / half-width, so a texel is 2 / (|row| * texels).
  let rowLen = length(vec3<f32>(m[0][0], m[1][0], m[2][0]));
  let texelM = 2.0 * shadowU.cascadeInfo.z / max(rowLen, 1e-9);
  let clip = (m * vec4<f32>(worldPos + normal * (texelM * 0.65), 1.0)).xyz;
  // A point off the map (it can only be outside the view) or nearer the star than the map starts is lit.
  if (any(abs(clip.xy) >= vec2<f32>(1.0)) || clip.z <= 0.0 || clip.z >= 1.0) {
    return 1.0;
  }
  return shadowCascadeSample(clip, cascade);
}

// Fraction of each cascade, at its far end, over which it blends into the next (cascades.ts).
const SHADOW_CASCADE_BLEND: f32 = 0.1;

// The cascaded shadow maps. A cascade covers everything the camera sees out to its far
// distance, so the cascade for a point is the first whose far distance is beyond it.
// Each blends into the next over its last tenth, and the last one fades out to lit over
// the distance in cascadeInfo.w, so there is no line where one ends.
fn shadowCascadesAt(worldPos: vec3<f32>, normal: vec3<f32>) -> f32 {
  let count = i32(shadowU.cascadeInfo.x);
  if (count <= 0) {
    return 1.0;
  }
  let dist = length(worldPos);
  for (var i = 0; i < count; i++) {
    let end = shadowU.cascadeFar[i];
    if (dist >= end) {
      continue;
    }
    let v = shadowCascadeOne(worldPos, normal, i);
    if (i == count - 1) {
      return mix(v, 1.0, smoothstep(end - shadowU.cascadeInfo.w, end, dist));
    }
    let blendFrom = end * (1.0 - SHADOW_CASCADE_BLEND);
    if (dist > blendFrom) {
      let next = shadowCascadeOne(worldPos, normal, i + 1);
      return mix(v, next, (dist - blendFrom) / (end - blendFrom));
    }
    return v;
  }
  return 1.0;
}

// The cloud shadow map: `frame.cloudShadow` takes a camera-relative point to its uv.
// With no cloud pass the matrix is the identity and the map is one white texel.
fn shadowCloudAt(worldPos: vec3<f32>) -> f32 {
  let uv = (frame.cloudShadow * vec4<f32>(worldPos, 1.0)).xy;
  return textureSampleLevel(shadowCloud, shadowLinear, uv, 0.0).r;
}

// Screen-space contact shadows for grass and small rocks (hero tier). When `contactInfo.x`
// is 0 (laptop tier or before the prepass depth pass runs it), skips projection and returns 1.
fn shadowContactAt(worldPos: vec3<f32>) -> f32 {
  if (shadowU.contactInfo.x <= 0.5) {
    return 1.0;
  }
  let dist = length(worldPos);
  let fadeEnd = shadowU.contactInfo.z;
  if (dist >= fadeEnd) {
    return 1.0;
  }
  let clip = frame.viewProj * vec4<f32>(worldPos, 1.0);
  if (clip.w <= 1e-5) {
    return 1.0;
  }
  let uv = clip.xy / clip.w * vec2<f32>(0.5, -0.5) + 0.5;
  if (any(uv < vec2<f32>(0.0)) || any(uv > vec2<f32>(1.0))) {
    return 1.0;
  }
  let c = textureSampleLevel(shadowContact, shadowLinear, uv, 0.0).r;
  let fade = smoothstep(shadowU.contactInfo.y, fadeEnd, dist);
  return mix(c, 1.0, fade);
}

fn shadowAt(worldPos: vec3<f32>, normal: vec3<f32>) -> f32 {
  var v = shadowHeightfieldAt(worldPos);
  if (v > 0.0) {
    v = v * shadowCascadesAt(worldPos, normal);
  }
  if (v > 0.0) {
    v = v * shadowCloudAt(worldPos);
  }
  if (v > 0.0) {
    v = v * shadowContactAt(worldPos);
  }
  return v;
}
