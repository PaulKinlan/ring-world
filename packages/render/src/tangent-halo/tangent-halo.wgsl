// Solar Upper Tangent Arc & Circumscribed Ice Halo
// (`?flags=tangent-halo`, unused order 394 = PASS_ORDER.clouds + 84).
// Dual habitat support: Open rings sky dome AND O'Neill Option B 60-deg glass window strips
// (analytic O(1) cylinder-barrel mask emitting exact 0 on end-caps & land strips BEFORE reading depthTex).
// Fast solar-cone (`cosTheta < 0.72 || cosTheta > 0.96`) & horizon early-outs BEFORE reading depthTex.
// Strictly open-sky reversed-Z depth gate (`sceneDepth > 1e-6 -> 0` zero foreground bleed).
// Zero `pow`, zero screen-space derivatives, strictly `lo < hi` in `smoothstep`, `shader-f16` + `f32`.

struct TangentHaloUniforms {
  camFwd:   vec4<f32>, // xyz = forward,  w = tanHalfY
  camRight: vec4<f32>, // xyz = right,    w = tanHalfX
  camUp:    vec4<f32>, // xyz = up,       w = isOptionB (1.0 or 0.0)
  sunDir:   vec4<f32>, // xyz = sunDir,   w = circumMorph (0..1)
  sunRight: vec4<f32>, // xyz = sunRight, w = strength
  sunUp:    vec4<f32>, // xyz = sunUp,    w = bandPairs
  cyl0:     vec4<f32>, // x = rc, y = cCyl, z = u0OverR, w = halfWOverR
  cyl1:     vec4<f32>, // x = camSNorm, y = animPhase, z = seedPhase, w = maxHdr
  extra:    vec4<f32>, // x = sunElevRad, y = invWidth, z = invHeight, w = reserved
  pad:      vec4<f32>, // reserved
}

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> th: TangentHaloUniforms;
@group(0) @binding(2) var depthTex: texture_depth_2d;

override TH_HW_DEPTH: bool = false;

const TH_INV_TWO_PI: f32 = 0.15915494309189535;
const TH_HALO_22_RAD: f32 = 0.3839724354387525; // 22.0 degrees

struct VsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) ndc: vec2<f32>,
}

// Metal-3 fast-math safe ordered-comparison f32 hue-preserving HDR clamp (zero self-equality).
fn clampTangentHaloHdr(rgb: vec3<f32>, maxHdr: f32) -> vec3<f32> {
  let safeCap = select(0.28, maxHdr, maxHdr > 0.0 && maxHdr <= 1e20);
  let ok = (rgb >= vec3<f32>(0.0)) & (rgb <= vec3<f32>(1e20));
  let nonNeg = select(vec3<f32>(0.0), rgb, rgb > vec3<f32>(0.0));
  let bounded = select(vec3<f32>(safeCap), nonNeg, nonNeg <= vec3<f32>(1e20));
  let clean = select(bounded, rgb, ok);
  let peak = max(clean.x, max(clean.y, clean.z));
  let scale = min(1.0, safeCap / max(peak, 1e-5));
  return clean * scale;
}

@vertex
fn vs_main(@builtin(vertex_index) vid: u32) -> VsOut {
  var p = vec2<f32>(-1.0, -1.0);
  if (vid == 1u) {
    p = vec2<f32>(3.0, -1.0);
  } else if (vid == 2u) {
    p = vec2<f32>(-1.0, 3.0);
  }
  let depthDims = textureDimensions(depthTex, 0);
  let depthTexMissing = (depthDims.x | depthDims.y) == 0u;
  var out: VsOut;
  out.pos = vec4<f32>(
    select(p.x, 2.0, depthTexMissing),
    select(p.y, 2.0, depthTexMissing),
    0.0,
    1.0,
  );
  out.ndc = p;
  return out;
}

fn thWindowMask(sNorm: f32, bandPairs: f32) -> f32 {
  let ph = fract(sNorm * bandPairs);
  return smoothstep(0.515, 0.565, ph) * (1.0 - smoothstep(0.935, 0.985, ph));
}

// Analytic O(1) Option B cylinder-barrel window mask: returns 0.0 on end-caps and land strips.
fn thOptionBWindowFactor(dir: vec3<f32>) -> f32 {
  let a = dir.x * dir.x + dir.z * dir.z;
  if (a <= 1e-10) {
    return 0.0;
  }
  let rc = th.cyl0.x;
  let cCyl = th.cyl0.y;
  let u0OverR = th.cyl0.z;
  let halfWOverR = th.cyl0.w;
  let b = rc * dir.z;
  let disc = b * b + a * cCyl;
  if (disc < 0.0) {
    return 0.0;
  }
  let t = (b + sqrt(disc)) / a;
  if (t <= 0.0) {
    return 0.0;
  }
  let uHitOverR = u0OverR + t * dir.y;
  if (abs(uHitOverR) > halfWOverR) {
    return 0.0;
  }
  let qx = t * dir.x;
  let qz = t * dir.z - rc;
  let phi = atan2(qx, -qz);
  let sNorm = fract(th.cyl1.x + phi * TH_INV_TWO_PI);
  return thWindowMask(sNorm, th.sunUp.w);
}

