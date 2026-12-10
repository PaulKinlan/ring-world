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

// True when hardware reversed-Z depthCompare ('greater-equal' at z = 1e-6) rejects terrain
// in Early-Z without per-pixel fragment textureLoad(depthTex).
override CZA_HW_DEPTH: bool = false;

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> cza: CircumzenithalArcUniforms;
@group(0) @binding(2) var depthTex: texture_depth_2d;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) @interpolate(flat) invDims: vec2<f32>,
  @location(1) @interpolate(flat) pre: vec4<f32>,
};

// Metal-3 fast-math safe ordered-comparison f32 hue-preserving HDR clamp (zero self-equality).
fn clampCircumzenithalArcHdr(rgb: vec3<f32>, maxHdr: f32) -> vec3<f32> {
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
  // Retain VS depthTex dimensions check on all variants so Metal 3 keeps readOnlyDepth scheduling hazard-free.
  let depthDims = vec2<i32>(textureDimensions(depthTex, 0));
  let depthMissing = depthDims.x <= 0 || depthDims.y <= 0;
  let degToRad = 0.017453292519943295;
  let elevBandRad = (cza.arcSpan.z + 1.5) * degToRad;
  let centerElRad = cza.sunBasis.z * degToRad;
  let sinMin = max(0.76, sin(max(0.86, centerElRad - elevBandRad)));
  let elTop = centerElRad + elevBandRad;
  let sinMax = select(sin(min(1.5707, elTop)), 1.0001, elTop >= 1.5705);
  let cosAzMin = cos(min(1.55, cza.arcSpan.x * degToRad));
  let timeOff = cza.params0.y + cza.params0.x * 0.09;

  var out: VOut;
  let dimsF = vec2<f32>(max(depthDims, vec2<i32>(1)));
  out.invDims = vec2<f32>(1.0) / dimsF;
  out.pre = vec4<f32>(sinMin, sinMax, cosAzMin, timeOff);
  if (depthMissing || !(cza.sunBasis.w > 1e-4) || !(cza.sunBasis.w <= 1e20)) {
    out.pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
    return out;
  }

  let elLo = max(0.85, centerElRad - elevBandRad - 0.025);
  let elHi = min(1.5705, centerElRad + elevBandRad + 0.025);
  let azHalf = (cza.arcSpan.x + 2.5) * degToRad;
  let sunCos = cza.sunBasis.x;
  let sunSin = cza.sunBasis.y;
  var minFwd = 1.0;
  for (var i = 0u; i <= 8u; i = i + 1u) {
    let az = (-1.0 + 0.25 * f32(i)) * azHalf;
    let ca = cos(az);
    let sa = sin(az);
    let hx = sunCos * ca - sunSin * sa;
    let hy = sunSin * ca + sunCos * sa;
    let d0 = vec3<f32>(hx * cos(elLo), hy * cos(elLo), sin(elLo));
    let d1 = vec3<f32>(hx * cos(elHi), hy * cos(elHi), sin(elHi));
    minFwd = min(minFwd, min(dot(d0, cza.camFwd.xyz), dot(d1, cza.camFwd.xyz)));
  }

  let quad = vid / 6u;
  let corner = vid % 6u;
  var qx: u32 = 0u;
  var qy: u32 = 0u;
  if (corner == 1u) {
    qx = 1u;
  } else if (corner == 2u || corner == 4u) {
    qx = 1u;
    qy = 1u;
  } else if (corner == 5u) {
    qy = 1u;
  }

  let zUnit = select(0.0, 1e-6, CZA_HW_DEPTH);
  if (minFwd <= 0.14) {
    // Near-zenith camera fallback: single fullscreen quad covers overhead arc cleanly.
    if (quad > 0u) {
      out.pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
      return out;
    }
    let nx = f32(qx) * 2.0 - 1.0;
    let ny = f32(qy) * 2.0 - 1.0;
    out.pos = vec4<f32>(nx, ny, zUnit, 1.0);
    return out;
  }

  // Tight 16x1 curved sky-ribbon mesh covering the CZA azimuthal/elevation band only.
  let u = f32(quad + qx) / 16.0;
  let v = f32(qy);
  let az = (u * 2.0 - 1.0) * azHalf;
  let el = mix(elLo, elHi, v);
  let ca = cos(az);
  let sa = sin(az);
  let ce = cos(el);
  let se = sin(el);
  let hx = sunCos * ca - sunSin * sa;
  let hy = sunSin * ca + sunCos * sa;
  let skyDir = vec3<f32>(hx * ce, hy * ce, se);
  let fwd = dot(skyDir, cza.camFwd.xyz);
  let rx = dot(skyDir, cza.camRight.xyz) / cza.camRight.w;
  let uy = dot(skyDir, cza.camUp.xyz) / cza.camFwd.w;
  out.pos = vec4<f32>(rx, uy, zUnit * fwd, fwd);
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let strength = cza.sunBasis.w;
  if (!(strength > 1e-4) || !(strength <= 1e20)) {
    return vec4<f32>(0.0);
  }

  // Reconstruct pixel-exact left-handed Arcward camera ray from fragment position.
  let ndc = vec2<f32>(
    in.pos.x * in.invDims.x * 2.0 - 1.0,
    1.0 - in.pos.y * in.invDims.y * 2.0,
  );
  let rawDir =
    cza.camFwd.xyz +
    cza.camRight.xyz * (ndc.x * cza.camRight.w) +
    cza.camUp.xyz * (ndc.y * cza.camFwd.w);
  let dirLen2 = dot(rawDir, rawDir);
  if (!(dirLen2 > 1e-12) || !(dirLen2 <= 1e20)) {
    return vec4<f32>(0.0);
  }
  let dir = rawDir * inverseSqrt(dirLen2);

  // Fast elevation & solar-cone angular early-outs BEFORE asin/atan2/depthTex.
  if (dir.z < in.pre.x || dir.z > in.pre.y) {
    return vec4<f32>(0.0);
  }
  let fwdDot = dir.x * cza.sunBasis.x + dir.y * cza.sunBasis.y;
  if (fwdDot <= 0.0) {
    return vec4<f32>(0.0);
  }
  let sideDot = -dir.x * cza.sunBasis.y + dir.y * cza.sunBasis.x;
  let horizLen2 = fwdDot * fwdDot + sideDot * sideDot;
  if (fwdDot * fwdDot < in.pre.z * in.pre.z * horizLen2) {
    return vec4<f32>(0.0);
  }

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

  // Strictly open-sky reversed-Z depth gate: hardware Early-Z when CZA_HW_DEPTH=true,
  // or software textureLoad(depthTex) fallback when coalescing into a depthless pass.
  if (!CZA_HW_DEPTH) {
    let depthDimsI = vec2<i32>(textureDimensions(depthTex, 0));
    if (depthDimsI.x > 0 && depthDimsI.y > 0) {
      let px = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0), depthDimsI - vec2<i32>(1));
      let sceneDepth = textureLoad(depthTex, px, 0);
      if (sceneDepth > 1e-6) {
        return vec4<f32>(0.0);
      }
    }
  }

  // Azimuthal "sky smile" taper: brightest directly above the sun, tapering softly past +/-26..52 deg.
  let azFade = cza_f(1.0) - cza_f(smoothstep(cza.arcSpan.y, cza.arcSpan.x, absAzDeg));

  // Subtle cirrus ice-veil horizontal shimmer (exact 0-byte frozen under reducedMotion).
  let dE = cza_f(dElev);
  let cirrusShimmer =
    cza_f(0.84) +
    cza_f(0.16) *
      cos(cza_f(azDeg * 0.24 + in.pre.w - 1.5707963)) *
      cos(dE * cza_f(1.4) - cza_f(cza.params0.x * 0.05));

  // Pure spectral dispersion across the circumzenithal band.
  let dRed = dE + cza_f(1.65);
  let dGold = dE + cza_f(0.65);
  let dGreen = dE - cza_f(0.35);
  let dViolet = dE - cza_f(1.50);

  let wRed = exp2(-(dRed * dRed) * cza_f(0.95 * 1.4426950));
  let wGold = exp2(-(dGold * dGold) * cza_f(1.15 * 1.4426950));
  let wGreen = exp2(-(dGreen * dGreen) * cza_f(1.15 * 1.4426950));
  let wViolet = exp2(-(dViolet * dViolet) * cza_f(0.85 * 1.4426950));

  let colRed = cza_vec3(1.00, 0.14, 0.05);
  let colGold = cza_vec3(1.00, 0.82, 0.10);
  let colGreen = cza_vec3(0.12, 0.96, 0.36);
  let colViolet = cza_vec3(0.28, 0.40, 1.00);

  let rgb =
    colRed * (wRed * cza_f(0.95)) +
    colGold * (wGold * cza_f(0.85)) +
    colGreen * (wGreen * cza_f(0.88)) +
    colViolet * (wViolet * cza_f(0.96));

  let scale = cza_f(strength * 0.32) * azFade * cirrusShimmer;
  let hdr = clampCircumzenithalArcHdr(vec3<f32>(rgb) * f32(scale), cza.camUp.w);
  return vec4<f32>(hdr, 0.0);
}
