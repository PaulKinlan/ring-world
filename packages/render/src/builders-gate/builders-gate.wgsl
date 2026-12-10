// M6 Builders' Inter-Ring Jump Gate & Wormhole Portal fragment pass (?flags=builders-gate).
// - Fast angular-cone early-out (`cosAngle < cosOuterCutoff`) & analytic O(1) O'Neill Option B
//   barrel Window Strip aperture early-out strictly BEFORE `textureLoad(depthTex)`.
// - Reversed-Z open-sky depth occlusion (`sceneDepth > 1e-6` occluded unless mid-jump dilation).
// - Megalithic Builders' torus ring (12 node chevrons, alloy specular rim), counter-rotating
//   relativistic containment ribbons (<= 0.20 Hz WCAG-calm, zero strobing), Einstein-ring
//   photon sphere, and destination-system wormhole horizon mirage tinted by `targetStarRgb`.
// - Dual `shader-f16` (`bg_f`/`bg_vec3`) + `f32`, power-free math, zero derivatives, all `smoothstep(lo < hi)`.

override BG_HW_DEPTH: bool = false;

struct BuildersGateParams {
  camFwd: vec4<f32>,       // xyz, tanHalfY
  camRight: vec4<f32>,     // xyz, tanHalfX
  camUp: vec4<f32>,        // xyz, cosOuterCutoff
  gateDir: vec4<f32>,      // xyz, angularRadiusRad
  gateTangent: vec4<f32>,  // xyz, charge
  gateBitangent: vec4<f32>,// xyz, jumpSmooth
  params: vec4<f32>,       // animTimeS, seedPhase, maxHdr, reducedFlag
  targetStar: vec4<f32>,   // dstR, dstG, dstB, optionBBandPairs (0 = unmasked, >=1 = Option B interior)
  cyl: vec4<f32>,          // u0OverR, rc, halfWOverR, camSNorm
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> bg: BuildersGateParams;
@group(0) @binding(2) var depthTex: texture_depth_2d;

struct VsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vs_main(@builtin(vertex_index) vid: u32) -> VsOut {
  var out: VsOut;
  let cosCut = clamp(bg.camUp.w - 0.015, 1e-4, 0.9999);
  let cos2 = cosCut * cosCut;
  let s2 = max(1.0 - cos2, 0.0);
  let sinCut = sqrt(s2);
  let d = bg.gateDir.xyz;
  let dx = dot(d, bg.camRight.xyz);
  let dy = dot(d, bg.camUp.xyz);
  let dz = dot(d, bg.camFwd.xyz);

  // Conservative back-cone screen cull (|ray| >= 1, so dot <= |dx|*tanX + |dy|*tanY + dz).
  if (abs(dx) * bg.camRight.w + abs(dy) * bg.camFwd.w + dz < cosCut - 0.02) {
    out.pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
    out.uv = vec2<f32>(0.0, 0.0);
    return out;
  }

  var qMin = vec2<f32>(-1.0, -1.0);
  var qMax = vec2<f32>(1.0, 1.0);
  let denom = dz * dz - s2;
  if (dz > sinCut + 0.02 && denom > 1e-4 && cos2 > dx * dx && cos2 > dy * dy) {
    let invDenom = 1.0 / denom;
    let rx = sinCut * sqrt(max(cos2 - dy * dy, 0.0));
    let ry = sinCut * sqrt(max(cos2 - dx * dx, 0.0));
    let invTanX = 1.0 / max(bg.camRight.w, 1e-4);
    let invTanY = 1.0 / max(bg.camFwd.w, 1e-4);
    let minX = (dx * dz - rx) * invDenom * invTanX;
    let maxX = (dx * dz + rx) * invDenom * invTanX;
    let minY = (dy * dz - ry) * invDenom * invTanY;
    let maxY = (dy * dz + ry) * invDenom * invTanY;
    // Snap outward to 1/16 dyadic grid so barycentric uv matches fullscreen exactly.
    qMin = clamp(floor(vec2<f32>(minX - 0.015, minY - 0.015) * 16.0) * 0.0625, vec2<f32>(-1.0), vec2<f32>(1.0));
    qMax = clamp(ceil(vec2<f32>(maxX + 0.015, maxY + 0.015) * 16.0) * 0.0625, vec2<f32>(-1.0), vec2<f32>(1.0));
    if (qMin.x >= qMax.x || qMin.y >= qMax.y) {
      out.pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
      out.uv = vec2<f32>(0.0, 0.0);
      return out;
    }
  }

