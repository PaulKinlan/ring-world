// Event contract, pure formatting, and sanitization helpers for the dormant ring-thermals
// lift-variometer HUD pill (`?flags=ring-thermals`, #173).
// Zero @arcward/sim, @arcward/light, or @arcward/worldgen imports.

/** Dispatched on `document` by `apps/web/src/thermals/boot.ts` at ~10 Hz when active. */
export const RING_THERMALS_EVENT = 'arcward:ring-thermals';

/**
 * Dispatched on `document` by the variometer panel once mounted so `boot.ts` immediately
 * replays the current snapshot even when `mountUi` resolves asynchronously (#959).
 */
export const RING_THERMALS_READY_EVENT = 'arcward:ring-thermals-ready';

export type ThermalHudSource = 'none' | 'terminator' | 'spire' | 'cascade' | 'waterfall';
export type ThermalHudTerminatorPhase = 'none' | 'dawn' | 'dusk';
export type ThermalLiftPolarity = 'lift' | 'sink' | 'calm';

export interface RingThermalsHudDetail {
  /** True while `?flags=ring-thermals` is running; false returns the panel to dormant hidden state. */
  readonly active: boolean;
  /** Optional user visibility toggle (`KeyL`); defaults to `true` when `active` is true. */
  readonly visible?: boolean;
  /** Net local vertical air lift rate in m/s (`> 0` updraft, `< 0` sink). */
  readonly liftMps: number;
  /** Optional observed vertical climb rate `dh/dt` in m/s derived from consecutive view poses. */
  readonly climbMps?: number;
  /** Dominant thermal source currently influencing the explorer. */
  readonly source: ThermalHudSource;
  /** Penumbra phase when `source === 'terminator'`. */
  readonly terminatorPhase?: ThermalHudTerminatorPhase;
  /** Optional normalized strength in `[0, 1]`. */
  readonly intensity?: number;
  /** True while actively soaring on the MV2 ring glider. */
  readonly gliding?: boolean;
  /** Optional horizontal/total airspeed in m/s while gliding or aloft. */
  readonly airspeedMps?: number;
  /** Optional rotating-frame apparent gravity in Earth `g`. */
  readonly effectiveG?: number;
  /** Optional relative air density (`0` on vacuum rings or above atmospheric lid). */
  readonly airDensity?: number;
}

export interface FormattedLiftReadout {
  /** Signed tabular readout with directional glyph (e.g. `+8.4 m/s ↑`, `-1.2 m/s ↓`, `0.0 m/s ·`). */
  readonly text: string;
  readonly polarity: ThermalLiftPolarity;
  readonly arrow: string;
  /** Signed bar fraction in `[-1, 1]` over `±16 m/s` full scale. */
  readonly ratio: number;
}

/** Full-scale bar range in m/s for the bipolar variometer needle/bar. */
export const VARIOMETER_FULL_SCALE_MPS = 16;

const VALID_SOURCES = new Set<string>(['none', 'terminator', 'spire', 'cascade', 'waterfall']);
const VALID_PHASES = new Set<string>(['none', 'dawn', 'dusk']);

function finiteOr(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

/** Clamps into `[lo, hi]` and folds `-0` to `0` so the HUD never renders `-0`. */
function clamp(v: number, lo: number, hi: number): number {
  const c = Math.max(lo, Math.min(hi, v));
  return c === 0 ? 0 : c;
}

/** Reads an own (non-inherited) property so polluted prototypes never leak into the HUD. */
function own(r: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(r, key) ? r[key] : undefined;
}

/**
 * Upper bound for optional magnitudes (airspeed, g, density). Far above any physical value,
 * but below 1e21, where `toFixed()` switches to exponent notation.
 */
const MAX_HUD_MAGNITUDE = 1e9;

function optionalClamped(v: unknown, lo: number, hi: number): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? clamp(v, lo, hi) : undefined;
}

/**
 * Validates and normalizes an untrusted `RING_THERMALS_EVENT` detail payload.
 * Returns `null` for non-object payloads; clamps non-finite numeric fields cleanly.
 */
