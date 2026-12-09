// WGSL for rendering Scheme C artificial light sources and their illumination on the arch
// (task light-artificial, design 02):
// - `axis-line`: luminous spine along the central axis with dark dead-segment gaps,
//   sputtering amber brownout segments, and volumetric glow.
// - `track-sun`: engineered inner guideway rail (with status beacons and dead-rail gaps)
//   plus a moving limb-darkened radiant disc + glow that dims to an ember over dead rails.
//
// All functions accept individual vec4<f32> uniform rows (Apple Metal 3 safe: avoids
// MTLCompiler internal error on array<vec4<f32>, 4>-by-value parameters).

export const SKY_ARTIFICIAL_WGSL: string = /* wgsl */ `
const SKY_ART_TWO_PI: f32 = 6.283185307179586;
const SKY_ART_INV_TWO_PI: f32 = 0.15915494309189535;
const SKY_ART_SEG_FEATHER: f32 = 0.1;
const SKY_ART_AXIS_LO: f32 = -0.35;
const SKY_ART_AXIS_HI: f32 = 0.45;
const SKY_ART_TRACK_LO: f32 = -0.15;
const SKY_ART_TRACK_HI: f32 = 0.65;
const SKY_ART_DEAD_RAIL_EMBER: f32 = 0.08;
const SKY_ART_AXIS_RADIUS: f32 = 0.72;

struct ArtificialSourceResult {
  col: vec3<f32>,
  glare: vec3<f32>,
  warmth: f32,
  sunCos: f32,
};

fn skyArtSafeAtan2(y: f32, x: f32) -> f32 {
  let ok = x * x + y * y > 1e-12;
  return select(0.0, atan2(y, select(1.0, x, ok)), ok);
}

fn skyArtSegValue(idx: u32, deadMask: u32, dimMask: u32, dimGain: f32) -> f32 {
  if (idx >= 32u) {
    return 1.0;
  }
  if (((deadMask >> idx) & 1u) != 0u) {
    return 0.0;
  }
  if (((dimMask >> idx) & 1u) != 0u) {
    return dimGain;
  }
  return 1.0;
}

fn skyArtSegHealth(
  sNorm: f32,
  segCountF: f32,
  deadMaskF: f32,
  dimMaskF: f32,
  dimGain: f32,
) -> f32 {
  if (deadMaskF < 0.5 && dimMaskF < 0.5) {
    return 1.0;
  }
  let segCount = max(u32(round(max(segCountF, 1.0))), 1u);
  let deadMask = u32(round(max(deadMaskF, 0.0)));
  let dimMask = u32(round(max(dimMaskF, 0.0)));
  let scaled = fract(sNorm) * f32(segCount);
  let idx = u32(max(floor(scaled), 0.0)) % segCount;
  let local = fract(scaled);
  let cur = skyArtSegValue(idx, deadMask, dimMask, dimGain);

  if (local < SKY_ART_SEG_FEATHER) {
    let prevIdx = (idx + segCount - 1u) % segCount;
    let prev = skyArtSegValue(prevIdx, deadMask, dimMask, dimGain);
    let t = smoothstep(0.0, 1.0, 0.5 + 0.5 * (local / SKY_ART_SEG_FEATHER));
    return prev + (cur - prev) * t;
  }
  if (local > 1.0 - SKY_ART_SEG_FEATHER) {
    let nextIdx = (idx + 1u) % segCount;
    let next = skyArtSegValue(nextIdx, deadMask, dimMask, dimGain);
    let t = smoothstep(0.0, 1.0, 0.5 + 0.5 * ((1.0 - local) / SKY_ART_SEG_FEATHER));
    return next + (cur - next) * t;
  }
  return cur;
}

fn skyArtLimb(rNorm: f32) -> f32 {
  let mu = sqrt(max(1.0 - rNorm * rNorm, 0.0));
  let om = 1.0 - mu;
  return max(0.2, 1.0 - 0.42 * om - 0.18 * om * om);
}

// Evaluates Scheme C artificial light on the arch surface (sNorm in [0, 1), uNorm in [-1, 1]).
// Bit-consistent with @arcward/light's artificialLightSampleAtVec4.
fn skyArtSurfaceLight(
  l0: vec4<f32>,
  l1: vec4<f32>,
  l2: vec4<f32>,
  l3: vec4<f32>,
  sNorm: f32,
  uNorm: f32,
) -> vec4<f32> {
  let nightFloor = l0.w;
  let artKind = l1.x;
  let dayPhase = l1.y;
  let q = l1.w;

  let globalFlicker = l2.x;
  let segCountF = max(l2.y, 1.0);
  let deadMaskF = l2.z;
  let dimMaskF = l2.w;
  let dimGain = l3.x;

  if (artKind < 0.5) {
    let cycle = smoothstep(SKY_ART_AXIS_LO, SKY_ART_AXIS_HI, -cos(SKY_ART_TWO_PI * dayPhase));
    if (cycle * globalFlicker <= 0.0) {
      return vec4<f32>(0.0, 1.0, 0.0, nightFloor);
    }
    let segHealth = skyArtSegHealth(sNorm, segCountF, deadMaskF, dimMaskF, dimGain);
    let sunVisible = clamp(cycle * segHealth * globalFlicker, 0.0, 1.0);
    let invSeg = 1.0 / segCountF;
    let nLeft = skyArtSegHealth(fract(sNorm - invSeg), segCountF, deadMaskF, dimMaskF, dimGain);
    let nRight = skyArtSegHealth(fract(sNorm + invSeg), segCountF, deadMaskF, dimMaskF, dimGain);
    let spill = (nLeft + nRight) * 0.5 * cycle * globalFlicker;
    let skyLight = nightFloor + (1.0 - nightFloor) * clamp(0.85 * sunVisible + 0.15 * spill, 0.0, 1.0);
    return vec4<f32>(0.0, 1.0, sunVisible, skyLight);
  }

  let localFrac = fract(dayPhase - sNorm);
  let delta = (localFrac - 0.5) * SKY_ART_TWO_PI;
  let uOverR = uNorm * l0.z;
  let cosD = cos(delta);
  let vx = q * sin(delta);
  let vy = -uOverR;
  let vz = 1.0 - q * cosD;
  let dVec = vec3<f32>(vx, vy, vz);
  let dLen = length(dVec);
  let dNorm = select(vec3<f32>(0.0, 0.0, 1.0), dVec / max(dLen, 1e-6), dLen > 1e-6);

  let beam = smoothstep(SKY_ART_TRACK_LO, SKY_ART_TRACK_HI, cosD);
  let sunSNorm = fract(dayPhase + 0.5);
  let rawRailHealth = skyArtSegHealth(sunSNorm, segCountF, deadMaskF, dimMaskF, dimGain);
  let railHealth = SKY_ART_DEAD_RAIL_EMBER + (1.0 - SKY_ART_DEAD_RAIL_EMBER) * rawRailHealth;
  let sunVisible = clamp(beam * railHealth * globalFlicker, 0.0, 1.0);
  let tw = smoothstep(-0.35, 0.35, cosD) * railHealth * globalFlicker;
  let skyLight = nightFloor + (1.0 - nightFloor) * clamp(0.75 * sunVisible + 0.25 * tw, 0.0, 1.0);
  return vec4<f32>(dNorm.x, dNorm.z, sunVisible, skyLight);
}

fn evalAxisLineCore(
  dir: vec3<f32>,
  rc: f32,
  u0OverR: f32,
  camSNorm: f32,
  tEnd: f32,
  surfaceCov: f32,
  pixAng: f32,
  starCol: vec3<f32>,
  masterBright: f32,
  duskFrac: f32,
  warmth: f32,
  segCountF: f32,
  deadMaskF: f32,
  dimMaskF: f32,
  dimGain: f32,
  baseCol: vec3<f32>,
) -> ArtificialSourceResult {
  var col = baseCol;
  var glare = vec3<f32>(0.0);
  let a = dir.x * dir.x + dir.z * dir.z;
  let b = rc * dir.z;
  if (b > 0.0 && a > 1e-12) {
    let qSpine = SKY_ART_AXIS_RADIUS;
    let cSpine = rc * rc - qSpine * qSpine;
    let dSpine = b * b - a * cSpine;
    if (dSpine > 0.0) {
      let sd = sqrt(dSpine);
      let tNear = (b - sd) / a;
      if (tNear > 0.0 && tNear < tEnd) {
        let distTube = abs(u0OverR + tNear * dir.y);
        // Outside +/-0.85 R the core is empty and halo exp(-0.85 / 0.065) < 2e-6: skip atan2 & segment checks.
        if (distTube < 0.85) {
          let limbFade = smoothstep(0.0, 0.22, sd / qSpine);
          let tubeRad = max(0.0045, pixAng * tNear * 1.25);
          let coreOuter = tubeRad * 1.45;
          // Skip atan2 + segment health across the outer glow band whenever the axis-line is off.
          if (masterBright * limbFade > 1e-5 || distTube < coreOuter) {
            let rpx = tNear * dir.x;
            let rpz = tNear * dir.z - rc;
            let th = skyArtSafeAtan2(rpx, -rpz);
            let sSeg = fract(camSNorm + th * SKY_ART_INV_TWO_PI);
            let segHealth = skyArtSegHealth(sSeg, segCountF, deadMaskF, dimMaskF, dimGain);

            let coreCov = (1.0 - smoothstep(tubeRad * 0.55, coreOuter, distTube)) * limbFade;
            let segBright = masterBright * segHealth * limbFade;

            let brownout = clamp(1.0 - segHealth, 0.0, 1.0);
            let emitTint = mix(starCol, vec3<f32>(1.0, 0.52, 0.18), brownout * 0.72 + duskFrac * 0.35);
            if (coreCov > 0.001) {
              let housingCol = vec3<f32>(0.014, 0.017, 0.022) * (0.4 + 0.6 * masterBright);
              let liveCol = mix(emitTint, vec3<f32>(1.0, 0.99, 0.97), 0.45 * segBright) * (35.0 * segBright);
              let tubeCol = mix(housingCol, liveCol, smoothstep(0.01, 0.12, segBright));
              col = mix(col, tubeCol, coreCov * (1.0 - surfaceCov * 0.18));
            }

            if (segBright > 1e-5) {
              let nearGlow = select(0.0, exp(-distTube / 0.018) * 0.46, distTube < 0.32);
              let halo = nearGlow + exp(-distTube / 0.065) * 0.08;
              glare = emitTint * halo * segBright;
            }
          }
        }
      }
    }
  }
  return ArtificialSourceResult(col, glare, warmth, clamp(dir.z, 0.0, 1.0));
}

fn evalTrackSunCore(
  dir: vec3<f32>,
  rc: f32,
  u0OverR: f32,
  camSNorm: f32,
  tEnd: f32,
  pixAng: f32,
  starCol: vec3<f32>,
  sunDir: vec3<f32>,
  sunDist: f32,
  effAlpha: f32,
  sunPower: f32,
  rawRailHealth: f32,
  warmth: f32,
  discTint: vec3<f32>,
  coneEdge: f32,
  q: f32,
  globalFlicker: f32,
  segCountF: f32,
  deadMaskF: f32,
  dimMaskF: f32,
  dimGain: f32,
  baseCol: vec3<f32>,
) -> ArtificialSourceResult {
  var col = baseCol;
  var glare = vec3<f32>(0.0);
  let cosStar = clamp(dot(dir, sunDir), -1.0, 1.0);

  // 1. Subtle engineered inner track guideway ring at radius q * R (in front of far arch).
  let a = dir.x * dir.x + dir.z * dir.z;
  let b = rc * dir.z;
  if (q > 0.0 && a > 1e-12) {
    let cTrack = rc * rc - q * q;
    let dTrack = b * b - a * cTrack;
    if (dTrack > 0.0) {
      let sd = sqrt(dTrack);
      let tHits = vec2<f32>((b - sd) / a, (b + sd) / a);
      for (var k = 0; k < 2; k = k + 1) {
        let tRail = select(tHits.y, tHits.x, k == 0);
        if (tRail > 0.0 && tRail < tEnd) {
          let rpY = abs(u0OverR + tRail * dir.y);
          let railHalfW = max(0.0022, pixAng * tRail * 0.9);
          let outerEdge = railHalfW * 1.6;
          if (rpY < outerEdge) {
            let railCov = 1.0 - smoothstep(railHalfW * 0.5, outerEdge, rpY);
            if (railCov > 0.001) {
              let rpx = tRail * dir.x;
              let rpz = tRail * dir.z - rc;
              let th = skyArtSafeAtan2(rpx, -rpz);
              let sRail = fract(camSNorm + th * SKY_ART_INV_TWO_PI);
              let rHealth = skyArtSegHealth(sRail, segCountF, deadMaskF, dimMaskF, dimGain);
              let railDark = vec3<f32>(0.018, 0.022, 0.03);
              let beacon = starCol * (0.14 * rHealth * globalFlicker);
              col = mix(col, railDark + beacon, railCov * 0.72);
            }
          }
        }
      }
    }
  }

  // 2. Moving track-sun disc (visible whenever closer than any ring/wall hit).
  let safeEffAlpha = max(effAlpha, 1e-5);
  let discOuter = safeEffAlpha + pixAng * 0.9;
  if (sunDist < tEnd && (sunPower > 1e-5 || cosStar > 0.985 || discOuter > 0.17)) {
    let ang = acos(cosStar);
    var gCore: f32 = 0.0;
    if (ang < coneEdge) {
      if (ang < discOuter) {
        let discCov = 1.0 - smoothstep(safeEffAlpha - pixAng * 0.9, discOuter, ang);
        if (discCov > 0.0) {
          let rNorm = clamp(ang / safeEffAlpha, 0.0, 1.0);
          let ld = skyArtLimb(rNorm);
          let shroudCol = vec3<f32>(0.014, 0.017, 0.022);
          let emitCol = mix(discTint, vec3<f32>(1.0), 0.45 * ld * rawRailHealth) * (36.0 * sunPower * ld);
          let coreCol = mix(shroudCol, emitCol, smoothstep(0.0, 0.04, sunPower));
          col = mix(col, coreCol, discCov);
        }
      }
      if (sunPower > 1e-5) {
        gCore = exp(-(ang * ang) / (safeEffAlpha * safeEffAlpha * 24.0)) * 1.9;
      }
    }
    if (sunPower > 1e-5) {
      let gTail = 0.014 / (ang + 0.014);
      glare = discTint * (gCore + gTail * 0.65) * sunPower;
    }
  }

  return ArtificialSourceResult(col, glare, warmth, cosStar);
}

// Fast SkyPass entry point accepting CPU-precomputed per-frame lighting & sun constants.
fn evalArtificialSourcePrecomputed(
  dir: vec3<f32>,
  rc: f32,
  u0OverR: f32,
  camSNorm: f32,
  tEnd: f32,
  surfaceCov: f32,
  pixAng: f32,
  starCol: vec3<f32>,
  sunDir: vec3<f32>,
  sunDist: f32,
  effAlpha: f32,
  coneEdge: f32,
  warmth: f32,
  masterBrightOrSunPower: f32,
  duskFracOrRawRailHealth: f32,
  l1: vec4<f32>,
  l2: vec4<f32>,
  l3: vec4<f32>,
  baseCol: vec3<f32>,
) -> ArtificialSourceResult {
  let artKind = l1.x;
  let q = max(l1.w, 0.0);
  let globalFlicker = l2.x;
  let segCountF = max(l2.y, 1.0);
  let deadMaskF = l2.z;
  let dimMaskF = l2.w;
  let dimGain = l3.x;

  if (artKind < 0.5) {
    return evalAxisLineCore(
      dir, rc, u0OverR, camSNorm, tEnd, surfaceCov, pixAng, starCol,
      masterBrightOrSunPower, duskFracOrRawRailHealth, warmth,
      segCountF, deadMaskF, dimMaskF, dimGain, baseCol,
    );
  }

  let emberShift = 1.0 - duskFracOrRawRailHealth;
  let discTint = mix(starCol, vec3<f32>(1.0, 0.36, 0.12), emberShift * 0.8);
  return evalTrackSunCore(
    dir, rc, u0OverR, camSNorm, tEnd, pixAng, starCol,
    sunDir, sunDist, effAlpha, masterBrightOrSunPower, duskFracOrRawRailHealth,
    warmth, discTint, coneEdge, q, globalFlicker, segCountF, deadMaskF, dimMaskF, dimGain, baseCol,
  );
}

// Draws the visible artificial light source (compat wrapper computing frame constants inline).
fn evalArtificialSource(
  dir: vec3<f32>,
  rc: f32,
  u0OverR: f32,
  _halfWOverR: f32,
  camSNorm: f32,
  tEnd: f32,
  surfaceCov: f32,
  pixAng: f32,
  starCol: vec3<f32>,
  starAlpha: f32,
  _l0: vec4<f32>,
  l1: vec4<f32>,
  l2: vec4<f32>,
  l3: vec4<f32>,
  baseCol: vec3<f32>,
) -> ArtificialSourceResult {
  let artKind = l1.x;
  let dayPhase = l1.y;
  let q = max(l1.w, 0.0);
  let globalFlicker = l2.x;
  let segCountF = max(l2.y, 1.0);
  let deadMaskF = l2.z;
  let dimMaskF = l2.w;
  let dimGain = l3.x;

  if (artKind < 0.5) {
    let cycle = smoothstep(SKY_ART_AXIS_LO, SKY_ART_AXIS_HI, -cos(SKY_ART_TWO_PI * dayPhase));
    let masterBright = clamp(cycle * globalFlicker, 0.0, 1.0);
    let duskFrac = 4.0 * cycle * (1.0 - cycle);
    let warmth = duskFrac * 0.55 * smoothstep(0.0, 0.05, masterBright);
    return evalAxisLineCore(
      dir, rc, u0OverR, camSNorm, tEnd, surfaceCov, pixAng, starCol,
      masterBright, duskFrac, warmth, segCountF, deadMaskF, dimMaskF, dimGain, baseCol,
    );
  }

  let localFrac = fract(dayPhase - camSNorm);
  let delta = (localFrac - 0.5) * SKY_ART_TWO_PI;
  let toSun = vec3<f32>(q * sin(delta), -u0OverR, rc - q * cos(delta));
  let sunDist = length(toSun);
  let sunDir = toSun / max(sunDist, 1e-5);
  let cosD = cos(delta);
  let beam = smoothstep(SKY_ART_TRACK_LO, SKY_ART_TRACK_HI, cosD);
  let sunSNorm = fract(dayPhase + 0.5);
  let rawRailHealth = skyArtSegHealth(sunSNorm, segCountF, deadMaskF, dimMaskF, dimGain);
  let railHealth = SKY_ART_DEAD_RAIL_EMBER + (1.0 - SKY_ART_DEAD_RAIL_EMBER) * rawRailHealth;
  let sunPower = clamp(beam * railHealth * globalFlicker, 0.0, 1.0);
  let lowAngle = 1.0 - smoothstep(0.15, 0.75, max(sunDir.z, 0.0));
  let warmth = clamp((lowAngle * 0.5 + (1.0 - rawRailHealth) * 0.45) * smoothstep(0.0, 0.25, sunPower), 0.0, 0.85);
  let effAlpha = clamp((starAlpha * 1.6) / max(sunDist, 0.08), 0.0045, 0.11);
  let discTint = mix(starCol, vec3<f32>(1.0, 0.36, 0.12), (1.0 - rawRailHealth) * 0.8);
  let coneEdge = max(effAlpha * 18.0 + pixAng * 2.0, 0.08);

  return evalTrackSunCore(
    dir, rc, u0OverR, camSNorm, tEnd, pixAng, starCol,
    sunDir, sunDist, effAlpha, sunPower, rawRailHealth, warmth, discTint, coneEdge,
    q, globalFlicker, segCountF, deadMaskF, dimMaskF, dimGain, baseCol,
  );
}
`;
