// 22-degree solar ice halo, twin prismatic parhelia (sun dogs) & upper tangent arc shader
// (`?flags=halo-sundogs`, order 360 = PASS_ORDER.clouds + 50).
// Composed with f16/f32 aliases in pass.ts. Tight 48-segment angular annulus mesh (`draw(288, 1)`)
// projected in vertex shader so >90% of screen pixels outside the 20.5..32 deg halo band are
// never rasterized, additive HDR blending (`one + one`), strictly open-sky reversed-Z depth gate
// (`sceneDepth <= 1e-6`), zero power calls, zero fragment derivatives, strict smoothstep(lo < hi),
// WCAG-calm HDR cap (<= 0.35), and exact 0-byte reducedMotion freeze.

struct HaloSundogsUniforms {
  // xyz: unit camFwd, w: invTanHalfFov
  camFwd: vec4<f32>,
  // xyz: unit camRight, w: invTanHalfFovAspect
  camRight: vec4<f32>,
  // xyz: unit camUp, w: aspect
  camUp: vec4<f32>,
  // xyz: unit sunDir, w: sunElevRad
  sunDir: vec4<f32>,
  // x: strength (0..1), y: animTimeS (0 under reducedMotion), z: maxHdr (0.35), w: parheliaAzRad (~0.384..0.50)
  params: vec4<f32>,
  // rgb: star tint, w: parheliaGain (0..1)
  starAndParhelia: vec4<f32>,
  // xy: horizontal unit sunRight (perpendicular to sun azimuth), z: upperArcGain, w: reserved
  parhelicInfo: vec4<f32>,
};

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) rayDir: vec3<f32>,
};

@group(0) @binding(0) var<uniform> hs: HaloSundogsUniforms;
@group(0) @binding(1) var depthTex: texture_depth_2d;

const HS_HALO_RAD: f32 = 0.3839724354; // 22.0 deg
const HS_SEGMENTS: u32 = 48u;
const HS_TWO_PI: f32 = 6.28318530718;

// Algebraic narrow bell curve around center with half-width sigma (zero power calls).
fn iceBand(x: f32, center: f32, invWidth: f32) -> f32 {
  let d = (x - center) * invWidth;
  let d2 = d * d;
  return 1.0 / (1.0 + d2 + 0.5 * d2 * d2);
}

