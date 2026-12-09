import type { App } from '../app.ts';
import { BenchCollector } from './collect.ts';
import { resolveBenchScene } from './scenes.ts';
import type { BenchHandle, BenchResult, BenchSceneConfig, BenchWindowApi } from './types.ts';

/** Worker histogram flush interval in `@arcward/obs` (plan section 10), ms. */
const WORKER_HIST_FLUSH_MS = 5000;

export interface RunBenchOptions {
  /**
   * Extra time after `pathDone` to wait for final worker obs histogram flushes, ms.
   * Default: waits until active worker threads deliver a post-`pathDone` histogram flush
   * (capped at `WORKER_HIST_FLUSH_MS + 300` ms). Pass an explicit number (e.g. in fast tests)
   * to wait a fixed duration instead.
   */
  settleMs?: number;
  /** Maximum time to wait for `firstFrame`, ms. Default 15000. */
  firstFrameTimeoutMs?: number;
  /** Maximum extra time beyond `scene.durationS` to wait for `pathDone`, ms. Default 20000. */
  pathSlackMs?: number;
}

/**
 * Runs one benchmark scene against a live `App`: sends `setQuality` to render and
 * `followPath` to sim (strictly over worker messages), collects obs histograms from
 * `app.hub`, and resolves when sim reports `pathDone` and worker histograms flush.
 */
export function runBench(
  app: App,
  scene: BenchSceneConfig,
  opts: RunBenchOptions = {},
): BenchHandle {
  const safeOpts: RunBenchOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const firstFrameTimeoutMs =
    safeOpts.firstFrameTimeoutMs !== undefined && Number.isFinite(safeOpts.firstFrameTimeoutMs)
      ? Math.max(0, safeOpts.firstFrameTimeoutMs)
      : 15_000;
  const pathSlackMs =
    safeOpts.pathSlackMs !== undefined && Number.isFinite(safeOpts.pathSlackMs)
      ? Math.max(0, safeOpts.pathSlackMs)
      : 20_000;
  const durationMs =
    Number.isFinite(scene.durationS) && scene.durationS > 0 ? scene.durationS * 1000 : 0;
  const collector = new BenchCollector();
  app.hub.addSink(collector);

  const ac = new AbortController();
  const cleanupFns: Array<() => void> = [];
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    for (const fn of cleanupFns.splice(0)) fn();
    app.hub.removeSink(collector);
  };

  if (app.render) {
    cleanupFns.push(
      app.render.on('ready', (m) => collector.recordAdapter(m.adapter, m.features)),
      app.render.on('fatal', (m) => collector.recordError(`[render] fatal: ${m.reason}`)),
    );
  }

  const throwIfStopped = () => {
    if (ac.signal.aborted) throw new Error('benchmark stopped');
  };

  const promise = (async (): Promise<BenchResult> => {
    const t0 = performance.now();
    try {
      const ok = await raceAbort(app.started, ac.signal);
      throwIfStopped();
      if (!ok || !app.sim) {
        throw new Error('app failed to start (WebGPU unavailable or sim worker missing)');
      }

      const firstFrameMs = await waitFirstFrame(app.firstFrame, firstFrameTimeoutMs, ac.signal);
      throwIfStopped();
      if (firstFrameMs !== null) collector.recordFirstFrame(firstFrameMs);

      app.setQuality(scene.quality);

      const sim = app.sim;
      const pathDone = new Promise<void>((resolve, reject) => {
        if (ac.signal.aborted) {
          reject(new Error('benchmark stopped'));
          return;
        }
        const onAbort = () => {
          clearTimeout(timer);
          offDone();
          reject(new Error('benchmark stopped'));
        };
        const timer = setTimeout(() => {
          ac.signal.removeEventListener('abort', onAbort);
          offDone();
          reject(new Error(`benchmark "${scene.id}" timed out waiting for sim pathDone`));
        }, durationMs + pathSlackMs);
        const offDone = sim.on('pathDone', () => {
          clearTimeout(timer);
          ac.signal.removeEventListener('abort', onAbort);
          offDone();
          resolve();
        });
        ac.signal.addEventListener('abort', onAbort, { once: true });
        cleanupFns.push(() => {
          clearTimeout(timer);
          ac.signal.removeEventListener('abort', onAbort);
          offDone();
        });
      });

      sim.send({
        v: 1,
        type: 'followPath',
        keyframes: scene.keyframes.map((k) => ({
          atS: k.atS,
          pos: { ...k.pos },
          look: [k.look[0], k.look[1]],
        })),
      });

      await pathDone;
      throwIfStopped();

      if (safeOpts.settleMs !== undefined) {
        if (Number.isFinite(safeOpts.settleMs) && safeOpts.settleMs > 0) {
          await delayAbortable(safeOpts.settleMs, ac.signal);
        }
      } else {
        await waitWorkerHistFlush(collector, WORKER_HIST_FLUSH_MS + 300, ac.signal);
      }
      throwIfStopped();
      app.hub.flush();

      return collector.summary({
        scene: scene.id,
        address: scene.address,
        quality: scene.quality,
        durationS: scene.durationS,
        elapsedMs: performance.now() - t0,
        fallbackGpuLabel: app.hub.ctx.gpu,
      });
    } finally {
      cleanup();
    }
  })();

  return {
    scene: scene.id,
    promise,
    stop() {
      if (!ac.signal.aborted) ac.abort();
      cleanup();
    },
  };
}

