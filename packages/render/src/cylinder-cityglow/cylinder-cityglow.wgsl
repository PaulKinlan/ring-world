// O'Neill Interior Nocturnal Opposite-Strip City Glow & Axial-Hub Navigation Beacons (`?flags=cylinder-cityglow`).
// Prepended with optional float16 precision alias + FRAME_UNIFORMS_WGSL in pass.ts.
// 1. Warm amber atmospheric settlement glow hovering over curved opposite land strips
//    (strictly masked to exact 0 across Option B glass window strips so deep-space stars stay crisp).
// 2. Analytic zero-G axial spine & end-cap hub docking navigation beacons (alternating warm-amber / cool-cyan),
//    strictly truncated by reversed-Z sceneDepth so foreground hills & trees occlude with 0 bleed.
// Zero extra textures, zero exponential power calls, zero fragment derivatives,
// WCAG-calm 0.24 HDR additive cap, and exact 0-byte reducedMotion freeze.

const CG_INV_TWO_PI: f32 = 0.15915494309;
const CG_LOG2E: f32 = 1.4426950408889634;

struct CylinderCityglowUniforms {
  // xyz: camFwd, w: tanHalfY
  camFwd: vec4<f32>,
  // xyz: camRight, w: tanHalfX
  camRight: vec4<f32>,
  // xyz: camUp, w: nearOverR
  camUp: vec4<f32>,
  // x: rc (1 - h/R), y: cCyl (eh*(2-eh)), z: u0Norm, w: halfWOverR
  cyl0: vec4<f32>,
  // x: rOverHalfW, y: camSNorm, z: bandPairs (0=Option A, >=1=Option B), w: strength
  cyl1: vec4<f32>,
  // rgb: warm amber settlement glow color, a: maxHdr (0.24)
  cityCol: vec4<f32>,
  // rgb: cool cyan docking beacon color, a: airFactor
  beaconCol: vec4<f32>,
  // x: animTimeS (0 when reducedMotion), y: seedPhase, z: reducedMotionFlag, w: daylight
  anim0: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> cg: CylinderCityglowUniforms;
@group(0) @binding(2) var depthTex: texture_depth_2d;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) rawDir: vec3<f32>,
};

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> VOut {
  let p = vec2<f32>(f32((vid << 1u) & 2u), f32(vid & 2u));
  let ndc = p * 2.0 - 1.0;
  var out: VOut;
  out.pos = vec4<f32>(ndc, 0.0, 1.0);
  out.rawDir =
    cg.camFwd.xyz +
    cg.camRight.xyz * (ndc.x * cg.camRight.w) +
    cg.camUp.xyz * (ndc.y * cg.camFwd.w);
  return out;
}

// Strict Option B land-strip mask: 1 on interior of land strips (ph in 0.065..0.435),
// exact 0 across all transparent window strips (ph in [0.5, 1.0)) so stars stay crisp through glass.
fn cgLandMask(sNorm: f32, bandPairs: f32) -> f32 {
  if (bandPairs < 0.5) {
    return 1.0;
  }
  let ph = fract(sNorm * bandPairs);
  return smoothstep(0.015, 0.065, ph) * (1.0 - smoothstep(0.435, 0.485, ph));
}

struct CylHit {
  tHull: f32,
  tCap: f32,
  tMax: f32,
  a: f32,
  b: f32,
  hitCap: bool,
};

// Exact analytic ray intersection with the closed cylinder barrel (tHull) and end-caps (tCap) in units of R/len(dir).
fn cgCylinderHit(dir: vec3<f32>) -> CylHit {
  let rc = cg.cyl0.x;
  let cCyl = cg.cyl0.y;
  let u0Norm = cg.cyl0.z;
  let halfWOverR = cg.cyl0.w;

  let a = dir.x * dir.x + dir.z * dir.z;
  let b = rc * dir.z;
  var tHull: f32 = 1e6;
  if (a > 1e-8) {
    let disc = max(b * b + a * cCyl, 0.0);
    let sq = sqrt(disc);
    if (cCyl >= 0.0) {
      let t = select(cCyl / max(sq - b, 1e-12), (b + sq) / a, b >= 0.0);
      if (t > 0.0) {
        tHull = t;
      }
    } else if (b > 0.0) {
      let t = (-cCyl) / max(b + sq, 1e-12);
      if (t > 0.0) {
        tHull = t;
      }
    }
  }

  var tCap: f32 = 1e6;
  if (abs(dir.y) > 1e-6 && abs(u0Norm) <= 1.0) {
    let outSign = select(-1.0, 1.0, dir.y > 0.0);
    let t = ((outSign - u0Norm) * halfWOverR) / dir.y;
    if (t > 0.0) {
      tCap = t;
    }
  }

  let hitCap = tCap < tHull;
  let tMax = min(tHull, tCap);
  return CylHit(tHull, tCap, tMax, a, b, hitCap);
}

