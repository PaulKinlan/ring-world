import type { CraftTelemetry, SimToMain } from '@arcward/core';
import {
  CAVES_HUD_EVENT,
  CAVES_HUD_READY_EVENT,
  RING_THERMALS_EVENT,
  RING_THERMALS_READY_EVENT,
  STORM_WATCH_DIST_M,
  WEATHER_PRECIP_HUD_EVENT,
  WEATHER_PRECIP_HUD_READY_EVENT,
} from '@arcward/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import contextualHudFlag, { CONTEXTUAL_HUD_FLAG } from '../flags/contextual-hud.ts';
import {
  attachContextualHud,
  CONTEXTUAL_HUD_CSS,
  CONTEXTUAL_HUD_PEEK_PILL_CLASS,
  CONTEXTUAL_HUD_STYLE_ID,
} from './boot.ts';
import {
  CAVES_ENCLOSURE_THRESHOLD,
  CONTEXTUAL_HUD_PEEK_KEY,
  defaultContextualHudState,
  evaluateContextualHud,
  isContextualHudCleanViewActive,
  shouldToggleContextualHudPeek,
} from './rules.ts';

// Flush lazy flag import() calls before Vitest tears down this worker (#4662, #4723).
afterEach(async () => {
  await vi.dynamicImportSettled();
});

interface StubEl {
  tagName: string;
  id: string;
  type: string;
  className: string;
  hidden: boolean;
  textContent: string;
  attrs: Map<string, string>;
  listeners: Map<string, Set<(ev: unknown) => void>>;
  removed: boolean;
  setAttribute(k: string, v: string): void;
  getAttribute(k: string): string | null;
  removeAttribute(k: string): void;
  addEventListener(type: string, fn: (ev: unknown) => void): void;
  removeEventListener(type: string, fn: (ev: unknown) => void): void;
  click(): void;
  remove(): void;
}

function makeStubEl(tagName: string): StubEl {
  const attrs = new Map<string, string>();
  const listeners = new Map<string, Set<(ev: unknown) => void>>();
  const el: StubEl = {
    tagName: tagName.toUpperCase(),
    id: '',
    type: '',
    className: '',
    hidden: false,
    textContent: '',
    attrs,
    listeners,
    removed: false,
    setAttribute(k: string, v: string) {
      attrs.set(k, v);
    },
    getAttribute(k: string) {
      return attrs.get(k) ?? null;
    },
    removeAttribute(k: string) {
      attrs.delete(k);
    },
    addEventListener(type: string, fn: (ev: unknown) => void) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: (ev: unknown) => void) {
      listeners.get(type)?.delete(fn);
    },
    click() {
      const set = listeners.get('click');
      if (set) for (const fn of set) fn({ type: 'click' });
    },
    remove() {
      el.removed = true;
    },
  };
  return el;
}

