import type { ObsContext, ObsRecord } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import { parseBatch } from './batch.ts';
import { gpuErrorScope, watchDevice } from './gpu.ts';
import { NETWORK_BACKOFF_MS, NETWORK_BUFFER_MAX, networkSink } from './sinks/network.ts';

const ctxA: ObsContext = {
  build: 'b',
  gen: '1-dev',
  address: 'seed:a',
  quality: 'low',
  gpu: 'g',
  session: 's',
};
const ctxB: ObsContext = { ...ctxA, address: 'seed:b' };
const ev = (n: string): ObsRecord => ({ k: 'event', n, th: 'main', t: 1 });

describe('network sink', () => {
  it('posts with keepalive on flush, one batch per context, and beacons on final flush', async () => {
    const posts: Array<{ url: string; init: RequestInit }> = [];
    const beacons: string[] = [];
    const sink = networkSink({
      endpoint: '/_/obs',
      fetch: async (url, init) => {
        posts.push({ url: String(url), init: init ?? {} });
        return new Response(null, { status: 204 });
      },
      beacon: (_url, body) => {
        beacons.push(body);
        return true;
      },
    });
    sink.write([ev('a1'), ev('a2')], ctxA);
    sink.write([ev('b1')], ctxB);
    sink.flush?.(false);
    await sink.idle();
    expect(posts).toHaveLength(2);
    expect(posts[0]?.init.keepalive).toBe(true);
    expect(posts[0]?.url).toBe('/_/obs');
    expect(parseBatch(String(posts[0]?.init.body)).ctx.address).toBe('seed:a');
    expect(parseBatch(String(posts[1]?.init.body)).records).toEqual([ev('b1')]);
    sink.write([ev('c')], ctxA);
    sink.flush?.(true);
    expect(beacons).toHaveLength(1);
    expect(sink.stats.sent).toBe(3);
  });

  it('stops sending after a 429 and keeps the rest queued until the back-off ends (#145)', async () => {
    let t = 0;
    const statuses: number[] = [];
    let answer = 429;
    const sink = networkSink({
      endpoint: '/_/obs',
      now: () => t,
      fetch: async () => {
        statuses.push(answer);
        return new Response(null, {
          status: answer,
          headers: answer === 429 ? { 'retry-after': '20' } : {},
        });
      },
    });
    // Three contexts would be three requests; the first is refused.
    sink.write([ev('a')], ctxA);
    sink.write([ev('b')], ctxB);
    sink.write([ev('c')], ctxA);
    sink.flush?.(false);
    await sink.idle();
    expect(statuses).toEqual([429]);
    // Still inside Retry-After: a flush sends nothing.
    t = 19_000;
    sink.flush?.(false);
    await sink.idle();
    expect(statuses).toEqual([429]);
    // After it, the queued records go.
    t = 20_001;
    answer = 204;
    sink.flush?.(false);
    await sink.idle();
    expect(statuses).toEqual([429, 204, 204]);
    expect(sink.stats).toMatchObject({ sent: 2, failed: 1 });
  });

  it('sends one request at a time, because keepalive shares one 64 KB quota', async () => {
    let inFlight = 0;
    let most = 0;
    const sink = networkSink({
      endpoint: '/_/obs',
      maxBytes: 2000,
      fetch: async () => {
        most = Math.max(most, ++inFlight);
        await new Promise((r) => setTimeout(r, 5));
        inFlight--;
        return new Response(null, { status: 204 });
      },
    });
    sink.write(
      Array.from({ length: 100 }, (_, i) => ev(`e${i}`)),
      ctxA,
    );
    sink.flush?.(false);
    await sink.idle();
    expect(sink.stats.sent).toBeGreaterThan(1);
    expect(most).toBe(1);
  });

  it('on page hide, beacons errors first and stays within one quota', () => {
    const beacons: string[] = [];
    const sink = networkSink({
      endpoint: '/_/obs',
      maxBytes: 4000,
      beacon: (_u, body) => {
        beacons.push(body);
        return true;
      },
    });
    const big = (n: string): ObsRecord => ({
      k: 'event',
      n,
      th: 'main',
      t: 1,
      d: { pad: 'x'.repeat(1500) },
    });
    sink.write([big('a'), big('b'), big('c'), big('d')], ctxA);
    sink.write([{ k: 'error', th: 'sim', t: 2, msg: 'late error' }], ctxA);
    sink.flush?.(true);
    const total = beacons.reduce((n, b) => n + b.length, 0);
    expect(total).toBeLessThanOrEqual(4000);
    expect(parseBatch(beacons[0] ?? '').records[0]).toMatchObject({
      k: 'error',
      msg: 'late error',
    });
    expect(sink.stats.failed).toBeGreaterThan(0);
  });

  it('a record that cannot be serialised loses its data, not the flush', async () => {
    const posts: string[] = [];
    const sink = networkSink({
      endpoint: '/_/obs',
      fetch: async (_u, init) => {
        posts.push(String(init?.body));
        return new Response(null, { status: 204 });
      },
    });
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    sink.write(
      [
        ev('ok'),
        { k: 'event', n: 'seed', th: 'main', t: 1, d: { seed: 2n ** 63n } },
        { k: 'event', n: 'cyc', th: 'main', t: 1, d: cyclic },
      ],
      ctxA,
    );
    sink.flush?.(false);
    await sink.idle();
    const recs = parseBatch(posts[0] ?? '').records;
    expect(recs.map((r) => (r.k === 'event' ? r.n : ''))).toEqual(['ok', 'seed', 'cyc']);
    expect(recs[1]).toMatchObject({ d: { seed: '9223372036854775808' } });
    expect(recs[2]).toMatchObject({ d: { truncated: true } });
  });

  it('page hide beacons what is still queued behind a request in flight, once', async () => {
    const posted: string[] = [];
    const beacons: string[] = [];
    let release: () => void = () => {};
    const sink = networkSink({
      endpoint: '/_/obs',
      maxBytes: 1000,
      fetch: (_u, init) => {
        posted.push(String(init?.body));
        return new Promise((ok) => {
          release = () => ok(new Response(null, { status: 204 }));
        });
      },
      beacon: (_u, body) => {
        beacons.push(body);
        return true;
      },
    });
    const pad = (n: string): ObsRecord => ({
      k: 'event',
      n,
      th: 'main',
      t: 1,
      d: { pad: 'x'.repeat(300) },
    });
    sink.write([pad('a'), pad('b'), pad('c')], ctxA);
    sink.write([{ k: 'error', th: 'sim', t: 2, msg: 'queued error' }], ctxA);
    sink.flush?.(false);
    expect(posted).toHaveLength(1);
    sink.flush?.(true);
    expect(parseBatch(beacons[0] ?? '').records[0]).toMatchObject({ msg: 'queued error' });
    release();
    await sink.idle();
    // Nothing that went by beacon is posted again.
    expect(posted).toHaveLength(1);
  });

  it('keeps the unsent backlog bounded while a request stalls', async () => {
    const sink = networkSink({ endpoint: '/_/obs', fetch: () => new Promise(() => {}) });
    for (let i = 0; i < 30; i++) {
      sink.write(
        Array.from({ length: 1000 }, (_, j) => ev(`e${i}.${j}`)),
        ctxA,
      );
      sink.flush?.(false);
    }
    expect(sink.stats.dropped).toBeGreaterThan(0);
  });

  it('counts dropped records when a batch still emits valid bodies (#505)', async () => {
    const posts: string[] = [];
    const sink = networkSink({
      endpoint: '/_/obs',
      maxBytes: 240,
      fetch: async (_u, init) => {
        posts.push(String(init?.body));
        return new Response(null, { status: 204 });
      },
    });
    const oversizedSpan: ObsRecord = {
      k: 'span',
      n: `huge.${'x'.repeat(300)}`,
      th: 'render',
      t0: 0,
      d: 1,
    };
    sink.write([oversizedSpan, ev('ok1'), oversizedSpan, ev('ok2')], ctxA);
    sink.write([oversizedSpan], ctxB);
    sink.write([ev('ok3')], ctxA);
    sink.flush?.(false);
    await sink.idle();
    expect(sink.stats.dropped).toBe(3);
    expect(sink.stats.sent).toBe(posts.length);
    const received = posts.flatMap((b) => parseBatch(b).records);
    expect(received).toEqual([ev('ok1'), ev('ok2'), ev('ok3')]);
  });

  it('drains multi-batch queues in O(N) serialisations rather than O(N^2) (#505)', async () => {
    const posts: string[] = [];
    const sink = networkSink({
      endpoint: '/_/obs',
      maxBytes: 400,
      fetch: async (_u, init) => {
        posts.push(String(init?.body));
        return new Response(null, { status: 204 });
      },
    });
    // Track how many times each record's payload is JSON-serialised across all batches.
    let serialisations = 0;
    const count = 60;
    const records: ObsRecord[] = Array.from({ length: count }, (_, i) => ({
      k: 'event',
      n: `e${i}`,
      th: 'main',
      t: i,
      d: {
        toJSON() {
          serialisations++;
          return { i, pad: 'x'.repeat(40) };
        },
      },
    }));
    sink.write(records, ctxA);
    sink.flush?.(false);
    await sink.idle();
    expect(posts.length).toBeGreaterThan(10);
    expect(sink.stats.sent).toBe(posts.length);
    expect(sink.stats.dropped).toBe(0);
    // O(N): each record is serialised once, plus at most once more when it triggers a batch cut.
    expect(serialisations).toBeLessThanOrEqual(count + posts.length);
  });

  it('bounds error-only storms to NETWORK_BUFFER_MAX while keeping the newest errors (#851)', async () => {
    const posts: string[] = [];
    const sink = networkSink({
      endpoint: '/_/obs',
      maxBytes: 64 * 1024,
      fetch: async (_u, init) => {
        posts.push(String(init?.body));
        return new Response(null, { status: 204 });
      },
    });
    const total = NETWORK_BUFFER_MAX + 250;
    const batch = Array.from(
      { length: total },
      (_, i): ObsRecord => ({
        k: 'error',
        th: 'render',
        t: i,
        msg: `err-${i}`,
      }),
    );
    // Write without flushing so the backlog fills past NETWORK_BUFFER_MAX.
    sink.write(batch, ctxA);
    expect(sink.stats.dropped).toBe(250);

    // Flushing should deliver only the newest NETWORK_BUFFER_MAX errors.
    sink.flush?.(false);
    await sink.idle();
    const received = posts.flatMap((b) => parseBatch(b).records);
    expect(received).toHaveLength(NETWORK_BUFFER_MAX);
    expect(received[0]).toMatchObject({ msg: 'err-250' });
    expect(received[received.length - 1]).toMatchObject({ msg: `err-${total - 1}` });
  });

  it('recovers from synchronous fetch and beacon throws without aborting later batches (#851)', async () => {
    let failSync = true;
    const posts: string[] = [];
    const sink = networkSink({
      endpoint: '/_/obs',
      maxBytes: 260,
      fetch: (_u, init) => {
        if (failSync) {
          failSync = false;
          throw new TypeError('sync fetch boom');
        }
        posts.push(String(init?.body));
        return Promise.resolve(new Response(null, { status: 204 }));
      },
    });
    sink.write([ev('first')], ctxA);
    expect(() => sink.flush?.(false)).not.toThrow();
    await sink.idle();
    expect(sink.stats.failed).toBe(1);

    // Subsequent flushes still drain cleanly.
    sink.write([ev('second')], ctxA);
    sink.flush?.(false);
    await sink.idle();
    expect(sink.stats.sent).toBe(1);
    expect(posts).toHaveLength(1);

    // Synchronous beacon throw during pagehide counts failed and still attempts later batches.
    let beaconCalls = 0;
    const beaconSent: string[] = [];
    const beaconSink = networkSink({
      endpoint: '/_/obs',
      maxBytes: 240,
      beacon: (_u, body) => {
        beaconCalls++;
        if (beaconCalls === 1) throw new TypeError('sync beacon boom');
        beaconSent.push(body);
        return true;
      },
    });
    beaconSink.write([{ k: 'error', th: 'sim', t: 1, msg: 'e1' }], ctxA);
    beaconSink.write([ev('ev1')], ctxA);
    expect(() => beaconSink.flush?.(true)).not.toThrow();
    expect(beaconCalls).toBe(2);
    expect(beaconSink.stats.failed).toBe(1);
    expect(beaconSink.stats.sent).toBe(1);
    expect(beaconSent).toHaveLength(1);
  });

  it('ignores writes and flushes after close() without re-arming errorTimer (#916)', async () => {
    vi.useFakeTimers();
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');
    let fetchCalls = 0;
    try {
      const sink = networkSink({
        endpoint: '/_/obs',
        fetch: async () => {
          fetchCalls++;
          return new Response(null, { status: 204 });
        },
        beacon: () => true,
      });
      sink.close?.();
      setTimeoutSpy.mockClear();

      sink.write([{ k: 'error', th: 'sim', t: 1, msg: 'late-err' }], ctxA);
      sink.flush?.(false);
      await vi.advanceTimersByTimeAsync(2000);

      expect(setTimeoutSpy).not.toHaveBeenCalled();
      expect(fetchCalls).toBe(0);
    } finally {
      setTimeoutSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it('sanitizes non-finite or non-positive maxBytes back to default collector limit (#1003)', async () => {
    const sent: string[] = [];
    const sink = networkSink({
      endpoint: '/_/obs',
      maxBytes: Number.NaN,
      fetch: async (_u, init) => {
        sent.push(String(init?.body));
        return new Response(null, { status: 204 });
      },
      beacon: (_u, body) => {
        sent.push(body);
        return true;
      },
    });
    sink.write([ev('after-nan')], ctxA);
    sink.flush?.(false);
    await sink.idle();
    expect(sink.stats.sent).toBe(1);
    expect(sink.stats.dropped).toBe(0);

    sink.write([ev('beacon-ok')], ctxA);
    sink.flush?.(true);
    expect(sink.stats.sent).toBe(2);
  });

  it('guards headerless 429 mocks with the default backoff, and empty/malformed writes', async () => {
    let t = 1_000_000;
    let status = 429;
    const sink = networkSink({
      endpoint: '/_/obs',
      now: () => t,
      fetch: async () =>
        ({
          ok: status >= 200 && status < 300,
          status,
        }) as unknown as Response,
    });
    sink.write([], ctxA);
    sink.write([null as never, undefined as never], ctxA);
    expect(sink.stats.dropped).toBe(0);

    sink.write([ev('one')], ctxA);
    sink.flush?.(false);
    await sink.idle();
    expect(sink.stats.failed).toBe(1);

    // A 429 with no headers object falls back to NETWORK_BACKOFF_MS instead of wedging.
    t = 1_000_000 + NETWORK_BACKOFF_MS - 1;
    status = 204;
    sink.write([ev('two')], ctxA);
    sink.flush?.(false);
    await sink.idle();
    expect(sink.stats.sent).toBe(0);

    t = 1_000_000 + NETWORK_BACKOFF_MS + 1;
    sink.flush?.(false);
    await sink.idle();
    expect(sink.stats.sent).toBe(1);
  });

  it('recovers from malformed fetch responses, throwing clocks, backward clock backoff jumps, empty writes, and partial GPUDevice mocks (#1988)', async () => {
    // 1. Malformed responses (null, missing headers on 429, non-thenable fetch) and throwing now() must never deadlock inFlight.
    let step = 0;
    const sent: string[] = [];
    const sink = networkSink({
      endpoint: '/_/obs',
      now: () => {
        if (step === 2) throw new Error('clock boom');
        return 1000;
      },
      fetch: ((_u: unknown, init?: RequestInit) => {
        step++;
        if (step === 1) return undefined as unknown as Promise<Response>;
        if (step === 2) return Promise.resolve({ ok: false, status: 429 } as unknown as Response);
        if (step === 3) return Promise.resolve(null as unknown as Response);
        sent.push(String(init?.body));
        return Promise.resolve(new Response(null, { status: 204 }));
      }) as typeof fetch,
    });
    sink.write([], ctxA);
    sink.write([ev('m1')], ctxA);
    sink.flush?.(false);
    await sink.idle();
    sink.write([ev('m2')], ctxA);
    sink.flush?.(false);
    await sink.idle();
    sink.write([ev('m3')], ctxA);
    sink.flush?.(false);
    await sink.idle();
    sink.write([ev('m4')], ctxA);
    sink.flush?.(false);
    await sink.idle();
    expect(sink.stats.failed).toBe(3);
    expect(sink.stats.sent).toBe(1);
    expect(sent).toHaveLength(1);

    // 2. Backward clock jump clears stale 429 backoff instead of stalling past MAX_BACKOFF_MS.
    let clockMs = 100_000;
    let status = 429;
    const statuses: number[] = [];
    const sinkClock = networkSink({
      endpoint: '/_/obs',
      now: () => clockMs,
      fetch: async () => {
        statuses.push(status);
        return new Response(null, {
          status,
          headers: status === 429 ? { 'retry-after': '20' } : {},
        });
      },
    });
    sinkClock.write([ev('b1')], ctxA);
    sinkClock.write([ev('b2')], ctxB);
    sinkClock.flush?.(false);
    await sinkClock.idle();
    expect(statuses).toEqual([429]);
    // Backward clock reset to 0 must clear stale backoff so next flush succeeds immediately.
    clockMs = 0;
    status = 204;
    sinkClock.flush?.(false);
    await sinkClock.idle();
    expect(statuses).toEqual([429, 204]);

    // 3. watchDevice & gpuErrorScope handle partial/nullish GPUDevice fields without throwing.
    const partialDevice = {
      pushErrorScope() {},
      popErrorScope() {
        return undefined as unknown as Promise<GPUError | null>;
      },
      lost: Promise.resolve(undefined as unknown as GPUDeviceLostInfo),
    } as unknown as GPUDevice;
    expect(() => watchDevice(partialDevice)).not.toThrow();
    expect(gpuErrorScope(partialDevice, 'test', () => 42)).toBe(42);
    await Promise.resolve();
  });

  it('constructs and degrades cleanly when globalThis.fetch is unavailable', async () => {
    const g = globalThis as { fetch?: typeof fetch };
    const savedFetch = g.fetch;
    const beacons: string[] = [];
    g.fetch = undefined;
    try {
      const sink = networkSink({
        endpoint: '/_/obs',
        beacon: (_url, body) => {
          beacons.push(body);
          return true;
        },
      });
      sink.write([ev('no-fetch')], ctxA);
      sink.flush?.(false);
      await sink.idle();
      expect(sink.stats.failed).toBe(1);
      expect(sink.stats.sent).toBe(0);

      sink.write([ev('beacon-still-works')], ctxA);
      sink.flush?.(true);
      expect(beacons).toHaveLength(1);
      expect(sink.stats.sent).toBe(1);
    } finally {
      g.fetch = savedFetch;
    }
  });
});
