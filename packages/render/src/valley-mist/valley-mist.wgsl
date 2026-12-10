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
  @location(1) @interpolate(flat) dimsMax: vec2<i32>,
  @location(2) @interpolate(flat) miscExp: vec4<f32>,    // x: exp(-h0*invScaleH), y: sampleFrac, zw: drift
  @location(3) @interpolate(flat) goldenCool: vec4<f32>, // xyz: goldenTint*sunVis, w: validDims flag
  @location(4) @interpolate(flat) ambientRgb: vec3<f32>,
};

fn vmClampHdr(rgb: vmvec3) -> vmvec3 {
  let peak = f32(max(rgb.r, max(rgb.g, rgb.b)));
  if (peak > VM_HDR_CAP) {
    return rgb * vmf16(VM_HDR_CAP / peak);
  }
  return rgb;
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
  let exp0 = exp(-h0 * vm.mist0.z);
  let sampleFrac = select(0.55, 0.78, vm.cam0.z > vm.mist0.y);
  let drift = vec2<f32>(vm.env0.x, vm.env0.y) * (vm.cam0.w * 0.045);
  out.miscExp = vec4<f32>(exp0, sampleFrac, drift);

  let warmth = vm.star0.w;
  let goldenTint = mix(vm.star0.xyz, vec3<f32>(1.16, 0.72, 0.40), clamp(warmth * 0.82, 0.0, 0.85)) * vm.sun0.w;
  let coolAmbient = mix(vec3<f32>(0.16, 0.22, 0.38), vm.atmos0.xyz * vec3<f32>(0.58, 0.66, 0.94), 0.5) *
    (0.18 + 0.82 * vm.atmos0.w);
  out.goldenCool = vec4<f32>(goldenTint, validDims);
  out.ambientRgb = coolAmbient;
  return out;
}

fn vmHash21(cell: vec2<i32>, salt: u32) -> f32 {
  let ux = bitcast<u32>(cell.x);
  let uy = bitcast<u32>(cell.y);
  var h = (ux * 374761393u) ^ (uy * 668265263u) ^ (salt * 2246822519u);
  h = (h ^ (h >> 13u)) * 1274126177u;
  h = h ^ (h >> 16u);
  return f32(h & 0x00ffffffu) / 16777216.0;
}

fn vmVnoise2(p: vec2<f32>, salt: u32) -> vmf16 {
  let f = floor(p);
  let i = vec2<i32>(i32(f.x), i32(f.y));
  let u = vmvec2(fract(p));
  let s = u * u * (vmvec2(vmf16(3.0)) - vmf16(2.0) * u);
  let a = vmf16(vmHash21(i, salt));
  let b = vmf16(vmHash21(i + vec2<i32>(1, 0), salt));
  let c = vmf16(vmHash21(i + vec2<i32>(0, 1), salt));
  let d = vmf16(vmHash21(i + vec2<i32>(1, 1), salt));
  return mix(mix(a, b, s.x), mix(c, d, s.x), s.y);
}

fn vmFbm2(p: vec2<f32>) -> vmf16 {
  let n0 = vmVnoise2(p, 31u);
  let p1 = vec2<f32>(p.x * 2.04 - p.y * 0.41, p.x * 0.41 + p.y * 2.04) + vec2<f32>(11.3, 5.7);
  let n1 = vmVnoise2(p1, 97u);
  return n0 * vmf16(0.64) + n1 * vmf16(0.36);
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
  let rel = clipPos.xyz / clipPos.w;

  let dist2 = dot(rel, rel);
  // Distance <= 8 m produces nearFade == 0.0 identically.
  if (dist2 <= 64.0) {
    return vec4<f32>(0.0);
  }

  // Reconstruct ring-curvature-corrected terrain elevation (Z-up: +X=+s, +Y=+u, +Z=+h).
  let camH = vm.cam0.z;
  let ringCurvH = (rel.x * rel.x) / (2.0 * max(vm.env0.z, 1000.0));
  let hitH = camH + rel.z - ringCurvH;
  let ceilingM = vm.mist0.y;
  // Early-out high-mountain rays that remain completely above the valley mist layer.
  if (camH > ceilingM * 1.8 && hitH > ceilingM * 1.25) {
    return vec4<f32>(0.0);
  }

  let invDist = inverseSqrt(dist2);
  let distM = dist2 * invDist;
  let rd = rel * invDist;
  let nearFade = smoothstep(8.0, 52.0, distM);
  if (nearFade <= 1e-4) {
    return vec4<f32>(0.0);
  }

  // Analytical average of height-exponential mist density exp(-max(h, 0) / H_s) along segment.
  let invScaleH = vm.mist0.z;
  let h0 = max(camH, 0.0);
  let h1 = max(hitH, 0.0);
  let dhScaled = (h1 - h0) * invScaleH;
  var avgExp: f32;
  if (abs(dhScaled) < 1e-3) {
    avgExp = exp2(-0.5 * (h0 + h1) * invScaleH * VM_LOG2E);
  } else {
    avgExp = (in.miscExp.x - exp2(-h1 * invScaleH * VM_LOG2E)) / dhScaled;
  }
  // Keep mountain peaks & high ridges crisp above the low-lying basin mist ceiling.
  let peakClear = 1.0 - smoothstep(ceilingM * 0.62, ceilingM * 1.22, hitH);
  let basinWeight = avgExp * (0.20 + 0.80 * peakClear);
  if (basinWeight <= 1e-4) {
    return vec4<f32>(0.0);
  }

  // Slow 2-octave wind-drifted mist wisps evaluated in 4,096 m-wrapped world coordinates.
  let sampleFrac = in.miscExp.y;
  let wx = vm.cam0.x + rel.x * sampleFrac;
  let wy = vm.cam0.y + rel.y * sampleFrac;
  let wisp = f32(vmFbm2(vec2<f32>(wx, wy) * 0.0042 - in.miscExp.zw));

  let pathDist = min(distM, 2600.0);
  let tau = pathDist * 0.0024 * basinWeight * (0.58 + 0.42 * wisp) * mistStrength * nearFade;
  let alpha = min(1.0 - exp2(-tau * VM_LOG2E), vm.mist0.w);
  if (alpha <= 1e-4) {
    return vec4<f32>(0.0);
  }

  // Forward warm golden-sun Mie scatter toward sun + cool lavender-blue twilight ambient away.
  let sunCos = vmf16(clamp(dot(rd, vm.sun0.xyz), -1.0, 1.0));
  let fwdPhase = vmf16(0.65) * vmHgPhase(sunCos, vmf16(0.62)) + vmf16(0.35) * vmHgPhase(sunCos, vmf16(0.15));
  let forwardSun = vmvec3(in.goldenCool.xyz) * (vmf16(0.28) + vmf16(1.85) * fwdPhase);
  let mistRgb = vmClampHdr(forwardSun + vmvec3(in.ambientRgb));
  let premul = mistRgb * vmf16(alpha);
  return vec4<f32>(f32(premul.r), f32(premul.g), f32(premul.b), alpha);
}
