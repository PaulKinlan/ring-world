// M6 Orbital Relay Constellation, High-Orbit Traffic Lanes & Solar-Mirror Glints (?flags=orbital-relays).
// - Fast elevation-band (`ray.z < minRayZ || ray.z > maxRayZ`) & analytic O(1) O'Neill Option B
//   barrel Window Strip early-outs strictly BEFORE depthTex load.
// - Reversed-Z open-sky depth occlusion (`sceneDepth > 1e-6` discarded).
// - Open Ringworlds: high-orbit spinward solar-collector relay satellites, subtle orbital traffic
//   lanes & geostationary comms relays with WCAG-calm telemetry beacons (<= 0.18 Hz).
// - O'Neill Cylinders: external station-keeping mirror-maintenance drones & orbital beacon trains
//   cleanly visible through Option B glass strips (and unobstructed in orbital exterior space).
// - Dual `shader-f16` (`or_f`/`or_vec3`) + `f32`, power-free math, zero derivatives, all `smoothstep(lo < hi)`.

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
  @location(0) uv: vec2<f32>,
};

@vertex
fn vs_main(@builtin(vertex_index) vid: u32) -> VsOut {
  let x = f32(i32(vid & 1u) * 4 - 1);
  let y = f32(i32((vid >> 1u) & 1u) * 4 - 1);
  var out: VsOut;
  out.pos = vec4<f32>(x, y, 0.0, 1.0);
  out.uv = vec2<f32>(x * 0.5 + 0.5, 0.5 - y * 0.5);
  return out;
}

const OR_INV_TWO_PI: f32 = 0.15915494309;
const OR_TWO_PI: f32 = 6.28318530718;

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

  // Gossamer high-orbit traffic lane shimmer.
  let laneCore = 1.0 / (1.0 + dCross * dCross * 3600.0);
  var accum = laneMist * or_f(laneCore * (0.045 + 0.035 * sunlit));

  // Periodic moving satellites / mirror-maintenance drones along the track.
  let uPhase = fract((alongCoord + animTimeS * speedRadS + seedPhase) * trainCount * OR_INV_TWO_PI);
  let cellId = floor((alongCoord + animTimeS * speedRadS + seedPhase) * trainCount * OR_INV_TWO_PI);
  let dAlong = abs(uPhase - 0.5) / trainCount * OR_TWO_PI;

  // Crisp solar-mirror star glint + cross-diffraction micro-spike.
  let r2 = dAlong * dAlong + dCross * dCross;
  let coreGlint = 1.0 / (1.0 + r2 * 22000.0);
  let spikeH = 1.0 / (1.0 + dCross * dCross * 45000.0 + dAlong * dAlong * 1800.0);
  let spikeV = 1.0 / (1.0 + dAlong * dAlong * 45000.0 + dCross * dCross * 1800.0);

  // Subtle trailing orbital wake behind each craft (`uPhase < 0.5`).
  let wakeAlong = clamp((0.5 - uPhase) / 0.24, 0.0, 1.0);
  let wakeMask = smoothstep(0.0, 0.08, 0.5 - uPhase) * (1.0 - wakeAlong) * (1.0 - wakeAlong);
  let wakeBand = (1.0 / (1.0 + dCross * dCross * 18000.0)) * wakeMask;

  // Calm WCAG 2.3.1 pulse (<= 0.16 Hz, frozen at animTimeS = 0 under reducedMotion).
  let pulse = 0.72 + 0.28 * sin(animTimeS * 0.85 + cellId * 2.31 + seedPhase);
  let solarFlare = (0.35 + 0.65 * sunlit) * pulse;
  let glintColor = mix(cyanBeacon, goldGlint, or_f(0.35 + 0.55 * sunlit - 0.20 * isDrone));

  accum = accum
    + glintColor * or_f((coreGlint * 0.72 + (spikeH + spikeV) * 0.18) * solarFlare)
    + cyanBeacon * or_f(wakeBand * (0.14 + 0.10 * isDrone));

  return accum;
}

@fragment
fn fs_main(in: VsOut) -> @location(0) vec4<f32> {
  let ndc = vec2<f32>(in.uv.x * 2.0 - 1.0, 1.0 - in.uv.y * 2.0);
  let ray = normalize(
    orp.camFwd.xyz
    + orp.camRight.xyz * (ndc.x * orp.camRight.w)
    + orp.camUp.xyz * (ndc.y * orp.camFwd.w)
  );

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

  // 3. Analytic O'Neill Option B barrel Window Strip early-out strictly BEFORE depthTex load.
  var windowMask: f32 = 1.0;
  if (orp.band.z > 0.5) {
    windowMask = or_oneill_window_mask(ray);
    if (windowMask <= 1e-4) {
      return vec4<f32>(0.0);
    }
  }

  // 4. Reversed-Z open-sky depth occlusion gate.
  let dim = textureDimensions(depthTex);
  let px = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0, 0), vec2<i32>(dim) - vec2<i32>(1, 1));
  let sceneDepth = textureLoad(depthTex, px, 0);
  if (sceneDepth > 1e-6) {
    return vec4<f32>(0.0);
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
  let starTint = or_vec3(or_f(orp.star.x), or_f(orp.star.y), or_f(orp.star.z));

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

  var outRgb = vec3<f32>(col) * (intensity * elevEnv * windowMask);
  let peak = max(outRgb.r, max(outRgb.g, outRgb.b));
  if (peak > maxHdr) {
    outRgb = outRgb * (maxHdr / peak);
  }
  return vec4<f32>(outRgb, 1.0);
}
