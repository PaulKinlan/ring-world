// Converging Anti-Crepuscular Twilight Sky Rays (`?flags=anticrepuscular-rays`):
// Fan-like twilight shafts (warm rose-apricot sunlit beams alternating with cool slate-violet cloud-shadow lanes)
// converging cleanly toward the anti-solar point above the distant horizon.
// Prepended with optional float16 precision alias + FRAME_UNIFORMS_WGSL in pass.ts.
// Strictly open-sky reversed-Z depth-gated (hardware Early-Z `greater-equal` at `z = 1e-6` when
// `AR_HW_DEPTH = true`, `textureLoad(depthTex)` fallback when `false`),
// left-handed Arcward camera basis, 0-`atan2`/0-`sin`/`cos` complex Chebyshev spokes,
// zero exponential power calls, zero fragment derivatives,
// WCAG-calm 0.20 HDR additive cap, and exact 0-byte reducedMotion freeze.

override AR_HW_DEPTH: bool = false;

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
  @location(0) rawDir: vec3<f32>,
  @location(1) @interpolate(flat) warmCol: vec3<f32>,
  @location(2) @interpolate(flat) sc12: vec4<f32>,
  @location(3) @interpolate(flat) sc3: vec2<f32>,
};

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> VOut {
  let p = vec2<f32>(f32((vid << 1u) & 2u), f32(vid & 2u));
  let ndc = p * 2.0 - 1.0;
  // Query depthTex dims in VS (and clip offscreen at z = 0.0 on empty depth/inactive) so Metal 3 schedules Early-Z cleanly.
  let depthDims = vec2<i32>(textureDimensions(depthTex, 0));
  let depthMissing = depthDims.x <= 0 || depthDims.y <= 0;
  let strengthVs = ar.antiSun.w;
  let inactive = depthMissing || !(strengthVs > 1e-4) || !(strengthVs <= 1e20);
  let outZ = select(select(0.0, 1e-6, AR_HW_DEPTH), 0.0, inactive);
  let lowSun = 1.0 - smoothstep(-0.02, 0.14, ar.params0.x);
  let animT = ar.antiRight.w;
  let phase = ar.antiUp.w;
  let p1 = phase + animT * 0.035;
  let p2 = -phase * 1.3 - animT * 0.025;
  let p3 = phase * 0.7 + animT * 0.018;
  var out: VOut;
  out.pos = vec4<f32>(
    select(ndc.x, 2.0, inactive),
    select(ndc.y, 2.0, inactive),
    outZ,
    1.0,
  );
  out.rawDir =
    ar.camFwd.xyz +
    ar.camRight.xyz * (ndc.x * ar.camRight.w) +
    ar.camUp.xyz * (ndc.y * ar.camFwd.w);
  out.warmCol = vec3<f32>(
    1.00,
    0.56 + 0.12 * (1.0 - lowSun),
    0.40 + 0.10 * lowSun,
  );
  out.sc12 = vec4<f32>(cos(p1), sin(p1), cos(p2), sin(p2));
  out.sc3 = vec2<f32>(cos(p3), sin(p3));
  return out;
}

