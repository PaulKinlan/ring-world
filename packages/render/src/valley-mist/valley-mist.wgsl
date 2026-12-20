// Dawn/Dusk Low-Lying Valley & River-Basin Ground Mist (`?flags=valley-mist`).
// Prepended by `pass.ts` with f16/f32 type aliases (`vmf16`, `vmvec2`, `vmvec3`), FRAME_UNIFORMS_WGSL,
// and DEPTH_RECONSTRUCT_WGSL.
// Analytically integrates height-exponential basin mist from reversed-Z depth with slow
// 2-octave wind-drifted wisps, golden forward sun scatter, cool blue-hour ambient fill,
// hue-preserving HDR cap, optional HW Early-Z sky rejection (`VM_HW_DEPTH`), VS unprojection/uniform
// hoisting, zero extra textures, zero fragment derivatives, and zero sky leakage.

override VM_HW_DEPTH: bool = false;

struct ValleyMistUniforms {
  // x: wrappedCamS, y: wrappedCamU, z: camH, w: wrappedAnimTimeS
  cam0: vec4<f32>,
  // x: mistStrength [0,1], y: ceilingM (140), z: invScaleHM (1/42), w: maxAlpha (0.68)
  mist0: vec4<f32>,
  // xyz: unit sunDir (local Z-up), w: sunVis [0,1]
  sun0: vec4<f32>,
  // xyz: starColorRGB, w: warmth [0,1]
  star0: vec4<f32>,
  // xyz: atmosphere tintRGB, w: skyLight [0,1]
  atmos0: vec4<f32>,
  // x: windS, y: windU, z: radiusM, w: reducedMotion (0/1)
  env0: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> vm: ValleyMistUniforms;
@group(0) @binding(2) var depthTex: texture_depth_2d;

const VM_INV_FOUR_PI: f32 = 0.07957747;
const VM_LOG2E: f32 = 1.4426950408889634;
const VM_HDR_CAP: f32 = 0.92;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) unprojBase: vec4<f32>,
  @location(1) @interpolate(flat, either) dimsMax: vec2<i32>,
  @location(2) @interpolate(flat, either) miscExp: vec4<f32>,      // x: exp(-h0*invScaleH), y: sampleFrac, zw: drift
  @location(3) @interpolate(flat, either) goldenCool: vec4<f32>,   // xyz: goldenTint*sunVis, w: validDims flag
  @location(4) @interpolate(flat, either) ambientRgb: vec4<f32>,   // xyz: coolAmbient, w: -invScaleSafe * VM_LOG2E
  @location(5) @interpolate(flat, either) sunDirAndCurv: vec4<f32>, // xyz: unit sunDir, w: 0.5 / max(radiusM, 1000.0)
};

fn vmIsFinite(v: f32) -> bool {
  return v >= -1e30 && v <= 1e30;
}

fn vmSafeNonNeg(v: f32) -> f32 {
  return select(0.0, max(v, 0.0), vmIsFinite(v));
}

