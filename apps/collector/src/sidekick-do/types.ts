// Wave 20 `SidekickDO` contracts, lease state, resource caps, and cost metrics
// (`docs/tasks/collector-sidekick-do.md`, `docs/design/39-ai-sidekicks.md` §7 & §9).
import type { RingPos } from '@arcward/core';
import type { VolumeBrushOp } from '@arcward/worldgen';
import type { DoStateLike, DoStorageLike } from '../presence-do/types.ts';

export type { DoStateLike, DoStorageLike };

export type SidekickDoStorageLike = DoStorageLike & {
  deleteAlarm?: () => Promise<void>;
  deleteAll?: () => Promise<void>;
};

export type SidekickDoStateLike = Omit<DoStateLike, 'storage'> & {
  readonly storage?: SidekickDoStorageLike;
  blockConcurrencyWhile?: <T>(callback: () => Promise<T>) => Promise<T>;
};

export const SIDEKICK_DO_VERSION = 1;
/** Low-rate alarm stepping cadence (`2 Hz`, Design 39 §7). */
export const SIDEKICK_DO_ALARM_INTERVAL_MS = 500;
/** Maximum continuous elapsed run time per handoff (`8 hours`, Design 39 §7). */
export const SIDEKICK_DO_MAX_WALL_MS = 8 * 60 * 60_000;
/** Daily CPU budget per sidekick (`30,000 ms` CPU time per UTC day). */
export const SIDEKICK_DO_DAILY_CPU_MS = 30_000;
/** Maximum CPU time permitted in a single alarm slice (`25 ms`). */
export const SIDEKICK_DO_SLICE_MAX_CPU_MS = 25;
/** Maximum deterministic ops stamped per alarm slice. */
export const SIDEKICK_DO_SLICE_MAX_OPS = 4;
/** Private `/r/` snapshot retention before automatic purge (`30 days`, Design 39 §7). */
export const SIDEKICK_DO_PRIVATE_RETENTION_MS = 30 * 24 * 60 * 60_000;
/** Maximum HTTP request payload size for handoff requests (`512 KiB`). */
export const SIDEKICK_DO_MAX_SNAPSHOT_BYTES = 512 * 1024;
/** Maximum number of recorded ops kept in one sidekick's op log. */
export const SIDEKICK_DO_MAX_OP_LOG = 4_096;
/** Maximum queued tasks accepted per handoff snapshot. */
export const SIDEKICK_DO_MAX_QUEUE_LEN = 32;
/** Hard upper limit on total runner steps per task to prevent runaway stalls. */
export const SIDEKICK_DO_MAX_STEP_TICKS = 4_096;

export const SIDEKICK_METRIC_CPU_MS = 'sidekick.do.cpu_ms';
export const SIDEKICK_METRIC_ALARMS = 'sidekick.do.alarms';
export const SIDEKICK_METRIC_ACTIVE = 'sidekick.do.active';

export type SidekickWorldScope = 'private' | 'shared';

type SidekickLeaseHolder = 'client' | 'server';

export interface SidekickTaskCursor {
  readonly taskId: string;
  readonly stepIndex: number;
  readonly targetHM: number | null;
  readonly targetPos: RingPos;
}

export interface SidekickLease {
  readonly holder: SidekickLeaseHolder;
  readonly version: number;
  readonly ownerId: string;
  readonly updatedAtMs: number;
}

export interface SidekickRecordedOp {
  readonly seq: number;
  readonly tick: number;
  readonly taskId: string;
  readonly commandId: string;
  readonly author: string;
  readonly authorKind: 'agent';
  readonly op: VolumeBrushOp;
  readonly hitFoundation: boolean;
  readonly clampedVoxels: number;
}

export type SidekickStopReason =
  | 'none'
  | 'completed'
  | 'stuck'
  | 'blocked'
  | 'cap_cpu'
  | 'cap_wall'
  | 'revoked'
  | 'expired';

export interface SidekickDoMetricsSnapshot {
  readonly cpuMsToday: number;
  readonly cpuUtcDay: string;
  readonly totalCpuMs: number;
  readonly alarms: number;
  readonly active: 0 | 1;
}

type SidekickDoMetricName =
  | typeof SIDEKICK_METRIC_CPU_MS
  | typeof SIDEKICK_METRIC_ALARMS
  | typeof SIDEKICK_METRIC_ACTIVE;

export interface SidekickDoMetricEvent {
  readonly name: SidekickDoMetricName;
  readonly value: number;
  readonly doId: string;
  readonly atMs: number;
}

export type SidekickResolvedRefsMap = Readonly<Record<string, RingPos>>;

export type SidekickOwnerAuthResult =
  | {
      readonly ok: true;
      readonly ownerId: string;
      readonly authKind: 'cookie' | 'token';
      readonly existingSession: boolean;
      readonly setCookie?: string | null;
    }
  | {
      readonly ok: false;
      readonly status: 401 | 403 | 503;
      readonly code: string;
      readonly error: string;
    };

export interface SidekickOwnerVerifier {
  verifyOwner(request: Request): Promise<SidekickOwnerAuthResult>;
}

const FORBIDDEN_IDS = new Set(['__proto__', 'constructor', 'prototype']);
const SAFE_SEGMENT_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** Validates a canonical owner identifier (no colons, whitespace, or prototype keys). */
export function validateSidekickOwnerId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!SAFE_SEGMENT_RE.test(trimmed) || FORBIDDEN_IDS.has(trimmed)) return null;
  return trimmed;
}

/** Validates a sidekick slot (`'1'` or `<ownerId>:<slot>`) and binds it strictly to `ownerId`. */
export function resolveSidekickIdentity(
  ownerId: string,
  rawSidekick: unknown,
): {
  readonly ownerId: string;
  readonly slot: string;
  readonly sidekickId: string;
  readonly doId: string;
} | null {
  const safeOwner = validateSidekickOwnerId(ownerId);
  if (!safeOwner) return null;
  let slotRaw: string;
  if (typeof rawSidekick === 'number') {
    if (!Number.isSafeInteger(rawSidekick) || rawSidekick < 1 || rawSidekick > 64) return null;
    slotRaw = String(rawSidekick);
  } else if (typeof rawSidekick === 'string') {
    const trimmed = rawSidekick.trim();
    if (!trimmed) return null;
    const colon = trimmed.indexOf(':');
    if (colon >= 0) {
      const prefix = trimmed.slice(0, colon);
      if (prefix !== safeOwner) return null;
      slotRaw = trimmed.slice(colon + 1);
    } else {
      slotRaw = trimmed;
    }
  } else {
    return null;
  }
  if (!SAFE_SEGMENT_RE.test(slotRaw) || FORBIDDEN_IDS.has(slotRaw)) return null;
  const sidekickId = `${safeOwner}:${slotRaw}`;
  return {
    ownerId: safeOwner,
    slot: slotRaw,
    sidekickId,
    doId: `v1:sidekick:${sidekickId}`,
  };
}

/** Builds canonical Durable Object name `v1:sidekick:<ownerId>:<n>`. */
export function sidekickDoId(ownerId: string, slotOrSidekickId: string | number): string {
  const resolved = resolveSidekickIdentity(ownerId, slotOrSidekickId);
  if (!resolved) {
    throw new RangeError('invalid ownerId or sidekick slot for SidekickDO id');
  }
  return resolved.doId;
}

/** Formats a UTC millisecond timestamp into `YYYY-MM-DD` for daily CPU cap bucketing. */
export function utcDayKey(nowMs: number): string {
  const safe = Number.isFinite(nowMs) ? nowMs : 0;
  return new Date(safe).toISOString().slice(0, 10);
}
