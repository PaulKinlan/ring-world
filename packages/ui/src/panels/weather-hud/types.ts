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
  const clamped = Math.max(lo, Math.min(hi, v));
  return clamped === 0 ? 0 : clamped;
}

function finiteOr(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? (v === 0 ? 0 : v) : fallback;
}

function own(obj: unknown, key: string): unknown {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return undefined;
  const r = obj as Record<string, unknown>;
  return Object.hasOwn(r, key) ? r[key] : undefined;
}

function sanitizeSummary(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  let out = '';
  for (let i = 0; i < raw.length && out.length < 72; i++) {
    const code = raw.charCodeAt(i);
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) continue;
    out += raw[i];
  }
  return out.trim();
}

/** Validates and clamps an untrusted `WEATHER_PRECIP_HUD_EVENT` payload cleanly. */
export function normalizeWeatherHudDetail(raw: unknown): NormalizedWeatherHudDetail | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const active = Boolean(own(raw, 'active'));
  const rawVisible = own(raw, 'visible');
  const visible = rawVisible === undefined ? true : Boolean(rawVisible);
  const airDensity = clamp(finiteOr(own(raw, 'airDensity'), 1.2), 0, 10);
  const isVacuum = airDensity <= 0.005;

  const rawPrecipKind = own(raw, 'precipKind');
  const precipKind: WeatherPrecipKind = isVacuum
    ? 'none'
    : typeof rawPrecipKind === 'string' && VALID_PRECIP.has(rawPrecipKind)
      ? (rawPrecipKind as WeatherPrecipKind)
      : 'none';
  const precipRate = isVacuum ? 0 : clamp(finiteOr(own(raw, 'precipRate'), 0), 0, 1);
  const windSpeedMps = isVacuum ? 0 : clamp(finiteOr(own(raw, 'windSpeedMps'), 0), 0, 120);
  const rawDeg = finiteOr(own(raw, 'windDirDeg'), 0) % 360;
  const normDeg = rawDeg < 0 ? rawDeg + 360 : rawDeg;
  const windDirDeg = normDeg === 0 ? 0 : normDeg;
  const cloudCover = isVacuum ? 0 : clamp(finiteOr(own(raw, 'cloudCover'), 0), 0, 1);
  const visibilityM = isVacuum
    ? 50_000
    : clamp(finiteOr(own(raw, 'visibilityM'), 20_000), 10, 50_000);
  const stormCellDistM = isVacuum
    ? 100_000
    : clamp(finiteOr(own(raw, 'stormCellDistM'), 50_000), 0, 100_000);
  const tempC = clamp(finiteOr(own(raw, 'tempC'), 18), -120, 90);
  const pressureHpa = isVacuum
    ? BAROMETER_MIN_HPA
    : clamp(finiteOr(own(raw, 'pressureHpa'), 1013.2), 880, 1060);

  const rawTrend = own(raw, 'pressureTrend');
  const pressureTrend: PressureTrend = isVacuum
    ? 'steady'
    : typeof rawTrend === 'string' && VALID_TRENDS.has(rawTrend)
      ? (rawTrend as PressureTrend)
      : pressureHpa < 1004
        ? 'falling'
        : pressureHpa > 1020
          ? 'rising'
          : 'steady';

  const rawFrontPhase = own(raw, 'frontPhase');
  let frontPhase: FrontPhase;
  if (isVacuum) {
    frontPhase = 'vacuum';
  } else if (typeof rawFrontPhase === 'string' && VALID_PHASES.has(rawFrontPhase)) {
    frontPhase = rawFrontPhase as FrontPhase;
  } else if (stormCellDistM <= STORM_WARNING_DIST_M || precipRate >= 0.45) {
    frontPhase = 'squall';
  } else if (pressureTrend === 'falling' || stormCellDistM <= STORM_WATCH_DIST_M) {
    frontPhase = 'approaching';
  } else if (pressureTrend === 'rising' && cloudCover > 0.25) {
    frontPhase = 'clearing';
  } else {
    frontPhase = 'clear';
  }

  const alertsMuted = Boolean(own(raw, 'alertsMuted'));
  const rawSummary = sanitizeSummary(own(raw, 'forecastSummary'));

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
  if (!d || typeof d !== 'object' || Array.isArray(d)) return 'calm';
  const airDensity = clamp(finiteOr(own(d, 'airDensity'), 1.2), 0, 10);
  const frontPhase = own(d, 'frontPhase');
  if (frontPhase === 'vacuum' || airDensity <= 0.005) return 'calm';
  const distM = clamp(finiteOr(own(d, 'stormCellDistM'), 50_000), 0, 100_000);
  const precipRate = clamp(finiteOr(own(d, 'precipRate'), 0), 0, 1);
  const windMps = clamp(finiteOr(own(d, 'windSpeedMps'), 0), 0, 120);
  if (
    frontPhase === 'squall' ||
    distM <= STORM_WARNING_DIST_M ||
    precipRate >= 0.65 ||
    windMps >= 22
  ) {
    return 'warning';
  }
  if (
    frontPhase === 'approaching' ||
    distM <= STORM_WATCH_DIST_M ||
    precipRate >= 0.2 ||
    windMps >= 12
  ) {
    return 'watch';
  }
  return 'calm';
}

