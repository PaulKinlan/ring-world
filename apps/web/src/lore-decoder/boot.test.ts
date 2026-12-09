// Deterministic unit and measureBudget tests for `?flags=lore-decoder` runtime bridge
// (docs/tasks/web-lore-decoder-flag.md, #1353).
import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromName } from '@arcward/ringspec';
import { LORE_CONCEPT_IDS } from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import { LORE_DECODER_FLAG } from '../flags/lore-decoder.ts';
import { attachLoreDecoder, shouldIgnoreLoreHotkey } from './boot.ts';
import { createMemoryLoreStore } from './store.ts';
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
});
