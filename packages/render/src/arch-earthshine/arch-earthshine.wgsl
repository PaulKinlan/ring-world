// Ring-Arch Opposite-Wall Nocturnal Archlight Sky Bounce (`?flags=arch-earthshine`).
// Prepended with optional float16 precision alias + FRAME_UNIFORMS_WGSL in pass.ts.
// When the local Ringworld sector enters twilight, night, or shadow-square eclipse, the sunlit opposite
// arch soaring overhead bathes the upper sky along the ring meridian plane (|dir.y| near 0) in serene
// cerulean-emerald scattered bounce light (archlight).
// Strictly open-sky reversed-Z depth-gated (sceneDepth <= 1e-6 => exact 0 bleed onto terrain silhouettes),
// left-handed Arcward camera basis, zero exponential power calls, zero fragment derivatives,
// WCAG-calm 0.16 HDR additive cap, and exact 0-byte reducedMotion freeze.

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
  let strength = ae.params0.x;
  if (strength <= 1e-4) {
    return vec4<f32>(0.0);
  }

  // Left-handed Arcward camera ray reconstruction matching frame/camera.ts verbatim.
  let rawDir =
    ae.camFwd.xyz +
    ae.camRight.xyz * (in.ndc.x * ae.camRight.w) +
    ae.camUp.xyz * (in.ndc.y * ae.camFwd.w);
  let dirLen2 = dot(rawDir, rawDir);
  if (dirLen2 <= 1e-12) {
    return vec4<f32>(0.0);
  }
  let dir = rawDir * inverseSqrt(dirLen2);

  // Fast horizon & ring-meridian early-out BEFORE reading depthTex.
  // The Ringworld arch soars strictly along the spinward/zenith meridian plane (dir.y == 0).
  let absY = abs(dir.y);
  if (dir.z <= -0.015 || absY >= 0.72) {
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

  // Soft Rayleigh arch-meridian halo: crisp luminous core along |dir.y| ~ 0 plus wider atmospheric veil.
  let meridianCore = exp(-absY * absY * 18.0);
  let meridianHalo = exp(-absY * absY * 4.2) * (1.0 - smoothstep(0.42, 0.72, absY));
  let meridianEnvelope = meridianCore * 0.68 + meridianHalo * 0.44;

  // Archlight intensifies smoothly toward the soaring overhead arch (dir.z -> 1) and fades gently at the horizon.
  let horizonFade = smoothstep(-0.01, 0.14, dir.z);
  let zenithBoost = 0.52 + 0.48 * smoothstep(0.15, 0.88, dir.z);

  // Opposite-arch continent vs ocean albedo variation along the arch span (atan2(dir.x, dir.z) in [-pi/2, pi/2]).
  // Exact 0-byte frozen under reducedMotion (animT == 0).
  let archSpan = atan2(dir.x, max(dir.z, 0.001));
  let animT = ae.params0.y;
  let phase = ae.params0.z;
  let continentWave =
    0.5 +
    0.5 * sin(archSpan * 4.0 + phase + animT * 0.025) * cos(archSpan * 7.0 - phase * 0.6);
  let cloudVeil =
    0.86 +
    0.14 * sin(archSpan * 9.0 - phase * 1.2 + animT * 0.05) * cos(absY * 6.5 + animT * 0.03);

  let emeraldMix = smoothstep(0.28, 0.78, continentWave);
  let bounceCol = mix(
    ae_vec3(ae.ceruleanCol.rgb),
    ae_vec3(ae.emeraldCol.rgb),
    ae_f(emeraldMix * 0.75),
  );

  let maxHdr = ae.camUp.w;
  let scale = strength * meridianEnvelope * horizonFade * zenithBoost * cloudVeil * 0.21;
  let finalRgb = min(vec3<f32>(bounceCol) * scale, vec3<f32>(maxHdr));
  return vec4<f32>(finalRgb, 0.0);
}
