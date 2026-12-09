// High-fidelity waterfalls, rapids, and rim cascades shader (#325).
// Composed with FRAME_UNIFORMS_WGSL, CYLINDER_MATH_WGSL, SKY_LIGHT_WGSL, and SKY_ATMOS_WGSL
// in `packages/render/src/waterfalls/pass.ts`.
//
// Performance notes:
// - `waterfallAtmosAt` is hoisted to vertex shaders (per vertex / corner) so overlapping mist
//   and falling sheets never evaluate analytical atmosphere trigonometry per fragment.
// - `readSceneDistM` reconstructs scene ray distance using `dot(rd, wf.camForward.xyz)` instead of
//   an invViewProj 4x4 matrix multiply per fragment.
// - Procedural breakup uses sine-free polynomial hashes and 2-octave FBM.

struct WaterfallParams {
  // x: camSNorm, y: eh, z: rc, w: cAir
  cam0: vec4<f32>,
  // x: u0Norm, y: airOverR, z: verticalTau, w: airThicknessM
  cam1: vec4<f32>,
  // x: airMinusH, y: twoMinusSum, z: invHalfW, w: radiusM
  slab0: vec4<f32>,
  // x: distToPosWallM, y: distToNegWallM, z: nearM, w: timeS
  slab1: vec4<f32>,
  // x: localSkyLight, y: warmth, z: insideNearSlab, w: sunCosFloor
  sunInfo: vec4<f32>,
  // xyz: nightGlow, w: invRadiusM
  nightAndInvR: vec4<f32>,
  // xyz: tintRGB, w: hasDepthTex (1 or 0)
  tintAndDepth: vec4<f32>,
  // xyz: starColor, w: mistScatterGain
  starAndGain: vec4<f32>,
  // xyz: waterScatterRGB, w: baseRoughness
  waterLook: vec4<f32>,
  // xyz: foamRGB, w: foamBrightness
  foamLook: vec4<f32>,
  // xyz: camRight, w: unused
  camRight: vec4<f32>,
  // xyz: camUp, w: rimColumnBoost
  camUp: vec4<f32>,
  // xyz: camForward, w: reducedMotion (1 when motion frozen, 0 otherwise)
  camForward: vec4<f32>,
};

struct RibbonInstance {
  // x: lipMinusCamS, y: lipMinusCamU, z: lipH, w: dropM
  lipAndDrop: vec4<f32>,
  // x: widthM, y: chuteRunM, z: flowDirS, w: flowDirU
  flowAndScale: vec4<f32>,
  // x: dischargeM3s, y: opacityScale, z: kindId (1 waterfall, 3 rimCascade, 4 dryCascade), w: sNorm
  misc0: vec4<f32>,
  // x: uNorm, y: overlapM, z: plungeSinkM, w: rapidsFoamGain
  misc1: vec4<f32>,
};

struct MistBillboardInstance {
  // xyz: camera-relative center (m), w: radiusM
  centerAndRadius: vec4<f32>,
  // x: opacity, y: isRimCascade (0 or 1), z: lifecycleFrac (0..1), w: seedAngleRad
  style0: vec4<f32>,
  // x: flowDirS, y: flowDirU, z: softDepthM, w: featureDistM
  style1: vec4<f32>,
};

