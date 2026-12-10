// Rising Volcanic Caldera Incandescent Embers & Ash Drift (`?flags=volcanic-embers`, order 361).
// Prepended by `pass.ts` with f16/f32 type aliases (`vef16`, `vevec2..vevec4`),
// FRAME_UNIFORMS_WGSL, and CYLINDER_MATH_WGSL.
//
// Design invariants:
// - Single instanced draw call (`draw(6, visible)`) coalesced into depth-attached
//   `ctx.sharedColorPass` with additive blend (`one`, `one`), `depthWriteEnabled: false`,
//   and reversed-Z `depthCompare: 'greater-equal'`.
// - Helically rising, vertically-streaked molten gold -> amber -> crimson volcanic embers
//   with algebraic x^4 flicker (zero power calls, zero screen-space derivatives).
// - WCAG-calm additive HDR cap (<= 0.55) and exact 0-byte `reducedMotion` freeze.

struct VolcanicEmbersUniforms {
  // x: animTimeS (0 when reducedMotion), y: glowGain [0, 1], z: maxHdrCap (0.55), w: motionScale
  params: vec4<f32>,
  // xyz: left-handed camera right unit vector (-sin(yaw), cos(yaw), 0), w: daylight [0, 1]
  camRight: vec4<f32>,
  // xyz: camera up unit vector, w: reserved
  camUp: vec4<f32>,
  // reserved
  extra: vec4<f32>,
};

struct EmberInstance {
  // x: cam-rel ds, y: cam-rel du, z: ventH (m), w: riseHeightM
  posRise: vec4<f32>,
  // x: phase [0, 1], y: riseRate, z: flickerHz, w: sizeM
  style: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> ve: VolcanicEmbersUniforms;
@group(0) @binding(2) var<storage, read> veEmbers: array<EmberInstance>;

struct VOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) localUv: vevec2,
  @location(1) emberMeta: vevec4,
};

fn veFiniteF32(v: f32) -> bool {
  return v > -1.0e30 && v < 1.0e30;
}

fn veFiniteVec3(v: vec3<f32>) -> bool {
  return veFiniteF32(v.x) && veFiniteF32(v.y) && veFiniteF32(v.z);
}

fn veFiniteVec4(v: vec4<f32>) -> bool {
  return veFiniteF32(v.x) && veFiniteF32(v.y) && veFiniteF32(v.z) && veFiniteF32(v.w);
}

fn veSafeF16Scalar(v: f32) -> vef16 {
  return vef16(clamp(select(0.0, v, veFiniteF32(v)), -60000.0, 60000.0));
}

fn clampVolcanicEmberHdr(rgb: vec3<f32>, maxHdr: f32) -> vec3<f32> {
  let safeCap = select(0.0, max(maxHdr, 0.0), veFiniteF32(maxHdr));
  let clean = vec3<f32>(
    select(0.0, max(rgb.x, 0.0), veFiniteF32(rgb.x)),
    select(0.0, max(rgb.y, 0.0), veFiniteF32(rgb.y)),
    select(0.0, max(rgb.z, 0.0), veFiniteF32(rgb.z)),
  );
  let peak = max(clean.x, max(clean.y, clean.z));
  if (peak <= safeCap) {
    return clean;
  }
  return clean * (safeCap / max(peak, 1e-6));
}

fn veCulledVOut() -> VOut {
  var out: VOut;
  out.clipPos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
  out.localUv = vevec2(vef16(0.0), vef16(0.0));
  out.emberMeta = vevec4(vef16(0.0), vef16(0.0), vef16(0.0), vef16(0.0));
  return out;
}

