// Iridescent Stratospheric Mother-of-Pearl Wave Clouds (`?flags=nacreous-clouds`):
// Lenticular polar-stratospheric wave clouds (12..38 deg around solar azimuth, 6..28 deg elevation)
// with concentric Mie-diffraction pastel iridescence (pearl-gold core -> rose-magenta -> mint-cyan outer rim).
// Prepended with optional float16 precision alias + FRAME_UNIFORMS_WGSL in pass.ts.
// Strictly open-sky reversed-Z depth-gated (sceneDepth <= 1e-6 => 0 bleed onto terrain silhouettes),
// left-handed Arcward camera basis, zero exponential power calls, zero fragment derivatives,
// WCAG-calm 0.22 HDR additive cap, and exact 0-byte reducedMotion freeze.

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

override NC_HW_DEPTH: bool = false;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) rawDir: vec3<f32>,
  @location(1) @interpolate(flat) tint: nc_vec3,
  @location(2) @interpolate(flat) sideSign: f32,
};

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> VOut {
  let depthDims = textureDimensions(depthTex, 0);
  let depthTexMissing = (depthDims.x | depthDims.y) == 0u;
  let wingIdx = vid / 6u;
  let corner = vid % 6u;
  let signSide = select(1.0, -1.0, wingIdx == 1u);

  var out: VOut;
  let lowSun = 1.0 - smoothstep(-0.04, 0.16, nc.sunBasis.z);
  out.tint = nc_vec3(
    nc_f(1.0 + 0.10 * lowSun),
    nc_f(0.96 + 0.04 * lowSun),
    nc_f(0.92 - 0.06 * lowSun),
  );
  out.sideSign = signSide;

  if (depthTexMissing || nc.sunBasis.w <= 1e-4) {
    out.pos = vec4<f32>(0.0, 0.0, 2.0, 1.0);
    out.rawDir = nc.camFwd.xyz;
    return out;
  }

  let minAz = (nc.sectorDeg.x - 0.8) * 0.0174532925;
  let maxAz = (nc.sectorDeg.y + 0.8) * 0.0174532925;
  let minEl = (nc.sectorDeg.z - 0.8) * 0.0174532925;
  let maxEl = (nc.sectorDeg.w + 0.8) * 0.0174532925;

  var mnX = 2.0;
  var mxX = -2.0;
  var mnY = 2.0;
  var mxY = -2.0;
  var anyBehind = false;
  var allBehind = true;
  let invTanY = 1.0 / max(1e-4, nc.camFwd.w);
  let invTanX = 1.0 / max(1e-4, nc.camRight.w);

  for (var i = 0u; i < 4u; i = i + 1u) {
    let azOff = mix(minAz, maxAz, f32(i) / 3.0) * signSide;
    let cAz = cos(azOff);
    let sAz = sin(azOff);
    let horiz = vec2<f32>(
      nc.sunBasis.x * cAz - nc.sunBasis.y * sAz,
      nc.sunBasis.x * sAz + nc.sunBasis.y * cAz,
    );
    for (var j = 0u; j < 4u; j = j + 1u) {
      let el = mix(minEl, maxEl, f32(j) / 3.0);
      let d = vec3<f32>(horiz * cos(el), sin(el));
      let f = dot(d, nc.camFwd.xyz);
      if (f > -0.1) {
        allBehind = false;
      }
      if (f <= 0.12) {
        anyBehind = true;
      } else {
        let xN = (dot(d, nc.camRight.xyz) / f) * invTanX;
        let yN = (dot(d, nc.camUp.xyz) / f) * invTanY;
        mnX = min(mnX, xN);
        mxX = max(mxX, xN);
        mnY = min(mnY, yN);
        mxY = max(mxY, yN);
      }
    }
  }

  if (allBehind || (!anyBehind && (mnX > 1.06 || mxX < -1.06 || mnY > 1.06 || mxY < -1.06))) {
    out.pos = vec4<f32>(0.0, 0.0, 2.0, 1.0);
    out.rawDir = nc.camFwd.xyz;
    return out;
  }
  if (anyBehind) {
    mnX = -1.0;
    mxX = 1.0;
    mnY = -1.0;
    mxY = 1.0;
  } else {
    mnX = clamp(mnX - 0.06, -1.0, 1.0);
    mxX = clamp(mxX + 0.06, -1.0, 1.0);
    mnY = clamp(mnY - 0.06, -1.0, 1.0);
    mxY = clamp(mxY + 0.06, -1.0, 1.0);
  }
  var sx = mnX;
  var sy = mnY;
  if (corner == 1u) {
    sx = mxX;
    sy = mnY;
  } else if (corner == 2u || corner == 4u) {
    sx = mxX;
    sy = mxY;
  } else if (corner == 5u) {
    sx = mnX;
    sy = mxY;
  }
  let ndc = vec2<f32>(sx, sy);
  out.pos = vec4<f32>(ndc, 0.0, 1.0);
  out.rawDir =
    nc.camFwd.xyz +
    nc.camRight.xyz * (ndc.x * nc.camRight.w) +
    nc.camUp.xyz * (ndc.y * nc.camFwd.w);
  return out;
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
  let r = sqrt(r2 + 1e-6);
  let baseDensity = (1.0 - smoothstep(0.45, 1.05, r)) * (0.82 + 0.18 * ripple);
  return vec2<f32>(max(baseDensity, 0.0), r);
}

