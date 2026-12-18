// Pure soundscape synthesis & world-space proximity parameter mapping (docs/tasks/audio-soundscape.md).
// Shadow edges reduce high-frequency daytime warmth without roaring (docs/design/25-audio.md).
// Rule: nothing called inside the audio quantum render loop allocates objects, closures, or typed arrays.
import {
  type AmbienceParams,
  type AmbienceTargets,
  airDensityScale,
  computeAmbienceTargets,
  DEFAULT_AMBIENCE_PARAMS,
  emptyAmbienceTargets,
} from '../ambience/params.ts';
import { clamp01, clampFinite, writeConstantPowerPan } from './dsp.ts';

export {
  airDensityScale,
  DEFAULT_AIR_THICKNESS_M,
  ringSeedToAudioSeed,
} from '../ambience/params.ts';

/** Query flag activating the macro-space procedural soundscape and directional captions. */
export const AUDIO_SOUNDSCAPE_FLAG = 'audio-soundscape';

/** Maximum distance inside each rim wall (`±widthM / 2`) over which containment shear is audible. */
export const MAX_RIM_ZONE_M = 25_000;

/** Continuous macro-space environment and accessibility parameters for `SoundscapeVoice`. */
export interface SoundscapeParams extends AmbienceParams {
  /** Normalized proximity to either rim wall (`0` mid-ring .. `1` directly against `±widthM / 2`). */
  rimProximity: number;
  /** Listener-frame stereo direction toward nearest rim wall in `[-1, 1]` (`-1` left, `+1` right). */
  rimPan: number;
  /** Upper-slab thin-air factor in `[0, 1]` approaching `airThicknessM`. */
  highAltitude: number;
  /** Cave / overhang / buried chamber acoustic enclosure in `[0, 1]`. */
  enclosure: number;
  /** Deep-chamber RT60 and dark-air resonance scale in `[0, 1]`. */
  caveDepth: number;
  /** Subterranean moisture / water-drip rate scale in `[0, 1]`. */
  dripActivity: number;
  /** Local star illumination in `[0, 1]` (`1` sunny day, `0` shadow-edge / night stillness). */
  daylight: number;
  /** Independent rim-wall shear linear gain trim in `[0, 2]`. */
  rimGain: number;
  /** Independent cave reverb & drip linear gain trim in `[0, 2]`. */
  caveGain: number;
  /** Living-world foliage / canopy wind-rustle density in `[0, 1]`. */
  foliageRustle: number;
  /** Living-world procedural insect/bird chorus activity in `[0, 1]`. */
  biomeChorus: number;
  /** Spatial proximity to a waterfall / rim cascade in `[0, 1]`. */
  waterfallProximity: number;
  /** Listener-frame stereo direction toward nearest waterfall in `[-1, 1]`. */
  waterfallPan: number;
  /** Open-air canyon / cliff-face slapback reflection factor in `[0, 1]`. */
  cliffEcho: number;
  /** High-speed glider / flycycle / personal ship aerodynamic slipstream in `[0, 1]`. */
  craftAirspeed: number;
  /** Independent living-world foliage & chorus linear gain trim in `[0, 2]`. */
  biomeGain: number;
  /** Builders' Hall / vaulted metallic mega-structure resonance in `[0, 1]` (`25-audio.md`). */
  hallResonance: number;
}

export const DEFAULT_SOUNDSCAPE_PARAMS: Readonly<SoundscapeParams> = {
  ...DEFAULT_AMBIENCE_PARAMS,
  rimProximity: 0,
  rimPan: 0,
  highAltitude: 0,
  enclosure: 0,
  caveDepth: 0,
  dripActivity: 0,
  daylight: 1,
  rimGain: 1,
  caveGain: 1,
  foliageRustle: 0,
  biomeChorus: 0,
  waterfallProximity: 0,
  waterfallPan: 0,
  cliffEcho: 0,
  craftAirspeed: 0,
  biomeGain: 1,
  hallResonance: 0,
};

