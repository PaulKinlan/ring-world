// Unit & integration tests for Living Ring cost guidance, forced explanations,
// per-control return-to-automatic, and state/renderer alignment (#5982).
import { parseFlags, QUALITY_PRESET_SETTINGS, QUALITY_TIERS, type RingSpec } from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import { resolveSkeletonDefaultFlags } from '../skeleton/wire.ts';
import { attachOptionsDrawer, type OptionsDrawerController } from './boot.ts';
import { connectLifeDensity } from './life-density.ts';
import {
  clearOptionOverride,
  describeOptionControlState,
  getOptionVisualGuidance,
  LIVING_RING_CONTROL_MAP,
  type LivingRingAreaId,
  resolveLifeDensityState,
} from './living-ring-guidance.ts';
import {
  loadOptionsPreferences,
  OPTION_TOGGLE_CATALOG,
  OPTIONS_STORAGE_KEY,
  saveOptionsPreferences,
} from './preferences.ts';

interface FakeNode {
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
  tabIndex: number;
  dataset: Record<string, string>;
  attrs: Map<string, string>;
  listeners: Map<string, Set<(ev: unknown) => void>>;
  children: FakeNode[];
  parent: FakeNode | null;
  classList: { contains: (c: string) => boolean };
  setAttribute: (k: string, v: string) => void;
  getAttribute: (k: string) => string | null;
  removeAttribute: (k: string) => void;
  addEventListener: (t: string, fn: (ev: unknown) => void) => void;
  removeEventListener: (t: string, fn: (ev: unknown) => void) => void;
  appendChild: (c: FakeNode) => FakeNode;
  replaceChildren: (...c: FakeNode[]) => void;
  remove: () => void;
  showModal: () => void;
  close: () => void;
  focus: () => void;
  click: () => void;
  contains: (target: unknown) => boolean;
  getBoundingClientRect: () => { left: number; right: number; top: number; bottom: number };
  querySelectorAll: (sel: string) => FakeNode[];
  querySelector: (sel: string) => FakeNode | null;
}

