import { afterEach, describe, expect, it, vi } from 'vitest';
import { genWorkerCount, startApp, type WorkerFactory } from './app.ts';

class FakeWorker {
  readonly kind: string;
  readonly index: number;
  readonly listeners = new Map<string, Set<(ev: unknown) => void>>();
  readonly sent: unknown[] = [];
  terminated = false;

  constructor(kind: string, index: number) {
    this.kind = kind;
    this.index = index;
  }

  addEventListener(type: string, fn: (ev: unknown) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  removeEventListener(type: string, fn: (ev: unknown) => void): void {
    this.listeners.get(type)?.delete(fn);
  }

  postMessage(msg: unknown): void {
    this.sent.push(msg);
  }

  dispatch(type: string, ev: unknown): void {
    for (const fn of [...(this.listeners.get(type) ?? [])]) {
      fn(ev);
    }
  }

  listenerCount(type: string): number {
    return this.listeners.get(type)?.size ?? 0;
  }

  terminate(): void {
    this.terminated = true;
  }
}

function makeFakeCanvas() {
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  return {
    width: 320,
    height: 200,
    style: { touchAction: '' },
    ownerDocument: globalThis.document,
    getBoundingClientRect: () => ({ width: 320, height: 200, left: 0, top: 0 }),
    transferControlToOffscreen: () => ({ width: 320, height: 200 }),
    addEventListener(type: string, fn: (...args: unknown[]) => void) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: (...args: unknown[]) => void) {
      listeners.get(type)?.delete(fn);
    },
    focus() {},
  } as unknown as HTMLCanvasElement;
}

function makeFakeMessage() {
  return {
    textContent: '',
    dataset: {} as Record<string, string>,
    hidden: true,
  } as unknown as HTMLElement;
}

let lastRoCallback: ((entries: unknown[]) => void) | undefined;

function installNodeDomStubs() {
  const winListeners = new Map<string, Set<(...args: unknown[]) => void>>();
  const origAdd = globalThis.addEventListener;
  const origRemove = globalThis.removeEventListener;
  const origRO = globalThis.ResizeObserver;
  const origWindow = (globalThis as { window?: unknown }).window;
  const origDocument = (globalThis as { document?: unknown }).document;

  const addFn = (type: string, fn: (...args: unknown[]) => void) => {
    let set = winListeners.get(type);
    if (!set) {
      set = new Set();
      winListeners.set(type, set);
    }
    set.add(fn);
  };
  const removeFn = (type: string, fn: (...args: unknown[]) => void) => {
    winListeners.get(type)?.delete(fn);
  };

  Object.defineProperty(globalThis, 'addEventListener', { value: addFn, configurable: true });
  Object.defineProperty(globalThis, 'removeEventListener', { value: removeFn, configurable: true });
  Object.defineProperty(globalThis, 'window', {
    value: {
      addEventListener: addFn,
      removeEventListener: removeFn,
      navigator: { getGamepads: () => [] },
    },
    configurable: true,
  });
  Object.defineProperty(globalThis, 'document', {
    value: {
      cookie: '',
      pointerLockElement: null,
      addEventListener: addFn,
      removeEventListener: removeFn,
      exitPointerLock() {},
    },
    configurable: true,
  });
  lastRoCallback = undefined;
  Object.defineProperty(globalThis, 'ResizeObserver', {
    value: class FakeResizeObserver {
      constructor(cb: (entries: unknown[]) => void) {
        lastRoCallback = cb;
      }
      observe() {}
      disconnect() {}
    },
    configurable: true,
  });

  return () => {
    Object.defineProperty(globalThis, 'addEventListener', { value: origAdd, configurable: true });
    Object.defineProperty(globalThis, 'removeEventListener', {
      value: origRemove,
      configurable: true,
    });
    Object.defineProperty(globalThis, 'ResizeObserver', { value: origRO, configurable: true });
    if (origWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      Object.defineProperty(globalThis, 'window', { value: origWindow, configurable: true });
    }
    if (origDocument === undefined) {
      delete (globalThis as { document?: unknown }).document;
    } else {
      Object.defineProperty(globalThis, 'document', { value: origDocument, configurable: true });
    }
  };
}

let cleanupDom: (() => void) | undefined;
afterEach(() => {
  cleanupDom?.();
  cleanupDom = undefined;
  vi.restoreAllMocks();
});

