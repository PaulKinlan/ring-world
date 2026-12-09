// Physical 22-degree atmospheric ice-crystal halo & twin sundogs (parhelia) shader
// (`?flags=ice-halo`, order 267).
// Prepended by `pass.ts` via `composeWgsl` with conditional f16/f32 type aliases
// (`ihf16`, `ihv2`, `ihv3`, `ihv4`).
//
// Phase-3 Metal 3 architecture:
// - Hollow 3D tangent-plane 24-segment annulus strip (`50` vertices, `triangle-strip`, 0 vertex
//   buffers) where every vertex lies on `dot(ringDir, sunDir) == 1.0` at exact reversed-Z sky
//   clear depth `z = 0.0` (`0.0 / w == 0.0` for all `w > 0`; hardware clipper handles `w <= 0`
//   on oblique grazing angles cleanly). Eliminates the entire inner <19.1 deg dark solar core
//   and outer >29.5..36.9 deg empty sky before rasterization!
// - `phi`-flared outer profile keeps top/bottom circular halo tight at `cos = 0.870` (~29.5 deg)
//   and flares out strictly on horizontal parhelic flanks when twin sundogs are active.
// - Pre-`inverseSqrt` `len2` & horizon early-out, flat `parRightAndFlag` from VS, single-op
//   Metal 3 `exp2` Gaussian constants, early sundog spatial gate, and conditional `shader-f16`
//   color math (`f32` ray/angular precision preserved; zero `pow()`, derivatives, or `discard`).

struct IceHaloUniforms {
  // xyz: camera forward unit vector, w: tan(fovY / 2)
  camForward: vec4<f32>,
  // xyz: camera right unit vector, w: viewport aspect ratio
  camRight: vec4<f32>,
  // xyz: camera up unit vector, w: timeS (strictly 0 when reducedMotion)
  camUp: vec4<f32>,
  // xyz: unit direction toward sun, w: sunVisible [0, 1]
  sunDirAndVis: vec4<f32>,
  // x: haloStrength, y: sundogStrength, z: parhelionCos, w: reducedMotion (0 or 1)
  params: vec4<f32>,
  // xyz: star/sun tint RGB, w: WCAG-calm max HDR radiance cap (<= 0.35)
  sunTint: vec4<f32>,
};

@group(0) @binding(0) var<uniform> ih: IceHaloUniforms;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  // Perspective-interpolated point on the tangent plane dot(rayDir, sunDir) == 1.0.
  @location(0) rayDir: vec3<f32>,
  // xyz: unit horizontal parhelic-right axis perpendicular to sunDir; w: hasHoriz (0 or 1).
  @location(1) @interpolate(flat) parRightAndFlag: vec4<f32>,
};

// Per-channel cosine centers for hexagonal ice-crystal minimum deviation (inner red -> outer blue):
// red ~21.54 deg (cos 0.9302), green ~21.84 deg (cos 0.9281), blue ~22.26 deg (cos 0.9254).
const IH_COS_R: f32 = 0.9302;
const IH_COS_G: f32 = 0.9281;
const IH_COS_B: f32 = 0.9254;
const IH_INNER_CUTOFF_COS: f32 = 0.9345; // ~20.85 deg: sharp inner dark sky boundary

// Hollow tangent-plane 24-gon annulus constants (50 triangle-strip vertices).
const IH_ANNULUS_SEGS: u32 = 24u;
const IH_TWO_PI_OVER_N: f32 = 0.2617993878; // 2*pi / 24
const IH_COS_HALF_STEP: f32 = 0.9914448614; // cos(pi / 24)
// tan(acos(0.946)) -> chord midpoint stays strictly inside cos > 0.946 > 0.945 (0 clipped pixels).
const IH_TAN_IN: f32 = 0.34267085;

