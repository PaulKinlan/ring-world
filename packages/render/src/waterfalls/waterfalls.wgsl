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
  // xyz: camForward, w: unused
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

fn hash21W(p: vec2<f32>) -> f32 {
  var p3 = fract(vec3<f32>(p.x, p.y, p.x) * 0.1031);
  p3 = p3 + vec3<f32>(dot(p3, vec3<f32>(p3.y + 33.33, p3.z + 33.33, p3.x + 33.33)));
  return fract((p3.x + p3.y) * p3.z);
}

fn vnoise2W(p: vec2<f32>) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let u = f * f * (vec2<f32>(3.0) - 2.0 * f);
  let a = hash21W(i);
  let b = hash21W(i + vec2<f32>(1.0, 0.0));
  let c = hash21W(i + vec2<f32>(0.0, 1.0));
  let d = hash21W(i + vec2<f32>(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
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
  return (1.0 - g2) / (4.0 * WF_PI * pow(denom, 1.5));
}

fn safeNormalizeW(v: vec3<f32>, fallback: vec3<f32>) -> vec3<f32> {
  let len = length(v);
  return select(fallback, v / max(len, 1e-6), len > 1e-6);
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

fn readSceneDistM(pixelPos: vec2<f32>, rd: vec3<f32>) -> f32 {
  if (wf.tintAndDepth.w <= 0.5) {
    return 1e20;
  }
  let dims = vec2<i32>(textureDimensions(depthTex));
  if (dims.x <= 0 || dims.y <= 0) {
    return 1e20;
  }
  let px = clamp(vec2<i32>(pixelPos), vec2<i32>(0), max(vec2<i32>(0), dims - vec2<i32>(1)));
  let rawD = textureLoad(depthTex, px, 0);
  if (rawD <= 0.0) {
    return 1e20;
  }
  let zView = wf.slab1.z / max(rawD, 1e-30);
  return zView / max(dot(rd, wf.camForward.xyz), 1e-4);
}

// Exact reversed-Z scene depth test (`depthCompare: 'greater'`) against the bound `depthTex`
// so WaterfallsPass runs depthless and coalesces directly into `ctx.sharedColorPass` (#1147).
fn occludedBySceneDepth(pixelPos: vec2<f32>, fragDepth: f32) -> bool {
  if (wf.tintAndDepth.w <= 0.5) {
    return false;
  }
  let dims = vec2<i32>(textureDimensions(depthTex));
  if (dims.x <= 0 || dims.y <= 0) {
    return false;
  }
  let px = clamp(vec2<i32>(pixelPos), vec2<i32>(0), max(vec2<i32>(0), dims - vec2<i32>(1)));
  let rawD = textureLoad(depthTex, px, 0);
  return fragDepth <= rawD;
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
  // x: dischargeM3s, y: opacityScale, z: kindId, w: dropM
  @location(3) meta0: vec4<f32>,
  // x: crestMask, y: sNorm, z: uNormRing, w: foamGain
  @location(4) meta1: vec4<f32>,
  // xyz: atmos.inScatter, w: atmos.transmittance
  @location(5) atmos: vec4<f32>,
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

  let p = ribbonProfilePoint(inst, uNorm, vNorm);
  let pu = ribbonProfilePoint(inst, min(0.5, uNorm + 0.01), vNorm);
  let pv = ribbonProfilePoint(inst, uNorm, min(1.0, vNorm + 0.005));

  let dUFwd = pu.x - p.x;
  let dUAcr = pu.y - p.y;
  let dU = vec3<f32>(dirS * dUFwd + rightS * dUAcr, dirU * dUFwd + rightU * dUAcr, pu.z - p.z);

  let dVFwd = pv.x - p.x;
  let dVAcr = pv.y - p.y;
  let dV = vec3<f32>(dirS * dVFwd + rightS * dVAcr, dirU * dVFwd + rightU * dVAcr, pv.z - p.z);

  let nRaw = cross(dU, dV);
  let nLen = max(length(nRaw), 1e-6);
  let nLocal = nRaw / nLen;

  let dsTotal = inst.lipAndDrop.x + dirS * p.x + rightS * p.y;
  let duTotal = inst.lipAndDrop.y + dirU * p.x + rightU * p.y;
  let camH = frame.cameraRing.z;
  let radiusM = wf.slab0.w;

  let camRelPos = cylinderCamRelPos(dsTotal, duTotal, p.z, camH, radiusM);
  let worldN = safeNormalizeW(cylinderRotateNormal(nLocal, dsTotal, radiusM), vec3<f32>(0.0, 0.0, 1.0));
  let arcM = select(length(vec2<f32>(p.x, max(0.0, inst.lipAndDrop.z - p.z))), p.x, vNorm < 0.0);
  let atm = waterfallAtmosAt(camRelPos);

  var out: RibbonVOut;
  out.pos = frame.viewProj * vec4<f32>(camRelPos, 1.0);
  out.camRelPos = camRelPos;
  out.worldN = worldN;
  out.uvInfo = vec4<f32>(uNorm, vNorm, arcM, in.gridPos.z);
  out.meta0 = vec4<f32>(inst.misc0.x, inst.misc0.y, inst.misc0.z, inst.lipAndDrop.w);
  out.meta1 = vec4<f32>(in.gridPos.w, inst.misc0.w, inst.misc1.x, inst.misc1.w);
  out.atmos = vec4<f32>(atm.inScatter, atm.transmittance);
  return out;
}

@fragment
fn fsRibbon(in: RibbonVOut, @builtin(front_facing) isFront: bool) -> @location(0) vec4<f32> {
  if (occludedBySceneDepth(in.pos.xy, in.pos.z)) {
    discard;
  }
  let uNorm = in.uvInfo.x;
  let vNorm = in.uvInfo.y;
  let arcM = in.uvInfo.z;
  let edgeTaper = in.uvInfo.w;
  let opacityScale = in.meta0.y;
  let kindId = in.meta0.z;
  let dropM = in.meta0.w;
  let crestMask = in.meta1.x;
  let isDry = kindId > 3.5;
  let isRim = kindId > 2.5 && kindId < 3.5;

  let distM = length(in.camRelPos);
  let V = -in.camRelPos / max(distM, 1e-5);
  var N = safeNormalizeW(in.worldN, vec3<f32>(0.0, 0.0, 1.0));
  if (!isFront) {
    N = -N;
  }

  let hl = evalLightAtRing(in.meta1.y, in.meta1.z);
  let L = hl.sunDir;
  let sunVis = hl.sunVisible;
  let starCol = wf.starAndGain.xyz;
  let skyAmbient = mix(vec3<f32>(0.03, 0.04, 0.06), vec3<f32>(0.2, 0.3, 0.44), 0.2 + 0.8 * sunVis) *
    max(hl.skyLight, 0.16);

  if (isDry) {
    let stain = fbm2W(vec2<f32>(uNorm * 8.0, vNorm * 22.0));
    let rockCol = mix(vec3<f32>(0.13, 0.14, 0.15), vec3<f32>(0.24, 0.22, 0.2), stain);
    let ndl = max(dot(N, L), 0.0);
    let lit = rockCol * (starCol * (ndl * sunVis * 0.9) + skyAmbient * 1.4);
    let a = smoothstep(0.0, 0.25, edgeTaper) * opacityScale * 0.85;
    return vec4<f32>((lit * in.atmos.w + in.atmos.xyz) * a, a);
  }

  let timeS = wf.slab1.w;
  let q = max(1.0, in.meta0.x);
  let fallSpeed = clamp(5.5 + 0.35 * sqrt(clamp(dropM, 0.0, 500.0)) + 0.18 * sqrt(q), 5.5, 22.0);
  let arcScale = select(0.16, 0.014, isRim);
  let flowV = arcM * arcScale - timeS * fallSpeed * arcScale;
  let streamCoords = vec2<f32>(uNorm * 11.0, flowV * 3.4);
  let fineCoords = vec2<f32>(uNorm * 26.0 + 3.1, flowV * 7.8 - timeS * 0.4);

  let streakNoise = fbm2W(streamCoords);
  let fineNoise = vnoise2W(fineCoords);
  let streakVal = clamp(streakNoise * 0.65 + fineNoise * 0.35, 0.0, 1.0);

  let aero = clamp(smoothstep(0.12, 0.82, vNorm) * 0.62 + crestMask * 0.36, 0.0, 1.0);
  let foamMask = smoothstep(
    0.26,
    0.84,
    clamp((streakVal * (0.58 + 0.56 * aero) + aero * 0.24) * in.meta1.w, 0.0, 1.3),
  );
  let distAtten = 1.0 - smoothstep(120.0, 4500.0, distM);
  let rippleStrength = 0.28 * distAtten;
  let bumpU = (vnoise2W(fineCoords + vec2<f32>(0.15, 0.0)) - fineNoise) * rippleStrength;
  let bumpV = (vnoise2W(fineCoords + vec2<f32>(0.0, 0.15)) - fineNoise) * rippleStrength;
  let pertN = safeNormalizeW(N + vec3<f32>(bumpU, bumpV, 0.0), N);

  let ndotl = max(dot(pertN, L), 0.0);
  let ndotv = max(dot(pertN, V), 0.05);
  let oneMinusV = 1.0 - ndotv;
  let fresnel = 0.04 + 0.96 * oneMinusV * oneMinusV * oneMinusV * (1.0 - foamMask * 0.72);

  var spec = vec3<f32>(0.0);
  if (ndotl > 1e-4 && sunVis > 1e-4) {
    let H = safeNormalizeW(L + V, vec3<f32>(0.0));
    let ndoth = max(dot(pertN, H), 0.0);
    let rough = mix(max(0.06, wf.waterLook.w), 0.48, foamMask);
    let a2 = rough * rough * rough * rough;
    let dDenom = ndoth * ndoth * (a2 - 1.0) + 1.0;
    let D = a2 / (WF_PI * dDenom * dDenom);
    spec = starCol * (min(D * fresnel * ndotl * 0.42, 12.0) * sunVis);
  }

  let bodyRgb = wf.waterLook.xyz * 1.45 * (starCol * (sunVis * (0.48 + 0.78 * ndotl)) + skyAmbient * 2.2);
  let backDot = max(0.0, dot(V, -L));
  let backLit = select(0.0, pow(max(backDot, 1e-6), 2.5), backDot > 1e-6) * 0.65 * sunVis;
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
  @location(1) @interpolate(flat) instIdx: u32,
  // xyz: atmos.inScatter, w: atmos.transmittance (evaluated at box center)
  @location(2) @interpolate(flat) atmos: vec4<f32>,
};

@vertex
fn vsVolume(in: VolumeVIn, @builtin(instance_index) instIdx: u32) -> VolumeVOut {
  let inst = volumeInstances[instIdx];
  let center = inst.centerAndDist.xyz;
  let halfExt = inst.halfExtents.xyz;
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

  var out: VolumeVOut;
  out.pos = frame.viewProj * vec4<f32>(camRelPos, 1.0);
  out.camRelPos = camRelPos;
  out.instIdx = instIdx;
  out.atmos = vec4<f32>(atm.inScatter, atm.transmittance);
  return out;
}

@fragment
fn fsVolume(in: VolumeVOut) -> @location(0) vec4<f32> {
  let inst = volumeInstances[in.instIdx];
  let center = inst.centerAndDist.xyz;
  let halfExt = max(inst.halfExtents.xyz, vec3<f32>(0.5));
  let softDepthM = max(0.5, inst.halfExtents.w);
  let flowDir = inst.flowAndDensity.xy;
  let rightDir = vec2<f32>(-flowDir.y, flowDir.x);
  let densityScale = inst.flowAndDensity.z;
  let isRim = inst.flowAndDensity.w > 0.5;
  let cosT = inst.cylAndSteps.x;
  let sinT = inst.cylAndSteps.y;
  let stepCount = i32(clamp(inst.cylAndSteps.z, 6.0, 14.0));

  let axisX = vec3<f32>(rightDir.x * cosT, rightDir.y, rightDir.x * sinT);
  let axisY = vec3<f32>(flowDir.x * cosT, flowDir.y, flowDir.x * sinT);
  let axisZ = vec3<f32>(-sinT, 0.0, cosT);

  let rd = safeNormalizeW(in.camRelPos, vec3<f32>(0.0, 0.0, 1.0));
  let ro = -center;
  let invHalf = vec3<f32>(1.0) / halfExt;
  let roLocal = vec3<f32>(dot(ro, axisX), dot(ro, axisY), dot(ro, axisZ)) * invHalf;
  let rdLocal = vec3<f32>(dot(rd, axisX), dot(rd, axisY), dot(rd, axisZ)) * invHalf;

  let safeRdX = select(rdLocal.x, 1e-9, abs(rdLocal.x) < 1e-9);
  let safeRdY = select(rdLocal.y, 1e-9, abs(rdLocal.y) < 1e-9);
  let safeRdZ = select(rdLocal.z, 1e-9, abs(rdLocal.z) < 1e-9);
  let invRd = vec3<f32>(
    select(1.0 / safeRdX, 1e12, abs(rdLocal.x) < 1e-9),
    select(1.0 / safeRdY, 1e12, abs(rdLocal.y) < 1e-9),
    select(1.0 / safeRdZ, 1e12, abs(rdLocal.z) < 1e-9),
  );
  let tA = (-vec3<f32>(1.0) - roLocal) * invRd;
  let tB = (vec3<f32>(1.0) - roLocal) * invRd;
  let tMin3 = min(tA, tB);
  let tMax3 = max(tA, tB);
  let tNear = max(0.0, max(tMin3.x, max(tMin3.y, tMin3.z)));
  let tExit = min(tMax3.x, min(tMax3.y, tMax3.z));

  let sceneDistM = readSceneDistM(in.pos.xy, rd);
  let tFar = min(tExit, sceneDistM);
  if (tFar <= tNear + 0.05) {
    discard;
  }

  let segLen = tFar - tNear;
  let dt = segLen / f32(stepCount);
  let timeS = wf.slab1.w;
  let jitter = ignNoise(in.pos.xy, frame.time.z);

  // Multiple-scattered bright white aerosol spray mist lit by star and sky hemisphere.
  let sunDir = safeNormalizeW(frame.sunDir.xyz, vec3<f32>(0.0, 0.0, 1.0));
  let sunVis = clamp(frame.sunDir.w, 0.0, 1.0);
  let starCol = wf.starAndGain.xyz;
  let sunCos = dot(rd, sunDir);
  let phase = 0.58 * hgPhaseW(sunCos, 0.56) + 0.42 * hgPhaseW(sunCos, -0.18);
  let skyAmbient = mix(vec3<f32>(0.03, 0.04, 0.06), vec3<f32>(0.24, 0.34, 0.48), 0.2 + 0.8 * sunVis) *
    max(wf.sunInfo.x, 0.16);
  let mistBaseCol = (starCol * (sunVis * (0.72 + phase * 2.4) * wf.starAndGain.w) + skyAmbient * 2.1) *
    wf.foamLook.xyz;
  let windShift = vec2<f32>(frame.wind.x, frame.wind.y) * (timeS * 0.015);

  var transmittance: f32 = 1.0;
  var accumLight = vec3<f32>(0.0);

  for (var i: i32 = 0; i < stepCount; i = i + 1) {
    if (transmittance < 0.02) {
      break;
    }
    let t = tNear + (f32(i) + jitter) * dt;
    let q = roLocal + rdLocal * t;
    let radXY = length(q.xy);
    let verticalShape = select(
      exp(-max(0.0, q.z + 0.45) * 1.4) * smoothstep(-0.96, -0.42, q.z) * (1.0 - smoothstep(0.35, 0.96, q.z)),
      1.0 - smoothstep(0.25, 0.96, abs(q.z)),
      isRim,
    );
    let radialFalloff = 1.0 - smoothstep(0.18, 0.94, radXY);
    let shape = radialFalloff * verticalShape;
    if (shape <= 0.004) {
      continue;
    }

    let billowCoord = vec2<f32>(q.x * 2.2 + q.y * 1.3, q.z * 2.4 - timeS * 0.18) - windShift;
    let billow = fbm2W(billowCoord * 1.6);
    let density = shape * clamp(billow * 1.38 - 0.16, 0.0, 1.0) * densityScale;
    if (density <= 0.002) {
      continue;
    }

    let stepTau = density * dt * select(0.028, 0.0026, isRim);
    let stepT = exp(-stepTau);
    let depthWeight = clamp((sceneDistM - t) / softDepthM, 0.0, 1.0);
    let scatterWt = transmittance * (1.0 - stepT) * depthWeight;
    accumLight = accumLight + mistBaseCol * scatterWt * mix(0.82, 1.22, 0.5 + 0.5 * q.z);
    transmittance = transmittance * stepT;
  }

  let alpha = clamp(1.0 - transmittance, 0.0, 0.92);
  if (alpha <= 0.003) {
    discard;
  }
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
  // xy: uv [0, 1], z: radiusM, w: opacity
  @location(1) uvAndStyle: vec4<f32>,
  // x: isRimCascade, y: seedAngleRad, z: softDepthM, w: lifecycleFrac
  @location(2) info: vec4<f32>,
  // xyz: atmos.inScatter, w: atmos.transmittance
  @location(3) atmos: vec4<f32>,
};

@vertex
fn vsBillboard(in: BillboardVIn, @builtin(instance_index) instIdx: u32) -> BillboardVOut {
  let inst = billboardInstances[instIdx];
  let center = inst.centerAndRadius.xyz;
  let radius = inst.centerAndRadius.w;
  let camRelPos = center + wf.camRight.xyz * (in.corner.x * radius) + wf.camUp.xyz * (in.corner.y * radius);
  let atm = waterfallAtmosAt(camRelPos);

  var out: BillboardVOut;
  out.pos = frame.viewProj * vec4<f32>(camRelPos, 1.0);
  out.camRelPos = camRelPos;
  out.uvAndStyle = vec4<f32>(in.corner.z, in.corner.w, radius, inst.style0.x);
  out.info = vec4<f32>(inst.style0.y, inst.style0.w, inst.style1.z, inst.style0.z);
  out.atmos = vec4<f32>(atm.inScatter, atm.transmittance);
  return out;
}

@fragment
fn fsBillboard(in: BillboardVOut) -> @location(0) vec4<f32> {
  let opacity = in.uvAndStyle.w;
  if (opacity <= 0.002) {
    discard;
  }
  let p = in.uvAndStyle.xy * 2.0 - vec2<f32>(1.0);
  let r2 = dot(p, p);
  if (r2 >= 1.0) {
    discard;
  }

  let radialMask = 1.0 - r2;
  let softRadial = radialMask * radialMask;
  let isRim = in.info.x > 0.5;
  let maxAlphaScale = opacity * select(1.0, wf.camUp.w, isRim);
  if (softRadial * maxAlphaScale <= 0.003) {
    discard;
  }
  if (occludedBySceneDepth(in.pos.xy, in.pos.z)) {
    discard;
  }
  let ca = cos(in.info.y);
  let sa = sin(in.info.y);
  let rotUv = vec2<f32>(p.x * ca - p.y * sa, p.x * sa + p.y * ca);
  let timeS = wf.slab1.w;
  let driftCoord = rotUv * select(2.5, 2.1, isRim) + vec2<f32>(in.info.w * 1.3, -timeS * 0.14);
  let cloudTex = fbm2W(driftCoord);
  let density = softRadial * smoothstep(0.12, 0.86, cloudTex);

  let distM = length(in.camRelPos);
  let rd = in.camRelPos / max(distM, 1e-5);
  let sceneDistM = readSceneDistM(in.pos.xy, rd);
  let softFade = clamp((sceneDistM - distM) / max(0.5, in.info.z), 0.0, 1.0);
  let alpha = clamp(density * maxAlphaScale * softFade, 0.0, 0.88);
  if (alpha <= 0.003) {
    discard;
  }

  let sunDir = safeNormalizeW(frame.sunDir.xyz, vec3<f32>(0.0, 0.0, 1.0));
  let sunVis = clamp(frame.sunDir.w, 0.0, 1.0);
  let starCol = wf.starAndGain.xyz;
  let sunCos = dot(rd, sunDir);
  let phase = 0.6 * hgPhaseW(sunCos, 0.52) + 0.4 * hgPhaseW(sunCos, -0.2);
  let skyAmbient = mix(vec3<f32>(0.03, 0.04, 0.06), vec3<f32>(0.24, 0.34, 0.48), 0.2 + 0.8 * sunVis) *
    max(wf.sunInfo.x, 0.16);
  let topHighlight = 0.88 + 0.26 * p.y;
  let rimGain = select(1.0, 1.85, isRim);
  let lit = (starCol * (sunVis * (0.74 + phase * 2.4) * wf.starAndGain.w * rimGain) + skyAmbient * (2.0 * rimGain)) *
    wf.foamLook.xyz * topHighlight;

  return vec4<f32>((lit * in.atmos.w + in.atmos.xyz) * alpha, alpha);
}
