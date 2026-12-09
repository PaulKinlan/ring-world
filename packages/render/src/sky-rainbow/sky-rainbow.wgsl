// Physical 42-degree primary & 51-degree secondary double rainbow with supernumerary
// interference fringes & Alexander's dark band contrast (`?flags=sky-rainbow`, order 351).
// Prepended by `pass.ts` via `composeWgsl` with conditional f16/f32 aliases (`srf16`, `srvec3`).
//
// Phase-3 Metal 3 architecture:
// - Hollow 3D tangent-plane 24-segment annulus strip (`50` vertices, `triangle-strip`, 0 vertex
//   buffers) where every vertex lies on `dot(ringDir, antiSun) == 1.0`. Eliminates the entire
//   < 23.75 deg bright interior and > 55.55 deg outer sky before rasterization (hardware
//   clipper handles `w <= 0` cleanly on oblique grazing views).
// - Pre-`inverseSqrt` `len2` early-out rejects outside `[23.75, 55.55]` deg AND Alexander's
//   zero-emission dark band `(44.8, 47.2)` deg before `inverseSqrt()` and `textureLoad(depthTex)`.
// - `override SR_EARLY_Z: bool = false`: when read-only `depth32float` is attached (coalesced
//   `hasReadOnlyDepth` or standalone `depthReadOnly: true`), emits `pos.z = cutoffDepth * w`
//   with `depthCompare: 'greater'` (`depthWriteEnabled: false`) to hardware-reject foreground
//   terrain `< 120 m` before fragment shading, while distant valleys `(120..420 m)` & open sky
//   `(<= 1e-6)` keep smooth `depthVis`.
// - Zero `pow()`, zero screen-space derivatives, single-op `exp2()` dispersion, WCAG-calm HDR
//   cap (`<= 0.28`), and exact 0-byte `reducedMotion` freeze.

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

override SR_EARLY_Z: bool = false;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  // Perspective-interpolated point on the tangent plane dot(rayDir, antiSun) == 1.0.
  @location(0) rayDir: vec3<f32>,
};

const SR_RAD_TO_DEG: f32 = 57.29577951308232;
// Hollow tangent-plane 24-gon annulus constants (`2 * (24 + 1) = 50` triangle-strip vertices).
const SR_ANNULUS_SEGS: u32 = 24u;
const SR_TWO_PI_OVER_N: f32 = 0.2617993878;
// Circumscribe outer 55.55 deg circle (`tan = 1.4578`) by `1 / cos(pi / 24)` so chord midpoints cover cleanly.
const SR_TAN_OUT_VERT: f32 = 1.47037939;
// Inner 23.75 deg radius (`tan = 0.44001`): chord midpoint stays <= 23.75 < 24.0 deg (0 clipped pixels).
const SR_TAN_IN: f32 = 0.44001;

// Precomputed `-0.5 * LOG2E / (sigmaDeg^2)` for native single-instruction Metal 3 `exp2()`.
const SR_K_PRED: f32 = -3.7266268;
const SR_K_PGREEN: f32 = -4.0899973;
const SR_K_PBLUE: f32 = -4.5084220;
const SR_K_PVIOLET: f32 = -8.0149724;
const SR_K_SUP: f32 = -0.7992742;
const SR_K_SRED: f32 = -2.0037431;
const SR_K_SGREEN: f32 = -2.1443140;
const SR_K_SBLUE: f32 = -2.3002153;
const SR_K_SVIOLET: f32 = -4.0899973;

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> VOut {
  let antiSun = sr.antiSunAndStrength.xyz;
  // Exact orthonormal basis around antiSun (using +Z up reference, fallback +X near zenith).
  let refUp = select(vec3<f32>(1.0, 0.0, 0.0), vec3<f32>(0.0, 0.0, 1.0), abs(antiSun.z) < 0.92);
  let uRaw = cross(refUp, antiSun);
  let uAxis = uRaw * inverseSqrt(max(dot(uRaw, uRaw), 1e-12));
  let vAxis = cross(antiSun, uAxis);

  let seg = vid >> 1u;
  let wrappedSeg = select(seg, 0u, seg >= SR_ANNULUS_SEGS);
  let isOuter = (vid & 1u) == 1u;
  let phi = f32(wrappedSeg) * SR_TWO_PI_OVER_N;
  let tanR = select(SR_TAN_IN, SR_TAN_OUT_VERT, isOuter);
  let ringDir = antiSun + (uAxis * cos(phi) + vAxis * sin(phi)) * tanR;

  let invTan = 1.0 / max(sr.camForward.w, 1e-4);
  let invAspectTan = invTan / max(sr.camRight.w, 1e-4);
  let w = dot(ringDir, sr.camForward.xyz);
  let zCut = select(
    0.0,
    clamp((sr.depthParams.x / max(sr.depthParams.y, 1e-3)) * 1.0001, 0.0, 0.9999),
    SR_EARLY_Z,
  );
  var out: VOut;
  out.pos = vec4<f32>(
    dot(ringDir, sr.camRight.xyz) * invAspectTan,
    dot(ringDir, sr.camUp.xyz) * invTan,
    zCut * w,
    w,
  );
  out.rayDir = ringDir;
  return out;
}

