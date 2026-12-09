// Event contract, sanitization, and synoptic forecast formatting for `?flags=weather-precip`
// (`ui-weather-hud`, docs/tasks/ui-weather-hud.md). Zero @arcward/sim, @arcward/light, or
// @arcward/worldgen imports so the package boundary stays strictly at Layer 6.

/** Dispatched on `document` to drive the synoptic weather-precip HUD panel. */
export const WEATHER_PRECIP_HUD_EVENT = 'arcward:weather-precip';

/** Dispatched on `document` once mounted so boot controllers can replay current telemetry. */
export const WEATHER_PRECIP_HUD_READY_EVENT = 'arcward:weather-precip-ready';

/** Dispatched on `document` when the user invokes forecast scan or advisory mute controls. */
export const WEATHER_PRECIP_HUD_ACTION_EVENT = 'arcward:weather-precip-action';

export type WeatherPrecipKind = 'none' | 'rain' | 'snow' | 'dust';
export type PressureTrend = 'falling' | 'steady' | 'rising';
export type FrontPhase = 'clear' | 'approaching' | 'squall' | 'clearing' | 'vacuum';
export type StormSeverity = 'calm' | 'watch' | 'warning';
export type WeatherHudActionKind = 'scan-front' | 'toggle-mute';

export interface WeatherHudDetail {
  readonly active: boolean;
  readonly visible?: boolean;
  /** Local sea-level/datum barometric pressure in hPa (`[880, 1060]`). */
  readonly pressureHpa?: number;
  readonly pressureTrend?: PressureTrend;
  readonly frontPhase?: FrontPhase;
  readonly precipKind?: WeatherPrecipKind;
  /** Normalized precipitation intensity in `[0, 1]`. */
  readonly precipRate?: number;
  readonly windSpeedMps?: number;
  /** Direction vector angle in degrees `[0, 360)`. */
  readonly windDirDeg?: number;
  readonly cloudCover?: number;
  readonly visibilityM?: number;
  /** Nearest convective storm core distance in metres (`>= 0`). */
  readonly stormCellDistM?: number;
  readonly tempC?: number;
  readonly airDensity?: number;
  readonly alertsMuted?: boolean;
  readonly forecastSummary?: string;
}

export interface NormalizedWeatherHudDetail {
  readonly active: boolean;
  readonly visible: boolean;
  readonly pressureHpa: number;
  readonly pressureTrend: PressureTrend;
  readonly frontPhase: FrontPhase;
  readonly precipKind: WeatherPrecipKind;
  readonly precipRate: number;
  readonly windSpeedMps: number;
  readonly windDirDeg: number;
  readonly cloudCover: number;
  readonly visibilityM: number;
  readonly stormCellDistM: number;
  readonly tempC: number;
  readonly airDensity: number;
  readonly alertsMuted: boolean;
  readonly forecastSummary: string;
}

export interface WeatherHudActionDetail {
  readonly action: WeatherHudActionKind;
  readonly muted: boolean;
}

export const BAROMETER_MIN_HPA = 950;
export const BAROMETER_MAX_HPA = 1040;
export const STORM_WARNING_DIST_M = 8_000;
export const STORM_WATCH_DIST_M = 25_000;

