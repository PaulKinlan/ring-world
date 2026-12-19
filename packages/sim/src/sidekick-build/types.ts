// Types, constants, and author identity helpers for `sim-sidekick-build` (#7194, design 77 §3).
import type { RingPos, SidekickRef } from '@arcward/core';
import type { FeatureSource } from '../atlas/state.ts';
import { normalizeAuthorString } from '../building/log-shared.ts';
import { isValidSidekickIdentifier } from '../sidekick-terraform/undo.ts';
import type {
  Blueprint,
  BuildJob,
  BuildJobPhase,
  BuildStep,
  SidekickJobStateMessage,
} from './contract-mirror.ts';

/** Feature flag gating sidekick building (`?flags=sidekick-build`, requires `sidekick`). */
export const SIDEKICK_BUILD_FLAG = 'sidekick-build';

/** Design 77 §10: cap placement/modify ops at <= 8 parts per sim tick (bottom-up). */
export const SIDEKICK_BUILD_MAX_PARTS_PER_TICK = 8;

/** Maximum pending jobs queued per sidekick session. */
export const SIDEKICK_BUILD_MAX_QUEUE = 16;

/** Horizontal distance (m) at which the flying drone lands and begins preflight/placement. */
export const SIDEKICK_BUILD_ARRIVAL_M = 8;

/** Cruise speed (m/s) when the drone flies over to the build site. */
export const SIDEKICK_BUILD_FLIGHT_MPS = 40;

/** Default shared-world agent burst and sustained rate cap (design 37 §4, design 77 §9.4). */
export const SIDEKICK_SHARED_AGENT_BURST_PARTS = 8;
export const SIDEKICK_SHARED_AGENT_PARTS_PER_MINUTE = 60;

/** Narrowed `modify` step from `BuildStep`. */
export type BuildModifyStep = Extract<BuildStep, { kind: 'modify' }>;

/** Deterministic sidekick building behaviour queued on a sidekick session. */
export type SidekickBuildBehaviour =
  | { readonly kind: 'build'; readonly blueprint: Blueprint; readonly at: SidekickRef | RingPos }
  | { readonly kind: 'modify'; readonly instanceId: number; readonly step: BuildModifyStep };

/** Enqueue payload for `build(blueprint, at)`. */
export interface BuildEnqueueRequest {
  readonly id: string;
  readonly taskId: string;
  readonly ownerId: string;
  readonly sidekick: string;
  readonly blueprint: Blueprint;
  readonly at: SidekickRef | RingPos;
}

/** Enqueue payload for `modify(instance, step)`. */
export interface ModifyEnqueueRequest {
  readonly id: string;
  readonly taskId: string;
  readonly ownerId: string;
  readonly sidekick: string;
  readonly instanceId: number;
  readonly step: BuildModifyStep;
}

/** Live tracked structure owned by a player for `modify(instance, step)` and `@selected`. */
export interface BuildInstance {
  readonly instanceId: number;
  readonly ownerId: string;
  readonly jobId: string;
  readonly anchor: RingPos;
  partIds: number[];
  blueprint: Blueprint;
}

/** Shared-world agent token-bucket configuration (design 37 §4, design 77 §9.4). */
export interface SidekickBuildRateLimit {
  readonly burstParts: number;
  readonly partsPerMinute: number;
}

/** Mutable drone pose updated while the drone flies over to the build site and lands. */
export interface SidekickBuildDronePose {
  pos: RingPos;
  grounded: boolean;
}

/** Authenticated session configuration attached to a `World` via `bindSidekickBuild`. */
export interface SidekickBuildSessionConfig {
  readonly ownerId: string;
  readonly sidekick: string;
  readonly resolve?: (ref: SidekickRef) => Readonly<RingPos> | null;
  readonly resolveSelected?: () => number | null;
  readonly featureSource?: FeatureSource | null;
  readonly spawnAnchor?: Readonly<RingPos> | null;
  readonly canBuild?: (cell: Readonly<RingPos>, owner: string) => boolean;
  readonly sharedWorld?: boolean;
  readonly rateLimit?: SidekickBuildRateLimit;
  readonly onState?: (msg: SidekickJobStateMessage) => void;
}

/** Public status snapshot of a build/modify job. */
export type BuildJobStatus = Omit<BuildJob, 'request'> & {
  readonly instanceId?: number;
};

/** Result of enqueueing a `build` or `modify` job. */
export interface BuildEnqueueResult {
  readonly accepted: boolean;
  readonly reason?: string;
}

/** Result of advancing the sidekick build queue by one sim tick. */
export interface BuildStepOutcome {
  readonly activeJobId: string | null;
  readonly phase: BuildJobPhase | 'idle';
  readonly opsThisTick: number;
  readonly rateLimited: boolean;
  readonly statesEmitted: readonly SidekickJobStateMessage[];
}

/** Result of rolling back a single job by id (`agent:sidekick:<owner>:<job>`). */
export interface BuildUndoOutcome {
  readonly ok: boolean;
  readonly reason:
    | 'undone'
    | 'unknown-job'
    | 'forbidden-owner'
    | 'invalid'
    | 'disabled'
    | 'no-ring';
  readonly jobId: string;
  readonly ownerId: string;
  readonly author: string;
  readonly removedOps: number;
  readonly removedParts: number;
  readonly restoredParts: number;
}

/**
 * Formats and validates `agent:sidekick:<owner>:<job>` (design 77 §1 & §3).
 * Rejects empty, malformed, colon-injected, or overlong (> 64 char) identifiers.
 */
export function formatSidekickBuildAuthor(ownerId: unknown, jobId: unknown): string | null {
  if (
    !isValidSidekickIdentifier(ownerId) ||
    ownerId.includes(':') ||
    !isValidSidekickIdentifier(jobId) ||
    jobId.includes(':')
  ) {
    return null;
  }
  const author = `agent:sidekick:${ownerId}:${jobId}`;
  return normalizeAuthorString(author) === author ? author : null;
}

/** Verifies `sidekick` is addressed strictly under `ownerId` (`${ownerId}:${digits}`). */
export function isValidSidekickAddress(ownerId: unknown, sidekick: unknown): boolean {
  if (!isValidSidekickIdentifier(ownerId) || !isValidSidekickIdentifier(sidekick)) {
    return false;
  }
  const prefix = `${ownerId}:`;
  if (!sidekick.startsWith(prefix)) return false;
  const suffix = sidekick.slice(prefix.length);
  if (!/^\d+$/.test(suffix)) return false;
  const num = Number.parseInt(suffix, 10);
  return Number.isSafeInteger(num) && num >= 0;
}
