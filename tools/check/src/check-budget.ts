// Host memory-aware Phase 2a check budgeting (#5752) and queue wait diagnostics (#5733).
import { totalmem } from 'node:os';

/** RAM threshold at or below which Phase 2a defaults tighten to prevent swap thrashing (10 GiB). */
export const LOW_MEMORY_THRESHOLD_BYTES = 10 * 1024 * 1024 * 1024;

/** Environment variable overriding the Phase 2a slot admission deadline in milliseconds (#5733). */
export const CHECK_WAIT_MS_ENV = 'ARCWARD_CHECK_WAIT_MS';

/** Environment variable honored by `@arcward/testkit` to bound Vitest Node worker forks. */
const NODE_WORKERS_ENV = 'ARCWARD_NODE_WORKERS';

/** Default maximum wait time to acquire a Phase 2a slot (25 min, accommodates >10 min healthy builds). */
export const DEFAULT_CHECK_SLOT_WAIT_TIMEOUT_MS = 25 * 60_000;

/** Upper bound on `ARCWARD_CHECK_WAIT_MS` overrides (2 hours). */
export const MAX_CHECK_WAIT_TIMEOUT_MS = 2 * 60 * 60_000;

/** Default cadence for periodic queue wait diagnostic logs while blocked on a Phase 2a slot (30 s). */
export const DEFAULT_CHECK_PROGRESS_INTERVAL_MS = 30_000;

/** Default Vitest Node worker count injected by `run-check.ts` on low-memory (`<= 10 GiB`) hosts. */
const LOW_MEMORY_NODE_WORKERS = 1;

export interface ActiveSlotHolder {
  readonly slot: number;
  readonly pid: number;
  readonly elapsedMs: number;
  readonly alive: boolean;
}

export interface CheckSlotWaitProgress {
  readonly prefix: string;
  readonly slots: number;
  readonly waitedMs: number;
  readonly remainingMs: number;
  readonly holders: readonly ActiveSlotHolder[];
}

function ownEnvString(
  env: Record<string, string | undefined> | null | undefined,
  key: string,
): string {
  if (!env || typeof env !== 'object' || Array.isArray(env) || !Object.hasOwn(env, key)) {
    return '';
  }
  const value = env[key];
  return typeof value === 'string' ? value.trim() : '';
}

/** Returns host total RAM in bytes, honoring a valid positive override for deterministic tests. */
function resolveHostTotalMemBytes(overrideBytes?: number): number {
  if (typeof overrideBytes === 'number' && Number.isFinite(overrideBytes) && overrideBytes > 0) {
    return overrideBytes;
  }
  return totalmem();
}

/** True when the host has `<= 10 GiB` total RAM (e.g. 8 GiB Linux VMs prone to swap thrash). */
export function isLowMemoryHost(totalMemBytes?: number): boolean {
  return resolveHostTotalMemBytes(totalMemBytes) <= LOW_MEMORY_THRESHOLD_BYTES;
}

/**
 * Resolves the Phase 2a slot admission wait deadline in milliseconds from `ARCWARD_CHECK_WAIT_MS`.
 * Accepts non-negative integers clamped to `[0, 7200000]`; unset/invalid falls back to 25 minutes.
 */
export function resolveCheckWaitTimeoutMs(
  env: Record<string, string | undefined> = process.env,
): number {
  const raw = ownEnvString(env, CHECK_WAIT_MS_ENV);
  if (!raw || !/^\d+$/.test(raw)) return DEFAULT_CHECK_SLOT_WAIT_TIMEOUT_MS;
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 0) return DEFAULT_CHECK_SLOT_WAIT_TIMEOUT_MS;
  return Math.min(MAX_CHECK_WAIT_TIMEOUT_MS, parsed);
}

/**
 * Resolves an automatic `ARCWARD_NODE_WORKERS` ceiling for `run-check.ts`:
 * - Returns `undefined` when the caller already set `ARCWARD_NODE_WORKERS` or RAM > 10 GiB.
 * - Returns `1` on low-memory (`<= 10 GiB`) hosts so Vitest forks do not saturate swap (#5752).
 */
export function resolveCheckNodeWorkers(
  options: { totalMemBytes?: number; env?: Record<string, string | undefined> } = {},
): number | undefined {
  const env = options.env ?? process.env;
  if (ownEnvString(env, NODE_WORKERS_ENV) !== '') return undefined;
  return isLowMemoryHost(options.totalMemBytes) ? LOW_MEMORY_NODE_WORKERS : undefined;
}

function formatDurationShort(ms: number): string {
  const totalSec = Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 1000) : 0;
  if (totalSec < 60) return `${totalSec}s`;
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hours > 0) {
    return `${hours}h${String(mins).padStart(2, '0')}m`;
  }
  return `${mins}m${String(secs).padStart(2, '0')}s`;
}

/** Formats active lock holders into a compact single-line summary for diagnostics & timeout errors. */
export function formatActiveSlotHolders(holders: readonly ActiveSlotHolder[]): string {
  if (holders.length === 0) return 'none';
  return holders
    .map(
      (h) =>
        `slot ${h.slot} pid=${h.pid} ${formatDurationShort(h.elapsedMs)}${h.alive ? '' : ' (dead)'}`,
    )
    .join(', ');
}

/** Formats a periodic Phase 2a slot wait status line including active PIDs and elapsed time. */
export function formatCheckSlotWaitStatus(info: CheckSlotWaitProgress): string {
  const totalBudgetMs = Math.max(0, info.waitedMs + info.remainingMs);
  const holdersText = formatActiveSlotHolders(info.holders);
  return `  [check-slots] waiting for ${info.prefix} slot (0/${info.slots} free, waited ${formatDurationShort(info.waitedMs)} / ${formatDurationShort(totalBudgetMs)}; active: ${holdersText}; override via ${CHECK_WAIT_MS_ENV})`;
}
