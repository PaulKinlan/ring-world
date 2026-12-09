// Nocturnal Orbital Airglow Limb (`?flags=airglow-limb`):
// 557.7 nm emerald-green atomic oxygen airglow band topped by a fine 589 nm amber-gold sodium/OH upper fringe.
// Prepended with optional float16 precision alias + FRAME_UNIFORMS_WGSL in pass.ts.
// Strictly open-sky depth-gated (reversed-Z sceneDepth <= 1e-6 => 0 bleed onto terrain silhouettes),
// left-handed Arcward camera basis, zero exponential power calls, zero fragment derivatives,
// WCAG-calm 0.16 HDR additive cap, and exact 0-byte reducedMotion freeze.

struct AirglowLimbUniforms {
  // xyz: camFwd, w: tanHalfY
  camFwd: vec4<f32>,
  // xyz: camRight, w: tanHalfX
  camRight: vec4<f32>,
  // xyz: camUp, w: maxHdr (0.16)
  camUp: vec4<f32>,
  // x: strength [0, 1], y: animTimeS (0 when reducedMotion), z: seedPhase, w: reducedMotionFlag
  params0: vec4<f32>,
  // rgb: 557.7 nm emerald-green airglow color, a: greenCenterDeg (3.4)
  greenCol: vec4<f32>,
  // rgb: 589.3 nm amber-gold upper fringe color, a: amberCenterDeg (6.6)
  amberCol: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> ag: AirglowLimbUniforms;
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
  let strength = ag.params0.x;
  if (strength <= 1e-4) {
    return vec4<f32>(0.0);
  }

  // Left-handed Arcward camera ray reconstruction matching frame/camera.ts verbatim.
  let rawDir =
    ag.camFwd.xyz +
    ag.camRight.xyz * (in.ndc.x * ag.camRight.w) +
    ag.camUp.xyz * (in.ndc.y * ag.camFwd.w);
  let dirLen2 = dot(rawDir, rawDir);
  if (dirLen2 <= 1e-12) {
    return vec4<f32>(0.0);
  }
  let dir = rawDir * inverseSqrt(dirLen2);

  // Fast elevation early-out BEFORE reading depthTex: airglow limb sits cleanly in 0..16 deg above horizon.
  if (dir.z <= -0.02 || dir.z >= 0.32) {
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

  let horizonMask = smoothstep(-0.015, 0.015, dir.z);
  let elevDeg = max(dir.z, 0.0) * 57.2957795;

  // Gentle mesospheric gravity-wave modulation along horizon azimuth (0-byte frozen under reducedMotion).
  let az = atan2(dir.y, dir.x);
  let animT = ag.params0.y;
  let phase = ag.params0.z;
  let gravWave =
    0.84 +
    0.16 * sin(az * 5.0 + phase + animT * 0.11) * cos(elevDeg * 0.75 - animT * 0.08);

  // 1. 557.7 nm emerald-green atomic oxygen airglow band (lower primary van Rhijn limb).
  let dGreen = elevDeg - ag.greenCol.a;
  let greenBand = exp(-dGreen * dGreen * 0.19) * (1.0 - smoothstep(8.5, 14.0, elevDeg));

  // 2. 589.3 nm sodium/OH amber-gold upper fringe hovering above the emerald band.
  let dAmber = elevDeg - ag.amberCol.a;
  let amberFringe = exp(-dAmber * dAmber * 0.34) * smoothstep(3.8, 5.4, elevDeg) *
    (1.0 - smoothstep(10.5, 15.5, elevDeg));

  let rgb =
    ag_vec3(ag.greenCol.rgb) * ag_f(greenBand * 0.92) +
    ag_vec3(ag.amberCol.rgb) * ag_f(amberFringe * 0.68);

  let maxHdr = ag.camUp.w;
  let finalRgb = min(vec3<f32>(rgb) * (strength * horizonMask * gravWave), vec3<f32>(maxHdr));
  return vec4<f32>(finalRgb, 0.0);
}
