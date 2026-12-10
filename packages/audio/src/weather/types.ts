// Pure types, sanitization, and speed-of-sound thunder propagation physics for procedural
// weather acoustics (`docs/design/25-audio.md` #1, `docs/design/23-weather-atmosphere-water.md`,
// `#1189`). Zero allocations in audio-thread helpers.
import { airDensityScale, DEFAULT_AIR_THICKNESS_M } from '../ambience/params.ts';
import { cueDirectionFromPan, type SoundscapeCueDirection } from '../soundscape/cues.ts';
import { clamp01, clampFinite } from '../soundscape/dsp.ts';

/** Speed of sound in Earth-like sea-level air (m/s); 10 km -> ~29.15 s delay (`25-audio.md`). */
export const SPEED_OF_SOUND_MPS = 343;
/** Maximum lightning distance still producing an audible rolling thunderclap (metres). */
export const MAX_THUNDER_DISTANCE_M = 25_000;

/** Continuous environment and accessibility parameters for `WeatherVoice`. */
export interface WeatherParams {
  /** Local rainfall rate in `[0, 1]` (`0` dry, `0.3` light patter, `1` heavy downpour). */
  rainIntensity: number;
  /** Overhead / cave / canopy shelter muffling rain in `[0, 1]`. */
  shelter: number;
  /** Underwater submersion blend in `[0, 1]`. */
  submerged: number;
  /** Relative air density in `[0, 4]` (`0` vacuum silence). */
  airDensity: number;
  /** Atmospheric slab thickness in metres (`0` vacuum). */
  airThicknessM: number;
  /** Listener height above datum in metres. */
  heightM: number;
  /** Independent rainfall layer linear gain trim in `[0, 2]` (`30-accessibility.md`). */
  rainGain: number;
  /** Independent thunder layer linear gain trim in `[0, 2]` (`30-accessibility.md`). */
  thunderGain: number;
  /** Collapse stereo rain/thunder panning to identical mono channels (`30-accessibility.md`). */
  mono: boolean;
}

export const DEFAULT_WEATHER_PARAMS: Readonly<WeatherParams> = {
  rainIntensity: 0,
  shelter: 0,
  submerged: 0,
  airDensity: 1,
  airThicknessM: DEFAULT_AIR_THICKNESS_M,
  heightM: 0,
  rainGain: 1,
  thunderGain: 1,
  mono: false,
};

/** Acoustic propagation result for a lightning flash at `distanceM`. */
export interface ThunderPropagation {
  /** Acoustic arrival delay after flash, seconds (`distanceM / SPEED_OF_SOUND_MPS`). */
  readonly delayS: number;
  /** Air-absorption lowpass cutoff (Hz): near strikes crack bright, far thunder rumbles deep. */
  readonly cutoffHz: number;
  /** Linear air-medium distance attenuation in `[0, 1.25]` (`0` in vacuum or beyond max range). */
  readonly attenuation: number;
  /** Sharp initial crack fraction `[0, 1]` (fades out rapidly beyond ~2.5 km). */
  readonly crackMix: number;
  /** Rolling echo duration in seconds (elongates with propagation distance). */
  readonly durationS: number;
}

/** Semantic accessible caption event emitted when delayed thunder reaches the listener. */
export interface ThunderArrivalEvent {
  readonly kind: 'thunder';
  readonly label: string;
  readonly direction: SoundscapeCueDirection;
  readonly pan: number;
  readonly distanceM: number;
  readonly intensity: number;
}

export function emptyWeatherParams(): WeatherParams {
  return { ...DEFAULT_WEATHER_PARAMS };
}

