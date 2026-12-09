// Public UI event and plain-data contracts for the dormant Wave M4-A Transit Network
// & Compressed Ride panel (`docs/tasks/ui-transit-overlay.md`, #1322, `?flags=transit`).
// Layer 6 `@arcward/ui`: mirrors `worldgen-transit` (#1262) and `sim-transit` (#1303)
// strictly as plain data with zero `@arcward/worldgen` or `@arcward/sim` imports.

/** Feature flag gating visible fast-travel selector and ride HUD. */
export const TRANSIT_UI_FLAG = 'transit';

/** Dispatched on `document` by the web runtime to hydrate/update transit HUD state. */
export const TRANSIT_RIDE_EVENT = 'arcward:transit-ride';

/** Dispatched synchronously on `document` by the panel on mount for late-mount replay. */
export const TRANSIT_RIDE_READY_EVENT = 'arcward:transit-ride-ready';

/** Dispatched on `document` when the player inspects, boards, repairs, or aborts transit. */
export const TRANSIT_RIDE_ACTION_EVENT = 'arcward:transit-ride-action';

/**
 * Maximum shadow-square band pulse rate rendered in UI gauges (strictly below the
 * WCAG 2.2 AA 3 Hz photosensitive flash threshold, `docs/design/30-accessibility.md`).
 */
export const WCAG_MAX_SHADOW_FLICKER_HZ = 2.5;

export const UI_TRANSIT_STATION_KINDS = [
  'surface-hub',
  'buried-undercroft',
  'rim-terminal',
] as const;

export type UiTransitStationKind = (typeof UI_TRANSIT_STATION_KINDS)[number];

export const UI_TRANSIT_SEGMENT_STATES = ['intact', 'degraded', 'broken'] as const;

export type UiTransitSegmentState = (typeof UI_TRANSIT_SEGMENT_STATES)[number];

export type UiTransitDirection = 'spinward' | 'antispin';

export type UiTransitRidePhase =
  | 'idle'
  | 'boarding'
  | 'tube-cruise'
  | 'rim-ascend'
  | 'rim-cruise'
  | 'arriving';

export const UI_TRANSIT_STATION_KIND_LABELS: Readonly<Record<UiTransitStationKind, string>> = {
  'surface-hub': 'Surface Hub',
  'buried-undercroft': 'Under-Floor Tube',
  'rim-terminal': 'Rim Terminal',
};

export const UI_TRANSIT_SEGMENT_STATE_LABELS: Readonly<Record<UiTransitSegmentState, string>> = {
  intact: 'Intact',
  degraded: 'Degraded',
  broken: 'Broken',
};

export const UI_TRANSIT_PHASE_LABELS: Readonly<Record<UiTransitRidePhase, string>> = {
  idle: 'Standby',
  boarding: 'Boarding Tube',
  'tube-cruise': 'Tube Cruise',
  'rim-ascend': 'Rim Ascent',
  'rim-cruise': 'Rim Transit',
  arriving: 'Arriving',
};

export interface UiTransitStation {
  readonly id: string;
  readonly name: string;
  readonly kind: UiTransitStationKind;
  readonly lineIds: readonly number[];
  readonly unlocked: boolean;
  readonly accessibleFromSurface: boolean;
  readonly distanceKm: number;
  readonly direction: UiTransitDirection;
  readonly segmentState: UiTransitSegmentState;
  readonly estimatedRideS: number;
  readonly brokenHops: number;
}

export interface UiTransitRoutePreview {
  readonly fromId: string;
  readonly toId: string;
  readonly direction: UiTransitDirection;
  readonly distanceKm: number;
  readonly compressedRideS: number;
  readonly brokenHops: number;
  readonly rimTerminal: boolean;
  readonly segmentStates: readonly UiTransitSegmentState[];
}

export interface UiTransitActiveRide {
  readonly phase: UiTransitRidePhase;
  readonly fromName: string;
  readonly toName: string;
  readonly direction: UiTransitDirection;
  readonly progress: number;
  readonly remainingS: number;
  readonly totalDurationS: number;
  readonly speedKms: number;
  readonly effectiveG: number;
  readonly rimWeightless: boolean;
  readonly shadowBandCount: number;
  readonly shadowFlickerPhase: number;
  readonly shadowFlickerHz: number;
}

