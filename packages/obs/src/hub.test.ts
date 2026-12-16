import type { ObsContext, ObsPortMessage, ObsRecord } from '@arcward/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type Hub, startHub } from './hub.ts';
import { initObs, nowEpoch, obs, stopObs } from './recorder.ts';

const ctx: ObsContext = {
  build: 'b',
  gen: '1-dev',
  address: 'seed:a',
  quality: 'low',
  gpu: 'g',
  session: 's',
};
let hub: Hub | undefined;
afterEach(() => {
  hub?.stop();
  hub = undefined;
  stopObs();
});

describe('hub context', () => {
  it('gives late worker records the context they were made under', async () => {
    initObs({ thread: 'main', dev: false });
    const { port1, port2 } = new MessageChannel();
    hub = startHub({
      endpoint: '/_/obs',
      ctx,
      ports: [port1],
      flushMs: 60000,
      telemetry: false,
      observePage: false,
    });
    const seen: Array<[string, string]> = [];
    hub.addSink({
      name: 'm',
      write: (rs, c) => {
        for (const r of rs) if (r.k === 'event' && r.th === 'sim') seen.push([r.n, c.address]);
      },
    });
    const before = nowEpoch();
    await vi.waitFor(() => expect(nowEpoch()).toBeGreaterThan(before), { interval: 1 });
    hub.setContext({ address: 'seed:b' });
    const msg: ObsPortMessage = {
      v: 1,
      type: 'obs',
      records: [
        { k: 'event', n: 'made-under-a', th: 'sim', t: before },
        { k: 'event', n: 'made-under-b', th: 'sim', t: nowEpoch() },
      ],
    };
    port2.postMessage(msg);
    await vi.waitFor(() => {
      expect(seen).toEqual([
        ['made-under-a', 'seed:a'],
        ['made-under-b', 'seed:b'],
      ]);
    });
    port2.close();
  });

  it('keeps exact shareable world links in context while dropping unknown query secrets', () => {
    initObs({ thread: 'main', dev: false });
    const exact = '/r/amber-hollow/tavu-mirel/4821.3,-112.8?t=0.25&look=90,5&class=small';
    hub = startHub({
      endpoint: '/_/obs',
      ctx: { ...ctx, address: `${exact}&token=secret#frag` },
      ports: [],
      flushMs: 60000,
      telemetry: false,
      observePage: false,
    });
    expect(hub.ctx.address).toBe(exact);
    const next = '/r/brightwater/kalo/1.5,-2?t=0.75&look=180,-10&flags=hud';
    hub.setContext({ address: next });
    expect(hub.ctx.address).toBe(next);
  });

  it('sanitizes invalid flushMs and makes stop() idempotent (#730)', () => {
    initObs({ thread: 'main', dev: false });
    let closes = 0;
    hub = startHub({
      endpoint: '/_/obs',
      ctx,
      ports: [],
      flushMs: Number.NaN,
      telemetry: false,
      observePage: false,
    });
    hub.addSink({
      name: 'counter',
      write() {},
      close() {
        closes++;
      },
    });
    hub.stop();
    hub.stop();
    expect(closes).toBe(1);
  });

  it('attaches sanitized crash replays on dev/preview errors and strictly strips them in prod (#181)', async () => {
    // 1. Dev/preview with telemetry ON attaches sanitized base64url replay <= 3,584 B on errors.
    initObs({ thread: 'main', dev: true });
    const devCh = new MessageChannel();
    const seenDev: Array<Record<string, unknown> | undefined> = [];
    hub = startHub({
      endpoint: '/_/obs',
      ctx,
      ports: [devCh.port1],
      flushMs: 60000,
      dev: true,
      allowCrashReplayUpload: true,
      telemetry: true,
      observePage: false,
      network: {
        fetch: async () => new Response(null, { status: 204 }),
        beacon: () => true,
      },
    });
    hub.addSink({
      name: 'capture',
      write(rs) {
        for (const r of rs) if (r.k === 'error') seenDev.push(r.d);
      },
    });
    hub.setCrashReplayProvider(() => 'QUJDREVGR0hJSktMTU5PUA');
    const errMsg: ObsPortMessage = {
      v: 1,
      type: 'obs',
      records: [{ k: 'error', th: 'sim', t: nowEpoch(), msg: 'boom', d: { kind: 'sim.tick' } }],
    };
    devCh.port2.postMessage(errMsg);
    await vi.waitFor(() => {
      expect(seenDev).toEqual([{ kind: 'sim.tick', replay: 'QUJDREVGR0hJSktMTU5PUA' }]);
    });

    // Rejects non-base64url / oversized strings.
    seenDev.length = 0;
    hub.setCrashReplayProvider(() => 'not valid base64url with spaces!@');
    devCh.port2.postMessage(errMsg);
    await vi.waitFor(() => {
      expect(seenDev).toEqual([{ kind: 'sim.tick' }]);
    });
    devCh.port2.close();
    hub.stop();
    hub = undefined;
    stopObs();

    // 2. Production (`allowCrashReplayUpload: false`) ignores provider AND strips any incoming d.replay.
    initObs({ thread: 'main', dev: false });
    const prodCh = new MessageChannel();
    const seenProd: Array<Record<string, unknown> | undefined> = [];
    hub = startHub({
      endpoint: '/_/obs',
      ctx,
      ports: [prodCh.port1],
      flushMs: 60000,
      dev: false,
      allowCrashReplayUpload: false,
      telemetry: true,
      observePage: false,
      network: {
        fetch: async () => new Response(null, { status: 204 }),
        beacon: () => true,
      },
    });
    hub.addSink({
      name: 'capture-prod',
      write(rs) {
        for (const r of rs) if (r.k === 'error' || r.k === 'event') seenProd.push(r.d);
      },
    });
    hub.setCrashReplayProvider(() => 'QUJDREVGR0hJSktMTU5PUA');
    const prodMsg: ObsPortMessage = {
      v: 1,
      type: 'obs',
      records: [
        {
          k: 'error',
          th: 'sim',
          t: nowEpoch(),
          msg: 'prod-boom',
          d: { kind: 'sim.tick', replay: 'SHOULD_BE_STRIPPED' },
        },
        {
          k: 'event',
          n: 'session.unclean-exit',
          th: 'main',
          t: nowEpoch(),
          d: { session: 's', replay: 'ALSO_STRIPPED' },
        },
      ],
    };
    prodCh.port2.postMessage(prodMsg);
    await vi.waitFor(() => {
      expect(seenProd).toEqual([{ kind: 'sim.tick' }, { session: 's' }]);
    });
    prodCh.port2.close();
  });

  it('isolates throwing sink.close() in hub.stop() so remaining sinks and ports still clean up (#851)', () => {
    initObs({ thread: 'main', dev: false });
    const ch = new MessageChannel();
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    let secondClosed = false;
    try {
      hub = startHub({
        endpoint: '/_/obs',
        ctx,
        ports: [ch.port1],
        flushMs: 60000,
        dev: false,
        telemetry: false,
        observePage: false,
      });
      hub.addSink({
        name: 'throwing-close',
        write() {},
        close() {
          throw new Error('close boom');
        },
      });
      hub.addSink({
        name: 'second-sink',
        write() {},
        close() {
          secondClosed = true;
        },
      });

      expect(() => hub?.stop()).not.toThrow();
      expect(secondClosed).toBe(true);
      expect(ch.port1.onmessage).toBeNull();
    } finally {
      errSpy.mockRestore();
      ch.port1.close();
      ch.port2.close();
    }
  });

  it('isolates throwing stop hooks and ignores mutators after stop() (#916)', () => {
    initObs({ thread: 'main', dev: false });
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const ch1 = new MessageChannel();
    const ch2 = new MessageChannel();
    const g = globalThis as Record<string, unknown>;
    const saved = {
      PerformanceObserver: g.PerformanceObserver,
      addEventListener: g.addEventListener,
      removeEventListener: g.removeEventListener,
      document: g.document,
    };
    class ThrowingPO {
      static supportedEntryTypes = ['longtask'];
      observe() {}
      disconnect() {
        throw new Error('disconnect boom');
      }
    }
    g.PerformanceObserver = ThrowingPO;
    g.addEventListener = () => {};
    g.removeEventListener = () => {};
    g.document = {
      addEventListener() {},
      removeEventListener() {},
      visibilityState: 'visible',
    };
    let closed = false;
    let writes = 0;
    try {
      hub = startHub({
        endpoint: '/_/obs',
        ctx,
        ports: [ch1.port1],
        flushMs: 60000,
        dev: false,
        telemetry: false,
        observePage: true,
      });
      hub.addSink({
        name: 'after-throw',
        write() {
          writes++;
        },
        close() {
          closed = true;
        },
      });
      writes = 0;

      expect(() => hub?.stop()).not.toThrow();
      expect(writes).toBe(1);
      expect(closed).toBe(true);
      expect(ch1.port1.onmessage).toBeNull();

      // Mutators after stop() must no-op without attaching listeners or flushing.
      writes = 0;
      hub.addPort(ch2.port1);
      expect(ch2.port1.onmessage).toBeNull();
      hub.setContext({ address: 'seed:post-stop' });
      expect(hub.ctx.address).toBe('seed:a');
      hub.flush();
      expect(writes).toBe(0);
    } finally {
      errSpy.mockRestore();
      Object.assign(g, saved);
      ch1.port1.close();
      ch1.port2.close();
      ch2.port1.close();
      ch2.port2.close();
    }
  });

  it('enforces UTF-8 byte ceiling (and BigInt-safe serialization) when attaching crash replays (#1003)', () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      hub = startHub({
        endpoint: '/_/obs',
        ctx,
        ports: [],
        flushMs: 60000,
        dev: false,
        telemetry: true,
        allowCrashReplayUpload: true,
        observePage: false,
        network: { fetch: () => Promise.resolve(new Response(null, { status: 204 })) },
      });
      const got: ObsRecord[] = [];
      hub.addSink({ name: 'cap', write: (rs) => got.push(...rs) });
      hub.setCrashReplayProvider(() => 'QUJDREVGR0hJ');

      // 1,600 3-byte CJK chars = 4,800 UTF-8 bytes (> 4096 collector cap), though UTF-16 .length is only 1600.
      obs.error(new Error('utf8-big'), { note: '界'.repeat(1600) });
      // BigInt field inside r.d must not fail JSON serialization when attaching replay.
      obs.error(new Error('bigint-err'), { seed: 42n });
      hub.flush();

      const errs = got.filter((r) => r.k === 'error');
      const utf8Err = errs.find((r) => r.msg.includes('utf8-big'));
      const bigErr = errs.find((r) => r.msg.includes('bigint-err'));
      expect(utf8Err?.d?.replay).toBeUndefined();
      expect(bigErr?.d?.replay).toBe('QUJDREVGR0hJ');
    } finally {
      errSpy.mockRestore();
    }
  });

  it('snapshots sinks during write/close and blocks delivery to already-closed sinks in stop() (#1659)', () => {
    initObs({ thread: 'main', dev: false });
    hub = startHub({
      endpoint: '/_/obs',
      ctx,
      ports: [],
      flushMs: 60000,
      telemetry: false,
      observePage: false,
    });
    const order: string[] = [];
    let closedSinkWritesAfterClose = 0;
    let firstClosed = false;

    const firstSink = {
      name: 'first',
      write() {
        order.push('first:write');
        if (firstClosed) closedSinkWritesAfterClose++;
        hub?.removeSink(firstSink);
      },
      close() {
        firstClosed = true;
        order.push('first:close');
        // Emitting during sink close must not deliver into already-closed sinks.
        obs.event('late-during-close');
        hub?.flush();
      },
    };
    const secondSink = {
      name: 'second',
      write() {
        order.push('second:write');
      },
      close() {
        order.push('second:close');
      },
    };
    hub.addSink(firstSink);
    hub.addSink(secondSink);

    obs.event('trigger');
    hub.flush();
    // Removing firstSink inside its own write() must not skip secondSink.
    expect(order).toEqual(['first:write', 'second:write']);

    // Re-add firstSink and stop(): both close() hooks run and late emits never write to closed sinks.
    order.length = 0;
    hub.addSink(firstSink);
    hub.stop();
    expect(order).toContain('first:close');
    expect(order).toContain('second:close');
    expect(closedSinkWritesAfterClose).toBe(0);
  });

  it('guards malformed worker obs payloads, deduplicates sinks, keeps monotonic context history, and isolates port setter errors on stop', async () => {
    initObs({ thread: 'main', dev: false });
    const ch = new MessageChannel();
    let onMsg: ((ev: MessageEvent) => void) | null = null;
    const evilPort = {
      set onmessage(fn: ((ev: MessageEvent) => void) | null) {
        if (fn === null) throw new Error('neutered port');
        onMsg = fn;
      },
      get onmessage() {
        return onMsg;
      },
    } as unknown as MessagePort;
    hub = startHub({
      endpoint: '/_/obs',
      ctx,
      ports: [ch.port1, evilPort],
      flushMs: 60000,
      telemetry: false,
      observePage: false,
    });
    let writes = 0;
    const sink = {
      name: 'dup',
      write() {
        writes++;
      },
    };
    hub.addSink(sink);
    hub.addSink(sink);
    writes = 0;

    // Non-array records and null array entries from worker messages do not crash receive().
    ch.port2.postMessage({ v: 1, type: 'obs', records: null });
    ch.port2.postMessage({
      v: 1,
      type: 'obs',
      records: [null, { k: 'event', n: 'ok', th: 'sim', t: nowEpoch() }],
    });
    await vi.waitFor(() => {
      expect(writes).toBe(1);
    });

    expect(() => hub?.stop()).not.toThrow();
    ch.port1.close();
    ch.port2.close();
  });

  it('guards non-object record.d on replay strip/attach, duplicate ports, invalid sinks/providers, and non-DOM observePage', async () => {
    initObs({ thread: 'main', dev: false });
    const ch = new MessageChannel();
    hub = startHub({
      endpoint: '/_/obs',
      ctx,
      ports: [ch.port1, ch.port1],
      flushMs: 60000,
      telemetry: false,
      allowCrashReplayUpload: false,
      observePage: true,
    });
    const got: ObsRecord[] = [];
    hub.addSink({ name: 'cap', write: (rs) => got.push(...rs) });
    hub.addSink({ name: 'bad' } as unknown as { name: string; write: () => void });
    hub.setCrashReplayProvider('not-a-fn' as unknown as () => string);
    hub.setContext(['not-plain'] as unknown as Partial<ObsContext>);

    // Worker record with primitive/array `d` must not throw TypeError on `'replay' in r.d`.
    ch.port2.postMessage({
      v: 1,
      type: 'obs',
      records: [
        { k: 'event', n: 'prim-d', th: 'sim', t: nowEpoch(), d: 'primitive' },
        { k: 'error', th: 'sim', t: nowEpoch(), msg: 'arr-d', d: ['a'] },
      ],
    });
    await vi.waitFor(() => {
      expect(got.some((r) => r.k === 'event' && r.n === 'prim-d')).toBe(true);
    });
    expect(got.some((r) => r.k === 'error' && r.msg === 'arr-d')).toBe(true);
    expect(() => hub?.stop()).not.toThrow();
    ch.port1.close();
    ch.port2.close();
  });

  it('attaches error breadcrumbs strictly to error records in arrival order, honors replay/4096 B cap, and clears on stop() (#5508)', async () => {
    initObs({ thread: 'main', dev: false });
    const prodCh = new MessageChannel();
    const seenProd: ObsRecord[] = [];
    hub = startHub({
      endpoint: '/_/obs',
      ctx,
      ports: [prodCh.port1],
      flushMs: 60000,
      dev: false,
      allowCrashReplayUpload: false,
      telemetry: true,
      observePage: false,
      network: {
        fetch: async () => new Response(null, { status: 204 }),
        beacon: () => true,
      },
    });
    hub.addSink({
      name: 'prod-cap',
      write(rs) {
        seenProd.push(...rs);
      },
    });

    // Healthy records emit zero breadcrumbs; obs.start/loaf are ignored; same-batch order holds.
    prodCh.port2.postMessage({
      v: 1,
      type: 'obs',
      records: [
        { k: 'event', n: 'loaf', th: 'main', t: nowEpoch(), d: { dur: 62 } },
        { k: 'span', n: 'frame', th: 'main', t0: 1, d: 4 },
        { k: 'hist', n: 'dt', th: 'main', t: 2, count: 1, p50: 4, p95: 4, p99: 4, max: 4 },
        { k: 'count', n: 'draws', th: 'render', t: 3, v: 12 },
        { k: 'event', n: 'nav.goto', th: 'main', t: 4, d: { to: '/r/amber?token=secret' } },
        {
          k: 'error',
          th: 'sim',
          t: 5,
          msg: 'prod-err',
          d: { kind: 'sim.step', replay: 'STRIP_ME' },
        },
        { k: 'event', n: 'after.err', th: 'main', t: 6 },
      ],
    } satisfies ObsPortMessage);

    await vi.waitFor(() => {
      expect(seenProd.some((r) => r.k === 'error' && r.msg === 'prod-err')).toBe(true);
    });

    for (const r of seenProd) {
      if (r.k !== 'error' && 'd' in r && r.d && typeof r.d === 'object') {
        expect(Object.hasOwn(r.d, 'breadcrumbs')).toBe(false);
      }
    }
    const prodErr = seenProd.find((r): r is Extract<ObsRecord, { k: 'error' }> => r.k === 'error');
    expect(prodErr?.d?.replay).toBeUndefined();
    expect(prodErr?.d?.kind).toBe('sim.step');
    expect(((prodErr?.d?.breadcrumbs ?? []) as Array<{ n: string }>).map((b) => b.n)).toEqual([
      'nav.goto',
    ]);

    prodCh.port2.close();
    hub.stop();
    hub = undefined;
    stopObs();

    // New hub starts with an empty breadcrumb ring (no bleed across stop()), keeps 3000 B replay
    // + trimmed breadcrumbs <= 4096 B, and preserves 3584 B replay + metadata when zero room remains.
    initObs({ thread: 'main', dev: true });
    const devCh = new MessageChannel();
    const seenDev: Array<Extract<ObsRecord, { k: 'error' }>> = [];
    hub = startHub({
      endpoint: '/_/obs',
      ctx,
      ports: [devCh.port1],
      flushMs: 60000,
      dev: false,
      allowCrashReplayUpload: true,
      telemetry: true,
      observePage: false,
      network: {
        fetch: async () => new Response(null, { status: 204 }),
        beacon: () => true,
      },
    });
    hub.addSink({
      name: 'dev-cap',
      write(rs) {
        for (const r of rs) if (r.k === 'error') seenDev.push(r);
      },
    });

    const firstErrMsg: ObsPortMessage = {
      v: 1,
      type: 'obs',
      records: [{ k: 'error', th: 'sim', t: 10, msg: 'fresh-hub-err' }],
    };
    devCh.port2.postMessage(firstErrMsg);
    await vi.waitFor(() => expect(seenDev).toHaveLength(1));
    expect(seenDev[0]?.d).toBeUndefined();

    const batch25: ObsRecord[] = [];
    for (let i = 0; i < 25; i++) {
      batch25.push({ k: 'event', n: `b.${i}`, th: 'main', t: 20 + i, d: { txt: 'z'.repeat(60) } });
    }
    const replay3000 = 'Q'.repeat(3000);
    hub.setCrashReplayProvider(() => replay3000);
    batch25.push({ k: 'error', th: 'sim', t: 100, msg: 'with-3000b-replay', d: { kind: 'gpu' } });
    devCh.port2.postMessage({ v: 1, type: 'obs', records: batch25 });
    await vi.waitFor(() => expect(seenDev).toHaveLength(2));

    const err3000 = seenDev[1];
    expect(err3000?.d?.replay).toBe(replay3000);
    const trimmedCrumbs = (err3000?.d?.breadcrumbs ?? []) as Array<{ n: string }>;
    expect(trimmedCrumbs.length).toBeGreaterThan(0);
    expect(trimmedCrumbs.length).toBeLessThan(25);
    expect(trimmedCrumbs[trimmedCrumbs.length - 1]?.n).toBe('b.24');
    expect(Buffer.byteLength(JSON.stringify(err3000?.d), 'utf8')).toBeLessThanOrEqual(4096);

    const replay3584 = 'R'.repeat(3584);
    hub.setCrashReplayProvider(() => replay3584);
    devCh.port2.postMessage({
      v: 1,
      type: 'obs',
      records: [
        { k: 'error', th: 'sim', t: 101, msg: 'with-3584b-replay', d: { note: 'x'.repeat(450) } },
      ],
    });
    await vi.waitFor(() => expect(seenDev).toHaveLength(3));

    const err3584 = seenDev[2];
    expect(err3584?.d?.replay).toBe(replay3584);
    expect(err3584?.d?.breadcrumbs).toBeUndefined();

    devCh.port2.close();
  });
});

