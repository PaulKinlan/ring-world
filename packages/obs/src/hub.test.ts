import type { ObsContext, ObsPortMessage } from '@arcward/core';
import { afterEach, describe, expect, it } from 'vitest';
import { type Hub, startHub } from './hub.ts';
import { initObs, nowEpoch, stopObs } from './recorder.ts';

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
    await new Promise((r) => setTimeout(r, 5));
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
    await new Promise((r) => setTimeout(r, 20));
    expect(seen).toEqual([
      ['made-under-a', 'seed:a'],
      ['made-under-b', 'seed:b'],
    ]);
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
});