function ownProp<T extends object, K extends keyof T>(obj: T, key: K): T[K] | undefined {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

export function sanitizeWeatherParams(
  input: Readonly<Partial<WeatherParams>> | null | undefined,
  out: WeatherParams,
): WeatherParams {
  const src =
    input && typeof input === 'object' && !Array.isArray(input) ? input : DEFAULT_WEATHER_PARAMS;
  out.rainIntensity = clampFinite(
    ownProp(src, 'rainIntensity'),
    0,
    1,
    DEFAULT_WEATHER_PARAMS.rainIntensity,
  );
  out.shelter = clampFinite(ownProp(src, 'shelter'), 0, 1, DEFAULT_WEATHER_PARAMS.shelter);
  out.submerged = clampFinite(ownProp(src, 'submerged'), 0, 1, DEFAULT_WEATHER_PARAMS.submerged);
  out.airDensity = clampFinite(ownProp(src, 'airDensity'), 0, 4, DEFAULT_WEATHER_PARAMS.airDensity);
  out.airThicknessM = clampFinite(
    ownProp(src, 'airThicknessM'),
    0,
    1e7,
    DEFAULT_WEATHER_PARAMS.airThicknessM,
  );
  out.heightM = clampFinite(ownProp(src, 'heightM'), -1e6, 1e7, DEFAULT_WEATHER_PARAMS.heightM);
  out.rainGain = clampFinite(ownProp(src, 'rainGain'), 0, 2, DEFAULT_WEATHER_PARAMS.rainGain);
  out.thunderGain = clampFinite(
    ownProp(src, 'thunderGain'),
    0,
    2,
    DEFAULT_WEATHER_PARAMS.thunderGain,
  );
  out.mono = Boolean(ownProp(src, 'mono') ?? DEFAULT_WEATHER_PARAMS.mono);
  return out;
}

export function mergeWeatherParams(
  target: WeatherParams,
  patch: Readonly<Partial<WeatherParams>> | null | undefined,
): WeatherParams {
  if (patch && typeof patch === 'object' && !Array.isArray(patch)) {
    const rainIntensity = ownProp(patch, 'rainIntensity');
    if (rainIntensity !== undefined) target.rainIntensity = rainIntensity;
    const shelter = ownProp(patch, 'shelter');
    if (shelter !== undefined) target.shelter = shelter;
    const submerged = ownProp(patch, 'submerged');
    if (submerged !== undefined) target.submerged = submerged;
    const airDensity = ownProp(patch, 'airDensity');
    if (airDensity !== undefined) target.airDensity = airDensity;
    const airThicknessM = ownProp(patch, 'airThicknessM');
    if (airThicknessM !== undefined) target.airThicknessM = airThicknessM;
    const heightM = ownProp(patch, 'heightM');
    if (heightM !== undefined) target.heightM = heightM;
    const rainGain = ownProp(patch, 'rainGain');
    if (rainGain !== undefined) target.rainGain = rainGain;
    const thunderGain = ownProp(patch, 'thunderGain');
    if (thunderGain !== undefined) target.thunderGain = thunderGain;
    const mono = ownProp(patch, 'mono');
    if (mono !== undefined) target.mono = mono;
  }
  return sanitizeWeatherParams(target, target);
}

/**
 * Computes physical speed-of-sound arrival delay, air-absorption spectral rolloff, and
 * distance attenuation for a lightning flash at `distanceM` (`docs/design/25-audio.md`).
 */
export function computeThunderPropagation(
  distanceM: number,
  airDensity: number,
  heightM = 0,
  airThicknessM = DEFAULT_AIR_THICKNESS_M,
): ThunderPropagation {
  const safeDist = Number.isFinite(distanceM) ? Math.max(0, distanceM) : MAX_THUNDER_DISTANCE_M;
  const delayS = safeDist / SPEED_OF_SOUND_MPS;
  const airScale = Math.min(1.25, airDensityScale(airDensity, heightM, airThicknessM));
  if (airScale <= 0 || safeDist > MAX_THUNDER_DISTANCE_M) {
    return { delayS, cutoffHz: 95, attenuation: 0, crackMix: 0, durationS: 2 };
  }
  const distFalloff = 1 / (1 + safeDist / 1800);
  const edgeFade = clamp01((MAX_THUNDER_DISTANCE_M - safeDist) / 4000);
  const attenuation = airScale * distFalloff * edgeFade;
  const cutoffHz = Math.max(95, Math.min(2800, 2800 * Math.exp(-safeDist / 4200)));
  const crackMix = Math.exp(-safeDist / 900);
  const durationS = Math.min(6.5, 2.0 + safeDist / 2600);
  return { delayS, cutoffHz, attenuation, crackMix, durationS };
}

/** Formats a directional WCAG 2.2 AA caption event for an arriving thunderclap. */
export function formatThunderCaption(
  distanceM: number,
  pan: number,
  intensity: number,
): ThunderArrivalEvent {
  const safeDist = Number.isFinite(distanceM) ? Math.max(0, distanceM) : 0;
  const safePan = clampFinite(pan, -1, 1, 0);
  return {
    kind: 'thunder',
    label: safeDist > 3_500 ? 'Distant thunder rolling' : 'Thunderclap',
    direction: cueDirectionFromPan(safePan),
    pan: safePan,
    distanceM: safeDist,
    intensity: clamp01(intensity),
  };
}
