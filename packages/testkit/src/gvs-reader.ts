// Cross-worktree Global Virtual Store (GVS) reader coordination and Playwright import retry (#6206).
//
// Coordinates standalone Vitest browser runs (`resilientPlaywright`, `startSharedBrowserServer`)
// against `tools/check/src/gvs-install.ts` and root `.pnpmfile.cjs` using the shared host lock
// directory (`ARCWARD_CHECK_SLOT_DIR` -> `gvs-install-gate` / `gvs-reader-<token>`).
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type AcquireSlotOptions,
  acquireBrowserSlot,
  acquireRefCountedSlot,
  type RefCountedSlotEntry,
  type SlotLease,
} from './browser-slots.ts';

/** Environment variable disabling cross-worktree GVS locking (`0`/`false`/`off`/`none`). */
export const GVS_LOCK_ENV = 'ARCWARD_GVS_LOCK';

/** Environment variable indicating a parent runner already holds a GVS reader lease. */
export const GVS_READER_HELD_ENV = 'ARCWARD_GVS_READER_HELD';

/** Shared lock directory env var matching `@arcward/tool-check`'s check/GVS slot directory. */
export const CHECK_SLOT_DIR_ENV = 'ARCWARD_CHECK_SLOT_DIR';

const GVS_GATE_PREFIX = 'gvs-install-gate';
const DEFAULT_GVS_READER_WAIT_MS = 30 * 60_000;
const DEFAULT_GVS_READER_LEASE_MS = 30 * 60_000;
const DEFAULT_IMPORT_MAX_ATTEMPTS = 6;
const DEFAULT_IMPORT_BACKOFF_MS = 150;
const MAX_ERROR_CAUSE_DEPTH = 6;
const NOOP_LEASE: SlotLease = { slot: 0, lockPath: '', token: '', release() {} };

const TRANSIENT_ERROR_CODES = new Set(['ERR_MODULE_NOT_FOUND', 'MODULE_NOT_FOUND', 'ENOENT']);
const TRANSIENT_MESSAGE_RE =
  /cannot find (?:module|package)|err_module_not_found|\benoent\b|failed to load url/i;
const PLAYWRIGHT_GVS_TARGET_RE = /playwright|corebundle|[\\/]links[\\/]|virtual-store/i;
const NON_TRANSIENT_PLAYWRIGHT_RE =
  /executable doesn't exist|please run the following command to download new browsers|\beacces\b|permission denied/i;

export interface GvsReaderLeaseOptions
  extends Pick<
    AcquireSlotOptions,
    'dir' | 'maxLeaseMs' | 'waitTimeoutMs' | 'pollIntervalMs' | 'shouldAbort' | 'isPidAlive' | 'now'
  > {
  /** Override environment map (primarily for unit tests). */
  env?: Record<string, string | undefined>;
}

export interface ImportPlaywrightOptions<T = typeof import('playwright')> {
  /** Custom dynamic importer (defaults to `() => import('playwright')`, primarily for tests). */
  importer?: () => Promise<T>;
  /** Maximum attempts after transient GVS module-resolution misses (default: `6`). */
  maxAttempts?: number;
  /** Linear backoff base in ms between retry attempts (default: `150`). */
  backoffMs?: number;
  /** Optional abort check between attempts. */
  shouldAbort?: () => boolean;
}

const sharedProcessReaders = new Map<string, RefCountedSlotEntry>();

function ownEnvString(env: Record<string, string | undefined>, key: string): string {
  if (!Object.hasOwn(env, key)) return '';
  const value = env[key];
  return typeof value === 'string' ? value.trim() : '';
}

function isDisabledFlag(raw: string): boolean {
  const lower = raw.toLowerCase();
  return lower === '0' || lower === 'false' || lower === 'off' || lower === 'none';
}

function isTruthyFlag(raw: string): boolean {
  const lower = raw.toLowerCase();
  return lower === '1' || lower === 'true' || lower === 'yes' || lower === 'on';
}

