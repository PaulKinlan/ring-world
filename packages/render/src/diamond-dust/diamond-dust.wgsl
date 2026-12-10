// Sunlit Frigid-Air Alpine Diamond-Dust Ice Crystal Sparkle (`?flags=diamond-dust`, order 401).
// Prepended by `pass.ts` with f16/f32 type aliases (`ddf16`, `ddvec2..ddvec4`),
// FRAME_UNIFORMS_WGSL, and CYLINDER_MATH_WGSL.
//
// Design invariants:
// - Single instanced draw call (`draw(6, visible)`) coalesced into depth-attached
//   `ctx.sharedColorPass` with additive blend (`one`, `one`), `depthWriteEnabled: false`,
//   and reversed-Z `depthCompare: 'greater-equal'`.
// - Prismatic sunlit ice-crystal glints with icy-white diamond cores and delicate cyan/gold
//   4-point diffraction cross-flares.
// - Zero power calls, zero screen-space derivatives, WCAG-calm HDR cap (<= 0.38),
//   and exact 0-byte `reducedMotion` freeze.

struct DiamondDustUniforms {
  // x: animTimeS (0 when reducedMotion), y: strength [0, 1], z: maxHdrCap (0.38), w: motionScale
  params: vec4<f32>,
  // xyz: left-handed camera right unit vector (-sin(yaw), cos(yaw), 0), w: sunElevRad
  camRight: vec4<f32>,
  // xyz: camera up unit vector, w: reserved
  camUp: vec4<f32>,
  // xyz: star/sun tint RGB, w: reserved
  sunTint: vec4<f32>,
};

struct CrystalInstance {
  // x: cam-rel ds, y: cam-rel du, z: worldH (m), w: billboard radiusM
  posSize: vec4<f32>,
  // x: phase (rad), y: twinkleHz, z: hueBias [-1, 1], w: weight (coldGain * distFade)
  sparkle: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> dd: DiamondDustUniforms;
@group(0) @binding(2) var<storage, read> ddCrystals: array<CrystalInstance>;

struct VOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) localUv: ddvec2,
  @location(1) glintMeta: ddvec4,
};

// Metal-3-fast-math-safe ordered-comparison HDR cap preserving prismatic cyan/gold hue.
fn clampDiamondDustHdr(rgb: vec3<f32>, maxHdr: f32) -> vec3<f32> {
  let cap = select(0.38, maxHdr, maxHdr > 0.0 && maxHdr <= 2.0);
  let r = select(0.0, select(cap, rgb.r, rgb.r <= 1e20), rgb.r > 0.0);
  let g = select(0.0, select(cap, rgb.g, rgb.g <= 1e20), rgb.g > 0.0);
  let b = select(0.0, select(cap, rgb.b, rgb.b <= 1e20), rgb.b > 0.0);
  let clean = vec3<f32>(r, g, b);
  let peak = max(clean.r, max(clean.g, clean.b));
  if (peak > cap) {
    return clean * (cap / peak);
  }
  return clean;
}

