import type { RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import biomeScannerFlag from '../flags/biome-scanner.ts';
import {
  attachBiomeScanner,
  BIOME_SCANNER_HOTKEY_CODE,
  shouldIgnoreBiomeScannerHotkey,
} from './boot.ts';
import { createBiomeScannerSession, sampleBiomeScanner } from './model.ts';
import { BIOME_SCANNER_CSS, createBiomeScannerUi } from './ui.ts';

describe('biome-scanner live worldgen instrument, SVG gauge UI, and lifecycle (#2330)', () => {
  it('samples deterministic terrain, climate, biome, species, and seam-wrapped extreme ts0 = 1e308', () => {
    const { spec } = ringSpecFromName('amber-hollow', { ringClass: 'great' });
    const session = createBiomeScannerSession(spec);
    expect(session).not.toBeNull();

    const snapA = sampleBiomeScanner(session, { ts0: 12, s: 18, u: 0, h: 0 });
    const snapB = sampleBiomeScanner(session, { ts0: 12, s: 18, u: 0, h: 0 });
    expect(snapA.valid).toBe(true);
    expect(snapA).toEqual(snapB);
    expect(Number.isFinite(snapA.elevationM)).toBe(true);
    expect(Number.isFinite(snapA.slopeRatio)).toBe(true);
    expect(snapA.wetnessPct).toBeGreaterThanOrEqual(0);
    expect(snapA.wetnessPct).toBeLessThanOrEqual(100);
    expect(snapA.provinceName.length).toBeGreaterThan(0);
    expect(snapA.nativeFlora.length).toBeGreaterThan(0);
    expect(snapA.nativeFauna.length).toBeGreaterThan(0);

    // Extreme ts0 = 1e308, negative -0, and NaN coordinates stay finite and -0-free.
    const extreme = sampleBiomeScanner(session, { ts0: 1e308, s: -0, u: -0, h: 0 });
    expect(extreme.valid).toBe(true);
    expect(Number.isFinite(extreme.ts0)).toBe(true);
    expect(Object.is(extreme.ts0, -0)).toBe(false);
    expect(Object.is(extreme.s, -0)).toBe(false);
    expect(Object.is(extreme.u, -0)).toBe(false);
    expect(Number.isFinite(extreme.elevationM)).toBe(true);

    const nanPos = sampleBiomeScanner(session, {
      ts0: Number.NaN,
      s: Number.POSITIVE_INFINITY,
      u: Number.NaN,
      h: 0,
    });
    expect(nanPos.valid).toBe(true);
    expect(Number.isFinite(nanPos.elevationM)).toBe(true);

    // Vacuum ring reports barren reason with zero resident native species.
    const vacuumSpec: RingSpec = {
      ...spec,
      atmosphere: { ...spec.atmosphere, density: 0 },
    };
    const vacuumSession = createBiomeScannerSession(vacuumSpec);
    const vacuumSnap = sampleBiomeScanner(vacuumSession, { ts0: 0, s: 10, u: 0, h: 0 });
    expect(vacuumSnap.biomeName).toBe('Vacuum Basin');
    expect(vacuumSnap.nativeFlora).toEqual([]);
    expect(vacuumSnap.nativeFauna).toEqual([]);

    // Degenerate / null session degrades safely without throwing.
    expect(createBiomeScannerSession(null)).toBeNull();
    const invalidSnap = sampleBiomeScanner(null, null);
    expect(invalidSnap.valid).toBe(false);
    expect(invalidSnap.biomeName).toBe('No Active Ring');
  });

  it('meets <= 0.15 ms real / 1.50 ms 10x CI CPU budget per worldgen sample', async () => {
    const { spec } = ringSpecFromName('amber-hollow', { ringClass: 'great' });
    const session = createBiomeScannerSession(spec);
    const pos = { ts0: 10, s: 24.5, u: 120, h: 10 };
    // Prime province assemblage cache before warm steady-state loop.
    sampleBiomeScanner(session, pos);

    const batch = 25;
    const m = await measureBudget(
      () => {
        for (let i = 0; i < batch; i++) {
          sampleBiomeScanner(session, { ts0: 10, s: (24.5 + i * 2) % 64, u: 120, h: 10 });
        }
      },
      { warmups: 1, rounds: 3 },
    );
    const perCallNormalisedMs = m.normalisedMs / batch;
    expect(Number.isFinite(m.ms)).toBe(true);
    expect(perCallNormalisedMs).toBeLessThan(1.5);
  });

  it('enforces #5106 Shift+J guards (no KeyJ / Alt+Shift+J collision), SVG UI hygiene, and full teardown', () => {
    const shiftJ = {
      code: BIOME_SCANNER_HOTKEY_CODE,
      shiftKey: true,
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      repeat: false,
      defaultPrevented: false,
      isComposing: false,
      keyCode: 74,
      target: null,
    } as unknown as KeyboardEvent;

    const cleanDoc = {
      documentElement: { classList: { contains: (c: string) => c === 'aw-clean' } },
      querySelector: () => null,
    } as unknown as Document;
    expect(shouldIgnoreBiomeScannerHotkey(shiftJ, cleanDoc)).toBe(true);

    const modalDoc = {
      documentElement: { classList: { contains: () => false } },
      querySelector: (s: string) => (s === '[aria-modal="true"]:not([hidden])' ? {} : null),
    } as unknown as Document;
    expect(shouldIgnoreBiomeScannerHotkey(shiftJ, modalDoc)).toBe(true);

    const okDoc = {
      documentElement: { classList: { contains: () => false } },
    } as unknown as Document;
    expect(shouldIgnoreBiomeScannerHotkey(shiftJ, okDoc)).toBe(false);
    // Must not collide with bare KeyJ (field-journal) or Alt+Shift+J (boost-router).
    expect(
      shouldIgnoreBiomeScannerHotkey({ ...shiftJ, shiftKey: false } as KeyboardEvent, okDoc),
    ).toBe(true);
    expect(
      shouldIgnoreBiomeScannerHotkey({ ...shiftJ, altKey: true } as KeyboardEvent, okDoc),
    ).toBe(true);
    expect(
      shouldIgnoreBiomeScannerHotkey({ ...shiftJ, isComposing: true } as KeyboardEvent, okDoc),
    ).toBe(true);
    expect(
      shouldIgnoreBiomeScannerHotkey({ ...shiftJ, keyCode: 229 } as KeyboardEvent, okDoc),
    ).toBe(true);

    expect(BIOME_SCANNER_CSS).not.toContain('!important');
    expect(BIOME_SCANNER_CSS).not.toContain('.aw-ui[hidden]');
    expect(BIOME_SCANNER_CSS).toContain('body:has(.aw-ui.aw-clean)');
    expect(BIOME_SCANNER_CSS).toContain('forced-colors: active');
    expect(BIOME_SCANNER_CSS).toContain('prefers-reduced-motion: reduce');

    let styleRemoved = false;
    let hostRemoved = false;
    let injectedStyleText = '';
    const styleEl = {
      id: '',
      set textContent(v: string) {
        injectedStyleText = v;
      },
      get textContent() {
        return injectedStyleText;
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

    const ui = createBiomeScannerUi({ doc: fakeDoc });
    expect(ui).not.toBeNull();
    if (!ui) return;

    const { spec } = ringSpecFromName('amber-hollow', { ringClass: 'great' });
    const fakeApp = {
      spec,
      readCurrentView: () => ({ pos: { ts0: 12, s: 18, u: 0, h: 0 }, timeS: 0 }),
      onRingChange: () => () => {},
    } as unknown as App;

    const ctl = attachBiomeScanner(fakeApp, { doc: fakeDoc, win: fakeWin, ui });
    expect(ctl.open).toBe(true);
    expect(svgNodesCreated.length).toBeGreaterThan(0);
    expect(winListeners.get('keydown')?.size).toBe(1);
    expect(docListeners.get('visibilitychange')?.size).toBe(1);

    // Toggle via Shift+J and Escape.
    const preventDefault = () => {};
    for (const fn of winListeners.get('keydown') ?? []) {
      fn({ ...shiftJ, preventDefault } as unknown as Event);
    }
    expect(ctl.open).toBe(false);
    for (const fn of winListeners.get('keydown') ?? []) {
      fn({ ...shiftJ, preventDefault } as unknown as Event);
    }
    expect(ctl.open).toBe(true);
    for (const fn of winListeners.get('keydown') ?? []) {
      fn({ ...shiftJ, code: 'Escape', shiftKey: false, preventDefault } as unknown as Event);
    }
    expect(ctl.open).toBe(false);

    // Clean teardown removes listeners, DOM node, and <style>, and is idempotent.
    ctl.stop();
    ctl.stop();
    expect(hostRemoved).toBe(true);
    expect(styleRemoved).toBe(true);
    expect(winListeners.get('keydown')?.size).toBe(0);
    expect(docListeners.get('visibilitychange')?.size).toBe(0);
    expect(biomeScannerFlag.name).toBe('biome-scanner');
  });
});