/** Allocates a fresh mutable `SoundscapeParams` initialized to `DEFAULT_SOUNDSCAPE_PARAMS`. */
export function emptySoundscapeParams(): SoundscapeParams {
  return { ...DEFAULT_SOUNDSCAPE_PARAMS };
}

/** Clamps every field of `input` into `out`, converting non-finite values to safe defaults. */
export function sanitizeSoundscapeParams(
  input: Readonly<Partial<SoundscapeParams>> | null | undefined,
  out: SoundscapeParams,
): SoundscapeParams {
  const src: Readonly<Partial<SoundscapeParams>> =
    input !== null && typeof input === 'object' ? input : DEFAULT_SOUNDSCAPE_PARAMS;
  out.shelter = clampFinite(src.shelter, 0, 1, DEFAULT_SOUNDSCAPE_PARAMS.shelter);
  out.waterProximity = clampFinite(
    src.waterProximity,
    0,
    1,
    DEFAULT_SOUNDSCAPE_PARAMS.waterProximity,
  );
  out.waterFlow = clampFinite(src.waterFlow, 0, 1, DEFAULT_SOUNDSCAPE_PARAMS.waterFlow);
  out.waterPan = clampFinite(src.waterPan, -1, 1, DEFAULT_SOUNDSCAPE_PARAMS.waterPan);
  out.airDensity = clampFinite(src.airDensity, 0, 4, DEFAULT_SOUNDSCAPE_PARAMS.airDensity);
  out.airThicknessM = clampFinite(
    src.airThicknessM,
    0,
    1e7,
    DEFAULT_SOUNDSCAPE_PARAMS.airThicknessM,
  );
  out.submerged = clampFinite(src.submerged, 0, 1, DEFAULT_SOUNDSCAPE_PARAMS.submerged);
  out.windGain = clampFinite(src.windGain, 0, 2, DEFAULT_SOUNDSCAPE_PARAMS.windGain);
  out.waterGain = clampFinite(src.waterGain, 0, 2, DEFAULT_SOUNDSCAPE_PARAMS.waterGain);
  out.mono = Boolean(src.mono ?? DEFAULT_SOUNDSCAPE_PARAMS.mono);

  out.rimProximity = clampFinite(src.rimProximity, 0, 1, DEFAULT_SOUNDSCAPE_PARAMS.rimProximity);
  out.rimPan = clampFinite(src.rimPan, -1, 1, DEFAULT_SOUNDSCAPE_PARAMS.rimPan);
  out.highAltitude = clampFinite(src.highAltitude, 0, 1, DEFAULT_SOUNDSCAPE_PARAMS.highAltitude);
  out.enclosure = clampFinite(src.enclosure, 0, 1, DEFAULT_SOUNDSCAPE_PARAMS.enclosure);
  out.caveDepth = clampFinite(src.caveDepth, 0, 1, DEFAULT_SOUNDSCAPE_PARAMS.caveDepth);
  out.dripActivity = clampFinite(src.dripActivity, 0, 1, DEFAULT_SOUNDSCAPE_PARAMS.dripActivity);
  out.daylight = clampFinite(src.daylight, 0, 1, DEFAULT_SOUNDSCAPE_PARAMS.daylight);
  out.rimGain = clampFinite(src.rimGain, 0, 2, DEFAULT_SOUNDSCAPE_PARAMS.rimGain);
  out.caveGain = clampFinite(src.caveGain, 0, 2, DEFAULT_SOUNDSCAPE_PARAMS.caveGain);
  out.foliageRustle = clampFinite(src.foliageRustle, 0, 1, DEFAULT_SOUNDSCAPE_PARAMS.foliageRustle);
  out.biomeChorus = clampFinite(src.biomeChorus, 0, 1, DEFAULT_SOUNDSCAPE_PARAMS.biomeChorus);
  out.waterfallProximity = clampFinite(
    src.waterfallProximity,
    0,
    1,
    DEFAULT_SOUNDSCAPE_PARAMS.waterfallProximity,
  );
  out.waterfallPan = clampFinite(src.waterfallPan, -1, 1, DEFAULT_SOUNDSCAPE_PARAMS.waterfallPan);
  out.cliffEcho = clampFinite(src.cliffEcho, 0, 1, DEFAULT_SOUNDSCAPE_PARAMS.cliffEcho);
  out.craftAirspeed = clampFinite(src.craftAirspeed, 0, 1, DEFAULT_SOUNDSCAPE_PARAMS.craftAirspeed);
  out.biomeGain = clampFinite(src.biomeGain, 0, 2, DEFAULT_SOUNDSCAPE_PARAMS.biomeGain);
  out.hallResonance = clampFinite(src.hallResonance, 0, 1, DEFAULT_SOUNDSCAPE_PARAMS.hallResonance);
  return out;
}

