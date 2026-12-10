import type { RingPos } from '@arcward/core';
import { PROTOCOL_VERSION } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromName } from '@arcward/ringspec';
import { PHYSICAL_ARTIFACTS_EVENT, RING_THERMALS_EVENT, SCRIPT_DECODER_EVENT } from '@arcward/ui';
import { describe, expect, it } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import {
  attachExpeditionLoop,
  EXPEDITION_ACTION_EVENT,
  EXPEDITION_LOOP_CSS,
  EXPEDITION_LOOP_EVENT,
  type ExpeditionDetail,
  shouldIgnoreExpeditionHotkey,
} from './boot.ts';
import {
  computeExpeditionSummary,
  createExpeditionState,
  parseExpeditionState,
  recordExpeditionArtifacts,
  recordExpeditionAtlas,
  recordExpeditionDiscovery,
  recordExpeditionLore,
  recordExpeditionSurvey,
  recordExpeditionView,
  safeExpeditionDeltaS,
  serializeExpeditionState,
  setExpeditionSandbox,
  wrapExpeditionAbsS,
} from './state.ts';

interface FakeEl {
  tagName: string;
  id: string;
  className: string;
  textContent: string;
  hidden: boolean;
  disabled: boolean;
  title: string;
  type: string;
  children: FakeEl[];
  readonly removed: boolean;
  classList: {
    add(c: string): void;
    remove(c: string): void;
    contains(c: string): boolean;
  };
  style: { transform: string };
  setAttribute(k: string, v: string): void;
  getAttribute(k: string): string | null;
  addEventListener(ev: string, fn: () => void): void;
  click(): void;
  append(...nodes: FakeEl[]): void;
  remove(): void;
}

function makeFakeEnv() {
  const makeEl = (tag: string): FakeEl => {
    const classes = new Set<string>();
    const attrs = new Map<string, string>();
    const children: FakeEl[] = [];
    const handlers = new Map<string, Set<() => void>>();
    let removed = false;
    return {
      tagName: tag.toUpperCase(),
      id: '',
      className: '',
      textContent: '',
      hidden: false,
      disabled: false,
      title: '',
      type: '',
      children,
      get removed() {
        return removed;
      },
      classList: {
        add: (c: string) => {
          classes.add(c);
        },
        remove: (c: string) => {
          classes.delete(c);
        },
        contains: (c: string) => classes.has(c),
      },
      style: { transform: '' },
      setAttribute: (k: string, v: string) => {
        attrs.set(k, v);
      },
      getAttribute: (k: string) => attrs.get(k) ?? null,
      addEventListener: (ev: string, fn: () => void) => {
        let s = handlers.get(ev);
        if (!s) {
          s = new Set();
          handlers.set(ev, s);
        }
        s.add(fn);
      },
      click: () => {
        for (const fn of [...(handlers.get('click') ?? [])]) fn();
      },
      append: (...nodes: FakeEl[]) => {
        children.push(...nodes);
      },
      remove: () => {
        removed = true;
      },
    };
  };

  const docListeners = new Map<string, Set<(ev: Event) => void>>();
  const docEvents: CustomEvent[] = [];
  const head = makeEl('head');
  const body = makeEl('body');

  const doc = {
    head,
    body,
    activeElement: null,
    documentElement: { classList: { contains: () => false } },
    createElement: (tag: string) => makeEl(tag),
    getElementById: (id: string) => head.children.find((c) => c.id === id) ?? null,
    querySelector: () => null,
    addEventListener(type: string, fn: (ev: Event) => void) {
      let s = docListeners.get(type);
      if (!s) {
        s = new Set();
        docListeners.set(type, s);
      }
      s.add(fn);
    },
    removeEventListener(type: string, fn: (ev: Event) => void) {
      docListeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev: CustomEvent) {
      docEvents.push(ev);
      for (const fn of [...(docListeners.get(ev.type) ?? [])]) fn(ev);
      return true;
    },
  } as unknown as Document;

  const winListeners = new Map<string, Set<(ev: Event) => void>>();
  const winEvents: ExpeditionDetail[] = [];
  const win = {
    addEventListener(type: string, fn: (ev: Event) => void) {
      let s = winListeners.get(type);
      if (!s) {
        s = new Set();
        winListeners.set(type, s);
      }
      s.add(fn);
    },
    removeEventListener(type: string, fn: (ev: Event) => void) {
      winListeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev: CustomEvent<ExpeditionDetail>) {
      if (ev.type === EXPEDITION_LOOP_EVENT) winEvents.push(ev.detail);
      for (const fn of [...(winListeners.get(ev.type) ?? [])]) fn(ev);
      return true;
    },
  } as unknown as Window;

  const mem = new Map<string, string>();
  const storage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => {
      mem.set(k, v);
    },
  };

  return { doc, win, body, docListeners, docEvents, winListeners, winEvents, storage };
}

