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
  var out: VsOut;
  out.pos = vec4<f32>(p, select(0.0, 2.0, depthTexMissing), 1.0);
  out.ndc = p;
  return out;
}

struct EvEndcapHit {
  valid: bool,
  rNorm: f32,
  phiRad: f32,
  tRadius: f32,
  qx: f32,
  qz: f32,
}

fn evIntersectEndcap(dir: vec3<f32>) -> EvEndcapHit {
  var hit: EvEndcapHit;
  hit.valid = false;
  hit.rNorm = 1.0;
  hit.phiRad = 0.0;
  hit.tRadius = 0.0;
  hit.qx = 0.0;
  hit.qz = 0.0;

  let dy = dir.y;
  if (abs(dy) <= 1e-6) {
    return hit;
  }

  let rc = ev.cyl0.x;
  let cCyl = ev.cyl0.y;
  let u0Norm = ev.cyl0.z;
  let halfWOverR = ev.cyl0.w;
  let a = dir.x * dir.x + dir.z * dir.z;
  let b = rc * dir.z;

  // Inside the cylinder length (`|u0Norm| <= 1`), only the end-cap along `sign(dy)` is ahead of camera.
  // Outside the cylinder length (`|u0Norm| > 1`), test both caps and take the nearer valid hit.
  let insideLen = abs(u0Norm) <= 1.0;
  var bestT = 1e30;

  for (var i = 0; i < 2; i = i + 1) {
    var sideSign = 1.0;
    if (insideLen) {
      if (i == 1) {
        break;
      }
      sideSign = select(-1.0, 1.0, dy > 0.0);
    } else {
      sideSign = select(-1.0, 1.0, i == 1);
    }

    let t = ((sideSign - u0Norm) * halfWOverR) / dy;
    if (t <= 0.0 || t >= bestT) {
      continue;
    }

    // Cancellation-free barrel-vs-cap check: `1 - rq^2 = cCyl + t * (2*b - a*t)`.
    // Negative means the ray hit the cylinder barrel wall BEFORE reaching the end-cap plane.
    let oneMinusRq2 = cCyl + t * (2.0 * b - a * t);
    if (oneMinusRq2 < 0.0) {
      continue;
    }

    let qx = t * dir.x;
    let qz = t * dir.z - rc;
    let rq = length(vec2<f32>(qx, qz));
    if (rq > 1.0001) {
      continue;
    }

    bestT = t;
    hit.valid = true;
    hit.rNorm = clamp(rq, 0.0, 1.0);
    hit.phiRad = atan2(qx, -qz);
    hit.tRadius = t;
    hit.qx = qx;
    hit.qz = qz;
  }

  return hit;
}

