// Event contract, pure formatting, and sanitization helpers for the dormant
// Tier 4 Sub-Orbital Chord Drive HUD preview pill (`?flags=chord-drive`, #331).
// Strictly zero `@arcward/sim`, `@arcward/light`, or `@arcward/worldgen` imports.

/** Dispatched on `document` by `apps/web/src/chord-drive/boot.ts` when `?flags=chord-drive` is active. */
export const CHORD_DRIVE_EVENT = 'arcward:chord-drive';

/**
 * Dispatched synchronously on `document` by the chord-arc panel once mounted so
 * `boot.ts` immediately replays the latest snapshot even on async panel mounts.
 */
export const CHORD_DRIVE_READY_EVENT = 'arcward:chord-drive-ready';

/** Dispatched on `document` by panel buttons when the user requests target/engage/abort. */
export const CHORD_DRIVE_ACTION_EVENT = 'arcward:chord-drive-action';

export type ChordDrivePhase =
  | 'locked'
  | 'standby'
  | 'armed'
  | 'climb'
  | 'coast'
  | 'reentry'
  | 'abort';

export type ChordDriveAction = 'target' | 'engage' | 'abort';

export interface ChordDriveActionDetail {
  readonly action: ChordDriveAction;
}

/** Normalized `[0..1] x [0..1]` trajectory point for the inline chord-arc preview curve. */
export interface ChordArcPreviewPoint {
  readonly x: number;
  readonly y: number;
}

export interface ChordDriveHudDetail {
  /** True while `?flags=chord-drive` is running; false returns the panel to dormant hidden state. */
  readonly active: boolean;
  /** Optional user visibility toggle; defaults to `true` when `active` is true. */
  readonly visible?: boolean;
  readonly phase: ChordDrivePhase;
  /** True when the personal ship is above `craftAirThicknessM(ring)` (`airSlabTopM`). */
  readonly aboveAirSlab: boolean;
  /** Current ship altitude above datum in metres. */
  readonly altitudeM: number;
  /** Atmospheric slab ceiling in metres (`30,000 m` at `1 g`). */
  readonly airSlabTopM: number;
  /** Optional target sector label (e.g. `basne-gen`). */
  readonly targetSector?: string;
  /** Optional target bearing in degrees `[0, 360)`. */
  readonly bearingDeg?: number;
  /** Optional planned circumferential arc distance in metres. */
  readonly distanceM?: number;
  /** Optional peak radial-inward apex altitude in metres. */
  readonly apexAltM?: number;
  /** Optional planned or remaining flight duration in seconds. */
  readonly etaS?: number;
  /** Apparent rotating-frame gravity in Earth `g` (`<= 0.05 g` = weightless chord). */
  readonly effectiveG?: number;
  /** Optional peak Mach approximation. */
  readonly peakMach?: number;
  /** Normalized flight progress `[0, 1]` during `climb` / `coast` / `reentry`. */
  readonly progress?: number;
  /** Optional 2..32 normalized arc points (`x, y` in `[0, 1]`) for miniature SVG arc preview. */
  readonly previewPoints?: readonly ChordArcPreviewPoint[];
}

export const WEIGHTLESS_CHORD_G_THRESHOLD = 0.05;
export const MAX_CHORD_PREVIEW_POINTS = 32;

const VALID_PHASES = new Set<string>([
  'locked',
  'standby',
  'armed',
  'climb',
  'coast',
  'reentry',
  'abort',
]);

export const CHORD_PHASE_LABELS: Readonly<Record<ChordDrivePhase, string>> = {
  locked: 'In Atmosphere',
  standby: 'Chord Ready',
  armed: 'Chord Armed',
  climb: 'Pulse Climb',
  coast: 'Ballistic Coast',
  reentry: 'Entry Flare',
  abort: 'Manual Handoff',
};

const COMPASS_8 = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;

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

function finiteNonNegative(v: unknown): number | undefined {
  if (typeof v !== 'number' || !Number.isFinite(v)) return undefined;
  return v > 0 ? v : 0;
}

function sanitizeSector(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 32) return undefined;
  return /^[a-z0-9-]+$/i.test(trimmed) ? trimmed : undefined;
}

