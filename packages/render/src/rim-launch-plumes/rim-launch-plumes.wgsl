// M6 Rim-Port Spinward Launch Plumes & Orbital Ascent Contrails (?flags=rim-launch-plumes).
// - Fast elevation-band (`ray.z < minRayZ || ray.z > maxRayZ`) & analytic O(1) O'Neill Option B
//   barrel Window Strip early-outs strictly BEFORE `textureLoad(depthTex)`.
// - Reversed-Z open-sky depth occlusion (`sceneDepth > 1e-6` discarded).
// - Renders curved spinward launch trajectories climbing off the rim wall into orbital vacuum:
//   warm amber-apricot atmospheric plasma-plume base fading into gossamer sunlit contrails
//   (atmospheric rings) or razor-crisp sapphire-white ion ribbons (vacuum rings), crowned by
//   ascending orbital jump-ship engine glints.
// - Dual `shader-f16` (`rl_f`/`rl_vec3`) + `f32`, RL_HW_DEPTH hardware Early-Z (`greater-equal`)
//   with VS `textureDimensions(depthTex, 0)` + VS `rawRay`, power-free math, zero derivatives, all `smoothstep(lo < hi)`.

override RL_HW_DEPTH: bool = false;

struct RimLaunchParams {
  camFwd: vec4<f32>,    // xyz, tanHalfY
  camRight: vec4<f32>,  // xyz, tanHalfX
  camUp: vec4<f32>,     // xyz, airFactor
  params: vec4<f32>,    // intensity, animTimeS, seedPhase, maxHdr
  corridors: vec4<f32>, // cos(az0), sin(az0), cos(az1), sin(az1)
  band: vec4<f32>,      // minRayZ, maxRayZ, sunlitFactor, optionBBandPairs (0 = unmasked)
  cyl: vec4<f32>,       // u0OverR, rc, halfWOverR, camSNorm
  star: vec4<f32>,      // starR, starG, starB, reducedFlag
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> rl: RimLaunchParams;
@group(0) @binding(2) var depthTex: texture_depth_2d;

struct VsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) rawRay: vec3<f32>,
};

@vertex
fn vs_main(@builtin(vertex_index) vid: u32) -> VsOut {
  var clipZ = 0.0;
  if (RL_HW_DEPTH) {
    let dims = vec2<i32>(textureDimensions(depthTex, 0));
    if (dims.x <= 0 || dims.y <= 0) {
      clipZ = -1.0;
    }
  }
  let x = f32(i32(vid & 1u) * 4 - 1);
  let y = f32(i32((vid >> 1u) & 1u) * 4 - 1);
  var out: VsOut;
  out.pos = vec4<f32>(x, y, clipZ, 1.0);
  out.rawRay =
    rl.camFwd.xyz
    + rl.camRight.xyz * (x * rl.camRight.w)
    + rl.camUp.xyz * (y * rl.camFwd.w);
  return out;
}

const RL_INV_TWO_PI: f32 = 0.15915494309;

// Metal-3-fast-math-safe ordered-comparison f32 hue-preserving HDR cap (maps NaN/neg -> 0, +Inf -> cap).
fn clampRimLaunchHdr(rgb: vec3<f32>, maxHdr: f32) -> vec3<f32> {
  let cap = select(0.55, maxHdr, maxHdr >= 0.0 && maxHdr <= 64.0);
  let r = select(0.0, select(cap, rgb.r, rgb.r <= 65504.0), rgb.r >= 0.0);
  let g = select(0.0, select(cap, rgb.g, rgb.g <= 65504.0), rgb.g >= 0.0);
  let b = select(0.0, select(cap, rgb.b, rgb.b <= 65504.0), rgb.b >= 0.0);
  let safe = vec3<f32>(r, g, b);
  let peak = max(safe.r, max(safe.g, safe.b));
  let scale = select(1.0, cap / max(peak, 1e-6), peak > cap);
  return safe * scale;
}

