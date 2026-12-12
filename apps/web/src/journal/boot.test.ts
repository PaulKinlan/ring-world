import type { RingPos, RingSpec } from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { FieldJournalLog, type FieldJournalSnapshot } from '@arcward/sim';
import {
  FIELD_JOURNAL_EVENT,
  FIELD_JOURNAL_ROW_NOTE_EVENT,
  type FieldJournalPanelDetail,
  type FieldJournalRowNoteDetail,
} from '@arcward/ui';
import { describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import {
  attachFieldJournal,
  parseSafeJournalOrigin,
  safeFieldJournalDeltaS,
  shouldIgnoreJournalHotkey,
  wrapFieldJournalAbsS,
} from './boot.ts';
import { FIELD_JOURNAL_ENTRY_NOTE_EVENT, type FieldJournalEntryNoteDetail } from './note-event.ts';
import type { FieldJournalStore } from './store.ts';

function makeFakeDoc() {
  const listeners = new Map<string, Set<(ev: Event) => void>>();
  const dispatched: FieldJournalPanelDetail[] = [];
  let activeElement: unknown = null;
  const doc = {
    get activeElement() {
      return activeElement;
    },
    set activeElement(v: unknown) {
      activeElement = v;
    },
    addEventListener(type: string, fn: (ev: Event) => void) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: (ev: Event) => void) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev: Event) {
      if (ev.type === FIELD_JOURNAL_EVENT) {
        dispatched.push((ev as CustomEvent<FieldJournalPanelDetail>).detail);
      }
      for (const fn of [...(listeners.get(ev.type) ?? [])]) fn(ev);
      return true;
    },
    querySelector() {
      return null;
    },
    dispatched,
  };
  return doc;
}

function makeFakeApp(spec: RingSpec) {
  const simHandlers = new Map<string, Set<(msg: unknown) => void>>();
  const ringHandlers = new Set<(next: unknown) => void>();
  let liveView: { pos: RingPos; look: readonly [number, number] } | null = null;

  const app = {
    spec,
    address: { ring: spec.name, overrides: {}, flags: ['field-journal'] },
    readLiveView() {
      return liveView;
    },
    readCurrentView() {
      return liveView;
    },
    sim: {
      on(type: string, fn: (msg: unknown) => void) {
        let set = simHandlers.get(type);
        if (!set) {
          set = new Set();
          simHandlers.set(type, set);
        }
        set.add(fn);
        return () => {
          set?.delete(fn);
        };
      },
      send() {},
    },
    onRingChange(fn: (next: unknown) => void) {
      ringHandlers.add(fn);
      return () => {
        throw new Error('ring change disposer failed');
      };
    },
    emitSim(type: string, msg: unknown) {
      for (const fn of [...(simHandlers.get(type) ?? [])]) fn(msg);
    },
    emitRingChange(next: unknown) {
      for (const fn of [...ringHandlers]) fn(next);
    },
    setLiveView(v: { pos: RingPos; look: readonly [number, number] } | null) {
      liveView = v;
    },
  };
  return app;
}

