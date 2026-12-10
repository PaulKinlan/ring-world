// Arcward Shadow-Square Eclipse Solar Corona Helmet-Streamers & Diamond-Ring Chromosphere
// (`?flags=solar-corona`, order 374 = PASS_ORDER.clouds + 64).
// Prepended by `pass.ts` with f16/f32 aliases (`scf16`, `scvec3`).
//
// Design invariants:
// - Tight projected screen-space quad (`draw(6)`) around the eclipsed star plus fast angular
//   early-out (`cosAng < 0.968`) BEFORE `textureLoad(depthTex)`.
// - Hardware reversed-Z `depthCompare: 'greater-equal'` (`SC_HW_DEPTH = true`) on `ro-depth`
//   with vertex `textureDimensions(depthTex, 0)` guard and `SC_HW_DEPTH = false` fallback
//   (`sceneDepth > 1e-6 -> 0` zero terrain bleed).
// - Left-handed Arcward camera basis matching `frame/camera.ts`.
// - Zero power calls, zero atan2/asin, zero fragment derivatives, strict smoothstep(lo < hi),
//   WCAG-calm HDR cap (`<= 0.45`), and exact 0-byte `reducedMotion` freeze.

override SC_HW_DEPTH: bool = false;

struct SolarCoronaUniforms {
  // xyz: camera forward unit vector, w: tan(fovY / 2)
  camForward: vec4<f32>,
  // xyz: camera right unit vector (left-handed: (-sin(yaw), cos(yaw), 0)), w: aspect
  camRight: vec4<f32>,
  // xyz: camera up unit vector, w: animTimeS (strictly 0 under reducedMotion)
  camUp: vec4<f32>,
  // xyz: unit sun direction, w: solar angular disc radius (rad)
  sunDirAndDisc: vec4<f32>,
  // xyz: orthonormal solar magnetic equatorial axis, w: totalityStrength
  sunEqRightAndTotal: vec4<f32>,
  // xyz: orthonormal solar polar axis, w: diamondStrength
  sunPolarUpAndDiamond: vec4<f32>,
  // xyz: star color tint RGB, w: WCAG-calm HDR cap (<= 0.45)
  starTintAndCap: vec4<f32>,
  // xy: minNdc, zw: maxNdc (tight screen-space quad covering eclipsed star + outer streamers)
  quadBounds: vec4<f32>,
};

@group(0) @binding(0) var<uniform> sc: SolarCoronaUniforms;
@group(0) @binding(1) var depthTex: texture_depth_2d;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) ndc: vec2<f32>,
};

// cos(14.5 deg) ~ 0.9681: fast angular early-out before reading depthTex.
const SC_OUTER_COS_MIN: f32 = 0.9681;

