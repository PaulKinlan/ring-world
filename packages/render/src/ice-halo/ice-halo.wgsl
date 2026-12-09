// Physical 22-degree atmospheric ice-crystal halo & twin sundogs (parhelia) shader
// (`?flags=ice-halo`, order 267). Hardware early-Z sky-only fullscreen triangle at z = 0.0
// (reversed-Z sky clear depth) coalescing cleanly into sharedColorPass. Zero textures,
// pure algebraic Gaussians, zero screen-space derivatives.

struct IceHaloUniforms {
  // xyz: camera forward unit vector, w: tan(fovY / 2)
  camForward: vec4<f32>,
  // xyz: camera right unit vector, w: viewport aspect ratio
  camRight: vec4<f32>,
  // xyz: camera up unit vector, w: timeS (strictly 0 when reducedMotion)
  camUp: vec4<f32>,
  // xyz: unit direction toward sun, w: sunVisible [0, 1]
  sunDirAndVis: vec4<f32>,
  // x: haloStrength, y: sundogStrength, z: parhelionCos, w: reducedMotion (0 or 1)
  params: vec4<f32>,
  // xyz: star/sun tint RGB, w: WCAG-calm max HDR radiance cap (<= 0.35)
  sunTint: vec4<f32>,
};

@group(0) @binding(0) var<uniform> ih: IceHaloUniforms;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) ndc: vec2<f32>,
};

// Per-channel cosine centers for hexagonal ice-crystal minimum deviation (inner red -> outer blue):
// red ~21.54 deg (cos 0.9302), green ~21.84 deg (cos 0.9282), blue ~22.26 deg (cos 0.9255).
const IH_COS_R: f32 = 0.9302;
const IH_COS_G: f32 = 0.9281;
const IH_COS_B: f32 = 0.9254;
const IH_INNER_CUTOFF_COS: f32 = 0.9345; // ~20.85 deg: sharp inner dark sky boundary

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> VOut {
  let x = select(-1.0, 3.0, vid == 1u);
  let y = select(-1.0, 3.0, vid == 2u);
  var out: VOut;
  // Exact reversed-Z sky clear depth z = 0.0 for hardware early-Z rejection on all foreground pixels.
  out.pos = vec4<f32>(x, y, 0.0, 1.0);
  out.ndc = vec2<f32>(x, y);
  return out;
}

// Asymmetric Gaussian ring profile in cosine space: crisp inner edge (d > 0 -> smaller angle),
// softer outer ice-crystal scatter tail (d < 0 -> larger angle).
fn ihBandProfile(cosAngle: f32, cosCenter: f32, innerSigma: f32, outerSigma: f32) -> f32 {
  let d = cosAngle - cosCenter;
  let sigma = select(outerSigma, innerSigma, d > 0.0);
  let norm = d / sigma;
  return exp(-0.5 * norm * norm);
}

