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

// True when hardware reversed-Z depthCompare ('greater-equal' at z = 1e-6) rejects terrain
// in Early-Z without per-pixel fragment textureLoad(depthTex).
override TA_HW_DEPTH: bool = false;

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> ta: TwilightArchUniforms;
@group(0) @binding(2) var depthTex: texture_depth_2d;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) rawDir: vec3<f32>,
  @location(1) @interpolate(flat) venusCol: vec3<f32>,
  @location(2) @interpolate(flat) shadowCol: vec3<f32>,
};

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> VOut {
  let p = vec2<f32>(f32((vid << 1u) & 2u), f32(vid & 2u));
  let ndc = p * 2.0 - 1.0;
  // Retain VS depthTex dimensions check on all variants so Metal 3 keeps readOnlyDepth scheduling hazard-free.
  let depthDims = vec2<i32>(textureDimensions(depthTex, 0));
  let depthMissing = depthDims.x <= 0 || depthDims.y <= 0;
  let outZ = select(select(0.0, 1e-6, TA_HW_DEPTH), 2.0, depthMissing);
  var out: VOut;
  out.pos = vec4<f32>(ndc, outZ, 1.0);
  // Linearly interpolate unnormalized left-handed Arcward camera ray across fullscreen triangle.
  out.rawDir =
    ta.camFwd.xyz +
    ta.camRight.xyz * (ndc.x * ta.camRight.w) +
    ta.camUp.xyz * (ndc.y * ta.camFwd.w);
  out.venusCol =
    mix(vec3<f32>(0.24, 0.095, 0.125), ta.tint0.rgb * vec3<f32>(0.34, 0.16, 0.20), 0.22) * 0.88;
  out.shadowCol =
    mix(vec3<f32>(0.028, 0.044, 0.115), ta.tint0.rgb * vec3<f32>(0.05, 0.07, 0.14), 0.25) * 0.62;
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let twW = ta.anti0.w;
  let zodW = ta.anti1.w;
  if (twW <= 1e-4 && zodW <= 1e-4) {
    return vec4<f32>(0.0);
  }

  let dirLen2 = dot(in.rawDir, in.rawDir);
  if (dirLen2 <= 1e-12) {
    return vec4<f32>(0.0);
  }
  let dir = in.rawDir * inverseSqrt(dirLen2);
  if (dir.z <= -0.02) {
    return vec4<f32>(0.0);
  }

  // Strictly open-sky reversed-Z depth gate: hardware Early-Z when TA_HW_DEPTH=true,
  // or software textureLoad(depthTex) fallback when coalescing into a depthless pass.
  if (!TA_HW_DEPTH) {
    let depthDimsI = vec2<i32>(textureDimensions(depthTex, 0));
    if (depthDimsI.x > 0 && depthDimsI.y > 0) {
      let px = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0), depthDimsI - vec2<i32>(1));
      let sceneDepth = textureLoad(depthTex, px, 0);
      if (sceneDepth > 1e-6) {
        return vec4<f32>(0.0);
      }
    }
  }

  // Below-horizon rays stay exact 0.
  let horizonMask = ta_f(smoothstep(-0.02, 0.015, dir.z));
  if (f32(horizonMask) <= 1e-4) {
    return vec4<f32>(0.0);
  }

  let elevDeg = ta_f(max(dir.z, 0.0) * 57.2957795);
  let horizLen2 = dir.x * dir.x + dir.y * dir.y;
  let horizDir = select(
    ta.anti1.xy,
    vec2<f32>(dir.x, dir.y) * inverseSqrt(max(horizLen2, 1e-10)),
    horizLen2 > 1e-8,
  );
  let antiAlign = ta_f(dot(horizDir, ta.anti1.xy));

  var rgb = ta_vec3(0.0);

  // 1. Dawn/Dusk Belt of Venus arching cleanly over the Antitwilight Shadow Arch.
  if (twW > 1e-4 && f32(elevDeg) < 28.0) {
    let hemiMask = smoothstep(ta_f(-0.18), ta_f(0.70), antiAlign);
    if (f32(hemiMask) > 1e-4) {
      let archTop = ta_f(ta.anti1.z) * (ta_f(0.42) + ta_f(0.58) * max(antiAlign, ta_f(0.0)));
      let shadowBand =
        ta_f(1.0) - smoothstep(max(archTop - ta_f(2.4), ta_f(0.0)), archTop + ta_f(2.2), elevDeg);
      let dVenus = elevDeg - (archTop + ta_f(3.6));
      let venusBell =
        exp2(-(dVenus * dVenus) * ta_f(0.09810326)) *
        (ta_f(1.0) - smoothstep(ta_f(13.5), ta_f(22.0), elevDeg));
      let subtleBreath =
        ta_f(0.96) + ta_f(0.04) * sin(antiAlign * ta_f(3.1) + ta_f(ta.ecl0.w * 0.14));
      rgb +=
        (ta_vec3(in.venusCol) * venusBell + ta_vec3(in.shadowCol) * shadowBand) *
        (ta_f(twW) * hemiMask * subtleBreath);
    }
  }

  // 2. Deep Night / Archlight pearlescent ecliptic Zodiacal Light cone & Gegenschein counterglow.
  if (zodW > 1e-4) {
    let eclLat = ta_f(dot(dir, ta.ecl0.xyz));
    let eclBand = exp2(-(eclLat * eclLat) * ta_f(23.083121));
    let coneFade =
      (ta_f(1.0) - smoothstep(ta_f(8.0), ta_f(54.0), elevDeg)) *
      smoothstep(ta_f(-0.25), ta_f(0.65), antiAlign);
    let cosAnti = max(dot(dir, ta.anti0.xyz), 0.0);
    let oneMinusAnti = ta_f(max(1.0 - cosAnti, 0.0));
    let gegenschein =
      exp2(-oneMinusAnti * ta_f(51.937021)) * ta_f(smoothstep(0.04, 0.24, dir.z)) * ta_f(0.42);
    let zodCol = ta_vec3(0.115, 0.122, 0.145);
    rgb += zodCol * ((eclBand * coneFade * ta_f(0.58) + gegenschein) * ta_f(zodW));
  }

  let maxHdr = ta_vec3(ta_f(ta.camUp.w));
  return vec4<f32>(vec3<f32>(min(rgb * horizonMask, maxHdr)), 0.0);
}
