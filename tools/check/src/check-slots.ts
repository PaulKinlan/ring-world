// Cross-worktree Phase 2a semaphore backed by atomic lock files (`O_CREAT | O_EXCL`).
//
// Bounding how many `pnpm check` runs execute heavy Node/build DAGs simultaneously across
// parallel worktrees prevents CPU/RAM/swap oversubscription, process-spawn churn, and
// test-runner cold-start timeouts. Each Phase 2a slot is released strictly before Phase 2b
// (`test:browser`) starts so check and browser locks can never nest or deadlock.
import { randomBytes } from 'node:crypto';
import {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type ActiveSlotHolder,
  type CheckSlotWaitProgress,
  DEFAULT_CHECK_PROGRESS_INTERVAL_MS,
  DEFAULT_CHECK_SLOT_WAIT_TIMEOUT_MS,
  formatActiveSlotHolders,
  isLowMemoryHost,
  resolveCheckWaitTimeoutMs,
} from './check-budget.ts';

/** Environment variable overriding the number of concurrent Phase 2a check slots (`0`/`off` disables). */
export const CHECK_SLOTS_ENV = 'ARCWARD_CHECK_SLOTS';

/** Environment variable overriding DAG `--concurrency=<N>` in Phase 2a. */
export const CHECK_CONCURRENCY_ENV = 'ARCWARD_CHECK_CONCURRENCY';

/** Environment variable overriding the directory storing Phase 2a check slot lock files. */
export const CHECK_SLOT_DIR_ENV = 'ARCWARD_CHECK_SLOT_DIR';

/** Default concurrent Phase 2a check runs locally across worktrees (> 10 GiB RAM). */
export const DEFAULT_CHECK_SLOTS = 2;

/** Default concurrent Phase 2a check runs on CI runners. */
export const CI_CHECK_SLOTS = 1;

/** Hard upper bound on slot pool size and DAG concurrency overrides. */
export const MAX_CHECK_SLOTS = 64;

/** Default lease duration before a live-PID check slot lock is considered abandoned (30 min, #5733). */
export const DEFAULT_CHECK_SLOT_MAX_LEASE_MS = 30 * 60_000;

export { DEFAULT_CHECK_SLOT_WAIT_TIMEOUT_MS };

const MAX_SLOT_PREFIX_CHARS = 64;
const MAX_LOCK_PAYLOAD_CHARS = 4096;
const EMPTY_LOCK_GRACE_MS = 5_000;
const DEFAULT_POLL_INTERVAL_MS = 80;
const RECLAIM_LOCK_STALE_MS = 5_000;
const MAX_TIMEOUT_MS = 2_147_483_647;

export interface CheckSlotLease {
  readonly slot: number;
  readonly lockPath: string;
  readonly token: string;
  release(): void;
}

export interface AcquireCheckSlotOptions {
  /** Number of slots in this pool (`0` disables locking and returns `null`). */
  slots?: number;
  /** Lock file prefix (default: `'check'`). */
  prefix?: string;
  /** Directory storing lock files (default: `defaultCheckSlotDir()`). */
  dir?: string;
  /** Maximum age of an existing lock before it is reclaimed as stale. */
  maxLeaseMs?: number;
  /** Maximum time to wait for a free slot before throwing. */
  waitTimeoutMs?: number;
  /** Base delay between polls while all slots are occupied. */
  pollIntervalMs?: number;
  /** Optional predicate checked while waiting; returning true aborts acquisition. */
  shouldAbort?: () => boolean;
  /** Release idle resources once, before the first polling delay. */
  onWait?: () => Promise<void>;
  /** Periodic queue diagnostic callback while blocked waiting for a free slot (#5733). */
  onProgress?: (info: CheckSlotWaitProgress) => void;
  /** Cadence for `onProgress` notifications in milliseconds (default: 30000). */
  progressIntervalMs?: number;
  /** Override PID liveness probe (for deterministic unit tests). */
  isPidAlive?: (pid: number) => boolean;
  /** Override clock (for deterministic unit tests). */
  now?: () => number;
  /** Override environment map (for deterministic unit tests). */
  env?: Record<string, string | undefined>;
}

