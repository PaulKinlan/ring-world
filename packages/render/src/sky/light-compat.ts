// Bridge between @arcward/light and @arcward/render's FrameUniformWriter (`LightFill`).
// Re-exports @arcward/light's exact WGSL and uniform packer so the sky pass and every CPU
// lighting consumer stay 100% bit-consistent.
import { absS, floorMod } from '@arcward/core';
import {
  createLightSample,
  dayLengthS,
  lightAtInto,
  lightUniforms,
  lightWgsl,
  timeForDayFraction,
} from '@arcward/light';
import type { LightFill } from '../frame/uniforms.ts';

export {
  dayLengthS as skyDayLengthS,
  lightUniforms as packSkyLightBlock,
  lightWgsl as SKY_LIGHT_WGSL,
  timeForDayFraction,
};

const scratchSample = createLightSample();

function finiteOr(v: number, fallback: number): number {
  return Number.isFinite(v) ? v : fallback;
}

function finiteNonNeg(v: number, fallback = 0): number {
  return Number.isFinite(v) && v >= 0 ? v : fallback;
}

/**
 * Allocation-free `LightFill` adapter for `Renderer.uniforms.lightFill` backed directly by
 * `@arcward/light` (`lightUniforms` + `lightAtInto`).
 */
export const skyLightFill: LightFill = (
  ring,
  view,
  sunDir,
  sunColor,
  light,
  time,
  repairedMask = 0,
) => {
  const safeTimeS = finiteOr(view.timeS, 0);
  lightUniforms(ring, safeTimeS, light, repairedMask);
  for (let i = 0; i < light.length; i++) {
    if (!Number.isFinite(light[i])) light[i] = 0;
  }
  const rawSM = absS(view);
  const safeSM = finiteOr(rawSM, 0);
  const safeU = finiteOr(view.u, 0);
  lightAtInto(ring, safeSM, safeU, safeTimeS, scratchSample, repairedMask);
  sunDir[0] = finiteOr(scratchSample.sunDirLocal[0], 0);
  sunDir[1] = finiteOr(scratchSample.sunDirLocal[1], 0);
  sunDir[2] = finiteOr(scratchSample.sunDirLocal[2], 1);
  sunDir[3] = finiteNonNeg(scratchSample.sunVisible, 0);
  const c = ring.star.colorRGB;
  sunColor[0] = finiteNonNeg(c[0], 1);
  sunColor[1] = finiteNonNeg(c[1], 0.92);
  sunColor[2] = finiteNonNeg(c[2], 0.85);
  sunColor[3] = Math.max(1e-5, finiteNonNeg(ring.star.angularRadiusRad, 0.00465));
  const rawDayS = dayLengthS(ring);
  const dayS = Number.isFinite(rawDayS) && rawDayS > 0 ? rawDayS : 0;
  const daySec = dayS > 0 ? floorMod(safeTimeS, dayS) : safeTimeS;
  time[0] = finiteOr(daySec, 0);
  time[1] = dayS > 0 && Number.isFinite(daySec) ? daySec / dayS : 0;
};