function sanitizePreviewPoints(raw: unknown): readonly ChordArcPreviewPoint[] | undefined {
  if (!Array.isArray(raw) || raw.length < 2) return undefined;
  const out: ChordArcPreviewPoint[] = [];
  const cap = Math.min(raw.length, MAX_CHORD_PREVIEW_POINTS);
  for (let i = 0; i < cap; i++) {
    const pt = raw[i] as unknown;
    if (!pt || typeof pt !== 'object' || Array.isArray(pt)) continue;
    const x = own(pt as Record<string, unknown>, 'x');
    const y = own(pt as Record<string, unknown>, 'y');
    if (typeof x !== 'number' || !Number.isFinite(x)) continue;
    if (typeof y !== 'number' || !Number.isFinite(y)) continue;
    out.push({ x: clamp(x, 0, 1), y: clamp(y, 0, 1) });
  }
  return out.length >= 2 ? out : undefined;
}

/**
 * Validates and normalizes an untrusted `CHORD_DRIVE_EVENT` payload.
 * Returns `null` on non-objects; clamps non-finite numeric fields safely.
 */
export function normalizeChordDriveDetail(raw: unknown): ChordDriveHudDetail | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const active = Boolean(own(r, 'active'));
  const rawVisible = own(r, 'visible');
  const visible = rawVisible === undefined ? true : Boolean(rawVisible);
  const rawPhase = own(r, 'phase');
  const phase: ChordDrivePhase =
    typeof rawPhase === 'string' && VALID_PHASES.has(rawPhase)
      ? (rawPhase as ChordDrivePhase)
      : 'locked';
  const airSlabTopM = clamp(finiteOr(own(r, 'airSlabTopM'), 30_000), 1_000, 1_000_000);
  const altitudeM = clamp(finiteOr(own(r, 'altitudeM'), 0), -100_000, 1e12);
  const rawAbove = own(r, 'aboveAirSlab');
  const aboveAirSlab = rawAbove === undefined ? altitudeM >= airSlabTopM : Boolean(rawAbove);

  const rawBearing = own(r, 'bearingDeg');
  let bearingDeg: number | undefined;
  if (typeof rawBearing === 'number' && Number.isFinite(rawBearing)) {
    const wrapped = ((rawBearing % 360) + 360) % 360;
    // A tiny negative bearing can round up to exactly 360 after wrapping.
    bearingDeg = wrapped >= 360 || wrapped === 0 ? 0 : wrapped;
  }
  const distanceM = finiteNonNegative(own(r, 'distanceM'));
  const apexAltM = finiteNonNegative(own(r, 'apexAltM'));
  const etaS = finiteNonNegative(own(r, 'etaS'));
  const rawG = own(r, 'effectiveG');
  const effectiveG =
    typeof rawG === 'number' && Number.isFinite(rawG) ? clamp(rawG, 0, 20) : undefined;
  const peakMach = finiteNonNegative(own(r, 'peakMach'));
  const rawProgress = own(r, 'progress');
  const progress =
    typeof rawProgress === 'number' && Number.isFinite(rawProgress)
      ? clamp(rawProgress, 0, 1)
      : undefined;

  return {
    active,
    visible,
    phase,
    aboveAirSlab,
    altitudeM,
    airSlabTopM,
    targetSector: sanitizeSector(own(r, 'targetSector')),
    bearingDeg,
    distanceM,
    apexAltM,
    etaS,
    effectiveG,
    peakMach,
    progress,
    previewPoints: sanitizePreviewPoints(own(r, 'previewPoints')),
  };
}

export function isWeightlessChord(effectiveG: number | undefined): boolean {
  return (
    typeof effectiveG === 'number' &&
    Number.isFinite(effectiveG) &&
    effectiveG <= WEIGHTLESS_CHORD_G_THRESHOLD
  );
}

export function formatChordDistance(meters: number): string {
  if (typeof meters !== 'number' || !Number.isFinite(meters) || meters <= 0) return '0 m';
  if (meters >= 100_000) return `${Math.round(meters / 1_000).toLocaleString('en-US')} km`;
  const roundedMeters = Math.round(meters);
  if (roundedMeters >= 1_000) {
    const tenths = Math.round(meters / 100) / 10;
    if (tenths >= 100) return `${Math.round(tenths).toLocaleString('en-US')} km`;
    return `${tenths.toFixed(1)} km`;
  }
  return `${roundedMeters} m`;
}

