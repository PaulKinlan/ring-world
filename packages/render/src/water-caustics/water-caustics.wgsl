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
  @location(1) localUv: wcvec2,
  // Per-instance hoisted water absorption * sun tint * (weight * strength * 0.22).
  @location(2) @interpolate(flat, either) colorGain: wcvec3,
  // Per-instance hoisted (weight * strength) for fast radial early-out.
  @location(3) @interpolate(flat, either) envBase: wcf16,
};

// Pre-composed rotated wave vectors matching the 3 caustic harmonic layers
// (A: +22 deg, B: -37 deg, C: +61 deg) so all 5 phases compute in 5 dot() FMAs.
const WC_KA1 = vec2<f32>(0.723216, -0.292188);
const WC_KA2 = vec2<f32>(0.322156, 0.797392);
const WC_KB1 = vec2<f32>(0.766656, 0.577728);
const WC_KB2 = vec2<f32>(-0.433296, 0.574992);
const WC_KC  = vec2<f32>(0.735976, -0.255172);

// Metal-3 fast-math-safe ordered finite bounds (never use self-inequality).
fn wcSafeF16(v: f32) -> wcf16 {
  return wcf16(select(0.0, v, v >= -60000.0 && v <= 60000.0));
}

fn wcSafeF16Vec3(v: vec3<f32>) -> wcvec3 {
  return wcvec3(vec3<f32>(
    select(0.0, v.x, v.x >= -60000.0 && v.x <= 60000.0),
    select(0.0, v.y, v.y >= -60000.0 && v.y <= 60000.0),
    select(0.0, v.z, v.z >= -60000.0 && v.z <= 60000.0),
  ));
}

fn clampWaterCausticsHdr(rgb: vec3<f32>, rawCap: f32) -> vec3<f32> {
  let cap = select(0.24, clamp(rawCap, 0.0, 2.0), rawCap >= 0.0 && rawCap <= 2.0);
  let safe = vec3<f32>(
    select(0.0, rgb.x, rgb.x >= 0.0 && rgb.x <= 1e20),
    select(0.0, rgb.y, rgb.y >= 0.0 && rgb.y <= 1e20),
    select(0.0, rgb.z, rgb.z >= 0.0 && rgb.z <= 1e20),
  );
  let peak = max(safe.x, max(safe.y, safe.z));
  return select(safe, safe * (cap / max(peak, 1e-6)), peak > cap);
}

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

  // Clear tropical lagoon water shifts deeper caustics gently toward turquoise-cyan
  // as longer red wavelengths attenuate faster with depth (0.3..10 m). Hoisted per patch.
  let depthM = inst.phaseDepth.z;
  let depthNorm = clamp((depthM - 0.3) / 9.7, 0.0, 1.0);
  let waterAbs = vec3<f32>(1.0 - 0.46 * depthNorm, 1.0 - 0.08 * depthNorm, 1.0);
  let envBase = inst.phaseDepth.w * wc.params.y;
  let colorGain = waterAbs * wc.sunTint.rgb * (envBase * 0.22);

  var out: VOut;
  let rawClip = frame.viewProj * vec4<f32>(camRel, 1.0);
  let clipValid =
    rawClip.w >= -1e20 &&
    rawClip.w <= 1e20 &&
    abs(rawClip.x) <= 1e20 &&
    abs(rawClip.y) <= 1e20 &&
    abs(rawClip.z) <= 1e20;
  out.clipPos = select(vec4<f32>(2.0, 2.0, 0.0, 1.0), rawClip, clipValid);
  out.worldPhase = vec2<f32>(inst.phaseDepth.x + offS, inst.phaseDepth.y + offU);
  out.localUv = wcvec2(wcf16(qx), wcf16(qy));
  out.colorGain = wcSafeF16Vec3(colorGain);
  out.envBase = wcSafeF16(envBase);
  return out;
}

