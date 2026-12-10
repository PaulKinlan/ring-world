// Iridescent Stratospheric Mother-of-Pearl Wave Clouds (`?flags=nacreous-clouds`):
// Lenticular polar-stratospheric wave clouds (12..38 deg around solar azimuth, 6..28 deg elevation)
// with concentric Mie-diffraction pastel iridescence (pearl-gold core -> rose-magenta -> mint-cyan outer rim).
// Prepended with optional float16 precision alias + FRAME_UNIFORMS_WGSL in pass.ts.
// Strictly open-sky reversed-Z depth-gated (sceneDepth <= 1e-6 => 0 bleed onto terrain silhouettes),
// left-handed Arcward camera basis, zero exponential power calls, zero fragment derivatives,
// WCAG-calm 0.22 HDR additive cap, and exact 0-byte reducedMotion freeze.

// Compile-time specialization: `true` on read-only-depth pipelines where hardware reversed-Z
// `depthCompare: 'greater-equal'` at `z = 1e-6` rejects terrain pixels via Early-Z.
override NC_HW_DEPTH: bool = false;

const NC_RAD_TO_DEG: f32 = 57.29577951308232;
// Precomputed tangents for default [12, 38] deg azimuth & [6, 28] deg elevation sector.
const NC_TAN_12: f32 = 0.21255656167002213;
const NC_TAN_38: f32 = 0.7812856265067174;
const NC_TAN2_6: f32 = 0.011046900246461594;
const NC_TAN2_28: f32 = 0.28271492440587584;

struct NacreousCloudsUniforms {
  // xyz: camFwd, w: tanHalfY
  camFwd: vec4<f32>,
  // xyz: camRight, w: tanHalfX
  camRight: vec4<f32>,
  // xyz: camUp, w: maxHdr (0.22)
  camUp: vec4<f32>,
  // x: cosSunAz, y: sinSunAz, z: sunElevRad, w: strength [0, 1]
  sunBasis: vec4<f32>,
  // x: animTimeS (0 when reducedMotion), y: seedPhase, z: reducedMotionFlag, w: iridescenceBoost
  params0: vec4<f32>,
  // x: minAzDeg (12), y: maxAzDeg (38), z: minElevDeg (6), w: maxElevDeg (28)
  sectorDeg: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> nc: NacreousCloudsUniforms;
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
  // Retain depthTex dimensions check across both variants to keep Metal 3 ro-depth scheduling clean.
  out.pos = vec4<f32>(ndc, select(0.0, 1e-6, NC_HW_DEPTH), 1.0);
  out.ndc = ndc;
  let depthDims = vec2<i32>(textureDimensions(depthTex, 0));
  if (depthDims.x <= 0 || depthDims.y <= 0) {
    out.pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
  }
  return out;
}

fn clampNacreousCloudsHdr(raw: vec3<f32>, maxHdr: f32) -> vec3<f32> {
  if (!(maxHdr > 0.0) || !(maxHdr <= 1e20)) {
    return vec3<f32>(0.0);
  }
  let safeR = select(0.0, raw.r, raw.r > 0.0 && raw.r <= 1e20);
  let safeG = select(0.0, raw.g, raw.g > 0.0 && raw.g <= 1e20);
  let safeB = select(0.0, raw.b, raw.b > 0.0 && raw.b <= 1e20);
  let safe = vec3<f32>(safeR, safeG, safeB);
  let peak = max(safe.r, max(safe.g, safe.b));
  return select(safe, safe * (maxHdr / max(peak, 1e-6)), peak > maxHdr);
}

// Evaluates a single smooth lenticular stratospheric wave cloud + its radial optical-depth coordinate.
// Returns vec2(density [0..1], radialCoord [0..1.4] where 0 = pearl-gold core, 0.55 = rose-magenta, 0.9 = mint-cyan rim).
fn ncLens(
  absAz: f32,
  elev: f32,
  centerAz: f32,
  centerElev: f32,
  halfAz: f32,
  halfElev: f32,
  tilt: f32,
  ripple: f32,
) -> vec2<f32> {
  let dx = (absAz - centerAz) / halfAz;
  let dy = (elev - centerElev - tilt * (absAz - centerAz)) / halfElev;
  // Smooth lenticular pinch narrows the cloud smoothly toward its leading & trailing wingtips.
  let wingPinch = 1.0 + 0.42 * dx * dx;
  let r2 = dx * dx + (dy * wingPinch) * (dy * wingPinch);
  // Outside r = 1.05 (`1.05^2 = 1.1025`), `1 - smoothstep(0.45, 1.05, r)` is identically 0.
  if (r2 >= 1.102499) {
    return vec2<f32>(0.0);
  }
  let r = sqrt(r2 + 1e-6);
  let baseDensity = (1.0 - smoothstep(0.45, 1.05, r)) * (0.82 + 0.18 * ripple);
  return vec2<f32>(max(baseDensity, 0.0), r);
}

