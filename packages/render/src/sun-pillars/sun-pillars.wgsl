// Ice-Crystal Vertical Sun Pillars, Circumzenithal Arc ("Sky Smile") & Aviation Subsun Glint (`?flags=sun-pillars`).
// Prepended with optional float16 precision alias + FRAME_UNIFORMS_WGSL in pass.ts.
// - Vertical Sun Pillar & CZA are strictly open-sky depth-gated (reversed-Z sceneDepth <= 1e-6).
// - Aviation Subsun Glint renders below horizon over distant alpine/cloud decks (skipping near depth > 0.02).
// Left-handed Arcward camera basis, zero exponential power calls, zero fragment derivatives,
// WCAG-calm 0.28 HDR additive cap, and exact 0-byte reducedMotion freeze.

struct SunPillarsUniforms {
  // xyz: camFwd, w: tanHalfY
  camFwd: vec4<f32>,
  // xyz: camRight, w: tanHalfX
  camRight: vec4<f32>,
  // xyz: camUp, w: maxHdr (0.28)
  camUp: vec4<f32>,
  // x: sunHoriz.x, y: sunHoriz.y, z: sunElevRad, w: czaElevRad
  sun0: vec4<f32>,
  // x: pillarWeight, y: czaWeight, z: subsunWeight, w: warmth
  weights0: vec4<f32>,
  // rgb: vertical sun pillar tint, a: animTimeS (0 when reducedMotion)
  pillarCol: vec4<f32>,
  // rgb: aviation subsun tint, a: reducedMotionFlag
  subsunCol: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> sp: SunPillarsUniforms;
@group(0) @binding(2) var depthTex: texture_depth_2d;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) ndc: vec2<f32>,
};

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> VOut {
  let p = vec2<f32>(f32((vid << 1u) & 2u), f32(vid & 2u));
  let ndc = p * 2.0 - 1.0;
  var out: VOut;
  out.pos = vec4<f32>(ndc, 0.0, 1.0);
  out.ndc = ndc;
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let pillarW = sp.weights0.x;
  let czaW = sp.weights0.y;
  let subsunW = sp.weights0.z;
  if (pillarW <= 1e-4 && czaW <= 1e-4 && subsunW <= 1e-4) {
    return vec4<f32>(0.0);
  }

  // Left-handed Arcward camera ray reconstruction matching frame/camera.ts verbatim.
  let rawDir =
    sp.camFwd.xyz +
    sp.camRight.xyz * (in.ndc.x * sp.camRight.w) +
    sp.camUp.xyz * (in.ndc.y * sp.camFwd.w);
  let dirLen2 = dot(rawDir, rawDir);
  if (dirLen2 <= 1e-12) {
    return vec4<f32>(0.0);
  }
  let dir = rawDir * inverseSqrt(dirLen2);

  let horizLen2 = dir.x * dir.x + dir.y * dir.y;
  let horizLen = sqrt(max(horizLen2, 0.0));
  let horizDir = select(
    sp.sun0.xy,
    vec2<f32>(dir.x, dir.y) * inverseSqrt(max(horizLen2, 1e-10)),
    horizLen2 > 1e-8,
  );
  let cosAz = clamp(dot(horizDir, sp.sun0.xy), -1.0, 1.0);
  // Early-out before reading depthTex when looking > ~75 deg away from solar azimuth.
  if (cosAz < 0.25) {
    return vec4<f32>(0.0);
  }

  let depthDimsI = vec2<i32>(textureDimensions(depthTex, 0));
  var sceneDepth: f32 = 0.0;
  if (depthDimsI.x > 0 && depthDimsI.y > 0) {
    let px = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0), depthDimsI - vec2<i32>(1));
    sceneDepth = textureLoad(depthTex, px, 0);
  }
  let isOpenSky = sceneDepth <= 1e-6;
  // Reject near foreground objects (reversed-Z depth > 0.02 => < ~7.5 m) for all features.
  if (!isOpenSky && (subsunW <= 1e-4 || sceneDepth > 0.02)) {
    return vec4<f32>(0.0);
  }

  let viewElev = atan2(dir.z, max(horizLen, 1e-6));
  let sunElev = sp.sun0.z;
  let azDiff2 = 2.0 * max(1.0 - cosAz, 0.0);
  let animT = sp.pillarCol.a;
  var rgb = sp_vec3(0.0);

  // 1. Vertical Sun Pillar (strictly open-sky depth-gated, +-20 deg around solar azimuth).
  if (isOpenSky && pillarW > 1e-4 && cosAz > 0.88 && viewElev > -0.02) {
    let dElev = viewElev - sunElev;
    let absDE = abs(dElev);
    if (absDE < 0.42) {
      let sigmaAz = 0.022 + 0.032 * absDE;
      let azGauss = exp(-azDiff2 / max(2.0 * sigmaAz * sigmaAz, 1e-5));
      let vertEnv =
        exp(-dElev * dElev * 15.0) *
        smoothstep(-0.015, 0.02, viewElev) *
        (1.0 - smoothstep(0.28, 0.40, absDE));
      let shimmer = 0.94 + 0.06 * sin(viewElev * 48.0 - animT * 0.45);
      rgb += sp_vec3(sp.pillarCol.rgb) * sp_f(azGauss * vertEnv * shimmer * pillarW * 1.15);
    }
  }

  // 2. Circumzenithal Arc ("Sky Smile": strictly open-sky, inverted spectral red-bottom -> violet-top).
  if (isOpenSky && czaW > 1e-4 && viewElev > 0.88 && cosAz > 0.42) {
    let czaElev = sp.sun0.w;
    let dCza = viewElev - czaElev;
    if (abs(dCza) < 0.085) {
      let azFade = smoothstep(0.45, 0.88, cosAz);
      // Inverted dispersion: red at lower elevation (dCza = -0.022), green center (0), blue-violet top (+0.022).
      let rD = dCza + 0.022;
      let gD = dCza;
      let bD = dCza - 0.022;
      let rBand = exp(-rD * rD * 4200.0);
      let gBand = exp(-gD * gD * 4600.0);
      let bBand = exp(-bD * bD * 4200.0);
      let specCol = sp_vec3(vec3<f32>(
        rBand * 0.30 + bBand * 0.09,
        gBand * 0.25 + rBand * 0.05,
        bBand * 0.32 + gBand * 0.04,
      ));
      rgb += specCol * sp_f(azFade * czaW * 0.95);
    }
  }

  // 3. Aviation Subsun Glint (flying elevated AGL > 180 m, glancing down toward specular -sunElev).
  if (subsunW > 1e-4 && viewElev < -0.01 && cosAz > 0.86 && sceneDepth <= 0.02) {
    let dSub = viewElev + sunElev;
    if (abs(dSub) < 0.24) {
      let azGauss = exp(-azDiff2 / (2.0 * 0.024 * 0.024));
      let elevGauss = exp(-dSub * dSub / (2.0 * 0.068 * 0.068));
      let horizonCut = 1.0 - smoothstep(-0.05, -0.01, viewElev);
      let glintSparkle = 0.92 + 0.08 * sin(dSub * 62.0 + animT * 0.55);
      rgb += sp_vec3(sp.subsunCol.rgb) * sp_f(azGauss * elevGauss * horizonCut * glintSparkle * subsunW);
    }
  }

  let maxHdr = sp.camUp.w;
  return vec4<f32>(min(vec3<f32>(rgb), vec3<f32>(maxHdr)), 0.0);
}
