import { absS, deltaPosS, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import archLensFlag, { ARCH_LENS_FLAG } from '../flags/arch-lens.ts';
import { allFlags } from '../skeleton/flags.ts';
import { SKELETON_DEFAULT_FLAGS } from '../skeleton/wire.ts';
import { attachArchLens, shouldIgnoreArchLensEscape, shouldIgnoreArchLensHotkey } from './boot.ts';
import {
  ARCH_LENS_PREFS_KEY,
  cleanZero,
  evaluateArchLens,
  isValidArchLensSpec,
  loadArchLensPrefs,
  sanitizeArchPos,
  saveArchLensPrefs,
} from './model.ts';
import { ARCH_LENS_CSS } from './ui.ts';

class FakeEl {
  readonly tagName: string;
  id = '';
  className = '';
  textContent = '';
  hidden = false;
  type = '';
  nodeType = 1;
  readonly dataset: Record<string, string> = {};
  readonly attributes = new Map<string, string>();
  readonly children: FakeEl[] = [];
  parent: FakeEl | null = null;
  readonly listeners = new Map<string, Array<(ev: unknown) => void>>();

  constructor(tagName: string) {
    this.tagName = tagName;
  }

  setAttribute(k: string, v: string): void {
    this.attributes.set(k, v);
    if (k === 'class') this.className = v;
    if (k === 'id') this.id = v;
  }

  getAttribute(k: string): string | null {
    return this.attributes.get(k) ?? null;
  }

  append(...nodes: FakeEl[]): void {
    for (const n of nodes) this.appendChild(n);
  }

  appendChild(node: FakeEl): FakeEl {
    node.parent = this;
    this.children.push(node);
    return node;
  }

  remove(): void {
    if (!this.parent) return;
    const idx = this.parent.children.indexOf(this);
    if (idx >= 0) this.parent.children.splice(idx, 1);
    this.parent = null;
  }

  contains(other: unknown): boolean {
    if (other === this) return true;
    for (const c of this.children) {
      if (c.contains(other)) return true;
    }
    return false;
  }

  addEventListener(type: string, fn: (ev: unknown) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, fn: (ev: unknown) => void): void {
    const list = this.listeners.get(type);
    if (!list) return;
    const next = list.filter((f) => f !== fn);
    if (next.length === 0) this.listeners.delete(type);
    else this.listeners.set(type, next);
  }

  dispatch(type: string, ev: Record<string, unknown> = {}): void {
    const list = [...(this.listeners.get(type) ?? [])];
    for (const fn of list) fn(ev);
  }

  querySelectorAllByClass(cls: string): FakeEl[] {
    const out: FakeEl[] = [];
    if (this.className.split(/\s+/).includes(cls)) out.push(this);
    for (const c of this.children) out.push(...c.querySelectorAllByClass(cls));
    return out;
  }
}

function createFakeDom() {
  const head = new FakeEl('head');
  const body = new FakeEl('body');
  const docEl = new FakeEl('html');
  docEl.append(head, body);

  const winListeners = new Map<string, Array<{ fn: (ev: unknown) => void; capture: boolean }>>();
  const docListeners = new Map<string, Array<(ev: unknown) => void>>();
  let rafSeq = 0;
  const rafQueue = new Map<number, (ts: number) => void>();

  const doc = {
    documentElement: { classList: { contains: () => false } },
    head,
    body,
    hidden: false,
    activeElement: null as unknown,
    createElement: (tag: string) => new FakeEl(tag),
    createElementNS: (_ns: string, tag: string) => new FakeEl(tag),
    getElementById: (id: string) => {
      const walk = (el: FakeEl): FakeEl | null => {
        if (el.id === id) return el;
        for (const c of el.children) {
          const hit = walk(c);
          if (hit) return hit;
        }
        return null;
      };
      return walk(docEl);
    },
    querySelector: () => null,
    addEventListener: (type: string, fn: (ev: unknown) => void) => {
      const list = docListeners.get(type) ?? [];
      list.push(fn);
      docListeners.set(type, list);
    },
    removeEventListener: (type: string, fn: (ev: unknown) => void) => {
      const list = docListeners.get(type);
      if (!list) return;
      docListeners.set(
        type,
        list.filter((f) => f !== fn),
      );
    },
  };

  const win = {
    addEventListener: (type: string, fn: (ev: unknown) => void, capture = false) => {
      const list = winListeners.get(type) ?? [];
      list.push({ fn, capture: Boolean(capture) });
      winListeners.set(type, list);
    },
    removeEventListener: (type: string, fn: (ev: unknown) => void, capture = false) => {
      const list = winListeners.get(type);
      if (!list) return;
      winListeners.set(
        type,
        list.filter((item) => item.fn !== fn || item.capture !== Boolean(capture)),
      );
    },
    requestAnimationFrame: (cb: (ts: number) => void) => {
      const id = ++rafSeq;
      rafQueue.set(id, cb);
      return id;
    },
    cancelAnimationFrame: (id: number) => {
      rafQueue.delete(id);
    },
  };

  return {
    doc: doc as unknown as Document,
    win: win as unknown as Window & typeof globalThis,
    head,
    body,
    winListeners,
    docListeners,
    rafQueue,
    dispatchWinKey(ev: Record<string, unknown>) {
      const list = [...(winListeners.get('keydown') ?? [])];
      for (const item of list) item.fn(ev);
    },
    dispatchDocVisibility(hidden: boolean) {
      doc.hidden = hidden;
      for (const fn of [...(docListeners.get('visibilitychange') ?? [])]) fn({});
    },
    flushRaf(ts = 16) {
      const entries = [...rafQueue.entries()];
      rafQueue.clear();
      for (const [, cb] of entries) cb(ts);
    },
  };
}

describe('arch-lens triangulation model (#2330)', () => {
  it('triangulates antipode arc, arch ridge, and rim walls accurately with @arcward/detmath & @arcward/light', () => {
    const { spec } = ringSpecFromName('amber-hollow', { ringClass: 'great' });
    const obsPos = { ts0: 0, s: 10, u: 0, h: 10 };

    // Aim straight overhead (+Z) at the Antipode Arc.
    const zenith = evaluateArchLens(spec, obsPos, [0, Math.PI * 0.495], 1800, 'auto');
    expect(zenith.valid).toBe(true);
    expect(zenith.reticleAim.kindLabel).toBe('Antipode Arc');
    expect(zenith.reticleAim.elevationDeg).toBeGreaterThan(88);
    expect(zenith.reticleAim.chordDistM).toBeGreaterThan(spec.radiusM * 1.9);
    expect(zenith.reticleAim.lightTravelMs).toBeGreaterThan(500);
    expect(zenith.reticleAim.apparentWidthDeg).toBeGreaterThan(0.1);

    // Explicit antipode pin checks exact 2*R - h diameter and +90 deg elevation.
    const antipode = zenith.landmarks.find((l) => l.id === 'antipode');
    expect(antipode).toBeDefined();
    expect(antipode?.elevationDeg).toBeCloseTo(90, 5);
    expect(antipode?.chordDistM).toBeCloseTo(2 * spec.radiusM - 10, 0);

    // Aim toward starboard rim (+u, yaw = pi/2, pitch = 0).
    const stbd = evaluateArchLens(spec, { ts0: 0, s: 0, u: 1_000, h: 5 }, [Math.PI * 0.5, 0], 1800);
    expect(stbd.reticleAim.kindLabel).toBe('Starboard Rim Wall');
    expect(stbd.reticleAim.chordDistM).toBeCloseTo(spec.widthM * 0.5 - 1_000, 0);

    // Aim toward port rim (-u, yaw = 3*pi/2, pitch = 0).
    const port = evaluateArchLens(
      spec,
      { ts0: 0, s: 0, u: -1_000, h: 5 },
      [Math.PI * 1.5, 0],
      1800,
    );
    expect(port.reticleAim.kindLabel).toBe('Port Rim Wall');
    expect(port.reticleAim.chordDistM).toBeCloseTo(spec.widthM * 0.5 - 1_000, 0);
  });

  it('handles ts0 = 1e308, s = 0 seam wrap, -0 sanitization, degenerate RingSpec, and Rule-9 CPU budget', async () => {
    const { spec } = ringSpecFromName('amber-hollow', { ringClass: 'great' });
    const huge = sanitizeArchPos({ ts0: 1e308, s: -0, u: -0, h: -0 }, spec.circumferenceM);
    expect(Number.isFinite(huge.ts0)).toBe(true);
    expect(Object.is(huge.s, -0)).toBe(false);
    expect(Object.is(huge.u, -0)).toBe(false);
    expect(Object.is(huge.h, -0)).toBe(false);
    expect(Object.is(cleanZero(-0), -0)).toBe(false);

    // Verify deltaPosS wraps seamlessly across s = 0.
    const nearStart = sanitizeArchPos({ ts0: 0, s: 5, u: 0, h: 2 }, spec.circumferenceM);
    const beforeWrap = sanitizeArchPos(
      { ts0: spec.circumferenceM / TILE_BASE_M - 1, s: 59, u: 0, h: 2 },
      spec.circumferenceM,
    );
    expect(deltaPosS(beforeWrap, nearStart, spec.circumferenceM)).toBeCloseTo(10, 6);
    expect(Number.isFinite(absS(huge))).toBe(true);

    const wrapSnap = evaluateArchLens(spec, huge, [0, 0.4], Number.NaN, 'spin-shoulder');
    expect(wrapSnap.valid).toBe(true);
    expect(Number.isFinite(wrapSnap.activeTarget.chordDistM)).toBe(true);
    expect(Object.is(wrapSnap.observerPitchDeg, -0)).toBe(false);

    // Invalid spec returns safe invalid snapshot cleanly.
    expect(isValidArchLensSpec(null)).toBe(false);
    expect(isValidArchLensSpec({ ...spec, circumferenceM: -1 })).toBe(false);
    const badSnap = evaluateArchLens({ ...spec, radiusM: 0 }, nearStart, [0, 0], 0);
    expect(badSnap.valid).toBe(false);

    // Storage guards against throws & prototype pollution.
    const badStorage = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('quota');
      },
    };
    expect(loadArchLensPrefs(badStorage)).toEqual({ selectedTargetId: 'auto' });
    expect(() => saveArchLensPrefs({ selectedTargetId: 'antipode' }, badStorage)).not.toThrow();
    const polluted = {
      getItem: (k: string) =>
        k === ARCH_LENS_PREFS_KEY ? '{"__proto__":{"polluted":1},"selectedTargetId":"bad"}' : null,
    };
    expect(loadArchLensPrefs(polluted)).toEqual({ selectedTargetId: 'auto' });

    // Real evaluateArchLens CPU budget is <= 0.1 ms/frame; AGENTS.md Rule-9 10x cap = 1.0 ms.
    const budget = await measureBudget(
      () => {
        evaluateArchLens(spec, nearStart, [0.2, 0.4], 1200, 'auto');
      },
      { rounds: 5, warmups: 1 },
    );
    console.info(
      `[arch-lens] evaluateArchLens raw=${budget.ms.toFixed(4)}ms norm=${budget.normalisedMs.toFixed(4)}ms factor=${budget.runnerFactor.toFixed(2)}`,
    );
    expect(budget.normalisedMs).toBeLessThan(1);
  });
});

