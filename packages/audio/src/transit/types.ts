// Shared types, snapshot adapters, and WCAG caption formatters for Wave M4-A
// compressed maglev transit acoustics (`packages/audio/src/transit/types.ts`, #1598).
import { clamp01, clampFinite } from '../soundscape/dsp.ts';

/** Feature flag enabling opt-in Wave M4-A transit audio (`?flags=transit`). */
export const AUDIO_TRANSIT_FLAG = 'transit';

/** Real CPU budget target per 128-frame stereo audio quantum in milliseconds. */
export const BUDGET_TRANSIT_AUDIO_BLOCK_MS = 0.25;

/** Custom DOM/telemetry event name for transit directional WCAG captions. */
export const TRANSIT_AUDIO_CUE_EVENT = 'arcward:audio-transit-cue';

/** Air density threshold at or below which vacuum enforces strict silence. */
export const TRANSIT_VACUUM_AIR_DENSITY = 0.005;

export const TRANSIT_CUE_KINDS = [
  'departure-chime',
  'arrival-chime',
  'tunnel-entry',
  'rim-express',
  'station-beacon',
] as const;

export type TransitAudioCueKind = (typeof TRANSIT_CUE_KINDS)[number];

export const TRANSIT_STATION_AUDIO_KINDS = [
  'surface-halt',
  'undercroft-vault',
  'rim-wall-terminal',
] as const;

export type TransitStationAudioKind = (typeof TRANSIT_STATION_AUDIO_KINDS)[number];

export type TransitDirectionPan = 'left' | 'center' | 'right';

export interface TransitAudioParams {
  /** Whether the transit audio bed is enabled. False silences continuous bed layers. */
  active: boolean;
  /** True when the player is actively riding a maglev hop. */
  riding: boolean;
  /** Normalized transit ride speed in `[0, 1]`. */
  speedNormalized: number;
  /** Exposed high-viaduct crosswind slipstream mix in `[0, 1]`. */
  viaductExposure: number;
  /** Subsurface/undercroft tunnel early-reflection & lowpass mix in `[0, 1]`. */
  tunnelMix: number;
  /** High-velocity Rim Express harmonic shimmer mix in `[0, 1]`. */
  rimExpress: number;
  /** Directional pan across stereo field in `[-1, 1]` (`-` anti-spinward, `+` spinward). */
  directionPan: number;
  /** Atmospheric density (`<= 0.005` enforces exact vacuum silence). */
  airDensity: number;
  /** Collapses stereo output identically across L/R when enabled. */
  mono: boolean;
}

export interface TransitAudioCueEvent {
  readonly kind: TransitAudioCueKind;
  readonly pan: number;
  readonly intensity: number;
  readonly direction: TransitDirectionPan;
  readonly stationKind?: TransitStationAudioKind;
  readonly caption: string;
}

export interface TransitSnapshotAudioInput {
  readonly enabled?: boolean;
  readonly nearestDistanceM?: number;
  readonly nearestStation?: { readonly kind?: string } | null;
  readonly airDensity?: number;
  readonly mono?: boolean;
  readonly ride?: {
    readonly phase?: 'idle' | 'riding' | string;
    readonly direction?: 'spinward' | 'anti-spinward' | 'cross-ring' | string;
    readonly isRimExpress?: boolean;
    readonly physicalSpeedMps?: number;
    readonly visualSpeedMps?: number;
    readonly altitudeM?: number;
  } | null;
}

export const DEFAULT_TRANSIT_AUDIO_PARAMS: Readonly<TransitAudioParams> = {
  active: false,
  riding: false,
  speedNormalized: 0,
  viaductExposure: 0,
  tunnelMix: 0,
  rimExpress: 0,
  directionPan: 0,
  airDensity: 1,
  mono: false,
};

export function emptyTransitAudioParams(): TransitAudioParams {
  return { ...DEFAULT_TRANSIT_AUDIO_PARAMS };
}

export function sanitizeTransitAudioParams(
  src: Readonly<Partial<TransitAudioParams>> | null | undefined,
  out: TransitAudioParams = emptyTransitAudioParams(),
): TransitAudioParams {
  const s = src && typeof src === 'object' ? src : DEFAULT_TRANSIT_AUDIO_PARAMS;
  out.active = Boolean(s.active);
  out.riding = Boolean(s.riding);
  out.speedNormalized = clamp01(s.speedNormalized ?? 0);
  out.viaductExposure = clamp01(s.viaductExposure ?? 0);
  out.tunnelMix = clamp01(s.tunnelMix ?? 0);
  out.rimExpress = clamp01(s.rimExpress ?? 0);
  out.directionPan = clampFinite(s.directionPan, -1, 1, 0);
  out.airDensity = clampFinite(s.airDensity, 0, 1.5, 1);
  out.mono = Boolean(s.mono);
  return out;
}