@vertex
fn vs(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> VOut {
  let inst = veEmbers[iid];
  // Strictly per-instance offscreen cull BEFORE vid corner expansion so malformed/hidden embers never stretch across clip space.
  let instValid =
    veFiniteVec4(inst.posRise) &&
    veFiniteVec4(inst.style) &&
    veFiniteVec4(ve.params) &&
    veFiniteVec3(ve.camRight.xyz) &&
    veFiniteVec3(ve.camUp.xyz) &&
    inst.style.w > 0.01 &&
    ve.params.y > 0.003 &&
    ve.params.z > 0.001;
  if (!instValid) {
    return veCulledVOut();
  }

  var qx: f32 = -1.0;
  var qy: f32 = -1.0;
  if (vid == 1u || vid == 3u || vid == 4u) {
    qx = 1.0;
  }
  if (vid == 2u || vid == 4u || vid == 5u) {
    qy = 1.0;
  }

  let phase = inst.style.x;
  let riseRate = inst.style.y;
  let flickerHz = inst.style.z;
  let sizeM = inst.style.w;

  // Strictly 0 drift under reducedMotion (exact 0-byte freeze across time).
  let drift = ve.params.x * ve.params.w;
  let age = fract(phase + drift * riseRate);

  // Rising helical convection spiral above volcanic vent.
  let spiralAng = phase * 6.2831853 + age * 8.2;
  let spiralR = 2.5 + 10.5 * age;
  let ds = inst.posRise.x + cos(spiralAng) * spiralR;
  let du = inst.posRise.y + sin(spiralAng) * spiralR;
  let worldH = inst.posRise.z + 2.0 + age * inst.posRise.w;

  let centerCamRel = cylinderCamRelPos(ds, du, worldH, frame.cameraRing.z, frame.ring.x);

  // Algebraic x^4 incandescent ember flicker (zero power calls).
  let rawFlk = 0.5 + 0.5 * sin(phase * 13.7 + drift * flickerHz);
  let f2 = rawFlk * rawFlk;
  let flicker = 0.36 + 0.64 * (f2 * f2);

  // Smooth birth fade-in and upper-altitude thermal cooling fade-out.
  let lifeEnv = smoothstep(0.0, 0.14, age) * (1.0 - smoothstep(0.68, 1.0, age));

  // Slightly elongated vertically along rising convection streak.
  let halfW = sizeM * (0.75 + 0.35 * flicker);
  let halfH = halfW * 1.65;
  let camRel = centerCamRel
    + ve.camRight.xyz * (qx * halfW)
    + ve.camUp.xyz * (qy * halfH);

  var out: VOut;
  out.clipPos = frame.viewProj * vec4<f32>(camRel, 1.0);
  out.localUv = vevec2(veSafeF16Scalar(qx), veSafeF16Scalar(qy));
  out.emberMeta = vevec4(
    veSafeF16Scalar(age),
    veSafeF16Scalar(flicker),
    veSafeF16Scalar(lifeEnv),
    vef16(0.0),
  );
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let uv = vec2<f32>(in.localUv);
  let r2 = dot(uv, uv);
  if (!(r2 >= 0.0 && r2 < 1.0)) {
    return vec4<f32>(0.0);
  }

  let age = clamp(select(0.0, f32(in.emberMeta.x), veFiniteF32(f32(in.emberMeta.x))), 0.0, 1.0);
  let flicker = clamp(select(0.0, f32(in.emberMeta.y), veFiniteF32(f32(in.emberMeta.y))), 0.0, 2.0);
  let lifeEnv = clamp(select(0.0, f32(in.emberMeta.z), veFiniteF32(f32(in.emberMeta.z))), 0.0, 1.0);

  // Hot glowing pinpoint core + soft fiery halo trail.
  let core = exp(clamp(-r2 * 12.0, -32.0, 0.0));
  let halo = exp(clamp(-r2 * 3.4, -32.0, 0.0)) * (1.0 - smoothstep(0.45, 1.0, r2));

  // Blackbody cooling: young/flickering sparks glow white-gold -> molten amber -> deep crimson.
  let heat = clamp((1.0 - age * 0.85) * (0.65 + 0.45 * flicker), 0.0, 1.0);
  let crimson = vevec3(vef16(0.92), vef16(0.18), vef16(0.04));
  let amber = vevec3(vef16(1.28), vef16(0.54), vef16(0.11));
  let whiteGold = vevec3(vef16(1.42), vef16(0.96), vef16(0.42));

  let midCol = mix(crimson, amber, veSafeF16Scalar(smoothstep(0.0, 0.55, heat)));
  let hotCol = mix(midCol, whiteGold, veSafeF16Scalar(smoothstep(0.5, 1.0, heat)));

  let gain = select(0.0, max(ve.params.y, 0.0), veFiniteF32(ve.params.y));
  let intensity = (core * 1.1 + halo * 0.48) * flicker * lifeEnv * gain;
  let capped = clampVolcanicEmberHdr(vec3<f32>(hotCol) * intensity, ve.params.z);

  return vec4<f32>(capped, 0.0);
}