// IEEE-754 NaN/+Inf-safe hue-preserving f32 HDR cap (avoids Metal 3 f16 min NaN & hue skew).
fn clampCityglowHdr(rgb: vec3<f32>, maxHdr: f32) -> vec3<f32> {
  let safeMax = select(0.24, clamp(maxHdr, 0.0, 64.0), maxHdr >= 0.0 && maxHdr <= 1e20);
  let finite = min(select(vec3<f32>(0.0), rgb, rgb >= vec3<f32>(0.0)), vec3<f32>(1e20));
  let peak = max(finite.r, max(finite.g, finite.b));
  if (peak > safeMax && peak > 1e-6) {
    return finite * (safeMax / peak);
  }
  return finite;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let strength = clamp(select(0.0, cg.cyl1.w, cg.cyl1.w >= 0.0), 0.0, 64.0);
  if (strength <= 1e-4) {
    return vec4<f32>(0.0);
  }

  // Evaluate analytic cylinder ray hit directly in unnormalized rawDir space (scale-invariant intersections).
  let dir = in.rawDir;
  let dirLen2 = dot(dir, dir);
  if (dirLen2 <= 1e-12) {
    return vec4<f32>(0.0);
  }
  let dirLen = sqrt(dirLen2);
  let hitRaw = cgCylinderHit(dir);
  let hit = CylHit(
    hitRaw.tHull * dirLen,
    hitRaw.tCap * dirLen,
    clamp(hitRaw.tMax * dirLen, 0.0, 16.0),
    hitRaw.a,
    hitRaw.b,
    hitRaw.hitCap,
  );
  if (hit.tMax <= 0.002) {
    return vec4<f32>(0.0);
  }

  // Reversed-Z depth occlusion: foreground hills & structures truncate the ray cleanly with 0 bleed.
  let depthDimsI = vec2<i32>(textureDimensions(depthTex, 0));
  var tEnd = hit.tMax;
  var hasDepth = false;
  if (depthDimsI.x > 0 && depthDimsI.y > 0) {
    let px = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0), depthDimsI - vec2<i32>(1));
    let sceneDepth = textureLoad(depthTex, px, 0);
    if (sceneDepth > 1e-6) {
      hasDepth = true;
      let cosView = max(dot(dir, cg.camFwd.xyz) / dirLen, 0.15);
      let tScene = cg.camUp.w / (sceneDepth * cosView);
      tEnd = min(tEnd, tScene);
    }
  }
  if (tEnd <= 0.005) {
    return vec4<f32>(0.0);
  }

  let rc = cg.cyl0.x;
  let u0Norm = cg.cyl0.z;
  let halfWOverR = cg.cyl0.w;
  let rOverHalfW = cg.cyl1.x;
  let camSNorm = cg.cyl1.y;
  let bandPairs = cg.cyl1.z;
  let animT = cg.anim0.x;
  let phase = cg.anim0.y;
  let airFactor = cg.beaconCol.a;

  let mayHull = !hit.hitCap && hit.tHull > 0.22 && hit.tHull < 14.0 && (!hasDepth || tEnd >= hit.tHull * 0.72);
  let a = hitRaw.a;
  let xRc = dir.x * rc;
  let mayAxis = a > 1e-7 && hitRaw.b > (0.04 / dirLen) * a && xRc * xRc < 0.0196 * a;
  let mayCap = hit.hitCap && hit.tCap > 0.06 && (!hasDepth || tEnd >= hit.tCap * 0.95);
  if (!mayHull && !mayAxis && !mayCap) {
    return vec4<f32>(0.0);
  }

  var accum = cg_vec3(0.0, 0.0, 0.0);
  let citySafe = clamp(
    select(vec3<f32>(0.0), cg.cityCol.rgb, cg.cityCol.rgb >= vec3<f32>(0.0)),
    vec3<f32>(0.0),
    vec3<f32>(64.0),
  );
  let beaconSafe = clamp(
    select(vec3<f32>(0.0), cg.beaconCol.rgb, cg.beaconCol.rgb >= vec3<f32>(0.0)),
    vec3<f32>(0.0),
    vec3<f32>(64.0),
  );
  let warmAmber = cg_vec3(cg_f(citySafe.x), cg_f(citySafe.y), cg_f(citySafe.z));
  let coolCyan = cg_vec3(cg_f(beaconSafe.x), cg_f(beaconSafe.y), cg_f(beaconSafe.z));

  // -------------------------------------------------------------------------
  // 1. Warm Amber Opposite-Strip Atmospheric City-Light Glow
  //    Strictly masked to exact 0 inside Option B glass window strips!
  // -------------------------------------------------------------------------
  if (mayHull) {
    let qx = hitRaw.tHull * dir.x;
    let qz = hitRaw.tHull * dir.z - rc;
    let phi = atan2(qx, -qz);
    let sNorm = fract(camSNorm + phi * CG_INV_TWO_PI);
    let landMask = cgLandMask(sNorm, bandPairs);

    if (landMask > 1e-4) {
      let uHull = u0Norm + hitRaw.tHull * dir.y * rOverHalfW;
      let capFade = 1.0 - smoothstep(0.84, 0.98, abs(uHull));
      let distFade = smoothstep(0.24, 0.75, hit.tHull) * (1.0 - smoothstep(6.0, 12.5, hit.tHull));

      // Seamless integer-harmonic settlement nodes & luminous urban avenues across the curved opposite strip.
      let angleS = sNorm * 6.2831853;
      let clusterA =
        cg_f(0.5 + 0.5 * sin(angleS * 6.0 + phase) * cos(uHull * 11.0 - phase * 0.6));
      let clusterB =
        cg_f(0.5 + 0.5 * cos(angleS * 12.0 - uHull * 7.0 + phase * 1.3) * sin(uHull * 19.0 + phase));
      let avenue = cg_f(0.5 + 0.5 * cos(angleS * 18.0 + sin(uHull * 5.0 + phase) * 0.8));

      let cityCore = smoothstep(cg_f(0.56), cg_f(0.88), clusterA * cg_f(0.65) + clusterB * cg_f(0.35));
      let cityHaze =
        smoothstep(cg_f(0.32), cg_f(0.78), clusterA * cg_f(0.7) + avenue * cg_f(0.3)) *
        cg_f(0.34 + 0.24 * airFactor);
      let glowWeight =
        cg_f(landMask * capFade * distFade) * (cityCore * cg_f(0.52) + cityHaze * cg_f(0.48));

      accum += warmAmber * (glowWeight * cg_f(0.58));
    }
  }

  // -------------------------------------------------------------------------
  // 2. Analytic Zero-G Axial Spine Navigation Beacons (h = R, qx = 0, qz = 0)
  //    Strictly occluded when foreground terrain sits in front (tAxis < tEnd).
  // -------------------------------------------------------------------------
  if (mayAxis) {
    let tAxisRaw = hitRaw.b / a;
    let tAxis = tAxisRaw * dirLen;
    if (tAxis < tEnd) {
      let uAxis = u0Norm + tAxisRaw * dir.y * rOverHalfW;
      if (abs(uAxis) < 0.96) {
        let dAxis2 = (xRc * xRc) / a;
        let uScaled = uAxis * 7.5;
        let nodeIdx = floor(uScaled + 0.5);
        let duNorm = (uScaled - nodeIdx) / 7.5;
        let duR = duNorm * halfWOverR;
        let d2 = dAxis2 + duR * duR;
        let axisFade = cg_f((1.0 - smoothstep(0.86, 0.96, abs(uAxis))) * smoothstep(0.05, 0.18, tAxis));
        let spineGuide = exp2(-cg_f(min(dAxis2 * (1600.0 * CG_LOG2E), 40.0))) * cg_f(0.055);
        accum += coolCyan * (spineGuide * axisFade);

        if (d2 < 0.08) {
          // Delicate twinkling point core + atmospheric haze (clamp exponents in f32 before cg_f cast to avoid f16 >65504 overflow).
          let pulse = cg_f(0.76 + 0.24 * sin(animT * 1.15 + nodeIdx * 1.73 + phase));
          let d2LogF = d2 * CG_LOG2E;
          let beaconCore = exp2(-cg_f(min(d2LogF * 4800.0, 40.0)));
          let beaconHaze = exp2(-cg_f(min(d2LogF * 360.0, 40.0))) * cg_f(0.18 + 0.14 * airFactor);

          let isCyan = fract(nodeIdx * 0.5) > 0.25;
          let bCol = select(warmAmber, coolCyan, isCyan);
          accum += bCol * ((beaconCore * cg_f(0.95) + beaconHaze) * pulse * axisFade);
        }
      }
    }
  }

  // -------------------------------------------------------------------------
  // 3. End-Cap Zero-G Docking Hub Beacons (u = +/-W/2, rho ~ 0.06 R)
  // -------------------------------------------------------------------------
  if (mayCap) {
    let qx = hitRaw.tCap * dir.x;
    let qz = hitRaw.tCap * dir.z - rc;
    let rho2 = qx * qx + qz * qz;
    if (rho2 < 0.024) {
      let rho = sqrt(max(rho2, 1e-8));
      let hubPulse = cg_f(0.80 + 0.20 * sin(animT * 0.95 + phase));
      // Central zero-G airlock beacon (clamp exponents in f32 before cg_f cast).
      let centerCore = exp2(-cg_f(min(rho2 * (2400.0 * CG_LOG2E), 40.0))) * cg_f(0.75);
      // 6 radial docking-ring approach beacons at rho = 0.075 R
      let ringD = rho - 0.075;
      let az = atan2(qz, qx);
      let spoke = cg_f(0.5) + cg_f(0.5) * cos(cg_f(az * 6.0));
      let spokeSharp = smoothstep(cg_f(0.75), cg_f(0.98), spoke);
      let ringBeacons =
        exp2(-cg_f(min(ringD * ringD * (2200.0 * CG_LOG2E), 40.0))) *
        (cg_f(0.16) + cg_f(0.68) * spokeSharp);

      accum += warmAmber * (centerCore * hubPulse);
      accum += coolCyan * (ringBeacons * hubPulse);
    }
  }

  let finalRgb = clampCityglowHdr(vec3<f32>(accum) * strength, cg.cityCol.a);
  return vec4<f32>(finalRgb, 0.0);
}