// Analytic O(1) O'Neill Option B barrel Window Strip mask matching `rimLaunchWindowMask` in model.ts.
fn rl_oneill_window_mask(ray: vec3<f32>) -> f32 {
  let u0OverR = rl.cyl.x;
  let rc = rl.cyl.y;
  let halfWOverR = rl.cyl.z;
  let camSNorm = rl.cyl.w;
  let bandPairs = rl.band.w;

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
  let sNorm = fract(camSNorm + dTheta * RL_INV_TWO_PI);
  let bandPhase = fract(sNorm * bandPairs);

  if (bandPhase <= 0.508 || bandPhase >= 0.992) {
    return 0.0;
  }

  let winIn = smoothstep(0.508, 0.532, bandPhase);
  let winOut = 1.0 - smoothstep(0.968, 0.992, bandPhase);
  let capEdge = 1.0 - smoothstep(halfWOverR * 0.95, halfWOverR, absHitY);
  return clamp(winIn * winOut * capEdge, 0.0, 1.0);
}

// Evaluates one spinward orbital launch corridor (2 staggered ascending arcs per port).
fn eval_launch_corridor(
  horizDir: vec2<f32>,
  elevZ: f32,
  cosAz: f32,
  sinAz: f32,
  phaseOffset: f32,
  animTimeS: f32,
  airFactor: f32,
  sunlit: f32,
  starTint: rl_vec3,
) -> rl_vec3 {
  let along = horizDir.x * cosAz + horizDir.y * sinAz;
  // Fast back-hemisphere / wide-azimuth rejection (~+-28 deg around rim port corridor).
  if (along < 0.88) {
    return rl_vec3(rl_f(0.0));
  }
  let crossAz = horizDir.y * cosAz - horizDir.x * sinAz;
  if (abs(crossAz) > 0.36) {
    return rl_vec3(rl_f(0.0));
  }

  // Normalized ascent parameter `u` from rim-wall gantry (`0.05`) up into orbital space (`0.50`).
  let u = clamp((elevZ - 0.05) / 0.45, 0.0, 1.0);
  let endFade = smoothstep(0.0, 0.09, u) * (1.0 - smoothstep(0.84, 1.0, u));
  if (endFade <= 1e-4) {
    return rl_vec3(rl_f(0.0));
  }

  let amberPlasma = rl_vec3(rl_f(1.00), rl_f(0.62), rl_f(0.28));
  let ionSapphire = rl_vec3(rl_f(0.46), rl_f(0.82), rl_f(1.00));
  let contrailPearl = mix(rl_vec3(rl_f(0.82), rl_f(0.88), rl_f(0.96)), starTint, rl_f(0.35 + 0.45 * sunlit));

  var accum = rl_vec3(rl_f(0.0));

  // Primary ascending launch trajectory curving spinward (`u * u * 0.24`).
  let progA = fract(animTimeS * 0.045 + phaseOffset);
  let curveA = 0.015 + u * 0.06 + u * u * 0.22;
  let distA = abs(crossAz - curveA);
  let trailMaskA = 1.0 - smoothstep(0.0, 0.14, u - progA);
  let tailLoA = max(0.0, progA - 0.58);
  let tailHiA = max(tailLoA + 0.02, progA);
  let wakeA = smoothstep(tailLoA, tailHiA, u) * trailMaskA;
  let plumeWidthA = mix(0.0045, 0.016, airFactor * (0.25 + 0.75 * u));
  let coreA = 1.0 / (1.0 + (distA / plumeWidthA) * (distA / plumeWidthA) * 5.0);
  let headDistA = sqrt(distA * distA * 9.0 + (u - progA) * (u - progA) * 18.0);
  let shipGlintA = (1.0 / (1.0 + headDistA * headDistA * 220.0)) * smoothstep(0.04, 0.16, progA) * (1.0 - smoothstep(0.88, 0.99, progA));
  let lowerBoostA = (1.0 - smoothstep(0.08, 0.46, u)) * (0.35 + 0.65 * airFactor);
  let trailColA = mix(mix(ionSapphire, contrailPearl, rl_f(airFactor * (0.45 + 0.55 * sunlit))), amberPlasma, rl_f(lowerBoostA));
  accum = accum + trailColA * rl_f(coreA * wakeA * endFade * (0.26 + 0.22 * sunlit))
                + mix(amberPlasma, rl_vec3(rl_f(0.98), rl_f(0.99), rl_f(1.00)), rl_f(0.55)) * rl_f(shipGlintA * 0.72);

  // Secondary staggered high-altitude departure arc (slightly steeper orbital inclination).
  let progB = fract(animTimeS * 0.032 + phaseOffset + 0.53);
  let curveB = -0.04 - u * 0.04 + u * u * 0.18;
  let distB = abs(crossAz - curveB);
  let trailMaskB = 1.0 - smoothstep(0.0, 0.14, u - progB);
  let tailLoB = max(0.0, progB - 0.52);
  let tailHiB = max(tailLoB + 0.02, progB);
  let wakeB = smoothstep(tailLoB, tailHiB, u) * trailMaskB;
  let plumeWidthB = mix(0.0038, 0.013, airFactor * (0.25 + 0.75 * u));
  let coreB = 1.0 / (1.0 + (distB / plumeWidthB) * (distB / plumeWidthB) * 5.5);
  let headDistB = sqrt(distB * distB * 10.0 + (u - progB) * (u - progB) * 20.0);
  let shipGlintB = (1.0 / (1.0 + headDistB * headDistB * 240.0)) * smoothstep(0.04, 0.16, progB) * (1.0 - smoothstep(0.88, 0.99, progB));
  let lowerBoostB = (1.0 - smoothstep(0.06, 0.40, u)) * (0.30 + 0.70 * airFactor);
  let trailColB = mix(mix(ionSapphire, contrailPearl, rl_f(airFactor * (0.40 + 0.60 * sunlit))), amberPlasma, rl_f(lowerBoostB));
  accum = accum + trailColB * rl_f(coreB * wakeB * endFade * (0.20 + 0.18 * sunlit))
                + mix(ionSapphire, rl_vec3(rl_f(0.98), rl_f(0.99), rl_f(1.00)), rl_f(0.60)) * rl_f(shipGlintB * 0.58);

  return accum;
}

