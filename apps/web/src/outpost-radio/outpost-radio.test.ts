import { fromAbsS, type RingPos, type RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import { AUDIO_MUTE_CHANGE_EVENT } from '../audio/a11y-bridge.ts';
import outpostRadioFlag, { OUTPOST_RADIO_FLAG } from '../flags/outpost-radio.ts';
import { SKELETON_DEFAULT_FLAGS } from '../skeleton/wire.ts';
import {
  attachOutpostRadio,
  OUTPOST_RADIO_HOTKEY_CODE,
  OUTPOST_RADIO_STORAGE_KEY,
  shouldIgnoreOutpostRadioHotkey,
} from './boot.ts';
import {
  buildOutpostStations,
  evaluateOutpostRadio,
  formatRangeDistance,
  formatStationBearing,
  RADIO_MAX_FREQ_MHZ,
  RADIO_MIN_FREQ_MHZ,
  RADIO_SPECTRUM_BINS,
  sanitizeRadioPos,
  stepScanFrequency,
  tuneFrequencyMhz,
} from './model.ts';
import { createOutpostRadioUi, OUTPOST_RADIO_CSS } from './ui.ts';

// Flush lazy flag import() calls before Vitest tears down this worker (#4662, #4723).
afterEach(async () => {
  await vi.dynamicImportSettled();
});

function makeFakeDom() {
  const docListeners = new Map<string, Set<(ev: Event) => void>>();
  const winListeners = new Map<string, Set<(ev: Event) => void>>();
  const headChildren: FakeNode[] = [];
  const bodyChildren: FakeNode[] = [];
  let activeEl: FakeNode | null = null;
  let hidden = false;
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
    readonly firstChild: FakeNode | null;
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
      get firstChild() {
        return node.children[0] ?? null;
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
    get hidden() {
      return hidden;
    },
    get visibilityState() {
      return visibilityState;
    },
    set visibilityState(next: DocumentVisibilityState) {
      visibilityState = next;
      hidden = next === 'hidden';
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
    makeNode,
    flushRaf() {
      const cbs = [...rafQueue.values()];
      rafQueue.clear();
      for (const cb of cbs) cb();
    },
  };
}

describe('outpost-radio VHF receiver, SVG spectrum meter, and #5106 lifecycle (#2330)', () => {
  it('deterministically builds 12 IP-clean stations across 118.0-136.0 MHz and sanitizes ts0=1e308, seam wrap, NaN, and -0', async () => {
    const { spec } = ringSpecFromName('amber-hollow', { ringClass: 'great' });
    const stationsA = buildOutpostStations(spec);
    const stationsB = buildOutpostStations(spec);
    expect(stationsA.length).toBe(12);
    expect(stationsA).toEqual(stationsB);

    const freqs = new Set(stationsA.map((s) => s.freqMhz));
    expect(freqs.size).toBe(12);
    for (const s of stationsA) {
      expect(s.freqMhz).toBeGreaterThanOrEqual(RADIO_MIN_FREQ_MHZ);
      expect(s.freqMhz).toBeLessThanOrEqual(RADIO_MAX_FREQ_MHZ);
      expect(s.callsign).toMatch(/^(RLY|BUOY|BCN|ARCH)-\d{2}$/);
    }

    // Seam-wrap & extreme ts0 = 1e308 safety: matching position yields tiny range across seam.
    const target = stationsA[0];
    expect(target).toBeDefined();
    if (!target) return;
    const hugePos: RingPos = {
      ts0: 1e308,
      s: -0,
      u: Number.NaN,
      h: Number.POSITIVE_INFINITY,
    };
    const cleaned = sanitizeRadioPos(hugePos, spec);
    expect(Number.isFinite(cleaned.ts0)).toBe(true);
    expect(Object.is(cleaned.s, -0)).toBe(false);
    expect(cleaned.u).toBe(0);
    expect(cleaned.h).toBe(0);

    const snap = evaluateOutpostRadio(spec, target.pos, target.freqMhz, 12);
    expect(snap.valid).toBe(true);
    expect(snap.locked?.station.id).toBe(target.id);
    expect(snap.locked?.distanceM).toBe(0);
    expect(snap.locked?.bearingLabel).toBe('Overhead');
    expect(snap.squelchOpen).toBe(true);
    expect(snap.spectrumBins.length).toBe(RADIO_SPECTRUM_BINS);

    // Invalid spec & non-finite frequency defense.
    expect(tuneFrequencyMhz(Number.NaN)).toBe(121.5);
    expect(tuneFrequencyMhz(-0)).toBe(RADIO_MIN_FREQ_MHZ);
    expect(tuneFrequencyMhz(999)).toBe(RADIO_MAX_FREQ_MHZ);
    const badSnap = evaluateOutpostRadio(
      { ...spec, circumferenceM: -100 },
      target.pos,
      target.freqMhz,
    );
    expect(badSnap.valid).toBe(false);
    expect(badSnap.stations).toEqual([]);

    // Scan stepping wraps cleanly forward and backward.
    const sortedFreqs = [...stationsA].map((s) => s.freqMhz).sort((a, b) => a - b);
    expect(stepScanFrequency(stationsA, 118.0, 1)).toBe(sortedFreqs[0]);
    expect(stepScanFrequency(stationsA, 136.0, 1)).toBe(sortedFreqs[0]);
    expect(stepScanFrequency(stationsA, 118.0, -1)).toBe(sortedFreqs[sortedFreqs.length - 1]);

    expect(formatRangeDistance(420)).toBe('420 m');
    expect(formatRangeDistance(12_400)).toBe('12.4 km');
    expect(formatStationBearing(-500, 1_200)).toContain('+Rim');

    // s = 0 seam wrap across huge circumference stays exact via deltaPosS.
    const seamPos = fromAbsS(spec.circumferenceM - 150, spec.circumferenceM, target.pos.u, 0);
    const farSnap = evaluateOutpostRadio(spec, seamPos, target.freqMhz, 12);
    expect(farSnap.locked?.distanceM).toBeLessThan(spec.circumferenceM * 0.5);

    // Performance budget: evaluating radio state stays well below 0.05 ms real budget (10x CI cap 0.5 ms).
    const batch = 200;
    const budget = await measureBudget(
      () => {
        for (let i = 0; i < batch; i++) {
          evaluateOutpostRadio(spec, target.pos, target.freqMhz, 42 + i);
        }
      },
      { warmups: 1, rounds: 5 },
    );
    expect(Number.isFinite(budget.ms)).toBe(true);
    expect(budget.normalisedMs / batch).toBeLessThan(0.5);
  });

  it('guards Alt+Shift+R strictly against bare KeyR, Shift+R, modifiers, IME 229, editables, modals, and Clean View (#5106)', () => {
    const env = makeFakeDom();
    const doc = env.doc as unknown as Document;

    const mkEv = (overrides: Partial<KeyboardEvent> & { composedPath?: () => EventTarget[] }) =>
      ({
        code: OUTPOST_RADIO_HOTKEY_CODE,
        key: 'r',
        altKey: true,
        shiftKey: true,
        ctrlKey: false,
        metaKey: false,
        repeat: false,
        isComposing: false,
        keyCode: 82,
        defaultPrevented: false,
        target: null,
        ...overrides,
      }) as unknown as KeyboardEvent;

    expect(shouldIgnoreOutpostRadioHotkey(mkEv({}), doc)).toBe(false);
    expect(shouldIgnoreOutpostRadioHotkey(mkEv({ altKey: false, shiftKey: false }), doc)).toBe(
      true,
    ); // bare KeyR
    expect(shouldIgnoreOutpostRadioHotkey(mkEv({ altKey: false, shiftKey: true }), doc)).toBe(true); // Shift+R
    expect(shouldIgnoreOutpostRadioHotkey(mkEv({ ctrlKey: true }), doc)).toBe(true);
    expect(shouldIgnoreOutpostRadioHotkey(mkEv({ repeat: true }), doc)).toBe(true);
    expect(shouldIgnoreOutpostRadioHotkey(mkEv({ isComposing: true }), doc)).toBe(true);
    expect(shouldIgnoreOutpostRadioHotkey(mkEv({ keyCode: 229 }), doc)).toBe(true);

    const textInput = env.makeNode('input');
    textInput.type = 'text';
    expect(
      shouldIgnoreOutpostRadioHotkey(
        mkEv({ composedPath: () => [textInput as unknown as EventTarget] }),
        doc,
      ),
    ).toBe(true);

    const dialogEl = env.makeNode('dialog');
    dialogEl.setAttribute('open', '');
    env.body.appendChild(dialogEl);
    expect(shouldIgnoreOutpostRadioHotkey(mkEv({}), doc)).toBe(true);
    dialogEl.remove();

    env.doc.documentElement.className = 'aw-clean';
    expect(shouldIgnoreOutpostRadioHotkey(mkEv({}), doc)).toBe(true);
  });

  it('renders pure createElementNS SVG spectrum meter, enforces mute-safe WebAudio, and cleans up DOM/styles/listeners on stop()', async () => {
    const env = makeFakeDom();
    const { spec } = ringSpecFromName('amber-hollow', { ringClass: 'great' });
    const stations = buildOutpostStations(spec);
    const targetStation = stations[0];
    expect(targetStation).toBeDefined();
    if (!targetStation) return;

    const ringListeners = new Set<(next: { spec: RingSpec }) => void>();
    const pos: RingPos = fromAbsS(
      targetStation.pos.ts0 * 64 + targetStation.pos.s,
      spec.circumferenceM,
      targetStation.pos.u,
      50,
    );

    const app = {
      spec,
      readCurrentView: () => ({ pos, timeS: 10 }),
      onRingChange(fn: (next: { spec: RingSpec }) => void) {
        ringListeners.add(fn);
        return () => ringListeners.delete(fn);
      },
    } as unknown as App;

    // Stub AudioContext on win to confirm Monitor audio respects mute and closes cleanly on stop().
    let ctxCreated = 0;
    let ctxClosed = 0;
    let lastGain = -1;
    class FakeAudioContext {
      currentTime = 1;
      destination = {};
      constructor() {
        ctxCreated += 1;
      }
      createOscillator() {
        return {
          type: 'sine',
          frequency: { value: 0, setValueAtTime() {} },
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
              lastGain = v;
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

    const ctrl = attachOutpostRadio(app, {
      doc: env.doc as unknown as Document,
      win: env.win as unknown as Window,
      storage: env.storage,
    });

    expect(env.headChildren.some((n) => n.id === 'aw-outpost-radio-style')).toBe(true);
    const root = env.bodyChildren[0];
    expect(root?.dataset.panel).toBe('outpost-radio');
    expect(ctxCreated).toBe(0); // AudioContext must NOT start until explicit Monitor toggle!

    // CSS & #5106 compliance assertions.
    expect(OUTPOST_RADIO_CSS).not.toContain('!important');
    expect(OUTPOST_RADIO_CSS).not.toContain('.aw-ui[hidden]');
    expect(OUTPOST_RADIO_CSS).toContain('body:has(.aw-ui.aw-clean)');
    expect(OUTPOST_RADIO_CSS).toContain('forced-colors: active');
    expect(OUTPOST_RADIO_CSS).toContain('prefers-reduced-motion: reduce');

    // Verify 36 SVG spectrum bars were built via createElementNS without innerHTML.
    const svgEl = root?.children[1]?.children[2];
    expect(svgEl?.children.filter((c) => c.tagName === 'RECT').length).toBe(RADIO_SPECTRUM_BINS);

    // Scan + tunes to a station and persists cleanly to storage.
    ctrl.scan(1);
    expect(env.storageMap.get(OUTPOST_RADIO_STORAGE_KEY)).toBe(ctrl.tunedMhz.toFixed(1));

    // Clicking Monitor creates AudioContext; mute event drives gain to 0 cleanly.
    const controlsRow = root?.children[1]?.children[1];
    const monitorBtn = controlsRow?.children[2];
    monitorBtn?.click();
    expect(ctxCreated).toBe(1);

    ctrl.tune(targetStation.freqMhz);
    expect(lastGain).toBeGreaterThan(0);

    env.doc.dispatchEvent({
      type: AUDIO_MUTE_CHANGE_EVENT,
      detail: { muted: true },
    } as unknown as Event);
    expect(lastGain).toBe(0);

    // Alt+Shift+R toggles open state cleanly.
    env.win.dispatchEvent({
      type: 'keydown',
      code: 'KeyR',
      altKey: true,
      shiftKey: true,
      ctrlKey: false,
      metaKey: false,
      repeat: false,
      isComposing: false,
      keyCode: 82,
      defaultPrevented: false,
      preventDefault() {},
    } as unknown as Event);
    expect(ctrl.open).toBe(false);

    // Escape when open and focus is inside panel collapses cleanly.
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

    // Visibility hidden pauses rAF; visible resumes cleanly.
    expect(env.rafQueue.size).toBe(1);
    env.doc.visibilityState = 'hidden';
    env.doc.dispatchEvent({ type: 'visibilitychange' } as unknown as Event);
    expect(env.rafQueue.size).toBe(0);
    env.doc.visibilityState = 'visible';
    env.doc.dispatchEvent({ type: 'visibilitychange' } as unknown as Event);
    expect(env.rafQueue.size).toBe(1);

    // Full stop() tears down DOM, style tag, AudioContext, and listeners.
    ctrl.stop();
    expect(ctxClosed).toBe(1);
    expect(env.bodyChildren.length).toBe(0);
    expect(env.headChildren.length).toBe(0);
    expect(env.winListeners.get('keydown')?.size ?? 0).toBe(0);
    expect(env.docListeners.get('visibilitychange')?.size ?? 0).toBe(0);
    expect(ringListeners.size).toBe(0);
    expect(env.rafQueue.size).toBe(0);

    // Multi-instance style refcount keeps <style> until last instance destroys.
    const ui1 = createOutpostRadioUi({ doc: env.doc as unknown as Document });
    const ui2 = createOutpostRadioUi({ doc: env.doc as unknown as Document });
    expect(env.headChildren.length).toBe(1);
    ui1.destroy();
    expect(env.headChildren.length).toBe(1);
    ui2.destroy();
    expect(env.headChildren.length).toBe(0);

    // Partial WebAudio init failure closes AudioContext cleanly without leaking resources.
    let partialClosed = 0;
    const partialEnv = makeFakeDom();
    (partialEnv.win as unknown as { AudioContext: unknown }).AudioContext = class {
      createOscillator() {
        throw new Error('oscillator blocked');
      }
      close() {
        partialClosed += 1;
        return Promise.resolve();
      }
    };
    const partialCtrl = attachOutpostRadio(app, {
      doc: partialEnv.doc as unknown as Document,
      win: partialEnv.win as unknown as Window,
      storage: partialEnv.storage,
    });
    const partialMonitorBtn = partialEnv.bodyChildren[0]?.children[1]?.children[1]?.children[2];
    partialMonitorBtn?.click();
    expect(partialClosed).toBe(1);
    partialCtrl.stop();
  });

  it('registers lazy opt-in FeatureFlag without touching bare / defaults and aborts cleanly on immediate stop()', async () => {
    expect(outpostRadioFlag.name).toBe(OUTPOST_RADIO_FLAG);
    expect(outpostRadioFlag.defaultEnabled).toBeUndefined();
    expect(SKELETON_DEFAULT_FLAGS).not.toContain(OUTPOST_RADIO_FLAG);

    const stopFn = outpostRadioFlag.apply?.({
      spec: ringSpecFromName('amber-hollow', { ringClass: 'great' }).spec,
      readCurrentView: () => null,
      onRingChange: () => () => {},
    } as unknown as App);
    expect(typeof stopFn).toBe('function');
    if (typeof stopFn === 'function') stopFn();
    await vi.waitFor(() => Promise.resolve());
  });
});