  var corners = array<vec2<f32>, 6>(
    vec2<f32>(qMin.x, qMin.y),
    vec2<f32>(qMax.x, qMin.y),
    vec2<f32>(qMin.x, qMax.y),
    vec2<f32>(qMin.x, qMax.y),
    vec2<f32>(qMax.x, qMin.y),
    vec2<f32>(qMax.x, qMax.y),
  );
  let ndc = corners[min(vid, 5u)];
  out.pos = vec4<f32>(ndc, 0.0, 1.0);
  out.uv = vec2<f32>(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
  return out;
}

const BG_TWO_PI: f32 = 6.28318530718;
const BG_INV_TWO_PI: f32 = 0.15915494309;

fn clampBuildersGateHdr(rgb: vec3<f32>, maxHdr: f32) -> vec3<f32> {
  let clean = select(vec3<f32>(0.0), rgb, rgb >= vec3<f32>(0.0));
  let cap = clamp(select(0.85, maxHdr, maxHdr >= 0.0), 0.0, 64.0);
  let peak = max(clean.r, max(clean.g, clean.b));
  if (peak > cap) {
    return clean * (cap / peak);
  }
  return clean;
}

// Analytic O(1) O'Neill Option B barrel Window Strip mask matching `buildersGateWindowMask` in model.ts.
fn bg_oneill_window_mask(ray: vec3<f32>) -> f32 {
  let u0OverR = bg.cyl.x;
  let rc = bg.cyl.y;
  let halfWOverR = bg.cyl.z;
  let camSNorm = bg.cyl.w;
  let bandPairs = bg.targetStar.w;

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
  let absHitY = abs(hitY);
  if (absHitY >= halfWOverR) {
    return 0.0;
  }

  let hitX = tBarrel * ray.x;
  let hitZ = -rc + tBarrel * ray.z;
  let dTheta = atan2(hitX, -hitZ);
  let sNorm = fract(camSNorm + dTheta * BG_INV_TWO_PI);
  let bandPhase = fract(sNorm * bandPairs);

  if (bandPhase <= 0.508 || bandPhase >= 0.992) {
    return 0.0;
  }

  let winIn = smoothstep(0.508, 0.532, bandPhase);
  let winOut = 1.0 - smoothstep(0.968, 0.992, bandPhase);
  let capEdge = 1.0 - smoothstep(halfWOverR * 0.95, halfWOverR, absHitY);
  return clamp(winIn * winOut * capEdge, 0.0, 1.0);
}

@fragment
fn fs_main(in: VsOut) -> @location(0) vec4<f32> {
  let ndc = vec2<f32>(in.uv.x * 2.0 - 1.0, 1.0 - in.uv.y * 2.0);
  let ray = normalize(
    bg.camFwd.xyz
    + bg.camRight.xyz * (ndc.x * bg.camRight.w)
    + bg.camUp.xyz * (ndc.y * bg.camFwd.w)
  );

  // 1. Fast angular-cone early-out strictly BEFORE depthTex load (skips 90%+ of screen pixels).
  let cosAngle = dot(ray, bg.gateDir.xyz);
  if (cosAngle < bg.camUp.w) {
    return vec4<f32>(0.0);
  }

  // 2. Analytic O'Neill Option B barrel Window Strip mask (strictly before depthTex load).
  var windowMask: f32 = 1.0;
  if (bg.targetStar.w > 0.5) {
    windowMask = bg_oneill_window_mask(ray);
    if (windowMask <= 1e-4) {
      return vec4<f32>(0.0);
    }
  }

  // 3. Reversed-Z open-sky depth occlusion gate (foreground terrain/structures occlude distant gate).
  let jumpSmooth = bg.gateBitangent.w;
  if (!BG_HW_DEPTH && jumpSmooth < 0.65) {
    let dim = textureDimensions(depthTex);
    let px = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0, 0), vec2<i32>(dim) - vec2<i32>(1, 1));
    let sceneDepth = textureLoad(depthTex, px, 0);
    if (sceneDepth > 1e-6) {
      return vec4<f32>(0.0);
    }
  }

  // Local tangent-plane polar coordinates normalized by `angularRadiusRad`.
  let angRadius = max(bg.gateDir.w, 1e-4);
  let localX = dot(ray, bg.gateTangent.xyz);
  let localY = dot(ray, bg.gateBitangent.xyz);
  let angle = atan2(sqrt(localX * localX + localY * localY), max(cosAngle, 1e-6));
  let r = angle / angRadius;
  if (r > 2.42) {
    return vec4<f32>(0.0);
  }
  let phi = atan2(localY, localX);

  let charge = bg.gateTangent.w;
  let animTimeS = bg.params.x;
  let seedPhase = bg.params.y;
  let maxHdr = bg.params.z;

  // Calm WCAG 2.3.1 angular drift (<= 0.18 Hz, exact 0 under reducedMotion).
  let spinA = animTimeS * 0.42 + seedPhase;
  let spinB = -animTimeS * 0.27 + seedPhase * 1.37;
  let calmPulse = 0.90 + 0.10 * sin(animTimeS * 0.95 + seedPhase);

  let safeStar = clamp(select(vec3<f32>(0.0), bg.targetStar.xyz, bg.targetStar.xyz >= vec3<f32>(0.0)), vec3<f32>(0.0), vec3<f32>(64.0));
  let dstStar = bg_vec3(bg_f(safeStar.x), bg_f(safeStar.y), bg_f(safeStar.z));
  let cyanArc = bg_vec3(bg_f(0.32), bg_f(0.84), bg_f(1.00));
  let goldAlloy = bg_vec3(bg_f(0.95), bg_f(0.76), bg_f(0.46));
  let photonWhite = bg_vec3(bg_f(0.94), bg_f(0.97), bg_f(1.00));

