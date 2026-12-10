import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import boostRouterFlag, { BOOST_ROUTER_FLAG } from '../flags/boost-router.ts';
import { attachBoostRouter, shouldIgnoreBoostRouterHotkey } from './boot.ts';
import {
  adjustPip,
  BOOST_PROFILES,
  BOOST_ROUTER_STORAGE_KEY,
  type BoostCraftClass,
  type BoostProfileId,
  type BoostRouterInput,
  evaluateBoostRouter,
  loadBoostRouterPrefs,
  MAX_BOOST_ROUTER_PREFS_BYTES,
  normZero,
  type PipAllocation,
  type PipChannel,
  sanitizePips,
  saveBoostRouterPrefs,
  TOTAL_PIPS,
} from './model.ts';
import { BOOST_ROUTER_CSS, createBoostRouterUi } from './ui.ts';

interface FakeEl {
  tagName: string;
  namespaceURI: string | null;
  className: string;
  id: string;
  children: FakeEl[];
  parentElement: FakeEl | null;
  attributes: Record<string, string>;
  dataset: Record<string, string>;
  listeners: Record<string, Array<(e: unknown) => void>>;
  hidden: boolean;
  type?: string;
  isContentEditable?: boolean;
  innerHTML?: string;
  _ownText: string;
  textContent: string;
  appendChild: (child: FakeEl) => FakeEl;
  append: (...nodes: FakeEl[]) => void;
  remove: () => void;
  setAttribute: (k: string, v: string) => void;
  getAttribute: (k: string) => string | null;
  removeAttribute: (k: string) => void;
  addEventListener: (ev: string, fn: (e: unknown) => void) => void;
  removeEventListener: (ev: string, fn: (e: unknown) => void) => void;
  dispatchEvent: (ev: { type: string; [k: string]: unknown }) => boolean;
  querySelector: (sel: string) => FakeEl | null;
  contains: (node: unknown) => boolean;
  classList: {
    _set: Set<string>;
    add: (...c: string[]) => void;
    remove: (...c: string[]) => void;
    contains: (c: string) => boolean;
    toggle: (c: string, force?: boolean) => boolean;
  };
}

