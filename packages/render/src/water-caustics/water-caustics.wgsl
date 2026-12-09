// Shallow-Lagoon Sunlit Caustic Lattice Shimmer (`?flags=water-caustics`, order 283).
// Prepended by `pass.ts` with f16/f32 type aliases (`wcf16`, `wcvec2..wcvec4`),
// FRAME_UNIFORMS_WGSL, and CYLINDER_MATH_WGSL.
//
// Design invariants:
// - Single instanced draw call (`draw(6, visible)`) coalesced into depth-attached
//   `ctx.sharedColorPass` with additive blend (`one`, `one`), `depthWriteEnabled: false`,
//   and reversed-Z `depthCompare: 'greater-equal'`.
// - Continuous world-space dual-phase refractive caustic web filaments with subtle prismatic
//   RGB dispersion and turquoise water-depth absorption.
// - Zero exponential power calls, zero screen-space derivatives, WCAG-calm HDR cap (<= 0.24),
//   and exact 0-byte `reducedMotion` freeze.

struct WaterCausticsUniforms {
  // x: animTimeS (0 when reducedMotion), y: strength [0, 1], z: maxHdrCap (0.24), w: motionScale
  params: vec4<f32>,
  // xyz: unit sun direction in local tangent frame, w: sunElevRad
  sunDir: vec4<f32>,
  // xyz: star/sun tint RGB, w: reserved
  sunTint: vec4<f32>,
};

struct CausticPatchInstance {
  // x: cam-rel ds, y: cam-rel du, z: worldPatchH (m), w: patchRadiusM
  posRadius: vec4<f32>,
  // x: wrapped world phaseS, y: wrapped world phaseU, z: waterDepthM (>0), w: weight (clarity * distFade)
  phaseDepth: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> wc: WaterCausticsUniforms;
@group(0) @binding(2) var<storage, read> wcPatches: array<CausticPatchInstance>;

struct VOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) worldPhase: vec2<f32>,
  @location(1) localUvDepthWeight: wcvec4,
};

@vertex
fn vs(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> VOut {
  let inst = wcPatches[iid];

  // 2-triangle quad covering [-1, +1] x [-1, +1] in tangent (s, u) plane.
  var qx: f32 = -1.0;
  var qy: f32 = -1.0;
  if (vid == 1u || vid == 3u || vid == 4u) {
    qx = 1.0;
  }
  if (vid == 2u || vid == 4u || vid == 5u) {
    qy = 1.0;
  }

  let radius = inst.posRadius.w;
  let offS = qx * radius;
  let offU = qy * radius;
  let ds = inst.posRadius.x + offS;
  let du = inst.posRadius.y + offU;
  let worldH = inst.posRadius.z;

  let camRel = cylinderCamRelPos(ds, du, worldH, frame.cameraRing.z, frame.ring.x);

  var out: VOut;
  out.clipPos = frame.viewProj * vec4<f32>(camRel, 1.0);
  out.worldPhase = vec2<f32>(inst.phaseDepth.x + offS, inst.phaseDepth.y + offU);
  out.localUvDepthWeight = wcvec4(
    wcf16(qx),
    wcf16(qy),
    wcf16(inst.phaseDepth.z),
    wcf16(inst.phaseDepth.w),
  );
  return out;
}

fn evalCausticLattice(p: vec2<f32>, drift: f32) -> f32 {
  // Layer A rotated ~22 deg (cos=0.927, sin=0.375)
  let pA = vec2<f32>(p.x * 0.9272 - p.y * 0.3746, p.x * 0.3746 + p.y * 0.9272);
  // Layer B rotated ~-37 deg (cos=0.799, sin=-0.602)
  let pB = vec2<f32>(p.x * 0.7986 + p.y * 0.6018, -p.x * 0.6018 + p.y * 0.7986);
  // Cross-harmonic C rotated ~61 deg (cos=0.485, sin=0.875)
  let pC = vec2<f32>(p.x * 0.4848 - p.y * 0.8746, p.x * 0.8746 + p.y * 0.4848);

  let a = sin(pA.x * 0.78 + drift * 1.12) + cos(pA.y * 0.86 - drift * 0.88);
  let b = sin(pB.x * 0.96 - drift * 0.79) + cos(pB.y * 0.72 + drift * 1.04);
  let c = sin(pC.x * 0.58 + pC.y * 0.52 + drift * 0.62);

  // Dual-phase refractive zero-crossing filaments sharpened algebraically (zero power calls).
  let fA = 1.0 - smoothstep(0.0, 0.56, abs(a + 0.42 * c));
  let fB = 1.0 - smoothstep(0.0, 0.60, abs(b - 0.38 * c));
  let rA = fA * fA;
  let rB = fB * fB;
  let nodes = rA * rB;
  let web = max(rA, rB) * 0.52 + nodes * 0.98;
  return clamp(web, 0.0, 1.35);
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let luv = vec2<f32>(in.localUvDepthWeight.xy);
  let r2 = dot(luv, luv);
  if (r2 >= 1.0) {
    return vec4<f32>(0.0);
  }
  let radial = 1.0 - smoothstep(0.32, 1.0, r2);
  let weight = f32(in.localUvDepthWeight.w);
  let env = radial * weight * wc.params.y;
  if (env <= 0.002) {
    return vec4<f32>(0.0);
  }

  // Strictly 0 drift when reducedMotion is active (exact 0-byte freeze across time).
  let drift = wc.params.x * wc.params.w;

  // Subtle physical chromatic water dispersion along the sun's horizontal projection.
  let disp = vec2<f32>(wc.sunDir.x, wc.sunDir.y) * 0.095;
  let p = in.worldPhase;
  let cR = evalCausticLattice(p + disp, drift);
  let cG = evalCausticLattice(p, drift);
  let cB = evalCausticLattice(p - disp, drift);

  // Clear tropical lagoon water shifts deeper caustics gently toward turquoise-cyan
  // as longer red wavelengths attenuate faster with depth (0.3..10 m).
  let depthM = f32(in.localUvDepthWeight.z);
  let depthNorm = clamp((depthM - 0.3) / 9.7, 0.0, 1.0);
  let waterAbs = wcvec3(
    wcf16(1.0 - 0.46 * depthNorm),
    wcf16(1.0 - 0.08 * depthNorm),
    wcf16(1.0),
  );

  let tint = wcvec3(wcf16(wc.sunTint.r), wcf16(wc.sunTint.g), wcf16(wc.sunTint.b));
  let causticRgb = wcvec3(wcf16(cR), wcf16(cG), wcf16(cB)) * waterAbs * tint;
  let rawRgb = causticRgb * wcf16(env * 0.22);
  let capped = min(rawRgb, wcvec3(wcf16(wc.params.z)));

  return vec4<f32>(vec3<f32>(capped), 0.0);
}
