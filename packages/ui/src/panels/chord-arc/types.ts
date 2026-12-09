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

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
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
    const pt = raw[i] as Partial<ChordArcPreviewPoint> | null | undefined;
    if (!pt || typeof pt !== 'object') continue;
    if (typeof pt.x !== 'number' || !Number.isFinite(pt.x)) continue;
    if (typeof pt.y !== 'number' || !Number.isFinite(pt.y)) continue;
    out.push({ x: clamp(pt.x, 0, 1), y: clamp(pt.y, 0, 1) });
  }
  return out.length >= 2 ? out : undefined;
}

/**
 * Validates and normalizes an untrusted `CHORD_DRIVE_EVENT` payload.
 * Returns `null` on non-objects; clamps non-finite numeric fields safely.
 */
export function normalizeChordDriveDetail(raw: unknown): ChordDriveHudDetail | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const active = Boolean(r.active);
  const visible = r.visible === undefined ? true : Boolean(r.visible);
  const phase: ChordDrivePhase =
    typeof r.phase === 'string' && VALID_PHASES.has(r.phase)
      ? (r.phase as ChordDrivePhase)
      : 'locked';
  const airSlabTopM = clamp(finiteOr(r.airSlabTopM, 30_000), 1_000, 1_000_000);
  const altitudeM = clamp(finiteOr(r.altitudeM, 0), -100_000, 1e12);
  const aboveAirSlab =
    r.aboveAirSlab === undefined ? altitudeM >= airSlabTopM : Boolean(r.aboveAirSlab);

  const bearingDeg =
    typeof r.bearingDeg === 'number' && Number.isFinite(r.bearingDeg)
      ? ((r.bearingDeg % 360) + 360) % 360
      : undefined;
  const distanceM =
    typeof r.distanceM === 'number' && Number.isFinite(r.distanceM)
      ? Math.max(0, r.distanceM)
      : undefined;
  const apexAltM =
    typeof r.apexAltM === 'number' && Number.isFinite(r.apexAltM)
      ? Math.max(0, r.apexAltM)
      : undefined;
  const etaS =
    typeof r.etaS === 'number' && Number.isFinite(r.etaS) ? Math.max(0, r.etaS) : undefined;
  const effectiveG =
    typeof r.effectiveG === 'number' && Number.isFinite(r.effectiveG)
      ? clamp(r.effectiveG, 0, 20)
      : undefined;
  const peakMach =
    typeof r.peakMach === 'number' && Number.isFinite(r.peakMach)
      ? Math.max(0, r.peakMach)
      : undefined;
  const progress =
    typeof r.progress === 'number' && Number.isFinite(r.progress)
      ? clamp(r.progress, 0, 1)
      : undefined;

  return {
    active,
    visible,
    phase,
    aboveAirSlab,
    altitudeM,
    airSlabTopM,
    targetSector: sanitizeSector(r.targetSector),
    bearingDeg,
    distanceM,
    apexAltM,
    etaS,
    effectiveG,
    peakMach,
    progress,
    previewPoints: sanitizePreviewPoints(r.previewPoints),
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
  if (!Number.isFinite(meters) || meters <= 0) return '0 m';
  if (meters >= 100_000) return `${Math.round(meters / 1_000).toLocaleString('en-US')} km`;
  if (meters >= 1_000) return `${(Math.round(meters / 100) / 10).toFixed(1)} km`;
  return `${Math.round(meters)} m`;
}

export function formatChordAltitude(meters: number): string {
  if (!Number.isFinite(meters) || meters <= 0) return '0.0 km';
  if (meters >= 100_000) return `${Math.round(meters / 1_000).toLocaleString('en-US')} km`;
  return `${(Math.round(meters / 100) / 10).toFixed(1)} km`;
}

export function formatChordEta(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0 s';
  const total = Math.round(seconds);
  if (total < 60) return `${total} s`;
  const mins = Math.floor(total / 60);
  const rem = total % 60;
  return `${mins}m ${String(rem).padStart(2, '0')}s`;
}

export function formatChordBearing(deg: number): string {
  if (!Number.isFinite(deg)) return '—';
  const norm = ((deg % 360) + 360) % 360;
  const rounded = Math.round(norm) % 360;
  const idx = Math.round(norm / 45) % 8;
  return `${String(rounded).padStart(3, '0')}° ${COMPASS_8[idx] ?? 'N'}`;
}

export function formatChordReadinessLine(detail: ChordDriveHudDetail): string {
  if (!detail.aboveAirSlab && (detail.phase === 'locked' || detail.phase === 'standby')) {
    const remainingM = Math.max(0, detail.airSlabTopM - detail.altitudeM);
    return `Climb above air slab: ${formatChordAltitude(remainingM)}`;
  }
  if (detail.phase === 'standby') {
    return 'Above air slab · Aim & press G to lock chord';
  }
  if (detail.phase === 'armed') {
    const target = detail.targetSector ? ` · ${detail.targetSector}` : '';
    return `Chord locked${target} · Press H to launch`;
  }
  if (detail.phase === 'climb') {
    return detail.etaS !== undefined
      ? `Pulse climb · ETA ${formatChordEta(detail.etaS)}`
      : 'Pulse climb active';
  }
  if (detail.phase === 'coast') {
    return detail.etaS !== undefined
      ? `Ballistic coast · ETA ${formatChordEta(detail.etaS)}`
      : 'Ballistic coast';
  }
  if (detail.phase === 'reentry') {
    return detail.etaS !== undefined
      ? `Auto entry-brake · ${formatChordEta(detail.etaS)}`
      : 'Auto entry-brake flare';
  }
  return 'Manual ship control restored';
}

/** Builds a smooth SVG path string inside a `120 × 32` viewBox for the miniature arc preview. */
export function buildChordArcSvgPath(points: readonly ChordArcPreviewPoint[] | undefined): string {
  if (!points || points.length < 2) return '';
  let d = '';
  for (let i = 0; i < points.length; i++) {
    const pt = points[i];
    if (!pt) continue;
    const sx = (4 + pt.x * 112).toFixed(1);
    const sy = (28 - pt.y * 24).toFixed(1);
    d += i === 0 ? `M${sx},${sy}` : ` L${sx},${sy}`;
  }
  return d;
}
