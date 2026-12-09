import { parseFlags } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import ambientMixerFlag from '../flags/ambient-mixer.ts';
import { allFlags, flagsOn } from '../skeleton/flags.ts';
import { resolveSkeletonDefaultFlags, SKELETON_DEFAULT_FLAGS } from '../skeleton/wire.ts';
import { attachAmbientMixer, shouldIgnoreAmbientMixerHotkey } from './boot.ts';
import {
  AMBIENT_CHANNEL_IDS,
  AMBIENT_MIN_DB,
  AMBIENT_MIXER_EVENT,
  AMBIENT_MIXER_FLAG,
  AMBIENT_MIXER_PRESETS,
  AMBIENT_MIXER_STORAGE_KEY,
  AMBIENT_MIXER_TOGGLE_KEY,
  applyAmbientPreset,
  computeAmbientSnapshot,
  createAmbientMixerState,
  dbToLinearGain,
  formatDbLabel,
  linearGainToDb,
  loadAmbientMixerState,
  normalizeAmbientMixerState,
  saveAmbientMixerState,
  setChannelGainDb,
  toggleChannelMute,
  toggleChannelSolo,
} from './state.ts';

interface StubNode {
  tagName: string;
  id: string;
  className: string;
  textContent: string;
  hidden: boolean;
  type?: string;
  min?: string;
  max?: string;
  step?: string;
  value?: string;
  dataset: Record<string, string>;
  attrs: Record<string, string>;
  children: StubNode[];
  listeners: Map<string, Set<(ev: unknown) => void>>;
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
  append(...nodes: StubNode[]): void;
  remove(): void;
  addEventListener(type: string, fn: (ev: unknown) => void): void;
  removeEventListener(type: string, fn: (ev: unknown) => void): void;
  dispatchEvent(ev: unknown): boolean;
}