export function formatChordAltitude(meters: number): string {
  if (typeof meters !== 'number' || !Number.isFinite(meters) || meters <= 0) return '0.0 km';
  if (meters >= 100_000) return `${Math.round(meters / 1_000).toLocaleString('en-US')} km`;
  const tenths = Math.round(meters / 100) / 10;
  if (tenths >= 100) return `${Math.round(tenths).toLocaleString('en-US')} km`;
  return `${tenths.toFixed(1)} km`;
}

export function formatChordEta(seconds: number): string {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) return '0 s';
  const total = Math.round(seconds);
  if (total < 60) return `${total} s`;
  const mins = Math.floor(total / 60);
  const rem = total % 60;
  return `${mins}m ${String(rem).padStart(2, '0')}s`;
}

export function formatChordBearing(deg: number): string {
  if (typeof deg !== 'number' || !Number.isFinite(deg)) return '—';
  const norm = ((deg % 360) + 360) % 360;
  const rounded = Math.round(norm) % 360;
  const idx = Math.round(norm / 45) % 8;
  return `${String(rounded).padStart(3, '0')}° ${COMPASS_8[idx] ?? 'N'}`;
}

export function formatChordReadinessLine(detail: ChordDriveHudDetail): string {
  if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return 'Chord drive offline';
  const r = detail as unknown as Record<string, unknown>;
  const rawPhase = own(r, 'phase');
  const phase: ChordDrivePhase =
    typeof rawPhase === 'string' && VALID_PHASES.has(rawPhase)
      ? (rawPhase as ChordDrivePhase)
      : 'locked';
  const airSlabTopM = clamp(finiteOr(own(r, 'airSlabTopM'), 30_000), 1_000, 1_000_000);
  const altitudeM = clamp(finiteOr(own(r, 'altitudeM'), 0), -100_000, 1e12);
  const rawAbove = own(r, 'aboveAirSlab');
  const aboveAirSlab = rawAbove === undefined ? altitudeM >= airSlabTopM : Boolean(rawAbove);
  const etaS = finiteNonNegative(own(r, 'etaS'));
  const targetSector = sanitizeSector(own(r, 'targetSector'));

  if (!aboveAirSlab && (phase === 'locked' || phase === 'standby')) {
    const remainingM = Math.max(0, airSlabTopM - altitudeM);
    return `Climb above air slab: ${formatChordAltitude(remainingM)}`;
  }
  if (phase === 'standby') {
    return 'Above air slab · Aim & press G to lock chord';
  }
  if (phase === 'armed') {
    const target = targetSector ? ` · ${targetSector}` : '';
    return `Chord locked${target} · Press H to launch`;
  }
  if (phase === 'climb') {
    return etaS !== undefined ? `Pulse climb · ETA ${formatChordEta(etaS)}` : 'Pulse climb active';
  }
  if (phase === 'coast') {
    return etaS !== undefined ? `Ballistic coast · ETA ${formatChordEta(etaS)}` : 'Ballistic coast';
  }
  if (phase === 'reentry') {
    return etaS !== undefined
      ? `Auto entry-brake · ${formatChordEta(etaS)}`
      : 'Auto entry-brake flare';
  }
  return 'Manual ship control restored';
}

/** Builds a smooth SVG path string inside a `120 × 32` viewBox for the miniature arc preview. */
export function buildChordArcSvgPath(points: readonly ChordArcPreviewPoint[] | undefined): string {
  if (!Array.isArray(points) || points.length < 2) return '';
  let d = '';
  let drawn = 0;
  const cap = Math.min(points.length, MAX_CHORD_PREVIEW_POINTS);
  for (let i = 0; i < cap; i++) {
    const pt = points[i] as unknown;
    if (!pt || typeof pt !== 'object' || Array.isArray(pt)) continue;
    const x = own(pt as Record<string, unknown>, 'x');
    const y = own(pt as Record<string, unknown>, 'y');
    // Skip non-finite points so the path never contains "NaN" and always starts with M.
    if (typeof x !== 'number' || !Number.isFinite(x)) continue;
    if (typeof y !== 'number' || !Number.isFinite(y)) continue;
    const sx = (4 + clamp(x, 0, 1) * 112).toFixed(1);
    const sy = (28 - clamp(y, 0, 1) * 24).toFixed(1);
    d += drawn === 0 ? `M${sx},${sy}` : ` L${sx},${sy}`;
    drawn++;
  }
  return drawn >= 2 ? d : '';
}
