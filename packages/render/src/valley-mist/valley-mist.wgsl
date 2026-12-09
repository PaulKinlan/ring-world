// Dawn/Dusk Low-Lying Valley & River-Basin Ground Mist (`?flags=valley-mist`).
// Prepended with FRAME_UNIFORMS_WGSL in pass.ts.
// Analytically integrates height-exponential basin mist from reversed-Z depth with slow
// 2-octave wind-drifted wisps, golden forward sun scatter, cool blue-hour ambient fill,
// zero extra textures, zero fragment derivatives, hardware early-Z sky culling on the
// read-only-depth pipeline, conditional shader-f16 execution, and zero sky leakage.

override VM_EARLY_Z: bool = false;

// @VM_TYPES_START
alias vm_f = f32;
alias vm_v3 = vec3<f32>;
alias vm_v4 = vec4<f32>;
// @VM_TYPES_END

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

struct VsOut {
  @builtin(position) pos: vec4<f32>,
  // Linearly interpolated unprojected view ray direction at unit forward depth (invViewProj[0,1,3].xyz).
  @location(0) rayDir: vec3<f32>,
};

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> VsOut {
  let x = f32((vid << 1u) & 2u) * 2.0 - 1.0;
  let y = 1.0 - f32(vid & 2u) * 2.0;
  var out: VsOut;
  // Reversed-Z early-Z plane at 1e-6: with depthCompare='less', rejects sky (depth <= 1e-6) in hardware.
  out.pos = vec4<f32>(x, y, 1e-6, 1.0);
  out.rayDir =
    frame.invViewProj[0].xyz * x + frame.invViewProj[1].xyz * y + frame.invViewProj[3].xyz;
  return out;
}

// @VM_F16_HELPERS_START
fn vmHashMix(hIn: u32) -> f32 {
  var h = (hIn ^ (hIn >> 13u)) * 1274126177u;
  h = h ^ (h >> 16u);
  return f32(h & 0x00ffffffu) * 5.960464477539063e-8;
}

fn vmVnoise2(p: vec2<f32>, saltK: u32) -> f32 {
  let f = floor(p);
  let i = vec2<i32>(i32(f.x), i32(f.y));
  let u = p - f;
  let s = u * u * (vec2<f32>(3.0) - 2.0 * u);
  let hx0 = bitcast<u32>(i.x) * 374761393u;
  let hx1 = hx0 + 374761393u;
  let hyBase = bitcast<u32>(i.y) * 668265263u;
  let hy0 = hyBase ^ saltK;
  let hy1 = (hyBase + 668265263u) ^ saltK;
  let a = vmHashMix(hx0 ^ hy0);
  let b = vmHashMix(hx1 ^ hy0);
  let c = vmHashMix(hx0 ^ hy1);
  let d = vmHashMix(hx1 ^ hy1);
  return mix(mix(a, b, s.x), mix(c, d, s.x), s.y);
}

fn vmWispWeight(p: vec2<f32>) -> vm_f {
  let n0 = vmVnoise2(p, 31u * 2246822519u);
  let p1 = vec2<f32>(p.x * 2.04 - p.y * 0.41, p.x * 0.41 + p.y * 2.04) + vec2<f32>(11.3, 5.7);
  let n1 = vmVnoise2(p1, 97u * 2246822519u);
  return vm_f(0.58 + 0.42 * (n0 * 0.64 + n1 * 0.36));
}

fn vmAlphaFromTau(tau: vm_f, maxAlpha: vm_f) -> vm_f {
  return min(1.0 - exp(-tau), maxAlpha);
}
// @VM_F16_HELPERS_END

fn vmHgPhase(cosTheta: f32, g: f32) -> f32 {
  let g2 = g * g;
  let denom = max(1.0 + g2 - 2.0 * g * cosTheta, 0.01);
  let invS = inverseSqrt(denom);
  return (1.0 - g2) * VM_INV_FOUR_PI * (invS * invS * invS);
}

