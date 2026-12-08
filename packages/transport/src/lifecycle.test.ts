// Pure-Node regression tests for JobPool, serveJobs, and Channel close/stop lifecycle (#512).
import { describe, expect, it, vi } from 'vitest';
import { CancelledError, Channel, JobPool, type PortLike, serveJobs } from './index.ts';

interface FakePort extends PortLike {
  readonly sent: unknown[];
  readonly listenerCount: number;
  deliver(data: unknown): void;
}

function makeFakePort(): FakePort {
  const listeners = new Set<(ev: MessageEvent) => void>();
  const sent: unknown[] = [];
  return {
    sent,
    get listenerCount() {
      return listeners.size;
    },
    postMessage(message: unknown) {
      sent.push(message);
    },
    addEventListener(_type: 'message', listener: (ev: MessageEvent) => void) {
      listeners.add(listener);
    },
    removeEventListener(_type: 'message', listener: (ev: MessageEvent) => void) {
      listeners.delete(listener);
    },
    deliver(data: unknown) {
      for (const fn of [...listeners]) fn({ data } as MessageEvent);
    },
  };
}

describe('JobPool, serveJobs, and Channel lifecycle (#512)', () => {
  it('JobPool.close() zeroes inFlight, detaches listeners, and ignores subsequent replies', async () => {
    const p1 = makeFakePort();
    const p2 = makeFakePort();
    const pool = new JobPool<{ id: number }, number>([p1, p2], { maxInFlightPerWorker: 1 });
    expect(p1.listenerCount).toBe(1);
    expect(p2.listenerCount).toBe(1);

    const j1 = pool.submit({ id: 1 }, 0);
    const j2 = pool.submit({ id: 2 }, 1);
    const j3 = pool.submit({ id: 3 }, 2);
    expect(pool.stats()).toMatchObject({ inFlight: 2, queued: 1, cancelled: 0 });

    pool.close();
    await expect(j1.result).rejects.toBeInstanceOf(CancelledError);
    await expect(j2.result).rejects.toBeInstanceOf(CancelledError);
    await expect(j3.result).rejects.toBeInstanceOf(CancelledError);

    expect(pool.stats()).toMatchObject({ inFlight: 0, queued: 0, cancelled: 3 });
    expect(p1.listenerCount).toBe(0);
    expect(p2.listenerCount).toBe(0);

    // Late replies after close have no listener and leave stats unchanged.
    p1.deliver({ v: 1, type: 'jobDone', job: j1.id, result: 42 });
    expect(pool.stats()).toMatchObject({ inFlight: 0, queued: 0, done: 0, cancelled: 3 });
  });

  it('JobPool ignores null and non-object worker messages without throwing (DEV and prod)', () => {
    const port = makeFakePort();
    const pool = new JobPool<{ id: number }, number>([port], { maxInFlightPerWorker: 1 });
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      // Exercise the production guard directly with import.meta.env.DEV disabled.
      vi.stubEnv('DEV', false);
      expect(() => port.deliver(null)).not.toThrow();
      expect(() => port.deliver(undefined)).not.toThrow();
      expect(() => port.deliver('not-an-object')).not.toThrow();
      expect(() => port.deliver(123)).not.toThrow();
      expect(errSpy).not.toHaveBeenCalled();

      // Also verify the DEV diagnostic path still logs without throwing.
      vi.stubEnv('DEV', true);
      expect(() => port.deliver(null)).not.toThrow();
      expect(errSpy).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllEnvs();
      errSpy.mockRestore();
      pool.close();
    }
  });

  it('serveJobs stop() suppresses late async handler replies and skips queued jobs', async () => {
    const port = makeFakePort();
    let releaseFirst!: () => void;
    let firstStarted!: () => void;
    const started = new Promise<void>((r) => {
      firstStarted = r;
    });
    const ran: number[] = [];

    const stop = serveJobs<{ n: number }, number>(port, async (job) => {
      ran.push(job.n);
      if (job.n === 1) {
        firstStarted();
        await new Promise<void>((r) => {
          releaseFirst = r;
        });
      }
      return { result: job.n * 2, transfer: [] };
    });

    port.deliver({ v: 1, type: 'job', job: 1, payload: { n: 1 } });
    port.deliver({ v: 1, type: 'job', job: 2, payload: { n: 2 } });
    await started;

    // Stop while job 1 is awaiting and job 2 is queued.
    stop();
    // Idempotent second call.
    stop();
    expect(port.listenerCount).toBe(0);

    // Finish job 1: must NOT post jobDone or run job 2.
    releaseFirst();
    await new Promise((r) => setTimeout(r, 20));
    expect(ran).toEqual([1]);
    expect(port.sent).toEqual([]);
  });

  it('serveJobs stop() suppresses late async handler errors', async () => {
    const port = makeFakePort();
    let failFirst!: (err: Error) => void;
    let firstStarted!: () => void;
    const started = new Promise<void>((r) => {
      firstStarted = r;
    });

    const stop = serveJobs<{ n: number }, number>(port, async () => {
      firstStarted();
      await new Promise<void>((_res, rej) => {
        failFirst = rej;
      });
      return { result: 0, transfer: [] };
    });

    port.deliver({ v: 1, type: 'job', job: 1, payload: { n: 1 } });
    await started;
    stop();
    failFirst(new Error('late boom'));
    await new Promise((r) => setTimeout(r, 20));
    expect(port.sent).toEqual([]);
  });

  it('Channel.handle() does not post replies after Channel.close() when async handlers settle late', async () => {
    const port = makeFakePort();
    const ch = new Channel<{ v: 1; type: 'slow'; rid?: number }, { v: 1; type: 'slow' }>(port);
    let resolveSlow!: (v: string) => void;
    let rejectSlow!: (e: Error) => void;
    let call = 0;

    ch.handle('slow', () => {
      call++;
      return new Promise<string>((res, rej) => {
        if (call === 1) resolveSlow = res;
        else rejectSlow = rej;
      });
    });

    port.deliver({ v: 1, type: 'slow', rid: 1 });
    port.deliver({ v: 1, type: 'slow', rid: 2 });
    expect(call).toBe(2);

    ch.close();
    expect(port.listenerCount).toBe(0);

    resolveSlow('late-ok');
    rejectSlow(new Error('late-err'));
    await new Promise((r) => setTimeout(r, 20));
    expect(port.sent).toEqual([]);
  });
});
