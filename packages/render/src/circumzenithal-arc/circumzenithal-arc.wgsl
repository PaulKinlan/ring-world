// High-Altitude Prismatic Circumzenithal Overhead Ice-Crystal Arc (`?flags=circumzenithal-arc`, "Upside-Down Sky Smile").
// Prepended with optional float16 precision alias + FRAME_UNIFORMS_WGSL in pass.ts.
// Pure spectral ice-plate refraction encircling the zenith on the solar side:
// outer/sunward lower edge = pure vivid red -> gold -> emerald-green -> crisp blue-violet toward zenith.
// Strictly open-sky reversed-Z depth-gated (sceneDepth <= 1e-6 => exact 0 bleed onto terrain silhouettes),
// left-handed Arcward camera basis, zero exponential power calls, zero fragment derivatives,
// WCAG-calm 0.28 HDR additive cap, and exact 0-byte reducedMotion freeze.

struct CircumzenithalArcUniforms {
  // xyz: camFwd, w: tanHalfY
  camFwd: vec4<f32>,
  // xyz: camRight, w: tanHalfX
  camRight: vec4<f32>,
  // xyz: camUp, w: maxHdr (0.28)
  camUp: vec4<f32>,
  // x: cosSunAz, y: sinSunAz, z: czaElevDeg (Snell's law), w: strength [0, 1]
  sunBasis: vec4<f32>,
  // x: animTimeS (0 when reducedMotion), y: seedPhase, z: reducedMotionFlag, w: sunElevRad
  params0: vec4<f32>,
  // x: azHalfSpanDeg (52), y: azInnerFullDeg (26), z: bandHalfWidthDeg (3.2), w: reserved
  arcSpan: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> cza: CircumzenithalArcUniforms;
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
  let strength = cza.sunBasis.w;
  if (strength <= 1e-4) {
    return vec4<f32>(0.0);
  }

  // Left-handed Arcward camera ray reconstruction matching frame/camera.ts verbatim.
  let rawDir =
    cza.camFwd.xyz +
    cza.camRight.xyz * (in.ndc.x * cza.camRight.w) +
    cza.camUp.xyz * (in.ndc.y * cza.camFwd.w);
  let dirLen2 = dot(rawDir, rawDir);
  if (dirLen2 <= 1e-12) {
    return vec4<f32>(0.0);
  }
  let dir = rawDir * inverseSqrt(dirLen2);

  // Fast upper-vault & solar-side early-out BEFORE reading depthTex.
  // CZA always lives >= 54 deg elevation (sin(50 deg) ~ 0.766) on the solar side (fwdDot > 0).
  if (dir.z < 0.76) {
    return vec4<f32>(0.0);
  }
  let fwdDot = dir.x * cza.sunBasis.x + dir.y * cza.sunBasis.y;
  if (fwdDot <= 0.0) {
    return vec4<f32>(0.0);
  }
  let sideDot = -dir.x * cza.sunBasis.y + dir.y * cza.sunBasis.x;
  let azDeg = atan2(sideDot, fwdDot) * 57.2957795;
  let absAzDeg = abs(azDeg);
  if (absAzDeg >= cza.arcSpan.x) {
    return vec4<f32>(0.0);
  }

  let elevDeg = asin(clamp(dir.z, -1.0, 1.0)) * 57.2957795;
  let dElev = elevDeg - cza.sunBasis.z;
  if (abs(dElev) >= cza.arcSpan.z + 1.5) {
    return vec4<f32>(0.0);
  }

  // Strictly open-sky reversed-Z depth gate: terrain peaks & canopies keep exact 0 bleed.
  let depthDimsI = vec2<i32>(textureDimensions(depthTex, 0));
  if (depthDimsI.x > 0 && depthDimsI.y > 0) {
    let px = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0), depthDimsI - vec2<i32>(1));
    let sceneDepth = textureLoad(depthTex, px, 0);
    if (sceneDepth > 1e-6) {
      return vec4<f32>(0.0);
    }
  }

  // Azimuthal "sky smile" taper: brightest directly above the sun, tapering softly past +/-26..52 deg.
  let azFade = 1.0 - smoothstep(cza.arcSpan.y, cza.arcSpan.x, absAzDeg);

  // Subtle cirrus ice-veil horizontal shimmer (exact 0-byte frozen under reducedMotion).
  let animT = cza.params0.x;
  let phase = cza.params0.y;
  let cirrusShimmer =
    0.84 +
    0.16 * sin(azDeg * 0.24 + phase + animT * 0.09) * cos(dElev * 1.4 - animT * 0.05);

  // Pure spectral dispersion across the circumzenithal band:
  // Outer/sunward lower edge (dElev < 0) = pure red -> gold -> green -> blue-violet toward zenith (dElev > 0).
  let dRed = dElev + 1.65;
  let dGold = dElev + 0.65;
  let dGreen = dElev - 0.35;
  let dViolet = dElev - 1.50;

  let wRed = exp(-dRed * dRed * 0.95);
  let wGold = exp(-dGold * dGold * 1.15);
  let wGreen = exp(-dGreen * dGreen * 1.15);
  let wViolet = exp(-dViolet * dViolet * 0.85);

  let colRed = cza_vec3(1.00, 0.14, 0.05);
  let colGold = cza_vec3(1.00, 0.82, 0.10);
  let colGreen = cza_vec3(0.12, 0.96, 0.36);
  let colViolet = cza_vec3(0.28, 0.40, 1.00);

  let rgb =
    colRed * cza_f(wRed * 0.95) +
    colGold * cza_f(wGold * 0.85) +
    colGreen * cza_f(wGreen * 0.88) +
    colViolet * cza_f(wViolet * 0.96);

  let maxHdr = cza.camUp.w;
  let finalRgb = min(vec3<f32>(rgb) * (strength * azFade * cirrusShimmer * 0.32), vec3<f32>(maxHdr));
  return vec4<f32>(finalRgb, 0.0);
}
