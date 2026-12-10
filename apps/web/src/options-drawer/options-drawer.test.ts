// Deterministic Node tests for Unified In-Game Options Drawer & Wave 1 Flag Graduation
// (decisions 2026-12-09-graduate-flags-to-core-with-options & #2219).
import { parseFlags, type RingSpec } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { A11Y_SETTINGS_CHANGE_EVENT, A11Y_SETTINGS_STORAGE_KEY } from '@arcward/ui';
import { describe, expect, it, vi } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import optionsDrawerFlag from '../flags/options-drawer.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
import { SKELETON_DEFAULT_FLAGS } from '../skeleton/wire.ts';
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
import {
  buildOptionsReloadFlagList,
  DEFAULT_OPTIONS_PREFERENCES,
  filterOptionCatalog,
  isOptionOptedOut,
  loadOptionsPreferences,
  normalizeOptionsPreferences,
  OPTION_CATEGORIES,
  OPTION_TOGGLE_CATALOG,
  OPTIONS_DRAWER_FLAG,
  OPTIONS_STORAGE_KEY,
  resolveEffectiveOptionEnabled,
  resolveWave1BootFlags,
  saveOptionsPreferences,
  WAVE1_GRADUATED_CORE_FLAGS,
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
        { version: 1, flagOverrides: { 'quick-jump': true }, audioMuted: false },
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
      }),
    ).toEqual(['expedition-journal', 'no-render-hifi', 'oneill-cylinder']);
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
    expect(trigger?.getAttribute('aria-expanded')).toBe('true');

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
});