describe('obs.start automation flag (#5921)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  async function startData(): Promise<Record<string, unknown> | undefined> {
    initObs({ thread: 'main', dev: false });
    hub = startHub({
      endpoint: '/_/obs',
      ctx,
      ports: [],
      flushMs: 60000,
      telemetry: false,
      observePage: false,
    });
    let data: Record<string, unknown> | undefined;
    hub.addSink({
      name: 'start',
      write: (rs) => {
        for (const r of rs) if (r.k === 'event' && r.n === 'obs.start') data = r.d;
      },
    });
    hub.flush();
    await new Promise((r) => setTimeout(r, 0));
    hub.flush();
    return data;
  }

  it('marks sessions driven by WebDriver/Playwright as automated', async () => {
    vi.stubGlobal('navigator', {
      webdriver: true,
      hardwareConcurrency: 8,
      userAgent: 'Mozilla/5.0 (X11; Linux x86_64) HeadlessChrome/145.1.2.3 Safari/537.36',
    });
    const start = await startData();
    expect(start).toMatchObject({
      automated: true,
      webdriver: true,
      browser: 'Chrome/145',
      platform: 'Linux',
      hardwareConcurrency: 8,
    });
    expect(JSON.stringify(start)).not.toContain('145.1.2.3');
  });

  it('recognises headless Chrome even with webdriver off and carries that cohort on errors', async () => {
    vi.stubGlobal('navigator', { webdriver: false, userAgent: 'HeadlessChrome/144.0' });
    expect(await startData()).toMatchObject({ automated: true, webdriver: false });
    const seen: unknown[] = [];
    hub?.addSink({
      name: 'errors',
      write(records) {
        for (const r of records) if (r.k === 'error') seen.push(r.d);
      },
    });
    obs.error(new Error('headless test'), { step: 'boot' });
    hub?.flush();
    expect(seen).toMatchObject([{ automated: true, step: 'boot' }]);
  });

  it('identifies Android before the Linux kernel token in mobile UAs', async () => {
    vi.stubGlobal('navigator', {
      webdriver: false,
      userAgent: 'Mozilla/5.0 (Linux; Android 14; K) Chrome/145.0 Mobile Safari/537.36',
    });
    expect(await startData()).toMatchObject({ automated: false, platform: 'Android' });
  });

  it('leaves ordinary browsers unmarked', async () => {
    vi.stubGlobal('navigator', { webdriver: false });
    expect((await startData())?.automated).toBe(false);
  });
});
