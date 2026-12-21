// O'Neill Cylinder Long-Axis End-Cap Atmospheric Depth Veil & Axial-Hub Sunlight Halo
// (`?flags=endcap-veil`, unused order 375 = PASS_ORDER.clouds + 65).
// Strictly analytic O(1) cylinder-barrel vs end-cap ray intersection:
// - Returns exact 0 BEFORE depth-texture load for every pixel hitting the barrel wall.
// - Projects layered cerulean-gold Rayleigh/Mie long-axis depth haze + concentric axial-hub
//   sunlight halo strictly across open-sky end-cap pixels (reversed-Z depth gate `sceneDepth > 1e-6 -> 0`).
// - Zero `pow()`, zero screen-space derivatives, strictly `lo < hi` in `smoothstep`, `shader-f16` + `f32`.

struct EndcapVeilUniforms {
  camFwd:   vec4<f32>, // xyz = forward, w = tanHalfY
  camRight: vec4<f32>, // xyz = right,   w = tanHalfX
  camUp:    vec4<f32>, // xyz = up,      w = nearOverR
  cyl0:     vec4<f32>, // x = rc, y = cCyl, z = u0Norm, w = halfWOverR
  cyl1:     vec4<f32>, // x = radiusM, y = atmoDensity, z = daylight, w = goldenFactor
  sunDir:   vec4<f32>, // x = sunCapX, y = sunCapZ, z = sunElevSin, w = strength
  params:   vec4<f32>, // x = animPhase, y = seedPhase, z = maxHdr, w = bandPairs
  screen:   vec4<f32>, // x = invWidth, y = invHeight, z = hubHaloGain, w = reserved
}

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> ev: EndcapVeilUniforms;
@group(0) @binding(2) var depthTex: texture_depth_2d;

override EV_HW_DEPTH: bool = false;
const EV_LOG2E: f32 = 1.4426950408889634;
const EV_INV_TWO_PI: f32 = 0.15915494309189535;
const EV_TWO_PI: f32 = 6.283185307179586;

struct VsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) ray: vec3<f32>,
  @location(1) @interpolate(flat, either) animData: vec4<ev_f>,
}

@vertex
fn vs_main(@builtin(vertex_index) vid: u32) -> VsOut {
  var p = vec2<f32>(-1.0, -1.0);
  if (vid == 1u) {
    p = vec2<f32>(3.0, -1.0);
  } else if (vid == 2u) {
    p = vec2<f32>(-1.0, 3.0);
  }
  var out: VsOut;
  out.pos = vec4<f32>(p, 0.0, 1.0);
  out.ray = ev.camFwd.xyz
    + ev.camRight.xyz * (p.x * ev.camRight.w)
    + ev.camUp.xyz * (p.y * ev.camFwd.w);
  let animPhase = select(0.0, ev.params.x, ev.params.x >= -1e9 && ev.params.x <= 1e9);
  let seedPhase = select(0.0, ev.params.y, ev.params.y >= -1e9 && ev.params.y <= 1e9);
  let safeStrength = select(0.0, clamp(ev.sunDir.w, 0.0, 4.0), ev.sunDir.w >= 0.0);
  let spokeOff = animPhase * 0.25 + seedPhase;
  let mistOff = fract((-animPhase * 0.35 + seedPhase) * EV_INV_TWO_PI) * EV_TWO_PI;
  out.animData = vec4<ev_f>(
    ev_f(cos(spokeOff)),
    ev_f(sin(spokeOff)),
    ev_f(mistOff),
    ev_f(safeStrength),
  );
  return out;
}

// Metal-3-fast-math-safe ordered-comparison NaN/Inf stripping + hue-preserving HDR peak cap.
fn clampEndcapVeilHdr(rgb: vec3<f32>, maxHdr: f32) -> vec3<f32> {
  let cap = select(0.0, min(maxHdr, 64.0), maxHdr >= 0.0);
  let nonNeg = select(vec3<f32>(0.0), rgb, rgb >= vec3<f32>(0.0));
  let safe = min(nonNeg, vec3<f32>(1e20));
  let peak = max(safe.r, max(safe.g, safe.b));
  let scale = select(1.0, cap / max(peak, 1e-6), peak > cap);
  return safe * scale;
}

struct EvEndcapHit {
  valid: bool,
  rNorm: f32,
  tRadius: f32,
  qx: f32,
  qz: f32,
  invQ: f32,
  qZero: bool,
}

