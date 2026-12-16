// WGSL shader composition for `GroundCoverPass` (lit grass/foliage and slim prepass).
import { FRAME_UNIFORMS_WGSL } from '@arcward/core';
import { AMBIENT_BIND_GROUP, ambientSampleWgsl } from '../ambient/resources.ts';
import { SEASON_LOOK_WGSL } from '../season-look/index.ts';
import { shadowAtWgsl } from '../shadows/shadow-at.ts';
import foliageWgsl from '../vegetation-look/foliage.wgsl?raw';
import windWgsl from '../vegetation-look/wind.wgsl?raw';
import { composeWgsl, OCTAHEDRAL_WGSL } from '../wgsl/index.ts';
import groundcoverWgsl from './groundcover.wgsl?raw';
import { GROUNDCOVER_F16_ALIASES_WGSL, GROUNDCOVER_F32_ALIASES_WGSL } from './hiz-cull.ts';

const GC_POS_ANCHOR = '  @builtin(position) pos: vec4<f32>,';
const GC_POS_INVARIANT = '  @invariant @builtin(position) pos: vec4<f32>,';
const GC_WIND_ANCHOR = [
  '  let dsCam = select(bladeCamS + localS, pollenDsCam, isPollen);',
  '  let duCam = select(bladeCamU + localU, pollenDuCam, isPollen);',
  '  let wpH = select(groundH + slopeLift + localH, pollenWpH, isPollen);',
].join('\n');
const GC_WIND_HOOKED = [
  '  let windDist2 = rootCamS * rootCamS + rootCamU * rootCamU;',
  '  var sharedWind = vec3<f32>(0.0);',
  '  if (!isPollen && motionScale > 0.0 && lv > 0.0 && bladeHeight > 0.0 && windDist2 <= 2304.0) {',
  '    let windWorldSU = (params.windOrigin.xy + frame.originToCamera.xy) + vec2<f32>(bladeCamS, bladeCamU);',
  '    sharedWind = windBladeDisplacement(windWorldSU, bladeHeight, lv, 1.0, angleU, frame.wind) * (motionScale * select(1.0, 0.08, isLitter));',
  '  }',
  '  let dsCam = select(bladeCamS + localS + sharedWind.x, pollenDsCam, isPollen);',
  '  let duCam = select(bladeCamU + localU + sharedWind.y, pollenDuCam, isPollen);',
  '  let wpH = select(groundH + slopeLift + localH + sharedWind.z, pollenWpH, isPollen);',
].join('\n');
const GC_LIT_BEGIN_MARKER = '  // @gc-lit-begin';
const GC_LIT_END_MARKER = '  // @gc-lit-end';
const GC_FOLIAGE_BEGIN_MARKER = '// @gc-foliage-begin';
const GC_FOLIAGE_END_MARKER = '// @gc-foliage-end';
const GC_LIT_BLOCK_HOOKED = [
  '  let sunPeak = max(sunCol.r, max(sunCol.g, sunCol.b));',
  '  // Hue-preserving f16 cap (<= 2048) guarantees grass/pollen f16 radiance stays <= 28000 < 65504 even under 1e6 star radiance.',
  '  let sunDirectH = gcvec3(sunCol * select(1.0, 2048.0 / max(sunPeak, 2048.0), sunPeak > 2048.0));',
  '  if (ao < 0.0) {',
  '    let shimmerH = gcf16(min(-ao, 2.0));',
  '    let backDotH = max(gcf16(-dot(V, L)), gcf16(0.0));',
  '    let forwardMieH = backDotH * backDotH;',
  '    let shH = gcf16(clamp(shadowAt(in.camRelPos, vec3<f32>(0.0, 0.0, 1.0)), 0.0, 1.0));',
  '    let pollenWeightH = sunVisH * (gcf16(0.45) + gcf16(0.95) * shH) * (gcf16(0.95) + gcf16(1.45) * forwardMieH) * shimmerH;',
  '    let pollenLit = vec3<f32>((colH * pollenWeightH) * sunDirectH);',
  '    return vec4<f32>(gcHdrClamp(pollenLit), 1.0);',
  '  }',
  '  let invScreen = select(frame.viewport.zw, frame.internalSize.zw, frame.internalSize.x > 0.5 && frame.internalSize.y > 0.5);',
  '  let screenUv = in.pos.xy * invScreen;',
  '  let occH = gcf16(clamp(ambientAt(screenUv, 1.0, distM), 0.0, 2.0));',
  '  let aoH = gcf16(clamp(ao, 0.0, 2.0));',
  '  var color = vec3<f32>(albH * gcvec3(hemi) * (occH * aoH));',
  '  if (sunVis > 1e-4) {',
  '    let sh = shadowAt(in.camRelPos, N);',
  '    if (sh > 0.0) {',
  '      let wrapDiffuseH = max(gcf16(0.0), (gcf16(rawNdotL) + gcf16(0.65)) * gcf16(1.0 / 1.65));',
  '      let vDotL = dot(V, L);',
  '      // |V + L|^2 for unit V and L, shared by the blade highlight and the foliage sheen.',
  '      let hvLen2 = 2.0 + 2.0 * vDotL;',
  '      let invHv = inverseSqrt(max(hvLen2, 1e-10));',
  '      var specWeightH = gcf16(0.0);',
  '      var translucentH = gcvec3(gcf16(0.0));',
  '      var tipRimH = gcvec3(gcf16(0.0));',
  '      if (lv > 1e-4) {',
  '        let lvH = gcf16(clamp(lv, 0.0, 1.0));',
  '        if (vLen2 < 1225.0) {',
  '          let nDotHVec = rawNdotL + curNdotV;',
  '          if (hvLen2 > 1e-8 && nDotHVec > 0.0) {',
  '            let ndothH = min(gcf16(nDotHVec * invHv), gcf16(1.0));',
  '            if (ndothH > gcf16(0.35)) {',
  '              let h2 = ndothH * ndothH;',
  '              let h4 = h2 * h2;',
  '              let h8 = h4 * h4;',
  '              specWeightH = h8 * h8 * gcf16(0.06) * sunVisH * lvH;',
  '            }',
  '          }',
  '        }',
  '        let backDot = max(-vDotL, 0.0);',
  '        if (backDot > 1e-4) {',
  '          let backCube = gcf16(backDot * backDot * backDot);',
  '          translucentH =',
  '            colH * gcvec3(gcf16(1.1), gcf16(1.25), gcf16(0.55)) * sunColH * (backCube * sunVisH * gcf16(0.55) * lvH);',
  '        }',
  '        let tipMask = smoothstep(gcf16(0.45), gcf16(0.98), lvH);',
  '        let omv = clamp(gcf16(1.0) - gcf16(curNdotV), gcf16(0.0), gcf16(1.0));',
  '        let tipFresnel = omv * omv * omv;',
  '        tipRimH =',
  '          mix(albH, sunColH, gcf16(0.45)) * sunColH * (tipMask * tipFresnel * sunVisH * gcf16(0.22));',
  '      }',
  '      let directBladeH = (albH * (wrapDiffuseH * sunVisH * gcf16(2.15)) + gcvec3(specWeightH)) * sunDirectH;',
  '      let shAoH = gcf16(min(sh, 1.0)) * aoH;',
  '      let baseLit = color + vec3<f32>((directBladeH + translucentH + tipRimH) * shAoH);',
  `      ${GC_FOLIAGE_BEGIN_MARKER}`,
  '      // shadeFoliage(baseLit, alb, N, V, L, sunCol * sunVis, 0.35, sh) specialised for blades:',
  '      // N, V and L are already unit and dot(N, V), dot(N, L), dot(V, L) and |V + L| are known,',
  '      // so the three re-normalisations and the half and back vectors reduce to scalars.',
  '      color = max(baseLit, vec3<f32>(0.0));',
  '      let fSun = max(sunCol * sunVis, vec3<f32>(0.0));',
  '      if (dot(fSun, fSun) > 1e-12) {',
  '        const F_TRANS: f32 = 1.0 - 0.35;',
  '        var fN = N;',
  '        var fNdotV = curNdotV;',
  '        var fNdotL = rawNdotL;',
  '        if (curNdotV < 0.0) {',
  '          fN = foliageSafeNormalize(N - 1.4 * curNdotV * V, -N);',
  '          fNdotV = dot(fN, V);',
  '          fNdotL = dot(fN, L);',
  '        }',
  '        let fAlb = max(alb, vec3<f32>(0.0));',
  '        let fWrap = max(fNdotL + 0.48, 0.0) * (1.0 / 1.48);',
  '        let wrapLift = max(fWrap - max(fNdotL, 0.0), 0.0) * (0.58 * F_TRANS);',
  '        // dot(V, -normalize(L + 0.35 N)); |L + 0.35 N|^2 = 1.1225 + 0.7 dot(N, L) >= 0.4225.',
  '        let vNegDotB = -(vDotL + 0.35 * fNdotV);',
  '        var backTerm = 0.0;',
  '        if (vNegDotB > 0.0) {',
  '          let vDotBack = min(vNegDotB * inverseSqrt(1.1225 + 0.7 * fNdotL), 1.0);',
  '          backTerm = vDotBack * (vDotBack * vDotBack * 1.45 + sqrt(vDotBack) * 0.22);',
  '        }',
  '        let revWrap = max(0.40 - fNdotL, 0.0) * (1.0 / 1.40);',
  '        let transAmount = F_TRANS * (0.45 + 0.55 * F_TRANS);',
  '        let fScatter = foliageTransmissionTint(fAlb) * ((backTerm + revWrap * 0.34) * transAmount);',
  '        var sheen = 0.0;',
  '        if (fNdotL > -0.08) {',
  '          let fNdoth = select(1.0, clamp((fNdotL + fNdotV) * invHv, 0.0, 1.0), hvLen2 > 1e-10);',
  '          let fh2 = fNdoth * fNdoth;',
  '          let fh4 = fh2 * fh2;',
  '          let fh16 = fh4 * fh4 * fh4 * fh4;',
  '          let omv = 1.0 - clamp(fNdotV, 0.0, 1.0);',
  '          let sheenMask = smoothstep(-0.08, 0.28, fNdotL) * (0.35 + 0.65 * (omv * omv * omv));',
  '          sheen = fh16 * 0.08 * F_TRANS * sheenMask;',
  '        }',
  '        let fVis = clamp(sh, 0.0, 1.0);',
  '        color = color + (fAlb * wrapLift + fScatter + vec3<f32>(sheen)) * (fSun * fVis * (2.2 * FOLIAGE_INV_PI));',
  '      }',
  `      ${GC_FOLIAGE_END_MARKER}`,
  '    }',
  '  }',
  '  color = gcHdrClamp(color);',
].join('\n');

