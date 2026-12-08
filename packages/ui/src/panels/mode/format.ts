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

/** Clamps a fly speed exponent cleanly into `[MIN_FLY_SPEED_LOG10, MAX_FLY_SPEED_LOG10]`. */
export function clampFlySpeedLog10(log10: number): number {
  if (!Number.isFinite(log10)) return DEFAULT_FLY_SPEED_LOG10;
  return Math.min(MAX_FLY_SPEED_LOG10, Math.max(MIN_FLY_SPEED_LOG10, log10));
}

/** Steps a fly speed exponent by one decade (`/10` or `10x`), clamped to sim's supported range. */
export function stepFlySpeedLog10(currentLog10: number | null, delta: -1 | 1): number {
  const base = currentLog10 !== null ? clampFlySpeedLog10(currentLog10) : DEFAULT_FLY_SPEED_LOG10;
  return clampFlySpeedLog10(Math.round((base + delta) * 1000) / 1000);
}

/** Compact deterministic speed readout (`0 m/s`, `42 m/s`, `1.5 km/s`, `1,000 km/s`). */
export function formatModeSpeed(mps: number): string {
  if (!Number.isFinite(mps) || mps <= 0) return '0 m/s';
  const roundedMps = Math.round(mps);
  if (roundedMps < 1_000) return `${roundedMps} m/s`;
  const km = mps / 1_000;
  if (km < 9.95) return `${km.toFixed(1)} km/s`;
  return `${Math.round(km).toLocaleString('en-US')} km/s`;
}

/** Compact deterministic altitude readout (`0 m`, `-14 m`, `180 m`, `24.5 km`, `120 km`). */
export function formatModeAltitude(heightM: number): string {
  if (!Number.isFinite(heightM)) return '0 m';
  const sign = heightM < 0 ? '-' : '';
  const abs = Math.abs(heightM);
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
  const sector = input.sector?.trim() ?? '';
  const hasAlt = input.altitudeM !== undefined && Number.isFinite(input.altitudeM);
  const alt = hasAlt ? formatModeAltitude(input.altitudeM as number) : '';

  if (input.mode === 'walk') {
    if (sector && hasAlt) return `${sector} · ${alt}`;
    if (sector) return sector;
    if (hasAlt) return `h ${alt}`;
    return '';
  }

  const parts: string[] = [];
  const hasSpeed = input.speedMps !== undefined && Number.isFinite(input.speedMps);
  const hasTarget = input.flySpeedLog10 !== undefined && Number.isFinite(input.flySpeedLog10);
  if (hasSpeed && ((input.speedMps as number) >= 0.5 || !hasTarget)) {
    parts.push(formatModeSpeed(input.speedMps as number));
  } else if (hasTarget) {
    parts.push(formatModeSpeed(10 ** clampFlySpeedLog10(input.flySpeedLog10 as number)));
  }
  if (hasAlt) parts.push(`h ${alt}`);
  if (sector) parts.push(sector);
  return parts.join(' · ');
}
