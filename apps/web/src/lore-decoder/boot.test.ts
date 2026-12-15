// Deterministic unit and measureBudget tests for `?flags=lore-decoder` runtime bridge
// (docs/tasks/web-lore-decoder-flag.md, #1353, #1801).
import { deltaPosS, type RenderPass, type RingPos, type WorkerScope } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import {
  COMPASS_READY_EVENT,
  COMPASS_TARGET_EVENT,
  type CompassTargetDetail,
  ECHO_STONES_EVENT,
  ECHO_STONES_READY_EVENT,
} from '@arcward/ui';
import {
  heightAt,
  heroLandmarksNear,
  LORE_CONCEPT_IDS,
  MODEL_SITE_TILE_LEVEL,
  modelSitesFor,
  ringContext,
} from '@arcward/worldgen';
import { describe, expect, it, vi } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import { LORE_DECODER_FLAG } from '../flags/lore-decoder.ts';
import {
  attachLoreDecoder,
  isLorePosInOptionBWindow,
  LORE_OPTION_B_SEAM_MARGIN,
  LORE_WHISPER_COOLDOWN_MS,
  LORE_WHISPER_EVENT,
  LORE_WHISPER_MIN_DISPLACEMENT_M,
  LORE_WHISPER_RANGE_M,
  type LoreWhisperDetail,
  resolveLoreOptionBBandPairs,
  shouldIgnoreLoreHotkey,
} from './boot.ts';
import {
  type CompassExperienceTarget,
  resolveCompassPipTarget,
  sanitizeEchoStoneTargets,
  sanitizeExperienceTargets,
  WORLD_EXPERIENCE_TARGETS_EVENT,
  WORLD_EXPERIENCE_TARGETS_READY_EVENT,
} from './compass-pip.ts';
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
    dispatchEvent(ev: { type: string; detail?: unknown }): boolean;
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
    dispatchEvent(ev: { type: string; detail?: unknown }) {
      const set = winListeners.get(ev.type);
      if (set) {
        for (const fn of [...set]) fn(ev);
      }
      return true;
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
      if (ins.siteId.startsWith('hero:')) {
        // Hero landmark cellU is signed across +/-u bands, while cellS must wrap non-negatively.
        expect(ins.siteId).toMatch(/^hero:(monolith|portal|spire):\d+:-?\d+$/);
      } else {
        expect(ins.siteId).not.toContain(':-');
      }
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

  it('anchors inscriptions onto modelSitesFor ruins/stations and emits rate-limited approach whispers within 45 m without forcing modal open (#5375)', () => {
    expect(LORE_WHISPER_EVENT).toBe('arcward:lore-whisper');
    expect(LORE_WHISPER_RANGE_M).toBe(45);
    expect(LORE_WHISPER_COOLDOWN_MS).toBeGreaterThanOrEqual(8_000);

    // Find a deterministic ruin/station site on a failing ring ('verdant-halo' or weathered/failing preset).
    const spec = {
      ...ringSpecFromName('harza-kelsun-viste', { ringClass: 'small' }).spec,
      condition: 'failing' as const,
    };
    const rCtx = ringContext(spec);
    let targetModelSite: {
      pos: { ts0: number; s: number; u: number; h: number };
      modelKind: string;
      seed: number;
    } | null = null;
    for (let cell = 0; cell < 80 && !targetModelSite; cell++) {
      const ts = cell * 8;
      for (let tu = -16; tu <= 16 && !targetModelSite; tu += 4) {
        const res = modelSitesFor(rCtx, { level: MODEL_SITE_TILE_LEVEL, ts, tu });
        const hit = res.sites.find((s) => s.modelKind === 'ruin' || s.modelKind === 'station');
        if (hit) targetModelSite = hit;
      }
    }
    expect(targetModelSite).not.toBeNull();
    if (!targetModelSite) return;

    const store = createMemoryLoreStore();
    const env = makeStubEnv(false);
    // Track created DOM whisper pill and timers deterministically.
    const createdEls: Array<{
      tagName: string;
      className: string;
      textContent: string;
      hidden: boolean;
      attrs: Record<string, string>;
      children: unknown[];
      setAttribute(k: string, v: string): void;
      appendChild(c: unknown): void;
      remove(): void;
    }> = [];
    const domDoc = {
      ...env.doc,
      head: { appendChild: (c: unknown) => createdEls.push(c as never) },
      body: {
        classList: { contains: () => false },
        appendChild: (c: unknown) => createdEls.push(c as never),
      },
      createElement(tag: string) {
        const el = {
          tagName: tag.toUpperCase(),
          className: '',
          textContent: '',
          hidden: false,
          attrs: {} as Record<string, string>,
          children: [] as unknown[],
          setAttribute(k: string, v: string) {
            this.attrs[k] = v;
          },
          appendChild(c: unknown) {
            this.children.push(c);
          },
          remove() {
            this.hidden = true;
          },
        };
        return el;
      },
    };

    const sitePos = targetModelSite.pos;
    // Start outside whisper range (> 45 m, inside adjacent 256 m tiles), then walk within 45 m.
    let currentPos = { ts0: sitePos.ts0, s: sitePos.s + 150, u: sitePos.u, h: sitePos.h };
    let nowMs = 10_000;
    const dateSpy = vi.spyOn(Date, 'now').mockImplementation(() => nowMs);
    vi.useFakeTimers();
    try {
      const fakeApp = {
        spec,
        address: { ring: 'harza-kelsun-viste', overrides: {}, flags: [LORE_DECODER_FLAG] },
        flags: [LORE_DECODER_FLAG],
        readLiveView: () => ({ tick: 1, pos: currentPos, look: [0, 0] as const }),
        readCurrentView: () => ({
          pos: currentPos,
          look: [0, 0] as const,
          timeS: 0,
          mode: 'walk' as const,
        }),
        onRingChange: () => () => {},
      } as unknown as App;

      const ctrl = attachLoreDecoder(fakeApp, {
        doc: domDoc as unknown as Document,
        win: env.win as unknown as Window,
        store,
        intervalMs: 0,
      });

      const initDetail = env.events.find((e) => e.type === SCRIPT_DECODER_EVENT)
        ?.detail as ScriptDecoderPanelDetail;
      // Model-site inscriptions are anchored alongside the ruin/station at <= 256 m.
      const anchored = (initDetail.inscriptions ?? []).find((ins) =>
        ins.siteId.startsWith(`model:${targetModelSite.modelKind}:${targetModelSite.seed}:`),
      );
      expect(anchored).toBeDefined();
      expect(env.events.some((e) => e.type === LORE_WHISPER_EVENT)).toBe(false);

      // Walk within 45 m of the ruin/station -> whispers calm line, auto-studies once, never opens modal!
      currentPos = { ts0: sitePos.ts0, s: sitePos.s + 2, u: sitePos.u, h: sitePos.h };
      ctrl.refreshNow(false);

      const whispers = env.events.filter((e) => e.type === LORE_WHISPER_EVENT);
      expect(whispers).toHaveLength(1);
      const whisperDetail = whispers[0]?.detail as LoreWhisperDetail;
      expect(whisperDetail.siteId).toBe(anchored?.siteId);
      expect(whisperDetail.ringLabel).toBe('harza-kelsun-viste');
      expect(whisperDetail.decodedLine.length).toBeGreaterThan(0);
      expect(whisperDetail.newlyDecodedCount).toBeGreaterThan(0);
      expect(whisperDetail.decodedTotal).toBe(whisperDetail.newlyDecodedCount);
      expect(whisperDetail.totalConcepts).toBe(LORE_CONCEPT_IDS.length);
      expect(ctrl.dialogOpen).toBe(false);

      // Polite non-blocking [role="status"] pill rendered cleanly and auto-fades after 6 s.
      const statusPill = createdEls.find((el) => el.attrs.role === 'status');
      expect(statusPill).toBeDefined();
      expect(statusPill?.attrs['aria-live']).toBe('polite');
      expect(statusPill?.hidden).toBe(false);
      expect(statusPill?.textContent).toContain(whisperDetail.decodedLine);
      expect(statusPill?.textContent).toContain('Shift+L');

      // Re-scanning at same location does not re-whisper or duplicate study.
      nowMs += 1_000;
      ctrl.refreshNow(false);
      expect(env.events.filter((e) => e.type === LORE_WHISPER_EVENT)).toHaveLength(1);

      // After 6 s auto-fade timer, status pill hides cleanly.
      vi.advanceTimersByTime(6_500);
      expect(statusPill?.hidden).toBe(true);

      // Even if moved onto a second unstudied inscription inside the 8 s cooldown window, cooldown blocks spam.
      nowMs = 15_000; // +5s since whisper at 10_000 (< 8s cooldown)
      currentPos = { ts0: sitePos.ts0, s: sitePos.s + 400, u: sitePos.u + 400, h: sitePos.h };
      ctrl.refreshNow(true);
      const farDetail = [...env.events].reverse().find((e) => e.type === SCRIPT_DECODER_EVENT)
        ?.detail as ScriptDecoderPanelDetail;
      const secondSite = (farDetail.inscriptions ?? []).find(
        (ins) => ins.siteId !== whisperDetail.siteId && !ins.tokens.every((t) => t.decoded),
      );
      if (secondSite) {
        // Approach within 45 m of the fallback site during cooldown -> still blocked until >= 8 s.
        currentPos = { ts0: sitePos.ts0, s: sitePos.s + 412, u: sitePos.u + 400, h: sitePos.h };
        ctrl.refreshNow(false);
        expect(env.events.filter((e) => e.type === LORE_WHISPER_EVENT)).toHaveLength(1);
      }

      // Clean View (.aw-clean) hides whisper status pill & suppresses visual leak.
      env.setClean(true);
      nowMs += 10_000;
      currentPos = { ts0: sitePos.ts0, s: sitePos.s + 912, u: sitePos.u + 400, h: sitePos.h };
      ctrl.refreshNow(true);
      currentPos = { ts0: sitePos.ts0, s: sitePos.s + 924, u: sitePos.u + 400, h: sitePos.h };
      ctrl.refreshNow(false);
      expect(statusPill?.hidden).toBe(true);

      ctrl.stop();
    } finally {
      vi.useRealTimers();
      dateSpy.mockRestore();
    }
  });

  it('time-slices initial scan across yieldFn turns under deferInitialScan and completes early when opened (#6239)', async () => {
    const store = createMemoryLoreStore();
    const env = makeStubEnv(false);
    const { app } = makeFakeApp('verdant-halo');
    const pendingYields: Array<() => void> = [];
    const sent: Array<{ ringKey: string; itemsCount: number }> = [];

    const ctrl = attachLoreDecoder(app, {
      doc: env.doc as unknown as Document,
      win: env.win as unknown as Window,
      store,
      intervalMs: 0,
      deferInitialScan: true,
      yieldFn: () =>
        new Promise<void>((resolve) => {
          pendingYields.push(resolve);
        }),
      renderSender: {
        send: (rk, state) => {
          sent.push({ ringKey: rk, itemsCount: state.items.length });
        },
        clear: () => {},
        close: () => {},
      },
    });

    // Synchronously on boot, heavy site-scan has not emitted render inscriptions yet.
    expect(sent).toHaveLength(0);
    expect(env.events.some((e) => e.type === LORE_INSCRIPTIONS_EVENT)).toBe(false);
    expect(pendingYields).toHaveLength(1);

    // Advance across all 3 yield boundaries (`featuresNear` -> `modelSitesFor` -> `finalize`).
    for (let step = 0; step < 3; step++) {
      expect(pendingYields.length).toBeGreaterThan(0);
      pendingYields.shift()?.();
      await Promise.resolve();
      await Promise.resolve();
    }

    expect(sent).toHaveLength(1);
    expect(sent[0]?.itemsCount).toBeGreaterThan(0);
    expect(env.events.some((e) => e.type === LORE_INSCRIPTIONS_EVENT)).toBe(true);
    ctrl.stop();

    // Opening Shift+L mid-scan completes synchronously and cancels stale async work cleanly.
    const env2 = makeStubEnv(false);
    const { app: app2 } = makeFakeApp('amber-reach');
    const yields2: Array<() => void> = [];
    const sent2: number[] = [];
    const ctrl2 = attachLoreDecoder(app2, {
      doc: env2.doc as unknown as Document,
      win: env2.win as unknown as Window,
      store: createMemoryLoreStore(),
      intervalMs: 0,
      deferInitialScan: true,
      yieldFn: () =>
        new Promise<void>((resolve) => {
          yields2.push(resolve);
        }),
      renderSender: {
        send: (_rk, state) => {
          sent2.push(state.items.length);
        },
        clear: () => {},
        close: () => {},
      },
    });
    expect(sent2).toEqual([]);
    ctrl2.setDialogOpen(true);
    expect(sent2).toHaveLength(1);
    expect(sent2[0]).toBeGreaterThan(0);

    // Draining stale yield resolves must not emit duplicate sends after sync completion or stop().
    ctrl2.stop();
    while (yields2.length > 0) {
      yields2.shift()?.();
      await Promise.resolve();
    }
    expect(sent2).toHaveLength(1);
  });

  it('includes heroLandmarksNear monoliths/portals/spires in site-scan, whispers on approach, and wires compass pip + first-light:next (#6306)', () => {
    const { spec } = ringSpecFromName('verdant-halo');
    const rCtx = ringContext(spec);
    const heroes = heroLandmarksNear(rCtx, { ts0: 0, s: 0, u: 0, h: 0 }, 8_000, 16);
    expect(heroes.length).toBeGreaterThan(0);
    const targetHero = heroes[0];
    expect(targetHero).toBeDefined();
    if (!targetHero) return;

    const store = createMemoryLoreStore();
    const env = makeStubEnv(false);
    const createdEls: Array<{
      tagName: string;
      className: string;
      textContent: string;
      hidden: boolean;
      attrs: Record<string, string>;
      setAttribute(k: string, v: string): void;
      appendChild(c: unknown): void;
      remove(): void;
    }> = [];
    const domDoc = {
      ...env.doc,
      head: { appendChild: (c: unknown) => createdEls.push(c as never) },
      body: {
        classList: { contains: () => false },
        appendChild: (c: unknown) => createdEls.push(c as never),
      },
      createElement(tag: string) {
        return {
          tagName: tag.toUpperCase(),
          className: '',
          textContent: '',
          hidden: false,
          attrs: {} as Record<string, string>,
          setAttribute(k: string, v: string) {
            this.attrs[k] = v;
          },
          appendChild() {},
          remove() {
            this.hidden = true;
          },
        };
      },
    };

    // Start ~150 m spinward (+s) of the hero landmark so bearing resolves toward ~180° antispinward.
    let currentPos = {
      ts0: targetHero.pos.ts0,
      s: targetHero.pos.s + 150,
      u: targetHero.pos.u,
      h: targetHero.pos.h,
    };
    const renderedIds: string[][] = [];
    const fakeApp = {
      spec,
      address: { ring: 'verdant-halo', overrides: {}, flags: [LORE_DECODER_FLAG] },
      flags: [LORE_DECODER_FLAG],
      readLiveView: () => ({ tick: 1, pos: currentPos, look: [0, 0] as const }),
      readCurrentView: () => ({
        pos: currentPos,
        look: [0, 0] as const,
        timeS: 0,
        mode: 'walk' as const,
      }),
      onRingChange: () => () => {},
    } as unknown as App;

    const ctrl = attachLoreDecoder(fakeApp, {
      doc: domDoc as unknown as Document,
      win: env.win as unknown as Window,
      store,
      intervalMs: 0,
      getRingContext: () => rCtx,
      renderSender: {
        send: (_rk, state) => {
          renderedIds.push(state.items.map((it) => it.siteId));
        },
        clear: () => {},
        close: () => {},
      },
    });

    // Site scan includes hero landmark ID in script-decoder inscriptions and render items.
    const initPanel = env.events.find((e) => e.type === SCRIPT_DECODER_EVENT)
      ?.detail as ScriptDecoderPanelDetail;
    expect(initPanel.inscriptions?.some((ins) => ins.siteId === targetHero.id)).toBe(true);
    expect(renderedIds[0]?.includes(targetHero.id)).toBe(true);
    expect(env.events.some((e) => e.type === ECHO_STONES_READY_EVENT)).toBe(true);

    // Compass pip receives an initial bearing pull toward a nearby unstudied hero landmark <= 800 m.
    const initCompass = [...env.events].reverse().find((e) => e.type === COMPASS_TARGET_EVENT)
      ?.detail as CompassTargetDetail | undefined;
    expect(initCompass?.bearingDeg).toBeTypeOf('number');
    expect(initCompass?.label).toBeTruthy();

    // Late compass mount handshake replays current compass target immediately.
    const beforeReadyCount = env.events.filter((e) => e.type === COMPASS_TARGET_EVENT).length;
    env.doc.dispatchEvent({ type: COMPASS_READY_EVENT, detail: undefined });
    const compassEventsAfterReady = env.events.filter((e) => e.type === COMPASS_TARGET_EVENT);
    expect(compassEventsAfterReady.length).toBe(beforeReadyCount + 1);
    const replayedDetail = compassEventsAfterReady[compassEventsAfterReady.length - 1]?.detail as
      | CompassTargetDetail
      | undefined;
    expect(replayedDetail?.bearingDeg).toBe(initCompass?.bearingDeg);

    // Echo stone <= 800 m and closer than any hero landmark takes compass priority cleanly.
    const echoStonePos = {
      ts0: currentPos.ts0,
      s: currentPos.s,
      u: currentPos.u + 40,
      h: currentPos.h,
    };
    env.doc.dispatchEvent({
      type: ECHO_STONES_EVENT,
      detail: {
        active: true,
        stones: [{ id: 'stone-near', pos: echoStonePos, label: 'Ridge chime' }],
      },
    });
    const echoCompass = [...env.events].reverse().find((e) => e.type === COMPASS_TARGET_EVENT)
      ?.detail as CompassTargetDetail;
    expect(echoCompass.bearingDeg).toBeCloseTo(90, 0);
    expect(echoCompass.label).toBe('Ridge chime');

    // Walking right up to the hero landmark triggers authentic lore whisper with its hero siteId.
    currentPos = {
      ts0: targetHero.pos.ts0,
      s: targetHero.pos.s + 2,
      u: targetHero.pos.u,
      h: targetHero.pos.h,
    };
    ctrl.refreshNow(false);
    const whispers = env.events.filter((e) => e.type === LORE_WHISPER_EVENT);
    expect(whispers).toHaveLength(1);
    const heroWhisper = whispers[0]?.detail as LoreWhisperDetail | undefined;
    expect(heroWhisper?.siteId).toBe(targetHero.id);

    // Dispatching `first-light:next` resolves a reachable sister clue, updates compass pip, and shows a status hint.
    const inscEvent = env.events.find((e) => e.type === LORE_INSCRIPTIONS_EVENT)?.detail as
      | { ringKey?: string }
      | undefined;
    env.win.dispatchEvent({
      type: 'first-light:next',
      detail: { ringKey: inscEvent?.ringKey, target: { pos: targetHero.pos } },
    });
    const clue = ctrl.getJourneyClue();
    expect(clue).not.toBeNull();
    expect(clue?.status).toBe('active');
    const clueCompass = [...env.events].reverse().find((e) => e.type === COMPASS_TARGET_EVENT)
      ?.detail as CompassTargetDetail;
    expect(clueCompass.label).toBe(clue?.targetLabel);
    expect(typeof clueCompass.bearingDeg).toBe('number');
    const statusPill = createdEls.find((el) => el.attrs.role === 'status');
    expect(statusPill?.hidden).toBe(false);
    expect(statusPill?.textContent).toContain(`Compass: ${clue?.targetLabel}`);

    // Stopping clears the compass pip and removes event listeners cleanly.
    ctrl.stop();
    const stopCompass = [...env.events].reverse().find((e) => e.type === COMPASS_TARGET_EVENT)
      ?.detail as CompassTargetDetail;
    expect(stopCompass.bearingDeg).toBeNull();
  });

  it('resolveCompassPipTarget enforces 800 m radius, studied exclusion, echo-stone sanitization, and clue priority (#6306)', () => {
    const { spec } = ringSpecFromName('verdant-halo');
    const viewer = { ts0: 0, s: 1000, u: 0, h: 10 };
    const safeDeltaS = (a: { ts0: number; s: number }, b: { ts0: number; s: number }) =>
      b.ts0 * 1000 + b.s - (a.ts0 * 1000 + a.s);
    const stones = sanitizeEchoStoneTargets({
      active: true,
      stones: [
        { id: 'far-stone', pos: { ts0: 0, s: 1900, u: 0, h: 10 }, label: 'Far stone' },
        { id: 'too-close', pos: { ts0: 0, s: 1005, u: 0, h: 10 }, label: 'Underfoot' },
        { id: 'bad-stone', pos: { ts0: 0, s: Number.NaN, u: 0, h: 0 }, label: 'Bad' },
      ],
      nearest: { id: 'mid-stone', pos: { ts0: 0, s: 1300, u: 300, h: 10 }, label: 'Chorus stone' },
    });
    expect(stones.map((s) => s.id)).toEqual(['far-stone', 'too-close', 'mid-stone']);

    // Hero monolith > 800 m is ignored; echo stone inside 800 m (~424 m at 45 deg) wins cleanly.
    const heroFarAndNear = [
      {
        id: 'hero:monolith:1:0',
        cellS: 1,
        cellU: 0,
        archetype: 0 as const,
        kind: 'monolith' as const,
        pos: { ts0: 0, s: 1950, u: 0, h: 10 },
        scale: 1,
        heightScale: 1,
        yawRad: 0,
        distanceM: 950,
      },
      {
        id: 'hero:spire:2:0',
        cellS: 2,
        cellU: 0,
        archetype: 2 as const,
        kind: 'spire' as const,
        pos: { ts0: 0, s: 1200, u: 0, h: 10 },
        scale: 1,
        heightScale: 1,
        yawRad: 0,
        distanceM: 200,
      },
    ];

    // Unstudied spire at 200 m beats Chorus stone at 424 m.
    const spirePick = resolveCompassPipTarget({
      spec,
      viewerPos: viewer,
      journeyClue: null,
      heroLandmarks: heroFarAndNear,
      echoStones: stones,
      studiedSiteIds: new Set(),
      sanitizePos: (p) => p ?? viewer,
      safeDeltaS,
    });
    expect(spirePick).toEqual({
      bearingDeg: 0,
      label: 'trailhead spire',
      kind: 'landmark',
      siteId: 'hero:spire:2:0',
      distanceM: 200,
    });

    // Once spire is studied, falls back to Chorus stone at ~45 deg.
    const stonePick = resolveCompassPipTarget({
      spec,
      viewerPos: viewer,
      journeyClue: null,
      heroLandmarks: heroFarAndNear,
      echoStones: stones,
      studiedSiteIds: new Set(['hero:spire:2:0']),
      sanitizePos: (p) => p ?? viewer,
      safeDeltaS,
    });
    expect(stonePick?.kind).toBe('echo-stone');
    expect(stonePick?.siteId).toBe('mid-stone');
    expect(stonePick?.bearingDeg).toBe(45);

    // Out of range (> 800 m) returns null cleanly.
    const farHero = heroFarAndNear[0];
    expect(farHero).toBeDefined();
    if (!farHero) return;
    const none = resolveCompassPipTarget({
      spec,
      viewerPos: viewer,
      journeyClue: null,
      heroLandmarks: [farHero],
      echoStones: sanitizeEchoStoneTargets({ active: false, stones }),
      studiedSiteIds: new Set(),
      sanitizePos: (p) => p ?? viewer,
      safeDeltaS,
    });
    expect(none).toBeNull();
  });

  it('keeps synthetic anchor sites outside 45 m whisper range and gates proximity auto-study on >= 8 m player displacement (#6354)', () => {
    expect(LORE_WHISPER_MIN_DISPLACEMENT_M).toBe(8);
    const { spec } = ringSpecFromName('verdant-halo');
    const rCtx = ringContext(spec);
    const heroes = heroLandmarksNear(rCtx, { ts0: 0, s: 0, u: 0, h: 0 }, 8_000, 16);
    expect(heroes.length).toBeGreaterThan(0);
    const targetHero = heroes[0];
    if (!targetHero) return;

    // 1. Stationary boot near arbitrary origin places all synthetic `site:*` anchors > 45 m away (inside 180 m draw distance).
    const anchorOrigin: RingPos = { ts0: 0, s: 12, u: 0, h: 10 };
    const anchorEnv = makeStubEnv(false);
    const anchorStore = createMemoryLoreStore();
    const anchorCtrl = attachLoreDecoder(makeFakeApp('verdant-halo').app, {
      doc: anchorEnv.doc as unknown as Document,
      win: anchorEnv.win as unknown as Window,
      store: anchorStore,
      intervalMs: 0,
      getRingContext: () => rCtx,
      renderSender: { send() {}, clear() {}, close() {} },
    });
    const anchorRenderEv = anchorEnv.events.find((e) => e.type === LORE_INSCRIPTIONS_EVENT)
      ?.detail as { inscriptions?: Array<{ siteId: string; pos: RingPos }> } | undefined;
    const synthSites = (anchorRenderEv?.inscriptions ?? []).filter((ins) =>
      ins.siteId.startsWith('site:'),
    );
    expect(synthSites.length).toBeGreaterThanOrEqual(4);
    for (const ins of synthSites) {
      const ds = deltaPosS(anchorOrigin, ins.pos, spec.circumferenceM);
      const du = ins.pos.u - anchorOrigin.u;
      const dist = Math.hypot(ds, du);
      expect(dist).toBeGreaterThan(LORE_WHISPER_RANGE_M);
      expect(dist).toBeLessThan(180);
    }
    anchorCtrl.refreshNow(false);
    expect(anchorEnv.events.some((e) => e.type === LORE_WHISPER_EVENT)).toBe(false);
    anchorCtrl.stop();

    // 2. Even if spawned within 45 m of a physical hero monument, proximity auto-study stays silent until >= 8 m movement; manual study works at 0 m.
    let currentPos = {
      ts0: targetHero.pos.ts0,
      s: targetHero.pos.s + 2,
      u: targetHero.pos.u,
      h: targetHero.pos.h,
    };
    const env = makeStubEnv(false);
    const store = createMemoryLoreStore();
    const app = {
      spec,
      address: { ring: 'verdant-halo', overrides: {}, flags: [LORE_DECODER_FLAG] },
      flags: [LORE_DECODER_FLAG],
      readLiveView: () => ({ tick: 1, pos: currentPos, look: [0, 0] as const }),
      readCurrentView: () => ({
        pos: currentPos,
        look: [0, 0] as const,
        timeS: 0,
        mode: 'walk' as const,
      }),
      onRingChange: () => () => {},
    } as unknown as App;

    const ctrl = attachLoreDecoder(app, {
      doc: env.doc as unknown as Document,
      win: env.win as unknown as Window,
      store,
      intervalMs: 0,
      getRingContext: () => rCtx,
      renderSender: { send() {}, clear() {}, close() {} },
    });

    ctrl.refreshNow(false);
    expect(env.events.some((e) => e.type === LORE_WHISPER_EVENT)).toBe(false);

    // Small jitter (< 8 m) must still stay silent.
    currentPos = { ...currentPos, s: targetHero.pos.s + 6 };
    ctrl.refreshNow(false);
    expect(env.events.some((e) => e.type === LORE_WHISPER_EVENT)).toBe(false);

    // Real movement (>= 8 m) unlocks proximity whisper cleanly.
    currentPos = { ...currentPos, s: targetHero.pos.s + 12 };
    ctrl.refreshNow(false);
    const whispers = env.events.filter((e) => e.type === LORE_WHISPER_EVENT);
    expect(whispers).toHaveLength(1);
    expect((whispers[0]?.detail as LoreWhisperDetail | undefined)?.siteId).toBe(targetHero.id);
    ctrl.stop();
  });

  it('anchors carved inscriptions onto ancient Echo-Stone monoliths while preserving the >= 8 m movement whisper gate (#6415, #5375)', () => {
    const { spec } = ringSpecFromName('verdant-halo');
    const rCtx = ringContext(spec);
    const groundH = heightAt(rCtx, 12, 80, 0);
    const ancientPos: RingPos = { ts0: 12, s: 80, u: 0, h: groundH };
    const ancientId = 'ancient:clearing:12:0';
    let currentPos: RingPos = { ts0: 12, s: 82, u: 0, h: groundH };
    const env = makeStubEnv(false);
    const store = createMemoryLoreStore();
    const app = {
      spec,
      address: { ring: 'verdant-halo', overrides: {}, flags: [LORE_DECODER_FLAG] },
      flags: [LORE_DECODER_FLAG],
      readLiveView: () => ({ tick: 1, pos: currentPos, look: [0, 0] as const }),
      readCurrentView: () => ({
        pos: currentPos,
        look: [0, 0] as const,
        timeS: 0,
        mode: 'walk' as const,
      }),
      onRingChange: () => () => {},
    } as unknown as App;

    const ctrl = attachLoreDecoder(app, {
      doc: env.doc as unknown as Document,
      win: env.win as unknown as Window,
      store,
      intervalMs: 0,
      getRingContext: () => rCtx,
      renderSender: { send() {}, clear() {}, close() {} },
    });

    env.doc.dispatchEvent({
      type: ECHO_STONES_EVENT,
      detail: {
        active: true,
        stones: [{ id: ancientId, pos: ancientPos, label: 'Ancient clearing monolith' }],
      },
    });
    const lastInscEv = [...env.events].reverse().find((e) => e.type === LORE_INSCRIPTIONS_EVENT)
      ?.detail as { inscriptions?: Array<{ siteId: string }> } | undefined;
    expect(lastInscEv?.inscriptions?.some((ins) => ins.siteId === ancientId)).toBe(true);

    // Standing still or moving < 8 m inside 45 m must NOT auto-whisper.
    ctrl.refreshNow(false);
    expect(env.events.some((e) => e.type === LORE_WHISPER_EVENT)).toBe(false);
    currentPos = { ts0: 12, s: 87, u: 0, h: groundH };
    ctrl.refreshNow(false);
    expect(env.events.some((e) => e.type === LORE_WHISPER_EVENT)).toBe(false);

    // Moving >= 8 m from bootOriginPos while still <= 45 m triggers the ancient monolith whisper.
    currentPos = { ts0: 12, s: 94, u: 0, h: groundH };
    ctrl.refreshNow(false);
    const whispers = env.events.filter((e) => e.type === LORE_WHISPER_EVENT);
    expect(whispers).toHaveLength(1);
    expect((whispers[0]?.detail as LoreWhisperDetail | undefined)?.siteId).toBe(ancientId);
    ctrl.stop();
  });

  it('seeds a quiet compass pip on first-light:clue-seed without popup whispers and falls back softly to <= 6 km World Experiences (#6607)', () => {
    const { spec } = ringSpecFromName('verdant-halo');
    const rk = ringKey(spec);
    const rCtx = ringContext(spec);
    const viewer = { ts0: 0, s: 1000, u: 0, h: 10 };
    const safeDeltaS = (a: { ts0: number; s: number }, b: { ts0: number; s: number }) =>
      b.ts0 * 1000 + b.s - (a.ts0 * 1000 + a.s);

    // 1. Unit check: resolveCompassPipTarget falls back to undiscovered WorldExperienceSite <= 6 km,
    // ignores > 6 km or discovered sites, and still prioritizes active clues and <= 800 m landmarks.
    const expTargets: CompassExperienceTarget[] = sanitizeExperienceTargets(
      {
        active: true,
        ringKey: rk,
        sites: [
          {
            id: 'exp-done',
            kind: 'monolith-sanctuary',
            pos: { ts0: 2, s: 500, u: 0, h: 10 },
            discovered: true,
          },
          {
            id: 'exp-far',
            kind: 'migration-corridor',
            pos: { ts0: 8, s: 0, u: 0, h: 10 },
          },
          {
            id: 'exp-near',
            kind: 'tidal-mirror-basin',
            pos: { ts0: 4, s: 200, u: 0, h: 10 },
          },
        ],
      },
      rk,
    );
    expect(expTargets.map((s) => s.id)).toEqual(['exp-far', 'exp-near']);

    const expFallback = resolveCompassPipTarget({
      spec,
      viewerPos: viewer,
      journeyClue: null,
      heroLandmarks: [],
      echoStones: [],
      experienceSites: expTargets,
      sanitizePos: (p) => p ?? viewer,
      safeDeltaS,
    });
    expect(expFallback).toEqual({
      bearingDeg: 0,
      label: 'Tidal Mirror Basin',
      kind: 'experience',
      siteId: 'exp-near',
      distanceM: 3200,
    });

    // Nearby <= 800 m landmark still strictly outranks the 3.2 km experience fallback.
    const nearLandmarkWins = resolveCompassPipTarget({
      spec,
      viewerPos: viewer,
      journeyClue: null,
      heroLandmarks: [
        {
          id: 'hero:portal:1:0',
          cellS: 1,
          cellU: 0,
          archetype: 1,
          kind: 'portal',
          pos: { ts0: 1, s: 300, u: 0, h: 10 },
          scale: 1,
          heightScale: 1,
          yawRad: 0,
          distanceM: 300,
        },
      ],
      echoStones: [],
      experienceSites: expTargets,
      sanitizePos: (p) => p ?? viewer,
      safeDeltaS,
    });
    expect(nearLandmarkWins?.kind).toBe('landmark');

    // 2. Controller integration: emits experience-targets-ready on attach, listens to
    // experience-targets fallback, and quietly seeds clue on first-light:clue-seed without whispers.
    const env = makeStubEnv(false);
    const store = createMemoryLoreStore();
    const appExp = {
      spec,
      address: { ring: 'verdant-halo', overrides: {}, flags: [LORE_DECODER_FLAG] },
      flags: [LORE_DECODER_FLAG],
      readLiveView: () => ({ tick: 1, pos: viewer, look: [0, 0] as const }),
      readCurrentView: () => ({
        pos: viewer,
        look: [0, 0] as const,
        timeS: 0,
        mode: 'walk' as const,
      }),
      onRingChange: () => () => {},
    } as unknown as App;

    const envExp = makeStubEnv(false);
    const ctrlExp = attachLoreDecoder(appExp, {
      doc: envExp.doc as unknown as Document,
      win: envExp.win as unknown as Window,
      store: createMemoryLoreStore(),
      intervalMs: 0,
      getRingContext: () => null,
      renderSender: { send() {}, clear() {}, close() {} },
    });
    expect(envExp.events.some((e) => e.type === WORLD_EXPERIENCE_TARGETS_READY_EVENT)).toBe(true);

    // Broadcast <= 6 km experience when no clue or local hero landmark exists.
    envExp.doc.dispatchEvent({
      type: WORLD_EXPERIENCE_TARGETS_EVENT,
      detail: {
        active: true,
        ringKey: rk,
        sites: [
          { id: 'exp-near', kind: 'tidal-mirror-basin', pos: { ts0: 0, s: 4200, u: 0, h: 10 } },
        ],
      },
    });
    const expCompass = [...envExp.events].reverse().find((e) => e.type === COMPASS_TARGET_EVENT)
      ?.detail as CompassTargetDetail | undefined;
    expect(expCompass?.label).toBe('Tidal Mirror Basin');
    expect(expCompass?.bearingDeg).toBe(0);
    ctrlExp.stop();

    const ctrl = attachLoreDecoder(appExp, {
      doc: env.doc as unknown as Document,
      win: env.win as unknown as Window,
      store,
      intervalMs: 0,
      getRingContext: () => rCtx,
      renderSender: { send() {}, clear() {}, close() {} },
    });

    // Dispatch quiet early-dismiss clue seed -> resolves active clue + compass pip with zero whisper toast!
    env.win.dispatchEvent({
      type: 'first-light:clue-seed',
      detail: { ringKey: rk, pos: viewer },
    });
    const seededClue = ctrl.getJourneyClue();
    expect(seededClue?.status).toBe('active');
    expect(env.events.some((e) => e.type === LORE_WHISPER_EVENT)).toBe(false);
    const clueCompass = [...env.events].reverse().find((e) => e.type === COMPASS_TARGET_EVENT)
      ?.detail as CompassTargetDetail | undefined;
    expect(clueCompass?.label).toBe(seededClue?.targetLabel);
    expect(typeof clueCompass?.bearingDeg).toBe('number');

    ctrl.stop();
  });
});
