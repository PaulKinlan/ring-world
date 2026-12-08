// Benchmarks for the transport layer. Run with `pnpm bench` from this folder; numbers go in
// the task's log file. Not part of `pnpm test`.
import { emptyViewState, VIEW_SNAPSHOT_BYTES, writeView } from '@arcward/core';
import { afterEach, describe, expect, it } from 'vitest';
import { Channel, createSnapshotBuffer, JobPool, SnapshotWriter } from './index.ts';
import type { FromEcho, SpinJob, SpinResult, ToEcho } from './test-workers/types.ts';

const workers: Worker[] = [];
afterEach(() => {
  for (const w of workers.splice(0)) w.terminate();
});
function worker(name: 'echo' | 'jobs'): Worker {
  const url =
    name === 'echo'
      ? new URL('./test-workers/echo.worker.ts', import.meta.url)
      : new URL('./test-workers/jobs.worker.ts', import.meta.url);
  const w = new Worker(url, { type: 'module' });
  workers.push(w);
  return w;
}
function pct(xs: number[], p: number): number {
  const s = xs.slice().sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))] ?? 0;
}
const us = (ms: number) => `${(ms * 1000).toFixed(1)} µs`;
const mode = `isolated=${globalThis.crossOriginIsolated}`;

describe(`transport bench (${mode})`, () => {
  it('round trip main <-> worker', async () => {
    const ch = new Channel<FromEcho, ToEcho>(worker('echo'));
    const N = 3000;
    // warm up
    for (let i = 0; i < 200; i++) await ch.request<number>({ v: 1, type: 'add', a: i, b: 1 });
    const send: number[] = [];
    let resolve: () => void = () => {};
    ch.on('pong', () => resolve());
    for (let i = 0; i < N; i++) {
      const t0 = performance.now();
      await new Promise<void>((r) => {
        resolve = r;
        ch.send({ v: 1, type: 'ping', n: i });
      });
      send.push(performance.now() - t0);
    }
    const req: number[] = [];
    for (let i = 0; i < N; i++) {
      const t0 = performance.now();
      await ch.request<number>({ v: 1, type: 'add', a: i, b: 1 });
      req.push(performance.now() - t0);
    }
    console.log(
      `[bench ${mode}] send/on round trip x${N}: p50 ${us(pct(send, 50))}, p95 ${us(pct(send, 95))}, p99 ${us(pct(send, 99))}`,
    );
    console.log(
      `[bench ${mode}] request round trip x${N}: p50 ${us(pct(req, 50))}, p95 ${us(pct(req, 95))}, p99 ${us(pct(req, 99))}`,
    );
    expect(pct(req, 50)).toBeLessThan(5);
  });

  it('1,000 queued jobs: scheduling overhead', async () => {
    const ports = Array.from({ length: 4 }, () => {
      const { port1, port2 } = new MessageChannel();
      worker('jobs').postMessage({ port: port2 }, [port2]);
      return port1;
    });
    // warm up the workers
    const warm = new JobPool<SpinJob, SpinResult>(ports, { maxInFlightPerWorker: 2 });
    await Promise.all(Array.from({ length: 200 }, (_, n) => warm.submit({ n }, n).result));
    warm.close();

    const N = 1000;
    const pool = new JobPool<SpinJob, SpinResult>(ports, { maxInFlightPerWorker: 2 });
    const t0 = performance.now();
    const jobs = Array.from({ length: N }, (_, n) => pool.submit({ n }, (n * 7919) % 1000));
    const tSubmit = performance.now() - t0;
    const t1 = performance.now();
    for (const j of jobs) pool.reprioritise(j.id, (j.id * 104729) % 1000);
    const tRepri = performance.now() - t1;
    const t2 = performance.now();
    for (let i = 0; i < N; i += 4) pool.cancel((jobs[i] as { id: number }).id);
    const tCancel = performance.now() - t2;
    const t3 = performance.now();
    await Promise.allSettled(jobs.map((j) => j.result));
    const tDrain = performance.now() - t3;
    const s = pool.stats();
    console.log(
      `[bench ${mode}] ${N} jobs: submit ${tSubmit.toFixed(2)} ms (${us(tSubmit / N)}/job), ` +
        `reprioritise all ${tRepri.toFixed(2)} ms, cancel ${N / 4} ${tCancel.toFixed(2)} ms, ` +
        `drain on 4 workers ${tDrain.toFixed(1)} ms (${us(tDrain / s.done)}/job end to end); done=${s.done} cancelled=${s.cancelled} skipped=${s.skipped}`,
    );
    expect(s.done + s.cancelled).toBe(N);
  });

  it('snapshot write cost', () => {
    const { buffer, shared } = createSnapshotBuffer(VIEW_SNAPSHOT_BYTES);
    const { port1 } = new MessageChannel();
    const w = new SnapshotWriter(buffer, { name: 'view', ports: [port1] });
    const state = emptyViewState();
    const N = 20000;
    const t0 = performance.now();
    for (let i = 0; i < N; i++) {
      state.tick = i;
      w.write(writeView, state);
    }
    const t = performance.now() - t0;
    console.log(`[bench ${mode}] view snapshot write (shared=${shared}) x${N}: ${us(t / N)}/write`);
  });
});
