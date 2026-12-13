// Types, constants, and session contracts for `sim-sidekick-terraform` (#4876, design 39).
import type {
  RingPos,
  SidekickBehaviour,
  SidekickEvent,
  SidekickRef,
  SidekickTask,
} from '@arcward/core';
import type { VolumeBrushOp, VolumeChunkKey } from '@arcward/worldgen';
import type { FeatureSource } from '../atlas/state.ts';
import type { DigAuthorKind } from '../digging/edit-log.ts';
import { MAX_DIG_REACH_M } from '../digging/raycast.ts';
import { MAX_DIG_RADIUS_M, MIN_DIG_CADENCE_TICKS, MIN_DIG_RADIUS_M } from '../digging/state.ts';

/** Flag gating sidekick terraform execution on `World`. */
export const SIDEKICK_TERRAFORM_FLAG = 'sidekick';

/** Cadence interval between brush strokes so terraform ticks stay within `< 0.2 ms/sidekick/tick`. */
export const SIDEKICK_CADENCE_TICKS = MIN_DIG_CADENCE_TICKS;

/** Maximum sub-stroke brush radius per cadence tick (larger areas tile deterministically). */
export const SIDEKICK_MAX_STROKE_RADIUS_M = 1.1;

/** Minimum and maximum area radii accepted from `SidekickBehaviour.terraform`. */
export const SIDEKICK_MIN_RADIUS_M = MIN_DIG_RADIUS_M;
export const SIDEKICK_MAX_RADIUS_M = MAX_DIG_RADIUS_M;

/** Shaft step constants for `SidekickBehaviour.dig_down`. */
export const SIDEKICK_DIG_DOWN_MAX_DEPTH_M = 64;
export const SIDEKICK_DIG_DOWN_STEP_H = 0.75;
export const SIDEKICK_DIG_DOWN_RADIUS_M = 1.05;

/** Bounded stall / stroke limits so non-converging targets terminate deterministically. */
export const SIDEKICK_STALL_LIMIT = 4;
export const SIDEKICK_MAX_AREA_OPS = 48;

/** Retained edit depth well past `DEFAULT_MAX_EDIT_HISTORY = 128` for multi-task `sidekickUndo`. */
export const SIDEKICK_MAX_LOG_ENTRIES = 4_096;

/** Drone reach matches player digging reach when anchored at the drone pose. */
export const SIDEKICK_TERRAFORM_REACH_M = MAX_DIG_REACH_M;

/** Minimum valid author attribution parsed from `ownerId` + `sidekick` (`agent:sidekick:<owner>:<n>`). */
export interface SidekickAgentAuthor {
  readonly ownerId: string;
  readonly droneNum: number;
  readonly author: string;
  readonly authorKind: 'agent';
}

/** Single recorded brush edit inside the task-scoped undo ledger. */
export interface TerraformEditRecord {
  readonly seq: number;
  readonly tick: number;
  readonly taskId: string | null;
  readonly opId: string | null;
  readonly author: string;
  readonly authorKind: DigAuthorKind;
  readonly op: VolumeBrushOp;
  readonly touched: readonly VolumeChunkKey[];
  readonly hitFoundation: boolean;
  readonly clampedVoxels: number;
}

/** Outcome of an authenticated task-scoped `sidekickUndo` request. */
export interface TerraformUndoOutcome {
  readonly ok: boolean;
  readonly reason:
    | 'undone'
    | 'unknown-task'
    | 'forbidden-owner'
    | 'invalid'
    | 'disabled'
    | 'no-ring';
  readonly taskId: string;
  readonly ownerId: string;
  readonly removedCount: number;
  readonly touched: readonly VolumeChunkKey[];
}

/** Drone pose + grounded state checked for reach validation (distinct from `world.view.pos`). */
export interface SidekickDronePose {
  readonly pos: Readonly<RingPos>;
  readonly grounded: boolean;
}

/** Resolver mirroring `sim-ref-resolver` (`#4869`) / `sim-sidekick-entity` (`#4868`) ref binding. */
export type SidekickTargetResolver = (ref: SidekickRef) => Readonly<RingPos> | null;

/** Authenticated session configuration attached via `bindSidekickTerraform`. */
export interface SidekickTerraformSessionConfig {
  readonly ownerId: string;
  readonly resolve?: SidekickTargetResolver;
  readonly featureSource?: FeatureSource | null;
  readonly spawnAnchor?: Readonly<RingPos> | null;
  readonly maxHistory?: number;
}

/** Terraform / dig_down task narrowed from `SidekickTask`. */
export type TerraformBehaviour = Extract<SidekickBehaviour, { kind: 'terraform' | 'dig_down' }>;

export interface SidekickTerraformTask extends SidekickTask {
  readonly behaviour: TerraformBehaviour;
}

/** Per-task deterministic execution state across ticks. */
export interface ActiveTerraformRuntime {
  readonly task: SidekickTerraformTask;
  readonly agent: SidekickAgentAuthor;
  readonly target: RingPos;
  readonly strokeRadiusM: number;
  readonly strokePlan: readonly RingPos[];
  readonly targetHM: number;
  readonly bottomH: number;
  currentH: number;
  stepIndex: number;
  passCount: number;
  opsExecuted: number;
  ticksUntilStroke: number;
  noProgressCount: number;
  opSeq: number;
}

/** Result of stepping an active `terraform` / `dig_down` task for one sim tick. */
export interface SidekickTerraformStepOutcome {
  readonly status: 'active' | 'done' | 'stuck' | 'blocked' | 'refused';
  readonly reason?: SidekickEvent['reason'];
  readonly opsExecuted: number;
  readonly event?: SidekickEvent;
  readonly touched: readonly VolumeChunkKey[];
}
