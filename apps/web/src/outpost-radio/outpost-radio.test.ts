import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import outpostRadioFlag, { OUTPOST_RADIO_FLAG } from '../flags/outpost-radio.ts';
import { allFlags } from '../skeleton/flags.ts';
import { SKELETON_DEFAULT_FLAGS } from '../skeleton/wire.ts';
import { attachOutpostRadio, OUTPOST_RADIO_EVENT, shouldIgnoreOutpostRadioHotkey } from './boot.ts';
import {
  loadLoggedSignals,
  MAX_RADIO_FREQ_MHZ,
  MIN_RADIO_FREQ_MHZ,
  normalizeRadioFreqMhz,
  safeNormaliseRadioPos,
  saveLoggedSignal,
  scanOutpostRadio,
} from './scanner.ts';
import { createOutpostRadioUi } from './ui.ts';

interface FakeNode {
  tagName: string;
  namespaceURI: string | null;
  id: string;
  className: string;
  hidden: boolean;
  type?: string;
  textContent: string;
  attrs: Record<string, string>;
  children: FakeNode[];
  listeners: Map<string, Set<(ev: unknown) => void>>;
  parent: FakeNode | null;
  classList: {
    add: (...c: string[]) => void;
    contains: (c: string) => boolean;
  };
  setAttribute: (k: string, v: string) => void;
  getAttribute: (k: string) => string | null;
  append: (...items: FakeNode[]) => void;
  insertBefore: (item: FakeNode, ref: FakeNode | null) => void;
  removeChild: (item: FakeNode) => void;
  remove: () => void;
  addEventListener: (type: string, fn: (ev: unknown) => void) => void;
  removeEventListener: (type: string, fn: (ev: unknown) => void) => void;
  click: () => void;
  querySelector: (sel: string) => FakeNode | null;
}