/** Applies a partial `patch` into `target` and sanitizes all fields in place. */
export function mergeSoundscapeParams(
  target: SoundscapeParams,
  patch: Readonly<Partial<SoundscapeParams>> | null | undefined,
): SoundscapeParams {
  if (patch === null || typeof patch !== 'object') {
    return sanitizeSoundscapeParams(target, target);
  }
  if (patch.shelter !== undefined) target.shelter = patch.shelter;
  if (patch.waterProximity !== undefined) target.waterProximity = patch.waterProximity;
  if (patch.waterFlow !== undefined) target.waterFlow = patch.waterFlow;
  if (patch.waterPan !== undefined) target.waterPan = patch.waterPan;
  if (patch.airDensity !== undefined) target.airDensity = patch.airDensity;
  if (patch.airThicknessM !== undefined) target.airThicknessM = patch.airThicknessM;
  if (patch.submerged !== undefined) target.submerged = patch.submerged;
  if (patch.windGain !== undefined) target.windGain = patch.windGain;
  if (patch.waterGain !== undefined) target.waterGain = patch.waterGain;
  if (patch.mono !== undefined) target.mono = patch.mono;
  if (patch.rimProximity !== undefined) target.rimProximity = patch.rimProximity;
  if (patch.rimPan !== undefined) target.rimPan = patch.rimPan;
  if (patch.highAltitude !== undefined) target.highAltitude = patch.highAltitude;
  if (patch.enclosure !== undefined) target.enclosure = patch.enclosure;
  if (patch.caveDepth !== undefined) target.caveDepth = patch.caveDepth;
  if (patch.dripActivity !== undefined) target.dripActivity = patch.dripActivity;
  if (patch.daylight !== undefined) target.daylight = patch.daylight;
  if (patch.rimGain !== undefined) target.rimGain = patch.rimGain;
  if (patch.caveGain !== undefined) target.caveGain = patch.caveGain;
  if (patch.foliageRustle !== undefined) target.foliageRustle = patch.foliageRustle;
  if (patch.biomeChorus !== undefined) target.biomeChorus = patch.biomeChorus;
  if (patch.waterfallProximity !== undefined) target.waterfallProximity = patch.waterfallProximity;
  if (patch.waterfallPan !== undefined) target.waterfallPan = patch.waterfallPan;
  if (patch.cliffEcho !== undefined) target.cliffEcho = patch.cliffEcho;
  if (patch.craftAirspeed !== undefined) target.craftAirspeed = patch.craftAirspeed;
  if (patch.biomeGain !== undefined) target.biomeGain = patch.biomeGain;
  if (patch.hallResonance !== undefined) target.hallResonance = patch.hallResonance;
  return sanitizeSoundscapeParams(target, target);
}

/** Smoothly maps cross-ring coordinate `u` inside `[ -widthM/2, +widthM/2 ]` to rim proximity `[0, 1]`. */
export function computeRimWallProximity(u: number, widthM: number, zoneM?: number): number {
  if (!Number.isFinite(u) || !Number.isFinite(widthM) || widthM <= 0) return 0;
  const halfWidth = widthM * 0.5;
  const effectiveZone =
    zoneM !== undefined && Number.isFinite(zoneM) && zoneM > 0
      ? Math.min(halfWidth, zoneM)
      : Math.min(MAX_RIM_ZONE_M, halfWidth * 0.25);
  if (!(effectiveZone > 0)) return 0;
  const distToWall = Math.max(0, halfWidth - Math.abs(u));
  const t = clamp01(1 - distToWall / effectiveZone);
  return t * t * (3 - 2 * t);
}

