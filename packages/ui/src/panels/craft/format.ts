// Pure zero-DOM formatting and cycling helpers for the Craft HUD panel (`?flags=craft`, #331).
import { CRAFT_TIERS, type CraftTelemetry, type CraftTier } from '@arcward/core';
import { formatModeAltitude, formatModeSpeed } from '../mode/format.ts';

export interface CraftTierOption {
  readonly id: CraftTier;
  readonly label: string;
  readonly hint: string;
}

export const CRAFT_TIER_OPTIONS: readonly CraftTierOption[] = [
  {
    id: 'none',
    label: 'Foot',
    hint: 'On foot · select Suit, Flycycle, or Ship · G cycles',
  },
  {
    id: 'suit',
    label: 'Suit',
    hint: 'Suit dash · jump twice (Space) in mid-air · G cycles',
  },
  {
    id: 'flycycle',
    label: 'Flycycle',
    hint: 'WASD carve · Space/C trim & hop · Shift boost · G cycles',
  },
  {
    id: 'ship',
    label: 'Ship',
    hint: 'WASD thrust · Space/C climb · Shift burn to vacuum · G cycles',
  },
];

const FOOT_OPTION = CRAFT_TIER_OPTIONS[0] as CraftTierOption;
const TIER_MAP: ReadonlyMap<string, CraftTierOption> = new Map(
  CRAFT_TIER_OPTIONS.map((opt) => [opt.id, opt]),
);

/** Returns a safe default `CraftTelemetry` baseline for optimistic transitions. */
export function defaultCraftTelemetry(tier: CraftTier, reducedMotion = false): CraftTelemetry {
  const safeTier: CraftTier =
    typeof tier === 'string' && TIER_MAP.has(tier) ? (tier as CraftTier) : 'none';
  return {
    tier: safeTier,
    mounted: safeTier === 'flycycle' || safeTier === 'ship',
    speedMps: 0,
    velS: 0,
    velU: 0,
    velH: 0,
    altAglM: 0,
    energy: 1,
    boostActive: false,
    overWater: false,
    grounded: true,
    airDensity: 1,
    effectiveG: 1,
    rollRad: 0,
    reducedMotion,
  };
}

/** Human label for a craft tier (`Foot`, `Suit`, `Flycycle`, `Ship`). */
export function craftTierLabel(tier: CraftTier): string {
  return (typeof tier === 'string' ? TIER_MAP.get(tier) : undefined)?.label ?? FOOT_OPTION.label;
}

/** Concise control hint for the active craft tier. */
export function craftTierHint(tier: CraftTier): string {
  return (typeof tier === 'string' ? TIER_MAP.get(tier) : undefined)?.hint ?? FOOT_OPTION.hint;
}

/** Cycles cleanly through `CRAFT_TIERS`: `none -> suit -> flycycle -> ship -> none`. */
export function nextCraftTier(current: CraftTier): CraftTier {
  const idx = CRAFT_TIERS.indexOf(current);
  if (idx < 0) return 'suit';
  return CRAFT_TIERS[(idx + 1) % CRAFT_TIERS.length] ?? 'none';
}

function ownNum(obj: unknown, key: string): number {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return Number.NaN;
  const rec = obj as Record<string, unknown>;
  if (!Object.hasOwn(rec, key)) return Number.NaN;
  const v = rec[key];
  return typeof v === 'number' ? v : Number.NaN;
}

function ownBool(obj: unknown, key: string): boolean {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
  const rec = obj as Record<string, unknown>;
  return Object.hasOwn(rec, key) && rec[key] === true;
}

/** Formats local speed with spinward (`+s`) / anti-spin (`-s`) motion indicator. */
export function formatCraftSpeed(input: Pick<CraftTelemetry, 'speedMps' | 'velS'>): string {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return formatModeSpeed(0);
  const rawSpeed = ownNum(input, 'speedMps');
  const rawVelS = ownNum(input, 'velS');
  const speed = Number.isFinite(rawSpeed) ? Math.max(0, rawSpeed) : 0;
  const base = formatModeSpeed(speed);
  if (speed < 0.5 || !Number.isFinite(rawVelS) || Math.abs(rawVelS) < 0.5) return base;
  return rawVelS > 0 ? `${base} · +s Spin` : `${base} · -s Anti`;
}

/** Formats height above ground level or water surface skim indicator. */
export function formatCraftAltitude(input: Pick<CraftTelemetry, 'altAglM' | 'overWater'>): string {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return `${formatModeAltitude(0)} AGL`;
  }
  const rawAlt = ownNum(input, 'altAglM');
  const alt = formatModeAltitude(Number.isFinite(rawAlt) ? Math.max(0, rawAlt) : 0);
  return ownBool(input, 'overWater') ? `${alt} · Water` : `${alt} AGL`;
}

/** Formats apparent outward acceleration (`g`), highlighting orbital spin-cancellation float. */
export function formatCraftGravity(input: Pick<CraftTelemetry, 'effectiveG' | 'mounted'>): string {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return '1.00 g';
  const rawG = ownNum(input, 'effectiveG');
  const g = Number.isFinite(rawG) ? Math.min(1000, Math.max(0, rawG)) : 1;
  if (ownBool(input, 'mounted') && g < 0.05) return '0.00 g · Orbital float';
  return `${(Math.round(g * 100) / 100).toFixed(2)} g`;
}

/** Formats relative air density cleanly from sea level through upper atmosphere to vacuum. */
export function formatCraftAtmosphere(airDensity: number): string {
  if (typeof airDensity !== 'number' || !Number.isFinite(airDensity)) return '1.00 atm';
  const rho = Math.min(1000, Math.max(0, airDensity));
  if (rho <= 0.001) return 'Vacuum · Ballistic';
  if (rho < 0.25) return `${rho.toFixed(2)} atm · Thin air`;
  return `${rho.toFixed(2)} atm`;
}

export interface CraftEnergyView {
  readonly pct: number;
  readonly text: string;
  readonly status: 'Boosting' | 'Ready' | 'Recharging' | 'Low';
}

/** Formats boost capacitor percentage and accessible status text. */
export function formatCraftEnergy(energy: number, boostActive: boolean): CraftEnergyView {
  const clamped = Number.isFinite(energy) ? Math.min(1, Math.max(0, energy)) : 1;
  const pct = Math.round(clamped * 100);
  const status: CraftEnergyView['status'] = boostActive
    ? 'Boosting'
    : pct >= 99
      ? 'Ready'
      : pct < 35
        ? 'Low'
        : 'Recharging';
  return { pct, status, text: `${pct}% · ${status}` };
}

/** Formats first-person comfort bank angle in degrees. */
export function formatCraftRoll(rollRad: number, reducedMotion: boolean): string {
  if (!Number.isFinite(rollRad)) return '0° level';
  const deg = Math.round((rollRad * 180) / Math.PI);
  if (!Number.isFinite(deg) || Object.is(deg, -0) || deg === 0) return '0° level';
  const signed = `${deg > 0 ? '+' : ''}${deg}°`;
  return reducedMotion ? `${signed} calm` : signed;
}
