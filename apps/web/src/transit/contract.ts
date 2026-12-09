// Transit kinematics helpers and UI bridge re-exports for `?flags=transit` (`#1355`),
// consuming live `@arcward/worldgen` (#1287) and `@arcward/ui` (#1328). Temporary sim
// mirrors stay local until `sim-transit` (`PR #1327`) lands on `main`.
import { deltaPosS, fromAbsS, type RingPos, type RingSpec } from '@arcward/core';
import {
  clampShadowFlickerHz,
  TRANSIT_RIDE_ACTION_EVENT,
  TRANSIT_RIDE_EVENT,
  TRANSIT_RIDE_READY_EVENT,
  TRANSIT_UI_FLAG,
  type TransitRideActionDetail,
  type TransitRidePanelDetail,
  type UiTransitActiveRide,
  type UiTransitDirection,
  type UiTransitRidePhase,
  type UiTransitRoutePreview,
  type UiTransitSegmentState,
  type UiTransitStation,
  type UiTransitStationKind,
  WCAG_MAX_SHADOW_FLICKER_HZ,
} from '@arcward/ui';
import type { TransitRoute, TransitStation } from '@arcward/worldgen';

export {
  clampShadowFlickerHz,
  TRANSIT_RIDE_ACTION_EVENT,
  TRANSIT_RIDE_EVENT,
  TRANSIT_RIDE_READY_EVENT,
  TRANSIT_UI_FLAG,
  type TransitRideActionDetail,
  type TransitRidePanelDetail,
  type UiTransitActiveRide,
  type UiTransitDirection,
  type UiTransitRidePhase,
  type UiTransitRoutePreview,
  type UiTransitSegmentState,
  type UiTransitStation,
  type UiTransitStationKind,
  WCAG_MAX_SHADOW_FLICKER_HZ,
};

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/** Compressed ride duration clamp bounds matching `docs/design/13-fast-travel.md`, seconds. */
export const MIN_COMPRESSED_RIDE_S = 8;
export const MAX_COMPRESSED_RIDE_S = 22;

/** Proximity discovery radii by station type (`sim-transit`, #1303), metres. */
export const SURFACE_DISCOVER_RADIUS_M = 140;
export const UNDERCROFT_DISCOVER_RADIUS_M = 16;
export const RIM_DISCOVER_RADIUS_M = 180;

/** Default landing eye height above station ground on arrival, metres. */
export const TRANSIT_DEFAULT_EYE_HEIGHT_M = 1.7;

/** Canonical undirected key identifying one segment between two stations. */
export function transitSegmentKey(fromId: string, toId: string): string {
  return fromId <= toId ? `${fromId}->${toId}` : `${toId}->${fromId}`;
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