// Metal-3 fast-math safe ordered-comparison f32 hue-preserving HDR clamp (zero self-equality).
fn clampHaloSundogsHdr(rgb: vec3<f32>, maxHdr: f32) -> vec3<f32> {
  let safeCap = select(0.35, maxHdr, maxHdr > 0.0 && maxHdr <= 1e20);
  let ok = (rgb >= vec3<f32>(0.0)) & (rgb <= vec3<f32>(1e20));
  let nonNeg = select(vec3<f32>(0.0), rgb, rgb > vec3<f32>(0.0));
  let bounded = select(vec3<f32>(safeCap), nonNeg, nonNeg <= vec3<f32>(1e20));
  let clean = select(bounded, rgb, ok);
  let peak = max(clean.x, max(clean.y, clean.z));
  let scale = min(1.0, safeCap / max(peak, 1e-5));
  return clean * scale;
}

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> VOut {
  var out: VOut;
  let strength = hs.params.x;
  if (!(strength > 0.005) || !(strength <= 1e20)) {
    out.pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
    out.rayDir = vec3<f32>(0.0, 0.0, 1.0);
    return out;
  }

  let seg = vid / 6u;
  let corner = vid % 6u;
  var ds: u32 = 0u;
  var isOuter: u32 = 0u;
  if (corner == 1u) {
    ds = 1u;
  } else if (corner == 2u || corner == 4u) {
    ds = 1u;
    isOuter = 1u;
  } else if (corner == 5u) {
    isOuter = 1u;
  }

  let phi = (f32(seg + ds) / f32(HS_SEGMENTS)) * HS_TWO_PI;
  let cosPhi = cos(phi);
  let sinPhi = sin(phi);
  // Tight 3.0-deg halo ring everywhere except horizontal parhelia tails (+/-phi ~ 0, pi) and 12-o'clock arc.
  let side2 = cosPhi * cosPhi;
  let side4 = side2 * side2;
  let topBump = max(0.0, sinPhi) * 0.016;
  let parheliaOuter = max(0.425, hs.params.w + 0.125);
  let baseOuter = 0.420 + topBump;
  let outerTheta = baseOuter + max(0.0, parheliaOuter - baseOuter) * side4;
  let theta = select(0.365, outerTheta, isOuter == 1u);

  let sunRight = vec3<f32>(hs.parhelicInfo.x, hs.parhelicInfo.y, 0.0);
  // sunDir and sunRight are orthogonal unit vectors, so cross(sunDir, sunRight) is unit-length (+Z zenith).
  let sunUp = cross(hs.sunDir.xyz, sunRight);
  let radial = sunRight * cosPhi + sunUp * sinPhi;
  let ringDir = hs.sunDir.xyz * cos(theta) + radial * sin(theta);

  let vFwd = dot(ringDir, hs.camFwd.xyz);
  let vRight = dot(ringDir, hs.camRight.xyz);
  let vUp = dot(ringDir, hs.camUp.xyz);

  out.pos = vec4<f32>(vRight * hs.camRight.w, vUp * hs.camFwd.w, 0.0, vFwd);
  out.rayDir = ringDir;
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let rayLenSq = dot(in.rayDir, in.rayDir);
  if (!(rayLenSq > 1e-10) || !(rayLenSq <= 1e20)) {
    return vec4<f32>(0.0);
  }
  let rayDir = in.rayDir * inverseSqrt(rayLenSq);

  // Fast angular cone early-out BEFORE touching depthTex (additive one/one + zero alpha preserves Early-Z).
  let cosTheta = clamp(dot(rayDir, hs.sunDir.xyz), -1.0, 1.0);
  if (cosTheta < 0.78 || cosTheta > 0.965) {
    return vec4<f32>(0.0);
  }

  // Strictly open-sky reversed-Z depth gate: terrain, rim walls, trees & trusses silhouette with 0 bleed.
  let dims = vec2<i32>(textureDimensions(depthTex, 0));
  if (dims.x <= 0 || dims.y <= 0) {
    return vec4<f32>(0.0);
  }
  let px = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0), dims - vec2<i32>(1));
  let sceneDepth = textureLoad(depthTex, px, 0);
  if (sceneDepth > 1e-6) {
    return vec4<f32>(0.0);
  }

  let theta = acos(cosTheta);

  // Local frame around the sun: sunRight (horizontal) and unit sunUp = cross(sunDir, sunRight) (+Z zenith).
  let sunRight = vec3<f32>(hs.parhelicInfo.x, hs.parhelicInfo.y, 0.0);
  let sunUp = cross(hs.sunDir.xyz, sunRight);
  let localX = dot(rayDir, sunRight);
  let localY = dot(rayDir, sunUp);

  // Subtle slow high-cirrus ice-crystal shimmer (strictly constant when animTimeS == 0; zero atan2).
  let t = hs.params.y;
  let cirrusShimmer = hsf16(select(
    0.92 + 0.08 * sin(localX * 14.0 + localY * 11.0 + t * 0.22) * cos(theta * 18.0 - t * 0.14),
    1.0,
    t == 0.0,
  ));

  // 1. Prismatic 22-degree circular ice halo: delicate red inner edge -> gold -> pale-blue outer glow.
  let innerCut = smoothstep(0.366, 0.380, theta);
  let haloRed = hsf16(iceBand(theta, HS_HALO_RAD - 0.005, 85.0) * innerCut);
  let haloGold = hsf16(iceBand(theta, HS_HALO_RAD + 0.004, 72.0) * innerCut);
  let haloBlue = hsf16(iceBand(theta, HS_HALO_RAD + 0.017, 46.0) * innerCut);
  let haloRgb = hsvec3(
    haloRed * hsf16(0.95) + haloGold * hsf16(0.55) + haloBlue * hsf16(0.28),
    haloRed * hsf16(0.36) + haloGold * hsf16(0.85) + haloBlue * hsf16(0.56),
    haloRed * hsf16(0.12) + haloGold * hsf16(0.30) + haloBlue * hsf16(0.98),
  ) * hsf16(0.24);

  // 2. Twin prismatic parhelia (sun dogs) on the parhelic circle at angular distance parheliaTarget.
  let parheliaTarget = hs.params.w;
  // First-order exact elevation difference near parhelic circle (zero asin()).
  let invCosElev = 1.0 / max(0.25, sqrt(max(0.0, 1.0 - hs.sunDir.z * hs.sunDir.z)));
  let elevDiff = (rayDir.z - hs.sunDir.z) * invCosElev;
  let absLocalX = abs(localX);
  let parhelicVert = hsf16(iceBand(elevDiff, 0.0, 26.0) * smoothstep(0.14, 0.30, absLocalX));
  // Sharp fiery red inner edge -> intense warm gold core -> feathery white-blue outer parhelic tail.
  let dogInnerCut = smoothstep(parheliaTarget - 0.018, parheliaTarget - 0.003, theta);
  let dogRed = hsf16(iceBand(theta, parheliaTarget - 0.004, 62.0) * dogInnerCut);
  let dogGold = hsf16(iceBand(theta, parheliaTarget + 0.008, 46.0) * dogInnerCut);
  let dogBlue = hsf16(iceBand(theta, parheliaTarget + 0.028, 22.0) * dogInnerCut);
  let parhelicTail = hsf16(
    smoothstep(parheliaTarget, parheliaTarget + 0.025, theta) *
    (1.0 - smoothstep(parheliaTarget + 0.03, parheliaTarget + 0.14, theta)) *
    iceBand(elevDiff, 0.0, 38.0) *
    smoothstep(0.14, 0.30, absLocalX)
  );
  let dogRgb = (
    hsvec3(
      dogRed * hsf16(1.18) + dogGold * hsf16(0.72) + dogBlue * hsf16(0.32),
      dogRed * hsf16(0.34) + dogGold * hsf16(0.92) + dogBlue * hsf16(0.62),
      dogRed * hsf16(0.08) + dogGold * hsf16(0.24) + dogBlue * hsf16(1.04),
    ) * hsf16(1.05) + hsvec3(hsf16(0.78), hsf16(0.88), hsf16(1.0)) * parhelicTail * hsf16(0.30)
  ) * parhelicVert * hsf16(hs.starAndParhelia.w);

  // 3. Upper tangent arc kissing the 12-o'clock crown of the 22-deg halo (localY > 0, curving gently outward).
  let topMask = smoothstep(0.18, 0.35, localY);
  let arcCurveOffset = (localX * localX) * 0.52;
  let tangentTarget = HS_HALO_RAD + arcCurveOffset;
  let arcBand = hsf16(
    iceBand(theta, tangentTarget, 68.0) * topMask * (1.0 - smoothstep(0.16, 0.36, absLocalX))
  );
  let arcRgb = hsvec3(hsf16(1.04), hsf16(0.86), hsf16(0.66)) * arcBand * hsf16(0.42) * hsf16(hs.parhelicInfo.z);

  let rawStar = hs.starAndParhelia.xyz;
  let safeStar = select(
    vec3<f32>(1.0),
    clamp(rawStar, vec3<f32>(0.0), vec3<f32>(4.0)),
    (rawStar >= vec3<f32>(0.0)) & (rawStar <= vec3<f32>(1e20)),
  );
  let safeStrength = select(
    0.0,
    clamp(hs.params.x, 0.0, 1.0),
    hs.params.x > 0.0 && hs.params.x <= 1e20,
  );
  let starTint = hsvec3(safeStar);
  let combined = (haloRgb + dogRgb + arcRgb) * starTint * hsf16(safeStrength) * cirrusShimmer;
  let hdr = clampHaloSundogsHdr(vec3<f32>(combined), hs.params.z);
  if (!(hdr.x + hdr.y + hdr.z >= 1e-4)) {
    return vec4<f32>(0.0);
  }
  return vec4<f32>(hdr, 0.0);
}
