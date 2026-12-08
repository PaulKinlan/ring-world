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
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { heightAt, ringContext } from '@arcward/worldgen';
import { afterEach, describe, expect, it } from 'vitest';
import { EYE_HEIGHT_M } from './player/capsule.ts';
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

  it('places the player on generated worldgen terrain on setRing and updates across ring switches', () => {
    const { scope, deliver } = fakeScope();
    const obsCh = new MessageChannel();
    const snapCh = new MessageChannel();
    ports.push(obsCh.port1, obsCh.port2, snapCh.port1, snapCh.port2);

    handle = startSimWorker(scope);
    deliver({
      v: 1,
      type: 'init',
      flags: [],
      snapshots: {
        input: new SharedArrayBuffer(INPUT_SNAPSHOT_BYTES),
        view: new SharedArrayBuffer(VIEW_SNAPSHOT_BYTES),
      },
      snapshotPort: snapCh.port2,
      obs: obsCh.port2,
    });

    const ringA = ringSpecFromName('tessaly-dawn', {}).spec;
    const ctxA = ringContext(ringA);
    deliver({
      v: 1,
      type: 'setRing',
      spec: ringA,
      spawn: { ts0: 0, s: 0, u: 0, h: 0 },
      look: [0, 0],
    });
    const posA = handle.world?.view.pos;
    expect(handle.world?.view.mode).toBe('walk');
    expect(posA).toBeDefined();
    if (posA) {
      const groundA = heightAt(ctxA, posA.ts0, posA.s, posA.u);
      // Eye must stand at EYE_HEIGHT_M above dry generated terrain (never underground).
      expect(groundA).toBeGreaterThan(0);
      expect(posA.h).toBeCloseTo(groundA + EYE_HEIGHT_M, 0);
    }

    // Every ring preset lands safely above generated terrain (walk on dry land or clear flight).
    for (const [classId, overrides] of Object.entries(presets)) {
      const spec = ringSpecFromName(`arrive-${classId}`, overrides).spec;
      const ctx = ringContext(spec);
      deliver({
        v: 1,
        type: 'setRing',
        spec,
        spawn: { ts0: 0, s: 0, u: 0, h: 0 },
        look: [0, 0],
      });
      const pos = handle.world?.view.pos;
      expect(pos).toBeDefined();
      if (pos) {
        const g = heightAt(ctx, pos.ts0, pos.s, pos.u);
        expect(pos.h).toBeGreaterThan(g);
      }
    }

    // Switching to another ring with altM clear above terrain enters fly mode at altM.
    const ringB = ringSpecFromName('amber-hollow', presets.great).spec;
    const ctxB = ringContext(ringB);
    const groundB = heightAt(ctxB, 10, 5, 0);
    const highAlt = Math.max(groundB, 0) + 250;
    deliver({
      v: 1,
      type: 'setRing',
      spec: ringB,
      spawn: { ts0: 10, s: 5, u: 0, h: 0 },
      look: [0, 0],
      altM: highAlt,
    });
    expect(handle.world?.view.mode).toBe('fly');
    expect(handle.world?.view.pos.h).toBeCloseTo(highAlt, 6);

    // Setting altM below generated terrain falls back to safe placement above terrain.
    deliver({
      v: 1,
      type: 'setRing',
      spec: ringB,
      spawn: { ts0: 10, s: 5, u: 0, h: 0 },
      look: [0, 0],
      altM: groundB - 50,
    });
    const posB2 = handle.world?.view.pos;
    expect(posB2).toBeDefined();
    if (posB2) {
      const g2 = heightAt(ctxB, posB2.ts0, posB2.s, posB2.u);
      expect(posB2.h).toBeGreaterThanOrEqual(g2 + EYE_HEIGHT_M - 0.1);
    }
  });
});
