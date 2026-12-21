// Ring-Arch Opposite-Wall Nocturnal Archlight Sky Bounce (`?flags=arch-earthshine`).
// Prepended with optional float16 precision alias + FRAME_UNIFORMS_WGSL in pass.ts.
// When the local ring sector enters twilight, night, or shadow-square eclipse, the sunlit opposite
// arch soaring overhead bathes the upper sky along the ring meridian plane (|dir.y| near 0) in serene
// cerulean-emerald scattered bounce light (archlight).
// Hardware read-only reversed-Z depth test (`AE_HW_DEPTH`, `greater-equal` at `z = 1e-6`) with
// software `sceneDepth > 1e-6` depthless fallback, left-handed Arcward camera basis, zero-atan2
// Chebyshev harmonics, zero exponential power calls, zero fragment derivatives,
// WCAG-calm 0.16 HDR additive cap, and exact 0-byte reducedMotion freeze.

override AE_HW_DEPTH: bool = false;

struct ArchEarthshineUniforms {
  // xyz: camFwd, w: tanHalfY
  camFwd: vec4<f32>,
  // xyz: camRight, w: tanHalfX
  camRight: vec4<f32>,
  // xyz: camUp, w: maxHdr (0.16)
  camUp: vec4<f32>,
  // x: strength [0, 1], y: animTimeS (0 when reducedMotion), z: seedPhase, w: reducedMotionFlag
  params0: vec4<f32>,
  // rgb: opposite-ocean cerulean bounce color, a: rayleighGain
  ceruleanCol: vec4<f32>,
  // rgb: opposite-continent emerald-teal bounce color, a: oppArchIllum
  emeraldCol: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> ae: ArchEarthshineUniforms;
@group(0) @binding(2) var depthTex: texture_depth_2d;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) rawDir: vec3<f32>,
  // xy: (sin(p4), cos(p4)), zw: (sin(p7), cos(p7))
  @location(1) @interpolate(flat, either) trig47: vec4<f32>,
  // xy: (sin(p9), cos(p9)), z: wrapped animT * 0.03
  @location(2) @interpolate(flat, either) trig9Y: vec4<f32>,
};

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> VOut {
  let p = vec2<f32>(f32((vid << 1u) & 2u), f32(vid & 2u));
  let ndc = p * 2.0 - 1.0;

  // Non-DCE depthTex retention in VS unlocks Metal 3 HW Early-Z (depthCompare: greater-equal at 1e-6).
  let dDims = textureDimensions(depthTex, 0);
  let hasDepthTex = dDims.x > 0u && dDims.y > 0u;
  let zClip = select(0.0, select(0.0, 1e-6, AE_HW_DEPTH), hasDepthTex);

  let animT = ae.params0.y;
  let phase = ae.params0.z;
  let p4 = phase + animT * 0.025;
  let p7 = -phase * 0.6;
  let p9 = -phase * 1.2 + animT * 0.05;
  let py = animT * 0.03;
  let pyWrap = py - floor(py * (1.0 / 6.283185307179586) + 0.5) * 6.283185307179586;

  var out: VOut;
  out.pos = vec4<f32>(
    select(2.0, ndc.x, hasDepthTex),
    select(2.0, ndc.y, hasDepthTex),
    zClip,
    1.0,
  );
  // Left-handed Arcward camera ray reconstruction matching frame/camera.ts verbatim (linear in ndc).
  out.rawDir =
    ae.camFwd.xyz +
    ae.camRight.xyz * (ndc.x * ae.camRight.w) +
    ae.camUp.xyz * (ndc.y * ae.camFwd.w);
  out.trig47 = vec4<f32>(sin(p4), cos(p4), sin(p7), cos(p7));
  out.trig9Y = vec4<f32>(sin(p9), cos(p9), pyWrap, 0.0);
  return out;
}

