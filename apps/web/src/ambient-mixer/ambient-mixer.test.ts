import type { RingPos, RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import {
  AUDIO_A11Y_CHANGE_EVENT,
  AUDIO_A11Y_STORAGE_KEY,
  AUDIO_MUTE_CHANGE_EVENT,
} from '../audio/a11y-bridge.ts';
import ambientMixerFlag, { AMBIENT_MIXER_FLAG } from '../flags/ambient-mixer.ts';
import { SKELETON_DEFAULT_FLAGS } from '../skeleton/wire.ts';
import {
  AMBIENT_MIXER_HOTKEY_CODE,
  attachAmbientMixer,
  shouldIgnoreAmbientMixerHotkey,
} from './boot.ts';
import {
  AMBIENT_LAYER_IDS,
  AMBIENT_MIXER_EVENT,
  AMBIENT_MIXER_STORAGE_KEY,
  computeEffectiveLayerGains,
  createDefaultAmbientMixerState,
  evaluateAmbientMixer,
  loadAmbientMixerState,
  normalizeAmbientMixerState,
  saveAmbientMixerState,
  updateAmbientLayer,
  updateAmbientMasterGain,
} from './model.ts';
import { AMBIENT_MIXER_CSS, createAmbientMixerUi } from './ui.ts';

// Flush lazy flag import() calls before Vitest tears down this worker (#4662, #4723).
afterEach(async () => {
  await vi.dynamicImportSettled();
});

function makeFakeDom() {
  const docListeners = new Map<string, Set<(ev: Event) => void>>();
  const winListeners = new Map<string, Set<(ev: Event) => void>>();
  const headChildren: FakeNode[] = [];
  const bodyChildren: FakeNode[] = [];
  const dispatchedCustom: Array<{ type: string; detail: unknown }> = [];
  let activeEl: FakeNode | null = null;
  let visibilityState: DocumentVisibilityState = 'visible';

  interface FakeNode {
    tagName: string;
    nodeType: number;
    id: string;
    className: string;
    type: string;
    min: string;
    max: string;
    step: string;
    value: string;
    textContent: string;
    hidden: boolean;
    open: boolean;
    parentNode: FakeNode | null;
    parentElement: FakeNode | null;
    children: FakeNode[];
    dataset: Record<string, string>;
    attrs: Map<string, string>;
    listeners: Map<string, Set<(ev: Event) => void>>;
    classList: { contains: (tok: string) => boolean };
    appendChild: (child: FakeNode) => FakeNode;
    removeChild: (child: FakeNode) => FakeNode;
    remove: () => void;
    setAttribute: (k: string, v: string) => void;
    getAttribute: (k: string) => string | null;
    addEventListener: (t: string, fn: (ev: Event) => void) => void;
    removeEventListener: (t: string, fn: (ev: Event) => void) => void;
    dispatchEvent: (ev: Event) => boolean;
    click: () => void;
    focus: () => void;
    contains: (node: unknown) => boolean;
  }

  const makeNode = (tagName: string): FakeNode => {
    const node: FakeNode = {
      tagName: tagName.toUpperCase(),
      nodeType: 1,
      id: '',
      className: '',
      type: '',
      min: '',
      max: '',
      step: '',
      value: '',
      textContent: '',
      hidden: false,
      open: false,
      parentNode: null,
      parentElement: null,
      children: [],
      dataset: {},
      attrs: new Map(),
      listeners: new Map(),
      classList: {
        contains(tok: string) {
          return node.className.split(/\s+/).includes(tok);
        },
      },
      appendChild(child: FakeNode) {
        child.parentNode = node;
        child.parentElement = node;
        node.children.push(child);
        return child;
      },
      removeChild(child: FakeNode) {
        const idx = node.children.indexOf(child);
        if (idx >= 0) node.children.splice(idx, 1);
        child.parentNode = null;
        child.parentElement = null;
        return child;
      },
      remove() {
        const p = node.parentNode;
        if (p) {
          p.removeChild(node);
        } else {
          const hIdx = headChildren.indexOf(node);
          if (hIdx >= 0) headChildren.splice(hIdx, 1);
          const bIdx = bodyChildren.indexOf(node);
          if (bIdx >= 0) bodyChildren.splice(bIdx, 1);
        }
      },
      setAttribute(k: string, v: string) {
        node.attrs.set(k, v);
        if (k === 'open') node.open = true;
      },
      getAttribute(k: string) {
        return node.attrs.get(k) ?? null;
      },
      addEventListener(t: string, fn: (ev: Event) => void) {
        let s = node.listeners.get(t);
        if (!s) {
          s = new Set();
          node.listeners.set(t, s);
        }
        s.add(fn);
      },
      removeEventListener(t: string, fn: (ev: Event) => void) {
        node.listeners.get(t)?.delete(fn);
      },
      dispatchEvent(ev: Event) {
        for (const fn of node.listeners.get(ev.type) ?? []) fn(ev);
        return true;
      },
      click() {
        node.dispatchEvent({ type: 'click', stopPropagation() {} } as unknown as Event);
      },
      focus() {
        activeEl = node;
      },
      contains(target: unknown): boolean {
        if (target === node) return true;
        return node.children.some((c) => c.contains(target));
      },
    };
    return node;
  };

  const head = makeNode('head');
  head.children = headChildren;
  const body = makeNode('body');
  body.children = bodyChildren;
  const htmlEl = makeNode('html');

  const walkFind = (nodes: FakeNode[], pred: (n: FakeNode) => boolean): FakeNode | null => {
    for (const n of nodes) {
      if (pred(n)) return n;
      const found = walkFind(n.children, pred);
      if (found) return found;
    }
    return null;
  };

  const doc = {
    documentElement: htmlEl,
    head,
    body,
    get activeElement() {
      return activeEl;
    },
    set activeElement(v: FakeNode | null) {
      activeEl = v;
    },
    get visibilityState() {
      return visibilityState;
    },
    set visibilityState(next: DocumentVisibilityState) {
      visibilityState = next;
    },
    createElement(tag: string) {
      return makeNode(tag);
    },
    createElementNS(_ns: string, tag: string) {
      return makeNode(tag);
    },
    getElementById(id: string) {
      return (
        walkFind(headChildren, (n) => n.id === id) ?? walkFind(bodyChildren, (n) => n.id === id)
      );
    },
    querySelector(sel: string) {
      if (sel.includes('.aw-clean')) {
        if (htmlEl.classList.contains('aw-clean') || body.classList.contains('aw-clean')) {
          return body;
        }
        return walkFind(bodyChildren, (n) => n.classList.contains('aw-clean'));
      }
      if (sel.includes('dialog[open]')) {
        return walkFind(bodyChildren, (n) => n.tagName === 'DIALOG' && n.open);
      }
      if (sel.includes('aria-modal')) {
        return walkFind(bodyChildren, (n) => n.getAttribute('aria-modal') === 'true' && !n.hidden);
      }
      return null;
    },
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
    dispatchEvent(ev: Event) {
      const ce = ev as CustomEvent<unknown>;
      if (ce.type === AMBIENT_MIXER_EVENT) {
        dispatchedCustom.push({ type: ce.type, detail: ce.detail });
      }
      for (const fn of docListeners.get(ev.type) ?? []) fn(ev);
      return true;
    },
  };

  let rafSeq = 0;
  const rafQueue = new Map<number, () => void>();
  const win = {
    requestAnimationFrame(cb: () => void) {
      rafSeq += 1;
      rafQueue.set(rafSeq, cb);
      return rafSeq;
    },
    cancelAnimationFrame(id: number) {
      rafQueue.delete(id);
    },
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
    dispatchEvent(ev: Event) {
      for (const fn of winListeners.get(ev.type) ?? []) fn(ev);
      return true;
    },
  };

  const storageMap = new Map<string, string>();
  const storage = {
    getItem: (k: string) => storageMap.get(k) ?? null,
    setItem: (k: string, v: string) => {
      storageMap.set(k, v);
    },
  };

  return {
    doc,
    win,
    body,
    headChildren,
    bodyChildren,
    docListeners,
    winListeners,
    rafQueue,
    storage,
    storageMap,
    dispatchedCustom,
    makeNode,
  };
}

describe('ambient-mixer 5-stem gains, Solo/Mute, WebAudio monitor, and #5106 lifecycle (#2330)', () => {
  it('computes Solo/Mute precedence, defends prototype pollution & extreme ts0=1e308/-0/NaN, and meets CPU budget', async () => {
    const poisoned = JSON.parse(
      '{"__proto__":{"polluted":true},"masterGain":1.5,"layers":{"__proto__":{"gain":1},"wind":{"gain":-0.4,"muted":false,"solo":true},"chimes":{"gain":0.9,"muted":true,"solo":true}}}',
    );
    const norm = normalizeAmbientMixerState(poisoned);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(norm.masterGain).toBe(1);
    expect(norm.layers.wind.gain).toBe(0);
    expect(norm.layers.wind.solo).toBe(true);
    expect(norm.layers.chimes.muted).toBe(true);

    // Corrupt / throwing storage falls back gracefully.
    const env = makeFakeDom();
    env.storage.setItem(AMBIENT_MIXER_STORAGE_KEY, '{bad json');
    expect(loadAmbientMixerState(env.storage)).toEqual(createDefaultAmbientMixerState());
    expect(
      saveAmbientMixerState(norm, {
        setItem() {
          throw new Error('QuotaExceeded');
        },
      }),
    ).toBe(false);
    expect(saveAmbientMixerState(norm, env.storage)).toBe(true);
    expect(loadAmbientMixerState(env.storage)).toEqual(norm);

    // Solo precedence: only non-muted solo stems emit > 0; global mute zeroes everything.
    let s = createDefaultAmbientMixerState();
    s = updateAmbientMasterGain(s, 1);
    s = updateAmbientLayer(s, 'fauna', { gain: 0.9, solo: true });
    s = updateAmbientLayer(s, 'chimes', { gain: 0.8, solo: true, muted: true });
    const eff = computeEffectiveLayerGains(s, false, {
      monoAudio: false,
      ambienceGain: 0.5,
      effectsGain: 1,
      uiGain: 1,
    });
    expect(eff.anySolo).toBe(true);
    expect(eff.gains.fauna).toBe(0.45);
    expect(eff.gains.wind).toBe(0);
    expect(eff.gains.chimes).toBe(0);

    const effMuted = computeEffectiveLayerGains(s, true);
    for (const id of AMBIENT_LAYER_IDS) {
      expect(effMuted.gains[id]).toBe(0);
    }

    // Float64 ts0 = 1e308, -0, NaN, and degenerate RingSpec stay finite and non-negative-zero.
    const { spec } = ringSpecFromName('amber-hollow', { ringClass: 'great' });
    const extremePos: RingPos = {
      ts0: 1e308,
      s: -0,
      u: Number.NaN,
      h: Number.POSITIVE_INFINITY,
    };
    const snap = evaluateAmbientMixer(
      spec,
      extremePos,
      createDefaultAmbientMixerState(),
      false,
      15,
    );
    expect(snap.activeCount).toBe(5);
    for (const id of AMBIENT_LAYER_IDS) {
      expect(Number.isFinite(snap.stemLevels[id])).toBe(true);
      expect(Object.is(snap.stemLevels[id], -0)).toBe(false);
    }
    const badSnap = evaluateAmbientMixer({ ...spec, circumferenceM: -1 }, extremePos, s, false);
    expect(badSnap.activeCount).toBe(1);

    // CPU budget (<= 0.05 ms real / < 0.5 ms 10x CI cap).
    const batch = 200;
    const budget = await measureBudget(
      () => {
        for (let i = 0; i < batch; i++) {
          evaluateAmbientMixer(spec, extremePos, s, false, i * 0.1);
        }
      },
      { warmups: 1, rounds: 5 },
    );
    const perCallNormalisedMs = budget.normalisedMs / batch;
    const perCallRawMs = budget.ms / batch;
    console.info(
      `[ambient-mixer] evaluateAmbientMixer raw=${perCallRawMs.toFixed(5)}ms norm=${perCallNormalisedMs.toFixed(5)}ms (real <= 0.05ms, 10x cap 0.5ms)`,
    );
    expect(Number.isFinite(budget.ms)).toBe(true);
    expect(perCallNormalisedMs).toBeLessThan(0.5);
  });

  it('guards Alt+Shift+] (BracketRight) strictly against Alt+Shift+[, bare BracketRight, Shift+A, editables, modals, and Clean View (#5106)', () => {
    const env = makeFakeDom();
    const doc = env.doc as unknown as Document;

    const mkEv = (overrides: Partial<KeyboardEvent> & { composedPath?: () => EventTarget[] }) =>
      ({
        code: AMBIENT_MIXER_HOTKEY_CODE,
        key: '}',
        altKey: true,
        shiftKey: true,
        ctrlKey: false,
        metaKey: false,
        repeat: false,
        isComposing: false,
        keyCode: 221,
        defaultPrevented: false,
        target: null,
        ...overrides,
      }) as unknown as KeyboardEvent;

    expect(shouldIgnoreAmbientMixerHotkey(mkEv({}), doc)).toBe(false);
    expect(shouldIgnoreAmbientMixerHotkey(mkEv({ code: 'BracketLeft' }), doc)).toBe(true); // ring-codex
    expect(shouldIgnoreAmbientMixerHotkey(mkEv({ altKey: false, shiftKey: false }), doc)).toBe(
      true,
    ); // speed/building BracketRight
    expect(shouldIgnoreAmbientMixerHotkey(mkEv({ altKey: false, shiftKey: true }), doc)).toBe(true);
    expect(shouldIgnoreAmbientMixerHotkey(mkEv({ ctrlKey: true }), doc)).toBe(true);
    expect(shouldIgnoreAmbientMixerHotkey(mkEv({ repeat: true }), doc)).toBe(true);
    expect(shouldIgnoreAmbientMixerHotkey(mkEv({ isComposing: true }), doc)).toBe(true);
    expect(shouldIgnoreAmbientMixerHotkey(mkEv({ keyCode: 229 }), doc)).toBe(true);

    const textInput = env.makeNode('input');
    textInput.type = 'text';
    expect(
      shouldIgnoreAmbientMixerHotkey(
        mkEv({ composedPath: () => [textInput as unknown as EventTarget] }),
        doc,
      ),
    ).toBe(true);

    const dialogEl = env.makeNode('dialog');
    dialogEl.setAttribute('open', '');
    env.body.appendChild(dialogEl);
    expect(shouldIgnoreAmbientMixerHotkey(mkEv({}), doc)).toBe(true);
    dialogEl.remove();

    env.doc.documentElement.className = 'aw-clean';
    expect(shouldIgnoreAmbientMixerHotkey(mkEv({}), doc)).toBe(true);
  });

  it('mounts 5-stem SVG meter, enforces mute-safe WebAudio & partial-init close, and tears down cleanly on stop()', () => {
    const env = makeFakeDom();
    const { spec } = ringSpecFromName('amber-hollow', { ringClass: 'great' });
    const ringListeners = new Set<(next: { spec: RingSpec }) => void>();
    const pos: RingPos = { ts0: 2, s: 10, u: 40, h: 120 };

    const app = {
      spec,
      readCurrentView: () => ({ pos, timeS: 20 }),
      onRingChange(fn: (next: { spec: RingSpec }) => void) {
        ringListeners.add(fn);
        return () => ringListeners.delete(fn);
      },
    } as unknown as App;

    let ctxCreated = 0;
    let ctxClosed = 0;
    const recordedGains: number[] = [];
    class FakeAudioContext {
      currentTime = 1;
      destination = {};
      constructor() {
        ctxCreated += 1;
      }
      createOscillator() {
        return {
          type: 'sine',
          frequency: { value: 0 },
          connect() {},
          start() {},
          stop() {},
          disconnect() {},
        };
      }
      createGain() {
        return {
          gain: {
            value: 0,
            setValueAtTime(v: number) {
              recordedGains.push(v);
            },
          },
          connect() {},
          disconnect() {},
        };
      }
      resume() {
        return Promise.resolve();
      }
      close() {
        ctxClosed += 1;
        return Promise.resolve();
      }
    }
    (env.win as unknown as { AudioContext: unknown }).AudioContext = FakeAudioContext;

    const ctrl = attachAmbientMixer(app, {
      doc: env.doc as unknown as Document,
      win: env.win as unknown as Window,
      storage: env.storage,
    });

    expect(env.headChildren.some((n) => n.id === 'aw-ambient-mixer-style')).toBe(true);
    const root = env.bodyChildren[0];
    expect(root?.dataset.panel).toBe('ambient-mixer');
    expect(ctxCreated).toBe(0);
    expect(env.dispatchedCustom.length).toBeGreaterThanOrEqual(1);

    // CSS #5106 invariants.
    expect(AMBIENT_MIXER_CSS).not.toContain('!important');
    expect(AMBIENT_MIXER_CSS).not.toContain('.aw-ui[hidden]');
    expect(AMBIENT_MIXER_CSS).toContain('body:has(.aw-ui.aw-clean)');
    expect(AMBIENT_MIXER_CSS).toContain('forced-colors: active');
    expect(AMBIENT_MIXER_CSS).toContain('prefers-reduced-motion: reduce');

    // SVG contains 5 stem level rects.
    const svgEl = root?.children[1]?.children[0];
    expect(
      svgEl?.children.filter((c) => c.tagName === 'RECT' && c.getAttribute('data-stem') !== null)
        .length,
    ).toBe(5);

    // Solo / Mute / Slider / Reset persistence & events.
    ctrl.toggleLayerSolo('chimes');
    expect(ctrl.state.layers.chimes.solo).toBe(true);
    ctrl.setLayerGain('chimes', 0.9);
    expect(loadAmbientMixerState(env.storage).layers.chimes.gain).toBe(0.9);

    // Click Monitor -> starts AudioContext; global mute event drives recorded gains to 0.
    const footer = root?.children[1]?.children[7];
    const monitorBtn = footer?.children[0];
    monitorBtn?.click();
    expect(ctxCreated).toBe(1);

    env.doc.dispatchEvent({
      type: AUDIO_MUTE_CHANGE_EVENT,
      detail: { muted: true },
    } as unknown as Event);
    expect(recordedGains.slice(-5).every((g) => g === 0)).toBe(true);

    env.storage.setItem(AUDIO_A11Y_STORAGE_KEY, JSON.stringify({ ambienceGain: 0.4 }));
    env.doc.dispatchEvent({ type: AUDIO_A11Y_CHANGE_EVENT } as unknown as Event);

    ctrl.reset();
    expect(ctrl.state).toEqual(createDefaultAmbientMixerState());

    // Alt+Shift+] toggles open state; Escape when focus inside collapses cleanly.
    env.win.dispatchEvent({
      type: 'keydown',
      code: 'BracketRight',
      altKey: true,
      shiftKey: true,
      ctrlKey: false,
      metaKey: false,
      repeat: false,
      isComposing: false,
      keyCode: 221,
      defaultPrevented: false,
      preventDefault() {},
    } as unknown as Event);
    expect(ctrl.open).toBe(false);

    ctrl.setOpen(true);
    env.win.dispatchEvent({
      type: 'keydown',
      code: 'Escape',
      repeat: false,
      isComposing: false,
      keyCode: 27,
      defaultPrevented: false,
      target: root,
      preventDefault() {},
    } as unknown as Event);
    expect(ctrl.open).toBe(false);

    // visibilitychange pauses & resumes rAF.
    expect(env.rafQueue.size).toBe(1);
    env.doc.visibilityState = 'hidden';
    env.doc.dispatchEvent({ type: 'visibilitychange' } as unknown as Event);
    expect(env.rafQueue.size).toBe(0);
    env.doc.visibilityState = 'visible';
    env.doc.dispatchEvent({ type: 'visibilitychange' } as unknown as Event);
    expect(env.rafQueue.size).toBe(1);

    // Full teardown removes DOM, <style>, AudioContext, and listeners.
    ctrl.stop();
    expect(ctxClosed).toBe(1);
    expect(env.bodyChildren.length).toBe(0);
    expect(env.headChildren.length).toBe(0);
    expect(env.winListeners.get('keydown')?.size ?? 0).toBe(0);
    expect(env.docListeners.get('visibilitychange')?.size ?? 0).toBe(0);
    expect(ringListeners.size).toBe(0);
    expect(env.rafQueue.size).toBe(0);

    // Refcounted style removal.
    const ui1 = createAmbientMixerUi({ doc: env.doc as unknown as Document });
    const ui2 = createAmbientMixerUi({ doc: env.doc as unknown as Document });
    expect(env.headChildren.length).toBe(1);
    ui1.destroy();
    expect(env.headChildren.length).toBe(1);
    ui2.destroy();
    expect(env.headChildren.length).toBe(0);

    // Partial WebAudio init closes AudioContext cleanly without leak.
    let partialClosed = 0;
    const partialEnv = makeFakeDom();
    (partialEnv.win as unknown as { AudioContext: unknown }).AudioContext = class {
      createOscillator() {
        throw new Error('blocked');
      }
      close() {
        partialClosed += 1;
        return Promise.resolve();
      }
    };
    const partialCtrl = attachAmbientMixer(app, {
      doc: partialEnv.doc as unknown as Document,
      win: partialEnv.win as unknown as Window,
      storage: partialEnv.storage,
    });
    const partialMonitorBtn = partialEnv.bodyChildren[0]?.children[1]?.children[7]?.children[0];
    partialMonitorBtn?.click();
    expect(partialClosed).toBe(1);
    partialCtrl.stop();
  });

  it('registers lazy opt-in FeatureFlag without touching bare / defaults and aborts cleanly on immediate stop()', async () => {
    expect(ambientMixerFlag.name).toBe(AMBIENT_MIXER_FLAG);
    expect(ambientMixerFlag.defaultEnabled).toBeUndefined();
    expect(SKELETON_DEFAULT_FLAGS).not.toContain(AMBIENT_MIXER_FLAG);

    const stopFn = ambientMixerFlag.apply?.({
      spec: ringSpecFromName('amber-hollow', { ringClass: 'great' }).spec,
      readCurrentView: () => null,
      onRingChange: () => () => {},
    } as unknown as App);
    expect(typeof stopFn).toBe('function');
    if (typeof stopFn === 'function') stopFn();
    await vi.waitFor(() => Promise.resolve());
  });
});