struct MistVolumeInstance {
  // xyz: camera-relative box center (m), w: featureDistM
  centerAndDist: vec4<f32>,
  // x: halfAcrossM, y: halfForwardM, z: halfVerticalM, w: softDepthM
  halfExtents: vec4<f32>,
  // x: flowDirS, y: flowDirU, z: densityScale, w: isRimCascade
  flowAndDensity: vec4<f32>,
  // x: cosTheta, y: sinTheta, z: raySteps, w: dropM
  cylAndSteps: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> wf: WaterfallParams;
@group(0) @binding(2) var depthTex: texture_depth_2d;
@group(0) @binding(3) var<storage, read> ribbonInstances: array<RibbonInstance>;
@group(0) @binding(4) var<storage, read> billboardInstances: array<MistBillboardInstance>;
@group(0) @binding(5) var<storage, read> volumeInstances: array<MistVolumeInstance>;

const WF_PI: f32 = 3.14159265;
const WF_HALF_PI: f32 = 1.57079633;
const WF_INV_TWO_PI: f32 = 0.15915494309;
const WF_V_MIN: f32 = -0.14;

alias wf16 = f32;
alias wf16v2 = vec2<f32>;

override WF_HAS_DEPTH: bool = true;
override WF_HAS_ATMOS: bool = true;
override WF_SUN_LIT: bool = true;
override WF_WARM_RIM: bool = true;
override WF_RAINBOW: bool = true;

fn hash21W(p: vec2<f32>) -> f32 {
  var p3 = fract(vec3<f32>(p.x, p.y, p.x) * 0.1031);
  p3 = p3 + vec3<f32>(dot(p3, vec3<f32>(p3.y + 33.33, p3.z + 33.33, p3.x + 33.33)));
  return fract((p3.x + p3.y) * p3.z);
}

fn vnoise2W(p: vec2<f32>) -> f32 {
  let i = floor(p);
  let f = wf16v2(fract(p));
  let u = f * f * (wf16v2(wf16(3.0)) - wf16(2.0) * f);
  let a = wf16(hash21W(i));
  let b = wf16(hash21W(i + vec2<f32>(1.0, 0.0)));
  let c = wf16(hash21W(i + vec2<f32>(0.0, 1.0)));
  let d = wf16(hash21W(i + vec2<f32>(1.0, 1.0)));
  return f32(mix(mix(a, b, u.x), mix(c, d, u.x), u.y));
}

fn vnoise2GradW(p: vec2<f32>) -> vec3<f32> {
  let i = floor(p);
  let f = fract(p);
  let u = f * f * (vec2<f32>(3.0) - 2.0 * f);
  let du = 6.0 * f * (vec2<f32>(1.0) - f);
  let a = hash21W(i);
  let b = hash21W(i + vec2<f32>(1.0, 0.0));
  let c = hash21W(i + vec2<f32>(0.0, 1.0));
  let d = hash21W(i + vec2<f32>(1.0, 1.0));
  let ab = b - a;
  let ac = c - a;
  let k2 = d - b - ac;
  let val = a + ab * u.x + ac * u.y + k2 * u.x * u.y;
  let gx = du.x * (ab + k2 * u.y);
  let gy = du.y * (ac + k2 * u.x);
  return vec3<f32>(val, gx, gy);
}

fn fbm2W(p: vec2<f32>) -> f32 {
  let n0 = vnoise2W(p);
  let p1 = vec2<f32>(p.x * 2.03 - p.y * 0.42, p.x * 0.42 + p.y * 2.03) + vec2<f32>(13.7, 7.3);
  let n1 = vnoise2W(p1);
  return n0 * 0.65 + n1 * 0.35;
}

fn ignNoise(pixelPos: vec2<f32>, framePhase: f32) -> f32 {
  let shifted = pixelPos + vec2<f32>(fract(framePhase * 0.61803399) * 37.0, fract(framePhase * 0.38196601) * 53.0);
  return fract(52.9829189 * fract(dot(shifted, vec2<f32>(0.06711056, 0.00583715))));
}

fn hgPhaseW(cosTheta: f32, g: f32) -> f32 {
  let g2 = g * g;
  let denom = max(1.0 + g2 - 2.0 * g * cosTheta, 0.001);
  let invS = inverseSqrt(denom);
  return (1.0 - g2) * (0.25 / WF_PI) * (invS * invS * invS);
}

fn safeNormalizeW(v: vec3<f32>, fallback: vec3<f32>) -> vec3<f32> {
  let d2 = dot(v, v);
  return select(fallback, v * inverseSqrt(max(d2, 1e-12)), d2 > 1e-12);
}

// Physical 42-degree antisolar mist rainbow dispersion (`dot(viewDir, -sunDir)` near cos(42 deg) ~= 0.743,
// gated cleanly to daylight sunVis > 0.15 and sun above horizon). Mirrors `evaluateMistRainbowRgb` in mist.ts.
fn wfRainbowBell(x: f32, center: f32, halfWidth: f32) -> f32 {
  let u = clamp(abs(x - center) / max(halfWidth, 1e-4), 0.0, 1.0);
  let m = 1.0 - u * u;
  return m * m;
}

fn evalMistRainbow(rd: vec3<f32>, sunDir: vec3<f32>, sunVis: f32) -> vec3<f32> {
  if (!WF_SUN_LIT || sunVis <= 0.15 || sunDir.z <= 0.02) {
    return vec3<f32>(0.0);
  }
  let cosAnti = -dot(rd, sunDir);
  if (cosAnti <= 0.720 || cosAnti >= 0.772) {
    return vec3<f32>(0.0);
  }
  let t = clamp((cosAnti - 0.720) / (0.772 - 0.720), 0.0, 1.0);
  let env = smoothstep(0.0, 0.18, t) * (1.0 - smoothstep(0.82, 1.0, t));
  let dayGate = smoothstep(0.15, 0.45, sunVis) * smoothstep(0.02, 0.22, sunDir.z);
  let r = wfRainbowBell(t, 0.27, 0.24) + 0.34 * wfRainbowBell(t, 0.87, 0.16);
  let g = wfRainbowBell(t, 0.50, 0.26);
  let b = wfRainbowBell(t, 0.77, 0.24);
  return vec3<f32>(r, g, b) * (env * dayGate);
}

fn evalWarmMistRim(rd: vec3<f32>, sunDir: vec3<f32>, sunVis: f32, warmth: f32) -> vec3<f32> {
  if (!WF_SUN_LIT || sunVis <= 0.05 || warmth <= 0.01) {
    return vec3<f32>(0.0);
  }
  let rimAlign = clamp(dot(rd, sunDir) * 0.5 + 0.5, 0.0, 1.0);
  let rimGate = smoothstep(0.05, 0.45, sunVis) * clamp(warmth, 0.0, 1.0) * (0.28 + 0.72 * rimAlign * rimAlign);
  return vec3<f32>(1.22, 0.74, 0.42) * rimGate;
}

struct LightPointW {
  sunDir: vec3<f32>,
  sunVisible: f32,
  skyLight: f32,
};

fn evalLightAtRing(sNorm: f32, uNorm: f32) -> LightPointW {
  let fl0 = frame.light[0];
  if ((abs(fl0.x) + abs(fl0.y) + abs(fl0.z) + abs(fl0.w)) > 0.0) {
    let hl = lightSampleAtVec4x4(frame.light[0], frame.light[1], frame.light[2], frame.light[3], sNorm, uNorm);
    return LightPointW(safeNormalizeW(hl.sunDirLocal, vec3<f32>(0.0, 0.0, 1.0)), hl.sunVisible, hl.skyLight);
  }
  return LightPointW(safeNormalizeW(frame.sunDir.xyz, vec3<f32>(0.0, 0.0, 1.0)), clamp(frame.sunDir.w, 0.0, 1.0), 0.75 * clamp(frame.sunDir.w, 0.0, 1.0) + 0.1);
}

fn waterfallAtmosAt(camRelPos: vec3<f32>) -> SkyAtmosResult {
  if (!WF_HAS_ATMOS) {
    return SkyAtmosResult(1.0, vec3<f32>(0.0));
  }
  let verticalTau = wf.cam1.z;
  let airThicknessM = wf.cam1.w;
  if (verticalTau <= 0.0 || airThicknessM <= 0.0) {
    return SkyAtmosResult(1.0, vec3<f32>(0.0));
  }
  let distM = length(camRelPos);
  if (distM <= 0.5) {
    return SkyAtmosResult(1.0, vec3<f32>(0.0));
  }
  let dir = camRelPos / distM;
  let rc = wf.cam0.z;
  let cAir = wf.cam0.w;
  let eh = wf.cam0.y;
  let airOverR = wf.cam1.y;
  let airMinusH = wf.slab0.x;
  let twoMinusSum = wf.slab0.y;
  let radiusM = wf.slab0.w;

  let absDy = abs(dir.y);
  let wallDist = select(wf.slab1.y, wf.slab1.x, dir.y > 0.0);
  var dClip = distM;
  if (wallDist >= 0.0 && absDy * distM > wallDist) {
    dClip = wallDist / max(absDy, 1e-9);
  }

  let a = dir.x * dir.x + dir.z * dir.z;
  let b = rc * dir.z;
  let discAir = b * b - a * cAir;

  var m1: f32 = 0.0;
  var m2: f32 = 0.0;
  if (wf.sunInfo.z > 0.5) {
    if (b <= 0.0 || discAir <= 0.0 || a <= 1e-12) {
      m1 = max(dClip, 0.0) / airThicknessM;
    } else {
      let sd = sqrt(discAir);
      let dExit = (airMinusH * twoMinusSum) / max(b + sd, 1e-12);
      m1 = max(min(dExit, dClip), 0.0) / airThicknessM;
      let dReenter = ((b + sd) / a) * radiusM;
      if (dClip > dReenter) {
        m2 = (dClip - dReenter) / airThicknessM;
      }
    }
  } else if (eh >= airOverR && a > 1e-12 && discAir >= 0.0) {
    let sd = sqrt(discAir);
    if (cAir <= 0.0 || b > 0.0) {
      let dEnter = select(
        ((b + sd) / a) * radiusM,
        ((-airMinusH) * twoMinusSum) / max(sd - b, 1e-12),
        b <= 0.0,
      );
      if (dClip > dEnter) {
        m2 = (dClip - dEnter) / airThicknessM;
      }
    }
  }

  let tintRGB = wf.tintAndDepth.xyz;
  let starCol = wf.starAndGain.xyz;

  var T2: f32 = 1.0;
  var farScatter = vec3<f32>(0.0);
  if (m2 > 0.0) {
    let tHit = distM * wf.nightAndInvR.w;
    let phiHit = atan2(tHit * dir.x, -(tHit * dir.z - rc));
    let hitSNorm = fract(wf.cam0.x + phiHit * WF_INV_TWO_PI);
    let hitUNorm = clamp(wf.cam1.x + distM * dir.y * wf.slab0.z, -1.0, 1.0);
    let hl = evalLightAtRing(hitSNorm, hitUNorm);
    let farLit = hl.sunVisible * (0.35 + 0.65 * max(hl.sunDir.z, 0.0));
    let far = skyFarAtmosphere(m2 * verticalTau, tintRGB, starCol, farLit);
    T2 = far.transmittance;
    farScatter = far.inScatter;
  }

  var T1: f32 = 1.0;
  var nearScatter = vec3<f32>(0.0);
  if (m1 > 0.0) {
    let localSunDir = safeNormalizeW(frame.sunDir.xyz, vec3<f32>(0.0, 0.0, 1.0));
    let sunCos = clamp(dot(dir, localSunDir), wf.sunInfo.w, 1.0);
    let near = skyNearAtmosphere(
      m1 * verticalTau,
      tintRGB,
      starCol,
      wf.sunInfo.x,
      wf.sunInfo.y,
      sunCos,
    );
    T1 = near.transmittance;
    nearScatter = max(near.inScatter, vec3<f32>(0.0));
  }

  return SkyAtmosResult(clamp(T1 * T2, 0.0, 1.0), max(farScatter * T1 + nearScatter, vec3<f32>(0.0)));
}

fn sampleDepthRaw(pixelPos: vec2<f32>) -> f32 {
  if (!WF_HAS_DEPTH) {
    return -1.0;
  }
  let dims = vec2<i32>(textureDimensions(depthTex));
  if (dims.x <= 0 || dims.y <= 0) {
    return -1.0;
  }
  let px = clamp(vec2<i32>(pixelPos), vec2<i32>(0), dims - vec2<i32>(1));
  return textureLoad(depthTex, px, 0);
}

fn readSceneDistFromRaw(rawD: f32, rd: vec3<f32>) -> f32 {
  if (rawD <= 0.0) {
    return 1e20;
  }
  let zView = wf.slab1.z / max(rawD, 1e-30);
  return zView / max(dot(rd, wf.camForward.xyz), 1e-4);
}

fn readSceneDistM(pixelPos: vec2<f32>, rd: vec3<f32>) -> f32 {
  return readSceneDistFromRaw(sampleDepthRaw(pixelPos), rd);
}

// Exact reversed-Z scene depth test (`depthCompare: 'greater'`) against the bound `depthTex`
// so WaterfallsPass runs depthless and coalesces directly into `ctx.sharedColorPass` (#1147).
fn occludedBySceneDepth(pixelPos: vec2<f32>, fragDepth: f32) -> bool {
  let rawD = sampleDepthRaw(pixelPos);
  return rawD >= 0.0 && fragDepth <= rawD;
}

// ============================================================================
// 1. Waterfall Ribbons (`vsRibbon` / `fsRibbon`)
// ============================================================================

struct RibbonVIn {
  @location(0) gridPos: vec4<f32>, // uNorm, vNorm, edgeTaper, crestMask
};

struct RibbonVOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) camRelPos: vec3<f32>,
  @location(1) worldN: vec3<f32>,
  // x: uNorm (-0.5..0.5), y: vNorm (-0.14..1.0), z: arcM, w: edgeTaper
  @location(2) uvInfo: vec4<f32>,
  @location(3) crestMask: f32,
  // x: opacityScale, y: kindId, z: foamGain, w: arcScale
  @location(4) @interpolate(flat) meta0: vec4<f32>,
  // xyz: sunDir, w: sunVisible
  @location(5) @interpolate(flat) lightDirAndVis: vec4<f32>,
  // xyz: skyAmbient, w: flowOffset
  @location(6) @interpolate(flat) skyAmbAndFlowOff: vec4<f32>,
  // xyz: atmos.inScatter, w: atmos.transmittance
  @location(7) atmos: vec4<f32>,
};