@fragment
fn fs_main(in: VsOut) -> @location(0) vec4<f32> {
  let rayLen = max(1e-5, length(in.rawRay));
  let ray = in.rawRay / rayLen;

  // 1. Fast elevation-band early-out strictly BEFORE textureLoad(depthTex).
  if (ray.z < rl.band.x || ray.z > rl.band.y) {
    return vec4<f32>(0.0);
  }

  // 2. Analytic O'Neill Option B barrel Window Strip early-out strictly BEFORE textureLoad(depthTex).
  var windowMask: f32 = 1.0;
  if (rl.band.w > 0.5) {
    windowMask = rl_oneill_window_mask(ray);
    if (windowMask <= 1e-4) {
      return vec4<f32>(0.0);
    }
  }

  // 3. Reversed-Z open-sky depth occlusion gate when hardware Early-Z is inactive.
  if (!RL_HW_DEPTH) {
    let dim = textureDimensions(depthTex);
    let px = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0, 0), vec2<i32>(dim) - vec2<i32>(1, 1));
    let sceneDepth = textureLoad(depthTex, px, 0);
    if (sceneDepth > 1e-6) {
      return vec4<f32>(0.0);
    }
  }

  let horizLen = sqrt(ray.x * ray.x + ray.y * ray.y);
  if (horizLen <= 1e-5) {
    return vec4<f32>(0.0);
  }
  let horizDir = vec2<f32>(ray.x / horizLen, ray.y / horizLen);

  let intensity = rl.params.x;
  let animTimeS = rl.params.y;
  let seedPhase = rl.params.z;
  let maxHdr = rl.params.w;
  let airFactor = rl.camUp.w;
  let sunlit = rl.band.z;
  let starR = select(1.0, min(rl.star.x, 64.0), rl.star.x >= 0.0);
  let starG = select(0.94, min(rl.star.y, 64.0), rl.star.y >= 0.0);
  let starB = select(0.86, min(rl.star.z, 64.0), rl.star.z >= 0.0);
  let starTint = rl_vec3(rl_f(starR), rl_f(starG), rl_f(starB));

  var col = eval_launch_corridor(
    horizDir,
    ray.z,
    rl.corridors.x,
    rl.corridors.y,
    fract(seedPhase * RL_INV_TWO_PI),
    animTimeS,
    airFactor,
    sunlit,
    starTint,
  );
  col = col + eval_launch_corridor(
    horizDir,
    ray.z,
    rl.corridors.z,
    rl.corridors.w,
    fract(seedPhase * RL_INV_TWO_PI + 0.37),
    animTimeS,
    airFactor,
    sunlit,
    starTint,
  );

  let outRgb = clampRimLaunchHdr(vec3<f32>(col) * (intensity * windowMask), maxHdr);
  return vec4<f32>(outRgb, 1.0);
}