// Metal-3-fast-math-safe ordered-comparison NaN/Inf stripping + hue-preserving HDR peak cap.
fn clampSolarCoronaHdr(rgb: vec3<f32>, hdrCap: f32) -> vec3<f32> {
  let cap = select(0.0, min(hdrCap, 64.0), hdrCap >= 0.0);
  let nonNeg = select(vec3<f32>(0.0), rgb, rgb >= vec3<f32>(0.0));
  let safe = min(nonNeg, vec3<f32>(1e20));
  let peak = max(safe.r, max(safe.g, safe.b));
  let scale = select(1.0, cap / max(peak, 1e-6), peak > cap);
  return safe * scale;
}

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> VOut {
  let b = sc.quadBounds;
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
  // Retain vertex depthTex reference to avoid Metal 3 Early-Z scheduling stall on ro-depth.
  let depthDims = textureDimensions(depthTex, 0);
  let depthTexMissing = (depthDims.x | depthDims.y) == 0u;
  out.pos = vec4<f32>(x, y, select(0.0, 2.0, depthTexMissing), 1.0);
  out.ndc = vec2<f32>(x, y);
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let tanHalf = sc.camForward.w;
  let aspect = sc.camRight.w;
  let rawDir = sc.camForward.xyz
    + sc.camRight.xyz * (in.ndc.x * aspect * tanHalf)
    + sc.camUp.xyz * (in.ndc.y * tanHalf);
  let len2 = dot(rawDir, rawDir);
  if (len2 <= 1e-8) {
    return vec4<f32>(0.0);
  }
  let rd = rawDir * inverseSqrt(len2);

  // Fast horizon & outer-corona angular early-out BEFORE sampling depthTex.
  if (rd.z < -0.02) {
    return vec4<f32>(0.0);
  }
  let sunDir = sc.sunDirAndDisc.xyz;
  let cosAng = dot(rd, sunDir);
  if (cosAng < SC_OUTER_COS_MIN) {
    return vec4<f32>(0.0);
  }

  // Strictly open-sky reversed-Z depth gate: hardware Early-Z handles readOnlyDepth when SC_HW_DEPTH is true.
  if (!SC_HW_DEPTH) {
    let dims = vec2<i32>(textureDimensions(depthTex, 0));
    if (dims.x <= 0 || dims.y <= 0) {
      return vec4<f32>(0.0);
    }
    let px = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0), dims - vec2<i32>(1));
    let sceneDepth = textureLoad(depthTex, px, 0);
    if (sceneDepth > 1e-6) {
      return vec4<f32>(0.0);
    }
  }

  // Project onto orthonormal solar equatorial/polar frame without atan2/asin.
  let delta = rd - sunDir * cosAng;
  let eq = dot(delta, sc.sunEqRightAndTotal.xyz);
  let pol = dot(delta, sc.sunPolarUpAndDiamond.xyz);
  let r = sqrt(eq * eq + pol * pol);
  let discR = max(sc.sunDirAndDisc.w, 0.005);
  let rNorm = r / discR;

  // Smooth shadow-square occultation disc interior mask (dark eclipsed core, crisp limb at rNorm ~ 1.0).
  let outerFade = 1.0 - smoothstep(0.9681, 0.996, 1.0 - (1.0 - cosAng));
  let outerMask = smoothstep(SC_OUTER_COS_MIN, 0.982, cosAng);
  let limbMask = smoothstep(0.92, 1.04, rNorm);
  if (limbMask <= 0.002 || outerMask <= 0.002) {
    return vec4<f32>(0.0);
  }

  // Unit polar angle harmonics (ca = cos(theta), sa = sin(theta)) using purely algebraic products.
  let invR = 1.0 / max(r, 1e-6);
  let ca = eq * invR;
  let sa = pol * invR;
  let ca2 = ca * ca;
  let sa2 = sa * sa;
  let cos2a = 2.0 * ca2 - 1.0;
  let sin2a = 2.0 * sa * ca;
  let cos4a = 2.0 * cos2a * cos2a - 1.0;
  let sin3a = sa * (3.0 - 4.0 * sa2);
  let cos3a = ca * (4.0 * ca2 - 3.0);

  let d = max(rNorm - 1.0, 0.0);
  let animT = sc.camUp.w;

  // Slow, serene coronal plasma shimmer (strictly 0 motion under reducedMotion).
  let plasmaBreath = 0.92 + 0.08 * sin(animT * 0.45 + cos2a * 2.1 - d * 0.65);

  // 1) Pearly-ivory inner K-corona halo (algebraic inverse radial decay, zero power calls).
  let innerHalo = 1.0 / (1.0 + 1.55 * d + 1.95 * d * d);

  // 2) Sweeping equatorial helmet-streamers (extending ~8-10 solar radii along magnetic equator).
  let eqFocus = ca2 * ca2;
  let streamerPinch = 1.0 / (1.0 + (sa2 * (2.4 + d * 1.65)));
  let streamerRayA = 0.65 + 0.35 * sin(cos3a * 2.4 + sin2a * 1.9 + animT * 0.22);
  let streamerRayB = 0.72 + 0.28 * cos(cos4a * 2.1 - sin3a * 1.6 - animT * 0.16);
  let eqDecay = 1.0 / (1.0 + 0.32 * d + 0.085 * d * d);
  let helmetStreamers = eqDecay * (0.42 * eqFocus + 0.58 * streamerPinch) * streamerRayA * streamerRayB;

  // 3) Delicate polar magnetic plumes (fine fan rays near poles fading by ~3.5 solar radii).
  let polarMask = sa2 * sa2;
  let polarDecay = 1.0 / (1.0 + 0.95 * d + 0.55 * d * d);
  let polarBrush = 0.55 + 0.45 * sin(ca * 18.0 + animT * 0.30);
  let polarPlumes = polarMask * polarDecay * polarBrush * 0.46;

  let totality = clamp(select(0.0, sc.sunEqRightAndTotal.w, sc.sunEqRightAndTotal.w >= 0.0), 0.0, 4.0);
  let coronaIntensity = (innerHalo * 0.78 + helmetStreamers * 0.66 + polarPlumes) * plasmaBreath * totality;

  // Pearly-ivory corona blended softly with star color tint.
  let starTint = min(select(vec3<f32>(0.0), sc.starTintAndCap.xyz, sc.starTintAndCap.xyz >= vec3<f32>(0.0)), vec3<f32>(4.0));
  let pearlColor = mix(vec3<f32>(0.93, 0.96, 1.0), starTint, 0.32);
  let outerCool = vec3<f32>(0.76, 0.86, 1.0);
  let coronaColor = mix(pearlColor, outerCool, smoothstep(1.2, 6.5, rNorm) * 0.45);

  // 4) Subtle ruby-rose chromospheric rim hugging the eclipsed limb (rNorm in 0.96..1.42).
  let diamondStrength = clamp(select(0.0, sc.sunPolarUpAndDiamond.w, sc.sunPolarUpAndDiamond.w >= 0.0), 0.0, 4.0);
  let chromoEnv = smoothstep(0.94, 1.03, rNorm) * (1.0 - smoothstep(1.06, 1.48, rNorm));
  let chromoProm = 0.55 + 0.45 * sin(cos3a * 3.8 + sin2a * 4.2 + 0.7);
  let chromoRgb = vec3<f32>(1.0, 0.28, 0.42) * chromoEnv * chromoProm * (0.32 * totality + 0.48 * diamondStrength);

  // 5) Grazing-contact Diamond-Ring flare bead + subtle gold diffraction cross on solar limb.
  var diamondRgb = vec3<f32>(0.0);
  if (diamondStrength > 0.002) {
    // Contact bead positioned at limb (ca = 0.866, sa = 0.5 -> +30 deg above solar equator).
    let beadEq = eq / discR - 0.866;
    let beadPol = pol / discR - 0.5;
    let beadD2 = beadEq * beadEq + beadPol * beadPol;
    let beadCore = 1.0 / (1.0 + 18.0 * beadD2 + 42.0 * beadD2 * beadD2);
    // Subtle 4-way optical diamond-ring diffraction flare around the contact bead.
    let spikeA = 1.0 / (1.0 + 36.0 * beadEq * beadEq + 2.2 * beadPol * beadPol);
    let spikeB = 1.0 / (1.0 + 2.2 * beadEq * beadEq + 36.0 * beadPol * beadPol);
    let beadGlow = (beadCore * 1.15 + (spikeA + spikeB) * 0.28) * diamondStrength;
    diamondRgb = mix(vec3<f32>(1.0, 0.86, 0.58), vec3<f32>(1.0, 0.97, 0.92), clamp(beadCore, 0.0, 1.0)) * beadGlow;
  }

  let horizonVis = smoothstep(-0.02, 0.06, rd.z);
  let rawRgb = (coronaColor * coronaIntensity + chromoRgb + diamondRgb) * limbMask * outerMask * horizonVis * (0.85 + 0.15 * outerFade);

  // Strict WCAG-calm hue-preserving HDR clamp <= 0.45.
  let hdrCap = sc.starTintAndCap.w;
  let clamped = scvec3(clampSolarCoronaHdr(rawRgb, hdrCap));
  return vec4<f32>(vec3<f32>(clamped), 0.0);
}