fn ribbonProfilePoint(
  inst: RibbonInstance,
  uNorm: f32,
  vNorm: f32,
) -> vec3<f32> {
  let lipH = inst.lipAndDrop.z;
  let dropM = inst.lipAndDrop.w;
  let widthM = inst.flowAndScale.x;
  let chuteRunM = inst.flowAndScale.y;
  let overlapM = inst.misc1.y;
  let sinkM = inst.misc1.z;
  let kindId = inst.misc0.z;
  let isRim = kindId > 2.5 && kindId < 3.5;

  let upRiseM = min(2.2, max(0.06, dropM * 0.008 + overlapM * 0.015));
  var forwardM: f32 = 0.0;
  var h: f32 = lipH;
  if (vNorm < 0.0) {
    let s = clamp(-vNorm / (-WF_V_MIN), 0.0, 1.0);
    forwardM = -s * overlapM;
    h = lipH + upRiseM * s;
  } else {
    let v = clamp(vNorm, 0.0, 1.0);
    let arc = sin(WF_HALF_PI * v);
    forwardM = chuteRunM * (0.58 * v + 0.42 * arc);
    let fallPow = select(0.0, pow(max(v, 1e-6), 1.85), v > 1e-6);
    let fallFrac = 0.18 * v + 0.82 * fallPow;
    let plunge = sinkM * smoothstep(0.9, 1.0, v);
    h = lipH - dropM * fallFrac - plunge;
  }

  let fan = select(0.24, 0.9, isRim);
  let spread = 1.0 + max(0.0, vNorm) * fan;
  let acrossM = uNorm * (widthM * spread);
  let crownDrop = 4.0 * uNorm * uNorm * min(0.65, widthM * 0.02);
  h = h - crownDrop;
  return vec3<f32>(forwardM, acrossM, h);
}

