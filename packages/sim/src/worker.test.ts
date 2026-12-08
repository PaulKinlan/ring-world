import {
  classifyMetric,
  INPUT_SNAPSHOT_BYTES,
  type ObsPortMessage,
  type ObsRecord,
  tickMetric,
  VIEW_SNAPSHOT_BYTES,
  type WorkerScope,
} from '@arcward/core';
import { flushAll, stopObs } from '@arcward/obs';
import { afterEach, describe, expect, it } from 'vitest';
import { type SimWorkerHandle, startSimWorker } from './worker.ts';

function fakeScope() {
  const listeners = new Set<(ev: MessageEvent) => void>();
  const posted: unknown[] = [];
  const scope = {
    crossOriginIsolated: true,
    postMessage(data: unknown) {
      posted.push(data);
    },
    addEventListener(type: string, fn: (ev: MessageEvent) => void) {
      if (type === 'message') listeners.add(fn);
    },
    removeEventListener(type: string, fn: (ev: MessageEvent) => void) {
      if (type === 'message') listeners.delete(fn);
    },
  } as unknown as WorkerScope;
  return {
    scope,
    posted,
    deliver(data: unknown) {
      for (const fn of listeners) fn({ data } as MessageEvent);
    },
  };
}

describe('sim worker telemetry metrics', () => {
  let handle: SimWorkerHandle | null = null;
  let ports: MessagePort[] = [];

  afterEach(() => {
    handle?.stop();
    handle = null;
    stopObs();
    for (const p of ports) p.close();
    ports = [];
  });

  it('records tick duration under core tickMetric("sim") so the HUD classifies it', async () => {
    const { scope, deliver } = fakeScope();
    const obsCh = new MessageChannel();
    const snapCh = new MessageChannel();
    ports.push(obsCh.port1, obsCh.port2, snapCh.port1, snapCh.port2);

    const records: ObsRecord[] = [];
    obsCh.port1.onmessage = (ev: MessageEvent<ObsPortMessage>) => {
      if (ev.data?.type === 'obs') records.push(...ev.data.records);
    };
    obsCh.port1.start();

    handle = startSimWorker(scope);
    deliver({
      v: 1,
      type: 'init',
      flags: ['fly'],
      snapshots: {
        input: new SharedArrayBuffer(INPUT_SNAPSHOT_BYTES),
        view: new SharedArrayBuffer(VIEW_SNAPSHOT_BYTES),
      },
      snapshotPort: snapCh.port2,
      obs: obsCh.port2,
    });

    // Wait for a few 60 Hz ticks to run, then flush obs histograms.
    await new Promise((r) => setTimeout(r, 60));
    flushAll();
    await new Promise((r) => setTimeout(r, 20));

    const hists = records.filter((r) => r.k === 'hist');
    const simTickHist = hists.find((r) => r.n === tickMetric('sim'));
    expect(simTickHist).toBeDefined();
    expect(simTickHist?.th).toBe('sim');
    expect(simTickHist?.count).toBeGreaterThan(0);
    expect(classifyMetric('hist', tickMetric('sim'), 'sim')).toEqual({
      group: 'thread',
      budget: 'sim',
    });
    expect(hists.find((r) => r.n === 'sim.tickMs')).toBeUndefined();
  });
});