/**
 * Projects nearest rim-wall normal direction `(0, sign(u), 0)` onto listener camera right axis
 * `(-sin(yawRad), cos(yawRad), 0)` matching `packages/render/src/frame/camera.ts`.
 */
export function computeRimWallPan(u: number, yawRad: number): number {
  if (!Number.isFinite(u) || !Number.isFinite(yawRad) || Math.abs(u) === 0) return 0;
  const wallSign = u > 0 ? 1 : -1;
  const p = clampFinite(wallSign * Math.cos(yawRad), -1, 1, 0);
  return Object.is(p, -0) ? 0 : p;
}

/**
 * Computes upper-slab thin-air hiss intensity in `[0, 1]`: `0` near surface datum, peaking
 * around `0.55..0.8 * airThicknessM`, and fading cleanly to exact `0` at `>= airThicknessM`
 * or in vacuum (`airDensity <= 0`).
 */
export function computeHighAltitudeFactor(
  heightM: number,
  airThicknessM: number,
  airDensity: number,
): number {
  if (
    !Number.isFinite(heightM) ||
    !Number.isFinite(airThicknessM) ||
    !Number.isFinite(airDensity) ||
    airDensity <= 0 ||
    airThicknessM <= 0
  ) {
    return 0;
  }
  const f = heightM / airThicknessM;
  if (f <= 0.2 || f >= 1) return 0;
  const rise = clamp01((f - 0.2) / 0.45);
  const lidFade = clamp01((1 - f) / 0.18);
  const riseSmooth = rise * rise * (3 - 2 * rise);
  const lidSmooth = lidFade * lidFade * (3 - 2 * lidFade);
  return clamp01(riseSmooth * lidSmooth);
}

/**
 * Maps high-speed glider / flycycle / personal-ship speed (`m/s`) to aerodynamic slipstream
 * intensity in `[0, 1]`: `0` at walking/slow speeds (`<= 28 m/s`), saturating smoothly by `420 m/s`.
 */
export function computeCraftAirspeedFactor(speedMps: number): number {
  if (!Number.isFinite(speedMps) || speedMps <= 28) return 0;
  const t = clamp01((speedMps - 28) / (420 - 28));
  return t * t * (3 - 2 * t);
}

/** Smoothed target gains and filter cutoffs consumed by `SoundscapeVoice.render`. */
export interface SoundscapeTargets {
  readonly ambience: AmbienceTargets;
  airEnvelope: number;
  rimShearGain: number;
  rimShearGainL: number;
  rimShearGainR: number;
  rimShearCutoffHz: number;
  highAltitudeGain: number;
  highAltitudeCutoffHz: number;
  enclosure: number;
  caveWetGain: number;
  caveDepth: number;
  cliffSlapback: number;
  hallMetallic: number;
  dripRateFactor: number;
  dripTrim: number;
  foliageGain: number;
  foliageCutoffHz: number;
  chorusRateFactor: number;
  chorusGain: number;
  waterfallGain: number;
  waterfallGainL: number;
  waterfallGainR: number;
  craftSlipstreamGain: number;
  craftSlipstreamCutoffHz: number;
  daylightGain: number;
  daylightCutoffHz: number;
  mono: boolean;
}

export function emptySoundscapeTargets(): SoundscapeTargets {
  return {
    ambience: emptyAmbienceTargets(),
    airEnvelope: 0,
    rimShearGain: 0,
    rimShearGainL: 0,
    rimShearGainR: 0,
    rimShearCutoffHz: 95,
    highAltitudeGain: 0,
    highAltitudeCutoffHz: 2800,
    enclosure: 0,
    caveWetGain: 0,
    caveDepth: 0,
    cliffSlapback: 0,
    hallMetallic: 0,
    dripRateFactor: 0,
    dripTrim: 0,
    foliageGain: 0,
    foliageCutoffHz: 1850,
    chorusRateFactor: 0,
    chorusGain: 0,
    waterfallGain: 0,
    waterfallGainL: 0,
    waterfallGainR: 0,
    craftSlipstreamGain: 0,
    craftSlipstreamCutoffHz: 520,
    daylightGain: 1,
    daylightCutoffHz: 18_000,
    mono: false,
  };
}

