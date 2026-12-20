// Physical 42-degree primary & 51-degree secondary double rainbow with supernumerary
// interference fringes & Alexander's dark band contrast (`?flags=sky-rainbow`, order 351).
// Prepended by `pass.ts` with f16/f32 type aliases (`srf16`, `srvec3`).
//
// Design invariants:
// - Reversed-Z depth-attenuated via `textureLoad(depthTex)`: near foreground (< 120 m) emits
//   exact 0 radiance, distant rain-curtain valleys (120..420 m) transition smoothly, and open
//   sky (depth <= 1e-6) receives full luminous dispersion.
// - Left-handed Arcward camera basis matching `frame/camera.ts` (`camRight = (-sin(yaw), cos(yaw), 0)`).
// - Zero exponential power calls, zero screen-space derivatives, WCAG-calm HDR cap (<= 0.28),
//   tight 48-quad 3D anti-solar annular ring mesh (`draw(288)`, per-quad horizon/behind-camera VS cull),
//   optional HW Early-Z depth bound (`SR_HW_DEPTH`), angular early-outs before `depthTex` loads,
//   and exact 0-byte `reducedMotion` freeze.

override SR_HW_DEPTH: bool = false;

struct SkyRainbowUniforms {
  // xyz: camera forward unit vector, w: tan(fovY / 2)
  camForward: vec4<f32>,
  // xyz: camera right unit vector (left-handed: (-sin(yaw), cos(yaw), 0)), w: viewport aspect ratio
  camRight: vec4<f32>,
  // xyz: camera up unit vector, w: animTimeS (strictly 0 when reducedMotion)
  camUp: vec4<f32>,
  // xyz: unit anti-solar direction (-sunDir), w: rainbowStrength [0, 1]
  antiSunAndStrength: vec4<f32>,
  // xyz: star/sun tint RGB, w: WCAG-calm max HDR cap (<= 0.28)
  sunTint: vec4<f32>,
  // x: nearM (0.05), y: minForegroundDistM (120.0), z: sunElevRad, w: motionScale (0 or 1)
  depthParams: vec4<f32>,
};

@group(0) @binding(0) var<uniform> sr: SkyRainbowUniforms;
@group(0) @binding(1) var depthTex: texture_depth_2d;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) rawDir: vec3<f32>,
  @location(1) @interpolate(flat, either) dimsMax: vec2<i32>,
  @location(2) @interpolate(flat, either) driftCap: vec2<f32>,
  @location(3) @interpolate(flat, either) tint: srvec3,
};

const SR_RING_SEGS: u32 = 48u;
const SR_TAU: f32 = 6.283185307179586;
const SR_RAD_TO_DEG: f32 = 57.29577951308232;
// cos(55.5 deg) ~ 0.5664: early-out skipping rays outside the secondary bow + outer veil.
const SR_OUTER_COS_MIN: f32 = 0.5664;
// cos(24.0 deg) ~ 0.91355: inner edge of innerBright disc (theta < 24 deg emits exact 0).
const SR_INNER_COS_MAX: f32 = 0.9136;
// cos(37.5 deg) ~ 0.79335: strictly inside supernumerary & primary bow support (innerBright only).
const SR_PRIMARY_INNER_COS: f32 = 0.79335;
// cos(44.5 deg) ~ 0.71325 .. cos(47.5 deg) ~ 0.67559: Alexander's dark band (< 1e-6 Gaussian tail).
const SR_DARK_HI_COS: f32 = 0.71325;
const SR_DARK_LO_COS: f32 = 0.67559;
const SR_NEG_HALF_LOG2E: f32 = -0.7213475204444817;

fn srSafeF16(v: f32) -> srf16 {
  let ok = v >= -65504.0 && v <= 65504.0;
  return srf16(select(0.0, clamp(v, -65504.0, 65504.0), ok));
}

