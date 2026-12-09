// High-Altitude Aviator's Subsun Specular Ice-Plate Mirror Reflection (`?flags=subsun-glint`,
// order 377 = PASS_ORDER.clouds + 67).
// Prepended by `pass.ts` with f16/f32 aliases (`sgf16`, `sgvec3`).
//
// Design invariants:
// - Tight projected screen-space quad (`draw(6)`) around mirrored subsun `(sunDir.x, sunDir.y, -sunDir.z)`
//   plus fast downward-hemisphere (`rd.z >= 0.02`) & angular early-out (`cosAng < 0.958`) BEFORE
//   reading `depthTex`.
// - Reversed-Z depth-safe foreground occlusion: close foreground (< 180 m) emits exact 0 radiance;
//   distant terrain/clouds below (> 180..480 m) and open downward sky reveal the ice-plate column.
// - Left-handed Arcward camera basis matching `frame/camera.ts`.
// - Zero power calls, zero atan2/asin, zero fragment derivatives, strict smoothstep(lo < hi),
//   WCAG-calm HDR cap (`<= 0.36`), and exact 0-byte `reducedMotion` freeze.

struct SubsunGlintUniforms {
  // xyz: camera forward unit vector, w: tan(fovY / 2)
  camForward: vec4<f32>,
  // xyz: camera right unit vector (left-handed: (-sin(yaw), cos(yaw), 0)), w: aspect
  camRight: vec4<f32>,
  // xyz: camera up unit vector, w: animTimeS (strictly 0 under reducedMotion)
  camUp: vec4<f32>,
  // xyz: mirrored subsun unit vector (sun.x, sun.y, -sun.z), w: strength [0, 1.4]
  subSunDirAndStrength: vec4<f32>,
  // xyz: horizontal azimuth tangent (subparhelic wings), w: nearM (0.05)
  azRightAndNear: vec4<f32>,
  // xyz: vertical mirror column axis, w: minForegroundDistM (180.0)
  colUpAndMinDist: vec4<f32>,
  // xyz: star color tint RGB, w: WCAG-calm HDR cap (<= 0.36)
  starTintAndCap: vec4<f32>,
  // xy: minNdc, zw: maxNdc (tight screen-space quad covering subsun column + wings)
  quadBounds: vec4<f32>,
};

@group(0) @binding(0) var<uniform> sg: SubsunGlintUniforms;
@group(0) @binding(1) var depthTex: texture_depth_2d;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) ndc: vec2<f32>,
};

