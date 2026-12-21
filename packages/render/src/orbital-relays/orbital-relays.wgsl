// M6 Orbital Relay Constellation, High-Orbit Traffic Lanes & Solar-Mirror Glints (?flags=orbital-relays).
// - Fast elevation-band (`ray.z < minRayZ || ray.z > maxRayZ`) & analytic O(1) O'Neill Option B
//   barrel Window Strip early-outs strictly BEFORE depthTex load.
// - Reversed-Z open-sky depth occlusion (`sceneDepth > 1e-6` discarded).
// - Open Ringworlds: high-orbit spinward solar-collector relay satellites, subtle orbital traffic
//   lanes & geostationary comms relays with WCAG-calm telemetry beacons (<= 0.18 Hz).
// - O'Neill Cylinders: external station-keeping mirror-maintenance drones & orbital beacon trains
//   cleanly visible through Option B glass strips (and unobstructed in orbital exterior space).
// - Dual `shader-f16` (`or_f`/`or_vec3`) + `f32`, power-free math, zero derivatives, all `smoothstep(lo < hi)`.

const OR_INV_TWO_PI: f32 = 0.15915494309;
const OR_TWO_PI: f32 = 6.28318530718;
override OR_EARLY_Z: bool = false;

struct OrbitalRelaysParams {
  camFwd: vec4<f32>,  // xyz, tanHalfY
  camRight: vec4<f32>,// xyz, tanHalfX
  camUp: vec4<f32>,   // xyz, isCylinder
  params: vec4<f32>,  // intensity, animTimeS, seedPhase, maxHdr
  lane: vec4<f32>,    // cos(laneAz), sin(laneAz), sunlitFactor, reducedFlag
  band: vec4<f32>,    // minRayZ, maxRayZ, optionBBandPairs (0 = unmasked), pad
  cyl: vec4<f32>,     // u0OverR, rc, halfWOverR, camSNorm
  star: vec4<f32>,    // starR, starG, starB, pad
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> orp: OrbitalRelaysParams;
@group(0) @binding(2) var depthTex: texture_depth_2d;

struct VsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) rawRay: vec3<f32>,
  @location(1) @interpolate(flat, either) starTint: or_vec3,
};

fn or_include_bound_pt(
  px: f32,
  py: f32,
  strip1: vec4<f32>, // (a1, b1, lo1, hi1)
  strip2: vec4<f32>, // (a2, b2, lo2, hi2)
  bounds: ptr<function, vec4<f32>>, // (minX, maxX, minY, maxY)
) {
  if (px < -1.0001 || px > 1.0001 || py < -1.0001 || py > 1.0001) {
    return;
  }
  let s1 = strip1.x * px + strip1.y * py;
  let s2 = strip2.x * px + strip2.y * py;
  if (
    s1 >= strip1.z - 1e-4 && s1 <= strip1.w + 1e-4 &&
    s2 >= strip2.z - 1e-4 && s2 <= strip2.w + 1e-4
  ) {
    let cx = clamp(px, -1.0, 1.0);
    let cy = clamp(py, -1.0, 1.0);
    *bounds = vec4<f32>(
      min((*bounds).x, cx),
      max((*bounds).y, cx),
      min((*bounds).z, cy),
      max((*bounds).w, cy),
    );
  }
}

fn or_include_line_box(
  a: f32,
  b: f32,
  rhs: f32,
  strip1: vec4<f32>,
  strip2: vec4<f32>,
  bounds: ptr<function, vec4<f32>>,
) {
  if (abs(a) > 1e-6) {
    or_include_bound_pt((rhs + b) / a, -1.0, strip1, strip2, bounds);
    or_include_bound_pt((rhs - b) / a, 1.0, strip1, strip2, bounds);
  }
  if (abs(b) > 1e-6) {
    or_include_bound_pt(-1.0, (rhs + a) / b, strip1, strip2, bounds);
    or_include_bound_pt(1.0, (rhs - a) / b, strip1, strip2, bounds);
  }
}

