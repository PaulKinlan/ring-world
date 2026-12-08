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
 */
export function defaultSlotDir(
  env: Record<string, string | undefined> = process.env,
  platform: string = process.platform,
): string {
  const override = env.ARCWARD_BROWSER_SLOT_DIR?.trim();
  if (override) return override;
  if (platform === 'win32') {
    return join(tmpdir(), 'arcward-testkit-browser-slots');
  }
  const uid = typeof process.getuid === 'function' ? String(process.getuid()) : 'user';
  return join('/tmp', `arcward-testkit-browser-slots-${uid}`);
}

/**
 * Parses `ARCWARD_BROWSER_SLOTS` when set to a positive integer, otherwise returns
 * `DEFAULT_BROWSER_SLOTS`.
 */
export function defaultBrowserSlots(env: Record<string, string | undefined> = process.env): number {
  const raw = env.ARCWARD_BROWSER_SLOTS?.trim();
  if (!raw) return DEFAULT_BROWSER_SLOTS;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 1) return DEFAULT_BROWSER_SLOTS;
  return parsed;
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
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<LockPayload>;
    if (
      typeof parsed.pid === 'number' &&
      typeof parsed.acquiredAt === 'number' &&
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
  if (!pidAlive(payload.pid)) {
    return true;
  }
  return currentTime - payload.acquiredAt >= maxLeaseMs;
}

function tryWriteExclusive(filePath: string, content: string): boolean {
  let fd: number | undefined;
  try {
    fd = openSync(filePath, 'wx', 0o600);
    writeSync(fd, content, 0, 'utf8');
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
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
 * Race-free stale lock reclamation: acquires a short-lived `<lock>.reclaim` mutex,
 * re-verifies that `<lock>` is still stale, and only then unlinks `<lock>`.
 */
function tryReclaimStaleLock(
  lockPath: string,
  maxLeaseMs: number,
  now: () => number,
  pidAlive: (pid: number) => boolean,
): boolean {
  const reclaimPath = `${lockPath}.reclaim`;
  const reclaimToken = randomBytes(8).toString('hex');
  const reclaimBody = JSON.stringify({
    pid: process.pid,
    acquiredAt: now(),
    token: reclaimToken,
  } satisfies LockPayload);

  if (!tryWriteExclusive(reclaimPath, reclaimBody)) {
    // If the reclaim mutex itself was abandoned by a crashed process, clear it once.
    if (isLockStale(reclaimPath, RECLAIM_LOCK_STALE_MS, now, pidAlive)) {
      unlinkIfExists(reclaimPath);
    }
    return false;
  }

  try {
    if (!isLockStale(lockPath, maxLeaseMs, now, pidAlive)) {
      return false;
    }
    unlinkIfExists(lockPath);
    return true;
  } finally {
    unlinkIfExists(reclaimPath);
  }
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
      isLockStale(lockPath, maxLeaseMs, now, pidAlive) &&
      tryReclaimStaleLock(lockPath, maxLeaseMs, now, pidAlive)
    ) {
      if (!tryWriteExclusive(lockPath, body)) {
        return null;
      }
    } else {
      return null;
    }
  }

  let released = false;
  const release = (): void => {
    if (released) return;
    released = true;
    process.off('exit', onExit);
    // Verify we still own this lock before unlinking so a delayed release after
    // lease expiry can never remove another process's active lock.
    try {
      const current = parseLockPayload(readFileSync(lockPath, 'utf8'));
      if (current?.token === token) {
        unlinkIfExists(lockPath);
      }
    } catch {
      // Lock already removed or unreadable.
    }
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
  const slots = Math.max(1, Math.floor(options.slots ?? defaultBrowserSlots()));
  const prefix = options.prefix ?? 'slot';
  const dir = options.dir ?? defaultSlotDir();
  const maxLeaseMs = options.maxLeaseMs ?? DEFAULT_SLOT_MAX_LEASE_MS;
  const waitTimeoutMs = options.waitTimeoutMs ?? DEFAULT_SLOT_WAIT_TIMEOUT_MS;
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const pidAlive = options.isPidAlive ?? isPidAlive;
  const now = options.now ?? Date.now;
  const shouldAbort = options.shouldAbort;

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
    await sleep(pollIntervalMs + jitter);
  }
}