const panScratch = new Float32Array(2);
const baseParamsScratch: SoundscapeParams = emptySoundscapeParams();

/** Computes continuous synthesis targets from height, speed, and `SoundscapeParams` with zero heap allocation. */
export function computeSoundscapeTargets(
  heightM: number,
  speedMps: number,
  params: Readonly<SoundscapeParams>,
  out: SoundscapeTargets,
  windStrengthOverride = -1,
): SoundscapeTargets {
  const p = sanitizeSoundscapeParams(params, baseParamsScratch);
  const effectiveHeight = Number.isFinite(heightM) ? heightM : 0;
  const effectiveSpeed = Number.isFinite(speedMps) ? Math.max(0, speedMps) : 0;
  const hasAir = p.airDensity > 0 && p.airThicknessM > 0 && effectiveHeight < p.airThicknessM;
  const altFrac = hasAir ? clamp01(effectiveHeight / p.airThicknessM) : 1;
  const lidTaper = clamp01((1 - altFrac) / 0.14);
  const upperAirScale = hasAir
    ? Math.sqrt(Math.min(p.airDensity, 4)) * lidTaper * lidTaper * (3 - 2 * lidTaper)
    : 0;
  const dryAirFactor = upperAirScale * (1 - p.submerged);

  // When submerged, inside a deep cave, or in a Builders' Hall, shelter dampens open surface wind.
  const indoor = Math.max(p.enclosure, p.hallResonance);
  p.shelter = Math.max(p.shelter, p.enclosure * 0.72, p.hallResonance * 0.65);
  computeAmbienceTargets(
    effectiveHeight,
    effectiveSpeed,
    p as Readonly<AmbienceParams>,
    out.ambience,
    windStrengthOverride,
  );

  // Shadow-edge stillness gently quiets daytime air warmth (~ -4.1 dB, lowpassed) with zero roar spike.
  const dl = p.daylight;
  out.daylightGain = 0.62 + 0.38 * dl;
  out.daylightCutoffHz = 950 + 17_050 * dl;
  out.airEnvelope = hasAir ? airDensityScale(p.airDensity, effectiveHeight, p.airThicknessM) : 0;

  // Rim-wall atmospheric containment shear (55–180 Hz).
  const rimCurve = p.rimProximity * Math.sqrt(p.rimProximity);
  const rimBase = 0.24 * rimCurve * p.rimGain * dryAirFactor;
  out.rimShearGain = rimBase;
  writeConstantPowerPan(p.rimPan, p.mono, panScratch, 0);
  out.rimShearGainL = rimBase * (panScratch[0] ?? 0);
  out.rimShearGainR = rimBase * (panScratch[1] ?? 0);
  out.rimShearCutoffHz = 72 + 88 * p.rimProximity;

  // Upper-slab sparse thin-air hiss (1.6–2.85 kHz), silent in vacuum or >= airThicknessM.
  const autoHigh = computeHighAltitudeFactor(effectiveHeight, p.airThicknessM, p.airDensity);
  const highEff = hasAir ? Math.max(p.highAltitude, autoHigh) : 0;
  out.highAltitudeGain = hasAir
    ? 0.038 * highEff * highEff * dryAirFactor * p.windGain * (0.72 + 0.28 * dl)
    : 0;
  out.highAltitudeCutoffHz = 1600 + 1250 * highEff;

  // Cave acoustics, canyon/cliff slapback, Builders' Hall long metallic reverb, and subterranean drips.
  out.enclosure = p.enclosure;
  out.caveDepth = p.caveDepth;
  const canCaveResonate = hasAir && p.submerged < 0.5 ? 1 - p.submerged * 2 : 0;
  const caveWet =
    p.enclosure > 0.02
      ? Math.min(1, 0.78 * p.enclosure * (0.55 + 0.45 * p.caveDepth) * p.caveGain * canCaveResonate)
      : 0;
  const cliffWet =
    p.cliffEcho > 0.02 ? Math.min(0.45, 0.38 * p.cliffEcho * p.caveGain * canCaveResonate) : 0;
  const hallWet =
    p.hallResonance > 0.02
      ? Math.min(
          0.85,
          0.72 * p.hallResonance * (0.65 + 0.35 * p.caveDepth) * p.caveGain * canCaveResonate,
        )
      : 0;
  out.caveWetGain = Math.max(caveWet, cliffWet, hallWet);
  out.cliffSlapback = p.cliffEcho > 0.02 ? clamp01(p.cliffEcho * (1 - indoor * 0.85)) : 0;
  out.hallMetallic = p.hallResonance > 0.02 ? clamp01(p.hallResonance) : 0;
  out.dripRateFactor =
    p.enclosure > 0.25 && p.dripActivity > 0.05 && canCaveResonate > 0 && p.caveGain > 0
      ? clamp01(((p.enclosure - 0.25) / 0.75) * p.dripActivity) * canCaveResonate
      : 0;
  out.dripTrim = p.caveGain * (1 - p.submerged) * (out.airEnvelope > 0 ? 1 : 0);

  // Living-world canopy/grass foliage rustle bed (0.95–2.33 kHz).
  const windNorm = clamp01(out.ambience.windBodyGain / 0.22);
  const openAir = out.airEnvelope * (1 - p.submerged) * (1 - indoor * 0.72);
  out.foliageGain =
    p.foliageRustle > 0.01 && hasAir
      ? 0.095 *
        p.foliageRustle *
        (0.35 + 0.65 * windNorm) *
        openAir *
        (0.65 + 0.35 * dl) *
        p.biomeGain
      : 0;
  out.foliageCutoffHz = 950 + 1380 * windNorm;

  // Living-world procedural insect/bird micro-grain chorus (hushes gently across shadow edges).
  const chorusEligible =
    hasAir && out.airEnvelope > 0.08 && p.submerged < 0.2 && indoor < 0.7 && p.biomeGain > 0;
  out.chorusRateFactor =
    chorusEligible && p.biomeChorus > 0.05
      ? clamp01(p.biomeChorus * (0.25 + 0.75 * dl) * (1 - indoor) * (1 - p.submerged * 5))
      : 0;
  out.chorusGain = chorusEligible
    ? 0.13 * p.biomeGain * out.airEnvelope * (1 - p.submerged) * (0.35 + 0.65 * dl)
    : 0;

  // Spatial waterfall / rim-cascade roar (panned toward cascade; silent in dry vacuum).
  const wfMedium = Math.max(out.airEnvelope, p.submerged * 0.5);
  const wfBase =
    p.waterfallProximity > 0.01
      ? 0.26 * p.waterfallProximity * Math.sqrt(p.waterfallProximity) * p.waterGain * wfMedium
      : 0;
  out.waterfallGain = wfBase;
  writeConstantPowerPan(p.waterfallPan, p.mono, panScratch, 0);
  out.waterfallGainL = wfBase * (panScratch[0] ?? 0);
  out.waterfallGainR = wfBase * (panScratch[1] ?? 0);

  // High-speed glider / flycycle / personal-ship aerodynamic slipstream.
  const autoCraft = windStrengthOverride >= 0 ? 0 : computeCraftAirspeedFactor(effectiveSpeed);
  const craftEff = hasAir ? Math.max(p.craftAirspeed, autoCraft) : 0;
  out.craftSlipstreamGain = hasAir
    ? 0.097 * craftEff * craftEff * dryAirFactor * p.windGain * (0.78 + 0.22 * dl)
    : 0;
  out.craftSlipstreamCutoffHz = 370 + 780 * craftEff;

  out.mono = p.mono;
  return out;
}