fn clampArchEarthshineHdr(raw: vec3<f32>, maxHdr: f32) -> vec3<f32> {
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
  let strength = ae.params0.x;
  if (!(strength > 1e-4) || !(strength <= 1e20)) {
    return vec4<f32>(0.0);
  }

  let dirLen2 = dot(in.rawDir, in.rawDir);
  if (!(dirLen2 > 1e-12) || !(dirLen2 <= 1e20)) {
    return vec4<f32>(0.0);
  }
  let dir = in.rawDir * inverseSqrt(dirLen2);

  // Fast horizon & ring-meridian early-out BEFORE reading depthTex.
  // The ring arch soars strictly along the spinward/zenith meridian plane (dir.y == 0).
  let absY = abs(dir.y);
  if (dir.z <= -0.015 || absY >= 0.72) {
    return vec4<f32>(0.0);
  }

  // Strictly open-sky reversed-Z depth gate (software depthless fallback; bypassed under AE_HW_DEPTH).
  if (!AE_HW_DEPTH) {
    let depthDimsI = vec2<i32>(textureDimensions(depthTex, 0));
    if (depthDimsI.x > 0 && depthDimsI.y > 0) {
      let px = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0), depthDimsI - vec2<i32>(1));
      let sceneDepth = textureLoad(depthTex, px, 0);
      if (sceneDepth > 1e-6) {
        return vec4<f32>(0.0);
      }
    }
  }

  // Soft Rayleigh arch-meridian halo: crisp luminous core along |dir.y| ~ 0 plus wider atmospheric veil.
  let absYH = ae_f(absY);
  let y2 = absYH * absYH;
  let meridianCore = exp2(y2 * ae_f(-25.96851));
  let meridianHalo =
    exp2(y2 * ae_f(-6.059319)) * (ae_f(1.0) - smoothstep(ae_f(0.42), ae_f(0.72), absYH));
  let meridianEnvelope = meridianCore * ae_f(0.68) + meridianHalo * ae_f(0.44);

  // Archlight intensifies smoothly toward the soaring overhead arch (dir.z -> 1) and fades gently at the horizon.
  let dirZH = ae_f(dir.z);
  let horizonFade = smoothstep(ae_f(-0.01), ae_f(0.14), dirZH);
  let zenithBoost = ae_f(0.52) + ae_f(0.48) * smoothstep(ae_f(0.15), ae_f(0.88), dirZH);

  // Opposite-arch continent vs ocean albedo variation via zero-atan2 Chebyshev harmonics of
  // the meridian arch span angle in [-pi/2, pi/2]. Exact 0-byte frozen under reducedMotion (animT == 0).
  let azZ = max(dir.z, 0.001);
  let invR = inverseSqrt(dir.x * dir.x + azZ * azZ);
  let s1 = ae_f(dir.x * invR);
  let c1 = ae_f(azZ * invR);
  let s2 = ae_f(2.0) * s1 * c1;
  let c2 = c1 * c1 - s1 * s1;
  let s4 = ae_f(2.0) * s2 * c2;
  let c4 = c2 * c2 - s2 * s2;
  let s8 = ae_f(2.0) * s4 * c4;
  let c8 = c4 * c4 - s4 * s4;
  let s7 = s8 * c1 - c8 * s1;
  let c7 = c8 * c1 + s8 * s1;
  let s9 = s8 * c1 + c8 * s1;
  let c9 = c8 * c1 - s8 * s1;

  let sin4 = s4 * ae_f(in.trig47.y) + c4 * ae_f(in.trig47.x);
  let cos7 = c7 * ae_f(in.trig47.w) - s7 * ae_f(in.trig47.z);
  let sin9 = s9 * ae_f(in.trig9Y.y) + c9 * ae_f(in.trig9Y.x);

  let continentWave = ae_f(0.5) + ae_f(0.5) * sin4 * cos7;
  let cloudVeil =
    ae_f(0.86) + ae_f(0.14) * sin9 * cos(absYH * ae_f(6.5) + ae_f(in.trig9Y.z));

  let safeCerulean = ae_vec3(clamp(ae.ceruleanCol.rgb, vec3<f32>(0.0), vec3<f32>(2.0)));
  let safeEmerald = ae_vec3(clamp(ae.emeraldCol.rgb, vec3<f32>(0.0), vec3<f32>(2.0)));
  let emeraldMix = smoothstep(ae_f(0.28), ae_f(0.78), continentWave);
  let bounceCol = mix(
    safeCerulean,
    safeEmerald,
    emeraldMix * ae_f(0.75),
  );

  let scale = clamp(strength, 0.0, 2.0) * 0.21 * f32(meridianEnvelope) * f32(horizonFade) * f32(zenithBoost) * f32(cloudVeil);
  let finalRgb = clampArchEarthshineHdr(vec3<f32>(bounceCol) * scale, ae.camUp.w);
  return vec4<f32>(finalRgb, 0.0);
}
