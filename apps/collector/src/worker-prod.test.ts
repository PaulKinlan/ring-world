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

it('keeps hist and count out of D1 and hides the dev page', async () => {
  const res = await fetchObs();
  expect(res.status).toBe(204);
  expect(w.query('SELECT * FROM hists')).toEqual([]);
  expect(w.query('SELECT * FROM counts')).toEqual([]);
  expect(w.query('SELECT name FROM events')).toEqual([{ name: 'boot' }]);
  expect((await w.fetch('/_/dev/recent')).status).toBe(404);
  expect((await w.fetch('/_/dev/recent', { method: 'POST' })).status).toBe(404);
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
