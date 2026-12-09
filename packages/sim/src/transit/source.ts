// Default `@arcward/worldgen` transit topology provider and canonical segment key helper.
import type { RingPos, RingSpec } from '@arcward/core';
import { findTransitRoute, stationById, stationsNear } from '@arcward/worldgen';
import { isFullRingSpec } from '../player/system.ts';
import { sharedRingContext } from '../water/state.ts';
import type {
  TransitNetworkSource,
  TransitRoute,
  TransitRouteOptions,
  TransitStation,
} from './types.ts';

const EMPTY_STATIONS: readonly TransitStation[] = [];

/** Canonical undirected segment key shared by repair tracking and snapshots. */
export function transitSegmentKey(fromId: string, toId: string): string {
  return fromId <= toId ? `${fromId}|${toId}` : `${toId}|${fromId}`;
}

/** Default production transit source delegating directly to `@arcward/worldgen`. */
export const WORLDGEN_TRANSIT_SOURCE: TransitNetworkSource = {
  stationsNear(spec: RingSpec, centre: RingPos, radiusM: number): readonly TransitStation[] {
    if (!isFullRingSpec(spec)) return EMPTY_STATIONS;
    return stationsNear(sharedRingContext(spec), centre, radiusM);
  },
  stationById(spec: RingSpec, id: string): TransitStation | null {
    if (!isFullRingSpec(spec)) return null;
    return stationById(sharedRingContext(spec), id);
  },
  findTransitRoute(
    spec: RingSpec,
    fromId: string,
    toId: string,
    opts?: TransitRouteOptions,
  ): TransitRoute | null {
    if (!isFullRingSpec(spec)) return null;
    return findTransitRoute(sharedRingContext(spec), fromId, toId, opts);
  },
};