function makeFakeElement(tag: string, namespaceURI: string | null = null): FakeEl {
  const classes = new Set<string>();
  const el: FakeEl = {
    tagName: tag.toUpperCase(),
    namespaceURI,
    className: '',
    id: '',
    children: [],
    parentElement: null,
    attributes: {},
    dataset: {},
    listeners: {},
    hidden: false,
    _ownText: '',
    get textContent() {
      if (this.children.length > 0) {
        return this.children.map((c) => c.textContent).join('');
      }
      return this._ownText;
    },
    set textContent(v: string) {
      this._ownText = String(v);
      this.children = [];
    },
    appendChild(child: FakeEl) {
      child.parentElement = this;
      this.children.push(child);
      return child;
    },
    append(...nodes: FakeEl[]) {
      for (const n of nodes) {
        this.appendChild(n);
      }
    },
    remove() {
      if (!this.parentElement) return;
      const idx = this.parentElement.children.indexOf(this);
      if (idx >= 0) {
        this.parentElement.children.splice(idx, 1);
      }
      this.parentElement = null;
    },
    setAttribute(k: string, v: string) {
      this.attributes[k] = String(v);
      if (k === 'class') {
        this.className = String(v);
        classes.clear();
        for (const cls of String(v).split(/\s+/).filter(Boolean)) {
          classes.add(cls);
        }
      }
      if (k === 'id') {
        this.id = String(v);
      }
    },
    getAttribute(k: string): string | null {
      return Object.hasOwn(this.attributes, k) ? (this.attributes[k] ?? null) : null;
    },
    removeAttribute(k: string) {
      delete this.attributes[k];
    },
    addEventListener(ev: string, fn: (e: unknown) => void) {
      if (!this.listeners[ev]) this.listeners[ev] = [];
      this.listeners[ev].push(fn);
    },
    removeEventListener(ev: string, fn: (e: unknown) => void) {
      const list = this.listeners[ev];
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    dispatchEvent(ev: { type: string; [k: string]: unknown }) {
      const list = this.listeners[ev.type] ?? [];
      for (const fn of [...list]) {
        fn(ev);
      }
      return true;
    },
    querySelector(sel: string): FakeEl | null {
      for (const child of this.children) {
        if (sel.startsWith('#') && child.id === sel.slice(1)) return child;
        if (sel.startsWith('.') && child.className.split(/\s+/).includes(sel.slice(1)))
          return child;
        if (sel.startsWith('[') && sel.endsWith(']')) {
          const inner = sel.slice(1, -1);
          const [attr, rawVal] = inner.split('=');
          if (attr && rawVal && child.attributes[attr] === rawVal.replaceAll('"', '')) {
            return child;
          }
        }
        const deep = child.querySelector(sel);
        if (deep) return deep;
      }
      return null;
    },
    contains(node: unknown): boolean {
      if (node === this) return true;
      return this.children.some((c) => c.contains(node));
    },
    classList: {
      _set: classes,
      add(...cs: string[]) {
        for (const c of cs) classes.add(c);
        el.className = [...classes].join(' ');
      },
      remove(...cs: string[]) {
        for (const c of cs) classes.delete(c);
        el.className = [...classes].join(' ');
      },
      contains(c: string) {
        return classes.has(c) || el.className.split(/\s+/).includes(c);
      },
      toggle(c: string, force?: boolean) {
        const has = classes.has(c);
        const next = force ?? !has;
        if (next) classes.add(c);
        else classes.delete(c);
        el.className = [...classes].join(' ');
        return next;
      },
    },
  };
  return el;
}

function makeFakeDoc(opts?: { queryThrowSelectors?: string[] }) {
  const head = makeFakeElement('head');
  const body = makeFakeElement('body');
  const documentElement = makeFakeElement('html');
  documentElement.appendChild(head);
  documentElement.appendChild(body);
  const matchesMap = new Map<string, FakeEl | null>();

  return {
    head,
    body,
    documentElement,
    activeElement: body as unknown as Element | null,
    createElement(tag: string) {
      return makeFakeElement(tag, null) as unknown as HTMLElement;
    },
    createElementNS(ns: string, tag: string) {
      return makeFakeElement(tag, ns) as unknown as Element;
    },
    getElementById(id: string) {
      return documentElement.querySelector(`#${id}`) as unknown as HTMLElement | null;
    },
    querySelector(sel: string) {
      if (opts?.queryThrowSelectors?.includes(sel)) {
        throw new Error(`Unsupported selector: ${sel}`);
      }
      if (matchesMap.has(sel)) {
        return (matchesMap.get(sel) ?? null) as unknown as Element | null;
      }
      return documentElement.querySelector(sel) as unknown as Element | null;
    },
    _setMatch(sel: string, el: FakeEl | null) {
      matchesMap.set(sel, el);
    },
  };
}

function makeFakeWin() {
  const listeners: Record<string, Array<(e: unknown) => void>> = {};
  return {
    location: { search: '' },
    addEventListener(ev: string, fn: (e: unknown) => void) {
      if (!listeners[ev]) listeners[ev] = [];
      listeners[ev].push(fn);
    },
    removeEventListener(ev: string, fn: (e: unknown) => void) {
      const list = listeners[ev];
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    dispatchKey(e: Record<string, unknown>) {
      for (const fn of [...(listeners.keydown ?? [])]) {
        fn(e);
      }
    },
  };
}

function makeKeyEvent(
  overrides: Partial<KeyboardEvent> & { composedPath?: () => readonly EventTarget[] } = {},
) {
  return {
    code: 'KeyJ',
    altKey: true,
    shiftKey: true,
    ctrlKey: false,
    metaKey: false,
    repeat: false,
    defaultPrevented: false,
    isComposing: false,
    keyCode: 74,
    target: null,
    ...overrides,
  };
}

describe('boost-router model & persistence', () => {
  it('conserves 12 total pips and computes Mach, burn, recharge, thermal margin, and Isp across classes/profiles', () => {
    const balanced = evaluateBoostRouter({
      craftClass: 'flycycle',
      pips: BOOST_PROFILES.balanced,
    });
    expect(balanced.totalPips).toBe(TOTAL_PIPS);
    expect(balanced.profileId).toBe('balanced');
    expect(balanced.regime).toBe('NOMINAL');

    const pursuitShuttle = evaluateBoostRouter({
      craftClass: 'shuttle',
      pips: BOOST_PROFILES.pursuit,
    });
    expect(pursuitShuttle.totalPips).toBe(TOTAL_PIPS);
    expect(pursuitShuttle.profileId).toBe('pursuit');
    expect(pursuitShuttle.peakMach).toBeGreaterThan(balanced.peakMach);
    expect(pursuitShuttle.regime).toBe('OVERHEAT_RISK');

    const dumpSkiff = evaluateBoostRouter({
      craftClass: 'skiff',
      pips: BOOST_PROFILES['thermal-dump'],
    });
    expect(dumpSkiff.thermalCeilingPct).toBeGreaterThan(70);
    expect(dumpSkiff.thermalCeilingPct).toBeGreaterThan(pursuitShuttle.thermalCeilingPct);
    expect(dumpSkiff.regime).toBe('NOMINAL');
    expect(dumpSkiff.effectiveIspS).toBeGreaterThan(pursuitShuttle.effectiveIspS);

    // Adjusting pips strictly preserves 12-pip invariant
    let cur = BOOST_PROFILES.balanced;
    for (let i = 0; i < 6; i += 1) {
      cur = adjustPip(cur, 'boost', 1);
      expect(cur.thrust + cur.boost + cur.cooling).toBe(TOTAL_PIPS);
    }
    expect(cur.boost).toBe(8);
  });

  it('guards NaN/-0 inputs and isolates localStorage failures', () => {
    expect(Object.is(normZero(-0), 0)).toBe(true);
    expect(normZero(Number.NaN)).toBe(0);

    const sanitized = sanitizePips({ thrust: Number.NaN, boost: -0, cooling: 99 });
    expect(sanitized.thrust + sanitized.boost + sanitized.cooling).toBe(TOTAL_PIPS);

    expect(
      loadBoostRouterPrefs({
        getItem() {
          throw new Error('blocked');
        },
      }),
    ).toEqual({ craftClass: 'flycycle', pips: BOOST_PROFILES.balanced });

    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
    };
    saveBoostRouterPrefs({ craftClass: 'skiff', pips: BOOST_PROFILES.pursuit }, storage);
    expect(store.get(BOOST_ROUTER_STORAGE_KEY)).toBe(
      '{"craftClass":"skiff","pips":{"thrust":5,"boost":6,"cooling":1}}',
    );
    expect(loadBoostRouterPrefs(storage)).toEqual({
      craftClass: 'skiff',
      pips: BOOST_PROFILES.pursuit,
    });
  });

  it('meets <= 0.05 ms/call CPU budget (10x CI cap 0.50 ms)', async () => {
    const N = 200;
    const stats = await measureBudget(
      () => {
        for (let i = 0; i < N; i += 1) {
          evaluateBoostRouter({ craftClass: 'shuttle', pips: BOOST_PROFILES.pursuit });
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 5 },
    );
    const perCallMs = stats.normalisedMs / N;
    console.info(
      `[boost-router] evaluateBoostRouter=${perCallMs.toFixed(5)} ms/call (budget 0.050 ms, factor=${stats.runnerFactor.toFixed(2)})`,
    );
    // Real budget <= 0.05 ms/call; Rule-9 10x CI cap <= 0.50 ms/call
    expect(perCallMs).toBeLessThan(0.5);
  });
});

describe('boost-router UI, hotkeys, & lazy flag', () => {
  it('enforces #5106 CSS rules, createElementNS SVG, stopPropagation, and teardown', () => {
    const doc = makeFakeDoc();
    const ui = createBoostRouterUi({
      doc: doc as unknown as Document,
      onSelectCraftClass: vi.fn(),
      onSelectProfile: vi.fn(),
      onAdjustPip: vi.fn(),
      onRequestClose: vi.fn(),
    });

    const styleEl = doc.head.querySelector('#aw-boost-router-style');
    expect(styleEl).not.toBeNull();
    const css = styleEl?.textContent ?? '';
    expect(css).not.toContain('.aw-ui[hidden]');
    expect(css).not.toContain('!important');
    expect(css).toContain('.aw-boost-router[hidden]');
    expect(css).toContain('html.aw-clean .aw-boost-router');
    expect(css).toContain('body:has(.aw-ui.aw-clean) .aw-boost-router');
    expect(css).not.toContain('html.aw-clean .aw-ui');
    expect(css).toContain(':focus-visible');
    expect(css).toContain('forced-colors: active');
    expect(css).toContain('Highlight');
    expect(css).toContain('prefers-reduced-motion: reduce');

    const rootEl = ui.root as unknown as FakeEl;
    expect(rootEl.classList.contains('aw-ui')).toBe(false);
    expect(rootEl.classList.contains('aw-boost-router')).toBe(true);
    expect(rootEl.dataset.panel).toBe('boost-router');
    expect(rootEl.dataset.open).toBe('false');
    expect(rootEl.innerHTML).toBeUndefined();
    const svg = rootEl.querySelector('.aw-br-svg');
    expect(svg?.namespaceURI).toBe('http://www.w3.org/2000/svg');

    // Keyboard isolation: regular key stops propagation; Escape/KeyH/Alt+Shift+J pass
    const stopA = vi.fn();
    rootEl.dispatchEvent({ type: 'keydown', code: 'KeyW', stopPropagation: stopA });
    expect(stopA).toHaveBeenCalledTimes(1);

    const stopToggle = vi.fn();
    rootEl.dispatchEvent({
      type: 'keydown',
      code: 'KeyJ',
      altKey: true,
      shiftKey: true,
      stopPropagation: stopToggle,
    });
    expect(stopToggle).not.toHaveBeenCalled();

    const sample = evaluateBoostRouter({ craftClass: 'skiff', pips: BOOST_PROFILES.pursuit });
    ui.setVisible(true);
    ui.update(sample);
    expect(ui.isVisible()).toBe(true);
    expect(rootEl.dataset.open).toBe('true');
    expect(rootEl.textContent).toContain('OVERHEAT_RISK');

    const status = rootEl.querySelector('[role="status"]');
    expect(status?.getAttribute('aria-live')).toBe('polite');

    ui.destroy();
    expect(doc.head.querySelector('#aw-boost-router-style')).toBeNull();
    expect(doc.body.children.length).toBe(0);
  });

  it('guards Alt+Shift+J hotkeys, pauses rAF while hidden, and cleans up on stop()', () => {
    const doc = makeFakeDoc();
    const win = makeFakeWin();
    expect(
      shouldIgnoreBoostRouterHotkey(
        makeKeyEvent({ isComposing: true }),
        doc as unknown as Document,
      ),
    ).toBe(true);
    expect(
      shouldIgnoreBoostRouterHotkey(
        makeKeyEvent({ altKey: false, shiftKey: false }), // KeyJ belongs to field-journal
        doc as unknown as Document,
      ),
    ).toBe(true);

    const modalDoc = makeFakeDoc({ queryThrowSelectors: ['[aria-modal="true"]:not([hidden])'] });
    modalDoc._setMatch('dialog[open]', makeFakeElement('dialog'));
    expect(shouldIgnoreBoostRouterHotkey(makeKeyEvent(), modalDoc as unknown as Document)).toBe(
      true,
    );

    let rafId = 0;
    const rafCbs = new Map<number, (t: number) => void>();
    const app = {} as unknown as App;

    const handle = attachBoostRouter(app, {
      doc: doc as unknown as Document,
      win: win as unknown as Window & typeof globalThis,
      storage: null,
      initialVisible: false,
      raf: (cb) => {
        rafId += 1;
        rafCbs.set(rafId, cb);
        return rafId;
      },
      cancelRaf: (id) => {
        rafCbs.delete(id);
      },
    });

    expect(rafCbs.size).toBe(0);

    win.dispatchKey({ ...makeKeyEvent(), preventDefault: vi.fn() });
    expect(handle.ui.isVisible()).toBe(true);
    expect(rafCbs.size).toBe(1);

    handle.setCraftClass('skiff');
    handle.setProfile('thermal-dump');
    handle.adjustChannel('boost', 1);
    expect(handle.ui.root.textContent).toContain('Orbital Skiff');

    win.dispatchKey({ code: 'Escape' });
    expect(handle.ui.isVisible()).toBe(false);
    expect(rafCbs.size).toBe(0);

    handle.stop();
    expect(doc.head.querySelector('#aw-boost-router-style')).toBeNull();
  });

  it('registers lazy flag metadata without eager configure()', () => {
    expect(BOOST_ROUTER_FLAG).toBe('boost-router');
    expect(boostRouterFlag.name).toBe('boost-router');
    expect(boostRouterFlag.configure).toBeUndefined();
    expect(typeof boostRouterFlag.apply).toBe('function');
  });

  it('guards prototype profiles/pips/channels, array inputs, visibilitychange rAF & ref-counted style', () => {
    // Reject array/inherited pips & invalid channels.
    expect(sanitizePips([] as unknown as PipAllocation)).toEqual(BOOST_PROFILES.balanced);
    const inheritedPips = Object.create({ thrust: 8, boost: 2, cooling: 2 }) as PipAllocation;
    expect(sanitizePips(inheritedPips)).toEqual(BOOST_PROFILES.balanced);
    expect(adjustPip(BOOST_PROFILES.balanced, 'toString' as unknown as PipChannel, 1)).toEqual(
      BOOST_PROFILES.balanced,
    );

    // Nullish/array input & craft never throw.
    const fromNull = evaluateBoostRouter(null as unknown as BoostRouterInput);
    expect(fromNull.totalPips).toBe(TOTAL_PIPS);
    const fromArrays = evaluateBoostRouter({
      craftClass: 'toString' as unknown as BoostCraftClass,
      pips: [] as unknown as PipAllocation,
      craft: [] as unknown as NonNullable<BoostRouterInput['craft']>,
    });
    expect(fromArrays.craftClass).toBe('flycycle');
    expect(fromArrays.totalPips).toBe(TOTAL_PIPS);

    // Oversized prefs payload rejected cleanly.
    const bigRaw = `{"craftClass":"skiff","pad":"${'x'.repeat(MAX_BOOST_ROUTER_PREFS_BYTES)}"}`;
    expect(loadBoostRouterPrefs({ getItem: () => bigRaw })).toEqual({
      craftClass: 'flycycle',
      pips: BOOST_PROFILES.balanced,
    });

    // 5 Clean View selectors + mobile 100dvw/100dvh/36px before forced-colors.
    expect(BOOST_ROUTER_CSS).toContain('body.aw-clean .aw-boost-router');
    expect(BOOST_ROUTER_CSS).toContain('.aw-ui.aw-clean .aw-boost-router');
    expect(BOOST_ROUTER_CSS).toContain('100dvw');
    expect(BOOST_ROUTER_CSS).toContain('100dvh');
    expect(BOOST_ROUTER_CSS.indexOf('@media (max-width: 680px)')).toBeGreaterThan(-1);
    expect(BOOST_ROUTER_CSS.indexOf('@media (max-width: 680px)')).toBeLessThan(
      BOOST_ROUTER_CSS.indexOf('@media (forced-colors: active)'),
    );

    // Full composedPath walk blocks nested editable input at index > 0.
    const doc = makeFakeDoc();
    expect(
      shouldIgnoreBoostRouterHotkey(
        makeKeyEvent({
          composedPath: () => [
            { tagName: 'DIV' } as unknown as EventTarget,
            { tagName: 'TEXTAREA' } as unknown as EventTarget,
          ],
        }),
        doc as unknown as Document,
      ),
    ).toBe(true);

    // Ref-counted style stays alive while a second instance remains mounted.
    const ui1 = createBoostRouterUi({ doc: doc as unknown as Document });
    const ui2 = createBoostRouterUi({ doc: doc as unknown as Document });
    ui1.destroy();
    expect(doc.head.querySelector('#aw-boost-router-style')).not.toBeNull();
    ui2.destroy();
    expect(doc.head.querySelector('#aw-boost-router-style')).toBeNull();

    // Prototype profile/craftClass calls ignored; visibilitychange pauses/resumes rAF.
    let hidden = false;
    const visListeners = new Set<() => void>();
    const docVis = Object.assign(makeFakeDoc(), {
      addEventListener(type: string, fn: () => void) {
        if (type === 'visibilitychange') visListeners.add(fn);
      },
      removeEventListener(type: string, fn: () => void) {
        if (type === 'visibilitychange') visListeners.delete(fn);
      },
    });
    Object.defineProperty(docVis, 'hidden', { get: () => hidden, configurable: true });
    const win = makeFakeWin();
    let rafId = 0;
    const rafCbs = new Map<number, (t: number) => void>();
    const handle = attachBoostRouter({} as unknown as App, {
      doc: docVis as unknown as Document,
      win: win as unknown as Window & typeof globalThis,
      storage: null,
      initialVisible: true,
      raf: (cb) => {
        rafId += 1;
        rafCbs.set(rafId, cb);
        return rafId;
      },
      cancelRaf: (id) => {
        rafCbs.delete(id);
      },
    });
    handle.setProfile('toString' as unknown as Exclude<BoostProfileId, 'custom'>);
    handle.setCraftClass('constructor' as unknown as BoostCraftClass);
    expect(rafCbs.size).toBe(1);
    hidden = true;
    for (const fn of visListeners) fn();
    expect(rafCbs.size).toBe(0);
    hidden = false;
    for (const fn of visListeners) fn();
    expect(rafCbs.size).toBe(1);
    handle.stop();
    expect(visListeners.size).toBe(0);
  });
});