function createFakeDom(opts: { clean?: boolean; withBottomRight?: boolean } = {}) {
  const byId = new Map<string, FakeNode>();
  let innerHtmlSets = 0;

  const makeNode = (tagName: string, namespaceURI: string | null): FakeNode => {
    const classes = new Set<string>();
    const node: FakeNode = {
      tagName: tagName.toLowerCase(),
      namespaceURI,
      id: '',
      get className() {
        return [...classes].join(' ');
      },
      set className(v: string) {
        classes.clear();
        for (const t of v.split(/\s+/)) if (t) classes.add(t);
      },
      hidden: false,
      textContent: '',
      attrs: {},
      children: [],
      listeners: new Map(),
      parent: null,
      classList: {
        add: (...c: string[]) => {
          for (const cls of c) classes.add(cls);
        },
        contains: (c: string) => classes.has(c),
      },
      setAttribute(k: string, v: string) {
        node.attrs[k] = String(v);
        if (k === 'id') {
          node.id = String(v);
          byId.set(node.id, node);
        }
      },
      getAttribute(k: string) {
        return Object.hasOwn(node.attrs, k) ? (node.attrs[k] ?? null) : null;
      },
      append(...items: FakeNode[]) {
        for (const item of items) {
          item.remove();
          item.parent = node;
          node.children.push(item);
          if (item.id) byId.set(item.id, item);
        }
      },
      insertBefore(item: FakeNode, ref: FakeNode | null) {
        item.remove();
        item.parent = node;
        if (!ref) {
          node.children.push(item);
          return;
        }
        const i = node.children.indexOf(ref);
        if (i === -1) node.children.push(item);
        else node.children.splice(i, 0, item);
      },
      removeChild(item: FakeNode) {
        const i = node.children.indexOf(item);
        if (i >= 0) {
          node.children.splice(i, 1);
          item.parent = null;
        }
      },
      remove() {
        node.parent?.removeChild(node);
      },
      addEventListener(type: string, fn: (ev: unknown) => void) {
        let s = node.listeners.get(type);
        if (!s) {
          s = new Set();
          node.listeners.set(type, s);
        }
        s.add(fn);
      },
      removeEventListener(type: string, fn: (ev: unknown) => void) {
        node.listeners.get(type)?.delete(fn);
      },
      click() {
        for (const fn of [...(node.listeners.get('click') ?? [])]) {
          fn({ type: 'click', target: node });
        }
      },
      querySelector(sel: string) {
        return find(node, sel);
      },
    };
    Object.defineProperty(node, 'id', {
      get: () => node.attrs.id ?? '',
      set: (v: string) => {
        node.attrs.id = String(v);
        byId.set(node.attrs.id, node);
      },
    });
    Object.defineProperty(node, 'innerHTML', {
      get: () => '',
      set: () => {
        innerHtmlSets++;
      },
    });
    return node;
  };

  const matches = (node: FakeNode, sel: string): boolean => {
    if (sel === '.aw-area.aw-bottom-right') {
      return node.classList.contains('aw-area') && node.classList.contains('aw-bottom-right');
    }
    if (sel === '[data-panel="telemetry-notice"]') {
      return node.attrs['data-panel'] === 'telemetry-notice';
    }
    if (sel === '.aw-ui.aw-clean') {
      return node.classList.contains('aw-ui') && node.classList.contains('aw-clean');
    }
    return false;
  };

  const find = (root: FakeNode, sel: string): FakeNode | null => {
    for (const c of root.children) {
      if (matches(c, sel)) return c;
      const nested = find(c, sel);
      if (nested) return nested;
    }
    return null;
  };

  const documentElement = makeNode('html', null);
  if (opts.clean) documentElement.classList.add('aw-clean');
  const head = makeNode('head', null);
  const body = makeNode('body', null);
  documentElement.append(head, body);

  if (opts.withBottomRight) {
    const uiRoot = makeNode('div', null);
    uiRoot.className = opts.clean ? 'aw-ui aw-clean' : 'aw-ui';
    const area = makeNode('div', null);
    area.className = 'aw-area aw-bottom-right';
    const notice = makeNode('div', null);
    notice.setAttribute('data-panel', 'telemetry-notice');
    area.append(notice);
    uiRoot.append(area);
    body.append(uiRoot);
  }

  const doc = {
    documentElement,
    head,
    body,
    activeElement: null as FakeNode | null,
    createElement: (tag: string) => makeNode(tag, null),
    createElementNS: (ns: string, tag: string) => makeNode(tag, ns),
    getElementById: (id: string) => byId.get(id) ?? null,
    querySelector: (sel: string) => find(documentElement, sel),
  } as unknown as Document;

  return {
    doc,
    head,
    body,
    get innerHtmlSets() {
      return innerHtmlSets;
    },
  };
}