// Vectorized 3-channel (R, G, B) dual-phase refractive zero-crossing filaments (zero power calls).
fn evalCausticFilaments3(a: wcvec3, b: wcvec3, c: wcvec3) -> wcvec3 {
  let one = wcvec3(wcf16(1.0));
  let zero = wcvec3(wcf16(0.0));
  let fA = one - smoothstep(zero, wcvec3(wcf16(0.56)), abs(a + wcf16(0.42) * c));
  let fB = one - smoothstep(zero, wcvec3(wcf16(0.60)), abs(b - wcf16(0.38) * c));
  let rA = fA * fA;
  let rB = fB * fB;
  let nodes = rA * rB;
  return clamp(max(rA, rB) * wcf16(0.52) + nodes * wcf16(0.98), zero, wcvec3(wcf16(1.35)));
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let luv = in.localUv;
  let rawR2 = dot(vec2<f32>(luv), vec2<f32>(luv));
  let r2f = select(2.0, rawR2, rawR2 >= 0.0 && rawR2 <= 1e20);
  if (r2f >= 1.0) {
    return vec4<f32>(0.0);
  }
  let r2 = wcf16(r2f);
  let radial = wcf16(1.0) - smoothstep(wcf16(0.32), wcf16(1.0), r2);
  if (radial * in.envBase <= wcf16(0.002)) {
    return vec4<f32>(0.0);
  }

  // Strictly 0 drift when reducedMotion is active (exact 0-byte freeze across time).
  let drift = wc.params.x * wc.params.w;

  // Subtle physical chromatic water dispersion along the sun's horizontal projection.
  // Exact angle-addition on the 5 center-phase waves cuts 15 SFU trig calls to 10 per pixel
  // while hoisting frame-constant cos/sin(d) shifts into the uniform preamble.
  let disp = vec2<f32>(wc.sunDir.x, wc.sunDir.y) * 0.095;
  let p = in.worldPhase;

  let x14 = vec4<f32>(
    dot(p, WC_KA1) + drift * 1.12,
    dot(p, WC_KA2) - drift * 0.88,
    dot(p, WC_KB1) - drift * 0.79,
    dot(p, WC_KB2) + drift * 1.04,
  );
  let x5 = dot(p, WC_KC) + drift * 0.62;

  let d14 = vec4<f32>(dot(disp, WC_KA1), dot(disp, WC_KA2), dot(disp, WC_KB1), dot(disp, WC_KB2));
  let d5 = dot(disp, WC_KC);
  let cd14 = wcvec4(cos(d14));
  let sd14 = wcvec4(sin(d14));
  let cd5 = wcf16(cos(d5));
  let sd5 = wcf16(sin(d5));

  let s14 = wcvec4(sin(x14));
  let c14 = wcvec4(cos(x14));
  let s5 = wcf16(sin(x5));
  let c5 = wcf16(cos(x5));

  let s1p = s14.x * cd14.x + c14.x * sd14.x;
  let s1m = s14.x * cd14.x - c14.x * sd14.x;
  let c2p = c14.y * cd14.y - s14.y * sd14.y;
  let c2m = c14.y * cd14.y + s14.y * sd14.y;
  let aRgb = wcvec3(s1p + c2p, s14.x + c14.y, s1m + c2m);

  let s3p = s14.z * cd14.z + c14.z * sd14.z;
  let s3m = s14.z * cd14.z - c14.z * sd14.z;
  let c4p = c14.w * cd14.w - s14.w * sd14.w;
  let c4m = c14.w * cd14.w + s14.w * sd14.w;
  let bRgb = wcvec3(s3p + c4p, s14.z + c14.w, s3m + c4m);

  let cRgb = wcvec3(s5 * cd5 + c5 * sd5, s5, s5 * cd5 - c5 * sd5);

  let webRgb = evalCausticFilaments3(aRgb, bRgb, cRgb);
  let rawRgb = vec3<f32>(webRgb * in.colorGain * radial);
  let capped = clampWaterCausticsHdr(rawRgb, wc.params.z);

  return vec4<f32>(capped, 0.0);
}