// cos(16.6 deg) ~ 0.9583: fast angular early-out before reading depthTex.
const SG_OUTER_COS_MIN: f32 = 0.9583;

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> VOut {
  let b = sg.quadBounds;
  var x = b.x;
  var y = b.y;
  if (vid == 1u) {
    x = b.z;
    y = b.y;
  } else if (vid == 2u) {
    x = b.x;
    y = b.w;
  } else if (vid == 3u) {
    x = b.z;
    y = b.y;
  } else if (vid == 4u) {
    x = b.z;
    y = b.w;
  } else if (vid == 5u) {
    x = b.x;
    y = b.w;
  }
  var out: VOut;
  out.pos = vec4<f32>(x, y, 0.0, 1.0);
  out.ndc = vec2<f32>(x, y);
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let tanHalf = sg.camForward.w;
  let aspect = sg.camRight.w;
  let rawDir = sg.camForward.xyz
    + sg.camRight.xyz * (in.ndc.x * aspect * tanHalf)
    + sg.camUp.xyz * (in.ndc.y * tanHalf);
  let len2 = dot(rawDir, rawDir);
  if (len2 <= 1e-8) {
    return vec4<f32>(0.0);
  }
  let rd = rawDir * inverseSqrt(len2);

  // Fast downward-hemisphere & outer-column angular early-out BEFORE reading depthTex.
  if (rd.z >= 0.02) {
    return vec4<f32>(0.0);
  }
  let subSunDir = sg.subSunDirAndStrength.xyz;
  let cosAng = dot(rd, subSunDir);
  if (cosAng < SG_OUTER_COS_MIN) {
    return vec4<f32>(0.0);
  }

  // Reversed-Z depth-safe occlusion: close foreground (< 180 m) -> exact 0; distant air column -> smooth ramp.
  let dims = vec2<i32>(textureDimensions(depthTex, 0));
  if (dims.x <= 0 || dims.y <= 0) {
    return vec4<f32>(0.0);
  }
  let px = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0), dims - vec2<i32>(1));
  let sceneDepth = textureLoad(depthTex, px, 0);
  var depthVis: f32 = 1.0;
  if (sceneDepth > 1e-6) {
    let linearDist = sg.azRightAndNear.w / sceneDepth;
    let minDist = sg.colUpAndMinDist.w;
    if (linearDist <= minDist) {
      return vec4<f32>(0.0);
    }
    depthVis = smoothstep(minDist, minDist + 300.0, linearDist);
  }

  // Project onto horizontal subparhelic azimuth axis (dx) and vertical mirror column axis (dy).
  let delta = rd - subSunDir * cosAng;
  let dx = dot(delta, sg.azRightAndNear.xyz);
  let dy = dot(delta, sg.colUpAndMinDist.xyz);

  // Smooth fade below horizon line (rd.z <= -0.04 full, tapering cleanly to 0 by +0.02).
  let belowHorizon = 1.0 - smoothstep(-0.04, 0.02, rd.z);
  let outerMask = smoothstep(SG_OUTER_COS_MIN, 0.974, cosAng);
  if (belowHorizon <= 0.002 || outerMask <= 0.002) {
    return vec4<f32>(0.0);
  }

  let animT = sg.camUp.w;

  // Gentle crystal-plate specular facet shimmer (exact 0 motion when animTimeS == 0 under reducedMotion).
  let shimmerA = 0.88 + 0.12 * sin(dy * 52.0 + dx * 31.0 - animT * 1.15);
  let shimmerB = 0.91 + 0.09 * cos(dx * 46.0 - dy * 38.0 + animT * 0.82);
  let crystalShimmer = shimmerA * shimmerB;

  // 1) Compact pearly-gold specular subsun core (vertically elongated ~2.5x by plate-crystal tilt wobble).
  let cxCore = dx * 28.0;
  let cyCore = dy * 11.5;
  let r2Core = cxCore * cxCore + cyCore * cyCore;
  let coreGlint = 1.0 / (1.0 + 1.45 * r2Core + 0.95 * r2Core * r2Core);

  // 2) Elongated vertical subsun mirror column along solar azimuth.
  let cxCol = dx * 34.0;
  let cyCol = dy * 6.2;
  let colHoriz = 1.0 / (1.0 + cxCol * cxCol);
  let colVert = 1.0 / (1.0 + 0.95 * cyCol * cyCol + 0.35 * cyCol * cyCol * cyCol * cyCol);
  let mirrorColumn = colHoriz * colVert * 0.68;

  // 3) Subtle horizontal subparhelic side-glint wings along the basal-plate reflection arc.
  let cxWing = dx * 5.8;
  let cyWing = dy * 42.0;
  let wingVert = 1.0 / (1.0 + cyWing * cyWing);
  let wingHoriz = 1.0 / (1.0 + 0.85 * cxWing * cxWing + 0.25 * cxWing * cxWing * cxWing * cxWing);
  let sideWings = wingVert * wingHoriz * 0.34;

  let totalGlow = (coreGlint * 0.92 + mirrorColumn + sideWings) * crystalShimmer;

  // Pearly-gold specular palette blended softly with star color tint.
  let starTint = sg.starTintAndCap.xyz;
  let pearlGold = mix(vec3<f32>(1.0, 0.94, 0.80), starTint, 0.42);
  let wingIvory = mix(vec3<f32>(0.94, 0.93, 0.88), starTint, 0.28);
  let wingShare = clamp(sideWings / max(coreGlint + mirrorColumn + sideWings + 0.02, 0.02), 0.0, 1.0);
  let tint = mix(pearlGold, wingIvory, wingShare * 0.65);

  let strength = sg.subSunDirAndStrength.w;
  let rawRgb = tint * totalGlow * strength * depthVis * belowHorizon * outerMask * 0.56;

  // Strict WCAG-calm HDR clamp <= 0.36.
  let hdrCap = sg.starTintAndCap.w;
  let clamped = sgvec3(min(rawRgb, vec3<f32>(hdrCap)));
  return vec4<f32>(vec3<f32>(clamped), 0.0);
}
