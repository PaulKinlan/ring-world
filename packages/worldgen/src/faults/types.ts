// Public types and constants for deterministic ring fault generation and reachable repair sites
// (docs/tasks/worldgen-ring-faults.md, docs/design/55-repairs-you-can-see-from-anywhere.md, #4934).
import type { RingFault, RingPos } from '@arcward/core';

/** Feature flag gating idea G5 (*Repairs you can see from anywhere*, design 55). */
export const RING_REPAIRS_FLAG = 'ring-repairs';

/** Upper cap on faults generated per ring (matches the 16-fault budget in `light-ring-repairs`). */
export const MAX_RING_FAULTS = 16;

/** Relative effort tier for a fault (`solo` = one person's afternoon, `community` = a week). */
export type RingFaultScale = 'solo' | 'party' | 'community';

/** Scale threshold separating `'solo'` from `'party'` faults (work units). */
export const FAULT_PARTY_MIN_WORK = 50;

/** Scale threshold separating `'party'` from `'community'` faults (work units). */
export const FAULT_COMMUNITY_MIN_WORK = 250;

/** Classifies a fault's `workNeeded` into `'solo'`, `'party'`, or `'community'` scale. */
export function classifyFaultScale(workNeeded: number): RingFaultScale {
  if (!Number.isFinite(workNeeded) || workNeeded < FAULT_PARTY_MIN_WORK) return 'solo';
  if (workNeeded < FAULT_COMMUNITY_MIN_WORK) return 'party';
  return 'community';
}

/** Result of walking a fault's access route in the world generator's own terms. */
export interface FaultReachabilityResult {
  readonly reachable: boolean;
  /** Number of generator verification steps walked along the access route (`>= 1` when reachable). */
  readonly steps: number;
  /** Surface or transit entry point where a player begins the approach to `fault.site.pos`. */
  readonly entryPos: RingPos;
  /** Horizontal distance (m) from `entryPos` to `fault.site.pos`. */
  readonly horizontalDistanceM: number;
  /** Vertical descent (m) from `entryPos` down to `fault.site.pos` (`0` for surface/rim sites). */
  readonly verticalDropM: number;
  /** Concrete anchor id (e.g. `st:4:0` transit station or `cave:12345`) when bound to a world feature. */
  readonly anchorId?: string;
  /** Diagnostic reason when `reachable` is `false`. */
  readonly reason?: string;
}

/** Enriched per-fault metadata for workbenches, atlas entries, and tests (`ringFaults` returns pure `RingFault[]`). */
export interface RingFaultDetail {
  readonly fault: RingFault;
  readonly scale: RingFaultScale;
  /** Matching `HistoryEvent.id` from `generateRingHistory(spec)`, or `null` on weathered/unlinked wear. */
  readonly historyEventId: string | null;
  /** Short human-readable summary of how the repair site is reached. */
  readonly accessNote: string;
}
