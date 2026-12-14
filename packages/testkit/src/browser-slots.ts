// Cross-process slot semaphore backed by atomic lock files (`O_CREAT | O_EXCL`).
//
// Why this exists (issue #354):
// When `turbo run test` or several agents run browser tests at once on one machine,
// launching 10-30 Chromium instances simultaneously causes macOS Chrome for Testing
// to occasionally deadlock during startup (hanging until Vitest's 60s connect timeout)
// and saturates CPU/GPU. Bounding how many Chromium instances launch and run at once
// across all worktrees and processes eliminates both the deadlock and the contention.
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
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Default max concurrent Chromium browser test instances per host across all processes. */
export const DEFAULT_BROWSER_SLOTS = 3;

/** Hard upper bound on slot pool size so malformed env/options cannot spin indefinitely. */
export const MAX_BROWSER_SLOTS = 64;

/** Maximum length of a lock file prefix. */
const MAX_SLOT_PREFIX_CHARS = 64;

/** Maximum byte/character length parsed from a single slot lock file. */
const MAX_LOCK_PAYLOAD_CHARS = 4096;

/**
 * Default max concurrent Chromium browser test instances on CI runners (`CI=true`).
 * Paired with `CI_BROWSER_MAX_WORKERS = 1`, this bounds total concurrent SwiftShader tabs
 * across `turbo --concurrency=3` to at most 2 (instead of 3 x 4 = 12) while keeping a
 * second slot free so fast browser packages do not wait behind `@arcward/render` (issue #639).
 */
export const CI_BROWSER_SLOTS = 2;

/** Default lease duration before a browser slot lock is considered abandoned (15 min). */
export const DEFAULT_SLOT_MAX_LEASE_MS = 15 * 60_000;

/** Default maximum wait time to acquire a slot across concurrent agents (5 min). */
export const DEFAULT_SLOT_WAIT_TIMEOUT_MS = 5 * 60_000;

/** Grace period before an empty/unparseable lock file is treated as a crashed write. */
const EMPTY_LOCK_GRACE_MS = 5_000;

/** Base poll interval while waiting for a free slot. */
const DEFAULT_POLL_INTERVAL_MS = 60;

/** Stale threshold for the short-lived per-slot reclaim mutex. */
const RECLAIM_LOCK_STALE_MS = 5_000;

/** Maximum safe 32-bit signed delay for `setTimeout`. */
const MAX_TIMEOUT_MS = 2_147_483_647;

function safeNow(now: () => number): number {
  try {
    const t = now();
    return Number.isFinite(t) ? t : Date.now();
  } catch {
    return Date.now();
  }
}

export interface SlotLease {
  readonly slot: number;
  readonly lockPath: string;
  readonly token: string;
  release(): void;
}

export interface AcquireSlotOptions {
  /** Number of slots in this pool (default: `defaultBrowserSlots()`). */
  slots?: number;
  /** Lock file prefix (default: `'slot'`). */
  prefix?: string;
  /** Directory storing lock files (default: shared host-wide temp directory). */
  dir?: string;
  /** Maximum age of an existing lock before it is reclaimed as stale. */
  maxLeaseMs?: number;
  /** Maximum time to wait for a free slot before throwing. */
  waitTimeoutMs?: number;
  /** Base delay between polls while all slots are occupied. */
  pollIntervalMs?: number;
  /** Optional predicate checked while waiting; returning true aborts acquisition. */
  shouldAbort?: () => boolean;
  /** Override PID liveness probe (for deterministic unit tests). */
  isPidAlive?: (pid: number) => boolean;
  /** Override clock (for deterministic unit tests). */
  now?: () => number;
}

interface LockPayload {
  pid: number;
  acquiredAt: number;
  token: string;
}

/**
 * Shared lock directory across all shells, worktrees, and `turbo` tasks on the same host.
 * On POSIX, `/tmp` is used directly (scoped by UID) because `turbo` can strip `TMPDIR`,
 * which would otherwise split direct `vitest` runs (`/var/folders/...`) from `turbo` runs (`/tmp`).
 *
 * Note: `ARCWARD_BROWSER_SLOT_DIR` and `ARCWARD_BROWSER_SLOTS` apply directly in `vitest`
 * runs and unit tests; `turbo.json` strips non-pass-through env vars unless listed in
 * `globalPassThroughEnv` (tracked separately from this `packages/testkit`-scoped change).
 */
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