function makeStubEnv(opts?: {
  cleanHtml?: boolean;
  cleanUi?: boolean;
  openDialog?: boolean;
  ariaModal?: boolean;
  activeElement?: unknown;
}) {
  const docListeners = new Map<string, Set<(ev: unknown) => void>>();
  const winListeners = new Map<string, Set<(ev: unknown) => void>>();
  const rootAttrs = new Map<string, string>();
  const headChildren: StubEl[] = [];
  const bodyChildren: StubEl[] = [];
  const dispatched: string[] = [];

  const documentElement = {
    classList: {
      contains: (cls: string) => cls === 'aw-clean' && Boolean(opts?.cleanHtml),
    },
    setAttribute(k: string, v: string) {
      rootAttrs.set(k, v);
    },
    getAttribute(k: string) {
      return rootAttrs.get(k) ?? null;
    },
    removeAttribute(k: string) {
      rootAttrs.delete(k);
    },
  };

  const doc = {
    documentElement,
    activeElement: opts?.activeElement ?? null,
    head: {
      appendChild(el: StubEl) {
        headChildren.push(el);
        return el;
      },
    },
    body: {
      appendChild(el: StubEl) {
        bodyChildren.push(el);
        return el;
      },
    },
    createElement(tag: string) {
      return makeStubEl(tag);
    },
    getElementById(id: string) {
      return headChildren.find((el) => el.id === id && !el.removed) ?? null;
    },
    querySelector(sel: string) {
      if (sel === 'dialog[open]') return opts?.openDialog ? {} : null;
      if (sel === '[aria-modal="true"]:not([hidden])') return opts?.ariaModal ? {} : null;
      if (sel === '.aw-ui.aw-clean') return opts?.cleanUi ? {} : null;
      return null;
    },
    addEventListener(type: string, fn: (ev: unknown) => void) {
      let set = docListeners.get(type);
      if (!set) {
        set = new Set();
        docListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: (ev: unknown) => void) {
      docListeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev: { type: string; detail?: unknown }) {
      dispatched.push(ev.type);
      const set = docListeners.get(ev.type);
      if (set) for (const fn of set) fn(ev);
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
    dispatchKey(ev: Record<string, unknown>) {
      const set = winListeners.get('keydown');
      if (set) for (const fn of set) fn(ev);
    },
  };

  return {
    doc: doc as unknown as Document,
    win: win as unknown as Window & typeof globalThis,
    rootAttrs,
    headChildren,
    bodyChildren,
    dispatched,
    docListeners,
    winListeners,
    dispatchKey: win.dispatchKey,
  };
}

function makeFakeApp(initialMode: 'walk' | 'fly' = 'walk') {
  const simHandlers = new Map<string, Set<(msg: unknown) => void>>();
  const ringHandlers = new Set<(next: AppRingUpdate) => void>();

  const app = {
    flags: [CONTEXTUAL_HUD_FLAG],
    readCurrentView: () => ({
      pos: { ts0: 0, s: 0, u: 0, h: 12 },
      look: [0, 0] as const,
      timeS: 0,
      mode: initialMode,
    }),
    sim: {
      on(type: SimToMain['type'], fn: (msg: unknown) => void) {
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
    },
    onRingChange(fn: (next: AppRingUpdate) => void) {
      ringHandlers.add(fn);
      return () => {
        ringHandlers.delete(fn);
      };
    },
  } as unknown as App;

  return {
    app,
    emitSim(type: SimToMain['type'], payload: unknown) {
      const set = simHandlers.get(type);
      if (set) for (const fn of set) fn(payload);
    },
    emitRingChange(mode: 'walk' | 'fly') {
      for (const fn of ringHandlers) {
        fn({ mode } as AppRingUpdate);
      }
    },
    simHandlerCount(type: SimToMain['type']) {
      return simHandlers.get(type)?.size ?? 0;
    },
    ringHandlerCount() {
      return ringHandlers.size;
    },
  };
}

describe('contextual-hud pure rules (#2822)', () => {
  it('hides all 5 contextual panels when walking on clear surface without craft', () => {
    const state = defaultContextualHudState('walk');
    expect(evaluateContextualHud(state)).toEqual({
      thermals: false,
      'caves-hud': false,
      'weather-hud': false,
      craft: false,
      'flight-deck': false,
    });
  });

  it('shows thermals only when airborne, gliding, or piloting aerial craft', () => {
    const base = defaultContextualHudState('walk');
    expect(evaluateContextualHud({ ...base, mode: 'fly' }).thermals).toBe(true);
    expect(evaluateContextualHud({ ...base, gliding: true }).thermals).toBe(true);
    expect(evaluateContextualHud({ ...base, craftTier: 'flycycle' }).thermals).toBe(true);
    expect(evaluateContextualHud({ ...base, craftTier: 'ship' }).thermals).toBe(true);
    expect(evaluateContextualHud({ ...base, craftTier: 'suit' }).thermals).toBe(false);
    expect(evaluateContextualHud({ ...base, craftTier: 'none' }).thermals).toBe(false);
  });

  it('shows caves-hud strictly when caveActive and enclosure > 0.25', () => {
    const base = defaultContextualHudState('walk');
    expect(
      evaluateContextualHud({
        ...base,
        caveActive: true,
        caveEnclosure: CAVES_ENCLOSURE_THRESHOLD,
      })['caves-hud'],
    ).toBe(false);
    expect(
      evaluateContextualHud({ ...base, caveActive: true, caveEnclosure: 0.26 })['caves-hud'],
    ).toBe(true);
    expect(
      evaluateContextualHud({ ...base, caveActive: false, caveEnclosure: 0.9 })['caves-hud'],
    ).toBe(false);
  });

  it('shows weather-hud only during active precipitation, storm fronts, storm watch, or gale winds', () => {
    const base = defaultContextualHudState('walk');
    expect(evaluateContextualHud({ ...base, weatherActive: true })['weather-hud']).toBe(false);
    expect(
      evaluateContextualHud({
        ...base,
        weatherActive: true,
        weatherPrecipKind: 'rain',
        weatherPrecipRate: 0.01,
      })['weather-hud'],
    ).toBe(false);
    expect(
      evaluateContextualHud({
        ...base,
        weatherActive: true,
        weatherPrecipKind: 'rain',
        weatherPrecipRate: 0.2,
      })['weather-hud'],
    ).toBe(true);
    expect(
      evaluateContextualHud({
        ...base,
        weatherActive: true,
        weatherFrontPhase: 'squall',
      })['weather-hud'],
    ).toBe(true);
    expect(
      evaluateContextualHud({
        ...base,
        weatherActive: true,
        weatherStormCellDistM: STORM_WATCH_DIST_M,
      })['weather-hud'],
    ).toBe(true);
    expect(
      evaluateContextualHud({
        ...base,
        weatherActive: true,
        weatherWindSpeedMps: 15,
      })['weather-hud'],
    ).toBe(true);
    expect(
      evaluateContextualHud({
        ...base,
        weatherActive: true,
        weatherFrontPhase: 'vacuum',
        weatherStormCellDistM: 0,
        weatherWindSpeedMps: 40,
      })['weather-hud'],
    ).toBe(false);
  });

  it('shows craft and flight-deck only when mounted in a non-none craft tier', () => {
    const base = defaultContextualHudState('walk');
    for (const tier of ['suit', 'flycycle', 'ship'] as const) {
      const vis = evaluateContextualHud({ ...base, craftTier: tier });
      expect(vis.craft).toBe(true);
      expect(vis['flight-deck']).toBe(true);
    }
    const noneVis = evaluateContextualHud({ ...base, craftTier: 'none' });
    expect(noneVis.craft).toBe(false);
    expect(noneVis['flight-deck']).toBe(false);
  });

  it('peekAll reveals every contextual panel regardless of dormant state', () => {
    const state = { ...defaultContextualHudState('walk'), peekAll: true };
    expect(evaluateContextualHud(state)).toEqual({
      thermals: true,
      'caves-hud': true,
      'weather-hud': true,
      craft: true,
      'flight-deck': true,
    });
  });
});

describe('contextual-hud Alt+Shift+K hotkey guard', () => {
  const validKey = () => ({
    defaultPrevented: false,
    repeat: false,
    isComposing: false,
    keyCode: 75,
    altKey: true,
    shiftKey: true,
    ctrlKey: false,
    metaKey: false,
    code: CONTEXTUAL_HUD_PEEK_KEY,
    target: null,
  });

  it('accepts unblocked Alt+Shift+K and rejects bare KeyK, extra modifiers, repeat, and IME', () => {
    const env = makeStubEnv();
    expect(shouldToggleContextualHudPeek(validKey(), env.doc)).toBe(true);
    expect(shouldToggleContextualHudPeek({ ...validKey(), altKey: false }, env.doc)).toBe(false);
    expect(shouldToggleContextualHudPeek({ ...validKey(), shiftKey: false }, env.doc)).toBe(false);
    expect(shouldToggleContextualHudPeek({ ...validKey(), ctrlKey: true }, env.doc)).toBe(false);
    expect(shouldToggleContextualHudPeek({ ...validKey(), metaKey: true }, env.doc)).toBe(false);
    expect(shouldToggleContextualHudPeek({ ...validKey(), repeat: true }, env.doc)).toBe(false);
    expect(shouldToggleContextualHudPeek({ ...validKey(), defaultPrevented: true }, env.doc)).toBe(
      false,
    );
    expect(shouldToggleContextualHudPeek({ ...validKey(), isComposing: true }, env.doc)).toBe(
      false,
    );
    expect(shouldToggleContextualHudPeek({ ...validKey(), keyCode: 229 }, env.doc)).toBe(false);
  });

  it('blocks Alt+Shift+K in Clean View, open modal dialogs, and editable controls', () => {
    expect(shouldToggleContextualHudPeek(validKey(), makeStubEnv({ cleanHtml: true }).doc)).toBe(
      false,
    );
    expect(shouldToggleContextualHudPeek(validKey(), makeStubEnv({ cleanUi: true }).doc)).toBe(
      false,
    );
    expect(shouldToggleContextualHudPeek(validKey(), makeStubEnv({ openDialog: true }).doc)).toBe(
      false,
    );
    expect(shouldToggleContextualHudPeek(validKey(), makeStubEnv({ ariaModal: true }).doc)).toBe(
      false,
    );
    expect(
      shouldToggleContextualHudPeek(
        { ...validKey(), target: { tagName: 'INPUT', type: 'text' } as unknown as EventTarget },
        makeStubEnv().doc,
      ),
    ).toBe(false);
    expect(
      shouldToggleContextualHudPeek(
        validKey(),
        makeStubEnv({ activeElement: { tagName: 'TEXTAREA' } }).doc,
      ),
    ).toBe(false);
  });
});

describe('contextual-hud runtime controller & CSS compliance (#2822, #5106)', () => {
  it('keeps CSS strictly #5106 compliant with prefers-reduced-motion and forced-colors', () => {
    expect(CONTEXTUAL_HUD_CSS).not.toMatch(/\.aw-ui\s*\[hidden\]/);
    expect(CONTEXTUAL_HUD_CSS).toContain('prefers-reduced-motion: reduce');
    expect(CONTEXTUAL_HUD_CSS).toContain('forced-colors: active');
    expect(CONTEXTUAL_HUD_CSS).toContain('body:has(.aw-ui.aw-clean)');
  });

  it('reacts to live sim view/craft messages, HUD CustomEvents, ring swaps, Alt+Shift+K peek, and cleans up on stop', () => {
    const env = makeStubEnv();
    const fake = makeFakeApp('walk');
    const handle = attachContextualHud(fake.app, { doc: env.doc, win: env.win });

    // Initial state: all dormant panels hidden; ready events dispatched to replay existing publishers.
    expect(env.rootAttrs.get('data-chud-active')).toBe('true');
    expect(env.rootAttrs.get('data-chud-thermals')).toBe('hide');
    expect(env.rootAttrs.get('data-chud-caves')).toBe('hide');
    expect(env.rootAttrs.get('data-chud-weather')).toBe('hide');
    expect(env.rootAttrs.get('data-chud-craft')).toBe('hide');
    expect(env.rootAttrs.get('data-chud-flight-deck')).toBe('hide');
    expect(env.headChildren.some((el) => el.id === CONTEXTUAL_HUD_STYLE_ID)).toBe(true);
    const pill = env.bodyChildren.find((el) => el.className === CONTEXTUAL_HUD_PEEK_PILL_CLASS);
    expect(pill).toBeDefined();
    expect(pill?.hidden).toBe(true);
    expect(env.dispatched).toEqual([
      RING_THERMALS_READY_EVENT,
      CAVES_HUD_READY_EVENT,
      WEATHER_PRECIP_HUD_READY_EVENT,
    ]);

    // Switching to fly reveals thermals only.
    fake.emitSim('view', {
      type: 'view',
      pos: { ts0: 0, s: 0, u: 0, h: 120 },
      look: [0, 0],
      timeS: 1,
      mode: 'fly',
    });
    expect(env.rootAttrs.get('data-chud-thermals')).toBe('show');
    expect(env.rootAttrs.get('data-chud-craft')).toBe('hide');

    // Landing on foot hides thermals again unless gliding.
    fake.emitSim('view', {
      type: 'view',
      pos: { ts0: 0, s: 0, u: 0, h: 2 },
      look: [0, 0],
      timeS: 2,
      mode: 'walk',
    });
    expect(env.rootAttrs.get('data-chud-thermals')).toBe('hide');

    env.doc.dispatchEvent(
      new CustomEvent(RING_THERMALS_EVENT, {
        detail: { active: true, liftMps: 4.2, source: 'spire', gliding: true },
      }),
    );
    expect(env.rootAttrs.get('data-chud-thermals')).toBe('show');

    // Caves HUD shows only when enclosure > 0.25.
    env.doc.dispatchEvent(
      new CustomEvent(CAVES_HUD_EVENT, { detail: { active: true, enclosure: 0.25 } }),
    );
    expect(env.rootAttrs.get('data-chud-caves')).toBe('hide');
    env.doc.dispatchEvent(
      new CustomEvent(CAVES_HUD_EVENT, { detail: { active: true, enclosure: 0.62 } }),
    );
    expect(env.rootAttrs.get('data-chud-caves')).toBe('show');

    // Weather HUD shows during rain / storm.
    env.doc.dispatchEvent(
      new CustomEvent(WEATHER_PRECIP_HUD_EVENT, {
        detail: { active: true, precipKind: 'none', precipRate: 0, frontPhase: 'clear' },
      }),
    );
    expect(env.rootAttrs.get('data-chud-weather')).toBe('hide');
    env.doc.dispatchEvent(
      new CustomEvent(WEATHER_PRECIP_HUD_EVENT, {
        detail: { active: true, precipKind: 'rain', precipRate: 0.45, frontPhase: 'squall' },
      }),
    );
    expect(env.rootAttrs.get('data-chud-weather')).toBe('show');

    // Mounting craft reveals both craft and flight-deck.
    fake.emitSim('craft', { type: 'craft', tier: 'flycycle' } as unknown as CraftTelemetry);
    expect(env.rootAttrs.get('data-chud-craft')).toBe('show');
    expect(env.rootAttrs.get('data-chud-flight-deck')).toBe('show');

    // Dismounting to 'none' + ring change resets transient cave/weather/gliding state.
    fake.emitSim('craft', { type: 'craft', tier: 'none' } as unknown as CraftTelemetry);
    fake.emitRingChange('walk');
    expect(handle.getVisibility()).toEqual({
      thermals: false,
      'caves-hud': false,
      'weather-hud': false,
      craft: false,
      'flight-deck': false,
    });

    // Alt+Shift+K enables peek-all override and shows pill; clicking pill turns peek off.
    const preventDefault = vi.fn();
    env.dispatchKey({
      defaultPrevented: false,
      repeat: false,
      isComposing: false,
      keyCode: 75,
      altKey: true,
      shiftKey: true,
      ctrlKey: false,
      metaKey: false,
      code: CONTEXTUAL_HUD_PEEK_KEY,
      target: null,
      preventDefault,
    });
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(env.rootAttrs.get('data-chud-peek')).toBe('true');
    expect(env.rootAttrs.get('data-chud-caves')).toBe('show');
    expect(env.rootAttrs.get('data-chud-flight-deck')).toBe('show');
    expect(pill?.hidden).toBe(false);
    expect(pill?.getAttribute('aria-pressed')).toBe('true');

    pill?.click();
    expect(env.rootAttrs.get('data-chud-peek')).toBe('false');
    expect(env.rootAttrs.get('data-chud-caves')).toBe('hide');
    expect(pill?.hidden).toBe(true);

    // Stop tears down every listener, injected element, and attribute.
    handle.stop();
    expect(fake.simHandlerCount('view')).toBe(0);
    expect(fake.simHandlerCount('craft')).toBe(0);
    expect(fake.ringHandlerCount()).toBe(0);
    expect(env.rootAttrs.size).toBe(0);
    expect(pill?.removed).toBe(true);
    expect(env.headChildren[0]?.removed).toBe(true);
  });

  it('registers valid FeatureFlag metadata and supports immediate teardown before lazy import resolves', () => {
    expect(contextualHudFlag.name).toBe(CONTEXTUAL_HUD_FLAG);
    expect(contextualHudFlag.task).toBe('contextual-hud');
    expect(contextualHudFlag.turnsOn.length).toBeGreaterThan(10);

    const fake = makeFakeApp('walk');
    const stop = contextualHudFlag.apply?.(fake.app);
    expect(typeof stop).toBe('function');
    stop?.();
  });

  it('enforces v2 forced-colors auto/ButtonFace, 5-selector Clean View, ref-counted styles, prototype-safe sim & isolated teardown', () => {
    // WCAG forced-colors must use forced-color-adjust: auto + ButtonFace/ButtonText (never forced-color-adjust: none).
    expect(CONTEXTUAL_HUD_CSS).not.toContain('forced-color-adjust: none');
    expect(CONTEXTUAL_HUD_CSS).toContain('forced-color-adjust: auto;');
    expect(CONTEXTUAL_HUD_CSS).toContain('background: ButtonFace;');
    expect(CONTEXTUAL_HUD_CSS).toContain('body.aw-clean .aw-chud-peek-pill');
    expect(CONTEXTUAL_HUD_CSS).toContain('.aw-clean .aw-chud-peek-pill');
    expect(CONTEXTUAL_HUD_CSS).toContain('min-height: 36px;');

    // body.aw-clean, .aw-clean, and nullish inputs are safely guarded.
    const bodyCleanDoc = {
      body: { classList: { contains: (c: string) => c === 'aw-clean' } },
    } as unknown as Document;
    const bareCleanDoc = {
      querySelector: (s: string) => (s === '.aw-clean' ? {} : null),
    } as unknown as Document;
    expect(isContextualHudCleanViewActive(bodyCleanDoc)).toBe(true);
    expect(isContextualHudCleanViewActive(bareCleanDoc)).toBe(true);
    expect(shouldToggleContextualHudPeek(null as never, bodyCleanDoc)).toBe(false);
    expect(evaluateContextualHud(null)).toEqual({
      thermals: false,
      'caves-hud': false,
      'weather-hud': false,
      craft: false,
      'flight-deck': false,
    });

    // Ref-counted styles stay mounted until the last instance stops.
    const env = makeStubEnv();
    const fakeA = makeFakeApp('walk');
    const fakeB = makeFakeApp('walk');
    const h1 = attachContextualHud(fakeA.app, { doc: env.doc, win: env.win });
    const h2 = attachContextualHud(fakeB.app, { doc: env.doc, win: env.win });
    expect(env.headChildren.length).toBe(1);
    h1.stop();
    expect(env.headChildren[0]?.removed).toBe(false);

    // Prototype-inherited sim view/craft payloads are ignored cleanly.
    fakeB.emitSim('view', Object.create({ mode: 'fly' }));
    fakeB.emitSim('craft', Object.create({ tier: 'ship' }));
    expect(h2.getState().mode).toBe('walk');
    expect(h2.getState().craftTier).toBeNull();

    h2.stop();
    expect(env.headChildren[0]?.removed).toBe(true);
  });
});
