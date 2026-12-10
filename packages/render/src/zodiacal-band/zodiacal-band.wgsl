// Nocturnal Zodiacal Light Cone, Ecliptic Dust Band & Gegenschein Counterglow (`?flags=zodiacal-band`).
// Prepended with optional float16 precision alias + FRAME_UNIFORMS_WGSL in pass.ts.
// 1. Tilted pearly zodiacal light pyramid rising along the ecliptic above the post-sunset/pre-dawn horizon.
// 2. Gossamer full-sky ecliptic dust band arcing across deep-night skies.
// 3. Soft gegenschein backscatter counterglow centered at the anti-solar point (elongation ~180 deg).
// Strictly open-sky reversed-Z depth-gated (sceneDepth <= 1e-6 => exact 0 bleed onto terrain silhouettes),
// left-handed Arcward camera basis, zero exponential power calls, zero fragment derivatives,
// WCAG-calm 0.18 HDR additive cap, and exact 0-byte reducedMotion freeze.

struct ZodiacalBandUniforms {
  // xyz: camFwd, w: tanHalfY
  camFwd: vec4<f32>,
  // xyz: camRight, w: tanHalfX
  camRight: vec4<f32>,
  // xyz: camUp, w: maxHdr (0.18)
  camUp: vec4<f32>,
  // xyz: unit solar direction, w: strength [0, 1]
  sunDir: vec4<f32>,
  // xyz: unit ecliptic-plane tangent perpendicular to sunDir, w: animTimeS (0 when reducedMotion)
  eclipticRight: vec4<f32>,
  // xyz: unit ecliptic normal pole, w: seedPhase
  eclipticPole: vec4<f32>,
  // x: sunElevRad, y: atmosClarity, z: reducedMotionFlag, w: reserved
  params0: vec4<f32>,
};

