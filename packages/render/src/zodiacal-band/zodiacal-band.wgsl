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

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> zb: ZodiacalBandUniforms;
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
  let strength = zb.sunDir.w;
  if (strength <= 1e-4) {
    return vec4<f32>(0.0);
  }

  // Left-handed Arcward camera ray reconstruction matching frame/camera.ts verbatim.
  let rawDir =
    zb.camFwd.xyz +
    zb.camRight.xyz * (in.ndc.x * zb.camRight.w) +
    zb.camUp.xyz * (in.ndc.y * zb.camFwd.w);
  let dirLen2 = dot(rawDir, rawDir);
  if (dirLen2 <= 1e-12) {
    return vec4<f32>(0.0);
  }
  let dir = rawDir * inverseSqrt(dirLen2);

  // Fast horizon early-out BEFORE reading depthTex.
  if (dir.z <= -0.015) {
    return vec4<f32>(0.0);
  }

  // Strictly open-sky reversed-Z depth gate: terrain silhouettes & peaks keep exact 0 bleed.
  let depthDimsI = vec2<i32>(textureDimensions(depthTex, 0));
  if (depthDimsI.x > 0 && depthDimsI.y > 0) {
    let px = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0), depthDimsI - vec2<i32>(1));
    let sceneDepth = textureLoad(depthTex, px, 0);
    if (sceneDepth > 1e-6) {
      return vec4<f32>(0.0);
    }
  }

  let cosElong = clamp(dot(dir, zb.sunDir.xyz), -1.0, 1.0);
  let sinBeta = clamp(dot(dir, zb.eclipticPole.xyz), -1.0, 1.0);
  let elongDeg = acos(cosElong) * 57.2957795;
  let betaDeg = asin(sinBeta) * 57.2957795;
  let eclLon = atan2(dot(dir, zb.eclipticRight.xyz), cosElong);

  let animT = zb.eclipticRight.w;
  let phase = zb.eclipticPole.w;

  // Delicate seamless interplanetary dust-filament shimmer (0-byte frozen under reducedMotion).
  let dustRipple =
    0.90 +
    0.10 * sin(eclLon * 4.0 + phase + animT * 0.03) * cos(betaDeg * 0.14 - animT * 0.02);

  // 1. Tilted pearly zodiacal light pyramid rising along the ecliptic (elongation ~15..85 deg).
  let coneWidth = mix(24.0, 9.0, smoothstep(16.0, 78.0, elongDeg));
  let latNorm = betaDeg / coneWidth;
  let coneLat = exp(-latNorm * latNorm * 1.6);
  let coneElong =
    exp(-max(elongDeg - 16.0, 0.0) * 0.035) *
    smoothstep(4.0, 16.0, elongDeg) *
    (1.0 - smoothstep(72.0, 108.0, elongDeg));
  let coneIntensity = coneLat * coneElong * 0.92;

  // 2. Gossamer full-sky ecliptic dust band bridging around the deep-night sky (beta ~ 0 deg).
  let bandIntensity = exp(-(betaDeg * betaDeg) * 0.0085) * 0.24;

  // 3. Soft gegenschein backscatter counterglow directly opposite the sun (elongation ~ 180 deg).
  let dAntiDeg = 180.0 - elongDeg;
  let gegenscheinIntensity =
    exp(-(dAntiDeg * dAntiDeg) * 0.011 - (betaDeg * betaDeg) * 0.018) * 0.56;

  // Subtle atmospheric extinction near the very bottom horizon edge (weaker on airless rings).
  let horizonMask = smoothstep(-0.01, 0.06, dir.z);

  let coneCol = zb_vec3(0.98, 0.90, 0.74);
  let bandCol = zb_vec3(0.84, 0.88, 0.96);
  let gegenCol = zb_vec3(0.88, 0.93, 1.00);

  let rgb =
    coneCol * zb_f(coneIntensity) +
    bandCol * zb_f(bandIntensity) +
    gegenCol * zb_f(gegenscheinIntensity);

  let maxHdr = zb.camUp.w;
  let finalRgb = min(vec3<f32>(rgb) * (strength * horizonMask * dustRipple * 0.22), vec3<f32>(maxHdr));
  return vec4<f32>(finalRgb, 0.0);
}
