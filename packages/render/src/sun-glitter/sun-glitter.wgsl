// High-Altitude Ocean Sun-Glitter Sparkle Road (`?flags=sun-glitter`, order 289).
// Prepended by `pass.ts` with f16/f32 type aliases (`sgf16`, `sgvec2..sgvec4`),
// FRAME_UNIFORMS_WGSL, and CYLINDER_MATH_WGSL.
//
// Design invariants:
// - Single instanced draw call (`draw(6, visible)`) coalesced into depth-attached
//   `ctx.sharedColorPass` with additive blend (`one`, `one`), `depthWriteEnabled: false`,
//   and reversed-Z `depthCompare: 'greater-equal'`.
// - Continuous world-space Cox-Munk micro-facet wave normals aligned along the solar azimuth
//   road: crisp pinpoint diamond glints + grazing Fresnel golden-silver shimmer.
// - Zero power calls, zero screen-space derivatives, WCAG-calm HDR sparkle cap (<= 0.45),
//   and exact 0-byte `reducedMotion` freeze.

struct SunGlitterUniforms {
  // x: animTimeS (0 when reducedMotion), y: strength [0, 1], z: maxHdrCap (0.45), w: motionScale
  params: vec4<f32>,
  // xyz: unit sunDirLocal, w: sunElevRad
  sunDir: vec4<f32>,
  // xy: roadAxis (dirS, dirU), zw: perpAxis (-dirU, dirS)
  axes: vec4<f32>,
  // xyz: star/sun tint RGB (golden-hour warmed at low sun), w: goldMix
  sunTint: vec4<f32>,
};

struct GlitterTileInstance {
  // x: cam-rel ds, y: cam-rel du, z: halfLenM (along solar road), w: halfWidM (cross-road)
  posSize: vec4<f32>,
  // x: wrapped world phaseS, y: wrapped world phaseU, z: weight [0, 1], w: reserved
  phaseWeight: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> sg: SunGlitterUniforms;
@group(0) @binding(2) var<storage, read> sgTiles: array<GlitterTileInstance>;

struct VOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) camRelPos: vec3<f32>,
  @location(1) worldPhase: vec2<f32>,
  @location(2) uvWeight: sgvec4,
};

