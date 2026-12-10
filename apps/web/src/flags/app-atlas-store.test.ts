import type { AtlasSnapshot, MainToSim, SimToMain } from '@arcward/core';
import { ringKey } from '@arcward/ringspec';
import { Channel } from '@arcward/transport';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import { type AtlasSimLink, attachAtlasStore, bindAtlasChannel } from '../atlas-store/boot.ts';
import type { AtlasStore } from '../atlas-store/store.ts';
import { buildRing } from '../world.ts';
import flag from './app-atlas-store.ts';

// Flush lazy flag import() calls before Vitest tears down this worker (#4662, #4723).
afterEach(async () => {
  await vi.dynamicImportSettled();
});

function makeSnapshot(rk: string, sectorsVisited = 1): AtlasSnapshot {
  return {
    ringKey: rk,
    sectorsVisited,
    entries: [],
    waypoints: [],
  };
}

function makeFakeStore(loaded: AtlasSnapshot | null): {
  store: AtlasStore;
  saved: AtlasSnapshot[];
} {
  const saved: AtlasSnapshot[] = [];
  const store: AtlasStore = {
    async load() {
      return loaded;
    },
    save(snapshot) {
      saved.push(snapshot);
    },
    async rings() {
      return [];
    },
    async flush() {},
    dispose() {},
  };
  return { store, saved };
}

describe('app-atlas-store synchronous early listener (#576)', () => {
  it('registers the atlas handler synchronously so initial sim snapshots raise no Channel error', async () => {
    const { spec } = buildRing('amber-hollow', { ringClass: 'small' });
    const rk = ringKey(spec);
    const { port1, port2 } = new MessageChannel();
    const errors: unknown[] = [];
    const mainSim = new Channel<SimToMain, MainToSim>(port1, {
      onError: (err) => errors.push(err),
    });
    const workerSim = new Channel<MainToSim, SimToMain>(port2);
    const receivedFromMain: MainToSim[] = [];
    workerSim.on('loadAtlas', (msg) => receivedFromMain.push(msg));

    const app = { spec, sim: mainSim } as unknown as App;
    const dispose = flag.apply?.(app);
    // Emit immediately after synchronous apply(), before the lazy import of boot.ts resolves.
    workerSim.send({ v: 1, type: 'atlas', snapshot: makeSnapshot(rk, 2) });

    await vi.waitFor(() => {
      expect(receivedFromMain).toHaveLength(1);
    });
    expect(errors).toEqual([]);
    expect(receivedFromMain[0]).toEqual({ v: 1, type: 'loadAtlas', snapshot: null });

    dispose?.();
    mainSim.close();
    workerSim.close();
  });

  it('unsubscribes immediately if disposed before the dynamic import settles', async () => {
    const { spec } = buildRing('amber-hollow', { ringClass: 'small' });
    const listeners = new Set<(msg: Extract<SimToMain, { type: 'atlas' }>) => void>();
    const send = vi.fn();
    const sim = {
      on: (_type: 'atlas', fn: (msg: Extract<SimToMain, { type: 'atlas' }>) => void) => {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
      send,
    };
    const dispose = flag.apply?.({ spec, sim } as unknown as App);
    expect(listeners.size).toBe(1);
    dispose?.();
    expect(listeners.size).toBe(0);

    await import('../atlas-store/boot.ts');
    for (let i = 0; i < 6; i++) await Promise.resolve();
    expect(listeners.size).toBe(0);
    expect(send).not.toHaveBeenCalled();
  });

  it('hands off pre-import initialSnapshot only when ringKey matches and storage was empty and unrejected', async () => {
    const sent: Array<AtlasSnapshot | null> = [];
    const link: AtlasSimLink = {
      onAtlas: () => () => {},
      sendLoadAtlas: (s) => sent.push(s),
    };
    const initial = makeSnapshot('ring-a', 3);

    // Empty unrejected store -> flushes pre-import buffered snapshot.
    const empty = makeFakeStore(null);
    const b1 = bindAtlasChannel(link, 'ring-a', empty.store, { initialSnapshot: initial });
    await b1.ready;
    expect(empty.saved).toEqual([initial]);
    b1.stop();

    // Existing stored record -> discards pre-import snapshot so stored data is not clobbered.
    const stored = makeSnapshot('ring-a', 9);
    const populated = makeFakeStore(stored);
    const b2 = bindAtlasChannel(link, 'ring-a', populated.store, { initialSnapshot: initial });
    await b2.ready;
    expect(populated.saved).toEqual([]);
    b2.stop();

    // Rejected corrupt/future record -> discards pre-import snapshot to keep record intact.
    const rejected = makeFakeStore(null);
    const b3 = bindAtlasChannel(link, 'ring-a', rejected.store, {
      wasRejected: () => true,
      initialSnapshot: initial,
    });
    await b3.ready;
    expect(rejected.saved).toEqual([]);
    b3.stop();

    // Different ringKey -> ignored cleanly.
    const other = makeFakeStore(null);
    const b4 = bindAtlasChannel(link, 'ring-b', other.store, { initialSnapshot: initial });
    await b4.ready;
    expect(other.saved).toEqual([]);
    b4.stop();
  });

  it('rebinds attachAtlasStore on app.onRingChange so swapped rings load and save cleanly (#898)', async () => {
    const { spec: smallSpec } = buildRing('amber-hollow', { ringClass: 'small' });
    const { spec: bishopSpec } = buildRing('amber-hollow', { ringClass: 'bishop' });
    const { port1, port2 } = new MessageChannel();
    const mainSim = new Channel<SimToMain, MainToSim>(port1);
    const workerSim = new Channel<MainToSim, SimToMain>(port2);
    const loadMessages: MainToSim[] = [];
    workerSim.on('loadAtlas', (msg) => loadMessages.push(msg));

    const ringListeners = new Set<(next: AppRingUpdate) => void>();
    const app: Pick<App, 'spec' | 'sim' | 'onRingChange'> = {
      spec: smallSpec,
      sim: mainSim,
      onRingChange(listener) {
        ringListeners.add(listener);
        return () => ringListeners.delete(listener);
      },
    };

    const detach = attachAtlasStore(app, { indexedDB: null, eventTarget: null });
    await vi.waitFor(() => {
      expect(loadMessages).toHaveLength(1);
    });
    expect(ringListeners.size).toBe(1);

    // Trigger live ring swap -> attachAtlasStore must rebind and dispatch a fresh loadAtlas for bishopSpec.
    const update = { spec: bishopSpec } as unknown as AppRingUpdate;
    for (const fn of ringListeners) fn(update);

    await vi.waitFor(() => {
      expect(loadMessages).toHaveLength(2);
    });
    expect(loadMessages[1]).toEqual({ v: 1, type: 'loadAtlas', snapshot: null });

    detach();
    expect(ringListeners.size).toBe(0);
    mainSim.close();
    workerSim.close();
  });
});
