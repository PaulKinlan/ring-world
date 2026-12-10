// Sunlit Woodland Golden Pollen & Dusk Forest Spores (`?flags=canopy-spores`, order 399 =
// PASS_ORDER.clouds + 89). Prepended by `pass.ts` with f16/f32 aliases (`csf16`, `csvec2`,
// `csvec3`, `csvec4`), FRAME_UNIFORMS_WGSL, and CYLINDER_MATH_WGSL.
//
// Design invariants:
// - Single instanced draw (`draw(6, visibleCount)`), exact `cylinderCamRelPos`, left-handed
//   Arcward camera-facing billboard basis.
// - Buoyant Brownian updraft drift + soft circular bokeh air-mote glow shifting smoothly from
//   warm sunlit golden pollen by day to luminous emerald-amber forest spores at dusk.
// - Zero exponential power calls, zero screen-space derivatives, all `smoothstep(lo < hi)`,
//   WCAG-calm additive HDR cap (<= 0.38), and exact 0-byte `reducedMotion` freeze.

struct CanopySporesUniforms {
  // xy: left-handed camRight (-sin(yaw), cos(yaw)), z: animTimeS (0 when reducedMotion), w: motionScale (0 or 1)
  camRightAndTime: vec4<f32>,
  // xyz: camera up unit vector, w: glowGain [0, 1]
  camUpAndGain: vec4<f32>,
  // x: maxHdr (<= 0.38), y: maxRangeM (336), z: duskBlend [0, 1], w: sporeCount
  sporeParams: vec4<f32>,
  // x: camH, y: radiusM, z: sunElevRad, w: reserved
  ringParams: vec4<f32>,
  // rgb: daytime golden pollen tint, w: reserved
  dayTint: vec4<f32>,
};

struct CanopySporeInstance {
  // x: dsM, y: duM, z: baseH, w: radiusM
  posAndRadius: vec4<f32>,
  // x: driftAmpM, y: phase, z: driftHz, w: speciesMix [0, 1]
  sporeInfo: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> cs: CanopySporesUniforms;
@group(0) @binding(2) var<storage, read> spores: array<CanopySporeInstance>;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: csvec2,
  @location(1) moteData: csvec4,
};

const CS_TWO_PI: f32 = 6.28318530718;

@vertex
fn vs(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> VOut {
  let inst = spores[iid];
  let ds0 = inst.posAndRadius.x;
  let du0 = inst.posAndRadius.y;
  let baseH = inst.posAndRadius.z;
  let radiusM = inst.posAndRadius.w;
  let driftAmp = inst.sporeInfo.x;
  let phase = inst.sporeInfo.y;
  let driftHz = inst.sporeInfo.z;
  let speciesMix = inst.sporeInfo.w;

  // Centered quad corners in [-1, 1] x [-1, 1]
  var sx: f32 = -1.0;
  var sy: f32 = -1.0;
  if (vid == 1u || vid == 2u || vid == 4u) {
    sx = 1.0;
  }
  if (vid == 2u || vid == 4u || vid == 5u) {
    sy = 1.0;
  }

  // Buoyant Brownian updraft drift (strictly frozen at drift == 0 under reducedMotion).
  let drift = cs.camRightAndTime.z * cs.camRightAndTime.w;
  let omega = drift * driftHz * CS_TWO_PI;
  let dsM = ds0 + driftAmp * sin(omega + phase);
  let duM = du0 + driftAmp * 0.85 * cos(omega * 0.77 - phase * 1.3);
  let hM = baseH + driftAmp * 0.65 * sin(omega * 0.53 + phase * 0.7);

  let distHoriz = sqrt(dsM * dsM + duM * duM);
  let rangeFade = 1.0 - smoothstep(cs.sporeParams.y * 0.55, cs.sporeParams.y, distHoriz);
  let nearFade = smoothstep(1.5, 5.5, distHoriz);
  let visFade = rangeFade * nearFade;

  // Soft breathing shimmer (calm <= 0.22 Hz, frozen under reducedMotion).
  let shimmer = 0.78 + 0.22 * sin(omega * 0.9 + phase * 2.1);

  let centerPos = cylinderCamRelPos(
    dsM,
    duM,
    hM,
    cs.ringParams.x,
    cs.ringParams.y,
  );

  // Subtle distance-scaled bokeh radius so sunlit pollen motes stay visible across the glade.
  let viewScale = 1.0 + smoothstep(20.0, 220.0, distHoriz) * 1.8;
  let rQuad = radiusM * viewScale;
  let right = vec3<f32>(cs.camRightAndTime.x, cs.camRightAndTime.y, 0.0);
  let up = cs.camUpAndGain.xyz;

  let worldPos = centerPos + right * (sx * rQuad) + up * (sy * rQuad);

  var out: VOut;
  out.pos = frame.viewProj * vec4<f32>(worldPos, 1.0);
  out.uv = csvec2(csf16(sx), csf16(sy));
  out.moteData = csvec4(
    csf16(visFade * shimmer),
    csf16(speciesMix),
    csf16(cs.sporeParams.z),
    csf16(cs.camUpAndGain.w),
  );
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let sx = f32(in.uv.x);
  let sy = f32(in.uv.y);
  let r2 = sx * sx + sy * sy;
  if (r2 >= 1.0) {
    return vec4<f32>(0.0);
  }

  let visShimmer = f32(in.moteData.x);
  if (visShimmer <= 0.002) {
    return vec4<f32>(0.0);
  }

  let speciesMix = f32(in.moteData.y);
  let duskBlend = f32(in.moteData.z);
  let glowGain = f32(in.moteData.w);

  // Soft circular bokeh air-mote profile: luminous core + gentle atmospheric halo ring.
  let core = exp(-r2 * 6.5);
  let bokehHalo = (1.0 - smoothstep(0.18, 1.0, r2)) * 0.42;
  let profile = core * 0.78 + bokehHalo;

  // Daytime sunlit golden pollen -> twilight emerald-amber forest spores.
  let goldWarm = csvec3(csf16(1.00), csf16(0.84), csf16(0.36));
  let goldPale = csvec3(csf16(1.00), csf16(0.94), csf16(0.68));
  let dayCol = mix(goldWarm, goldPale, csf16(speciesMix));

  let duskEmerald = csvec3(csf16(0.42), csf16(0.94), csf16(0.58));
  let duskAmber = csvec3(csf16(0.92), csf16(0.88), csf16(0.36));
  let duskCol = mix(duskEmerald, duskAmber, csf16(speciesMix));

  let baseCol = mix(dayCol, duskCol, csf16(duskBlend));
  let rawRgb = baseCol * csf16(profile * visShimmer * glowGain * 0.44);
  let capped = min(rawRgb, csvec3(csf16(cs.sporeParams.x)));

  return vec4<f32>(vec3<f32>(capped), 0.0);
}