const GC_PREPASS_WGSL = /* wgsl */ `
// Evaluates windAt once and folds invariant wind terms (dir, perp, wsu, spatialWave, leanAmp,
// oscAmp, scaleH) across current and previous frames for vsPrepass motion vectors (#736).
fn gcWindDispDual(
  worldPos: vec2<f32>,
  bladeHeight: f32,
  lv: f32,
  phase: f32,
  wind: vec4<f32>,
  dtS: f32,
  evalPrev: bool,
) -> mat2x3<f32> {
  let samp = windAt(worldPos, wind);
  let flex = lv * lv;
  let vel = samp.xy;
  let gust = samp.z;
  let velMag2 = dot(vel, vel);
  if (velMag2 < 1e-8 && gust <= 0.0) {
    return mat2x3<f32>(vec3<f32>(0.0), vec3<f32>(0.0));
  }
  let invSpeed = inverseSqrt(max(velMag2, 1e-8));
  let speed = velMag2 * invSpeed;
  let dir = select(vec2<f32>(0.8574929, 0.51449576), vel * invSpeed, speed >= 1e-4);
  let perp = vec2<f32>(-dir.y, dir.x);
  let wsu = windWrapPeriod2(worldPos, WIND_PERIOD_M, INV_WIND_PERIOD_M);
  let spatialWave = wsu.x * 0.24543693 + wsu.y * 0.14726216;
  let meanSpeed = min(length(wind.xy), 18.0);
  let freqs = vec2<f32>(1.35 + 0.14 * meanSpeed, 2.15 + 0.11 * meanSpeed);
  let zM = lv * bladeHeight;
  let leanAmp = min(speed * 0.055, 1.15);
  let oscAmp = (0.045 + 0.028 * min(speed, 14.0)) * (0.35 + 0.65 * gust);
  let scaleH = min(bladeHeight * 0.85, 1.4);
  let zClamp = lv * bladeHeight * 0.38;

  let wtCur = windWrapPeriod2(wind.w * freqs, WIND_TAU, 1.0 / WIND_TAU);
  let swayC = wtCur.x + spatialWave + phase + gust * 1.6 + zM * 0.18;
  let crossC = wtCur.y - spatialWave * 0.75 + phase * 1.37 + gust * 2.2;
  let hC = dir * ((leanAmp + sin(swayC) * oscAmp) * flex) + perp * (cos(crossC) * (oscAmp * 0.45) * flex);
  let r2C = dot(hC, hC);
  let dCur = select(
    vec3<f32>(0.0),
    vec3<f32>(hC.x * scaleH, hC.y * scaleH, -min(r2C * scaleH * 0.32, zClamp)),
    r2C > 0.0,
  );

  var dPrev = vec3<f32>(0.0);
  if (evalPrev) {
    let wtPrev = windWrapPeriod2((wind.w - dtS) * freqs, WIND_TAU, 1.0 / WIND_TAU);
    let swayP = wtPrev.x + spatialWave + phase + gust * 1.6 + zM * 0.18;
    let crossP = wtPrev.y - spatialWave * 0.75 + phase * 1.37 + gust * 2.2;
    let hP = dir * ((leanAmp + sin(swayP) * oscAmp) * flex) + perp * (cos(crossP) * (oscAmp * 0.45) * flex);
    let r2P = dot(hP, hP);
    dPrev = select(
      vec3<f32>(0.0),
      vec3<f32>(hP.x * scaleH, hP.y * scaleH, -min(r2P * scaleH * 0.32, zClamp)),
      r2P > 0.0,
    );
  }
  return mat2x3<f32>(dCur, dPrev);
}

struct PrepassVOut {
  @invariant @builtin(position) pos: vec4<f32>,
  @location(0) camRelPos: vec3<f32>,
  @location(1) nrm: vec3<f32>,
  // Previous frame UV*w with jitter bias pre-folded so fsPrepass only does 1 divide + sub.
  @location(2) prevUvW: vec3<f32>,
};

// Prepass vertex shader sharing invariant clip position with \`vs\`, skipping albedo/AO/bloom
// interpolators, reusing one \`windAt\` lookup across current/previous wind, and projecting
// \`prevClip\` once per vertex.
@vertex
fn vsPrepass(in: VIn, @builtin(instance_index) instIdx: u32) -> PrepassVOut {
  let inst = clumps[instIdx];
  let rootCamS = inst.rootAndHeight.x;
  let rootCamU = inst.rootAndHeight.y;
  let groundH = inst.rootAndHeight.z;
  let cellHeightM = inst.rootAndHeight.w;

  let slope = inst.slopeFadeWidth.xy;
  let baseWidthM = inst.slopeFadeWidth.w;

  let cellSeed = inst.packed.z;
  let angleU = f32(inst.packed.w & 0xffffu) * (1.0 / 65535.0);
  let microKind = (inst.packed.w >> 24u) & 0xffu;
  let isReed = microKind == 1u;
  let isLitter = microKind == 2u;
  let isPollen = microKind == 3u;
  let motionScale = params.windOrigin.z;
  let driftT = params.windOrigin.w * motionScale;

  let bladeIdx = in.bladeVert.x;
  let lv = in.bladeVert.y;
  let side = in.bladeVert.z;
  let radialScale = in.bladeVert.w;

  let bHash = hashU32(cellSeed ^ (u32(bladeIdx) * 0x9e3779b1u + 0x85ebca77u));
  let br0 = hashToUnit(bHash);
  let br1 = hashToUnit(hashU32(bHash ^ 0xc2b2ae3du));

  let bAngle = angleU * TAU + bladeIdx * 2.3999632 + (br0 - 0.5) * 0.65;
  let facing = vec2<f32>(cos(bAngle), sin(bAngle));
  let across = vec2<f32>(-facing.y, facing.x);

  let spreadMul = select(select(1.0, 0.62, isReed), 2.05, isLitter);
  let spreadR = radialScale * (0.04 + 0.09 * br1) * spreadMul;
  const COS_09: f32 = 0.62160997;
  const SIN_09: f32 = 0.78332691;
  let rootOffset = vec2<f32>(
    facing.x * COS_09 - facing.y * SIN_09,
    facing.y * COS_09 + facing.x * SIN_09,
  ) * spreadR;
  let bladeCamS = rootCamS + rootOffset.x;
  let bladeCamU = rootCamU + rootOffset.y;
  let bladeS = bladeCamS + frame.originToCamera.x;
  let bladeU = bladeCamU + frame.originToCamera.y;

  let bladeHeight = cellHeightM * mix(0.68, 1.16, br1);
  var w = baseWidthM * (1.0 - lv * 0.88);
  if (isReed) {
    w = baseWidthM * (1.0 - lv * 0.78 + 0.25 * smoothstep(0.74, 0.96, lv));
  } else if (isLitter) {
    w = baseWidthM * (0.45 + 0.85 * sin(lv * 3.14159265));
  }
  let baseLocalS = across.x * side * w;
  let baseLocalU = across.y * side * w;
  let lv2 = lv * lv;
  var localH = -0.02 + lv * bladeHeight * (1.0 - 0.24 * lv2 * (0.55 + 0.55 * br0));
  if (isReed) {
    localH = -0.02 + lv * bladeHeight * (1.0 - 0.16 * lv2 * (0.45 + 0.45 * br0));
  } else if (isLitter) {
    localH = -0.006 + lv * bladeHeight * (0.48 - 0.34 * lv2) + (1.0 - abs(side)) * 0.008;
  }
  let slopeLift = dot(slope, rootOffset);

  var windDisp: f32 = 0.0;
  var sharedWind = vec3<f32>(0.0);
  var pWindDisp: f32 = 0.0;
  var pSharedWind = vec3<f32>(0.0);
  let windDist2 = rootCamS * rootCamS + rootCamU * rootCamU;
  let evalPrevWind = motionScale > 0.0 && abs(params.worldParams.w) > 1e-6 && windDist2 <= 784.0;
  if (lv > 0.0 && !isPollen) {
    let windStr = params.worldParams.y * motionScale;
    var swayOsc = 0.0;
    if (windStr > 1e-5) {
      let windArg = params.wind.xyz + bladeS * WIND_KS + bladeU * WIND_KU;
      let gust = sin(windArg.x);
      let wave = sin(windArg.y + gust * 1.35);
      let flutter = cos(windArg.z) * 0.2;
      swayOsc = (wave * 0.22 + flutter * 0.08) * windStr;
    }
    if (isLitter) {
      windDisp = (1.65 + 0.95 * br0 + swayOsc * 0.08) * lv * bladeHeight;
    } else if (isReed) {
      windDisp = (0.08 + 0.14 * br0) * lv2 * bladeHeight + (0.20 + swayOsc * 0.92) * lv2 * lv * bladeHeight;
    } else {
      windDisp = (0.24 + 0.22 * br0 + swayOsc) * lv2 * bladeHeight;
    }

    if (evalPrevWind) {
      let pWindStr = params.prevWind.w * motionScale;
      var pSwayOsc = 0.0;
      if (pWindStr > 1e-5) {
        let pWindArg = params.prevWind.xyz + bladeS * WIND_KS + bladeU * WIND_KU;
        let pGust = sin(pWindArg.x);
        let pWave = sin(pWindArg.y + pGust * 1.35);
        let pFlutter = cos(pWindArg.z) * 0.2;
        pSwayOsc = (pWave * 0.22 + pFlutter * 0.08) * pWindStr;
      }
      if (isLitter) {
        pWindDisp = (1.65 + 0.95 * br0 + pSwayOsc * 0.08) * lv * bladeHeight;
      } else if (isReed) {
        pWindDisp = (0.08 + 0.14 * br0) * lv2 * bladeHeight + (0.20 + pSwayOsc * 0.92) * lv2 * lv * bladeHeight;
      } else {
        pWindDisp = (0.24 + 0.22 * br0 + pSwayOsc) * lv2 * bladeHeight;
      }
    }

    if (motionScale > 0.0 && bladeHeight > 0.0 && windDist2 <= 2304.0) {
      let windWorldSU = (params.windOrigin.xy + frame.originToCamera.xy) + vec2<f32>(bladeCamS, bladeCamU);
      let swMul = motionScale * select(1.0, 0.08, isLitter);
      let dual = gcWindDispDual(
        windWorldSU,
        bladeHeight,
        lv,
        angleU,
        frame.wind,
        params.worldParams.w,
        evalPrevWind,
      );
      sharedWind = dual[0] * swMul;
      pSharedWind = dual[1] * swMul;
    }
  }

  var pollenDsCam: f32 = 0.0;
  var pollenDuCam: f32 = 0.0;
  var pollenWpH: f32 = 0.0;
  var pollenPhase: f32 = 0.0;
  var driftS: f32 = 0.0;
  var driftU: f32 = 0.0;
  var driftH: f32 = 0.0;
  if (isPollen) {
    let mHash = hashU32(bHash ^ 0x27d4eb2fu);
    pollenPhase = hashToUnit(mHash) * TAU;
    let mOffS = (br0 - 0.5) * 0.90;
    let mOffU = (br1 - 0.5) * 0.90;
    let mBaseH = cellHeightM * mix(0.45, 1.15, hashToUnit(hashU32(mHash ^ 0x517cc1b7u)));
    driftS = sin(driftT * 0.55 + pollenPhase) * 0.22 * motionScale;
    driftU = cos(driftT * 0.43 + pollenPhase * 1.31) * 0.22 * motionScale;
    driftH = sin(driftT * 0.38 + pollenPhase * 0.73) * 0.14 * motionScale;
    let fleckR = baseWidthM * mix(0.75, 1.25, br1);
    let fy = lv * 2.0 - 1.0;
    let fx = side * (1.0 - abs(fy) * 0.75);
    pollenDsCam = rootCamS + mOffS + driftS + across.x * fx * fleckR;
    pollenDuCam = rootCamU + mOffU + driftU + across.y * fx * fleckR;
    pollenWpH = groundH + mBaseH + driftH + fy * fleckR;
  }

  let localS = baseLocalS + facing.x * windDisp;
  let localU = baseLocalU + facing.y * windDisp;
  let dsCam = select(bladeCamS + localS + sharedWind.x, pollenDsCam, isPollen);
  let duCam = select(bladeCamU + localU + sharedWind.y, pollenDuCam, isPollen);
  let wpH = select(groundH + slopeLift + localH + sharedWind.z, pollenWpH, isPollen);

  let camH = frame.cameraRing.z;
  let invR = 1.0 / max(1000.0, frame.ring.x);
  let theta = dsCam * invR;
  let halfTheta = 0.5 * theta;
  let s1 = sincSafe(theta);
  let s2 = sincSafe(halfTheta);
  let sinTheta = theta * s1;
  let sinHalf = halfTheta * s2;
  let cosTheta = 1.0 - 2.0 * sinHalf * sinHalf;

  let camRelPos = vec3<f32>(
    dsCam * s1 - wpH * sinTheta,
    duCam,
    (wpH - camH) + dsCam * (s2 * sinHalf) - 2.0 * wpH * (sinHalf * sinHalf),
  );

  var prevCamRelPos = camRelPos;
  if (evalPrevWind) {
    if (isPollen) {
      let prevDriftT = (params.windOrigin.w - params.worldParams.w) * motionScale;
      let pDriftS = sin(prevDriftT * 0.55 + pollenPhase) * 0.22 * motionScale;
      let pDriftU = cos(prevDriftT * 0.43 + pollenPhase * 1.31) * 0.22 * motionScale;
      let pDriftH = sin(prevDriftT * 0.38 + pollenPhase * 0.73) * 0.14 * motionScale;
      let dDsR = (pDriftS - driftS) * (1.0 - wpH * invR);
      let dDu = pDriftU - driftU;
      let dH = pDriftH - driftH;
      prevCamRelPos = camRelPos + vec3<f32>(
        dDsR * cosTheta - dH * sinTheta,
        dDu,
        dDsR * sinTheta + dH * cosTheta,
      );
    } else if (lv > 0.0) {
      let dDsR = ((facing.x * pWindDisp + pSharedWind.x) - (facing.x * windDisp + sharedWind.x)) * (1.0 - wpH * invR);
      let dDu = (facing.y * pWindDisp + pSharedWind.y) - (facing.y * windDisp + sharedWind.y);
      let dH = pSharedWind.z - sharedWind.z;
      prevCamRelPos = camRelPos + vec3<f32>(
        dDsR * cosTheta - dH * sinTheta,
        dDu,
        dDsR * sinTheta + dH * cosTheta,
      );
    }
  }

  let bladeLocalN = vec3<f32>(
    -facing.x * 0.35 + across.x * side * 0.25,
    -facing.y * 0.35 + across.y * side * 0.25,
    0.88,
  ) * select(1.0558643, 1.0209383, abs(side) > 0.5);
  let tLen2 = 1.0 + dot(slope, slope);
  let terrainLocalN = vec3<f32>(-slope.x, -slope.y, 1.0) * inverseSqrt(tLen2);
  let nBlend = select(0.55, 0.80, isLitter);
  let rawBlendedN = mix(bladeLocalN, terrainLocalN, nBlend);
  let blendedLocalN = rawBlendedN * inverseSqrt(max(dot(rawBlendedN, rawBlendedN), 1e-8));
  let worldN = vec3<f32>(
    blendedLocalN.x * cosTheta - blendedLocalN.z * sinTheta,
    blendedLocalN.y,
    blendedLocalN.x * sinTheta + blendedLocalN.z * cosTheta,
  );

  let pClip = frame.prevViewProj * vec4<f32>(prevCamRelPos, 1.0);
  let pBias = vec2<f32>(0.5 + frame.jitter.x * 0.5, 0.5 - frame.jitter.y * 0.5);

  var out: PrepassVOut;
  out.pos = frame.viewProj * vec4<f32>(camRelPos, 1.0);
  out.camRelPos = camRelPos;
  out.nrm = worldN;
  out.prevUvW = vec3<f32>(
    pClip.x * 0.5 + pClip.w * pBias.x,
    -pClip.y * 0.5 + pClip.w * pBias.y,
    pClip.w,
  );
  return out;
}

struct PrepassOut {
  @location(0) normalRoughness: vec4<f32>,
  @location(1) motion: vec2<f32>,
};

@fragment
fn fsPrepass(in: PrepassVOut) -> PrepassOut {
  // octEncode is scale-invariant and worldN is unit at all 3 vertices; defer inverseSqrt to
  // back-facing flips only (N.z >= 0.28 guarantees the n.z < 0 fold branch never triggers).
  var N = gcvec3(in.nrm);
  let v = gcvec3(-in.camRelPos);
  let nDotV = dot(N, v);
  if (nDotV < gcf16(0.0)) {
    let nLen2 = dot(N, N);
    if (nLen2 > gcf16(1e-4)) {
      N = N * inverseSqrt(nLen2);
      let nDotVNorm = dot(N, v);
      let invVLen2 = gcf16(1.0) / max(dot(v, v), gcf16(1e-4));
      N = N - (gcf16(1.4) * nDotVNorm * invVLen2) * v;
      N = N * inverseSqrt(max(dot(N, N), gcf16(1e-4)));
    }
  }
  if (N.z < gcf16(0.28)) {
    N.z = gcf16(0.28);
  }
  let octP = N.xy * (gcf16(0.5) / max(abs(N.x) + abs(N.y) + N.z, gcf16(1e-4))) + gcf16(0.5);

  var motionUv = vec2<f32>(2.0, 2.0);
  if (in.prevUvW.z > 1e-6) {
    motionUv = in.pos.xy * frame.internalSize.zw - in.prevUvW.xy / in.prevUvW.z;
  }

  // Flag byte 3 = opaque procedural groundcover foliage.
  var out: PrepassOut;
  out.normalRoughness = vec4<f32>(vec2<f32>(octP), 0.62, 3.0 / 255.0);
  out.motion = motionUv;
  return out;
}
`;

