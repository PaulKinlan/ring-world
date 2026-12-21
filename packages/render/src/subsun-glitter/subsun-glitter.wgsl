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
  @location(0) @interpolate(flat, either) subDir: vec3<f32>,
  @location(1) @interpolate(flat, either) sideDir: vec3<f32>,
  @location(2) @interpolate(flat, either) vertDir: vec3<f32>,
};

// Metal-3-fast-math-safe ordered-comparison HDR cap preserving golden core & icy pillar hue.
fn clampSubsunGlitterHdr(rgb: vec3<f32>, maxHdr: f32) -> vec3<f32> {
  let cap = select(0.65, maxHdr, maxHdr >= 0.1 && maxHdr <= 2.0);
  let r = select(0.0, select(cap, rgb.r, rgb.r <= 1e20), rgb.r > 0.0);
  let g = select(0.0, select(cap, rgb.g, rgb.g <= 1e20), rgb.g > 0.0);
  let b = select(0.0, select(cap, rgb.b, rgb.b <= 1e20), rgb.b > 0.0);
  let clean = vec3<f32>(r, g, b);
  let peak = max(clean.r, max(clean.g, clean.b));
  if (peak > cap) {
    return clean * (cap / max(peak, 1e-6));
  }
  return clean;
}

@vertex
fn vsMain(@builtin(vertex_index) vid: u32) -> VsOut {
  var out: VsOut;
  out.pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
  out.subDir = vec3<f32>(0.0, 0.0, -1.0);
  out.sideDir = vec3<f32>(0.0, 1.0, 0.0);
  out.vertDir = vec3<f32>(1.0, 0.0, 0.0);

  let strength = sg.camUp.w;
  let subLen2 = dot(sg.subsun.xyz, sg.subsun.xyz);
  if (
    !(strength > 0.0005) ||
    !(strength <= 4.0) ||
    !(subLen2 > 1e-8) ||
    !(subLen2 <= 1e20)
  ) {
    return out;
  }
  let subDir = sg.subsun.xyz * inverseSqrt(subLen2);
  let horizLen2 = dot(subDir.xy, subDir.xy);
  let hasHoriz = horizLen2 > 1e-6 && horizLen2 <= 1e20;
  let invHoriz = select(1.0, inverseSqrt(max(horizLen2, 1e-8)), hasHoriz);
  let sideDir = select(
    vec3<f32>(0.0, 1.0, 0.0),
    vec3<f32>(-subDir.y * invHoriz, subDir.x * invHoriz, 0.0),
    hasHoriz,
  );
  let rawVert = cross(subDir, sideDir);
  let vertLen2 = dot(rawVert, rawVert);
  let vertDir = select(
    vec3<f32>(1.0, 0.0, 0.0),
    rawVert * inverseSqrt(max(vertLen2, 1e-8)),
    vertLen2 > 1e-8 && vertLen2 <= 1e20,
  );

  // Conservative 16-gon screen-space bounding triangle enclosing the cosSub >= 0.84 cone.
  var minX: f32 = -1.0;
  var maxX: f32 = 1.0;
  var minY: f32 = -1.0;
  var maxY: f32 = 1.0;
  let tanX = max(1e-4, sg.camRight.w);
  let tanY = max(1e-4, sg.camFwd.w);
  let zCenter = dot(subDir, sg.camFwd.xyz);
  if (zCenter > 0.08) {
    var bMinX: f32 = dot(subDir, sg.camRight.xyz) / (zCenter * tanX);
    var bMaxX: f32 = bMinX;
    var bMinY: f32 = dot(subDir, sg.camUp.xyz) / (zCenter * tanY);
    var bMaxY: f32 = bMinY;
    var allFront = true;
    let cosOuter: f32 = 0.830;
    let sinOuter: f32 = 0.558;
    for (var i: u32 = 0u; i < 16u; i++) {
      let ang = f32(i) * 0.39269908; // 2pi / 16
      let rim = subDir * cosOuter + (sideDir * cos(ang) + vertDir * sin(ang)) * sinOuter;
      let zf = dot(rim, sg.camFwd.xyz);
      if (zf <= 0.05) {
        allFront = false;
        break;
      }
      let nx = dot(rim, sg.camRight.xyz) / (zf * tanX);
      let ny = dot(rim, sg.camUp.xyz) / (zf * tanY);
      bMinX = min(bMinX, nx);
      bMaxX = max(bMaxX, nx);
      bMinY = min(bMinY, ny);
      bMaxY = max(bMaxY, ny);
    }
    if (allFront) {
      minX = clamp(bMinX, -1.0, 1.0);
      maxX = clamp(bMaxX, -1.0, 1.0);
      minY = clamp(bMinY, -1.0, 1.0);
      maxY = clamp(bMaxY, -1.0, 1.0);
    }
  }

  if (minX >= maxX || minY >= maxY) {
    out.pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
  } else {
    let x = select(minX, minX + (maxX - minX) * 2.0, (vid & 1u) != 0u);
    let y = select(minY, minY + (maxY - minY) * 2.0, ((vid >> 1u) & 1u) != 0u);
    out.pos = vec4<f32>(x, y, 0.0, 1.0);
  }
  out.subDir = subDir;
  out.sideDir = sideDir;
  out.vertDir = vertDir;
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
  // Reconstruct unit view ray in Arcward local frame (x = +s, y = +u, z = +h) from viewport NDC.
  let ndcX = in.pos.x * (frame.viewport.z * 2.0) - 1.0;
  let ndcY = 1.0 - in.pos.y * (frame.viewport.w * 2.0);
  let rawRay =
    sg.camFwd.xyz +
    sg.camRight.xyz * (ndcX * sg.camRight.w) +
    sg.camUp.xyz * (ndcY * sg.camFwd.w);
  let d2 = dot(rawRay, rawRay);
  if (!(d2 > 1e-8) || !(d2 <= 1e20)) {
    return vec4<f32>(0.0);
  }

  // Early-out 1: Subsun & ice-crystal mirror pillar project strictly below the horizon (ray.z <= 0.04).
  if (rawRay.z > 0.0 && rawRay.z * rawRay.z > 0.0016 * d2) {
    return vec4<f32>(0.0);
  }

  // Early-out 2: Tight specular subsun/pillar cone (`acos(0.84) ~ 32.8 deg`) before normalize/depth load.
  let subDir = in.subDir;
  let dotSub = dot(rawRay, subDir);
  if (dotSub <= 0.0 || dotSub * dotSub < 0.7056 * d2) {
    return vec4<f32>(0.0);
  }
  let ray = rawRay * inverseSqrt(d2);

  // Early-out 3: Analytic O'Neill Option B Land-Strip moisture check before depth load.
  var landMask: f32 = 1.0;
  if (sg.habitat.x > 0.5) {
    landMask = sgOneillLandMask(ray);
    if (landMask <= 0.005) {
      return vec4<f32>(0.0);
    }
  }

  // Reversed-Z scene depth gate: MUST hit sunlit ice-cloud deck or terrain (`sceneDepth > 1e-6`),
  // never empty open sky (`sceneDepth == 0.0`)!
  let depthDims = vec2<i32>(textureDimensions(depthTex, 0));
  let coord = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0), max(vec2<i32>(0), depthDims - vec2<i32>(1)));
  let sceneDepth = textureLoad(depthTex, coord, 0);
  if (sceneDepth <= 1e-6) {
    return vec4<f32>(0.0);
  }

  // Orthogonal subsun basis hoisted into vertex outputs.
  let sideDir = in.sideDir;
  let vertDir = in.vertDir;

  let dAzim = dot(ray, sideDir);
  let dElev = dot(ray, vertDir);

  let t = sg.motion.x;
  let strength = sg.camUp.w;
  let hdrCap = sg.subsun.w;
  let starCol = vec3<f32>(sg.starEnv.x, sg.starEnv.y, sg.starEnv.z);
  let skyLight = clamp(sg.starEnv.w, 0.1, 1.5);
  let sunElev = clamp(sg.habitat.w, 0.0, 1.0);

  // 1. Stretched vertical elliptical Subsun specular disc (horizontal plate crystals tilting ~2-4 deg).
  let hdAz = sgf16(dAzim);
  let hdEl = sgf16(dElev);
  let coreAz = hdAz * sgf16(26.315789);
  let coreEl = hdEl * sgf16(12.820513);
  let coreR2 = min(sgf16(200.0), coreAz * coreAz + coreEl * coreEl);
  let subsunCore = f32(sgf16(1.0) / (sgf16(1.0) + coreR2 * (sgf16(1.0) + coreR2 * sgf16(0.85))));

  // 2. Vertical plate-crystal Mirror Pillar extending above & below the subsun core.
  let pilAz = hdAz * sgf16(38.461538);
  let pilAz2 = min(sgf16(200.0), pilAz * pilAz);
  let pilHoriz = sgf16(1.0) / (sgf16(1.0) + pilAz2 * (sgf16(1.0) + pilAz2));
  let pilVert = sgf16(1.0 - smoothstep(0.04, 0.34, abs(dElev)));
  // Pillar stretches more prominently at lower solar elevations.
  let pillarBoost = sgf16(0.38 + 0.52 * (1.0 - smoothstep(0.12, 0.65, sunElev)));
  let mirrorPillar = f32(pilHoriz * pilVert * pilVert * pillarBoost);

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
  let starF = sgvec3(
    sgf16(clamp(starCol.r, 0.0, 4.0)),
    sgf16(clamp(starCol.g, 0.0, 4.0)),
    sgf16(clamp(starCol.b, 0.0, 4.0)),
  );
  let coreTint = sgvec3(sgf16(1.00), sgf16(0.95), sgf16(0.84));
  let pillarTint = sgvec3(sgf16(0.94), sgf16(0.96), sgf16(1.00));
  let glitterTint = sgvec3(sgf16(1.00), sgf16(0.98), sgf16(0.92));

  let horizonFade = 1.0 - smoothstep(-0.06, 0.04, ray.z);
  let scale = sgf16(clamp(strength, 0.0, 2.0) * landMask * horizonFade * (0.58 + 0.42 * skyLight));
  let rgb =
    starF *
    (coreTint * sgf16(subsunCore * 0.62) +
      pillarTint * sgf16(mirrorPillar * 0.42) +
      glitterTint * sgf16(glitter)) *
    scale;

  let clean = clampSubsunGlitterHdr(vec3<f32>(rgb), hdrCap);
  if (max(clean.r, max(clean.g, clean.b)) <= 0.001) {
    return vec4<f32>(0.0);
  }

  return vec4<f32>(clean, 0.0);
}