describe('outpost-radio scanner & persistence (#736)', () => {
  it('tunes channels, computes inverse-square dB & seam-wrapped bearings, and handles ts0/NaN guards', () => {
    expect(normalizeRadioFreqMhz(100)).toBe(MIN_RADIO_FREQ_MHZ);
    expect(normalizeRadioFreqMhz(200)).toBe(MAX_RADIO_FREQ_MHZ);
    expect(normalizeRadioFreqMhz(Number.NaN)).toBe(121.5);
    expect(Object.is(safeNormaliseRadioPos({ ts0: -0, s: -0, u: -0, h: -0 }, 1e6).s, 0)).toBe(true);

    const small = ringSpecFromName('amber-hollow', presets.small).spec;
    const c = small.circumferenceM;

    const a = scanOutpostRadio(small, 'ring-a', { ts0: -1, s: -10, u: 0, h: 10 }, 121.5, 100);
    const b = scanOutpostRadio(small, 'ring-a', { ts0: 0, s: c - 74, u: 0, h: 10 }, 121.5, 100);
    expect(a.stations.length).toBeGreaterThanOrEqual(4);
    expect(a.stations[0]?.id).toBe(b.stations[0]?.id);
    expect(a.stations[0]?.bearingDeg).toBeCloseTo(b.stations[0]?.bearingDeg ?? 0, 6);
    expect(a.spectrumBins.length).toBe(8);

    // Tuning onto a station's exact channel boosts its signal above detuned scan.
    const target = a.stations[a.stations.length - 1];
    expect(target).toBeTruthy();
    if (target) {
      const tuned = scanOutpostRadio(
        small,
        'ring-a',
        { ts0: 0, s: c - 74, u: 0, h: 10 },
        target.freqMhz,
        100,
      );
      const matched = tuned.stations.find((s) => s.id === target.id);
      expect(matched?.signalDbm ?? -999).toBeGreaterThanOrEqual(target.signalDbm);
    }

    // Extreme ts0 = 1e307 & NaN coords produce valid finite scans.
    const extreme = scanOutpostRadio(
      small,
      'ring-a',
      { ts0: 1e307, s: Number.NaN, u: Number.POSITIVE_INFINITY, h: Number.NEGATIVE_INFINITY },
      Number.NaN,
      Number.NaN,
    );
    expect(extreme.stations.length).toBeGreaterThan(0);
    for (const st of extreme.stations) {
      expect(Number.isFinite(st.distanceM)).toBe(true);
      expect(Number.isFinite(st.bearingDeg)).toBe(true);
      expect(Number.isFinite(st.signalDbm)).toBe(true);
    }
  });

  it('guards localStorage SecurityError (including throwing globalThis getter) and meets CPU budget', async () => {
    const prevDesc = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get() {
        throw new Error('SecurityError');
      },
    });
    try {
      expect(loadLoggedSignals('amber')).toEqual([]);
      expect(saveLoggedSignal('amber', 'xpdr-1')).toEqual(['xpdr-1']);
    } finally {
      if (prevDesc) {
        Object.defineProperty(globalThis, 'localStorage', prevDesc);
      } else {
        delete (globalThis as { localStorage?: unknown }).localStorage;
      }
    }

    const mem = new Map<string, string>();
    const okStore = {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => {
        mem.set(k, v);
      },
    };
    expect(saveLoggedSignal('amber', 'xpdr-9', okStore)).toEqual(['xpdr-9']);
    expect(loadLoggedSignals('amber', okStore)).toEqual(['xpdr-9']);

    const small = ringSpecFromName('amber-hollow', presets.small).spec;
    const calls = 250;
    const m = await measureBudget(
      () => {
        for (let i = 0; i < calls; i++) {
          scanOutpostRadio(small, 'amber', { ts0: i, s: 12, u: 0, h: 20 }, 124.5, i * 2);
        }
      },
      { rounds: 3, warmups: 1 },
    );
    const perCallMs = m.normalisedMs / calls;
    console.log(
      `outpost-radio scanOutpostRadio: ${(perCallMs * 1000).toFixed(2)} us/call (runner factor ${m.runnerFactor.toFixed(2)})`,
    );
    // Real budget 0.2 ms/scan; fails at 10x (2.0 ms) per AGENTS.md rule 9.
    expect(perCallMs).toBeLessThan(2.0);
  });
});

