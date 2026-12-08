// Standalone benchmark/GPU-check page entry (served at /src/bench/runner.html).
// Boots the real startApp with the real @arcward/sim and @arcward/render workers,
// applies the target world address from `?address=...`, and attaches either `?bench=<scene>`
// or `?benchShot=1` (for --gpu-check screenshots).
import type { Quality } from '@arcward/core';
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
const shotOnly = new URLSearchParams(runnerSearch).get('benchShot') === '1';
const app = startSkeleton({
  canvas,
  message,
  location: shotOnly ? withFlag(loc, 'no-ui-onboarding-and-privacy') : loc,
  hud: !shotOnly,
  history: noopHistory,
  workers: benchWorkers,
  telemetry: false,
  dev: false,
  reload: null,
}).app;

const params = new URLSearchParams(runnerSearch);
if (params.has('bench')) {
  attachBench(app, runnerSearch);
} else if (params.get('benchShot') === '1') {
  const quality = (params.get('quality') as Quality | null) ?? 'high';
  const settleMs = Math.max(0, Number(params.get('settleMs') ?? 1000) || 1000);
  let adapter: BenchAdapterInfo = { vendor: '', architecture: '', description: '' };
  const errors: string[] = [];
  app.render?.on('ready', (m) => {
    adapter = {
      vendor: m.adapter.vendor ?? '',
      architecture: m.adapter.architecture ?? '',
      description: m.adapter.description ?? '',
      ...(m.adapter.device ? { device: m.adapter.device } : {}),
    };
  });
  app.render?.on('fatal', (m) => errors.push(m.reason));

  const ready = (async () => {
    const ok = await app.started;
    if (!ok) throw new Error('app failed to start');
    app.setQuality(quality);
    const firstFrameMs = await Promise.race([
      app.firstFrame,
      new Promise<null>((r) => setTimeout(() => r(null), 15_000)),
    ]);
    await new Promise((r) => setTimeout(r, settleMs));
    return {
      adapter,
      isSoftwareAdapter: isSoftwareAdapterInfo(adapter),
      firstFrameMs,
      errors,
    };
  })();

  (globalThis as { __arcwardShotReady?: Promise<unknown> }).__arcwardShotReady = ready;
}
