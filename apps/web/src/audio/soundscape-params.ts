// Pure soundscape parameter mapping shared by `audio/soundscape-boot.ts` and unit tests.
// Kept separate from `soundscape-boot.ts` so `flags/audio-soundscape.ts` can re-export the pure
// helper without preventing Vite/Rolldown from code-splitting `soundscape-boot.ts`.
import type { SoundscapeParams } from '@arcward/audio';
import type { CraftTelemetry, LightSample, RingPos, RingSpec } from '@arcward/core';
import { resolveCraftSoundscape } from '../craft/soundscape-bridge.ts';
import type { WorldAcousticProbe } from './world-probe.ts';
import { isOneillOptionBWindowStrip, safeSNorm } from './world-probe-math.ts';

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
  const wrecked = spec?.condition === 'wrecked';
  const rawDensity = spec?.atmosphere?.density;
  const density =
    wrecked || typeof rawDensity !== 'number' || !Number.isFinite(rawDensity)
      ? 0
      : Math.max(0, rawDensity);
  const safeAirThicknessM =
    Number.isFinite(airThicknessM) && airThicknessM >= 0 ? airThicknessM : 0;
  const safeYawRad = Number.isFinite(yawRad) ? yawRad : 0;
  const safeSpeedMps = Number.isFinite(speedMps) ? Math.max(0, speedMps) : 0;
  const h = Number.isFinite(pos?.h) ? pos.h : 0;
  const u = Number.isFinite(pos?.u) ? pos.u : 0;
  const ts0 = Number.isFinite(pos?.ts0) ? pos.ts0 : 0;
  const s = Number.isFinite(pos?.s) ? pos.s : 0;
  const circM =
    typeof spec?.circumferenceM === 'number' &&
    Number.isFinite(spec.circumferenceM) &&
    spec.circumferenceM > 0
      ? spec.circumferenceM
      : 1;
  const onOptionBWindow = isOneillOptionBWindowStrip(spec, safeSNorm(ts0, s, circM));
  const vacuumSilent = wrecked || density <= 0.005;

  const hasOcean = (spec?.oceanFraction ?? 0) > 0;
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

  if (vacuumSilent || onOptionBWindow) {
    submerged = 0;
    waterProximity = 0;
    waterFlow = 0.25;
    waterPan = 0;
  } else if (probe) {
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

  const widthM =
    typeof spec?.widthM === 'number' && Number.isFinite(spec.widthM) && spec.widthM > 0
      ? spec.widthM
      : 1;
  const rimProximity = math.computeRimWallProximity(u, widthM);
  const rimPan = math.computeRimWallPan(u, safeYawRad);
  const highAltitude = math.computeHighAltitudeFactor(h, safeAirThicknessM, density);
  const craftResolved = resolveCraftSoundscape({
    craft,
    poseSpeedMps: safeSpeedMps,
    surfaceAirDensity: density,
    airThicknessM: safeAirThicknessM,
    heightM: h,
    computeCraftAirspeedFactor: math.computeCraftAirspeedFactor,
  });
  const craftAirspeed = vacuumSilent ? 0 : craftResolved.craftAirspeed;
  if (!vacuumSilent && !onOptionBWindow) {
    if (craftResolved.waterSkimProximity > waterProximity) {
      waterProximity = craftResolved.waterSkimProximity;
    }
    if (craftResolved.waterSkimFlow > waterFlow) {
      waterFlow = craftResolved.waterSkimFlow;
    }
  }

  const sunVis =
    typeof light?.sunVisible === 'number' && Number.isFinite(light.sunVisible)
      ? clamp01(light.sunVisible)
      : 1;
  const skyLit =
    typeof light?.skyLight === 'number' && Number.isFinite(light.skyLight)
      ? clamp01(light.skyLight)
      : 1;
  const daylight = clamp01(0.75 * sunVis + 0.25 * skyLit);

  let enclosure = 0;
  let caveDepth = 0;
  let dripActivity = 0;
  if (
    !vacuumSilent &&
    !onOptionBWindow &&
    effectiveGroundH !== undefined &&
    Number.isFinite(effectiveGroundH)
  ) {
    const depthBelowM = effectiveGroundH - h;
    if (Number.isFinite(depthBelowM) && depthBelowM > 1.2) {
      enclosure = clamp01((depthBelowM - 1.2) / 14);
      caveDepth = clamp01((depthBelowM - 2) / 45);
      const localWetness = probe ? probe.wetness : clamp01(spec?.oceanFraction ?? 0);
      dripActivity =
        hasOcean || depthBelowM > 4 || localWetness > 0.2
          ? clamp01(0.2 + 0.55 * localWetness + 0.25 * caveDepth)
          : 0;
    }
  }

  const hallResonance =
    vacuumSilent || highAltitude >= 0.995 || (safeAirThicknessM > 0 && h >= safeAirThicknessM)
      ? 0
      : clamp01(input.hallResonance ?? 0);

  return {
    airDensity: density,
    airThicknessM: safeAirThicknessM,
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
