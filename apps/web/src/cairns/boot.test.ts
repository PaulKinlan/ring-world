import {
  emptyViewState,
  type RenderPass,
  type RingPos,
  type ViewState,
  type WorkerScope,
} from '@arcward/core';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { type CairnSnapshot, DEFAULT_FOV_RAD, RingCairnLog } from '@arcward/sim';
import {
  SIGNAL_CAIRNS_ACTION_EVENT,
  SIGNAL_CAIRNS_EVENT,
  SIGNAL_CAIRNS_READY_EVENT,
  type SignalCairnsPanelDetail,
} from '@arcward/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import signalCairnsFlag from '../flags/signal-cairns.ts';
import { attachSignalCairns, shouldIgnoreCairnHotkey } from './boot.ts';
import { attachSignalCairnsRenderBridge, type SignalCairnRenderInput } from './render-bridge.ts';
import { type CairnStore, createCairnStore } from './store.ts';

// Flush lazy flag import() calls before Vitest tears down this worker (#4662, #4723).
afterEach(async () => {
  await vi.dynamicImportSettled();
});

class FakeDoc extends EventTarget {
  querySelector(): null {
    return null;
  }
}

class FakeWin extends EventTarget {
  readonly location: { search: string; origin: string };
  constructor(search: string) {
    super();
    this.location = { search, origin: 'https://arcward.test' };
  }
}