// Precomputed -0.5 * LOG2E / (sigma^2) for single-instruction Metal 3 exp2().
const IH_K_HR_IN: f32 = -55659.5308985;
const IH_K_HR_OUT: f32 = -5961.5497557;
const IH_K_HG_IN: f32 = -49954.8144352;
const IH_K_HG_OUT: f32 = -5180.6055763;
const IH_K_HB_IN: f32 = -45084.2200278;
const IH_K_HB_OUT: f32 = -4402.7558621;
const IH_K_SR_IN: f32 = -80149.7244938;
const IH_K_SR_OUT: f32 = -3430.9037833;
const IH_K_SG_IN: f32 = -70444.0937934;
const IH_K_SG_OUT: f32 = -2355.4204749;
const IH_K_SB_IN: f32 = -62400.3045367;
const IH_K_SB_OUT: f32 = -1490.3874389;
const IH_K_VBAND: f32 = -556.5953090;

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> VOut {
  let sunDir = ih.sunDirAndVis.xyz;
  let sunHorizLen2 = dot(sunDir.xy, sunDir.xy);
  let hasHoriz = sunHorizLen2 > 1e-4;
  let sunHoriz = select(
    vec2<f32>(1.0, 0.0),
    sunDir.xy * inverseSqrt(max(sunHorizLen2, 1e-8)),
    hasHoriz,
  );
  let parRight = vec3<f32>(-sunHoriz.y, sunHoriz.x, 0.0);

  // Exact orthonormal basis (uAxis, vAxis) around sunDir (zero pole degeneracy).
  let vRaw = cross(sunDir, parRight);
  let vLen2 = dot(vRaw, vRaw);
  let vAxis = select(
    vec3<f32>(1.0, 0.0, 0.0),
    vRaw * inverseSqrt(max(vLen2, 1e-12)),
    vLen2 > 1e-12,
  );
  let uAxis = cross(vAxis, sunDir);

  let seg = vid >> 1u;
  let wrappedSeg = select(seg, 0u, seg >= IH_ANNULUS_SEGS);
  let isOuter = (vid & 1u) == 1u;
  let phi = f32(wrappedSeg) * IH_TWO_PI_OVER_N;
  let cosPhi = cos(phi);
  let sinPhi = sin(phi);

  // Top & bottom of the 22-deg ring vanish by cos = 0.870 (~29.5 deg); outer parhelic wings
  // exist strictly near the solar elevation band when twin sundogs are active.
  let dogsActive = ih.params.y > 0.004 && hasHoriz;
  let dogCos = clamp(min(0.838, ih.params.z - 0.092), 0.799, 0.838);
  let elevWing = vAxis.z * sinPhi * 0.56 - sunDir.z * 0.18;
  let onFlank = dogsActive && abs(cosPhi) > 0.34 && abs(elevWing) < 0.34;
  let cosTarget = select(0.870, dogCos, onFlank);

  // Circumscribe polygon chords around cosTarget so midpoints cover >= cosTarget cleanly.
  let tanTarget = sqrt(max(1.0 - cosTarget * cosTarget, 0.0)) / cosTarget;
  let tanVert = tanTarget / IH_COS_HALF_STEP;
  let tanR = select(IH_TAN_IN, tanVert, isOuter);
  let ringDir = sunDir + (uAxis * cosPhi + vAxis * sinPhi) * tanR;

  let invTan = 1.0 / max(ih.camForward.w, 1e-4);
  let invAspectTan = invTan / max(ih.camRight.w, 1e-4);
  var out: VOut;
  // Exact reversed-Z sky clear depth z = 0.0 for hardware early-Z rejection on all foreground pixels.
  out.pos = vec4<f32>(
    dot(ringDir, ih.camRight.xyz) * invAspectTan,
    dot(ringDir, ih.camUp.xyz) * invTan,
    0.0,
    dot(ringDir, ih.camForward.xyz),
  );
  out.rayDir = ringDir;
  out.parRightAndFlag = vec4<f32>(parRight, select(0.0, 1.0, hasHoriz));
  return out;
}

// Asymmetric Gaussian ring profile in f32 cosine space via native Metal 3 exp2().
fn ihBandProfile(cosAngle: f32, cosCenter: f32, kInner: f32, kOuter: f32) -> ihf16 {
  let d = cosAngle - cosCenter;
  let k = select(kOuter, kInner, d > 0.0);
  return ihf16(exp2(d * d * k));
}

