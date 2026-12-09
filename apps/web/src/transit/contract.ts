// Local plain-data contract and kinematics helpers for `?flags=transit` (`#1355`),
// matching `worldgen-transit` (#1262), `sim-transit` (#1303 / PR #1327), and
// `ui-transit-overlay` (#1322 / PR #1328). Temporary mirrors of the `#1327`/`#1328`
// constants/types will be swapped to direct workspace imports once those PRs land.
import { deltaPosS, fromAbsS, type RingPos, type RingSpec } from '@arcward/core';
import type { TransitRoute, TransitSegmentState, TransitStation } from '@arcward/worldgen';

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/** Feature flag gating visible fast-travel selector, ride telemetry, and speed-line pass. */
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

/** Smoothed flicker cap when `prefers-reduced-motion` is enabled, Hz. */
export const REDUCED_MOTION_FLICKER_HZ = 1.5;

/** Compressed ride duration clamp bounds matching `docs/design/13-fast-travel.md`, seconds. */
export const MIN_COMPRESSED_RIDE_S = 8;
export const MAX_COMPRESSED_RIDE_S = 22;

/** Proximity discovery radii by station type (`sim-transit`, #1303), metres. */
export const SURFACE_DISCOVER_RADIUS_M = 140;
export const UNDERCROFT_DISCOVER_RADIUS_M = 16;
export const RIM_DISCOVER_RADIUS_M = 180;

/** Default landing eye height above station ground on arrival, metres. */
export const TRANSIT_DEFAULT_EYE_HEIGHT_M = 1.7;

export type UiTransitStationKind = 'surface-hub' | 'buried-undercroft' | 'rim-terminal';
export type UiTransitSegmentState = TransitSegmentState;
export type UiTransitDirection = 'spinward' | 'antispin';
export type UiTransitRidePhase =
  | 'idle'
  | 'boarding'
  | 'tube-cruise'
  | 'rim-ascend'
  | 'rim-cruise'
  | 'arriving';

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

/** Canonical undirected key identifying one segment between two stations. */
export function transitSegmentKey(fromId: string, toId: string): string {
  return fromId <= toId ? `${fromId}->${toId}` : `${toId}->${fromId}`;
}

/**
 * Clamp shadow-square band pulse rate strictly below the WCAG 2.2 AA `3 Hz` flash
 * threshold (`<= 2.5 Hz`), returning `0` when `prefers-reduced-motion` is enabled.
 */
export function clampShadowFlickerHz(hz: number, reducedMotion: boolean): number {
  if (reducedMotion || !Number.isFinite(hz) || hz <= 0) return 0;
  return clamp(hz, 0, WCAG_MAX_SHADOW_FLICKER_HZ);
}

/** Formats a deterministic human-readable name for a ring transit station. */
export function formatStationName(spec: RingSpec, station: TransitStation): string {
  const sKm = Math.round(
    ((station.surfacePos.ts0 * 64 + station.surfacePos.s) / 1000) % (spec.circumferenceM / 1000),
  );
  const tag = (Math.abs(station.nameSeed) >>> 0)
    .toString(36)
    .toUpperCase()
    .slice(0, 3)
    .padStart(2, '0');
  if (station.kind === 'rim-terminal') {
    const side = station.surfacePos.u >= 0 ? 'North Rim' : 'South Rim';
    return `${side} Terminal ${tag} (${sKm} km)`;
  }
  if (station.kind === 'buried-undercroft') {
    return `Undercroft Vault ${tag} (${sKm} km)`;
  }
  return `Surface Hub ${tag} (${sKm} km)`;
}

/** Shortest circumferential transit travel direction along the ring (`spinward` vs `antispin`). */
export function computeTransitDirection(
  spec: RingSpec,
  fromPos: Readonly<RingPos>,
  toPos: Readonly<RingPos>,
): UiTransitDirection {
  const ds = deltaPosS(fromPos, toPos, spec.circumferenceM);
  return ds >= 0 ? 'spinward' : 'antispin';
}

/** Computes compressed UI ride duration within the designed `[8 s, 22 s]` range. */
export function normalizeCompressedRideS(route: Pick<TransitRoute, 'compressedRideS'>): number {
  const raw = route.compressedRideS;
  if (!Number.isFinite(raw) || raw <= 0) return MIN_COMPRESSED_RIDE_S;
  return clamp(raw, MIN_COMPRESSED_RIDE_S, MAX_COMPRESSED_RIDE_S);
}

/** Evaluates worst effective segment health after accounting for player-repaired hops. */
export function resolveEffectiveSegmentStates(
  route: Pick<TransitRoute, 'hops'>,
  repairedKeys: ReadonlySet<string>,
): readonly UiTransitSegmentState[] {
  return route.hops.map((hop) => {
    if (hop.state === 'intact') return 'intact';
    return repairedKeys.has(transitSegmentKey(hop.fromId, hop.toId)) ? 'intact' : hop.state;
  });
}

/** Summarizes worst segment state across a route (`broken > degraded > intact`). */
export function worstSegmentState(states: readonly UiTransitSegmentState[]): UiTransitSegmentState {
  let hasDegraded = false;
  for (const s of states) {
    if (s === 'broken') return 'broken';
    if (s === 'degraded') hasDegraded = true;
  }
  return hasDegraded ? 'degraded' : 'intact';
}

