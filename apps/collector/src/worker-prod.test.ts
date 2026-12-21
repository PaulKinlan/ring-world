// The same Worker with ENV=prod and report-only isolation.
import { afterAll, beforeAll, expect, it } from 'vitest';
import { batch } from './test/samples.ts';
import { startTestWorker, type TestWorker } from './test/worker.ts';

let w: TestWorker;
beforeAll(async () => {
  w = await startTestWorker({ ENV: 'prod', ISOLATION_MODE: 'report-only' });
});
afterAll(async () => {
  await w?.dispose();
});

it('sends report-only isolation headers', async () => {
  const res = await w.fetch('/');
  await res.arrayBuffer();
  expect(res.headers.get('cross-origin-embedder-policy')).toBeNull();
  expect(res.headers.get('cross-origin-embedder-policy-report-only')).toContain('require-corp');
  expect(res.headers.get('cross-origin-opener-policy-report-only')).toContain('same-origin');
});

it('keeps a frame sample in D1 without AE read credentials, not counts, and hides the dev page', async () => {
  const res = await fetchObs();
  expect(res.status).toBe(204);
  expect(w.query('SELECT name, thread, p95 FROM hists')).toEqual([
    { name: 'frame', thread: 'render', p95: 1 },
  ]);
  expect(w.query('SELECT * FROM counts')).toEqual([]);
  expect(w.query('SELECT name FROM events')).toEqual([{ name: 'boot' }]);
  expect((await w.fetch('/_/dev/recent')).status).toBe(404);
  expect((await w.fetch('/_/dev/recent', { method: 'POST' })).status).toBe(404);
});

it('skips automated and fast non-sampled spans in D1 while retaining slow spans in prod (#6165)', async () => {
  await w.fetch('/_/obs', {
    method: 'POST',
    body: JSON.stringify(
      batch(
        [
          { k: 'event', n: 'obs.start', th: 'main', t: 1, d: { automated: true } },
          { k: 'span', n: 'frame', th: 'render', t0: 1, d: 42 },
        ],
        'prod-auto-sess',
      ),
    ),
  });
  await w.fetch('/_/obs', {
    method: 'POST',
    body: JSON.stringify(
      batch(
        [
          { k: 'span', n: 'sim.tick', th: 'sim', t0: 10, d: 1.5 },
          { k: 'span', n: 'frame', th: 'render', t0: 20, d: 24 },
          { k: 'span', n: 'gpu.terrain', th: 'render', t0: 22, d: 3 },
        ],
        'prod-player-sess-unsampled-1',
      ),
    ),
  });
  const stored = w.query<{ session: string; name: string; dur: number }>(
    'SELECT session, name, dur FROM spans ORDER BY t0 ASC',
  );
  expect(stored).toEqual([
    { session: 'prod-player-sess-unsampled-1', name: 'frame', dur: 24 },
    { session: 'prod-player-sess-unsampled-1', name: 'gpu.terrain', dur: 3 },
  ]);
});

function fetchObs() {
  return w.fetch('/_/obs', {
    method: 'POST',
    body: JSON.stringify(
      batch([
        { k: 'hist', n: 'frame', th: 'render', t: 1, count: 1, p50: 1, p95: 1, p99: 1, max: 1 },
        { k: 'count', n: 'c', th: 'main', t: 1, v: 1 },
        { k: 'event', n: 'boot', th: 'main', t: 1 },
      ]),
    ),
  });
}
