import { emptyViewState, type ViewState } from '@arcward/core';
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
import { attachSignalCairns } from './boot.ts';
import type { CairnStore } from './store.ts';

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
});
