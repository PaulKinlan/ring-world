// Re-exported transit domain contracts and lightweight view formatting helpers for
// `?flags=transit` (`#1355`), directly backed by `@arcward/worldgen` (#1287),
// `@arcward/sim` (#1327), and `@arcward/ui` (#1328).
import { deltaPosS, type RingPos, type RingSpec } from '@arcward/core';
import {
  computePhysicalCarriageSpeedMps,
  effectiveGravityG,
  isWeightlessRegime,
  RIM_DISCOVER_RADIUS_M,
  type TransitRideDirection as SimTransitRideDirection,
  SURFACE_DISCOVER_RADIUS_M,
  sampleCompressedRidePose,
  sampleShadowFlickerInto,
  TRANSIT_DEFAULT_EYE_HEIGHT_M,
  type TransitFlickerSample,
  transitSegmentKey,
  UNDERCROFT_DISCOVER_RADIUS_M,
} from '@arcward/sim';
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
  computePhysicalCarriageSpeedMps,
  effectiveGravityG,
  isWeightlessRegime,
  RIM_DISCOVER_RADIUS_M,
  type SimTransitRideDirection,
  SURFACE_DISCOVER_RADIUS_M,
  sampleCompressedRidePose,
  sampleShadowFlickerInto,
  TRANSIT_DEFAULT_EYE_HEIGHT_M,
  TRANSIT_RIDE_ACTION_EVENT,
  TRANSIT_RIDE_EVENT,
  TRANSIT_RIDE_READY_EVENT,
  TRANSIT_UI_FLAG,
  type TransitFlickerSample,
  type TransitRideActionDetail,
  type TransitRidePanelDetail,
  transitSegmentKey,
  type UiTransitActiveRide,
  type UiTransitDirection,
  type UiTransitRidePhase,
  type UiTransitRoutePreview,
  type UiTransitSegmentState,
  type UiTransitStation,
  type UiTransitStationKind,
  UNDERCROFT_DISCOVER_RADIUS_M,
  WCAG_MAX_SHADOW_FLICKER_HZ,
};

/** Compressed ride duration clamp bounds matching `docs/design/13-fast-travel.md`, seconds. */
export const MIN_COMPRESSED_RIDE_S = 8;
export const MAX_COMPRESSED_RIDE_S = 22;

function clampNum(v: number, lo: number, hi: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return lo;
  const clamped = Math.max(lo, Math.min(hi, v));
  return clamped === 0 ? 0 : clamped;
}

/** Formats a deterministic human-readable name for a ring transit station. */
export function formatStationName(spec: RingSpec, station: TransitStation): string {
  const circKm =
    spec &&
    typeof spec.circumferenceM === 'number' &&
    Number.isFinite(spec.circumferenceM) &&
    spec.circumferenceM > 0
      ? spec.circumferenceM / 1000
      : 0;
  const ts0 = Number.isFinite(station?.surfacePos?.ts0) ? station.surfacePos.ts0 : 0;
  const s = Number.isFinite(station?.surfacePos?.s) ? station.surfacePos.s : 0;
  const rawKm = circKm > 0 ? ((ts0 * 64 + s) / 1000) % circKm : 0;
  const wrappedKm = circKm > 0 ? ((rawKm % circKm) + circKm) % circKm : 0;
  const roundedKm = Math.round(wrappedKm);
  const sKm = roundedKm === 0 ? 0 : roundedKm;
  const seedVal =
    typeof station?.nameSeed === 'number' && Number.isFinite(station.nameSeed)
      ? station.nameSeed
      : 0;
  const tag = (Math.abs(seedVal) >>> 0).toString(36).toUpperCase().slice(0, 3).padStart(2, '0');
  if (station?.kind === 'rim-terminal') {
    const side = (station.surfacePos?.u ?? 0) >= 0 ? 'North Rim' : 'South Rim';
    return `${side} Terminal ${tag} (${sKm} km)`;
  }
  if (station?.kind === 'buried-undercroft') {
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
  if (
    !spec ||
    !fromPos ||
    !toPos ||
    !Number.isFinite(spec.circumferenceM) ||
    spec.circumferenceM <= 0
  ) {
    return 'spinward';
  }
  const ds = deltaPosS(fromPos, toPos, spec.circumferenceM);
  return !Number.isFinite(ds) || ds >= 0 ? 'spinward' : 'antispin';
}

/** Maps UI direction string to `@arcward/sim` `TransitRideDirection`. */
export function toSimDirection(dir: UiTransitDirection): SimTransitRideDirection {
  return dir === 'spinward' ? 'spinward' : 'anti-spinward';
}

/** Computes compressed UI ride duration within the designed `[8 s, 22 s]` range. */
export function normalizeCompressedRideS(route: Pick<TransitRoute, 'compressedRideS'>): number {
  const raw = route?.compressedRideS;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return MIN_COMPRESSED_RIDE_S;
  return clampNum(raw, MIN_COMPRESSED_RIDE_S, MAX_COMPRESSED_RIDE_S);
}

/** Evaluates worst effective segment health after accounting for player-repaired hops. */
export function resolveEffectiveSegmentStates(
  route: Pick<TransitRoute, 'hops'>,
  repairedKeys: ReadonlySet<string>,
): readonly UiTransitSegmentState[] {
  if (!route || !Array.isArray(route.hops)) return [];
  return route.hops.map((hop) => {
    if (hop.state === 'intact') return 'intact';
    return repairedKeys?.has?.(transitSegmentKey(hop.fromId, hop.toId)) ? 'intact' : hop.state;
  });
}

/** Summarizes worst segment state across a route (`broken > degraded > intact`). */
export function worstSegmentState(states: readonly UiTransitSegmentState[]): UiTransitSegmentState {
  if (!Array.isArray(states)) return 'intact';
  let hasDegraded = false;
  for (const s of states) {
    if (s === 'broken') return 'broken';
    if (s === 'degraded') hasDegraded = true;
  }
  return hasDegraded ? 'degraded' : 'intact';
}

/** Maps normalized progress `[0, 1]` and ride type to `UiTransitRidePhase`. */
export function computeTransitRidePhase(
  progress: number,
  isRimExpress: boolean,
): UiTransitRidePhase {
  const p = clampNum(progress, 0, 1);
  if (p < 0.08) return 'boarding';
  if (p >= 0.9) return 'arriving';
  if (isRimExpress) {
    return p < 0.34 ? 'rim-ascend' : 'rim-cruise';
  }
  return 'tube-cruise';
}

/** Returns the number of repeating day/night shadow bands along the ring (`0` if non-periodic). */
export function shadowBandCountForSpec(spec: RingSpec): number {
  if (spec?.light?.kind === 'squares') {
    const count = spec.light.plates?.count;
    return typeof count === 'number' && Number.isFinite(count) ? Math.max(0, count) : 0;
  }
  return 1;
}