describe('genWorkerCount (#693)', () => {
  it('returns finite clamped counts for valid, undefined, and non-finite hardwareConcurrency', () => {
    expect(genWorkerCount(undefined)).toBe(1);
    expect(genWorkerCount(Number.NaN)).toBe(1);
    expect(genWorkerCount(Number.POSITIVE_INFINITY)).toBe(1);
    expect(genWorkerCount(Number.NEGATIVE_INFINITY)).toBe(1);
    expect(genWorkerCount(2)).toBe(1);
    expect(genWorkerCount(4)).toBe(1);
    expect(genWorkerCount(5.9)).toBe(2);
    expect(genWorkerCount(16)).toBe(4);
  });
});

describe('startApp lifecycle and guards (#693)', () => {
  it('closes channels, removes worker error listeners, guards obsAddressMs/genWorkers, skips 0x0 resize, and resolves started=false on early stop', async () => {
    cleanupDom = installNodeDomStubs();
    const created: FakeWorker[] = [];
    const workers: WorkerFactory = (kind, index) => {
      const w = new FakeWorker(kind, index);
      created.push(w);
      return w as unknown as Worker;
    };
    const message = makeFakeMessage();
    const app = startApp({
      canvas: makeFakeCanvas(),
      message,
      location: { pathname: '/r/amber-hollow', search: '?alt=100', hash: '' },
      history: { state: null, replaceState: () => {} },
      workers,
      hasWebGPU: true,
      sharedMemory: false,
      telemetry: false,
      dev: false,
      reload: null,
      genWorkers: Number.NaN,
      obsAddressMs: Number.NaN,
    });

    // Invalid NaN genWorkers falls back to >= 1 worldgen worker (never 0).
    const genWorkers = created.filter((w) => w.kind === 'worldgen');
    expect(genWorkers.length).toBeGreaterThanOrEqual(1);
    const renderW = created.find((w) => w.kind === 'render') as FakeWorker;
    const simW = created.find((w) => w.kind === 'sim') as FakeWorker;
    expect(renderW.listenerCount('error')).toBe(1);
    expect(renderW.listenerCount('message')).toBe(1);
    expect(simW.listenerCount('error')).toBe(1);
    expect(simW.listenerCount('message')).toBe(1);

    // Calling setQuality() before ResizeObserver fires still emits resize via getBoundingClientRect().
    app.setQuality('low');
    expect(renderW.sent.some((m) => (m as { type?: string }).type === 'resize')).toBe(true);

    // Collapsed 0x0 ResizeObserver update must not emit a 1x1 resize message.
    const sentBeforeResize = renderW.sent.length;
    lastRoCallback?.([{ contentRect: { width: 0, height: 0 } }]);
    expect(renderW.sent.length).toBe(sentBeforeResize);

    // Non-finite obsAddressMs falls back to 10s throttling rather than updating hub context on every view.
    const setCtxSpy = vi.spyOn(app.hub, 'setContext');
    const viewMsg = {
      v: 1,
      type: 'view',
      pos: { ts0: 0, s: 10, u: 0, h: 100 },
      look: [0, 0],
      timeS: 0,
    };
    simW.dispatch('message', { data: viewMsg });
    simW.dispatch('message', { data: viewMsg });
    expect(setCtxSpy).toHaveBeenCalledTimes(1);

    // Stopping cleans up all channels, worker listeners, terminates workers, and suppresses post-stop messages.
    app.stop();
    expect(await app.started).toBe(false);
    for (const w of created) {
      expect(w.terminated).toBe(true);
      expect(w.listenerCount('error')).toBe(0);
      expect(w.listenerCount('message')).toBe(0);
    }
    renderW.dispatch('message', { data: { v: 1, type: 'fatal', reason: 'late' } });
    expect(message.hidden).toBe(true);
  });

  it('terminates already-spawned workers if boot throws mid-way', () => {
    cleanupDom = installNodeDomStubs();
    const created: FakeWorker[] = [];
    const workers: WorkerFactory = (kind, index) => {
      if (kind === 'sim') throw new Error('sim boot failed');
      const w = new FakeWorker(kind, index);
      created.push(w);
      return w as unknown as Worker;
    };

    expect(() =>
      startApp({
        canvas: makeFakeCanvas(),
        message: makeFakeMessage(),
        location: { pathname: '/r/amber-hollow', search: '?alt=100', hash: '' },
        history: { state: null, replaceState: () => {} },
        workers,
        hasWebGPU: true,
        sharedMemory: false,
        telemetry: false,
        dev: false,
        reload: null,
        genWorkers: 1,
      }),
    ).toThrow(/sim boot failed/);

    expect(created.length).toBe(1);
    const renderW = created[0] as FakeWorker;
    expect(renderW.terminated).toBe(true);
    expect(renderW.listenerCount('error')).toBe(0);
    expect(renderW.listenerCount('message')).toBe(0);
  });
});