@vertex
fn vs_main(@builtin(vertex_index) vid: u32) -> VsOut {
  let rVec = orp.camRight.xyz * orp.camRight.w;
  let uVec = orp.camUp.xyz * orp.camFwd.w;
  let fVec = orp.camFwd.xyz;
  let lMax = sqrt(1.0 + orp.camRight.w * orp.camRight.w + orp.camFwd.w * orp.camFwd.w);

  let minZ = select(orp.band.x * lMax, orp.band.x, orp.band.x >= 0.0);
  let maxZ = select(orp.band.y, orp.band.y * lMax, orp.band.y >= 0.0);
  let cosL = orp.lane.x;
  let sinL = orp.lane.y;
  let lxR = -rVec.x * sinL + rVec.y * cosL;
  let lxU = -uVec.x * sinL + uVec.y * cosL;
  let lxF = -fVec.x * sinL + fVec.y * cosL;
  let margin = 0.266 * lMax;

  let strip1 = vec4<f32>(rVec.z, uVec.z, minZ - fVec.z, maxZ - fVec.z);
  let strip2 = vec4<f32>(lxR, lxU, -margin - lxF, margin - lxF);
  var bounds = vec4<f32>(2.0, -2.0, 2.0, -2.0);

  or_include_bound_pt(-1.0, -1.0, strip1, strip2, &bounds);
  or_include_bound_pt( 1.0, -1.0, strip1, strip2, &bounds);
  or_include_bound_pt( 1.0,  1.0, strip1, strip2, &bounds);
  or_include_bound_pt(-1.0,  1.0, strip1, strip2, &bounds);
  or_include_line_box(strip1.x, strip1.y, strip1.z, strip1, strip2, &bounds);
  or_include_line_box(strip1.x, strip1.y, strip1.w, strip1, strip2, &bounds);
  or_include_line_box(strip2.x, strip2.y, strip2.z, strip1, strip2, &bounds);
  or_include_line_box(strip2.x, strip2.y, strip2.w, strip1, strip2, &bounds);

  let det = strip1.x * strip2.y - strip2.x * strip1.y;
  if (abs(det) > 1e-6) {
    let invDet = 1.0 / det;
    or_include_bound_pt((strip1.z * strip2.y - strip2.z * strip1.y) * invDet, (strip1.x * strip2.z - strip2.x * strip1.z) * invDet, strip1, strip2, &bounds);
    or_include_bound_pt((strip1.w * strip2.y - strip2.z * strip1.y) * invDet, (strip1.x * strip2.z - strip2.x * strip1.w) * invDet, strip1, strip2, &bounds);
    or_include_bound_pt((strip1.z * strip2.y - strip2.w * strip1.y) * invDet, (strip1.x * strip2.w - strip2.x * strip1.z) * invDet, strip1, strip2, &bounds);
    or_include_bound_pt((strip1.w * strip2.y - strip2.w * strip1.y) * invDet, (strip1.x * strip2.w - strip2.x * strip1.w) * invDet, strip1, strip2, &bounds);
  }

  var minX = bounds.x;
  var maxX = bounds.y;
  var minY = bounds.z;
  var maxY = bounds.w;
  if (minX > maxX) {
    minX = 0.0;
    maxX = 0.0;
    minY = 0.0;
    maxY = 0.0;
  }

  let x = select(minX, maxX, vid == 1u || vid == 4u || vid == 5u);
  let y = select(minY, maxY, vid == 2u || vid == 3u || vid == 5u);
  var out: VsOut;
  out.pos = vec4<f32>(x, y, 0.0, 1.0);
  out.rawRay = fVec + rVec * x + uVec * y;
  let starSafe = clamp(
    select(vec3<f32>(0.0), orp.star.xyz, orp.star.xyz >= vec3<f32>(0.0)),
    vec3<f32>(0.0),
    vec3<f32>(64.0),
  );
  out.starTint = or_vec3(or_f(starSafe.x), or_f(starSafe.y), or_f(starSafe.z));
  return out;
}

// IEEE-754 NaN/+Inf-safe hue-preserving f32 HDR cap (avoids Metal 3 f16 overflow/NaN).
fn clampOrbitalRelaysHdr(rgb: vec3<f32>, maxHdr: f32) -> vec3<f32> {
  let safeMax = select(0.55, clamp(maxHdr, 0.0, 64.0), maxHdr >= 0.0 && maxHdr <= 1e20);
  let finite = min(select(vec3<f32>(0.0), rgb, rgb >= vec3<f32>(0.0)), vec3<f32>(1e20));
  let peak = max(finite.r, max(finite.g, finite.b));
  if (peak > safeMax && peak > 1e-6) {
    return finite * (safeMax / peak);
  }
  return finite;
}

