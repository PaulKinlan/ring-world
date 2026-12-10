// M3 High-Altitude Pilot's Glory & Anti-Solar Cloud-Top Fogbow shader
// (`?flags=cloud-glories`, order 314 = PASS_ORDER.clouds + 4).
// Prepended with f16/f32 aliases + FRAME_UNIFORMS_WGSL in pass.ts.
// - Fast downward-hemisphere, anti-solar cone (`cosAnti < 0.66`), and analytic O(1) O'Neill
//   Option B Land-Strip moisture early-outs strictly BEFORE `textureLoad(depthTex)`.
// - Reversed-Z scene depth gate (`sceneDepth <= 1e-6` discarded): appears over sunlit terrain
//   and cloud-top decks, NEVER over empty open sky!
// - Iridescent Mie-diffraction primary + secondary Pilot's Glory rings (`~4.4 deg` & `~8.4 deg`)
//   plus pale outer white cloud-top fogbow (`~38.5 deg`).
// - Dual `shader-f16` (`cgf16`/`cgvec3`) + `f32`, zero power calls, zero derivatives, strictly
//   ordered `smoothstep(lo < hi)`, hue-preserving `HDR_CAP <= 0.60`, exact 0-byte `reducedMotion`.

const CG_INV_TWO_PI: f32 = 0.15915494309189535;
const CG_TAU: f32 = 6.283185307179586;