@vertex
fn vsRibbon(in: RibbonVIn, @builtin(instance_index) instIdx: u32) -> RibbonVOut {
  let inst = ribbonInstances[instIdx];
  let uNorm = in.gridPos.x;
  let vNorm = in.gridPos.y;
  let dirS = inst.flowAndScale.z;
  let dirU = inst.flowAndScale.w;
  let rightS = -dirU;
  let rightU = dirS;
  let widthM = inst.flowAndScale.x;
  let kindId = inst.misc0.z;
  let isRim = kindId > 2.5 && kindId < 3.5;

  let p = ribbonProfilePoint(inst, uNorm, vNorm);
  let pv = ribbonProfilePoint(inst, uNorm, min(1.0, vNorm + 0.005));

  // Analytical dU from `u2 = min(0.5, uNorm + 0.01)` at fixed `vNorm` avoids a 3rd profile call.
  let u2 = min(0.5, uNorm + 0.01);
  let spread = 1.0 + max(0.0, vNorm) * select(0.24, 0.9, isRim);
  let dUAcr = (u2 - uNorm) * (widthM * spread);
  let dUH = -4.0 * (u2 * u2 - uNorm * uNorm) * min(0.65, widthM * 0.02);
  let dU = vec3<f32>(rightS * dUAcr, rightU * dUAcr, dUH);

  let dVFwd = pv.x - p.x;
  let dVAcr = pv.y - p.y;
  let dV = vec3<f32>(dirS * dVFwd + rightS * dVAcr, dirU * dVFwd + rightU * dVAcr, pv.z - p.z);

  let nLocal = safeNormalizeW(cross(dU, dV), vec3<f32>(0.0, 0.0, 1.0));

  let dsTotal = inst.lipAndDrop.x + dirS * p.x + rightS * p.y;
  let duTotal = inst.lipAndDrop.y + dirU * p.x + rightU * p.y;
  let camH = frame.cameraRing.z;
  let radiusM = wf.slab0.w;

  let camRelPos = cylinderCamRelPos(dsTotal, duTotal, p.z, camH, radiusM);
  let worldN = safeNormalizeW(cylinderRotateNormal(nLocal, dsTotal, radiusM), vec3<f32>(0.0, 0.0, 1.0));
  let arcM = select(length(vec2<f32>(p.x, max(0.0, inst.lipAndDrop.z - p.z))), p.x, vNorm < 0.0);
  let atm = waterfallAtmosAt(camRelPos);

  let hl = evalLightAtRing(inst.misc0.w, inst.misc1.x);
  let skyAmbient = mix(vec3<f32>(0.03, 0.04, 0.06), vec3<f32>(0.2, 0.3, 0.44), 0.2 + 0.8 * hl.sunVisible) *
    max(hl.skyLight, 0.16);
  let q = max(1.0, inst.misc0.x);
  let fallSpeed = clamp(5.5 + 0.35 * sqrt(clamp(inst.lipAndDrop.w, 0.0, 500.0)) + 0.18 * sqrt(q), 5.5, 22.0);
  let arcScale = select(0.16, 0.014, isRim);
  let flowOffset = wf.slab1.w * fallSpeed * arcScale;

  var out: RibbonVOut;
  out.pos = frame.viewProj * vec4<f32>(camRelPos, 1.0);
  out.camRelPos = camRelPos;
  out.worldN = worldN;
  out.uvInfo = vec4<f32>(uNorm, vNorm, arcM, in.gridPos.z);
  out.crestMask = in.gridPos.w;
  out.meta0 = vec4<f32>(inst.misc0.y, kindId, inst.misc1.w, arcScale);
  out.lightDirAndVis = vec4<f32>(hl.sunDir, hl.sunVisible);
  out.skyAmbAndFlowOff = vec4<f32>(skyAmbient, flowOffset);
  out.atmos = vec4<f32>(atm.inScatter, atm.transmittance);
  return out;
}