// Concentric Mie-diffraction mother-of-pearl pastel palette:
// r in [0.00..0.38] -> pearl-gold core, [0.38..0.72] -> rose-magenta mid-ring, [0.72..1.05] -> mint-cyan outer rim.
fn ncIridescence(r: f32, shimmer: f32) -> nc_vec3 {
  let pearlGold = nc_vec3(1.00, 0.88, 0.56);
  let roseMagenta = nc_vec3(0.98, 0.42, 0.78);
  let mintCyan = nc_vec3(0.32, 0.96, 0.84);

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
  if (strength <= 1e-4) {
    return vec4<f32>(0.0);
  }

  // Camera ray direction linearly interpolated across the conservative wing quad.
  let rawDir = in.rawDir;
  let dirLen2 = dot(rawDir, rawDir);
  if (dirLen2 <= 1e-12) {
    return vec4<f32>(0.0);
  }
  let dir = rawDir * inverseSqrt(dirLen2);

  // Fast elevation & solar-azimuth sector early-out BEFORE reading depthTex.
  // Nacreous clouds live strictly in elev 6..28 deg (sin in ~0.104..0.469) and |dAz| 12..38 deg.
  if (dir.z <= 0.085 || dir.z >= 0.495) {
    return vec4<f32>(0.0);
  }
  let fwdDot = dir.x * nc.sunBasis.x + dir.y * nc.sunBasis.y;
  if (fwdDot <= 0.68) {
    return vec4<f32>(0.0);
  }
  let sideDot = -dir.x * nc.sunBasis.y + dir.y * nc.sunBasis.x;
  if (sideDot * in.sideSign < 0.0) {
    return vec4<f32>(0.0);
  }
  let azDeg = atan2(sideDot, fwdDot) * 57.2957795;
  let absAzDeg = abs(azDeg);
  if (absAzDeg <= nc.sectorDeg.x - 0.5 || absAzDeg >= nc.sectorDeg.y + 0.5) {
    return vec4<f32>(0.0);
  }

  // Strictly open-sky reversed-Z depth gate: hardware Early-Z handles ro-depth when NC_HW_DEPTH is true.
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

  let elevDeg = asin(clamp(dir.z, -1.0, 1.0)) * 57.2957795;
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
  let flankSign = select(-1.0, 1.0, azDeg >= 0.0);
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
  var rgb = nc_vec3(0.0);
  if (lensA.x > 0.0) {
    rgb += ncIridescence(lensA.y, shimmer) * nc_f(lensA.x * 0.92);
  }
  if (lensB.x > 0.0) {
    rgb += ncIridescence(lensB.y, -shimmer) * nc_f(lensB.x * 0.72);
  }
  if (lensC.x > 0.0) {
    rgb += ncIridescence(lensC.y * 0.92, shimmer * 0.7) * nc_f(lensC.x * 0.64);
  }
  rgb = rgb * in.tint;
  let maxHdr = nc.camUp.w;
  let finalRgb = min(vec3<f32>(rgb) * (strength * sectorMask * 0.24), vec3<f32>(maxHdr));
  return vec4<f32>(finalRgb, 0.0);
}