@fragment
fn fs_main(in: VsOut) -> @location(0) vec4<f32> {
  // Reconstruct unit view ray in Arcward left-handed camera-local frame.
  let ray = normalize(
    ev.camFwd.xyz
      + ev.camRight.xyz * (in.ndc.x * ev.camRight.w)
      + ev.camUp.xyz * (in.ndc.y * ev.camFwd.w)
  );

  // Fast analytic early-out BEFORE reading `depthTex`: barrel-wall pixels emit exact 0.
  let hit = evIntersectEndcap(ray);
  if (!hit.valid) {
    return vec4<f32>(0.0);
  }

  // Strictly open-sky reversed-Z depth gate: hardware Early-Z handles ro-depth when EV_HW_DEPTH is true.
  if (!EV_HW_DEPTH) {
    let dims = vec2<i32>(textureDimensions(depthTex));
    let coord = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0, 0), max(dims - vec2<i32>(1, 1), vec2<i32>(0, 0)));
    let sceneDepth = textureLoad(depthTex, coord, 0);
    if (sceneDepth > 1e-6) {
      return vec4<f32>(0.0);
    }
  }

  // Soft rim fade so there is zero hard seam where the end-cap meets the cylinder barrel at rNorm = 1.
  let edgeFade = 1.0 - smoothstep(0.955, 1.0, hit.rNorm);
  if (edgeFade <= 1e-5) {
    return vec4<f32>(0.0);
  }

  let atmoDensity = ev.cyl1.y;
  let goldenFactor = ev.cyl1.w;
  let strength = ev.sunDir.w;
  let animPhase = ev.params.x;
  let seedPhase = ev.params.y;
  let maxHdr = ev.params.z;
  let hubHaloGain = ev.screen.z;

  // 1. Long-axis Rayleigh/Mie atmospheric depth veil across the end-cap hemisphere.
  // Thicker cerulean air column near the lower curved rim (`rNorm -> 1`) and clearer mist near the spin axis.
  let rimBias = smoothstep(0.12, 0.96, hit.rNorm);
  let opticalDepth = clamp(hit.tRadius * (0.14 + 0.24 * rimBias) * atmoDensity, 0.0, 5.5);
  let veilTrans = 1.0 - exp(-opticalDepth);

  // Layered hemispheric atmospheric mist strata (gentle static/drifting depth relief, 0 drift under reducedMotion).
  let strata = 0.91 + 0.09 * sin(hit.rNorm * 16.0 - animPhase * 0.35 + seedPhase);

  // Subtle azimuthal solar scattering across the end-cap plane.
  let invR = 1.0 / max(hit.rNorm, 1e-3);
  let capDir = vec2<f32>(hit.qx * invR, hit.qz * invR);
  let sunAlign = clamp(dot(capDir, ev.sunDir.xy), -1.0, 1.0);
  let sunSideBoost = 0.85 + 0.28 * smoothstep(-0.35, 0.95, sunAlign) * smoothstep(0.04, 0.35, hit.rNorm);

  let dayRayleigh = ev_vec3(ev_f(0.38), ev_f(0.66), ev_f(0.98));
  let duskRayleigh = ev_vec3(ev_f(0.28), ev_f(0.46), ev_f(0.84));
  let dayMieGold = ev_vec3(ev_f(1.00), ev_f(0.86), ev_f(0.60));
  let duskMieGold = ev_vec3(ev_f(1.00), ev_f(0.62), ev_f(0.32));

  let gf16 = ev_f(goldenFactor);
  let rayleighTint = mix(dayRayleigh, duskRayleigh, gf16);
  let mieTint = mix(dayMieGold, duskMieGold, gf16);

  let warmMix = ev_f(clamp(0.18 + 0.36 * goldenFactor + 0.24 * (1.0 - rimBias), 0.0, 0.85));
  let veilTint = mix(rayleighTint, mieTint, warmMix);
  let veilLum = 0.105 * veilTrans * strata * sunSideBoost;

  // 2. Concentric axial-hub sunlight halo centered on the spin axis (`rNorm = 0`).
  let r2 = hit.rNorm * hit.rNorm;
  let hubCore = exp(-r2 * 30.0);
  let hubAureole = exp(-r2 * 5.0);
  let dr1 = hit.rNorm - 0.14;
  let dr2 = hit.rNorm - 0.26;
  let hubRing1 = exp(-(dr1 * dr1) * 850.0);
  let hubRing2 = exp(-(dr2 * dr2) * 380.0);
  // Subtle 6-fold crepuscular structural diffraction rays radiating from the axial hub.
  let hubSpokes = 0.84 + 0.16 * cos(hit.phiRad * 6.0 + animPhase * 0.25 + seedPhase);
  let hubPathFactor = 0.45 + 0.55 * (1.0 - exp(-hit.tRadius * 0.32 * atmoDensity));

  let hubLum =
    hubHaloGain *
    hubPathFactor *
    (0.13 * hubCore + 0.068 * hubAureole * hubSpokes + 0.032 * hubRing1 + 0.018 * hubRing2);

  let hubTint = mix(
    ev_vec3(ev_f(1.00), ev_f(0.93), ev_f(0.76)),
    ev_vec3(ev_f(1.00), ev_f(0.74), ev_f(0.46)),
    gf16
  );

  let combined16 = veilTint * ev_f(veilLum) + hubTint * ev_f(hubLum);
  let combined = vec3<f32>(combined16) * (strength * edgeFade);
  let capped = min(max(combined, vec3<f32>(0.0)), vec3<f32>(maxHdr));
  return vec4<f32>(capped, 0.0);
}
