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
  cascadeBias: vec4<f32>,                 // precomputed normal-offset bias (0.65 * texelM, m) per cascade (#4722)
  hfLevel: array<vec4<f32>, 8>,           // per level: xy: centre minus camera along s and u (m), z: half the side (m), w: 1 when the level holds data
  hfInfo: vec4<f32>,                      // level count, texels per side, ring radius (m), camera height above the datum (m)
  contactInfo: vec4<f32>,                 // x: 1 when screen-space contact shadows are active, y: fadeStartM, z: fadeEndM, w: 1 when cloud shadow map is detached (white stand-in)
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
  // For |u| < 0.01, 1 / (2 + u^2/2 - u^4/8) = 0.5 - 0.125 * u^2 + O(0.0625 * u^4 <= 6.25e-10), 0-ULP exact in f32 without a second division (#4722).
  if (dAxis > 1e-3 && abs(worldPos.x) < 0.01 * dAxis) {
    let u = worldPos.x / dAxis;
    let u2 = u * u;
    let theta = u * (1.0 - u2 * (1.0 / 3.0 - u2 * 0.2));
    let h = shadowU.hfInfo.w + worldPos.z - worldPos.x * u * (0.5 - u2 * 0.125);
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
  // Fast paths skip the per-pixel elevation division + smoothstep on sunlit pixels (s.r >= 1),
  // ground-shadowed pixels (ringPosZ <= s.g), and receivers above the penumbra ceiling (#4722).
  if (s.r >= 1.0) {
    return 1.0;
  }
  if (ringPosZ <= s.g) {
    return max(s.r, 0.0);
  }
  let span = max(s.b - s.g, 0.05);
  if (ringPosZ >= s.g + span) {
    return 1.0;
  }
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

// Returns true when resident level `i` covers `ringPosXY` inside `SHADOW_HF_USABLE`
// without floating-point divisions or texture fetches (#4722).
fn shadowHfCovers(i: i32, ringPosXY: vec2<f32>) -> bool {
  let lv = shadowU.hfLevel[i];
  if (lv.w < 0.5 || lv.z <= 1e-3) {
    return false;
  }
  let diff = abs(ringPosXY - lv.xy);
  return max(diff.x, diff.y) < lv.z * SHADOW_HF_USABLE;
}

// The height-field terrain shadow: picks the finest covering level `k0` (and next-coarser
// covering level `k1`, if any) in a loop-free reverse scan with zero divisions and zero
// divergent texture fetches, then samples at most 2 levels coherently across the SIMD group (#4722).
fn shadowHeightfieldAt(worldPos: vec3<f32>) -> f32 {
  let count = min(i32(shadowU.hfInfo.x), 8);
  if (count <= 0) {
    return 1.0;
  }
  let ringPos = shadowRingPos(worldPos);
  let xy = ringPos.xy;
  var k0: i32 = -1;
  var k1: i32 = -1;
  if (count > 7 && shadowHfCovers(7, xy)) { k1 = k0; k0 = 7; }
  if (count > 6 && shadowHfCovers(6, xy)) { k1 = k0; k0 = 6; }
  if (count > 5 && shadowHfCovers(5, xy)) { k1 = k0; k0 = 5; }
  if (count > 4 && shadowHfCovers(4, xy)) { k1 = k0; k0 = 4; }
  if (count > 3 && shadowHfCovers(3, xy)) { k1 = k0; k0 = 3; }
  if (count > 2 && shadowHfCovers(2, xy)) { k1 = k0; k0 = 2; }
  if (count > 1 && shadowHfCovers(1, xy)) { k1 = k0; k0 = 1; }
  if (count > 0 && shadowHfCovers(0, xy)) { k1 = k0; k0 = 0; }
  if (k0 < 0) {
    return 1.0;
  }
  let lv0 = shadowU.hfLevel[k0];
  let d0 = (xy - lv0.xy) * (1.0 / lv0.z);
  let edge0 = max(abs(d0.x), abs(d0.y));
  let vis0 = shadowHfSampleLevel(ringPos.z, d0, k0);
  if (edge0 <= SHADOW_HF_BLEND_FROM) {
    return clamp(vis0, 0.0, 1.0);
  }
  let keep0 = 1.0 - smoothstep(SHADOW_HF_BLEND_FROM, SHADOW_HF_USABLE, edge0);
  var acc = 1.0 - keep0 * (1.0 - vis0);
  let rem = 1.0 - keep0;
  if (k1 >= 0 && rem > 0.001) {
    let lv1 = shadowU.hfLevel[k1];
    let d1 = (xy - lv1.xy) * (1.0 / lv1.z);
    let edge1 = max(abs(d1.x), abs(d1.y));
    let vis1 = shadowHfSampleLevel(ringPos.z, d1, k1);
    let keep1 = 1.0 - smoothstep(SHADOW_HF_BLEND_FROM, SHADOW_HF_USABLE, edge1);
    acc = acc - rem * keep1 * (1.0 - vis1);
  }
  return clamp(acc, 0.0, 1.0);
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

// Hardware 2x2 bilinear depth compare for mid/far cascades (`cascade >= 1`, > ~35 m),
// cutting 4x textureGatherCompare + 25 ALU ops down to 1 hardware comparison instruction (#4722).
fn shadowCascadeSampleFast(clip: vec3<f32>, cascade: i32) -> f32 {
  let uv = clip.xy * vec2<f32>(0.5, -0.5) + 0.5;
  return textureSampleCompareLevel(shadowCascadeMap, shadowCompare, uv, cascade, clip.z);
}

// Fast 1-tap hardware bilinear cascade lookup (used for cascades 1..3 and blend targets).
// Uses precomputed `shadowU.cascadeBias[c]` (0.65 * texelM) and 3x4 affine projection to eliminate
// per-pixel `inverseSqrt` and row-3 matrix multiply on Metal 3 (#4722).
fn shadowCascadeOneFast(worldPos: vec3<f32>, normal: vec3<f32>, cascade: i32) -> f32 {
  let c = clamp(cascade, 0, 3);
  let m = shadowU.cascadeViewProj[c];
  let p = worldPos + normal * shadowU.cascadeBias[c];
  let clip = m[0].xyz * p.x + m[1].xyz * p.y + m[2].xyz * p.z + m[3].xyz;
  if (any(abs(clip.xy) >= vec2<f32>(1.0)) || clip.z <= 0.0 || clip.z >= 1.0) {
    return 1.0;
  }
  return shadowCascadeSampleFast(clip, c);
}

// One cascade at a point: full 3x3 gather PCF on near cascade 0 (< ~35 m) and 1-tap
// hardware bilinear compare on cascades 1..3. Single unified call site eliminates 7x
// inlined 4-gather PCF register bloat in heavy callers like TerrainPass.fs (#4722).
fn shadowCascadeOne(worldPos: vec3<f32>, normal: vec3<f32>, cascade: i32) -> f32 {
  let c = clamp(cascade, 0, 3);
  let m = shadowU.cascadeViewProj[c];
  let p = worldPos + normal * shadowU.cascadeBias[c];
  let clip = m[0].xyz * p.x + m[1].xyz * p.y + m[2].xyz * p.z + m[3].xyz;
  // A point off the map (it can only be outside the view) or nearer the star than the map starts is lit.
  if (any(abs(clip.xy) >= vec2<f32>(1.0)) || clip.z <= 0.0 || clip.z >= 1.0) {
    return 1.0;
  }
  if (c == 0) {
    return shadowCascadeSample(clip, 0);
  }
  return shadowCascadeSampleFast(clip, c);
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
  // Pick the first cascade whose far distance exceeds `dist` using squared distances so
  // ~92%+ of lit pixels skip `sqrt(dist2)` altogether (#4722).
  var i = count - 1;
  if (count > 3) {
    let f2 = shadowU.cascadeFar.z;
    if (f2 > 0.0 && dist2 < f2 * f2) {
      i = 2;
    }
  }
  if (count > 2) {
    let f1 = shadowU.cascadeFar.y;
    if (f1 > 0.0 && dist2 < f1 * f1) {
      i = 1;
    }
  }
  if (count > 1) {
    let f0 = shadowU.cascadeFar.x;
    if (f0 > 0.0 && dist2 < f0 * f0) {
      i = 0;
    }
  }
  let end = shadowU.cascadeFar[i];
  let v = shadowCascadeOne(worldPos, normal, i);
  if (i == count - 1) {
    if (v >= 1.0) {
      return 1.0;
    }
    let fadeSpan = shadowU.cascadeInfo.w;
    if (fadeSpan <= 1e-4) {
      return v;
    }
    let fadeStart = end - fadeSpan;
    if (fadeStart > 0.0 && dist2 <= fadeStart * fadeStart) {
      return v;
    }
    let dist = sqrt(dist2);
    let fade = smoothstep(end - max(fadeSpan, 1e-4), end, dist);
    return f32(mix(sh_f(v), sh_f(1.0), sh_f(fade)));
  }
  let blendFrom = end * (1.0 - SHADOW_CASCADE_BLEND);
  if (dist2 > blendFrom * blendFrom) {
    // Next cascade is always `i + 1 >= 1`, so `shadowCascadeOneFast` matches seamlessly with
    // zero extra 4-gather PCF call sites in the compiled shader (#4722).
    let next = shadowCascadeOneFast(worldPos, normal, i + 1);
    let dist = sqrt(dist2);
    return f32(mix(sh_f(v), sh_f(next), sh_f(clamp((dist - blendFrom) / max(end - blendFrom, 1e-5), 0.0, 1.0))));
  }
  return v;
}

// Fast cascade lookup for far-terrain tiles (`minDist >= 370 m`, `TerrainPass.fsSurfacesFar`):
// compiles zero 4-gather PCF instructions so far terrain keeps minimal VGPR pressure (#4722).
fn shadowCascadesFarAt(worldPos: vec3<f32>, normal: vec3<f32>) -> f32 {
  let count = min(i32(shadowU.cascadeInfo.x), 4);
  if (count <= 0) {
    return 1.0;
  }
  let maxEnd = shadowU.cascadeFar[count - 1];
  let dist2 = dot(worldPos, worldPos);
  if (maxEnd <= 0.0 || dist2 >= maxEnd * maxEnd) {
    return 1.0;
  }
  var i = count - 1;
  if (count > 3) {
    let f2 = shadowU.cascadeFar.z;
    if (f2 > 0.0 && dist2 < f2 * f2) {
      i = 2;
    }
  }
  if (count > 2) {
    let f1 = shadowU.cascadeFar.y;
    if (f1 > 0.0 && dist2 < f1 * f1) {
      i = 1;
    }
  }
  if (count > 1) {
    let f0 = shadowU.cascadeFar.x;
    if (f0 > 0.0 && dist2 < f0 * f0) {
      i = 0;
    }
  }
  let end = shadowU.cascadeFar[i];
  let v = shadowCascadeOneFast(worldPos, normal, i);
  if (i == count - 1) {
    if (v >= 1.0) {
      return 1.0;
    }
    let fadeSpan = shadowU.cascadeInfo.w;
    if (fadeSpan <= 1e-4) {
      return v;
    }
    let fadeStart = end - fadeSpan;
    if (fadeStart > 0.0 && dist2 <= fadeStart * fadeStart) {
      return v;
    }
    let dist = sqrt(dist2);
    let fade = smoothstep(end - max(fadeSpan, 1e-4), end, dist);
    return f32(mix(sh_f(v), sh_f(1.0), sh_f(fade)));
  }
  let blendFrom = end * (1.0 - SHADOW_CASCADE_BLEND);
  if (dist2 > blendFrom * blendFrom) {
    let next = shadowCascadeOneFast(worldPos, normal, i + 1);
    let dist = sqrt(dist2);
    return f32(mix(sh_f(v), sh_f(next), sh_f(clamp((dist - blendFrom) / max(end - blendFrom, 1e-5), 0.0, 1.0))));
  }
  return v;
}

// The cloud shadow map: `frame.cloudShadow` takes a camera-relative point to its uv.
// When `contactInfo.w > 0.5` (cloud shadow detached / 1x1 white stand-in), skips both
// the matrix multiply and texture fetch across all lit passes (#4722).
fn shadowCloudAt(worldPos: vec3<f32>) -> f32 {
  if (shadowU.contactInfo.w > 0.5) {
    return 1.0;
  }
  let uv =
    frame.cloudShadow[0].xy * worldPos.x +
    frame.cloudShadow[1].xy * worldPos.y +
    frame.cloudShadow[2].xy * worldPos.z +
    frame.cloudShadow[3].xy;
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
  let cw =
    frame.viewProj[0].w * worldPos.x +
    frame.viewProj[1].w * worldPos.y +
    frame.viewProj[2].w * worldPos.z +
    frame.viewProj[3].w;
  if (cw <= 1e-5) {
    return 1.0;
  }
  let cxy =
    frame.viewProj[0].xy * worldPos.x +
    frame.viewProj[1].xy * worldPos.y +
    frame.viewProj[2].xy * worldPos.z +
    frame.viewProj[3].xy;
  let uv = cxy * (vec2<f32>(0.5, -0.5) / cw) + 0.5;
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

// Fast far-terrain shadow helper for tiles >= 370 m (`TerrainPass.fsSurfacesFar`):
// skips < 45 m contact shadows and 4-gather near-cascade PCF (#4722).
fn shadowAtFar(worldPos: vec3<f32>, normal: vec3<f32>) -> f32 {
  var v = shadowHeightfieldAt(worldPos);
  if (v > 0.0) {
    v = v * shadowCascadesFarAt(worldPos, normal);
  }
  if (v > 0.0) {
    v = v * shadowCloudAt(worldPos);
  }
  return v;
}
