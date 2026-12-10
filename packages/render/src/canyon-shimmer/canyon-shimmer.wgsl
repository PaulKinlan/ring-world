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
  let inst = veils[iid];
  let dsM = inst.posAndWidth.x;
  let duM = inst.posAndWidth.y;
  let baseH = inst.posAndWidth.z;
  let halfW = inst.posAndWidth.w;
  let heightM = inst.veilInfo.x;
  let warmthBias = inst.veilInfo.y;
  let phase = inst.veilInfo.z;
  let riseRate = inst.veilInfo.w;

  // Quad corners: 0=(-1,0), 1=(1,0), 2=(1,1), 3=(-1,0), 4=(1,1), 5=(-1,1)
  var sx: f32 = -1.0;
  var sy: f32 = 0.0;
  if (vid == 1u || vid == 2u || vid == 4u) {
    sx = 1.0;
  }
  if (vid == 2u || vid == 4u || vid == 5u) {
    sy = 1.0;
  }

  let distHoriz = sqrt(dsM * dsM + duM * duM);
  let rangeFade = 1.0 - smoothstep(sh.shimmerParams.z * 0.56, sh.shimmerParams.z, distHoriz);
  let nearFade = smoothstep(5.0, 18.0, distHoriz);
  let visFade = rangeFade * nearFade;

  let basePos = cylinderCamRelPos(
    dsM,
    duM,
    baseH,
    sh.ringParams.x,
    sh.ringParams.y,
  );

  let right = vec3<f32>(sh.camAndTime.x, sh.camAndTime.y, 0.0);
  let up = vec3<f32>(0.0, 0.0, 1.0);
  let drift = sh.camAndTime.z * sh.camAndTime.w;

  // Gentle convective horizontal sway as heated air rises off canyon rock (frozen at drift == 0).
  let swayM = sin(sy * 3.1 + phase - drift * riseRate * SH_TWO_PI) * (sy * 1.4);
  let worldPos =
    basePos +
    right * (sx * halfW + swayM) +
    up * (sy * heightM);

  var out: VOut;
  out.pos = frame.viewProj * vec4<f32>(worldPos, 1.0);
  out.uv = shvec2(shf16(sx), shf16(sy));
  out.veilData = shvec4(
    shf16(visFade),
    shf16(warmthBias),
    shf16(phase),
    shf16(drift * riseRate),
  );
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let sx = f32(in.uv.x);
  let sy = f32(in.uv.y);
  let visFade = f32(in.veilData.x);
  if (visFade <= 0.002) {
    return vec4<f32>(0.0);
  }

  let warmthBias = f32(in.veilData.y);
  let phase = f32(in.veilData.z);
  let riseCycle = f32(in.veilData.w);

  // Soft convective thermal envelope: strongest near baked sandstone floor, fading cleanly aloft.
  let xEnv = 1.0 - smoothstep(0.28, 1.0, abs(sx));
  let yEnv = smoothstep(0.0, 0.14, sy) * (1.0 - smoothstep(0.45, 1.0, sy));
  let env = xEnv * yEnv;
  if (env <= 0.002) {
    return vec4<f32>(0.0);
  }

  // Upward-travelling convective refraction waves (strictly frozen when riseCycle == 0).
  let risePhase = sy * 12.0 - riseCycle * SH_TWO_PI * 1.6;
  let waveA = 0.5 + 0.5 * sin(risePhase + sx * 5.0 + phase);
  let waveB = 0.5 + 0.5 * cos(risePhase * 1.7 - sx * 9.0 - phase * 1.3);
  let ripple = 0.45 + 0.35 * waveA + 0.20 * waveB;

  let alpha = clamp(env * ripple * sh.shimmerParams.x * visFade * 0.34, 0.0, 0.36);

  // Warm sun-baked ochre core blending to luminous amber-gold air radiance aloft.
  let ochre = shvec3(
    shf16(sh.heatTint.r),
    shf16(sh.heatTint.g),
    shf16(sh.heatTint.b),
  );
  let sunlitGold = shvec3(shf16(1.00), shf16(0.86), shf16(0.54));
  let col = mix(ochre, sunlitGold, shf16(clamp(sy * 0.65 + warmthBias * 0.35, 0.0, 1.0)));

  let premulRgb = col * shf16(alpha * (0.78 + 0.22 * sh.shimmerParams.w));
  let cappedRgb = min(premulRgb, shvec3(shf16(sh.shimmerParams.y)));
  return vec4<f32>(vec3<f32>(cappedRgb), alpha);
}
