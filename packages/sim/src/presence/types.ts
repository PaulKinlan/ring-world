// Protocol types, privacy defaults, and rate/clustering constants for ring-wide player presence
// and sky-arch constellations (docs/tasks/sky-arch-beacons.md, 22-multiplayer.md, 32-telemetry-privacy.md).
import type { RingPos } from '@arcward/core';

/** Feature flag enabling ring-wide presence overlays and sky-arch beacons (`?flags=sky-arch-beacons`). */
export const SKY_ARCH_BEACONS_FLAG = 'sky-arch-beacons';

/** Opt-in visibility modes (`32-telemetry-privacy.md`). Defaults to `'stealth'` until opted in. */
export const PRESENCE_VISIBILITIES = ['public', 'friends', 'stealth'] as const;
export type PresenceVisibility = (typeof PRESENCE_VISIBILITIES)[number];
export const DEFAULT_PRESENCE_VISIBILITY: PresenceVisibility = 'stealth';

/** Closed finite activity enum (zero free-text status strings per `22-multiplayer.md` MP2). */
export const PRESENCE_ACTIVITIES = ['walking', 'gliding', 'camped', 'rally'] as const;
export type PresenceActivity = (typeof PRESENCE_ACTIVITIES)[number];

/** Distance filter presets for the presence overlay. */
export const PRESENCE_DISTANCE_FILTERS = ['all', 'arch', 'regional'] as const;
export type PresenceDistanceFilter = (typeof PRESENCE_DISTANCE_FILTERS)[number];

/** Minimum coarse heartbeat interval, seconds. */
export const PRESENCE_HEARTBEAT_MIN_S = 30;
/** Maximum coarse heartbeat interval, seconds. */
export const PRESENCE_HEARTBEAT_MAX_S = 60;
/** Stale heartbeat expiration window, seconds. */
export const PRESENCE_STALE_TTL_S = 180;
/** Maximum simultaneously rendered clustered presence beacons. */
export const MAX_PRESENCE_CLUSTERS = 24;
/** Upper chord-distance bound for the `'regional'` filter, metres (500 km). */
export const REGIONAL_FILTER_MAX_M = 500_000;
/** Minimum angular separation (`|phi|`, rad) classified as an overhead arch beacon (`~2.3 deg`). */
export const ARCH_MIN_PHI_RAD = 0.04;
/** Angular merge radius (rad) collapsing crowded distant arch clusters into one constellation node. */
export const ARCH_CLUSTER_MERGE_PHI_RAD = 0.004;

const VISIBILITY_SET = new Set<string>(PRESENCE_VISIBILITIES);
const ACTIVITY_SET = new Set<string>(PRESENCE_ACTIVITIES);
const FILTER_SET = new Set<string>(PRESENCE_DISTANCE_FILTERS);

export function isValidPresenceVisibility(raw: unknown): raw is PresenceVisibility {
  return typeof raw === 'string' && VISIBILITY_SET.has(raw);
}

export function isValidPresenceActivity(raw: unknown): raw is PresenceActivity {
  return typeof raw === 'string' && ACTIVITY_SET.has(raw);
}

export function isValidPresenceDistanceFilter(raw: unknown): raw is PresenceDistanceFilter {
  return typeof raw === 'string' && FILTER_SET.has(raw);
}

/**
 * Coarse sector-level presence record. Intentionally omits exact meter-level coordinates unless
 * `activity === 'rally'` (explicit public rally beacon) so global presence never enables stalking.
 */
export interface PresenceHeartbeat {
  readonly sector: string;
  /** Normalised position around the ring in `[0, 1)`. */
  readonly sNorm: number;
  /** Normalised position across the ring in `[-1, 1]`. */
  readonly uNorm: number;
  readonly activity: PresenceActivity;
  /** Sim-clock timestamp of the heartbeat, seconds. */
  readonly updatedSimS: number;
  /** Aggregated explorer count represented by this heartbeat (defaults to `1`). */
  readonly count?: number;
  /** Optional exact meter-level pose honored ONLY when `activity === 'rally'`. */
  readonly exactPos?: RingPos;
}

/** Aggregated renderable beacon/constellation node produced by `clusterPresenceBeacons`. */
export interface PresenceCluster {
  readonly id: string;
  readonly sector: string;
  readonly count: number;
  readonly repPos: RingPos;
  readonly sNorm: number;
  readonly uNorm: number;
  /** Signed angular offset from viewer in `(-pi, pi]` radians (+ spinward). */
  readonly phiRad: number;
  /** Straight-line chord distance through space in metres. */
  readonly chordDistanceM: number;
  /** True when `|phiRad| >= ARCH_MIN_PHI_RAD` (visible up on the overhead arch). */
  readonly isOverheadArch: boolean;
  readonly primaryActivity: PresenceActivity;
  readonly hasRally: boolean;
}

export interface ClusterPresenceOptions {
  /** Current sim-clock timestamp, seconds (for stale TTL expiry). */
  readonly simTimeS: number;
  readonly filter?: PresenceDistanceFilter;
  readonly maxClusters?: number;
  readonly staleTtlS?: number;
  readonly archMinPhiRad?: number;
  readonly archMergePhiRad?: number;
  readonly regionalMaxM?: number;
}

/**
 * Transport-agnostic presence feed interface shaped to wrap either the deterministic offline
 * preview feed (v1) or the future Cloudflare Durable Object `RingPresenceCoordinator` (M3).
 */
export interface PresenceFeed {
  subscribe(onUpdate: (heartbeats: readonly PresenceHeartbeat[]) => void): () => void;
  getVisibility(): PresenceVisibility;
  setVisibility(visibility: PresenceVisibility): void;
  publishHeartbeat(heartbeat: PresenceHeartbeat): boolean;
  dispose(): void;
}
