// Pure types, normalizers, and telemetry formatters for the No Man's Sky Starship Docking
// Guidance Reticle & Aerial Race Split Timer HUD panel (`packages/ui/src/panels/starship-hud`).
// Layer-6 safe: zero @arcward/sim or @arcward/render imports.

/** CustomEvent name dispatched on `document` to drive the Starship Docking & Race HUD. */
export const STARSHIP_HUD_EVENT = 'arcward:starship-hud';

/** CustomEvent name dispatched on panel mount so controllers can replay state immediately. */
export const STARSHIP_HUD_READY_EVENT = 'arcward:starship-hud-ready';

/** Discrete landing-pad docking guidance phase. */
export type DockingGuidancePhase =
  | 'inactive'
  | 'scanning'
  | 'approach'
  | 'aligned'
  | 'flare'
  | 'docked'
  | 'wave-off';

/** Incoming landing-pad docking approach telemetry. */
export interface StarshipDockingInput {
  readonly phase?: DockingGuidancePhase;
  readonly padLabel?: string;
  readonly padDistanceM?: number;
  readonly lateralOffsetM?: number;
  readonly verticalSlopeErrorM?: number;
  readonly flareAltitudeM?: number;
  readonly alignment01?: number;
  readonly locked?: boolean;
}

/** Incoming aerial race gate split timer telemetry. */
export interface StarshipRaceInput {
  readonly active?: boolean;
  readonly lap?: number;
  readonly totalLaps?: number;
  readonly gate?: number;
  readonly totalGates?: number;
  readonly elapsedMs?: number;
  readonly lastSplitMs?: number;
  readonly ghostDeltaMs?: number | null;
  readonly bestLapMs?: number | null;
  readonly trackLabel?: string;
}

/** Incoming event payload accepted by `STARSHIP_HUD_EVENT`. */
export interface StarshipHudDetail {
  readonly active: boolean;
  readonly visible?: boolean;
  readonly forceShow?: boolean;
  readonly reducedMotion?: boolean;
  readonly docking?: StarshipDockingInput | null;
  readonly race?: StarshipRaceInput | null;
}

export interface NormalizedStarshipDocking {
  readonly active: boolean;
  readonly phase: DockingGuidancePhase;
  readonly padLabel: string;
  readonly padDistanceM: number;
  readonly lateralOffsetM: number;
  readonly verticalSlopeErrorM: number;
  readonly flareAltitudeM: number;
  readonly alignment01: number;
  readonly locked: boolean;
}

export interface NormalizedStarshipRace {
  readonly active: boolean;
  readonly lap: number;
  readonly totalLaps: number;
  readonly gate: number;
  readonly totalGates: number;
  readonly elapsedMs: number;
  readonly lastSplitMs: number;
  readonly ghostDeltaMs: number | null;
  readonly bestLapMs: number | null;
  readonly trackLabel: string;
}

export interface NormalizedStarshipHudDetail {
  readonly active: boolean;
  readonly visible: boolean;
  readonly forceShow: boolean;
  readonly reducedMotion: boolean;
  readonly docking: NormalizedStarshipDocking;
  readonly race: NormalizedStarshipRace;
}

export type DockingTone = 'scan' | 'guide' | 'locked' | 'warn';
export type DeltaTone = 'neutral' | 'ahead' | 'behind';

function cleanZero(v: number): number {
  return v === 0 ? 0 : v;
}

function clampFinite(raw: unknown, lo: number, hi: number, fallback: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return cleanZero(fallback);
  return cleanZero(Math.min(Math.max(raw, lo), hi));
}

function clampInt(raw: unknown, lo: number, hi: number, fallback: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
  return Math.min(Math.max(Math.round(raw), lo), hi);
}

function cleanLabel(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim().slice(0, 28);
  return trimmed.length > 0 ? trimmed : fallback;
}

function parseDockingPhase(raw: unknown): DockingGuidancePhase {
  switch (raw) {
    case 'scanning':
    case 'approach':
    case 'aligned':
    case 'flare':
    case 'docked':
    case 'wave-off':
    case 'inactive':
      return raw;
    default:
      return 'inactive';
  }
}