@vertex
fn vs(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> VOut {
  var out: VOut;
  out.clipPos = vec4<f32>(0.0, 0.0, 0.0, 1.0);
  out.localUv = ddvec2(ddf16(0.0), ddf16(0.0));
  out.glintMeta = ddvec4(ddf16(0.0), ddf16(0.0), ddf16(0.0), ddf16(0.0));

  let strength = dd.params.y;
  let inst = ddCrystals[iid];
  let baseRadius = inst.posSize.w;
  let weight = inst.sparkle.w;
  if (
    !(strength > 0.0005) ||
    !(strength <= 4.0) ||
    !(weight > 0.002) ||
    !(weight <= 4.0) ||
    !(baseRadius > 0.0) ||
    !(baseRadius <= 1e6)
  ) {
    return out;
  }

  var qx: f32 = -1.0;
  var qy: f32 = -1.0;
  if (vid == 1u || vid == 3u || vid == 4u) {
    qx = 1.0;
  }
  if (vid == 2u || vid == 4u || vid == 5u) {
    qy = 1.0;
  }

  let phase = inst.sparkle.x;
  let freq = inst.sparkle.y;
  // Strictly 0 drift when reducedMotion is active (exact 0-byte freeze across time).
  let drift = dd.params.x * dd.params.w;

  // Gentle alpine air flutter (completely frozen when drift == 0).
  let driftS = sin(phase + drift * 0.45) * 0.65 * dd.params.w;
  let driftU = cos(phase * 1.3 - drift * 0.38) * 0.65 * dd.params.w;
  let driftH = sin(phase * 0.7 + drift * 0.52) * 0.35 * dd.params.w;

  let centerCamRel = cylinderCamRelPos(
    inst.posSize.x + driftS,
    inst.posSize.y + driftU,
    inst.posSize.z + driftH,
    frame.cameraRing.z,
    frame.ring.x,
  );

  // Momentary hexagonal ice-plate mirror flash (algebraic x^4, zero power calls).
  let rawTwinkle = 0.5 + 0.5 * sin(phase + drift * freq);
  let t2 = rawTwinkle * rawTwinkle;
  let glint = 0.25 + 0.75 * (t2 * t2);

  let radius = baseRadius * (0.78 + 0.34 * glint);
  if (!(radius > 0.0) || !(radius <= 1e6)) {
    return out;
  }
  let camRel = centerCamRel
    + dd.camRight.xyz * (qx * radius)
    + dd.camUp.xyz * (qy * radius);

  // Subtle crystal spin angle for 4-point diffraction arms.
  let rot = phase * 0.5 + drift * 0.32;
  let cR = cos(rot);
  let sR = sin(rot);
  let ru = qx * cR - qy * sR;
  let rv = qx * sR + qy * cR;

  out.clipPos = frame.viewProj * vec4<f32>(camRel, 1.0);
  out.localUv = ddvec2(ddf16(ru), ddf16(rv));
  out.glintMeta = ddvec4(
    ddf16(clamp(glint, 0.0, 2.0)),
    ddf16(clamp(inst.sparkle.z, -1.0, 1.0)),
    ddf16(weight),
    ddf16(0.0),
  );
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let uv = vec2<f32>(in.localUv);
  let r2 = dot(uv, uv);
  if (r2 >= 1.0) {
    return vec4<f32>(0.0);
  }

  let radialMask = 1.0 - smoothstep(0.55, 1.0, r2);
  let glint = f32(in.glintMeta.x);
  let hueBias = f32(in.glintMeta.y);
  let weight = f32(in.glintMeta.z);

  // Crisp icy-white diamond core + delicate 4-point diffraction cross-flare (zero power calls).
  let core = exp(-r2 * 18.0);
  let ax = abs(uv.x);
  let ay = abs(uv.y);
  let armH = exp(-ay * 14.0) * exp(-ax * 2.8);
  let armV = exp(-ax * 14.0) * exp(-ay * 2.8);

  // Delicate prismatic cyan vs pale-gold dispersion along the diffraction arms.
  let prismMix = clamp(0.5 + 0.45 * hueBias + 0.35 * uv.x, 0.0, 1.0);
  let cyanArm = ddvec3(ddf16(0.68), ddf16(0.96), ddf16(1.18));
  let goldArm = ddvec3(ddf16(1.18), ddf16(0.96), ddf16(0.68));
  let armCol = mix(cyanArm, goldArm, ddf16(prismMix));

  let coreCol = ddvec3(ddf16(1.0), ddf16(0.99), ddf16(1.04)) * ddf16(core * 1.15);
  let flareCol = armCol * ddf16((armH + armV) * 0.58);

  let tint = vec3<f32>(dd.sunTint.r, dd.sunTint.g, dd.sunTint.b);
  let env = dd.params.y * weight * glint * radialMask;
  let rawRgb = vec3<f32>(coreCol + flareCol) * tint * env;
  let capped = clampDiamondDustHdr(rawRgb, dd.params.z);

  return vec4<f32>(capped, 0.0);
}