@fragment
fn fsRibbon(in: RibbonVOut, @builtin(front_facing) isFront: bool) -> @location(0) vec4<f32> {
  let opacityScale = in.meta0.x;
  if (opacityScale <= 0.003) {
    discard;
  }
  if (occludedBySceneDepth(in.pos.xy, in.pos.z)) {
    discard;
  }
  let uNorm = in.uvInfo.x;
  let vNorm = in.uvInfo.y;
  let arcM = in.uvInfo.z;
  let edgeTaper = in.uvInfo.w;
  let kindId = in.meta0.y;
  let foamGain = in.meta0.z;
  let arcScale = in.meta0.w;
  let crestMask = in.crestMask;
  let isDry = kindId > 3.5;
  let isRim = kindId > 2.5 && kindId < 3.5;

  var N = safeNormalizeW(in.worldN, vec3<f32>(0.0, 0.0, 1.0));
  N = select(-N, N, isFront);

  let L = in.lightDirAndVis.xyz;
  let sunVis = in.lightDirAndVis.w;
  let starCol = wf.starAndGain.xyz;
  let skyAmbient = in.skyAmbAndFlowOff.xyz;

  if (isDry) {
    let a = smoothstep(0.0, 0.25, edgeTaper) * opacityScale * 0.85;
    if (a <= 0.003) {
      discard;
    }
    let stain = fbm2W(vec2<f32>(uNorm * 8.0, vNorm * 22.0));
    let rockCol = mix(vec3<f32>(0.13, 0.14, 0.15), vec3<f32>(0.24, 0.22, 0.2), stain);
    let ndl = max(dot(N, L), 0.0);
    let lit = rockCol * (starCol * (ndl * sunVis * 0.9) + skyAmbient * 1.4);
    return vec4<f32>((lit * in.atmos.w + in.atmos.xyz) * a, a);
  }

  let dist2 = dot(in.camRelPos, in.camRelPos);
  let invDist = inverseSqrt(max(dist2, 1e-10));
  let distM = dist2 * invDist;
  let V = -in.camRelPos * invDist;

  let timeS = wf.slab1.w;
  let vDown = clamp(vNorm, 0.0, 1.0);
  let accelStretch = 1.0 / (1.0 + 0.52 * vDown);
  let flowV = arcM * arcScale - in.skyAmbAndFlowOff.w;
  let streamCoords = vec2<f32>(uNorm * (11.0 + 3.0 * vDown), flowV * 3.4 * accelStretch);
  let fineCoords = vec2<f32>(uNorm * (26.0 + 6.0 * vDown) + 3.1, flowV * 7.8 * accelStretch - timeS * 0.4);

  let streakNoise = fbm2W(streamCoords);
  let distAtten = 1.0 - smoothstep(120.0, 4500.0, distM);
  let rippleStrength = 0.28 * distAtten;
  var fineNoise: f32;
  var pertN = N;
  if (rippleStrength > 0.002) {
    let fineGrad = vnoise2GradW(fineCoords);
    fineNoise = fineGrad.x;
    let rippleScale = 0.15 * rippleStrength;
    pertN = safeNormalizeW(N + vec3<f32>(fineGrad.y * rippleScale, fineGrad.z * rippleScale, 0.0), N);
  } else {
    fineNoise = vnoise2W(fineCoords);
  }
  let streakVal = clamp(streakNoise * 0.65 + fineNoise * 0.35, 0.0, 1.0);

  let ledgeNoise = vnoise2W(vec2<f32>(uNorm * 4.5 + 1.7, vDown * 6.5));
  let ledgeBurst = smoothstep(0.56, 0.88, ledgeNoise) *
    smoothstep(0.08, 0.35, vDown) *
    (1.0 - smoothstep(0.78, 0.98, vDown));
  let aero = clamp(
    smoothstep(0.12, 0.82, vNorm) * 0.62 + crestMask * 0.36 + ledgeBurst * 0.18 * (0.45 + 0.55 * distAtten),
    0.0,
    1.0,
  );
  let foamMask = smoothstep(
    0.26,
    0.84,
    clamp((streakVal * (0.58 + 0.56 * aero) + aero * 0.24) * foamGain, 0.0, 1.3),
  );

  let ndotl = max(dot(pertN, L), 0.0);
  let ndotv = max(dot(pertN, V), 0.05);
  let oneMinusV = 1.0 - ndotv;
  let fresnel = 0.04 + 0.96 * oneMinusV * oneMinusV * oneMinusV * (1.0 - foamMask * 0.72);

  var spec = vec3<f32>(0.0);
  if (WF_SUN_LIT && ndotl > 1e-4 && sunVis > 1e-4) {
    let H = safeNormalizeW(L + V, vec3<f32>(0.0));
    let ndoth = max(dot(pertN, H), 0.0);
    let rough = mix(max(0.06, wf.waterLook.w), 0.48, foamMask);
    let a2 = rough * rough * rough * rough;
    let dDenom = ndoth * ndoth * (a2 - 1.0) + 1.0;
    let D = a2 / (WF_PI * dDenom * dDenom);
    spec = starCol * (min(D * fresnel * ndotl * 0.42, 12.0) * sunVis);
  }

  let bodyRgb = wf.waterLook.xyz * 1.45 * (starCol * (sunVis * (0.48 + 0.78 * ndotl)) + skyAmbient * 2.2);
  var backLit: f32 = 0.0;
  if (WF_SUN_LIT && sunVis > 1e-4) {
    let backDot = max(0.0, dot(V, -L));
    if (backDot > 1e-6) {
      backLit = backDot * backDot * sqrt(backDot) * (0.65 + 0.18 * foamMask) * sunVis;
    }
  }
  let foamRgb = wf.foamLook.xyz * wf.foamLook.w *
    (starCol * (sunVis * (0.58 + 0.92 * ndotl + backLit)) + skyAmbient * 2.1);
  let surfaceLit = mix(bodyRgb, foamRgb, clamp(0.18 + foamMask * 0.82, 0.0, 1.0)) + spec;

  let rimVaporFade = select(1.0, 1.0 - smoothstep(0.45, 0.98, vNorm) * 0.72, isRim);
  let rimDistanceBody = select(0.92, 0.94, isRim);
  let coreAlpha = mix(0.68, 0.95, foamMask) * rimDistanceBody * rimVaporFade;
  let edgeAlpha = smoothstep(0.0, 0.22, edgeTaper + 0.14 * streakVal);
  let bottomBlend = select(1.0, 1.0 - smoothstep(0.86, 1.0, vNorm) * 0.55, !isRim);
  let alpha = clamp(coreAlpha * edgeAlpha * bottomBlend * opacityScale, 0.0, 0.96);
  if (alpha <= 0.003) {
    discard;
  }

  let outRgb = (surfaceLit * in.atmos.w + in.atmos.xyz) * alpha;
  return vec4<f32>(outRgb, alpha);
}

// ============================================================================
// 2. Hero Ray-Marched Mist Volume (`vsVolume` / `fsVolume`)
// ============================================================================

struct VolumeVIn {
  @location(0) corner: vec4<f32>,
};

struct VolumeVOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) camRelPos: vec3<f32>,
  // xyz: roLocal, w: densityScale
  @location(1) @interpolate(flat) roLocalAndDensity: vec4<f32>,
  // xyz: axisX / halfExt.x, w: stepTauBase
  @location(2) @interpolate(flat) axisXAndStepTau: vec4<f32>,
  // xyz: axisY / halfExt.y, w: invSoftDepth
  @location(3) @interpolate(flat) axisYAndSoftInv: vec4<f32>,
  // xyz: axisZ / halfExt.z, w: stepCount
  @location(4) @interpolate(flat) axisZAndSteps: vec4<f32>,
  // xyz: atmos.inScatter, w: atmos.transmittance (evaluated at box center)
  @location(5) @interpolate(flat) atmos: vec4<f32>,
  // xyz: sunDir, w: sunVis
  @location(6) @interpolate(flat) sunDirAndVis: vec4<f32>,
  // xyz: mistStarBase, w: isRim
  @location(7) @interpolate(flat) mistStarAndIsRim: vec4<f32>,
  // xyz: mistSkyBase, w: timeScroll (-timeS * 0.18)
  @location(8) @interpolate(flat) mistSkyAndTime: vec4<f32>,
  @location(9) @interpolate(flat) windShift16: vec2<f32>,
};