// True when hardware reversed-Z depthCompare ('greater-equal' at z = 1e-6) rejects terrain
// in Early-Z without per-pixel fragment textureLoad(depthTex).
override ZB_HW_DEPTH: bool = false;

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> zb: ZodiacalBandUniforms;
@group(0) @binding(2) var depthTex: texture_depth_2d;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) rawDir: vec3<f32>,
  @location(1) @interpolate(flat) ripSC: vec4<f32>,
};

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> VOut {
  let p = vec2<f32>(f32((vid << 1u) & 2u), f32(vid & 2u));
  let ndc = p * 2.0 - 1.0;
  // Retain VS depthTex dimensions check on all variants so Metal 3 keeps readOnlyDepth scheduling hazard-free.
  let depthDims = vec2<i32>(textureDimensions(depthTex, 0));
  let depthMissing = depthDims.x <= 0 || depthDims.y <= 0;
  let outZ = select(select(0.0, 1e-6, ZB_HW_DEPTH), 2.0, depthMissing);
  let lonPhase = zb.eclipticPole.w + zb.eclipticRight.w * 0.03;
  let latPhase = zb.eclipticRight.w * 0.02;
  var out: VOut;
  out.pos = vec4<f32>(ndc, outZ, 1.0);
  // Linearly interpolate unnormalized left-handed Arcward camera ray across fullscreen triangle.
  out.rawDir =
    zb.camFwd.xyz +
    zb.camRight.xyz * (ndc.x * zb.camRight.w) +
    zb.camUp.xyz * (ndc.y * zb.camFwd.w);
  out.ripSC = vec4<f32>(cos(lonPhase), sin(lonPhase), latPhase, 0.0);
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let strength = zb.sunDir.w;
  if (strength <= 1e-4) {
    return vec4<f32>(0.0);
  }

  let dirLen2 = dot(in.rawDir, in.rawDir);
  if (dirLen2 <= 1e-12) {
    return vec4<f32>(0.0);
  }
  let dir = in.rawDir * inverseSqrt(dirLen2);

  // Fast horizon early-out BEFORE reading depthTex on depthless path.
  if (dir.z <= -0.015) {
    return vec4<f32>(0.0);
  }

  // Strictly open-sky reversed-Z depth gate: hardware Early-Z when ZB_HW_DEPTH=true,
  // or software textureLoad(depthTex) fallback when coalescing into a depthless pass.
  if (!ZB_HW_DEPTH) {
    let depthDimsI = vec2<i32>(textureDimensions(depthTex, 0));
    if (depthDimsI.x > 0 && depthDimsI.y > 0) {
      let px = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0), depthDimsI - vec2<i32>(1));
      let sceneDepth = textureLoad(depthTex, px, 0);
      if (sceneDepth > 1e-6) {
        return vec4<f32>(0.0);
      }
    }
  }

  let cosElong = clamp(dot(dir, zb.sunDir.xyz), -1.0, 1.0);
  let sinBeta = clamp(dot(dir, zb.eclipticPole.xyz), -1.0, 1.0);
  let elongDeg = acos(cosElong) * 57.2957795;
  let betaDeg = asin(sinBeta) * 57.2957795;

  // Quadruple-angle Chebyshev identity evaluates sin(4 * atan2(ry, cosElong) + phase) with zero atan2/sin SFU calls.
  let ry = dot(dir, zb.eclipticRight.xyz);
  let r2 = cosElong * cosElong + ry * ry;
  let invR = inverseSqrt(max(r2, 1e-10));
  let c1 = select(zb_f(1.0), zb_f(cosElong * invR), r2 > 1e-10);
  let s1 = select(zb_f(0.0), zb_f(ry * invR), r2 > 1e-10);
  let c2 = c1 * c1 - s1 * s1;
  let s2 = zb_f(2.0) * c1 * s1;
  let c4 = c2 * c2 - s2 * s2;
  let s4 = zb_f(2.0) * c2 * s2;
  let sinLon = s4 * zb_f(in.ripSC.x) + c4 * zb_f(in.ripSC.y);
  let cosLat = cos(zb_f(betaDeg * 0.14 - in.ripSC.z));
  let dustRipple = zb_f(0.90) + zb_f(0.10) * sinLon * cosLat;

  // 1. Tilted pearly zodiacal light pyramid rising along the ecliptic (elongation ~15..85 deg).
  let elogT = clamp((zb_f(elongDeg) - zb_f(16.0)) * zb_f(0.016129032), zb_f(0.0), zb_f(1.0));
  let elogS = elogT * elogT * (zb_f(3.0) - zb_f(2.0) * elogT);
  let coneWidth = mix(zb_f(24.0), zb_f(9.0), elogS);
  let betaF = zb_f(betaDeg);
  let latNorm = betaF / coneWidth;
  let el1 = zb_f(smoothstep(4.0, 16.0, elongDeg));
  let el2 = zb_f(1.0) - zb_f(smoothstep(72.0, 108.0, elongDeg));
  let coneExpArg =
    -(latNorm * latNorm * zb_f(1.6) + max(zb_f(elongDeg) - zb_f(16.0), zb_f(0.0)) * zb_f(0.035));
  let coneIntensity = exp2(coneExpArg * zb_f(1.4426950)) * el1 * el2 * zb_f(0.92);

  // 2. Gossamer full-sky ecliptic dust band bridging around the deep-night sky (beta ~ 0 deg).
  let betaSq = betaF * betaF;
  let bandIntensity = exp2(-(betaSq * zb_f(0.01226291))) * zb_f(0.24);

  // 3. Soft gegenschein backscatter counterglow directly opposite the sun (elongation ~ 180 deg).
  let dAnti = zb_f(180.0 - elongDeg);
  let gegenArg = -(dAnti * dAnti * zb_f(0.011) + betaSq * zb_f(0.018));
  let gegenscheinIntensity = exp2(gegenArg * zb_f(1.4426950)) * zb_f(0.56);

  let horizonMask = zb_f(smoothstep(-0.01, 0.06, dir.z));

  let coneCol = zb_vec3(0.98, 0.90, 0.74);
  let bandCol = zb_vec3(0.84, 0.88, 0.96);
  let gegenCol = zb_vec3(0.88, 0.93, 1.00);

  let rgb = coneCol * coneIntensity + bandCol * bandIntensity + gegenCol * gegenscheinIntensity;
  let scale = zb_f(strength * 0.22) * horizonMask * dustRipple;
  let maxHdr = zb_vec3(zb_f(zb.camUp.w));
  return vec4<f32>(vec3<f32>(min(rgb * scale, maxHdr)), 0.0);
}