struct CloudGloriesParams {
  camFwd: vec4<f32>,    // xyz, tanHalfY
  camRight: vec4<f32>,  // xyz, tanHalfX
  camUp: vec4<f32>,     // xyz, strength
  antiDir: vec4<f32>,   // xyz, hdrCap
  starEnv: vec4<f32>,   // starR, starG, starB, skyLight
  motion: vec4<f32>,    // animTimeS, reducedMotion, altWeight, airDensity
  habitat: vec4<f32>,   // isOptionB, bandPairs, camSNorm, camHOverR
  cyl: vec4<f32>,       // u0OverR, rc, halfWOverR, pad
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> cg: CloudGloriesParams;
@group(0) @binding(2) var depthTex: texture_depth_2d;

struct VsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vsMain(@builtin(vertex_index) vid: u32) -> VsOut {
  let x = f32(i32(vid & 1u) * 4 - 1);
  let y = f32(i32((vid >> 1u) & 1u) * 4 - 1);
  var out: VsOut;
  out.pos = vec4<f32>(x, y, 0.0, 1.0);
  out.uv = vec2<f32>(x * 0.5 + 0.5, 0.5 - y * 0.5);
  return out;
}

// Power-free smooth Lorentzian-Gaussian spectral bell curve (0 at wings, 1 at center).
fn cgBell(x: f32, center: f32, halfWidth: f32) -> f32 {
  let d = (x - center) / max(0.002, halfWidth);
  let d2 = d * d;
  return 1.0 / (1.0 + d2 * (1.0 + d2 * 0.65));
}

// Analytic O(1) O'Neill Option B Land-Strip moisture mask (`1` over humid Land Strips, `0` over dry glass bays).
fn cgOneillLandMask(ray: vec3<f32>) -> f32 {
  let u0OverR = cg.cyl.x;
  let rc = cg.cyl.y;
  let halfWOverR = cg.cyl.z;
  let bandPairs = cg.habitat.y;
  let camSNorm = cg.habitat.z;

  let a = ray.x * ray.x + ray.z * ray.z;
  if (a <= 1e-8) {
    return 0.0;
  }
  let b = -rc * ray.z;
  let c = rc * rc - 1.0;
  let disc = b * b - a * c;
  if (disc <= 0.0) {
    return 0.0;
  }
  let tBarrel = (-b + sqrt(disc)) / a;
  if (tBarrel <= 0.0) {
    return 0.0;
  }

  let hitY = u0OverR + tBarrel * ray.y;
  if (abs(hitY) >= halfWOverR) {
    return 0.0;
  }

  let hitX = tBarrel * ray.x;
  let hitZ = -rc + tBarrel * ray.z;
  let dTheta = atan2(hitX, -hitZ);
  let sNorm = fract(camSNorm + dTheta * CG_INV_TWO_PI);
  let bandPhase = fract(sNorm * bandPairs);

  // Option B: [0.0, 0.5) = humid Land Strip (`1.0`), [0.5, 1.0) = dry Glass Window Strip (`0.0`).
  if (bandPhase >= 0.495) {
    return 0.0;
  }
  let landIn = smoothstep(0.008, 0.035, bandPhase);
  let landOut = 1.0 - smoothstep(0.465, 0.495, bandPhase);
  return clamp(landIn * landOut, 0.0, 1.0);
}

@fragment
fn fsMain(in: VsOut) -> @location(0) vec4<f32> {
  // Reconstruct unit view ray in Arcward local frame (x = +s, y = +u, z = +h).
  let ndcX = in.uv.x * 2.0 - 1.0;
  let ndcY = 1.0 - in.uv.y * 2.0;
  let rawRay =
    cg.camFwd.xyz +
    cg.camRight.xyz * (ndcX * cg.camRight.w) +
    cg.camUp.xyz * (ndcY * cg.camFwd.w);
  let ray = normalize(rawRay);

  // Early-out 1: Pilot's Glory & Fogbow project downward onto sunlit clouds/haze, never above horizon.
  if (ray.z > 0.04) {
    discard;
  }

  // Early-out 2: Tight anti-solar cone (`acos(0.66) ~ 48.7 deg`) covering glory + outer 38.5 deg fogbow.
  let antiDir = normalize(cg.antiDir.xyz);
  let cosAnti = dot(ray, antiDir);
  if (cosAnti < 0.66) {
    discard;
  }

  // Early-out 3: O'Neill Option B Land-Strip moisture mask before touching depth texture.
  var landMask: f32 = 1.0;
  if (cg.habitat.x > 0.5) {
    landMask = cgOneillLandMask(ray);
    if (landMask <= 0.005) {
      discard;
    }
  }

  // Reversed-Z scene depth gate: MUST hit sunlit terrain or cloud deck (`sceneDepth > 1e-6`),
  // never empty open sky (`sceneDepth == 0.0`)!
  let depthDims = vec2<i32>(textureDimensions(depthTex, 0));
  let coord = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0), max(vec2<i32>(0), depthDims - vec2<i32>(1)));
  let sceneDepth = textureLoad(depthTex, coord, 0);
  if (sceneDepth <= 1e-6) {
    discard;
  }

  let theta = acos(clamp(cosAnti, -1.0, 1.0));
  let t = cg.motion.x;
  let strength = cg.camUp.w;
  let hdrCap = cg.antiDir.w;
  let starCol = vec3<f32>(cg.starEnv.x, cg.starEnv.y, cg.starEnv.z);
  let skyLight = clamp(cg.starEnv.w, 0.1, 1.5);

  // Subtle organic cloud-top vapor shimmer around the ring (strictly frozen when t == 0 for reducedMotion).
  let tangentU = normalize(cross(vec3<f32>(0.0, 0.0, 1.0), antiDir) + vec3<f32>(1e-4, 0.0, 0.0));
  let tangentV = cross(antiDir, tangentU);
  let azim = atan2(dot(ray, tangentV), dot(ray, tangentU));
  let vaporWave = 0.90 + 0.10 * sin(azim * 3.0 + t * 0.45) * cos(theta * 24.0 - t * 0.35);

  // 1. Central warm diffraction aureole (0 -> 2.8 deg).
  let aureole = cgBell(theta, 0.0, 0.036) * 0.42;

  // 2. Primary iridescent Pilot's Glory spectral ring (~3.2 -> 6.0 deg: violet -> cyan -> gold -> rose).
  let r1 = cgBell(theta, 0.095, 0.014) * 0.62 + cgBell(theta, 0.082, 0.015) * 0.38;
  let g1 = cgBell(theta, 0.078, 0.014) * 0.68 + cgBell(theta, 0.068, 0.014) * 0.32;
  let b1 = cgBell(theta, 0.060, 0.013) * 0.72 + cgBell(theta, 0.072, 0.014) * 0.28;

  // 3. Secondary fainter Mie diffraction order (~7.0 -> 10.6 deg).
  let r2 = cgBell(theta, 0.172, 0.018) * 0.26;
  let g2 = cgBell(theta, 0.152, 0.018) * 0.24;
  let b2 = cgBell(theta, 0.132, 0.018) * 0.26;

  // 4. Pale outer white cloud-top Fogbow (~34 -> 43 deg, centered at ~38.5 deg = 0.672 rad).
  let fogCore = cgBell(theta, 0.672, 0.052);
  let fogWarm = cgBell(theta, 0.695, 0.045) * 0.16;
  let fogCool = cgBell(theta, 0.648, 0.045) * 0.14;

  let starF = cgvec3(cgf16(starCol.r), cgf16(starCol.g), cgf16(starCol.b));
  let aureoleCol = starF * cgvec3(cgf16(1.00), cgf16(0.95), cgf16(0.86)) * cgf16(aureole);
  let gloryCol = cgvec3(cgf16(r1 + r2), cgf16(g1 + g2), cgf16(b1 + b2)) * starF * cgf16(0.68);
  let fogbowCol =
    starF *
    cgvec3(
      cgf16(fogCore * 0.36 + fogWarm),
      cgf16(fogCore * 0.37 + fogWarm * 0.5 + fogCool * 0.5),
      cgf16(fogCore * 0.39 + fogCool),
    );

  // Smooth horizon taper so rays right at the horizontal edge never pop.
  let horizonFade = 1.0 - smoothstep(-0.08, 0.04, ray.z);
  let scale = cgf16(strength * landMask * horizonFade * vaporWave * (0.55 + 0.45 * skyLight));
  var rgb = (aureoleCol + gloryCol + fogbowCol) * scale;

  let peak = f32(max(rgb.r, max(rgb.g, rgb.b)));
  if (peak <= 0.001) {
    discard;
  }

  // Hue-preserving WCAG-calm HDR ceiling (<= 0.60).
  let safeCap = max(0.1, hdrCap);
  if (peak > safeCap) {
    rgb = rgb * cgf16(safeCap / peak);
  }

  return vec4<f32>(f32(rgb.r), f32(rgb.g), f32(rgb.b), 0.0);
}
