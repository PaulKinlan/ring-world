/** Feature flag gating weather-coupled gameplay and visuals. */
export const WEATHER_FLAG = 'weather' as const;

/** Surface precipitation classification emitted by `weatherAt`. */
export type PrecipKind = 'none' | 'rain' | 'snow' | 'dust';

/** Caller-supplied light irradiance hint avoiding direct `@arcward/light` dependency in Layer 4. */
export interface WeatherLightHint {
  /** Normalized `[0, 1]` irradiance at the sample location. */
  readonly lit: number;
  /** Signed spinward irradiance gradient `d(lit)/ds` in `m^-1` across a shadow or orbital terminator. */
  readonly litGradS: number;
}

/** Deterministic local weather state at `(RingContext, RingPos, timeS, light?)`. */
export interface WeatherSample {
  precipKind: PrecipKind;
  /** Normalized `[0, 1]` precipitation intensity (`0` when `precipKind === 'none'`). */
  precipRate: number;
  /** Local horizontal wind along spinward `S` in `m/s` (`> 0` spinward). */
  windS_mps: number;
  /** Local horizontal wind across-ring `U` in `m/s` (`> 0` toward `+u` rim). */
  windU_mps: number;
  /** Total sky cloud coverage in `[0, 1]`. */
  cloudCover: number;
  /** Meteorological visibility in metres (`400 m` dense storm/fog up to `120_000 m` clear; `Infinity` above `5 * H`). */
  visibilityM: number;
  /** Distance in metres to the nearest active convective or rim storm core (`Infinity` when calm). */
  stormCellDistM: number;
  /** Deterministic seasonal cycle phase in `[0, 1)`. */
  seasonPhase: number;
  /** Instantaneous air temperature in degrees Celsius. */
  tempC: number;
  /** Relative atmospheric density `exp(-max(0, h) / H)` where `H = 8500 / gravityG`. */
  airDensity: number;
}

/** Allocates a reusable `WeatherSample` struct for `weatherInto`. */
export function createWeatherSample(): WeatherSample {
  return {
    precipKind: 'none',
    precipRate: 0,
    windS_mps: 0,
    windU_mps: 0,
    cloudCover: 0,
    visibilityM: 120_000,
    stormCellDistM: Number.POSITIVE_INFINITY,
    seasonPhase: 0,
    tempC: 14,
    airDensity: 1,
  };
}
