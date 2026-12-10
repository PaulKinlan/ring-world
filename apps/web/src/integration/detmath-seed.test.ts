import * as detmath from '@arcward/detmath';
import { describe, expect, it, vi } from 'vitest';
import benchRenderWorkerSrc from '../bench/workers/render.ts?raw';
import benchSimWorkerSrc from '../bench/workers/sim.ts?raw';
import renderWorkerSrc from '../workers/render.ts?raw';
import simWorkerSrc from '../workers/sim.ts?raw';
import startViewWorkerSrc from '../workers/start-view.ts?raw';
import worldgenWorkerSrc from '../workers/worldgen.ts?raw';
import {
  bootstrapSeededWorker,
  type DetmathSeedMessage,
  isDetmathSeedMessage,
  seedWorkerDetmath,
} from './detmath-seed.ts';

const WORKER_ENTRIES = [
  ['src/workers/render.ts', renderWorkerSrc],
  ['src/workers/sim.ts', simWorkerSrc],
  ['src/workers/worldgen.ts', worldgenWorkerSrc],
  ['src/workers/start-view.ts', startViewWorkerSrc],
  ['src/bench/workers/render.ts', benchRenderWorkerSrc],
  ['src/bench/workers/sim.ts', benchSimWorkerSrc],
] as const;

