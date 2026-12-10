// Ice-Crystal Vertical Sun Pillars, Circumzenithal Arc ("Sky Smile") & Aviation Subsun Glint (`?flags=sun-pillars`).
// Prepended with optional float16 precision alias + FRAME_UNIFORMS_WGSL in pass.ts.
// - Vertical Sun Pillar & CZA are strictly open-sky depth-gated (reversed-Z sceneDepth <= 1e-6).
// - Aviation Subsun Glint renders below horizon over distant alpine/cloud decks (skipping near depth > 0.02).
// Left-handed Arcward camera basis, zero exponential power calls, zero fragment derivatives,
// WCAG-calm 0.28 HDR additive cap, and exact 0-byte reducedMotion freeze.

override SP_HW_DEPTH: bool = false;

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
  @location(0) ray: vec3<f32>,
};

// Metal-3 fast-math safe ordered-comparison f32 hue-preserving HDR clamp (zero self-equality).
fn clampSunPillarsHdr(rgb: vec3<f32>, maxHdr: f32) -> vec3<f32> {
  let safeCap = select(0.28, maxHdr, maxHdr > 0.0 && maxHdr <= 1e20);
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
  let pillarW = select(0.0, clamp(sp.weights0.x, 0.0, 1.0), sp.weights0.x > 0.0 && sp.weights0.x <= 1e20);
  let czaW = select(0.0, clamp(sp.weights0.y, 0.0, 1.0), sp.weights0.y > 0.0 && sp.weights0.y <= 1e20);
  let subsunW = select(0.0, clamp(sp.weights0.z, 0.0, 1.0), sp.weights0.z > 0.0 && sp.weights0.z <= 1e20);
  if (pillarW <= 1e-4 && czaW <= 1e-4 && subsunW <= 1e-4) {
    out.pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
    out.ray = vec3<f32>(0.0, 0.0, 1.0);
    return out;
  }

  let sunX = sp.sun0.x;
  let sunY = sp.sun0.y;
  let sunElev = sp.sun0.z;
  let czaElev = sp.sun0.w;
  let invTanX = 1.0 / max(sp.camRight.w, 1e-4);
  let invTanY = 1.0 / max(sp.camFwd.w, 1e-4);

  var minX: f32 = 2.0;
  var maxX: f32 = -2.0;
  var minY: f32 = 2.0;
  var maxY: f32 = -2.0;
  var fallbackFull = false;

  // Conservative 5x5 spherical patch projection for each active optical feature (6 verts/frame).
  for (var feat: u32 = 0u; feat < 3u; feat++) {
    var featOn = false;
    var azHalf: f32 = 0.0;
    var elLo: f32 = 0.0;
    var elHi: f32 = 0.0;
    if (feat == 0u && pillarW > 1e-4) {
      featOn = true;
      azHalf = 0.52;
      elLo = max(-0.04, sunElev - 0.44);
      elHi = min(1.56, sunElev + 0.44);
    } else if (feat == 1u && czaW > 1e-4) {
      featOn = true;
      azHalf = 1.16;
      elLo = max(0.86, czaElev - 0.10);
      elHi = min(1.57, czaElev + 0.10);
    } else if (feat == 2u && subsunW > 1e-4) {
      featOn = true;
      azHalf = 0.56;
      elLo = max(-1.56, -sunElev - 0.26);
      elHi = min(0.01, -sunElev + 0.26);
    }
    if (!featOn || elLo > elHi) {
      continue;
    }
    for (var ia: u32 = 0u; ia < 5u; ia++) {
      let aFrac = f32(ia) * 0.5 - 1.0;
      let dAz = aFrac * azHalf;
      let cA = cos(dAz);
      let sA = sin(dAz);
      let hx = sunX * cA - sunY * sA;
      let hy = sunX * sA + sunY * cA;
      for (var ie: u32 = 0u; ie < 5u; ie++) {
        let el = mix(elLo, elHi, f32(ie) * 0.25);
        let cE = cos(el);
        let d = vec3<f32>(hx * cE, hy * cE, sin(el));
        let z = dot(d, sp.camFwd.xyz);
        if (z <= 0.08) {
          if (z > -0.5) {
            fallbackFull = true;
          }
          continue;
        }
        let nx = (dot(d, sp.camRight.xyz) / z) * invTanX;
        let ny = (dot(d, sp.camUp.xyz) / z) * invTanY;
        minX = min(minX, nx);
        maxX = max(maxX, nx);
        minY = min(minY, ny);
        maxY = max(maxY, ny);
      }
    }
  }

  var qMin = vec2<f32>(-1.0, -1.0);
  var qMax = vec2<f32>(1.0, 1.0);
  if (!fallbackFull) {
    qMin = clamp(vec2<f32>(minX - 0.12, minY - 0.12), vec2<f32>(-1.0), vec2<f32>(1.0));
    qMax = clamp(vec2<f32>(maxX + 0.12, maxY + 0.12), vec2<f32>(-1.0), vec2<f32>(1.0));
    if (qMin.x >= qMax.x || qMin.y >= qMax.y) {
      out.pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
      out.ray = vec3<f32>(0.0, 0.0, 1.0);
      return out;
    }
  }

  var corners = array<vec2<f32>, 6>(
    vec2<f32>(qMin.x, qMin.y),
    vec2<f32>(qMax.x, qMin.y),
    vec2<f32>(qMin.x, qMax.y),
    vec2<f32>(qMin.x, qMax.y),
    vec2<f32>(qMax.x, qMin.y),
    vec2<f32>(qMax.x, qMax.y),
  );
  let ndc = corners[min(vid, 5u)];
  out.pos = vec4<f32>(ndc, 0.0, 1.0);
  // Left-handed Arcward camera ray reconstruction matching frame/camera.ts verbatim.
  out.ray =
    sp.camFwd.xyz +
    sp.camRight.xyz * (ndc.x * sp.camRight.w) +
    sp.camUp.xyz * (ndc.y * sp.camFwd.w);
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let pillarW = select(0.0, clamp(sp.weights0.x, 0.0, 1.0), sp.weights0.x > 0.0 && sp.weights0.x <= 1e20);
  let czaW = select(0.0, clamp(sp.weights0.y, 0.0, 1.0), sp.weights0.y > 0.0 && sp.weights0.y <= 1e20);
  let subsunW = select(0.0, clamp(sp.weights0.z, 0.0, 1.0), sp.weights0.z > 0.0 && sp.weights0.z <= 1e20);
  if (pillarW <= 1e-4 && czaW <= 1e-4 && subsunW <= 1e-4) {
    return vec4<f32>(0.0);
  }

  let rawDir = in.ray;
  let rawH2 = rawDir.x * rawDir.x + rawDir.y * rawDir.y;
  let dotSun = rawDir.x * sp.sun0.x + rawDir.y * sp.sun0.y;

  // Reject outside the tightest active azimuth cone before inverseSqrt, atan2, and depthTex load.
  let minCos2 = select(0.1764, 0.7396, czaW <= 1e-4);
  if (rawH2 > 1e-8 && (dotSun <= 0.0 || dotSun * dotSun <= minCos2 * rawH2)) {
    return vec4<f32>(0.0);
  }

  let invRawH = inverseSqrt(max(rawH2, 1e-10));
  let cosAz = select(1.0, clamp(dotSun * invRawH, -1.0, 1.0), rawH2 > 1e-8);
  let rawH = select(0.0, rawH2 * invRawH, rawH2 > 1e-8);

  // Fast linear tan(elev) pre-check before atan2 and depthTex textureLoad.
  let mayPillar = pillarW > 1e-4 && cosAz > 0.88 && rawDir.z > -0.02001 * rawH;
  let mayCza = czaW > 1e-4 && cosAz > 0.42 && rawDir.z > 1.2096 * rawH;
  let maySub = subsunW > 1e-4 && cosAz > 0.86 && rawDir.z < -0.00999 * rawH;
  if (!mayPillar && !mayCza && !maySub) {
    return vec4<f32>(0.0);
  }

  // Exact elevation & narrow window test before reading depthTex.
  let viewElev = atan2(rawDir.z, max(rawH, 1e-6));
  let sunElev = sp.sun0.z;
  let dElev = viewElev - sunElev;
  let absDE = abs(dElev);
  let hitPillar = mayPillar && viewElev > -0.02 && absDE < 0.42;

  let dCza = viewElev - sp.sun0.w;
  let hitCza = mayCza && viewElev > 0.88 && abs(dCza) < 0.085;

  let dSub = viewElev + sunElev;
  let hitSub = maySub && viewElev < -0.01 && abs(dSub) < 0.24;

  if (!hitPillar && !hitCza && !hitSub) {
    return vec4<f32>(0.0);
  }

  var sceneDepth: f32 = 0.0;
  if (!SP_HW_DEPTH) {
    let depthDimsI = vec2<i32>(textureDimensions(depthTex, 0));
    if (depthDimsI.x > 0 && depthDimsI.y > 0) {
      let px = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0), depthDimsI - vec2<i32>(1));
      sceneDepth = textureLoad(depthTex, px, 0);
    }
  }
  let isOpenSky = sceneDepth <= 1e-6;
  // Reject near foreground objects (reversed-Z depth > 0.02 => < ~7.5 m) for all features.
  if (!SP_HW_DEPTH && !isOpenSky && (!hitSub || sceneDepth > 0.02)) {
    return vec4<f32>(0.0);
  }

  let azDiff2 = 2.0 * max(1.0 - cosAz, 0.0);
  let animT = sp.pillarCol.a;
  var rgb = sp_vec3(0.0);

  // 1. Vertical Sun Pillar (strictly open-sky depth-gated, +-20 deg around solar azimuth).
  if (isOpenSky && hitPillar) {
    let sigmaAz = 0.022 + 0.032 * absDE;
    let azGauss = exp2(-azDiff2 * (1.44269504 / max(2.0 * sigmaAz * sigmaAz, 1e-5)));
    let vertEnv =
      exp2(-dElev * dElev * (15.0 * 1.44269504)) *
      smoothstep(-0.015, 0.02, viewElev) *
      (1.0 - smoothstep(0.28, 0.40, absDE));
    let shimmer = 0.94 + 0.06 * sin(viewElev * 48.0 - animT * 0.45);
    let rawPillarCol = sp.pillarCol.rgb;
    let safePillarCol = select(
      vec3<f32>(0.0),
      clamp(rawPillarCol, vec3<f32>(0.0), vec3<f32>(4.0)),
      (rawPillarCol >= vec3<f32>(0.0)) & (rawPillarCol <= vec3<f32>(1e20)),
    );
    rgb += sp_vec3(safePillarCol) * sp_f(azGauss * vertEnv * shimmer * pillarW * 1.15);
  }

  // 2. Circumzenithal Arc ("Sky Smile": strictly open-sky, inverted spectral red-bottom -> violet-top).
  if (isOpenSky && hitCza) {
    let azFade = smoothstep(0.45, 0.88, cosAz);
    // Inverted dispersion: red at lower elevation (dCza = -0.022), green center (0), blue-violet top (+0.022).
    let rD = dCza + 0.022;
    let gD = dCza;
    let bD = dCza - 0.022;
    let rBand = exp2(-rD * rD * (4200.0 * 1.44269504));
    let gBand = exp2(-gD * gD * (4600.0 * 1.44269504));
    let bBand = exp2(-bD * bD * (4200.0 * 1.44269504));
    let specCol = sp_vec3(vec3<f32>(
      rBand * 0.30 + bBand * 0.09,
      gBand * 0.25 + rBand * 0.05,
      bBand * 0.32 + gBand * 0.04,
    ));
    rgb += specCol * sp_f(azFade * czaW * 0.95);
  }

  // 3. Aviation Subsun Glint (flying elevated AGL > 180 m, glancing down toward specular -sunElev).
  if (hitSub && sceneDepth <= 0.02) {
    let azGauss = exp2(-azDiff2 * (1.44269504 / (2.0 * 0.024 * 0.024)));
    let elevGauss = exp2(-dSub * dSub * (1.44269504 / (2.0 * 0.068 * 0.068)));
    let horizonCut = 1.0 - smoothstep(-0.05, -0.01, viewElev);
    let glintSparkle = 0.92 + 0.08 * sin(dSub * 62.0 + animT * 0.55);
    let rawSubCol = sp.subsunCol.rgb;
    let safeSubCol = select(
      vec3<f32>(0.0),
      clamp(rawSubCol, vec3<f32>(0.0), vec3<f32>(4.0)),
      (rawSubCol >= vec3<f32>(0.0)) & (rawSubCol <= vec3<f32>(1e20)),
    );
    rgb += sp_vec3(safeSubCol) * sp_f(azGauss * elevGauss * horizonCut * glintSparkle * subsunW);
  }

  let hdr = clampSunPillarsHdr(vec3<f32>(rgb), sp.camUp.w);
  return vec4<f32>(hdr, 0.0);
}
