// Bridge between @arcward/light and @arcward/render's FrameUniformWriter (`LightFill`).
// Re-exports @arcward/light's exact WGSL and uniform packer so the sky pass and every CPU
// lighting consumer stay 100% bit-consistent.
import {
  type AxialLine,
  absS,
  type CylinderLightSource,
  floorMod,
  type RingSpec,
  type SunThroughWindows,
} from '@arcward/core';
import {
  axialLineIrradiance,
  CYLINDER_LAMP_DAYLIGHT_W_M2,
  createLightSample,
  cylinderSourcesLightInto,
  cylinderSourcesUniforms,
  dayLengthS,
  frameLightAtInto,
  lightAtInto,
  lightUniforms,
  lightWgsl,
  timeForDayFraction,
  type WindowMirrorState,
  windowBeamCoverage,
  windowMirrorStateInto,
} from '@arcward/light';
import type { LightFill } from '../frame/uniforms.ts';
import {
  AXIAL_LAMP_RGB,
  CYLINDER_LAMP_TUBE_RADIUS,
  hasCylinderLightSources,
  reportCylinderSourcesOverCap,
} from './cylinder-sources.ts';

// `frameLightAtInto` is the one CPU selection (in `@arcward/light`, so `@arcward/sim` reaches it too); render passes import it from here as before.
export {
  dayLengthS as skyDayLengthS,
  frameLightAtInto,
  lightUniforms as packSkyLightBlock,
  lightWgsl as SKY_LIGHT_WGSL,
  timeForDayFraction,
};

const scratchSample = createLightSample();
const scratchMirror: WindowMirrorState = { tiltRad: 0, open: 0 };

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

/**
 * The frame's 16-float light block for `ring` at `timeS` into `out`: a closed cylinder's own sources (`cylinderSourcesUniforms`, kind `LIGHT_KIND_CYLINDER_SOURCES`) when `cylinderSources` is set and the ring lists them (`hasCylinderLightSources`), the ring's scheme (`lightUniforms`) otherwise, so a pass that packs its own copy of the block uploads the same block the frame light holds. Returns how many sources the pack cap left out (0 on the scheme path). Allocates nothing.
 */
export function frameLightUniforms(
  ring: RingSpec,
  timeS: number,
  out: Float32Array,
  cylinderSources: boolean,
  repairedMask = 0,
): number {
  const sources = ring.lightSources;
  if (cylinderSources && sources !== undefined && hasCylinderLightSources(ring)) {
    return cylinderSourcesUniforms(sources, ring.radiusM, timeS, out);
  }
  lightUniforms(ring, timeS, out, repairedMask);
  return 0;
}

/**
 * `LightFill` for `?flags=cylinder-light-sources`: on a closed cylinder that lists light sources
 * the frame light (`sunDir`, `sunColor` and the 16-float light block) comes from the sources, so
 * terrain, trees, water, ground cover, shadows and every shader reading `frame.light` follow them;
 * on any other ring it is `skyLightFill` byte for byte.
 *
 * - The light block is `cylinderSourcesUniforms` (kind `LIGHT_KIND_CYLINDER_SOURCES`), the sun
 *   direction and visibility `cylinderSourcesLightInto` at the camera.
 * - `sunColor.rgb`: the star's colour for window light (the mirrors are taken as spectrally neutral,
 *   so the beam keeps the star's colour), `AXIAL_LAMP_RGB` for lamp light, and the visibility-weighted
 *   mix when both light the camera's floor point.
 * - `sunColor.w` (angular radius of the light's source): the star's for window light (a flat mirror
 *   shows the star at its own angular size), `CYLINDER_LAMP_TUBE_RADIUS` for lamp light (the lamp
 *   line's half-width seen from the wall), the larger contributor's when both light it.
 * - `time` stays the scheme's clock, as `skyLightFill` writes it: every source takes its day length
 *   and phase from the base scheme (decision 2026-12-11-cylinder-light-scenario-sources).
 */
export const cylinderSourcesLightFill: LightFill = (
  ring,
  view,
  sunDir,
  sunColor,
  light,
  time,
  repairedMask = 0,
) => {
  skyLightFill(ring, view, sunDir, sunColor, light, time, repairedMask);
  const sources = ring.lightSources;
  if (sources === undefined || !hasCylinderLightSources(ring)) return;
  const safeTimeS = finiteOr(view.timeS, 0);
  const dropped = cylinderSourcesUniforms(sources, ring.radiusM, safeTimeS, light);
  reportCylinderSourcesOverCap(ring, dropped, 'frame-light');
  const c = ring.circumferenceM;
  const sNorm = floorMod(finiteOr(absS(view), 0), c) / c;
  cylinderSourcesLightInto(sources, ring.radiusM, sNorm, safeTimeS, scratchSample);
  sunDir[0] = scratchSample.sunDirLocal[0];
  sunDir[1] = scratchSample.sunDirLocal[1];
  sunDir[2] = scratchSample.sunDirLocal[2];
  sunDir[3] = scratchSample.sunVisible;
  cylinderLightColourInto(ring, sources, sNorm, safeTimeS, sunColor);
};

/**
 * The colour and angular radius of a closed cylinder's light at `sNorm` and `timeS`, as the frame's
 * `sunColor` holds them, written into `out[0..4)`: rgb is the star's colour for window light and
 * `AXIAL_LAMP_RGB` for lamp light, mixed by each one's visibility there (the first window and first
 * lamp, as packed); `out[3]` is the star's angular radius or `CYLINDER_LAMP_TUBE_RADIUS`, whichever
 * source contributes more. With neither lit, the one source kind present decides (window first).
 * The single rule for `cylinderSourcesLightFill` and the shadow star (`frameStarAt`). Allocates nothing.
 */
export function cylinderLightColourInto(
  ring: RingSpec,
  sources: readonly CylinderLightSource[],
  sNorm: number,
  timeS: number,
  out: { 0: number; 1: number; 2: number; 3: number },
): void {
  let win: SunThroughWindows | undefined;
  let lamp: AxialLine | undefined;
  for (let i = 0; i < sources.length; i++) {
    const s = sources[i] as CylinderLightSource;
    if (s.kind === 'sun-through-windows') win ??= s;
    else lamp ??= s;
  }
  const winVis =
    win === undefined
      ? 0
      : windowBeamCoverage(
          win,
          windowMirrorStateInto(win, timeS, scratchMirror),
          2 * Math.PI * sNorm,
        );
  const lampVis =
    lamp === undefined
      ? 0
      : Math.min(axialLineIrradiance(lamp, ring.radiusM, timeS) / CYLINDER_LAMP_DAYLIGHT_W_M2, 1);
  const total = winVis + lampVis;
  const lampShare = total > 0 ? lampVis / total : win === undefined ? 1 : 0;
  const starShare = 1 - lampShare;
  const star = ring.star.colorRGB;
  out[0] = starShare * finiteNonNeg(star[0], 1) + lampShare * AXIAL_LAMP_RGB[0];
  out[1] = starShare * finiteNonNeg(star[1], 0.92) + lampShare * AXIAL_LAMP_RGB[1];
  out[2] = starShare * finiteNonNeg(star[2], 0.85) + lampShare * AXIAL_LAMP_RGB[2];
  out[3] =
    lampShare > starShare
      ? CYLINDER_LAMP_TUBE_RADIUS
      : Math.max(1e-5, finiteNonNeg(ring.star.angularRadiusRad, 0.00465));
}
