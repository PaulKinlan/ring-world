// M3 High-Altitude Ice-Cloud Subsun & Plate-Crystal Mirror Pillar shader
// (`?flags=subsun-glitter`, order 315 = PASS_ORDER.clouds + 5).
// Prepended with f16/f32 aliases + FRAME_UNIFORMS_WGSL in pass.ts.
// - Fast downward-hemisphere, subsun cone (`cosSub < 0.84`), and analytic O(1) O'Neill
//   Option B Land-Strip moisture early-outs strictly BEFORE `textureLoad(depthTex)`.
// - Reversed-Z scene depth gate (`sceneDepth <= 1e-6` discarded): appears strictly over
//   sunlit ice-cloud decks and terrain, NEVER over empty open sky!
// - Stretched vertical subsun specular disc + vertical plate-crystal mirror pillar + subtle
//   glittering horizontal crystal facets (exact 0-byte reducedMotion freeze when animTimeS == 0).
// - Dual `shader-f16` (`sgf16`/`sgvec3`) + `f32`, zero power calls, zero derivatives, strictly
//   ordered `smoothstep(lo < hi)`, hue-preserving `HDR_CAP <= 0.65`.

const SG_INV_TWO_PI: f32 = 0.15915494309189535;
const SG_TAU: f32 = 6.283185307179586;