export interface ResolveCheckSlotsOptions {
  /** Override host RAM in bytes (for deterministic unit tests). */
  totalMemBytes?: number;
}

export interface ResolveCheckConcurrencyOptions {
  /** Active Phase 2a slot count (`resolveCheckSlots()` by default). */
  slots?: number;
  /** Available logical CPU count (`availableParallelism()` by default). */
  cores?: number;
  /** Override host RAM in bytes (for deterministic unit tests). */
  totalMemBytes?: number;
  /** Override environment map (for deterministic unit tests). */
  env?: Record<string, string | undefined>;
}

interface LockPayload {
  pid: number;
  acquiredAt: number;
  token: string;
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

function safeNow(now: () => number): number {
  try {
    const t = now();
    return Number.isFinite(t) ? t : Date.now();
  } catch {
    return Date.now();
  }
}

function sanitizeSlotPrefix(raw: unknown, fallback = 'check'): string {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > MAX_SLOT_PREFIX_CHARS ||
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    trimmed.includes('..')
  ) {
    return fallback;
  }
  for (let i = 0; i < trimmed.length; i++) {
    const code = trimmed.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return fallback;
  }
  return trimmed;
}

/** True when running under a CI environment (`CI` set and not `'0'` or `'false'`). */
export function isCiEnv(env: Record<string, string | undefined> = process.env): boolean {
  const raw = ownEnvString(env, 'CI').toLowerCase();
  return Boolean(raw && raw !== '0' && raw !== 'false');
}

/** Returns the directory used to store Phase 2a check slot lock files. */
export function defaultCheckSlotDir(env: Record<string, string | undefined> = process.env): string {
  const override = ownEnvString(env, CHECK_SLOT_DIR_ENV);
  if (override) return override;
  return join(tmpdir(), 'arcward-check-slots');
}

/**
 * Resolves the Phase 2a check slot count from `ARCWARD_CHECK_SLOTS`:
 * `'0'`/`'off'`/`'false'`/`'none'` disables locking (`0`), positive integers clamp to `[1, 64]`,
 * and unset/invalid values default to `1` on CI or low-memory (`<= 10 GiB`) hosts (#5752),
 * or `2` locally on `> 10 GiB` hosts.
 */
export function resolveCheckSlots(
  env: Record<string, string | undefined> = process.env,
  options: ResolveCheckSlotsOptions = {},
): number {
  const fallback =
    isCiEnv(env) || isLowMemoryHost(options.totalMemBytes) ? CI_CHECK_SLOTS : DEFAULT_CHECK_SLOTS;
  const raw = ownEnvString(env, CHECK_SLOTS_ENV);
  if (!raw) return fallback;
  const lower = raw.toLowerCase();
  if (lower === '0' || lower === 'off' || lower === 'false' || lower === 'none') {
    return 0;
  }
  if (!/^[1-9]\d*$/.test(raw)) return fallback;
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 1) return fallback;
  return Math.min(MAX_CHECK_SLOTS, parsed);
}

/**
 * Resolves DAG `--concurrency` for Phase 2a: honors `ARCWARD_CHECK_CONCURRENCY` (`>= 1`),
 * caps to `1` on low-memory (`<= 10 GiB`) hosts so `tsc` and Vitest do not overlap and thrash
 * swap (#5752), defaults to `2` in multi-slot mode, and falls back to
 * `min(4, max(2, floor(cores / 4)))` in single-slot or unlocked runs on `> 10 GiB` hosts.
 */
