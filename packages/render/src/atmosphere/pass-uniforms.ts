// Per-frame uniform packing and pipeline specialization selection for AtmospherePass.
import type { FrameContext, RingSpec } from '@arcward/core';
import type { createLightSample } from '@arcward/light';
import { ringFraction } from '../frame/view.ts';
import { hasCylinderLightSources } from '../sky/cylinder-sources.ts';
import { ringAirThicknessM } from '../sky/geometry.ts';
import { frameLightAtInto, frameLightUniforms } from '../sky/light-compat.ts';
import { frameAtmosSunCosFloor, frameAtmosWarmth } from './lut.ts';
import {
  atmosLightKindForRing,
  finiteNonNeg,
  finiteOr,
  selectAtmosPipelineKey,
  wrapAtmosAbsS,
} from './pass-shared.ts';

interface AtmosUniformPackResult {
  readonly warmth: number;
  readonly valid: boolean;
  readonly variantKey: number;
}

export function computeAtmosWarmthAndLighting(
  ctx: FrameContext,
  ring: RingSpec,
  localLight: ReturnType<typeof createLightSample>,
  cylinderSources: boolean,
): { readonly warmth: number; readonly fromSources: boolean } {
  const halfW = 0.5 * ring.widthM;
  const viewU = finiteOr(ctx.view.u);
  const timeS = finiteOr(ctx.timeS);
  const camUClamped = Math.min(halfW, Math.max(-halfW, viewU));
  const safeAbsS = wrapAtmosAbsS(ctx.view, ring.circumferenceM);
  frameLightAtInto(ring, safeAbsS, camUClamped, timeS, localLight, cylinderSources);
  const fromSources = cylinderSources && hasCylinderLightSources(ring);
  const rawWarmth = frameAtmosWarmth(
    ring,
    safeAbsS,
    timeS,
    localLight.sunVisible,
    localLight.sunDirLocal[2],
    cylinderSources,
  );
  const warmth = Number.isFinite(rawWarmth) ? Math.min(1, Math.max(0, rawWarmth)) : 0;
  return { warmth, fromSources };
}

export function packAtmosFrameUniforms(
  ctx: FrameContext,
  ring: RingSpec,
  verticalTau: number,
  airThicknessM: number,
  warmth: number,
  fromSources: boolean,
  localLight: ReturnType<typeof createLightSample>,
  cylinderSources: boolean,
  d: Float32Array,
  fallbackLight: Float32Array,
): AtmosUniformPackResult {
  const R = ring.radiusM;
  const halfW = 0.5 * ring.widthM;
  const circumferenceM = ring.circumferenceM;
  const viewTs0 = finiteOr(ctx.view.ts0);
  const viewS = finiteOr(ctx.view.s);
  const viewU = finiteOr(ctx.view.u);
  const viewH = finiteOr(ctx.view.h);
  const timeS = finiteOr(ctx.timeS);
  const rawCamSNorm = ringFraction(viewTs0, viewS, circumferenceM);
  const camSNorm = Number.isFinite(rawCamSNorm) ? rawCamSNorm : 0;
  const eh = viewH / R;
  const rc = 1 - eh;
  const airOverR = airThicknessM / R;
  const cAir = (airOverR - eh) * (2 - airOverR - eh);
  const u0Norm = viewU / halfW;
  const u0OverR = viewU / R;
  const insideNearSlab = eh > -0.1 && eh < airOverR && Math.abs(u0Norm) <= 1 ? 1 : 0;

  let sunDx = 0;
  let sunDy = 0;
  let sunDz = 1;
  let sunCosFloor = -1;
  if (fromSources) {
    // The sources' light, from the axis side of the floor (frameAtmosSunCosFloor).
    sunDx = localLight.sunDirLocal[0];
    sunDy = localLight.sunDirLocal[1];
    sunDz = localLight.sunDirLocal[2];
    sunCosFloor = frameAtmosSunCosFloor(ring, cylinderSources);
  } else if (ring.light.kind === 'squares') {
    const sy = -u0OverR;
    const sz = rc;
    const len = Math.max(Math.hypot(sy, sz), 1e-5);
    if (Number.isFinite(len)) {
      sunDy = sy / len;
      sunDz = sz / len;
    }
  } else if (ring.light.kind === 'orbital') {
    const sd = localLight.sunDirLocal;
    const sx = finiteOr(sd[0]);
    const sy = finiteOr(sd[1]);
    const sz = finiteOr(sd[2], 1);
    const len = Math.max(Math.hypot(sx, sy, sz), 1e-5);
    if (Number.isFinite(len)) {
      sunDx = sx / len;
      sunDy = sy / len;
      sunDz = sz / len;
    }
  } else {
    sunCosFloor = 0;
  }

  const tint = ring.atmosphere.tintRGB;
  const tintR = finiteNonNeg(tint[0]);
  const tintG = finiteNonNeg(tint[1]);
  const tintB = finiteNonNeg(tint[2]);
  const star = ring.star.colorRGB;
  d[0] = camSNorm;
  d[1] = eh;
  d[2] = rc;
  d[3] = cAir;
  d[4] = u0Norm;
  d[5] = 1 / airThicknessM;
  d[6] = airOverR;
  d[7] = verticalTau;
  d[8] = airThicknessM;
  d[9] = airThicknessM - viewH;
  d[10] = 2 - airOverR - eh;
  d[11] = 1 / halfW;
  d[12] = halfW - viewU;
  d[13] = halfW + viewU;
  d[14] = R;
  d[15] = 1 / R;
  d[16] = tintR;
  d[17] = tintG;
  d[18] = tintB;
  d[19] = insideNearSlab;
  d[20] = finiteNonNeg(star[0], 1);
  d[21] = finiteNonNeg(star[1], 1);
  d[22] = finiteNonNeg(star[2], 1);
  d[23] = sunCosFloor;
  d[24] = finiteNonNeg(localLight.skyLight);
  d[25] = warmth;
  d[26] = sunDx;
  d[27] = sunDy;
  d[28] = sunDz;
  d[29] = tintR * 0.008;
  d[30] = tintG * 0.011;
  d[31] = tintB * 0.016;

  if ((d[7] ?? 0) <= 0 || (d[8] ?? 0) <= 0) {
    return { warmth, valid: false, variantKey: 0 };
  }
  const variantKey = selectAtmosPipelineKey(
    d[19] ?? 0,
    d[6] ?? 0,
    d[9] ?? 0,
    d[2] ?? 0,
    d[7] ?? 0,
    d[24] ?? 0,
    atmosLightKindForRing(ring),
  );

  frameLightUniforms(ring, timeS, fallbackLight, cylinderSources);
  for (let i = 0; i < 16; i++) {
    const v = fallbackLight[i] ?? 0;
    d[32 + i] = Number.isFinite(v) ? v : 0;
  }

  return { warmth, valid: true, variantKey };
}

export function hasValidInitAtmosphere(ring: RingSpec, verticalTau: number): boolean {
  const initAirM = finiteNonNeg(ringAirThicknessM(ring));
  return (
    Number.isFinite(ring.radiusM) &&
    ring.radiusM > 0 &&
    Number.isFinite(ring.widthM) &&
    ring.widthM > 0 &&
    Number.isFinite(ring.circumferenceM) &&
    ring.circumferenceM > 0 &&
    Math.fround(verticalTau) > 0 &&
    Math.fround(initAirM) > 0
  );
}