/** Composes groundcover.wgsl with invariant clip position, optional shader-f16, and the 4 M1.5 hooks (`vs` + `fs`). */
export function buildGroundCoverShaderWgsl(useF16 = false): string {
  for (const [label, anchor] of [
    ['position output', GC_POS_ANCHOR],
    ['wind hook', GC_WIND_ANCHOR],
    ['lighting hook start', GC_LIT_BEGIN_MARKER],
    ['lighting hook end', GC_LIT_END_MARKER],
  ] as const) {
    if (!groundcoverWgsl.includes(anchor)) {
      throw new Error(`groundcover.wgsl ${label} anchor not found`);
    }
  }
  const litStart = groundcoverWgsl.indexOf(GC_LIT_BEGIN_MARKER);
  const litEnd = groundcoverWgsl.indexOf(GC_LIT_END_MARKER);
  if (litEnd < litStart) {
    throw new Error('groundcover.wgsl lighting block markers inverted');
  }
  const withLit =
    groundcoverWgsl.slice(0, litStart) +
    GC_LIT_BLOCK_HOOKED +
    groundcoverWgsl.slice(litEnd + GC_LIT_END_MARKER.length);
  const hooked = withLit
    .replace(GC_POS_ANCHOR, GC_POS_INVARIANT)
    .replace(GC_WIND_ANCHOR, GC_WIND_HOOKED);
  return composeWgsl(
    useF16 ? GROUNDCOVER_F16_ALIASES_WGSL : GROUNDCOVER_F32_ALIASES_WGSL,
    FRAME_UNIFORMS_WGSL,
    SEASON_LOOK_WGSL,
    OCTAHEDRAL_WGSL,
    ambientSampleWgsl(AMBIENT_BIND_GROUP),
    shadowAtWgsl(1, useF16),
    foliageWgsl,
    windWgsl,
    hooked,
  );
}

