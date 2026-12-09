import {
  emptyInputState,
  emptyViewState,
  INPUT_SNAPSHOT_BYTES,
  type MainToSim,
  readView,
  type SimToMain,
  snapshotViews,
  VIEW_MODE,
  VIEW_SNAPSHOT_BYTES,
  writeInput,
} from '@arcward/core';
import { afterEach, describe, expect, it } from 'vitest';
import { testRing } from './test-fixtures.ts';

const workers: Worker[] = [];
afterEach(() => {
  for (const w of workers.splice(0)) w.terminate();
});

// Cold Vite transform + init of test-sim.worker.ts (which imports @arcward/worldgen) can exceed
// 5 s when multiple Chromium suites run concurrently under parallel `pnpm check`.
const READY_TIMEOUT_MS = 20_000;
const TEST_TIMEOUT_MS = 30_000;

function waitFor(w: Worker, type: SimToMain['type'], timeoutMs = 10_000): Promise<SimToMain> {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(t);
      w.removeEventListener('message', on);
      w.removeEventListener('error', onError);
    };
    const t = setTimeout(() => {
      cleanup();
      reject(new Error(`no ${type} in ${timeoutMs} ms`));
    }, timeoutMs);
    const on = (ev: MessageEvent) => {
      if (ev.data?.type === type) {
        cleanup();
        resolve(ev.data as SimToMain);
      }
    };
    const onError = (ev: ErrorEvent) => {
      cleanup();
      reject(ev.error ?? new Error(ev.message || 'sim worker error'));
    };
    w.addEventListener('message', on);
    w.addEventListener('error', onError);
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitUntil(predicate: () => boolean, timeoutMs = 5_000, stepMs = 15): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) {
      throw new Error(`waitUntil timed out after ${timeoutMs} ms`);
    }
    await sleep(stepMs);
  }
}

function start(shared: boolean) {
  const w = new Worker(new URL('./test-sim.worker.ts', import.meta.url), { type: 'module' });
  workers.push(w);
  const send = (m: MainToSim, t: Transferable[] = []) => w.postMessage(m, t);
  const inputBuf = shared
    ? new SharedArrayBuffer(INPUT_SNAPSHOT_BYTES)
    : new ArrayBuffer(INPUT_SNAPSHOT_BYTES);
  const viewBuf = shared ? new SharedArrayBuffer(VIEW_SNAPSHOT_BYTES) : null;
  const snap = new MessageChannel();
  const obsCh = new MessageChannel();
  obsCh.port1.start();
  const ready = waitFor(w, 'ready', READY_TIMEOUT_MS);
  send(
    {
      v: 1,
      type: 'init',
      flags: ['fly'],
      snapshots: { input: shared ? (inputBuf as SharedArrayBuffer) : null, view: viewBuf },
      snapshotPort: snap.port2,
      obs: obsCh.port2,
    },
    [snap.port2, obsCh.port2],
  );
  return { w, send, inputBuf, viewBuf, snapPort: snap.port1, ready };
}

describe('sim worker', () => {
  it(
    'ticks at 60 Hz, flies on input and writes the shared view snapshot',
    async () => {
      expect(crossOriginIsolated).toBe(true);
      const sim = start(true);
      await sim.ready;
      sim.send({
        v: 1,
        type: 'setRing',
        spec: testRing(),
        spawn: { ts0: 0, s: 2, u: 0, h: 50 },
        look: [Math.PI, 0], // facing -s, so flying forward crosses s = 0
      });
      const inV = snapshotViews(sim.inputBuf);
      const viewV = snapshotViews(sim.viewBuf as SharedArrayBuffer);
      const view = emptyViewState();
      await waitUntil(() => readView(viewV, view) && view.tick > 0);
      const tick0 = view.tick;
      const t0 = Date.now();
      writeInput(inV, { ...emptyInputState(), moveY: 1 });
      await sleep(500);
      readView(viewV, view);
      const ticks = view.tick - tick0;
      const elapsedS = (Date.now() - t0) / 1000;
      // About 60 per second; loose bounds for a shared CI machine (AGENTS.md Rule 9: 10x ceiling tolerance).
      expect(ticks).toBeGreaterThan(elapsedS * 60 * 0.2);
      expect(ticks).toBeLessThan(elapsedS * 60 * 1.25);
      expect(view.mode).toBe(VIEW_MODE.fly);
      // Crossed s = 0 into the last tile of the ring.
      expect(view.ts0).toBe(testRing().circumferenceM / 64 - 1);
      expect(view.s).toBeGreaterThanOrEqual(0);
      expect(view.s).toBeLessThan(64);
      expect(Math.abs(view.tickTimeMs - Date.now())).toBeLessThan(1000);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'sends view to main at most twice a second, and pathDone at the end of a path',
    async () => {
      const sim = start(true);
      await sim.ready;
      const views: number[] = [];
      sim.w.addEventListener('message', (ev) => {
        if (ev.data?.type === 'view') views.push(Date.now());
      });
      sim.send({
        v: 1,
        type: 'setRing',
        spec: testRing(),
        spawn: { ts0: 9, s: 0, u: 0, h: 0 },
        look: [0, 0],
      });
      const done = waitFor(sim.w, 'pathDone');
      sim.send({
        v: 1,
        type: 'followPath',
        keyframes: [
          { atS: 0, pos: { ts0: 9, s: 0, u: 0, h: 0 }, look: [0, 0] },
          { atS: 0.3, pos: { ts0: 10, s: 0, u: 0, h: 0 }, look: [0, 0] },
        ],
      });
      await done;
      await sleep(1100);
      expect(views.length).toBeGreaterThanOrEqual(1);
      expect(views.length).toBeLessThanOrEqual(4);
      for (let i = 1; i < views.length; i++)
        expect((views[i] as number) - (views[i - 1] as number)).toBeGreaterThan(300);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'copy fallback: reads input copies and posts view copies to the snapshot port',
    async () => {
      const sim = start(false);
      await sim.ready;
      sim.send({
        v: 1,
        type: 'setRing',
        spec: testRing(),
        spawn: { ts0: 100, s: 0, u: 0, h: 0 },
        look: [0, 0],
      });
      const latest = new ArrayBuffer(VIEW_SNAPSHOT_BYTES);
      let copies = 0;
      sim.snapPort.onmessage = (ev) => {
        if (ev.data?.type === 'snapshot' && ev.data.name === 'view') {
          new Uint8Array(latest).set(new Uint8Array(ev.data.buffer));
          copies++;
        }
      };
      await waitUntil(() => copies > 0);
      const inV = snapshotViews(sim.inputBuf);
      writeInput(inV, { ...emptyInputState(), moveY: 1 });
      const copy = (sim.inputBuf as ArrayBuffer).slice(0);
      sim.send({ v: 1, type: 'snapshot', name: 'input', buffer: copy }, [copy]);
      const view = emptyViewState();
      await waitUntil(
        () =>
          copies > 5 && readView(snapshotViews(latest), view) && view.ts0 * 64 + view.s > 100 * 64,
      );
      expect(readView(snapshotViews(latest), view)).toBe(true);
      expect(copies).toBeGreaterThan(5);
      expect(view.ts0 * 64 + view.s).toBeGreaterThan(100 * 64);
    },
    TEST_TIMEOUT_MS,
  );
});
