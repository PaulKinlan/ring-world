// Local Wrangler `workerd` boot, timeout bounding, teardown, and phase diagnostics for `collectorProxy` (#5695, #6942).
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const DEFAULT_VITEST_COLLECTOR_BOOT_TIMEOUT_MS = 60_000;
export const DEFAULT_COLLECTOR_DISPOSE_TIMEOUT_MS = 5_000;

export interface CollectorBootPhaseStats {
  readonly attempt: number;
  readonly wranglerImportMs: number;
  readonly startWorkerMs: number;
  readonly workerReadyMs: number;
  readonly workerUrlMs: number;
  readonly totalMs: number;
  readonly timedOutPhase?: string;
  readonly error?: string;
}

export interface StartLocalCollectorWorkerOptions {
  readonly configPath: string;
  readonly persistState: false | { readonly path: string };
  readonly inspectorPort?: false;
  readonly bootTimeoutMs?: number;
  readonly disposeTimeoutMs?: number;
  readonly attempt?: number;
  readonly onBootStats?: (stats: CollectorBootPhaseStats) => void;
}

export interface LocalCollectorWorkerHandle {
  readonly url: URL;
  readonly stats?: CollectorBootPhaseStats;
  dispose(): Promise<void>;
}

let lastCollectorBootStats: CollectorBootPhaseStats | null = null;

/** Returns the most recent local collector boot attempt phase breakdown, if any. */
export function getLastCollectorBootStats(): CollectorBootPhaseStats | null {
  return lastCollectorBootStats;
}

/** Records the most recent collector boot attempt phase breakdown. */
export function setLastCollectorBootStats(stats: CollectorBootPhaseStats | null): void {
  lastCollectorBootStats = stats;
}

/** Formats collector boot phase timings into a concise single-line diagnostic string. */
export function formatCollectorBootStats(stats: CollectorBootPhaseStats | null): string {
  if (!stats) return 'none';
  const parts = [
    `attempt=${stats.attempt}`,
    `wranglerImport=${stats.wranglerImportMs}ms`,
    `startWorker=${stats.startWorkerMs}ms`,
    `workerReady=${stats.workerReadyMs}ms`,
    `workerUrl=${stats.workerUrlMs}ms`,
    `total=${stats.totalMs}ms`,
  ];
  if (stats.timedOutPhase) parts.push(`timedOut=${stats.timedOutPhase}`);
  if (stats.error) parts.push(`error=${stats.error}`);
  return parts.join(', ');
}

/** Races `promise` against `timeoutMs` when positive/finite, rejecting with a named `TimeoutError`. */
export async function awaitWithTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number | undefined,
  label: string,
): Promise<T> {
  if (timeoutMs === undefined || !Number.isFinite(timeoutMs)) {
    return await promise;
  }
  const boundedMs = Math.max(1, Math.floor(timeoutMs));
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          const err = new Error(`Collector boot timed out at ${label} (${boundedMs}ms)`);
          err.name = 'TimeoutError';
          reject(err);
        }, boundedMs);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** Disposes `target` without letting a hung worker keep teardown blocked past `timeoutMs`. */