export function normalizeStarshipHudDetail(raw: unknown): NormalizedStarshipHudDetail | null {
  if (!raw || typeof raw !== 'object') return null;
  const src = raw as Record<string, unknown>;
  if (typeof src.active !== 'boolean') return null;

  const visible = src.visible === undefined ? true : Boolean(src.visible);
  const forceShow = Boolean(src.forceShow);
  const reducedMotion = Boolean(src.reducedMotion);

  const dRaw =
    src.docking && typeof src.docking === 'object'
      ? (src.docking as Record<string, unknown>)
      : null;
  const phase = parseDockingPhase(dRaw?.phase);
  const dockingActive = Boolean(dRaw) && phase !== 'inactive';
  const padDistanceM = clampFinite(dRaw?.padDistanceM, 0, 50_000, 0);
  const lateralOffsetM = clampFinite(dRaw?.lateralOffsetM, -500, 500, 0);
  const verticalSlopeErrorM = clampFinite(dRaw?.verticalSlopeErrorM, -250, 250, 0);
  const flareAltitudeM = clampFinite(dRaw?.flareAltitudeM, 0, 10_000, 0);
  const alignment01 = clampFinite(dRaw?.alignment01, 0, 1, 0);
  const locked = Boolean(dRaw?.locked) || phase === 'docked';

  const rRaw =
    src.race && typeof src.race === 'object' ? (src.race as Record<string, unknown>) : null;
  const raceActive = Boolean(rRaw && (rRaw.active === undefined ? true : rRaw.active));
  const totalLaps = clampInt(rRaw?.totalLaps, 1, 99, 3);
  const lap = clampInt(rRaw?.lap, 1, totalLaps, 1);
  const totalGates = clampInt(rRaw?.totalGates, 1, 999, 12);
  const gate = clampInt(rRaw?.gate, 0, totalGates, 0);
  const elapsedMs = clampFinite(rRaw?.elapsedMs, 0, 86_400_000, 0);
  const lastSplitMs = clampFinite(rRaw?.lastSplitMs, 0, 86_400_000, 0);
  const ghostDeltaMs =
    typeof rRaw?.ghostDeltaMs === 'number' && Number.isFinite(rRaw.ghostDeltaMs)
      ? cleanZero(Math.min(Math.max(rRaw.ghostDeltaMs, -999_999), 999_999))
      : null;
  const bestLapMs =
    typeof rRaw?.bestLapMs === 'number' && Number.isFinite(rRaw.bestLapMs) && rRaw.bestLapMs > 0
      ? cleanZero(Math.min(rRaw.bestLapMs, 86_400_000))
      : null;

  return {
    active: src.active,
    visible,
    forceShow,
    reducedMotion,
    docking: {
      active: dockingActive,
      phase,
      padLabel: cleanLabel(dRaw?.padLabel, 'LANDING PAD'),
      padDistanceM,
      lateralOffsetM,
      verticalSlopeErrorM,
      flareAltitudeM,
      alignment01,
      locked,
    },
    race: {
      active: raceActive,
      lap,
      totalLaps,
      gate,
      totalGates,
      elapsedMs,
      lastSplitMs,
      ghostDeltaMs,
      bestLapMs,
      trackLabel: cleanLabel(rRaw?.trackLabel, 'RING CANYON CIRCUIT'),
    },
  };
}

export function formatDockingLockBadge(
  phase: DockingGuidancePhase,
  locked: boolean,
): { readonly label: string; readonly tone: DockingTone } {
  if (locked || phase === 'docked') return { label: 'DOCKED LOCK', tone: 'locked' };
  switch (phase) {
    case 'flare':
      return { label: 'FLARE CAPTURE', tone: 'locked' };
    case 'aligned':
      return { label: 'GLIDE LOCKED', tone: 'locked' };
    case 'approach':
      return { label: 'GUIDANCE ACTIVE', tone: 'guide' };
    case 'wave-off':
      return { label: 'WAVE OFF', tone: 'warn' };
    default:
      return { label: 'PAD SCANNING', tone: 'scan' };
  }
}

export function formatDockingDistance(distanceM: number): string {
  const safe = clampFinite(distanceM, 0, 50_000, 0);
  return safe >= 1_000 ? `${(safe / 1_000).toFixed(2)} km` : `${Math.round(safe)} m`;
}

export function formatDockingVectors(
  alignment01: number,
  lateralOffsetM: number,
  flareAltitudeM: number,
): {
  readonly alignLine: string;
  readonly flareLine: string;
  readonly pct: number;
} {
  const pct = Math.round(clampFinite(alignment01, 0, 1, 0) * 100);
  const lat = clampFinite(lateralOffsetM, -500, 500, 0);
  const alt = clampFinite(flareAltitudeM, 0, 10_000, 0);
  const dir =
    Math.abs(lat) < 0.35 ? 'CENTER' : lat > 0 ? `+${lat.toFixed(1)}m R` : `${lat.toFixed(1)}m L`;
  return {
    alignLine: `ALIGN ${pct}% · ${dir}`,
    flareLine: `FLARE ${alt.toFixed(1)} m`,
    pct,
  };
}

export function formatRaceClockMs(msIn: number): string {
  const safeMs = Math.round(clampFinite(msIn, 0, 86_400_000, 0));
  const totalSec = Math.floor(safeMs / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  const centis = Math.floor((safeMs % 1000) / 10);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(centis).padStart(2, '0')}`;
}

export function formatGhostDeltaMs(deltaMs: number | null): {
  readonly label: string;
  readonly tone: DeltaTone;
} {
  if (deltaMs === null || !Number.isFinite(deltaMs)) {
    return { label: 'GHOST --', tone: 'neutral' };
  }
  const sec = deltaMs / 1000;
  if (Math.abs(sec) < 0.005) {
    return { label: '0.00s EVEN', tone: 'ahead' };
  }
  if (sec < 0) {
    return { label: `${sec.toFixed(2)}s AHEAD`, tone: 'ahead' };
  }
  return { label: `+${sec.toFixed(2)}s BEHIND`, tone: 'behind' };
}