const VALID_PRECIP = new Set<string>(['none', 'rain', 'snow', 'dust']);
const VALID_TRENDS = new Set<string>(['falling', 'steady', 'rising']);
const VALID_PHASES = new Set<string>(['clear', 'approaching', 'squall', 'clearing', 'vacuum']);
const CARDINALS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function finiteOr(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

/** Validates and clamps an untrusted `WEATHER_PRECIP_HUD_EVENT` payload cleanly. */
export function normalizeWeatherHudDetail(raw: unknown): NormalizedWeatherHudDetail | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const active = Boolean(r.active);
  const visible = r.visible === undefined ? true : Boolean(r.visible);
  const airDensity = clamp(finiteOr(r.airDensity, 1.2), 0, 10);
  const isVacuum = airDensity <= 0.005;

  const precipKind: WeatherPrecipKind = isVacuum
    ? 'none'
    : typeof r.precipKind === 'string' && VALID_PRECIP.has(r.precipKind)
      ? (r.precipKind as WeatherPrecipKind)
      : 'none';
  const precipRate = isVacuum ? 0 : clamp(finiteOr(r.precipRate, 0), 0, 1);
  const windSpeedMps = isVacuum ? 0 : clamp(finiteOr(r.windSpeedMps, 0), 0, 120);
  const rawDeg = finiteOr(r.windDirDeg, 0) % 360;
  const windDirDeg = rawDeg < 0 ? rawDeg + 360 : rawDeg;
  const cloudCover = isVacuum ? 0 : clamp(finiteOr(r.cloudCover, 0), 0, 1);
  const visibilityM = isVacuum ? 50_000 : clamp(finiteOr(r.visibilityM, 20_000), 10, 50_000);
  const stormCellDistM = isVacuum ? 100_000 : clamp(finiteOr(r.stormCellDistM, 50_000), 0, 100_000);
  const tempC = clamp(finiteOr(r.tempC, 18), -120, 90);
  const pressureHpa = isVacuum
    ? BAROMETER_MIN_HPA
    : clamp(finiteOr(r.pressureHpa, 1013.2), 880, 1060);

  const pressureTrend: PressureTrend = isVacuum
    ? 'steady'
    : typeof r.pressureTrend === 'string' && VALID_TRENDS.has(r.pressureTrend)
      ? (r.pressureTrend as PressureTrend)
      : pressureHpa < 1004
        ? 'falling'
        : pressureHpa > 1020
          ? 'rising'
          : 'steady';

  let frontPhase: FrontPhase;
  if (isVacuum) {
    frontPhase = 'vacuum';
  } else if (typeof r.frontPhase === 'string' && VALID_PHASES.has(r.frontPhase)) {
    frontPhase = r.frontPhase as FrontPhase;
  } else if (stormCellDistM <= STORM_WARNING_DIST_M || precipRate >= 0.45) {
    frontPhase = 'squall';
  } else if (pressureTrend === 'falling' || stormCellDistM <= STORM_WATCH_DIST_M) {
    frontPhase = 'approaching';
  } else if (pressureTrend === 'rising' && cloudCover > 0.25) {
    frontPhase = 'clearing';
  } else {
    frontPhase = 'clear';
  }

  const alertsMuted = Boolean(r.alertsMuted);
  const rawSummary =
    typeof r.forecastSummary === 'string' ? r.forecastSummary.trim().slice(0, 72) : '';

  const base = {
    active,
    visible,
    pressureHpa,
    pressureTrend,
    frontPhase,
    precipKind,
    precipRate,
    windSpeedMps,
    windDirDeg,
    cloudCover,
    visibilityM,
    stormCellDistM,
    tempC,
    airDensity,
    alertsMuted,
    forecastSummary: '',
  };

  return {
    ...base,
    forecastSummary: rawSummary || formatForecastBanner(base),
  };
}

/** Derives categorical severity (`calm | watch | warning`) respecting vacuum rings. */
export function deriveStormSeverity(d: NormalizedWeatherHudDetail): StormSeverity {
  if (!d || typeof d !== 'object') return 'calm';
  const airDensity = finiteOr(d.airDensity, 0);
  if (d.frontPhase === 'vacuum' || airDensity <= 0.005) return 'calm';
  const stormCellDistM = finiteOr(d.stormCellDistM, Number.POSITIVE_INFINITY);
  const precipRate = finiteOr(d.precipRate, 0);
  const windSpeedMps = finiteOr(d.windSpeedMps, 0);
  if (
    d.frontPhase === 'squall' ||
    stormCellDistM <= STORM_WARNING_DIST_M ||
    precipRate >= 0.65 ||
    windSpeedMps >= 22
  ) {
    return 'warning';
  }
  if (
    d.frontPhase === 'approaching' ||
    stormCellDistM <= STORM_WATCH_DIST_M ||
    precipRate >= 0.2 ||
    windSpeedMps >= 12
  ) {
    return 'watch';
  }
  return 'calm';
}