@vertex
fn vsVolume(in: VolumeVIn, @builtin(instance_index) instIdx: u32) -> VolumeVOut {
  let inst = volumeInstances[instIdx];
  let center = inst.centerAndDist.xyz;
  let halfExt = max(inst.halfExtents.xyz, vec3<f32>(0.5));
  let invHalf = vec3<f32>(1.0) / halfExt;
  let flowDir = inst.flowAndDensity.xy;
  let rightDir = vec2<f32>(-flowDir.y, flowDir.x);
  let cosT = inst.cylAndSteps.x;
  let sinT = inst.cylAndSteps.y;

  let axisX = vec3<f32>(rightDir.x * cosT, rightDir.y, rightDir.x * sinT);
  let axisY = vec3<f32>(flowDir.x * cosT, flowDir.y, flowDir.x * sinT);
  let axisZ = vec3<f32>(-sinT, 0.0, cosT);

  let worldOffset = axisX * (in.corner.x * 2.0 * halfExt.x) +
    axisY * (in.corner.y * 2.0 * halfExt.y) +
    axisZ * (in.corner.z * 2.0 * halfExt.z);
  let camRelPos = center + worldOffset;
  let atm = waterfallAtmosAt(center);

  let ro = -center;
  let roLocal = vec3<f32>(dot(ro, axisX), dot(ro, axisY), dot(ro, axisZ)) * invHalf;
  let isRim = inst.flowAndDensity.w > 0.5;
  let stepCount = clamp(inst.cylAndSteps.z, 6.0, 14.0);
  let timeS = wf.slab1.w;
  let sunDir = safeNormalizeW(frame.sunDir.xyz, vec3<f32>(0.0, 0.0, 1.0));
  let sunVis = clamp(frame.sunDir.w, 0.0, 1.0);
  let skyAmbient = mix(vec3<f32>(0.03, 0.04, 0.06), vec3<f32>(0.24, 0.34, 0.48), 0.2 + 0.8 * sunVis) *
    max(wf.sunInfo.x, 0.16);
  let foamColor = wf.foamLook.xyz;
  let mistStarBase = wf.starAndGain.xyz * (sunVis * wf.starAndGain.w) * foamColor;
  let mistSkyBase = skyAmbient * 2.1 * foamColor;

  var out: VolumeVOut;
  out.pos = frame.viewProj * vec4<f32>(camRelPos, 1.0);
  out.camRelPos = camRelPos;
  out.roLocalAndDensity = vec4<f32>(roLocal, inst.flowAndDensity.z);
  out.axisXAndStepTau = vec4<f32>(axisX * invHalf.x, select(0.028, 0.0026, isRim));
  out.axisYAndSoftInv = vec4<f32>(axisY * invHalf.y, 1.0 / max(0.5, inst.halfExtents.w));
  out.axisZAndSteps = vec4<f32>(axisZ * invHalf.z, stepCount);
  out.atmos = vec4<f32>(atm.inScatter, atm.transmittance);
  out.sunDirAndVis = vec4<f32>(sunDir, sunVis);
  out.mistStarAndIsRim = vec4<f32>(mistStarBase, select(0.0, 1.0, isRim));
  out.mistSkyAndTime = vec4<f32>(mistSkyBase, -timeS * 0.18);
  out.windShift16 = vec2<f32>(frame.wind.x, frame.wind.y) * (timeS * 0.015 * 1.6);
  return out;
}

@fragment
fn fsVolume(in: VolumeVOut) -> @location(0) vec4<f32> {
  let invDist = inverseSqrt(max(dot(in.camRelPos, in.camRelPos), 1e-10));
  let rd = in.camRelPos * invDist;
  let roLocal = in.roLocalAndDensity.xyz;
  let rdLocal = vec3<f32>(
    dot(rd, in.axisXAndStepTau.xyz),
    dot(rd, in.axisYAndSoftInv.xyz),
    dot(rd, in.axisZAndSteps.xyz),
  );

  let smallRd = abs(rdLocal) < vec3<f32>(1e-9);
  let safeRd = select(rdLocal, vec3<f32>(1e-9), smallRd);
  let invRd = select(vec3<f32>(1.0) / safeRd, vec3<f32>(1e12), smallRd);
  let tA = (-vec3<f32>(1.0) - roLocal) * invRd;
  let tB = (vec3<f32>(1.0) - roLocal) * invRd;
  let tMin3 = min(tA, tB);
  let tMax3 = max(tA, tB);
  let tNear = max(0.0, max(tMin3.x, max(tMin3.y, tMin3.z)));
  let tExit = min(tMax3.x, min(tMax3.y, tMax3.z));
  if (tExit <= tNear + 0.05) {
    discard;
  }

  let rawD = sampleDepthRaw(in.pos.xy);
  let hasSceneDepth = rawD > 0.0;
  let sceneDistM = select(1e20, readSceneDistFromRaw(rawD, rd), hasSceneDepth);
  let tFar = min(tExit, sceneDistM);
  if (tFar <= tNear + 0.05) {
    discard;
  }

  let stepCount = i32(in.axisZAndSteps.w);
  let dt = (tFar - tNear) / in.axisZAndSteps.w;
  let jitterPhase = select(frame.time.z, 0.0, wf.camForward.w > 0.5);
  let jitter = ignNoise(in.pos.xy, jitterPhase);

  let sunVis = in.sunDirAndVis.w;
  let sunDir = in.sunDirAndVis.xyz;
  var phase: f32 = 0.0;
  var rainbowRgb = vec3<f32>(0.0);
  var warmRim = vec3<f32>(0.0);
  if (WF_SUN_LIT && sunVis > 1e-4) {
    let sunCos = dot(rd, sunDir);
    phase = 0.58 * hgPhaseW(sunCos, 0.56) + 0.42 * hgPhaseW(sunCos, -0.18);
    if (WF_RAINBOW) {
      rainbowRgb = evalMistRainbow(rd, sunDir, sunVis) * wf.starAndGain.xyz * (0.48 * wf.starAndGain.w);
    }
    if (WF_WARM_RIM) {
      warmRim = evalWarmMistRim(rd, sunDir, sunVis, wf.sunInfo.y) * wf.starAndGain.xyz * (0.28 * wf.starAndGain.w);
    }
  }
  let mistBaseCol = in.mistStarAndIsRim.xyz * (0.72 + phase * 2.4) + in.mistSkyAndTime.xyz + warmRim + rainbowRgb;

  let densityScale = in.roLocalAndDensity.w;
  let stepTauScale = in.axisXAndStepTau.w * dt;
  let invSoftDepth = in.axisYAndSoftInv.w;
  let isRim = in.mistStarAndIsRim.w > 0.5;
  let timeScroll = in.mistSkyAndTime.w;
  let windShift16 = in.windShift16;

  // Tightly bound active step indices to the inscribed mist cylinder (`r^2 < 0.8836, |z| < 0.96`)
  // while keeping exact `dt` and `jitter` sample phases.
  let aXY = dot(rdLocal.xy, rdLocal.xy);
  let bXY = dot(roLocal.xy, rdLocal.xy);
  let cXY = dot(roLocal.xy, roLocal.xy) - 0.8836;
  var tActStart = tNear;
  var tActEnd = tFar;
  if (aXY > 1e-12) {
    let discXY = bXY * bXY - aXY * cXY;
    if (discXY <= 0.0) {
      discard;
    }
    let sDisc = sqrt(discXY);
    let invAXY = 1.0 / aXY;
    tActStart = max(tActStart, (-bXY - sDisc) * invAXY);
    tActEnd = min(tActEnd, (-bXY + sDisc) * invAXY);
  } else if (cXY >= 0.0) {
    discard;
  }
  let tz0 = (-0.96 - roLocal.z) * invRd.z;
  let tz1 = (0.96 - roLocal.z) * invRd.z;
  tActStart = max(tActStart, min(tz0, tz1));
  tActEnd = min(tActEnd, max(tz0, tz1));
  if (tActEnd <= tActStart) {
    discard;
  }

  let tBase = tNear + jitter * dt;
  let invDt = 1.0 / max(dt, 1e-9);
  let iStart = max(0, i32(ceil((tActStart - tBase) * invDt - 1e-5)));
  let iEnd = min(stepCount - 1, i32(floor((tActEnd - tBase) * invDt + 1e-5)));
  if (iEnd < iStart) {
    discard;
  }

  var stepTAcc = tBase + f32(iStart) * dt;
  var stepPos = roLocal + rdLocal * stepTAcc;
  let stepQ = rdLocal * dt;
  var billowPos = vec2<f32>(stepPos.x * 2.2 + stepPos.y * 1.3, stepPos.z * 2.4 + timeScroll) * 1.6 - windShift16;
  let stepBillow = vec2<f32>(stepQ.x * 2.2 + stepQ.y * 1.3, stepQ.z * 2.4) * 1.6;
  var depthRamp = (sceneDistM - stepTAcc) * invSoftDepth;
  let stepDepthRamp = -dt * invSoftDepth;
  let noDepthClamp = !hasSceneDepth || ((sceneDistM - tActEnd) * invSoftDepth >= 1.0);

  var transmittance: f32 = 1.0;
  var accumWeight: f32 = 0.0;

  for (var i: i32 = iStart; i <= iEnd; i = i + 1) {
    if (transmittance < 0.02) {
      break;
    }
    let q = stepPos;
    let bCoord = billowPos;
    let curDepthRamp = depthRamp;
    stepPos = stepPos + stepQ;
    billowPos = billowPos + stepBillow;
    depthRamp = depthRamp + stepDepthRamp;

    let r2xy = dot(q.xy, q.xy);
    if (r2xy >= 0.8836 || q.z <= -0.96 || q.z >= 0.96) {
      continue;
    }
    let radXY = sqrt(r2xy);
    let radialFalloff = 1.0 - smoothstep(0.18, 0.94, radXY);
    if (radialFalloff <= 0.004 || radialFalloff * densityScale <= 0.002) {
      continue;
    }
    var verticalShape: f32;
    if (isRim) {
      verticalShape = 1.0 - smoothstep(0.25, 0.96, abs(q.z));
    } else {
      verticalShape = exp(-max(0.0, q.z + 0.45) * 1.4) *
        smoothstep(-0.96, -0.42, q.z) *
        (1.0 - smoothstep(0.35, 0.96, q.z));
    }
    let shape = radialFalloff * verticalShape;
    let shapeScaled = shape * densityScale;
    if (shape <= 0.004 || shapeScaled <= 0.002) {
      continue;
    }

    let billowBase = fbm2W(bCoord);
    let basePlumeMask = select(1.0 - smoothstep(-0.25, 0.45, q.z), 0.25, isRim);
    var billow = billowBase;
    if (basePlumeMask > 0.0) {
      let plumeCurl = vnoise2W(bCoord * 1.65 + vec2<f32>(radXY * 1.35, timeScroll * 1.35));
      billow = mix(billowBase, billowBase * 0.76 + plumeCurl * 0.24, basePlumeMask);
    }
    let density = shapeScaled * clamp(billow * 1.38 - 0.16, 0.0, 1.0);
    if (density <= 0.002) {
      continue;
    }

    let stepTau = density * stepTauScale;
    let stepT = exp(-stepTau);
    let depthWeight = select(clamp(curDepthRamp, 0.0, 1.0), 1.0, noDepthClamp);
    let scatterWt = transmittance * (1.0 - stepT) * depthWeight;
    accumWeight = accumWeight + scatterWt * (1.02 + 0.20 * q.z);
    transmittance = transmittance * stepT;
  }

  let alpha = clamp(1.0 - transmittance, 0.0, 0.92);
  if (alpha <= 0.003) {
    discard;
  }
  let accumLight = mistBaseCol * accumWeight;
  return vec4<f32>(accumLight * in.atmos.w + in.atmos.xyz * alpha, alpha);
}