export function resolveCheckConcurrency(options: ResolveCheckConcurrencyOptions = {}): number {
  const env = options.env ?? process.env;
  const rawOverride = ownEnvString(env, CHECK_CONCURRENCY_ENV);
  if (rawOverride && /^[1-9]\d*$/.test(rawOverride)) {
    const parsed = Number(rawOverride);
    if (Number.isSafeInteger(parsed) && parsed >= 1) {
      return Math.min(MAX_CHECK_SLOTS, parsed);
    }
  }
  if (isLowMemoryHost(options.totalMemBytes)) return 1;
  const slots =
    typeof options.slots === 'number' && Number.isFinite(options.slots)
      ? Math.max(0, Math.floor(options.slots))
      : resolveCheckSlots(env, { totalMemBytes: options.totalMemBytes });
  if (slots >= 2) return 2;
  const cores =
    typeof options.cores === 'number' && Number.isFinite(options.cores) && options.cores >= 1
      ? Math.floor(options.cores)
      : availableParallelism();
  return Math.min(4, Math.max(2, Math.floor(cores / 4)));
}

/** Returns true when the process with `pid` appears to be alive. */
export function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === 'EPERM';
  }
}

function parseLockPayload(raw: string): LockPayload | null {
  if (!raw || raw.length > MAX_LOCK_PAYLOAD_CHARS) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<LockPayload> | null;
    if (
      parsed &&
      typeof parsed === 'object' &&
      !Array.isArray(parsed) &&
      Object.hasOwn(parsed, 'pid') &&
      Object.hasOwn(parsed, 'acquiredAt') &&
      Object.hasOwn(parsed, 'token') &&
      typeof parsed.pid === 'number' &&
      Number.isInteger(parsed.pid) &&
      parsed.pid > 0 &&
      typeof parsed.acquiredAt === 'number' &&
      Number.isFinite(parsed.acquiredAt) &&
      typeof parsed.token === 'string' &&
      parsed.token.length > 0
    ) {
      return { pid: parsed.pid, acquiredAt: parsed.acquiredAt, token: parsed.token };
    }
    return null;
  } catch {
    return null;
  }
}

function isLockStale(
  lockPath: string,
  maxLeaseMs: number,
  now: () => number,
  pidAlive: (pid: number) => boolean,
): boolean {
  let raw: string;
  let mtimeMs: number;
  try {
    const st = statSync(lockPath);
    mtimeMs = st.mtimeMs;
    raw = readFileSync(lockPath, 'utf8');
  } catch {
    return false;
  }
  const payload = parseLockPayload(raw);
  const currentTime = now();
  if (!payload) {
    return currentTime - mtimeMs >= EMPTY_LOCK_GRACE_MS;
  }
  let alive = true;
  try {
    alive = Boolean(pidAlive(payload.pid));
  } catch {
    alive = true;
  }
  if (!alive) return true;
  return currentTime - payload.acquiredAt >= maxLeaseMs;
}

function unlinkIfExists(filePath: string): void {
  try {
    unlinkSync(filePath);
  } catch {
    // Another process may have already removed it.
  }
}

function tryWriteExclusive(filePath: string, content: string): boolean {
  let fd: number | undefined;
  let created = false;
  try {
    fd = openSync(filePath, 'wx', 0o600);
    created = true;
    writeSync(fd, content, 0, 'utf8');
    return true;
  } catch (error) {
    if (!created && (error as NodeJS.ErrnoException).code === 'EEXIST') return false;
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // Ignore close errors before unlinking partially written lock.
      }
      fd = undefined;
    }
    if (created) unlinkIfExists(filePath);
    throw error;
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // Ignore close errors after write.
      }
    }
  }
}

