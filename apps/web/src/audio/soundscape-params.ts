// Pure soundscape parameter mapping shared by `audio/soundscape-boot.ts` and unit tests.
// Kept separate from `soundscape-boot.ts` so `flags/audio-soundscape.ts` can re-export the pure
// helper without preventing Vite/Rolldown from code-splitting `soundscape-boot.ts`.
import type { SoundscapeParams } from '@arcward/audio';
import type { CraftTelemetry, LightSample, RingPos, RingSpec } from '@arcward/core';
import { resolveCraftSoundscape } from '../craft/soundscape-bridge.ts';
import type { WorldAcousticProbe } from './world-probe.ts';

const SHORE_RANGE_M = 18;
const SUBMERGE_DEPTH_M = 2;

function clamp01(x: number): number {
  if (!(x > 0)) return 0;
  return Math.min(x, 1);
}

export interface SoundscapeAudioMath {
  readonly computeRimWallProximity: (u: number, widthM: number, zoneM?: number) => number;
  readonly computeRimWallPan: (u: number, yawRad: number) => number;
  readonly computeHighAltitudeFactor: (
    heightM: number,
    airThicknessM: number,
    airDensity: number,
  ) => number;
  readonly computeCraftAirspeedFactor?: (speedMps: number) => number;
}

export interface SoundscapePoseInput {
  readonly spec: RingSpec;
  readonly pos: RingPos;
  readonly yawRad: number;
  readonly speedMps: number;
  readonly airThicknessM: number;
  readonly light: Pick<LightSample, 'sunVisible' | 'skyLight'>;
  readonly groundH?: number;
  readonly probe?: WorldAcousticProbe;
  readonly craft?: CraftTelemetry;
  readonly hallResonance?: number;
}

/**
 * Computes sanitized `SoundscapeParams` from current pose, ring spec, local illumination, and
 * optional worldgen spatial probe without requiring live `AudioContext` state.
 */
export function computeSoundscapeSnapshotParams(
  input: SoundscapePoseInput,
  math: SoundscapeAudioMath,
): Partial<SoundscapeParams> {
  const { spec, pos, yawRad, speedMps, airThicknessM, light, groundH, probe, craft } = input;
  const density = Number.isFinite(spec.atmosphere.density)
    ? Math.max(0, spec.atmosphere.density)
    : 0;
  const h = Number.isFinite(pos.h) ? pos.h : 0;

  const hasOcean = (spec.oceanFraction ?? 0) > 0;
  const effectiveGroundH = probe ? probe.groundH : groundH;

  let submerged: number;
  let waterProximity: number;
  let waterFlow: number;
  let waterPan: number;
  let waterfallProximity = 0;
  let waterfallPan = 0;
  let shelter = 0;
  let cliffEcho = 0;
  let foliageRustle = 0;
  let biomeChorus = 0;

  if (probe) {
    submerged = probe.submerged;
    waterProximity = probe.waterProximity;
    waterFlow = probe.waterFlow;
    waterPan = probe.waterPan;
    waterfallProximity = probe.waterfallProximity;
    waterfallPan = probe.waterfallPan;
    shelter = probe.shelter;
    cliffEcho = probe.cliffEcho;
    foliageRustle = probe.foliageRustle;
    biomeChorus = probe.biomeChorus;
  } else {
    submerged = hasOcean && h < 0 ? clamp01(-h / SUBMERGE_DEPTH_M) : 0;
    const shore = hasOcean ? clamp01(1 - Math.abs(h) / SHORE_RANGE_M) : 0;
    waterProximity = Math.max(submerged, shore);
    waterFlow = 0.25;
    waterPan = 0;
  }

  const rimProximity = math.computeRimWallProximity(pos.u, spec.widthM);
  const rimPan = math.computeRimWallPan(pos.u, yawRad);
  const highAltitude = math.computeHighAltitudeFactor(h, airThicknessM, density);
  const craftResolved = resolveCraftSoundscape({
    craft,
    poseSpeedMps: speedMps,
    surfaceAirDensity: density,
    airThicknessM,
    heightM: h,
    computeCraftAirspeedFactor: math.computeCraftAirspeedFactor,
  });
  const craftAirspeed = craftResolved.craftAirspeed;
  if (craftResolved.waterSkimProximity > waterProximity) {
    waterProximity = craftResolved.waterSkimProximity;
  }
  if (craftResolved.waterSkimFlow > waterFlow) {
    waterFlow = craftResolved.waterSkimFlow;
  }

  const sunVis = Number.isFinite(light.sunVisible) ? clamp01(light.sunVisible) : 1;
  const skyLit = Number.isFinite(light.skyLight) ? clamp01(light.skyLight) : 1;
  const daylight = clamp01(0.75 * sunVis + 0.25 * skyLit);

  let enclosure = 0;
  let caveDepth = 0;
  let dripActivity = 0;
  if (effectiveGroundH !== undefined && Number.isFinite(effectiveGroundH)) {
    const depthBelowM = effectiveGroundH - h;
    if (depthBelowM > 1.2) {
      enclosure = clamp01((depthBelowM - 1.2) / 14);
      caveDepth = clamp01((depthBelowM - 2) / 45);
      const localWetness = probe ? probe.wetness : clamp01(spec.oceanFraction ?? 0);
      dripActivity =
        hasOcean || depthBelowM > 4 || localWetness > 0.2
          ? clamp01(0.2 + 0.55 * localWetness + 0.25 * caveDepth)
          : 0;
    }
  }

  const hallResonance =
    density <= 0.005 || highAltitude >= 0.995 || (airThicknessM > 0 && h >= airThicknessM)
      ? 0
      : clamp01(input.hallResonance ?? 0);

  return {
    airDensity: density,
    airThicknessM,
    shelter,
    submerged,
    waterProximity,
    waterFlow,
    waterPan,
    rimProximity,
    rimPan,
    highAltitude,
    enclosure,
    caveDepth,
    dripActivity,
    daylight,
    foliageRustle,
    biomeChorus,
    waterfallProximity,
    waterfallPan,
    cliffEcho,
    craftAirspeed,
    hallResonance,
  };
}