export async function disposeWithTimeout(
  target: { dispose(): Promise<void> } | null | undefined,
  timeoutMs = DEFAULT_COLLECTOR_DISPOSE_TIMEOUT_MS,
): Promise<void> {
  if (!target) return;
  const boundedMs = Math.max(1, Math.floor(timeoutMs));
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      target.dispose().catch(() => {}),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, boundedMs);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** Starts local `apps/collector` via wrangler `unstable_startWorker` with `ENV=dev` and temp assets. */
export async function startLocalCollectorWorker(
  opts: StartLocalCollectorWorkerOptions,
): Promise<LocalCollectorWorkerHandle> {
  // Wrangler's background metrics dispatcher ignores `res.body`, so proxy-closed HTTP responses in
  // test containers trigger `undici` `Parser3.finish` (`assert(!this.paused)`) mid-suite (#5933).
  if (process.env.VITEST || process.env.CI) {
    if (process.env.WRANGLER_SEND_METRICS === undefined) {
      process.env.WRANGLER_SEND_METRICS = 'false';
    }
    if (process.env.NO_UPDATE_NOTIFIER === undefined) {
      process.env.NO_UPDATE_NOTIFIER = '1';
    }
  }
  const startedAt = Date.now();
  const attempt = opts.attempt ?? 1;
  const bootTimeoutMs =
    opts.bootTimeoutMs !== undefined &&
    Number.isFinite(opts.bootTimeoutMs) &&
    opts.bootTimeoutMs > 0
      ? Math.floor(opts.bootTimeoutMs)
      : undefined;
  const disposeTimeoutMs = opts.disposeTimeoutMs ?? DEFAULT_COLLECTOR_DISPOSE_TIMEOUT_MS;
  const deadline = bootTimeoutMs !== undefined ? startedAt + bootTimeoutMs : undefined;
  const remainingMs = (): number | undefined =>
    deadline === undefined ? undefined : Math.max(1, deadline - Date.now());

  let wranglerImportMs = 0;
  let startWorkerMs = 0;
  let workerReadyMs = 0;
  let workerUrlMs = 0;
  let currentPhase = 'import(wrangler)';

  const recordStats = (extra: { timedOutPhase?: string; error?: string } = {}) => {
    const stats: CollectorBootPhaseStats = {
      attempt,
      wranglerImportMs,
      startWorkerMs,
      workerReadyMs,
      workerUrlMs,
      totalMs: Math.max(0, Date.now() - startedAt),
      ...(extra.timedOutPhase ? { timedOutPhase: extra.timedOutPhase } : {}),
      ...(extra.error ? { error: extra.error } : {}),
    };
    lastCollectorBootStats = stats;
    opts.onBootStats?.(stats);
    return stats;
  };

  let tempAssets = '';
  let worker: Awaited<ReturnType<typeof import('wrangler').unstable_startWorker>> | undefined;
  let workerStartPromise:
    | Promise<Awaited<ReturnType<typeof import('wrangler').unstable_startWorker>>>
    | undefined;
  let timedOut = false;

  try {
    const importStartedAt = Date.now();
    const { unstable_startWorker } = await awaitWithTimeout(
      import('wrangler'),
      remainingMs(),
      'import(wrangler)',
    );
    wranglerImportMs = Math.max(0, Date.now() - importStartedAt);

    tempAssets = mkdtempSync(join(tmpdir(), 'arcward-dev-collector-assets-'));
    writeFileSync(join(tempAssets, 'index.html'), '<!doctype html><title>arcward-dev</title>');

    currentPhase = 'unstable_startWorker';
    const startStartedAt = Date.now();
    workerStartPromise = unstable_startWorker({
      config: opts.configPath,
      assets: tempAssets,
      bindings: { ENV: { type: 'plain_text', value: 'dev' } },
      dev: {
        persist: opts.persistState === false ? false : opts.persistState.path,
        server: { hostname: '127.0.0.1', port: 0 },
        inspector: opts.inspectorPort === false ? false : undefined,
        logLevel: 'error',
        watch: false,
      },
    });
    worker = await awaitWithTimeout(workerStartPromise, remainingMs(), 'unstable_startWorker');
    startWorkerMs = Math.max(0, Date.now() - startStartedAt);

    currentPhase = 'worker.ready';
    const readyStartedAt = Date.now();
    await awaitWithTimeout(worker.ready, remainingMs(), 'worker.ready');
    workerReadyMs = Math.max(0, Date.now() - readyStartedAt);

    currentPhase = 'worker.url';
    const urlStartedAt = Date.now();
    const url = await awaitWithTimeout(worker.url, remainingMs(), 'worker.url');
    workerUrlMs = Math.max(0, Date.now() - urlStartedAt);

    const stats = recordStats();
    const activeWorker = worker;
    const assetsDir = tempAssets;
    return {
      url,
      stats,
      async dispose() {
        try {
          await disposeWithTimeout(activeWorker, disposeTimeoutMs);
        } finally {
          rmSync(assetsDir, { recursive: true, force: true });
        }
      },
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    timedOut = err instanceof Error && err.name === 'TimeoutError';
    if (currentPhase === 'import(wrangler)' && wranglerImportMs === 0) {
      wranglerImportMs = Math.max(0, Date.now() - startedAt);
    } else if (currentPhase === 'unstable_startWorker' && startWorkerMs === 0) {
      startWorkerMs = Math.max(0, Date.now() - startedAt - wranglerImportMs);
    } else if (currentPhase === 'worker.ready' && workerReadyMs === 0) {
      workerReadyMs = Math.max(0, Date.now() - startedAt - wranglerImportMs - startWorkerMs);
    }
    const stats = recordStats({
      ...(timedOut ? { timedOutPhase: currentPhase } : {}),
      error: message,
    });
    if (worker) {
      await disposeWithTimeout(worker, disposeTimeoutMs);
    } else if (workerStartPromise && timedOut) {
      const staleAssets = tempAssets;
      void workerStartPromise
        .then((lateWorker) => disposeWithTimeout(lateWorker, disposeTimeoutMs))
        .catch(() => {})
        .finally(() => {
          if (staleAssets) rmSync(staleAssets, { recursive: true, force: true });
        });
    }
    if (tempAssets && !(workerStartPromise && timedOut && !worker)) {
      rmSync(tempAssets, { recursive: true, force: true });
    }
    const wrapped = new Error(`${message} [${formatCollectorBootStats(stats)}]`, { cause: err });
    if (err instanceof Error && err.name) wrapped.name = err.name;
    throw wrapped;
  }
}
