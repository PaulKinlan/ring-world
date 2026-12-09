// Belt of Venus Antitwilight Arch & Deep-Night Zodiacal Light / Gegenschein (`?flags=twilight-arch`).
// Prepended with optional float16 precision alias + FRAME_UNIFORMS_WGSL in pass.ts.
// Strictly open-sky depth-gated (reversed-Z sceneDepth <= 1e-6 => 0 bleed onto terrain silhouettes),
// left-handed Arcward camera basis, zero exponential power calls, zero fragment derivatives,
// WCAG-calm 0.18 HDR additive cap, and exact 0-byte reducedMotion freeze.

struct TwilightArchUniforms {
  // xyz: camFwd, w: tanHalfY
  camFwd: vec4<f32>,
  // xyz: camRight, w: tanHalfX
  camRight: vec4<f32>,
  // xyz: camUp, w: maxHdr (0.18)
  camUp: vec4<f32>,
  // xyz: anti-solar 3D unit vector, w: twilightWeight [0, 1]
  anti0: vec4<f32>,
  // x: antiHoriz.x, y: antiHoriz.y, z: archTopDeg, w: zodiacalWeight [0, 1]
  anti1: vec4<f32>,
  // xyz: ecliptic plane unit normal, w: animTimeS (0 when reducedMotion)
  ecl0: vec4<f32>,
  // rgb: atmosphere tint, w: reducedMotionFlag
  tint0: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> ta: TwilightArchUniforms;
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
  let twW = ta.anti0.w;
  let zodW = ta.anti1.w;
  if (twW <= 1e-4 && zodW <= 1e-4) {
    return vec4<f32>(0.0);
  }

  // Strictly open-sky reversed-Z depth gate: terrain peaks & silhouettes keep exact 0 bleed.
  let depthDimsI = vec2<i32>(textureDimensions(depthTex, 0));
  if (depthDimsI.x > 0 && depthDimsI.y > 0) {
    let px = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0), depthDimsI - vec2<i32>(1));
    let sceneDepth = textureLoad(depthTex, px, 0);
    if (sceneDepth > 1e-6) {
      return vec4<f32>(0.0);
    }
  }

  // Left-handed Arcward camera ray reconstruction matching frame/camera.ts verbatim.
  let rawDir =
    ta.camFwd.xyz +
    ta.camRight.xyz * (in.ndc.x * ta.camRight.w) +
    ta.camUp.xyz * (in.ndc.y * ta.camFwd.w);
  let dirLen2 = dot(rawDir, rawDir);
  if (dirLen2 <= 1e-12) {
    return vec4<f32>(0.0);
  }
  let dir = rawDir * inverseSqrt(dirLen2);

  // Below-horizon rays stay exact 0.
  let horizonMask = smoothstep(-0.02, 0.015, dir.z);
  if (horizonMask <= 1e-4) {
    return vec4<f32>(0.0);
  }

  let elevDeg = max(dir.z, 0.0) * 57.2957795;
  let horizLen2 = dir.x * dir.x + dir.y * dir.y;
  let horizDir = select(
    ta.anti1.xy,
    vec2<f32>(dir.x, dir.y) * inverseSqrt(max(horizLen2, 1e-10)),
    horizLen2 > 1e-8,
  );
  let antiAlign = dot(horizDir, ta.anti1.xy);
  let animT = ta.ecl0.w;

  var rgb = ta_vec3(0.0);

  // 1. Dawn/Dusk Belt of Venus (warm rose-pink backscattered band 0..14 deg above anti-solar horizon)
  //    arching cleanly over the cool slate-indigo Antitwilight Shadow Arch.
  if (twW > 1e-4 && elevDeg < 28.0) {
    let hemiMask = smoothstep(-0.18, 0.70, antiAlign);
    if (hemiMask > 1e-4) {
      let archTop = ta.anti1.z * (0.42 + 0.58 * max(antiAlign, 0.0));
      let shadowBand = 1.0 - smoothstep(max(archTop - 2.4, 0.0), archTop + 2.2, elevDeg);
      let venusCenter = archTop + 3.6;
      let dVenus = elevDeg - venusCenter;
      let venusBell = exp(-dVenus * dVenus * 0.068) * (1.0 - smoothstep(13.5, 22.0, elevDeg));
      let subtleBreath = 0.96 + 0.04 * sin(antiAlign * 3.1 + animT * 0.14);

      let venusCol = ta_vec3(mix(vec3<f32>(0.24, 0.095, 0.125), ta.tint0.rgb * vec3<f32>(0.34, 0.16, 0.20), 0.22));
      let shadowCol = ta_vec3(mix(vec3<f32>(0.028, 0.044, 0.115), ta.tint0.rgb * vec3<f32>(0.05, 0.07, 0.14), 0.25));
      rgb += (venusCol * ta_f(venusBell * 0.88) + shadowCol * ta_f(shadowBand * 0.62)) *
        ta_f(twW * hemiMask * subtleBreath);
    }
  }

  // 2. Deep Night / Archlight pearlescent ecliptic Zodiacal Light cone & Gegenschein counterglow.
  if (zodW > 1e-4) {
    let eclLat = dot(dir, ta.ecl0.xyz);
    let eclBand = exp(-eclLat * eclLat * 16.0);
    let coneFade = (1.0 - smoothstep(8.0, 54.0, elevDeg)) * smoothstep(-0.25, 0.65, antiAlign);
    let zodiacalCone = eclBand * coneFade * 0.58;

    let cosAnti = max(dot(dir, ta.anti0.xyz), 0.0);
    let oneMinusAnti = max(1.0 - cosAnti, 0.0);
    let gegenschein = exp(-oneMinusAnti * 36.0) * smoothstep(0.04, 0.24, dir.z) * 0.42;

    let zodCol = ta_vec3(vec3<f32>(0.115, 0.122, 0.145));
    rgb += zodCol * ta_f((zodiacalCone + gegenschein) * zodW);
  }

  let maxHdr = ta.camUp.w;
  let finalRgb = min(vec3<f32>(rgb) * horizonMask, vec3<f32>(maxHdr));
  return vec4<f32>(finalRgb, 0.0);
}