describe('cairns boot integration (#959)', () => {
  const g = globalThis as { document?: unknown; window?: unknown };
  const origDoc = g.document;
  const origWin = g.window;

  afterEach(() => {
    g.document = origDoc;
    g.window = origWin;
  });

  it('preserves ?cairn= from configure(opts) after location.search drops it, replays on READY, and clears arrival on ring swap', async () => {
    const doc = new FakeDoc();
    const win = new FakeWin('?flags=signal-cairns');
    g.document = doc;
    g.window = win;

    const events: Array<{
      active?: boolean;
      arrivalPreview?: { kind: string; label: string } | null;
      readView?: ((out: ViewState) => boolean) | null;
    }> = [];
    doc.addEventListener(SIGNAL_CAIRNS_EVENT, (ev) => {
      events.push((ev as CustomEvent).detail);
    });

    const ringListeners = new Set<(next: AppRingUpdate) => void>();
    const spec = ringSpecFromName('amber-hollow').spec;
    const app = {
      spec,
      address: {
        ring: 'amber-hollow',
        sector: 'basne-gen',
        x: 0,
        y: 0,
        overrides: {},
        flags: ['signal-cairns'],
      },
      readLiveView: () => null,
      onRingChange: (fn: (next: AppRingUpdate) => void) => {
        ringListeners.add(fn);
        return () => ringListeners.delete(fn);
      },
      sim: {
        on: () => () => {},
      },
    } as unknown as App;

    // 1. configure() runs before startApp() replaceState strips ?cairn= from window.location.search.
    signalCairnsFlag.configure?.({
      location: { search: '?flags=signal-cairns&cairn=beacon.0000' } as Location,
    } as never);

    const stop = signalCairnsFlag.apply?.(app);
    expect(typeof stop).toBe('function');

    try {
      await vi.waitFor(() => {
        expect(events.length).toBeGreaterThanOrEqual(1);
      });
      expect(events.at(-1)).toMatchObject({
        active: true,
        arrivalPreview: { kind: 'beacon' },
      });

      // 2. Late UI mount dispatches SIGNAL_CAIRNS_READY_EVENT and receives an immediate replay
      // including the standalone readView callback (#988).
      const beforeReady = events.length;
      doc.dispatchEvent(new CustomEvent(SIGNAL_CAIRNS_READY_EVENT));
      expect(events.length).toBeGreaterThan(beforeReady);
      expect(events.at(-1)?.arrivalPreview?.kind).toBe('beacon');
      const replayReadView = events.at(-1)?.readView;
      expect(typeof replayReadView).toBe('function');

      // 3. Hot-swapping rings clears the stale arrival banner cleanly and populates fallback pose.
      const swapSpec = ringSpecFromName('bishop').spec;
      for (const listener of ringListeners) {
        listener({
          spec: swapSpec,
          address: {
            ring: 'bishop',
            overrides: {},
            flags: ['signal-cairns'],
          },
          spawn: { ts0: 0, s: 0, u: 0, h: 2 },
          look: [0.3, -0.1],
          timeS: 0,
          mode: 'walk',
          fromClass: 'great',
          toClass: 'bishop',
          keepView: false,
        });
      }
      await vi.waitFor(() => {
        expect(events.at(-1)?.arrivalPreview ?? null).toBeNull();
      });

      const viewOut = emptyViewState();
      expect(replayReadView?.(viewOut)).toBe(true);
      expect(viewOut.h).toBe(2);
      expect(viewOut.yaw).toBeCloseTo(0.3, 6);
      expect(viewOut.pitch).toBeCloseTo(-0.1, 6);
      expect(viewOut.fovRad).toBe(DEFAULT_FOV_RAD);

      stop?.();
      expect(events.at(-1)?.active).toBe(false);
      expect(events.at(-1)?.readView).toBeNull();
      expect(replayReadView?.(viewOut)).toBe(false);
    } finally {
      stop?.();
    }
  });

  it('merges pre-load cairn placements instead of clobbering them when async store.load resolves and guards NaN live.tick (#1898)', async () => {
    const doc = new FakeDoc();
    const win = new FakeWin('?flags=signal-cairns');
    const spec = ringSpecFromName('amber-hollow', { ringClass: 'small' }).spec;
    const key = ringKey(spec);

    const persistedLog = new RingCairnLog(key);
    persistedLog.applyPlace(
      { ts0: 2, s: 10, u: 0, h: 10 },
      'beacon',
      { direction: 'spinward', subject: 'water', distance: '200m', glyph: 'wave' },
      100,
      spec.circumferenceM,
      'local',
    );
    const persistedSnap = persistedLog.exportSnapshot();

    let resolveLoad!: (snap: CairnSnapshot | null) => void;
    const savedSnaps: CairnSnapshot[] = [];
    const slowStore: CairnStore = {
      load: () =>
        new Promise<CairnSnapshot | null>((r) => {
          resolveLoad = r;
        }),
      save: (snap) => savedSnaps.push(snap),
      flush: async () => {},
      backend: () => 'memory',
      dispose: () => {},
    };

    const events: SignalCairnsPanelDetail[] = [];
    doc.addEventListener(SIGNAL_CAIRNS_EVENT, (ev) => {
      events.push((ev as CustomEvent<SignalCairnsPanelDetail>).detail);
    });

    const app = {
      spec,
      address: { ring: spec.name, overrides: {}, flags: ['signal-cairns'] },
      // Non-finite live.tick must not poison lastSimTick / cooldown validation.
      readLiveView: () => ({
        tick: Number.NaN,
        pos: { ts0: 5, s: 20, u: 0, h: 10 },
        look: [0, 0] as const,
      }),
      readCurrentView: () => null,
      onRingChange: () => () => {},
      exitPointerLock: () => {},
      sim: { on: () => () => {}, send: () => {} },
    } as unknown as App;

    const ctrl = attachSignalCairns(app, {
      doc: doc as unknown as Document,
      win: win as unknown as Window,
      store: slowStore,
      initialSpawnAnchor: { ts0: 0, s: 0, u: 0, h: 10 },
    });

    // Place a cairn BEFORE slowStore.load() resolves.
    doc.dispatchEvent(
      new CustomEvent(SIGNAL_CAIRNS_ACTION_EVENT, {
        detail: {
          type: 'place',
          kind: 'trail',
          phrase: { direction: 'spinward', subject: 'cascade', distance: '1km', glyph: 'arch' },
        },
      }),
    );
    expect(events.at(-1)?.counts?.trail).toBe(1);

    // Now async persisted load completes — BOTH persisted beacon and newly placed trail cairn survive!
    resolveLoad(persistedSnap);
    await ctrl.ready;
    expect(events.at(-1)?.counts?.beacon).toBe(1);
    expect(events.at(-1)?.counts?.trail).toBe(1);
    expect(savedSnaps.at(-1)?.cairns).toHaveLength(2);
    ctrl.stop();
  });

  it('streams placed/removed/recharged cairns over MessagePort with terrain grounding, ring isolation, and reduced-motion sync (#1868)', async () => {
    const doc = new FakeDoc() as FakeDoc & {
      documentElement: { classList: { contains: () => boolean }; dataset: Record<string, string> };
    };
    doc.documentElement = { classList: { contains: () => false }, dataset: {} };

    const mqListeners = new Set<(ev: MediaQueryListEvent) => void>();
    let mqMatches = false;
    const win = new FakeWin('?flags=signal-cairns') as FakeWin & {
      matchMedia: (query: string) => MediaQueryList;
    };
    win.matchMedia = () =>
      ({
        get matches() {
          return mqMatches;
        },
        addEventListener: (_type: string, cb: (ev: MediaQueryListEvent) => void) => {
          mqListeners.add(cb);
        },
        removeEventListener: (_type: string, cb: (ev: MediaQueryListEvent) => void) => {
          mqListeners.delete(cb);
        },
      }) as unknown as MediaQueryList;

    const specA = ringSpecFromName('amber-reach', { ringClass: 'ringlet' }).spec;
    const specB = ringSpecFromName('cobalt-arch', { ringClass: 'ringlet' }).spec;

    const scope = new EventTarget();
    const hooks = attachSignalCairnsRenderBridge(scope as unknown as WorkerScope, {});
    const receivedBatches: Array<readonly SignalCairnRenderInput[]> = [];
    const reducedStates: boolean[] = [];
    const pass: RenderPass & {
      setCairns(items: readonly SignalCairnRenderInput[]): void;
      setActive(active: boolean): void;
      setReducedMotion(reduced: boolean): void;
    } = {
      name: 'signal-cairns',
      order: 328,
      async init() {},
      setRing() {},
      encode() {},
      destroy() {},
      setCairns(items) {
        receivedBatches.push(items);
      },
      setActive() {},
      setReducedMotion(reduced) {
        reducedStates.push(reduced);
      },
    };
    hooks.onRing?.(specA);
    hooks.onPasses?.([pass], specA);

    const ch = new MessageChannel();
    scope.dispatchEvent(
      new MessageEvent('message', {
        data: { __arcwardSignalCairnsPort: true, port: ch.port2 },
      }),
    );

    const viewListeners = new Set<(m: never) => void>();
    const ringListeners = new Set<(next: AppRingUpdate) => void>();
    const spawnPos: RingPos = { ts0: 0, s: 0, u: 0, h: 12 };
    let currentPos: RingPos = { ts0: 0, s: 60, u: 5, h: 14.2 };
    let currentTimeS = 10;

    const app = {
      spec: specA,
      address: { ring: specA.name, overrides: { ringClass: 'ringlet' }, flags: ['signal-cairns'] },
      readLiveView: () => ({ tick: Math.floor(currentTimeS * 60), pos: currentPos, look: [0, 0] }),
      readCurrentView: () => ({
        pos: currentPos,
        look: [0, 0] as [number, number],
        timeS: currentTimeS,
        mode: 'walk' as const,
      }),
      onRingChange: (fn: (next: AppRingUpdate) => void) => {
        ringListeners.add(fn);
        return () => ringListeners.delete(fn);
      },
      exitPointerLock: () => {},
      sim: {
        on: (type: string, fn: (m: never) => void) => {
          if (type === 'view') {
            viewListeners.add(fn);
            return () => viewListeners.delete(fn);
          }
          return () => {};
        },
        send: () => {},
      },
    } as unknown as App;

    const store = createCairnStore({
      debounceMs: 0,
      getOpfsRoot: null,
      indexedDB: null,
      eventTarget: null,
    });
    const ctrl = attachSignalCairns(app, {
      doc: doc as unknown as Document,
      win: win as unknown as Window,
      store,
      initialSpawnAnchor: spawnPos,
      renderPort: ch.port1,
      getGroundHeightM: (_spec, pos) => 10 + pos.u * 0.2,
    });

    try {
      await ctrl.ready;
      await vi.waitFor(() => {
        expect(receivedBatches.length).toBeGreaterThanOrEqual(2);
      });
      expect(receivedBatches.at(-1)).toEqual([]);

      // Place a Trail Cairn -> render receives kind='cairn' snapped to terrain ground (11 m) with charge=1.
      doc.dispatchEvent(
        new CustomEvent(SIGNAL_CAIRNS_ACTION_EVENT, {
          detail: {
            type: 'place',
            kind: 'trail',
            phrase: {
              direction: 'spinward',
              subject: 'overlook',
              distance: '200m',
              glyph: 'compass',
            },
          },
        }),
      );
      await vi.waitFor(() => {
        expect(receivedBatches.at(-1)).toHaveLength(1);
      });
      const firstCairn = receivedBatches.at(-1)?.[0];
      expect(firstCairn).toMatchObject({
        kind: 'cairn',
        pos: { ts0: 0, s: 60, u: 5, h: 11 },
        charge: 1,
        patina: 0,
        scale: 1,
      });

      // Also place a Signal Beacon -> render receives kind='beacon' with scale=1.15.
      doc.dispatchEvent(
        new CustomEvent(SIGNAL_CAIRNS_ACTION_EVENT, {
          detail: {
            type: 'place',
            kind: 'beacon',
            phrase: {
              direction: 'here',
              subject: 'water',
              distance: 'near',
              glyph: 'wave',
            },
          },
        }),
      );
      await vi.waitFor(() => {
        expect(receivedBatches.at(-1)).toHaveLength(2);
      });
      const placedBeacon = receivedBatches.at(-1)?.find((item) => item.kind === 'beacon');
      expect(placedBeacon).toMatchObject({
        kind: 'beacon',
        pos: { ts0: 0, s: 60, u: 5, h: 11 },
        charge: 1,
        patina: 0,
        scale: 1.15,
      });

      // Toggle prefers-reduced-motion dynamically -> setReducedMotion(true) pushed immediately.
      mqMatches = true;
      for (const listener of mqListeners) {
        listener({ matches: true } as MediaQueryListEvent);
      }
      await vi.waitFor(() => {
        expect(reducedStates.at(-1)).toBe(true);
      });

      // Simulate time passing (> 40,000 s -> weathered) and proximity recharge within 8 m.
      const farPos: RingPos = { ts0: 0, s: 200, u: 5, h: 14.2 };
      currentPos = farPos;
      currentTimeS = 43_210;
      for (const cb of viewListeners) {
        cb({
          v: 1,
          type: 'view',
          pos: farPos,
          look: [0, 0],
          timeS: currentTimeS,
          mode: 'walk',
        } as never);
      }
      await vi.waitFor(() => {
        expect(receivedBatches.at(-1)?.[0]?.patina ?? 0).toBeGreaterThan(0.4);
      });
      expect(receivedBatches.at(-1)?.[0]?.charge).toBeLessThan(0.8);

      // Walk back within CAIRN_RECHARGE_RADIUS_M -> recharges patina back to 0, charge back to 1.
      const nearPos: RingPos = { ts0: 0, s: 61, u: 5, h: 14.2 };
      currentPos = nearPos;
      currentTimeS = 43_220;
      for (const cb of viewListeners) {
        cb({
          v: 1,
          type: 'view',
          pos: nearPos,
          look: [0, 0],
          timeS: currentTimeS,
          mode: 'walk',
        } as never);
      }
      await vi.waitFor(() => {
        expect(receivedBatches.at(-1)?.[0]?.patina).toBe(0);
      });
      expect(receivedBatches.at(-1)?.[0]?.charge).toBe(1);
      expect(receivedBatches.at(-1)?.[0]).toMatchObject({ ownedByLocal: true });

      // Remove cairn -> clears that cairn immediately while leaving remaining beacon intact.
      const placedId = firstCairn?.id;
      expect(typeof placedId).toBe('string');
      if (placedId) {
        doc.dispatchEvent(
          new CustomEvent(SIGNAL_CAIRNS_ACTION_EVENT, {
            detail: { type: 'remove', id: placedId },
          }),
        );
        await vi.waitFor(() => {
          expect(receivedBatches.at(-1)).toHaveLength(1);
        });
        expect(receivedBatches.at(-1)?.[0]?.kind).toBe('beacon');
      }

      // Switch ring -> clears previous ring cleanly.
      hooks.onRing?.(specB);
      for (const listener of ringListeners) {
        listener({
          spec: specB,
          address: {
            ring: specB.name,
            overrides: { ringClass: 'ringlet' },
            flags: ['signal-cairns'],
          },
          spawn: { ts0: 0, s: 0, u: 0, h: 2 },
          look: [0, 0],
          timeS: 0,
          mode: 'walk',
          fromClass: 'ringlet',
          toClass: 'ringlet',
          keepView: false,
        });
      }
      await vi.waitFor(() => {
        expect(receivedBatches.at(-1)).toEqual([]);
      });

      ctrl.stop();
      await vi.waitFor(() => {
        expect(receivedBatches.at(-1)).toEqual([]);
      });
    } finally {
      ctrl.stop();
      store.dispose();
      ch.port2.close();
    }
  });

  it('guards KeyB hotkey (isComposing, Shadow DOM composedPath, :not([hidden]) modal) and isolates stop() throws', async () => {
    const cleanDoc = {
      activeElement: null,
      documentElement: { classList: { contains: () => false } },
      querySelector: (selector: string) => {
        if (selector.includes(':not([hidden])')) return null;
        return null;
      },
    } as unknown as Document;

    // isComposing blocks KeyB; valid event passes.
    expect(
      shouldIgnoreCairnHotkey({ isComposing: true } as unknown as KeyboardEvent, cleanDoc),
    ).toBe(true);
    expect(
      shouldIgnoreCairnHotkey(
        {
          isComposing: false,
          composedPath: () => [{ tagName: 'INPUT', type: 'text' }],
          target: { tagName: 'CANVAS' },
        } as unknown as KeyboardEvent,
        cleanDoc,
      ),
    ).toBe(true);
    expect(
      shouldIgnoreCairnHotkey(
        {
          isComposing: false,
          composedPath: () => [{ tagName: 'CANVAS' }],
          target: { tagName: 'CANVAS' },
        } as unknown as KeyboardEvent,
        cleanDoc,
      ),
    ).toBe(false);

    // Hidden aria-modal element must NOT block KeyB; visible aria-modal DOES block KeyB.
    const visibleModalDoc = {
      ...cleanDoc,
      querySelector: (sel: string) =>
        sel.includes('[aria-modal="true"]:not([hidden])') ? {} : null,
    } as unknown as Document;
    expect(
      shouldIgnoreCairnHotkey({ isComposing: false } as unknown as KeyboardEvent, visibleModalDoc),
    ).toBe(true);

    // Throwing offView / sender.clear / removeEventListener during stop() must still close owned renderPort, clear listeners, dispatch inactive panel event, and flush store once.
    const specA = ringSpecFromName('amber-reach', { ringClass: 'ringlet' }).spec;
    const renderSender = {
      send: vi.fn(),
      setReducedMotion: vi.fn(),
      clear: vi.fn(() => {
        throw new Error('clear failed');
      }),
      close: vi.fn(),
    };
    const flushSpy = vi.fn(async () => {});
    const store = {
      load: async () => null,
      save: () => {},
      flush: flushSpy,
      backend: () => 'memory' as const,
      dispose: () => {},
    };
    const doc = new FakeDoc();
    const dispatched: SignalCairnsPanelDetail[] = [];
    doc.addEventListener(SIGNAL_CAIRNS_EVENT, (ev) => {
      dispatched.push((ev as CustomEvent<SignalCairnsPanelDetail>).detail);
    });
    const win = new EventTarget();
    const app = {
      spec: specA,
      address: { ring: specA.name, overrides: { ringClass: 'ringlet' }, flags: ['signal-cairns'] },
      readLiveView: () => null,
      readCurrentView: () => null,
      onRingChange: () => () => {
        throw new Error('offRingChange failed');
      },
      exitPointerLock: () => {},
      sim: {
        on: () => () => {
          throw new Error('offView failed');
        },
        send: () => {},
      },
    } as unknown as App;

    const ctrl = attachSignalCairns(app, {
      doc: doc as unknown as Document,
      win: win as unknown as Window,
      store,
      renderSender,
    });
    await ctrl.ready;
    expect(() => ctrl.stop()).not.toThrow();
    expect(() => ctrl.stop()).not.toThrow();
    await vi.waitFor(() => {
      expect(renderSender.clear).toHaveBeenCalledTimes(1);
      expect(flushSpy).toHaveBeenCalledTimes(1);
    });
    expect(dispatched.at(-1)?.active).toBe(false);

    // Owned renderPort whose postMessage throws on clear() still reaches close() during stop().
    const closePortSpy = vi.fn();
    const throwingPort = {
      postMessage: vi.fn(() => {
        throw new Error('port closed');
      }),
      close: closePortSpy,
    } as unknown as MessagePort;
    const ctrlPort = attachSignalCairns(app, {
      doc: new FakeDoc() as unknown as Document,
      win: new EventTarget() as unknown as Window,
      store,
      renderPort: throwingPort,
    });
    await ctrlPort.ready;
    expect(() => ctrlPort.stop()).not.toThrow();
    expect(closePortSpy).toHaveBeenCalledTimes(1);
  });

  it('guards body.aw-clean hotkey, prototype-spoofed / non-finite track actions, a11y prototypes, and preserves /w/ shared permalinks', async () => {
    const cleanBodyDoc = {
      activeElement: null,
      documentElement: { classList: { contains: () => false } },
      body: { classList: { contains: (c: string) => c === 'aw-clean' } },
      querySelector: () => null,
    } as unknown as Document;
    expect(
      shouldIgnoreCairnHotkey({ isComposing: false } as unknown as KeyboardEvent, cleanBodyDoc),
    ).toBe(true);

    const spec = ringSpecFromName('amber-reach', { ringClass: 'ringlet' }).spec;
    const sent: unknown[] = [];
    const dispatched: SignalCairnsPanelDetail[] = [];
    const doc = new FakeDoc();
    doc.addEventListener(SIGNAL_CAIRNS_EVENT, (ev) => {
      dispatched.push((ev as CustomEvent<SignalCairnsPanelDetail>).detail);
    });
    const win = new EventTarget();
    const store = {
      load: async () => null,
      save: () => {},
      flush: async () => {},
      backend: () => 'memory' as const,
      dispose: () => {},
    };
    const renderSender = {
      send: vi.fn(),
      setReducedMotion: vi.fn(),
      clear: vi.fn(),
      close: vi.fn(),
    };
    const app = {
      spec,
      address: {
        ring: spec.name,
        overrides: { ringClass: 'ringlet' },
        flags: ['signal-cairns'],
        shared: true,
      },
      readLiveView: () => ({
        tick: 1200,
        pos: { ts0: 20, s: 12, u: 80, h: 12 },
        look: [0, 0] as [number, number],
      }),
      readCurrentView: () => null,
      onRingChange: () => () => {},
      exitPointerLock: () => {},
      sim: {
        on: () => () => {},
        send: (m: unknown) => sent.push(m),
      },
    } as unknown as App;

    const ctrl = attachSignalCairns(app, {
      doc: doc as unknown as Document,
      win: win as unknown as Window,
      origin: 'https://arcward.app',
      store,
      renderSender,
      initialSpawnAnchor: { ts0: 0, s: 0, u: 0, h: 12 },
    });
    await ctrl.ready;

    // Prototype-spoofed & non-finite track actions must NOT forward malformed setWaypoint commands
    doc.dispatchEvent(
      new CustomEvent(SIGNAL_CAIRNS_ACTION_EVENT, {
        detail: Object.create({
          type: 'track',
          pos: { ts0: 1, s: 2, u: 3, h: 4 },
          label: 'spoof',
        }),
      }),
    );
    doc.dispatchEvent(
      new CustomEvent(SIGNAL_CAIRNS_ACTION_EVENT, {
        detail: {
          type: 'track',
          pos: { ts0: Number.NaN, s: 2, u: 3, h: 4 },
          label: 'bad-pos',
        },
      }),
    );
    doc.dispatchEvent(
      new CustomEvent(SIGNAL_CAIRNS_ACTION_EVENT, {
        detail: {
          type: 'track',
          pos: Object.create({ ts0: 1, s: 2, u: 3, h: 4 }),
          label: 'proto-pos',
        },
      }),
    );
    expect(sent).toHaveLength(0);

    // Valid track action forwards cleanly
    doc.dispatchEvent(
      new CustomEvent(SIGNAL_CAIRNS_ACTION_EVENT, {
        detail: {
          type: 'track',
          pos: { ts0: 5, s: 10, u: 20, h: 3 },
          label: '  Ridge Beacon  ',
        },
      }),
    );
    expect(sent).toHaveLength(1);
    expect((sent[0] as { label: string }).label).toBe('Ridge Beacon');

    // Valid place on shared /w/ world emits /w/ permalink
    doc.dispatchEvent(
      new CustomEvent(SIGNAL_CAIRNS_ACTION_EVENT, {
        detail: {
          type: 'place',
          kind: 'trail',
          phrase: { direction: 'spinward', subject: 'cascade', distance: '1km', glyph: 'arch' },
        },
      }),
    );
    const latest = dispatched.at(-1);
    expect(latest?.cairns?.[0]?.permalink).toMatch(/^https:\/\/arcward\.app\/w\/amber-reach\//);

    // Prototype-inherited a11y reducedMotion preference is ignored cleanly
    doc.dispatchEvent(
      new CustomEvent('arcward:a11y-settings', {
        detail: Object.create({ preferences: { reducedMotion: true } }),
      }),
    );
    expect(renderSender.setReducedMotion).not.toHaveBeenCalledWith(true);

    ctrl.stop();
  });

  it('marks standalone and existing lap cairns with kind: "lap" without mutating RingCairnLog (#4981)', async () => {
    const specA = ringSpecFromName('lap-arch-a', { ringClass: 'ringlet' }).spec;
    const specB = ringSpecFromName('lap-arch-b', { ringClass: 'ringlet' }).spec;
    const doc = new FakeDoc();
    const win = new EventTarget();
    const dispatched: SignalCairnsPanelDetail[] = [];
    doc.addEventListener(SIGNAL_CAIRNS_EVENT, (ev) => {
      dispatched.push((ev as CustomEvent<SignalCairnsPanelDetail>).detail);
    });
    const ringListeners: Array<(next: AppRingUpdate) => void> = [];
    const renderSender = {
      send: vi.fn(),
      setReducedMotion: vi.fn(),
      clear: vi.fn(),
      close: vi.fn(),
    };
    const store = {
      load: async () => null,
      save: vi.fn(),
      flush: async () => {},
      backend: () => 'memory' as const,
      dispose: () => {},
    };
    const app = {
      spec: specA,
      address: { ring: specA.name, overrides: { ringClass: 'ringlet' }, flags: ['signal-cairns'] },
      readLiveView: () => ({
        tick: 1200,
        pos: { ts0: 20, s: 12, u: 80, h: 12 },
        look: [0, 0] as [number, number],
      }),
      readCurrentView: () => null,
      onRingChange: (fn: (next: AppRingUpdate) => void) => {
        ringListeners.push(fn);
        return () => {
          const i = ringListeners.indexOf(fn);
          if (i >= 0) ringListeners.splice(i, 1);
        };
      },
      exitPointerLock: () => {},
      sim: {
        on: () => () => {},
        send: () => {},
      },
    } as unknown as App;

    const ctrl = attachSignalCairns(app, {
      doc: doc as unknown as Document,
      win: win as unknown as Window,
      store,
      renderSender,
      getGroundHeightM: () => 4.5,
      initialSpawnAnchor: { ts0: 0, s: 0, u: 0, h: 12 },
    });
    await ctrl.ready;
    renderSender.send.mockClear();
    const eventsBefore = dispatched.length;

    // Prototype-spoofed / non-finite setLapCairn payloads are ignored.
    doc.dispatchEvent(
      new CustomEvent(SIGNAL_CAIRNS_ACTION_EVENT, {
        detail: Object.create({
          type: 'setLapCairn',
          id: 'spoof',
          pos: { ts0: 0, s: 10, u: 0, h: 2 },
        }),
      }),
    );
    doc.dispatchEvent(
      new CustomEvent(SIGNAL_CAIRNS_ACTION_EVENT, {
        detail: { type: 'setLapCairn', id: 'bad-pos', pos: { ts0: Number.NaN, s: 0, u: 0, h: 0 } },
      }),
    );
    expect(renderSender.send).not.toHaveBeenCalled();

    // 1. Standalone lap cairn renders as kind: 'lap' at resolved ground height without polluting RingCairnLog.
    const lapPos: RingPos = { ts0: 0, s: 15, u: 2, h: 6.2 };
    doc.dispatchEvent(
      new CustomEvent(SIGNAL_CAIRNS_ACTION_EVENT, {
        detail: { type: 'setLapCairn', id: 'lap-cairn-0-1', pos: lapPos },
      }),
    );
    expect(renderSender.send).toHaveBeenCalledTimes(1);
    expect(renderSender.send.mock.calls.at(-1)?.[1]).toEqual([
      {
        id: 'lap-cairn-0-1',
        kind: 'lap',
        pos: { ts0: 0, s: 15, u: 2, h: 4.5 },
        charge: 1,
        scale: 1.25,
        patina: 0,
      },
    ]);
    // Zero RingCairnLog saves and zero redundant UI panel republishes.
    expect(store.save).not.toHaveBeenCalled();
    expect(dispatched.length).toBe(eventsBefore);

    // Identical duplicate setLapCairn is an idempotent no-op.
    doc.dispatchEvent(
      new CustomEvent(SIGNAL_CAIRNS_ACTION_EVENT, {
        detail: { type: 'setLapCairn', id: 'lap-cairn-0-1', pos: { ...lapPos } },
      }),
    );
    expect(renderSender.send).toHaveBeenCalledTimes(1);

    // 2. Place a real trail cairn, then promote it in-place to kind: 'lap' with zero duplicates.
    doc.dispatchEvent(
      new CustomEvent(SIGNAL_CAIRNS_ACTION_EVENT, {
        detail: {
          type: 'place',
          kind: 'trail',
          phrase: { direction: 'here', subject: 'overlook', distance: 'near', glyph: 'arch' },
        },
      }),
    );
    const placedId = dispatched.at(-1)?.cairns?.[0]?.id;
    expect(placedId).toBeTruthy();
    doc.dispatchEvent(
      new CustomEvent(SIGNAL_CAIRNS_ACTION_EVENT, {
        detail: { type: 'setLapCairn', id: placedId, pos: { ts0: 20, s: 12, u: 80, h: 12 } },
      }),
    );
    const promotedItems = renderSender.send.mock.calls.at(-1)?.[1] as SignalCairnRenderInput[];
    expect(promotedItems).toHaveLength(1);
    expect(promotedItems[0]?.id).toBe(placedId);
    expect(promotedItems[0]?.kind).toBe('lap');

    // 3. clearLapCairn reverts the stored cairn back to its ordinary 'cairn' kind without deleting it.
    doc.dispatchEvent(
      new CustomEvent(SIGNAL_CAIRNS_ACTION_EVENT, {
        detail: { type: 'clearLapCairn' },
      }),
    );
    const revertedItems = renderSender.send.mock.calls.at(-1)?.[1] as SignalCairnRenderInput[];
    expect(revertedItems).toHaveLength(1);
    expect(revertedItems[0]?.id).toBe(placedId);
    expect(revertedItems[0]?.kind).toBe('cairn');

    // 4. Ring change clears any active lap cairn cleanly.
    doc.dispatchEvent(
      new CustomEvent(SIGNAL_CAIRNS_ACTION_EVENT, {
        detail: { type: 'setLapCairn', id: 'lap-ring-a', pos: lapPos },
      }),
    );
    renderSender.send.mockClear();
    for (const fn of ringListeners) {
      fn({
        spec: specB,
        spawn: { ts0: 0, s: 0, u: 0, h: 2 },
        look: [0, 0],
        timeS: 0,
      } as unknown as AppRingUpdate);
    }
    await vi.waitFor(() => expect(renderSender.send).toHaveBeenCalled());
    expect(renderSender.send.mock.calls.at(-1)?.[1]).toEqual([]);

    ctrl.stop();
  });
});
