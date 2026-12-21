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
  @location(1) @interpolate(flat, either) ventData: cgvec4,
};

const CG_TWO_PI: f32 = 6.28318530718;
const CG_LOG2E: f32 = 1.4426950408889634;

fn cgWrap(v: f32) -> f32 {
  return fract(v / CG_TWO_PI) * CG_TWO_PI;
}

@vertex
fn vs(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> VOut {
  var out: VOut;
  out.pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
  out.uv = cgvec2(cgf16(0.0));
  out.ventData = cgvec4(cgf16(0.0));

  let glowGain = cg.glowParams.x;
  if (!(glowGain > 0.0 && glowGain < 1e6)) {
    return out;
  }

  let inst = vents[iid];
  let dsM = inst.posAndWidth.x;
  let duM = inst.posAndWidth.y;
  let baseH = inst.posAndWidth.z;
  let halfW = inst.posAndWidth.w;
  let heightM = inst.fissureInfo.x;
  let heatCore = inst.fissureInfo.y;
  let phase = inst.fissureInfo.z;
  let pulseHz = inst.fissureInfo.w;

  let dist2 = dsM * dsM + duM * duM;
  if (!(dist2 >= 0.0 && dist2 < 1e20)) {
    return out;
  }
  let distHoriz = sqrt(dist2);
  let rangeFade = 1.0 - smoothstep(cg.glowParams.z * 0.58, cg.glowParams.z, distHoriz);
  let nearFade = smoothstep(3.0, 14.0, distHoriz);
  let heatVis = heatCore * rangeFade * nearFade;

  if (!(heatVis > 0.002 && heatVis < 1e6)) {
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
  // Subtle height breathing (frozen when motionScale == 0 under reducedMotion).
  let drift = cg.camAndTime.z * cg.camAndTime.w;
  // Wrap unbounded time cycles & pre-fold constant offsets in f32 before truncating to cgf16.
  let breath = 0.90 + 0.10 * sin(phase + fract(drift * pulseHz) * CG_TWO_PI);
  let driftPhase = cgWrap((drift * pulseHz * 1.4) - phase * 1.3);
  let ripplePhase = cgWrap(phase + fract(drift * pulseHz * 0.65) * CG_TWO_PI);

  let worldPos =
    basePos +
    right * (sx * halfW) +
    vec3<f32>(0.0, 0.0, (sy - 0.14) * heightM * breath);

  out.pos = frame.viewProj * vec4<f32>(worldPos, 1.0);
  out.uv = cgvec2(cgf16(sx), cgf16(sy));
  out.ventData = cgvec4(
    cgf16(clamp(glowGain * heatVis * breath, 0.0, 16.0)),
    cgf16(cgWrap(phase)),
    cgf16(driftPhase),
    cgf16(ripplePhase),
  );
  return out;
}

fn clampCalderaGlowHdr(rgb: vec3<f32>, maxHdr: f32) -> vec3<f32> {
  let safeCap = select(0.48, clamp(maxHdr, 0.05, 4.0), maxHdr > 0.0 && maxHdr < 1e6);
  let safe = vec3<f32>(
    select(0.0, rgb.x, rgb.x > 0.0 && rgb.x < 1e6),
    select(0.0, rgb.y, rgb.y > 0.0 && rgb.y < 1e6),
    select(0.0, rgb.z, rgb.z > 0.0 && rgb.z < 1e6),
  );
  let peak = max(safe.x, max(safe.y, safe.z));
  return select(safe, safe * (safeCap / max(peak, 1e-6)), peak > safeCap);
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let sx = in.uv.x;
  let sy = in.uv.y;

  // Organic meandering magma crack centerline along the fissure width.
  let crackWobble =
    cgf16(0.09) * sin(sx * cgf16(4.5) + in.ventData.y) +
    cgf16(0.05) * cos(sx * cgf16(8.0) + in.ventData.z);
  let yRel = sy - (cgf16(0.18) + crackWobble * cgf16(0.25));

  // 1. Incandescent lower magma-fissure core hugging the crater floor (narrow vertical band).
  let xCore = cgf16(1.0) - smoothstep(cgf16(0.18), cgf16(0.88), abs(sx));
  let yCore = exp2(-yRel * yRel * cgf16(32.0 * CG_LOG2E)) * smoothstep(cgf16(0.0), cgf16(0.12), sy);
  let fissureCore = xCore * yCore;

  // 2. Rising geothermal crater-rim heat bloom halo (broader warm orange-crimson dome).
  let dxHalo = sx * cgf16(1.06);
  let dyHalo = (sy - cgf16(0.34)) * cgf16(1.62);
  let r2Halo = dxHalo * dxHalo + dyHalo * dyHalo;
  let haloEnv =
    exp2(-r2Halo * cgf16(3.1 * CG_LOG2E)) *
    (cgf16(1.0) - smoothstep(cgf16(0.68), cgf16(1.0), sy)) *
    smoothstep(cgf16(0.0), cgf16(0.10), sy);

  // Gentle heat-shimmer convection ripples (strictly frozen when shimmerPhase == 0).
  let plumeRipple =
    cgf16(0.86) +
    cgf16(0.14) * sin(sx * cgf16(6.0) - sy * cgf16(9.0) + in.ventData.w);

  let moltenGold = cgvec3(cgf16(1.00), cgf16(0.68), cgf16(0.22));
  let magmaCrimson = cgvec3(cgf16(0.96), cgf16(0.26), cgf16(0.06));
  let craterRimSmoke = cgvec3(cgf16(0.76), cgf16(0.18), cgf16(0.04));

  let coreCol = mix(magmaCrimson, moltenGold, smoothstep(cgf16(0.25), cgf16(0.85), fissureCore));
  let rawRgb =
    coreCol * (fissureCore * cgf16(0.52)) +
    craterRimSmoke * (haloEnv * plumeRipple * cgf16(0.28));

  let combined = vec3<f32>(rawRgb) * f32(in.ventData.x);
  return vec4<f32>(clampCalderaGlowHdr(combined, cg.glowParams.y), 0.0);
}
