// Per-frame zero-allocation ribbon/mist packing, sunlight queries, and uniform packing for WaterfallsPass.
import type { WaterLook } from '@arcward/content';
import { type FrameContext, floorMod, TILE_BASE_M } from '@arcward/core';
import { createLightSample } from '@arcward/light';
import { frameAtmosSunCosFloor, frameAtmosWarmth } from '../atmosphere/lut.ts';
import { NEAR_M } from '../frame/camera.ts';
import { skyVerticalTau } from '../sky/atmosphere.ts';
import { AIR_THICKNESS_1G_M } from '../sky/geometry.ts';
import { frameLightAtInto } from '../sky/light-compat.ts';
import { MAX_HERO_MIST_VOLUMES, type VisibleWaterfall } from './cull.ts';
import { type RapidsTuning, WATERFALL_FEATURE_KIND } from './features.ts';
import {
  MAX_MIST_BILLBOARDS,
  MIST_BILLBOARD_INSTANCE_FLOATS,
  MIST_VOLUME_INSTANCE_FLOATS,
} from './mist.ts';
import {
  finiteOr,
  MAX_RIBBON_INSTANCES,
  RIBBON_INSTANCE_FLOATS,
  WATERFALL_PARAMS_BYTES,
  WATERFALL_PARAMS_FLOATS,
} from './pass-shared.ts';
import { ribbonLipOverlapM, ribbonPlungeSinkM } from './ribbon.ts';

interface WaterfallsFrameScratch {
  readonly paramsData: Float32Array<ArrayBuffer>;
  readonly ribbonData: Float32Array<ArrayBuffer>;
  readonly billboardData: Float32Array<ArrayBuffer>;
  readonly volumeData: Float32Array<ArrayBuffer>;
  readonly visPool: VisibleWaterfall[];
  readonly visible: VisibleWaterfall[];
  readonly scratchLight: ReturnType<typeof createLightSample>;
  readonly scratchFeatLight: ReturnType<typeof createLightSample>;
  readonly camState: {
    camTs0: number;
    camS: number;
    camU: number;
    camH: number;
    yaw: number;
    pitch: number;
    fovRad: number;
    aspect: number;
    heightPx: number;
  };
}

export function createWaterfallsFrameScratch(): WaterfallsFrameScratch {
  return {
    paramsData: new Float32Array(WATERFALL_PARAMS_FLOATS),
    ribbonData: new Float32Array(MAX_RIBBON_INSTANCES * RIBBON_INSTANCE_FLOATS),
    billboardData: new Float32Array(MAX_MIST_BILLBOARDS * MIST_BILLBOARD_INSTANCE_FLOATS),
    volumeData: new Float32Array(MAX_HERO_MIST_VOLUMES * MIST_VOLUME_INSTANCE_FLOATS),
    visPool: [],
    visible: [],
    scratchLight: createLightSample(),
    scratchFeatLight: createLightSample(),
    camState: {
      camTs0: 0,
      camS: 0,
      camU: 0,
      camH: 0,
      yaw: 0,
      pitch: 0,
      fovRad: 1.2,
      aspect: 16 / 9,
      heightPx: 1,
    },
  };
}

export function packVisibleWaterfallRibbons(
  scratch: WaterfallsFrameScratch,
  ribbonCount: number,
  circumferenceM: number,
  widthM: number,
  foamGainRaw: number,
): void {
  const rData = scratch.ribbonData;
  const halfW = 0.5 * widthM;
  const foamGain = finiteOr(foamGainRaw, 1.45);
  for (let i = 0; i < ribbonCount; i++) {
    const v = scratch.visible[i] as VisibleWaterfall;
    const f = v.feature;
    const o = i * RIBBON_INSTANCE_FLOATS;
    const absLipS = f.ts0 * TILE_BASE_M + f.s;
    const sNorm = floorMod(absLipS / circumferenceM, 1);
    const uNormRing = Math.max(-1, Math.min(1, f.u / Math.max(1, halfW)));
    const kindId =
      f.kind === 'rimCascade'
        ? WATERFALL_FEATURE_KIND.rimCascade
        : f.kind === 'dryCascade'
          ? WATERFALL_FEATURE_KIND.dryCascade
          : WATERFALL_FEATURE_KIND.waterfall;

    rData[o] = v.lipMinusCamS;
    rData[o + 1] = v.lipMinusCamU;
    rData[o + 2] = f.lipH;
    rData[o + 3] = f.dropM;
    rData[o + 4] = f.widthM;
    rData[o + 5] = f.chuteRunM;
    rData[o + 6] = f.flowDirS;
    rData[o + 7] = f.flowDirU;
    rData[o + 8] = f.dischargeM3s;
    rData[o + 9] = v.opacityScale;
    rData[o + 10] = kindId;
    rData[o + 11] = sNorm;
    rData[o + 12] = uNormRing;
    rData[o + 13] = ribbonLipOverlapM(f.widthM, f.chuteRunM);
    rData[o + 14] = ribbonPlungeSinkM(f.dropM);
    rData[o + 15] = foamGain;
  }
}

export function anyDrawnWaterfallSunLit(
  scratch: WaterfallsFrameScratch,
  ctx: FrameContext,
  ribbonCount: number,
  timeS: number,
  cylinderSources: boolean,
): boolean {
  if (finiteOr(scratch.scratchLight.sunVisible, 0) > 1e-4) return true;
  const ring = ctx.ring;
  const C = ring.circumferenceM;
  const lightTimeS = Number.isFinite(ctx.timeS) ? ctx.timeS : timeS;
  for (let i = 0; i < ribbonCount; i++) {
    const f = (scratch.visible[i] as VisibleWaterfall).feature;
    const absLipS = floorMod(f.ts0 * TILE_BASE_M + f.s, C);
    frameLightAtInto(ring, absLipS, f.u, lightTimeS, scratch.scratchFeatLight, cylinderSources);
    if (finiteOr(scratch.scratchFeatLight.sunVisible, 0) > 1e-4) return true;
  }
  return false;
}