export function normalizeThermalDetail(raw: unknown): RingThermalsHudDetail | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const active = Boolean(own(r, 'active'));
  const rawVisible = own(r, 'visible');
  const visible = rawVisible === undefined ? true : Boolean(rawVisible);
  const liftMps = clamp(finiteOr(own(r, 'liftMps'), 0), -50, 50);
  const climbMps = optionalClamped(own(r, 'climbMps'), -100, 100);
  const rawSource = own(r, 'source');
  const source: ThermalHudSource =
    typeof rawSource === 'string' && VALID_SOURCES.has(rawSource)
      ? (rawSource as ThermalHudSource)
      : 'none';
  const rawPhase = own(r, 'terminatorPhase');
  const terminatorPhase: ThermalHudTerminatorPhase =
    typeof rawPhase === 'string' && VALID_PHASES.has(rawPhase)
      ? (rawPhase as ThermalHudTerminatorPhase)
      : 'none';
  const intensity = optionalClamped(own(r, 'intensity'), 0, 1);
  const gliding = Boolean(own(r, 'gliding'));
  const airspeedMps = optionalClamped(own(r, 'airspeedMps'), 0, MAX_HUD_MAGNITUDE);
  const effectiveG = optionalClamped(own(r, 'effectiveG'), 0, MAX_HUD_MAGNITUDE);
  const airDensity = optionalClamped(own(r, 'airDensity'), 0, MAX_HUD_MAGNITUDE);

  return {
    active,
    visible,
    liftMps,
    climbMps,
    source,
    terminatorPhase,
    intensity,
    gliding,
    airspeedMps,
    effectiveG,
    airDensity,
  };
}

/**
 * Formats vertical lift rate with explicit sign, tabular decimal, and directional arrow glyph
 * so polarity is communicated without relying on colour alone (`30-accessibility.md`).
 */
export function formatLiftReadout(liftMps: number): FormattedLiftReadout {
  const safe =
    typeof liftMps === 'number' && Number.isFinite(liftMps) ? clamp(liftMps, -50, 50) : 0;
  // Deadband of 0.05 m/s avoids +/-0.0 flicker in calm air.
  if (Math.abs(safe) < 0.05) {
    return { text: '0.0 m/s ·', polarity: 'calm', arrow: '·', ratio: 0 };
  }
  const ratio = clamp(safe / VARIOMETER_FULL_SCALE_MPS, -1, 1);
  if (safe > 0) {
    return {
      text: `+${safe.toFixed(1)} m/s ↑`,
      polarity: 'lift',
      arrow: '↑',
      ratio,
    };
  }
  return {
    text: `${safe.toFixed(1)} m/s ↓`,
    polarity: 'sink',
    arrow: '↓',
    ratio,
  };
}

/** Human-readable thermal source badge text. */
export function formatThermalSourceLabel(
  source: ThermalHudSource,
  phase: ThermalHudTerminatorPhase = 'none',
): string {
  switch (source) {
    case 'terminator':
      return phase === 'dusk' ? 'Terminator Dusk' : 'Terminator Dawn';
    case 'spire':
      return 'Spire Uplift';
    case 'cascade':
      return 'Rim Cascade';
    case 'waterfall':
      return 'Waterfall Mist';
    default:
      return 'Calm Air';
  }
}

/** Compact secondary readout for glider soaring, vertical climb, or vacuum state. */
export function formatAloftSubline(detail: RingThermalsHudDetail): string {
  if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return '';
  const r = detail as unknown as Record<string, unknown>;
  const airDensity = optionalClamped(own(r, 'airDensity'), 0, MAX_HUD_MAGNITUDE);
  const effectiveG = optionalClamped(own(r, 'effectiveG'), 0, MAX_HUD_MAGNITUDE);
  const gliding = own(r, 'gliding') === true;
  const airspeedMps = optionalClamped(own(r, 'airspeedMps'), 0, MAX_HUD_MAGNITUDE);
  const climbMps = optionalClamped(own(r, 'climbMps'), -100, 100);

  if (airDensity !== undefined && airDensity <= 0) {
    return effectiveG !== undefined ? `Vacuum · ${effectiveG.toFixed(2)} g` : 'Vacuum · no lift';
  }
  if (gliding) {
    const parts: string[] = ['Gliding'];
    if (airspeedMps !== undefined) {
      parts.push(`${Math.round(airspeedMps)} m/s`);
    }
    if (effectiveG !== undefined) {
      parts.push(`${effectiveG.toFixed(2)} g`);
    }
    return parts.join(' · ');
  }
  if (climbMps !== undefined && Math.abs(climbMps) >= 0.2) {
    const sign = climbMps > 0 ? '+' : '';
    const gPart = effectiveG !== undefined ? ` · ${effectiveG.toFixed(2)} g` : '';
    return `Climb ${sign}${climbMps.toFixed(1)} m/s${gPart}`;
  }
  return '';
}
