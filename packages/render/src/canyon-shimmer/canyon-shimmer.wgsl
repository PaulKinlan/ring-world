// Sunlit Badlands & Desert Red-Rock Thermal Heat-Haze Shimmer (`?flags=canyon-shimmer`,
// unused order 327 = PASS_ORDER.clouds + 17). Prepended by `pass.ts` with f16/f32 aliases
// (`shf16`, `shvec2`, `shvec3`, `shvec4`), FRAME_UNIFORMS_WGSL, and CYLINDER_MATH_WGSL.
//
// Design invariants:
// - Single instanced draw (`draw(6, visibleCount)`), exact `cylinderCamRelPos`, left-handed
//   Arcward camera-facing horizontal billboard basis.
// - Upward convective wave-rippled golden-ochre & sun-baked sandstone heat-haze shimmer veils
//   (premultiplied alpha, WCAG-calm HDR cap <= 0.28).
// - Zero exponential power calls, zero screen-space derivatives, all `smoothstep(lo < hi)`,
//   and exact 0-byte `reducedMotion` freeze.

struct CanyonShimmerUniforms {
  // xy: left-handed camRight (-sin(yaw), cos(yaw)), z: animTimeS (0 when reducedMotion), w: motionScale (0 or 1)
  camAndTime: vec4<f32>,
  // x: shimmerGain [0, 1], y: maxHdr (<= 0.28), z: maxRangeM (576), w: sunHeat [0, 1]
  shimmerParams: vec4<f32>,
  // x: camH, y: radiusM, z: sunElevRad, w: veilCount
  ringParams: vec4<f32>,
  // rgb: golden-ochre heat haze tint, w: reserved
  heatTint: vec4<f32>,
};

struct CanyonShimmerInstance {
  // x: dsM, y: duM, z: baseH, w: halfWidthM
  posAndWidth: vec4<f32>,
  // x: heightM, y: warmthBias [0, 1], z: phase, w: riseRate
  veilInfo: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> sh: CanyonShimmerUniforms;
@group(0) @binding(2) var<storage, read> veils: array<CanyonShimmerInstance>;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: shvec2,
  @location(1) veilData: shvec4,
};

const SH_TWO_PI: f32 = 6.28318530718;