fn srSafeF16Vec3(v: vec3<f32>) -> srvec3 {
  let okX = v.x >= -65504.0 && v.x <= 65504.0;
  let okY = v.y >= -65504.0 && v.y <= 65504.0;
  let okZ = v.z >= -65504.0 && v.z <= 65504.0;
  let safe = vec3<f32>(
    select(0.0, clamp(v.x, -65504.0, 65504.0), okX),
    select(0.0, clamp(v.y, -65504.0, 65504.0), okY),
    select(0.0, clamp(v.z, -65504.0, 65504.0), okZ),
  );
  return srvec3(safe);
}

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> VOut {
  let quad = vid / 6u;
  let corner = vid % 6u;
  var dPhi: u32 = 0u;
  var dRad: u32 = 0u;
  if (corner == 1u) {
    dPhi = 1u;
  } else if (corner == 2u || corner == 4u) {
    dPhi = 1u;
    dRad = 1u;
  } else if (corner == 5u) {
    dRad = 1u;
  }

  let stepPhi = SR_TAU / f32(SR_RING_SEGS);
  let phi0 = f32(quad) * stepPhi;
  let phi1 = f32(quad + 1u) * stepPhi;

  // Padded inner/outer angles (22.8..56.4 deg) safely enclose [24.0, 55.5] deg across 48-gon chord sag.
  let cosIn = 0.9218632;
  let sinIn = 0.3875156;
  let cosOut = 0.5533916;
  let sinOut = 0.8329212;

  let a = sr.antiSunAndStrength.xyz;
  let refV = select(vec3<f32>(0.0, 0.0, 1.0), vec3<f32>(1.0, 0.0, 0.0), abs(a.z) > 0.9);
  let rawT1 = cross(refV, a);
  let t1Len2 = dot(rawT1, rawT1);
  let t1 = select(vec3<f32>(1.0, 0.0, 0.0), rawT1 * inverseSqrt(max(t1Len2, 1e-10)), t1Len2 > 1e-10);
  let t2 = cross(a, t1);

  let ring0 = t1 * cos(phi0) + t2 * sin(phi0);
  let ring1 = t1 * cos(phi1) + t2 * sin(phi1);

  let d00 = a * cosIn + ring0 * sinIn;
  let d10 = a * cosIn + ring1 * sinIn;
  let d01 = a * cosOut + ring0 * sinOut;
  let d11 = a * cosOut + ring1 * sinOut;

  let dDims = vec2<i32>(textureDimensions(depthTex, 0));
  let hasDepth = dDims.x > 0 && dDims.y > 0;
  let strengthOk = sr.antiSunAndStrength.w > 1e-4 && sr.antiSunAndStrength.w <= 1e20;

  // Per-quad VS cull: drop quads strictly below horizon (-0.315 < -0.30 cutoff) or behind camera.
  let maxZ = max(max(d00.z, d10.z), max(d01.z, d11.z));
  let fwd = sr.camForward.xyz;
  let f00 = dot(d00, fwd);
  let f10 = dot(d10, fwd);
  let f01 = dot(d01, fwd);
  let f11 = dot(d11, fwd);
  let maxFwd = max(max(f00, f10), max(f01, f11));
  let cullQuad = !hasDepth || !strengthOk || maxZ < -0.315 || maxFwd <= 0.0;

  let ringDir = select(ring0, ring1, dPhi == 1u);
  let skyDir = a * select(cosIn, cosOut, dRad == 1u) + ringDir * select(sinIn, sinOut, dRad == 1u);

  let ky = max(sr.camForward.w, 1e-4);
  let kx = max(sr.camRight.w * ky, 1e-4);
  let vFwd = dot(skyDir, fwd);
  let vRight = dot(skyDir, sr.camRight.xyz);
  let vUp = dot(skyDir, sr.camUp.xyz);

  let zBound = clamp(sr.depthParams.x / max(sr.depthParams.y, 1.0) + 1e-6, 0.0, 0.99999);
  let zClip = select(0.0, zBound * vFwd, SR_HW_DEPTH);

  var out: VOut;
  out.pos = select(
    vec4<f32>(vRight / kx, vUp / ky, zClip, vFwd),
    vec4<f32>(2.0, 2.0, 0.0, 1.0),
    cullQuad,
  );
  out.rawDir = skyDir;
  out.dimsMax = dDims - vec2<i32>(1);
  let cap = sr.sunTint.w;
  let safeCap = select(0.28, cap, cap > 0.0 && cap <= 1e20);
  out.driftCap = vec2<f32>(sr.camUp.w * sr.depthParams.w, safeCap);
  out.tint = srSafeF16Vec3(sr.sunTint.xyz);
  return out;
}