fn vmClampHdr(rgb: vec3<f32>) -> vec3<f32> {
  let clean = vec3<f32>(vmSafeNonNeg(rgb.r), vmSafeNonNeg(rgb.g), vmSafeNonNeg(rgb.b));
  let peak = max(clean.r, max(clean.g, clean.b));
  if (peak > VM_HDR_CAP) {
    return clean * (VM_HDR_CAP / max(peak, 1e-6));
  }
  return clean;
}

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> VOut {
  let x = f32((vid << 1u) & 2u) * 2.0 - 1.0;
  let y = 1.0 - f32(vid & 2u) * 2.0;
  var out: VOut;
  let dims = vec2<i32>(textureDimensions(depthTex));
  var validDims: f32 = 1.0;
  if (dims.x <= 0 || dims.y <= 0) {
    validDims = 0.0;
  }
  out.pos = vec4<f32>(x, y, select(0.0, 1e-6, VM_HW_DEPTH), 1.0);
  out.unprojBase = frame.invViewProj * vec4<f32>(x, y, 0.0, 1.0);
  out.dimsMax = max(dims - vec2<i32>(1), vec2<i32>(0));

  let h0 = max(vm.cam0.z, 0.0);
  let invScaleSafe = clamp(vm.mist0.z, 0.0, 1.0);
  let exp0 = exp(clamp(-h0 * invScaleSafe, -80.0, 0.0));
  let sampleFrac = select(0.55, 0.78, vm.cam0.z > vm.mist0.y);
  let drift = vec2<f32>(vm.env0.x, vm.env0.y) * (vm.cam0.w * 0.045);
  out.miscExp = vec4<f32>(exp0, sampleFrac, drift);

  let warmth = clamp(vm.star0.w, 0.0, 1.0);
  let starRgb = vec3<f32>(
    clamp(vmSafeNonNeg(vm.star0.x), 0.0, 4.0),
    clamp(vmSafeNonNeg(vm.star0.y), 0.0, 4.0),
    clamp(vmSafeNonNeg(vm.star0.z), 0.0, 4.0),
  );
  let atmosRgb = vec3<f32>(
    clamp(vmSafeNonNeg(vm.atmos0.x), 0.0, 4.0),
    clamp(vmSafeNonNeg(vm.atmos0.y), 0.0, 4.0),
    clamp(vmSafeNonNeg(vm.atmos0.z), 0.0, 4.0),
  );
  let goldenTint = mix(starRgb, vec3<f32>(1.16, 0.72, 0.40), clamp(warmth * 0.82, 0.0, 0.85)) *
    clamp(vm.sun0.w, 0.0, 1.0);
  let coolAmbient = mix(vec3<f32>(0.16, 0.22, 0.38), atmosRgb * vec3<f32>(0.58, 0.66, 0.94), 0.5) *
    (0.18 + 0.82 * clamp(vm.atmos0.w, 0.0, 1.0));
  let sunLen2 = dot(vm.sun0.xyz, vm.sun0.xyz);
  let sunDir = select(
    vec3<f32>(0.0, 0.0, 1.0),
    vm.sun0.xyz * inverseSqrt(max(sunLen2, 1e-12)),
    sunLen2 > 1e-12 && sunLen2 <= 1e12,
  );
  let invTwoRadius = 0.5 / max(vm.env0.z, 1000.0);
  out.goldenCool = vec4<f32>(goldenTint, validDims);
  out.ambientRgb = vec4<f32>(coolAmbient, -invScaleSafe * VM_LOG2E);
  out.sunDirAndCurv = vec4<f32>(sunDir, invTwoRadius);
  return out;
}

fn vmVnoise2(p: vec2<f32>, salt: u32) -> vmf16 {
  let f = floor(p);
  let i = vec2<i32>(i32(f.x), i32(f.y));
  let u = vmvec2(fract(p));
  let s = u * u * (vmvec2(vmf16(3.0)) - vmf16(2.0) * u);
  // Vectorized 4-corner hash (0-ULP bit-identical to 4x scalar vmHashFinalize, #4722).
  let ux0 = bitcast<u32>(i.x);
  let uy0 = bitcast<u32>(i.y);
  let saltMix = salt * 2246822519u;
  let hx = vec4<u32>(ux0, ux0 + 1u, ux0, ux0 + 1u) * 374761393u;
  let hy = (vec4<u32>(uy0, uy0, uy0 + 1u, uy0 + 1u) * 668265263u) ^ vec4<u32>(saltMix);
  let seed = hx ^ hy;
  var h = (seed ^ (seed >> vec4<u32>(13u))) * 1274126177u;
  h = h ^ (h >> vec4<u32>(16u));
  let v = vec4<f32>(h & vec4<u32>(0x00ffffffu)) * (1.0 / 16777216.0);
  let lo = mix(vmf16(v.x), vmf16(v.y), s.x);
  let hi = mix(vmf16(v.z), vmf16(v.w), s.x);
  return mix(lo, hi, s.y);
}