// ============================================================================
// 3. Soft Mist Billboards (`vsBillboard` / `fsBillboard`)
// ============================================================================

struct BillboardVIn {
  @location(0) corner: vec4<f32>, // x,y in [-1,1], z,w uv in [0,1]
};

struct BillboardVOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) camRelPos: vec3<f32>,
  // xy: local quad [-1,1], zw: pre-rotated & drifted noise UV
  @location(1) localAndDrift: vec4<f32>,
  // xyz: atmos.inScatter, w: atmos.transmittance
  @location(2) atmos: vec4<f32>,
  // x: maxAlphaScale, y: invSoftDepth, z: sunVis, w: hoisted quadratic warm-rim scale
  @location(3) @interpolate(flat) metaMaxDepthSun: vec4<f32>,
  // xyz: sunDir, w: hoisted rainbow day-gate gain
  @location(4) @interpolate(flat) sunDir: vec4<f32>,
  @location(5) @interpolate(flat) sunPhaseScale: vec3<f32>,
  @location(6) @interpolate(flat) baseLitColor: vec3<f32>,
};

@vertex
fn vsBillboard(in: BillboardVIn, @builtin(instance_index) instIdx: u32) -> BillboardVOut {
  let inst = billboardInstances[instIdx];
  let center = inst.centerAndRadius.xyz;
  let radius = inst.centerAndRadius.w;
  let opacity = inst.style0.x;
  let isRim = inst.style0.y > 0.5;
  let maxAlphaScale = opacity * select(1.0, wf.camUp.w, isRim);

  var out: BillboardVOut;
  if (opacity <= 0.002 || maxAlphaScale <= 0.003 || radius <= 0.0) {
    out.pos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    out.camRelPos = vec3<f32>(0.0);
    out.localAndDrift = vec4<f32>(0.0);
    out.atmos = vec4<f32>(0.0);
    out.metaMaxDepthSun = vec4<f32>(0.0);
    out.sunDir = vec4<f32>(0.0, 0.0, 1.0, 0.0);
    out.sunPhaseScale = vec3<f32>(0.0);
    out.baseLitColor = vec3<f32>(0.0);
    return out;
  }

  // Tightly scale the circumscribed polygon to the exact `softRadial * maxAlphaScale > 0.003` disk.
  let rMax = sqrt(max(0.0, 1.0 - sqrt(0.003 / maxAlphaScale)));
  let p = in.corner.xy * rMax;
  let camRelPos = center + wf.camRight.xyz * (p.x * radius) + wf.camUp.xyz * (p.y * radius);
  let atm = waterfallAtmosAt(camRelPos);

  let seedAngleRad = inst.style0.w;
  let ca = cos(seedAngleRad);
  let sa = sin(seedAngleRad);
  let sunDir = safeNormalizeW(frame.sunDir.xyz, vec3<f32>(0.0, 0.0, 1.0));
  let sunVis = clamp(frame.sunDir.w, 0.0, 1.0);
  let skyAmbient = mix(vec3<f32>(0.03, 0.04, 0.06), vec3<f32>(0.24, 0.34, 0.48), 0.2 + 0.8 * sunVis) *
    max(wf.sunInfo.x, 0.16);
  let rimGain = select(1.0, 1.85, isRim);
  let foamCol = wf.foamLook.xyz;
  let uvScale = select(2.5, 2.1, isRim);
  let rotUv = vec2<f32>(p.x * ca - p.y * sa, p.x * sa + p.y * ca);
  let driftCoord = rotUv * uvScale + vec2<f32>(inst.style0.z * 1.3, -wf.slab1.w * 0.14);
  let sunColorBase = wf.starAndGain.xyz * (sunVis * wf.starAndGain.w * rimGain) * foamCol;
  let ambientColor = skyAmbient * (2.0 * rimGain) * foamCol;

  // Hoist per-instance warm-rim base and rainbow daylight gate out of `fsBillboard`.
  var warmQuadScale: f32 = 0.0;
  var baseLit = sunColorBase * 0.74 + ambientColor;
  if (WF_WARM_RIM && WF_SUN_LIT && sunVis > 0.05 && wf.sunInfo.y > 0.01) {
    let warmFactor = smoothstep(0.05, 0.45, sunVis) * clamp(wf.sunInfo.y, 0.0, 1.0) * (0.24 * wf.starAndGain.w);
    baseLit = baseLit + (vec3<f32>(1.22, 0.74, 0.42) * wf.starAndGain.xyz) * (0.28 * warmFactor);
    warmQuadScale = 0.72 * warmFactor;
  }
  var rainbowDayGain: f32 = 0.0;
  if (WF_RAINBOW && WF_SUN_LIT && sunVis > 0.15 && sunDir.z > 0.02) {
    rainbowDayGain = 0.42 * wf.starAndGain.w * smoothstep(0.15, 0.45, sunVis) * smoothstep(0.02, 0.22, sunDir.z);
  }

  out.pos = frame.viewProj * vec4<f32>(camRelPos, 1.0);
  out.camRelPos = camRelPos;
  out.localAndDrift = vec4<f32>(p, driftCoord);
  out.atmos = vec4<f32>(atm.inScatter, atm.transmittance);
  out.metaMaxDepthSun = vec4<f32>(maxAlphaScale, 1.0 / max(0.5, inst.style1.z), sunVis, warmQuadScale);
  out.sunDir = vec4<f32>(sunDir, rainbowDayGain);
  out.sunPhaseScale = sunColorBase * 2.4;
  out.baseLitColor = baseLit;
  return out;
}

