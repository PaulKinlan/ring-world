// Shared per-Vitest-run D1 migration template + transient Wrangler retry helper (#5184).
//
// `apps/collector` has 13+ `*.worker.test.ts` files (15+ `startTestWorker()` calls) that previously
// each spawned `wrangler d1 migrations apply OBS_DB --local --persist-to <state>` in parallel.
// Each `wrangler` subprocess boots its own temporary Miniflare/workerd HTTP listener on 127.0.0.1,
// which under multi-package Turbo CPU load intermittently trips `connect ETIMEDOUT 127.0.0.1:<port>`.
//
// Running real `wrangler d1 migrations apply` ONCE lazily into a per-run template directory (guarded
// by an atomic POSIX `mkdir` lock + in-process single-flight promise + transient retry backoff) and
// `cpSync`-ing that migrated SQLite state into each test's isolated temp directory keeps real
// Wrangler migration validation, preserves full per-test DB isolation, eliminates concurrent
// Wrangler port contention, and speeds up every collector worker test file.
import { existsSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const TRANSIENT_WRANGLER_RE =
  /ETIMEDOUT|ECONNREFUSED|ECONNRESET|EADDRINUSE|EPIPE|fetch failed|socket hang up|Unable to establish a connection/i;

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/** Extracts combined diagnostic text from a Node `execFile` error or generic `Error`. */
function errorText(err: unknown): string {
  if (!err || typeof err !== 'object') return String(err ?? '');
  const e = err as {
    readonly message?: unknown;
    readonly code?: unknown;
    readonly stderr?: unknown;
    readonly stdout?: unknown;
    readonly cause?: unknown;
  };
  const parts = [e.code, e.message, e.stderr, e.stdout];
  if (e.cause) parts.push(errorText(e.cause));
  return parts
    .filter((p) => p !== undefined && p !== null && p !== '')
    .map(String)
    .join('\n');
}

/** True when a `wrangler d1 migrations apply` error is a transient local socket/startup failure. */
export function isTransientWranglerError(err: unknown): boolean {
  return TRANSIENT_WRANGLER_RE.test(errorText(err));
}

const LOOPBACK_CONNECT_RE = /\bconnect\s+(ETIMEDOUT|ECONNREFUSED)\b/i;

/**
 * True only when a `fetch` failure happened before a loopback TCP socket connected (`ETIMEDOUT` /
 * `ECONNREFUSED`), never mid-response (`ECONNRESET`), so non-idempotent POST retries stay safe.
 */
export function isTransientLoopbackConnectError(err: unknown): boolean {
  let cur: unknown = err;
  for (let depth = 0; cur && typeof cur === 'object' && depth < 8; depth++) {
    const e = cur as {
      readonly code?: unknown;
      readonly message?: unknown;
      readonly cause?: unknown;
    };
    if (e.code === 'ETIMEDOUT' || e.code === 'ECONNREFUSED') return true;
    if (typeof e.message === 'string' && LOOPBACK_CONNECT_RE.test(e.message)) return true;
    cur = e.cause;
  }
  return false;
}

/** True when `err` is an internal per-attempt timeout error (`TimeoutError`). */
export function isAttemptTimeoutError(err: unknown): boolean {
  return err instanceof Error && err.name === 'TimeoutError';
}

export interface RetryOptions {
  readonly maxAttempts?: number;
  readonly baseDelayMs?: number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly shouldRetry?: (err: unknown) => boolean;
}

/**
 * Runs `fn` and retries with linear backoff ONLY on transient local socket/startup
 * failures (`shouldRetry`, defaulting to `isTransientWranglerError`). Real errors fail fast.
 */
export async function runWithTransientRetry<T>(
  fn: () => Promise<T>,
  opts: RetryOptions = {},
): Promise<T> {
  const maxAttempts = Math.max(1, Math.floor(opts.maxAttempts ?? 3));
  const baseDelayMs = Math.max(0, opts.baseDelayMs ?? 400);
  const sleep = opts.sleep ?? defaultSleep;
  const shouldRetry = opts.shouldRetry ?? isTransientWranglerError;

  let lastErr: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (attempt >= maxAttempts || !shouldRetry(err)) {
        throw err;
      }
      await sleep(baseDelayMs * attempt);
    }
  }
  throw lastErr;
}

export interface TemplateOptions extends RetryOptions {
  readonly pollMs?: number;
  readonly waitTimeoutMs?: number;
  readonly staleLockMs?: number;
}

const inProcessTemplates = new Map<string, Promise<string>>();

/**
 * Lazily runs `applyMigrations` once across all Vitest worker processes sharing `templateRoot`
 * (created by `global-setup.ts` and cleaned up on exit), publishing the migrated `state` folder
 * atomically via `renameSync` + a `ready` marker so concurrent readers never see partial SQLite
 * files. Returns the path to the ready migrated `state` directory.
 */
export function ensureMigratedD1Template(
  templateRoot: string,
  applyMigrations: (stateDir: string) => Promise<void>,
  opts: TemplateOptions = {},
): Promise<string> {
  const existing = inProcessTemplates.get(templateRoot);
  if (existing) return existing;

  const task = buildOrAwaitTemplate(templateRoot, applyMigrations, opts).catch((err) => {
    inProcessTemplates.delete(templateRoot);
    throw err;
  });
  inProcessTemplates.set(templateRoot, task);
  return task;
}

