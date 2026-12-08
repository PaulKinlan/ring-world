// Types, limits, and op-log contracts for player-placed signal cairns
// (docs/tasks/sim-signal-cairns.md, docs/design/22-multiplayer.md).
import type { RingKey, RingPos } from '@arcward/core';
import type { CairnPhrase } from './phrases.ts';

/** Feature flag enabling the signal cairns sim system and UI (`?flags=signal-cairns`). */
export const SIGNAL_CAIRNS_FLAG = 'signal-cairns';
/** Snapshot wire format version for private OPFS/IDB persistence. */
export const CAIRN_SNAPSHOT_VERSION = 1;
/** Author tag used for all single-player ops (22-multiplayer.md). */
export const CAIRN_AUTHOR_LOCAL = 'local';

/** Visibility range for local Trail Cairns, metres (20 km). */
export const TRAIL_VISIBLE_RANGE_M = 20_000;
/** Visibility range for regional / arch-scale Signal Beacons, metres (500 km). */
export const BEACON_VISIBLE_RANGE_M = 500_000;

/** Maximum local Trail Cairns stored per ring. */
export const MAX_TRAIL_CAIRNS_PER_RING = 64;
/** Maximum regional Signal Beacons stored per ring. */
export const MAX_BEACONS_PER_RING = 16;

/** Exclusion radius around notable landmarks and spawn anchors, metres. */
export const PROTECTED_ZONE_RADIUS_M = 35;
/** Maximum reach from player position to place a cairn, metres. */
export const MAX_CAIRN_PLACE_REACH_M = 12;
/** Proximity radius within which walking past a cairn recharges its patina, metres. */
export const CAIRN_RECHARGE_RADIUS_M = 8;
/** Minimum sim-time elapsed before proximity auto-recharge emits a new recharge op, seconds. */
export const CAIRN_AUTO_RECHARGE_MIN_AGE_S = 60;

/** Placement cooldown for Trail Cairns at 60 Hz (10 s). */
export const CAIRN_TRAIL_COOLDOWN_TICKS = 600;
/** Placement cooldown for Signal Beacons at 60 Hz (30 s). */
export const CAIRN_BEACON_COOLDOWN_TICKS = 1_800;
/** Sim-seconds for a cairn to weather from fresh (0) to full patina (1): 24 sim-hours. */
export const CAIRN_WEATHERING_WINDOW_S = 86_400;
/** Maximum water depth at placement position before rejecting as underwater, metres. */
export const CAIRN_MAX_WATER_DEPTH_M = 0.4;
/** Maximum op history entries retained per ring snapshot. */
export const CAIRN_MAX_OP_HISTORY = 256;

export type CairnKind = 'trail' | 'beacon';

export interface CairnRecord {
  readonly id: string;
  readonly kind: CairnKind;
  readonly pos: RingPos;
  readonly phrase: CairnPhrase;
  readonly author: string;
  readonly createdSimS: number;
  lastVisitedSimS: number;
  readonly seq: number;
}

export type CairnOp =
  | {
      readonly kind: 'place';
      readonly seq: number;
      readonly author: string;
      readonly simTimeS: number;
      readonly id: string;
      readonly cairnKind: CairnKind;
      readonly pos: RingPos;
      readonly phrase: CairnPhrase;
    }
  | {
      readonly kind: 'remove';
      readonly seq: number;
      readonly author: string;
      readonly simTimeS: number;
      readonly id: string;
    }
  | {
      readonly kind: 'recharge';
      readonly seq: number;
      readonly author: string;
      readonly simTimeS: number;
      readonly id: string;
    };

export interface CairnSnapshot {
  readonly version: typeof CAIRN_SNAPSHOT_VERSION;
  readonly ringKey: RingKey;
  readonly nextSeq: number;
  readonly cairns: readonly CairnRecord[];
  readonly ops: readonly CairnOp[];
}

export interface VisibleCairn {
  readonly cairn: CairnRecord;
  readonly distanceM: number;
  /** Deterministic weathering patina in `[0, 1]` (`0` fresh, `1` fully weathered). */
  readonly patina: number;
}

export type CairnRejectReason =
  | 'disabled'
  | 'no-ring'
  | 'invalid-kind'
  | 'invalid-phrase'
  | 'invalid-pos'
  | 'out-of-bounds'
  | 'out-of-reach'
  | 'cooldown'
  | 'capacity'
  | 'in-water'
  | 'protected-zone';

export interface PlaceCairnRequest {
  readonly kind: CairnKind;
  readonly pos: RingPos;
  readonly phrase: CairnPhrase;
  /** Optional author override (defaults to `'local'`). */
  readonly author?: string;
  /** Skip placement cooldown check (for deterministic tests / replay). */
  readonly ignoreCooldown?: boolean;
}

export interface PlaceCairnOutcome {
  readonly ok: boolean;
  readonly reason?: CairnRejectReason;
  readonly cairn: CairnRecord | null;
  readonly op: CairnOp | null;
}
