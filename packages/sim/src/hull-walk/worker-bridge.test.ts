import {
  INPUT_SNAPSHOT_BYTES,
  PROTOCOL_VERSION,
  type SimToMain,
  VIEW_SNAPSHOT_BYTES,
  type WorkerScope,
} from '@arcward/core';
import { stopObs } from '@arcward/obs';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { hullHatches } from '@arcward/worldgen';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sharedRingContext } from '../water/state.ts';
import { type SimWorkerHandle, startSimWorker } from '../worker.ts';
import { HULL_WALK_FLAG } from './hull-surface.ts';

function fakeScope() {
  const listeners = new Set<(ev: MessageEvent) => void>();
  const posted: SimToMain[] = [];
  const scope = {
    crossOriginIsolated: true,
    postMessage(data: SimToMain) {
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
      for (const fn of [...listeners]) fn({ data } as MessageEvent);
    },
  };
}

describe('sim worker hullWalk / hullWalkState bridge (Refs #4954)', () => {
  let handle: SimWorkerHandle | null = null;
  let ports: MessagePort[] = [];

  afterEach(() => {
    handle?.stop();
    handle = null;
    stopObs();
    for (const p of ports) p.close();
    ports = [];
  });

  it('lazily mounts hullWalkSystem when ?flags=hull-walk is enabled and cycles out/in at a real hatch', async () => {
    const spec = ringSpecFromName('amber-hollow', presets.small).spec;
    const hatch = hullHatches(sharedRingContext(spec), 0)[0];
    expect(hatch).toBeDefined();
    if (!hatch) return;

    const { scope, posted, deliver } = fakeScope();
    const obsCh = new MessageChannel();
    const snapCh = new MessageChannel();
    ports.push(obsCh.port1, obsCh.port2, snapCh.port1, snapCh.port2);

    handle = startSimWorker(scope);
    deliver({
      v: PROTOCOL_VERSION,
      type: 'init',
      flags: [HULL_WALK_FLAG],
      snapshots: {
        input: new SharedArrayBuffer(INPUT_SNAPSHOT_BYTES),
        view: new SharedArrayBuffer(VIEW_SNAPSHOT_BYTES),
      },
      snapshotPort: snapCh.port2,
      obs: obsCh.port2,
    });

    await vi.waitFor(() => {
      expect(posted).toContainEqual({ v: PROTOCOL_VERSION, type: 'ready' });
    });

    deliver({
      v: PROTOCOL_VERSION,
      type: 'setRing',
      spec,
      spawn: hatch.undercroftPos,
      look: [0, 0],
    });
    deliver({
      v: PROTOCOL_VERSION,
      type: 'hullWalk',
      op: 'setComfort',
      comfort: { reducedMotion: true, showFloorGrid: true, fixedHorizon: true },
    });
    deliver({ v: PROTOCOL_VERSION, type: 'hullWalk', op: 'enter' });

    const entered = posted.find(
      (m): m is Extract<SimToMain, { type: 'hullWalkState' }> =>
        m.type === 'hullWalkState' && m.state.active && m.state.phase === 'walking',
    );
    expect(entered).toBeDefined();
    expect(entered?.state.lastHatchId).toBe(hatch.id);
    expect(entered?.state.eyePos.h).toBeLessThan(hatch.foundationH);

    // Cycle back inside through the hatch.
    deliver({ v: PROTOCOL_VERSION, type: 'hullWalk', op: 'exit' });
    const exited = [...posted]
      .reverse()
      .find(
        (m): m is Extract<SimToMain, { type: 'hullWalkState' }> =>
          m.type === 'hullWalkState' && !m.state.active && m.state.phase === 'inside',
      );
    expect(exited).toBeDefined();
  });
});