/** Maps hPa pressure into `[0, 1]` meter ratio over `[950, 1040] hPa`. */
export function pressureFraction(pressureHpa: number, airDensity: number): number {
  const safeAir = clamp(finiteOr(airDensity, 1.2), 0, 10);
  if (safeAir <= 0.005) return 0;
  const safePress = clamp(finiteOr(pressureHpa, 1013.2), 880, 1060);
  return clamp((safePress - BAROMETER_MIN_HPA) / (BAROMETER_MAX_HPA - BAROMETER_MIN_HPA), 0, 1);
}

/** Formats barometer reading with trend arrow (`1002 hPa ↓`). */
export function formatPressureReadout(d: NormalizedWeatherHudDetail): string {
  const safeAir = clamp(finiteOr(own(d, 'airDensity'), 1.2), 0, 10);
  if (safeAir <= 0.005) return 'Vacuum · 0 hPa';
  const safePress = clamp(finiteOr(own(d, 'pressureHpa'), 1013.2), 880, 1060);
  const trend = own(d, 'pressureTrend');
  const arrow = trend === 'falling' ? '↓' : trend === 'rising' ? '↑' : '→';
  return `${Math.round(safePress) || 0} hPa ${arrow}`;
}

/** Formats wind compass cardinal & speed (`14 m/s SW`). */
export function formatWindReadout(d: NormalizedWeatherHudDetail): string {
  const safeAir = clamp(finiteOr(own(d, 'airDensity'), 1.2), 0, 10);
  if (safeAir <= 0.005) return '0 m/s · Airless';
  const rawDeg = finiteOr(own(d, 'windDirDeg'), 0) % 360;
  const deg = rawDeg < 0 ? rawDeg + 360 : rawDeg;
  const idx = Math.round(deg / 45) % 8;
  const dir = CARDINALS[idx] ?? 'N';
  const wind = Math.round(clamp(finiteOr(own(d, 'windSpeedMps'), 0), 0, 120)) || 0;
  return `${wind} m/s ${dir}`;
}

/** Formats nearest storm-front proximity & visibility (`Front 6.2 km · Vis 1.8 km`). */
export function formatStormProximity(d: NormalizedWeatherHudDetail): string {
  const safeAir = clamp(finiteOr(own(d, 'airDensity'), 1.2), 0, 10);
  if (safeAir <= 0.005) return 'Airless ring envelope';
  const distM = clamp(finiteOr(own(d, 'stormCellDistM'), 50_000), 0, 100_000);
  const visM = clamp(finiteOr(own(d, 'visibilityM'), 20_000), 10, 50_000);
  const cloudCover = clamp(finiteOr(own(d, 'cloudCover'), 0), 0, 1);
  const distKm = (distM / 1000).toFixed(1);
  const visStr =
    Math.round(visM) < 1000 ? `${Math.round(visM)} m` : `${(visM / 1000).toFixed(1)} km`;
  if (distM <= STORM_WATCH_DIST_M) {
    return `Storm ${distKm} km · Vis ${visStr}`;
  }
  return `Clear ${Math.round(cloudCover * 100)}% cloud · Vis ${visStr}`;
}

/** Formats concise synoptic forecast pill badge & summary line. */
export function formatForecastBanner(d: NormalizedWeatherHudDetail): string {
  if (!d || typeof d !== 'object' || Array.isArray(d)) return 'Fair Sky';
  const safeAir = clamp(finiteOr(own(d, 'airDensity'), 1.2), 0, 10);
  const frontPhase = own(d, 'frontPhase');
  if (frontPhase === 'vacuum' || safeAir <= 0.005) return 'Vacuum Ring';
  const precipKind = own(d, 'precipKind');
  const precipLabel =
    precipKind === 'rain'
      ? 'Rain'
      : precipKind === 'snow'
        ? 'Snow'
        : precipKind === 'dust'
          ? 'Dust'
          : 'Dry';
  switch (frontPhase) {
    case 'squall':
      return `${precipLabel} Squall`;
    case 'approaching':
      return `${precipLabel} Front Near`;
    case 'clearing':
      return 'Front Clearing';
    default:
      return precipKind === 'rain' || precipKind === 'snow' || precipKind === 'dust'
        ? `${precipLabel} Shower`
        : 'Fair Sky';
  }
}