/**
 * Checks `?bench=<scene>` in the URL query string. When present, runs the benchmark
 * on `app` and exposes status/result on `globalThis.__arcwardBench` for Playwright.
 */
export function attachBench(
  app: App,
  search = globalThis.location?.search ?? '',
  opts?: RunBenchOptions,
): BenchHandle | null {
  const safeSearch = typeof search === 'string' ? search : '';
  const params = new URLSearchParams(safeSearch);
  const name = params.get('bench')?.trim();
  if (!name) return null;
  const scene = resolveBenchScene(name, safeSearch);
  if (!scene) {
    throw new Error(`unknown benchmark scene "${name}"`);
  }
  const handle = runBench(app, scene, opts);
  const api: BenchWindowApi = {
    scene: handle.scene,
    status: 'running',
    promise: handle.promise,
    stop: () => handle.stop(),
  };
  (globalThis as { __arcwardBench?: BenchWindowApi }).__arcwardBench = api;
  handle.promise.then(
    (result) => {
      api.status = 'done';
      api.result = result;
    },
    (err: unknown) => {
      api.status = 'error';
      api.error = err instanceof Error ? err.message : String(err);
    },
  );
  return handle;
}

function raceAbort<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new Error('benchmark stopped'));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new Error('benchmark stopped'));
    signal.addEventListener('abort', onAbort, { once: true });
    p.then(
      (v) => {
        signal.removeEventListener('abort', onAbort);
        resolve(v);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

function waitFirstFrame(
  firstFrame: Promise<number>,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<number | null> {
  if (signal.aborted) return Promise.reject(new Error('benchmark stopped'));
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      fn();
    };
    const onAbort = () => finish(() => reject(new Error('benchmark stopped')));
    const timer = setTimeout(() => finish(() => resolve(null)), timeoutMs);
    signal.addEventListener('abort', onAbort, { once: true });
    firstFrame.then(
      (ms) => finish(() => resolve(ms)),
      () => finish(() => resolve(null)),
    );
  });
}

function delayAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(new Error('benchmark stopped'));
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('benchmark stopped'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Waits for every observed worker thread (e.g. `sim`, `render`) to deliver one final
 * `ObsHist` window after `pathDone`, bounded by `maxWaitMs` (default `HIST_FLUSH_MS + 300`).
 * Because `@arcward/obs` summarises worker histograms on a 5 s timer with no remote-flush
 * message in `@arcward/core`, this captures the trailing path segment without dropping it.
 */
function waitWorkerHistFlush(
  collector: BenchCollector,
  maxWaitMs: number,
  signal: AbortSignal,
): Promise<void> {
  if (signal.aborted) return Promise.reject(new Error('benchmark stopped'));
  const pending = new Set<string>(
    collector.workerThreads.size > 0 ? collector.workerThreads : ['sim', 'render'],
  );
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      offHist();
      signal.removeEventListener('abort', onAbort);
      fn();
    };
    const onAbort = () => done(() => reject(new Error('benchmark stopped')));
    const timer = setTimeout(() => done(resolve), maxWaitMs);
    const offHist = collector.onHistFlush((thread) => {
      pending.delete(thread);
      if (pending.size === 0) done(resolve);
    });
    signal.addEventListener('abort', onAbort, { once: true });
  });
}