  var col = bg_vec3(bg_f(0.0));

  // A. Megalithic Builders' torus structural rim (`r in [0.85, 1.15]`) with 12 node chevrons.
  let ringInner = smoothstep(0.84, 0.91, r);
  let ringOuter = 1.0 - smoothstep(1.07, 1.16, r);
  let ringBand = ringInner * ringOuter;
  if (ringBand > 1e-4) {
    let chevWave = 0.5 + 0.5 * cos(phi * 12.0 + seedPhase);
    let chevSharp = smoothstep(0.55, 0.92, chevWave);
    let bevel = 1.0 - abs(r - 0.99) * 7.5;
    let bevelMask = clamp(bevel, 0.0, 1.0);
    let alloyShade = bg_f(clamp(ringBand * (0.14 + 0.22 * bevelMask) * (0.72 + 0.28 * chevSharp), 0.0, 64.0));
    let nodeGlow = bg_f(clamp(ringBand * chevSharp * (0.20 + 0.65 * charge) * calmPulse, 0.0, 64.0));
    col = col + goldAlloy * alloyShade + cyanArc * nodeGlow;
  }

  // B. Counter-rotating relativistic containment ribbons (`r in [0.74, 1.32]`).
  let ribbonEnv = smoothstep(0.72, 0.88, r) * (1.0 - smoothstep(1.10, 1.34, r));
  if (ribbonEnv > 1e-4) {
    let arcA = 0.5 + 0.5 * sin(phi * 3.0 + spinA + r * 4.0);
    let arcB = 0.5 + 0.5 * sin(phi * 5.0 + spinB - r * 3.0);
    let arcTightA = arcA * arcA * arcA;
    let arcTightB = arcB * arcB * arcB;
    let ribWeight = bg_f(clamp(ribbonEnv * (0.18 + 0.82 * charge) * calmPulse, 0.0, 64.0));
    col = col + cyanArc * (bg_f(clamp(arcTightA * 0.42, 0.0, 64.0)) * ribWeight)
              + goldAlloy * (bg_f(clamp(arcTightB * 0.28, 0.0, 64.0)) * ribWeight);
  }

  // C. Einstein-ring gravitational photon sphere & outer lensing aureole (`r in [0.85, 2.38]`).
  let dPhoton = abs(r - 0.985);
  let photonSharp = 1.0 / (1.0 + dPhoton * dPhoton * 520.0);
  let outerFade = 1.0 - smoothstep(1.0, 2.38, r);
  let haloSoft = outerFade * outerFade * (0.12 + 0.28 * charge + 0.35 * jumpSmooth);
  let einsteinStrength = bg_f(clamp(photonSharp * (0.32 + 0.62 * charge + 0.40 * jumpSmooth) * calmPulse, 0.0, 64.0));
  let haloColor = mix(cyanArc, dstStar, bg_f(clamp(0.45 + 0.40 * jumpSmooth, 0.0, 1.0)));
  col = col + photonWhite * einsteinStrength + haloColor * bg_f(clamp(haloSoft, 0.0, 64.0));

  // D. Destination-system wormhole event horizon mirage (`r < 0.96`).
  let irisMask = 1.0 - smoothstep(0.84, 0.96, r);
  if (irisMask > 1e-4) {
    let swirl = 0.5 + 0.5 * sin(phi * 4.0 - r * 7.5 + spinA * 1.4);
    let ripple = 0.5 + 0.5 * cos(r * 11.0 - spinB * 1.2);
    let coreDepth = 1.0 - smoothstep(0.0, 0.86, r);
    let horizonActivity = clamp(0.16 + 0.72 * charge + 0.65 * jumpSmooth, 0.0, 1.35);

    // Subtle miniature destination-ring arc glimpsed through the wormhole aperture.
    let miniArcDist = abs((localY / angRadius) - 0.14 * (localX / angRadius) * (localX / angRadius) + 0.06);
    let miniArc = (1.0 - smoothstep(0.018, 0.065, miniArcDist)) * smoothstep(0.15, 0.45, coreDepth);

    let irisGlow = bg_f(clamp(irisMask * horizonActivity * (0.14 + 0.20 * coreDepth + 0.12 * swirl * ripple), 0.0, 64.0));
    let arcGlow = bg_f(clamp(irisMask * miniArc * (0.28 + 0.55 * charge + 0.45 * jumpSmooth), 0.0, 64.0));
    let deepTint = mix(bg_vec3(bg_f(0.08), bg_f(0.18), bg_f(0.32)), dstStar, bg_f(clamp(0.45 + 0.45 * coreDepth, 0.0, 1.0)));
    col = col + deepTint * irisGlow + mix(dstStar, photonWhite, bg_f(0.45)) * arcGlow;
  }

  // Apply Option B window aperture & NaN-safe hue-preserving HDR luminance ceiling (`<= maxHdr`).
  let outRgb = clampBuildersGateHdr(vec3<f32>(col) * windowMask, maxHdr);
  return vec4<f32>(outRgb, 1.0);
}