export interface TransitRidePanelDetail {
  readonly active: boolean;
  readonly openDialog?: boolean;
  readonly reducedMotion?: boolean;
  readonly currentStationId?: string;
  readonly currentStationName?: string;
  readonly stations?: readonly UiTransitStation[];
  readonly routePreview?: UiTransitRoutePreview | null;
  readonly ride?: UiTransitActiveRide | null;
  readonly statusMessage?: string;
}

export type TransitRideActionDetail =
  | { readonly action: 'select-station'; readonly stationId: string }
  | {
      readonly action: 'board-route';
      readonly fromId: string;
      readonly toId: string;
      readonly direction: UiTransitDirection;
    }
  | { readonly action: 'abort-ride' }
  | { readonly action: 'repair-segment'; readonly fromId: string; readonly toId: string }
  | { readonly action: 'open-selector' }
  | { readonly action: 'close-selector' };

const VALID_KINDS = new Set<string>(UI_TRANSIT_STATION_KINDS);
const VALID_SEGMENTS = new Set<string>(UI_TRANSIT_SEGMENT_STATES);
const VALID_PHASES = new Set<string>([
  'idle',
  'boarding',
  'tube-cruise',
  'rim-ascend',
  'rim-cruise',
  'arriving',
]);

function clamp(v: number, lo: number, hi: number): number {
  const c = Math.max(lo, Math.min(hi, v));
  return c === 0 ? 0 : c;
}

/** True only for plain non-array objects (rejects `null`, primitives, and arrays). */
function isRecord(raw: unknown): raw is Record<string, unknown> {
  return typeof raw === 'object' && raw !== null && !Array.isArray(raw);
}

/**
 * Shallow own-key view of an untrusted record: inherited prototype keys read as
 * `undefined`, so `{}` never exposes `toString`/`constructor`/`__proto__` values.
 */
function ownView(raw: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = Object.create(null);
  for (const key of Object.keys(raw)) out[key] = raw[key];
  return out;
}

/** Finite non-negative number (`-0` normalized to `0`), else `fallback`. */
function finiteNonNeg(raw: unknown, fallback: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
  const c = Math.max(0, raw);
  return c === 0 ? 0 : c;
}

/** Finite non-negative integer (rounded, `-0` normalized to `0`), else `0`. */
function finiteCount(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return 0;
  const c = Math.max(0, Math.round(raw));
  return c === 0 ? 0 : c;
}

/**
 * Clamp shadow-square band pulse rate strictly below the WCAG 3 Hz photosensitive
 * flash threshold (`<= 2.5 Hz`), returning `0` when `prefers-reduced-motion` is active.
 */
export function clampShadowFlickerHz(hz: number, reducedMotion: boolean): number {
  if (reducedMotion || typeof hz !== 'number' || !Number.isFinite(hz)) return 0;
  return clamp(hz, 0, WCAG_MAX_SHADOW_FLICKER_HZ);
}

/** Format transit arc distance in `m` below 1 km or grouped `km` cleanly. */
export function formatTransitDistanceKm(distanceKm: number): string {
  if (typeof distanceKm !== 'number' || !Number.isFinite(distanceKm) || distanceKm <= 0) {
    return '0 km';
  }
  if (distanceKm < 1 && distanceKm > 0) {
    return `${Math.round(distanceKm * 1000).toLocaleString('en-US')} m`;
  }
  return `${Math.round(distanceKm).toLocaleString('en-US')} km`;
}

/** Format compressed ride duration in whole seconds cleanly. */
export function formatTransitDurationS(seconds: number): string {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) return '0 s';
  return `${Math.max(1, Math.round(seconds))} s`;
}

function sanitizeStation(raw: unknown): UiTransitStation | null {
  if (!isRecord(raw)) return null;
  const s = ownView(raw);
  if (typeof s.id !== 'string' || !s.id) return null;
  if (typeof s.kind !== 'string' || !VALID_KINDS.has(s.kind)) return null;
  const seg =
    typeof s.segmentState === 'string' && VALID_SEGMENTS.has(s.segmentState)
      ? (s.segmentState as UiTransitSegmentState)
      : 'intact';
  const dir: UiTransitDirection = s.direction === 'antispin' ? 'antispin' : 'spinward';
  const lineIds = Array.isArray(s.lineIds)
    ? s.lineIds
        .filter((n): n is number => typeof n === 'number' && Number.isFinite(n))
        .map((n) => (n === 0 ? 0 : n))
    : [];
  return {
    id: s.id,
    name: typeof s.name === 'string' && s.name ? s.name : s.id,
    kind: s.kind as UiTransitStationKind,
    lineIds,
    unlocked: Boolean(s.unlocked),
    accessibleFromSurface: s.accessibleFromSurface !== false,
    distanceKm: finiteNonNeg(s.distanceKm, 0),
    direction: dir,
    segmentState: seg,
    estimatedRideS: finiteNonNeg(s.estimatedRideS, 0),
    brokenHops: finiteCount(s.brokenHops),
  };
}

