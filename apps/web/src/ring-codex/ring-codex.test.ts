import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import ringCodexFlag from '../flags/ring-codex.ts';
import { attachRingCodex, RING_CODEX_HOTKEY_CODE, shouldIgnoreRingCodexHotkey } from './boot.ts';
import {
  buildCodexCatalog,
  CODEX_STORAGE_KEY,
  computeRingPhysicsProfile,
  evaluateRingCodex,
  loadCodexDiscoveries,
  saveCodexDiscoveries,
} from './model.ts';
import { createRingCodexUi, RING_CODEX_CSS } from './ui.ts';

describe('ring-codex offline encyclopedia, 01-physics scales, and lifecycle (#2330)', () => {
  it('computes 01-physics-and-scale formulas, catalogs open + O’Neill classes, and wraps extreme ts0 = 1e308', () => {
    const catalog = buildCodexCatalog();
    expect(catalog.map((c) => c.id)).toContain('great');
    expect(catalog.map((c) => c.id)).toContain('orbital');
    expect(catalog.map((c) => c.id)).toContain('small');
    expect(catalog.map((c) => c.id)).toContain('bishop');
    expect(catalog.map((c) => c.id)).toContain('oneill-continuous');
    expect(catalog.map((c) => c.id)).toContain('oneill-banded');

    // Design 01 reference check: 153M km great ring at 1g -> ~1225 km/s, ~102 km min rim wall.
    const great = computeRingPhysicsProfile(1.53e11, 1.6e9, 1);
    expect(great.spinSpeedKms).toBeGreaterThan(1220);
    expect(great.spinSpeedKms).toBeLessThan(1230);
    expect(great.scaleHeightKm).toBeCloseTo(8.5, 4);
    expect(great.minRimWallKm).toBeCloseTo(102, 4);
    expect(great.treeHeightFactor).toBeCloseTo(1, 5);

    const lowG = computeRingPhysicsProfile(1e6, 5e5, 0.3);
    expect(lowG.treeHeightFactor).toBeGreaterThan(1.45);
    expect(lowG.minRimWallKm).toBeCloseTo(340, 2);

    const { spec } = ringSpecFromName('amber-hollow', { ringClass: 'small' });
    const snapA = evaluateRingCodex(spec, { ts0: 0, s: 10, u: 0, h: 0 }, catalog, {});
    expect(snapA.activeValid).toBe(true);
    expect(snapA.landmarks.length).toBeGreaterThanOrEqual(6);
    expect(snapA.discoveredCount).toBe(0);

    // Extreme ts0 = 1e308, -0, and NaN coordinates never throw or emit -0.
    const extreme = evaluateRingCodex(
      spec,
      { ts0: 1e308, s: -0, u: -0, h: Number.NaN },
      catalog,
      {},
    );
    expect(extreme.activeValid).toBe(true);
    for (const lm of extreme.landmarks) {
      expect(Number.isFinite(lm.distanceM)).toBe(true);
      expect(Object.is(lm.distanceM, -0)).toBe(false);
      expect(Object.is(lm.bearingDeg, -0)).toBe(false);
    }

    // Null / invalid RingSpec degrades safely.
    const bad = evaluateRingCodex(null, null, catalog, {});
    expect(bad.activeValid).toBe(false);
    expect(bad.landmarks).toEqual([]);
  });

  it('persists discovered landmarks safely against prototype pollution and private storage errors', () => {
    const storeMap = new Map<string, string>();
    const safeStorage = {
      getItem: (k: string) => storeMap.get(k) ?? null,
      setItem: (k: string, v: string) => {
        storeMap.set(k, v);
      },
    };
    saveCodexDiscoveries(safeStorage, 'ring-test', {
      'zenith-anchor': { id: 'zenith-anchor', worldS: 42 },
    });
    const loaded = loadCodexDiscoveries(safeStorage, 'ring-test');
    expect(loaded['zenith-anchor']).toEqual({ id: 'zenith-anchor', worldS: 42 });

    // Prototype keys and corrupted JSON must never pollute Object.prototype or throw.
    storeMap.set(
      CODEX_STORAGE_KEY,
      '{"__proto__":{"polluted":true},"ring-test":{"__proto__":{"worldS":1},"zenith-anchor":{"worldS":-0}}}',
    );
    const cleaned = loadCodexDiscoveries(safeStorage, 'ring-test');
    expect(Object.keys(cleaned)).toEqual(['zenith-anchor']);
    expect(Object.is(cleaned['zenith-anchor']?.worldS, -0)).toBe(false);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();

    const throwingStorage = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('quota');
      },
    };
    expect(loadCodexDiscoveries(throwingStorage, 'ring-test')).toEqual({});
    expect(() =>
      saveCodexDiscoveries(throwingStorage, 'ring-test', {
        'zenith-anchor': { id: 'zenith-anchor', worldS: 10 },
      }),
    ).not.toThrow();
  });

  it('meets <= 0.05 ms real / 0.50 ms 10x CI CPU budget per evaluation', async () => {
    const catalog = buildCodexCatalog();
    const { spec } = ringSpecFromName('amber-hollow', { ringClass: 'small' });
    const pos = { ts0: 4, s: 12, u: 30, h: 5 };
    const batch = 200;
    const m = await measureBudget(
      () => {
        for (let i = 0; i < batch; i++) {
          evaluateRingCodex(spec, pos, catalog, {});
        }
      },
      { warmups: 1, rounds: 5 },
    );
    expect(Number.isFinite(m.ms)).toBe(true);
    expect(m.normalisedMs / batch).toBeLessThan(0.5);
  });

  it('enforces #5106 Alt+Shift+[ guards, SVG/tab UI, auto-discovery, and full stop() teardown', () => {
    const altShiftBracket = {
      code: RING_CODEX_HOTKEY_CODE,
      altKey: true,
      shiftKey: true,
      ctrlKey: false,
      metaKey: false,
      repeat: false,
      defaultPrevented: false,
      isComposing: false,
      keyCode: 219,
      target: null,
    } as unknown as KeyboardEvent;

    const cleanDoc = {
      documentElement: { classList: { contains: (c: string) => c === 'aw-clean' } },
      querySelector: () => null,
    } as unknown as Document;
    expect(shouldIgnoreRingCodexHotkey(altShiftBracket, cleanDoc)).toBe(true);

    const modalDoc = {
      documentElement: { classList: { contains: () => false } },
      querySelector: (s: string) => (s === 'dialog[open]' ? {} : null),
    } as unknown as Document;
    expect(shouldIgnoreRingCodexHotkey(altShiftBracket, modalDoc)).toBe(true);

    const okDoc = {
      documentElement: { classList: { contains: () => false } },
    } as unknown as Document;
    expect(shouldIgnoreRingCodexHotkey(altShiftBracket, okDoc)).toBe(false);
    expect(
      shouldIgnoreRingCodexHotkey({ ...altShiftBracket, altKey: false } as KeyboardEvent, okDoc),
    ).toBe(true);
    expect(
      shouldIgnoreRingCodexHotkey({ ...altShiftBracket, code: 'KeyK' } as KeyboardEvent, okDoc),
    ).toBe(true);
    expect(
      shouldIgnoreRingCodexHotkey({ ...altShiftBracket, keyCode: 229 } as KeyboardEvent, okDoc),
    ).toBe(true);

    expect(RING_CODEX_CSS).not.toContain('!important');
    expect(RING_CODEX_CSS).not.toContain('.aw-ui[hidden]');
    expect(RING_CODEX_CSS).toContain('body:has(.aw-ui.aw-clean)');
    expect(RING_CODEX_CSS).toContain('forced-colors: active');
    expect(RING_CODEX_CSS).toContain('prefers-reduced-motion: reduce');

    let styleRemoved = false;
    let hostRemoved = false;
    let styleText = '';
    const styleEl = {
      id: '',
      set textContent(v: string) {
        styleText = v;
      },
      get textContent() {
        return styleText;
      },
      remove() {
        styleRemoved = true;
      },
    };
    const svgNodesCreated: string[] = [];
    const makeFakeNode = (tag: string, ns?: string) => {
      const attrs = new Map<string, string>();
      const listeners = new Map<string, Set<(e: Event) => void>>();
      const node = {
        tagName: tag.toUpperCase(),
        namespaceURI: ns ?? 'http://www.w3.org/1999/xhtml',
        className: '',
        textContent: '',
        type: '',
        id: '',
        dataset: {} as Record<string, string>,
        children: [] as unknown[],
        get firstChild() {
          return this.children[0] ?? null;
        },
        appendChild(child: unknown) {
          this.children.push(child);
          return child;
        },
        removeChild(child: unknown) {
          const i = this.children.indexOf(child);
          if (i >= 0) this.children.splice(i, 1);
          return child;
        },
        setAttribute(k: string, v: string) {
          attrs.set(k, v);
        },
        getAttribute(k: string) {
          return attrs.get(k) ?? null;
        },
        addEventListener(type: string, fn: (e: Event) => void) {
          let set = listeners.get(type);
          if (!set) {
            set = new Set();
            listeners.set(type, set);
          }
          set.add(fn);
        },
        removeEventListener(type: string, fn: (e: Event) => void) {
          listeners.get(type)?.delete(fn);
        },
        remove() {
          hostRemoved = true;
        },
      };
      return node;
    };

    const docChildren: unknown[] = [];
    const elementsById = new Map<string, unknown>();
    const docListeners = new Map<string, Set<(e: Event) => void>>();
    const winListeners = new Map<string, Set<(e: Event) => void>>();
    const fakeDoc = {
      visibilityState: 'visible',
      head: {
        appendChild(child: { id?: string }) {
          if (child.id) elementsById.set(child.id, child);
          return child;
        },
      },
      body: {
        appendChild(child: unknown) {
          docChildren.push(child);
          return child;
        },
      },
      getElementById(id: string) {
        return elementsById.get(id) ?? null;
      },
      createElement(tag: string) {
        if (tag === 'style') return styleEl;
        return makeFakeNode(tag);
      },
      createElementNS(ns: string, tag: string) {
        svgNodesCreated.push(tag);
        return makeFakeNode(tag, ns);
      },
      addEventListener(type: string, fn: (e: Event) => void) {
        let set = docListeners.get(type);
        if (!set) {
          set = new Set();
          docListeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener(type: string, fn: (e: Event) => void) {
        docListeners.get(type)?.delete(fn);
      },
    } as unknown as Document;

    const fakeWin = {
      addEventListener(type: string, fn: (e: Event) => void) {
        let set = winListeners.get(type);
        if (!set) {
          set = new Set();
          winListeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener(type: string, fn: (e: Event) => void) {
        winListeners.get(type)?.delete(fn);
      },
      requestAnimationFrame: () => 1,
      cancelAnimationFrame: () => {},
    } as unknown as Window;

    const ui = createRingCodexUi({ doc: fakeDoc });
    expect(ui).not.toBeNull();
    if (!ui) return;

    const { spec } = ringSpecFromName('amber-hollow', { ringClass: 'small' });
    const storeMap = new Map<string, string>();
    const memStorage = {
      getItem: (k: string) => storeMap.get(k) ?? null,
      setItem: (k: string, v: string) => {
        storeMap.set(k, v);
      },
    };
    const fakeApp = {
      spec,
      readCurrentView: () => ({ pos: { ts0: 0, s: 0, u: 0, h: 0 }, timeS: 120 }),
      onRingChange: () => () => {},
    } as unknown as App;

    const ctl = attachRingCodex(fakeApp, {
      doc: fakeDoc,
      win: fakeWin,
      ui,
      storage: memStorage,
    });
    expect(ctl.open).toBe(true);
    expect(svgNodesCreated.length).toBeGreaterThan(0);
    // Standing at (0, 0, 0) auto-discovers Zenith Anchor Overlook immediately!
    expect(ui.statusEl.textContent).toContain('1/6 discovered');

    ui.setTab('physics');
    expect(ui.getTab()).toBe('physics');
    ui.setTab('landmarks');
    expect(ui.getTab()).toBe('landmarks');
    ctl.logNearestSighting();
    expect(ui.statusEl.textContent).toContain('2/6 discovered');

    const preventDefault = () => {};
    for (const fn of winListeners.get('keydown') ?? []) {
      fn({ ...altShiftBracket, preventDefault } as unknown as Event);
    }
    expect(ctl.open).toBe(false);
    for (const fn of winListeners.get('keydown') ?? []) {
      fn({ ...altShiftBracket, preventDefault } as unknown as Event);
    }
    expect(ctl.open).toBe(true);
    for (const fn of winListeners.get('keydown') ?? []) {
      fn({
        ...altShiftBracket,
        code: 'Escape',
        altKey: false,
        shiftKey: false,
        preventDefault,
      } as unknown as Event);
    }
    expect(ctl.open).toBe(false);

    ctl.stop();
    ctl.stop();
    expect(hostRemoved).toBe(true);
    expect(styleRemoved).toBe(true);
    expect(winListeners.get('keydown')?.size).toBe(0);
    expect(docListeners.get('visibilitychange')?.size).toBe(0);
    expect(ringCodexFlag.name).toBe('ring-codex');
  });
});
