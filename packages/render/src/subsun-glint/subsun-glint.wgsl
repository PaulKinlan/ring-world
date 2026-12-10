// High-Altitude Aviator's Subsun Specular Ice-Plate Mirror Reflection (`?flags=subsun-glint`,
// order 377 = PASS_ORDER.clouds + 67).
// Prepended by `pass.ts` with f16/f32 aliases (`sgf16`, `sgvec3`).
//
// Design invariants:
// - Tight 16-gon projected cone-cap mesh (`draw(48)`, 17.5 deg radius) around mirrored subsun
//   `(sunDir.x, sunDir.y, -sunDir.z)` plus hardware read-only reversed-Z depth test (`SG_HW_DEPTH`,
//   `greater` at `z = (nearM / minDist) * vFwd` rejecting near foreground <= 180 m before FS) and
//   fast downward-hemisphere (`rd.z >= 0.02`) & angular early-out (`cosAng < 0.9583`) BEFORE reading `depthTex`.
// - Reversed-Z depth-safe foreground occlusion: close foreground (< 180 m) emits exact 0 radiance;
//   distant terrain/clouds below (> 180..480 m) and open downward sky reveal the ice-plate column.
// - Left-handed Arcward camera basis matching `frame/camera.ts`.
// - Zero power calls, zero atan2/asin, zero fragment derivatives, strict smoothstep(lo < hi),
//   WCAG-calm HDR cap (`<= 0.36`), and exact 0-byte `reducedMotion` freeze.

override SG_HW_DEPTH: bool = false;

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
  @location(0) rawDir: vec3<f32>,
  @location(1) @interpolate(flat) pearlGold: vec3<f32>,
  @location(2) @interpolate(flat) wingIvory: vec3<f32>,
  @location(3) @interpolate(flat) animPhases: vec2<f32>,
};

// cos(16.6 deg) ~ 0.9583: fast angular early-out before reading depthTex.
const SG_OUTER_COS_MIN: f32 = 0.9583;
const SG_CONE_SEGS: u32 = 16u;
const SG_TAU: f32 = 6.283185307179586;