fn vmHgPhase(cosTheta: vmf16, g: vmf16) -> vmf16 {
  let g2 = g * g;
  let denom = max(vmf16(1.0) + g2 - vmf16(2.0) * g * cosTheta, vmf16(0.01));
  let invS = inverseSqrt(denom);
  return (vmf16(1.0) - g2) * vmf16(VM_INV_FOUR_PI) * (invS * invS * invS);
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let mistStrength = vm.mist0.x;
  if (mistStrength <= 1e-4 || in.goldenCool.w < 0.5) {
    return vec4<f32>(0.0);
  }

  let coord = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0), in.dimsMax);
  let depth = textureLoad(depthTex, coord, 0);
  // Strict early-out on sky pixels so valley mist never leaks into the sky.
  if (depth <= 1e-6) {
    return vec4<f32>(0.0);
  }

  let clipPos = in.unprojBase + frame.invViewProj[2] * depth;
  if (!(abs(clipPos.w) > 1e-6)) {
    return vec4<f32>(0.0);
  }
  let invClipW = 1.0 / clipPos.w;
  let rel = clipPos.xyz * invClipW;

  let dist2 = dot(rel, rel);
  // Distance <= 8 m produces nearFade == 0.0 identically.
  if (!(dist2 > 64.0 && dist2 <= 1e24)) {
    return vec4<f32>(0.0);
  }

  // Reconstruct ring-curvature-corrected terrain elevation (Z-up: +X=+s, +Y=+u, +Z=+h).
  let camH = vm.cam0.z;
  let ringCurvH = (rel.x * rel.x) * in.sunDirAndCurv.w;
  let hitH = camH + rel.z - ringCurvH;
  let ceilingM = max(vm.mist0.y, 1.0);
  // Early-out high-mountain rays that remain completely above the valley mist layer.
  if (camH > ceilingM * 1.8 && hitH > ceilingM * 1.25) {
    return vec4<f32>(0.0);
  }

  // Analytical average of height-exponential mist density exp(-max(h, 0) / H_s) along segment.
  // Evaluated before `inverseSqrt(dist2)` so dry high ridges exit early (#4722).
  let invScaleH = clamp(vm.mist0.z, 0.0, 1.0);
  let h0 = max(camH, 0.0);
  let h1 = max(hitH, 0.0);
  let dhScaled = (h1 - h0) * invScaleH;
  let negInvScaleLog2e = in.ambientRgb.w;
  var avgExp: f32;
  if (abs(dhScaled) < 1e-3) {
    avgExp = exp2(clamp(0.5 * (h0 + h1) * negInvScaleLog2e, -80.0, 0.0));
  } else {
    let exp1 = select(1.0, exp2(clamp(h1 * negInvScaleLog2e, -80.0, 0.0)), h1 > 0.0);
    avgExp = (in.miscExp.x - exp1) / dhScaled;
  }
  avgExp = clamp(avgExp, 0.0, 1.0);
  // Keep mountain peaks & high ridges crisp above the low-lying basin mist ceiling.
  let peakClear = 1.0 - smoothstep(ceilingM * 0.62, ceilingM * 1.22, hitH);
  let basinWeight = avgExp * (0.20 + 0.80 * peakClear);
  if (basinWeight <= 1e-4) {
    return vec4<f32>(0.0);
  }

  let invDist = inverseSqrt(dist2);
  let distM = dist2 * invDist;
  let nearFade = smoothstep(8.0, 52.0, distM);
  let pathDist = min(distM, 2600.0);
  let tauMax = pathDist * 0.0024 * basinWeight * mistStrength * nearFade;
  // Exact zero-diff early exit: since wisp in [0, 1], tau <= tauMax and alpha <= tauMax (#4722).
  if (tauMax <= 1e-4) {
    return vec4<f32>(0.0);
  }

  // Slow wind-drifted mist wisps evaluated in 4,096 m-wrapped world coordinates; faint haze
  // (`tauMax <= 0.006`, < 0.0009 2nd-octave contribution) skips octave 2 to halve hash ALU (#4722).
  let sampleFrac = in.miscExp.y;
  let wispPos = vec2<f32>(vm.cam0.x + rel.x * sampleFrac, vm.cam0.y + rel.y * sampleFrac) * 0.0042 -
    in.miscExp.zw;
  let n0 = vmVnoise2(wispPos, 31u);
  var wisp = f32(n0);
  if (tauMax > 0.006) {
    let p1 =
      vec2<f32>(wispPos.x * 2.04 - wispPos.y * 0.41, wispPos.x * 0.41 + wispPos.y * 2.04) +
      vec2<f32>(11.3, 5.7);
    let n1 = vmVnoise2(p1, 97u);
    wisp = f32(n0 * vmf16(0.64) + n1 * vmf16(0.36));
  }

  let tau = max(tauMax * (0.58 + 0.42 * wisp), 0.0);
  let maxAlpha = clamp(vm.mist0.w, 0.0, 1.0);
  let alpha = clamp(1.0 - exp2(clamp(-tau * VM_LOG2E, -80.0, 0.0)), 0.0, maxAlpha);
  if (alpha <= 1e-4) {
    return vec4<f32>(0.0);
  }

  // Forward warm golden-sun Mie scatter toward sun + cool lavender-blue twilight ambient away.
  let rd = rel * invDist;
  let sunCos = vmf16(clamp(dot(rd, in.sunDirAndCurv.xyz), -1.0, 1.0));
  let fwdPhase = f32(
    vmf16(0.65) * vmHgPhase(sunCos, vmf16(0.62)) + vmf16(0.35) * vmHgPhase(sunCos, vmf16(0.15)),
  );
  let forwardSun = in.goldenCool.xyz * (0.28 + 1.85 * clamp(fwdPhase, 0.0, 16.0));
  let mistRgb = vmClampHdr(forwardSun + in.ambientRgb.xyz);
  let premul = mistRgb * alpha;
  return vec4<f32>(premul, alpha);
}
