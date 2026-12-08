import type { App } from '../app.ts';
import { BenchCollector } from './collect.ts';
import { resolveBenchScene } from './scenes.ts';
import type { BenchHandle, BenchResult, BenchSceneConfig, BenchWindowApi } from './types.ts';

export interface RunBenchOptions {
  /** Extra time after `pathDone` so worker obs ports deliver final histograms, ms. Default 1200. */
  settleMs?: number;
  /** Maximum time to wait for `firstFrame`, ms. Default 15000. */
  firstFrameTimeoutMs?: number;
  /** Maximum extra time beyond `scene.durationS` to wait for `pathDone`, ms. Default 20000. */
  pathSlackMs?: number;
}

/**
 * Runs one benchmark scene against a live `App`: sends `setQuality` to render and
 * `followPath` to sim (strictly over worker messages), collects obs histograms from
 * `app.hub`, and resolves when sim reports `pathDone`.
 */
export function runBench(
  app: App,
  scene: BenchSceneConfig,
  opts: RunBenchOptions = {},
): BenchHandle {
  const settleMs = opts.settleMs ?? 1200;
  const firstFrameTimeoutMs = opts.firstFrameTimeoutMs ?? 15_000;
  const pathSlackMs = opts.pathSlackMs ?? 20_000;
  const collector = new BenchCollector();
  app.hub.addSink(collector);

  let stopped = false;
  const cleanupFns: Array<() => void> = [];
  const cleanup = () => {
    for (const fn of cleanupFns.splice(0)) fn();
    app.hub.removeSink(collector);
  };

  if (app.render) {
    cleanupFns.push(
      app.render.on('ready', (m) => collector.recordAdapter(m.adapter, m.features)),
      app.render.on('fatal', (m) => collector.recordError(`[render] fatal: ${m.reason}`)),
    );
  }

  const promise = (async (): Promise<BenchResult> => {
    const t0 = performance.now();
    try {
      const ok = await app.started;
      if (!ok || !app.sim) {
        throw new Error('app failed to start (WebGPU unavailable or sim worker missing)');
      }
      if (stopped) throw new Error('benchmark stopped');

      const firstFrameMs = await waitFirstFrame(app.firstFrame, firstFrameTimeoutMs);
      if (firstFrameMs !== null) collector.recordFirstFrame(firstFrameMs);

      app.render?.send({ v: 1, type: 'setQuality', quality: scene.quality });

      const sim = app.sim;
      const pathDone = new Promise<void>((resolve, reject) => {
        const timer = setTimeout(
          () => {
            reject(new Error(`benchmark "${scene.id}" timed out waiting for sim pathDone`));
          },
          scene.durationS * 1000 + pathSlackMs,
        );
        cleanupFns.push(() => clearTimeout(timer));
        const offDone = sim.on('pathDone', () => {
          clearTimeout(timer);
          offDone();
          resolve();
        });
        cleanupFns.push(offDone);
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
      if (settleMs > 0) await delay(settleMs);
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
      stopped = true;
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
  const params = new URLSearchParams(search);
  const name = params.get('bench')?.trim();
  if (!name) return null;
  const scene = resolveBenchScene(name, search);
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

function waitFirstFrame(firstFrame: Promise<number>, timeoutMs: number): Promise<number | null> {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(null);
      }
    }, timeoutMs);
    firstFrame.then(
      (ms) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(ms);
        }
      },
      () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(null);
        }
      },
    );
  });
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
