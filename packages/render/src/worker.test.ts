import { PROTOCOL_VERSION, type WorkerScope } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { startRenderWorker } from './worker.ts';

function makeFakeScope() {
  const listeners = new Map<string, Set<(ev: unknown) => void>>();
  const posted: unknown[] = [];
  const scope = {
    addEventListener(type: string, fn: (ev: unknown) => void) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: (ev: unknown) => void) {
      listeners.get(type)?.delete(fn);
    },
    postMessage(msg: unknown) {
      posted.push(msg);
    },
    dispatch(type: string, ev: unknown) {
      for (const fn of [...(listeners.get(type) ?? [])]) {
        fn(ev);
      }
    },
    listenerCount(type: string) {
      return listeners.get(type)?.size ?? 0;
    },
    posted,
  };
  return scope;
}

describe('startRenderWorker lifecycle and double-init guards (#724)', () => {
  it('ignores duplicate init while start() is pending, removes message listener on stop(), and suppresses post-stop hooks/fatal', async () => {
    const scope = makeFakeScope();
    let onInitCalls = 0;
    let onRingCalls = 0;

    const handle = startRenderWorker(scope as unknown as WorkerScope, {
      onInit() {
        onInitCalls++;
      },
      onRing() {
        onRingCalls++;
      },
    });
    expect(scope.listenerCount('message')).toBe(1);

    const snapCh = new MessageChannel();
    const obsCh = new MessageChannel();
    const initMsg = {
      v: PROTOCOL_VERSION,
      type: 'init',
      canvas: {} as OffscreenCanvas,
      quality: 'low',
      flags: [],
      dpr: 1,
      snapshots: { input: null, view: null },
      worldgen: [],
      snapshotPort: snapCh.port2,
      obs: obsCh.port2,
    };

    // Two back-to-back init messages before r.start() resolves must only run init() once.
    scope.dispatch('message', { data: initMsg });
    scope.dispatch('message', { data: initMsg });
    expect(onInitCalls).toBe(1);

    // Stopping while init() is in flight removes message listener and suppresses fatal/onRing.
    handle.stop();
    expect(scope.listenerCount('message')).toBe(0);

    // Let async r.start() rejection settle (no WebGPU in Node): must not post fatal after stop().
    await new Promise((r) => setTimeout(r, 20));
    expect(scope.posted.some((m) => (m as { type?: string }).type === 'fatal')).toBe(false);

    scope.dispatch('message', { data: { v: PROTOCOL_VERSION, type: 'setRing', spec: {} } });
    expect(onRingCalls).toBe(0);

    snapCh.port1.close();
    snapCh.port2.close();
    obsCh.port1.close();
    obsCh.port2.close();
  });
});