function sanitizeSlotPrefix(raw: unknown, fallback = 'slot'): string {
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

export function defaultSlotDir(
  env: Record<string, string | undefined> = process.env,
  platform: string = process.platform,
): string {
  const override = ownEnvString(env, 'ARCWARD_BROWSER_SLOT_DIR');
  if (override) return override;
  if (platform === 'win32') {
    return join(tmpdir(), 'arcward-testkit-browser-slots');
  }
  const uid = typeof process.getuid === 'function' ? String(process.getuid()) : 'user';
  return join('/tmp', `arcward-testkit-browser-slots-${uid}`);
}

/** True when running under a CI environment (`CI` set and not `'0'` or `'false'`). */
export function isCiEnv(env: Record<string, string | undefined> = process.env): boolean {
  const raw = ownEnvString(env, 'CI').toLowerCase();
  return Boolean(raw && raw !== '0' && raw !== 'false');
}

/**
 * Parses `ARCWARD_BROWSER_SLOTS` when set to a positive integer, otherwise returns
 * `CI_BROWSER_SLOTS` on CI (`CI=true`) or `DEFAULT_BROWSER_SLOTS` locally.
 */
export function defaultBrowserSlots(env: Record<string, string | undefined> = process.env): number {
  const fallback = isCiEnv(env) ? CI_BROWSER_SLOTS : DEFAULT_BROWSER_SLOTS;
  const raw = ownEnvString(env, 'ARCWARD_BROWSER_SLOTS');
  if (!raw || !/^[1-9]\d*$/.test(raw)) return fallback;
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 1) return fallback;
  return Math.min(MAX_BROWSER_SLOTS, parsed);
}

/**
 * Returns true if the process with `pid` appears to be alive.
 * `EPERM` means the process exists under another user; `ESRCH` means it is gone.
 */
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
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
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
  if (!alive) {
    return true;
  }
  return currentTime - payload.acquiredAt >= maxLeaseMs;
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
    if (created) {
      unlinkIfExists(filePath);
    }
    throw error;
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // Ignore close errors after unlink/failure.
      }
    }
  }
}

function unlinkIfExists(filePath: string): void {
  try {
    unlinkSync(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      // Best effort cleanup; another process may have already removed it.
    }
  }
}

/**
 * Acquires the short-lived per-slot `<lock>.reclaim` mutex synchronously, runs `fn`, and
 * removes the mutex. Coordinates stale reclamation and token-verified release so a delayed
 * release from an expired holder can never delete a replacement holder's lock file.
 */
