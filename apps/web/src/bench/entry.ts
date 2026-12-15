// Standalone benchmark/GPU-check page entry (served at /src/bench/runner.html).
// Boots the real startApp with the real @arcward/sim and @arcward/render workers,
// applies the target world address from `?address=...`, and attaches either `?bench=<scene>`
// or `?benchShot=1` (for --gpu-check screenshots).
import type { ObsRecord, Quality } from '@arcward/core';
import type { Sink } from '@arcward/obs';
import type { WorkerFactory } from '../app.ts';
import { seedWorkerDetmath } from '../integration/detmath-seed.ts';
import {
  needsOptInConfigurePreload,
  preloadOptInConfigureFlags,
} from '../skeleton/flag-manifest.ts';
import { createTrustedModuleWorker } from '../skeleton/trusted-types.ts';
import { startSkeleton } from '../skeleton/wire.ts';
import worldgenWorkerUrl from '../workers/worldgen.ts?worker&url';
import { isSoftwareAdapterInfo } from './collect.ts';
import { attachBench } from './harness.ts';
import {
  createShotSettleTracker,
  resolveShotFirstFrameTimeoutMs,
  SHOT_SETTLE_BASE_MS,
  SHOT_SETTLE_FULL_MS,
} from './settle.ts';
import { applyBenchDefaultOptOuts, applyBenchShotCleanView } from './shot-clean-view.ts';
import { freezeBenchShotClock } from './shot-clock.ts';
import type { BenchAdapterInfo } from './types.ts';
import benchRenderWorkerUrl from './workers/render.ts?worker&url';
import benchSimWorkerUrl from './workers/sim.ts?worker&url';

const BENCH_WORKER_URLS: Record<'render' | 'sim' | 'worldgen', string> = {
  render: benchRenderWorkerUrl,
  sim: benchSimWorkerUrl,
  worldgen: worldgenWorkerUrl,
};

const benchWorkers: WorkerFactory = (kind, index) => {
  const name =
    kind === 'worldgen'
      ? `gen${index}`
      : kind === 'render' && shotOnly && !isBench
        ? 'bench-shot-render'
        : kind;
  return seedWorkerDetmath(createTrustedModuleWorker(BENCH_WORKER_URLS[kind], name));
};

function targetLocation(search: string): { pathname: string; search: string; hash: string } {
  const params = new URLSearchParams(search);
  const rawAddress = params.get('address');
  if (!rawAddress) {
    return { pathname: location.pathname, search, hash: location.hash };
  }
  const u = new URL(rawAddress, location.origin);
  // Forward extra flags if provided on the runner query string.
  const extraFlags = params.get('flags');
  if (extraFlags) {
    const existing = u.searchParams.get('flags');
    const merged = [
      ...new Set([...(existing ? existing.split(',') : []), ...extraFlags.split(',')]),
    ]
      .filter(Boolean)
      .join(',');
    if (merged) u.searchParams.set('flags', merged);
  }
  return { pathname: u.pathname, search: u.search, hash: u.hash };
}

const canvas = document.getElementById('game') as HTMLCanvasElement;
const message = document.getElementById('boot-message') as HTMLElement;
const runnerSearch = location.search;
const loc = targetLocation(runnerSearch);
const noopHistory: Pick<History, 'replaceState' | 'state'> = {
  state: null,
  replaceState: () => {},
};

// The game page itself (skeleton/wire.ts): the same default features and page overlay,
// so benchmarks measure the M1 page as players get it; `?flags=no-<flag>` still turns one
// off. Scripted `?bench=` runs and `?benchShot=1` captures opt out of async arrival
// teleport/re-aim (`app-sector-link-landing`, `first-light`, default-on since #4969) unless
// explicitly requested, so `followPath` and fixed views stay deterministic. Screenshots
// (`benchShot`) also leave out the onboarding overlay and skeleton hint/status line (#275).
const params = new URLSearchParams(runnerSearch);
const isBench = params.has('bench');
const shotOnly = params.get('benchShot') === '1';
const shotQuality = shotOnly ? ((params.get('quality') as Quality | null) ?? 'high') : undefined;
// Reference views show the world only (#4739): Clean View (`aw-clean`) hides every HUD pill and
// panel, including default-on UI flags graduated later (e.g. `ring-minimap`, #4637).
if (shotOnly) applyBenchShotCleanView(document);
const bootLocation = applyBenchDefaultOptOuts(loc, { bench: isBench, shotOnly });
if (needsOptInConfigurePreload(bootLocation.search)) {
  await preloadOptInConfigureFlags(bootLocation.search);
}
const app = startSkeleton({
  canvas,
  message,
  location: bootLocation,
  hud: !shotOnly,
  ...(shotQuality ? { quality: shotQuality } : {}),
  history: noopHistory,
  workers: benchWorkers,
  telemetry: false,
  dev: false,
  reload: null,
}).app;