fn evIntersectEndcap(rawDir: vec3<f32>) -> EvEndcapHit {
  var hit: EvEndcapHit;
  hit.valid = false;
  hit.rNorm = 1.0;
  hit.tRadius = 0.0;
  hit.qx = 0.0;
  hit.qz = 0.0;
  hit.invQ = 1.0;
  hit.qZero = true;

  let dy = rawDir.y;
  let rayLen2 = dot(rawDir, rawDir);
  if (dy * dy <= 1e-12 * rayLen2) {
    return hit;
  }

  let rc = ev.cyl0.x;
  let cCyl = ev.cyl0.y;
  let u0Norm = ev.cyl0.z;
  let halfWOverR = ev.cyl0.w;
  let a = rawDir.x * rawDir.x + rawDir.z * rawDir.z;
  let b = rc * rawDir.z;

  // Inside cylinder length (`|u0Norm| <= 1`), only the end-cap along `sign(dy)` is ahead of camera.
  if (abs(u0Norm) <= 1.0) {
    let sideSign = select(-1.0, 1.0, dy > 0.0);
    let t = ((sideSign - u0Norm) * halfWOverR) / dy;
    if (t <= 0.0) {
      return hit;
    }
    if (cCyl + t * (2.0 * b - a * t) < 0.0) {
      return hit;
    }
    let qx = t * rawDir.x;
    let qz = t * rawDir.z - rc;
    let q2 = qx * qx + qz * qz;
    if (q2 > 1.00020001) {
      return hit;
    }
    let qZero = q2 <= 1e-12;
    let invQ = select(inverseSqrt(max(q2, 1e-12)), 1.0, qZero);
    let rq = select(q2 * invQ, 0.0, qZero);
    if (rq > 1.0001) {
      return hit;
    }
    hit.valid = true;
    hit.rNorm = clamp(rq, 0.0, 1.0);
    hit.tRadius = t * sqrt(rayLen2);
    hit.qx = qx;
    hit.qz = qz;
    hit.invQ = invQ;
    hit.qZero = qZero;
    return hit;
  }

  // Outside cylinder length (`|u0Norm| > 1`), test both caps and take the nearer valid hit.
  var bestT = 1e30;
  for (var i = 0; i < 2; i = i + 1) {
    let sideSign = select(-1.0, 1.0, i == 1);
    let t = ((sideSign - u0Norm) * halfWOverR) / dy;
    if (t <= 0.0 || t >= bestT) {
      continue;
    }
    if (cCyl + t * (2.0 * b - a * t) < 0.0) {
      continue;
    }
    let qx = t * rawDir.x;
    let qz = t * rawDir.z - rc;
    let q2 = qx * qx + qz * qz;
    let qZero = q2 <= 1e-12;
    let invQ = select(inverseSqrt(max(q2, 1e-12)), 1.0, qZero);
    let rq = select(q2 * invQ, 0.0, qZero);
    if (rq > 1.0001) {
      continue;
    }
    bestT = t;
    hit.valid = true;
    hit.rNorm = clamp(rq, 0.0, 1.0);
    hit.tRadius = t * sqrt(rayLen2);
    hit.qx = qx;
    hit.qz = qz;
    hit.invQ = invQ;
    hit.qZero = qZero;
  }

  return hit;
}