function withSlotMutex<T>(
  lockPath: string,
  now: () => number,
  pidAlive: (pid: number) => boolean,
  fn: () => T,
  maxSpinMs = 0,
): { acquired: true; value: T } | { acquired: false } {
  const reclaimPath = `${lockPath}.reclaim`;
  const reclaimToken = randomBytes(8).toString('hex');
  // Always use wall-clock time for spin bounding so deterministic mocked clocks cannot loop.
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

/**
 * Race-free stale lock reclamation + immediate re-acquisition: holds `<lock>.reclaim`
 * across re-check, unlink, and `tryWriteExclusive(lockPath, body)` so no competing
 * reclaimer or delayed release can interleave between unlink and creation.
 */
function tryReclaimAndAcquire(
  lockPath: string,
  body: string,
  maxLeaseMs: number,
  now: () => number,
  pidAlive: (pid: number) => boolean,
): boolean {
  const result = withSlotMutex(lockPath, now, pidAlive, () => {
    if (!isLockStale(lockPath, maxLeaseMs, now, pidAlive)) {
      return false;
    }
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
): SlotLease | null {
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
    // Hold the per-slot mutex across the token check and unlink so an expired holder's
    // delayed release can never interleave with a replacement acquisition and unlink the
    // new owner's lock file.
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

/**
 * Acquires one of `slots` cross-process locks, waiting with jittered polling until a slot
 * becomes free (or a dead holder's lock is reclaimed).
 */
export async function acquireBrowserSlot(options: AcquireSlotOptions = {}): Promise<SlotLease> {
  const opts = options && typeof options === 'object' && !Array.isArray(options) ? options : {};
  const slots =
    typeof opts.slots === 'number' && Number.isFinite(opts.slots)
      ? Math.min(MAX_BROWSER_SLOTS, Math.max(1, Math.floor(opts.slots)))
      : defaultBrowserSlots();
  const prefix = sanitizeSlotPrefix(opts.prefix, 'slot');
  const dir =
    typeof opts.dir === 'string' && opts.dir.trim().length > 0 ? opts.dir.trim() : defaultSlotDir();
  const maxLeaseMs =
    typeof opts.maxLeaseMs === 'number' && Number.isFinite(opts.maxLeaseMs) && opts.maxLeaseMs >= 0
      ? opts.maxLeaseMs
      : DEFAULT_SLOT_MAX_LEASE_MS;
  const waitTimeoutMs =
    typeof opts.waitTimeoutMs === 'number' &&
    Number.isFinite(opts.waitTimeoutMs) &&
    opts.waitTimeoutMs >= 0
      ? opts.waitTimeoutMs
      : DEFAULT_SLOT_WAIT_TIMEOUT_MS;
  const pollIntervalMs =
    typeof opts.pollIntervalMs === 'number' &&
    Number.isFinite(opts.pollIntervalMs) &&
    opts.pollIntervalMs >= 0
      ? Math.min(opts.pollIntervalMs, MAX_TIMEOUT_MS)
      : DEFAULT_POLL_INTERVAL_MS;
  const pidAlive = typeof opts.isPidAlive === 'function' ? opts.isPidAlive : isPidAlive;
  const rawNow = typeof opts.now === 'function' ? opts.now : Date.now;
  const now = () => safeNow(rawNow);
  const shouldAbort = typeof opts.shouldAbort === 'function' ? opts.shouldAbort : undefined;

  mkdirSync(dir, { recursive: true });

  // Offset the starting probe slot by PID so concurrent processes don't all hammer slot-0 first.
  const startOffset = process.pid % slots;
  const deadline = now() + waitTimeoutMs;

  while (true) {
    if (shouldAbort?.()) {
      throw new Error(`Aborted waiting for browser test slot (${prefix})`);
    }
    for (let i = 0; i < slots; i++) {
      const slot = (startOffset + i) % slots;
      const lease = tryAcquireSlotIndex(dir, prefix, slot, maxLeaseMs, now, pidAlive);
      if (lease) return lease;
    }
    if (now() >= deadline) {
      throw new Error(
        `Timed out after ${waitTimeoutMs}ms waiting for a browser test slot (${prefix}, slots=${slots}, dir=${dir})`,
      );
    }
    const jitter = Math.floor(Math.random() * Math.max(10, Math.floor(pollIntervalMs / 2)));
    await sleep(Math.min(MAX_TIMEOUT_MS, pollIntervalMs + jitter));
  }
}

export interface RefCountedSlotEntry {
  lease: SlotLease | null;
  pending: Promise<SlotLease> | null;
  refs: number;
  abortChecks: Set<() => boolean>;
}

/**
 * Shares one cross-process `SlotLease` across concurrent callers inside the same process using
 * reference counting, preventing self-deadlock while releasing once the final caller closes.
 */
export async function acquireRefCountedSlot(
  registry: Map<string, RefCountedSlotEntry>,
  key: string,
  acquire: (shouldAbort: () => boolean) => Promise<SlotLease>,
  shouldAbort?: () => boolean,
): Promise<SlotLease> {
  const check = typeof shouldAbort === 'function' ? shouldAbort : () => false;

  let entry = registry.get(key);
  if (!entry) {
    entry = { lease: null, pending: null, refs: 0, abortChecks: new Set() };
    registry.set(key, entry);
  }
  const activeEntry = entry;
  activeEntry.refs++;
  activeEntry.abortChecks.add(check);

  if (!activeEntry.lease && !activeEntry.pending) {
    activeEntry.pending = acquire(
      () =>
        activeEntry.abortChecks.size > 0 &&
        Array.from(activeEntry.abortChecks).every((predicate) => {
          try {
            return Boolean(predicate());
          } catch {
            return false;
          }
        }),
    );
  }
  const pendingPromise = activeEntry.pending;

  let lease: SlotLease;
  try {
    lease = activeEntry.lease ?? (await (pendingPromise as Promise<SlotLease>));
    if (registry.get(key) === activeEntry) {
      activeEntry.lease = lease;
      if (activeEntry.pending === pendingPromise) {
        activeEntry.pending = null;
      }
    }
  } catch (error) {
    activeEntry.abortChecks.delete(check);
    if (activeEntry.pending === pendingPromise) {
      activeEntry.pending = null;
    }
    activeEntry.refs--;
    if (activeEntry.refs === 0 && registry.get(key) === activeEntry) {
      registry.delete(key);
    }
    throw error;
  } finally {
    activeEntry.abortChecks.delete(check);
  }

  let released = false;
  return {
    slot: lease.slot,
    lockPath: lease.lockPath,
    token: lease.token,
    release() {
      if (released) return;
      released = true;
      activeEntry.refs--;
      if (activeEntry.refs <= 0) {
        if (registry.get(key) === activeEntry) {
          registry.delete(key);
        }
        lease.release();
      }
    },
  };
}
