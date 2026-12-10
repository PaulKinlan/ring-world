// Deterministic unit and measureBudget tests for `?flags=lore-decoder` runtime bridge
// (docs/tasks/web-lore-decoder-flag.md, #1353, #1801).
import type { RenderPass, WorkerScope } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromName } from '@arcward/ringspec';
import { LORE_CONCEPT_IDS } from '@arcward/worldgen';
import { describe, expect, it, vi } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import { LORE_DECODER_FLAG } from '../flags/lore-decoder.ts';
import {
  attachLoreDecoder,
  isLorePosInOptionBWindow,
  LORE_OPTION_B_SEAM_MARGIN,
  resolveLoreOptionBBandPairs,
  shouldIgnoreLoreHotkey,
} from './boot.ts';
import {
  attachLoreInscriptionsRenderBridge,
  LORE_INSCRIPTIONS_PORT_FLAG,
  type LoreConceptId,
  type LoreInscriptionRenderItem,
  type LoreRingHistoryRenderSpec,
} from './render-bridge.ts';
import {
  createBrowserLoreStore,
  createMemoryLoreStore,
  MAX_LORE_MEMORY_RINGS,
  MAX_LORE_STORE_BYTES,
  MAX_LORE_STUDIED_SITES,
  sanitizeLoreProgress,
} from './store.ts';
import {
  LORE_INSCRIPTIONS_EVENT,
  SCRIPT_DECODER_ACTION_EVENT,
  SCRIPT_DECODER_EVENT,
  SCRIPT_DECODER_READY_EVENT,
  type ScriptDecoderPanelDetail,
} from './types.ts';

interface StubDoc {
  documentElement?: { classList?: { contains(c: string): boolean } };
  activeElement: unknown;
  querySelector(selector: string): unknown;
  addEventListener(type: string, fn: (ev: unknown) => void): void;
  removeEventListener(type: string, fn: (ev: unknown) => void): void;
  dispatchEvent(ev: { type: string; detail?: unknown }): boolean;
  createEvent?: unknown;
}

