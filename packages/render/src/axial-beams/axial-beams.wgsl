// O'Neill Cylinder Window-Strip Mirror Sunbeams & Zero-G Axial Atmospheric Light Curtains (`?flags=axial-beams`).
// Prepended with optional float16 precision alias + FRAME_UNIFORMS_WGSL in pass.ts.
// - Option B (bandPairs >= 1): diagonal volumetric light curtains pouring inward from the 3 transparent
//   60-degree window strips across the cylinder interior + delicate zero-G axial mist core.
// - Option A (bandPairs == 0): warm axial solar-tube glow & central zero-G mist filament along the spin axis.
// Zero extra textures (reads reversed-Z depthTex via textureLoad), zero exponential power calls,
// zero fragment derivatives, WCAG-calm HDR additive cap (0.28), exact 0-byte reducedMotion freeze.

override AB_OPTION_B: bool = true;

const AB_SAMPLES: u32 = 10u;
const AB_INV_SAMPLES: f32 = 0.1;
const AB_INV_TWO_PI: f32 = 0.15915494309;
const AB_TWO_PI: f32 = 6.28318530718;

struct AxialBeamsUniforms {
  // xyz: camFwd, w: tanHalfY
  camFwd: vec4<f32>,
  // xyz: camRight, w: tanHalfX
  camRight: vec4<f32>,
  // xyz: camUp, w: nearOverR
  camUp: vec4<f32>,
  // x: rc (1 - h/R), y: cCyl (eh*(2-eh)), z: u0Norm, w: halfWOverR
  cyl0: vec4<f32>,
  // x: rOverHalfW, y: camSNorm, z: bandPairs (0=Option A, >=1=Option B), w: strength
  cyl1: vec4<f32>,
  // rgb: warm mirror/solar beam color, a: maxHdr (0.28)
  beamCol: vec4<f32>,
  // rgb: cool zero-G axial mist tint, a: daylight
  mistCol: vec4<f32>,
  // x: animTimeS (0 when reducedMotion), y: jitterPhase, z: reducedMotionFlag, w: airFactor
  anim0: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> ab: AxialBeamsUniforms;
@group(0) @binding(2) var depthTex: texture_depth_2d;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) ray: vec3<f32>,
};

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> VOut {
  let p = vec2<f32>(f32((vid << 1u) & 2u), f32(vid & 2u));
  let ndc = p * 2.0 - 1.0;
  var out: VOut;
  out.pos = vec4<f32>(ndc, 0.0, 1.0);
  // Left-handed Arcward camera ray reconstruction matching frame/camera.ts verbatim.
  out.ray =
    ab.camFwd.xyz +
    ab.camRight.xyz * (ndc.x * ab.camRight.w) +
    ab.camUp.xyz * (ndc.y * ab.camFwd.w);
  return out;
}

fn abIgn(px: vec2<f32>, jitterPhase: f32) -> f32 {
  let p = px + vec2<f32>(jitterPhase * 5.588238, jitterPhase * 3.719123);
  return fract(52.9829189 * fract(dot(p, vec2<f32>(0.06711056, 0.00583715))));
}

// Keep sharp window transition edges [0.50..0.57] in f32 so ~21x slope never introduces f16 banding.
fn abWindowGate(sNorm: f32, bandPairs: f32) -> f32 {
  let ph = fract(sNorm * bandPairs);
  return smoothstep(0.50, 0.57, ph) * (1.0 - smoothstep(0.93, 0.995, ph));
}

fn abWrapPhase(angle: f32) -> f32 {
  return fract(angle * AB_INV_TWO_PI) * AB_TWO_PI;
}

// Metal-3-fast-math-safe ordered-comparison NaN/Inf stripping + hue-preserving HDR peak cap.
fn clampAxialBeamsHdr(rgb: vec3<f32>, maxHdr: f32) -> vec3<f32> {
  let cap = select(0.0, min(maxHdr, 64.0), maxHdr >= 0.0);
  let nonNeg = select(vec3<f32>(0.0), rgb, rgb >= vec3<f32>(0.0));
  let safe = min(nonNeg, vec3<f32>(1e20));
  let peak = max(safe.r, max(safe.g, safe.b));
  let scale = select(1.0, cap / max(peak, 1e-6), peak > cap);
  return safe * scale;
}

