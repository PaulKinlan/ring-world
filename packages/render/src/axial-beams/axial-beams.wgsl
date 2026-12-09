// O'Neill Cylinder Window-Strip Mirror Sunbeams & Zero-G Axial Atmospheric Light Curtains (`?flags=axial-beams`).
// Prepended with optional float16 precision alias + FRAME_UNIFORMS_WGSL in pass.ts.
// - Option B (bandPairs >= 1): diagonal volumetric light curtains pouring inward from the 3 transparent
//   60-degree window strips across the cylinder interior + delicate zero-G axial mist core.
// - Option A (bandPairs == 0): warm axial solar-tube glow & central zero-G mist filament along the spin axis.
// Zero extra textures (reads reversed-Z depthTex via textureLoad), zero exponential power calls,
// zero fragment derivatives, WCAG-calm HDR additive cap (0.28), exact 0-byte reducedMotion freeze.

const AB_SAMPLES: u32 = 10u;
const AB_INV_SAMPLES: f32 = 0.1;
const AB_INV_TWO_PI: f32 = 0.15915494309;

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
  @location(0) ndc: vec2<f32>,
};

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> VOut {
  let p = vec2<f32>(f32((vid << 1u) & 2u), f32(vid & 2u));
  let ndc = p * 2.0 - 1.0;
  var out: VOut;
  out.pos = vec4<f32>(ndc, 0.0, 1.0);
  out.ndc = ndc;
  return out;
}

fn abIgn(px: vec2<f32>, jitterPhase: f32) -> f32 {
  let p = px + vec2<f32>(jitterPhase * 5.588238, jitterPhase * 3.719123);
  return fract(52.9829189 * fract(dot(p, vec2<f32>(0.06711056, 0.00583715))));
}

// Smooth volumetric strip-window transmittance: 1 inside open window strip (phase 0.52..0.98), 0 on land.
fn abWindowGate(sNorm: f32, bandPairs: f32) -> f32 {
  let ph = fract(sNorm * bandPairs);
  return smoothstep(0.50, 0.57, ph) * (1.0 - smoothstep(0.93, 0.995, ph));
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

  // Left-handed Arcward camera ray reconstruction matching frame/camera.ts verbatim.
  let rawDir =
    ab.camFwd.xyz +
    ab.camRight.xyz * (in.ndc.x * ab.camRight.w) +
    ab.camUp.xyz * (in.ndc.y * ab.camFwd.w);
  let dirLen2 = dot(rawDir, rawDir);
  if (dirLen2 <= 1e-12) {
    return vec4<f32>(0.0);
  }
  let dir = rawDir * inverseSqrt(dirLen2);
  let tCylMax = abCylinderMaxT(dir);
  if (tCylMax <= 0.002) {
    return vec4<f32>(0.0);
  }

  // Reversed-Z depth occlusion: integrate volumetric air strictly in front of foreground geometry.
  let depthDimsI = vec2<i32>(textureDimensions(depthTex, 0));
  var tEnd = tCylMax;
  if (depthDimsI.x > 0 && depthDimsI.y > 0) {
    let px = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0), depthDimsI - vec2<i32>(1));
    let sceneDepth = textureLoad(depthTex, px, 0);
    if (sceneDepth > 1e-6) {
      let cosView = max(dot(dir, ab.camFwd.xyz), 0.15);
      let tScene = ab.camUp.w / (sceneDepth * cosView);
      tEnd = min(tEnd, tScene);
    }
  }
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

  var beamAccum: ab_f = ab_f(0.0);
  var mistAccum: ab_f = ab_f(0.0);

  for (var i: u32 = 0u; i < AB_SAMPLES; i++) {
    let t = (f32(i) + 0.15 + 0.70 * jitter) * stepT;
    let qx = t * dir.x;
    let qz = t * dir.z - rc;
    let rho2 = qx * qx + qz * qz;
    // Only scatter inside the cylinder interior (rho <= 1.02).
    if (rho2 > 1.04) {
      continue;
    }
    let uNorm = u0Norm + t * dir.y * rOverHalfW;
    let capFade = 1.0 - smoothstep(0.84, 1.0, abs(uNorm));
    if (capFade <= 0.001) {
      continue;
    }
    // Gentle near-camera fade so immediate foreground never clouds over.
    let nearFade = smoothstep(0.008, 0.09, t);
    let sampleW = capFade * nearFade * stepT;

    // Delicate zero-G atmospheric mist core concentrated along the central spin axis (rho -> 0).
    let axialMist = exp(-rho2 * 5.6);
    let wisp = 0.78 + 0.22 * sin(uNorm * 14.0 + qx * 4.5 + animT * 0.22);
    mistAccum += ab_f(axialMist * wisp * sampleW);

    if (bandPairs >= 0.5) {
      // Option B: 3 symmetric 60-degree glass window strips pouring diagonal mirror light curtains
      // inward across the barrel toward opposite land strips.
      let phi = atan2(qx, -qz);
      let sNorm = fract(camSNorm + phi * AB_INV_TWO_PI);
      // Slight diagonal shear along the 45-degree mirror inward axis as light crosses the cylinder.
      let shear = (1.0 - clamp(rho2, 0.0, 1.0)) * 0.045 * sin(uNorm * 3.14159265);
      let directWin = abWindowGate(sNorm + shear, bandPairs);
      // Opposite-side window beam crossing past the zero-G axis onto our land strip.
      let oppositeWin = abWindowGate(sNorm + 0.5 / bandPairs - shear, bandPairs);
      let rho = sqrt(max(rho2, 0.0));
      let inwardCurtain = directWin * (0.42 + 0.58 * smoothstep(0.08, 0.95, rho));
      let crossCurtain = oppositeWin * (0.28 + 0.52 * exp(-rho2 * 2.2));
      // Soft painterly sunbeam striations along the axial & azimuthal curtain plane.
      let rayMod =
        0.72 +
        0.28 * sin(uNorm * 22.0 - rho * 5.0 + animT * 0.18) *
          cos(phi * bandPairs * 3.0 + animT * 0.11);
      beamAccum += ab_f((inwardCurtain + crossCurtain) * rayMod * sampleW);
    } else {
      // Option A: continuous-land Rama / Island Three central axial solar light-tube filament.
      let tubeCore = exp(-rho2 * 42.0);
      let tubeHalo = exp(-rho2 * 9.5) * 0.32;
      let shimmer = 0.92 + 0.08 * sin(uNorm * 18.0 + animT * 0.25);
      beamAccum += ab_f((tubeCore + tubeHalo) * shimmer * sampleW);
    }
  }

  let beamTerm = ab_vec3(ab.beamCol.rgb) * (beamAccum * ab_f(0.46));
  let mistTerm = ab_vec3(ab.mistCol.rgb) * (mistAccum * ab_f(0.18 * ab.anim0.w));
  let maxHdr = ab.beamCol.a;
  let rgb = min((vec3<f32>(beamTerm) + vec3<f32>(mistTerm)) * strength, vec3<f32>(maxHdr));
  return vec4<f32>(rgb, 0.0);
}