@vertex
fn vs(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> VOut {
  var out: VOut;
  out.camRelPos = vec3<f32>(0.0);
  out.worldPhase = vec2<f32>(0.0);
  out.uvWeight = sgvec4(sgf16(0.0));
  let inst = sgTiles[iid];
  let rawWeight = inst.phaseWeight.z;
  let rawStrength = sg.params.y;
  if (
    !(rawWeight > 0.005) ||
    !(rawWeight <= 1e20) ||
    !(rawStrength > 0.002) ||
    !(rawStrength <= 1e20)
  ) {
    out.clipPos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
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

  let alongM = qx * inst.posSize.z;
  let acrossM = qy * inst.posSize.w;
  let offS = sg.axes.x * alongM + sg.axes.z * acrossM;
  let offU = sg.axes.y * alongM + sg.axes.w * acrossM;

  let ds = inst.posSize.x + offS;
  let du = inst.posSize.y + offU;
  // Hover 6 cm above sea level (h = 0) so reversed-Z passes cleanly over water while
  // occluding automatically behind islands, cliffs, piers, and ships.
  let camRel = cylinderCamRelPos(ds, du, 0.06, frame.cameraRing.z, frame.ring.x);

  out.clipPos = frame.viewProj * vec4<f32>(camRel, 1.0);
  out.camRelPos = camRel;
  out.worldPhase = vec2<f32>(inst.phaseWeight.x + offS, inst.phaseWeight.y + offU);
  out.uvWeight = sgvec4(sgf16(qx), sgf16(qy), sgf16(min(rawWeight, 2.0)), sgf16(0.0));
  return out;
}

fn evalWaveSlope(p: vec2<f32>, drift: f32) -> vec2<f32> {
  // Multi-directional gravity + capillary facet slopes (continuous across overlapping tiles).
  let p1 = vec2<f32>(p.x * 0.9135 - p.y * 0.4067, p.x * 0.4067 + p.y * 0.9135);
  let p2 = vec2<f32>(p.x * 0.6157 + p.y * 0.7880, -p.x * 0.7880 + p.y * 0.6157);
  let p3 = vec2<f32>(p.x * 0.2588 - p.y * 0.9659, p.x * 0.9659 + p.y * 0.2588);

  let sx = 0.095 * cos(p1.x * 0.34 + drift * 1.45)
    + 0.085 * sin(p2.x * 0.87 - p2.y * 0.41 - drift * 2.10)
    + 0.070 * cos(p3.x * 1.92 + p3.y * 1.38 + drift * 2.85);
  let sy = 0.095 * sin(p1.y * 0.38 - drift * 1.32)
    + 0.085 * cos(p2.y * 0.93 + p2.x * 0.36 + drift * 1.95)
    + 0.070 * sin(p3.y * 1.78 - p3.x * 1.54 - drift * 2.60);
  return vec2<f32>(sx, sy);
}

// Metal-3 fast-math-safe ordered-comparison f32 hue-preserving HDR cap (no self-equality).
fn clampSunGlitterHdr(rgb: vec3<f32>, maxHdr: f32) -> vec3<f32> {
  let safeCap = select(0.45, min(maxHdr, 4.0), maxHdr > 0.0 && maxHdr <= 1e20);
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
  let luv = vec2<f32>(in.uvWeight.xy);
  let r2 = dot(luv, luv);
  if (!(r2 < 1.0)) {
    return vec4<f32>(0.0);
  }
  let radial = 1.0 - smoothstep(0.28, 1.0, r2);
  let weight = f32(in.uvWeight.z);
  let strength = select(0.0, clamp(sg.params.y, 0.0, 2.0), sg.params.y > 0.0 && sg.params.y <= 1e20);
  let env = radial * weight * strength;
  if (!(env > 0.002)) {
    return vec4<f32>(0.0);
  }

  let viewVec = -in.camRelPos;
  let viewLen2 = max(1e-6, dot(viewVec, viewVec));
  let viewDir = viewVec * inverseSqrt(viewLen2);
  let sunDir = sg.sunDir.xyz;

  // Half-vector between view ray and sun direction.
  let rawH = viewDir + sunDir;
  let hLen2 = max(1e-6, dot(rawH, rawH));
  let halfVec = rawH * inverseSqrt(hLen2);

  // Strictly 0 drift when reducedMotion is active (exact 0-byte freeze across time).
  let rawAnimT = select(0.0, sg.params.x, sg.params.x >= -1e6 && sg.params.x <= 1e6);
  let motionScale = select(0.0, clamp(sg.params.w, 0.0, 1.0), sg.params.w >= 0.0 && sg.params.w <= 1e20);
  let drift = rawAnimT * motionScale;
  let slope = evalWaveSlope(in.worldPhase, drift);
  let rawN = vec3<f32>(slope.x, slope.y, 1.0);
  let norm = rawN * inverseSqrt(dot(rawN, rawN));

  // Algebraic Cox-Munk micro-facet sparkle + silky golden-silver sheen (zero power calls).
  let ndoth = clamp(dot(norm, halfVec), 0.0, 1.0);
  let diff = 1.0 - ndoth;
  let diamondGlint = exp(-diff * 310.0);
  let sheenRoad = exp(-diff * 26.0) * 0.34;

  // Algebraic Schlick Fresnel grazing boost (zero power calls).
  let omv = clamp(1.0 - max(viewDir.z, 0.0), 0.0, 1.0);
  let omv2 = omv * omv;
  let fresnel = 0.14 + 0.86 * (omv2 * omv2 * omv);

  let intensity = (diamondGlint * 1.15 + sheenRoad) * fresnel * env;
  if (!(intensity > 0.001)) {
    return vec4<f32>(0.0);
  }

  let tintR = select(1.0, min(sg.sunTint.r, 4.0), sg.sunTint.r >= 0.0 && sg.sunTint.r <= 1e20);
  let tintG = select(1.0, min(sg.sunTint.g, 4.0), sg.sunTint.g >= 0.0 && sg.sunTint.g <= 1e20);
  let tintB = select(1.0, min(sg.sunTint.b, 4.0), sg.sunTint.b >= 0.0 && sg.sunTint.b <= 1e20);
  let rawRgb = vec3<f32>(tintR, tintG, tintB) * intensity;
  let capped = clampSunGlitterHdr(rawRgb, sg.params.z);

  return vec4<f32>(capped, 0.0);
}
