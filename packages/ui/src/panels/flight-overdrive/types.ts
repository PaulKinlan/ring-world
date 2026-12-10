// Pure types, normalizers, and telemetry formatters for the Flight Overdrive HUD panel
// (`packages/ui/src/panels/flight-overdrive`). Layer-6 safe: zero @arcward/sim or @arcward/render imports.

/** CustomEvent name dispatched on `document` to drive the Flight Overdrive HUD panel. */
export const FLIGHT_OVERDRIVE_EVENT = 'arcward:flight-overdrive';

/** CustomEvent name dispatched by the panel on mount so an already-booted controller can replay state. */
export const FLIGHT_OVERDRIVE_READY_EVENT = 'arcward:flight-overdrive-ready';

/** Craft tiers supported by the Flight Overdrive HUD. */
export type FlightOverdriveCraftTier = 'flycycle' | 'ship';

/** Discrete overdrive visual intensity tier (`0` idle -> `3` apex pulse/slingshot). */
export type FlightOverdriveTier = 0 | 1 | 2 | 3;

/** Active aerobatic or thermal maneuver kind. */
export type FlightManeuverKind = 'none' | 'barrel-roll' | 'split-s' | 'thermal-slingshot';

/** Chain-extending combo event kind. */
export type FlightComboEventKind =
  | 'boost-gate'
  | 'canyon-skim'
  | 'thermal-slingshot'
  | 'barrel-evade'
  | 'split-s-turn';

/** Maximum combo chain multiplier rendered by the HUD (`1x..8x`). */
export const FLIGHT_OVERDRIVE_MAX_COMBO = 8;

/** Incoming event payload accepted by `FLIGHT_OVERDRIVE_EVENT`. */
export interface FlightOverdriveHudDetail {
  readonly active: boolean;
  readonly visible?: boolean;
  readonly tier?: FlightOverdriveCraftTier;
  readonly speedMps: number;
  readonly machRatio: number;
  readonly overdriveTier?: FlightOverdriveTier;
  readonly heat: number;
  readonly energy: number;
  readonly overheated?: boolean;
  readonly ventProgress?: number;
  readonly boostEffective?: boolean;
  readonly shockPulse?: number;
  readonly activeManeuver?: FlightManeuverKind;
  readonly gLoad?: number;
  readonly evadeActive?: boolean;
  readonly canyonSkimming?: boolean;
  readonly comboMultiplier?: number;
  readonly comboScore?: number;
  readonly bestScore?: number;
  readonly comboTimerFrac?: number;
  readonly lastComboEvent?: FlightComboEventKind | null;
  readonly reducedMotion?: boolean;
}

/** Fully sanitized, clamped Flight Overdrive HUD snapshot. */
export interface NormalizedFlightOverdriveDetail {
  readonly active: boolean;
  readonly visible: boolean;
  readonly tier: FlightOverdriveCraftTier;
  readonly speedMps: number;
  readonly machRatio: number;
  readonly overdriveTier: FlightOverdriveTier;
  readonly heat: number;
  readonly energy: number;
  readonly overheated: boolean;
  readonly ventProgress: number;
  readonly boostEffective: boolean;
  readonly shockPulse: number;
  readonly activeManeuver: FlightManeuverKind;
  readonly gLoad: number;
  readonly evadeActive: boolean;
  readonly canyonSkimming: boolean;
  readonly comboMultiplier: number;
  readonly comboScore: number;
  readonly bestScore: number;
  readonly comboTimerFrac: number;
  readonly lastComboEvent: FlightComboEventKind | null;
  readonly reducedMotion: boolean;
}

export type MachRegime = 'subsonic' | 'transonic' | 'supersonic' | 'overdrive';
export type ThermalSeverity = 'cool' | 'warm' | 'hot' | 'overheat';
export type CapacitorState = 'ready' | 'burning' | 'low';

function cleanZero(v: number): number {
  return v === 0 ? 0 : v;
}

function clampFinite(value: unknown, lo: number, hi: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return cleanZero(fallback);
  return cleanZero(Math.min(Math.max(value, lo), hi));
}

function parseTier(raw: unknown): FlightOverdriveCraftTier {
  return raw === 'flycycle' ? 'flycycle' : 'ship';
}

function parseOverdriveTier(raw: unknown): FlightOverdriveTier {
  if (raw === 1 || raw === 2 || raw === 3) return raw;
  return 0;
}

function parseManeuverKind(raw: unknown): FlightManeuverKind {
  if (raw === 'barrel-roll' || raw === 'split-s' || raw === 'thermal-slingshot') return raw;
  return 'none';
}

function parseComboEvent(raw: unknown): FlightComboEventKind | null {
  if (
    raw === 'boost-gate' ||
    raw === 'canyon-skim' ||
    raw === 'thermal-slingshot' ||
    raw === 'barrel-evade' ||
    raw === 'split-s-turn'
  ) {
    return raw;
  }
  return null;
}