// Concentric Mie-diffraction mother-of-pearl pastel palette:
// r in [0.00..0.38] -> pearl-gold core, [0.38..0.72] -> rose-magenta mid-ring, [0.72..1.05] -> mint-cyan outer rim.
fn ncIridescence(r: f32, shimmer: f32) -> nc_vec3 {
  let pearlGold = nc_vec3(nc_f(1.00), nc_f(0.88), nc_f(0.56));
  let roseMagenta = nc_vec3(nc_f(0.98), nc_f(0.42), nc_f(0.78));
  let mintCyan = nc_vec3(nc_f(0.32), nc_f(0.96), nc_f(0.84));

  let rMod = clamp(r + shimmer * 0.06, 0.0, 1.15);
  let wRose = smoothstep(0.24, 0.56, rMod);
  let wMint = smoothstep(0.62, 0.92, rMod);

  let c0 = mix(pearlGold, roseMagenta, nc_f(wRose));
  let c1 = mix(c0, mintCyan, nc_f(wMint));
  return c1;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let strength = nc.sunBasis.w;
  if (!(strength > 1e-4) || !(strength <= 1e20)) {
    return vec4<f32>(0.0);
  }

  // Left-handed Arcward camera ray reconstruction matching frame/camera.ts verbatim.
  let rawDir =
    nc.camFwd.xyz +
    nc.camRight.xyz * (in.ndc.x * nc.camRight.w) +
    nc.camUp.xyz * (in.ndc.y * nc.camFwd.w);
  if (rawDir.z <= 0.0) {
    return vec4<f32>(0.0);
  }
  let h2 = rawDir.x * rawDir.x + rawDir.y * rawDir.y;
  let rz2 = rawDir.z * rawDir.z;
  let fwd = rawDir.x * nc.sunBasis.x + rawDir.y * nc.sunBasis.y;
  if (fwd <= 0.0) {
    return vec4<f32>(0.0);
  }
  let sideRaw = -rawDir.x * nc.sunBasis.y + rawDir.y * nc.sunBasis.x;
  let sideAbs = abs(sideRaw);

  // Zero-trig tangent bounds reject out-of-sector sky pixels before depthTex/atan2/asin.
  let defaultSector =
    nc.sectorDeg.x == 12.0 &&
    nc.sectorDeg.y == 38.0 &&
    nc.sectorDeg.z == 6.0 &&
    nc.sectorDeg.w == 28.0;
  if (defaultSector) {
    if (rz2 <= h2 * NC_TAN2_6 || rz2 >= h2 * NC_TAN2_28) {
      return vec4<f32>(0.0);
    }
    if (sideAbs <= fwd * NC_TAN_12 || sideAbs >= fwd * NC_TAN_38) {
      return vec4<f32>(0.0);
    }
  } else {
    let dirLen2Alt = h2 + rz2;
    if (!(dirLen2Alt > 1e-12) || !(dirLen2Alt <= 1e20)) {
      return vec4<f32>(0.0);
    }
    let dirAlt = rawDir * inverseSqrt(dirLen2Alt);
    if (dirAlt.z <= 0.085 || dirAlt.z >= 0.495 || (dirAlt.x * nc.sunBasis.x + dirAlt.y * nc.sunBasis.y) <= 0.68) {
      return vec4<f32>(0.0);
    }
  }

  // Strictly open-sky reversed-Z depth gate (hardware Early-Z when NC_HW_DEPTH=true,
  // or software depthTex read fallback when depthless).
  if (!NC_HW_DEPTH) {
    let depthDimsI = vec2<i32>(textureDimensions(depthTex, 0));
    if (depthDimsI.x > 0 && depthDimsI.y > 0) {
      let px = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0), depthDimsI - vec2<i32>(1));
      let sceneDepth = textureLoad(depthTex, px, 0);
      if (sceneDepth > 1e-6) {
        return vec4<f32>(0.0);
      }
    }
  }

  let dirLen2 = h2 + rz2;
  if (!(dirLen2 > 1e-12) || !(dirLen2 <= 1e20)) {
    return vec4<f32>(0.0);
  }

  var absAzDeg = 0.0;
  var elevDeg = 0.0;
  if (defaultSector) {
    // Minimax polynomials valid on |sideAbs/fwd| in [0.21, 0.78] and sin(elev) in [0.10, 0.47] (< 1e-5 rad error).
    let uAt = sideAbs / fwd;
    let uAt2 = uAt * uAt;
    absAzDeg = (uAt * (0.9998660 + uAt2 * (-0.3302995 + uAt2 * (0.1801410 + uAt2 * (-0.0851330 + uAt2 * 0.0208351))))) * NC_RAD_TO_DEG;
    let sAs = rawDir.z * inverseSqrt(dirLen2);
    let sAs2 = sAs * sAs;
    elevDeg = (sAs * (1.0 + sAs2 * (0.1666667 + sAs2 * (0.0750000 + sAs2 * (0.0446429 + sAs2 * 0.0303819))))) * NC_RAD_TO_DEG;
  } else {
    absAzDeg = atan2(sideAbs, fwd) * NC_RAD_TO_DEG;
    elevDeg = asin(clamp(rawDir.z * inverseSqrt(dirLen2), -1.0, 1.0)) * NC_RAD_TO_DEG;
  }

  let azEnv =
    smoothstep(nc.sectorDeg.x, nc.sectorDeg.x + 3.0, absAzDeg) *
    (1.0 - smoothstep(nc.sectorDeg.y - 3.5, nc.sectorDeg.y, absAzDeg));
  let elevEnv =
    smoothstep(nc.sectorDeg.z, nc.sectorDeg.z + 2.5, elevDeg) *
    (1.0 - smoothstep(nc.sectorDeg.w - 3.0, nc.sectorDeg.w, elevDeg));
  let sectorMask = azEnv * elevEnv;
  if (sectorMask <= 1e-4) {
    return vec4<f32>(0.0);
  }

  // Gentle stratospheric wave drift & silk striations (exact 0-byte frozen under reducedMotion).
  let animT = nc.params0.x;
  let phase = nc.params0.y;
  let flankSign = select(-1.0, 1.0, sideRaw >= 0.0);
  let wave1 = sin(absAzDeg * 0.42 + elevDeg * 0.55 + phase * 0.5 + animT * 0.06);
  let wave2 = cos(absAzDeg * 0.78 - elevDeg * 0.92 - phase * 0.35 + animT * 0.045);
  let ripple = 0.5 + 0.5 * (0.62 * wave1 + 0.38 * wave2);

  // Subtle asymmetric flank shift so left/right twilight wings look organically natural, not mirrored.
  let flankAzShift = flankSign * 1.1;
  let flankElevShift = flankSign * 0.7;

  // Three overlapping lenticular stratospheric mother-of-pearl decks:
  // Deck A: primary mid-stratosphere mother-of-pearl lens
  let lensA = ncLens(
    absAzDeg,
    elevDeg,
    22.5 + flankAzShift,
    15.5 + flankElevShift,
    9.2,
    4.0,
    0.12,
    ripple,
  );
  // Deck B: upper sheared lenticular wave
  let lensB = ncLens(
    absAzDeg,
    elevDeg,
    29.0 - flankAzShift * 0.7,
    21.8 - flankElevShift * 0.6,
    7.8,
    3.1,
    -0.08,
    1.0 - ripple * 0.7,
  );
  // Deck C: lower golden-pink horizon wave ribbon
  let lensC = ncLens(
    absAzDeg,
    elevDeg,
    17.5 - flankAzShift * 0.5,
    10.4 + flankElevShift * 0.4,
    5.8,
    2.4,
    0.06,
    ripple,
  );

  let shimmer = wave2 * 0.5 + wave1 * 0.5;
  var colSum = nc_vec3(nc_f(0.0));
  if (lensA.x > 0.0) {
    colSum += ncIridescence(lensA.y, shimmer) * nc_f(lensA.x * 0.92);
  }
  if (lensB.x > 0.0) {
    colSum += ncIridescence(lensB.y, -shimmer) * nc_f(lensB.x * 0.72);
  }
  if (lensC.x > 0.0) {
    colSum += ncIridescence(lensC.y * 0.92, shimmer * 0.7) * nc_f(lensC.x * 0.64);
  }

  // Warm solar-horizon backlight tint (slightly warmer when sun is just below the horizon).
  let lowSun = 1.0 - smoothstep(-0.04, 0.16, nc.sunBasis.z);
  let tint = nc_vec3(
    nc_f(1.0 + 0.10 * lowSun),
    nc_f(0.96 + 0.04 * lowSun),
    nc_f(0.92 - 0.06 * lowSun),
  );

  let rgb = colSum * tint;
  let finalRgb = clampNacreousCloudsHdr(vec3<f32>(rgb) * (strength * sectorMask * 0.24), nc.camUp.w);
  return vec4<f32>(finalRgb, 0.0);
}
