// High-Altitude Cirrus Mare's-Tail Ice-Crystal Wisps
// (`?flags=cirrus-wisps`, unused order 390 = PASS_ORDER.clouds + 80).
// Dual habitat support: Open rings upper sky dome AND O'Neill Option B 60-deg glass window strips
// (analytic O(1) cylinder-barrel mask emitting exact 0 on end-caps & land strips BEFORE reading depthTex).
// Fast elevation early-out (`ray.z <= 0.02` on open rings) BEFORE reading depthTex.
// Strictly open-sky reversed-Z depth gate (`sceneDepth > 1e-6 -> 0` zero foreground terrain bleed).
// Zero `pow`, zero screen-space derivatives, strictly `lo < hi` in `smoothstep`, `shader-f16` + `f32`.

struct CirrusWispsUniforms {
  camFwd:   vec4<f32>, // xyz = forward, w = tanHalfY
  camRight: vec4<f32>, // xyz = right,   w = tanHalfX
  camUp:    vec4<f32>, // xyz = up,      w = isOptionB (1.0 or 0.0)
  sunDir:   vec4<f32>, // xyz = sunDir,  w = twilightFactor (0..1)
  jet:      vec4<f32>, // x = jetCos, y = jetSin, z = animPhase, w = seedPhase
  params:   vec4<f32>, // x = strength, y = maxHdr, z = bandPairs, w = density
  cyl0:     vec4<f32>, // x = rc, y = cCyl, z = u0OverR, w = halfWOverR
  cyl1:     vec4<f32>, // x = camSNorm, y = invWidth, z = invHeight, w = reserved
  pad:      vec4<f32>, // reserved
}

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> cw: CirrusWispsUniforms;
@group(0) @binding(2) var depthTex: texture_depth_2d;

override CW_HW_DEPTH: bool = false;

const CW_INV_TWO_PI: f32 = 0.15915494309189535;

struct VsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) ndc: vec2<f32>,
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
  let strengthValid = cw.params.x > 0.0 && cw.params.x < 1e6;
  let inactive = depthTexMissing || !strengthValid;
  var out: VsOut;
  out.pos = vec4<f32>(select(p.x, 2.0, inactive), select(p.y, 2.0, inactive), 0.0, 1.0);
  out.ndc = p;
  return out;
}

fn cwHash2(p: vec2<f32>) -> f32 {
  let h = dot(p, vec2<f32>(127.1, 311.7));
  return fract(sin(h) * 43758.5453123);
}