async function buildOrAwaitTemplate(
  templateRoot: string,
  applyMigrations: (stateDir: string) => Promise<void>,
  opts: TemplateOptions,
): Promise<string> {
  const stateDir = join(templateRoot, 'state');
  const readyFile = join(templateRoot, 'ready');
  const lockDir = join(templateRoot, 'lock');
  const pollMs = Math.max(1, opts.pollMs ?? 50);
  const waitTimeoutMs = Math.max(100, opts.waitTimeoutMs ?? 90_000);
  const staleLockMs = Math.max(100, opts.staleLockMs ?? 90_000);
  const sleep = opts.sleep ?? defaultSleep;

  if (existsSync(readyFile) && existsSync(stateDir)) {
    return stateDir;
  }

  const deadline = Date.now() + waitTimeoutMs;
  for (;;) {
    if (existsSync(readyFile) && existsSync(stateDir)) {
      return stateDir;
    }

    let acquired = false;
    try {
      mkdirSync(lockDir);
      acquired = true;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | null)?.code;
      if (code !== 'EEXIST') throw err;
    }

    if (acquired) {
      const tmpState = join(
        templateRoot,
        `state.tmp.${process.pid}.${Math.random().toString(16).slice(2, 10)}`,
      );
      try {
        if (existsSync(readyFile) && existsSync(stateDir)) {
          return stateDir;
        }
        await runWithTransientRetry(async () => {
          rmSync(tmpState, { recursive: true, force: true });
          await applyMigrations(tmpState);
        }, opts);
        if (!existsSync(stateDir)) {
          renameSync(tmpState, stateDir);
        } else {
          rmSync(tmpState, { recursive: true, force: true });
        }
        writeFileSync(readyFile, 'ok\n');
        return stateDir;
      } catch (err) {
        rmSync(tmpState, { recursive: true, force: true });
        throw err;
      } finally {
        rmSync(lockDir, { recursive: true, force: true });
      }
    }

    // Another worker process holds the lock: recover if stale, otherwise poll briefly.
    try {
      const ageMs = Date.now() - statSync(lockDir).mtimeMs;
      if (ageMs > staleLockMs) {
        rmSync(lockDir, { recursive: true, force: true });
        continue;
      }
    } catch {
      // Lock was released between our mkdir attempt and stat; loop immediately to check `ready`.
      continue;
    }

    if (Date.now() >= deadline) {
      throw new Error(
        `Timed out after ${waitTimeoutMs} ms waiting for shared D1 migration template in ${templateRoot}`,
      );
    }
    await sleep(pollMs);
  }
}

/** Clears the in-process template cache (for unit tests). */
export function resetMigratedD1TemplateCache(): void {
  inProcessTemplates.clear();
}

/**
 * Creates a FIFO in-process async mutex so expensive Wrangler/workerd startup calls never
 * overlap on CPU, esbuild, or loopback ports even if a caller uses `Promise.all` (#5475).
 * A failure in one task rejects only that caller without poisoning subsequent tasks.
 */
export function createAsyncSerializer(): <T>(fn: () => Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(fn: () => Promise<T>): Promise<T> => {
    const next = tail.then(fn, fn);
    tail = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  };
}

interface SignalProcessLike {
  on(event: 'exit' | 'SIGINT' | 'SIGTERM', listener: () => void): unknown;
  off(event: 'exit' | 'SIGINT' | 'SIGTERM', listener: () => void): unknown;
  listenerCount(event: 'exit' | 'SIGINT' | 'SIGTERM'): number;
}

interface TempDirRegistry {
  /** Tracks `dir` for automatic cleanup on exit/SIGINT/SIGTERM and returns an idempotent cleanup callback. */
  register(dir: string): () => void;
  /** Synchronously removes all tracked directories and detaches process listeners. */
  cleanupAll(): void;
  /** Number of currently tracked temp directories. */
  size(): number;
}

/**
 * Tracks ephemeral `os.tmpdir()` state directories so interrupted collector test runs
 * (`SIGINT`/`SIGTERM`/`exit`) still delete SQLite/Miniflare temp dirs without swallowing signals.
 */
export function createTempDirRegistry(
  proc: SignalProcessLike = process,
  onUnhandledSignal: (sig: 'SIGINT' | 'SIGTERM') => void = (sig) => {
    process.kill(process.pid, sig);
  },
): TempDirRegistry {
  const dirs = new Set<string>();
  let installed = false;

  const detach = (): void => {
    if (!installed) return;
    installed = false;
    proc.off('exit', onExit);
    proc.off('SIGINT', onSigInt);
    proc.off('SIGTERM', onSigTerm);
  };

  const cleanupAll = (): void => {
    const snapshot = [...dirs];
    dirs.clear();
    detach();
    for (const dir of snapshot) {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        // Best-effort cleanup during exit or signal teardown.
      }
    }
  };

  const onExit = (): void => {
    cleanupAll();
  };
  const onSigInt = (): void => {
    cleanupAll();
    if (proc.listenerCount('SIGINT') === 0) onUnhandledSignal('SIGINT');
  };
  const onSigTerm = (): void => {
    cleanupAll();
    if (proc.listenerCount('SIGTERM') === 0) onUnhandledSignal('SIGTERM');
  };

  const attach = (): void => {
    if (installed) return;
    installed = true;
    proc.on('exit', onExit);
    proc.on('SIGINT', onSigInt);
    proc.on('SIGTERM', onSigTerm);
  };

  return {
    register(dir: string): () => void {
      dirs.add(dir);
      attach();
      let cleaned = false;
      return () => {
        if (cleaned) return;
        cleaned = true;
        dirs.delete(dir);
        if (dirs.size === 0) detach();
        try {
          rmSync(dir, { recursive: true, force: true });
        } catch {
          // Already removed or racing with process exit hook.
        }
      };
    },
    cleanupAll,
    size: () => dirs.size,
  };
}

const defaultTempDirRegistry = createTempDirRegistry();

/** Tracks an ephemeral collector test temp directory for cleanup on exit, SIGINT, and SIGTERM. */
export function registerEphemeralTempDir(dir: string): () => void {
  return defaultTempDirRegistry.register(dir);
}
