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

fn skyArtSegValue(idx: u32, deadMask: u32, dimMask: u32, dimGain: f32) -> f32 {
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
  let segCount = max(u32(round(segCountF)), 1u);
  let deadMask = u32(round(max(deadMaskF, 0.0)));
  let dimMask = u32(round(max(dimMaskF, 0.0)));
  let scaled = fract(sNorm) * f32(segCount);
  let idx = u32(floor(scaled)) % segCount;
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
  // Returns (sunDirLocal.x, sunDirLocal.z, sunVisible, skyLight) packed for lightweight arch shading.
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
  let vx = q * sin(delta);
  let vy = -uOverR;
  let vz = 1.0 - q * cos(delta);
  let dNorm = normalize(vec3<f32>(vx, vy, vz));

  let cosD = cos(delta);
  let beam = smoothstep(SKY_ART_TRACK_LO, SKY_ART_TRACK_HI, cosD);
  let sunSNorm = fract(dayPhase + 0.5);
  let rawRailHealth = skyArtSegHealth(sunSNorm, segCountF, deadMaskF, dimMaskF, dimGain);
  let railHealth = SKY_ART_DEAD_RAIL_EMBER + (1.0 - SKY_ART_DEAD_RAIL_EMBER) * rawRailHealth;
  let sunVisible = clamp(beam * railHealth * globalFlicker, 0.0, 1.0);
  let tw = smoothstep(-0.35, 0.35, cosD) * railHealth * globalFlicker;
  let skyLight = nightFloor + (1.0 - nightFloor) * clamp(0.75 * sunVisible + 0.25 * tw, 0.0, 1.0);
  return vec4<f32>(dNorm.x, dNorm.z, sunVisible, skyLight);
}

