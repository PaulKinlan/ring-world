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

alias sh_f = f32;
alias sh_v2 = vec2<f32>;
alias sh_v4 = vec4<f32>;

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

// Where a camera-relative point sits on the ring:
// x = ds along s (m), y = du across u (m), z = height above ring datum (m).
// The floor is the inside of a cylinder, so this undoes `cylinderCamRelPos` without
// catastrophic cancellation: h = camH + Z - X * tan(theta / 2).
fn shadowRingPos(worldPos: vec3<f32>) -> vec3<f32> {
  let radius = max(1000.0, shadowU.hfInfo.z);
  let toAxis = radius - shadowU.hfInfo.w;
  let dAxis = toAxis - worldPos.z;
  // Exact 5th-order small-angle fast path (< 1.5e-15 rad error for |u| < 0.01) skips atan2 + tan on 99.9%+ of lit pixels.
  if (dAxis > 1e-3 && abs(worldPos.x) < 0.01 * dAxis) {
    let u = worldPos.x / dAxis;
    let u2 = u * u;
    let theta = u * (1.0 - u2 * (1.0 / 3.0 - u2 * 0.2));
    let h = shadowU.hfInfo.w + worldPos.z - (worldPos.x * u) / (2.0 + u2 * (0.5 - u2 * 0.125));
    return vec3<f32>(theta * radius, worldPos.y, h);
  }
  let hasAngle = worldPos.x * worldPos.x + dAxis * dAxis > 1e-12;
  let theta = select(0.0, atan2(worldPos.x, select(1.0, dAxis, hasAngle)), hasAngle);
  let halfTheta = clamp(0.5 * theta, -1.5707, 1.5707);
  let h = shadowU.hfInfo.w + worldPos.z - worldPos.x * tan(halfTheta);
  return vec3<f32>(theta * radius, worldPos.y, h);
}

fn shadowRingOffset(worldPos: vec3<f32>) -> vec2<f32> {
  return shadowRingPos(worldPos).xy;
}

// Samples one height-field shadow level given its precomputed normalized offset `d` in (-1, 1).
fn shadowHfSampleLevel(ringPosZ: f32, d: vec2<f32>, level: i32) -> f32 {
  let texels = max(1.0, shadowU.hfInfo.y);
  // Texel k stands for the point (k - texels / 2) texels from the centre.
  let uv = d * 0.5 + (0.5 + 0.5 / texels);
  let s = textureSampleLevel(shadowHf, shadowLinear, uv, level, 0.0);
  // s.r holds ground visibility; s.g and s.b hold the umbra and penumbra height ceilings (m).
  let span = max(s.b - s.g, 0.05);
  let t = sh_f(clamp((ringPosZ - s.g) / span, 0.0, 1.0));
  let elev = t * t * (sh_f(3.0) - sh_f(2.0) * t);
  return f32(max(sh_f(s.r), elev));
}

// One level of the height-field shadow at a ring position. x: visibility accounting for the
// receiver's height above ground; y: how far the point is towards the level's edge (0..1).
fn shadowHfLevel(ringPos: vec3<f32>, level: i32) -> vec2<f32> {
  let safeLevel = clamp(level, 0, 7);
  let lv = shadowU.hfLevel[safeLevel];
  let d = (ringPos.xy - lv.xy) / max(lv.z, 1e-3);
  let edge = max(abs(d.x), abs(d.y));
  return vec2<f32>(shadowHfSampleLevel(ringPos.z, d, safeLevel), edge);
}

// One step of `shadowHeightfieldAt` for level `i` (pass a constant). Skips a level that
// is not resident or does not cover the point, checking coverage BEFORE sampling
// `shadowHf` so distant pixels skip wasted fetches. Returns true once the weight left
// for coarser levels is negligible.
fn shadowHfStep(i: i32, ringPos: vec3<f32>, acc: ptr<function, vec2<f32>>) -> bool {
  let lv = shadowU.hfLevel[i];
  if (lv.w < 0.5 || lv.z <= 1e-3) {
    return false;
  }
  let d = (ringPos.xy - lv.xy) / lv.z;
  let edge = max(abs(d.x), abs(d.y));
  if (edge >= SHADOW_HF_USABLE) {
    return false;
  }
  let vis = shadowHfSampleLevel(ringPos.z, d, i);
  // This level takes all the weight that is left, less what it hands on near its edge.
  let keep = 1.0 - smoothstep(SHADOW_HF_BLEND_FROM, SHADOW_HF_USABLE, edge);
  (*acc).x = (*acc).x - (*acc).y * keep * (1.0 - vis);
  (*acc).y = (*acc).y * (1.0 - keep);
  return (*acc).y <= 0.001;
}