// Analytic O(1) O'Neill Option B barrel Window Strip mask matching `orbitalRelaysWindowMask` in model.ts.
fn or_oneill_window_mask(ray: vec3<f32>) -> f32 {
  let u0OverR = orp.cyl.x;
  let rc = orp.cyl.y;
  let halfWOverR = orp.cyl.z;
  let camSNorm = orp.cyl.w;
  let bandPairs = orp.band.z;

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
  let sNorm = fract(camSNorm + dTheta * OR_INV_TWO_PI);
  let bandPhase = fract(sNorm * bandPairs);

  if (bandPhase <= 0.508 || bandPhase >= 0.992) {
    return 0.0;
  }

  let winIn = smoothstep(0.508, 0.532, bandPhase);
  let winOut = 1.0 - smoothstep(0.968, 0.992, bandPhase);
  let capEdge = 1.0 - smoothstep(halfWOverR * 0.95, halfWOverR, absHitY);
  return clamp(winIn * winOut * capEdge, 0.0, 1.0);
}

// Evaluates one orbital relay train along a great-circle sky track.
fn eval_relay_track(
  alongCoord: f32,
  crossCoord: f32,
  trackOffset: f32,
  trainCount: f32,
  speedRadS: f32,
  animTimeS: f32,
  seedPhase: f32,
  sunlit: f32,
  isDrone: f32,
  starTint: or_vec3,
) -> or_vec3 {
  let dCross = abs(crossCoord - trackOffset);
  if (dCross > 0.085) {
    return or_vec3(or_f(0.0));
  }

  let goldGlint = mix(or_vec3(or_f(1.00), or_f(0.84), or_f(0.52)), starTint, or_f(0.35));
  let cyanBeacon = or_vec3(or_f(0.42), or_f(0.86), or_f(1.00));
  let laneMist = mix(cyanBeacon, starTint, or_f(0.50));

  let dC2f = dCross * dCross;
  let laneCore = or_f(1.0 / (1.0 + dC2f * 3600.0));
  let safeSunlit = clamp(select(0.0, sunlit, sunlit >= 0.0), 0.0, 1.0);
  let safeDrone = clamp(select(0.0, isDrone, isDrone >= 0.0), 0.0, 1.0);
  var accum = laneMist * (laneCore * or_f(0.045 + 0.035 * safeSunlit));

  // Periodic moving satellites / mirror-maintenance drones along the track.
  let scaledPhase = (alongCoord + animTimeS * speedRadS + seedPhase) * trainCount * OR_INV_TWO_PI;
  let cellId = floor(scaledPhase);
  let uPhase = scaledPhase - cellId;
  let dAlong = abs(uPhase - 0.5) * (OR_TWO_PI / trainCount);
  let dA2f = dAlong * dAlong;

  // Crisp solar-mirror star glint + cross-diffraction micro-spike (denominators stay f32 to avoid f16 >65504 overflow).
  let r2f = dA2f + dC2f;
  let coreGlint = or_f(1.0 / (1.0 + r2f * 22000.0));
  let spikeH = or_f(1.0 / (1.0 + dC2f * 45000.0 + dA2f * 1800.0));
  let spikeV = or_f(1.0 / (1.0 + dA2f * 45000.0 + dC2f * 1800.0));

  // Subtle trailing orbital wake behind each craft (`uPhase < 0.5`).
  let remPhase = max(0.5 - uPhase, 0.0);
  var wakeTerm = or_f(0.0);
  if (remPhase > 0.0 && remPhase < 0.24) {
    let wakeAlong = remPhase * (1.0 / 0.24);
    let wakeInv = or_f(1.0 - wakeAlong);
    let wakeMask = or_f(smoothstep(0.0, 0.08, remPhase)) * wakeInv * wakeInv;
    wakeTerm = or_f(1.0 / (1.0 + dC2f * 18000.0)) * wakeMask * or_f(0.14 + 0.10 * safeDrone);
  }

  // Calm WCAG 2.3.1 pulse (<= 0.16 Hz, frozen at animTimeS = 0 under reducedMotion).
  let pulse = 0.72 + 0.28 * sin(animTimeS * 0.85 + cellId * 2.31 + seedPhase);
  let solarFlare = or_f((0.35 + 0.65 * safeSunlit) * pulse);
  let glintColor = mix(cyanBeacon, goldGlint, or_f(clamp(0.35 + 0.55 * safeSunlit - 0.20 * safeDrone, 0.0, 1.0)));

  accum = accum
    + glintColor * ((coreGlint * or_f(0.72) + (spikeH + spikeV) * or_f(0.18)) * solarFlare)
    + cyanBeacon * wakeTerm;

  return accum;
}