function own(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

/** Validates and normalizes an untrusted `FLIGHT_OVERDRIVE_EVENT` payload. */
export function normalizeFlightOverdriveDetail(
  raw: unknown,
): NormalizedFlightOverdriveDetail | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const active = own(o, 'active');
  if (typeof active !== 'boolean') return null;

  const comboScore = Math.round(clampFinite(own(o, 'comboScore'), 0, 999_999_999, 0));
  const bestScore = Math.max(
    comboScore,
    Math.round(clampFinite(own(o, 'bestScore'), 0, 999_999_999, 0)),
  );

  return {
    active,
    visible: own(o, 'visible') !== false,
    tier: parseTier(own(o, 'tier')),
    speedMps: clampFinite(own(o, 'speedMps'), 0, 100_000, 0),
    machRatio: clampFinite(own(o, 'machRatio'), 0, 99.9, 0),
    overdriveTier: parseOverdriveTier(own(o, 'overdriveTier')),
    heat: clampFinite(own(o, 'heat'), 0, 1, 0),
    energy: clampFinite(own(o, 'energy'), 0, 1, 1),
    overheated: Boolean(own(o, 'overheated')),
    ventProgress: clampFinite(own(o, 'ventProgress'), 0, 1, 0),
    boostEffective: Boolean(own(o, 'boostEffective')),
    shockPulse: clampFinite(own(o, 'shockPulse'), 0, 1, 0),
    activeManeuver: parseManeuverKind(own(o, 'activeManeuver')),
    gLoad: clampFinite(own(o, 'gLoad'), 0, 25, 1),
    evadeActive: Boolean(own(o, 'evadeActive')),
    canyonSkimming: Boolean(own(o, 'canyonSkimming')),
    comboMultiplier: Math.round(
      clampFinite(own(o, 'comboMultiplier'), 1, FLIGHT_OVERDRIVE_MAX_COMBO, 1),
    ),
    comboScore,
    bestScore,
    comboTimerFrac: clampFinite(own(o, 'comboTimerFrac'), 0, 1, 0),
    lastComboEvent: parseComboEvent(own(o, 'lastComboEvent')),
    reducedMotion: Boolean(own(o, 'reducedMotion')),
  };
}

/** Formats the Mach & overdrive regime badge (e.g. `M 1.48 SUPERSONIC`, `M 2.35 OVERDRIVE`). */
export function formatMachBadge(
  machRatio: number,
  overdriveTier: FlightOverdriveTier,
): { readonly text: string; readonly regime: MachRegime } {
  const m = clampFinite(machRatio, 0, 99.9, 0);
  const mStr = m.toFixed(2);
  if (overdriveTier === 3) {
    return { text: `M ${mStr} · OVERDRIVE`, regime: 'overdrive' };
  }
  if (m >= 1.0) {
    return { text: `M ${mStr} · SUPERSONIC`, regime: 'supersonic' };
  }
  if (m >= 0.85) {
    return { text: `M ${mStr} · TRANSONIC`, regime: 'transonic' };
  }
  return { text: `M ${mStr}`, regime: 'subsonic' };
}

/** Formats the craft tier, live speed, and normal G-load subline. */
export function formatSpeedLine(
  speedMps: number,
  gLoad: number,
  tier: FlightOverdriveCraftTier,
): string {
  const s = clampFinite(speedMps, 0, 100_000, 0);
  const g = clampFinite(gLoad, 0, 25, 1);
  const tierLabel = tier === 'flycycle' ? 'FLYCYCLE' : 'SHIP';
  const speedText =
    Math.round(s) >= 1_000 ? `${(s / 1_000).toFixed(2)} km/s` : `${Math.round(s)} m/s`;
  return `${tierLabel} · ${speedText} · ${g.toFixed(1)} G`;
}

/** Formats thermal load or active overheat louver vent status. */
export function formatThermalStatus(
  heat: number,
  overheated: boolean,
  ventProgress: number,
): { readonly pct: number; readonly label: string; readonly severity: ThermalSeverity } {
  const h = clampFinite(heat, 0, 1, 0);
  const pct = Math.round(h * 100);
  if (overheated) {
    const vp = Math.round(clampFinite(ventProgress, 0, 1, 0) * 100);
    return { pct, label: `VENTING ${vp}%`, severity: 'overheat' };
  }
  if (h >= 0.82) {
    return { pct, label: `${pct}% CRITICAL`, severity: 'hot' };
  }
  if (h >= 0.55) {
    return { pct, label: `${pct}% WARM`, severity: 'warm' };
  }
  return { pct, label: `${pct}% COOL`, severity: 'cool' };
}

/** Formats overdrive capacitor charge percentage and burn state. */
export function formatCapacitorStatus(
  energy: number,
  boostEffective: boolean,
): { readonly pct: number; readonly label: string; readonly state: CapacitorState } {
  const e = clampFinite(energy, 0, 1, 1);
  const pct = Math.round(e * 100);
  if (boostEffective) {
    return { pct, label: `${pct}% BURN`, state: 'burning' };
  }
  if (e < 0.2) {
    return { pct, label: `${pct}% LOW`, state: 'low' };
  }
  return { pct, label: `${pct}% READY`, state: 'ready' };
}

/** Formats the active aerobatic maneuver or canyon-skim badge text. */
export function formatManeuverStatus(
  kind: FlightManeuverKind,
  evadeActive: boolean,
  canyonSkimming: boolean,
): string {
  switch (kind) {
    case 'barrel-roll':
      return evadeActive ? 'BARREL ROLL · EVADE' : 'BARREL ROLL';
    case 'split-s':
      return 'SPLIT-S · HIGH-G';
    case 'thermal-slingshot':
      return 'THERMAL SLINGSHOT';
    default:
      return canyonSkimming ? 'CANYON SKIM' : 'STABLE';
  }
}

/** Human-readable label for the latest chain-extending combo event. */
export function formatComboEventLabel(kind: FlightComboEventKind | null): string {
  switch (kind) {
    case 'boost-gate':
      return 'Boost Gate';
    case 'canyon-skim':
      return 'Canyon Skim';
    case 'thermal-slingshot':
      return 'Thermal Slingshot';
    case 'barrel-evade':
      return 'Barrel Evade';
    case 'split-s-turn':
      return 'Split-S Turn';
    default:
      return '';
  }
}

/** Deterministic locale-independent comma grouping for integer combo scores. */
export function formatScoreNumber(score: number): string {
  const safe = Math.round(clampFinite(score, 0, 999_999_999, 0));
  return String(safe).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}