fn srGaussExp2(thetaDeg: f32, centerDeg: f32, k: f32) -> f32 {
  let d = thetaDeg - centerDeg;
  return exp2(d * d * k);
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  // Tangent-plane invariant: dot(in.rayDir, antiSun) == 1.0 => len2 == 1 / cosAnti^2.
  // Reject outside [23.8, 55.5] deg (len2 outside [1.1970, 3.1171]) AND Alexander's dark band
  // (44.8..47.2 deg -> len2 in (1.986135, 2.166185)) BEFORE inverseSqrt() and textureLoad().
  let len2 = dot(in.rayDir, in.rayDir);
  if (len2 > 3.1171 || len2 < 1.1970 || (len2 > 1.986135 && len2 < 2.166185)) {
    return vec4<f32>(0.0);
  }
  let invLen = inverseSqrt(len2);
  let rd = in.rayDir * invLen;

  // Full bow above the horizon, tapering smoothly into distant misty valleys below horizontal.
  let horizonVis = smoothstep(-0.30, -0.02, rd.z);
  if (horizonVis <= 0.002) {
    return vec4<f32>(0.0);
  }

  let dims = vec2<i32>(textureDimensions(depthTex, 0));
  if (dims.x <= 0 || dims.y <= 0) {
    return vec4<f32>(0.0);
  }
  let px = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0), dims - vec2<i32>(1));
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

  let cosAnti = invLen;
  let thetaDeg = acos(cosAnti) * SR_RAD_TO_DEG;

  // Drift is strictly 0 when reducedMotion is active (exact 0-byte freeze across time).
  let drift = sr.camUp.w * sr.depthParams.w;

  // Radial band split: evaluate primary+supernumerary (<= 44.8 deg) OR secondary+outerVeil (>= 47.2 deg).
  var rgb = srvec3(srf16(0.0));
  if (thetaDeg <= 44.8) {
    let pRed = srGaussExp2(thetaDeg, 42.18, SR_K_PRED);
    let pGreen = srGaussExp2(thetaDeg, 41.42, SR_K_PGREEN);
    let pBlue = srGaussExp2(thetaDeg, 40.72, SR_K_PBLUE);
    let pViolet = srGaussExp2(thetaDeg, 40.32, SR_K_PVIOLET);
    let primaryRgb = srvec3(
      srf16(pRed * 1.18 + pViolet * 0.34),
      srf16(pGreen * 1.02),
      srf16(pBlue * 1.14 + pViolet * 0.52),
    ) * srf16(0.245);

    // 2. Supernumerary Airy interference fringes just inside the violet edge (37.6..40.55 deg).
    var superRgb = srvec3(srf16(0.0));
    if (thetaDeg >= 37.5 && thetaDeg <= 40.6) {
      let supDelta = max(40.25 - thetaDeg, 0.0);
      let supMask = smoothstep(37.6, 38.6, thetaDeg) * (1.0 - smoothstep(40.05, 40.55, thetaDeg));
      let supDecay = exp2(supDelta * supDelta * SR_K_SUP);
      let supPhase = supDelta * 9.8 + drift * 0.35;
      let supWave = 0.5 + 0.5 * cos(supPhase);
      let supAlt = 0.5 + 0.5 * sin(supPhase);
      superRgb = srvec3(
        srf16(0.55 + 0.45 * supAlt),
        srf16(0.95 * supWave),
        srf16(0.75 + 0.25 * supAlt),
      ) * srf16(supMask * supDecay * 0.042);
    }

    // 3. Inner bright disc (< 40.5 deg).
    let innerBright = (1.0 - smoothstep(39.6, 42.1, thetaDeg))
      * smoothstep(24.0, 38.5, thetaDeg)
      * 0.032;
    rgb = primaryRgb + superRgb + srvec3(srf16(innerBright));
  } else if (thetaDeg >= 47.2) {
    // 4. Secondary 51-deg inverted bow (50.2..53.1 deg) & faint outer veil (> 52 deg).
    let sRed = srGaussExp2(thetaDeg, 50.62, SR_K_SRED);
    let sGreen = srGaussExp2(thetaDeg, 51.58, SR_K_SGREEN);
    let sBlue = srGaussExp2(thetaDeg, 52.52, SR_K_SBLUE);
    let sViolet = srGaussExp2(thetaDeg, 52.95, SR_K_SVIOLET);
    let secondaryRgb = srvec3(
      srf16(sRed * 1.15 + sViolet * 0.30),
      srf16(sGreen * 0.98),
      srf16(sBlue * 1.10 + sViolet * 0.48),
    ) * srf16(0.095);
    let outerVeil = smoothstep(52.0, 54.0, thetaDeg)
      * (1.0 - smoothstep(54.2, 55.4, thetaDeg))
      * 0.012;
    rgb = secondaryRgb + srvec3(srf16(outerVeil));
  } else {
    return vec4<f32>(0.0);
  }

  // Subtle vertical rain-curtain shimmer across azimuth (frozen at drift = 0 under reducedMotion).
  let curtain = 0.90
    + 0.06 * sin(rd.x * 17.0 - rd.y * 11.0 + drift * 0.4)
    + 0.04 * cos(rd.y * 23.0 + rd.x * 13.0 - drift * 0.28);

  let scale = srf16(sr.antiSunAndStrength.w * depthVis * horizonVis * curtain);
  let tint = srvec3(srf16(sr.sunTint.r), srf16(sr.sunTint.g), srf16(sr.sunTint.b));
  let rawRgb = rgb * tint * scale;
  let capped = min(rawRgb, srvec3(srf16(sr.sunTint.w)));

  return vec4<f32>(vec3<f32>(capped), 0.0);
}