export function writeWaterfallUniformParams(
  scratch: WaterfallsFrameScratch,
  device: GPUDevice,
  paramsBuf: GPUBuffer,
  ctx: FrameContext,
  camAbsS: number,
  timeS: number,
  look: WaterLook,
  rapidsTuning: RapidsTuning,
  reducedMotion: boolean,
  cylinderSources: boolean,
): boolean {
  const ring = ctx.ring;
  const R = Math.max(1000, ring.radiusM);
  const halfW = Math.max(1, 0.5 * ring.widthM);
  const camSNorm = floorMod(camAbsS / ring.circumferenceM, 1);
  const u0OverR = ctx.view.u / R;
  const u0Norm = Math.max(-1, Math.min(1, ctx.view.u / halfW));
  const eh = ctx.view.h / R;
  const rc = 1 - eh;

  const atmosDensity = finiteOr(ring.atmosphere.density, 0);
  const gravityG = finiteOr(ring.gravityG, 1);
  const airThicknessM = atmosDensity > 0 ? AIR_THICKNESS_1G_M / Math.max(0.25, gravityG) : 0;
  const airOverR = airThicknessM / R;
  const cAir = (airOverR - eh) * (2 - airOverR - eh);
  const insideNearSlab =
    airOverR > 0 && ctx.view.h >= 0 && ctx.view.h < airThicknessM && Math.abs(u0Norm) <= 1 ? 1 : 0;
  const rawVerticalTau = skyVerticalTau(ring);
  const verticalTau = finiteOr(rawVerticalTau, 0);
  const hasAtmos = verticalTau > 0 && airThicknessM > 0;

  const lightTimeS = Number.isFinite(ctx.timeS) ? ctx.timeS : timeS;
  frameLightAtInto(ring, camAbsS, ctx.view.u, lightTimeS, scratch.scratchLight, cylinderSources);
  const sunVis = finiteOr(scratch.scratchLight.sunVisible, 0);
  const sunZ = finiteOr(scratch.scratchLight.sunDirLocal[2], 0);
  const skyLight = Math.max(0, finiteOr(scratch.scratchLight.skyLight, 0));
  const warmth = finiteOr(
    frameAtmosWarmth(ring, camAbsS, lightTimeS, sunVis, sunZ, cylinderSources),
    0,
  );
  const sunCosFloor = frameAtmosSunCosFloor(ring, cylinderSources);

  const cy = Math.cos(ctx.view.yaw);
  const sy = Math.sin(ctx.view.yaw);
  const cp = Math.cos(ctx.view.pitch);
  const sp = Math.sin(ctx.view.pitch);
  const tint = ring.atmosphere.tintRGB;
  const tintR = finiteOr(tint[0], 0);
  const tintG = finiteOr(tint[1], 0);
  const tintB = finiteOr(tint[2], 0);
  const star = ring.star.colorRGB;
  const starR = finiteOr(star[0], 1);
  const starG = finiteOr(star[1], 1);
  const starB = finiteOr(star[2], 1);
  const d = scratch.paramsData;

  d[0] = camSNorm;
  d[1] = eh;
  d[2] = rc;
  d[3] = cAir;
  d[4] = u0Norm;
  d[5] = airOverR;
  d[6] = verticalTau;
  d[7] = airThicknessM;
  d[8] = airThicknessM - ctx.view.h;
  d[9] = 2 - airOverR - eh;
  d[10] = 1 / halfW;
  d[11] = R;
  d[12] = halfW - ctx.view.u;
  d[13] = halfW + ctx.view.u;
  d[14] = NEAR_M;
  d[15] = timeS;
  d[16] = skyLight;
  d[17] = warmth;
  d[18] = insideNearSlab;
  d[19] = sunCosFloor;
  d[20] = tintR * 0.008;
  d[21] = tintG * 0.011;
  d[22] = tintB * 0.016;
  d[23] = 1 / R;
  d[24] = tintR;
  d[25] = tintG;
  d[26] = tintB;
  d[27] = 1; // hasDepthTex
  d[28] = starR;
  d[29] = starG;
  d[30] = starB;
  d[31] = 1.15; // mistScatterGain
  d[32] = finiteOr(look.scatterRGB[0], 0);
  d[33] = finiteOr(look.scatterRGB[1], 0);
  d[34] = finiteOr(look.scatterRGB[2], 0);
  d[35] = finiteOr(look.roughness, 0.15);
  d[36] = finiteOr(look.foamRGB[0], 1);
  d[37] = finiteOr(look.foamRGB[1], 1);
  d[38] = finiteOr(look.foamRGB[2], 1);
  d[39] = finiteOr(rapidsTuning.foamBrightness, 1);
  // Camera right = (-sin yaw, cos yaw, 0) & up = (-sin pitch * cos yaw, -sin pitch * sin yaw, cos pitch)
  d[40] = -sy;
  d[41] = cy;
  d[42] = 0;
  d[43] = u0OverR;
  d[44] = -sp * cy;
  d[45] = -sp * sy;
  d[46] = cp;
  d[47] = 1.15; // rimColumnBoost
  // Camera forward = (cos pitch * cos yaw, cos pitch * sin yaw, sin pitch); w = reducedMotion flag
  d[48] = cp * cy;
  d[49] = cp * sy;
  d[50] = sp;
  d[51] = reducedMotion ? 1 : 0;

  device.queue.writeBuffer(paramsBuf, 0, d.buffer, d.byteOffset, WATERFALL_PARAMS_BYTES);
  return hasAtmos;
}