@fragment
fn fs(in: VsOut) -> @location(0) vec4<f32> {
  let mistStrength = vm.mist0.x;
  if (mistStrength <= 1e-4) {
    return vec4<f32>(0.0);
  }

  let dims = vec2<i32>(textureDimensions(depthTex));
  if (dims.x <= 0 || dims.y <= 0) {
    return vec4<f32>(0.0);
  }
  let coord = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0), dims - vec2<i32>(1));
  let depth = textureLoad(depthTex, coord, 0);
  // Strict early-out on sky pixels (dead-code-eliminated on read-only-depth early-Z pipeline).
  if (!VM_EARLY_Z) {
    if (depth <= 1e-6) {
      return vec4<f32>(0.0);
    }
  }

  // Camera-relative infinite reversed-Z unprojection (uniform nearM = 1 / invViewProj[2].w).
  let invNear = frame.invViewProj[2].w;
  let validNear = abs(invNear) > 1e-12;
  let nearM = select(0.0, 1.0 / select(1.0, invNear, validNear), validNear);
  let linZ = nearM / max(depth, 1e-6);
  let rel = in.rayDir * linZ;

  // Reconstruct ring-curvature-corrected terrain elevation (Z-up: +X=+s, +Y=+u, +Z=+h).
  let camH = vm.cam0.z;
  let ringCurvH = (rel.x * rel.x) / (2.0 * max(vm.env0.z, 1000.0));
  let hitH = camH + rel.z - ringCurvH;
  let ceilingM = vm.mist0.y;
  // Early-out high-mountain rays that remain completely above the valley mist layer.
  if (camH > ceilingM * 1.8 && hitH > ceilingM * 1.25) {
    return vec4<f32>(0.0);
  }

  let dist2 = dot(rel, rel);
  let invDist = inverseSqrt(max(dist2, 1e-6));
  let distM = dist2 * invDist;
  let rd = rel * invDist;
  let nearFade = smoothstep(vm_f(8.0), vm_f(52.0), vm_f(min(distM, 60.0)));

  // Analytical average of height-exponential mist density exp(-max(h, 0) / H_s) along segment.
  let invScaleH = vm.mist0.z;
  let h0 = max(camH, 0.0);
  let h1 = max(hitH, 0.0);
  let dhScaled = (h1 - h0) * invScaleH;
  let expH0 = exp(-h0 * invScaleH);
  var avgExpF: f32;
  if (abs(dhScaled) < 1e-3) {
    avgExpF = exp(-0.5 * (h0 + h1) * invScaleH);
  } else {
    avgExpF = (expH0 - exp(-h1 * invScaleH)) / dhScaled;
  }
  // Keep mountain peaks & high ridges crisp above the low-lying basin mist ceiling.
  let peakClear =
    vm_f(1.0) -
    smoothstep(
      vm_f(ceilingM * 0.62),
      vm_f(ceilingM * 1.22),
      vm_f(clamp(hitH, -1000.0, 2000.0)),
    );
  let basinWeight = vm_f(avgExpF) * (vm_f(0.20) + vm_f(0.80) * peakClear);

  // Slow 2-octave wind-drifted mist wisps evaluated in 4,096 m-wrapped world coordinates.
  let drift = vm.env0.xy * (vm.cam0.w * 0.045);
  let sampleFrac = select(0.55, 0.78, camH > ceilingM);
  let wispWeight = vmWispWeight((vm.cam0.xy + rel.xy * sampleFrac) * 0.0042 - drift);

  let pathDist = min(distM, 2600.0);
  let tau = vm_f(pathDist * (0.0024 * mistStrength)) * basinWeight * wispWeight * nearFade;
  let alpha = vmAlphaFromTau(tau, vm_f(vm.mist0.w));

  // Forward warm golden-sun Mie scatter toward sun + cool lavender-blue twilight ambient away.
  let sunCos = clamp(dot(rd, vm.sun0.xyz), -1.0, 1.0);
  let fwdPhase = 0.65 * vmHgPhase(sunCos, 0.62) + 0.35 * vmHgPhase(sunCos, 0.15);
  let goldenTint = mix(
    vm.star0.xyz,
    vec3<f32>(1.16, 0.72, 0.40),
    clamp(vm.star0.w * 0.82, 0.0, 0.85),
  );
  let forwardSun = vm_v3(goldenTint * vm.sun0.w) * (vm_f(0.28) + vm_f(1.85 * fwdPhase));
  let coolAmbient = vm_v3(
    mix(vec3<f32>(0.16, 0.22, 0.38), vm.atmos0.xyz * vec3<f32>(0.58, 0.66, 0.94), 0.5) *
      (0.18 + 0.82 * vm.atmos0.w),
  );

  let mistRgb = min(forwardSun + coolAmbient, vm_v3(vm_f(0.92)));
  return vec4<f32>(vm_v4(mistRgb * alpha, alpha));
}
