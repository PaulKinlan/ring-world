import type { RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type AppRingUpdate,
  DEFAULT_START_DAY_FRACTION,
  genWorkerCount,
  readAddress,
  startApp,
  type WorkerFactory,
} from './app.ts';
import { sharedWorldRing } from './shared-world/ring-spec-header.ts';
import { buildRing, tAt, timeForT } from './world.ts';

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
afterEach(async () => {
  try {
    // Stopping boot cancels the search, not its pending worldgen imports.
    await vi.dynamicImportSettled();
  } finally {
    cleanupDom?.();
    cleanupDom = undefined;
    vi.restoreAllMocks();
  }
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

    renderW.dispatch('message', {
      data: {
        v: 1,
        type: 'ready',
        adapter: { vendor: 'Apple', description: 'private-model' },
        features: [],
      },
    });
    expect(setCtxSpy).toHaveBeenLastCalledWith({ gpu: 'apple' });
    renderW.dispatch('message', {
      data: {
        v: 1,
        type: 'ready',
        adapter: { description: 'Mesa llvmpipe private-model' },
        features: [],
      },
    });
    expect(setCtxSpy).toHaveBeenLastCalledWith({ gpu: 'software' });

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

  it('updateRing swaps app.spec, updates replaceState preserving params, broadcasts setRing/setTime, and keeps sim.view synced (#179)', () => {
    cleanupDom = installNodeDomStubs();
    // Simulate blocked cookies so `?telemetry=off` stays in the query string across replaceState.
    Object.defineProperty(globalThis.document, 'cookie', {
      configurable: true,
      get: () => '',
      set: () => {},
    });
    const created: FakeWorker[] = [];
    const workers: WorkerFactory = (kind, index) => {
      const w = new FakeWorker(kind, index);
      created.push(w);
      return w as unknown as Worker;
    };
    const urls: string[] = [];
    const app = startApp({
      canvas: makeFakeCanvas(),
      message: makeFakeMessage(),
      location: {
        pathname: '/r/amber-hollow',
        search: '?class=great&flags=hud&q=low&telemetry=off&tour=1',
        hash: '',
      },
      history: {
        state: null,
        replaceState: (_s, _t, u) => {
          urls.push(String(u));
        },
      },
      workers,
      hasWebGPU: true,
      sharedMemory: false,
      telemetry: false,
      dev: false,
      reload: null,
      genWorkers: 1,
      urlSyncMs: 0,
    });
    const renderW = created.find((w) => w.kind === 'render') as FakeWorker;
    const simW = created.find((w) => w.kind === 'sim') as FakeWorker;
    const eventSpy = vi.spyOn(obs, 'event');
    expect(renderW.sent).toContainEqual(
      expect.objectContaining({
        type: 'setRing',
        buildCaptureContext: { solo: true, pathname: '/r/amber-hollow' },
      }),
    );
    const seenUpdates: AppRingUpdate[] = [];
    const offRing = app.onRingChange?.((u) => seenUpdates.push(u));

    // Advance sim view to fly mode at dayFraction 0.45.
    const greatSpec = app.spec;
    if (!greatSpec) throw new Error('expected greatSpec');
    const greatPos = { ts0: 100, s: 12, u: 50, h: 320 };
    const greatTimeS = timeForT(greatSpec, greatPos, 0.45);
    simW.dispatch('message', {
      data: {
        v: 1,
        type: 'view',
        pos: greatPos,
        look: [0.5, 0.7],
        timeS: greatTimeS,
        mode: 'fly',
      },
    });
    expect(app.readCurrentView?.()?.mode).toBe('fly');

    const { spec: bishopSpec, corrected } = buildRing('amber-hollow', { ringClass: 'bishop' });
    const bishopSpawn = { ts0: 2, s: 8, u: 50, h: 0 };
    const bishopTimeS = timeForT(bishopSpec, bishopSpawn, 0.45);
    app.updateRing?.({
      spec: bishopSpec,
      address: {
        ring: 'amber-hollow',
        overrides: corrected,
        flags: ['hud'],
        t: 0.45,
        look: [28.65, 40.1],
      },
      spawn: bishopSpawn,
      look: [0.5, 0.7],
      timeS: bishopTimeS,
      altM: 295,
      mode: 'fly',
      fromClass: 'great',
      toClass: 'bishop',
      keepView: true,
    });
    expect(app.openedAddress?.t).toBe(0.45);

    expect(app.spec).toBe(bishopSpec);
    expect(app.address.overrides.ringClass).toBe('bishop');
    expect(seenUpdates).toHaveLength(1);
    const lastUrl = urls.at(-1) ?? '';
    expect(lastUrl).toContain('class=bishop');
    expect(lastUrl).toContain('flags=hud');
    expect(lastUrl).toContain('telemetry=off');
    expect(lastUrl).toContain('q=low');
    expect(lastUrl).toContain('tour=1');

    const lastRenderMsg = renderW.sent.at(-1) as { type: string; spec: typeof bishopSpec };
    expect(lastRenderMsg.type).toBe('setRing');
    expect(lastRenderMsg.spec.ringClass).toBe('bishop');
    const simTail = simW.sent.slice(-2) as [
      { type: string; spec: typeof bishopSpec; altM?: number },
      { type: string; timeS: number },
    ];
    expect(simTail[0].type).toBe('setRing');
    expect(simTail[0].spec.ringClass).toBe('bishop');
    expect(simTail[0].altM).toBe(295);
    expect(simTail[1].type).toBe('setTime');
    expect(simTail[1].timeS).toBe(bishopTimeS);

    expect(eventSpy).toHaveBeenCalledWith('ring.hot_swap', {
      from: 'great',
      to: 'bishop',
      keepView: true,
      mode: 'fly',
    });

    // Subsequent sim view evaluates addressFromView against the swapped bishopSpec.
    // First simulate an older in-flight pre-swap `great` view arriving right after updateRing:
    // it must be ignored so rapid follow-up swaps never inherit stale coordinates or altitude.
    simW.dispatch('message', {
      data: {
        v: 1,
        type: 'view',
        pos: { ts0: 100, s: 12, u: -294_912_000, h: 320 },
        look: [0.5, 0.7],
        timeS: greatTimeS,
        mode: 'walk',
      },
    });
    expect(app.readCurrentView?.()?.mode).toBe('fly');
    expect(app.readCurrentView?.()?.pos.h).toBe(295);

    const bishopViewPos = { ts0: 2, s: 12, u: 50, h: 295 };
    simW.dispatch('message', {
      data: {
        v: 1,
        type: 'view',
        pos: bishopViewPos,
        look: [0.5, 0.7],
        timeS: bishopTimeS,
        mode: 'fly',
      },
    });
    expect(app.address.t).toBeCloseTo(tAt(bishopSpec, bishopViewPos, bishopTimeS), 4);
    expect(app.address.overrides.ringClass).toBe('bishop');

    offRing?.();
    const swap = seenUpdates[0];
    if (!swap) throw new Error('missing ring update');
    app.updateRing?.({ ...swap, address: { ...swap.address, shared: true } });
    // The fake history leaves the solo pathname in place. Mode alone must deny capture.
    expect(renderW.sent.at(-1)).toMatchObject({
      type: 'setRing',
      buildCaptureContext: { solo: false, pathname: '/r/amber-hollow' },
    });
    app.stop();
  });

  it('cancels an in-flight bare-ring start-view search when updateRing() hot-swaps rings (#898)', async () => {
    cleanupDom = installNodeDomStubs();
    const workers: FakeWorker[] = [];
    const factory: WorkerFactory = (kind, index) => {
      const w = new FakeWorker(kind, index);
      workers.push(w);
      return w as unknown as Worker;
    };

    const app = startApp({
      canvas: makeFakeCanvas(),
      message: makeFakeMessage(),
      location: { pathname: '/r/amber-hollow', search: '?class=great', hash: '' },
      history: { state: null, replaceState: () => {} },
      workers: factory,
      hasWebGPU: true,
      sharedMemory: false,
      genWorkers: 1,
      telemetry: false,
      reload: null,
    });

    const simW = workers.find((w) => w.kind === 'sim');
    if (!simW) throw new Error('expected sim worker');

    // Immediately hot-swap before the async bare-ring start-view search finishes.
    const { spec: bishopSpec, corrected } = buildRing('amber-hollow', { ringClass: 'bishop' });
    const bishopSpawn = { ts0: 5, s: 12, u: 40, h: 0 };
    const bishopTimeS = timeForT(bishopSpec, bishopSpawn, 0.3);
    app.updateRing?.({
      spec: bishopSpec,
      address: {
        ring: 'amber-hollow',
        overrides: corrected,
        flags: [],
        t: 0.3,
      },
      spawn: bishopSpawn,
      look: [0.25, 0.1],
      timeS: bishopTimeS,
      mode: 'walk',
      fromClass: 'great',
      toClass: 'bishop',
      keepView: true,
    });

    const ok = await app.started;
    expect(ok).toBe(true);

    // Let the cancelled start-view import resume before checking for stale messages.
    await vi.dynamicImportSettled();
    // Sim must only have received bishopSpec's setRing — never a stale post-swap setRing from greatSpec.
    const setRings = simW.sent.filter(
      (m): m is { type: 'setRing'; spec: { ringClass: string }; spawn: { ts0: number } } =>
        typeof m === 'object' && m !== null && (m as { type?: string }).type === 'setRing',
    );
    expect(setRings).toHaveLength(1);
    expect(setRings[0]?.spec.ringClass).toBe('bishop');
    expect(setRings[0]?.spawn.ts0).toBe(5);
    expect(app.readCurrentView?.()?.pos.ts0).toBe(5);

    app.stop();
  });

  it('tolerates restricted document.cookie access throwing SecurityError during boot (#898)', async () => {
    cleanupDom = installNodeDomStubs();
    Object.defineProperty(globalThis.document, 'cookie', {
      get() {
        throw new DOMException('Blocked cookie access', 'SecurityError');
      },
      configurable: true,
    });
    const workers: FakeWorker[] = [];
    const factory: WorkerFactory = (kind, index) => {
      const w = new FakeWorker(kind, index);
      workers.push(w);
      return w as unknown as Worker;
    };

    const app = startApp({
      canvas: makeFakeCanvas(),
      message: makeFakeMessage(),
      location: { pathname: '/r/amber-hollow/basne-gen', search: '', hash: '' },
      history: { state: null, replaceState: () => {} },
      workers: factory,
      hasWebGPU: true,
      sharedMemory: false,
      genWorkers: 1,
      telemetry: false,
      reload: null,
    });
    expect(await app.started).toBe(true);
    app.stop();
  });

  it('terminates every live worker in stop() even if an internal cleanup callback throws (#898)', async () => {
    cleanupDom = installNodeDomStubs();
    const origRemove = globalThis.removeEventListener;
    Object.defineProperty(globalThis, 'removeEventListener', {
      value: () => {
        throw new Error('simulated teardown error');
      },
      configurable: true,
    });
    const workers: FakeWorker[] = [];
    const factory: WorkerFactory = (kind, index) => {
      const w = new FakeWorker(kind, index);
      workers.push(w);
      return w as unknown as Worker;
    };

    const app = startApp({
      canvas: makeFakeCanvas(),
      message: makeFakeMessage(),
      location: { pathname: '/r/amber-hollow/basne-gen', search: '', hash: '' },
      history: { state: null, replaceState: () => {} },
      workers: factory,
      hasWebGPU: true,
      sharedMemory: false,
      genWorkers: 1,
      telemetry: false,
      reload: null,
    });
    expect(await app.started).toBe(true);

    expect(() => app.stop()).not.toThrow();
    expect(workers.length).toBeGreaterThanOrEqual(3);
    expect(workers.every((w) => w.terminated)).toBe(true);

    Object.defineProperty(globalThis, 'removeEventListener', {
      value: origRemove,
      configurable: true,
    });
  });

  it('spawns in morning daylight (DEFAULT_START_DAY_FRACTION) when ?t= is omitted (#1158)', async () => {
    cleanupDom = installNodeDomStubs();
    const workers: FakeWorker[] = [];
    const factory: WorkerFactory = (kind, index) => {
      const w = new FakeWorker(kind, index);
      workers.push(w);
      return w as unknown as Worker;
    };

    const app = startApp({
      canvas: makeFakeCanvas(),
      message: makeFakeMessage(),
      location: { pathname: '/r/kulnon-berosrus/ba-bil', search: '?class=small', hash: '' },
      history: { state: null, replaceState: () => {} },
      workers: factory,
      hasWebGPU: true,
      sharedMemory: false,
      genWorkers: 1,
      telemetry: false,
      reload: null,
    });
    expect(await app.started).toBe(true);
    expect(app.address.t).toBeUndefined();

    const simW = workers.find((w) => w.kind === 'sim') as FakeWorker;
    const setRing = simW.sent.find((m) => (m as { type?: string }).type === 'setRing') as {
      spawn: { ts0: number; s: number; u: number; h: number };
    };
    const setTime = simW.sent.find((m) => (m as { type?: string }).type === 'setTime') as
      | { timeS: number }
      | undefined;
    expect(setTime).toBeDefined();
    expect(app.spec).not.toBeNull();
    if (app.spec && setTime) {
      expect(tAt(app.spec, setRing.spawn, setTime.timeS)).toBeCloseTo(
        DEFAULT_START_DAY_FRACTION,
        4,
      );
    }
    app.stop();
  });

  it('preserves explicit ?t= day fraction when provided (#1158)', async () => {
    cleanupDom = installNodeDomStubs();
    const workers: FakeWorker[] = [];
    const factory: WorkerFactory = (kind, index) => {
      const w = new FakeWorker(kind, index);
      workers.push(w);
      return w as unknown as Worker;
    };

    const app = startApp({
      canvas: makeFakeCanvas(),
      message: makeFakeMessage(),
      location: { pathname: '/r/amber-hollow/basne-gen', search: '?t=0.72', hash: '' },
      history: { state: null, replaceState: () => {} },
      workers: factory,
      hasWebGPU: true,
      sharedMemory: false,
      genWorkers: 1,
      telemetry: false,
      reload: null,
    });
    expect(await app.started).toBe(true);
    expect(app.address.t).toBe(0.72);

    const simW = workers.find((w) => w.kind === 'sim') as FakeWorker;
    const setRing = simW.sent.find((m) => (m as { type?: string }).type === 'setRing') as {
      spawn: { ts0: number; s: number; u: number; h: number };
    };
    const setTime = simW.sent.find((m) => (m as { type?: string }).type === 'setTime') as
      | { timeS: number }
      | undefined;
    expect(setTime).toBeDefined();
    if (app.spec && setTime) {
      expect(tAt(app.spec, setRing.spawn, setTime.timeS)).toBeCloseTo(0.72, 4);
    }
    app.stop();
  });

  it('forwards pluggable ?gen= world generator IDs into RingSpec.generator and preserves them in URL while keeping numeric schema versions unchanged', async () => {
    cleanupDom = installNodeDomStubs();
    const workers: FakeWorker[] = [];
    const replacedUrls: string[] = [];
    const factory: WorkerFactory = (kind, index) => {
      const w = new FakeWorker(kind, index);
      workers.push(w);
      return w as unknown as Worker;
    };

    const app = startApp({
      canvas: makeFakeCanvas(),
      message: makeFakeMessage(),
      location: {
        pathname: '/r/amber-hollow/basne-gen',
        search: '?gen=archipelago-v1&t=0.36',
        hash: '',
      },
      history: {
        state: null,
        replaceState: (_s, _t, url) => replacedUrls.push(String(url)),
      },
      workers: factory,
      hasWebGPU: true,
      sharedMemory: false,
      genWorkers: 1,
      telemetry: false,
      reload: null,
    });
    expect(await app.started).toBe(true);
    expect(app.spec?.generator).toBe('archipelago-v1');
    expect(app.address.gen).toBe('archipelago-v1');
    expect(replacedUrls[0]).toContain('gen=archipelago-v1');

    const renderW = workers.find((w) => w.kind === 'render') as FakeWorker;
    const renderRing = renderW.sent.find((m) => (m as { type?: string }).type === 'setRing') as {
      spec: { generator?: string };
    };
    expect(renderRing.spec.generator).toBe('archipelago-v1');
    app.stop();

    // Default `ring-v1` strips redundant ?gen= and leaves spec.generator omitted.
    const ringV1Urls: string[] = [];
    const appDefault = startApp({
      canvas: makeFakeCanvas(),
      message: makeFakeMessage(),
      location: { pathname: '/r/amber-hollow/basne-gen', search: '?gen=ring-v1', hash: '' },
      history: {
        state: null,
        replaceState: (_s, _t, url) => ringV1Urls.push(String(url)),
      },
      workers: factory,
      hasWebGPU: true,
      sharedMemory: false,
      genWorkers: 1,
      telemetry: false,
      reload: null,
    });
    expect(await appDefault.started).toBe(true);
    expect(appDefault.spec?.generator).toBeUndefined();
    expect(appDefault.address.gen).toBeUndefined();
    expect(ringV1Urls[0]).not.toContain('gen=');
    appDefault.stop();

    // Numeric schema versions (`?gen=2`) stay strictly non-generator and preserved.
    const schemaUrls: string[] = [];
    const appSchema = startApp({
      canvas: makeFakeCanvas(),
      message: makeFakeMessage(),
      location: { pathname: '/r/amber-hollow/basne-gen', search: '?gen=2', hash: '' },
      history: {
        state: null,
        replaceState: (_s, _t, url) => schemaUrls.push(String(url)),
      },
      workers: factory,
      hasWebGPU: true,
      sharedMemory: false,
      genWorkers: 1,
      telemetry: false,
      reload: null,
    });
    expect(await appSchema.started).toBe(true);
    expect(appSchema.spec?.generator).toBeUndefined();
    expect(appSchema.address.gen).toBe('2');
    expect(schemaUrls[0]).toContain('gen=2');
    appSchema.stop();

    // Capped link round-trip (#5944): implicit capped defaults + explicit ?gen=ring-v1 survival through URL rewrite & reopen.
    const implicitCapUrls: string[] = [];
    const appImplicitCap = startApp({
      canvas: makeFakeCanvas(),
      message: makeFakeMessage(),
      location: { pathname: '/r/glasshouse', search: '?ends=caps&bands=6', hash: '' },
      history: {
        state: null,
        replaceState: (_s, _t, url) => implicitCapUrls.push(String(url)),
      },
      workers: factory,
      hasWebGPU: true,
      sharedMemory: false,
      genWorkers: 1,
      telemetry: false,
      reload: null,
    });
    expect(await appImplicitCap.started).toBe(true);
    expect(appImplicitCap.spec?.generator).toBe('oneill-banded-v1');
    expect(appImplicitCap.spec?.light.kind).toBe('artificial');
    expect(appImplicitCap.spec?.lightSources?.[0]?.kind).toBe('sun-through-windows');
    const implicitKey = ringKey(appImplicitCap.spec as RingSpec);
    const implicitReopenUrl = new URL(implicitCapUrls[0] as string, 'https://arcward.app');
    appImplicitCap.stop();

    const appImplicitReopen = startApp({
      canvas: makeFakeCanvas(),
      message: makeFakeMessage(),
      location: {
        pathname: implicitReopenUrl.pathname,
        search: implicitReopenUrl.search,
        hash: '',
      },
      history: { state: null, replaceState: () => {} },
      workers: factory,
      hasWebGPU: true,
      sharedMemory: false,
      genWorkers: 1,
      telemetry: false,
      reload: null,
    });
    expect(await appImplicitReopen.started).toBe(true);
    expect(ringKey(appImplicitReopen.spec as RingSpec)).toBe(implicitKey);
    appImplicitReopen.stop();

    const explicitCapUrls: string[] = [];
    const appExplicitCap = startApp({
      canvas: makeFakeCanvas(),
      message: makeFakeMessage(),
      location: { pathname: '/r/glasshouse', search: '?ends=caps&gen=ring-v1', hash: '' },
      history: {
        state: null,
        replaceState: (_s, _t, url) => explicitCapUrls.push(String(url)),
      },
      workers: factory,
      hasWebGPU: true,
      sharedMemory: false,
      genWorkers: 1,
      telemetry: false,
      reload: null,
    });
    expect(await appExplicitCap.started).toBe(true);
    expect(appExplicitCap.spec?.generator).toBeUndefined();
    expect(appExplicitCap.spec?.light.kind).toBe('artificial');
    expect(appExplicitCap.spec?.lightSources?.[0]?.kind).toBe('axial-line');
    expect(explicitCapUrls[0]).toContain('ends=caps');
    expect(explicitCapUrls[0]).toContain('generator=ring-v1');
    const explicitKey = ringKey(appExplicitCap.spec as RingSpec);
    const explicitReopenUrl = new URL(explicitCapUrls[0] as string, 'https://arcward.app');
    appExplicitCap.stop();

    const appExplicitReopen = startApp({
      canvas: makeFakeCanvas(),
      message: makeFakeMessage(),
      location: {
        pathname: explicitReopenUrl.pathname,
        search: explicitReopenUrl.search,
        hash: '',
      },
      history: { state: null, replaceState: () => {} },
      workers: factory,
      hasWebGPU: true,
      sharedMemory: false,
      genWorkers: 1,
      telemetry: false,
      reload: null,
    });
    expect(await appExplicitReopen.started).toBe(true);
    expect(appExplicitReopen.spec?.generator).toBeUndefined();
    expect(ringKey(appExplicitReopen.spec as RingSpec)).toBe(explicitKey);
    appExplicitReopen.stop();
  });

  it('keeps the shared key and write proof stable when class atmosphere is off (#6176)', async () => {
    cleanupDom = installNodeDomStubs();
    const boot = async (route: 'w' | 'r', enabled: boolean) => {
      const app = startApp({
        canvas: makeFakeCanvas(),
        message: makeFakeMessage(),
        location: {
          pathname: `/${route}/amber-hollow/ba-bil`,
          search: enabled ? '?class=small' : '?class=small&flags=no-class-atmosphere',
          hash: '',
        },
        history: { state: null, replaceState: () => {} },
        workers: (kind, index) => new FakeWorker(kind, index) as unknown as Worker,
        workerFlags: enabled ? ['class-atmosphere'] : [],
        hasWebGPU: true,
        sharedMemory: false,
        genWorkers: 1,
        telemetry: false,
        reload: null,
      });
      try {
        expect(await app.started).toBe(true);
        return sharedWorldRing(app.spec);
      } finally {
        app.stop();
      }
    };
    const canonical = sharedWorldRing(
      buildRing('amber-hollow', { ringClass: 'small' }, { classAtmosphere: true }).spec,
    );
    expect(canonical).not.toBeNull();
    expect(await boot('w', true)).toEqual(canonical);
    expect(await boot('w', false)).toEqual(canonical);
    expect(await boot('r', false)).not.toEqual(canonical);
  });

  it('defaults bare / and fallback rolls to terrainVersion: 2 while preserving /w/ and ref-* v1 and honouring ?terrainVersion=1|2 (#5950)', async () => {
    cleanupDom = installNodeDomStubs();
    const workers: FakeWorker[] = [];
    const factory: WorkerFactory = (kind, index) => {
      const w = new FakeWorker(kind, index);
      workers.push(w);
      return w as unknown as Worker;
    };

    // 1. Bare `/` new ring roll defaults to terrainVersion: 2 and preserves ?terrainVersion=2 in URL.
    const rootUrls: string[] = [];
    const rootApp = startApp({
      canvas: makeFakeCanvas(),
      message: makeFakeMessage(),
      location: { pathname: '/', search: '', hash: '' },
      history: { state: null, replaceState: (_s, _t, u) => rootUrls.push(String(u)) },
      workers: factory,
      hasWebGPU: true,
      sharedMemory: false,
      genWorkers: 1,
      telemetry: false,
      reload: null,
    });
    expect(await rootApp.started).toBe(true);
    expect(rootApp.spec?.terrainVersion).toBe(2);
    expect(rootUrls[0]).toContain('terrainVersion=2');
    const rootRender = workers.find((w) => w.kind === 'render') as FakeWorker;
    const rootSetRing = rootRender.sent.find(
      (m) => (m as { type?: string }).type === 'setRing',
    ) as {
      spec: { terrainVersion?: number };
    };
    expect(rootSetRing.spec.terrainVersion).toBe(2);
    rootApp.stop();

    // 2. Bare `/?terrainVersion=1` overrides new-ring roll back to v1 cleanly.
    const rootV1Urls: string[] = [];
    const rootV1App = startApp({
      canvas: makeFakeCanvas(),
      message: makeFakeMessage(),
      location: { pathname: '/', search: '?terrainVersion=1', hash: '' },
      history: { state: null, replaceState: (_s, _t, u) => rootV1Urls.push(String(u)) },
      workers: factory,
      hasWebGPU: true,
      sharedMemory: false,
      genWorkers: 1,
      telemetry: false,
      reload: null,
    });
    expect(await rootV1App.started).toBe(true);
    expect(rootV1App.spec?.terrainVersion).toBeUndefined();
    expect(rootV1Urls[0]).toContain('terrainVersion=1');
    rootV1App.stop();

    // 3. Broken-link random fallback rolls terrainVersion: 2.
    const badUrls: string[] = [];
    const badApp = startApp({
      canvas: makeFakeCanvas(),
      message: makeFakeMessage(),
      location: { pathname: '/nonsense/path', search: '', hash: '' },
      history: { state: null, replaceState: (_s, _t, u) => badUrls.push(String(u)) },
      workers: factory,
      hasWebGPU: true,
      sharedMemory: false,
      genWorkers: 1,
      telemetry: false,
      reload: null,
    });
    expect(await badApp.started).toBe(true);
    expect(badApp.spec?.terrainVersion).toBe(2);
    expect(badUrls[0]).toContain('terrainVersion=2');
    badApp.stop();

    // 4. Legacy /w/ shared world preserves bit-exact v1 by default and honours ?terrainVersion=2.
    const sharedUrls: string[] = [];
    const sharedApp = startApp({
      canvas: makeFakeCanvas(),
      message: makeFakeMessage(),
      location: { pathname: '/w/amber-hollow', search: '', hash: '' },
      history: { state: null, replaceState: (_s, _t, u) => sharedUrls.push(String(u)) },
      workers: factory,
      hasWebGPU: true,
      sharedMemory: false,
      genWorkers: 1,
      telemetry: false,
      reload: null,
    });
    expect(await sharedApp.started).toBe(true);
    expect(sharedApp.address.shared).toBe(true);
    expect(workers.filter((w) => w.kind === 'render').at(-1)?.sent).toContainEqual(
      expect.objectContaining({
        type: 'setRing',
        buildCaptureContext: { solo: false, pathname: '/w/amber-hollow' },
      }),
    );
    expect(sharedApp.spec?.terrainVersion).toBeUndefined();
    expect(sharedUrls[0]).toBe('/w/amber-hollow');
    sharedApp.stop();

    const sharedV2Urls: string[] = [];
    const sharedV2App = startApp({
      canvas: makeFakeCanvas(),
      message: makeFakeMessage(),
      location: { pathname: '/w/amber-hollow', search: '?terrainVersion=2', hash: '' },
      history: { state: null, replaceState: (_s, _t, u) => sharedV2Urls.push(String(u)) },
      workers: factory,
      hasWebGPU: true,
      sharedMemory: false,
      genWorkers: 1,
      telemetry: false,
      reload: null,
    });
    expect(await sharedV2App.started).toBe(true);
    expect(sharedV2App.address.shared).toBe(true);
    expect(sharedV2App.spec?.terrainVersion).toBe(2);
    expect(sharedV2Urls[0]).toBe('/w/amber-hollow?terrainVersion=2');
    sharedV2App.stop();

    // 5. ref-* reference views (/r/amber-hollow/basne-gen/...) stay on v1 unless ?terrainVersion=2.
    const refUrls: string[] = [];
    const refApp = startApp({
      canvas: makeFakeCanvas(),
      message: makeFakeMessage(),
      location: {
        pathname: '/r/amber-hollow/basne-gen/158.72,457.728',
        search: '?class=tuned&t=0.268&look=0,9',
        hash: '',
      },
      history: { state: null, replaceState: (_s, _t, u) => refUrls.push(String(u)) },
      workers: factory,
      hasWebGPU: true,
      sharedMemory: false,
      genWorkers: 1,
      telemetry: false,
      reload: null,
    });
    expect(await refApp.started).toBe(true);
    expect(refApp.spec?.terrainVersion).toBeUndefined();
    expect(refUrls[0]).not.toContain('terrainVersion=');
    refApp.stop();

    const refV2Urls: string[] = [];
    const refV2App = startApp({
      canvas: makeFakeCanvas(),
      message: makeFakeMessage(),
      location: {
        pathname: '/r/amber-hollow/basne-gen/158.72,457.728',
        search: '?class=tuned&t=0.268&look=0,9&terrainVersion=2',
        hash: '',
      },
      history: { state: null, replaceState: (_s, _t, u) => refV2Urls.push(String(u)) },
      workers: factory,
      hasWebGPU: true,
      sharedMemory: false,
      genWorkers: 1,
      telemetry: false,
      reload: null,
    });
    expect(await refV2App.started).toBe(true);
    expect(refV2App.spec?.terrainVersion).toBe(2);
    expect(refV2Urls[0]).toContain('terrainVersion=2');
    refV2App.stop();
  });

  it('isolates throwing quality/ring listeners and history.replaceState errors, caps genWorkers, and guards invalid setQuality/updateRing/readAddress inputs', async () => {
    cleanupDom = installNodeDomStubs();
    const workers: FakeWorker[] = [];
    const factory: WorkerFactory = (kind, index) => {
      const w = new FakeWorker(kind, index);
      workers.push(w);
      return w as unknown as Worker;
    };

    const app = startApp({
      canvas: makeFakeCanvas(),
      message: makeFakeMessage(),
      location: { pathname: '/r/amber-hollow/basne-gen', search: '', hash: '' },
      history: {
        state: null,
        replaceState: () => {
          throw new Error('SecurityError: sandboxed history');
        },
      },
      workers: factory,
      hasWebGPU: true,
      sharedMemory: false,
      genWorkers: 500,
      urlSyncMs: Number.NaN,
      telemetry: false,
      reload: null,
    });
    expect(await app.started).toBe(true);
    const genCount = workers.filter((w) => w.kind === 'worldgen').length;
    expect(genCount).toBe(16);

    // Invalid quality value is ignored; throwing listener does not block subsequent quality subscribers.
    let qualitySeen = 0;
    app.onQualityChange(() => {
      throw new Error('quality listener boom');
    });
    app.onQualityChange(() => {
      qualitySeen += 1;
    });
    app.setQuality('invalid-tier' as unknown as 'low');
    expect(app.quality).toBe('high');
    expect(() => app.setQuality('low')).not.toThrow();
    expect(app.quality).toBe('low');
    expect(qualitySeen).toBe(1);

    // Nullish updateRing is ignored; throwing ring listener does not block subsequent subscribers.
    expect(() => app.updateRing?.(null as unknown as never)).not.toThrow();
    let ringSeen = 0;
    app.onRingChange?.(() => {
      throw new Error('ring listener boom');
    });
    app.onRingChange?.(() => {
      ringSeen += 1;
    });
    if (app.spec) {
      expect(() =>
        app.updateRing?.({
          spec: app.spec as NonNullable<typeof app.spec>,
          address: app.address,
          spawn: { ts0: 0, s: 10, u: 0, h: 2 },
          look: [0, 0],
          timeS: 0,
          mode: 'walk',
          fromClass: 'small',
          toClass: 'small',
          keepView: true,
        }),
      ).not.toThrow();
    }
    expect(ringSeen).toBe(1);

    // readAddress tolerates nullish pathname/search/random cleanly.
    const fallbackAddr = readAddress(
      null as unknown as string,
      null as unknown as string,
      null as unknown as () => number,
    );
    expect(typeof fallbackAddr.address.ring).toBe('string');
    expect(fallbackAddr.address.ring.length).toBeGreaterThan(0);

    app.stop();
  });

  it('stopAsync() asks real Worker render workers to stop gracefully and falls back to terminate on timeout', async () => {
    cleanupDom = installNodeDomStubs();
    const origWorker = (globalThis as { Worker?: unknown }).Worker;
    class RealWorkerStub extends FakeWorker {
      override postMessage(msg: unknown): void {
        super.postMessage(msg);
        const stopMsg = msg as { __arcwardRenderStop?: unknown; port?: MessagePort } | null;
        if (stopMsg?.__arcwardRenderStop === true && stopMsg.port) {
          queueMicrotask(() => {
            stopMsg.port?.postMessage(true);
            stopMsg.port?.close();
          });
        }
      }
    }
    Object.defineProperty(globalThis, 'Worker', { value: RealWorkerStub, configurable: true });
    try {
      const workers: FakeWorker[] = [];
      const app = startApp({
        canvas: makeFakeCanvas(),
        message: makeFakeMessage(),
        location: { pathname: '/r/amber-hollow/basne-gen', search: '', hash: '' },
        history: { state: null, replaceState: () => {} },
        workers: (kind, index) => {
          const w = new RealWorkerStub(kind, index);
          workers.push(w);
          return w as unknown as Worker;
        },
        hasWebGPU: true,
        sharedMemory: false,
        genWorkers: 1,
        telemetry: false,
        reload: null,
      });
      await app.started;
      const renderWorker = workers.find((w) => w.kind === 'render');
      const simWorker = workers.find((w) => w.kind === 'sim');
      expect(renderWorker?.terminated).toBe(false);

      await app.stopAsync?.();
      expect(simWorker?.terminated).toBe(true);
      expect(
        renderWorker?.sent.some(
          (m) => (m as { __arcwardRenderStop?: unknown }).__arcwardRenderStop === true,
        ),
      ).toBe(true);
      expect(renderWorker?.terminated).toBe(true);
    } finally {
      if (origWorker === undefined) {
        delete (globalThis as { Worker?: unknown }).Worker;
      } else {
        Object.defineProperty(globalThis, 'Worker', { value: origWorker, configurable: true });
      }
    }
  });

  it('hydrates saved non-default camera FOV from arcward.options.v1 on boot and forwards clamped live setFov() updates to simWorker (#4857)', async () => {
    cleanupDom = installNodeDomStubs();
    const store = new Map<string, string>([
      ['arcward.options.v1', JSON.stringify({ version: 1, fovDeg: 94 })],
    ]);
    const origLs = globalThis.localStorage;
    Object.defineProperty(globalThis, 'localStorage', {
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => store.set(k, v),
        removeItem: (k: string) => store.delete(k),
      },
      configurable: true,
    });
    try {
      const workers: FakeWorker[] = [];
      const app = startApp({
        canvas: makeFakeCanvas(),
        message: makeFakeMessage(),
        location: { pathname: '/r/amber-hollow/basne-gen', search: '', hash: '' },
        history: { state: null, replaceState: () => {} },
        workers: (kind, index) => {
          const w = new FakeWorker(kind, index);
          workers.push(w);
          return w as unknown as Worker;
        },
        hasWebGPU: true,
        sharedMemory: false,
        genWorkers: 1,
        telemetry: false,
        reload: null,
      });
      await app.started;
      const simWorker = workers.find((w) => w.kind === 'sim');
      expect(app.fovDeg).toBe(94);
      const fovMsgs = () =>
        (simWorker?.sent ?? []).filter(
          (m) =>
            typeof m === 'object' &&
            m !== null &&
            (m as { __arcwardCameraFov?: unknown }).__arcwardCameraFov === true,
        ) as Array<{ __arcwardCameraFov: true; fovDeg: number }>;

      expect(fovMsgs()).toEqual([{ __arcwardCameraFov: true, fovDeg: 94 }]);

      // Live updates clamp into [50, 110] and ignore NaN.
      app.setFov?.(Number.NaN);
      expect(app.fovDeg).toBe(94);
      app.setFov?.(20);
      expect(app.fovDeg).toBe(50);
      app.setFov?.(180);
      expect(app.fovDeg).toBe(110);
      app.setFov?.(80);
      expect(app.fovDeg).toBe(80);
      expect(fovMsgs().map((m) => m.fovDeg)).toEqual([94, 50, 110, 80]);
      app.stop();

      // Default (unset) storage boots at 80 deg without posting a redundant FOV message.
      store.clear();
      const workers2: FakeWorker[] = [];
      const app2 = startApp({
        canvas: makeFakeCanvas(),
        message: makeFakeMessage(),
        location: { pathname: '/r/amber-hollow/basne-gen', search: '', hash: '' },
        history: { state: null, replaceState: () => {} },
        workers: (kind, index) => {
          const w = new FakeWorker(kind, index);
          workers2.push(w);
          return w as unknown as Worker;
        },
        hasWebGPU: true,
        sharedMemory: false,
        genWorkers: 1,
        telemetry: false,
        reload: null,
      });
      await app2.started;
      const sim2 = workers2.find((w) => w.kind === 'sim');
      expect(app2.fovDeg).toBe(80);
      expect(
        (sim2?.sent ?? []).some(
          (m) =>
            typeof m === 'object' &&
            m !== null &&
            (m as { __arcwardCameraFov?: unknown }).__arcwardCameraFov === true,
        ),
      ).toBe(false);
      app2.stop();
    } finally {
      Object.defineProperty(globalThis, 'localStorage', { value: origLs, configurable: true });
    }
  });

  it('treats post-loss adapter recreate failure as device-lost with a Reload to recover control (#5315)', async () => {
    cleanupDom = installNodeDomStubs();
    const appended: unknown[] = [];
    const clickListeners: Array<() => void> = [];
    const fakeBtn = {
      type: '',
      dataset: {} as Record<string, string>,
      textContent: '',
      style: {} as Record<string, string>,
      addEventListener(type: string, fn: () => void) {
        if (type === 'click') clickListeners.push(fn);
      },
    };
    const message = {
      textContent: '',
      dataset: {} as Record<string, string>,
      hidden: true,
      ownerDocument: {
        createElement(tag: string) {
          expect(tag).toBe('button');
          return fakeBtn;
        },
      },
      append(...nodes: unknown[]) {
        appended.push(...nodes);
      },
    } as unknown as HTMLElement;

    const workersList: FakeWorker[] = [];
    let reloadCalls = 0;
    const app = startApp({
      canvas: makeFakeCanvas(),
      message,
      location: { pathname: '/r/amber-hollow/basne-gen', search: '', hash: '' },
      history: { state: null, replaceState: () => {} },
      workers: (kind, index) => {
        const w = new FakeWorker(kind, index);
        workersList.push(w);
        return w as unknown as Worker;
      },
      hasWebGPU: true,
      sharedMemory: false,
      genWorkers: 1,
      telemetry: false,
      reload: () => {
        reloadCalls++;
      },
    });
    try {
      await app.started;
      const renderW = workersList.find((w) => w.kind === 'render');
      const events = vi.spyOn(obs, 'event');
      renderW?.dispatch('message', {
        data: {
          v: 1,
          type: 'fatal',
          reason: 'GPU device could not be recreated: no WebGPU adapter',
        },
      });
      await new Promise((r) => setTimeout(r, 0));
      expect(message.hidden).toBe(false);
      expect(message.dataset.kind).toBe('error');
      expect(message.textContent).toMatch(/^The renderer stopped:/);
      expect(events).toHaveBeenCalledWith('render.fatal', {
        category: 'device-lost',
        reason: 'device-lost',
      });
      expect(appended).toContain(fakeBtn);
      expect(fakeBtn.dataset.action).toBe('reload-recover');
      expect(fakeBtn.textContent).toBe('Reload to recover');
      expect(clickListeners).toHaveLength(1);
      clickListeners[0]?.();
      expect(reloadCalls).toBe(1);
      renderW?.dispatch('message', {
        data: { v: 1, type: 'fatal', reason: 'private unknown driver details' },
      });
      expect(events).toHaveBeenCalledWith('render.fatal', { category: 'other', reason: 'other' });
    } finally {
      app.stop();
    }
  });
});