@fragment
fn fs_main(in: VsOut) -> @location(0) vec4<f32> {
  // Reconstruct unit view ray in Arcward left-handed camera-local frame.
  let rawRay =
    th.camFwd.xyz
      + th.camRight.xyz * (in.ndc.x * th.camRight.w)
      + th.camUp.xyz * (in.ndc.y * th.camFwd.w);
  let rayLenSq = dot(rawRay, rawRay);
  if (!(rayLenSq > 1e-10) || !(rayLenSq <= 1e20)) {
    return vec4<f32>(0.0);
  }
  let ray = rawRay * inverseSqrt(rayLenSq);

  // 1. Fast solar-cone early-out BEFORE reading `depthTex` (`16.3 deg .. 43.9 deg`).
  let cosTheta = dot(ray, th.sunDir.xyz);
  if (cosTheta < 0.72 || cosTheta > 0.96) {
    return vec4<f32>(0.0);
  }

  // 2. Fast horizon & habitat early-out BEFORE reading `depthTex`.
  let isOptionB = th.camUp.w > 0.5;
  var skyMask = 1.0;
  if (isOptionB) {
    skyMask = thOptionBWindowFactor(ray);
    if (skyMask <= 1e-4) {
      return vec4<f32>(0.0);
    }
  } else {
    if (ray.z <= 0.0) {
      return vec4<f32>(0.0);
    }
    skyMask = smoothstep(0.0, 0.08, ray.z);
  }

  // 3. Strictly open-sky reversed-Z depth gate: hardware Early-Z handles ro-depth when TH_HW_DEPTH is true.
  if (!TH_HW_DEPTH) {
    let dims = vec2<i32>(textureDimensions(depthTex));
    let coord = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0, 0), max(dims - vec2<i32>(1, 1), vec2<i32>(0, 0)));
    let sceneDepth = textureLoad(depthTex, coord, 0);
    if (sceneDepth > 1e-6) {
      return vec4<f32>(0.0);
    }
  }

  let circumMorph = th.sunDir.w;
  let strength = th.sunRight.w;
  let animPhase = th.cyl1.y;
  let seedPhase = th.cyl1.z;
  let maxHdr = th.cyl1.w;

  // Angular coordinates around the sun: `theta` = radial angle from sun; `psi` = 0 directly above sun.
  let px = dot(ray, th.sunRight.xyz);
  let py = dot(ray, th.sunUp.xyz);
  let sinTheta = length(vec2<f32>(px, py));
  let theta = atan2(sinTheta, cosTheta);
  let psi = atan2(px, py);
  let absPsi = abs(psi);
  let sinPsi = sin(psi);
  let sinPsi2 = sinPsi * sinPsi;

  // Low-sun gull-wing V-cusp curve tangent at `psi = 0, theta = 22°` vs high-sun circumscribed oval.
  let thetaTangent = TH_HALO_22_RAD + 0.14 * (1.0 - cos(psi)) + 0.065 * sinPsi2;
  let thetaCircum = TH_HALO_22_RAD + 0.062 * sinPsi2;
  let targetTheta = mix(thetaTangent, thetaCircum, circumMorph);

  // Azimuthal intensity envelope:
  // - Low sun (`circumMorph = 0`): bright cusp at `psi = 0` flaring into sweeping gull wings (`|psi| <= 1.35`).
  // - High sun (`circumMorph = 1`): closed circumscribed oval around all `360°`, brightest at top & bottom cusps.
  let tangentAz =
    (0.42 + 0.58 * exp(-(psi * psi) * 2.4)) *
    (1.0 - smoothstep(0.45, 1.38, absPsi));
  let circumAz = 0.55 + 0.45 * (cos(psi) * cos(psi));
  let azEnv = mix(tangentAz, circumAz, circumMorph);

  if (azEnv <= 1e-4) {
    return vec4<f32>(0.0);
  }

  // Smooth radial cone edge fade so the `0.72..0.96` early-out never clips visibly.
  let coneFade = smoothstep(0.72, 0.77, cosTheta) * (1.0 - smoothstep(0.94, 0.96, cosTheta));

  // Subtle ice-crystal scintillation shimmer (strictly static when `animPhase == 0` under reducedMotion).
  let shimmer =
    0.92 +
    0.08 * sin(psi * 14.0 + animPhase * 1.6 + seedPhase) * cos(theta * 40.0 - animPhase);

  // Prismatic hexagonal-column dispersion bands relative to `targetTheta`:
  // Red refracts least (inner rim `dTheta ~ -0.011 rad`), gold-ivory at core (`0`), pale cyan outer veil (`+0.016 rad`).
  let dTheta = theta - targetTheta;
  let dRed = dTheta + 0.011;
  let dCore = dTheta;
  let dCyan = dTheta - 0.015;

  let redBand = exp(-(dRed * dRed) * 8500.0);
  let coreBand = exp(-(dCore * dCore) * 6200.0);
  // Broad soft icy-cyan outer skirt fading outward (`dTheta > 0`, sharper inner cutoff matching real ice halos!).
  let outerVeil =
    smoothstep(-0.008, 0.008, dTheta) *
    exp(-(max(dTheta, 0.0) * max(dTheta, 0.0)) * 420.0);
  let cyanBand = exp(-(dCyan * dCyan) * 4800.0) + 0.42 * outerVeil;

  let redGoldCol = th_vec3(th_f(1.00), th_f(0.44), th_f(0.22));
  let ivoryGoldCol = th_vec3(th_f(1.00), th_f(0.92), th_f(0.72));
  let iceCyanCol = th_vec3(th_f(0.62), th_f(0.88), th_f(1.00));

  let combined16 =
    redGoldCol * th_f(0.115 * redBand) +
    ivoryGoldCol * th_f(0.135 * coreBand) +
    iceCyanCol * th_f(0.095 * cyanBand);

  let combined = vec3<f32>(combined16) * (strength * azEnv * coneFade * skyMask * shimmer);
  let capped = clampTangentHaloHdr(combined, maxHdr);
  return vec4<f32>(capped, 0.0);
}