// Computes exact maximum ray length inside the closed cylinder (hull + end-caps) in units of R.
fn abCylinderMaxT(dir: vec3<f32>) -> f32 {
  let rc = ab.cyl0.x;
  let cCyl = ab.cyl0.y;
  let u0Norm = ab.cyl0.z;
  let halfWOverR = ab.cyl0.w;

  let a = dir.x * dir.x + dir.z * dir.z;
  let b = rc * dir.z;
  var tMax: f32 = 4.0;
  if (a > 1e-8) {
    let disc = max(b * b + a * cCyl, 0.0);
    let sq = sqrt(disc);
    if (cCyl >= 0.0) {
      let tCyl = select(cCyl / max(sq - b, 1e-12), (b + sq) / a, b >= 0.0);
      if (tCyl > 0.0) {
        tMax = min(tMax, tCyl);
      }
    } else if (b > 0.0) {
      let tCyl = (-cCyl) / max(b + sq, 1e-12);
      if (tCyl > 0.0) {
        tMax = min(tMax, tCyl);
      }
    }
  }
  if (abs(dir.y) > 1e-6 && abs(u0Norm) <= 1.0) {
    let outSign = select(-1.0, 1.0, dir.y > 0.0);
    let tCap = ((outSign - u0Norm) * halfWOverR) / dir.y;
    if (tCap > 0.0) {
      tMax = min(tMax, tCap);
    }
  }
  return clamp(tMax, 0.0, 4.0);
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let strength = ab.cyl1.w;
  if (strength <= 1e-4) {
    return vec4<f32>(0.0);
  }

  let dirLen2 = dot(in.ray, in.ray);
  if (dirLen2 <= 1e-12) {
    return vec4<f32>(0.0);
  }
  let dir = in.ray * inverseSqrt(dirLen2);

  // Check reversed-Z foreground depth before ray-cylinder intersection to skip occluded pixels early.
  let depthDimsI = vec2<i32>(textureDimensions(depthTex, 0));
  var tScene: f32 = 4.0;
  if (depthDimsI.x > 0 && depthDimsI.y > 0) {
    let px = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0), depthDimsI - vec2<i32>(1));
    let sceneDepth = textureLoad(depthTex, px, 0);
    if (sceneDepth > 1e-6) {
      let cosView = max(dot(dir, ab.camFwd.xyz), 0.15);
      tScene = ab.camUp.w / (sceneDepth * cosView);
      if (tScene <= 0.004) {
        return vec4<f32>(0.0);
      }
    }
  }
  let tCylMax = abCylinderMaxT(dir);
  let tEnd = min(tCylMax, tScene);
  if (tEnd <= 0.004) {
    return vec4<f32>(0.0);
  }

  let rc = ab.cyl0.x;
  let u0Norm = ab.cyl0.z;
  let rOverHalfW = ab.cyl1.x;
  let camSNorm = ab.cyl1.y;
  let bandPairs = ab.cyl1.z;
  let animT = ab.anim0.x;
  let jitter = abIgn(in.pos.xy, ab.anim0.y);
  let stepT = tEnd * AB_INV_SAMPLES;
  let halfInvBand = 0.5 / max(bandPairs, 1.0);
  let phiMul = bandPairs * 3.0;
  // Pre-wrap time phases to [0, 2*pi) in f32 so f16 trig stays exact at large timeS.
  let anim22 = abWrapPhase(animT * 0.22);
  let anim18 = abWrapPhase(animT * 0.18);
  let anim11 = abWrapPhase(animT * 0.11);
  let anim25 = abWrapPhase(animT * 0.25);

  let t0 = (0.15 + 0.70 * jitter) * stepT;
  var t = t0;
  var qx = t0 * dir.x;
  var qz = t0 * dir.z - rc;
  var uNorm = u0Norm + t0 * dir.y * rOverHalfW;
  let dqx = stepT * dir.x;
  let dqz = stepT * dir.z;
  let duNorm = stepT * dir.y * rOverHalfW;

  var beamAccum: ab_f = ab_f(0.0);
  var mistAccum: ab_f = ab_f(0.0);

  for (var i: u32 = 0u; i < AB_SAMPLES; i++) {
    let rho2 = qx * qx + qz * qz;
    if (rho2 <= 1.04) {
      let capFade = ab_f(1.0) - smoothstep(ab_f(0.84), ab_f(1.0), ab_f(abs(uNorm)));
      if (capFade > ab_f(0.001)) {
        let nearFade = smoothstep(ab_f(0.008), ab_f(0.09), ab_f(t));
        let sampleW = capFade * nearFade * ab_f(stepT);

        // Delicate zero-G atmospheric mist core concentrated along the central spin axis (rho -> 0).
        let axialMist = exp2(ab_f(-min(rho2 * 8.0790922, 40.0)));
        let wispPhase = ab_f(abWrapPhase(uNorm * 14.0 + qx * 4.5 + anim22));
        let wisp = ab_f(0.78) + ab_f(0.22) * ab_f(sin(wispPhase));
        mistAccum += ab_f(axialMist * wisp * sampleW);

        if (AB_OPTION_B) {
          // Option B: 3 symmetric 60-degree glass window strips pouring diagonal mirror light curtains
          // inward across the barrel toward opposite land strips.
          let phi = atan2(qx, -qz);
          let sNorm = fract(camSNorm + phi * AB_INV_TWO_PI);
          let shearPhase = ab_f(abWrapPhase(uNorm * 3.14159265));
          let shear = (1.0 - clamp(rho2, 0.0, 1.0)) * 0.045 * f32(sin(shearPhase));
          let directWin = ab_f(abWindowGate(sNorm + shear, bandPairs));
          let oppositeWin = ab_f(abWindowGate(sNorm + halfInvBand - shear, bandPairs));
          let rho = ab_f(sqrt(max(ab_f(rho2), ab_f(0.0))));
          let inwardCurtain = directWin * (ab_f(0.42) + ab_f(0.58) * smoothstep(ab_f(0.08), ab_f(0.95), rho));
          let crossCurtain = oppositeWin * (ab_f(0.28) + ab_f(0.52) * exp2(ab_f(-min(rho2 * 3.1739289, 40.0))));
          let a1 = ab_f(abWrapPhase(uNorm * 22.0 - f32(rho) * 5.0 + anim18));
          let a2 = ab_f(abWrapPhase(phi * phiMul + anim11));
          let rayMod = ab_f(0.72) + ab_f(0.28) * ab_f(sin(a1)) * ab_f(cos(a2));
          beamAccum += ab_f((inwardCurtain + crossCurtain) * rayMod * sampleW);
        } else {
          // Option A: continuous-land O'Neill / Island Three central axial solar light-tube filament.
          let tubeCore = exp2(ab_f(-min(rho2 * 60.5931914, 40.0)));
          let tubeHalo = exp2(ab_f(-min(rho2 * 13.7056028, 40.0))) * ab_f(0.32);
          let shimmerPhase = ab_f(abWrapPhase(uNorm * 18.0 + anim25));
          let shimmer = ab_f(0.92) + ab_f(0.08) * ab_f(sin(shimmerPhase));
          beamAccum += ab_f((tubeCore + tubeHalo) * shimmer * sampleW);
        }
      }
    }
    t += stepT;
    qx += dqx;
    qz += dqz;
    uNorm += duNorm;
  }

  let safeBeamCol = min(select(vec3<f32>(0.0), ab.beamCol.rgb, ab.beamCol.rgb >= vec3<f32>(0.0)), vec3<f32>(64.0));
  let safeMistCol = min(select(vec3<f32>(0.0), ab.mistCol.rgb, ab.mistCol.rgb >= vec3<f32>(0.0)), vec3<f32>(64.0));
  let safeAir = clamp(select(0.0, ab.anim0.w, ab.anim0.w >= 0.0), 0.0, 4.0);
  let safeStrength = clamp(select(0.0, strength, strength >= 0.0), 0.0, 4.0);
  let beamTerm = ab_vec3(safeBeamCol) * (beamAccum * ab_f(0.46));
  let mistTerm = ab_vec3(safeMistCol) * (mistAccum * ab_f(0.18 * safeAir));
  let maxHdr = ab.beamCol.a;
  let rgb = clampAxialBeamsHdr((vec3<f32>(beamTerm) + vec3<f32>(mistTerm)) * safeStrength, maxHdr);
  return vec4<f32>(rgb, 0.0);
}
