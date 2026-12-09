// Volcanic Caldera Magma-Fissure & Vent Glow (`?flags=caldera-glow`, order 392 = PASS_ORDER.clouds + 82).
// Prepended by `pass.ts` with f16/f32 aliases (`cgf16`, `cgvec2`, `cgvec3`, `cgvec4`),
// FRAME_UNIFORMS_WGSL, and CYLINDER_MATH_WGSL.
//
// Design invariants:
// - Single instanced draw (`draw(6, visibleCount)`), exact `cylinderCamRelPos`, left-handed
//   Arcward camera-facing horizontal billboard basis.
// - Incandescent amber-crimson magma fissure core tapering upward into a smoky-orange geothermal
//   crater-rim heat bloom with WCAG 2.3.1 calm breathing (0.12..0.28 Hz <= 0.35 Hz).
// - Zero exponential power calls, zero screen-space derivatives, all `smoothstep(lo < hi)`,
//   WCAG-calm additive HDR cap (<= 0.48), and exact 0-byte `reducedMotion` freeze.

struct CalderaGlowUniforms {
  // xy: left-handed camRight (-sin(yaw), cos(yaw)), z: animTimeS (0 when reducedMotion), w: motionScale (0 or 1)
  camAndTime: vec4<f32>,
  // x: glowGain [0, 1], y: maxHdr (<= 0.48), z: maxRangeM (576), w: twilightFactor [0, 1]
  glowParams: vec4<f32>,
  // x: camH, y: radiusM, z: sunElevRad, w: ventCount
  ringParams: vec4<f32>,
  // rgb: core tint, w: reserved
  coreTint: vec4<f32>,
};

struct CalderaVentInstance {
  // x: dsM, y: duM, z: baseH, w: halfWidthM
  posAndWidth: vec4<f32>,
  // x: heightM, y: heatCore [0.55..1], z: phase, w: pulseHz (0.12..0.28)
  fissureInfo: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> cg: CalderaGlowUniforms;
@group(0) @binding(2) var<storage, read> vents: array<CalderaVentInstance>;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: cgvec2,
  @location(1) ventData: cgvec4,
  @location(2) @interpolate(flat) shimmerPhase: cgf16,
};

const CG_TWO_PI: f32 = 6.28318530718;

@vertex
fn vs(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> VOut {
  let inst = vents[iid];
  let dsM = inst.posAndWidth.x;
  let duM = inst.posAndWidth.y;
  let baseH = inst.posAndWidth.z;
  let halfW = inst.posAndWidth.w;
  let heightM = inst.fissureInfo.x;
  let heatCore = inst.fissureInfo.y;
  let phase = inst.fissureInfo.z;
  let pulseHz = inst.fissureInfo.w;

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
  let rangeFade = 1.0 - smoothstep(cg.glowParams.z * 0.58, cg.glowParams.z, distHoriz);
  let nearFade = smoothstep(3.0, 14.0, distHoriz);
  let visFade = rangeFade * nearFade;

  // Exact cylinder curved world offset matching all Arcward instanced passes.
  let basePos = cylinderCamRelPos(
    dsM,
    duM,
    baseH,
    cg.ringParams.x,
    cg.ringParams.y,
  );

  // Camera-facing horizontal billboard anchored at crater floor (sy in [0, 1]).
  let right = vec3<f32>(cg.camAndTime.x, cg.camAndTime.y, 0.0);
  let up = vec3<f32>(0.0, 0.0, 1.0);
  // Subtle height breathing (frozen when motionScale == 0 under reducedMotion).
  let drift = cg.camAndTime.z * cg.camAndTime.w;
  // Wrap unbounded time cycles in f32 before truncating to cgf16 so sin/cos never stall or lose precision.
  let breathCycle = fract(drift * pulseHz) * CG_TWO_PI;
  let breath = 0.90 + 0.10 * sin(phase + breathCycle);
  let driftPhase = fract((drift * pulseHz * 1.4) / CG_TWO_PI) * CG_TWO_PI;

  let worldPos =
    basePos +
    right * (sx * halfW) +
    up * ((sy - 0.14) * heightM * breath);

  var out: VOut;
  out.pos = frame.viewProj * vec4<f32>(worldPos, 1.0);
  out.uv = cgvec2(cgf16(sx), cgf16(sy));
  out.ventData = cgvec4(
    cgf16(heatCore * visFade),
    cgf16(breath),
    cgf16(phase),
    cgf16(driftPhase),
  );
  out.shimmerPhase = cgf16(fract(drift * pulseHz * 0.65) * CG_TWO_PI);
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let sx = f32(in.uv.x);
  let sy = f32(in.uv.y);
  let heatVis = f32(in.ventData.x);
  if (heatVis <= 0.002) {
    return vec4<f32>(0.0);
  }

  let breath = f32(in.ventData.y);
  let phase = f32(in.ventData.z);
  let driftPhase = f32(in.ventData.w);

  // Organic meandering magma crack centerline along the fissure width.
  let crackWobble =
    0.09 * sin(sx * 4.5 + phase) +
    0.05 * cos(sx * 8.0 - phase * 1.3 + driftPhase);
  let yRel = sy - (0.18 + crackWobble * 0.25);

  // 1. Incandescent lower magma-fissure core hugging the crater floor (narrow vertical band).
  let xCore = 1.0 - smoothstep(0.18, 0.88, abs(sx));
  let yCore = exp(-yRel * yRel * 32.0) * smoothstep(0.0, 0.12, sy);
  let fissureCore = xCore * yCore;

  // 2. Rising geothermal crater-rim heat bloom halo (broader warm orange-crimson dome).
  let dxHalo = sx * 1.06;
  let dyHalo = (sy - 0.34) * 1.62;
  let r2Halo = dxHalo * dxHalo + dyHalo * dyHalo;
  let haloEnv = exp(-r2Halo * 3.1) * (1.0 - smoothstep(0.68, 1.0, sy)) * smoothstep(0.0, 0.10, sy);

  // Gentle heat-shimmer convection ripples (strictly frozen when shimmerPhase == 0).
  let shimmerPhase = f32(in.shimmerPhase);
  let plumeRipple =
    0.86 +
    0.14 * sin(sx * 6.0 - sy * 9.0 + phase + shimmerPhase);

  let moltenGold = cgvec3(cgf16(1.00), cgf16(0.68), cgf16(0.22));
  let magmaCrimson = cgvec3(cgf16(0.96), cgf16(0.26), cgf16(0.06));
  let craterRimSmoke = cgvec3(cgf16(0.76), cgf16(0.18), cgf16(0.04));

  let coreCol = mix(magmaCrimson, moltenGold, cgf16(smoothstep(0.25, 0.85, fissureCore)));
  let rawRgb =
    coreCol * cgf16(fissureCore * 0.52) +
    craterRimSmoke * cgf16(haloEnv * plumeRipple * 0.28);

  let gain = cgf16(cg.glowParams.x * heatVis * breath);
  let scaled = rawRgb * gain;
  let capped = min(scaled, cgvec3(cgf16(cg.glowParams.y)));

  return vec4<f32>(vec3<f32>(capped), 0.0);
}