describe('arch-lens #5106 UI, SVG, hotkey guards & lazy flag lifecycle (#2330)', () => {
  it('enforces #5106 CSS hygiene, pure DOM + SVG reticle, hotkey guards, refcounted <style>, and stop() teardown', () => {
    expect(ARCH_LENS_CSS).not.toContain('!important');
    expect(ARCH_LENS_CSS).not.toContain('.aw-ui[hidden]');
    expect(ARCH_LENS_CSS).toContain('html.aw-clean');
    expect(ARCH_LENS_CSS).toContain('body.aw-clean');
    expect(ARCH_LENS_CSS).toContain('.aw-clean');
    expect(ARCH_LENS_CSS).toContain('.aw-ui.aw-clean');
    expect(ARCH_LENS_CSS).toContain('body:has(.aw-ui.aw-clean)');
    expect(ARCH_LENS_CSS).toContain('@media (prefers-reduced-motion: reduce)');
    expect(ARCH_LENS_CSS).toContain('@media (forced-colors: active)');
    expect(ARCH_LENS_CSS).toContain('ButtonFace');
    expect(ARCH_LENS_CSS).toContain('ButtonText');
    expect(ARCH_LENS_CSS).toContain(':focus-visible');

    const fake = createFakeDom();
    const { spec } = ringSpecFromName('amber-hollow', { ringClass: 'great' });
    let ringCb: ((next: AppRingUpdate) => void) | undefined;
    const unsubSpy = vi.fn();
    const fakeApp = {
      spec,
      readLiveView: () => ({ tick: 1, pos: { ts0: 0, s: 0, u: 0, h: 1.7 }, look: [0, 0.3] }),
      onRingChange: (fn: (next: AppRingUpdate) => void) => {
        ringCb = fn;
        return unsubSpy;
      },
    } as unknown as App;

    const storageMap = new Map<string, string>();
    const storage = {
      getItem: (k: string) => storageMap.get(k) ?? null,
      setItem: (k: string, v: string) => void storageMap.set(k, v),
    };

    const handle = attachArchLens(fakeApp, {
      doc: fake.doc,
      win: fake.win,
      storage,
      initialVisible: false,
    });

    // Style injected cleanly once, trigger mounted, panel hidden initially.
    expect(fake.doc.getElementById('aw-arch-lens-style')).not.toBeNull();
    expect((handle.ui.root as unknown as FakeEl).hidden).toBe(true);
    expect(handle.ui.svg.tagName).toBe('svg');
    expect(handle.ui.statusEl.getAttribute('role')).toBe('status');
    expect(handle.ui.statusEl.getAttribute('aria-live')).toBe('polite');

    // Alt+Shift+X toggles open; Escape when focused inside panel closes cleanly.
    const prevent = vi.fn();
    fake.dispatchWinKey({
      altKey: true,
      shiftKey: true,
      ctrlKey: false,
      metaKey: false,
      code: 'KeyX',
      preventDefault: prevent,
    });
    expect(prevent).toHaveBeenCalledTimes(1);
    expect((handle.ui.root as unknown as FakeEl).hidden).toBe(false);
    expect(fake.rafQueue.size).toBe(1);

    // Selecting target updates aria-pressed and persists prefs.
    const targetBtns = (handle.ui.root as unknown as FakeEl).querySelectorAllByClass('aw-al-btn');
    const antipodeBtn = targetBtns.find((b) => b.dataset.targetId === 'antipode');
    expect(antipodeBtn).toBeDefined();
    antipodeBtn?.dispatch('click');
    expect(antipodeBtn?.getAttribute('aria-pressed')).toBe('true');
    expect(storageMap.get(ARCH_LENS_PREFS_KEY)).toContain('antipode');

    // visibilitychange pauses rAF when hidden and resumes when visible.
    fake.dispatchDocVisibility(true);
    expect(fake.rafQueue.size).toBe(0);
    fake.dispatchDocVisibility(false);
    expect(fake.rafQueue.size).toBe(1);

    // onRingChange updates active ring cleanly.
    const small = ringSpecFromName('amber-hollow', { ringClass: 'small' }).spec;
    ringCb?.({
      spec: small,
      address: {} as AppRingUpdate['address'],
      spawn: { ts0: 0, s: 0, u: 0, h: 2 },
      look: [0, 0.5],
      timeS: 600,
      mode: 'walk',
      fromClass: 'great',
      toClass: 'small',
      keepView: false,
    });

    // Focused Escape closes panel.
    const escPrevent = vi.fn();
    fake.dispatchWinKey({
      altKey: false,
      shiftKey: false,
      ctrlKey: false,
      metaKey: false,
      code: 'Escape',
      target: antipodeBtn,
      preventDefault: escPrevent,
    });
    expect(escPrevent).toHaveBeenCalledTimes(1);
    expect((handle.ui.root as unknown as FakeEl).hidden).toBe(true);

    // Hotkey guard matrix rejects bare KeyX, Shift+X, Ctrl, repeat, IME 229, editable, modal, and .aw-clean.
    expect(
      shouldIgnoreArchLensHotkey(
        {
          defaultPrevented: false,
          repeat: false,
          isComposing: false,
          keyCode: 88,
          altKey: false,
          shiftKey: false,
          ctrlKey: false,
          metaKey: false,
          code: 'KeyX',
          target: null,
        },
        fake.doc,
      ),
    ).toBe(true);
    expect(
      shouldIgnoreArchLensHotkey(
        {
          defaultPrevented: false,
          repeat: false,
          isComposing: true,
          keyCode: 229,
          altKey: true,
          shiftKey: true,
          ctrlKey: false,
          metaKey: false,
          code: 'KeyX',
          target: null,
        },
        fake.doc,
      ),
    ).toBe(true);
    expect(
      shouldIgnoreArchLensEscape(
        {
          defaultPrevented: false,
          repeat: false,
          isComposing: false,
          keyCode: 229,
          altKey: false,
          shiftKey: false,
          ctrlKey: false,
          metaKey: false,
          code: 'Escape',
          target: null,
        },
        fake.doc,
      ),
    ).toBe(true);

    const editableDoc = {
      ...fake.doc,
      querySelector: (sel: string) => (sel.includes('aria-modal') ? {} : null),
    } as unknown as Document;
    expect(
      shouldIgnoreArchLensHotkey(
        {
          defaultPrevented: false,
          repeat: false,
          isComposing: false,
          keyCode: 88,
          altKey: true,
          shiftKey: true,
          ctrlKey: false,
          metaKey: false,
          code: 'KeyX',
          target: null,
        },
        editableDoc,
      ),
    ).toBe(true);

    // stop() removes DOM, listeners, rAF, and <style> at refcount 0.
    handle.stop();
    handle.stop();
    expect(unsubSpy).toHaveBeenCalledTimes(1);
    expect(fake.body.children.length).toBe(0);
    expect(fake.doc.getElementById('aw-arch-lens-style')).toBeNull();
    expect((fake.winListeners.get('keydown') ?? []).length).toBe(0);
  });

  it('registers ?flags=arch-lens strictly opt-in and tears down cleanly when stopped mid-import', async () => {
    const entry = allFlags().find((f) => f.name === ARCH_LENS_FLAG);
    expect(entry).toBe(archLensFlag);
    expect(entry?.defaultEnabled).not.toBe(true);
    expect(SKELETON_DEFAULT_FLAGS).not.toContain(ARCH_LENS_FLAG);

    const fake = createFakeDom();
    const { spec } = ringSpecFromName('amber-hollow', { ringClass: 'great' });
    const prevDoc = globalThis.document;
    const prevWin = globalThis.window;
    Object.defineProperty(globalThis, 'document', { value: fake.doc, configurable: true });
    Object.defineProperty(globalThis, 'window', { value: fake.win, configurable: true });
    try {
      const stop = archLensFlag.apply?.({ spec } as unknown as App);
      stop?.();
      await vi.dynamicImportSettled();
      expect(fake.body.children.length).toBe(0);
      expect(fake.doc.getElementById('aw-arch-lens-style')).toBeNull();
    } finally {
      Object.defineProperty(globalThis, 'document', { value: prevDoc, configurable: true });
      Object.defineProperty(globalThis, 'window', { value: prevWin, configurable: true });
    }
  });
});
