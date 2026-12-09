// Converging Anti-Crepuscular Twilight Sky Rays (`?flags=anticrepuscular-rays`):
// Fan-like twilight shafts (warm rose-apricot sunlit beams alternating with cool slate-violet cloud-shadow lanes)
// converging cleanly toward the anti-solar point above the distant horizon.
// Prepended with optional float16 precision alias + FRAME_UNIFORMS_WGSL in pass.ts.
// Strictly open-sky reversed-Z depth-gated (sceneDepth <= 1e-6 => 0 bleed onto terrain silhouettes),
// left-handed Arcward camera basis, zero exponential power calls, zero fragment derivatives,
// WCAG-calm 0.20 HDR additive cap, and exact 0-byte reducedMotion freeze.

struct AnticrepuscularRaysUniforms {
  // xyz: camFwd, w: tanHalfY
  camFwd: vec4<f32>,
  // xyz: camRight, w: tanHalfX
  camRight: vec4<f32>,
  // xyz: camUp, w: maxHdr (0.20)
  camUp: vec4<f32>,
  // xyz: unit anti-solar direction (-sunDir), w: strength [0, 1]
  antiSun: vec4<f32>,
  // xyz: unit anti-solar horizontal tangent, w: animTimeS (0 when reducedMotion)
  antiRight: vec4<f32>,
  // xyz: unit anti-solar skyward tangent, w: seedPhase
  antiUp: vec4<f32>,
  // x: sunElevRad, y: airFactor, z: reducedMotionFlag, w: reserved
  params0: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> ar: AnticrepuscularRaysUniforms;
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
  let strength = ar.antiSun.w;
  if (strength <= 1e-4) {
    return vec4<f32>(0.0);
  }

  // Left-handed Arcward camera ray reconstruction matching frame/camera.ts verbatim.
  let rawDir =
    ar.camFwd.xyz +
    ar.camRight.xyz * (in.ndc.x * ar.camRight.w) +
    ar.camUp.xyz * (in.ndc.y * ar.camFwd.w);
  let dirLen2 = dot(rawDir, rawDir);
  if (dirLen2 <= 1e-12) {
    return vec4<f32>(0.0);
  }
  let dir = rawDir * inverseSqrt(dirLen2);

  // Fast horizon & anti-solar hemisphere early-out BEFORE reading depthTex.
  if (dir.z <= -0.02) {
    return vec4<f32>(0.0);
  }
  let cosAnti = dot(dir, ar.antiSun.xyz);
  if (cosAnti <= 0.20) {
    return vec4<f32>(0.0);
  }

  // Strictly open-sky reversed-Z depth gate: terrain peaks & ridges keep exact 0 bleed.
  let depthDimsI = vec2<i32>(textureDimensions(depthTex, 0));
  if (depthDimsI.x > 0 && depthDimsI.y > 0) {
    let px = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0), depthDimsI - vec2<i32>(1));
    let sceneDepth = textureLoad(depthTex, px, 0);
    if (sceneDepth > 1e-6) {
      return vec4<f32>(0.0);
    }
  }

  // Project onto the orthonormal plane perpendicular to antiSun so every beam converges
  // along a great circle straight into the anti-solar point.
  let u = dot(dir, ar.antiRight.xyz);
  let v = dot(dir, ar.antiUp.xyz);
  let fanAngle = atan2(v, u);
  let thetaRad = acos(clamp(cosAnti, -1.0, 1.0));

  let animT = ar.antiRight.w;
  let phase = ar.antiUp.w;

  // Deterministic integer-harmonic cloud-gap spokes (seamless across +/-pi, 0-byte frozen under reducedMotion).
  let h1 = sin(fanAngle * 7.0 + phase + animT * 0.035);
  let h2 = cos(fanAngle * 11.0 - phase * 1.3 - animT * 0.025);
  let h3 = sin(fanAngle * 17.0 + phase * 0.7 + animT * 0.018);
  let beamField = 0.5 + 0.5 * (0.48 * h1 + 0.34 * h2 + 0.18 * h3);

  let warmShaft = smoothstep(0.46, 0.80, beamField);
  let shadowLane = 1.0 - smoothstep(0.22, 0.54, beamField);

  // Radial persistence envelope: softly converges near antiSun and tapers smoothly across the upper sky vault.
  let coreFade = smoothstep(0.03, 0.16, thetaRad);
  let vaultFade = 1.0 - smoothstep(0.72, 1.34, thetaRad);
  let horizonMask = smoothstep(-0.01, 0.055, dir.z);
  let envelope = coreFade * vaultFade * horizonMask;

  // Warm rose-apricot sunlit beams alternating with delicate cool slate-violet cloud-shadow lanes.
  let lowSun = 1.0 - smoothstep(-0.02, 0.14, ar.params0.x);
  let warmCol = ar_vec3(
    ar_f(1.00),
    ar_f(0.56 + 0.12 * (1.0 - lowSun)),
    ar_f(0.40 + 0.10 * lowSun),
  );
  let coolCol = ar_vec3(0.30, 0.34, 0.62);

  let rgb = warmCol * ar_f(warmShaft * 0.86) + coolCol * ar_f(shadowLane * 0.34);
  let maxHdr = ar.camUp.w;
  let finalRgb = min(vec3<f32>(rgb) * (strength * envelope * 0.24), vec3<f32>(maxHdr));
  return vec4<f32>(finalRgb, 0.0);
}
