import type { ObsBatch, ObsContext, ObsPortMessage, ObsRecord } from '@arcward/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type Hub, startHub } from './hub.ts';
import { initObs, obs, stopObs } from './recorder.ts';

const ctx: ObsContext = {
  build: 'test',
  gen: '1-dev',
  address: '/r/amber-hollow/kalo/1,2',
  quality: 'low',
  gpu: 'test',
  session: 'lazy-s1',
};

let hub: Hub | undefined;
afterEach(() => {
  hub?.stop();
  hub = undefined;
  stopObs();
  vi.unstubAllGlobals();
});

describe('hub tick-0 lazy hydration (#6406)', () => {
  it('buffers tick-0 events into BreadcrumbRing and tick-0 batches into networkSink upon hydration', async () => {
    initObs({ thread: 'main', dev: false });
    const posted: ObsBatch[] = [];
    const ch = new MessageChannel();
    const seen: ObsRecord[] = [];
    hub = startHub({
      endpoint: '/_/obs',
      ctx,
      ports: [ch.port1],
      flushMs: 60_000,
      telemetry: true,
      allowCrashReplayUpload: false,
      observePage: false,
      network: {
        fetch: async (_url, init) => {
          posted.push(JSON.parse(String(init?.body)) as ObsBatch);
          return new Response(null, { status: 204 });
        },
        beacon: () => true,
      },
    });
    hub.addSink({ name: 'cap', write: (rs) => seen.push(...rs) });

    // Synchronously on tick 0 before lazy module resolves: emit event + flush to buffer.
    obs.event('boot.step1', { stage: 'early' });
    hub.flush();

    // Post worker error across MessagePort: drained after hub-lazy attaches BreadcrumbRing.
    ch.port2.postMessage({
      v: 1,
      type: 'obs',
      records: [{ k: 'error', th: 'sim', t: Date.now(), msg: 'after-tick0' }],
    } satisfies ObsPortMessage);

    await vi.waitFor(() => {
      expect(seen.some((r) => r.k === 'error')).toBe(true);
    });
    hub.flush();
    await vi.waitFor(() => {
      expect(posted.some((b) => b.records.some((r) => r.k === 'error'))).toBe(true);
    });

    const errRec = seen.find((r): r is Extract<ObsRecord, { k: 'error' }> => r.k === 'error');
    const crumbs = (errRec?.d?.breadcrumbs ?? []) as Array<{ n: string }>;
    expect(crumbs.map((c) => c.n)).toContain('boot.step1');
    expect(posted.some((b) => b.records.some((r) => r.k === 'event' && r.n === 'boot.step1'))).toBe(
      true,
    );
    ch.port2.close();
  });

  it('beacons tick-0 telemetry batches if final flush happens before lazy hydration completes', () => {
    initObs({ thread: 'main', dev: false });
    const beacons: ObsBatch[] = [];
    hub = startHub({
      endpoint: '/_/obs',
      ctx,
      ports: [],
      flushMs: 60_000,
      telemetry: true,
      observePage: false,
      network: {
        fetch: async () => new Response(null, { status: 204 }),
        beacon: (_url, body) => {
          beacons.push(JSON.parse(body) as ObsBatch);
          return true;
        },
      },
    });
    obs.event('boot.abort');
    hub.flush(true);
    expect(
      beacons.some((b) => b.records.some((r) => r.k === 'event' && r.n === 'boot.abort')),
    ).toBe(true);
  });

  it('captures tick-0 page error events synchronously and replays them cleanly once observePageErrors hydrates', async () => {
    initObs({ thread: 'main', dev: false });
    const listeners = new Map<string, Array<{ fn: EventListener; cap: boolean }>>();
    vi.stubGlobal('addEventListener', (type: string, fn: EventListener, cap = false) => {
      const list = listeners.get(type) ?? [];
      list.push({ fn, cap: Boolean(cap) });
      listeners.set(type, list);
    });
    vi.stubGlobal('removeEventListener', (type: string, fn: EventListener, cap = false) => {
      const list = listeners.get(type);
      if (!list) return;
      listeners.set(
        type,
        list.filter((entry) => entry.fn !== fn || entry.cap !== Boolean(cap)),
      );
    });

    const seen: ObsRecord[] = [];
    hub = startHub({
      endpoint: '/_/obs',
      ctx,
      ports: [],
      flushMs: 60_000,
      telemetry: false,
      observePage: true,
    });
    hub.addSink({ name: 'cap', write: (rs) => seen.push(...rs) });

    // Dispatch synchronous error event before hub-lazy loads observePageErrors.
    const errList = (listeners.get('error') ?? []).filter((e) => !e.cap);
    expect(errList.length).toBeGreaterThan(0);
    for (const entry of errList) {
      entry.fn({
        error: new Error('tick0-page-boom'),
        filename: 'https://arcward.app/a.js?x=1',
      } as unknown as Event);
    }

    await vi.waitFor(() => {
      expect(seen.some((r) => r.k === 'error' && r.msg.includes('tick0-page-boom'))).toBe(true);
    });
    const rec = seen.find(
      (r): r is Extract<ObsRecord, { k: 'error' }> =>
        r.k === 'error' && r.msg.includes('tick0-page-boom'),
    );
    expect(rec?.src).toBe('/a.js');
  });

  it('cancels pending lazy hydration cleanly when stop() runs synchronously on tick 0', async () => {
    initObs({ thread: 'main', dev: false });
    let fetchCalled = false;
    hub = startHub({
      endpoint: '/_/obs',
      ctx,
      ports: [],
      flushMs: 10,
      telemetry: true,
      observePage: false,
      network: {
        fetch: async () => {
          fetchCalled = true;
          return new Response(null, { status: 204 });
        },
        beacon: () => true,
      },
    });
    obs.event('boot.cancelled');
    hub.stop();
    await new Promise((r) => setTimeout(r, 25));
    expect(fetchCalled).toBe(false);
  });
});