function makeFakeApp(name = 'amber-reach') {
  let spec = ringSpecFromName(name).spec;
  const sent: Array<Record<string, unknown>> = [];
  const simListeners = new Map<string, Set<(msg: unknown) => void>>();
  let ringListener: ((next: AppRingUpdate) => void) | null = null;

  const app = {
    get spec() {
      return spec;
    },
    flags: ['expedition-loop'],
    sim: {
      send(msg: Record<string, unknown>) {
        sent.push(msg);
      },
      on(type: string, fn: (msg: unknown) => void) {
        let s = simListeners.get(type);
        if (!s) {
          s = new Set();
          simListeners.set(type, s);
        }
        s.add(fn);
        return () => {
          s?.delete(fn);
        };
      },
    },
    readLiveView: () => ({ tick: 1, pos: { ts0: 0, s: 0, u: 0, h: 12 }, look: [0, 0] as const }),
    onRingChange: (fn: (next: AppRingUpdate) => void) => {
      ringListener = fn;
      return () => {
        if (ringListener === fn) ringListener = null;
      };
    },
  } as unknown as App;

  return {
    app,
    sent,
    simListeners,
    emitSim(type: string, msg: unknown) {
      for (const fn of [...(simListeners.get(type) ?? [])]) fn(msg);
    },
    swapRing(nextName: string) {
      spec = ringSpecFromName(nextName).spec;
      ringListener?.({
        spec,
        address: {
          ring: nextName,
          overrides: {},
          flags: ['expedition-loop'],
        } as unknown as AppRingUpdate['address'],
        spawn: { ts0: 0, s: 0, u: 0, h: 12 },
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

describe('expedition-loop unified progression (Lens 1 #3)', () => {
  it('progressively unlocks Glider -> Suit -> Flycycle -> Ship across Survey, Lore, Discoveries & travel, and honors Sandbox override', () => {
    let st = createExpeditionState('ring-a');
    expect(computeExpeditionSummary(st).unlockedCount).toBe(0);
    expect(computeExpeditionSummary(st).stage).toBe('survey');

    // 1 survey unlocks Glider.
    st = recordExpeditionSurvey(st, 'arch', 'Far arch');
    let sum = computeExpeditionSummary(st);
    expect(sum.highlights.find((h) => h.id === 'glider')?.unlocked).toBe(true);
    expect(sum.highlights.find((h) => h.id === 'suit')?.unlocked).toBe(false);
    expect(sum.stage).toBe('lore');

    // 1 lore sighting unlocks Flycycle; 1 discovery unlocks Suit.
    st = recordExpeditionLore(st, 1, 'Builders Pillar');
    st = recordExpeditionDiscovery(st, 'Velvet Ridge');
    sum = computeExpeditionSummary(st);
    expect(sum.highlights.find((h) => h.id === 'suit')?.unlocked).toBe(true);
    expect(sum.highlights.find((h) => h.id === 'flycycle')?.unlocked).toBe(true);
    expect(sum.highlights.find((h) => h.id === 'ship')?.unlocked).toBe(false);

    // Artifacts & Atlas snapshots reconcile monotonically; 500 m exploration unlocks Personal Ship.
    st = recordExpeditionArtifacts(st, 2, 'Chime Shard');
    st = recordExpeditionAtlas(st, 3, 4);
    st = recordExpeditionView(st, { ts0: 0, s: 0, u: 0, h: 10 }, 10_000_000);
    st = recordExpeditionView(st, { ts0: 0, s: 250, u: 0, h: 10 }, 10_000_000);
    st = recordExpeditionView(st, { ts0: 0, s: 520, u: 0, h: 10 }, 10_000_000);
    // Instant teleport (> 1500 m) does not inflate travelM.
    st = recordExpeditionView(st, { ts0: 0, s: 50_000, u: 0, h: 10 }, 10_000_000);
    expect(st.travelM).toBeCloseTo(520, 1);

    sum = computeExpeditionSummary(st);
    expect(sum.unlockedCount).toBe(4);
    expect(sum.stage).toBe('mastered');
    expect(sum.compactLine).toMatch(/4\/4 tiers/);

    // Round-trip persistence & malformed payload resilience.
    const roundTrip = parseExpeditionState('ring-a', serializeExpeditionState(st));
    expect(roundTrip.surveyCount).toBe(1);
    expect(roundTrip.loreSightings).toBe(2);
    expect(roundTrip.discoveryCount).toBe(3);
    expect(roundTrip.visitedSectors).toBe(4);
    expect(parseExpeditionState('ring-a', { v: 99, surveyCount: -5 }).surveyCount).toBe(0);
    expect(parseExpeditionState('ring-a', null).surveyCount).toBe(0);

    // Sandbox toggle unlocks all 4 tiers immediately from zero progress.
    const fresh = setExpeditionSandbox(createExpeditionState('ring-b'), true);
    const sbSum = computeExpeditionSummary(fresh);
    expect(sbSum.unlockedCount).toBe(4);
    expect(sbSum.progressRatio).toBe(1);
    expect(sbSum.stage).toBe('mastered');
  });

  it('bridges live sim + lore/artifact/thermals events, activates unlocked craft tiers, persists per ring, and tears down cleanly', () => {
    const env = makeFakeEnv();
    const { app, sent, simListeners, emitSim, swapRing } = makeFakeApp('amber-reach');

    const ctrl = attachExpeditionLoop(app, {
      doc: env.doc,
      win: env.win,
      storage: env.storage,
    });

    // Locked tier cannot activate before unlock/sandbox.
    expect(ctrl.activateHighlight('flycycle')).toBe(false);

    // Live sim & real @arcward/ui DOM events feed unified Expedition Loop seamlessly.
    emitSim('survey', { kind: 'arch' });
    env.doc.dispatchEvent(
      new CustomEvent(SCRIPT_DECODER_EVENT, {
        detail: {
          active: true,
          glyphs: [{ concept: 'origin', strokes: [], decoded: true, sightings: 2 }],
          events: [{ id: 'ev-1', yearsAgoB: 1.2, headline: 'Arch Verse I', concept: 'origin' }],
        },
      }),
    );
    env.doc.dispatchEvent(
      new CustomEvent(PHYSICAL_ARTIFACTS_EVENT, {
        detail: {
          active: true,
          counts: { bottle: 1, maxBottle: 6, chime: 0, maxChime: 4 },
          artifacts: [
            { id: 'a1', kind: 'bottle', label: 'Glass Bottle', patina: 0.2, author: 'local' },
          ],
        },
      }),
    );
    emitSim('discovery', { entry: { name: 'Amber Crest' } });
    env.doc.dispatchEvent(
      new CustomEvent(RING_THERMALS_EVENT, {
        detail: { active: true, liftMps: 4.5, source: 'terminator', gliding: true },
      }),
    );
    expect(ctrl.getState().surveyCount).toBe(1);
    expect(ctrl.getState().loreSightings).toBe(1);
    expect(ctrl.getState().artifactCount).toBe(1);
    expect(ctrl.getState().discoveryCount).toBe(1);
    expect(ctrl.getState().gliderFlights).toBe(1);
    expect(ctrl.activateHighlight('ship')).toBe(false);

    // Unlocked Flycycle sends setMode:'walk' + setCraftTier:'flycycle'.
    expect(ctrl.activateHighlight('flycycle')).toBe(true);
    expect(sent).toContainEqual({ v: PROTOCOL_VERSION, type: 'setMode', mode: 'walk' });
    expect(sent).toContainEqual({ v: PROTOCOL_VERSION, type: 'setCraftTier', tier: 'flycycle' });

    // Glider highlight dispatches EXPEDITION_ACTION_EVENT cleanly.
    expect(ctrl.activateHighlight('glider')).toBe(true);
    expect(env.docEvents.some((e) => e.type === EXPEDITION_ACTION_EVENT)).toBe(true);

    // Sandbox toggle unlocks Personal Ship immediately.
    ctrl.setSandbox(true);
    expect(ctrl.activateHighlight('ship')).toBe(true);
    expect(sent).toContainEqual({ v: PROTOCOL_VERSION, type: 'setCraftTier', tier: 'ship' });

    // Ring hot-swap isolates per-ring state cleanly.
    swapRing('kulnon-berosrus');
    expect(ctrl.getState().surveyCount).toBe(0);
    expect(ctrl.getState().sandboxUnlocked).toBe(false);

    // Switching back restores persisted progress for amber-reach.
    swapRing('amber-reach');
    expect(ctrl.getState().surveyCount).toBe(1);
    expect(ctrl.getState().sandboxUnlocked).toBe(true);

    // Bottom-center layout clears both PERFORMANCE (top-right) and PRIVACY (bottom-right).
    const expStyle = env.doc.getElementById('aw-expedition-style');
    expect(expStyle?.textContent).toContain('left: 50%; bottom: 12px; transform: translateX(-50%)');

    // Stop tears down DOM and every listener cleanly.
    const panel = env.body.children.find((c) => c.className === 'aw-expedition-panel');
    ctrl.stop();
    ctrl.stop();
    expect(panel?.removed).toBe(true);
    expect(simListeners.get('view')?.size ?? 0).toBe(0);
    expect(simListeners.get('survey')?.size ?? 0).toBe(0);
    expect(env.docListeners.get(SCRIPT_DECODER_EVENT)?.size ?? 0).toBe(0);
    expect(env.docListeners.get(PHYSICAL_ARTIFACTS_EVENT)?.size ?? 0).toBe(0);
    expect(env.docListeners.get(RING_THERMALS_EVENT)?.size ?? 0).toBe(0);
    expect(env.winListeners.get('keydown')?.size ?? 0).toBe(0);
  });

  it('guards Alt+Shift+E hotkey against wrong modifiers, repeats, inputs, modals, and Clean View', () => {
    const mkDoc = (clean: boolean, modal = false) =>
      ({
        activeElement: null,
        documentElement: { classList: { contains: (c: string) => clean && c === 'aw-clean' } },
        querySelector: (sel: string) => {
          if (modal && sel.includes('dialog')) return {};
          if (clean && sel.includes('aw-clean')) return {};
          return null;
        },
      }) as unknown as Document;

    const mkKey = (overrides: Partial<KeyboardEvent> = {}) =>
      ({
        code: 'KeyE',
        altKey: true,
        shiftKey: true,
        ctrlKey: false,
        metaKey: false,
        repeat: false,
        defaultPrevented: false,
        target: null,
        ...overrides,
      }) as KeyboardEvent;

    expect(shouldIgnoreExpeditionHotkey(mkKey(), mkDoc(false))).toBe(false);
    // Stub document lacking querySelector must NOT evaluate as Clean View.
    expect(
      shouldIgnoreExpeditionHotkey(mkKey(), { activeElement: null } as unknown as Document),
    ).toBe(false);
    expect(shouldIgnoreExpeditionHotkey(mkKey({ altKey: false }), mkDoc(false))).toBe(true);
    expect(shouldIgnoreExpeditionHotkey(mkKey({ repeat: true }), mkDoc(false))).toBe(true);
    expect(shouldIgnoreExpeditionHotkey(mkKey(), mkDoc(true))).toBe(true);
    expect(shouldIgnoreExpeditionHotkey(mkKey(), mkDoc(false, true))).toBe(true);
  });

  it('stays well inside its 0.10 ms per-view CPU budget', async () => {
    let st = createExpeditionState('ring-bench');
    const origin: RingPos = { ts0: 0, s: 0, u: 0, h: 10 };
    st = recordExpeditionView(st, origin, 10_000_000);

    const steps = 1_000;
    const m = await measureBudget(
      () => {
        let cur = st;
        for (let i = 1; i <= steps; i++) {
          cur = recordExpeditionView(cur, { ts0: 0, s: i * 0.5, u: 0, h: 10 }, 10_000_000);
        }
      },
      { rounds: 3, warmups: 1 },
    );
    const perViewMs = m.normalisedMs / steps;
    console.info(
      `[web-expedition-loop] recordView=${(perViewMs * 1000).toFixed(2)} us/view (budget 100 us, factor=${m.runnerFactor.toFixed(2)})`,
    );
    // Real budget <= 0.10 ms/view; Rule-9 10x CI cap = 1.0 ms.
    expect(perViewMs).toBeLessThan(1.0);
  });

  it('guards ts0 overflow, prototype-inherited persisted/event payloads, CSS parity, and IME/composedPath hotkeys', () => {
    const circM = 1_048_576;
    const hugeA: RingPos = { ts0: 1e305, s: 1e308, u: 0, h: 10 };
    const hugeB: RingPos = { ts0: -1e305, s: -1e308, u: 0, h: 10 };
    expect(Number.isFinite(wrapExpeditionAbsS(hugeA, circM))).toBe(true);
    expect(Number.isFinite(safeExpeditionDeltaS(hugeA, hugeB, circM))).toBe(true);

    // Prototype-inherited persisted state is rejected cleanly.
    const protoPersisted = Object.create({ v: 1, surveyCount: 99, sandboxUnlocked: true });
    const parsed = parseExpeditionState('ring-proto', protoPersisted);
    expect(parsed.surveyCount).toBe(0);
    expect(parsed.sandboxUnlocked).toBe(false);
    expect(createExpeditionState('ring-arr', [] as never).sandboxUnlocked).toBe(false);

    // CSS hygiene: zero !important, 5 Clean View selectors, 100dvw clamp, mobile 36px before forced-colors.
    expect(EXPEDITION_LOOP_CSS).not.toContain('!important');
    expect(EXPEDITION_LOOP_CSS).toContain('html.aw-clean .aw-expedition-panel');
    expect(EXPEDITION_LOOP_CSS).toContain('body.aw-clean .aw-expedition-panel');
    expect(EXPEDITION_LOOP_CSS).toContain('.aw-clean .aw-expedition-panel');
    expect(EXPEDITION_LOOP_CSS).toContain('.aw-ui.aw-clean .aw-expedition-panel');
    expect(EXPEDITION_LOOP_CSS).toContain('body:has(.aw-ui.aw-clean) .aw-expedition-panel');
    expect(EXPEDITION_LOOP_CSS).toContain('calc(100dvw - 2rem)');
    expect(EXPEDITION_LOOP_CSS.indexOf('@media (max-width: 680px)')).toBeGreaterThan(-1);
    expect(EXPEDITION_LOOP_CSS.indexOf('@media (max-width: 680px)')).toBeLessThan(
      EXPEDITION_LOOP_CSS.indexOf('@media (forced-colors: active)'),
    );

    // Hotkey guards IME keyCode 229, deep composedPath(), aria-modal, and body.aw-clean.
    const baseKey = {
      code: 'KeyE',
      altKey: true,
      shiftKey: true,
      ctrlKey: false,
      metaKey: false,
      repeat: false,
      defaultPrevented: false,
      target: null,
    } as unknown as KeyboardEvent;
    expect(
      shouldIgnoreExpeditionHotkey(
        { ...baseKey, keyCode: 229 } as unknown as KeyboardEvent,
        { activeElement: null } as unknown as Document,
      ),
    ).toBe(true);
    expect(
      shouldIgnoreExpeditionHotkey(
        {
          ...baseKey,
          composedPath: () => [{ tagName: 'DIV' }, { tagName: 'TEXTAREA' }],
        } as unknown as KeyboardEvent,
        { activeElement: null } as unknown as Document,
      ),
    ).toBe(true);
    expect(
      shouldIgnoreExpeditionHotkey(baseKey, {
        activeElement: null,
        body: { classList: { contains: (c: string) => c === 'aw-clean' } },
      } as unknown as Document),
    ).toBe(true);
  });
});
