// M3 High-Altitude Pilot's Glory & Anti-Solar Cloud-Top Fogbow shader
// (`?flags=cloud-glories`, order 314 = PASS_ORDER.clouds + 4).
// Prepended with f16/f32 aliases + FRAME_UNIFORMS_WGSL in pass.ts.
// - Fast downward-hemisphere, anti-solar cone (`cosAnti < 0.66`), and analytic O(1) O'Neill
//   Option B Land-Strip moisture early-outs strictly BEFORE `textureLoad(depthTex)`.
// - Reversed-Z scene depth gate (`sceneDepth <= 1e-6` skipped): appears over sunlit terrain
//   and cloud-top decks, NEVER over empty open sky!
// - Iridescent Mie-diffraction primary + secondary Pilot's Glory rings (`~4.4 deg` & `~8.4 deg`)
//   plus pale outer white cloud-top fogbow (`~38.5 deg`).
// - Dual `shader-f16` (`cgf16`/`cgvec3`) + `f32`, zero power calls, zero derivatives, strictly
//   ordered `smoothstep(lo < hi)`, hue-preserving `HDR_CAP <= 0.60`, exact 0-byte `reducedMotion`.

const CG_INV_TWO_PI: f32 = 0.15915494309189535;
const CG_TAU: f32 = 6.283185307179586;
override CG_EARLY_Z: bool = false;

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
  @location(0) rawRay: vec3<f32>,
  @location(1) @interpolate(flat, either) antiDir: vec3<f32>,
  @location(2) @interpolate(flat, either) tanU: vec3<f32>,
  @location(3) @interpolate(flat, either) tanV: vec3<f32>,
};

fn cgIncludeBoundPt(
  px: f32,
  py: f32,
  a1: f32,
  b1: f32,
  c1: f32,
  a2: f32,
  b2: f32,
  c2: f32,
  minX: ptr<function, f32>,
  maxX: ptr<function, f32>,
  minY: ptr<function, f32>,
  maxY: ptr<function, f32>,
) {
  if (
    px >= -1.0001 && px <= 1.0001 &&
    py >= -1.0001 && py <= 1.0001 &&
    a1 * px + b1 * py + c1 >= -1e-4 &&
    a2 * px + b2 * py + c2 >= -1e-4
  ) {
    let cx = clamp(px, -1.0, 1.0);
    let cy = clamp(py, -1.0, 1.0);
    *minX = min(*minX, cx);
    *maxX = max(*maxX, cx);
    *minY = min(*minY, cy);
    *maxY = max(*maxY, cy);
  }
}

