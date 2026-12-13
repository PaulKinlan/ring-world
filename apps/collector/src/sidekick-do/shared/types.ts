// Contracts and guard constants for the `SidekickDO` -> `RegionShardDO` shared-world
// headless edit bridge (`docs/tasks/collector-sidekick-shared-edits.md`, Design 39 §7 & 37 §4).
import type { RingPos } from '@arcward/core';
import type { VolumeBrushOp } from '@arcward/worldgen';
import type { SharedEditOpRecord } from '../../shared-edits/store.ts';
import {
  type DigEditAction,
  SHARED_EDIT_HOURLY_LIMIT_AGENT,
  type SharedEditChunkCoord,
} from '../../shared-edits/validate.ts';
import type {
  SidekickLease,
  SidekickRecordedOp,
  SidekickStopReason,
  SidekickWorldScope,
} from '../types.ts';

/** Internal DO endpoint handled at the `RegionShardDO` shared-edit boundary. */
export const INTERNAL_AGENT_EDIT_PATH = '/internal/agent-edit';

/** Strict Design 37 §4 shared-world agent write bucket: 4 burst ops + 0.1 ops/s refill. */
export const SHARED_EDIT_BURST_LIMIT = 4;
export const SHARED_EDIT_REFILL_PER_S = 0.1;
/** Design 37 §4 per-agent hourly cap (`128 ops/hr`). */
export const SHARED_EDIT_HOURLY_AGENT_LIMIT = SHARED_EDIT_HOURLY_LIMIT_AGENT;

export interface SidekickSharedLeaseContext {
  readonly worldScope: SidekickWorldScope;
  readonly ringKey: string;
  readonly circumferenceM: number;
  readonly ownerId: string;
  readonly expectedOwnerId: string;
  readonly sidekick: string | number;
  readonly lease: Pick<SidekickLease, 'holder' | 'ownerId' | 'version'>;
  readonly expectedLeaseVersion: number;
  readonly simTimeS?: number;
}

export type SidekickSharedEditRejectionCode =
  | 'private_world_forbidden'
  | 'forbidden_owner'
  | 'stale_lease'
  | 'invalid_input'
  | 'protected_zone'
  | 'rate_limited'
  | 'conflict'
  | 'shard_error';

export interface SidekickSharedBrushMeta {
  readonly originalBrushKind: VolumeBrushOp['kind'];
  readonly targetHM?: number;
  readonly taskId: string;
  readonly commandId: string;
  readonly opSeq: number;
}

export interface SidekickSharedEditEnvelope {
  readonly worldScope: 'shared';
  readonly ringKey: string;
  readonly circumferenceM: number;
  readonly ownerId: string;
  readonly leaseVersion: number;
  readonly kind: 'dig';
  readonly action: DigEditAction;
  readonly entityId: string;
  readonly clientOpId: string;
  readonly authorId: string;
  readonly authorKind: 'agent';
  readonly simTimeS: number;
  readonly rs: number;
  readonly ru: number;
  readonly chunkX: number;
  readonly chunkY: number;
  readonly chunkZ: number;
  readonly payload: {
    readonly pos: RingPos;
    readonly radiusM: number;
    readonly strength: number;
  };
  readonly sidekickMeta: SidekickSharedBrushMeta;
}

export type SidekickSharedEditDispatchResult =
  | {
      readonly ok: true;
      readonly status: 200 | 201;
      readonly duplicate: boolean;
      readonly seq: number;
      readonly chunk: SharedEditChunkCoord;
      readonly rs: number;
      readonly ru: number;
      readonly chunkOpCount: number;
      readonly needsCompaction: boolean;
      readonly broadcastedTo: number;
      readonly op: SharedEditOpRecord;
    }
  | {
      readonly ok: false;
      readonly status: 400 | 403 | 409 | 413 | 415 | 429 | 500;
      readonly code: SidekickSharedEditRejectionCode;
      readonly error: string;
      readonly retryAfterMs?: number;
    };

export interface SidekickSharedJobStepResult {
  readonly ok: boolean;
  readonly submittedOps: readonly SidekickRecordedOp[];
  readonly acceptedSeqs: readonly number[];
  readonly duplicateSeqs: readonly number[];
  readonly stopped: boolean;
  readonly stopReason: SidekickStopReason;
  readonly reason: string | null;
  readonly lastResult: SidekickSharedEditDispatchResult | null;
}

export interface SidekickSharedEditBroadcastEvent {
  readonly type: 'shared_edit_accepted';
  readonly ringKey: string;
  readonly seq: number;
  readonly op: SharedEditOpRecord;
  readonly sidekickMeta?: SidekickSharedBrushMeta;
}
