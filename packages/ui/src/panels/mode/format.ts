// Pure zero-DOM formatting and decade-stepping helpers for the `@arcward/ui` mode panel (#250).

/** Minimum fly speed exponent (`10^0 = 1 m/s`), mirroring `@arcward/sim`. */
export const MIN_FLY_SPEED_LOG10 = 0;
/** Maximum fly speed exponent (`10^6 = 1,000 km/s`), mirroring `@arcward/sim`. */
export const MAX_FLY_SPEED_LOG10 = 6;
/** Default fly speed exponent (`10^1 = 10 m/s`), mirroring `@arcward/sim` `DEFAULT_SPEED_LOG10`. */
export const DEFAULT_FLY_SPEED_LOG10 = 1;

export interface ModeReadoutInput {
  readonly mode: 'walk' | 'fly';
  readonly sector?: string;
  readonly altitudeM?: number;
  readonly speedMps?: number;
  readonly flySpeedLog10?: number;
}

/** Maximum finite speed formatted in the mode chip (1 billion km/s). */
const MAX_DISPLAY_MPS = 1e12;
/** Maximum finite altitude magnitude formatted in the mode chip (1 billion km). */
const MAX_DISPLAY_ALT_M = 1e12;
/** Maximum sector label characters displayed in the inline mode readout chip. */
const MAX_MODE_SECTOR_LEN = 48;

function own(obj: unknown, key: string): unknown {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return undefined;
  return Object.hasOwn(obj, key) ? (obj as Record<string, unknown>)[key] : undefined;
}

function sliceSafe(s: string, max: number): string {
  if (s.length <= max) return s;
  const end =
    max > 0 && s.charCodeAt(max - 1) >= 0xd800 && s.charCodeAt(max - 1) <= 0xdbff ? max - 1 : max;
  return s.slice(0, end);
}

function sanitizeModeSector(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  let clean = '';
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) continue;
    clean += raw[i] ?? '';
  }
  return sliceSafe(clean.trim(), MAX_MODE_SECTOR_LEN);
}

/** Clamps a fly speed exponent cleanly into `[MIN_FLY_SPEED_LOG10, MAX_FLY_SPEED_LOG10]`. */
export function clampFlySpeedLog10(log10: number): number {
  if (!Number.isFinite(log10)) return DEFAULT_FLY_SPEED_LOG10;
  const clamped = Math.min(MAX_FLY_SPEED_LOG10, Math.max(MIN_FLY_SPEED_LOG10, log10));
  return clamped === 0 ? 0 : clamped;
}

/** Steps a fly speed exponent by one decade (`/10` or `10x`), clamped to sim's supported range. */
export function stepFlySpeedLog10(currentLog10: number | null, delta: -1 | 1): number {
  const base =
    typeof currentLog10 === 'number' ? clampFlySpeedLog10(currentLog10) : DEFAULT_FLY_SPEED_LOG10;
  if (!Number.isFinite(delta)) return base;
  return clampFlySpeedLog10(Math.round((base + delta) * 1000) / 1000);
}

/** Compact deterministic speed readout (`0 m/s`, `42 m/s`, `1.5 km/s`, `1,000 km/s`). */
export function formatModeSpeed(mps: number): string {
  if (!Number.isFinite(mps) || mps <= 0) return '0 m/s';
  const safeMps = Math.min(mps, MAX_DISPLAY_MPS);
  const roundedMps = Math.round(safeMps);
  if (roundedMps < 1_000) return `${roundedMps} m/s`;
  const km = safeMps / 1_000;
  if (km < 9.95) return `${km.toFixed(1)} km/s`;
  return `${Math.round(km).toLocaleString('en-US')} km/s`;
}

/** Compact deterministic altitude readout (`0 m`, `-14 m`, `180 m`, `24.5 km`, `120 km`). */
export function formatModeAltitude(heightM: number): string {
  if (!Number.isFinite(heightM)) return '0 m';
  const sign = heightM < 0 ? '-' : '';
  const abs = Math.min(Math.abs(heightM), MAX_DISPLAY_ALT_M);
  const roundedM = Math.round(abs);
  if (roundedM === 0) return '0 m';
  if (roundedM < 1_000) return `${sign}${roundedM} m`;
  const km = abs / 1_000;
  if (km < 99.95) return `${sign}${km.toFixed(1)} km`;
  return `${sign}${Math.round(km).toLocaleString('en-US')} km`;
}

/**
 * Formats the single-line inline chip displayed beside Walk | Fly inside the `mode` panel.
 * Returns `''` when no telemetry fields are present so the chip hides cleanly.
 */
export function formatModeReadout(input: ModeReadoutInput): string {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return '';
  const rawMode = own(input, 'mode');
  if (rawMode !== 'walk' && rawMode !== 'fly') return '';
  const sector = sanitizeModeSector(own(input, 'sector'));
  const rawAlt = own(input, 'altitudeM');
  const hasAlt = typeof rawAlt === 'number' && Number.isFinite(rawAlt);
  const alt = hasAlt ? formatModeAltitude(rawAlt) : '';

  if (rawMode === 'walk') {
    if (sector && hasAlt) return `${sector} · ${alt}`;
    if (sector) return sector;
    if (hasAlt) return `h ${alt}`;
    return '';
  }

  const parts: string[] = [];
  const rawSpeed = own(input, 'speedMps');
  const rawTarget = own(input, 'flySpeedLog10');
  const hasSpeed = typeof rawSpeed === 'number' && Number.isFinite(rawSpeed);
  const hasTarget = typeof rawTarget === 'number' && Number.isFinite(rawTarget);
  if (hasSpeed && (rawSpeed >= 0.5 || !hasTarget)) {
    parts.push(formatModeSpeed(rawSpeed));
  } else if (hasTarget) {
    parts.push(formatModeSpeed(10 ** clampFlySpeedLog10(rawTarget)));
  }
  if (hasAlt) parts.push(`h ${alt}`);
  if (sector) parts.push(sector);
  return parts.join(' · ');
}