@vertex
fn vsMain(@builtin(vertex_index) vid: u32) -> VsOut {
  var out: VsOut;
  let strength = cg.camUp.w;
  let antiRaw = cg.antiDir.xyz;
  let antiLen2 = dot(antiRaw, antiRaw);
  if (!(strength > 0.0 && strength < 1e6) || !(antiLen2 > 1e-10 && antiLen2 < 1e20)) {
    out.pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
    return out;
  }

  let rVec = cg.camRight.xyz * cg.camRight.w;
  let uVec = cg.camUp.xyz * cg.camFwd.w;
  let fVec = cg.camFwd.xyz;
  let anti = antiRaw * inverseSqrt(antiLen2);
  let tuRaw = cross(vec3<f32>(0.0, 0.0, 1.0), anti) + vec3<f32>(1e-4, 0.0, 0.0);
  let tuLen2 = dot(tuRaw, tuRaw);
  let tu = select(vec3<f32>(1.0, 0.0, 0.0), tuRaw * inverseSqrt(max(tuLen2, 1e-10)), tuLen2 > 1e-10 && tuLen2 < 1e20);
  let tv = cross(anti, tu);
  let lMax = sqrt(1.0 + cg.camRight.w * cg.camRight.w + cg.camFwd.w * cg.camFwd.w);

  // Conservative 2-halfplane NDC bounding quad for ray.z <= 0.04 and dot(ray, anti) >= 0.66.
  let a1 = -rVec.z;
  let b1 = -uVec.z;
  let c1 = 0.0405 * lMax - fVec.z;
  let a2 = dot(rVec, anti);
  let b2 = dot(uVec, anti);
  let c2 = dot(fVec, anti) - 0.659;

  var minX: f32 = 2.0;
  var maxX: f32 = -2.0;
  var minY: f32 = 2.0;
  var maxY: f32 = -2.0;
  cgIncludeBoundPt(-1.0, -1.0, a1, b1, c1, a2, b2, c2, &minX, &maxX, &minY, &maxY);
  cgIncludeBoundPt( 1.0, -1.0, a1, b1, c1, a2, b2, c2, &minX, &maxX, &minY, &maxY);
  cgIncludeBoundPt( 1.0,  1.0, a1, b1, c1, a2, b2, c2, &minX, &maxX, &minY, &maxY);
  cgIncludeBoundPt(-1.0,  1.0, a1, b1, c1, a2, b2, c2, &minX, &maxX, &minY, &maxY);
  if (abs(a1) > 1e-6) {
    cgIncludeBoundPt((b1 - c1) / a1, -1.0, a1, b1, c1, a2, b2, c2, &minX, &maxX, &minY, &maxY);
    cgIncludeBoundPt((-b1 - c1) / a1, 1.0, a1, b1, c1, a2, b2, c2, &minX, &maxX, &minY, &maxY);
  }
  if (abs(b1) > 1e-6) {
    cgIncludeBoundPt(-1.0, (a1 - c1) / b1, a1, b1, c1, a2, b2, c2, &minX, &maxX, &minY, &maxY);
    cgIncludeBoundPt( 1.0, (-a1 - c1) / b1, a1, b1, c1, a2, b2, c2, &minX, &maxX, &minY, &maxY);
  }
  if (abs(a2) > 1e-6) {
    cgIncludeBoundPt((b2 - c2) / a2, -1.0, a1, b1, c1, a2, b2, c2, &minX, &maxX, &minY, &maxY);
    cgIncludeBoundPt((-b2 - c2) / a2, 1.0, a1, b1, c1, a2, b2, c2, &minX, &maxX, &minY, &maxY);
  }
  if (abs(b2) > 1e-6) {
    cgIncludeBoundPt(-1.0, (a2 - c2) / b2, a1, b1, c1, a2, b2, c2, &minX, &maxX, &minY, &maxY);
    cgIncludeBoundPt( 1.0, (-a2 - c2) / b2, a1, b1, c1, a2, b2, c2, &minX, &maxX, &minY, &maxY);
  }
  let det = a1 * b2 - a2 * b1;
  if (abs(det) > 1e-6) {
    cgIncludeBoundPt((b1 * c2 - b2 * c1) / det, (c1 * a2 - c2 * a1) / det, a1, b1, c1, a2, b2, c2, &minX, &maxX, &minY, &maxY);
  }
  if (minX > maxX) {
    out.pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
    return out;
  }

  let x = select(minX, maxX, vid == 1u || vid == 4u || vid == 5u);
  let y = select(minY, maxY, vid == 2u || vid == 3u || vid == 5u);
  let z = select(0.0, 1e-6, CG_EARLY_Z);
  out.pos = vec4<f32>(x, y, z, 1.0);
  out.rawRay = fVec + rVec * x + uVec * y;
  out.antiDir = anti;
  out.tanU = tu;
  out.tanV = tv;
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

fn clampCloudGloriesHdr(rgb: vec3<f32>, maxHdr: f32) -> vec3<f32> {
  let safeCap = select(0.6, clamp(maxHdr, 0.1, 4.0), maxHdr > 0.0 && maxHdr < 1e6);
  let safe = vec3<f32>(
    select(0.0, rgb.x, rgb.x > 0.0 && rgb.x < 1e6),
    select(0.0, rgb.y, rgb.y > 0.0 && rgb.y < 1e6),
    select(0.0, rgb.z, rgb.z > 0.0 && rgb.z < 1e6),
  );
  let peak = max(safe.x, max(safe.y, safe.z));
  return select(safe, safe * (safeCap / max(peak, 1e-6)), peak > safeCap);
}

@fragment
fn fsMain(in: VsOut) -> @location(0) vec4<f32> {
  let strength = cg.camUp.w;
  if (!(strength > 0.0 && strength < 1e6)) {
    return vec4<f32>(0.0);
  }

  // Reconstruct unit view ray in Arcward local frame (x = +s, y = +u, z = +h).
  let rawLen2 = dot(in.rawRay, in.rawRay);
  if (!(rawLen2 > 1e-12 && rawLen2 < 1e20)) {
    return vec4<f32>(0.0);
  }
  let ray = in.rawRay * inverseSqrt(rawLen2);

  // Early-out 1: Pilot's Glory & Fogbow project downward onto sunlit clouds/haze, never above horizon.
  if (ray.z > 0.04) {
    return vec4<f32>(0.0);
  }

  // Early-out 2: Tight anti-solar cone (`acos(0.66) ~ 48.7 deg`) covering glory + outer 38.5 deg fogbow.
  let antiDir = in.antiDir;
  let cosAnti = dot(ray, antiDir);
  if (cosAnti < 0.66) {
    return vec4<f32>(0.0);
  }

  // Early-out 3: O'Neill Option B Land-Strip moisture mask before touching depth texture.
  var landMask: f32 = 1.0;
  if (cg.habitat.x > 0.5) {
    landMask = cgOneillLandMask(ray);
    if (landMask <= 0.005) {
      return vec4<f32>(0.0);
    }
  }

  // Reversed-Z scene depth gate: bypassed on CG_EARLY_Z via HW `depthCompare: 'less'` (`z = 1e-6`).
  if (!CG_EARLY_Z) {
    let depthDims = vec2<i32>(textureDimensions(depthTex, 0));
    let coord = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0), max(vec2<i32>(0), depthDims - vec2<i32>(1)));
    let sceneDepth = textureLoad(depthTex, coord, 0);
    if (sceneDepth <= 1e-6) {
      return vec4<f32>(0.0);
    }
  }

  let theta = acos(clamp(cosAnti, -1.0, 1.0));
  let t = cg.motion.x;
  let hdrCap = cg.antiDir.w;
  let starCol = clamp(vec3<f32>(cg.starEnv.x, cg.starEnv.y, cg.starEnv.z), vec3<f32>(0.0), vec3<f32>(4.0));
  let skyLight = clamp(cg.starEnv.w, 0.1, 1.5);

  // Subtle organic cloud-top vapor shimmer around the ring (strictly frozen when t == 0 for reducedMotion).
  let azim = atan2(dot(ray, in.tanV), dot(ray, in.tanU));
  let vaporWave = 0.90 + 0.10 * sin(azim * 3.0 + t * 0.45) * cos(theta * 24.0 - t * 0.35);

  // 4. Pale outer white cloud-top Fogbow (~34 -> 43 deg, centered at ~38.5 deg = 0.672 rad).
  let fogCore = cgBell(theta, 0.672, 0.052);
  let fogWarm = cgBell(theta, 0.695, 0.045) * 0.16;
  let fogCool = cgBell(theta, 0.648, 0.045) * 0.14;

  let starF = cgvec3(cgf16(starCol.r), cgf16(starCol.g), cgf16(starCol.b));
  var sumCol =
    starF *
    cgvec3(
      cgf16(fogCore * 0.36 + fogWarm),
      cgf16(fogCore * 0.37 + fogWarm * 0.5 + fogCool * 0.5),
      cgf16(fogCore * 0.39 + fogCool),
    );

  // 1-3. Central diffraction aureole + primary/secondary Pilot's Glory rings (`<= 0.00003` outside `cosAnti > 0.90`).
  if (cosAnti > 0.90) {
    let aureole = cgBell(theta, 0.0, 0.036) * 0.42;
    let r1 = cgBell(theta, 0.095, 0.014) * 0.62 + cgBell(theta, 0.082, 0.015) * 0.38;
    let g1 = cgBell(theta, 0.078, 0.014) * 0.68 + cgBell(theta, 0.068, 0.014) * 0.32;
    let b1 = cgBell(theta, 0.060, 0.013) * 0.72 + cgBell(theta, 0.072, 0.014) * 0.28;
    let r2 = cgBell(theta, 0.172, 0.018) * 0.26;
    let g2 = cgBell(theta, 0.152, 0.018) * 0.24;
    let b2 = cgBell(theta, 0.132, 0.018) * 0.26;
    let aureoleCol = starF * cgvec3(cgf16(1.00), cgf16(0.95), cgf16(0.86)) * cgf16(aureole);
    let gloryCol = cgvec3(cgf16(r1 + r2), cgf16(g1 + g2), cgf16(b1 + b2)) * starF * cgf16(0.68);
    sumCol += aureoleCol + gloryCol;
  }

  // Smooth horizon taper so rays right at the horizontal edge never pop.
  let horizonFade = 1.0 - smoothstep(-0.08, 0.04, ray.z);
  let scaleVal = clamp(strength * landMask * horizonFade * vaporWave * (0.55 + 0.45 * skyLight), 0.0, 64.0);
  let rgb = vec3<f32>(sumCol) * scaleVal;
  let peak = max(rgb.r, max(rgb.g, rgb.b));
  if (!(peak > 0.001)) {
    return vec4<f32>(0.0);
  }

  // Hue-preserving WCAG-calm HDR ceiling (<= 0.60).
  return vec4<f32>(clampCloudGloriesHdr(rgb, hdrCap), 0.0);
}
