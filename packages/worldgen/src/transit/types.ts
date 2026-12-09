// Public types and constants for deterministic ring-wide transit topology
// (docs/tasks/worldgen-transit.md, docs/design/13-fast-travel.md).
import type { RingPos } from '@arcward/core';

/** Feature flag gating visible fast-travel UI/ride mechanics in higher layers. */
export const TRANSIT_FLAG = 'transit';

/** Physical classification of a generated transit node. */
export type TransitStationKind = 'surface-hub' | 'buried-undercroft' | 'rim-terminal';

/** Structural state of one tube or rim-track segment linking two stations. */
export type TransitSegmentState = 'intact' | 'degraded' | 'broken';

/** One deterministic station / undercroft hub / rim terminal in the ring network. */
export interface TransitStation {
  readonly id: string;
  readonly kind: TransitStationKind;
  readonly nameSeed: number;
  readonly surfacePos: RingPos;
  readonly vaultPos: RingPos;
  readonly lineIds: readonly number[];
  readonly accessibleFromSurface: boolean;
}

/** One directed traversal hop along a transit segment in a route. */
export interface TransitHop {
  readonly fromId: string;
  readonly toId: string;
  readonly lineId: number;
  readonly state: TransitSegmentState;
  readonly distanceM: number;
  readonly durationS: number;
}

/** Complete deterministic transit route between two stations. */
export interface TransitRoute {
  readonly fromId: string;
  readonly toId: string;
  readonly hops: readonly TransitHop[];
  readonly stationIds: readonly string[];
  readonly distanceM: number;
  readonly compressedRideS: number;
  readonly brokenHops: number;
}

/** Options controlling route search in `findTransitRoute`. */
export interface TransitRouteOptions {
  /** Allow broken segments when no intact/degraded bypass exists (default `true`). */
  readonly allowBroken?: boolean;
}