@fragment
fn fs_main(in: VsOut) -> @location(0) vec4<f32> {
  // Fast analytic early-out before reading depthTex: barrel-wall pixels emit exact 0.
  let hit = evIntersectEndcap(in.ray);
  if (!hit.valid) {
    return vec4<f32>(0.0);
  }

  // Strictly open-sky reversed-Z depth gate (skipped when HW greater-equal depth culling is active).
  if (!EV_HW_DEPTH) {
    let dims = vec2<i32>(textureDimensions(depthTex));
    let coord = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0, 0), max(dims - vec2<i32>(1, 1), vec2<i32>(0, 0)));
    let sceneDepth = textureLoad(depthTex, coord, 0);
    if (sceneDepth > 1e-6) {
      return vec4<f32>(0.0);
    }
  }

  let edgeFade = 1.0 - smoothstep(0.955, 1.0, hit.rNorm);
  if (edgeFade <= 1e-5) {
    return vec4<f32>(0.0);
  }

  let atmoDensity = clamp(select(0.0, ev.cyl1.y, ev.cyl1.y >= 0.0), 0.0, 4.0);
  let goldenFactor = clamp(select(0.0, ev.cyl1.w, ev.cyl1.w >= 0.0), 0.0, 1.0);
  let maxHdr = ev.params.z;
  let hubGain = clamp(select(0.0, ev.screen.z, ev.screen.z >= 0.0), 0.0, 4.0);

  // 1. Long-axis Rayleigh/Mie atmospheric depth veil across the end-cap hemisphere.
  // Compute optical depth in f32 before casting to ev_f so extreme tRadius never overflows f16 (>65504).
  let rimBiasF = smoothstep(0.12, 0.96, hit.rNorm);
  let rimBias = ev_f(rimBiasF);
  let opticalDepthF = clamp(hit.tRadius * atmoDensity * (0.14 + 0.24 * rimBiasF), 0.0, 5.5);
  let opticalDepth = ev_f(opticalDepthF);
  let veilTrans = ev_f(1.0) - exp2(-opticalDepth * ev_f(EV_LOG2E));
  let strata = ev_f(0.91 + 0.09 * sin(hit.rNorm * 16.0 + f32(in.animData.z)));

  let invR = select(hit.invQ, 1.0 / max(hit.rNorm, 1e-3), hit.rNorm < 0.04);
  let capDir = vec2<f32>(hit.qx * invR, hit.qz * invR);
  let sunAlign = clamp(dot(capDir, ev.sunDir.xy), -1.0, 1.0);
  let sunSideBoost = ev_f(0.85) + ev_f(0.28 * smoothstep(-0.35, 0.95, sunAlign) * smoothstep(0.04, 0.35, hit.rNorm));

  let gf16 = ev_f(goldenFactor);
  let rayleighTint = mix(ev_vec3(ev_f(0.38), ev_f(0.66), ev_f(0.98)), ev_vec3(ev_f(0.28), ev_f(0.46), ev_f(0.84)), gf16);
  let mieTint = mix(ev_vec3(ev_f(1.00), ev_f(0.86), ev_f(0.60)), ev_vec3(ev_f(1.00), ev_f(0.62), ev_f(0.32)), gf16);
  let warmMix = clamp(ev_f(0.18) + ev_f(0.36) * gf16 + ev_f(0.24) * (ev_f(1.0) - rimBias), ev_f(0.0), ev_f(0.85));
  let veilTint = mix(rayleighTint, mieTint, warmMix);
  let veilLum = ev_f(0.105) * veilTrans * strata * sunSideBoost;

  // 2. Concentric axial-hub sunlight glow centered on the spin axis (`rNorm = 0`).
  // Clamp high-gain exp2 exponents in f32 before ev_f casts to prevent f16 overflow / precision loss.
  let rF = hit.rNorm;
  let r2F = rF * rF;
  let hubAureole = exp2(ev_f(-min(r2F * (5.0 * EV_LOG2E), 40.0)));
  var hubCore: ev_f = ev_f(0.0);
  if (r2F < 0.48) {
    hubCore = exp2(ev_f(-min(r2F * (30.0 * EV_LOG2E), 40.0)));
  }
  let dr1F = rF - 0.14;
  var hubRing1: ev_f = ev_f(0.0);
  if (abs(dr1F) < 0.13) {
    hubRing1 = exp2(ev_f(-min((dr1F * dr1F) * (850.0 * EV_LOG2E), 40.0)));
  }
  let dr2F = rF - 0.26;
  var hubRing2: ev_f = ev_f(0.0);
  if (abs(dr2F) < 0.20) {
    hubRing2 = exp2(ev_f(-min((dr2F * dr2F) * (380.0 * EV_LOG2E), 40.0)));
  }

  // Exact cos(6 * atan2(qx, -qz) + off) via complex 6th power (eliminates atan2 and FS cos).
  let c1 = ev_f(select(-hit.qz * hit.invQ, 1.0, hit.qZero));
  let s1 = ev_f(select(hit.qx * hit.invQ, 0.0, hit.qZero));
  let c2 = c1 * c1 - s1 * s1;
  let s2 = ev_f(2.0) * c1 * s1;
  let c3 = c2 * c1 - s2 * s1;
  let s3 = s2 * c1 + c2 * s1;
  let c6 = c3 * c3 - s3 * s3;
  let s6 = ev_f(2.0) * c3 * s3;
  let spokeCos = c6 * in.animData.x - s6 * in.animData.y;
  let hubSpokes = ev_f(0.84) + ev_f(0.16) * spokeCos;

  let hubPathExpF = min(max(hit.tRadius * (0.32 * EV_LOG2E * atmoDensity), 0.0), 40.0);
  let hubPathFactor = ev_f(0.45) + ev_f(0.55) * (ev_f(1.0) - exp2(ev_f(-hubPathExpF)));
  let hubLum =
    ev_f(hubGain) *
    hubPathFactor *
    (ev_f(0.13) * hubCore + ev_f(0.068) * hubAureole * hubSpokes + ev_f(0.032) * hubRing1 + ev_f(0.018) * hubRing2);

  let hubTint = mix(
    ev_vec3(ev_f(1.00), ev_f(0.93), ev_f(0.76)),
    ev_vec3(ev_f(1.00), ev_f(0.74), ev_f(0.46)),
    gf16
  );

  let combined16 = veilTint * veilLum + hubTint * hubLum;
  let scaledF = vec3<f32>(combined16) * (f32(in.animData.w) * edgeFade);
  let capped = clampEndcapVeilHdr(scaledF, maxHdr);
  return vec4<f32>(capped, 0.0);
}
