import { PROTOCOL_VERSION, type WorkerScope } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import { Renderer } from './frame/renderer.ts';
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

  it('destroys renderer, closes snapshotPort, detaches listeners, and ignores post-fatal messages when start() fails (#926)', async () => {
    const scope = makeFakeScope();
    let onRingCalls = 0;
    const destroySpy = vi.spyOn(Renderer.prototype, 'destroy');
    const startSpy = vi
      .spyOn(Renderer.prototype, 'start')
      .mockRejectedValueOnce(new Error('GPU start exploded'));

    let portListeners = 0;
    let portClosed = false;
    const fakeSnapPort = {
      addEventListener() {
        portListeners++;
      },
      removeEventListener() {
        portListeners--;
      },
      start() {},
      close() {
        portClosed = true;
      },
    } as unknown as MessagePort;
    const obsCh = new MessageChannel();

    try {
      const handle = startRenderWorker(scope as unknown as WorkerScope, {
        onRing() {
          onRingCalls++;
        },
      });

      scope.dispatch('message', {
        data: {
          v: PROTOCOL_VERSION,
          type: 'init',
          canvas: {} as OffscreenCanvas,
          quality: 'low',
          flags: [],
          dpr: 1,
          snapshots: { input: null, view: null },
          worldgen: [],
          snapshotPort: fakeSnapPort,
          obs: obsCh.port2,
        },
      });
      // Queue an early message while start() is pending.
      scope.dispatch('message', {
        data: { v: PROTOCOL_VERSION, type: 'resize', width: 320, height: 180, dpr: 1 },
      });

      await new Promise((r) => setTimeout(r, 20));

      expect(destroySpy).toHaveBeenCalledTimes(1);
      expect(portListeners).toBe(0);
      expect(portClosed).toBe(true);
      expect(scope.listenerCount('message')).toBe(0);
      expect(scope.posted).toEqual([
        { v: PROTOCOL_VERSION, type: 'fatal', reason: 'GPU start exploded' },
      ]);

      // Post-fatal messages must be ignored without invoking onRing or buffering into early.
      scope.dispatch('message', { data: { v: PROTOCOL_VERSION, type: 'setRing', spec: {} } });
      expect(onRingCalls).toBe(0);
      expect(handle.renderer).toBeNull();
      handle.stop();
    } finally {
      startSpy.mockRestore();
      destroySpy.mockRestore();
      obsCh.port1.close();
      obsCh.port2.close();
    }
  });

  it('catches pre-start init failures (e.g. view.listen throw) without unhandled rejections and posts fatal (#926)', async () => {
    const scope = makeFakeScope();
    let portClosed = false;
    const brokenSnapPort = {
      addEventListener() {
        throw new Error('snapshot port detached');
      },
      removeEventListener() {},
      start() {},
      close() {
        portClosed = true;
      },
    } as unknown as MessagePort;
    const obsCh = new MessageChannel();

    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    try {
      const handle = startRenderWorker(scope as unknown as WorkerScope);
      scope.dispatch('message', {
        data: {
          v: PROTOCOL_VERSION,
          type: 'init',
          canvas: {} as OffscreenCanvas,
          quality: 'low',
          flags: [],
          dpr: 1,
          snapshots: { input: null, view: null },
          worldgen: [],
          snapshotPort: brokenSnapPort,
          obs: obsCh.port2,
        },
      });

      await new Promise((r) => setTimeout(r, 20));

      expect(unhandled).toEqual([]);
      expect(portClosed).toBe(true);
      expect(scope.listenerCount('message')).toBe(0);
      expect(scope.posted).toEqual([
        { v: PROTOCOL_VERSION, type: 'fatal', reason: 'snapshot port detached' },
      ]);
      handle.stop();
    } finally {
      process.off('unhandledRejection', onUnhandled);
      obsCh.port1.close();
      obsCh.port2.close();
    }
  });

  it('closes transferred snapshotPort if hooks.onInit calls stop() synchronously (#926)', async () => {
    const scope = makeFakeScope();
    let portClosed = false;
    let listened = false;
    const fakeSnapPort = {
      addEventListener() {
        listened = true;
      },
      removeEventListener() {},
      start() {},
      close() {
        portClosed = true;
      },
    } as unknown as MessagePort;
    const obsCh = new MessageChannel();

    try {
      let handle!: ReturnType<typeof startRenderWorker>;
      handle = startRenderWorker(scope as unknown as WorkerScope, {
        onInit() {
          handle.stop();
        },
      });
      scope.dispatch('message', {
        data: {
          v: PROTOCOL_VERSION,
          type: 'init',
          canvas: {} as OffscreenCanvas,
          quality: 'low',
          flags: [],
          dpr: 1,
          snapshots: { input: null, view: null },
          worldgen: [],
          snapshotPort: fakeSnapPort,
          obs: obsCh.port2,
        },
      });

      await new Promise((r) => setTimeout(r, 20));

      expect(listened).toBe(false);
      expect(portClosed).toBe(true);
      expect(scope.listenerCount('message')).toBe(0);
      expect(scope.posted).toEqual([]);
    } finally {
      obsCh.port1.close();
      obsCh.port2.close();
    }
  });
});