@vertex
fn vs(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> VOut {
  var out: VOut;
  out.uv = shvec2(shf16(0.0));
  out.veilData = shvec4(shf16(0.0));
  let inst = veils[iid];
  let dsM = inst.posAndWidth.x;
  let duM = inst.posAndWidth.y;
  let baseH = inst.posAndWidth.z;
  let halfW = inst.posAndWidth.w;
  let heightM = inst.veilInfo.x;
  let warmthBias = select(0.5, clamp(inst.veilInfo.y, 0.0, 1.0), inst.veilInfo.y >= 0.0 && inst.veilInfo.y <= 1e20);
  let phase = select(0.0, inst.veilInfo.z, inst.veilInfo.z >= -1e4 && inst.veilInfo.z <= 1e4);
  let riseRate = select(0.25, clamp(inst.veilInfo.w, 0.0, 4.0), inst.veilInfo.w >= 0.0 && inst.veilInfo.w <= 1e20);

  let maxRangeM = max(24.0, select(576.0, sh.shimmerParams.z, sh.shimmerParams.z > 0.0 && sh.shimmerParams.z <= 1e20));
  let distHoriz = sqrt(max(0.0, dsM * dsM + duM * duM));
  let rangeFade = 1.0 - smoothstep(maxRangeM * 0.56, maxRangeM, distHoriz);
  let nearFade = smoothstep(5.0, 18.0, distHoriz);
  let visFade = rangeFade * nearFade;
  let rawGain = sh.shimmerParams.x;
  if (!(visFade > 0.002) || !(visFade <= 1.0) || !(rawGain > 1e-4) || !(rawGain <= 1e20)) {
    out.pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
    return out;
  }

  // Quad corners: 0=(-1,0), 1=(1,0), 2=(1,1), 3=(-1,0), 4=(1,1), 5=(-1,1)
  var sx: f32 = -1.0;
  var sy: f32 = 0.0;
  if (vid == 1u || vid == 2u || vid == 4u) {
    sx = 1.0;
  }
  if (vid == 2u || vid == 4u || vid == 5u) {
    sy = 1.0;
  }

  let basePos = cylinderCamRelPos(
    dsM,
    duM,
    baseH,
    sh.ringParams.x,
    sh.ringParams.y,
  );

  let right = vec3<f32>(sh.camAndTime.x, sh.camAndTime.y, 0.0);
  let up = vec3<f32>(0.0, 0.0, 1.0);
  let animT = select(0.0, sh.camAndTime.z, sh.camAndTime.z >= -1e6 && sh.camAndTime.z <= 1e6);
  let motionScale = select(0.0, clamp(sh.camAndTime.w, 0.0, 1.0), sh.camAndTime.w >= 0.0 && sh.camAndTime.w <= 1e20);
  let drift = animT * motionScale;
  let riseCycle = fract(drift * riseRate);

  // Gentle convective horizontal sway as heated air rises off canyon rock (frozen at drift == 0).
  let swayM = sin(sy * 3.1 + phase - riseCycle * SH_TWO_PI) * (sy * 1.4);
  let worldPos =
    basePos +
    right * (sx * halfW + swayM) +
    up * (sy * heightM);

  out.pos = frame.viewProj * vec4<f32>(worldPos, 1.0);
  out.uv = shvec2(shf16(sx), shf16(sy));
  out.veilData = shvec4(
    shf16(visFade),
    shf16(warmthBias),
    shf16(phase),
    shf16(riseCycle),
  );
  return out;
}

// Metal-3 fast-math-safe ordered-comparison f32 hue-preserving HDR cap (no self-equality).
fn clampCanyonShimmerHdr(rgb: vec3<f32>, maxHdr: f32) -> vec3<f32> {
  let safeCap = select(0.28, min(maxHdr, 4.0), maxHdr > 0.0 && maxHdr <= 1e20);
  let r = select(select(0.0, safeCap, rgb.r > 1e20), rgb.r, rgb.r >= 0.0 && rgb.r <= 1e20);
  let g = select(select(0.0, safeCap, rgb.g > 1e20), rgb.g, rgb.g >= 0.0 && rgb.g <= 1e20);
  let b = select(select(0.0, safeCap, rgb.b > 1e20), rgb.b, rgb.b >= 0.0 && rgb.b <= 1e20);
  let clean = vec3<f32>(r, g, b);
  let peak = max(clean.r, max(clean.g, clean.b));
  let scale = select(1.0, safeCap / max(peak, 1e-6), peak > safeCap);
  return clean * scale;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let sx = f32(in.uv.x);
  let sy = f32(in.uv.y);
  let visFade = f32(in.veilData.x);
  if (!(visFade > 0.002)) {
    return vec4<f32>(0.0);
  }

  let warmthBias = f32(in.veilData.y);
  let phase = f32(in.veilData.z);
  let riseCycle = f32(in.veilData.w);

  // Soft convective thermal envelope: strongest near baked sandstone floor, fading cleanly aloft.
  let xEnv = 1.0 - smoothstep(0.28, 1.0, abs(sx));
  let yEnv = smoothstep(0.0, 0.14, sy) * (1.0 - smoothstep(0.45, 1.0, sy));
  let env = xEnv * yEnv;
  if (!(env > 0.002)) {
    return vec4<f32>(0.0);
  }

  // Upward-travelling convective refraction waves (strictly frozen when riseCycle == 0).
  let risePhase = sy * 12.0 - riseCycle * SH_TWO_PI * 1.6;
  let waveA = 0.5 + 0.5 * sin(risePhase + sx * 5.0 + phase);
  let waveB = 0.5 + 0.5 * cos(risePhase * 1.7 - sx * 9.0 - phase * 1.3);
  let ripple = 0.45 + 0.35 * waveA + 0.20 * waveB;

  let shimmerGain = select(0.0, clamp(sh.shimmerParams.x, 0.0, 2.0), sh.shimmerParams.x > 0.0 && sh.shimmerParams.x <= 1e20);
  let sunHeat = select(0.0, clamp(sh.shimmerParams.w, 0.0, 1.0), sh.shimmerParams.w >= 0.0 && sh.shimmerParams.w <= 1e20);
  let alpha = clamp(env * ripple * shimmerGain * visFade * 0.34, 0.0, 0.36);

  // Warm sun-baked ochre core blending to luminous amber-gold air radiance aloft.
  let ochreR = select(1.0, min(sh.heatTint.r, 4.0), sh.heatTint.r >= 0.0 && sh.heatTint.r <= 1e20);
  let ochreG = select(0.72, min(sh.heatTint.g, 4.0), sh.heatTint.g >= 0.0 && sh.heatTint.g <= 1e20);
  let ochreB = select(0.36, min(sh.heatTint.b, 4.0), sh.heatTint.b >= 0.0 && sh.heatTint.b <= 1e20);
  let ochre = vec3<f32>(ochreR, ochreG, ochreB);
  let sunlitGold = vec3<f32>(1.00, 0.86, 0.54);
  let col = mix(ochre, sunlitGold, clamp(sy * 0.65 + warmthBias * 0.35, 0.0, 1.0));

  let premulRgb = col * (alpha * (0.78 + 0.22 * sunHeat));
  let cappedRgb = clampCanyonShimmerHdr(premulRgb, sh.shimmerParams.y);
  return vec4<f32>(cappedRgb, alpha);
}