function createFakeEnv(initialSearch = '?flags=options-drawer') {
  const store = new Map<string, string>();
  const storage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
  };
  const docListeners = new Map<string, Set<(ev: unknown) => void>>();
  const winListeners = new Map<string, Set<(ev: unknown) => void>>();

  const makeEl = (tag: string): FakeNode => {
    const el: FakeNode = {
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
      tabIndex: 0,
      dataset: {},
      attrs: new Map(),
      listeners: new Map(),
      children: [],
      parent: null,
      classList: { contains: (c) => el.className.split(/\s+/).includes(c) },
      setAttribute(k, v) {
        this.attrs.set(k, v);
      },
      getAttribute(k) {
        return this.attrs.get(k) ?? null;
      },
      removeAttribute(k) {
        this.attrs.delete(k);
      },
      addEventListener(t, fn) {
        let set = this.listeners.get(t);
        if (!set) {
          set = new Set();
          this.listeners.set(t, set);
        }
        set.add(fn);
      },
      removeEventListener(t, fn) {
        this.listeners.get(t)?.delete(fn);
      },
      appendChild(c) {
        if (c.parent) {
          const i = c.parent.children.indexOf(c);
          if (i >= 0) c.parent.children.splice(i, 1);
        }
        c.parent = this;
        this.children.push(c);
        return c;
      },
      replaceChildren(...next) {
        for (const old of this.children) old.parent = null;
        this.children = [];
        for (const n of next) this.appendChild(n);
      },
      remove() {
        if (!this.parent) return;
        const i = this.parent.children.indexOf(this);
        if (i >= 0) this.parent.children.splice(i, 1);
        this.parent = null;
      },
      showModal() {
        this.open = true;
      },
      close() {
        this.open = false;
      },
      focus() {},
      click() {
        const ev = { type: 'click', target: this, preventDefault: () => undefined };
        for (const fn of this.listeners.get('click') ?? []) fn(ev);
      },
      contains(target) {
        let cur = target as FakeNode | null;
        while (cur) {
          if (cur === this) return true;
          cur = cur.parent;
        }
        return false;
      },
      getBoundingClientRect: () => ({ left: 100, right: 700, top: 80, bottom: 520 }),
      querySelectorAll(sel) {
        const out: FakeNode[] = [];
        const walk = (n: FakeNode) => {
          if (sel === 'dialog[open]' && n.tag === 'DIALOG' && n.open) out.push(n);
          for (const ch of n.children) walk(ch);
        };
        walk(this);
        return out;
      },
      querySelector(sel) {
        return this.querySelectorAll(sel)[0] ?? null;
      },
    };
    return el;
  };

  const root = makeEl('html');
  const head = makeEl('head');
  const body = makeEl('body');
  root.appendChild(head);
  root.appendChild(body);

  const findById = (n: FakeNode, id: string): FakeNode | null => {
    if (n.id === id) return n;
    for (const c of n.children) {
      const hit = findById(c, id);
      if (hit) return hit;
    }
    return null;
  };
  const findAll = (n: FakeNode, pred: (e: FakeNode) => boolean): FakeNode[] => {
    const out: FakeNode[] = [];
    const walk = (node: FakeNode) => {
      if (pred(node)) out.push(node);
      for (const ch of node.children) walk(ch);
    };
    walk(n);
    return out;
  };

  const doc = {
    head,
    body,
    documentElement: { classList: { contains: () => false } },
    createElement: (tag: string) => makeEl(tag),
    getElementById: (id: string) => findById(root, id),
    querySelector: (sel: string) => body.querySelector(sel),
    querySelectorAll: (sel: string) => body.querySelectorAll(sel),
    addEventListener: (t: string, fn: (ev: unknown) => void) => {
      let s = docListeners.get(t);
      if (!s) {
        s = new Set();
        docListeners.set(t, s);
      }
      s.add(fn);
    },
    removeEventListener: (t: string, fn: (ev: unknown) => void) => docListeners.get(t)?.delete(fn),
    dispatchEvent: () => true,
  };

  const win = {
    localStorage: storage,
    location: {
      pathname: '/r/amber-hollow',
      search: initialSearch,
      hash: '#look=1',
      href: `https://arcward.app/r/amber-hollow${initialSearch}#look=1`,
    },
    navigator: { platform: 'MacIntel' },
    matchMedia: () => ({ matches: false }),
    addEventListener: (t: string, fn: (ev: unknown) => void) => {
      let s = winListeners.get(t);
      if (!s) {
        s = new Set();
        winListeners.set(t, s);
      }
      s.add(fn);
    },
    removeEventListener: (t: string, fn: (ev: unknown) => void) => winListeners.get(t)?.delete(fn),
  };

  return { doc, win, body, storage, store, findById, findAll };
}