describe('apps/web/src/journal/boot hardening (#1939)', () => {
  it('replays pre-load travelDistanceM & entries on snapshot import without duplicating on null load, and handles sim-time rewind & non-finite poses', async () => {
    const spec = ringSpecFromName('amber-reach', presets.small).spec;
    const rk = new FieldJournalLog('tmp' as never, spec.circumferenceM);
    expect(rk.summary().totalEntries).toBe(0);

    // Pre-seed persisted snapshot with 1 entry and 100 m travel distance.
    let resolveLoad!: (snap: FieldJournalSnapshot | null) => void;
    const loadP = new Promise<FieldJournalSnapshot | null>((r) => {
      resolveLoad = r;
    });
    const scheduledSaves: Array<{ ringKey: string; snap: FieldJournalSnapshot | null }> = [];
    let loadedRingKey = '';

    const fakeStore: FieldJournalStore = {
      backend: 'memory',
      load(key) {
        loadedRingKey = key;
        return loadP;
      },
      async save() {
        return true;
      },
      scheduleSave(key, getSnapshot) {
        scheduledSaves.push({ ringKey: key, snap: getSnapshot() });
      },
      async flush() {},
      dispose() {},
    };

    const doc = makeFakeDoc();
    const app = makeFakeApp(spec);
    const ctrl = attachFieldJournal(app as unknown as App, {
      doc: doc as unknown as Document,
      store: fakeStore,
      provinceIdAt: () => 7,
    });

    // Move 40 m while hydration is still in flight.
    app.emitSim('view', {
      pos: { ts0: 0, s: 0, u: 0, h: 10 },
      look: [0, 0],
      timeS: 10,
    });
    app.emitSim('view', {
      pos: { ts0: 0, s: 40, u: 0, h: 10 },
      look: [0, 0],
      timeS: 12,
    });

    // Non-finite view/discovery messages must be ignored cleanly without poisoning state.
    app.emitSim('view', {
      pos: { ts0: Number.NaN, s: 0, u: 0, h: 10 },
      look: [0, 0],
      timeS: 14,
    });
    app.emitSim('discovery', {
      entry: { pos: { ts0: 0, s: Number.POSITIVE_INFINITY, u: 0, h: 10 } },
    });

    // Resolve persisted snapshot (100 m travel + 1 entry).
    const persisted = new FieldJournalLog(loadedRingKey as never, spec.circumferenceM);
    persisted.addTravelDistanceM(100);
    persisted.recordEntry({
      kind: 'postcard',
      pos: { ts0: 1, s: 5, u: 0, h: 12 },
      tags: ['vista'],
      glyph: null,
      pinned: false,
      simTimeS: 5,
    });
    resolveLoad(persisted.exportSnapshot());
    await vi.waitFor(
      () => {
        expect(
          doc.dispatched[doc.dispatched.length - 1]?.summary?.totalEntries,
        ).toBeGreaterThanOrEqual(2);
      },
      { interval: 1, timeout: 5_000 },
    );

    const latest = doc.dispatched[doc.dispatched.length - 1];
    expect(latest?.summary?.distanceTraveledM).toBeCloseTo(140, 3);
    expect(scheduledSaves.length).toBeGreaterThanOrEqual(1);

    // Backward sim-time rewind must NOT suppress subsequent survey logging.
    app.setLiveView({ pos: { ts0: 0, s: 40, u: 0, h: 10 }, look: [0, 0] });
    app.emitSim('survey', { kind: 'ground', distanceM: 50, water: false, artificial: false });
    const countAfterFirst = doc.dispatched[doc.dispatched.length - 1]?.summary?.totalEntries ?? 0;
    app.emitSim('view', {
      pos: { ts0: 0, s: 40, u: 0, h: 10 },
      look: [0, 0],
      timeS: 2,
    });
    app.emitSim('survey', { kind: 'ground', distanceM: 50, water: false, artificial: false });
    const countAfterRewind = doc.dispatched[doc.dispatched.length - 1]?.summary?.totalEntries ?? 0;
    expect(countAfterRewind).toBe(countAfterFirst + 1);

    // Malformed onRingChange without spec must not throw.
    expect(() => app.emitRingChange({})).not.toThrow();

    // Throwing disposer in stop() must not prevent final { active: false } dispatch.
    expect(() => ctrl.stop()).not.toThrow();
    expect(doc.dispatched[doc.dispatched.length - 1]?.active).toBe(false);
  });

  it('recovers cleanly when store.load() rejects and ignores KeyJ when doc.activeElement is editable (#1939)', async () => {
    const spec = ringSpecFromName('amber-reach', presets.small).spec;
    const doc = makeFakeDoc();
    doc.activeElement = { tagName: 'INPUT', type: 'text', isContentEditable: false };
    expect(
      shouldIgnoreJournalHotkey(
        {
          defaultPrevented: false,
          repeat: false,
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          shiftKey: false,
          target: null,
        },
        doc as unknown as Document,
      ),
    ).toBe(true);

    const savedKeys: string[] = [];
    const rejectingStore: FieldJournalStore = {
      backend: 'memory',
      async load() {
        throw new Error('storage read failed');
      },
      async save() {
        return true;
      },
      scheduleSave(k) {
        savedKeys.push(k);
      },
      async flush() {},
      dispose() {},
    };

    const app = makeFakeApp(spec);
    const ctrl = attachFieldJournal(app as unknown as App, {
      doc: doc as unknown as Document,
      store: rejectingStore,
      provinceIdAt: () => -1,
    });

    // After rejected load() (no snapshot imported), hydrating clears without duplicating pre-load entries.
    app.setLiveView({ pos: { ts0: 0, s: 0, u: 0, h: 10 }, look: [0, 0] });
    app.emitSim('survey', { kind: 'ground', distanceM: 25, water: false, artificial: false });
    await Promise.resolve();
    await new Promise<void>((r) => queueMicrotask(r));
    await vi.waitFor(
      () => {
        const afterLoad = doc.dispatched[doc.dispatched.length - 1];
        expect(afterLoad?.summary?.totalEntries).toBe(1);
      },
      { interval: 1, timeout: 5_000 },
    );

    app.emitSim('view', { pos: { ts0: 0, s: 0, u: 0, h: 10 }, look: [0, 0], timeS: 1 });
    app.emitSim('view', { pos: { ts0: 0, s: 30, u: 0, h: 10 }, look: [0, 0], timeS: 2 });
    expect(savedKeys.length).toBeGreaterThanOrEqual(1);

    ctrl.stop();
  });

  it('guards isComposing, composedPath, aria-modal, throwing querySelector/readLiveView/copyText, and array actions', async () => {
    const spec = ringSpecFromName('amber-reach', presets.small).spec;
    const doc = makeFakeDoc();
    expect(
      shouldIgnoreJournalHotkey(
        {
          defaultPrevented: false,
          repeat: false,
          isComposing: true,
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          shiftKey: false,
          target: null,
        },
        doc as unknown as Document,
      ),
    ).toBe(true);
    expect(
      shouldIgnoreJournalHotkey(
        {
          defaultPrevented: false,
          repeat: false,
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          shiftKey: false,
          target: null,
          composedPath: () => [{ tagName: 'INPUT', type: 'text', isContentEditable: false }],
        },
        doc as unknown as Document,
      ),
    ).toBe(true);
    expect(
      shouldIgnoreJournalHotkey(
        {
          defaultPrevented: false,
          repeat: false,
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          shiftKey: false,
          target: null,
        },
        {
          querySelector: (sel: string) =>
            sel.includes('[aria-modal="true"]:not([hidden])') ? ({} as Element) : null,
        },
      ),
    ).toBe(true);
    expect(
      shouldIgnoreJournalHotkey(
        {
          defaultPrevented: false,
          repeat: false,
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          shiftKey: false,
          target: null,
        },
        {
          querySelector: () => {
            throw new Error('querySelector boom');
          },
        },
      ),
    ).toBe(false);

    const app = makeFakeApp(spec);
    app.readLiveView = () => {
      throw new Error('live boom');
    };
    const ctrl = attachFieldJournal(app as unknown as App, {
      doc: doc as unknown as Document,
      provinceIdAt: () => -1,
      copyText: () => {
        throw new Error('sync clipboard boom');
      },
    });
    expect(() =>
      doc.dispatchEvent(new CustomEvent('arcward:field-journal-action', { detail: [] })),
    ).not.toThrow();
    ctrl.stop();
  });

  it('sanitizes journal origin, wraps extreme ts0/s without overflow, and guards deep composedPath & prototype action detail', () => {
    expect(parseSafeJournalOrigin('https://arcward.app/ring')).toBe('https://arcward.app');
    expect(parseSafeJournalOrigin('http://localhost:5173')).toBe('http://localhost:5173');
    expect(parseSafeJournalOrigin('javascript:alert(1)')).toBe('https://arcward.app');
    expect(parseSafeJournalOrigin('https://arcward.app\u0000')).toBe('https://arcward.app');
    expect(parseSafeJournalOrigin('https://arcward.app\u0085')).toBe('https://arcward.app');

    const circM = 1_048_576;
    const hugeA: RingPos = { ts0: 1e305, s: 1e308, u: 0, h: 10 };
    const hugeB: RingPos = { ts0: -1e305, s: -1e308, u: 0, h: 10 };
    expect(Number.isFinite(wrapFieldJournalAbsS(hugeA, circM))).toBe(true);
    expect(Number.isFinite(safeFieldJournalDeltaS(hugeA, hugeB, circM))).toBe(true);

    expect(
      shouldIgnoreJournalHotkey(
        {
          defaultPrevented: false,
          repeat: false,
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          shiftKey: false,
          target: null,
          composedPath: () => [{ tagName: 'SPAN' }, { tagName: 'INPUT', type: 'text' }],
        },
        {} as unknown as Document,
      ),
    ).toBe(true);
    expect(
      shouldIgnoreJournalHotkey(
        {
          defaultPrevented: false,
          repeat: false,
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          shiftKey: false,
          target: null,
        },
        {
          body: { classList: { contains: (c: string) => c === 'aw-clean' } },
        } as unknown as Document,
      ),
    ).toBe(true);

    const { spec } = ringSpecFromName('amber-hollow', presets.small);
    const doc = makeFakeDoc();
    const app = makeFakeApp(spec);
    let savedSnap: FieldJournalSnapshot | null = null;
    const captureStore: FieldJournalStore = {
      backend: 'memory',
      load: async () => null,
      save: async () => true,
      scheduleSave: (_key, snapshotFn) => {
        savedSnap = snapshotFn();
      },
      flush: async () => {},
      dispose: () => {},
    };
    const ctrl = attachFieldJournal(app as unknown as App, {
      doc: doc as unknown as Document,
      origin: 'javascript:alert(1)',
      provinceIdAt: () => -1,
      store: captureStore,
    });
    const before = doc.dispatched.length;
    const protoDetail = Object.create({ action: 'log-entry', kind: 'postcard' });
    doc.dispatchEvent(new CustomEvent('arcward:field-journal-action', { detail: protoDetail }));
    expect(doc.dispatched.length).toBe(before);

    // Earned `lap` and `journey` (like `province`) cannot be faked via manual `log-entry` action (#4964, #5115).
    app.setLiveView({ pos: { ts0: 0, s: 10, u: 0, h: 10 }, look: [0, 0] });
    for (const earnedKind of ['lap', 'journey']) {
      doc.dispatchEvent(
        new CustomEvent('arcward:field-journal-action', {
          detail: { action: 'log-entry', kind: earnedKind, tags: [], glyph: null, pinned: true },
        }),
      );
      const latest = doc.dispatched.at(-1);
      expect(latest?.status).toEqual({ kind: 'error', text: 'Choose a valid journal entry kind.' });
      expect(latest?.entries ?? []).toHaveLength(0);
    }

    // Inherited fields or invalid lap lengths on `record-lap` / `record-journey` are rejected (#5164).
    const inheritedLap = Object.create({
      action: 'record-lap',
      lapLengthM: 20_480,
      pos: { ts0: 0, s: 10, u: 0, h: 10 },
    });
    doc.dispatchEvent(new CustomEvent('arcward:field-journal-action', { detail: inheritedLap }));
    expect(doc.dispatched.at(-1)?.entries ?? []).toHaveLength(0);

    doc.dispatchEvent(
      new CustomEvent('arcward:field-journal-action', {
        detail: { action: 'record-lap', lapLengthM: -5 },
      }),
    );
    expect(doc.dispatched.at(-1)?.status).toEqual({
      kind: 'error',
      text: 'Wait for a valid lap length.',
    });
    expect(doc.dispatched.at(-1)?.entries ?? []).toHaveLength(0);

    // Earned `record-lap` and `record-journey` actions record pinned entries with exact data (#5164).
    doc.dispatchEvent(
      new CustomEvent('arcward:field-journal-action', {
        detail: {
          action: 'record-lap',
          lapLengthM: 20_480,
          pos: { ts0: 1, s: 32, u: 0, h: 4 },
          simTimeS: 900,
        },
      }),
    );
    doc.dispatchEvent(
      new CustomEvent('arcward:field-journal-action', {
        detail: {
          action: 'record-journey',
          pos: { ts0: 2, s: 16, u: -120, h: 18 },
          simTimeS: 1200,
        },
      }),
    );
    const afterEarned = doc.dispatched.at(-1);
    expect(afterEarned?.entries).toHaveLength(2);
    expect(afterEarned?.entries?.[0]).toMatchObject({
      kind: 'journey',
      pinned: true,
      tags: [],
      simTimeS: 1200,
    });
    expect(afterEarned?.entries?.[1]).toMatchObject({
      kind: 'lap',
      pinned: true,
      tags: [],
      simTimeS: 900,
    });
    const saved = savedSnap as FieldJournalSnapshot | null;
    expect(saved?.entries.find((e) => e.kind === 'lap')?.distanceM).toBe(20_480);
    expect(saved?.entries.find((e) => e.kind === 'journey')?.distanceM).toBe(0);
    ctrl.stop();
  });

  it('bridges FIELD_JOURNAL_ROW_NOTE_EVENT to FIELD_JOURNAL_ENTRY_NOTE_EVENT without persisting note text (#5061)', () => {
    const { spec } = ringSpecFromName('amber-hollow', presets.small);
    const doc = makeFakeDoc();
    const app = makeFakeApp(spec);
    let savedSnap: FieldJournalSnapshot | null = null;
    const captureStore: FieldJournalStore = {
      backend: 'memory',
      load: async () => null,
      save: async () => true,
      scheduleSave: (_key, snapshotFn) => {
        savedSnap = snapshotFn();
      },
      flush: async () => {},
      dispose: () => {},
    };
    const ctrl = attachFieldJournal(app as unknown as App, {
      doc: doc as unknown as Document,
      provinceIdAt: () => 2,
      store: captureStore,
    });

    app.emitSim('view', {
      pos: { ts0: 1, s: 180, u: -24, h: 16 },
      look: [0.4, -0.15],
      timeS: 420,
    });
    doc.dispatchEvent(
      new CustomEvent('arcward:field-journal-action', {
        detail: { action: 'log-entry', kind: 'postcard', tags: [], glyph: null, pinned: false },
      }),
    );

    const photoEntry = doc.dispatched.at(-1)?.entries?.find((e) => e.kind === 'postcard');
    if (!photoEntry) throw new Error('expected postcard entry');
    expect(photoEntry.note).toBeUndefined();
    expect(
      Object.hasOwn(
        (savedSnap as FieldJournalSnapshot | null)?.entries.find((e) => e.kind === 'postcard') ??
          {},
        'note',
      ),
    ).toBe(false);

    const seenTargets: FieldJournalEntryNoteDetail['entry'][] = [];
    const onEntryNote = (ev: Event): void => {
      const d = (ev as CustomEvent<FieldJournalEntryNoteDetail>).detail;
      seenTargets.push(d.entry);
      d.text = 'Regenerated postcard note at twilight.';
    };
    doc.addEventListener(FIELD_JOURNAL_ENTRY_NOTE_EVENT, onEntryNote);

    const rowDetail: FieldJournalRowNoteDetail = { entry: photoEntry, text: '' };
    doc.dispatchEvent(
      new CustomEvent<FieldJournalRowNoteDetail>(FIELD_JOURNAL_ROW_NOTE_EVENT, {
        detail: rowDetail,
      }),
    );
    expect(rowDetail.text).toBe('Regenerated postcard note at twilight.');
    expect(seenTargets).toHaveLength(1);
    expect(seenTargets[0]).toMatchObject({
      id: photoEntry.id,
      kind: 'postcard',
      pos: { ts0: 3, s: 52, u: -24, h: 16 },
      look: [0.4, -0.15],
      simTimeS: 420,
    });

    // After stop(), row-note bridge is detached.
    ctrl.stop();
    const afterStop: FieldJournalRowNoteDetail = { entry: photoEntry, text: '' };
    doc.dispatchEvent(
      new CustomEvent<FieldJournalRowNoteDetail>(FIELD_JOURNAL_ROW_NOTE_EVENT, {
        detail: afterStop,
      }),
    );
    expect(afterStop.text).toBe('');
  });
});