fn clampAnticrepuscularRaysHdr(raw: vec3<f32>, maxHdr: f32) -> vec3<f32> {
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

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let strength = ar.antiSun.w;
  if (!(strength > 1e-4) || !(strength <= 1e20)) {
    return vec4<f32>(0.0);
  }

  // Left-handed Arcward camera ray reconstruction matching frame/camera.ts verbatim.
  let dirLen2 = dot(in.rawDir, in.rawDir);
  if (!(dirLen2 > 1e-12) || !(dirLen2 <= 1e20)) {
    return vec4<f32>(0.0);
  }
  let dir = in.rawDir * inverseSqrt(dirLen2);

  // Fast horizon & anti-solar hemisphere early-out BEFORE reading depthTex.
  if (dir.z <= -0.02) {
    return vec4<f32>(0.0);
  }
  let cosAnti = dot(dir, ar.antiSun.xyz);
  if (cosAnti <= 0.20) {
    return vec4<f32>(0.0);
  }

  // Strictly open-sky reversed-Z depth gate: hardware Early-Z handles readOnlyDepth; depthless loads depthTex.
  if (!AR_HW_DEPTH) {
    let depthDimsI = vec2<i32>(textureDimensions(depthTex, 0));
    if (depthDimsI.x > 0 && depthDimsI.y > 0) {
      let px = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0), depthDimsI - vec2<i32>(1));
      let sceneDepth = textureLoad(depthTex, px, 0);
      if (sceneDepth > 1e-6) {
        return vec4<f32>(0.0);
      }
    }
  }

  // Project onto the orthonormal plane perpendicular to antiSun so every beam converges
  // along a great circle straight into the anti-solar point; unit complex Chebyshev powers replace atan2 + 3x trig.
  let u = dot(dir, ar.antiRight.xyz);
  let v = dot(dir, ar.antiUp.xyz);
  let uvLen2 = u * u + v * v;
  let invUv = inverseSqrt(max(uvLen2, 1e-12));
  let c1 = select(1.0, u * invUv, uvLen2 > 1e-12);
  let s1 = select(0.0, v * invUv, uvLen2 > 1e-12);
  let c2 = c1 * c1 - s1 * s1;
  let s2 = 2.0 * c1 * s1;
  let c4 = c2 * c2 - s2 * s2;
  let s4 = 2.0 * c2 * s2;
  let c6 = c4 * c2 - s4 * s2;
  let s6 = s4 * c2 + c4 * s2;
  let c7 = c6 * c1 - s6 * s1;
  let s7 = s6 * c1 + c6 * s1;
  let c11 = c7 * c4 - s7 * s4;
  let s11 = s7 * c4 + c7 * s4;
  let c17 = c11 * c6 - s11 * s6;
  let s17 = s11 * c6 + c11 * s6;

  // Deterministic integer-harmonic cloud-gap spokes (seamless across +/-pi, 0-byte frozen under reducedMotion).
  let h1 = ar_f(s7 * in.sc12.x + c7 * in.sc12.y);
  let h2 = ar_f(c11 * in.sc12.z - s11 * in.sc12.w);
  let h3 = ar_f(s17 * in.sc3.x + c17 * in.sc3.y);
  let beamField = ar_f(0.5) + ar_f(0.5) * (ar_f(0.48) * h1 + ar_f(0.34) * h2 + ar_f(0.18) * h3);

  let warmShaft = smoothstep(ar_f(0.46), ar_f(0.80), beamField);
  let shadowLane = ar_f(1.0) - smoothstep(ar_f(0.22), ar_f(0.54), beamField);

  // Radial persistence envelope: softly converges near antiSun and tapers smoothly across the upper sky vault.
  let thetaRad = ar_f(acos(clamp(cosAnti, -1.0, 1.0)));
  let coreFade = smoothstep(ar_f(0.03), ar_f(0.16), thetaRad);
  let vaultFade = ar_f(1.0) - smoothstep(ar_f(0.72), ar_f(1.34), thetaRad);
  let horizonMask = ar_f(smoothstep(-0.01, 0.055, dir.z));
  let envelope = coreFade * vaultFade * horizonMask;

  let warmCol = ar_vec3(clamp(in.warmCol, vec3<f32>(0.0), vec3<f32>(2.0)));
  let coolCol = ar_vec3(0.30, 0.34, 0.62);

  let rgb = warmCol * (warmShaft * ar_f(0.86)) + coolCol * (shadowLane * ar_f(0.34));
  let finalRgb = clampAnticrepuscularRaysHdr(
    vec3<f32>(rgb) * (clamp(strength, 0.0, 2.0) * 0.24 * f32(envelope)),
    ar.camUp.w,
  );
  return vec4<f32>(finalRgb, 0.0);
}