function sanitizeRoutePreview(raw: unknown): UiTransitRoutePreview | null {
  if (!isRecord(raw)) return null;
  const r = ownView(raw);
  if (typeof r.fromId !== 'string' || !r.fromId || typeof r.toId !== 'string' || !r.toId) {
    return null;
  }
  const rawStates = Array.isArray(r.segmentStates) ? r.segmentStates : [];
  const segmentStates = rawStates.filter(
    (st): st is UiTransitSegmentState => typeof st === 'string' && VALID_SEGMENTS.has(st),
  );
  return {
    fromId: r.fromId,
    toId: r.toId,
    direction: r.direction === 'antispin' ? 'antispin' : 'spinward',
    distanceKm: finiteNonNeg(r.distanceKm, 0),
    compressedRideS: finiteNonNeg(r.compressedRideS, 0),
    brokenHops: finiteCount(r.brokenHops),
    rimTerminal: Boolean(r.rimTerminal),
    segmentStates: segmentStates.length > 0 ? segmentStates : ['intact'],
  };
}

function sanitizeActiveRide(raw: unknown, reducedMotion: boolean): UiTransitActiveRide | null {
  if (!isRecord(raw)) return null;
  const r = ownView(raw);
  const phase =
    typeof r.phase === 'string' && VALID_PHASES.has(r.phase)
      ? (r.phase as UiTransitRidePhase)
      : 'idle';
  if (phase === 'idle') return null;
  const effectiveG = finiteNonNeg(r.effectiveG, 1);
  return {
    phase,
    fromName: typeof r.fromName === 'string' && r.fromName ? r.fromName : 'Origin',
    toName: typeof r.toName === 'string' && r.toName ? r.toName : 'Destination',
    direction: r.direction === 'antispin' ? 'antispin' : 'spinward',
    progress:
      typeof r.progress === 'number' && Number.isFinite(r.progress) ? clamp(r.progress, 0, 1) : 0,
    remainingS: finiteNonNeg(r.remainingS, 0),
    totalDurationS:
      typeof r.totalDurationS === 'number' && Number.isFinite(r.totalDurationS)
        ? Math.max(1, r.totalDurationS)
        : 8,
    speedKms: finiteNonNeg(r.speedKms, 0),
    effectiveG,
    rimWeightless: Boolean(r.rimWeightless) || effectiveG <= 0.05,
    shadowBandCount: finiteCount(r.shadowBandCount),
    shadowFlickerPhase:
      typeof r.shadowFlickerPhase === 'number' && Number.isFinite(r.shadowFlickerPhase)
        ? clamp(r.shadowFlickerPhase, 0, 1)
        : 0,
    shadowFlickerHz: clampShadowFlickerHz(
      typeof r.shadowFlickerHz === 'number' ? r.shadowFlickerHz : 0,
      reducedMotion,
    ),
  };
}

/** Validate and normalize an incoming `TRANSIT_RIDE_EVENT` payload cleanly. */
export function normalizeTransitRideDetail(raw: unknown): TransitRidePanelDetail | null {
  if (!isRecord(raw)) return null;
  const d = ownView(raw);
  const reducedMotion = Boolean(d.reducedMotion);
  const rawStations = Array.isArray(d.stations) ? d.stations : [];
  const stations: UiTransitStation[] = [];
  for (const s of rawStations) {
    const clean = sanitizeStation(s);
    if (clean) stations.push(clean);
  }
  return {
    active: Boolean(d.active),
    openDialog: typeof d.openDialog === 'boolean' ? d.openDialog : undefined,
    reducedMotion,
    currentStationId: typeof d.currentStationId === 'string' ? d.currentStationId : undefined,
    currentStationName: typeof d.currentStationName === 'string' ? d.currentStationName : undefined,
    stations,
    routePreview: sanitizeRoutePreview(d.routePreview),
    ride: sanitizeActiveRide(d.ride, reducedMotion),
    statusMessage: typeof d.statusMessage === 'string' ? d.statusMessage : undefined,
  };
}