// Gentle high-altitude ice-cirrus veil modulation (0-drift when reducedMotion freezes timeS = 0).
fn ihCirrusVeil(rd: vec3<f32>, timeS: f32) -> ihf16 {
  let drift = timeS * 0.018;
  let invZ = 1.0 / max(rd.z + 0.28, 0.28);
  let skyP = rd.xy * invZ;
  let w1 = ihf16(sin(skyP.x * 2.1 + skyP.y * 1.3 + drift));
  let w2 = ihf16(cos(skyP.x * 4.7 - skyP.y * 3.1 - drift * 0.65));
  return ihf16(0.80) + ihf16(0.13) * w1 + ihf16(0.07) * w2;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  // Tangent-plane invariant: dot(in.rayDir, sunDir) == 1.0 => len2 == 1 / cosAngle^2.
  // Reject outside cosAngle in [0.80, 0.945] (len2 in [1.11979, 1.5625]) or strictly below horizon
  // BEFORE inverseSqrt().
  let len2 = dot(in.rayDir, in.rayDir);
  if (len2 > 1.5625 || len2 < 1.11979 || in.rayDir.z <= -0.025) {
    return vec4<f32>(0.0);
  }
  let invLen = inverseSqrt(len2);
  let rd = in.rayDir * invLen;

  // Sky-above-horizon envelope: smoothly fades near horizon so halo never bleeds below ground plane.
  let horizonFade = ihf16(smoothstep(-0.02, 0.06, rd.z));
  if (horizonFade <= ihf16(0.001)) {
    return vec4<f32>(0.0);
  }

  let cosAngle = invLen;
  let sunDir = ih.sunDirAndVis.xyz;

  // Authentic dark inner sky inside minimum deviation (~21.5 deg): smooth cutoff inside IH_INNER_CUTOFF_COS.
  let innerDarkMask = ihf16(1.0 - smoothstep(0.9308, IH_INNER_CUTOFF_COS, cosAngle));

  // 1. 22-degree circular ice-crystal halo with inner-red -> pearl -> outer-blue dispersion.
  let haloStrength = ihf16(ih.params.x);
  let hR = ihBandProfile(cosAngle, IH_COS_R, IH_K_HR_IN, IH_K_HR_OUT);
  let hG = ihBandProfile(cosAngle, IH_COS_G, IH_K_HG_IN, IH_K_HG_OUT);
  let hB = ihBandProfile(cosAngle, IH_COS_B, IH_K_HB_IN, IH_K_HB_OUT);
  let haloDispersion = ihv3(hR * ihf16(1.12), hG * ihf16(0.96), hB * ihf16(0.88)) * innerDarkMask;

  // Subtle upper/lower tangent-arc brightening at top & bottom of the 22-deg ring.
  let hasHoriz = in.parRightAndFlag.w > 0.5;
  let sideDot = abs(dot(rd.xy, in.parRightAndFlag.xy));
  let dElev = rd.z - sunDir.z;
  let tangentBoost = ihf16(1.0)
    + ihf16(0.16)
      * ihf16(1.0 - smoothstep(0.08, 0.28, sideDot))
      * ihf16(smoothstep(0.18, 0.36, abs(dElev)));
  let haloRgb = haloDispersion * (haloStrength * ihf16(0.19) * tangentBoost);

  // 2. Twin horizontal sundogs (parhelia) flanking the sun at the sun's altitude.
  // Spatial gate skips 4 exp2() calls + 3 smoothsteps across ~85% of ring pixels where sundog == 0.
  let sundogStrength = ih.params.y;
  var sundogRgb = ihv3(ihf16(0.0));
  if (sundogStrength > 0.004 && hasHoriz && sideDot > 0.22 && abs(dElev) < 0.165) {
    let parCos = ih.params.z;
    let vBand = ihf16(exp2(dElev * dElev * IH_K_VBAND));
    let flankMask = ihf16(smoothstep(0.22, 0.34, sideDot));
    let parInnerCut = ihf16(1.0 - smoothstep(parCos + 0.0035, parCos + 0.0095, cosAngle));

    let sR = ihBandProfile(cosAngle, parCos + 0.0022, IH_K_SR_IN, IH_K_SR_OUT);
    let sG = ihBandProfile(cosAngle, parCos, IH_K_SG_IN, IH_K_SG_OUT);
    let sB = ihBandProfile(cosAngle, parCos - 0.0026, IH_K_SB_IN, IH_K_SB_OUT);
    let tailMask = ihf16(
      (1.0 - smoothstep(parCos - 0.008, parCos + 0.001, cosAngle)) * smoothstep(0.84, 0.91, cosAngle),
    );
    let tail = ihv3(ihf16(0.88), ihf16(0.94), ihf16(1.00)) * (tailMask * ihf16(0.16));

    let dogDispersion = ihv3(sR * ihf16(1.25), sG * ihf16(1.02), sB * ihf16(0.90)) * parInnerCut + tail;
    sundogRgb = dogDispersion * (vBand * flankMask * ihf16(sundogStrength * 0.24));
  }

  let cirrus = ihCirrusVeil(rd, ih.camUp.w);
  let rawRgb = (haloRgb + sundogRgb) * ihv3(ih.sunTint.rgb) * (cirrus * horizonFade);
  let capped = min(rawRgb, ihv3(ihf16(ih.sunTint.w)));
  return vec4<f32>(vec3<f32>(capped), 0.0);
}
