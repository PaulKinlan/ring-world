import { afterEach, describe, expect, it, vi } from 'vitest';
import { CancelledError, JobPool } from './index.ts';
import type { ReleaseGate, SpinJob, SpinResult } from './test-workers/types.ts';

const workers: Worker[] = [];
function jobPorts(n: number): MessagePort[] {
  return Array.from({ length: n }, () => {
    const w = new Worker(new URL('./test-workers/jobs.worker.ts', import.meta.url), {
      type: 'module',
    });
    workers.push(w);
    const { port1, port2 } = new MessageChannel();
    w.postMessage({ port: port2 }, [port2]);
    return port1;
  });
}
afterEach(() => {
  for (const w of workers.splice(0)) w.terminate();
});

describe('JobPool', () => {
  it('runs jobs on workers and returns results', async () => {
    const pool = new JobPool<SpinJob, SpinResult>(jobPorts(3), { maxInFlightPerWorker: 2 });
    const jobs = Array.from({ length: 40 }, (_, n) => pool.submit({ n }, n));
    const results = await Promise.all(jobs.map((j) => j.result));
    expect(results.map((r) => r.doubled)).toEqual(Array.from({ length: 40 }, (_, n) => 2 * n));
    expect(pool.stats()).toMatchObject({ queued: 0, inFlight: 0, done: 40, cancelled: 0 });
  });

  it('runs queued jobs lowest priority first, ties in order, honouring reprioritise and cancel', async () => {
    const pool = new JobPool<SpinJob, SpinResult>(jobPorts(1), { maxInFlightPerWorker: 1 });
    const order: number[] = [];
    const track = (j: { result: Promise<SpinResult> }) =>
      j.result.then((r) => order.push(r.n)).catch(() => {});
    const blocker = pool.submit({ n: 0, spinMs: 30 }, 0);
    const b = pool.submit({ n: 1 }, 5);
    const c = pool.submit({ n: 2 }, 1);
    const d = pool.submit({ n: 3 }, 3);
    const e = pool.submit({ n: 4 }, 1);
    const f = pool.submit({ n: 5 }, 1);
    expect(pool.stats()).toMatchObject({ queued: 5, inFlight: 1 });
    pool.reprioritise(d.id, 0);
    pool.cancel(e.id);
    await Promise.all([blocker, b, c, d, e, f].map(track));
    expect(order).toEqual([0, 3, 2, 5, 1]);
    await expect(e.result).rejects.toBeInstanceOf(CancelledError);
    expect(pool.stats()).toMatchObject({ queued: 0, inFlight: 0, done: 5, cancelled: 1 });
  });

  it('tells the worker to skip a sent job that has not started', async () => {
    const pool = new JobPool<SpinJob, SpinResult>(jobPorts(1), { maxInFlightPerWorker: 2 });
    // a holds the worker until it is released, so b is still waiting there when the cancel
    // arrives: one port keeps message order (job a, job b, cancel b, release), with no timers.
    const a = pool.submit({ n: 1, gate: 'a' }, 0);
    const b = pool.submit({ n: 2 }, 0);
    expect(pool.stats().inFlight).toBe(2);
    pool.cancel(b.id);
    const release: ReleaseGate = { v: 1, type: 'release', gate: 'a' };
    pool.broadcast(release);
    await expect(b.result).rejects.toBeInstanceOf(CancelledError);
    await a.result;
    await pool.submit({ n: 3 }, 0).result; // the worker answered b before this
    expect(pool.stats()).toMatchObject({ inFlight: 0, done: 2, cancelled: 1, skipped: 1 });
  });

  it('transfers result buffers and broadcasts to every worker', async () => {
    const pool = new JobPool<SpinJob, SpinResult>(jobPorts(2), { maxInFlightPerWorker: 1 });
    pool.broadcast({ v: 1, type: 'setRing', ring: 'great' } as { v: 1; type: string });
    const [r1, r2] = await Promise.all([
      pool.submit({ n: 1, bytes: 4096 }, 0).result,
      pool.submit({ n: 2, bytes: 4096 }, 0).result,
    ]);
    expect(r1?.buffer?.byteLength).toBe(4096);
    expect([r1?.ring, r2?.ring]).toEqual(['great', 'great']);
  });

  it('rejects a job whose handler throws, and keeps going', async () => {
    const pool = new JobPool<SpinJob, SpinResult>(jobPorts(1), { maxInFlightPerWorker: 1 });
    await expect(pool.submit({ n: -1 }, 0).result).rejects.toThrow(/bad job/);
    expect((await pool.submit({ n: 4 }, 0).result).doubled).toBe(8);
    expect(pool.stats()).toMatchObject({ failed: 1, done: 1 });
  });

  it('rejects a job that cannot be sent and frees its slot', async () => {
    const pool = new JobPool<SpinJob, SpinResult>(jobPorts(1), { maxInFlightPerWorker: 1 });
    const bad = pool.submit({ n: 1, fn: () => 1 } as SpinJob, 0);
    await expect(bad.result).rejects.toThrow();
    expect((await pool.submit({ n: 2 }, 0).result).doubled).toBe(4);
    expect(pool.stats()).toMatchObject({ inFlight: 0, failed: 1, done: 1 });
  });

  it('rejects submissions after close', async () => {
    const pool = new JobPool<SpinJob, SpinResult>(jobPorts(1), { maxInFlightPerWorker: 1 });
    pool.close();
    await expect(pool.submit({ n: 1 }, 0).result).rejects.toThrow(/closed/);
    expect(pool.stats()).toMatchObject({ queued: 0, inFlight: 0 });
  });

  it('close() cancels in-flight and queued jobs and clears inFlight to 0 (#512)', async () => {
    const pool = new JobPool<SpinJob, SpinResult>(jobPorts(1), { maxInFlightPerWorker: 2 });
    const a = pool.submit({ n: 1, gate: 'a' }, 0);
    const b = pool.submit({ n: 2, gate: 'b' }, 1);
    const c = pool.submit({ n: 3 }, 2);
    expect(pool.stats()).toMatchObject({ inFlight: 2, queued: 1 });
    pool.close();
    await expect(a.result).rejects.toBeInstanceOf(CancelledError);
    await expect(b.result).rejects.toBeInstanceOf(CancelledError);
    await expect(c.result).rejects.toBeInstanceOf(CancelledError);
    expect(pool.stats()).toMatchObject({ inFlight: 0, queued: 0, cancelled: 3 });
  });

  it('invokes onError on malformed worker frames without calling console.error (#5505)', async () => {
    const { port1, port2 } = new MessageChannel();
    const errors: Error[] = [];
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const pool = new JobPool<SpinJob, SpinResult>([port1], {
      maxInFlightPerWorker: 1,
      onError(err) {
        errors.push(err);
      },
    });
    try {
      port2.postMessage({ v: 99, type: 'jobDone', job: 1, result: null });
      port2.postMessage({ v: 1, type: 'unknownType' });
      await new Promise((r) => setTimeout(r, 25));
      expect(errors.map((e) => e.message)).toEqual([
        'job pool: message without v: 1',
        'job pool: unknown message',
      ]);
      expect(errSpy).not.toHaveBeenCalled();
    } finally {
      errSpy.mockRestore();
      pool.close();
      port1.close();
      port2.close();
    }
  });
});