@fragment
fn fsBillboard(in: BillboardVOut) -> @location(0) vec4<f32> {
  let p = in.localAndDrift.xy;
  let r2 = dot(p, p);
  if (r2 >= 1.0) {
    discard;
  }

  let radialMask = 1.0 - r2;
  let softRadial = radialMask * radialMask;
  let maxAlphaScale = in.metaMaxDepthSun.x;
  if (softRadial * maxAlphaScale <= 0.003) {
    discard;
  }

  let rawD = sampleDepthRaw(in.pos.xy);
  if (rawD >= 0.0 && in.pos.z <= rawD) {
    discard;
  }

  let cloudBase = fbm2W(in.localAndDrift.zw);
  let plumeCurl = vnoise2W(in.localAndDrift.zw * 1.85 + vec2<f32>(p.x * 0.65, -wf.slab1.w * 0.11));
  let cloudTex = cloudBase * 0.80 + plumeCurl * 0.20;
  let density = softRadial * smoothstep(0.12, 0.86, cloudTex);
  let preAlpha = density * maxAlphaScale;
  if (preAlpha <= 0.003) {
    discard;
  }

  let sunVis = in.metaMaxDepthSun.z;
  var rd = vec3<f32>(0.0);
  var softFade: f32 = 1.0;
  if (rawD > 0.0 || (WF_SUN_LIT && sunVis > 1e-4)) {
    let dist2 = dot(in.camRelPos, in.camRelPos);
    let invDist = inverseSqrt(max(dist2, 1e-10));
    rd = in.camRelPos * invDist;
    if (rawD > 0.0) {
      let distM = dist2 * invDist;
      let sceneDistM = readSceneDistFromRaw(rawD, rd);
      softFade = clamp((sceneDistM - distM) * in.metaMaxDepthSun.y, 0.0, 1.0);
    }
  }
  let alpha = clamp(preAlpha * softFade, 0.0, 0.88);
  if (alpha <= 0.003) {
    discard;
  }

  var phase: f32 = 0.0;
  var specTint = vec3<f32>(0.0);
  if (WF_SUN_LIT && sunVis > 1e-4) {
    let sunCos = dot(rd, in.sunDir.xyz);
    let invS0 = inverseSqrt(max(1.2704 - 1.04 * sunCos, 0.001));
    let invS1 = inverseSqrt(max(1.04 + 0.40 * sunCos, 0.001));
    phase = (0.034835834 * (invS0 * invS0 * invS0)) + (0.030557749 * (invS1 * invS1 * invS1));
    var specMul = vec3<f32>(0.0);
    if (WF_RAINBOW && in.sunDir.w > 0.0) {
      let cosAnti = -sunCos;
      if (cosAnti > 0.720 && cosAnti < 0.772) {
        let t = clamp((cosAnti - 0.720) / (0.772 - 0.720), 0.0, 1.0);
        let env = smoothstep(0.0, 0.18, t) * (1.0 - smoothstep(0.82, 1.0, t));
        let rr = wfRainbowBell(t, 0.27, 0.24) + 0.34 * wfRainbowBell(t, 0.87, 0.16);
        let gg = wfRainbowBell(t, 0.50, 0.26);
        let bb = wfRainbowBell(t, 0.77, 0.24);
        specMul = vec3<f32>(rr, gg, bb) * (env * in.sunDir.w);
      }
    }
    if (WF_WARM_RIM && in.metaMaxDepthSun.w > 0.0) {
      let rimAlign = clamp(sunCos * 0.5 + 0.5, 0.0, 1.0);
      specMul = specMul + vec3<f32>(1.22, 0.74, 0.42) * (in.metaMaxDepthSun.w * rimAlign * rimAlign);
    }
    specTint = specMul * wf.starAndGain.xyz;
  }
  let topHighlight = 0.88 + 0.26 * p.y;
  let lit = (in.baseLitColor + in.sunPhaseScale * phase + specTint) * topHighlight;

  return vec4<f32>((lit * in.atmos.w + in.atmos.xyz) * alpha, alpha);
}