// Gentle high-altitude ice-cirrus veil modulation (0-drift when reducedMotion freezes timeS = 0).
fn ihCirrusVeil(rd: vec3<f32>, timeS: f32) -> f32 {
  let drift = timeS * 0.018;
  let invZ = 1.0 / max(rd.z + 0.28, 0.28);
  let skyP = rd.xy * invZ;
  let w1 = sin(skyP.x * 2.1 + skyP.y * 1.3 + drift);
  let w2 = cos(skyP.x * 4.7 - skyP.y * 3.1 - drift * 0.65);
  return 0.80 + 0.13 * w1 + 0.07 * w2;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let tanHalf = ih.camForward.w;
  let aspect = ih.camRight.w;
  let rawDir = ih.camForward.xyz
    + ih.camRight.xyz * (in.ndc.x * aspect * tanHalf)
    + ih.camUp.xyz * (in.ndc.y * tanHalf);
  let len2 = dot(rawDir, rawDir);
  if (len2 <= 1e-8) {
    return vec4<f32>(0.0);
  }
  let rd = rawDir * inverseSqrt(len2);

  // Sky-above-horizon envelope: smoothly fades near horizon so halo never bleeds below ground plane.
  let horizonFade = smoothstep(-0.02, 0.06, rd.z);
  if (horizonFade <= 0.001) {
    return vec4<f32>(0.0);
  }

  let sunDir = ih.sunDirAndVis.xyz;
  let cosAngle = clamp(dot(rd, sunDir), -1.0, 1.0);

  // Broad early-out: entire 22-deg halo + sundogs + outer tail sit within cosAngle in [0.80, 0.945].
  if (cosAngle < 0.80 || cosAngle > 0.945) {
    return vec4<f32>(0.0);
  }

  // Authentic dark inner sky inside minimum deviation (~21.5 deg): smooth cutoff inside IH_INNER_CUTOFF_COS.
  let innerDarkMask = 1.0 - smoothstep(0.9308, IH_INNER_CUTOFF_COS, cosAngle);

  // 1. 22-degree circular ice-crystal halo with inner-red -> pearl -> outer-blue dispersion.
  let haloStrength = ih.params.x;
  let hR = ihBandProfile(cosAngle, IH_COS_R, 0.0036, 0.0110);
  let hG = ihBandProfile(cosAngle, IH_COS_G, 0.0038, 0.0118);
  let hB = ihBandProfile(cosAngle, IH_COS_B, 0.0040, 0.0128);
  let haloDispersion = vec3<f32>(hR * 1.12, hG * 0.96, hB * 0.88) * innerDarkMask;

  // Subtle upper/lower tangent-arc brightening at top & bottom of the 22-deg ring.
  let sunHorizLen2 = dot(sunDir.xy, sunDir.xy);
  let hasHoriz = sunHorizLen2 > 1e-4;
  let sunHoriz = select(
    vec2<f32>(1.0, 0.0),
    sunDir.xy * inverseSqrt(max(sunHorizLen2, 1e-8)),
    hasHoriz,
  );
  let parhelicRight = vec3<f32>(-sunHoriz.y, sunHoriz.x, 0.0);
  let sideDot = abs(dot(rd, parhelicRight));
  let dElev = rd.z - sunDir.z;
  let tangentBoost = 1.0 + 0.16 * (1.0 - smoothstep(0.08, 0.28, sideDot)) * smoothstep(0.18, 0.36, abs(dElev));
  let haloRgb = haloDispersion * (haloStrength * 0.19 * tangentBoost);

  // 2. Twin horizontal sundogs (parhelia) flanking the sun at the sun's altitude.
  let sundogStrength = ih.params.y;
  var sundogRgb = vec3<f32>(0.0);
  if (sundogStrength > 0.004 && hasHoriz) {
    let parCos = ih.params.z;
    // Narrow vertical band locked to solar elevation + horizontal wing flanking sun on both sides.
    let vBand = exp(-0.5 * (dElev / 0.036) * (dElev / 0.036));
    let flankMask = smoothstep(0.22, 0.34, sideDot);
    let parInnerCut = 1.0 - smoothstep(parCos + 0.0035, parCos + 0.0095, cosAngle);

    // Stronger prismatic inner-red -> bright white core -> cool outer parhelic tail.
    let sR = ihBandProfile(cosAngle, parCos + 0.0022, 0.0030, 0.0145);
    let sG = ihBandProfile(cosAngle, parCos, 0.0032, 0.0175);
    let sB = ihBandProfile(cosAngle, parCos - 0.0026, 0.0034, 0.0220);
    // Subtle outward-streaming parhelic tail (pure white-blue beyond 23..29 deg along horizon).
    let tailMask = (1.0 - smoothstep(parCos - 0.008, parCos + 0.001, cosAngle)) * smoothstep(0.84, 0.91, cosAngle);
    let tail = vec3<f32>(0.88, 0.94, 1.00) * (tailMask * 0.16);

    let dogDispersion = vec3<f32>(sR * 1.25, sG * 1.02, sB * 0.90) * parInnerCut + tail;
    sundogRgb = dogDispersion * (vBand * flankMask * sundogStrength * 0.24);
  }

  let cirrus = ihCirrusVeil(rd, ih.camUp.w);
  let rawRgb = (haloRgb + sundogRgb) * ih.sunTint.rgb * (cirrus * horizonFade);
  let capped = min(rawRgb, vec3<f32>(ih.sunTint.w));
  return vec4<f32>(capped, 0.0);
}