function withSlotMutex<T>(
  lockPath: string,
  now: () => number,
  pidAlive: (pid: number) => boolean,
  fn: () => T,
  maxSpinMs = 0,
): { acquired: true; value: T } | { acquired: false } {
  const reclaimPath = `${lockPath}.reclaim`;
  const reclaimToken = randomBytes(8).toString('hex');
  const deadline = maxSpinMs > 0 ? Date.now() + maxSpinMs : 0;
  let staleClears = 0;

  while (true) {
    const reclaimBody = JSON.stringify({
      pid: process.pid,
      acquiredAt: now(),
      token: reclaimToken,
    } satisfies LockPayload);

    if (tryWriteExclusive(reclaimPath, reclaimBody)) {
      try {
        return { acquired: true, value: fn() };
      } finally {
        try {
          const current = parseLockPayload(readFileSync(reclaimPath, 'utf8'));
          if (current?.token === reclaimToken) {
            unlinkIfExists(reclaimPath);
          }
        } catch {
          // Already removed.
        }
      }
    }

    if (staleClears < 3 && isLockStale(reclaimPath, RECLAIM_LOCK_STALE_MS, now, pidAlive)) {
      staleClears++;
      unlinkIfExists(reclaimPath);
      continue;
    }
    if (maxSpinMs <= 0 || Date.now() >= deadline) {
      return { acquired: false };
    }
  }
}

function tryReclaimAndAcquire(
  lockPath: string,
  body: string,
  maxLeaseMs: number,
  now: () => number,
  pidAlive: (pid: number) => boolean,
): boolean {
  const result = withSlotMutex(lockPath, now, pidAlive, () => {
    if (!isLockStale(lockPath, maxLeaseMs, now, pidAlive)) return false;
    unlinkIfExists(lockPath);
    return tryWriteExclusive(lockPath, body);
  });
  return result.acquired && result.value;
}