// Draws the visible artificial light source (glowing segmented spine with dead-segment gaps
// aligned to circumferential sNorm outages, or moving track sun riding an inner guideway rail)
// composited over baseCol.
fn evalArtificialSource(
  dir: vec3<f32>,
  rc: f32,
  u0OverR: f32,
  halfWOverR: f32,
  camSNorm: f32,
  tEnd: f32,
  surfaceCov: f32,
  pixAng: f32,
  starCol: vec3<f32>,
  starAlpha: f32,
  l0: vec4<f32>,
  l1: vec4<f32>,
  l2: vec4<f32>,
  l3: vec4<f32>,
  baseCol: vec3<f32>,
) -> ArtificialSourceResult {
  var col = baseCol;
  var glare = vec3<f32>(0.0);
  var warmth: f32 = 0.0;
  var sunCos: f32 = clamp(dir.z, 0.0, 1.0);

  let artKind = l1.x;
  let dayPhase = l1.y;
  let q = max(l1.w, 0.0);

  let globalFlicker = l2.x;
  let segCountF = max(l2.y, 1.0);
  let deadMaskF = l2.z;
  let dimMaskF = l2.w;
  let dimGain = l3.x;

  let a = dir.x * dir.x + dir.z * dir.z;
  let b = rc * dir.z;

  if (artKind < 0.5) {
    // --- Axis-line: concentric segmented luminous spine at radius SKY_ART_AXIS_RADIUS (Y = 0) ---
    // Outage segments are indexed by circumferential sNorm, matching artificialLightInto and
    // skyArtSurfaceLight so visible dead gaps align 1-to-1 with dark regions on ground and arch.
    let cycle = smoothstep(SKY_ART_AXIS_LO, SKY_ART_AXIS_HI, -cos(SKY_ART_TWO_PI * dayPhase));
    let masterBright = clamp(cycle * globalFlicker, 0.0, 1.0);
    // Warm tint shift during dusk/dawn dimming (0 when dead or midnight).
    let duskFrac = 4.0 * cycle * (1.0 - cycle);
    warmth = duskFrac * 0.55 * smoothstep(0.0, 0.05, masterBright);

    if (b > 0.0 && a > 1e-12) {
      let qSpine = SKY_ART_AXIS_RADIUS;
      let cSpine = rc * rc - qSpine * qSpine;
      let dSpine = b * b - a * cSpine;
      if (dSpine > 0.0) {
        // Near intersection is always the outward-facing (ring-facing) side of the spine.
        let tNear = (b - sqrt(dSpine)) / a;
        if (tNear > 0.0 && tNear < tEnd) {
          let rp = vec3<f32>(tNear * dir.x, u0OverR + tNear * dir.y, tNear * dir.z - rc);
          let th = atan2(rp.x, -rp.z);
          let sSeg = fract(camSNorm + th * SKY_ART_INV_TWO_PI);
          let segHealth = skyArtSegHealth(sSeg, segCountF, deadMaskF, dimMaskF, dimGain);

          let distTube = abs(rp.y);
          let tubeRad = max(0.0045, pixAng * tNear * 1.25);
          let coreCov = 1.0 - smoothstep(tubeRad * 0.55, tubeRad * 1.45, distTube);
          let segBright = masterBright * segHealth;

          // Brownout segments shift warm amber; dead/unlit segments show dark metallic spine housing.
          let brownout = clamp(1.0 - segHealth, 0.0, 1.0);
          let emitTint = mix(starCol, vec3<f32>(1.0, 0.52, 0.18), brownout * 0.72 + duskFrac * 0.35);
          let housingCol = vec3<f32>(0.014, 0.017, 0.022) * (0.4 + 0.6 * masterBright);
          let liveCol = mix(emitTint, vec3<f32>(1.0, 0.99, 0.97), 0.45 * segBright) * (35.0 * segBright);
          let tubeCol = mix(housingCol, liveCol, smoothstep(0.01, 0.12, segBright));

          col = mix(col, tubeCol, coreCov * (1.0 - surfaceCov * 0.18));

          // Soft volumetric spine glow, absent over dead gaps, midnight, or condition = 0.
          let halo = exp(-distTube / 0.024) * 0.44 + exp(-distTube / 0.095) * 0.08;
          glare = emitTint * halo * segBright;
        }
      } else {
        // Continuous outer halo just past the tangent limb of the spine.
        let tTang = b / a;
        if (tTang > 0.0 && tTang < tEnd) {
          let rClosest = sqrt(max(rc * rc - (b * b) / a, 0.0));
          let distR = max(rClosest - qSpine, 0.0);
          let distY = abs(u0OverR + tTang * dir.y);
          let distLimb = length(vec2<f32>(distR, distY));
          let rp = vec3<f32>(tTang * dir.x, 0.0, tTang * dir.z - rc);
          let th = atan2(rp.x, -rp.z);
          let sSeg = fract(camSNorm + th * SKY_ART_INV_TWO_PI);
          let segHealth = skyArtSegHealth(sSeg, segCountF, deadMaskF, dimMaskF, dimGain);
          let segBright = masterBright * segHealth;
          let brownout = clamp(1.0 - segHealth, 0.0, 1.0);
          let emitTint = mix(starCol, vec3<f32>(1.0, 0.52, 0.18), brownout * 0.72 + duskFrac * 0.35);
          let halo = exp(-distLimb / 0.024) * 0.44 + exp(-distLimb / 0.095) * 0.08;
          glare = emitTint * halo * segBright;
        }
      }
    }
    return ArtificialSourceResult(col, glare, warmth, sunCos);
  }

  // --- Track-sun: moving radiant orb on inner guideway rail at radius q * R ---
  let localFrac = fract(dayPhase - camSNorm);
  let delta = (localFrac - 0.5) * SKY_ART_TWO_PI;
  let toSun = vec3<f32>(q * sin(delta), -u0OverR, rc - q * cos(delta));
  let sunDist = length(toSun);
  let sunDir = toSun / max(sunDist, 1e-5);
  let cosStar = clamp(dot(dir, sunDir), -1.0, 1.0);
  sunCos = cosStar;
  let ang = acos(cosStar);

  let cosD = cos(delta);
  let beam = smoothstep(SKY_ART_TRACK_LO, SKY_ART_TRACK_HI, cosD);
  let sunSNorm = fract(dayPhase + 0.5);
  let rawRailHealth = skyArtSegHealth(sunSNorm, segCountF, deadMaskF, dimMaskF, dimGain);
  let railHealth = SKY_ART_DEAD_RAIL_EMBER + (1.0 - SKY_ART_DEAD_RAIL_EMBER) * rawRailHealth;
  let sunPower = clamp(beam * railHealth * globalFlicker, 0.0, 1.0);
  let lowAngle = 1.0 - smoothstep(0.15, 0.75, max(sunDir.z, 0.0));
  warmth = clamp((lowAngle * 0.5 + (1.0 - rawRailHealth) * 0.45) * smoothstep(0.0, 0.25, sunPower), 0.0, 0.85);

  // 1. Subtle engineered inner track guideway ring at radius q * R (in front of far arch).
  if (q > 0.0 && a > 1e-12) {
    let cTrack = rc * rc - q * q;
    let dTrack = b * b - a * cTrack;
    if (dTrack > 0.0) {
      let sd = sqrt(dTrack);
      let tHits = vec2<f32>((b - sd) / a, (b + sd) / a);
      for (var k = 0; k < 2; k = k + 1) {
        let tRail = select(tHits.y, tHits.x, k == 0);
        if (tRail > 0.0 && tRail < tEnd) {
          let rp = vec3<f32>(tRail * dir.x, u0OverR + tRail * dir.y, tRail * dir.z - rc);
          let railHalfW = max(0.0022, pixAng * tRail * 0.9);
          let railCov = 1.0 - smoothstep(railHalfW * 0.5, railHalfW * 1.6, abs(rp.y));
          if (railCov > 0.001) {
            let th = atan2(rp.x, -rp.z);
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

  // 2. Moving track-sun disc (visible whenever closer than any ring/wall hit).
  if (sunDist < tEnd) {
    let effAlpha = clamp((starAlpha * 1.6) / max(sunDist, 0.08), 0.0045, 0.11);
    let discCov = 1.0 - smoothstep(effAlpha - pixAng * 0.9, effAlpha + pixAng * 0.9, ang);
    let emberShift = 1.0 - rawRailHealth;
    let discTint = mix(starCol, vec3<f32>(1.0, 0.36, 0.12), emberShift * 0.8);

    if (discCov > 0.0) {
      let rNorm = clamp(ang / effAlpha, 0.0, 1.0);
      let ld = skyArtLimb(rNorm);
      let shroudCol = vec3<f32>(0.014, 0.017, 0.022);
      let emitCol = mix(discTint, vec3<f32>(1.0), 0.45 * ld * rawRailHealth) * (36.0 * sunPower * ld);
      let coreCol = mix(shroudCol, emitCol, smoothstep(0.0, 0.04, sunPower));
      col = mix(col, coreCol, discCov);
    }

    let gCore = exp(-(ang * ang) / (effAlpha * effAlpha * 24.0)) * 1.9;
    let gTail = 0.014 / (ang + 0.014);
    glare = discTint * (gCore + gTail * 0.65) * sunPower;
  }

  return ArtificialSourceResult(col, glare, warmth, sunCos);
}
`;
