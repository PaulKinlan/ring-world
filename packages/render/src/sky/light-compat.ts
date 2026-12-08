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
  lightUniforms(ring, view.timeS, light, repairedMask);
  const sM = absS(view);
  lightAtInto(ring, sM, view.u, view.timeS, scratchSample, repairedMask);
  sunDir[0] = scratchSample.sunDirLocal[0];
  sunDir[1] = scratchSample.sunDirLocal[1];
  sunDir[2] = scratchSample.sunDirLocal[2];
  sunDir[3] = scratchSample.sunVisible;
  const c = ring.star.colorRGB;
  sunColor[0] = c[0];
  sunColor[1] = c[1];
  sunColor[2] = c[2];
  sunColor[3] = ring.star.angularRadiusRad;
  const dayS = dayLengthS(ring);
  const daySec = dayS > 0 ? floorMod(view.timeS, dayS) : view.timeS;
  time[0] = daySec;
  time[1] = dayS > 0 ? daySec / dayS : 0;
};