// The height-field terrain shadow: the finest level that covers the point, blended
// into the next one towards its edge so there is no line where levels meet.
fn shadowHeightfieldAt(worldPos: vec3<f32>) -> f32 {
  let count = min(i32(shadowU.hfInfo.x), 8);
  if (count <= 0) {
    return 1.0;
  }
  let ringPos = shadowRingPos(worldPos);
  // acc.x is the visibility so far, acc.y the weight still unclaimed. The levels are
  // unrolled with constant indices: a loop over a dynamic `hfLevel[i]` cost about a fifth
  // more on Apple Metal 3 (docs/log/2026-12-09-perf-736-shadows-metal3.md), for the same result.
  var acc = vec2<f32>(1.0, 1.0);
  var done = false;
  if (count > 0) { done = shadowHfStep(0, ringPos, &acc); }
  if (!done && count > 1) { done = shadowHfStep(1, ringPos, &acc); }
  if (!done && count > 2) { done = shadowHfStep(2, ringPos, &acc); }
  if (!done && count > 3) { done = shadowHfStep(3, ringPos, &acc); }
  if (!done && count > 4) { done = shadowHfStep(4, ringPos, &acc); }
  if (!done && count > 5) { done = shadowHfStep(5, ringPos, &acc); }
  if (!done && count > 6) { done = shadowHfStep(6, ringPos, &acc); }
  if (!done && count > 7) { done = shadowHfStep(7, ringPos, &acc); }
  return clamp(acc.x, 0.0, 1.0);
}

// One cascade, filtered over 3 x 3 texels via 4x hardware textureGatherCompare with exact
// [1-f, 1, 1, f] separable weights over the 4x4 texel support. `clip` is in cascade clip space.
fn shadowCascadeSample(clip: vec3<f32>, cascade: i32) -> f32 {
  let uv = clip.xy * vec2<f32>(0.5, -0.5) + 0.5;
  let texels = shadowU.cascadeInfo.y;
  let texel = shadowU.cascadeInfo.z;
  let st = uv * texels - 0.5;
  let base = floor(st);
  let f = st - base;
  let uv0 = base * texel;
  let step2 = 2.0 * texel;
  let g00 = textureGatherCompare(shadowCascadeMap, shadowCompare, uv0, cascade, clip.z);
  let g10 = textureGatherCompare(shadowCascadeMap, shadowCompare, uv0 + vec2<f32>(step2, 0.0), cascade, clip.z);
  let g01 = textureGatherCompare(shadowCascadeMap, shadowCompare, uv0 + vec2<f32>(0.0, step2), cascade, clip.z);
  let g11 = textureGatherCompare(shadowCascadeMap, shadowCompare, uv0 + vec2<f32>(step2, step2), cascade, clip.z);
  let fx = sh_f(f.x);
  let fy = sh_f(f.y);
  let wx0 = sh_f(1.0) - fx;
  let wy0 = sh_f(1.0) - fy;
  let v0 = sh_v4(sh_f(g00.w), sh_f(g00.x), sh_f(g01.w), sh_f(g01.x));
  let v1 =
    sh_v4(sh_f(g00.z), sh_f(g00.y), sh_f(g01.z), sh_f(g01.y)) +
    sh_v4(sh_f(g10.w), sh_f(g10.x), sh_f(g11.w), sh_f(g11.x));
  let v3 = sh_v4(sh_f(g10.z), sh_f(g10.y), sh_f(g11.z), sh_f(g11.y));
  let rows = v0 * wx0 + v1 + v3 * fx;
  return f32(dot(rows, sh_v4(wy0, sh_f(1.0), sh_f(1.0), fy)) * sh_f(1.0 / 9.0));
}