describe('outpost-radio #5106 UI, Alt+Shift+O guards & lazy flag', () => {
  it('builds SVG spectrum meter, discrete role="status", Space stopPropagation(), Clean View & <style> cleanup', () => {
    const fake = createFakeDom({ withBottomRight: true });
    let steps = 0;
    let scans = 0;
    let logs = 0;
    let toggles = 0;
    const ui = createOutpostRadioUi({
      doc: fake.doc,
      initialVisible: true,
      onStepFreq: () => {
        steps++;
      },
      onScanNext: () => {
        scans++;
      },
      onLogSignal: () => {
        logs++;
      },
      onToggleVisible: () => {
        toggles++;
      },
    });

    expect(fake.innerHtmlSets).toBe(0);
    const styleEl = fake.head.children.find((c) => c.id === 'aw-outpost-radio-style');
    const css = styleEl?.textContent ?? '';
    expect(css).toContain('body:has(.aw-ui.aw-clean) .aw-outpost-radio');
    expect(css).toContain(':focus-visible');
    expect(css).toContain('prefers-reduced-motion');
    expect(css).toContain('forced-colors');
    expect(css).toContain('outline: 2px solid Highlight');
    expect(css).not.toContain('!important');
    expect(css).not.toContain('.aw-ui[hidden]');

    const rootNode = ui.root as unknown as FakeNode;
    const statusNode = rootNode.children[3];
    expect(statusNode?.attrs.role).toBe('status');
    expect(statusNode?.attrs['aria-live']).toBe('polite');
    expect(rootNode.attrs['aria-live']).toBeUndefined();

    const bodyNode = rootNode.children[1];
    expect(bodyNode?.children[0]?.tagName).toBe('svg');
    expect(bodyNode?.children[0]?.namespaceURI).toBe('http://www.w3.org/2000/svg');

    // Space stops propagation while Escape & Alt+Shift+O bubble.
    let stopped = 0;
    for (const fn of rootNode.listeners.get('keydown') ?? []) {
      fn({
        code: 'Space',
        shiftKey: false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        stopPropagation: () => {
          stopped++;
        },
      });
      fn({
        code: 'Escape',
        shiftKey: false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        stopPropagation: () => {
          stopped++;
        },
      });
      fn({
        code: 'KeyO',
        shiftKey: true,
        altKey: true,
        ctrlKey: false,
        metaKey: false,
        stopPropagation: () => {
          stopped++;
        },
      });
    }
    expect(stopped).toBe(1);

    // Interactive buttons fire expected callbacks.
    rootNode.children[0]?.children[2]?.click();
    const controls = rootNode.children[2];
    controls?.children[0]?.click();
    controls?.children[2]?.click();
    controls?.children[3]?.click();
    expect(toggles).toBe(1);
    expect(steps).toBe(1);
    expect(scans).toBe(1);
    expect(logs).toBe(1);

    ui.destroy();
    expect(rootNode.listeners.get('keydown')?.size ?? 0).toBe(0);
    expect(fake.head.children.includes(styleEl as FakeNode)).toBe(false);
  });

  it('guards Alt+Shift+O (#5106 + throwing querySelector fallthrough), enforces post-stop safety & registers flag', async () => {
    const mkDoc = (
      opts: { clean?: boolean; ariaModal?: boolean; dialog?: boolean; throws?: boolean } = {},
    ) =>
      ({
        activeElement: null,
        documentElement: {
          classList: { contains: (c: string) => Boolean(opts.clean) && c === 'aw-clean' },
        },
        querySelector: (sel: string) => {
          if (opts.throws) throw new Error('selector failed');
          if (opts.dialog && sel.includes('dialog')) return {};
          if (opts.ariaModal && sel.includes('aria-modal')) return {};
          if (opts.clean && sel.includes('aw-clean')) return {};
          return null;
        },
      }) as unknown as Document;

    const mkEv = (overrides: Record<string, unknown> = {}) =>
      ({
        code: 'KeyO',
        shiftKey: true,
        altKey: true,
        ctrlKey: false,
        metaKey: false,
        repeat: false,
        defaultPrevented: false,
        isComposing: false,
        keyCode: 79,
        target: {},
        composedPath: () => [],
        ...overrides,
      }) as unknown as KeyboardEvent;

    expect(shouldIgnoreOutpostRadioHotkey(mkEv(), mkDoc())).toBe(false);
    expect(shouldIgnoreOutpostRadioHotkey(mkEv({ altKey: false }), mkDoc())).toBe(true); // Shift+O belongs to arch-sightlines
    expect(shouldIgnoreOutpostRadioHotkey(mkEv({ shiftKey: false }), mkDoc())).toBe(true);
    expect(shouldIgnoreOutpostRadioHotkey(mkEv({ isComposing: true }), mkDoc())).toBe(true);
    expect(shouldIgnoreOutpostRadioHotkey(mkEv({ keyCode: 229 }), mkDoc())).toBe(true);
    expect(shouldIgnoreOutpostRadioHotkey(mkEv({ code: 'KeyC' }), mkDoc())).toBe(true);
    expect(shouldIgnoreOutpostRadioHotkey(mkEv(), mkDoc({ clean: true }))).toBe(true);
    expect(shouldIgnoreOutpostRadioHotkey(mkEv(), mkDoc({ dialog: true }))).toBe(true);
    expect(shouldIgnoreOutpostRadioHotkey(mkEv(), mkDoc({ ariaModal: true }))).toBe(true);

    const shadowInput = { tagName: 'INPUT', isContentEditable: false } as unknown as EventTarget;
    expect(
      shouldIgnoreOutpostRadioHotkey(mkEv({ composedPath: () => [shadowInput] }), mkDoc()),
    ).toBe(true);
    // Throwing querySelector still enforces editable composedPath()[0] guard.
    expect(
      shouldIgnoreOutpostRadioHotkey(
        mkEv({ composedPath: () => [shadowInput] }),
        mkDoc({ throws: true }),
      ),
    ).toBe(true);

    const fakeDom = createFakeDom({ withBottomRight: true });
    const winListeners = new Map<string, Set<(ev: unknown) => void>>();
    const events: CustomEvent[] = [];
    const fakeWin = {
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
      dispatchEvent(ev: CustomEvent) {
        events.push(ev);
        return true;
      },
    } as unknown as Window;

    let spec = ringSpecFromName('amber-hollow', presets.small).spec;
    const ringListeners = new Set<(next: AppRingUpdate) => void>();
    const app = {
      get spec() {
        return spec;
      },
      address: { ring: 'amber-hollow', overrides: {}, flags: [OUTPOST_RADIO_FLAG] },
      flags: [OUTPOST_RADIO_FLAG],
      readLiveView: () => ({ tick: 1, pos: { ts0: 0, s: 10, u: 0, h: 0 }, look: [0, 0] as const }),
      readCurrentView: () => ({
        pos: { ts0: 0, s: 10, u: 0, h: 0 },
        look: [0, 0] as const,
        timeS: 50,
        mode: 'fly' as const,
      }),
      onRingChange(cb: (next: AppRingUpdate) => void) {
        ringListeners.add(cb);
        return () => {
          ringListeners.delete(cb);
        };
      },
    } as unknown as App;

    const ctrl = attachOutpostRadio(app, { doc: fakeDom.doc, win: fakeWin, intervalMs: 0 });
    expect(ctrl.visible).toBe(true);
    expect(events[0]?.type).toBe(OUTPOST_RADIO_EVENT);

    ctrl.stepFreq(1.0);
    expect(ctrl.tunedFreqMhz).toBe(122.5);
    ctrl.scanNext();

    for (const fn of [...(winListeners.get('keydown') ?? [])]) {
      fn({
        code: 'KeyO',
        shiftKey: true,
        altKey: true,
        ctrlKey: false,
        metaKey: false,
        repeat: false,
        defaultPrevented: false,
        isComposing: false,
        keyCode: 79,
        target: null,
        preventDefault() {},
      });
    }
    expect(ctrl.visible).toBe(false);

    spec = ringSpecFromName('amber-hollow', presets.orbital).spec;
    for (const cb of ringListeners) {
      cb({
        spec,
        address: {
          ring: 'orbital-test',
          overrides: {},
          flags: [OUTPOST_RADIO_FLAG],
        } as AppRingUpdate['address'],
        spawn: { ts0: 0, s: 0, u: 0, h: 0 },
        look: [0, 0],
        timeS: 50,
        mode: 'fly',
        fromClass: 'small',
        toClass: 'orbital',
        keepView: false,
      });
    }
    expect(ctrl.sampleNow()?.stations.length).toBeGreaterThan(0);

    ctrl.stop();
    ctrl.stop();
    ctrl.setVisible(true);
    ctrl.tuneFreq(130.0);
    expect(ctrl.visible).toBe(false);
    expect(ctrl.tunedFreqMhz).not.toBe(130.0);
    expect(ctrl.logActiveSignal()).toBe(false);
    expect(ctrl.sampleNow()).toBeNull();

    // Flag auto-discovered & strictly OFF on bare `/`.
    expect(OUTPOST_RADIO_FLAG).toBe('outpost-radio');
    expect(SKELETON_DEFAULT_FLAGS).not.toContain(OUTPOST_RADIO_FLAG);
    expect(allFlags().some((f) => f.name === OUTPOST_RADIO_FLAG)).toBe(true);
    expect(outpostRadioFlag.configure).toBeUndefined();
    const stopFlag = outpostRadioFlag.apply?.(app);
    stopFlag?.();
    await new Promise((r) => setTimeout(r, 25));
  });
});