describe('detmath worker module seeding (#342)', () => {
  it('posts cached compiled WebAssembly.Module handles and returns the worker', () => {
    const sentA: unknown[] = [];
    const sentB: unknown[] = [];
    const workerA = { postMessage: (m: unknown) => sentA.push(m) };
    const workerB = { postMessage: (m: unknown) => sentB.push(m) };

    expect(seedWorkerDetmath(workerA)).toBe(workerA);
    expect(seedWorkerDetmath(workerB)).toBe(workerB);
    expect(sentA).toHaveLength(1);
    expect(sentB).toHaveLength(1);
    expect(isDetmathSeedMessage(sentA[0])).toBe(true);
    expect(isDetmathSeedMessage(sentB[0])).toBe(true);
    expect((sentA[0] as DetmathSeedMessage).modules).toBe((sentB[0] as DetmathSeedMessage).modules);
  });

  it('swallows postMessage errors so workers fall back to lazy self-compilation', () => {
    const throwingWorker = {
      postMessage() {
        throw new Error('clone unsupported');
      },
    };
    expect(() => seedWorkerDetmath(throwingWorker)).not.toThrow();
  });

  it('rejects malformed or incomplete seed payloads', () => {
    const valid = detmath.getDetmathWasmModules();
    expect(isDetmathSeedMessage(null)).toBe(false);
    expect(isDetmathSeedMessage({ type: 'init' })).toBe(false);
    expect(isDetmathSeedMessage({ __arcwardDetmathSeed: true, modules: null })).toBe(false);
    expect(
      isDetmathSeedMessage({ __arcwardDetmathSeed: true, modules: { ...valid, trig: {} } }),
    ).toBe(false);
  });

  it('seeds detmath before invoking loadAndStart and replays buffered messages in FIFO order with ports', async () => {
    const ch = new MessageChannel();
    const extra = new MessageChannel();
    const order: string[] = [];
    const received: Array<{ data: unknown; portCount: number }> = [];
    let releaseImport!: () => void;
    const importGate = new Promise<void>((r) => {
      releaseImport = r;
    });
    const seedSpy = vi.spyOn(detmath, 'seedDetmathWasmModules').mockImplementation(() => {
      order.push('seed');
    });
    try {
      const done = new Promise<void>((resolveDone) => {
        bootstrapSeededWorker(async () => {
          order.push('load-start');
          await importGate;
          order.push('register');
          ch.port2.addEventListener('message', (ev) => {
            received.push({ data: ev.data, portCount: ev.ports.length });
            if (received.length === 3) resolveDone();
          });
        }, ch.port2);
      });

      seedWorkerDetmath(ch.port1);
      ch.port1.postMessage({ v: 1, type: 'init' }, [extra.port2]);
      ch.port1.postMessage({ v: 1, type: 'setRing', id: 2 });

      await vi.waitFor(() => {
        expect(order).toEqual(['seed', 'load-start']);
      });
      releaseImport();
      // Live message sent after loading begins must stay ordered behind buffered messages.
      ch.port1.postMessage({ v: 1, type: 'setTime', t: 3 });

      await done;
      expect(order).toEqual(['seed', 'load-start', 'register']);
      expect(received).toEqual([
        { data: { v: 1, type: 'init' }, portCount: 1 },
        { data: { v: 1, type: 'setRing', id: 2 }, portCount: 0 },
        { data: { v: 1, type: 'setTime', t: 3 }, portCount: 0 },
      ]);
    } finally {
      seedSpy.mockRestore();
      ch.port1.close();
      ch.port2.close();
      extra.port1.close();
      extra.port2.close();
    }
  });

  it('boots cleanly and replays the first message in order when a worker is unseeded', async () => {
    const ch = new MessageChannel();
    const received: unknown[] = [];
    const seedSpy = vi.spyOn(detmath, 'seedDetmathWasmModules');
    try {
      const done = new Promise<void>((resolveDone) => {
        bootstrapSeededWorker(async () => {
          await Promise.resolve();
          ch.port2.addEventListener('message', (ev) => {
            received.push(ev.data);
            if (received.length === 2) resolveDone();
          });
        }, ch.port2);
      });
      ch.port1.postMessage({ v: 1, type: 'init' });
      ch.port1.postMessage({ v: 1, type: 'setRing' });
      await done;
      expect(seedSpy).not.toHaveBeenCalled();
      expect(received).toEqual([
        { v: 1, type: 'init' },
        { v: 1, type: 'setRing' },
      ]);
    } finally {
      seedSpy.mockRestore();
      ch.port1.close();
      ch.port2.close();
    }
  });

  it('starts one runtime per scope when the worker entry is evaluated twice', async () => {
    // WebKit evaluates a module worker's entry a second time when a lazily imported chunk
    // imports the entry's URL, which happens while the first loadAndStart is awaiting its
    // dynamic imports. Model that by bootstrapping again on the same scope from inside it.
    const ch = new MessageChannel();
    const starts: string[] = [];
    const received: unknown[] = [];
    try {
      const done = new Promise<void>((resolveDone) => {
        bootstrapSeededWorker(async () => {
          starts.push('first');
          bootstrapSeededWorker(async () => {
            starts.push('second');
          }, ch.port2);
          ch.port2.addEventListener('message', (ev) => {
            received.push(ev.data);
            resolveDone();
          });
        }, ch.port2);
      });
      ch.port1.postMessage({ v: 1, type: 'init' });
      await done;
      expect(starts).toEqual(['first']);
      expect(received).toEqual([{ v: 1, type: 'init' }]);
    } finally {
      ch.port1.close();
      ch.port2.close();
    }
  });

  it('lets a scope bootstrap again once its earlier bootstrap is disposed', () => {
    type Listener = (ev: { data: unknown; ports?: readonly MessagePort[] }) => void;
    const listeners = new Set<Listener>();
    const fakeScope = {
      addEventListener(_type: 'message', fn: Listener) {
        listeners.add(fn);
      },
      removeEventListener(_type: 'message', fn: Listener) {
        listeners.delete(fn);
      },
      dispatchEvent() {
        return true;
      },
    };
    const dispose = bootstrapSeededWorker(async () => {}, fakeScope);
    bootstrapSeededWorker(async () => {}, fakeScope);
    expect(listeners.size).toBe(1);
    dispose();
    expect(listeners.size).toBe(0);
    bootstrapSeededWorker(async () => {}, fakeScope);
    expect(listeners.size).toBe(1);
  });

  it('keeps worker entry modules free of static runtime imports that evaluate noise/detmath before seeding', () => {
    const forbidden =
      /^\s*import\s+(?!type\b)[\s\S]*?from\s+['"](@arcward\/(worldgen|sim|render|noise)|.*(worldgen-link|start-view-worker))/m;
    for (const [label, src] of WORKER_ENTRIES) {
      expect(src, label).not.toMatch(forbidden);
      expect(src, label).toContain('bootstrapSeededWorker');
    }
  });

  it('closes buffered transferred MessagePorts when disposed before startup resolves', async () => {
    const ch = new MessageChannel();
    let closed = 0;
    const fakePort = {
      close() {
        closed += 1;
      },
    } as unknown as MessagePort;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const listeners = new Set<(ev: { data: unknown; ports?: readonly MessagePort[] }) => void>();
    const fakeScope = {
      addEventListener(
        _type: 'message',
        fn: (ev: { data: unknown; ports?: readonly MessagePort[] }) => void,
      ) {
        listeners.add(fn);
      },
      removeEventListener(
        _type: 'message',
        fn: (ev: { data: unknown; ports?: readonly MessagePort[] }) => void,
      ) {
        listeners.delete(fn);
      },
      dispatchEvent() {
        return true;
      },
    };
    const dispose = bootstrapSeededWorker(async () => {
      await gate;
    }, fakeScope);
    for (const fn of listeners) fn({ data: { v: 1, type: 'init' }, ports: [fakePort] });
    dispose();
    release();
    await Promise.resolve();
    expect(closed).toBe(1);
    ch.port1.close();
    ch.port2.close();
  });

  it('drops duplicate seed messages, survives throwing seed installation, and stops replay on mid-replay dispose (#1034)', async () => {
    // 1. Duplicate seed message arriving during loadAndStart is dropped rather than replayed.
    const ch = new MessageChannel();
    const received: unknown[] = [];
    let loadStarted = false;
    let releaseImport!: () => void;
    const importGate = new Promise<void>((r) => {
      releaseImport = r;
    });
    const seedSpy = vi.spyOn(detmath, 'seedDetmathWasmModules').mockImplementation(() => {
      throw new Error('simulated seed failure');
    });
    let portMessages = 0;
    const onPortMessage = (): void => {
      queueMicrotask(() => {
        portMessages += 1;
      });
    };
    try {
      // Register before bootstrapSeededWorker so onEarlyMessage's stopImmediatePropagation()
      // does not mask delivery counting; microtask ensures onEarlyMessage also completed.
      ch.port2.addEventListener('message', onPortMessage);
      const done = new Promise<void>((resolveDone) => {
        bootstrapSeededWorker(async () => {
          loadStarted = true;
          await importGate;
          ch.port2.addEventListener('message', (ev) => {
            received.push(ev.data);
            resolveDone();
          });
        }, ch.port2);
      });

      // Even if seedDetmathWasmModules throws, bootstrapSeededWorker still runs loadAndStart.
      seedWorkerDetmath(ch.port1);
      await vi.waitFor(() => {
        expect(loadStarted).toBe(true);
      });
      // Duplicate seed arriving while loadAndStart is pending must not be forwarded.
      seedWorkerDetmath(ch.port1);
      ch.port1.postMessage({ v: 1, type: 'init' });
      await vi.waitFor(() => expect(portMessages).toBeGreaterThanOrEqual(3));
      ch.port2.removeEventListener('message', onPortMessage);
      releaseImport();
      await done;
      expect(received).toEqual([{ v: 1, type: 'init' }]);
    } finally {
      ch.port2.removeEventListener('message', onPortMessage);
      seedSpy.mockRestore();
      ch.port1.close();
      ch.port2.close();
    }

    // 2. Disposing during synchronous replay halts remaining dispatches and closes their ports.
    const mc1 = new MessageChannel();
    const mc2 = new MessageChannel();
    const closeSpy2 = vi.spyOn(mc2.port1, 'close');
    const dispatched: unknown[] = [];
    const listeners = new Set<(ev: { data: unknown; ports?: readonly MessagePort[] }) => void>();
    let dispose!: () => void;
    const fakeScope = {
      addEventListener(
        _type: 'message',
        fn: (ev: { data: unknown; ports?: readonly MessagePort[] }) => void,
      ) {
        listeners.add(fn);
      },
      removeEventListener(
        _type: 'message',
        fn: (ev: { data: unknown; ports?: readonly MessagePort[] }) => void,
      ) {
        listeners.delete(fn);
      },
      dispatchEvent(ev: Event) {
        dispatched.push((ev as MessageEvent).data);
        dispose();
        return true;
      },
    };
    let releaseReplay!: () => void;
    const replayGate = new Promise<void>((r) => {
      releaseReplay = r;
    });
    try {
      dispose = bootstrapSeededWorker(async () => {
        await replayGate;
      }, fakeScope);
      for (const fn of listeners) {
        fn({ data: { v: 1, type: 'first' }, ports: [mc1.port1] });
        fn({ data: { v: 1, type: 'second' }, ports: [mc2.port1] });
      }
      releaseReplay();
      await Promise.resolve();
      await Promise.resolve();
      expect(dispatched).toEqual([{ v: 1, type: 'first' }]);
      expect(closeSpy2).toHaveBeenCalledTimes(1);
    } finally {
      mc1.port1.close();
      mc1.port2.close();
      mc2.port1.close();
      mc2.port2.close();
    }
  });

  it('rejects prototype-inherited or array seed messages cleanly', () => {
    const protoMsg = Object.create({ __arcwardDetmathSeed: true, modules: {} });
    expect(isDetmathSeedMessage(protoMsg)).toBe(false);
    expect(isDetmathSeedMessage([] as never)).toBe(false);
  });
});