/** Slim prepass-only WGSL for grass (`vsPrepass` + `fsPrepass`), omitting shadowAt/ambientAt/foliageWgsl. */
export function buildGroundCoverPrepassShaderWgsl(useF16 = false): string {
  const vsIdx = groundcoverWgsl.indexOf('@vertex');
  if (vsIdx < 0) {
    throw new Error('groundcover.wgsl @vertex anchor not found');
  }
  const prepassPrelude = groundcoverWgsl.slice(0, vsIdx);
  return composeWgsl(
    useF16 ? GROUNDCOVER_F16_ALIASES_WGSL : GROUNDCOVER_F32_ALIASES_WGSL,
    FRAME_UNIFORMS_WGSL,
    OCTAHEDRAL_WGSL,
    windWgsl,
    prepassPrelude,
    GC_PREPASS_WGSL,
  );
}

export const GROUNDCOVER_SHADER_WGSL = buildGroundCoverShaderWgsl(false);
export const GROUNDCOVER_SHADER_F16_WGSL = buildGroundCoverShaderWgsl(true);
export const GROUNDCOVER_PREPASS_SHADER_WGSL = buildGroundCoverPrepassShaderWgsl(false);
export const GROUNDCOVER_PREPASS_SHADER_F16_WGSL = buildGroundCoverPrepassShaderWgsl(true);
