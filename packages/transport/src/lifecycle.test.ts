// Pure-Node regression tests for JobPool, serveJobs, and Channel close/stop lifecycle (#512).
import { describe, expect, it, vi } from 'vitest';
import {
  CancelledError,
  Channel,
  createSnapshotBuffer,
  JobPool,
  type PortLike,
  SnapshotReader,
  SnapshotWriter,
  serveJobs,
} from './index.ts';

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

  it('JobPool, serveJobs, Channel, and SnapshotReader report malformed messages via onError without calling console.error (#5505)', () => {
    const port = makeFakePort();
    const silentPool = new JobPool<{ id: number }, number>([port], { maxInFlightPerWorker: 1 });
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      // Production guard: null/non-object messages are ignored silently.
      vi.stubEnv('DEV', false);
      expect(() => port.deliver(null)).not.toThrow();
      expect(() => port.deliver(undefined)).not.toThrow();
      expect(() => port.deliver('not-an-object')).not.toThrow();
      expect(() => port.deliver(123)).not.toThrow();
      expect(errSpy).not.toHaveBeenCalled();

      // DEV default (omitted onError): silent no-op, zero console.error calls.
      vi.stubEnv('DEV', true);
      expect(() => port.deliver(null)).not.toThrow();
      expect(() => port.deliver({ v: 1, type: 'mystery' })).not.toThrow();
      expect(errSpy).not.toHaveBeenCalled();

      // Custom JobPool onError receives protocol mismatch and unknown message types.
      const poolPort = makeFakePort();
      const poolErrors: Array<{ message: string; detail: unknown }> = [];
      const reportedPool = new JobPool<{ id: number }, number>([poolPort], {
        maxInFlightPerWorker: 1,
        onError(error, detail) {
          poolErrors.push({ message: error.message, detail });
        },
      });
      poolPort.deliver({ v: 99, type: 'jobDone', job: 1, result: 1 });
      poolPort.deliver({ v: 1, type: 'unexpected' });
      expect(poolErrors).toHaveLength(2);
      expect(poolErrors[0]?.message).toMatch(/without v: 1/);
      expect(poolErrors[1]?.message).toMatch(/unknown message/);
      reportedPool.close();

      // Throwing JobPool onError is isolated.
      const hostilePoolPort = makeFakePort();
      const hostilePool = new JobPool<{ id: number }, number>([hostilePoolPort], {
        maxInFlightPerWorker: 1,
        onError() {
          throw new Error('pool onError boom');
        },
      });
      expect(() => hostilePoolPort.deliver(null)).not.toThrow();
      hostilePool.close();

      // serveJobs: silent default and custom onError on bad protocol version.
      const workerPort = makeFakePort();
      const serveErrors: Array<{ message: string; detail: unknown }> = [];
      const stopReported = serveJobs<number, number>(
        workerPort,
        (n) => ({ result: n, transfer: [] }),
        {
          onError(error, detail) {
            serveErrors.push({ message: error.message, detail });
          },
        },
      );
      workerPort.deliver({ v: 2, type: 'job', job: 1, payload: 1 });
      expect(serveErrors).toHaveLength(1);
      expect(serveErrors[0]?.message).toMatch(/serveJobs: message without v: 1/);
      stopReported();

      const silentWorkerPort = makeFakePort();
      const stopSilent = serveJobs<number, number>(silentWorkerPort, (n) => ({
        result: n,
        transfer: [],
      }));
      silentWorkerPort.deliver({ v: 0, type: 'job', job: 1, payload: 1 });
      stopSilent();

      // Channel: silent default when onError is omitted; custom onError receives bad frames.
      const silentChPort = makeFakePort();
      const silentCh = new Channel<{ v: 1; type: 'ping' }, { v: 1; type: 'ping' }>(silentChPort);
      silentChPort.deliver({ v: 2, type: 'ping' });
      silentCh.close();

      const chErrors: Error[] = [];
      const chPort = makeFakePort();
      const ch = new Channel<{ v: 1; type: 'ping' }, { v: 1; type: 'ping' }>(chPort, {
        onError(error) {
          chErrors.push(error);
        },
      });
      chPort.deliver({ v: 2, type: 'ping' });
      expect(chErrors).toHaveLength(1);
      expect(chErrors[0]?.message).toMatch(/without v: 1/);
      ch.close();

      // SnapshotReader: silent default; custom onError fires on bad version or wrong byte length.
      const silentReader = new SnapshotReader(null, { name: 'view', bytes: 64 });
      expect(
        silentReader.receive({
          v: 2 as 1,
          type: 'snapshot',
          name: 'view',
          buffer: new ArrayBuffer(64),
        }),
      ).toBe(false);
      expect(
        silentReader.receive({ v: 1, type: 'snapshot', name: 'view', buffer: new ArrayBuffer(16) }),
      ).toBe(false);

      const snapErrors: Error[] = [];
      const reportedReader = new SnapshotReader(null, {
        name: 'view',
        bytes: 64,
        onError(error) {
          snapErrors.push(error);
        },
      });
      expect(
        reportedReader.receive({
          v: 2 as 1,
          type: 'snapshot',
          name: 'view',
          buffer: new ArrayBuffer(64),
        }),
      ).toBe(false);
      expect(
        reportedReader.receive({
          v: 1,
          type: 'snapshot',
          name: 'view',
          buffer: new ArrayBuffer(16),
        }),
      ).toBe(false);
      expect(snapErrors.map((e) => e.message)).toEqual([
        'snapshot copy without v: 1',
        'snapshot copy of the wrong size',
      ]);

      expect(errSpy).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
      errSpy.mockRestore();
      silentPool.close();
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

  it('JobPool normalises NaN maxInFlightPerWorker and NaN priorities without stalling or corrupting heap order (#751)', async () => {
    const port = makeFakePort();
    const pool = new JobPool<{ id: number }, number>([port], { maxInFlightPerWorker: Number.NaN });
    const dispatched: number[] = [];

    // First job fills max=1 slot so remaining jobs queue in IndexedHeap.
    const j1 = pool.submit({ id: 1 }, 0);
    const j2 = pool.submit({ id: 2 }, Number.NaN);
    const j3 = pool.submit({ id: 3 }, 5);
    const j4 = pool.submit({ id: 4 }, 1);
    pool.reprioritise(j3.id, Number.NaN);
    expect(pool.stats()).toMatchObject({ inFlight: 1, queued: 3 });

    const completeNext = () => {
      const msg = port.sent.shift() as { job: number; payload: { id: number } } | undefined;
      if (!msg) return;
      dispatched.push(msg.payload.id);
      port.deliver({ v: 1, type: 'jobDone', job: msg.job, result: msg.payload.id });
    };

    while (port.sent.length > 0) completeNext();
    expect(dispatched).toEqual([1, 4, 2, 3]);
    expect(await Promise.all([j1.result, j2.result, j3.result, j4.result])).toEqual([1, 2, 3, 4]);
    pool.close();
  });

  it('JobPool.close() finishes teardown when cancel postMessage throws, and serveJobs guards jobFailed post throws (#751)', async () => {
    const port = makeFakePort();
    let throwOnCancel = false;
    const origPost = port.postMessage;
    port.postMessage = (message: unknown) => {
      const m = message as { type?: string };
      if (throwOnCancel && m.type === 'cancel') throw new Error('dead port');
      origPost(message);
    };
    const pool = new JobPool<{ id: number }, number>([port], { maxInFlightPerWorker: 1 });
    const j1 = pool.submit({ id: 1 }, 0);
    const j2 = pool.submit({ id: 2 }, 1);
    throwOnCancel = true;

    expect(() => pool.close()).not.toThrow();
    await expect(j1.result).rejects.toBeInstanceOf(CancelledError);
    await expect(j2.result).rejects.toBeInstanceOf(CancelledError);
    expect(port.listenerCount).toBe(0);
    expect(pool.stats()).toMatchObject({ inFlight: 0, queued: 0 });

    const workerPort = makeFakePort();
    workerPort.postMessage = () => {
      throw new Error('detached worker port');
    };
    const stop = serveJobs<{ n: number }, number>(workerPort, async () => {
      throw new Error('handler failure');
    });
    workerPort.deliver({ v: 1, type: 'job', job: 1, payload: { n: 1 } });
    await new Promise((r) => setTimeout(r, 20));
    stop();
  });

  it('Channel.request rejects invalid timeoutMs, reply() respects close(), and snapshot helpers reject bad byte sizes (#751)', async () => {
    const port = makeFakePort();
    const ch = new Channel<{ v: 1; type: 'req'; rid?: number }, { v: 1; type: 'req' }>(port);
    for (const bad of [Number.NaN, -1, Number.POSITIVE_INFINITY]) {
      await expect(
        ch.request({ v: 1, type: 'req' }, undefined, { timeoutMs: bad }),
      ).rejects.toBeInstanceOf(RangeError);
    }
    expect(ch.pending).toBe(0);
    expect(port.sent).toEqual([]);

    ch.handle('req', async () => {
      throw new Error('boom');
    });
    port.postMessage = () => {
      throw new Error('port detached');
    };
    port.deliver({ v: 1, type: 'req', rid: 99 });
    await new Promise((r) => setTimeout(r, 10));

    ch.close();
    expect(() => ch.reply({ v: 1, type: 'req', rid: 1 }, 'ignored')).not.toThrow();

    for (const bad of [Number.NaN, -1, 1.5, Number.POSITIVE_INFINITY]) {
      expect(() => createSnapshotBuffer(bad)).toThrow(RangeError);
      expect(() => new SnapshotReader(null, { name: 'view', bytes: bad })).toThrow(RangeError);
    }
    const reader = new SnapshotReader(null, { name: 'view', bytes: 64 });
    expect(reader.receive(null as never)).toBe(false);

    const { buffer } = createSnapshotBuffer(64);
    const ports: PortLike[] = [makeFakePort()];
    const writer = new SnapshotWriter(buffer, { name: 'view', ports });
    ports.length = 0;
    expect(() => writer.publish()).not.toThrow();
  });

  it('guards Channel.send and JobPool.broadcast after close(), clears Channel handlers, and rejects frozen request asynchronously (#885)', async () => {
    const chPort = makeFakePort();
    const ch = new Channel<{ v: 1; type: 'ping'; rid?: number }, { v: 1; type: 'ping' }>(chPort);

    // 1. Frozen request message rejects asynchronously with TypeError and leaves pending === 0.
    const frozen = Object.freeze({ v: 1 as const, type: 'ping' as const });
    const reqPromise = ch.request(frozen, undefined, { timeoutMs: 5_000 });
    expect(reqPromise).toBeInstanceOf(Promise);
    await expect(reqPromise).rejects.toBeInstanceOf(TypeError);
    expect(ch.pending).toBe(0);
    expect(chPort.sent).toEqual([]);

    // 2. Channel.send() is a no-op after close(), and close() clears retained handlers.
    const seen: unknown[] = [];
    const stickyListeners: Array<(ev: MessageEvent) => void> = [];
    const stickyPort: PortLike = {
      postMessage(message: unknown) {
        chPort.postMessage(message);
      },
      addEventListener(_type: 'message', listener: (ev: MessageEvent) => void) {
        stickyListeners.push(listener);
      },
      removeEventListener() {
        // Intentionally retain listener to verify Channel.close() clears #handlers itself.
      },
    };
    const stickyCh = new Channel<{ v: 1; type: 'ping' }, { v: 1; type: 'ping' }>(stickyPort);
    const unsub = stickyCh.on('ping', (m) => seen.push(m));
    stickyCh.close();
    stickyCh.send({ v: 1, type: 'ping' });
    expect(chPort.sent).toEqual([]);
    for (const fn of stickyListeners) fn({ data: { v: 1, type: 'ping' } } as MessageEvent);
    expect(seen).toEqual([]);
    // Unsubscribing after close is idempotent; subscribing after close does not retain handlers.
    expect(() => unsub()).not.toThrow();
    const unsubAfter = stickyCh.on('ping', (m) => seen.push(m));
    for (const fn of stickyListeners) fn({ data: { v: 1, type: 'ping' } } as MessageEvent);
    expect(() => unsubAfter()).not.toThrow();
    expect(seen).toEqual([]);
    ch.close();

    // 3. JobPool.broadcast() is a no-op after close().
    const p1 = makeFakePort();
    const p2 = makeFakePort();
    const pool = new JobPool<{ id: number }, number>([p1, p2], { maxInFlightPerWorker: 1 });
    pool.broadcast({ v: 1, type: 'setRing' });
    expect(p1.sent).toHaveLength(1);
    expect(p2.sent).toHaveLength(1);

    pool.close();
    pool.broadcast({ v: 1, type: 'setRing' });
    expect(p1.sent).toHaveLength(1);
    expect(p2.sent).toHaveLength(1);
  });

  it('clamps Channel.request timeoutMs to 32-bit timer max, validates SnapshotReader SAB size, and isolates publish/broadcast port throws (#1018)', async () => {
    // 1. timeoutMs > 2^31 - 1 must not overflow setTimeout to 1 ms and reject immediately.
    const chPort = makeFakePort();
    const ch = new Channel<{ v: 1; type: 'slow'; rid?: number }, { v: 1; type: 'slow' }>(chPort);
    let settled = false;
    const req = ch.request({ v: 1, type: 'slow' }, undefined, { timeoutMs: 2_147_483_648 });
    req.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    await new Promise((r) => setTimeout(r, 25));
    expect(settled).toBe(false);
    expect(ch.pending).toBe(1);
    ch.close();
    await expect(req).rejects.toThrow('channel closed');

    // 2. SnapshotReader rejects a SharedArrayBuffer whose byteLength does not match opts.bytes.
    const sab = new SharedArrayBuffer(16);
    expect(() => new SnapshotReader(sab, { name: 'view', bytes: 64 })).toThrow(RangeError);

    // 3. SnapshotWriter.publish() delivers copies to healthy ports even if an earlier port throws.
    const badSnapPort = makeFakePort();
    badSnapPort.postMessage = () => {
      throw new Error('detached reader 0');
    };
    const goodSnapPort = makeFakePort();
    const writer = new SnapshotWriter(new ArrayBuffer(64), {
      name: 'view',
      ports: [badSnapPort, goodSnapPort],
    });
    expect(() => writer.publish()).toThrow('detached reader 0');
    expect(goodSnapPort.sent).toHaveLength(1);

    // 4. JobPool.broadcast() delivers to healthy workers even if an earlier worker port throws.
    const badWorker = makeFakePort();
    badWorker.postMessage = () => {
      throw new Error('detached worker 0');
    };
    const goodWorker = makeFakePort();
    const pool = new JobPool<{ id: number }, number>([badWorker, goodWorker], {
      maxInFlightPerWorker: 1,
    });
    expect(() => pool.broadcast({ v: 1, type: 'setRing' })).toThrow('detached worker 0');
    expect(goodWorker.sent).toEqual([{ v: 1, type: 'setRing' }]);
    pool.close();
  });

  it('supports cross-realm thenables, halts post-close Channel dispatch, and guards JobPool/serveJobs teardown & job IDs (#1725)', async () => {
    // 1. Channel.handle() awaits cross-realm thenables (not instanceof Promise) and replies cleanly.
    const { port1, port2 } = new MessageChannel();
    const client = new Channel<{ v: 1; type: 'ask'; rid?: number }, { v: 1; type: 'ask' }>(port1);
    const server = new Channel<{ v: 1; type: 'ask'; rid?: number }, { v: 1; type: 'ask' }>(port2);
    server.handle('ask', () =>
      Object.defineProperty({}, 'then', {
        value(onFulfilled: (v: number) => void) {
          queueMicrotask(() => onFulfilled(42));
        },
      }),
    );
    await expect(client.request<number>({ v: 1, type: 'ask' })).resolves.toBe(42);
    client.close();
    server.close();
    port1.close();
    port2.close();

    // 2. Channel.#onMessage stops invoking subsequent listeners if an earlier listener calls close().
    const listeners: Array<(ev: MessageEvent) => void> = [];
    const fakePort: PortLike = {
      postMessage() {},
      addEventListener(_t: 'message', fn: (ev: MessageEvent) => void) {
        listeners.push(fn);
      },
      removeEventListener() {},
    };
    const ch = new Channel<{ v: 1; type: 'ping' }, { v: 1; type: 'ping' }>(fakePort);
    const calls: string[] = [];
    ch.on('ping', () => {
      calls.push('first');
      ch.close();
    });
    ch.on('ping', () => {
      calls.push('second');
    });
    for (const fn of listeners) fn({ data: { v: 1, type: 'ping' } } as MessageEvent);
    expect(calls).toEqual(['first']);

    // 3. JobPool ignores late sticky-port messages after close() without corrupting stats.inFlight.
    const stickyPoolListeners: Array<(ev: MessageEvent) => void> = [];
    const stickyPoolPort: PortLike = {
      postMessage() {},
      addEventListener(_t: 'message', fn: (ev: MessageEvent) => void) {
        stickyPoolListeners.push(fn);
      },
      removeEventListener() {},
    };
    const pool = new JobPool<{ id: number }, number>([stickyPoolPort], { maxInFlightPerWorker: 1 });
    const submitted = pool.submit({ id: 1 }, 0);
    pool.close();
    await expect(submitted.result).rejects.toThrow();
    for (const fn of stickyPoolListeners) {
      fn({ data: { v: 1, type: 'jobDone', job: submitted.id, result: 99 } } as MessageEvent);
    }
    expect(pool.stats().inFlight).toBe(0);

    // 4. serveJobs drops non-safe-integer job IDs (NaN/Infinity) and ignores sticky-port messages after stop().
    const stickyWorkerListeners: Array<(ev: MessageEvent) => void> = [];
    const sentBack: unknown[] = [];
    const stickyWorkerPort: PortLike = {
      postMessage(m: unknown) {
        sentBack.push(m);
      },
      addEventListener(_t: 'message', fn: (ev: MessageEvent) => void) {
        stickyWorkerListeners.push(fn);
      },
      removeEventListener() {},
    };
    const ran: unknown[] = [];
    const otherMsgs: unknown[] = [];
    const stop = serveJobs<string, string>(
      stickyWorkerPort,
      (payload) => {
        ran.push(payload);
        return { result: payload, transfer: [] };
      },
      { onMessage: (m) => otherMsgs.push(m) },
    );
    for (const fn of stickyWorkerListeners) {
      fn({ data: { v: 1, type: 'job', job: Number.NaN, payload: 'bad-nan' } } as MessageEvent);
      fn({
        data: { v: 1, type: 'job', job: Number.POSITIVE_INFINITY, payload: 'bad-inf' },
      } as MessageEvent);
    }
    await new Promise((r) => setTimeout(r, 15));
    expect(ran).toEqual([]);
    expect(otherMsgs).toEqual([]);
    expect(sentBack).toEqual([]);

    stop();
    for (const fn of stickyWorkerListeners) {
      fn({ data: { v: 1, type: 'job', job: 1, payload: 'after-stop' } } as MessageEvent);
    }
    await new Promise((r) => setTimeout(r, 15));
    expect(ran).toEqual([]);
  });

  it('isolates throwing unlisten/onError in Channel, rejects array/inherited messages, and sanitizes non-string RemoteError', async () => {
    const listeners: Array<(ev: MessageEvent) => void> = [];
    const sent: unknown[] = [];
    const hostilePort: PortLike = {
      postMessage(m: unknown) {
        sent.push(m);
      },
      addEventListener(_t: 'message', fn: (ev: MessageEvent) => void) {
        listeners.push(fn);
      },
      removeEventListener() {
        throw new Error('removeEventListener boom');
      },
    };

    const ch = new Channel<{ v: 1; type: 'ping' }, { v: 1; type: 'ping' }>(hostilePort, {
      onError() {
        throw new Error('onError boom');
      },
    });
    const received: unknown[] = [];
    ch.on('ping', (m) => received.push(m));

    // Array and prototype-inherited messages are ignored without throwing even if onError throws.
    for (const fn of listeners) {
      expect(() => fn({ data: [] } as MessageEvent)).not.toThrow();
      const inherited = Object.create({ v: 1, type: 'ping' });
      expect(() => fn({ data: inherited } as MessageEvent)).not.toThrow();
    }
    expect(received).toEqual([]);

    // Non-string reply error falls back cleanly to 'remote error'.
    const req1 = ch.request({ v: 1, type: 'ping' }, undefined, null as never);
    const req1Id = (sent[0] as { rid: number }).rid;
    for (const fn of listeners) {
      fn({ data: { v: 1, type: '$reply', re: req1Id, ok: false, error: 12345 } } as MessageEvent);
    }
    await expect(req1).rejects.toThrow('remote error');

    // Throwing removeEventListener during close() still rejects pending requests cleanly.
    const req2 = ch.request({ v: 1, type: 'ping' });
    expect(() => ch.close()).not.toThrow();
    await expect(req2).rejects.toThrow('channel closed');
    expect(ch.pending).toBe(0);
  });
});
