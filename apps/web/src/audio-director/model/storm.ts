import type { PrecipitationKind } from '@arcward/audio';
import { clamp01 } from './shared.ts';

/** Default base gain for `storm-audio` (precipitation beds & distance-delayed rolling thunder). */
export const AUDIO_DIRECTOR_STORM_BASE_GAIN = 0.28;

/** Minimum cooldown (ms) between automatic coupled-storm thunder claps. */
export const AUDIO_DIRECTOR_THUNDER_COOLDOWN_MS = 12_000;

/** Live status snapshot for the `storm-audio` AudioWorklet bridge. */
export interface AudioDirectorStormStatus {
  readonly active: boolean;
  readonly precipitation: PrecipitationKind;
  readonly intensity: number;
  readonly windSpeedMps: number;
  readonly stormCellDistM: number;
  readonly airDensity: number;
}

/** Maps an `arcward:weather` event detail payload to normalized `[0, 1]` storm intensity. */
export function weatherDetailToStormIntensity(detail: Record<string, unknown>): number | null {
  if (typeof detail.stormIntensity === 'number' && Number.isFinite(detail.stormIntensity)) {
    return clamp01(detail.stormIntensity);
  }
  if (typeof detail.severity === 'string') {
    const s = detail.severity.toLowerCase();
    if (s === 'storm' || s === 'warning' || s === 'severe') return 0.85;
    if (s === 'gale' || s === 'watch') return 0.45;
    if (s === 'rain' || s === 'squall' || s === 'breeze') return 0.25;
    return 0;
  }
  if (typeof detail.precipitation === 'number' && Number.isFinite(detail.precipitation)) {
    return clamp01(detail.precipitation);
  }
  if (typeof detail.precipRate === 'number' && Number.isFinite(detail.precipRate)) {
    return clamp01(detail.precipRate);
  }
  return null;
}

/** Normalized storm-front sample extracted from `arcward:weather` or `arcward:weather-coupled`. */
export interface StormWeatherSnapshot {
  readonly precipitation: PrecipitationKind;
  readonly intensity: number;
  readonly windSpeedMps: number;
  readonly stormCellDistM: number;
  readonly stormAzRad: number | null;
  readonly airDensity: number;
}

/**
 * Extracts a sanitized `StormWeatherSnapshot` from either `WeatherHudSnapshot` (`arcward:weather`),
 * `WeatherCoupledDetail` (`arcward:weather-coupled`), or minimal synthetic `{ windSpeedMps, severity }`
 * payloads, enforcing strict vacuum airDensity caps from the active `RingSpec`.
 */
export function extractStormWeatherSample(
  detail: Record<string, unknown>,
  specAirDensity = 1,
): StormWeatherSnapshot {
  const sampleObj =
    detail.sample && typeof detail.sample === 'object' && !Array.isArray(detail.sample)
      ? (detail.sample as Record<string, unknown>)
      : detail;

  const rawKind =
    typeof sampleObj.precipKind === 'string'
      ? sampleObj.precipKind.toLowerCase()
      : typeof sampleObj.precipitation === 'string'
        ? sampleObj.precipitation.toLowerCase()
        : '';

  const isExplicitNone = rawKind === 'none' || rawKind === 'clear';
  const precipitation: PrecipitationKind =
    rawKind === 'snow' || rawKind === 'sleet'
      ? 'snow'
      : rawKind === 'dust' || rawKind === 'sand'
        ? 'dust'
        : 'rain';

  let windSpeedMps = 0;
  if (typeof sampleObj.windSpeedMps === 'number' && Number.isFinite(sampleObj.windSpeedMps)) {
    windSpeedMps = Math.max(0, Math.min(60, sampleObj.windSpeedMps));
  } else if (
    typeof sampleObj.windS_mps === 'number' &&
    Number.isFinite(sampleObj.windS_mps) &&
    typeof sampleObj.windU_mps === 'number' &&
    Number.isFinite(sampleObj.windU_mps)
  ) {
    windSpeedMps = Math.max(0, Math.min(60, Math.hypot(sampleObj.windS_mps, sampleObj.windU_mps)));
  } else if (typeof detail.windSpeedMps === 'number' && Number.isFinite(detail.windSpeedMps)) {
    windSpeedMps = Math.max(0, Math.min(60, detail.windSpeedMps));
  }

  let stormCellDistM = 50_000;
  if (typeof sampleObj.stormCellDistM === 'number' && Number.isFinite(sampleObj.stormCellDistM)) {
    stormCellDistM = Math.max(0, Math.min(50_000, sampleObj.stormCellDistM));
  } else if (typeof detail.stormCellDistM === 'number' && Number.isFinite(detail.stormCellDistM)) {
    stormCellDistM = Math.max(0, Math.min(50_000, detail.stormCellDistM));
  }

  const stormAzRad =
    typeof sampleObj.stormAzRad === 'number' && Number.isFinite(sampleObj.stormAzRad)
      ? sampleObj.stormAzRad
      : typeof detail.stormAzRad === 'number' && Number.isFinite(detail.stormAzRad)
        ? detail.stormAzRad
        : null;

  let intensity = 0;
  if (isExplicitNone) {
    intensity = 0;
  } else if (typeof sampleObj.precipRate === 'number' && Number.isFinite(sampleObj.precipRate)) {
    intensity = clamp01(sampleObj.precipRate);
  } else if (typeof detail.precipRate === 'number' && Number.isFinite(detail.precipRate)) {
    intensity = clamp01(detail.precipRate);
  } else {
    intensity = weatherDetailToStormIntensity(detail) ?? 0;
  }

  const safeSpecDensity = Number.isFinite(specAirDensity)
    ? Math.max(0, Math.min(4, specAirDensity))
    : 1;
  const rawSampleDensity =
    typeof sampleObj.airDensity === 'number' && Number.isFinite(sampleObj.airDensity)
      ? Math.max(0, Math.min(4, sampleObj.airDensity))
      : safeSpecDensity;
  // Airless rings (spec density <= 0.01) always enforce strict 0.0000 vacuum silence.
  const airDensity = safeSpecDensity <= 0.01 ? 0 : rawSampleDensity;

  return {
    precipitation,
    intensity: airDensity <= 0.01 ? 0 : intensity,
    windSpeedMps,
    stormCellDistM,
    stormAzRad,
    airDensity,
  };
}