// Metal-3-fast-math-safe ordered-comparison HDR cap preserving pearly-gold subsun hue.
fn clampSubsunGlintHdr(rgb: vec3<f32>, maxHdr: f32) -> vec3<f32> {
  let cap = select(0.36, maxHdr, maxHdr > 0.0 && maxHdr <= 2.0);
  let r = select(0.0, select(cap, rgb.r, rgb.r <= 1e20), rgb.r > 0.0);
  let g = select(0.0, select(cap, rgb.g, rgb.g <= 1e20), rgb.g > 0.0);
  let b = select(0.0, select(cap, rgb.b, rgb.b <= 1e20), rgb.b > 0.0);
  let clean = vec3<f32>(r, g, b);
  let peak = max(clean.r, max(clean.g, clean.b));
  if (peak > cap) {
    return clean * (cap / max(peak, 1e-6));
  }
  return clean;
}

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> VOut {
  var out: VOut;
  out.pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
  out.rawDir = vec3<f32>(0.0);
  out.pearlGold = vec3<f32>(1.0);
  out.wingIvory = vec3<f32>(1.0);
  out.animPhases = vec2<f32>(0.0);

  let dDims = textureDimensions(depthTex, 0);
  let hasDepthTex = dDims.x > 0u && dDims.y > 0u;
  let strength = sg.subSunDirAndStrength.w;
  if (!hasDepthTex || !(strength > 0.0005) || !(strength <= 4.0)) {
    return out;
  }

  let tri = vid / 3u;
  let corner = vid % 3u;
  let sDir = sg.subSunDirAndStrength.xyz;
  var skyDir = sDir;
  if (corner > 0u) {
    let phi = f32(tri + (corner - 1u)) * (SG_TAU / f32(SG_CONE_SEGS));
    // 17.5 deg cone cap (cos=0.953717, sin=0.300706) safely encloses SG_OUTER_COS_MIN=0.9583
    // (16.6 deg) across all 16-gon chord sag.
    skyDir =
      sDir * 0.953717 +
      (sg.azRightAndNear.xyz * cos(phi) + sg.colUpAndMinDist.xyz * sin(phi)) * 0.300706;
  }

  let vFwd = dot(skyDir, sg.camForward.xyz);
  let vRight = dot(skyDir, sg.camRight.xyz);
  let vUp = dot(skyDir, sg.camUp.xyz);
  let tanHalf = max(sg.camForward.w, 1e-4);
  let aspect = max(sg.camRight.w, 1e-4);

  // Reversed-Z HW Early-Z: depthCompare 'greater' (srcZ > dstZ) kills near foreground <= minDist
  // (dstZ >= nearM / minDist) while passing sky (dstZ = 0) and distant air (> minDist).
  let minDist = sg.colUpAndMinDist.w;
  let zNearCut = select(0.9999, min(sg.azRightAndNear.w / max(minDist, 1e-4), 0.9999), minDist > 1e-4);
  let zClip = select(0.0, zNearCut * vFwd, SG_HW_DEPTH);

  let starTint = clamp(sg.starTintAndCap.xyz, vec3<f32>(0.0), vec3<f32>(4.0));
  let animT = sg.camUp.w;
  let pA = -animT * 1.15;
  let pB = animT * 0.82;

  out.pos = vec4<f32>(vRight / (aspect * tanHalf), vUp / tanHalf, zClip, vFwd);
  out.rawDir = skyDir;
  out.pearlGold = mix(vec3<f32>(1.0, 0.94, 0.80), starTint, 0.42);
  out.wingIvory = mix(vec3<f32>(0.94, 0.93, 0.88), starTint, 0.28);
  out.animPhases = vec2<f32>(
    pA - floor(pA * (1.0 / SG_TAU) + 0.5) * SG_TAU,
    pB - floor(pB * (1.0 / SG_TAU) + 0.5) * SG_TAU,
  );
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let len2 = dot(in.rawDir, in.rawDir);
  if (!(len2 > 1e-8) || !(len2 <= 1e20)) {
    return vec4<f32>(0.0);
  }
  let rd = in.rawDir * inverseSqrt(len2);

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
  var depthVis = sgf16(1.0);
  if (sceneDepth > 1e-6) {
    let linearDist = sg.azRightAndNear.w / sceneDepth;
    let minDist = sg.colUpAndMinDist.w;
    if (linearDist <= minDist) {
      return vec4<f32>(0.0);
    }
    depthVis = sgf16(smoothstep(minDist, minDist + 300.0, linearDist));
  }

  // Smooth fade below horizon line (rd.z <= -0.04 full, tapering cleanly to 0 by +0.02).
  let belowHorizon = sgf16(1.0 - smoothstep(-0.04, 0.02, rd.z));
  let outerMask = sgf16(smoothstep(SG_OUTER_COS_MIN, 0.974, cosAng));
  if (belowHorizon <= sgf16(0.002) || outerMask <= sgf16(0.002)) {
    return vec4<f32>(0.0);
  }

  // Project onto horizontal subparhelic azimuth axis (dx) and vertical mirror column axis (dy).
  // azRight and colUp are strictly orthonormal to subSunDir -> dot(rd - subSunDir*cosAng, axis) == dot(rd, axis).
  let dxF = dot(rd, sg.azRightAndNear.xyz);
  let dyF = dot(rd, sg.colUpAndMinDist.xyz);

  // Gentle crystal-plate specular facet shimmer (exact 0 motion when animTimeS == 0 under reducedMotion).
  let shimmerA = sgf16(0.88 + 0.12 * sin(dyF * 52.0 + dxF * 31.0 + in.animPhases.x));
  let shimmerB = sgf16(0.91 + 0.09 * cos(dxF * 46.0 - dyF * 38.0 + in.animPhases.y));
  let crystalShimmer = shimmerA * shimmerB;

  let dx = sgf16(dxF);
  let dy = sgf16(dyF);

  // 1) Compact pearly-gold specular subsun core (vertically elongated ~2.5x by plate-crystal tilt wobble).
  let cxCore = dx * sgf16(28.0);
  let cyCore = dy * sgf16(11.5);
  let r2Core = cxCore * cxCore + cyCore * cyCore;
  let coreGlint = sgf16(1.0) / (sgf16(1.0) + sgf16(1.45) * r2Core + sgf16(0.95) * r2Core * r2Core);

  // 2) Elongated vertical subsun mirror column along solar azimuth.
  let cxCol = dx * sgf16(34.0);
  let cyCol = dy * sgf16(6.2);
  let cyCol2 = cyCol * cyCol;
  let colHoriz = sgf16(1.0) / (sgf16(1.0) + cxCol * cxCol);
  let colVert = sgf16(1.0) / (sgf16(1.0) + sgf16(0.95) * cyCol2 + sgf16(0.35) * cyCol2 * cyCol2);
  let mirrorColumn = colHoriz * colVert * sgf16(0.68);

  // 3) Subtle horizontal subparhelic side-glint wings along the basal-plate reflection arc.
  let cxWing = dx * sgf16(5.8);
  let cyWing = dy * sgf16(42.0);
  let cxWing2 = cxWing * cxWing;
  let wingVert = sgf16(1.0) / (sgf16(1.0) + cyWing * cyWing);
  let wingHoriz =
    sgf16(1.0) / (sgf16(1.0) + sgf16(0.85) * cxWing2 + sgf16(0.25) * cxWing2 * cxWing2);
  let sideWings = wingVert * wingHoriz * sgf16(0.34);

  let totalGlow = (coreGlint * sgf16(0.92) + mirrorColumn + sideWings) * crystalShimmer;

  // Pearly-gold specular palette blended softly with star color tint (hoisted into VS flat outputs).
  let wingShare = clamp(
    sideWings / max(coreGlint + mirrorColumn + sideWings + sgf16(0.02), sgf16(0.02)),
    sgf16(0.0),
    sgf16(1.0),
  );
  let tint = mix(sgvec3(in.pearlGold), sgvec3(in.wingIvory), wingShare * sgf16(0.65));

  let scale =
    totalGlow * sgf16(clamp(sg.subSunDirAndStrength.w, 0.0, 2.0) * 0.56) * depthVis * belowHorizon * outerMask;
  // Strict hue-preserving WCAG-calm HDR clamp <= 0.36.
  let rawRgb = vec3<f32>(tint * scale);
  return vec4<f32>(clampSubsunGlintHdr(rawRgb, sg.starTintAndCap.w), 0.0);
}