/**
 * Computes effective apparent spin gravity (`g`) along the carriage trajectory.
 * Counter-spinning anti-spinward express rides along the rim terminal drop centrifugal
 * support toward `0.00 g` (weightless crest coasting per `docs/design/13-fast-travel.md`).
 */
export function computeEffectiveGravityG(
  baseGravityG: number,
  isRimExpress: boolean,
  direction: UiTransitDirection,
  progress: number,
): number {
  const g0 = Number.isFinite(baseGravityG) && baseGravityG > 0 ? baseGravityG : 1;
  const p = clamp(progress, 0, 1);
  if (!isRimExpress) {
    // Sub-floor evacuated tube keeps near-1g comfort (gentle ~0.92g dip mid-cruise).
    const cruiseBell = Math.sin(Math.PI * p);
    return Math.max(0.75, g0 * (1 - 0.08 * cruiseBell));
  }
  // Rim express climbs high into reduced-spin weightlessness, deepest near crest (p ~ 0.5).
  const crestBell = Math.sin(Math.PI * p);
  const counterSpinFactor = direction === 'antispin' ? 1.0 : 0.65;
  const effective = g0 * Math.max(0, 1 - counterSpinFactor * crestBell ** 0.75 * 1.05);
  return effective < 0.05 ? 0 : effective;
}

/** Maps normalized progress `[0, 1]` and ride type to `UiTransitRidePhase`. */
export function computeTransitRidePhase(
  progress: number,
  isRimExpress: boolean,
): UiTransitRidePhase {
  const p = clamp(progress, 0, 1);
  if (p < 0.08) return 'boarding';
  if (p >= 0.9) return 'arriving';
  if (isRimExpress) {
    return p < 0.34 ? 'rim-ascend' : 'rim-cruise';
  }
  return 'tube-cruise';
}

/** Returns the number of repeating day/night shadow bands along the ring (`0` if non-periodic). */
export function shadowBandCountForSpec(spec: RingSpec): number {
  if (spec.light.kind === 'squares') {
    return Math.max(0, spec.light.plates.count);
  }
  return 1;
}

/** Samples WCAG-clamped shadow-square flicker rate & `[0, 1)` phase at a given ride speed. */
export function sampleShadowFlicker(
  spec: RingSpec,
  speedMps: number,
  elapsedS: number,
  reducedMotion: boolean,
): { readonly flickerHz: number; readonly bandPhase: number } {
  const shadows = shadowBandCountForSpec(spec);
  const bandSpanM =
    shadows > 0 && Number.isFinite(spec.circumferenceM) && spec.circumferenceM > 0
      ? spec.circumferenceM / shadows
      : 1_000_000;
  const rawHz = Math.abs(speedMps) / Math.max(1, bandSpanM);
  const capHz = reducedMotion ? 0 : WCAG_MAX_SHADOW_FLICKER_HZ;
  const clampedHz = Math.min(rawHz, capHz);
  const phase = reducedMotion ? 0 : (elapsedS * Math.max(0.25, clampedHz)) % 1;
  return {
    flickerHz: clampShadowFlickerHz(clampedHz, reducedMotion),
    bandPhase: Number.isFinite(phase) ? phase : 0,
  };
}

/**
 * Samples smooth compressed ride camera position & forward-tangent orientation along
 * `[fromStation, toStation]` at normalized progress `p in [0, 1]`.
 */
export function sampleCompressedRidePose(
  spec: RingSpec,
  fromStation: TransitStation,
  toStation: TransitStation,
  progress: number,
  isRimExpress: boolean,
): { readonly pos: RingPos; readonly look: readonly [number, number] } {
  const p = clamp(progress, 0, 1);
  // Smoothstep easing for comfortable acceleration/deceleration at both termini.
  const ease = p * p * (3 - 2 * p);
  const startAbsS = fromStation.surfacePos.ts0 * 64 + fromStation.surfacePos.s;
  const ds = deltaPosS(fromStation.surfacePos, toStation.surfacePos, spec.circumferenceM);
  const du = toStation.surfacePos.u - fromStation.surfacePos.u;
  const basePos = fromAbsS(startAbsS + ds * ease, spec.circumferenceM);
  const u = fromStation.surfacePos.u + du * ease;

  const startH = fromStation.surfacePos.h + TRANSIT_DEFAULT_EYE_HEIGHT_M;
  const endH = toStation.surfacePos.h + TRANSIT_DEFAULT_EYE_HEIGHT_M;
  const baseH = startH + (endH - startH) * ease;
  const arcBell = Math.sin(Math.PI * p);
  const cruiseHeightOffset = isRimExpress
    ? Math.min(18_000, Math.max(2_000, Math.abs(ds) * 0.04)) * arcBell
    : Math.min(25, Math.max(6, Math.abs(ds) * 0.002)) * arcBell;

  const yaw = Math.atan2(du, ds === 0 && du === 0 ? 1 : ds);
  const horizonLen = Math.hypot(ds, du) || 1;
  const pitchSlope = isRimExpress
    ? (Math.cos(Math.PI * p) * Math.min(18_000, Math.max(2_000, Math.abs(ds) * 0.04)) * Math.PI) /
      horizonLen
    : 0;
  const pitch = clamp(Math.atan(pitchSlope), -0.45, 0.45);

  return {
    pos: {
      ts0: basePos.ts0,
      s: basePos.s,
      u,
      h: baseH + cruiseHeightOffset,
    },
    look: [yaw, pitch],
  };
}