fn srGauss(thetaDeg: f32, centerDeg: f32, invSigmaDeg: f32) -> f32 {
  let d = (thetaDeg - centerDeg) * invSigmaDeg;
  return exp2(SR_NEG_HALF_LOG2E * d * d);
}

fn clampSkyRainbowHdr(rgb: vec3<f32>, safeCap: f32) -> vec3<f32> {
  let okR = rgb.r >= 0.0 && rgb.r <= 1e20;
  let okG = rgb.g >= 0.0 && rgb.g <= 1e20;
  let okB = rgb.b >= 0.0 && rgb.b <= 1e20;
  let safeRgb = vec3<f32>(
    select(0.0, rgb.r, okR),
    select(0.0, rgb.g, okG),
    select(0.0, rgb.b, okB),
  );
  let peak = max(safeRgb.r, max(safeRgb.g, safeRgb.b));
  let scale = select(1.0, safeCap / max(peak, 1e-6), peak > safeCap);
  return safeRgb * scale;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  if (in.dimsMax.x < 0 || in.dimsMax.y < 0) {
    return vec4<f32>(0.0);
  }

  // Evaluate ray direction, horizon mask, and anti-solar angular band BEFORE reading depthTex.
  let rawDir = in.rawDir;
  let len2 = dot(rawDir, rawDir);
  if (!(len2 > 1e-8 && len2 <= 1e20)) {
    return vec4<f32>(0.0);
  }
  let rd = rawDir * inverseSqrt(len2);

  // Full bow above the horizon, tapering smoothly into distant misty valleys below horizontal.
  let horizonVis = smoothstep(-0.30, -0.02, rd.z);
  if (horizonVis <= 0.002) {
    return vec4<f32>(0.0);
  }

  let antiSun = sr.antiSunAndStrength.xyz;
  let cosAnti = clamp(dot(rd, antiSun), -1.0, 1.0);
  if (cosAnti < SR_OUTER_COS_MIN || cosAnti > SR_INNER_COS_MAX) {
    return vec4<f32>(0.0);
  }
  // Exact zero-emission early-out across Alexander's dark band (44.5..47.5 deg) before depthTex load.
  if (cosAnti < SR_DARK_HI_COS && cosAnti > SR_DARK_LO_COS) {
    return vec4<f32>(0.0);
  }

  let px = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0), in.dimsMax);
  let sceneDepth = textureLoad(depthTex, px, 0);

  // Reversed-Z infinite perspective: depth <= 1e-6 is open sky (full optical path), while
  // near foreground geometry (< 120 m) strictly occludes the distant rain curtain.
  var depthVis: f32 = 1.0;
  if (sceneDepth > 1e-6) {
    let linearDist = sr.depthParams.x / sceneDepth;
    let minDist = sr.depthParams.y;
    if (linearDist <= minDist) {
      return vec4<f32>(0.0);
    }
    depthVis = smoothstep(minDist, minDist + 300.0, linearDist);
  }

  let thetaDeg = acos(cosAnti) * SR_RAD_TO_DEG;
  // Drift is strictly 0 when reducedMotion is active (exact 0-byte freeze across time).
  let drift = in.driftCap.x;

  var bandRgb = srvec3(srf16(0.0));
  if (cosAnti > SR_PRIMARY_INNER_COS) {
    // Inner bright disc only (24.0..37.5 deg): skip all primary/secondary Gaussians & supernumerary.
    let innerBright = smoothstep(24.0, 38.5, thetaDeg) * 0.032;
    bandRgb = srvec3(srf16(innerBright));
  } else if (cosAnti >= SR_DARK_HI_COS) {
    // 1. Primary 42-deg bow (40.5..42.4 deg): Violet/Blue inner -> Green -> Yellow -> Red outer.
    let pRed = srGauss(thetaDeg, 42.18, 2.2727273);
    let pGreen = srGauss(thetaDeg, 41.42, 2.3809524);
    let pBlue = srGauss(thetaDeg, 40.72, 2.5);
    let pViolet = srGauss(thetaDeg, 40.32, 3.3333333);
    let primaryRgb = srvec3(
      srf16(pRed * 1.18 + pViolet * 0.34),
      srf16(pGreen * 1.02),
      srf16(pBlue * 1.14 + pViolet * 0.52),
    ) * srf16(0.245);

    // 2. Supernumerary Airy interference fringes just inside the violet edge (38.0..40.3 deg).
    let supDelta = max(40.25 - thetaDeg, 0.0);
    let supMask = smoothstep(37.6, 38.6, thetaDeg) * (1.0 - smoothstep(40.05, 40.55, thetaDeg));
    let supNorm = supDelta * 1.0526316;
    let supDecay = exp2(SR_NEG_HALF_LOG2E * supNorm * supNorm);
    let supPhase = supDelta * 9.8 + drift * 0.35;
    let supWave = 0.5 + 0.5 * cos(supPhase);
    let supAlt = 0.5 + 0.5 * sin(supPhase);
    let superRgb = srvec3(
      srf16(0.55 + 0.45 * supAlt),
      srf16(0.95 * supWave),
      srf16(0.75 + 0.25 * supAlt),
    ) * srf16(supMask * supDecay * 0.042);

    // 3. Inner bright disc (< 42.1 deg).
    let innerBright = (1.0 - smoothstep(39.6, 42.1, thetaDeg))
      * smoothstep(24.0, 38.5, thetaDeg)
      * 0.032;
    bandRgb = primaryRgb + superRgb + srvec3(srf16(innerBright));
  } else {
    // 4. Secondary 51-deg inverted bow (50.2..53.1 deg) & faint outer veil (> 52 deg).
    let sRed = srGauss(thetaDeg, 50.62, 1.6666666);
    let sGreen = srGauss(thetaDeg, 51.58, 1.7241379);
    let sBlue = srGauss(thetaDeg, 52.52, 1.7857143);
    let sViolet = srGauss(thetaDeg, 52.95, 2.3809524);
    let secondaryRgb = srvec3(
      srf16(sRed * 1.15 + sViolet * 0.30),
      srf16(sGreen * 0.98),
      srf16(sBlue * 1.10 + sViolet * 0.48),
    ) * srf16(0.095);
    let outerVeil = smoothstep(52.0, 54.0, thetaDeg)
      * (1.0 - smoothstep(54.2, 55.4, thetaDeg))
      * 0.012;
    bandRgb = secondaryRgb + srvec3(srf16(outerVeil));
  }

  // Subtle vertical rain-curtain shimmer across azimuth (frozen at drift = 0 under reducedMotion).
  let curtain = 0.90
    + 0.06 * sin(rd.x * 17.0 - rd.y * 11.0 + drift * 0.4)
    + 0.04 * cos(rd.y * 23.0 + rd.x * 13.0 - drift * 0.28);

  let scale = srSafeF16(sr.antiSunAndStrength.w * depthVis * horizonVis * curtain);
  let rawRgb = vec3<f32>(bandRgb * in.tint * scale);
  let capped = clampSkyRainbowHdr(rawRgb, in.driftCap.y);

  return vec4<f32>(capped, 0.0);
}
