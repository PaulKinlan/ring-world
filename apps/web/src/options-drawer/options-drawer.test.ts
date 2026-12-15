// Deterministic Node tests for Unified In-Game Options Drawer & Wave 1–3 Flag Graduation
// & Field Exploration Pack (#2330, decisions 2026-12-09-graduate-flags-to-core-with-options & #2219).
import { absS, parseFlags, type RingSpec } from '@arcward/core';
import { frameDayFractionAt } from '@arcward/light';
import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromName } from '@arcward/ringspec';
import { A11Y_SETTINGS_CHANGE_EVENT, A11Y_SETTINGS_STORAGE_KEY } from '@arcward/ui';
import { describe, expect, it, vi } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import optionsDrawerFlag from '../flags/options-drawer.ts';
import { PERF_HUD_CHANGE_EVENT } from '../perf-profiler/toggle.ts';
import { allFlags, type FeatureFlag } from '../skeleton/flags.ts';
import { LIVING_RING_DEFAULT_FLAGS, SKELETON_DEFAULT_FLAGS } from '../skeleton/wire.ts';
import {
  attachOptionsDrawer,
  HABITAT_CHANGED_EVENT,
  HABITAT_SELECT_EVENT,
  OPTIONS_DRAWER_CSS,
  OPTIONS_DRAWER_HOTKEY_LABEL,
  OPTIONS_DRAWER_STYLE_ID,
  shouldHandleOptionsDrawerEscape,
  shouldToggleOptionsDrawerKey,
} from './boot.ts';
import { connectLifeDensity } from './life-density.ts';
import {
  buildFieldPackOverrides,
  buildOptionsReloadFlagList,
  CAMERA_FOV_CHANGE_EVENT,
  clampCameraFovDeg,
  countOptionsByCategory,
  countRingTravelPackEnabled,
  DEFAULT_CAMERA_FOV_DEG,
  DEFAULT_OPTIONS_PREFERENCES,
  FIELD_EXPLORATION_PACK_FLAGS,
  filterOptionCatalog,
  GRADUATED_CORE_FLAGS,
  isFieldPackFullyEnabled,
  isLivingRingOptedOutByUmbrella,
  isOptionOptedOut,
  isRingTravelPackEnabled,
  LIVING_RING_OPTION_FLAGS,
  loadOptionsPreferences,
  MAX_CAMERA_FOV_DEG,
  MIN_CAMERA_FOV_DEG,
  normalizeOptionsPreferences,
  OPTION_CATEGORIES,
  OPTION_TOGGLE_CATALOG,
  OPTIONS_DRAWER_FLAG,
  OPTIONS_STORAGE_KEY,
  RING_TRAVEL_PACK_FLAGS,
  resolveEffectiveOptionEnabled,
  resolveGraduatedBootFlags,
  resolveWave1BootFlags,
  saveOptionsPreferences,
  setRingTravelPackEnabled,
  WAVE1_GRADUATED_CORE_FLAGS,
  WAVE2_GRADUATED_CORE_FLAGS,
  WAVE3_GRADUATED_CORE_FLAGS,
} from './preferences.ts';

function makeMemoryStorage(): Storage & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
    getItem: (k: string) => store.get(k) ?? null,
    key: (i: number) => Array.from(store.keys())[i] ?? null,
    removeItem: (k: string) => {
      store.delete(k);
    },
    setItem: (k: string, v: string) => {
      store.set(k, String(v));
    },
  };
}

interface FakeEl {
  tag: string;
  id: string;
  className: string;
  type: string;
  min: string;
  max: string;
  step: string;
  value: string;
  placeholder: string;
  textContent: string;
  hidden: boolean;
  open: boolean;
  disabled: boolean;
  dataset: Record<string, string>;
  attrs: Map<string, string>;
  listeners: Map<string, Set<(ev: unknown) => void>>;
  children: FakeEl[];
  parent: FakeEl | null;
  focusCount: number;
  classList: { contains: (c: string) => boolean };
  setAttribute: (k: string, v: string) => void;
  getAttribute: (k: string) => string | null;
  removeAttribute: (k: string) => void;
  addEventListener: (t: string, fn: (ev: unknown) => void) => void;
  removeEventListener: (t: string, fn: (ev: unknown) => void) => void;
  appendChild: (c: FakeEl) => FakeEl;
  replaceChildren: (...c: FakeEl[]) => void;
  remove: () => void;
  showModal: () => void;
  close: () => void;
  focus: () => void;
  click: () => void;
  dispatch: (t: string, ev?: unknown) => void;
  contains: (target: unknown) => boolean;
  getBoundingClientRect: () => { left: number; right: number; top: number; bottom: number };
  querySelectorAll: (sel: string) => FakeEl[];
  querySelector: (sel: string) => FakeEl | null;
}

function createFakeDom() {
  const docListeners = new Map<string, Set<(ev: unknown) => void>>();
  const winListeners = new Map<string, Set<(ev: unknown) => void>>();
  const dispatchedDoc: Array<{ type: string; detail: unknown }> = [];
  let cleanView = false;
  let search = '';
  const storage = makeMemoryStorage();

  const makeEl = (tag: string): FakeEl => {
    const el: FakeEl = {
      tag: tag.toUpperCase(),
      id: '',
      className: '',
      type: '',
      min: '',
      max: '',
      step: '',
      value: '',
      placeholder: '',
      textContent: '',
      hidden: false,
      open: false,
      disabled: false,
      dataset: {},
      attrs: new Map(),
      listeners: new Map(),
      children: [],
      parent: null,
      focusCount: 0,
      classList: {
        contains: (c: string) => el.className.split(/\s+/).includes(c),
      },
      setAttribute(k: string, v: string) {
        this.attrs.set(k, v);
      },
      getAttribute(k: string) {
        return this.attrs.get(k) ?? null;
      },
      removeAttribute(k: string) {
        this.attrs.delete(k);
      },
      addEventListener(t: string, fn: (ev: unknown) => void) {
        let s = this.listeners.get(t);
        if (!s) {
          s = new Set();
          this.listeners.set(t, s);
        }
        s.add(fn);
      },
      removeEventListener(t: string, fn: (ev: unknown) => void) {
        this.listeners.get(t)?.delete(fn);
      },
      appendChild(c: FakeEl) {
        if (c.parent) {
          const idx = c.parent.children.indexOf(c);
          if (idx >= 0) c.parent.children.splice(idx, 1);
        }
        c.parent = this;
        this.children.push(c);
        return c;
      },
      replaceChildren(...c: FakeEl[]) {
        for (const old of this.children) old.parent = null;
        this.children = [];
        for (const item of c) this.appendChild(item);
      },
      remove() {
        if (!this.parent) return;
        const idx = this.parent.children.indexOf(this);
        if (idx >= 0) this.parent.children.splice(idx, 1);
        this.parent = null;
      },
      showModal() {
        this.open = true;
      },
      close() {
        this.open = false;
        this.dispatch('close');
      },
      focus() {
        this.focusCount += 1;
      },
      click() {
        this.dispatch('click', { type: 'click', target: this, preventDefault: () => undefined });
      },
      dispatch(t: string, ev?: unknown) {
        const event = ev ?? { type: t, target: this, preventDefault: () => undefined };
        for (const fn of this.listeners.get(t) ?? []) fn(event);
      },
      contains(target: unknown) {
        let cur = target as FakeEl | null;
        while (cur) {
          if (cur === this) return true;
          cur = cur.parent;
        }
        return false;
      },
      getBoundingClientRect() {
        return { left: 100, right: 600, top: 80, bottom: 520 };
      },
      querySelectorAll(sel: string) {
        const out: FakeEl[] = [];
        const walk = (n: FakeEl) => {
          if (sel === 'dialog[open]' && n.tag === 'DIALOG' && n.open) out.push(n);
          if (
            sel.startsWith('[data-option-toggle=') &&
            n.dataset.optionToggle === sel.slice(21, -2)
          ) {
            out.push(n);
          }
          for (const ch of n.children) walk(ch);
        };
        walk(this);
        return out;
      },
      querySelector(sel: string) {
        return this.querySelectorAll(sel)[0] ?? null;
      },
    };
    return el;
  };

  const root = makeEl('html');
  const head = makeEl('head');
  const body = makeEl('body');
  body.classList = { contains: (c: string) => c === 'aw-clean' && cleanView };
  root.appendChild(head);
  root.appendChild(body);

  const findById = (n: FakeEl, id: string): FakeEl | null => {
    if (n.id === id) return n;
    for (const c of n.children) {
      const hit = findById(c, id);
      if (hit) return hit;
    }
    return null;
  };

  const doc = {
    head,
    body,
    documentElement: {
      classList: { contains: (c: string) => c === 'aw-clean' && cleanView },
    },
    activeElement: null as unknown,
    createElement: (tag: string) => makeEl(tag),
    getElementById: (id: string) => findById(root, id),
    querySelector: (sel: string) => root.querySelector(sel),
    querySelectorAll: (sel: string) => root.querySelectorAll(sel),
    addEventListener(type: string, fn: (ev: unknown) => void) {
      let s = docListeners.get(type);
      if (!s) {
        s = new Set();
        docListeners.set(type, s);
      }
      s.add(fn);
    },
    removeEventListener(type: string, fn: (ev: unknown) => void) {
      docListeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev: { type: string; detail?: unknown }) {
      dispatchedDoc.push({ type: ev.type, detail: ev.detail });
      for (const fn of docListeners.get(ev.type) ?? []) fn(ev);
      return true;
    },
  };

  const win = {
    localStorage: storage,
    location: {
      origin: 'https://arcward.app',
      pathname: '/r/amber-hollow',
      get search() {
        return search;
      },
      set search(v: string) {
        search = v;
      },
      hash: '',
      href: 'https://arcward.app/r/amber-hollow',
      assign: vi.fn(),
    },
    addEventListener(type: string, fn: (ev: unknown) => void) {
      let s = winListeners.get(type);
      if (!s) {
        s = new Set();
        winListeners.set(type, s);
      }
      s.add(fn);
    },
    removeEventListener(type: string, fn: (ev: unknown) => void) {
      winListeners.get(type)?.delete(fn);
    },
  };

  return {
    doc,
    win,
    head,
    body,
    storage,
    docListeners,
    winListeners,
    dispatchedDoc,
    setCleanView: (v: boolean) => {
      cleanView = v;
    },
    setSearch: (v: string) => {
      search = v;
      win.location.href = `https://arcward.app/r/amber-hollow${v}`;
    },
  };
}