function makeStubEnv(clean = false): {
  doc: StubDoc;
  win: {
    addEventListener(type: string, fn: (ev: unknown) => void): void;
    removeEventListener(type: string, fn: (ev: unknown) => void): void;
    dispatchKey(ev: Partial<KeyboardEvent>): void;
  };
  events: Array<{ type: string; detail: unknown }>;
  dispatchAction(detail: unknown): void;
  dispatchReady(): void;
  setClean(next: boolean): void;
} {
  let isClean = clean;
  const docListeners = new Map<string, Set<(ev: unknown) => void>>();
  const winListeners = new Map<string, Set<(ev: unknown) => void>>();
  const events: Array<{ type: string; detail: unknown }> = [];

  const doc: StubDoc = {
    documentElement: {
      classList: {
        contains: (c: string) => isClean && c === 'aw-clean',
      },
    },
    activeElement: null,
    querySelector: (selector: string) => {
      if (isClean && selector === '.aw-ui.aw-clean') return {};
      return null;
    },
    addEventListener(type, fn) {
      let set = docListeners.get(type);
      if (!set) {
        set = new Set();
        docListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev) {
      events.push({ type: ev.type, detail: ev.detail });
      const set = docListeners.get(ev.type);
      if (set) {
        for (const fn of set) fn(ev);
      }
      return true;
    },
  };

  const win = {
    addEventListener(type: string, fn: (ev: unknown) => void) {
      let set = winListeners.get(type);
      if (!set) {
        set = new Set();
        winListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: (ev: unknown) => void) {
      winListeners.get(type)?.delete(fn);
    },
    dispatchKey(over: Partial<KeyboardEvent>) {
      const ev = {
        defaultPrevented: false,
        repeat: false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        code: '',
        target: null,
        preventDefault() {
          this.defaultPrevented = true;
        },
        ...over,
      };
      const set = winListeners.get('keydown');
      if (set) {
        for (const fn of set) fn(ev);
      }
    },
  };

  return {
    doc,
    win,
    events,
    dispatchAction(detail) {
      doc.dispatchEvent({ type: SCRIPT_DECODER_ACTION_EVENT, detail });
    },
    dispatchReady() {
      doc.dispatchEvent({ type: SCRIPT_DECODER_READY_EVENT, detail: undefined });
    },
    setClean(next) {
      isClean = next;
    },
  };
}

function makeFakeApp(initialName = 'verdant-halo') {
  let spec = ringSpecFromName(initialName).spec;
  let ringName = initialName;
  let pos = { ts0: 0, s: 12, u: 0, h: 10 };
  let ringListener: ((next: AppRingUpdate) => void) | null = null;
  let simListener: ((msg: unknown) => void) | null = null;

  const app = {
    get spec() {
      return spec;
    },
    get address() {
      return { ring: ringName, overrides: {}, flags: [LORE_DECODER_FLAG] };
    },
    flags: [LORE_DECODER_FLAG],
    readLiveView: () => ({ tick: 1, pos, look: [0, 0] as const }),
    readCurrentView: () => ({ pos, look: [0, 0] as const, timeS: 0, mode: 'walk' as const }),
    onRingChange: (fn: (next: AppRingUpdate) => void) => {
      ringListener = fn;
      return () => {
        if (ringListener === fn) ringListener = null;
      };
    },
    sim: {
      on(fn: (msg: unknown) => void) {
        simListener = fn;
        return () => {
          if (simListener === fn) simListener = null;
        };
      },
    },
  } as unknown as App;

  return {
    app,
    setPos(next: { ts0: number; s: number; u: number; h: number }) {
      pos = next;
    },
    emitSim(msg: unknown) {
      simListener?.(msg);
    },
    swapRing(name: string) {
      ringName = name;
      spec = ringSpecFromName(name).spec;
      ringListener?.({
        spec,
        address: {
          ring: name,
          overrides: {},
          flags: [LORE_DECODER_FLAG],
        } as unknown as AppRingUpdate['address'],
        spawn: { ts0: 0, s: 0, u: 0, h: 0 },
        look: [0, 0],
        timeS: 0,
        mode: 'walk',
        fromClass: 'great',
        toClass: 'great',
        keepView: false,
      });
    },
  };
}

describe('lore-decoder/boot (#1353)', () => {
  it('hydrates live @arcward/worldgen lore & inscriptions, replays on READY, studies concepts persistently, and isolates across ring swaps', () => {
    const store = createMemoryLoreStore();
    const env = makeStubEnv(false);
    const { app, swapRing } = makeFakeApp('verdant-halo');

    const ctrl = attachLoreDecoder(app, {
      doc: env.doc as unknown as Document,
      win: env.win as unknown as Window,
      store,
      intervalMs: 0,
    });

    const initialPayload = env.events.find((e) => e.type === SCRIPT_DECODER_EVENT)
      ?.detail as ScriptDecoderPanelDetail;
    expect(initialPayload).toBeDefined();
    expect(initialPayload.active).toBe(true);
    expect(initialPayload.ringLabel).toBe('verdant-halo');
    expect(initialPayload.glyphs?.length).toBe(LORE_CONCEPT_IDS.length);
    expect(initialPayload.events?.length).toBeGreaterThan(0);
    expect(initialPayload.inscriptions?.length).toBeGreaterThan(0);

    // Render inscription bus emits nearby site coordinates cleanly.
    const renderEv = env.events.find((e) => e.type === LORE_INSCRIPTIONS_EVENT);
    expect(renderEv).toBeDefined();

    // Late-mount READY replay re-dispatches full current payload.
    const countBeforeReady = env.events.length;
    env.dispatchReady();
    expect(env.events.length).toBeGreaterThan(countBeforeReady);

    // Study the first inscription -> concepts become decoded and persisted in store!
    const targetSite = initialPayload.inscriptions?.[0];
    expect(targetSite).toBeDefined();
    if (!targetSite) return;

    env.dispatchAction({ action: 'study-inscription', siteId: targetSite.siteId });
    const afterStudy = [...env.events].reverse().find((e) => e.type === SCRIPT_DECODER_EVENT)
      ?.detail as ScriptDecoderPanelDetail;
    const studiedSite = afterStudy.inscriptions?.find((ins) => ins.siteId === targetSite.siteId);
    expect(studiedSite?.tokens.some((t) => t.decoded)).toBe(true);
    expect((afterStudy.glyphs ?? []).filter((g) => g.decoded).length).toBeGreaterThan(0);

    // Shift+L toggles dialog open and closed.
    env.win.dispatchKey({ code: 'KeyL', shiftKey: true });
    expect(ctrl.dialogOpen).toBe(true);
    env.dispatchAction({ action: 'close' });
    expect(ctrl.dialogOpen).toBe(false);

    // Ring swap isolates decoded vocabulary cleanly to the new ring!
    swapRing('amber-reach');
    const afterSwap = [...env.events].reverse().find((e) => e.type === SCRIPT_DECODER_EVENT)
      ?.detail as ScriptDecoderPanelDetail;
    expect(afterSwap.ringLabel).toBe('amber-reach');
    expect((afterSwap.glyphs ?? []).filter((g) => g.decoded).length).toBe(0);

    ctrl.stop();

    // New controller on same store restores decoded state on 'verdant-halo'!
    const env2 = makeStubEnv(false);
    const { app: app2 } = makeFakeApp('verdant-halo');
    const ctrl2 = attachLoreDecoder(app2, {
      doc: env2.doc as unknown as Document,
      win: env2.win as unknown as Window,
      store,
      intervalMs: 0,
    });
    const restored = env2.events.find((e) => e.type === SCRIPT_DECODER_EVENT)
      ?.detail as ScriptDecoderPanelDetail;
    expect((restored.glyphs ?? []).filter((g) => g.decoded).length).toBeGreaterThan(0);
    ctrl2.stop();
  });

  it('guards Shift+L against unshifted KeyL (thermals), modifiers, inputs, open dialogs, and .aw-clean', () => {
    const cleanEnv = makeStubEnv(true);
    const normalEnv = makeStubEnv(false);
    const mkKey = (over: Partial<KeyboardEvent> = {}): KeyboardEvent =>
      ({
        defaultPrevented: false,
        repeat: false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: true,
        code: 'KeyL',
        target: null,
        ...over,
      }) as unknown as KeyboardEvent;

    expect(shouldIgnoreLoreHotkey(mkKey(), normalEnv.doc as unknown as Document)).toBe(false);
    expect(
      shouldIgnoreLoreHotkey(mkKey({ shiftKey: false }), normalEnv.doc as unknown as Document),
    ).toBe(true);
    expect(
      shouldIgnoreLoreHotkey(mkKey({ ctrlKey: true }), normalEnv.doc as unknown as Document),
    ).toBe(true);
    expect(
      shouldIgnoreLoreHotkey(mkKey({ repeat: true }), normalEnv.doc as unknown as Document),
    ).toBe(true);
    expect(
      shouldIgnoreLoreHotkey(mkKey({ code: 'KeyE' }), normalEnv.doc as unknown as Document),
    ).toBe(true);
    expect(shouldIgnoreLoreHotkey(mkKey(), cleanEnv.doc as unknown as Document)).toBe(true);
    expect(
      shouldIgnoreLoreHotkey(
        mkKey({ target: { tagName: 'INPUT', type: 'text' } as unknown as EventTarget }),
        normalEnv.doc as unknown as Document,
      ),
    ).toBe(true);
  });

  it('keeps refreshNow well inside 0.5 ms real CPU budget via measureBudget', async () => {
    const store = createMemoryLoreStore();
    const env = makeStubEnv(false);
    const { app, setPos } = makeFakeApp('verdant-halo');
    const ctrl = attachLoreDecoder(app, {
      doc: env.doc as unknown as Document,
      win: env.win as unknown as Window,
      store,
      intervalMs: 0,
    });

    let step = 0;
    const m = await measureBudget(
      () => {
        for (let i = 0; i < 20; i++) {
          step++;
          setPos({ ts0: step, s: 12, u: 0, h: 10 });
          ctrl.refreshNow(true);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );
    const perCallMs = m.normalisedMs / 20;
    console.info(
      `[web-lore-decoder] refreshNow: ${perCallMs.toFixed(4)} ms/call (raw=${(m.ms / 20).toFixed(4)} ms, factor=${m.runnerFactor.toFixed(2)})`,
    );
    // Real budget: 0.5 ms/call (Rule 9: CI limit is 10x).
    expect(perCallMs).toBeLessThan(5.0);

    ctrl.stop();
  });

  it('streams RingHistory, ground-snapped inscriptions, decoded glow & reducedMotion over MessageChannel to InscriptionPass', async () => {
    const scope = new EventTarget();
    const historyCalls: Array<LoreRingHistoryRenderSpec | null> = [];
    const itemBatches: Array<readonly LoreInscriptionRenderItem[]> = [];
    const decodedCalls: Array<readonly string[]> = [];
    const reducedCalls: boolean[] = [];

    const fakePass: RenderPass & {
      setRingHistory(h: LoreRingHistoryRenderSpec | null): void;
      setInscriptions(items: readonly LoreInscriptionRenderItem[]): void;
      setDecodedConcepts(concepts: Iterable<LoreConceptId | string>): void;
      setReducedMotion(reduced: boolean): void;
    } = {
      name: 'inscriptions',
      order: 255,
      async init() {},
      setRing() {},
      encode() {},
      destroy() {},
      setRingHistory(h) {
        historyCalls.push(h);
      },
      setInscriptions(items) {
        itemBatches.push(items);
      },
      setDecodedConcepts(concepts) {
        decodedCalls.push(Array.from(concepts));
      },
      setReducedMotion(reduced) {
        reducedCalls.push(reduced);
      },
    };

    const hooks = attachLoreInscriptionsRenderBridge(scope as unknown as WorkerScope);
    const { app, setPos, swapRing } = makeFakeApp('verdant-halo');
    // Simulate high-flying camera; inscriptions must stay anchored near terrain, not pos.h=500.
    setPos({ ts0: 0, s: 12, u: 0, h: 500 });

    const channel = new MessageChannel();
    let portDeliveries = 0;
    const onPortMsg = (): void => {
      portDeliveries++;
    };
    scope.dispatchEvent(
      new MessageEvent('message', {
        data: { [LORE_INSCRIPTIONS_PORT_FLAG]: true, port: channel.port2 },
      }),
    );
    channel.port2.addEventListener('message', onPortMsg);

    if (!app.spec) throw new Error('expected initial app.spec');
    hooks.onRing?.(app.spec);
    hooks.onPasses?.([fakePass], app.spec);

    const env = makeStubEnv(false);
    const mqlHandlers: Array<(ev: MediaQueryListEvent) => void> = [];
    const fakeWin = {
      ...env.win,
      matchMedia: () =>
        ({
          matches: false,
          addEventListener: (_type: string, fn: (ev: MediaQueryListEvent) => void) => {
            mqlHandlers.push(fn);
          },
          removeEventListener: (_type: string, fn: (ev: MediaQueryListEvent) => void) => {
            const idx = mqlHandlers.indexOf(fn);
            if (idx >= 0) mqlHandlers.splice(idx, 1);
          },
        }) as unknown as MediaQueryList,
    };

    const store = createMemoryLoreStore();
    try {
      const beforeInit = portDeliveries;
      const ctrl = attachLoreDecoder(app, {
        doc: env.doc as unknown as Document,
        win: fakeWin as unknown as Window,
        store,
        intervalMs: 0,
        renderPort: channel.port1,
      });

      await vi.waitFor(() => expect(portDeliveries).toBeGreaterThan(beforeInit), {
        interval: 1,
        timeout: 5_000,
      });

      const initialHistories = historyCalls.filter((h) => h !== null);
      expect(initialHistories).toHaveLength(1);
      expect(initialHistories[0]?.styleFamily).toBeDefined();
      const firstBatch = itemBatches.at(-1) ?? [];
      expect(firstBatch.length).toBeGreaterThanOrEqual(4);
      expect(firstBatch[0]?.pos.h).not.toBe(500);
      expect(firstBatch[0]?.normal).toEqual([0, 0, 1]);
      expect(decodedCalls.at(-1)).toEqual([]);
      expect(reducedCalls.at(-1)).toBe(false);

      // Study first site -> decoded inlay highlights without re-baking atlas!
      const beforeStudy = portDeliveries;
      const studied = firstBatch[0];
      expect(studied).toBeDefined();
      if (studied) {
        expect(ctrl.studyInscription(studied.siteId)).toBe(true);
      }
      await vi.waitFor(() => expect(portDeliveries).toBeGreaterThan(beforeStudy), {
        interval: 1,
        timeout: 5_000,
      });
      expect(historyCalls.filter((h) => h !== null)).toHaveLength(1);
      expect((decodedCalls.at(-1) ?? []).length).toBeGreaterThan(0);

      // Reduced-motion media query toggle relays cleanly without atlas rebuild.
      expect(mqlHandlers).toHaveLength(1);
      const beforeMotion = portDeliveries;
      mqlHandlers[0]?.({ matches: true } as MediaQueryListEvent);
      await vi.waitFor(() => expect(portDeliveries).toBeGreaterThan(beforeMotion), {
        interval: 1,
        timeout: 5_000,
      });
      expect(historyCalls.filter((h) => h !== null)).toHaveLength(1);
      expect(reducedCalls.at(-1)).toBe(true);

      // Ring swap clears & pushes new ring history + empty decoded state.
      swapRing('amber-reach');
      if (!app.spec) throw new Error('expected swapped app.spec');
      hooks.onRing?.(app.spec);
      await vi.waitFor(
        () => {
          expect(historyCalls.filter((h) => h !== null).length).toBeGreaterThanOrEqual(2);
          expect(decodedCalls.at(-1)).toEqual([]);
        },
        { interval: 1, timeout: 5_000 },
      );

      // Stop clears decals and releases listener cleanly.
      const beforeStop = portDeliveries;
      ctrl.stop();
      await vi.waitFor(() => expect(portDeliveries).toBeGreaterThan(beforeStop), {
        interval: 1,
        timeout: 5_000,
      });
      expect(itemBatches.at(-1)).toEqual([]);
      expect(mqlHandlers).toHaveLength(0);
    } finally {
      channel.port2.removeEventListener('message', onPortMsg);
      channel.port2.close();
    }
  });

  it('guards stub docs, .aw-ui.aw-clean (not .aw-ui[hidden]), extreme ts0, throwing store/teardown, and null storage (#2096)', () => {
    // Stub document without querySelector must NOT disable Shift+L!
    const stubDocNoQs = {
      activeElement: null,
    } as unknown as Document;
    const keyEv = {
      defaultPrevented: false,
      repeat: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: true,
      code: 'KeyL',
      target: null,
    } as unknown as KeyboardEvent;
    expect(shouldIgnoreLoreHotkey(keyEv, stubDocNoQs)).toBe(false);
    expect(shouldIgnoreLoreHotkey(null as unknown as KeyboardEvent, stubDocNoQs)).toBe(true);
    expect(shouldIgnoreLoreHotkey(keyEv, null as unknown as Document)).toBe(true);

    const hiddenUiDoc = {
      activeElement: null,
      querySelector: (sel: string) => (sel === '.aw-ui[hidden]' ? {} : null),
    } as unknown as Document;
    expect(shouldIgnoreLoreHotkey(keyEv, hiddenUiDoc)).toBe(false);
    const cleanUiDoc = {
      activeElement: null,
      querySelector: (sel: string) => (sel === '.aw-ui.aw-clean' ? {} : null),
    } as unknown as Document;
    expect(shouldIgnoreLoreHotkey(keyEv, cleanUiDoc)).toBe(true);

    // sanitizeLoreProgress rejects array sightings & non-string ringKey; createBrowserLoreStore(null) stays memory-only.
    const sanitized = sanitizeLoreProgress(
      { version: 1, sightings: [1, 2, 3], decoded: ['water', 'invalid'], studiedSites: ['a'] },
      null as unknown as string,
    );
    expect(sanitized.ringKey).toBe('');
    expect(sanitized.sightings).toEqual({});
    expect(sanitized.decoded).toEqual(['water']);

    const memOnly = createBrowserLoreStore(null);
    memOnly.save(null as unknown as never);
    memOnly.save({
      version: 1,
      ringKey: 'k1',
      sightings: { water: 2 },
      decoded: ['water'],
      studiedSites: ['s1'],
    });
    expect(memOnly.load('k1').decoded).toEqual(['water']);

    // Extreme ts0 (1e308), non-finite intervalMs, throwing store.save(), and throwing teardown all stay isolated.
    const env = makeStubEnv(false);
    const { app, setPos } = makeFakeApp('verdant-halo');
    setPos({ ts0: 1e308, s: 12, u: 0, h: 10 });
    let cleared = 0;
    let closed = 0;
    const throwingStore = {
      load() {
        throw new Error('storage corrupted');
      },
      save() {
        throw new Error('quota exceeded');
      },
    };
    const origOffRing = app.onRingChange;
    (app as { onRingChange?: unknown }).onRingChange = (fn: (next: AppRingUpdate) => void) => {
      origOffRing?.(fn);
      return () => {
        throw new Error('offRing boom');
      };
    };

    const ctrl = attachLoreDecoder(app, {
      doc: env.doc as unknown as Document,
      win: env.win as unknown as Window,
      store: throwingStore,
      intervalMs: Number.NaN,
      renderSender: {
        send() {},
        clear() {
          cleared++;
        },
        close() {
          closed++;
        },
      },
    });
    const detail = ctrl.refreshNow(true);
    expect(detail?.active).toBe(true);
    expect((detail?.inscriptions ?? []).length).toBeGreaterThan(0);
    for (const ins of detail?.inscriptions ?? []) {
      expect(ins.siteId).not.toContain('NaN');
      expect(ins.siteId).not.toContain(':-');
    }

    const firstSite = detail?.inscriptions?.[0];
    expect(firstSite).toBeDefined();
    if (firstSite) {
      expect(ctrl.studyInscription(firstSite.siteId)).toBe(true);
    }

    // Throwing offRing must not prevent sender.clear or deactivation dispatch in stop().
    expect(() => ctrl.stop()).not.toThrow();
    expect(cleared).toBeGreaterThanOrEqual(1);
    expect(closed).toBe(0);
    const lastEv = env.events.at(-1);
    expect(lastEv?.type).toBe(LORE_INSCRIPTIONS_EVENT);
    expect((lastEv?.detail as { active?: boolean })?.active).toBe(false);
  });

  it('guards Shift+L against IME composition, Shadow DOM inputs, and visible aria-modal dialogs, and rejects arrays in lore store', () => {
    expect(sanitizeLoreProgress([], 'r')).toEqual({
      version: 1,
      ringKey: 'r',
      sightings: {},
      decoded: [],
      studiedSites: [],
    });

    const memBacked: Record<string, string> = {};
    const store = createBrowserLoreStore({
      getItem: (k: string) => memBacked[k] ?? null,
      setItem: (k: string, v: string) => {
        memBacked[k] = v;
      },
    } as Storage);
    store.save([] as unknown as ReturnType<typeof sanitizeLoreProgress>);
    expect(Object.keys(memBacked)).toHaveLength(0);

    const env = makeStubEnv(false);
    const makeModalDoc = (visible: boolean) =>
      ({
        ...env.doc,
        querySelector: (sel: string) =>
          sel === '[aria-modal="true"]:not([hidden])' && visible ? {} : null,
      }) as unknown as Document;

    expect(
      shouldIgnoreLoreHotkey(
        {
          code: 'KeyL',
          shiftKey: true,
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          repeat: false,
          defaultPrevented: false,
          isComposing: true,
          target: null,
        } as KeyboardEvent,
        makeModalDoc(false),
      ),
    ).toBe(true);
    expect(
      shouldIgnoreLoreHotkey(
        {
          code: 'KeyL',
          shiftKey: true,
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          repeat: false,
          defaultPrevented: false,
          composedPath: () => [{ tagName: 'TEXTAREA' } as unknown as EventTarget],
          target: { tagName: 'CUSTOM-HOST' } as unknown as EventTarget,
        } as unknown as KeyboardEvent,
        makeModalDoc(false),
      ),
    ).toBe(true);
    expect(
      shouldIgnoreLoreHotkey(
        {
          code: 'KeyL',
          shiftKey: true,
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          repeat: false,
          defaultPrevented: false,
          target: null,
        } as KeyboardEvent,
        makeModalDoc(true),
      ),
    ).toBe(true);
    expect(
      shouldIgnoreLoreHotkey(
        {
          code: 'KeyL',
          shiftKey: true,
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          repeat: false,
          defaultPrevented: false,
          target: null,
        } as KeyboardEvent,
        makeModalDoc(false),
      ),
    ).toBe(false);
  });

  it('excludes Option B glass bays, bounds store bytes before JSON.parse, caps memory rings, and guards IME 229 & body.aw-clean (v2)', () => {
    // 1. Option B pair resolution & glass-bay exclusion on explicit & defaulted oneill-banded-v1.
    expect(LORE_OPTION_B_SEAM_MARGIN).toBe(0.04);
    expect(
      resolveLoreOptionBBandPairs({ ends: 'rim', bands: 6, generator: 'oneill-banded-v1' }),
    ).toBe(0);
    expect(
      resolveLoreOptionBBandPairs({ ends: 'caps', bands: 1, generator: 'oneill-banded-v1' }),
    ).toBe(0);
    expect(
      resolveLoreOptionBBandPairs({ ends: 'caps', bands: 6, generator: 'oneill-banded-v1' }),
    ).toBe(3);
    expect(resolveLoreOptionBBandPairs({ ends: 'caps', bands: 3, generator: 'island-three' })).toBe(
      3,
    );
    expect(
      resolveLoreOptionBBandPairs({
        ends: 'caps',
        bands: undefined,
        generator: '  ONEILL-BANDED-V1 ',
      }),
    ).toBe(3);

    const oneillSpec = {
      ...ringSpecFromName('amber-reach', { ringClass: 'small' }).spec,
      circumferenceM: 24_576,
      ends: 'caps' as const,
      bands: undefined,
      generator: 'oneill-banded-v1',
    };
    // 3 pairs over 24,576 m -> 8,192 m/pair: land [0..4096), glass [4096..8192).
    expect(isLorePosInOptionBWindow(oneillSpec, { ts0: 0, s: 2_048 })).toBe(false);
    expect(isLorePosInOptionBWindow(oneillSpec, { ts0: 0, s: 6_144 })).toBe(true);

    // Standing squarely in the middle of a glass bay produces 0 floating glass-bay inscriptions!
    const env = makeStubEnv(false);
    const fakeApp = {
      spec: oneillSpec,
      address: { ring: 'oneill-glass-test', overrides: {}, flags: [LORE_DECODER_FLAG] },
      flags: [LORE_DECODER_FLAG],
      readLiveView: () => ({
        tick: 1,
        pos: { ts0: 96, s: 0, u: 0, h: 10 }, // 96 * 64 = 6,144 m (center of glass bay!)
        look: [0, 0] as const,
      }),
      readCurrentView: () => ({
        pos: { ts0: 96, s: 0, u: 0, h: 10 },
        look: [0, 0] as const,
        timeS: 0,
        mode: 'walk' as const,
      }),
      onRingChange: () => () => {},
    } as unknown as App;
    const ctrl = attachLoreDecoder(fakeApp, {
      doc: env.doc as unknown as Document,
      win: env.win as unknown as Window,
      store: createMemoryLoreStore(),
      intervalMs: 0,
    });
    const glassDetail = ctrl.refreshNow(true);
    expect(glassDetail?.inscriptions).toEqual([]);
    ctrl.stop();

    // 2. Pre-JSON.parse byte cap in createBrowserLoreStore, control-char stripping & prototype safety.
    expect(MAX_LORE_STORE_BYTES).toBe(65_536);
    expect(MAX_LORE_STUDIED_SITES).toBe(256);
    expect(MAX_LORE_MEMORY_RINGS).toBe(64);

    const parseSpy = vi.spyOn(JSON, 'parse');
    try {
      const huge = `{"version":1,"studiedSites":["${'a'.repeat(MAX_LORE_STORE_BYTES)}"]}`;
      const browserStore = createBrowserLoreStore({
        getItem: () => huge,
        setItem: () => {},
      } as unknown as Storage);
      expect(browserStore.load('r1').studiedSites).toEqual([]);
      expect(parseSpy).not.toHaveBeenCalled();
    } finally {
      parseSpy.mockRestore();
    }

    const inherited = Object.create({ version: 1, decoded: ['water'], studiedSites: ['s1'] });
    expect(sanitizeLoreProgress(inherited, 'r1').decoded).toEqual([]);
    const dirty = sanitizeLoreProgress(
      { version: 1, sightings: { water: 3 }, decoded: ['water'], studiedSites: ['site\u0000\n1'] },
      'r1',
    );
    expect(dirty.studiedSites).toEqual(['site1']);

    // Memory store evicts oldest rings past MAX_LORE_MEMORY_RINGS.
    const mem = createMemoryLoreStore();
    for (let i = 0; i < MAX_LORE_MEMORY_RINGS + 5; i++) {
      mem.save({
        version: 1,
        ringKey: `ring-${i}`,
        sightings: { water: 1 },
        decoded: ['water'],
        studiedSites: [`site-${i}`],
      });
    }
    expect(mem.load('ring-0').decoded).toEqual([]);
    expect(mem.load(`ring-${MAX_LORE_MEMORY_RINGS + 4}`).decoded).toEqual(['water']);

    // 3. IME keyCode 229, throwing composedPath, body.aw-clean & .aw-clean selector guards.
    const keyBase = {
      code: 'KeyL',
      shiftKey: true,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      repeat: false,
      defaultPrevented: false,
      target: null,
    } as unknown as KeyboardEvent;
    expect(
      shouldIgnoreLoreHotkey(
        { ...keyBase, keyCode: 229 } as unknown as KeyboardEvent,
        env.doc as unknown as Document,
      ),
    ).toBe(true);
    expect(
      shouldIgnoreLoreHotkey(
        {
          ...keyBase,
          composedPath: () => {
            throw new Error('composedPath boom');
          },
        } as unknown as KeyboardEvent,
        env.doc as unknown as Document,
      ),
    ).toBe(false);
    expect(
      shouldIgnoreLoreHotkey(keyBase, {
        activeElement: null,
        documentElement: { classList: { contains: () => false } },
        body: { classList: { contains: (c: string) => c === 'aw-clean' } },
        querySelector: () => null,
      } as unknown as Document),
    ).toBe(true);
    expect(
      shouldIgnoreLoreHotkey(keyBase, {
        activeElement: null,
        documentElement: { classList: { contains: () => false } },
        querySelector: (sel: string) => (sel === '.aw-clean' ? {} : null),
      } as unknown as Document),
    ).toBe(true);
  });
});
