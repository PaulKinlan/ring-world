// Default transit topology provider and canonical undirected segment key helper.
// Fallback until `#1287` (`@arcward/worldgen` transit) merges onto `main`, then delegates cleanly.
import type { RingPos, RingSpec } from '@arcward/core';
import type { TransitNetworkSource, TransitRoute, TransitStation } from './types.ts';

const EMPTY_STATIONS: readonly TransitStation[] = [];

/** Canonical undirected segment key shared by repair tracking and snapshots. */
export function transitSegmentKey(fromId: string, toId: string): string {
  return fromId <= toId ? `${fromId}|${toId}` : `${toId}|${fromId}`;
}

/**
 * Inert fallback source used only when no `@arcward/worldgen` transit provider is present yet.
 * Swapped directly to `@arcward/worldgen` (`stationsNear`, `stationById`, `findTransitRoute`) once
 * PR #1287 lands on `main`.
 */
export const EMPTY_TRANSIT_SOURCE: TransitNetworkSource = {
  stationsNear(_spec: RingSpec, _centre: RingPos, _radiusM: number): readonly TransitStation[] {
    return EMPTY_STATIONS;
  },
  stationById(_spec: RingSpec, _id: string): TransitStation | null {
    return null;
  },
  findTransitRoute(_spec: RingSpec, _fromId: string, _toId: string): TransitRoute | null {
    return null;
  },
};