/** Maps hPa pressure into `[0, 1]` meter ratio over `[950, 1040] hPa`. */
export function pressureFraction(pressureHpa: number, airDensity: number): number {
  if (!Number.isFinite(airDensity) || airDensity <= 0.005 || !Number.isFinite(pressureHpa)) {
    return 0;
  }
  return clamp((pressureHpa - BAROMETER_MIN_HPA) / (BAROMETER_MAX_HPA - BAROMETER_MIN_HPA), 0, 1);
}

/** Formats barometer reading with trend arrow (`1002 hPa ↓`). */
export function formatPressureReadout(d: NormalizedWeatherHudDetail): string {
  if (!d || typeof d !== 'object') return 'Vacuum · 0 hPa';
  const airDensity = finiteOr(d.airDensity, 0);
  if (airDensity <= 0.005) return 'Vacuum · 0 hPa';
  const pressureHpa = clamp(finiteOr(d.pressureHpa, 1013.2), 880, 1060);
  const arrow = d.pressureTrend === 'falling' ? '↓' : d.pressureTrend === 'rising' ? '↑' : '→';
  return `${Math.round(pressureHpa)} hPa ${arrow}`;
}

/** Formats wind compass cardinal & speed (`14 m/s SW`). */
export function formatWindReadout(d: NormalizedWeatherHudDetail): string {
  if (!d || typeof d !== 'object') return '0 m/s · Airless';
  const airDensity = finiteOr(d.airDensity, 0);
  if (airDensity <= 0.005) return '0 m/s · Airless';
  const rawDeg = finiteOr(d.windDirDeg, 0) % 360;
  const normDeg = rawDeg < 0 ? rawDeg + 360 : rawDeg;
  const idx = ((Math.round(normDeg / 45) % 8) + 8) % 8;
  const dir = CARDINALS[idx] ?? 'N';
  const windSpeedMps = clamp(finiteOr(d.windSpeedMps, 0), 0, 120);
  return `${windSpeedMps.toFixed(0)} m/s ${dir}`;
}

/** Formats nearest storm-front proximity & visibility (`Front 6.2 km · Vis 1.8 km`). */
export function formatStormProximity(d: NormalizedWeatherHudDetail): string {
  if (!d || typeof d !== 'object') return 'Airless ring envelope';
  const airDensity = finiteOr(d.airDensity, 0);
  if (airDensity <= 0.005) return 'Airless ring envelope';
  const stormCellDistM = clamp(finiteOr(d.stormCellDistM, 50_000), 0, 100_000);
  const visibilityM = clamp(finiteOr(d.visibilityM, 20_000), 10, 50_000);
  const cloudCover = clamp(finiteOr(d.cloudCover, 0), 0, 1);
  const distKm = (stormCellDistM / 1000).toFixed(1);
  const visStr =
    visibilityM < 1000 ? `${Math.round(visibilityM)} m` : `${(visibilityM / 1000).toFixed(1)} km`;
  if (stormCellDistM <= STORM_WATCH_DIST_M) {
    return `Storm ${distKm} km · Vis ${visStr}`;
  }
  return `Clear ${Math.round(cloudCover * 100)}% cloud · Vis ${visStr}`;
}

/** Formats concise synoptic forecast pill badge & summary line. */
export function formatForecastBanner(d: NormalizedWeatherHudDetail): string {
  if (!d || typeof d !== 'object') return 'Vacuum Ring';
  const airDensity = finiteOr(d.airDensity, 0);
  if (d.frontPhase === 'vacuum' || airDensity <= 0.005) return 'Vacuum Ring';
  const precipLabel =
    d.precipKind === 'rain'
      ? 'Rain'
      : d.precipKind === 'snow'
        ? 'Snow'
        : d.precipKind === 'dust'
          ? 'Dust'
          : 'Dry';
  switch (d.frontPhase) {
    case 'squall':
      return `${precipLabel} Squall`;
    case 'approaching':
      return `${precipLabel} Front Near`;
    case 'clearing':
      return 'Front Clearing';
    default:
      return d.precipKind === 'none' ? 'Fair Sky' : `${precipLabel} Shower`;
  }
}