if (isBench) {
  attachBench(app, runnerSearch);
} else if (shotOnly) {
  const initialDayFraction = app.address.t;
  const quality = shotQuality ?? 'high';
  const settleMs = Math.max(0, Number(params.get('settleMs') ?? 1000) || 1000);
  const fullSettle = params.get('fullSettle') === '1';
  const baseTileSettleMs = fullSettle ? SHOT_SETTLE_FULL_MS : SHOT_SETTLE_BASE_MS;
  let adapter: BenchAdapterInfo = { vendor: '', architecture: '', description: '' };
  const tracker = createShotSettleTracker({ fullSettle, baseTimeoutMs: baseTileSettleMs });
  let wakeTileWait: (() => void) | null = null;
  let failFrame!: (value: null) => void;
  const frameFailed = new Promise<null>((resolve) => {
    failFrame = resolve;
  });

  const tileSink: Sink = {
    name: 'bench-shot-tiles',
    write(records: readonly ObsRecord[]) {
      if (tracker.ingest(records, performance.now())) {
        if (tracker.snapshot().errors.length) failFrame(null);
        wakeTileWait?.();
        wakeTileWait = null;
      }
    },
  };
  app.hub.addSink(tileSink);

  app.render?.on('ready', (m) => {
    adapter = {
      vendor: m.adapter.vendor ?? '',
      architecture: m.adapter.architecture ?? '',
      description: m.adapter.description ?? '',
      ...(m.adapter.device ? { device: m.adapter.device } : {}),
    };
    tracker.setAdapter(adapter);
  });
  app.render?.on('fatal', (m) => {
    tracker.recordFatal(m.reason);
    failFrame(null);
    wakeTileWait?.();
    wakeTileWait = null;
  });

  const ready = (async () => {
    try {
      const ok = await app.started;
      if (!ok) throw new Error('app failed to start');
      if (app.ringReady) await app.ringReady;
      // Freeze sim's clock at the requested `?t=` before firstFrame / settleMs so wind sway
      // and wave phase stay deterministic across cold and warm captures (#5410).
      freezeBenchShotClock(app, { initialDayFraction });
      app.setQuality(quality);
      const firstFrameTimeoutMs = resolveShotFirstFrameTimeoutMs(
        params.get('firstFrameTimeoutMs'),
        adapter,
      );
      let firstFrameTimer: ReturnType<typeof setTimeout> | null = null;
      const firstFrameMs = await Promise.race([
        app.firstFrame,
        frameFailed,
        new Promise<null>((r) => {
          firstFrameTimer = setTimeout(() => {
            firstFrameTimer = null;
            r(null);
          }, firstFrameTimeoutMs);
        }),
      ]).finally(() => {
        if (firstFrameTimer !== null) {
          clearTimeout(firstFrameTimer);
          firstFrameTimer = null;
        }
      });
      if (firstFrameMs !== null) {
        await new Promise((r) => setTimeout(r, settleMs));
      }
      const beforeWait = tracker.snapshot();
      if (
        firstFrameMs !== null &&
        beforeWait.errors.length === 0 &&
        app.flags.includes('render-terrain') &&
        !beforeWait.settled
      ) {
        await new Promise<void>((resolveWait) => {
          const waitStartMs = performance.now();
          let timer: ReturnType<typeof setTimeout> | null = null;
          const finish = () => {
            if (timer !== null) {
              clearTimeout(timer);
              timer = null;
            }
            wakeTileWait = null;
            resolveWait();
          };
          const arm = (delayMs: number) => {
            timer = setTimeout(() => {
              timer = null;
              const snap = tracker.snapshot();
              if (snap.settled || snap.errors.length > 0) {
                finish();
                return;
              }
              const decision = tracker.evaluateTimeout(waitStartMs, performance.now());
              if (!decision.timedOut) {
                arm(decision.retryInMs);
                return;
              }
              if (decision.message) tracker.recordFatal(decision.message);
              finish();
            }, delayMs);
          };
          wakeTileWait = finish;
          arm(baseTileSettleMs);
        });
      }
      const errors = [...tracker.snapshot().errors];
      return {
        adapter,
        isSoftwareAdapter: isSoftwareAdapterInfo(adapter),
        firstFrameMs: errors.length ? null : firstFrameMs,
        errors,
      };
    } finally {
      wakeTileWait = null;
      app.hub.removeSink(tileSink);
    }
  })();

  (globalThis as { __arcwardShotReady?: Promise<unknown> }).__arcwardShotReady = ready;
}