// One cascade at a point: filtered depth compare, with the point pushed off its surface
// along the normal to absorb adjacent-texel PCF offsets without detaching shadows at low
// star elevations (the cascades leave four texels of margin round what the camera sees).
fn shadowCascadeOne(worldPos: vec3<f32>, normal: vec3<f32>, cascade: i32) -> f32 {
  let m = shadowU.cascadeViewProj[cascade];
  // The first row of an orthographic matrix is 1 / half-width, so a texel is 2 / (|row| * texels).
  let r0 = vec3<f32>(m[0][0], m[1][0], m[2][0]);
  let texelM = 2.0 * shadowU.cascadeInfo.z * inverseSqrt(max(dot(r0, r0), 1e-18));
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
  let count = min(i32(shadowU.cascadeInfo.x), 4);
  if (count <= 0) {
    return 1.0;
  }
  let maxEnd = shadowU.cascadeFar[count - 1];
  let dist2 = dot(worldPos, worldPos);
  if (maxEnd <= 0.0 || dist2 >= maxEnd * maxEnd) {
    return 1.0;
  }
  let dist = sqrt(dist2);
  // The first cascade whose far distance is beyond the point, picked without a loop
  // (cheaper on Apple Metal 3; same choice as scanning i = 0..count-1).
  var i = count;
  if (dist < shadowU.cascadeFar[count - 1]) {
    i = count - 1;
  }
  if (count > 3 && dist < shadowU.cascadeFar.z) {
    i = 2;
  }
  if (count > 2 && dist < shadowU.cascadeFar.y) {
    i = 1;
  }
  if (count > 1 && dist < shadowU.cascadeFar.x) {
    i = 0;
  }
  if (i >= count) {
    return 1.0;
  }
  let end = shadowU.cascadeFar[i];
  var v = 1.0;
  if (i == 0) {
    v = shadowCascadeOne(worldPos, normal, 0);
  } else if (i == 1) {
    v = shadowCascadeOne(worldPos, normal, 1);
  } else if (i == 2) {
    v = shadowCascadeOne(worldPos, normal, 2);
  } else {
    v = shadowCascadeOne(worldPos, normal, 3);
  }
  if (i == count - 1) {
    let fadeSpan = shadowU.cascadeInfo.w;
    let fade = select(0.0, smoothstep(end - max(fadeSpan, 1e-4), end, dist), fadeSpan > 1e-4);
    return f32(mix(sh_f(v), sh_f(1.0), sh_f(fade)));
  }
  let blendFrom = end * (1.0 - SHADOW_CASCADE_BLEND);
  if (dist > blendFrom) {
    var next = 1.0;
    if (i == 0) {
      next = shadowCascadeOne(worldPos, normal, 1);
    } else if (i == 1) {
      next = shadowCascadeOne(worldPos, normal, 2);
    } else {
      next = shadowCascadeOne(worldPos, normal, 3);
    }
    return f32(mix(sh_f(v), sh_f(next), sh_f(clamp((dist - blendFrom) / max(end - blendFrom, 1e-5), 0.0, 1.0))));
  }
  return v;
}

// The cloud shadow map: `frame.cloudShadow` takes a camera-relative point to its uv.
// With no cloud pass the matrix is the identity and the map is one white texel.
fn shadowCloudAt(worldPos: vec3<f32>) -> f32 {
  let uv = (frame.cloudShadow * vec4<f32>(worldPos, 1.0)).xy;
  return textureSampleLevel(shadowCloud, shadowLinear, uv, 0.0).r;
}

// Screen-space contact shadows for grass and small rocks (hero tier). When `contactInfo.x`
// is 0 (laptop tier or before the prepass depth pass runs it), skips projection and returns 1.
// `ContactShadowPass` (`contact.wgsl`) already applies the 30-45 m distance fade into `.r`,
// so return the sampled visibility directly instead of fading a second time.
fn shadowContactAt(worldPos: vec3<f32>) -> f32 {
  if (shadowU.contactInfo.x <= 0.5) {
    return 1.0;
  }
  let fadeEnd = shadowU.contactInfo.z;
  if (fadeEnd <= 0.0 || dot(worldPos, worldPos) >= fadeEnd * fadeEnd) {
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
  return textureSampleLevel(shadowContact, shadowLinear, uv, 0.0).r;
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
