// Default `@arcward/worldgen` transit topology provider and canonical segment key helper.
import type { RingPos, RingSpec } from '@arcward/core';
import { findTransitRoute, stationById, stationsNear } from '@arcward/worldgen';
import { wrapPos } from '../core/pos.ts';
import { isFiniteRingPos } from '../player/capsule.ts';
import { isFullRingSpec } from '../player/system.ts';
import { sharedRingContext } from '../water/state.ts';
import type {
  TransitNetworkSource,
  TransitRoute,
  TransitRouteOptions,
  TransitStation,
} from './types.ts';

const EMPTY_STATIONS: readonly TransitStation[] = [];
const scratchCentre: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };

/** Canonical undirected segment key shared by repair tracking and snapshots. */
export function transitSegmentKey(fromId: string, toId: string): string {
  return fromId <= toId ? `${fromId}|${toId}` : `${toId}|${fromId}`;
}

/** Default production transit source delegating directly to `@arcward/worldgen`. */
export const WORLDGEN_TRANSIT_SOURCE: TransitNetworkSource = {
  stationsNear(spec: RingSpec, centre: RingPos, radiusM: number): readonly TransitStation[] {
    if (
      !isFullRingSpec(spec) ||
      !isFiniteRingPos(centre) ||
      !Number.isFinite(radiusM) ||
      radiusM <= 0
    ) {
      return EMPTY_STATIONS;
    }
    scratchCentre.ts0 = centre.ts0;
    scratchCentre.s = centre.s;
    scratchCentre.u = centre.u;
    scratchCentre.h = centre.h;
    wrapPos(scratchCentre, spec.circumferenceM);
    return stationsNear(sharedRingContext(spec), scratchCentre, radiusM);
  },
  stationById(spec: RingSpec, id: string): TransitStation | null {
    if (!isFullRingSpec(spec) || typeof id !== 'string' || id.trim().length === 0) return null;
    return stationById(sharedRingContext(spec), id);
  },
  findTransitRoute(
    spec: RingSpec,
    fromId: string,
    toId: string,
    opts?: TransitRouteOptions,
  ): TransitRoute | null {
    if (
      !isFullRingSpec(spec) ||
      typeof fromId !== 'string' ||
      typeof toId !== 'string' ||
      fromId.trim().length === 0 ||
      toId.trim().length === 0 ||
      fromId === toId
    ) {
      return null;
    }
    return findTransitRoute(sharedRingContext(spec), fromId, toId, opts);
  },
};