export function mergeTransitAudioParams(
  target: TransitAudioParams,
  patch: Readonly<Partial<TransitAudioParams>> | null | undefined,
): void {
  if (!patch || typeof patch !== 'object') return;
  if (patch.active !== undefined) target.active = Boolean(patch.active);
  if (patch.riding !== undefined) target.riding = Boolean(patch.riding);
  if (patch.speedNormalized !== undefined) target.speedNormalized = clamp01(patch.speedNormalized);
  if (patch.viaductExposure !== undefined) target.viaductExposure = clamp01(patch.viaductExposure);
  if (patch.tunnelMix !== undefined) target.tunnelMix = clamp01(patch.tunnelMix);
  if (patch.rimExpress !== undefined) target.rimExpress = clamp01(patch.rimExpress);
  if (patch.directionPan !== undefined)
    target.directionPan = clampFinite(patch.directionPan, -1, 1, 0);
  if (patch.airDensity !== undefined) target.airDensity = clampFinite(patch.airDensity, 0, 1.5, 1);
  if (patch.mono !== undefined) target.mono = Boolean(patch.mono);
}

export function isTransitCueKind(v: unknown): v is TransitAudioCueKind {
  return (
    v === 'departure-chime' ||
    v === 'arrival-chime' ||
    v === 'tunnel-entry' ||
    v === 'rim-express' ||
    v === 'station-beacon'
  );
}

export function isTransitStationAudioKind(v: unknown): v is TransitStationAudioKind {
  return v === 'surface-halt' || v === 'undercroft-vault' || v === 'rim-wall-terminal';
}

/**
 * Maps a Wave M4-A `sim/transit` state snapshot into smoothed audio parameters
 * without creating any cross-package runtime import.
 */
export function transitParamsFromSnapshot(
  snapshot: Readonly<TransitSnapshotAudioInput>,
  out: TransitAudioParams = emptyTransitAudioParams(),
): TransitAudioParams {
  const enabled = Boolean(snapshot.enabled);
  const ride = snapshot.ride ?? null;
  const riding = enabled && ride?.phase === 'riding';

  const rawSpeed = Number.isFinite(ride?.visualSpeedMps)
    ? (ride?.visualSpeedMps ?? 0)
    : Number.isFinite(ride?.physicalSpeedMps)
      ? (ride?.physicalSpeedMps ?? 0)
      : 0;
  // Compressed rides sweep ~120 m/s to ~30,000+ m/s; compress softly via log/ratio.
  const speedNormalized = riding
    ? clamp01(Math.log1p(Math.max(0, rawSpeed)) / Math.log1p(25_000))
    : 0;

  const alt = Number.isFinite(ride?.altitudeM) ? (ride?.altitudeM ?? 0) : 0;
  const stationKind = snapshot.nearestStation?.kind;
  const undercroft = riding ? alt < -3 : stationKind === 'undercroft-vault';
  const tunnelMix = riding ? clamp01(alt < -2 ? (-alt - 2) / 14 : 0) : undercroft ? 0.45 : 0;
  const viaductExposure = riding ? clamp01((alt > 6 ? (alt - 6) / 60 : 0.25) * (1 - tunnelMix)) : 0;
  const rimExpress = riding && ride?.isRimExpress ? clamp01(0.45 + speedNormalized * 0.55) : 0;

  let directionPan = 0;
  if (riding) {
    if (ride?.direction === 'spinward') directionPan = 0.35;
    else if (ride?.direction === 'anti-spinward') directionPan = -0.35;
  }

  out.active = enabled;
  out.riding = riding;
  out.speedNormalized = speedNormalized;
  out.viaductExposure = viaductExposure;
  out.tunnelMix = tunnelMix;
  out.rimExpress = rimExpress;
  out.directionPan = directionPan;
  out.airDensity = clampFinite(snapshot.airDensity, 0, 1.5, 1);
  out.mono = Boolean(snapshot.mono);
  return out;
}

function panToDirection(pan: number): TransitDirectionPan {
  if (pan <= -0.2) return 'left';
  if (pan >= 0.2) return 'right';
  return 'center';
}

const CUE_LABELS: Record<TransitAudioCueKind, string> = {
  'departure-chime': 'Maglev carriage departing',
  'arrival-chime': 'Arrived at transit station',
  'tunnel-entry': 'Entering stone tunnel resonance',
  'rim-express': 'Rim express high-speed lock',
  'station-beacon': 'Transit station chime nearby',
};

const STATION_LABELS: Record<TransitStationAudioKind, string> = {
  'surface-halt': 'Surface Halt',
  'undercroft-vault': 'Undercroft Vault',
  'rim-wall-terminal': 'Rim-Wall Terminal',
};

export function formatTransitCue(
  kind: TransitAudioCueKind,
  pan = 0,
  intensity = 0.85,
  stationKind?: TransitStationAudioKind,
): TransitAudioCueEvent {
  const clampedPan = clampFinite(pan, -1, 1, 0);
  const clampedIntensity = clamp01(intensity);
  const direction = panToDirection(clampedPan);
  const safeKind: TransitAudioCueKind = isTransitCueKind(kind) ? kind : 'station-beacon';
  const safeStation = isTransitStationAudioKind(stationKind) ? stationKind : undefined;
  const base = CUE_LABELS[safeKind];
  const stationSuffix = safeStation ? ` — ${STATION_LABELS[safeStation]}` : '';
  const dirSuffix = direction === 'center' ? '' : ` (${direction})`;
  return {
    kind: safeKind,
    pan: clampedPan,
    intensity: clampedIntensity,
    direction,
    ...(safeStation ? { stationKind: safeStation } : {}),
    caption: `${base}${stationSuffix}${dirSuffix}`,
  };
}
