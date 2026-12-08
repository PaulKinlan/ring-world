import type { ObsBatch, ObsContext, ObsRecord } from '@arcward/core';
import { afterEach, describe, expect, it } from 'vitest';
import { type Hub, initObs, type Sink, startHub, stopObs } from './index.ts';

const ctx: ObsContext = {
  build: 'test',
  gen: '1-dev',
  address: 'seed:00000000000000ff',
  quality: 'high',
  gpu: 'test',
  session: 's1',
};

function memorySink(): Sink & { records: ObsRecord[]; ctxs: ObsContext[] } {
  const records: ObsRecord[] = [];
  const ctxs: ObsContext[] = [];
  return {
    name: 'memory',
    records,
    ctxs,
    write(rs, c) {
      records.push(...rs);
      for (const _ of rs) ctxs.push(c);
    },
  };
}

async function until<T>(fn: () => T | undefined, ms = 5000): Promise<T> {
  const end = performance.now() + ms;
  for (;;) {
    const v = fn();
    if (v !== undefined) return v;
    if (performance.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 20));
  }
}

let hub: Hub | undefined;
afterEach(() => {
  hub?.stop();
  hub = undefined;
  stopObs();
});

describe('hub in a real browser', () => {
  it("a worker's errors arrive at the hub with the worker's thread id", async () => {
    initObs({ thread: 'main', dev: false });
    const { port1, port2 } = new MessageChannel();
    hub = startHub({
      endpoint: '/_/obs',
      ctx,
      ports: [port1],
      flushMs: 10000,
      telemetry: false,
      observePage: false,
    });
    const sink = memorySink();
    hub.addSink(sink);
    const worker = new Worker(new URL('./fixtures/error-worker.ts', import.meta.url), {
      type: 'module',
    });
    worker.postMessage({ port: port2 }, [port2]);
    const thrown = await until(() =>
      sink.records.find((r) => r.k === 'error' && r.msg.includes('thrown in worker')),
    );
    const rejected = await until(() =>
      sink.records.find((r) => r.k === 'error' && r.msg.includes('rejected in worker')),
    );
    expect(thrown).toMatchObject({
      th: 'gen3',
      msg: 'RangeError: thrown in worker',
      d: { kind: 'uncaught' },
    });
    expect(rejected).toMatchObject({ th: 'gen3', d: { kind: 'unhandledrejection' } });
    worker.terminate();
  });

  it('ReportingObserver turns a deliberate deprecation into a report event', async () => {
    initObs({ thread: 'main', dev: false });
    hub = startHub({ endpoint: '/_/obs', ctx, ports: [], flushMs: 10000, telemetry: false });
    const sink = memorySink();
    hub.addSink(sink);
    // Synchronous XHR on the main thread is deprecated and produces a deprecation report.
    const xhr = new XMLHttpRequest();
    xhr.open('GET', location.href, false);
    xhr.send();
    const rep = await until(() => {
      hub?.flush();
      return sink.records.find((r) => r.k === 'event' && r.n === 'report.deprecation');
    });
    expect(rep.th).toBe('main');
    expect(rep.k === 'event' && rep.d).toMatchObject({ id: expect.any(String) });
    expect(JSON.stringify(rep)).not.toContain('?');
  });

  it('page errors, context changes and the network batch', async () => {
    initObs({ thread: 'main', dev: false });
    const posts: ObsBatch[] = [];
    const initialLink = '/r/my-ring/tavu-mirel/1.5,-2?t=0.25&look=90,5';
    const updatedLink = '/r/amber-hollow/tavu-mirel/4821.3,-112.8?t=0.6&look=180,-10&flags=hud';
    hub = startHub({
      endpoint: '/_/obs',
      ctx: { ...ctx, address: `${initialLink}&token=secret` },
      ports: [],
      flushMs: 10000,
      telemetry: true,
      network: {
        fetch: async (_u, init) => {
          posts.push(JSON.parse(String(init?.body)));
          return new Response(null, { status: 204 });
        },
      },
    });
    // Exact shareable world links are preserved while unknown query secrets are stripped.
    expect(hub.ctx.address).toBe(initialLink);
    hub.setContext({ address: updatedLink });
    // An uncaught error on the page, without failing the test runner.
    const err = new ErrorEvent('error', { error: new Error('page boom'), message: 'page boom' });
    dispatchEvent(err);
    hub.flush();
    const batch = await until(() =>
      posts.find((b) => b.records.some((r) => r.k === 'error' && r.msg.includes('page boom'))),
    );
    expect(batch.v).toBe(1);
    expect(batch.ctx.address).toBe(updatedLink);
    expect(batch.ctx.session).toBe('s1');
  });

  it('with telemetry off nothing is sent', async () => {
    initObs({ thread: 'main', dev: false });
    let sent = 0;
    hub = startHub({
      endpoint: '/_/obs',
      ctx,
      ports: [],
      flushMs: 10000,
      telemetry: false,
      observePage: false,
      network: {
        fetch: async () => {
          sent++;
          return new Response(null);
        },
        beacon: () => {
          sent++;
          return true;
        },
      },
    });
    expect(hub.telemetry).toBe(false);
    hub.flush();
    hub.flush(true);
    expect(sent).toBe(0);
  });
});