function tryAcquireSlotIndex(
  dir: string,
  prefix: string,
  slot: number,
  maxLeaseMs: number,
  now: () => number,
  pidAlive: (pid: number) => boolean,
): CheckSlotLease | null {
  const lockPath = join(dir, `${prefix}-${slot}.lock`);
  const token = randomBytes(12).toString('hex');
  const body = JSON.stringify({
    pid: process.pid,
    acquiredAt: now(),
    token,
  } satisfies LockPayload);

  if (!tryWriteExclusive(lockPath, body)) {
    if (
      !isLockStale(lockPath, maxLeaseMs, now, pidAlive) ||
      !tryReclaimAndAcquire(lockPath, body, maxLeaseMs, now, pidAlive)
    ) {
      return null;
    }
  }

  let released = false;
  const release = (): void => {
    if (released) return;
    released = true;
    process.off('exit', onExit);
    withSlotMutex(
      lockPath,
      now,
      pidAlive,
      () => {
        try {
          const current = parseLockPayload(readFileSync(lockPath, 'utf8'));
          if (current?.token === token) {
            unlinkIfExists(lockPath);
          }
        } catch {
          // Lock already removed or unreadable.
        }
      },
      100,
    );
  };
  const onExit = (): void => {
    release();
  };
  process.once('exit', onExit);

  return { slot, lockPath, token, release };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function inspectActiveSlots(
  dir: string,
  prefix: string,
  slots: number,
  now: () => number,
  pidAlive: (pid: number) => boolean,
): ActiveSlotHolder[] {
  const currentTime = now();
  const holders: ActiveSlotHolder[] = [];
  for (let slot = 0; slot < slots; slot++) {
    const lockPath = join(dir, `${prefix}-${slot}.lock`);
    try {
      const payload = parseLockPayload(readFileSync(lockPath, 'utf8'));
      if (!payload) continue;
      let alive = true;
      try {
        alive = Boolean(pidAlive(payload.pid));
      } catch {
        alive = true;
      }
      holders.push({
        slot,
        pid: payload.pid,
        elapsedMs: Math.max(0, currentTime - payload.acquiredAt),
        alive,
      });
    } catch {
      // Slot may have just been released between polls.
    }
  }
  return holders;
}

/**
 * Acquires one of `slots` cross-worktree Phase 2a locks (`null` when slot locking is disabled).
 * Waits with jittered polling until a slot opens or a dead/expired holder's lock is reclaimed.
 */
export async function acquireCheckSlot(
  options: AcquireCheckSlotOptions = {},
): Promise<CheckSlotLease | null> {
  const opts = options && typeof options === 'object' && !Array.isArray(options) ? options : {};
  const env = opts.env ?? process.env;
  const slots =
    typeof opts.slots === 'number' && Number.isFinite(opts.slots)
      ? opts.slots <= 0
        ? 0
        : Math.min(MAX_CHECK_SLOTS, Math.floor(opts.slots))
      : resolveCheckSlots(env);
  if (slots === 0) return null;

  const prefix = sanitizeSlotPrefix(opts.prefix, 'check');
  const dir =
    typeof opts.dir === 'string' && opts.dir.trim().length > 0
      ? opts.dir.trim()
      : defaultCheckSlotDir(env);
  const maxLeaseMs =
    typeof opts.maxLeaseMs === 'number' && Number.isFinite(opts.maxLeaseMs) && opts.maxLeaseMs >= 0
      ? opts.maxLeaseMs
      : DEFAULT_CHECK_SLOT_MAX_LEASE_MS;
  const waitTimeoutMs =
    typeof opts.waitTimeoutMs === 'number' &&
    Number.isFinite(opts.waitTimeoutMs) &&
    opts.waitTimeoutMs >= 0
      ? opts.waitTimeoutMs
      : resolveCheckWaitTimeoutMs(env);
  const pollIntervalMs =
    typeof opts.pollIntervalMs === 'number' &&
    Number.isFinite(opts.pollIntervalMs) &&
    opts.pollIntervalMs >= 0
      ? Math.min(opts.pollIntervalMs, MAX_TIMEOUT_MS)
      : DEFAULT_POLL_INTERVAL_MS;
  const progressIntervalMs =
    typeof opts.progressIntervalMs === 'number' &&
    Number.isFinite(opts.progressIntervalMs) &&
    opts.progressIntervalMs > 0
      ? opts.progressIntervalMs
      : DEFAULT_CHECK_PROGRESS_INTERVAL_MS;
  const pidAlive = typeof opts.isPidAlive === 'function' ? opts.isPidAlive : isPidAlive;
  const rawNow = typeof opts.now === 'function' ? opts.now : Date.now;
  const now = () => safeNow(rawNow);
  const shouldAbort = typeof opts.shouldAbort === 'function' ? opts.shouldAbort : undefined;
  const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : undefined;

  mkdirSync(dir, { recursive: true });

  const startOffset = process.pid % slots;
  const startedAt = now();
  const deadline = startedAt + waitTimeoutMs;
  let lastProgressAt: number | undefined;
  let onWait = opts.onWait;

  while (true) {
    if (shouldAbort?.()) {
      throw new Error(`Aborted waiting for Phase 2a check slot (${prefix})`);
    }
    for (let i = 0; i < slots; i++) {
      const slot = (startOffset + i) % slots;
      const lease = tryAcquireSlotIndex(dir, prefix, slot, maxLeaseMs, now, pidAlive);
      if (lease) return lease;
    }
    const current = now();
    if (current >= deadline) {
      const active = formatActiveSlotHolders(inspectActiveSlots(dir, prefix, slots, now, pidAlive));
      throw new Error(
        `Timed out after ${waitTimeoutMs}ms waiting for a Phase 2a check slot (${prefix}, slots=${slots}, dir=${dir}, active: ${active})`,
      );
    }
    if (
      onProgress &&
      (lastProgressAt === undefined || current - lastProgressAt >= progressIntervalMs)
    ) {
      lastProgressAt = current;
      try {
        onProgress({
          prefix,
          slots,
          waitedMs: Math.max(0, current - startedAt),
          remainingMs: Math.max(0, deadline - current),
          holders: inspectActiveSlots(dir, prefix, slots, now, pidAlive),
        });
      } catch {
        // Never allow diagnostic logging failures to abort slot acquisition.
      }
    }
    if (onWait) {
      await onWait();
      onWait = undefined;
    }
    const jitter = Math.floor(Math.random() * Math.max(10, Math.floor(pollIntervalMs / 2)));
    await sleep(Math.min(MAX_TIMEOUT_MS, pollIntervalMs + jitter));
  }
}
