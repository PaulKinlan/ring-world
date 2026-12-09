// Public types, flag constant, and physics tuning for Ringworld Shadow-Square Terminator
// Microclimates (docs/tasks/terminator-microclimate.md, #1106).
import type { RingSpec } from '@arcward/core';
import type { ClimateSample } from '@arcward/worldgen';

/** Feature flag enabling shadow-square terminator microclimate simulation (`?flags=terminator-weather`). */
export const TERMINATOR_WEATHER_FLAG = 'terminator-weather';

/** Active shadow-edge phase at the evaluated point on the ring. */
export type TerminatorWeatherPhase = 'none' | 'dawn' | 'dusk';

/**
 * Deterministic microclimate sample at `(spec, absS, u, heightM, aglM, timeS)`.
 * All numeric fields are guaranteed finite and exact `0` when outside the terminator
 * penumbra, in vacuum, or above the atmospheric microclimate ceiling.
 */
export interface TerminatorMicroclimateSample {
  /** Active terminator edge: `'dawn'` (warming), `'dusk'` (cooling), or `'none'`. */
  phase: TerminatorWeatherPhase;
  /** Penumbra intensity in `[0, 1]`, peaking at `1` at the half-lit shadow boundary (`4s(1-s)`). */
  penumbra: number;
  /** Ground-hugging terminator mist density / opacity in `[0, 1]`. */
  mistDensity: number;
  /** Characteristic vertical thickness of the surface mist blanket, metres. */
  mistHeightM: number;
  /** Specular dew glint weight in `[0, 1]` for damp ground and foliage (strongest at dawn). */
  dewGlint: number;
  /** Total horizontal terminator gust speed magnitude, m/s (`>= 0`). */
  gustMps: number;
  /** Signed horizontal gust velocity along the ring (`+s` spinward), m/s. */
  gustS: number;
  /** Signed horizontal gust velocity across the ring (`+u` toward `+W/2`), m/s. */
  gustU: number;
  /** Local air density relative to 1 bar Earth sea-level (`0` in vacuum or above air ceiling). */
  airDensity: number;
  /** Effective condensation moisture potential in `[0, 1]` from local climate wetness and temperature. */
  moisture: number;
  /** Normalised gust intensity in `[0, 1]` for audio wind-bed coupling. */
  audioGustLevel: number;
}

/** Tunable physical parameters for terminator mist, dew glint, and cooling-front gusts. */
export interface TerminatorWeatherTuning {
  /** Maximum dawn mist density at full penumbra, wet cool air, and 1 bar density (`[0, 1]`). */
  readonly maxDawnMistDensity: number;
  /** Relative mist fraction retained during dusk cooling haze compared to dawn mist. */
  readonly duskMistRatio: number;
  /** Baseline mist blanket thickness at zero moisture, metres. */
  readonly baseMistHeightM: number;
  /** Additional mist thickness scaled by moisture, metres. */
  readonly moistureMistHeightM: number;
  /** Maximum ground-level dawn specular dew glint (`[0, 1]`). */
  readonly maxDawnDewGlint: number;
  /** Relative dew glint retained on the dusk cooling edge compared to dawn. */
  readonly duskDewRatio: number;
  /** Height above local ground (m) over which specular dew glint tapers to zero. */
  readonly dewMaxAglM: number;
  /** Peak warming-edge dawn breeze along the ring at 1 bar, m/s. */
  readonly dawnMaxGustMps: number;
  /** Peak cooling-front dusk gust along the ring at 1 bar, m/s. */
  readonly duskMaxGustMps: number;
  /** Peak inward katabatic downslope breeze near the rim walls (`|u| -> W/2`), m/s. */
  readonly rimDownslopeMaxMps: number;
  /** Normalised `|u| / (W/2)` threshold where rim-wall katabatic drainage begins. */
  readonly rimSlopeStartNorm: number;
  /** Reference gust speed (m/s) mapping `audioGustLevel` to `1.0`. */
  readonly audioGustReferenceMps: number;
  /** Microclimate ceiling expressed as a multiple of atmospheric scale height `H`. */
  readonly ceilingScaleH: number;
  /** Minimum atmospheric microclimate ceiling, metres. */
  readonly minCeilingM: number;
  /** Maximum atmospheric microclimate ceiling, metres. */
  readonly maxCeilingM: number;
  /** Horizontal distance (m) before `stepTerminatorWeather` refreshes cached climate & surface height. */
  readonly climateRefreshDistM: number;
}

/** Default physical tuning for Ringworld Shadow-Square Terminator Microclimates. */
export const DEFAULT_TERMINATOR_WEATHER_TUNING: Readonly<TerminatorWeatherTuning> = {
  maxDawnMistDensity: 0.78,
  duskMistRatio: 0.35,
  baseMistHeightM: 28,
  moistureMistHeightM: 72,
  maxDawnDewGlint: 0.85,
  duskDewRatio: 0.28,
  dewMaxAglM: 120,
  dawnMaxGustMps: 6.5,
  duskMaxGustMps: 14.5,
  rimDownslopeMaxMps: 5.5,
  rimSlopeStartNorm: 0.65,
  audioGustReferenceMps: 22.0,
  ceilingScaleH: 0.45,
  minCeilingM: 600,
  maxCeilingM: 4500,
  climateRefreshDistM: 250,
};

/** Optional inputs modulating local condensation and artificial lighting repair state. */
export interface TerminatorMicroclimateOptions {
  /** Local climate wetness in `[0, 1]` (defaults to `0.45` when omitted). */
  wetness?: number;
  /** Local mean ground air temperature in °C (defaults to `14` °C when omitted). */
  tempC?: number;
  /** Bitmask of repaired artificial lighting segments (defaults to `0`). */
  repairedMask?: number;
  /** Optional physical tuning overrides (defaults to `DEFAULT_TERMINATOR_WEATHER_TUNING`). */
  tuning?: Readonly<TerminatorWeatherTuning>;
}

/** Lightweight climate callback used by tests or hosts to override `@arcward/worldgen` `climateInto`. */
export type TerminatorClimateProvider = (
  spec: RingSpec,
  sNorm: number,
  uNorm: number,
  out: ClimateSample,
) => void;