function safeNow(now: () => number): number {
  try {
    const value = now();
    return Number.isFinite(value) ? value : Date.now();
  } catch {
    return Date.now();
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/** Resolves the host-wide GVS/check lock directory (`ARCWARD_CHECK_SLOT_DIR` or `os.tmpdir()/arcward-check-slots`). */
export function defaultGvsSlotDir(env: Record<string, string | undefined> = process.env): string {
  const override = ownEnvString(env, CHECK_SLOT_DIR_ENV);
  if (override) return override;
  return join(tmpdir(), 'arcward-check-slots');
}

/**
 * Registers a concurrent `gvs-reader-<token>` marker behind `gvs-install-gate` in the shared
 * check slot directory so parallel `pnpm install` processes wait until standalone Vitest runs exit.
 */
export async function acquireGvsReaderLease(
  options: GvsReaderLeaseOptions = {},
): Promise<SlotLease> {
  const opts = options && typeof options === 'object' && !Array.isArray(options) ? options : {};
  const env = opts.env ?? process.env;
  if (
    isDisabledFlag(ownEnvString(env, GVS_LOCK_ENV)) ||
    isTruthyFlag(ownEnvString(env, GVS_READER_HELD_ENV))
  ) {
    return NOOP_LEASE;
  }

  const dir =
    typeof opts.dir === 'string' && opts.dir.trim().length > 0
      ? opts.dir.trim()
      : defaultGvsSlotDir(env);
  const nowFn = typeof opts.now === 'function' ? opts.now : Date.now;
  const waitTimeoutMs =
    typeof opts.waitTimeoutMs === 'number' &&
    Number.isFinite(opts.waitTimeoutMs) &&
    opts.waitTimeoutMs >= 0
      ? opts.waitTimeoutMs
      : DEFAULT_GVS_READER_WAIT_MS;
  const maxLeaseMs =
    typeof opts.maxLeaseMs === 'number' && Number.isFinite(opts.maxLeaseMs) && opts.maxLeaseMs >= 0
      ? opts.maxLeaseMs
      : DEFAULT_GVS_READER_LEASE_MS;
  const deadline = safeNow(nowFn) + waitTimeoutMs;
  const remainingWaitMs = (): number => Math.max(0, deadline - safeNow(nowFn));

  const gate = await acquireBrowserSlot({
    dir,
    slots: 1,
    prefix: GVS_GATE_PREFIX,
    maxLeaseMs,
    waitTimeoutMs: remainingWaitMs(),
    pollIntervalMs: opts.pollIntervalMs,
    shouldAbort: opts.shouldAbort,
    isPidAlive: opts.isPidAlive,
    now: opts.now,
  });

  try {
    return await acquireBrowserSlot({
      dir,
      slots: 1,
      prefix: `gvs-reader-${gate.token}`,
      maxLeaseMs,
      waitTimeoutMs: remainingWaitMs(),
      pollIntervalMs: opts.pollIntervalMs,
      shouldAbort: opts.shouldAbort,
      isPidAlive: opts.isPidAlive,
      now: opts.now,
    });
  } finally {
    gate.release();
  }
}

/**
 * Acquires a process-wide ref-counted GVS reader lease so multiple Vitest browser projects
 * in the same process hold one shared `gvs-reader-*` lock without re-acquiring per project.
 */
export async function acquireProcessGvsReader(
  options: GvsReaderLeaseOptions = {},
): Promise<SlotLease> {
  const opts = options && typeof options === 'object' && !Array.isArray(options) ? options : {};
  const env = opts.env ?? process.env;
  const enabled = !isDisabledFlag(ownEnvString(env, GVS_LOCK_ENV));
  const held = isTruthyFlag(ownEnvString(env, GVS_READER_HELD_ENV));
  if (!enabled || held) {
    return NOOP_LEASE;
  }

  const dir =
    typeof opts.dir === 'string' && opts.dir.trim().length > 0
      ? opts.dir.trim()
      : defaultGvsSlotDir(env);

  return acquireRefCountedSlot(
    sharedProcessReaders,
    dir,
    (shouldAbort) => acquireGvsReaderLease({ ...opts, dir, env, shouldAbort }),
    opts.shouldAbort,
  );
}

/**
 * Detects transient module-load failures caused by `pnpm` mutating shared GVS `<store>/links`
 * directories mid-import (for example `Cannot find module '.../playwright-core/package.json'`).
 */
export function isTransientGvsPlaywrightError(error: unknown): boolean {
  let cursor: unknown = error;
  for (let depth = 0; depth < MAX_ERROR_CAUSE_DEPTH && cursor != null; depth++) {
    let message = '';
    let code = '';
    if (cursor instanceof Error) {
      message = cursor.message;
      const errCode = (cursor as NodeJS.ErrnoException).code;
      if (typeof errCode === 'string') code = errCode;
      cursor = cursor.cause;
    } else if (typeof cursor === 'object') {
      const obj = cursor as { message?: unknown; code?: unknown; cause?: unknown };
      if (typeof obj.message === 'string') message = obj.message;
      if (typeof obj.code === 'string') code = obj.code;
      cursor = obj.cause;
    } else {
      message = String(cursor);
      cursor = null;
    }

    if (NON_TRANSIENT_PLAYWRIGHT_RE.test(message)) {
      return false;
    }
    const looksMissing = TRANSIENT_ERROR_CODES.has(code) || TRANSIENT_MESSAGE_RE.test(message);
    if (looksMissing && PLAYWRIGHT_GVS_TARGET_RE.test(message)) {
      return true;
    }
  }
  return false;
}

/**
 * Imports `playwright` with bounded retries on transient GVS virtual-store relink misses.
 */
export async function importPlaywrightWithRetry<T = typeof import('playwright')>(
  options: ImportPlaywrightOptions<T> = {},
): Promise<T> {
  const importer = options.importer ?? (() => import('playwright') as unknown as Promise<T>);
  const maxAttempts =
    typeof options.maxAttempts === 'number' && Number.isFinite(options.maxAttempts)
      ? Math.max(1, Math.floor(options.maxAttempts))
      : DEFAULT_IMPORT_MAX_ATTEMPTS;
  const backoffMs =
    typeof options.backoffMs === 'number' &&
    Number.isFinite(options.backoffMs) &&
    options.backoffMs >= 0
      ? options.backoffMs
      : DEFAULT_IMPORT_BACKOFF_MS;
  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (options.shouldAbort?.()) {
      throw new Error('Aborted Playwright import before loading playwright');
    }
    try {
      return await importer();
    } catch (error) {
      lastError = error;
      if (
        attempt >= maxAttempts ||
        options.shouldAbort?.() ||
        !isTransientGvsPlaywrightError(error)
      ) {
        throw error;
      }
    }
    if (backoffMs > 0) {
      await sleep(backoffMs * attempt);
    }
  }

  throw lastError;
}