fn cwNoise(p: vec2<f32>) -> f32 {
  let i = floor(p);
  let f = p - i;
  let u = f * f * (3.0 - 2.0 * f);
  let a = cwHash2(i);
  let b = cwHash2(i + vec2<f32>(1.0, 0.0));
  let c = cwHash2(i + vec2<f32>(0.0, 1.0));
  let d = cwHash2(i + vec2<f32>(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

fn cwWindowMask(sNorm: f32, bandPairs: f32) -> f32 {
  let ph = fract(sNorm * bandPairs);
  return smoothstep(0.515, 0.565, ph) * (1.0 - smoothstep(0.935, 0.985, ph));
}

// Analytic O(1) Option B cylinder-barrel window mask: returns 0.0 on end-caps and land strips.
fn cwOptionBWindowFactor(dir: vec3<f32>) -> f32 {
  let a = dir.x * dir.x + dir.z * dir.z;
  if (a <= 1e-10) {
    return 0.0;
  }
  let rc = cw.cyl0.x;
  let cCyl = cw.cyl0.y;
  let u0OverR = cw.cyl0.z;
  let halfWOverR = cw.cyl0.w;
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
  let sNorm = fract(cw.cyl1.x + phi * CW_INV_TWO_PI);
  return cwWindowMask(sNorm, cw.params.z);
}

fn clampCirrusWispsHdr(rgb: vec3<f32>, maxHdr: f32) -> vec3<f32> {
  let safeCap = select(0.42, clamp(maxHdr, 0.05, 4.0), maxHdr > 0.0 && maxHdr < 1e6);
  let safe = vec3<f32>(
    select(0.0, rgb.x, rgb.x > 0.0 && rgb.x < 1e6),
    select(0.0, rgb.y, rgb.y > 0.0 && rgb.y < 1e6),
    select(0.0, rgb.z, rgb.z > 0.0 && rgb.z < 1e6),
  );
  let peak = max(safe.x, max(safe.y, safe.z));
  return select(safe, safe * (safeCap / max(peak, 1e-6)), peak > safeCap);
}

@fragment
fn fs_main(in: VsOut) -> @location(0) vec4<f32> {
  let strength = cw.params.x;
  if (!(strength > 0.0 && strength < 1e6)) {
    return vec4<f32>(0.0);
  }

  // Reconstruct unit view ray in Arcward left-handed camera-local frame.
  let rawRay =
    cw.camFwd.xyz
      + cw.camRight.xyz * (in.ndc.x * cw.camRight.w)
      + cw.camUp.xyz * (in.ndc.y * cw.camFwd.w);
  let rawLen2 = dot(rawRay, rawRay);
  if (!(rawLen2 > 1e-12 && rawLen2 < 1e20)) {
    return vec4<f32>(0.0);
  }
  let ray = rawRay * inverseSqrt(rawLen2);

  // 1. Fast elevation & habitat early-out BEFORE reading `depthTex`.
  let isOptionB = cw.camUp.w > 0.5;
  var skyMask = 1.0;
  if (isOptionB) {
    skyMask = cwOptionBWindowFactor(ray);
    if (skyMask <= 1e-4) {
      return vec4<f32>(0.0);
    }
  } else {
    if (ray.z <= 0.02) {
      return vec4<f32>(0.0);
    }
    // Smooth atmospheric perspective horizon fadeout (`0.02..0.16`).
    skyMask = smoothstep(0.02, 0.16, ray.z);
  }

  // 2. Strictly open-sky reversed-Z depth gate: hardware Early-Z handles ro-depth when CW_HW_DEPTH is true.
  if (!CW_HW_DEPTH) {
    let dims = vec2<i32>(textureDimensions(depthTex));
    let coord = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0, 0), max(dims - vec2<i32>(1, 1), vec2<i32>(0, 0)));
    let sceneDepth = textureLoad(depthTex, coord, 0);
    if (sceneDepth > 1e-6) {
      return vec4<f32>(0.0);
    }
  }

  let twilight = clamp(cw.sunDir.w, 0.0, 1.0);
  let jetCos = cw.jet.x;
  let jetSin = cw.jet.y;
  let animPhase = cw.jet.z;
  let seedPhase = cw.jet.w;
  let maxHdr = cw.params.y;

  // Project onto high-altitude 10 km cirrus dome (`ray.xy / (max(ray.z, 0.05) + 0.16)`).
  let projDen = max(abs(ray.z), 0.05) + 0.16;
  let dome = ray.xy / projDen;

  // Rotate into upper-troposphere jet-stream frame `(alongJet, crossJet)`.
  let alongJet = dome.x * jetCos + dome.y * jetSin;
  let crossJet = -dome.x * jetSin + dome.y * jetCos;

  // Mare's-tail (cirrus uncinus) curved fallstreak hook warp + jet advection (exact 0 drift under reducedMotion).
  let drift = animPhase;
  let hookWarp =
    0.34 * sin(alongJet * 1.15 - drift + seedPhase) +
    0.18 * cos(crossJet * 1.85 + alongJet * 0.65 - drift * 0.6);
  let hookedCross = crossJet + hookWarp;

  // Anisotropic 5.5:1 combed cirrus ice-crystal streak coordinates.
  let macroUV = vec2<f32>(alongJet * 0.65 - drift * 0.8 + seedPhase * 0.5, hookedCross * 3.2);
  let fineUV = vec2<f32>(alongJet * 1.45 - drift * 1.35 + 4.1, hookedCross * 7.8 + 0.35 * sin(alongJet * 2.4));

  let macroSheet = cwNoise(macroUV) * 0.62 + cwNoise(macroUV * 2.1 + vec2<f32>(7.3, -5.1)) * 0.38;
  let fineFibers = cwNoise(fineUV) * 0.58 + cwNoise(fineUV * 2.25 + vec2<f32>(-9.4, 11.2)) * 0.42;

  // Crisp silky mare's-tail filaments separated by clean deep-sky gaps.
  let sheetMask = smoothstep(0.42, 0.78, macroSheet);
  let fiberMask = smoothstep(0.38, 0.82, fineFibers);
  let hookComb = 0.72 + 0.28 * sin(hookedCross * 14.0 + alongJet * 2.2 - drift * 1.5);
  let wispDensity = sheetMask * (0.38 + 0.62 * fiberMask) * hookComb;

  if (wispDensity <= 1e-4) {
    return vec4<f32>(0.0);
  }

  // Forward-sun ice-crystal silver-lining halo sheen (`sunDot^2`, zero pow).
  let sunDot = max(0.0, dot(ray, cw.sunDir.xyz));
  let forwardSheen = 0.24 * sunDot * sunDot;

  // Color transition: silver-white midday sun -> luminous gold-apricot-rose twilight afterglow.
  let middayCol = cw_vec3(cw_f(0.92), cw_f(0.96), cw_f(1.00));
  let goldApricot = cw_vec3(cw_f(1.00), cw_f(0.68), cw_f(0.44));
  let roseGlow = cw_vec3(cw_f(0.96), cw_f(0.46), cw_f(0.56));
  let twilightTint = mix(goldApricot, roseGlow, cw_f(clamp(0.5 - 0.5 * sunDot, 0.0, 1.0)));
  let wispTint = mix(middayCol, twilightTint, cw_f(twilight));

  let lum = clamp(wispDensity * (0.165 + forwardSheen) * (1.0 - 0.18 * twilight), 0.0, 16.0);
  let combined = vec3<f32>(wispTint * cw_f(lum)) * (strength * skyMask);
  return vec4<f32>(clampCirrusWispsHdr(combined, maxHdr), 0.0);
}