describe('options-drawer & Wave 1 Flag Graduation (#10443, Refs #2219)', () => {
  it('registers lazy flag cleanly without cold-boot defaults violation', () => {
    expect(optionsDrawerFlag.name).toBe(OPTIONS_DRAWER_FLAG);
    expect(optionsDrawerFlag.task).toBe('feat-core-options-drawer-w1');
    expect(SKELETON_DEFAULT_FLAGS).not.toContain(OPTIONS_DRAWER_FLAG);
  });

  it('normalizes options preferences safely, defends prototype pollution, and computes Wave 1 + URL override flags', () => {
    const poisoned = JSON.parse(
      '{"__proto__":{"polluted":true},"flagOverrides":{"__proto__":true,"__PROTO__":true,"EXPEDITION-JOURNAL":true,"contextual-hud":false,"bad flag!":true},"audioMuted":true}',
    );
    const norm = normalizeOptionsPreferences(poisoned);
    expect(norm.audioMuted).toBe(true);
    expect(norm.flagOverrides['expedition-journal']).toBe(true);
    expect(norm.flagOverrides['contextual-hud']).toBe(false);
    expect(Object.hasOwn(norm.flagOverrides, '__proto__')).toBe(false);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();

    // Missing / corrupt storage returns defaults cleanly.
    const storage = makeMemoryStorage();
    expect(loadOptionsPreferences(storage)).toEqual(DEFAULT_OPTIONS_PREFERENCES);
    storage.setItem(OPTIONS_STORAGE_KEY, '{corrupt');
    expect(loadOptionsPreferences(storage)).toEqual(DEFAULT_OPTIONS_PREFERENCES);
    expect(saveOptionsPreferences(norm, storage)).toBe(true);
    expect(loadOptionsPreferences(storage)).toEqual(norm);

    // Wave 1 boot flags respect persisted overrides and ?flags=no-<name> / -<name>.
    const wave1Default = resolveWave1BootFlags('', DEFAULT_OPTIONS_PREFERENCES, []);
    for (const f of WAVE1_GRADUATED_CORE_FLAGS) {
      expect(wave1Default).toContain(f);
    }
    const optedOut = resolveWave1BootFlags('?flags=no-controls-guide,-ui-adaptive-scrim', norm, [
      'instant-class-switch',
    ]);
    expect(optedOut).not.toContain('controls-guide');
    expect(optedOut).not.toContain('ui-adaptive-scrim');
    expect(optedOut).not.toContain('contextual-hud'); // persisted false in norm
    expect(optedOut).not.toContain('instant-class-switch'); // already active
    expect(optedOut).toContain('expedition-journal'); // persisted true in norm
    expect(optedOut).toContain('a11y-settings');

    expect(isOptionOptedOut(parseFlags('?flags=no-quick-jump'), 'quick-jump')).toBe(true);
    expect(
      resolveEffectiveOptionEnabled(
        'quick-jump',
        { version: 1, flagOverrides: { 'quick-jump': true }, audioMuted: false, fovDeg: 80 },
        parseFlags('?flags=no-quick-jump'),
        new Set(),
      ),
    ).toBe(false);

    // Catalog covers all 4 categories cleanly and filters accurately.
    expect(OPTION_CATEGORIES.map((c) => c.id)).toEqual([
      'world-visuals',
      'craft-exploration',
      'audio-captions',
      'hud-comfort',
    ]);
    expect(OPTION_TOGGLE_CATALOG.length).toBeGreaterThanOrEqual(20);
    expect(filterOptionCatalog('minimap', 'craft-exploration').map((i) => i.flag)).toEqual([
      'ring-minimap',
    ]);
    expect(
      buildOptionsReloadFlagList('?flags=expedition-journal', ['expedition-journal'], {
        version: 1,
        flagOverrides: { 'oneill-cylinder': true, 'render-hifi': false },
        audioMuted: false,
        fovDeg: 80,
      }),
    ).toEqual(['expedition-journal', 'no-render-hifi', 'oneill-cylinder']);
  });

  it('switches to a banded habitat at physical noon using resolved flags, not URL flags', async () => {
    const env = createFakeDom();
    const updates: AppRingUpdate[] = [];
    const app = {
      spec: ringSpecFromName('glasshouse', {}).spec,
      address: { ring: 'glasshouse', overrides: {}, flags: [], t: 0.5 },
      flags: ['oneill-cylinder', 'cylinder-light-sources'],
      updateRing: (next: AppRingUpdate) => updates.push(next),
    } as unknown as App;
    const ctrl = attachOptionsDrawer(app, {
      doc: env.doc as unknown as Document,
      win: env.win as unknown as Window,
      storage: env.storage,
      availableFlags: [],
      // Keep this clock test independent of the lazy renderer import.
      applyHabitatSpec: (base) => ({ ...base, ends: 'caps', bands: 6 }),
    });
    try {
      await ctrl.selectHabitat('banded-habitat');
      expect(updates).toHaveLength(1);
      for (const { spec, spawn, timeS } of updates) {
        expect(frameDayFractionAt(spec, absS(spawn), timeS, true)).toBeCloseTo(0.5, 10);
      }
    } finally {
      ctrl.stop();
    }
  });

  it('hydrates Wave 1 core flags live, toggles live vs reload options, switches Closed/Banded habitats, syncs a11y/mute, and guards modal/CSS hygiene', async () => {
    const env = createFakeDom();
    const spec = ringSpecFromName('amber-hollow', { ringClass: 'tuned' }).spec;
    const updates: AppRingUpdate[] = [];
    const simSent: unknown[] = [];
    let activeSpec: RingSpec = spec;

    const app = {
      get spec() {
        return activeSpec;
      },
      address: { ring: 'amber-hollow', overrides: { ringClass: 'tuned' }, flags: [] },
      flags: [],
      sim: {
        send: vi.fn((m: unknown) => simSent.push(m)),
      },
      readCurrentView: () => ({
        pos: { ts0: 0, s: 100, u: 0, h: 12 },
        look: [0, 0] as const,
        timeS: 0,
        mode: 'walk' as const,
      }),
      updateRing: vi.fn((next: AppRingUpdate) => {
        activeSpec = next.spec;
        updates.push(next);
      }),
      onRingChange: () => () => undefined,
    } as unknown as App;

    const appliedEvents: string[] = [];
    const stoppedEvents: string[] = [];
    const mockFlags: FeatureFlag[] = [
      ...WAVE1_GRADUATED_CORE_FLAGS.map<FeatureFlag>((name) => ({
        name,
        task: `t-${name}`,
        turnsOn: name,
        apply: () => {
          appliedEvents.push(name);
          return () => stoppedEvents.push(name);
        },
      })),
      {
        name: 'expedition-journal',
        task: 'feat-web-expedition-journal',
        turnsOn: 'journal',
        apply: () => {
          appliedEvents.push('expedition-journal');
          return () => stoppedEvents.push('expedition-journal');
        },
      },
      {
        name: 'oneill-cylinder',
        task: 'oneill-cylinder-renderer',
        turnsOn: 'cylinder',
        configure: () => undefined,
        apply: () => undefined,
      },
    ];

    const navigated: string[] = [];
    const ctrl = attachOptionsDrawer(app, {
      doc: env.doc as unknown as Document,
      win: env.win as unknown as Window,
      storage: env.storage,
      availableFlags: mockFlags,
      navigate: (url) => navigated.push(url),
      applyHabitatSpec: (base, presetId) => ({
        ...base,
        ends: 'caps',
        bands: presetId === 'banded-habitat' ? 6 : 1,
      }),
    });

    // Wave 1 core flags hydrated immediately on attach without touching skeleton/flags.ts.
    for (const f of WAVE1_GRADUATED_CORE_FLAGS) {
      expect(appliedEvents).toContain(f);
    }

    // Live toggle activates expedition-journal in-page with 0 reload.
    expect(ctrl.toggleOption('expedition-journal', true)).toBe(true);
    expect(appliedEvents).toContain('expedition-journal');
    expect(ctrl.pendingReloadCount).toBe(0);
    expect(loadOptionsPreferences(env.storage).flagOverrides['expedition-journal']).toBe(true);

    expect(ctrl.toggleOption('expedition-journal', false)).toBe(false);
    expect(stoppedEvents).toContain('expedition-journal');

    // Reload-required option queues banner + builds clean reload URL.
    ctrl.toggleOption('oneill-cylinder', true);
    expect(ctrl.pendingReloadCount).toBe(1);
    const reloadUrl = ctrl.applyReload();
    expect(reloadUrl).toContain('oneill-cylinder');
    expect(navigated).toEqual([reloadUrl]);

    // Habitat switching works live via direct API AND cancelable CustomEvent from Preset Picker.
    await ctrl.selectHabitat('banded-habitat');
    expect(ctrl.habitat).toBe('banded-habitat');
    expect(updates.at(-1)?.spec.ends).toBe('caps');
    expect(updates.at(-1)?.spec.bands).toBe(6);
    expect(
      env.dispatchedDoc.some(
        (e) =>
          e.type === HABITAT_CHANGED_EVENT &&
          (e.detail as { presetId?: string }).presetId === 'banded-habitat',
      ),
    ).toBe(true);

    let defaultPrevented = false;
    for (const fn of env.docListeners.get(HABITAT_SELECT_EVENT) ?? []) {
      fn({
        type: HABITAT_SELECT_EVENT,
        detail: { presetId: 'closed-habitat', ends: 'caps', bands: 1 },
        preventDefault: () => {
          defaultPrevented = true;
        },
      });
    }
    await Promise.resolve();
    expect(defaultPrevented).toBe(true);
    expect(ctrl.habitat).toBe('closed-habitat');
    expect(updates.at(-1)?.spec.ends).toBe('caps');
    expect(updates.at(-1)?.spec.bands).toBe(1);

    // Quick Mute & Comfort toggles update `arcward.a11y.v1` and emit `A11Y_SETTINGS_CHANGE_EVENT`.
    const muteBtn = env.body.querySelector('[data-option-toggle="controls-guide"]')
      ? env.body.children[1]
      : null;
    expect(muteBtn).not.toBeNull();
    ctrl.setOpen(true);
    expect(ctrl.open).toBe(true);
    const dialog = env.body.children.find((c) => c.tag === 'DIALOG');
    const trigger = env.body.children.find((c) => c.className === 'aw-opt-trigger');
    expect(dialog?.open).toBe(true);
    expect(dialog?.getAttribute('closedby')).toBe('any');
    expect(trigger?.getAttribute('aria-expanded')).toBe('true');

    const postMessage = vi.fn();
    const disconnect = connectLifeDensity({ postMessage }, '', false);
    const serene = env.doc.getElementById('life-density-serene');
    const rich = env.doc.getElementById('life-density-rich');
    expect(serene?.getAttribute('aria-checked')).toBe('true');
    serene?.dispatch('keydown', { key: 'ArrowRight', preventDefault: vi.fn() });
    expect(rich?.getAttribute('aria-checked')).toBe('true');
    expect(rich?.focusCount).toBe(1);
    expect(loadOptionsPreferences(env.storage).lifeDensity).toBe('rich');
    expect(postMessage).toHaveBeenLastCalledWith({ __arcwardLifeDensity: 'rich' });
    disconnect();

    // Find Mute button & High Contrast button inside rendered dialog.
    const findAllMatching = (root: FakeEl, pred: (e: FakeEl) => boolean): FakeEl[] => {
      const acc: FakeEl[] = [];
      const walk = (n: FakeEl) => {
        if (pred(n)) acc.push(n);
        for (const ch of n.children) walk(ch);
      };
      walk(root);
      return acc;
    };
    const muteControl = dialog
      ? findAllMatching(dialog, (e) => e.dataset.role === 'mute-audio')[0]
      : undefined;
    muteControl?.click();
    expect(loadOptionsPreferences(env.storage).audioMuted).toBe(true);
    const storedA11y = JSON.parse(env.storage.getItem(A11Y_SETTINGS_STORAGE_KEY) ?? '{}') as {
      ambienceGain?: number;
      effectsGain?: number;
    };
    expect(storedA11y.ambienceGain).toBe(0);
    expect(storedA11y.effectsGain).toBe(0);
    expect(env.dispatchedDoc.some((e) => e.type === A11Y_SETTINGS_CHANGE_EVENT)).toBe(true);

    // Range slider updates a11y storage live (uiScale -> 150%).
    const uiSlider = dialog
      ? findAllMatching(dialog, (e) => e.dataset.a11ySlider === 'uiScale')[0]
      : undefined;
    expect(uiSlider).toBeDefined();
    if (uiSlider) {
      uiSlider.value = '150';
      uiSlider.dispatch('input');
      const afterSlider = JSON.parse(env.storage.getItem(A11Y_SETTINGS_STORAGE_KEY) ?? '{}') as {
        uiScale?: number;
      };
      expect(afterSlider.uiScale).toBe(1.5);
    }

    // Escape clears search query before closing dialog, then closes on next Escape.
    const searchBox = dialog
      ? findAllMatching(dialog, (e) => e.className === 'aw-opt-search')[0]
      : undefined;
    expect(searchBox).toBeDefined();
    if (searchBox) {
      searchBox.value = 'minimap';
      searchBox.dispatch('input');
      for (const fn of env.winListeners.get('keydown') ?? []) {
        fn({
          code: 'Escape',
          key: 'Escape',
          keyCode: 27,
          altKey: false,
          shiftKey: false,
          ctrlKey: false,
          metaKey: false,
          repeat: false,
          isComposing: false,
          defaultPrevented: false,
          preventDefault: () => undefined,
        });
      }
      expect(ctrl.open).toBe(true);
      expect(searchBox.value).toBe('');
    }

    // Native dialog.close() syncs open state & Clean View focus suppression.
    dialog?.close();
    expect(ctrl.open).toBe(false);
    expect(trigger?.getAttribute('aria-expanded')).toBe('false');
    expect(trigger?.focusCount).toBe(1);

    ctrl.setOpen(true);
    env.setCleanView(true);
    dialog?.close();
    expect(ctrl.open).toBe(false);
    expect(trigger?.focusCount).toBe(1);
    env.setCleanView(false);

    // Hotkey & Escape guards (IME 229, Clean View, modifiers).
    expect(
      shouldToggleOptionsDrawerKey(
        {
          code: 'Comma',
          key: '<',
          altKey: true,
          shiftKey: true,
          ctrlKey: false,
          metaKey: false,
          repeat: false,
          isComposing: false,
          keyCode: 188,
          defaultPrevented: false,
          target: null,
        } as unknown as KeyboardEvent,
        env.doc as unknown as Document,
      ),
    ).toBe(true);
    expect(
      shouldToggleOptionsDrawerKey(
        {
          code: 'Comma',
          key: '<',
          altKey: true,
          shiftKey: true,
          keyCode: 229,
        } as unknown as KeyboardEvent,
        env.doc as unknown as Document,
      ),
    ).toBe(false);
    const otherModal = env.doc.createElement('dialog');
    otherModal.open = true;
    otherModal.setAttribute('open', '');
    env.doc.body.appendChild(otherModal);
    expect(
      shouldToggleOptionsDrawerKey(
        {
          code: 'Comma',
          key: '<',
          altKey: true,
          shiftKey: true,
          ctrlKey: false,
          metaKey: false,
          repeat: false,
          isComposing: false,
          keyCode: 188,
          defaultPrevented: false,
          target: null,
        } as unknown as KeyboardEvent,
        env.doc as unknown as Document,
        (dialog ?? null) as unknown as Element | null,
      ),
    ).toBe(false);
    otherModal.remove();
    expect(
      shouldHandleOptionsDrawerEscape(
        {
          code: 'Escape',
          key: 'Escape',
          keyCode: 27,
          altKey: false,
          shiftKey: false,
          ctrlKey: false,
          metaKey: false,
          repeat: false,
          isComposing: false,
          defaultPrevented: false,
        } as unknown as KeyboardEvent,
        env.doc as unknown as Document,
        (dialog ?? null) as unknown as Element | null,
      ),
    ).toBe(true);

    // #5106 CSS hygiene + IP hygiene + hotkey label checks.
    expect(OPTIONS_DRAWER_HOTKEY_LABEL).toBe('Alt+Shift+,');
    expect(OPTIONS_DRAWER_CSS).not.toContain('!important');
    expect(OPTIONS_DRAWER_CSS).not.toContain('.aw-ui[hidden]');
    expect(OPTIONS_DRAWER_CSS).toContain('forced-colors: active');
    expect(OPTIONS_DRAWER_CSS).toContain('prefers-reduced-motion: reduce');
    expect(OPTIONS_DRAWER_CSS).toContain('body:has(.aw-ui.aw-clean)');
    expect(OPTIONS_DRAWER_CSS).toContain('@supports (content-visibility: auto)');
    expect(OPTIONS_DRAWER_CSS).toContain('@supports (reading-flow: flex-visual)');
    expect(OPTIONS_DRAWER_CSS).toContain('@supports (reading-flow: grid-rows)');
    expect(OPTIONS_DRAWER_CSS).toContain('@supports (text-box: trim-both cap alphabetic)');
    expect(OPTIONS_DRAWER_CSS).toContain('@supports (color: contrast-color(red))');
    expect(OPTIONS_DRAWER_CSS).toContain('@starting-style');
    expect(OPTIONS_DRAWER_CSS.indexOf('@media (forced-colors: active)')).toBeGreaterThan(
      OPTIONS_DRAWER_CSS.indexOf('contrast-color(#0d5478)'),
    );
    expect(env.doc.getElementById(OPTIONS_DRAWER_STYLE_ID)).not.toBeNull();

    // Full teardown removes style, DOM nodes, listeners & delegated live flags cleanly.
    ctrl.stop();
    expect(env.doc.getElementById(OPTIONS_DRAWER_STYLE_ID)).toBeNull();
    expect(env.winListeners.get('keydown')?.size ?? 0).toBe(0);
    expect(env.docListeners.get(HABITAT_SELECT_EVENT)?.size ?? 0).toBe(0);
    for (const f of WAVE1_GRADUATED_CORE_FLAGS) {
      expect(stoppedEvents).toContain(f);
    }
  });

  it('keeps every catalog defaultOn in exact parity with the real core default (anti-drift across Flag Graduation Waves)', () => {
    // "Reset to Core Defaults" and `buildOptionsReloadFlagList` (`no-<flag>` opt-outs) both read
    // `defaultOn`, so it must match what a bare page actually boots. A flag is on by default when
    // its flag file says `defaultEnabled: true`, when the skeleton boots it (`SKELETON_DEFAULT_FLAGS`,
    // e.g. the M1.5 hi-fi visual stack), or when this drawer hydrates it (`GRADUATED_CORE_FLAGS`,
    // e.g. Wave 1 `ui-survey-callouts` / `a11y-settings`).
    const registeredMap = new Map(allFlags().map((f) => [f.name, f]));
    const skeletonDefaults = new Set<string>(SKELETON_DEFAULT_FLAGS);
    const drawerGraduated = new Set<string>(GRADUATED_CORE_FLAGS);
    const mismatches: string[] = [];
    let flagFileDefaults = 0;

    for (const item of OPTION_TOGGLE_CATALOG) {
      const registered = registeredMap.get(item.flag);
      const flagFileDefault = registered?.defaultEnabled === true;
      if (flagFileDefault) flagFileDefaults++;
      const coreDefault =
        flagFileDefault || skeletonDefaults.has(item.flag) || drawerGraduated.has(item.flag);
      if (item.defaultOn !== coreDefault) {
        mismatches.push(`${item.flag}: catalog defaultOn=${item.defaultOn}, core=${coreDefault}`);
      }
      // A graduated flag file must never be shown as off-by-default in the drawer.
      if (flagFileDefault) expect(item.defaultOn, item.flag).toBe(true);
      // Every catalog entry is either a registered flag file or a skeleton/package default.
      expect(registered !== undefined || skeletonDefaults.has(item.flag), item.flag).toBe(true);
    }
    expect(mismatches).toEqual([]);
    expect(flagFileDefaults).toBeGreaterThanOrEqual(10);

    // Waves 4–6 graduations + Slice 2B-1 demotions (#5374).
    const byFlag = new Map(OPTION_TOGGLE_CATALOG.map((item) => [item.flag, item]));
    for (const f of ['photo-mode', 'audio-director']) {
      expect(registeredMap.get(f)?.defaultEnabled, f).toBe(true);
      expect(byFlag.get(f)?.defaultOn, f).toBe(true);
    }
    for (const f of ['world-lab', 'sound-mixer']) {
      expect(registeredMap.get(f)?.defaultEnabled, f).toBeUndefined();
      expect(byFlag.get(f)?.defaultOn, f).toBe(false);
    }
    // Demo presence stays off until live presence ships (2026-12-11-hide-demo-presence-until-real).
    expect(registeredMap.get('sky-arch-beacons')?.defaultEnabled).toBe(false);
    expect(byFlag.get('sky-arch-beacons')?.defaultOn).toBe(false);

    // Disabling a default-on live flag now persists a `no-<flag>` opt-out across reloads.
    expect(
      buildOptionsReloadFlagList('', [], {
        version: 1,
        flagOverrides: { 'audio-director': false, 'photo-mode': false },
        audioMuted: false,
        fovDeg: 80,
      }),
    ).toEqual(['no-audio-director', 'no-photo-mode']);
  });

  it('enforces Wave 2/3 & Field Pack (#2330) catalog uniqueness, immutability, live-vs-reload fidelity, and IP cleanliness (#8544)', () => {
    expect(Object.isFrozen(OPTION_CATEGORIES)).toBe(true);
    expect(Object.isFrozen(OPTION_TOGGLE_CATALOG)).toBe(true);
    expect(Object.isFrozen(WAVE1_GRADUATED_CORE_FLAGS)).toBe(true);
    expect(Object.isFrozen(WAVE2_GRADUATED_CORE_FLAGS)).toBe(true);
    expect(Object.isFrozen(WAVE3_GRADUATED_CORE_FLAGS)).toBe(true);
    expect(Object.isFrozen(GRADUATED_CORE_FLAGS)).toBe(true);
    expect(Object.isFrozen(FIELD_EXPLORATION_PACK_FLAGS)).toBe(true);
    expect(Object.isFrozen(RING_TRAVEL_PACK_FLAGS)).toBe(true);
    expect(Object.isFrozen(DEFAULT_OPTIONS_PREFERENCES)).toBe(true);
    expect(Object.isFrozen(DEFAULT_OPTIONS_PREFERENCES.flagOverrides)).toBe(true);
    expect(FIELD_EXPLORATION_PACK_FLAGS).toHaveLength(10);
    expect(RING_TRAVEL_PACK_FLAGS).toHaveLength(6);
    expect([...RING_TRAVEL_PACK_FLAGS]).toEqual([
      'chord-drive',
      'coriolis-hops',
      'rim-ascender',
      'ring-thermals',
      'hydro-skimmer',
      'craft',
    ]);

    const validCategories = new Set(OPTION_CATEGORIES.map((c) => c.id));
    const seenIds = new Set<string>();
    const seenFlags = new Set<string>();
    const registeredMap = new Map(allFlags().map((f) => [f.name, f]));
    const ipBannedRe =
      /\b(niven|ringworld|kzin|scrith|rama|gundam|nms|island[- ]?three|heaven['’]?s[- ]?river)\b/i;

    for (const cat of OPTION_CATEGORIES) {
      expect(Object.isFrozen(cat)).toBe(true);
      expect(ipBannedRe.test(`${cat.label} ${cat.summary}`)).toBe(false);
    }
    expect(ipBannedRe.test(OPTIONS_DRAWER_CSS)).toBe(false);

    for (const item of OPTION_TOGGLE_CATALOG) {
      expect(Object.isFrozen(item)).toBe(true);
      expect(seenIds.has(item.id)).toBe(false);
      expect(seenFlags.has(item.flag)).toBe(false);
      seenIds.add(item.id);
      seenFlags.add(item.flag);
      expect(validCategories.has(item.category)).toBe(true);
      expect(item.label.trim().length).toBeGreaterThan(0);
      expect(item.description.trim().length).toBeGreaterThan(0);
      expect(ipBannedRe.test(`${item.label} ${item.description}`)).toBe(false);

      const registered = registeredMap.get(item.flag);
      if (registered && item.applyMode === 'live') {
        expect(registered.configure).toBeUndefined();
      }
    }

    // Verify every required Wave 2, Wave 3, Field Exploration Pack (#2330), and utility entry exists.
    const byFlag = new Map(OPTION_TOGGLE_CATALOG.map((item) => [item.flag, item]));
    for (const f of GRADUATED_CORE_FLAGS) {
      expect(byFlag.get(f)?.defaultOn).toBe(true);
    }
    const expectedShortcuts: Record<string, string> = {
      'field-guide': 'Alt+Shift+3',
      'expedition-journal': 'Alt+Shift+1',
      'ring-minimap': 'Alt+Shift+5',
      'flight-autopilot': 'Alt+Shift+=',
      'ring-thermals': 'L',
      'chord-drive': 'G / H',
      'coriolis-hops': 'Alt+Shift+\\',
      'rim-ascender': "Alt+Shift+'",
      'hydro-skimmer': 'Alt+Shift+Home',
      'field-journal': 'J',
      'echo-stones': 'N',
      waypoints: 'Shift+M',
      'eclipse-watch': 'Shift+E',
      'star-compass': 'Alt+Shift+C',
      'biome-scanner': 'Shift+J',
      'outpost-radio': 'Alt+Shift+R',
      'thermal-radar': 'Alt+Shift+.',
      'arch-lens': 'Alt+Shift+X',
      'ring-codex': 'Alt+Shift+[',
      'flythrough-tours': 'Shift+Z',
      'sound-mixer': 'Alt+Shift+4',
      'perf-profiler': 'Alt+Shift+O',
      'photo-mode': 'Shift+P',
      'sky-arch-beacons': 'U',
    };
    for (const [flag, shortcut] of Object.entries(expectedShortcuts)) {
      expect(byFlag.get(flag)?.shortcut).toBe(shortcut);
    }
    expect(byFlag.get('four-tier-quality')?.applyMode).toBe('reload');
    expect(byFlag.get('weather-precip')?.applyMode).toBe('reload');
    expect(byFlag.get('echo-stones')?.applyMode).toBe('reload');
    expect(byFlag.get('models')?.applyMode).toBe('reload');
    expect(byFlag.get('perf-profiler')?.label).toBe('FPS & Perf HUD');
    expect(byFlag.get('four-tier-quality')?.label).toBe('4-Tier Quality Preset');

    // Hardened storage normalization blocks __proto__, constructor, prototype and returns frozen objects.
    const poisoned = JSON.parse(
      '{"flagOverrides":{"__proto__":true,"constructor":true,"prototype":true,"waypoints":true,"outpost-radio":false}}',
    );
    const norm = normalizeOptionsPreferences(poisoned);
    expect(Object.isFrozen(norm)).toBe(true);
    expect(Object.isFrozen(norm.flagOverrides)).toBe(true);
    expect(Object.hasOwn(norm.flagOverrides, '__proto__')).toBe(false);
    expect(Object.hasOwn(norm.flagOverrides, 'constructor')).toBe(false);
    expect(Object.hasOwn(norm.flagOverrides, 'prototype')).toBe(false);
    expect(norm.flagOverrides.waypoints).toBe(true);
    expect(norm.flagOverrides['outpost-radio']).toBe(false);

    // Wave 1–3 boot flag resolver honors activeAppFlags, no-<name>/-<name>, and persisted overrides.
    const gradBoot = resolveGraduatedBootFlags('?flags=no-audio-stings,-ui-adaptive-scrim', norm, [
      'craft',
      'controls-guide',
    ]);
    expect(gradBoot).not.toContain('audio-stings');
    expect(gradBoot).not.toContain('ui-adaptive-scrim');
    expect(gradBoot).not.toContain('craft');
    expect(gradBoot).not.toContain('controls-guide');
    expect(gradBoot).toContain('audio-ambience');
    expect(gradBoot).toContain('a11y-settings');
    expect(gradBoot).toContain('waypoints');

    // Legacy ambient-mixer is retired onto sound-mixer (#6568).
    expect(byFlag.has('ambient-mixer')).toBe(false);
    expect(FIELD_EXPLORATION_PACK_FLAGS).toContain('sound-mixer');
    expect(FIELD_EXPLORATION_PACK_FLAGS).not.toContain('ambient-mixer');

    // Search/filter matches label, description, flag, and shortcut accurately.
    expect(filterOptionCatalog('Alt+Shift+4').map((i) => i.flag)).toEqual(['sound-mixer']);
    expect(filterOptionCatalog('Shift+Z').map((i) => i.flag)).toEqual(['flythrough-tours']);
    expect(filterOptionCatalog('polar sweep').map((i) => i.flag)).toEqual(['thermal-radar']);
    expect(filterOptionCatalog('perf-profiler').map((i) => i.flag)).toEqual(['perf-profiler']);
    expect(filterOptionCatalog('coriolis', 'craft-exploration').map((i) => i.flag)).toEqual([
      'coriolis-hops',
    ]);
    expect(filterOptionCatalog('sky-track', 'craft-exploration').map((i) => i.flag)).toEqual([
      'rim-ascender',
    ]);
    expect(filterOptionCatalog('hydrofoil', 'craft-exploration').map((i) => i.flag)).toEqual([
      'hydro-skimmer',
    ]);
    expect(filterOptionCatalog('Alt+Shift+Home').map((i) => i.flag)).toEqual(['hydro-skimmer']);
    expect(filterOptionCatalog('chord-drive').map((i) => i.flag)).toEqual(['chord-drive']);

    // All 6 Ring-Native Travel Mechanics (#173) are in craft-exploration with live applyMode.
    for (const f of RING_TRAVEL_PACK_FLAGS) {
      const entry = byFlag.get(f);
      expect(entry).toBeDefined();
      expect(entry?.category).toBe('craft-exploration');
      expect(entry?.applyMode).toBe('live');
    }
    // Ring Travel Pack (#173): all 5 standalone travel mechanics demoted to opt-in under #5374; craft stays ON.
    expect(byFlag.get('chord-drive')?.defaultOn).toBe(false);
    expect(byFlag.get('coriolis-hops')?.defaultOn).toBe(false);
    expect(byFlag.get('rim-ascender')?.defaultOn).toBe(false);
    expect(byFlag.get('hydro-skimmer')?.defaultOn).toBe(false);
    expect(byFlag.get('craft')?.defaultOn).toBe(true);

    // Category count badges sum to `all` for empty and filtered queries.
    const allCounts = countOptionsByCategory('');
    expect(allCounts.all).toBe(OPTION_TOGGLE_CATALOG.length);
    expect(
      allCounts['world-visuals'] +
        allCounts['craft-exploration'] +
        allCounts['audio-captions'] +
        allCounts['hud-comfort'],
    ).toBe(allCounts.all);
    const radioCounts = countOptionsByCategory('outpost-radio');
    expect(radioCounts.all).toBe(1);
    expect(radioCounts['craft-exploration']).toBe(1);
    expect(radioCounts['audio-captions']).toBe(0);

    // Field Pack helper enables/disables all 10 cleanly.
    const packOn = buildFieldPackOverrides(DEFAULT_OPTIONS_PREFERENCES, true);
    expect(isFieldPackFullyEnabled(packOn, new Set(), new Set())).toBe(true);
    const packOff = buildFieldPackOverrides(packOn, false);
    expect(isFieldPackFullyEnabled(packOff, new Set(), new Set())).toBe(false);

    // Ring Travel Pack (#173) helpers count and toggle all 6 cleanly (honoring URL opt-outs).
    // Only `craft` stays default-on under #5374 Slice 2B-1, so 1/6 travel mechanics start active.
    expect(countRingTravelPackEnabled(DEFAULT_OPTIONS_PREFERENCES, new Set(), new Set())).toBe(1);
    expect(isRingTravelPackEnabled(DEFAULT_OPTIONS_PREFERENCES, new Set(), new Set())).toBe(false);
    const defaultsOff = setRingTravelPackEnabled(DEFAULT_OPTIONS_PREFERENCES, false);
    expect(countRingTravelPackEnabled(defaultsOff, new Set(), new Set())).toBe(0);
    expect(isRingTravelPackEnabled(defaultsOff, new Set(), new Set())).toBe(false);
    const travelOn = setRingTravelPackEnabled(DEFAULT_OPTIONS_PREFERENCES, true);
    expect(countRingTravelPackEnabled(travelOn, new Set(), new Set())).toBe(6);
    expect(isRingTravelPackEnabled(travelOn, new Set(), new Set())).toBe(true);
    expect(
      countRingTravelPackEnabled(travelOn, parseFlags('?flags=no-hydro-skimmer'), new Set()),
    ).toBe(5);
    expect(
      isRingTravelPackEnabled(travelOn, parseFlags('?flags=no-hydro-skimmer'), new Set()),
    ).toBe(false);
    const travelOff = setRingTravelPackEnabled(travelOn, false);
    expect(countRingTravelPackEnabled(travelOff, new Set(), new Set())).toBe(0);
    expect(isRingTravelPackEnabled(travelOff, new Set(), new Set())).toBe(false);
    expect(buildOptionsReloadFlagList('', ['craft', 'chord-drive'], travelOff)).toContain(
      'no-craft',
    );
  });

  it('updates category count badges, clears search on first Escape and closes on second, toggles Field Pack (All 10), and resets to core defaults', () => {
    const env = createFakeDom();
    const spec = ringSpecFromName('amber-hollow', { ringClass: 'tuned' }).spec;
    const app = {
      spec,
      address: { ring: 'amber-hollow', overrides: { ringClass: 'tuned' }, flags: [] },
      flags: ['craft'],
      onRingChange: () => () => undefined,
    } as unknown as App;

    const applied: string[] = [];
    const stopped: string[] = [];
    // Provide a mix of registered flags and intentionally omit some in-flight #2330 flags to test graceful handling.
    const liveMockNames = [
      ...WAVE1_GRADUATED_CORE_FLAGS,
      'expedition-journal',
      'ring-thermals',
      'chord-drive',
      'coriolis-hops',
      'rim-ascender',
      'waypoints',
      'eclipse-watch',
      'star-compass',
      'biome-scanner',
    ];
    const mockFlags: FeatureFlag[] = liveMockNames.map((name) => ({
      name,
      task: `t-${name}`,
      turnsOn: name,
      apply: () => {
        applied.push(name);
        return () => stopped.push(name);
      },
    }));

    const ctrl = attachOptionsDrawer(app, {
      doc: env.doc as unknown as Document,
      win: env.win as unknown as Window,
      storage: env.storage,
      availableFlags: mockFlags,
    });
    ctrl.setOpen(true);

    const dialog = env.body.children.find((c) => c.tag === 'DIALOG');
    expect(dialog).toBeDefined();
    const findAll = (root: FakeEl, pred: (e: FakeEl) => boolean): FakeEl[] => {
      const out: FakeEl[] = [];
      const walk = (n: FakeEl) => {
        if (pred(n)) out.push(n);
        for (const ch of n.children) walk(ch);
      };
      walk(root);
      return out;
    };

    // Wave 1–3 live defaults hydrated while already-active `craft` was not double-applied.
    expect(applied).toContain('controls-guide');
    expect(applied).toContain('contextual-hud');
    expect(applied).not.toContain('expedition-journal');
    expect(applied).not.toContain('craft');

    // Category count badges match total catalog initially.
    const allBadge = dialog
      ? findAll(dialog, (e) => e.dataset.categoryCount === 'all')[0]
      : undefined;
    const audioBadge = dialog
      ? findAll(dialog, (e) => e.dataset.categoryCount === 'audio-captions')[0]
      : undefined;
    expect(allBadge?.textContent).toBe(String(OPTION_TOGGLE_CATALOG.length));
    expect(audioBadge?.textContent).toBe(String(countOptionsByCategory('')['audio-captions']));

    // Typing search query updates count badges live; non-matching query renders empty state.
    const searchBox = dialog
      ? findAll(dialog, (e) => e.className === 'aw-opt-search')[0]
      : undefined;
    expect(searchBox).toBeDefined();
    if (searchBox && dialog) {
      searchBox.value = 'Alt+Shift+4';
      searchBox.dispatch('input');
      expect(allBadge?.textContent).toBe('1');
      expect(audioBadge?.textContent).toBe('1');

      searchBox.value = 'zzzz-no-match';
      searchBox.dispatch('input');
      expect(allBadge?.textContent).toBe('0');
      expect(findAll(dialog, (e) => e.className === 'aw-opt-empty')).toHaveLength(1);

      const fireEscape = () => {
        for (const fn of env.winListeners.get('keydown') ?? []) {
          fn({
            code: 'Escape',
            key: 'Escape',
            keyCode: 27,
            altKey: false,
            shiftKey: false,
            ctrlKey: false,
            metaKey: false,
            repeat: false,
            isComposing: false,
            defaultPrevented: false,
            preventDefault: () => undefined,
            stopPropagation: () => undefined,
          });
        }
      };
      // First Escape clears filter without closing drawer; second Escape closes drawer.
      fireEscape();
      expect(ctrl.open).toBe(true);
      expect(searchBox.value).toBe('');
      expect(allBadge?.textContent).toBe(String(OPTION_TOGGLE_CATALOG.length));
      fireEscape();
      expect(ctrl.open).toBe(false);
    }

    // One-click Field Pack (All 10) toggles all 10 cleanly (graceful for unregistered flags too).
    ctrl.setOpen(true);
    const fieldPackBtn = dialog
      ? findAll(dialog, (e) => e.dataset.role === 'field-pack-toggle')[0]
      : undefined;
    expect(fieldPackBtn?.getAttribute('aria-pressed')).toBe('false');
    fieldPackBtn?.click();
    expect(fieldPackBtn?.getAttribute('aria-pressed')).toBe('true');
    const savedAfterPack = loadOptionsPreferences(env.storage);
    for (const f of FIELD_EXPLORATION_PACK_FLAGS) {
      expect(savedAfterPack.flagOverrides[f]).toBe(true);
    }
    expect(applied).toContain('waypoints');
    expect(applied).toContain('biome-scanner');

    // Clicking Field Pack again turns all 10 off and stops the live ones.
    fieldPackBtn?.click();
    expect(fieldPackBtn?.getAttribute('aria-pressed')).toBe('false');
    expect(stopped).toContain('waypoints');
    expect(stopped).toContain('biome-scanner');

    // Re-enable pack, then click Reset to Core Defaults to verify clean full restoration.
    fieldPackBtn?.click();
    const resetBtn = dialog
      ? findAll(dialog, (e) => e.dataset.role === 'reset-options')[0]
      : undefined;
    expect(resetBtn?.textContent).toBe('Reset to Core Defaults');
    resetBtn?.click();
    expect(loadOptionsPreferences(env.storage)).toEqual(DEFAULT_OPTIONS_PREFERENCES);
    expect(fieldPackBtn?.getAttribute('aria-pressed')).toBe('false');

    // One-click Ring Travel Pack (All 6) sits next to Field Pack & Reset, updates active count badge,
    // and gracefully skips unregistered `hydro-skimmer` without throwing or queuing reloads.
    const travelPackBtn = dialog
      ? findAll(dialog, (e) => e.dataset.role === 'ring-travel-pack-toggle')[0]
      : undefined;
    const travelPackBadge = dialog
      ? findAll(dialog, (e) => e.dataset.role === 'ring-travel-pack-count')[0]
      : undefined;
    expect(travelPackBtn).toBeDefined();
    expect(travelPackBtn?.children[0]?.textContent).toBe('Ring Travel Pack (All 6)');
    expect(travelPackBtn?.parent).toBe(fieldPackBtn?.parent);
    // Only `craft` stays default-on under #5374 Slice 2B-1, so 1/6 travel mechanics start active (`aria-pressed="false"`).
    expect(travelPackBtn?.getAttribute('aria-pressed')).toBe('false');
    expect(travelPackBadge?.textContent).toBe('1/6');

    // First click enables all 6 travel mechanics (`6/6`, `aria-pressed="true"`).
    travelPackBtn?.click();
    expect(travelPackBtn?.getAttribute('aria-pressed')).toBe('true');
    expect(travelPackBadge?.textContent).toBe('6/6');
    const savedAfterTravel = loadOptionsPreferences(env.storage);
    for (const f of RING_TRAVEL_PACK_FLAGS) {
      expect(savedAfterTravel.flagOverrides[f] ?? true).toBe(true);
    }
    expect(applied).toContain('chord-drive');
    expect(applied).toContain('coriolis-hops');
    expect(applied).toContain('rim-ascender');

    // Clicking while all 6 are on turns all 6 off (`0/6`).
    travelPackBtn?.click();
    expect(travelPackBtn?.getAttribute('aria-pressed')).toBe('false');
    expect(travelPackBadge?.textContent).toBe('0/6');
    // Boot-loaded `craft` (in `app.flags`) queues 1 reload when disabled via the pack.
    expect(ctrl.pendingReloadCount).toBe(1);

    // Clicking restores all 6 (`6/6`), then disabling one drops badge to `5/6`.
    travelPackBtn?.click();
    expect(travelPackBtn?.getAttribute('aria-pressed')).toBe('true');
    expect(travelPackBadge?.textContent).toBe('6/6');
    expect(ctrl.pendingReloadCount).toBe(0);
    expect(ctrl.toggleOption('coriolis-hops', false)).toBe(false);
    expect(travelPackBtn?.getAttribute('aria-pressed')).toBe('false');
    expect(travelPackBadge?.textContent).toBe('5/6');
    expect(stopped).toContain('coriolis-hops');

    // Clicking restores all 6 (`6/6`), then clicking while all 6 are on turns them off and stops the live ones.
    travelPackBtn?.click();
    expect(travelPackBtn?.getAttribute('aria-pressed')).toBe('true');
    expect(travelPackBadge?.textContent).toBe('6/6');
    travelPackBtn?.click();
    expect(travelPackBtn?.getAttribute('aria-pressed')).toBe('false');
    expect(travelPackBadge?.textContent).toBe('0/6');
    expect(stopped).toContain('rim-ascender');
    expect(stopped).toContain('chord-drive');
    expect(ctrl.pendingReloadCount).toBe(1);

    // Direct controller API + Reset to Core Defaults restores core (`1/6`) state cleanly.
    expect(ctrl.toggleRingTravelPack(true)).toBe(true);
    expect(travelPackBadge?.textContent).toBe('6/6');
    expect(ctrl.toggleOption('rim-ascender', false)).toBe(false);
    expect(travelPackBadge?.textContent).toBe('5/6');
    resetBtn?.click();
    expect(travelPackBtn?.getAttribute('aria-pressed')).toBe('false');
    expect(travelPackBadge?.textContent).toBe('1/6');
    expect(ctrl.pendingReloadCount).toBe(0);

    ctrl.stop();
    expect(ctrl.toggleRingTravelPack(true)).toBe(false);
  });

  it('meets search/filter + category count CPU budget (< 0.10 ms real) via measureBudget', async () => {
    // Real budget: < 0.10 ms/call for live keystroke filtering + category/pack badge counting (Rule 9 10x CI cap = 1.0 ms).
    const queries = [
      '',
      'minimap',
      'Alt+Shift+4',
      'thermal',
      'compass',
      'eclipse',
      'perf',
      'coriolis',
      'ascender',
      'hydro-skimmer',
      'chord-drive',
    ];
    const emptySet = new Set<string>();
    const ITERS = 400;
    const m = await measureBudget(
      () => {
        for (let i = 0; i < ITERS; i++) {
          const q = queries[i % queries.length] ?? '';
          filterOptionCatalog(q, 'all');
          countOptionsByCategory(q);
          countRingTravelPackEnabled(DEFAULT_OPTIONS_PREFERENCES, emptySet, emptySet);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );
    const perCallMs = m.normalisedMs / ITERS;
    // eslint-disable-next-line no-console
    console.log(
      `[options-drawer/web] filter+count normalised=${perCallMs.toFixed(5)} ms/call (raw=${(m.ms / ITERS).toFixed(5)} ms, factor=${m.runnerFactor.toFixed(2)}, budget=0.10 ms)`,
    );
    expect(perCallMs).toBeLessThan(0.1 * 10);
  });

  it('shares arcward.options.v1 with the ⚙ Options panel and clears its FPS override when the counter is hidden elsewhere (#4741)', () => {
    const env = createFakeDom();
    // ⚙ Options panel keys already in the shared object must survive a Drawer save.
    env.storage.setItem(
      OPTIONS_STORAGE_KEY,
      '{"quality":"low","uiScale":1.5,"showPerfHud":true,"__proto__":{"x":1}}',
    );
    const app = {
      address: { ring: 'amber-hollow', overrides: {}, flags: [] },
      flags: [],
      onRingChange: () => () => undefined,
    } as unknown as App;
    const perfStops: string[] = [];
    const ctrl = attachOptionsDrawer(app, {
      doc: env.doc as unknown as Document,
      win: env.win as unknown as Window,
      storage: env.storage,
      availableFlags: [
        {
          name: 'perf-profiler',
          task: 'perf-profiler',
          turnsOn: 'fps',
          apply: () => () => perfStops.push('perf-profiler'),
        },
      ],
    });
    expect(ctrl.toggleOption('perf-profiler', true)).toBe(true);
    const raw = JSON.parse(env.storage.getItem(OPTIONS_STORAGE_KEY) ?? '{}');
    expect(raw).toMatchObject({ quality: 'low', uiScale: 1.5, showPerfHud: true, version: 1 });
    expect(raw.flagOverrides['perf-profiler']).toBe(true);

    const fire = (detail: unknown) => {
      for (const fn of env.docListeners.get(PERF_HUD_CHANGE_EVENT) ?? []) {
        fn({ type: PERF_HUD_CHANGE_EVENT, detail });
      }
    };
    // Its own flag stop and "on" events are ignored (no feedback loop).
    fire({ active: false, source: 'flag', flag: 'perf-profiler' });
    fire({ active: true, source: 'option', flag: 'perf-profiler' });
    expect(loadOptionsPreferences(env.storage).flagOverrides['perf-profiler']).toBe(true);
    // Chip Off: Drawer override cleared, live flag stopped, panel keys still intact.
    fire({ active: false, source: 'option', flag: 'perf-profiler' });
    expect(loadOptionsPreferences(env.storage).flagOverrides['perf-profiler']).toBe(false);
    expect(perfStops).toEqual(['perf-profiler']);
    expect(JSON.parse(env.storage.getItem(OPTIONS_STORAGE_KEY) ?? '{}').uiScale).toBe(1.5);

    ctrl.stop();
    expect(env.docListeners.get(PERF_HUD_CHANGE_EVENT)?.size ?? 0).toBe(0);

    // setItem-only storage still saves (no merge source).
    const writes: string[] = [];
    expect(
      saveOptionsPreferences(DEFAULT_OPTIONS_PREFERENCES, { setItem: (_k, v) => writes.push(v) }),
    ).toBe(true);
    expect(JSON.parse(writes[0] ?? '{}')).toEqual(DEFAULT_OPTIONS_PREFERENCES);
  });

  it('clamps, persists, resets, and live-updates Field of View (50°–110°, default 80°) with 0 B cold-boot static imports (#4857)', () => {
    expect(DEFAULT_CAMERA_FOV_DEG).toBe(80);
    expect(MIN_CAMERA_FOV_DEG).toBe(50);
    expect(MAX_CAMERA_FOV_DEG).toBe(110);
    expect(clampCameraFovDeg(undefined)).toBe(80);
    expect(clampCameraFovDeg('90')).toBe(80);
    expect(clampCameraFovDeg(Number.NaN)).toBe(80);
    expect(clampCameraFovDeg(10)).toBe(50);
    expect(clampCameraFovDeg(160)).toBe(110);
    expect(clampCameraFovDeg(94.6)).toBe(95);

    const polluted = Object.create({ fovDeg: 105 }) as Record<string, unknown>;
    expect(normalizeOptionsPreferences(polluted).fovDeg).toBe(80);
    expect(normalizeOptionsPreferences({ fovDeg: 62 }).fovDeg).toBe(62);
    expect(normalizeOptionsPreferences({ fovDeg: 25 }).fovDeg).toBe(50);
    expect(normalizeOptionsPreferences({ fovDeg: 150 }).fovDeg).toBe(110);

    const env = createFakeDom();
    env.storage.setItem(OPTIONS_STORAGE_KEY, '{"quality":"low","uiScale":1.25,"fovDeg":96}');
    const fovCalls: number[] = [];
    const appStub = {
      address: { ring: 'amber-hollow', overrides: {}, flags: [] },
      flags: [],
      fovDeg: 80,
      setFov(deg: number) {
        fovCalls.push(deg);
        appStub.fovDeg = deg;
      },
      onRingChange: () => () => undefined,
    };
    const app = appStub as unknown as App;

    const ctrl = attachOptionsDrawer(app, {
      doc: env.doc as unknown as Document,
      win: env.win as unknown as Window,
      storage: env.storage,
      availableFlags: [],
    });

    // Hydrates saved non-default 96° FOV into app immediately on attach.
    expect(ctrl.readPreferences().fovDeg).toBe(96);
    expect(fovCalls).toEqual([96]);

    // Locate Field of View range slider, readout, and Reset button in Comfort & Accessibility.
    const findEl = (root: FakeEl, pred: (n: FakeEl) => boolean): FakeEl | undefined => {
      if (pred(root)) return root;
      for (const ch of root.children) {
        const hit = findEl(ch, pred);
        if (hit) return hit;
      }
      return undefined;
    };
    const dialog = env.doc.body.children.find((e) => e.tag === 'DIALOG');
    expect(dialog).toBeDefined();
    const fovInput = dialog
      ? findEl(dialog, (n) => n.tag === 'INPUT' && n.dataset.optSlider === 'fovDeg')
      : undefined;
    const fovVal = dialog ? findEl(dialog, (n) => n.dataset.role === 'fov-value') : undefined;
    const fovReset = dialog
      ? findEl(dialog, (n) => n.tag === 'BUTTON' && n.dataset.role === 'reset-fov')
      : undefined;
    expect(fovInput).toBeDefined();
    expect(fovInput?.min).toBe('50');
    expect(fovInput?.max).toBe('110');
    expect(fovInput?.value).toBe('96');
    expect(fovVal?.textContent).toBe('96°');
    expect(fovReset?.disabled).toBe(false);

    // Dragging slider live-updates app.setFov, persists alongside foreign keys, and dispatches event.
    if (fovInput) {
      fovInput.value = '64';
      fovInput.dispatch('input');
    }
    expect(ctrl.readPreferences().fovDeg).toBe(64);
    expect(fovCalls).toEqual([96, 64]);
    expect(fovVal?.textContent).toBe('64°');
    const fovEvents = env.dispatchedDoc
      .filter((e) => e.type === CAMERA_FOV_CHANGE_EVENT)
      .map((e) => e.detail);
    expect(fovEvents[fovEvents.length - 1]).toEqual({ fovDeg: 64 });
    const persisted = JSON.parse(env.storage.getItem(OPTIONS_STORAGE_KEY) ?? '{}');
    expect(persisted).toMatchObject({ quality: 'low', uiScale: 1.25, fovDeg: 64 });

    // Programmatic out-of-range clamp + Reset button back to 80° default (disables Reset button).
    expect(ctrl.setFovDeg(999)).toBe(110);
    expect(fovInput?.value).toBe('110');
    expect(fovVal?.textContent).toBe('110°');
    fovReset?.click();
    expect(ctrl.readPreferences().fovDeg).toBe(80);
    expect(fovInput?.value).toBe('80');
    expect(fovVal?.textContent).toBe('80°');
    expect(fovReset?.disabled).toBe(true);
    expect(fovCalls[fovCalls.length - 1]).toBe(80);

    // resetDefaults() also restores FOV to 80°.
    ctrl.setFovDeg(104);
    ctrl.resetDefaults();
    expect(ctrl.readPreferences().fovDeg).toBe(80);
    expect(fovCalls[fovCalls.length - 1]).toBe(80);

    ctrl.stop();

    // Cold-boot 0 B static-import guard: neither app.ts nor flags/options-drawer.ts pulls options-drawer or @arcward/sim eagerly.
    const coldSources = import.meta.glob<string>(['../app.ts', '../flags/options-drawer.ts'], {
      eager: true,
      query: '?raw',
      import: 'default',
    });
    const appSrc = coldSources['../app.ts'] ?? '';
    const flagSrc = coldSources['../flags/options-drawer.ts'] ?? '';
    expect(appSrc.length).toBeGreaterThan(100);
    expect(flagSrc.length).toBeGreaterThan(50);
    expect(appSrc).not.toMatch(
      /^\s*import\s+(?!type\b)[^;]*?from\s+['"](?:@arcward\/sim|\.\/options-drawer\/)/m,
    );
    expect(flagSrc).not.toMatch(
      /^\s*import\s+(?!type\b)[^;]*?from\s+['"](?:@arcward\/sim|\.\.\/options-drawer\/)/m,
    );
  });

  it('exposes accepted M3 Living Ring switches in World & Visuals without re-enabling demoted extras, and honors off/on reload, URL overrides, no-living-ring & ?q=low (#5582)', () => {
    const byFlag = new Map(OPTION_TOGGLE_CATALOG.map((item) => [item.flag, item]));
    const livingDefaults = new Set(LIVING_RING_DEFAULT_FLAGS);
    const demotedExtras = ['migration-flocks', 'terminator-weather', 'overview-plants'];

    expect([...LIVING_RING_OPTION_FLAGS]).toEqual([
      'fauna',
      'weather-coupled',
      'weather-precip',
      'caves-lighting',
      'season-look',
    ]);
    for (const flag of LIVING_RING_OPTION_FLAGS) {
      const item = byFlag.get(flag);
      expect(item, flag).toBeDefined();
      expect(item?.category, flag).toBe('world-visuals');
      expect(item?.defaultOn, flag).toBe(true);
      expect(item?.applyMode, flag).toBe('reload');
      expect(livingDefaults.has(flag), flag).toBe(true);
    }
    for (const extra of demotedExtras) {
      expect(byFlag.has(extra), extra).toBe(false);
    }

    // Umbrella opt-out (`no-living-ring`, `-living-ring`) disables all 5 Living Ring switches even over stored true overrides.
    const storedAllOn = {
      version: 1 as const,
      flagOverrides: {
        fauna: true,
        'season-look': true,
        'caves-lighting': true,
        'weather-coupled': true,
        'weather-precip': true,
      },
      audioMuted: false,
      fovDeg: 80,
    };
    for (const umbrellaSearch of ['?flags=no-living-ring', '?flags=-living-ring']) {
      const req = parseFlags(umbrellaSearch);
      for (const flag of LIVING_RING_OPTION_FLAGS) {
        expect(isLivingRingOptedOutByUmbrella(req, flag), `${umbrellaSearch}:${flag}`).toBe(true);
        expect(
          resolveEffectiveOptionEnabled(flag, storedAllOn, req, new Set()),
          `${umbrellaSearch}:${flag}`,
        ).toBe(false);
      }
    }
    // Explicit URL flag (`?flags=no-living-ring,fauna`) beats the umbrella opt-out for that flag only.
    const mixedReq = parseFlags('?flags=no-living-ring,fauna');
    expect(resolveEffectiveOptionEnabled('fauna', storedAllOn, mixedReq, new Set())).toBe(true);
    expect(resolveEffectiveOptionEnabled('season-look', storedAllOn, mixedReq, new Set())).toBe(
      false,
    );

    // Explicit URL overrides beat stored localStorage in both directions.
    const storedFaunaOff = {
      version: 1 as const,
      flagOverrides: { fauna: false, 'season-look': false, 'caves-lighting': false },
      audioMuted: false,
      fovDeg: 80,
    };
    expect(
      resolveEffectiveOptionEnabled(
        'fauna',
        storedFaunaOff,
        parseFlags('?flags=fauna'),
        new Set(['fauna']),
      ),
    ).toBe(true);
    expect(
      resolveEffectiveOptionEnabled('fauna', storedAllOn, parseFlags('?flags=no-fauna'), new Set()),
    ).toBe(false);

    // Low start (`?q=low` / lowStart: true) preserves skip even with stale stored true overrides unless explicitly enabled.
    for (const flag of LIVING_RING_OPTION_FLAGS) {
      expect(
        resolveEffectiveOptionEnabled(flag, storedAllOn, new Set(), new Set(), { lowStart: true }),
        `lowStart:${flag}`,
      ).toBe(false);
    }
    expect(
      resolveEffectiveOptionEnabled(
        'fauna',
        storedFaunaOff,
        parseFlags('?q=low&flags=fauna'),
        new Set(['fauna']),
        { lowStart: true },
      ),
    ).toBe(true);

    // End-to-end controller off/on reload persistence for `fauna`, `season-look`, `caves-lighting`.
    const env = createFakeDom();
    env.win.location.search = '?flags=options-drawer';
    const navigations: string[] = [];
    const makeApp = (flags: string[], quality: 'high' | 'low' = 'high'): App =>
      ({
        address: { ring: 'amber-hollow', overrides: {}, flags: [] },
        flags,
        quality,
        qualityPreset: quality,
        onRingChange: () => () => undefined,
      }) as unknown as App;

    const findToggle = (flag: string) => {
      const dialog = env.body.children.find((c) => c.tag === 'DIALOG');
      const walk = (n: typeof env.body): typeof env.body | undefined => {
        if (n.dataset.optionToggle === flag) return n;
        for (const ch of n.children) {
          const hit = walk(ch);
          if (hit) return hit;
        }
        return undefined;
      };
      return dialog ? walk(dialog) : undefined;
    };

    const ctrl1 = attachOptionsDrawer(makeApp(['options-drawer', ...LIVING_RING_OPTION_FLAGS]), {
      doc: env.doc as unknown as Document,
      win: env.win as unknown as Window,
      storage: env.storage,
      availableFlags: [],
      navigate: (url) => navigations.push(url),
    });
    ctrl1.setOpen(true);
    for (const flag of LIVING_RING_OPTION_FLAGS) {
      expect(findToggle(flag)?.getAttribute('aria-pressed'), `initial:${flag}`).toBe('true');
    }

    // Toggle `fauna` & `caves-lighting` OFF -> saved to localStorage, queued for reload, Apply & Reload emits no-<flag>.
    findToggle('fauna')?.click();
    findToggle('caves-lighting')?.click();
    expect(findToggle('fauna')?.getAttribute('aria-pressed')).toBe('false');
    expect(findToggle('caves-lighting')?.getAttribute('aria-pressed')).toBe('false');
    expect(ctrl1.pendingReloadCount).toBe(2);
    const reloadOffUrl = ctrl1.applyReload();
    const reloadOffFlags = parseFlags(new URL(reloadOffUrl, 'https://arcward.app').search);
    expect(reloadOffFlags.has('no-fauna')).toBe(true);
    expect(reloadOffFlags.has('no-caves-lighting')).toBe(true);
    expect(reloadOffFlags.has('season-look')).toBe(true);
    for (const extra of demotedExtras) {
      expect(reloadOffFlags.has(extra)).toBe(false);
    }
    ctrl1.stop();

    // Reloaded session keeps `fauna` & `caves-lighting` OFF; toggling `fauna` back ON drops `no-fauna`.
    env.win.location.search = new URL(reloadOffUrl, 'https://arcward.app').search;
    const ctrl2 = attachOptionsDrawer(
      makeApp(['options-drawer', 'season-look', 'weather-coupled', 'weather-precip']),
      {
        doc: env.doc as unknown as Document,
        win: env.win as unknown as Window,
        storage: env.storage,
        availableFlags: [],
        navigate: (url) => navigations.push(url),
      },
    );
    ctrl2.setOpen(true);
    expect(findToggle('fauna')?.getAttribute('aria-pressed')).toBe('false');
    expect(findToggle('caves-lighting')?.getAttribute('aria-pressed')).toBe('false');
    expect(findToggle('season-look')?.getAttribute('aria-pressed')).toBe('true');
    findToggle('fauna')?.click();
    const reloadOnUrl = ctrl2.applyReload();
    const reloadOnFlags = parseFlags(new URL(reloadOnUrl, 'https://arcward.app').search);
    expect(reloadOnFlags.has('fauna')).toBe(true);
    expect(reloadOnFlags.has('no-fauna')).toBe(false);
    expect(reloadOnFlags.has('no-caves-lighting')).toBe(true);
    ctrl2.stop();

    // `?q=low` session with stale High overrides keeps all 5 Living Ring switches OFF and preserves `?q=low` on unrelated reload.
    saveOptionsPreferences(storedAllOn, env.storage);
    env.win.location.search = '?q=low&flags=options-drawer';
    const ctrlLow = attachOptionsDrawer(makeApp(['options-drawer', 'render-shadows'], 'low'), {
      doc: env.doc as unknown as Document,
      win: env.win as unknown as Window,
      storage: env.storage,
      availableFlags: [],
      navigate: (url) => navigations.push(url),
    });
    ctrlLow.setOpen(true);
    for (const flag of LIVING_RING_OPTION_FLAGS) {
      expect(findToggle(flag)?.getAttribute('aria-pressed'), `low:${flag}`).toBe('false');
    }
    findToggle('render-shadows')?.click();
    const lowReloadUrl = new URL(ctrlLow.applyReload(), 'https://arcward.app');
    expect(lowReloadUrl.searchParams.get('q')).toBe('low');
    const lowReloadFlags = parseFlags(lowReloadUrl.search);
    expect(lowReloadFlags.has('no-render-shadows')).toBe(true);
    for (const flag of LIVING_RING_OPTION_FLAGS) {
      expect(lowReloadFlags.has(flag), `low-leak:${flag}`).toBe(false);
    }
    for (const extra of demotedExtras) {
      expect(lowReloadFlags.has(extra), `demoted-leak:${extra}`).toBe(false);
    }
    ctrlLow.stop();
    expect(navigations).toHaveLength(3);
  });

  it('scopes drawer trigger CSS away from #arcward-ui and suppresses/restores base Options pill (#6030)', () => {
    expect(OPTIONS_DRAWER_CSS).toContain('.aw-opt-trigger:where(:not(#arcward-ui *))');
    expect(OPTIONS_DRAWER_CSS).toContain(
      'html:has(button.aw-opt-trigger[aria-controls="aw-options-drawer-dialog"]) #arcward-ui .aw-panel.aw-p-options',
    );
    expect(OPTIONS_DRAWER_CSS).toContain(
      'html:has(button.aw-opt-trigger[aria-controls="aw-options-drawer-dialog"]) .aw-ui',
    );

    const env = createFakeDom();
    env.win.location.search = '?flags=options-drawer';

    const uiRoot = env.doc.createElement('div');
    uiRoot.id = 'arcward-ui';
    const topRight = env.doc.createElement('div');
    topRight.className = 'aw-area aw-top-right';
    const baseOptionsPanel = env.doc.createElement('section');
    baseOptionsPanel.className = 'aw-panel aw-p-options';
    baseOptionsPanel.hidden = false;
    topRight.appendChild(baseOptionsPanel);
    uiRoot.appendChild(topRight);
    env.body.appendChild(uiRoot);

    const app = {
      address: { ring: 'amber-hollow', overrides: {}, flags: [] },
      flags: ['options-drawer'],
      quality: 'high',
      qualityPreset: 'high',
      onRingChange: () => () => undefined,
    } as unknown as App;
    const ctrl = attachOptionsDrawer(app, {
      doc: env.doc as unknown as Document,
      win: env.win as unknown as Window,
      storage: env.storage,
      availableFlags: [],
    });

    expect(baseOptionsPanel.hidden).toBe(true);
    expect(baseOptionsPanel.getAttribute('data-aw-suppressed-by')).toBe('options-drawer');
    const drawerTrigger = env.body.children.find((c) => c.className === 'aw-opt-trigger');
    expect(drawerTrigger?.getAttribute('aria-controls')).toBe('aw-options-drawer-dialog');

    ctrl.stop();
    expect(baseOptionsPanel.hidden).toBe(false);
    expect(baseOptionsPanel.getAttribute('data-aw-suppressed-by')).toBeNull();
  });

  it('stacks mobile trigger below visible top pills and enforces 44px coarse/mobile touch targets (#6082)', () => {
    expect(OPTIONS_DRAWER_CSS).toContain('--aw-opt-o: 44px;');
    expect(OPTIONS_DRAWER_CSS).toContain('--aw-opt-c: 40px;');
    expect(OPTIONS_DRAWER_CSS).toContain('@media (pointer: coarse), (max-width: 640px)');
    expect(OPTIONS_DRAWER_CSS).toContain('.aw-opt-search.aw-opt-search');
    expect(OPTIONS_DRAWER_CSS).toContain('.aw-opt-fov-reset.aw-opt-fov-reset');
    expect(OPTIONS_DRAWER_CSS).toContain('min-height: 44px;');
    expect(OPTIONS_DRAWER_CSS).toContain('min-width: 44px;');
  });
});