function makeStubNode(tagName: string): StubNode {
  const node: StubNode = {
    tagName: tagName.toUpperCase(),
    id: '',
    className: '',
    textContent: '',
    hidden: false,
    dataset: {},
    attrs: {},
    children: [],
    listeners: new Map(),
    setAttribute(name, value) {
      node.attrs[name] = String(value);
    },
    getAttribute(name) {
      return Object.hasOwn(node.attrs, name) ? (node.attrs[name] ?? null) : null;
    },
    append(...nodes) {
      node.children.push(...nodes);
    },
    remove() {
      node.attrs['data-removed'] = '1';
    },
    addEventListener(type, fn) {
      let set = node.listeners.get(type);
      if (!set) {
        set = new Set();
        node.listeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type, fn) {
      node.listeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev) {
      const type = (ev as { type?: string })?.type ?? 'click';
      const set = node.listeners.get(type);
      if (set) {
        for (const fn of set) fn(ev);
      }
      return true;
    },
  };
  return node;
}

function makeStubDom(search = '?flags=ambient-mixer') {
  const head = makeStubNode('head');
  const body = makeStubNode('body');
  const winListeners = new Map<string, Set<(ev: unknown) => void>>();
  const dispatched: Array<{ type: string; detail: unknown }> = [];
  const selectors = new Set<string>();
  const rootClasses = new Set<string>();
  let activeElement: unknown = null;

  const findById = (node: StubNode, id: string): StubNode | null => {
    if (node.id === id) return node;
    for (const child of node.children) {
      const m = findById(child, id);
      if (m) return m;
    }
    return null;
  };

  const doc = {
    head,
    body,
    documentElement: {
      classList: { contains: (name: string) => rootClasses.has(name) },
    },
    get activeElement() {
      return activeElement;
    },
    set activeElement(v: unknown) {
      activeElement = v;
    },
    getElementById: (id: string) => findById(head, id) ?? findById(body, id),
    querySelector: (sel: string) => (selectors.has(sel) ? ({} as Element) : null),
    createElement: (tag: string) => makeStubNode(tag),
  };

  const win = {
    location: { search },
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
    dispatchEvent(ev: { type?: string; detail?: unknown }) {
      if (ev.type) {
        dispatched.push({ type: ev.type, detail: ev.detail });
        const set = winListeners.get(ev.type);
        if (set) for (const fn of set) fn(ev);
      }
      return true;
    },
  };

  return { doc, win, head, body, selectors, rootClasses, dispatched };
}

function makeStorage(throwing = false) {
  const map = new Map<string, string>();
  return {
    map,
    getItem(k: string): string | null {
      if (throwing) throw new Error('SecurityError');
      return map.get(k) ?? null;
    },
    setItem(k: string, v: string): void {
      if (throwing) throw new Error('QuotaExceededError');
      map.set(k, v);
    },
  };
}

describe('ambient-mixer acoustic state, presets, persistence & #5106 HUD', () => {
  it('converts dB <-> linear gain deterministically and clamps NaN/Inf/bounds', () => {
    expect(dbToLinearGain(0)).toBeCloseTo(1, 5);
    expect(dbToLinearGain(6)).toBeCloseTo(1.99526, 4);
    expect(dbToLinearGain(-6)).toBeCloseTo(0.501187, 4);
    expect(dbToLinearGain(AMBIENT_MIN_DB)).toBe(0);
    expect(dbToLinearGain(-100)).toBe(0);
    expect(dbToLinearGain(Number.NaN)).toBe(0);

    expect(linearGainToDb(1)).toBe(0);
    expect(linearGainToDb(0)).toBe(AMBIENT_MIN_DB);
    expect(linearGainToDb(Number.NaN)).toBe(AMBIENT_MIN_DB);

    expect(formatDbLabel(0, false)).toBe('0 dB');
    expect(formatDbLabel(3, false)).toBe('+3 dB');
    expect(formatDbLabel(-12, false)).toBe('-12 dB');
    expect(formatDbLabel(0, true)).toBe('Mute');
    expect(formatDbLabel(AMBIENT_MIN_DB, false)).toBe('Mute');
  });

  it('handles 7-channel presets, solo/mute routing, and isolated storage cleanly', () => {
    const base = createAmbientMixerState('ringworld-natural');
    expect(AMBIENT_CHANNEL_IDS).toHaveLength(7);
    expect(AMBIENT_MIXER_PRESETS).toHaveLength(4);

    // Solo suppresses non-soloed channels while honoring master scaling.
    const soloed = toggleChannelSolo(base, 'chimes');
    const soloSnap = computeAmbientSnapshot(soloed);
    expect(soloSnap.anySolo).toBe(true);
    expect(soloSnap.effectiveGains.chimes).toBeCloseTo(1, 5);
    expect(soloSnap.effectiveGains.wind).toBe(0);
    expect(soloSnap.effectiveGains.weather).toBe(0);

    // Master mute silences every channel regardless of solo.
    const masterMuted = toggleChannelMute(soloed, 'master');
    const mutedSnap = computeAmbientSnapshot(masterMuted);
    expect(mutedSnap.masterMuted).toBe(true);
    expect(mutedSnap.effectiveGains.chimes).toBe(0);
    expect(mutedSnap.effectiveGains.master).toBe(0);

    // Gain edit clears activePresetId; preset re-application resets mutes/solos.
    const adjusted = setChannelGainDb(base, 'fauna', -6);
    expect(adjusted.activePresetId).toBeNull();
    expect(adjusted.channels.fauna.gainDb).toBe(-6);

    const night = applyAmbientPreset('night-chorus');
    expect(night.activePresetId).toBe('night-chorus');
    expect(night.channels.fauna.gainDb).toBe(4);

    // Storage round-trip & corrupt/throwing isolation.
    const store = makeStorage();
    expect(saveAmbientMixerState(night, store)).toBe(true);
    expect(loadAmbientMixerState(store).activePresetId).toBe('night-chorus');
    store.map.set(AMBIENT_MIXER_STORAGE_KEY, '{corrupt json');
    expect(loadAmbientMixerState(store).activePresetId).toBe('ringworld-natural');
    expect(
      normalizeAmbientMixerState(JSON.parse('{"__proto__":{"polluted":true}}')).activePresetId,
    ).toBe('ringworld-natural');
    expect(
      normalizeAmbientMixerState({ channels: JSON.parse('{"__proto__":{"gainDb":6}}') }).channels
        .master.gainDb,
    ).toBe(0);

    const badStore = makeStorage(true);
    expect(saveAmbientMixerState(night, badStore)).toBe(false);
    expect(loadAmbientMixerState(badStore).activePresetId).toBe('ringworld-natural');
  });

  it('registers ?flags=ambient-mixer off bare `/` and complies with #5106 UI & Shift+A guards', () => {
    expect(SKELETON_DEFAULT_FLAGS).not.toContain(AMBIENT_MIXER_FLAG);
    const bare = resolveSkeletonDefaultFlags(parseFlags(''));
    expect(bare).not.toContain(AMBIENT_MIXER_FLAG);
    const all = allFlags();
    expect(all.filter((f) => f.name === AMBIENT_MIXER_FLAG)).toHaveLength(1);
    expect(flagsOn(bare, all).some((f) => f.name === AMBIENT_MIXER_FLAG)).toBe(false);
    expect(ambientMixerFlag.configure).toBeUndefined();

    const { spec } = ringSpecFromName('amber-reach');
    const app = { spec } as unknown as App;
    const { doc, win, head, body, selectors, rootClasses, dispatched } = makeStubDom();
    const store = makeStorage();
    const ctrl = attachAmbientMixer(app, {
      doc: doc as unknown as Document,
      win: win as unknown as Window,
      storage: store,
    });

    const styleEl = head.children.find((n) => n.id === 'aw-ambient-mixer-css');
    expect(styleEl).toBeDefined();
    expect(styleEl?.textContent).toContain(':focus-visible');
    expect(styleEl?.textContent).toContain('@media (prefers-reduced-motion: reduce)');
    expect(styleEl?.textContent).toContain('@media (forced-colors: active)');
    expect(styleEl?.textContent).toContain('body:has(.aw-ui.aw-clean)');
    expect(styleEl?.textContent).not.toContain('.aw-ui[hidden]');
    expect(styleEl?.textContent).not.toContain('!important');

    const hud = body.children.find((n) => n.dataset.ambientMixer === 'hud');
    expect(hud?.getAttribute('role')).toBe('region');
    expect(dispatched.some((e) => e.type === AMBIENT_MIXER_EVENT)).toBe(true);

    const findButtons = (n: StubNode): StubNode[] => [
      ...(n.tagName === 'BUTTON' ? [n] : []),
      ...n.children.flatMap(findButtons),
    ];
    const buttons = hud ? findButtons(hud) : [];
    const stormBtn = buttons.find((b) => b.dataset.preset === 'storm-immersion');
    stormBtn?.dispatchEvent({ type: 'click' });
    expect(ctrl.getSnapshot().state.activePresetId).toBe('storm-immersion');

    const muteWind = buttons.find((b) => b.dataset.action === 'mute-wind');
    muteWind?.dispatchEvent({ type: 'click' });
    expect(ctrl.getSnapshot().state.channels.wind.muted).toBe(true);

    // Drawer keydown boundary stops Space/arrows from bubbling to game jump while passing Escape & Shift+A.
    let spaceStopped = false;
    hud?.dispatchEvent({
      type: 'keydown',
      code: 'Space',
      shiftKey: false,
      stopPropagation: () => {
        spaceStopped = true;
      },
    } as unknown as KeyboardEvent);
    expect(spaceStopped).toBe(true);

    let toggleStopped = false;
    hud?.dispatchEvent({
      type: 'keydown',
      code: AMBIENT_MIXER_TOGGLE_KEY,
      shiftKey: true,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      stopPropagation: () => {
        toggleStopped = true;
      },
    } as unknown as KeyboardEvent);
    expect(toggleStopped).toBe(false);

    // Shift+A toggles drawer cleanly.
    let prevented = false;
    win.dispatchEvent({
      type: 'keydown',
      code: AMBIENT_MIXER_TOGGLE_KEY,
      shiftKey: true,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      repeat: false,
      isComposing: false,
      defaultPrevented: false,
      preventDefault: () => {
        prevented = true;
      },
      composedPath: () => [],
    } as unknown as KeyboardEvent);
    expect(prevented).toBe(true);
    expect(ctrl.open).toBe(false);

    // Hotkey guards block unshifted KeyA, IME, Shadow DOM input, [aria-modal="true"]:not([hidden]), .aw-ui.aw-clean.
    const validKey = {
      code: AMBIENT_MIXER_TOGGLE_KEY,
      shiftKey: true,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      repeat: false,
      isComposing: false,
      defaultPrevented: false,
      target: null,
      composedPath: () => [],
    } as unknown as KeyboardEvent;
    expect(shouldIgnoreAmbientMixerHotkey(validKey, doc as unknown as Document)).toBe(false);
    expect(
      shouldIgnoreAmbientMixerHotkey({ ...validKey, shiftKey: false }, doc as unknown as Document),
    ).toBe(true);
    expect(
      shouldIgnoreAmbientMixerHotkey(
        { ...validKey, isComposing: true },
        doc as unknown as Document,
      ),
    ).toBe(true);
    expect(
      shouldIgnoreAmbientMixerHotkey(
        {
          ...validKey,
          composedPath: () => [{ tagName: 'INPUT', type: 'text' }],
        } as unknown as KeyboardEvent,
        doc as unknown as Document,
      ),
    ).toBe(true);
    selectors.add('[aria-modal="true"]:not([hidden])');
    expect(shouldIgnoreAmbientMixerHotkey(validKey, doc as unknown as Document)).toBe(true);
    selectors.clear();
    selectors.add('.aw-ui.aw-clean');
    expect(shouldIgnoreAmbientMixerHotkey(validKey, doc as unknown as Document)).toBe(true);
    selectors.clear();
    rootClasses.add('aw-clean');
    expect(shouldIgnoreAmbientMixerHotkey(validKey, doc as unknown as Document)).toBe(true);

    ctrl.stop();
    ctrl.stop();
    expect(hud?.attrs['data-removed']).toBe('1');
    expect(styleEl?.attrs['data-removed']).toBe('1');

    // ?benchShot=1 skips UI mounting.
    const benchDom = makeStubDom('?flags=ambient-mixer&benchShot=1');
    const benchCtrl = attachAmbientMixer(app, {
      doc: benchDom.doc as unknown as Document,
      win: benchDom.win as unknown as Window,
      storage: store,
    });
    expect(benchCtrl.open).toBe(false);
    expect(benchDom.body.children).toHaveLength(0);
  });
});