describe('options-drawer Living Ring guidance, Use Auto, and state alignment (#5982)', () => {
  let prevDoc: typeof globalThis.document | undefined;
  let ctrl: OptionsDrawerController | undefined;

  beforeEach(() => {
    prevDoc = globalThis.document;
  });

  afterEach(() => {
    ctrl?.stop();
    ctrl = undefined;
    if (prevDoc === undefined) {
      Reflect.deleteProperty(globalThis, 'document');
    } else {
      globalThis.document = prevDoc;
    }
  });

  it('maps all 7 graphics/Living Ring areas honestly without adding inert switches', () => {
    const ids = LIVING_RING_CONTROL_MAP.map((item) => item.id);
    const expected: readonly LivingRingAreaId[] = [
      'wildlife-density',
      'cave-lighting',
      'vegetation-distance',
      'atmosphere',
      'weather',
      'water',
      'shadows',
    ];
    expect(ids).toEqual(expected);

    const ipRe =
      /\b(niven|ringworld|kzin|scrith|rama|gundam|nms|island[- ]?three|heaven['’]?s[- ]?river)\b/i;
    for (const area of LIVING_RING_CONTROL_MAP) {
      expect(area.controls.length).toBeGreaterThan(0);
      expect(area.owners.length).toBeGreaterThan(0);
      expect(area.visibleChange.trim().length).toBeGreaterThan(20);
      expect(area.costLabel.trim().length).toBeGreaterThan(5);
      expect(area.evidenceNote.trim().length).toBeGreaterThan(20);
      expect(ipRe.test(`${area.visibleChange} ${area.evidenceNote}`)).toBe(false);
    }

    // Unsupported standalone sliders/switches are NOT added to OPTION_TOGGLE_CATALOG; documented as tier-only follow-ups.
    const catalogFlags = new Set(OPTION_TOGGLE_CATALOG.map((item) => item.flag));
    expect(catalogFlags.has('render-ground-cover')).toBe(false);
    expect(catalogFlags.has('render-water')).toBe(false);
    expect(catalogFlags.has('atmo-hifi')).toBe(false);
    expect(
      LIVING_RING_CONTROL_MAP.find((a) => a.id === 'vegetation-distance')?.followUpNote,
    ).toMatch(/Follow-up/i);

    // Quality tier wording matches @arcward/core settings (`plants`, `shadowCascades`, `aerialSlices`).
    expect(QUALITY_PRESET_SETTINGS.low.plants).toBe('low');
    expect(QUALITY_PRESET_SETTINGS.high.plants).toBe('high');
    expect(QUALITY_TIERS.laptop.shadowCascades).toBe(2);
    expect(QUALITY_TIERS.hero.shadowCascades).toBe(4);
    expect(QUALITY_TIERS.laptop.aerialSlices).toBe(16);
    expect(QUALITY_TIERS.hero.aerialSlices).toBe(32);

    // Uncertain/pending effects stay explicitly unranked and flag missing hardware validation.
    expect(getOptionVisualGuidance('fauna')?.costRank).toBe('unranked');
    expect(getOptionVisualGuidance('fauna')?.needsHardwareCheck).toBe(true);
    expect(getOptionVisualGuidance('season-look')?.costRank).toBe('unranked');
    expect(getOptionVisualGuidance('weather-coupled')?.costRank).toBe('unranked');
    expect(getOptionVisualGuidance('caves-lighting')?.costRank).toBe('moderate-cave');
  });

  it('reduces caves-lighting, preserves position/progress/unrelated choices, returns to auto, and reloads', () => {
    const env = createFakeEnv('?flags=options-drawer');
    globalThis.document = env.doc as unknown as Document;

    // Seed foreign saved options key + unrelated preferences (`fovDeg`, `audioMuted`, `lifeDensity`, `weather-coupled: false`).
    env.storage.setItem(
      OPTIONS_STORAGE_KEY,
      JSON.stringify({
        quality: 'high',
        progress: { cairns: 3 },
        version: 1,
        audioMuted: true,
        fovDeg: 96,
        lifeDensity: 'minimal',
        flagOverrides: { 'weather-coupled': false },
      }),
    );

    const smallSpec: RingSpec = ringSpecFromName('amber-hollow', presets.small).spec;
    const liveView = {
      pos: { ts0: 42, s: 12.5, u: -80, h: 140 },
      look: [1.1, -0.05] as [number, number],
      timeS: 3600,
    };
    const navigations: string[] = [];
    const makeApp = (flags: string[]): App =>
      ({
        spec: smallSpec,
        address: { ring: 'amber-hollow', overrides: {}, flags: [] },
        flags,
        quality: 'high',
        qualityPreset: 'high',
        readCurrentView: () => liveView,
        setFov: () => undefined,
        onRingChange: () => () => undefined,
      }) as unknown as App;

    ctrl = attachOptionsDrawer(
      makeApp([
        'options-drawer',
        'fauna',
        'weather-precip',
        'caves-lighting',
        'season-look',
        'render-shadows',
      ]),
      {
        doc: env.doc as unknown as Document,
        win: env.win as unknown as Window,
        storage: env.storage,
        availableFlags: [],
        navigate: (url) => navigations.push(url),
      },
    );
    ctrl.setOpen(true);

    // Verify 7-area Cost Guide and non-hover consequence/cost markup exist with aria-describedby.
    const guideAreas = env.findAll(env.body, (e) => typeof e.dataset.guideArea === 'string');
    expect(guideAreas).toHaveLength(7);
    const cavesToggle = env.findAll(
      env.body,
      (e) => e.dataset.optionToggle === 'caves-lighting',
    )[0];
    expect(cavesToggle?.getAttribute('aria-pressed')).toBe('true');
    const describedById = cavesToggle?.getAttribute('aria-describedby') ?? '';
    expect(describedById).toContain('aw-opt-cons-caves-lighting');
    expect(env.findById(env.body, 'aw-opt-cons-caves-lighting')?.textContent).toContain(
      'starwell shafts',
    );

    // 1. Reduce ONLY `caves-lighting` and reload -> preserves position, unrelated overrides & foreign keys.
    cavesToggle?.click();
    expect(ctrl.pendingReloadCount).toBe(1);
    const reloadUrl = ctrl.applyReload();
    expect(reloadUrl).toContain('/r/amber-hollow/ba-bil/-128.371,-0.08');
    expect(reloadUrl).toContain('look=63,-2.9');
    expect(reloadUrl).toContain('#look=1');

    const storedAfterReduce = JSON.parse(env.storage.getItem(OPTIONS_STORAGE_KEY) ?? '{}') as {
      quality?: string;
      progress?: { cairns?: number };
      audioMuted?: boolean;
      fovDeg?: number;
      lifeDensity?: string;
      flagOverrides?: Record<string, boolean>;
    };
    expect(storedAfterReduce.quality).toBe('high');
    expect(storedAfterReduce.progress).toEqual({ cairns: 3 });
    expect(storedAfterReduce.audioMuted).toBe(true);
    expect(storedAfterReduce.fovDeg).toBe(96);
    expect(storedAfterReduce.lifeDensity).toBe('minimal');
    expect(storedAfterReduce.flagOverrides).toEqual({
      'weather-coupled': false,
      'caves-lighting': false,
    });

    const parsedReduceFlags = parseFlags(new URL(reloadUrl, 'https://arcward.app').search);
    expect(parsedReduceFlags.has('no-caves-lighting')).toBe(true);
    expect(parsedReduceFlags.has('no-weather-coupled')).toBe(true);
    // Real skeleton resolver agrees with displayed Off state for both disabled options.
    const resolvedDisabled = resolveSkeletonDefaultFlags(parsedReduceFlags);
    expect(resolvedDisabled).not.toContain('caves-lighting');
    expect(resolvedDisabled).not.toContain('weather-coupled');
    expect(resolvedDisabled).toContain('fauna');
    ctrl.stop();

    // 2. Simulate reloaded session, return ONLY `caves-lighting` to Auto via `Use Auto` button, and reload.
    env.win.location.search = new URL(reloadUrl, 'https://arcward.app').search;
    env.win.location.href = `https://arcward.app${reloadUrl}`;
    ctrl = attachOptionsDrawer(
      makeApp(['options-drawer', 'fauna', 'weather-precip', 'season-look', 'render-shadows']),
      {
        doc: env.doc as unknown as Document,
        win: env.win as unknown as Window,
        storage: env.storage,
        availableFlags: [],
        navigate: (url) => navigations.push(url),
      },
    );
    ctrl.setOpen(true);

    const cavesForced = env.findAll(
      env.body,
      (e) => e.dataset.optionForced === 'caves-lighting',
    )[0];
    expect(cavesForced?.textContent).toContain('Forced Off by URL (?flags=no-caves-lighting)');
    const cavesAutoBtn = env.findAll(env.body, (e) => e.dataset.optionAuto === 'caves-lighting')[0];
    expect(cavesAutoBtn).toBeDefined();
    cavesAutoBtn?.click();

    expect(loadOptionsPreferences(env.storage).flagOverrides).toEqual({
      'weather-coupled': false,
    });
    expect(ctrl.pendingReloadCount).toBe(1);
    const autoReloadUrl = ctrl.applyReload();
    const autoFlags = parseFlags(new URL(autoReloadUrl, 'https://arcward.app').search);
    expect(autoFlags.has('no-caves-lighting')).toBe(false);
    expect(autoFlags.has('no-weather-coupled')).toBe(true);
    expect(autoReloadUrl).toContain('/r/amber-hollow/ba-bil/-128.371,-0.08');
    expect(autoReloadUrl).toContain('look=63,-2.9');

    const resolvedRestored = resolveSkeletonDefaultFlags(autoFlags);
    expect(resolvedRestored).toContain('caves-lighting');
    expect(resolvedRestored).not.toContain('weather-coupled');
    expect(navigations).toHaveLength(2);
  });

  it('handles tier changes (?q=low), explicit flags, invalid storage, and Life Density worker sync', () => {
    const env = createFakeEnv('?q=low&flags=options-drawer');
    globalThis.document = env.doc as unknown as Document;

    // Seed corrupt/invalid storage payload: normalizes safely and never leaves stale state.
    env.storage.setItem(OPTIONS_STORAGE_KEY, '{"lifeDensity":"extreme","fovDeg":"bad"}');
    expect(loadOptionsPreferences(env.storage).lifeDensity).toBe('serene');
    expect(loadOptionsPreferences(env.storage).fovDeg).toBe(80);

    const lowSpec: RingSpec = ringSpecFromName('amber-hollow', presets.small).spec;
    ctrl = attachOptionsDrawer(
      {
        spec: lowSpec,
        address: { ring: 'amber-hollow', overrides: {}, flags: [] },
        flags: ['options-drawer', 'render-shadows'],
        quality: 'low',
        qualityPreset: 'low',
        onRingChange: () => () => undefined,
      } as unknown as App,
      {
        doc: env.doc as unknown as Document,
        win: env.win as unknown as Window,
        storage: env.storage,
        availableFlags: [],
      },
    );
    ctrl.setOpen(true);

    const faunaForced = env.findAll(env.body, (e) => e.dataset.optionForced === 'fauna')[0];
    expect(faunaForced?.textContent).toContain('Low quality (?q=low)');
    const densityForced = env.findAll(env.body, (e) => e.dataset.role === 'life-density-forced')[0];
    expect(densityForced?.hidden).toBe(false);
    expect(densityForced?.textContent).toContain('Forced to Minimal automatically in Low quality');
    expect(env.findById(env.body, 'life-density-rich')?.disabled).toBe(true);
    expect(env.findById(env.body, 'life-density-minimal')?.getAttribute('aria-checked')).toBe(
      'true',
    );
    ctrl.stop();

    // High tier with explicit URL ?lifeDensity=rich overrides saved minimal and syncs worker.
    const postMessage = vi.fn();
    const envHigh = createFakeEnv('?flags=options-drawer&lifeDensity=rich');
    globalThis.document = envHigh.doc as unknown as Document;
    saveOptionsPreferences(
      {
        version: 1,
        flagOverrides: { fauna: false },
        audioMuted: false,
        fovDeg: 80,
        lifeDensity: 'minimal',
      },
      envHigh.storage,
    );
    ctrl = attachOptionsDrawer(
      {
        spec: lowSpec,
        address: { ring: 'amber-hollow', overrides: {}, flags: [] },
        flags: ['options-drawer'],
        quality: 'high',
        qualityPreset: 'high',
        onRingChange: () => () => undefined,
      } as unknown as App,
      {
        doc: envHigh.doc as unknown as Document,
        win: envHigh.win as unknown as Window,
        storage: envHigh.storage,
        availableFlags: [],
      },
    );
    ctrl.setOpen(true);
    const disconnect = connectLifeDensity({ postMessage }, '?lifeDensity=rich', false);
    expect(postMessage).toHaveBeenLastCalledWith({ __arcwardLifeDensity: 'rich' });
    expect(envHigh.findById(envHigh.body, 'life-density-rich')?.getAttribute('aria-checked')).toBe(
      'true',
    );
    expect(
      envHigh.findAll(envHigh.body, (e) => e.dataset.role === 'life-density-forced')[0]
        ?.textContent,
    ).toContain('Forced to Rich by URL');
    disconnect();

    // Non-forced Life Density allows returning to Automatic (`Use Auto (Serene)`).
    expect(resolveLifeDensityState('minimal', false, '').canReturnToAuto).toBe(true);
    const cleared = clearOptionOverride(
      {
        version: 1,
        flagOverrides: { 'caves-lighting': false, fauna: true },
        audioMuted: false,
        fovDeg: 80,
        lifeDensity: 'serene',
      },
      'caves-lighting',
    );
    expect(cleared.flagOverrides).toEqual({ fauna: true });
    expect(
      describeOptionControlState('fauna', cleared, parseFlags('?flags=no-living-ring'), new Set())
        .source,
    ).toBe('umbrella-off');
  });
});
