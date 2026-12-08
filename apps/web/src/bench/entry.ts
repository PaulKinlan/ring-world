// Standalone benchmark/GPU-check page entry (served at /src/bench/runner.html).
// Boots the real startApp with the real @arcward/sim and @arcward/render workers,
// applies the target world address from `?address=...`, and attaches either `?bench=<scene>`
// or `?benchShot=1` (for --gpu-check screenshots).
import { type ObsRecord, type Quality, tilesMetric } from '@arcward/core';
import type { Sink } from '@arcward/obs';
import type { WorkerFactory } from '../app.ts';
import { seedWorkerDetmath } from '../integration/detmath-seed.ts';
import { startSkeleton } from '../skeleton/wire.ts';
import { isSoftwareAdapterInfo } from './collect.ts';
import { attachBench } from './harness.ts';
import type { BenchAdapterInfo } from './types.ts';

const benchWorkers: WorkerFactory = (kind, index) => {
  const name = kind === 'worldgen' ? `gen${index}` : kind;
  let worker: Worker;
  switch (kind) {
    case 'render':
      worker = new Worker(new URL('./workers/render.ts', import.meta.url), {
        type: 'module',
        name,
      });
      break;
    case 'sim':
      worker = new Worker(new URL('./workers/sim.ts', import.meta.url), { type: 'module', name });
      break;
    case 'worldgen':
      worker = new Worker(new URL('../workers/worldgen.ts', import.meta.url), {
        type: 'module',
        name,
      });
      break;
  }
  return seedWorkerDetmath(worker);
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

function withFlag(
  l: { pathname: string; search: string; hash: string },
  flag: string,
): { pathname: string; search: string; hash: string } {
  const q = new URLSearchParams(l.search);
  const flags = (q.get('flags') ?? '').split(',').filter(Boolean);
  if (!flags.includes(flag)) flags.push(flag);
  q.set('flags', flags.join(','));
  return { ...l, search: `?${q.toString()}` };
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
// off. Screenshots (`benchShot`) leave out the overlay and the skeleton's hint and status
// line, so the reference views are clear (#275).
const params = new URLSearchParams(runnerSearch);
const shotOnly = params.get('benchShot') === '1';
const shotQuality = shotOnly ? ((params.get('quality') as Quality | null) ?? 'high') : undefined;
const app = startSkeleton({
  canvas,
  message,
  location: shotOnly ? withFlag(loc, 'no-ui-onboarding-and-privacy') : loc,
  hud: !shotOnly,
  ...(shotQuality ? { quality: shotQuality } : {}),
  history: noopHistory,
  workers: benchWorkers,
  telemetry: false,
  dev: false,
  reload: null,
}).app;

if (params.has('bench')) {
  attachBench(app, runnerSearch);
} else if (shotOnly) {
  const quality = shotQuality ?? 'high';
  const settleMs = Math.max(0, Number(params.get('settleMs') ?? 1000) || 1000);
  const fullSettle = params.get('fullSettle') === '1';
  const maxTileSettleMs = fullSettle ? 180_000 : 120_000;
  // On CPU software WebGPU adapters (~1 FPS on 65x65 foreground meshes), TerrainPass's 4-tile/frame
  // upload cap takes ~55 s to drain all ~181 far-horizon tiles even though worldgen finishes in a
  // few seconds (`queued === 0`). Once worldgen is idle and >= 112 highest-priority tiles have
  // uploaded, comparison views already match hardware baselines within < 0.5%; `--update` passes
  // `fullSettle=1` to always wait for 100% upload drain.
  const softwareUploadedFloor = 112;
  let adapter: BenchAdapterInfo = { vendor: '', architecture: '', description: '' };
  let adapterReady = false;
  const errors: string[] = [];
  let terrainSettled = false;
  let totalUploaded = 0;
  let lastResident = 0;
  let lastQueued = 0;
  let lastUploaded = 0;
  let tileFlushes = 0;
  let wakeTileWait: (() => void) | null = null;
  const residentMetric = tilesMetric('resident');
  const queuedMetric = tilesMetric('queued');
  const uploadedMetric = tilesMetric('uploaded');

  const tileSink: Sink = {
    name: 'bench-shot-tiles',
    write(records: readonly ObsRecord[]) {
      let sawResident = false;
      let resident = 0;
      let queued = 0;
      let uploaded = 0;
      for (const r of records) {
        if (
          r.k === 'error' &&
          (r.d?.kind === 'terrain.tile' || r.th === 'render' || r.th.startsWith('gen'))
        ) {
          errors.push(`[${r.th}] ${r.msg}`);
          terrainSettled = false;
          wakeTileWait?.();
          wakeTileWait = null;
          continue;
        }
        if (r.th !== 'render' || r.k !== 'count') continue;
        if (r.n === residentMetric) {
          sawResident = true;
          resident = r.v;
        } else if (r.n === queuedMetric) {
          queued = r.v;
        } else if (r.n === uploadedMetric) {
          uploaded = r.v;
        }
      }
      if (!sawResident) return;
      tileFlushes++;
      lastResident = resident;
      lastQueued = queued;
      lastUploaded = uploaded;
      totalUploaded += uploaded;
      const softwareReady =
        !fullSettle &&
        adapterReady &&
        isSoftwareAdapterInfo(adapter) &&
        totalUploaded >= softwareUploadedFloor;
      // A full 1 s render obs flush with resident tiles, zero queued tile jobs, and zero GPU
      // uploads (or >= 112 highest-priority uploads on software adapters during comparison runs)
      // means visible terrain has finished streaming and rendered.
      if (
        errors.length === 0 &&
        resident > 0 &&
        queued === 0 &&
        (uploaded === 0 || softwareReady)
      ) {
        terrainSettled = true;
        wakeTileWait?.();
        wakeTileWait = null;
      } else {
        terrainSettled = false;
      }
    },
  };
  app.hub.addSink(tileSink);

  app.render?.on('ready', (m) => {
    adapterReady = true;
    adapter = {
      vendor: m.adapter.vendor ?? '',
      architecture: m.adapter.architecture ?? '',
      description: m.adapter.description ?? '',
      ...(m.adapter.device ? { device: m.adapter.device } : {}),
    };
  });
  app.render?.on('fatal', (m) => {
    errors.push(m.reason);
    terrainSettled = false;
    wakeTileWait?.();
    wakeTileWait = null;
  });

  const ready = (async () => {
    try {
      const ok = await app.started;
      if (!ok) throw new Error('app failed to start');
      app.setQuality(quality);
      const firstFrameMs = await Promise.race([
        app.firstFrame,
        new Promise<null>((r) => setTimeout(() => r(null), 30_000)),
      ]);
      await new Promise((r) => setTimeout(r, settleMs));
      if (
        firstFrameMs !== null &&
        errors.length === 0 &&
        app.flags.includes('render-terrain') &&
        !terrainSettled
      ) {
        await new Promise<void>((resolveWait) => {
          const timer = setTimeout(() => {
            wakeTileWait = null;
            if (!terrainSettled && errors.length === 0) {
              errors.push(
                `terrain tiles did not finish streaming within ${maxTileSettleMs} ms (flushes=${tileFlushes}, resident=${lastResident}, queued=${lastQueued}, uploaded=${lastUploaded}, totalUploaded=${totalUploaded})`,
              );
            }
            resolveWait();
          }, maxTileSettleMs);
          wakeTileWait = () => {
            clearTimeout(timer);
            resolveWait();
          };
        });
      }
      return {
        adapter,
        isSoftwareAdapter: isSoftwareAdapterInfo(adapter),
        firstFrameMs,
        errors,
      };
    } finally {
      wakeTileWait = null;
      app.hub.removeSink(tileSink);
    }
  })();

  (globalThis as { __arcwardShotReady?: Promise<unknown> }).__arcwardShotReady = ready;
}