struct SubsunGlitterParams {
  camFwd: vec4<f32>,    // xyz, tanHalfY
  camRight: vec4<f32>,  // xyz, tanHalfX
  camUp: vec4<f32>,     // xyz, strength
  subsun: vec4<f32>,    // xyz, hdrCap
  starEnv: vec4<f32>,   // starR, starG, starB, skyLight
  motion: vec4<f32>,    // animTimeS, reducedMotion, altWeight, airDensity
  habitat: vec4<f32>,   // isOptionB, bandPairs, camSNorm, sunElev
  cyl: vec4<f32>,       // u0OverR, rc, halfWOverR, pad
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> sg: SubsunGlitterParams;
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

// Fast algebraic 2D hash for crisp micro-facet plate-crystal glitter.
fn sgCrystalHash(p: vec2<f32>) -> f32 {
  let q = fract(p * vec2<f32>(127.1, 311.7));
  let r = q + dot(q, q + vec2<f32>(34.23));
  return fract(r.x * r.y);
}

// Analytic O(1) O'Neill Option B Land-Strip moisture mask (`1` over humid Land Strips, `0` over dry glass bays).
fn sgOneillLandMask(ray: vec3<f32>) -> f32 {
  let u0OverR = sg.cyl.x;
  let rc = sg.cyl.y;
  let halfWOverR = sg.cyl.z;
  let bandPairs = sg.habitat.y;
  let camSNorm = sg.habitat.z;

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
  let sNorm = fract(camSNorm + dTheta * SG_INV_TWO_PI);
  let bandPhase = fract(sNorm * bandPairs);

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
    sg.camFwd.xyz +
    sg.camRight.xyz * (ndcX * sg.camRight.w) +
    sg.camUp.xyz * (ndcY * sg.camFwd.w);
  let ray = normalize(rawRay);

  // Early-out 1: Subsun & ice-crystal mirror pillar project strictly below the horizon.
  if (ray.z > 0.04) {
    discard;
  }

  // Early-out 2: Tight specular subsun/pillar cone (`acos(0.84) ~ 32.8 deg`) before depth load.
  let subDir = normalize(sg.subsun.xyz);
  let cosSub = dot(ray, subDir);
  if (cosSub < 0.84) {
    discard;
  }

  // Early-out 3: Analytic O'Neill Option B Land-Strip moisture check before depth load.
  var landMask: f32 = 1.0;
  if (sg.habitat.x > 0.5) {
    landMask = sgOneillLandMask(ray);
    if (landMask <= 0.005) {
      discard;
    }
  }

  // Reversed-Z scene depth gate: MUST hit sunlit ice-cloud deck or terrain (`sceneDepth > 1e-6`),
  // never empty open sky (`sceneDepth == 0.0`)!
  let depthDims = vec2<i32>(textureDimensions(depthTex, 0));
  let coord = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0), max(vec2<i32>(0), depthDims - vec2<i32>(1)));
  let sceneDepth = textureLoad(depthTex, coord, 0);
  if (sceneDepth <= 1e-6) {
    discard;
  }

  // Orthogonal subsun basis: `sideDir` horizontal azimuth, `vertDir` along the vertical mirror pillar.
  let horizLen = length(subDir.xy);
  let sideDir = select(
    vec3<f32>(0.0, 1.0, 0.0),
    vec3<f32>(-subDir.y / horizLen, subDir.x / horizLen, 0.0),
    horizLen > 1e-3,
  );
  let vertDir = normalize(cross(subDir, sideDir));

  let dAzim = dot(ray, sideDir);
  let dElev = dot(ray, vertDir);

  let t = sg.motion.x;
  let strength = sg.camUp.w;
  let hdrCap = sg.subsun.w;
  let starCol = vec3<f32>(sg.starEnv.x, sg.starEnv.y, sg.starEnv.z);
  let skyLight = clamp(sg.starEnv.w, 0.1, 1.5);
  let sunElev = clamp(sg.habitat.w, 0.0, 1.0);

  // 1. Stretched vertical elliptical Subsun specular disc (horizontal plate crystals tilting ~2-4 deg).
  let coreAz = dAzim / 0.038;
  let coreEl = dElev / 0.078;
  let coreR2 = coreAz * coreAz + coreEl * coreEl;
  let subsunCore = 1.0 / (1.0 + coreR2 * (1.0 + coreR2 * 0.85));

  // 2. Vertical plate-crystal Mirror Pillar extending above & below the subsun core.
  let pilAz = dAzim / 0.026;
  let pilAz2 = pilAz * pilAz;
  let pilHoriz = 1.0 / (1.0 + pilAz2 * (1.0 + pilAz2));
  let pilVert = (1.0 - smoothstep(0.04, 0.34, abs(dElev)));
  // Pillar stretches more prominently at lower solar elevations.
  let pillarBoost = 0.38 + 0.52 * (1.0 - smoothstep(0.12, 0.65, sunElev));
  let mirrorPillar = pilHoriz * pilVert * pilVert * pillarBoost;

  // 3. Subtle glittering horizontal plate-crystal diamond sparkle (frozen exact 0-byte when t == 0).
  let glitterEnv = (1.0 - smoothstep(0.02, 0.18, abs(dAzim))) * (1.0 - smoothstep(0.05, 0.32, abs(dElev)));
  var glitter: f32 = 0.0;
  if (glitterEnv > 0.01) {
    let gCoord = vec2<f32>(dAzim * 145.0, dElev * 110.0);
    let cell = floor(gCoord);
    let local = fract(gCoord) - vec2<f32>(0.5);
    let rnd = sgCrystalHash(cell);
    if (rnd > 0.72) {
      let d2 = dot(local, local);
      let dotMask = 1.0 - smoothstep(0.02, 0.18, d2);
      // Calm slow crystal wobble shimmer (strictly static when t == 0 under reducedMotion).
      let shimmer = 0.55 + 0.45 * sin(t * 1.1 + rnd * SG_TAU);
      glitter = dotMask * shimmer * glitterEnv * 0.48;
    }
  }

  // Warm solar-gold specular core fading to crisp icy diamond-white pillar & glitter.
  let starF = sgvec3(sgf16(starCol.r), sgf16(starCol.g), sgf16(starCol.b));
  let coreTint = sgvec3(sgf16(1.00), sgf16(0.95), sgf16(0.84));
  let pillarTint = sgvec3(sgf16(0.94), sgf16(0.96), sgf16(1.00));
  let glitterTint = sgvec3(sgf16(1.00), sgf16(0.98), sgf16(0.92));

  let horizonFade = 1.0 - smoothstep(-0.06, 0.04, ray.z);
  let scale = sgf16(strength * landMask * horizonFade * (0.58 + 0.42 * skyLight));
  var rgb =
    starF *
    (coreTint * sgf16(subsunCore * 0.62) +
      pillarTint * sgf16(mirrorPillar * 0.42) +
      glitterTint * sgf16(glitter)) *
    scale;

  let peak = f32(max(rgb.r, max(rgb.g, rgb.b)));
  if (peak <= 0.001) {
    discard;
  }

  // Hue-preserving WCAG-calm HDR ceiling (<= 0.65).
  let safeCap = max(0.1, hdrCap);
  if (peak > safeCap) {
    rgb = rgb * sgf16(safeCap / peak);
  }

  return vec4<f32>(f32(rgb.r), f32(rgb.g), f32(rgb.b), 0.0);
}
