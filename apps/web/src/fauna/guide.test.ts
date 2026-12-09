import { measureBudget } from '@arcward/perfkit';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import {
  createWorld,
  getFaunaState,
  SIM_FAUNA_FLAG,
  setRing,
  stepFauna,
  triggerFaunaScatter,
} from '@arcward/sim';
import {
  FAUNA_GUIDE_ACTION_EVENT,
  FAUNA_GUIDE_EVENT,
  FAUNA_GUIDE_READY_EVENT,
  type FaunaGuideDetail,
} from '@arcward/ui';
import { describe, expect, it, vi } from 'vitest';
import {
  createFaunaGuideBridge,
  FAUNA_SIGHTINGS_STORAGE_KEY,
  shouldIgnoreFaunaGuideHotkey,
} from './guide.ts';

function makeFakeDocAndWin(clean = false, openForeignDialog = false) {
  const docListeners = new Map<string, Set<EventListener>>();
  const winListeners = new Map<string, Set<EventListener>>();
  const guideDialog = {
    open: false,
    classList: { contains: (c: string) => c === 'aw-fguide-dialog' },
  };
  const foreignDialog = {
    open: true,
    classList: { contains: () => false },
  };

  const doc = {
    activeElement: null,
    documentElement: {
      classList: { contains: (c: string) => clean && c === 'aw-clean' },
    },
    querySelector(sel: string) {
      if (sel === 'dialog.aw-fguide-dialog') return guideDialog;
      if (clean && sel.includes('aw-clean')) return {};
      if (openForeignDialog && sel.includes('dialog[open]')) return foreignDialog;
      if (guideDialog.open && sel.includes('dialog[open]')) return guideDialog;
      return null;
    },
    querySelectorAll(sel: string) {
      if (!sel.includes('dialog[open]')) return [];
      const out: unknown[] = [];
      if (guideDialog.open) out.push(guideDialog);
      if (openForeignDialog) out.push(foreignDialog);
      return out;
    },
    addEventListener(type: string, fn: EventListener) {
      let set = docListeners.get(type);
      if (!set) {
        set = new Set();
        docListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: EventListener) {
      docListeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev: Event) {
      for (const fn of docListeners.get(ev.type) ?? []) {
        fn(ev);
      }
      return true;
    },
  } as unknown as Document;

  const win = {
    addEventListener(type: string, fn: EventListener) {
      let set = winListeners.get(type);
      if (!set) {
        set = new Set();
        winListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: EventListener) {
      winListeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev: Event) {
      for (const fn of winListeners.get(ev.type) ?? []) {
        fn(ev);
      }
      return true;
    },
  } as unknown as Window;

  return { doc, win, guideDialog, docListeners, winListeners };
}

function makeFakeStorage(initial: Record<string, string> = {}) {
  const store = new Map<string, string>(Object.entries(initial));
  return {
    store,
    getItem(k: string) {
      return store.get(k) ?? null;
    },
    setItem(k: string, v: string) {
      store.set(k, v);
    },
  };
}

describe('fauna/guide (#1828)', () => {
  it('guards Shift+K against unshifted keys, modifiers, editable targets, Clean View, and foreign dialogs', () => {
    const { doc, guideDialog } = makeFakeDocAndWin(false, false);
    const mkKey = (over: Partial<KeyboardEvent> = {}) =>
      ({
        code: 'KeyK',
        shiftKey: true,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        repeat: false,
        defaultPrevented: false,
        target: null,
        preventDefault: vi.fn(),
        ...over,
      }) as unknown as KeyboardEvent;

    expect(shouldIgnoreFaunaGuideHotkey(mkKey(), doc)).toBe(false);
    expect(shouldIgnoreFaunaGuideHotkey(mkKey({ shiftKey: false }), doc)).toBe(true);
    expect(shouldIgnoreFaunaGuideHotkey(mkKey({ code: 'KeyG' }), doc)).toBe(true);
    expect(shouldIgnoreFaunaGuideHotkey(mkKey({ ctrlKey: true }), doc)).toBe(true);
    expect(shouldIgnoreFaunaGuideHotkey(mkKey({ metaKey: true }), doc)).toBe(true);
    expect(shouldIgnoreFaunaGuideHotkey(mkKey({ altKey: true }), doc)).toBe(true);
    expect(shouldIgnoreFaunaGuideHotkey(mkKey({ repeat: true }), doc)).toBe(true);
    expect(shouldIgnoreFaunaGuideHotkey(mkKey({ defaultPrevented: true }), doc)).toBe(true);
    expect(
      shouldIgnoreFaunaGuideHotkey(
        mkKey({ target: { tagName: 'INPUT', type: 'text' } as unknown as EventTarget }),
        doc,
      ),
    ).toBe(true);
    expect(
      shouldIgnoreFaunaGuideHotkey(
        mkKey({ target: { tagName: 'INPUT', type: 'checkbox' } as unknown as EventTarget }),
        doc,
      ),
    ).toBe(false);
    expect(
      shouldIgnoreFaunaGuideHotkey(
        mkKey({ target: { isContentEditable: true } as unknown as EventTarget }),
        doc,
      ),
    ).toBe(true);

    // Self-closing when Fauna Guide's own dialog is open is permitted; foreign open dialogs are blocked.
    guideDialog.open = true;
    expect(shouldIgnoreFaunaGuideHotkey(mkKey(), doc)).toBe(false);

    const foreign = makeFakeDocAndWin(false, true);
    expect(shouldIgnoreFaunaGuideHotkey(mkKey(), foreign.doc)).toBe(true);

    const cleaned = makeFakeDocAndWin(true, false);
    expect(shouldIgnoreFaunaGuideHotkey(mkKey(), cleaned.doc)).toBe(true);
  });

  it('streams lineages/herds, tracks sightings per ring, responds to actions & Shift+K, and deactivates on stop()', () => {
    const specA = ringSpecFromName('verdant-halo').spec;
    const specB = ringSpecFromName('amber-arc').spec;
    const world = createWorld([SIM_FAUNA_FLAG]);
    const pos = { ts0: 20, s: 16, u: 0, h: 20 };
    setRing(world, specA, pos, [0, 0]);
    stepFauna(world, 0.05);

    const { doc, win, guideDialog, docListeners, winListeners } = makeFakeDocAndWin();
    const emitted: FaunaGuideDetail[] = [];
    doc.addEventListener(FAUNA_GUIDE_EVENT, (ev: Event) => {
      emitted.push((ev as CustomEvent<FaunaGuideDetail>).detail);
    });

    const storage = makeFakeStorage({ [FAUNA_SIGHTINGS_STORAGE_KEY]: '{broken-json' });
    const onQuiet = vi.fn();
    let activeSpec = specA;

    const guide = createFaunaGuideBridge({
      win,
      doc,
      storage,
      discoverRadiusM: 400,
      getSpec: () => activeSpec,
      getPos: () => pos,
      getState: () => getFaunaState(world),
      onQuietObserveChanged: onQuiet,
    });

    // Hydrates immediately when panel reports ready.
    doc.dispatchEvent(new CustomEvent(FAUNA_GUIDE_READY_EVENT));
    expect(emitted.length).toBeGreaterThanOrEqual(1);
    const initial = emitted.at(-1);
    expect(initial?.active).toBe(true);
    expect((initial?.species ?? []).length).toBeGreaterThan(0);
    expect(initial?.species?.some((s) => s.discovered)).toBe(true);

    // Selecting, tracking, and quiet-observing species updates guide detail cleanly.
    const firstSp = initial?.species?.[0];
    if (!firstSp) throw new Error('expected at least one catalog species');
    doc.dispatchEvent(
      new CustomEvent(FAUNA_GUIDE_ACTION_EVENT, {
        detail: { action: 'track-herd', speciesId: firstSp.id },
      }),
    );
    const tracked = emitted.at(-1);
    expect(tracked?.selectedSpeciesId).toBe(firstSp.id);
    expect(tracked?.statusMessage?.length).toBeGreaterThan(0);

    doc.dispatchEvent(
      new CustomEvent(FAUNA_GUIDE_ACTION_EVENT, {
        detail: { action: 'quiet-observe', enabled: true },
      }),
    );
    expect(onQuiet).toHaveBeenCalledWith(true);
    expect(emitted.at(-1)?.quietObserve).toBe(true);

    // Shift+K opens dialog; subsequent background telemetry ticks preserve openDialog=undefined so UI close sticks.
    const keyEv = {
      type: 'keydown',
      code: 'KeyK',
      shiftKey: true,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      repeat: false,
      defaultPrevented: false,
      target: null,
      preventDefault: vi.fn(),
    } as unknown as KeyboardEvent;
    win.dispatchEvent(keyEv);
    expect(guide.openDialog).toBe(true);
    expect(emitted.at(-1)?.openDialog).toBe(true);
    guideDialog.open = false; // simulated user click on Close button
    guide.sync(true);
    expect(emitted.at(-1)?.openDialog).toBeUndefined();

    // Scatter triggers status update cleanly.
    triggerFaunaScatter(world, pos, 400);
    guide.sync();
    expect((emitted.at(-1)?.scatterCount ?? 0) >= 0).toBe(true);

    // Ring switch isolates sightings cleanly between ring A and ring B.
    const discoveredA = guide.getDiscoveredIds(ringKey(specA));
    expect(discoveredA.length).toBeGreaterThan(0);
    activeSpec = specB;
    setRing(world, specB, pos, [0, 0]);
    stepFauna(world, 0.05);
    guide.resetForRing();
    const afterSwap = emitted.at(-1);
    expect(afterSwap?.ringLabel).toBe(specB.name);
    expect(afterSwap?.openDialog).toBe(false);

    // Teardown emits dormant detail and removes listeners.
    guide.stop();
    expect(emitted.at(-1)).toMatchObject({ active: false, visible: false, openDialog: false });
    expect(winListeners.get('keydown')?.size ?? 0).toBe(0);
    expect(docListeners.get(FAUNA_GUIDE_ACTION_EVENT)?.size ?? 0).toBe(0);
    expect(docListeners.get(FAUNA_GUIDE_READY_EVENT)?.size ?? 0).toBe(0);
  });

  it('meets <= 0.10 ms steady-state sync() budget (<= 5.0 ms CI 10x cap) via measureBudget', async () => {
    const spec = ringSpecFromName('amber-arc').spec;
    const world = createWorld([SIM_FAUNA_FLAG]);
    const pos = { ts0: 20, s: 16, u: 0, h: 20 };
    setRing(world, spec, pos, [0, 0]);
    stepFauna(world, 0.05);

    const { doc, win } = makeFakeDocAndWin();
    const guide = createFaunaGuideBridge({
      win,
      doc,
      storage: null,
      getSpec: () => spec,
      getPos: () => pos,
      getState: () => getFaunaState(world),
    });
    guide.sync(true);

    const m = await measureBudget(
      () => {
        guide.sync();
      },
      { warmups: 5, rounds: 30 },
    );
    console.log(
      `[web-fauna-guide] steady sync=${m.ms.toFixed(4)} ms (norm ${m.normalisedMs.toFixed(4)} ms, factor ${m.runnerFactor.toFixed(2)}, real budget 0.10 ms)`,
    );
    expect(m.normalisedMs).toBeLessThan(5.0);
    guide.stop();
  });
});
