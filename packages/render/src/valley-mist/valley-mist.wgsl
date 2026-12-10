// Dawn/Dusk Low-Lying Valley & River-Basin Ground Mist (`?flags=valley-mist`).
// Prepended with f16/f32 aliases + FRAME_UNIFORMS_WGSL + DEPTH_RECONSTRUCT_WGSL in pass.ts.
// Analytically integrates height-exponential basin mist from reversed-Z depth with slow
// 2-octave wind-drifted wisps, golden forward sun scatter, cool blue-hour ambient fill,
// hue-preserving HDR cap, zero extra textures, zero fragment derivatives, and zero sky leakage.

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
const VM_HDR_CAP: f32 = 0.92;

fn vmClampHdr(rgb: vmvec3) -> vmvec3 {
  let peak = f32(max(rgb.r, max(rgb.g, rgb.b)));
  if (peak > VM_HDR_CAP) {
    return rgb * vmf16(VM_HDR_CAP / peak);
  }
  return rgb;
}

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> @builtin(position) vec4<f32> {
  let x = f32((vid << 1u) & 2u) * 2.0 - 1.0;
  let y = 1.0 - f32(vid & 2u) * 2.0;
  return vec4<f32>(x, y, 0.0, 1.0);
}

fn vmHash21(cell: vec2<i32>, salt: u32) -> f32 {
  let ux = bitcast<u32>(cell.x);
  let uy = bitcast<u32>(cell.y);
  var h = (ux * 374761393u) ^ (uy * 668265263u) ^ (salt * 2246822519u);
  h = (h ^ (h >> 13u)) * 1274126177u;
  h = h ^ (h >> 16u);
  return f32(h & 0x00ffffffu) / 16777216.0;
}

fn vmVnoise2(p: vec2<f32>, salt: u32) -> f32 {
  let f = floor(p);
  let i = vec2<i32>(i32(f.x), i32(f.y));
  let u = fract(p);
  let s = u * u * (vec2<f32>(3.0) - 2.0 * u);
  let a = vmHash21(i, salt);
  let b = vmHash21(i + vec2<i32>(1, 0), salt);
  let c = vmHash21(i + vec2<i32>(0, 1), salt);
  let d = vmHash21(i + vec2<i32>(1, 1), salt);
  return mix(mix(a, b, s.x), mix(c, d, s.x), s.y);
}

fn vmFbm2(p: vec2<f32>) -> f32 {
  let n0 = vmVnoise2(p, 31u);
  let p1 = vec2<f32>(p.x * 2.04 - p.y * 0.41, p.x * 0.41 + p.y * 2.04) + vec2<f32>(11.3, 5.7);
  let n1 = vmVnoise2(p1, 97u);
  return n0 * 0.64 + n1 * 0.36;
}

fn vmHgPhase(cosTheta: f32, g: f32) -> f32 {
  let g2 = g * g;
  let denom = max(1.0 + g2 - 2.0 * g * cosTheta, 0.01);
  let invS = inverseSqrt(denom);
  return (1.0 - g2) * VM_INV_FOUR_PI * (invS * invS * invS);
}

@fragment
fn fs(@builtin(position) fragPos: vec4<f32>) -> @location(0) vec4<f32> {
  let mistStrength = vm.mist0.x;
  if (mistStrength <= 1e-4) {
    return vec4<f32>(0.0);
  }

  let dims = vec2<i32>(textureDimensions(depthTex));
  if (dims.x <= 0 || dims.y <= 0) {
    return vec4<f32>(0.0);
  }
  let coord = clamp(vec2<i32>(fragPos.xy), vec2<i32>(0), max(dims - vec2<i32>(1), vec2<i32>(0)));
  let depth = textureLoad(depthTex, coord, 0);
  // Strict early-out on sky pixels so valley mist never leaks into the sky.
  if (depth <= 1e-6) {
    return vec4<f32>(0.0);
  }

  let invDims = 1.0 / max(vec2<f32>(dims), vec2<f32>(1.0));
  let uv = fragPos.xy * invDims;
  let ndc = vec2<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0);
  let rel = unprojectReversedZ(ndc, depth, frame.invViewProj);

  let dist2 = dot(rel, rel);
  if (dist2 <= 4.0) {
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
    avgExp = exp(-0.5 * (h0 + h1) * invScaleH);
  } else {
    avgExp = (exp(-h0 * invScaleH) - exp(-h1 * invScaleH)) / dhScaled;
  }
  // Keep mountain peaks & high ridges crisp above the low-lying basin mist ceiling.
  let peakClear = 1.0 - smoothstep(ceilingM * 0.62, ceilingM * 1.22, hitH);
  let basinWeight = avgExp * (0.20 + 0.80 * peakClear);
  if (basinWeight <= 1e-4) {
    return vec4<f32>(0.0);
  }

  // Slow 2-octave wind-drifted mist wisps evaluated in 4,096 m-wrapped world coordinates.
  let t = vm.cam0.w;
  let drift = vec2<f32>(vm.env0.x, vm.env0.y) * (t * 0.045);
  let sampleFrac = select(0.55, 0.78, camH > ceilingM);
  let wx = vm.cam0.x + rel.x * sampleFrac;
  let wy = vm.cam0.y + rel.y * sampleFrac;
  let wisp = vmFbm2(vec2<f32>(wx, wy) * 0.0042 - drift);

  let pathDist = min(distM, 2600.0);
  let tau = pathDist * 0.0024 * basinWeight * (0.58 + 0.42 * wisp) * mistStrength * nearFade;
  let maxAlpha = vm.mist0.w;
  let alpha = min(1.0 - exp(-tau), maxAlpha);
  if (alpha <= 1e-4) {
    return vec4<f32>(0.0);
  }

  // Forward warm golden-sun Mie scatter toward sun + cool lavender-blue twilight ambient away.
  let sunDir = vm.sun0.xyz;
  let sunVis = vm.sun0.w;
  let warmth = vm.star0.w;
  let skyLight = vm.atmos0.w;
  let sunCos = clamp(dot(rd, sunDir), -1.0, 1.0);
  let fwdPhase = 0.65 * vmHgPhase(sunCos, 0.62) + 0.35 * vmHgPhase(sunCos, 0.15);
  let starCol = vmvec3(vmf16(vm.star0.x), vmf16(vm.star0.y), vmf16(vm.star0.z));
  let atmosCol = vmvec3(vmf16(vm.atmos0.x), vmf16(vm.atmos0.y), vmf16(vm.atmos0.z));
  let goldenTint = mix(
    starCol,
    vmvec3(vmf16(1.16), vmf16(0.72), vmf16(0.40)),
    vmf16(clamp(warmth * 0.82, 0.0, 0.85)),
  );
  let forwardSun = goldenTint * vmf16(sunVis * (0.28 + 1.85 * fwdPhase));
  let coolAmbient = mix(
    vmvec3(vmf16(0.16), vmf16(0.22), vmf16(0.38)),
    atmosCol * vmvec3(vmf16(0.58), vmf16(0.66), vmf16(0.94)),
    vmf16(0.5),
  ) * vmf16(0.18 + 0.82 * skyLight);

  let mistRgb = vmClampHdr(forwardSun + coolAmbient);
  let premul = mistRgb * vmf16(alpha);
  return vec4<f32>(f32(premul.r), f32(premul.g), f32(premul.b), alpha);
}