@fragment
fn fs_main(in: VsOut) -> @location(0) vec4<f32> {
  let rayLenSq = dot(in.rawRay, in.rawRay);
  if (!(rayLenSq > 1e-12)) {
    return vec4<f32>(0.0);
  }
  let ray = in.rawRay * inverseSqrt(rayLenSq);

  // 1. Fast elevation-band early-out strictly BEFORE textureLoad(depthTex).
  if (ray.z < orp.band.x || ray.z > orp.band.y) {
    return vec4<f32>(0.0);
  }

  // 2. Fast lane-corridor early-out outside all 3 orbital tracks strictly BEFORE depthTex load.
  let cosL = orp.lane.x;
  let sinL = orp.lane.y;
  let laneX = ray.x * cosL + ray.y * sinL;
  let laneY = -ray.x * sinL + ray.y * cosL;
  if (abs(laneY) > 0.36) {
    return vec4<f32>(0.0);
  }
  if (laneY > 0.245 || laneY < -0.265) {
    return vec4<f32>(0.0);
  }

  // 3. Analytic O'Neill Option B barrel Window Strip early-out strictly BEFORE depthTex load.
  var windowMask: f32 = 1.0;
  if (orp.band.z > 0.5) {
    windowMask = or_oneill_window_mask(ray);
    if (windowMask <= 1e-4) {
      return vec4<f32>(0.0);
    }
  }

  // 4. Reversed-Z open-sky depth occlusion gate (skipped by HW depthCompare:'equal' on OR_EARLY_Z).
  if (!OR_EARLY_Z) {
    let dim = textureDimensions(depthTex, 0);
    if (dim.x > 0u && dim.y > 0u) {
      let px = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0, 0), vec2<i32>(dim) - vec2<i32>(1, 1));
      let sceneDepth = textureLoad(depthTex, px, 0);
      if (sceneDepth > 1e-6) {
        return vec4<f32>(0.0);
      }
    }
  }

  // Project sky ray onto the orbital corridor great-circle coordinates `(alongCoord, crossCoord)`.
  let alongCoord = atan2(laneX, max(ray.z, 1e-4));
  let crossCoord = laneY;

  let intensity = orp.params.x;
  let animTimeS = orp.params.y;
  let seedPhase = orp.params.z;
  let maxHdr = orp.params.w;
  let sunlit = orp.lane.z;
  let isCylinder = orp.camUp.w;
  let starTint = in.starTint;

  // Smooth elevation envelope fading cleanly near horizon (`0.10..0.20`) and zenith (`0.82..0.92`).
  let elevEnv = smoothstep(0.10, 0.20, ray.z) * (1.0 - smoothstep(0.82, 0.92, ray.z));
  if (elevEnv <= 1e-4) {
    return vec4<f32>(0.0);
  }

  var col = or_vec3(or_f(0.0));
  // Primary equatorial solar-collector relay lane (`cross = 0.0`).
  col = col + eval_relay_track(
    alongCoord,
    crossCoord,
    0.0,
    9.0,
    0.032,
    animTimeS,
    seedPhase,
    sunlit,
    isCylinder,
    starTint,
  );
  // Secondary inclined spinward traffic / drone track (`cross = +0.16`).
  col = col + eval_relay_track(
    alongCoord,
    crossCoord,
    0.16,
    7.0,
    -0.022,
    animTimeS,
    seedPhase * 1.41 + 1.1,
    sunlit,
    isCylinder,
    starTint,
  );
  // Tertiary high-orbit geostationary comms relay arc (`cross = -0.18`).
  col = col + eval_relay_track(
    alongCoord,
    crossCoord,
    -0.18,
    5.0,
    0.008,
    animTimeS,
    seedPhase * 0.73 + 2.4,
    sunlit,
    isCylinder,
    starTint,
  );

  let outRgb = clampOrbitalRelaysHdr(vec3<f32>(col) * (intensity * elevEnv * windowMask), maxHdr);
  return vec4<f32>(outRgb, 1.0);
}
