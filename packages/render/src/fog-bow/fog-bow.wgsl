// High-Altitude Pearlescent Cloudbow / White Fogbow (`?flags=fog-bow`, 34..41 deg diffraction arch).
// Prepended with optional float16 precision alias + FRAME_UNIFORMS_WGSL in pass.ts.
// Projects a broad ghostly pearlescent-white diffraction arch with a subtle warm pale-gold outer edge
// and pale-cyan inner supernumerary ring strictly onto distant valleys & cloud-deck depth
// (sceneDepth > 1e-6 AND linear distance > 80 m; exact 0 RGB on empty open sky AND near foreground <= 80 m).
// Left-handed Arcward camera basis, zero exponential power calls, zero fragment derivatives,
// WCAG-calm 0.24 HDR additive cap, and exact 0-byte reducedMotion freeze.

struct FogBowUniforms {
  // xyz: camFwd, w: tanHalfY
  camFwd: vec4<f32>,
  // xyz: camRight, w: tanHalfX
  camRight: vec4<f32>,
  // xyz: camUp, w: nearM
  camUp: vec4<f32>,
  // xyz: unit anti-solar direction (-sunDir), w: strength [0, 1]
  antiSun: vec4<f32>,
  // x: animTimeS (0 when reducedMotion), y: seedPhase, z: minDistM (80), w: maxHdr (0.24)
  params0: vec4<f32>,
  // x: primaryDeg (37.6), y: outerGoldDeg (40.4), z: innerCyanDeg (33.2), w: reducedMotionFlag
  archDeg: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> fb: FogBowUniforms;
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
  let strength = fb.antiSun.w;
  if (strength <= 1e-4) {
    return vec4<f32>(0.0);
  }

  // Left-handed Arcward camera ray reconstruction matching frame/camera.ts verbatim.
  let rawDir =
    fb.camFwd.xyz +
    fb.camRight.xyz * (in.ndc.x * fb.camRight.w) +
    fb.camUp.xyz * (in.ndc.y * fb.camFwd.w);
  let dirLen2 = dot(rawDir, rawDir);
  if (dirLen2 <= 1e-12) {
    return vec4<f32>(0.0);
  }
  let dir = rawDir * inverseSqrt(dirLen2);

  // Fast anti-solar angular early-out BEFORE reading depthTex:
  // 28..45 deg cone around antiSun => cos(theta) in [0.707, 0.883].
  let cosAnti = dot(dir, fb.antiSun.xyz);
  if (cosAnti < 0.69 || cosAnti > 0.90) {
    return vec4<f32>(0.0);
  }

  // Strictly project onto distant valleys & cloud decks (sceneDepth > 1e-6 AND distM > 80 m).
  // Empty open sky (sceneDepth <= 1e-6) and near foreground (distM <= 80 m) get exact 0 RGB.
  let depthDimsI = vec2<i32>(textureDimensions(depthTex, 0));
  if (depthDimsI.x <= 0 || depthDimsI.y <= 0) {
    return vec4<f32>(0.0);
  }
  let px = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0), depthDimsI - vec2<i32>(1));
  let sceneDepth = textureLoad(depthTex, px, 0);
  if (sceneDepth <= 1e-6) {
    return vec4<f32>(0.0);
  }

  let cosView = max(dot(dir, fb.camFwd.xyz), 0.15);
  let distM = fb.camUp.w / (sceneDepth * cosView);
  let minDistM = fb.params0.z;
  if (distM <= minDistM) {
    return vec4<f32>(0.0);
  }
  let distMask = smoothstep(minDistM, minDistM + 140.0, distM);

  let thetaDeg = acos(clamp(cosAnti, -1.0, 1.0)) * 57.2957795;

  // Gentle seamless misty-veil modulation around the arch (exact 0-byte frozen under reducedMotion).
  let az = atan2(dir.y, dir.x);
  let animT = fb.params0.x;
  let phase = fb.params0.y;
  let mistMod = 0.86 + 0.14 * sin(az * 4.0 + phase + animT * 0.14) * cos(thetaDeg * 0.55 - animT * 0.07);

  // 1. Broad ghostly pearlescent-white primary fogbow band (~34..41 deg, centered 37.6 deg).
  let dPrimary = thetaDeg - fb.archDeg.x;
  let primaryBand = exp(-dPrimary * dPrimary * 0.095);

  // 2. Whisper-warm pale-gold outer diffraction rim (~39..42.5 deg, centered 40.4 deg).
  let dOuter = thetaDeg - fb.archDeg.y;
  let outerGold = exp(-dOuter * dOuter * 0.36) * smoothstep(37.2, 39.2, thetaDeg);

  // 3. Subtle pale-cyan inner supernumerary fringe (~31.5..35 deg, centered 33.2 deg).
  let dInner = thetaDeg - fb.archDeg.z;
  let innerCyan = exp(-dInner * dInner * 0.48) * (1.0 - smoothstep(34.8, 36.8, thetaDeg));

  let whiteCol = fb_vec3(0.96, 0.97, 0.99);
  let goldCol = fb_vec3(1.00, 0.86, 0.62);
  let cyanCol = fb_vec3(0.58, 0.92, 1.00);

  let rgb =
    whiteCol * fb_f(primaryBand * 0.78) +
    goldCol * fb_f(outerGold * 0.44) +
    cyanCol * fb_f(innerCyan * 0.40);

  let maxHdr = fb.params0.w;
  let finalRgb = min(vec3<f32>(rgb) * (strength * distMask * mistMod * 0.28), vec3<f32>(maxHdr));
  return vec4<f32>(finalRgb, 0.0);
}
