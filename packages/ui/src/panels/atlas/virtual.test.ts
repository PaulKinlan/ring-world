import { type AtlasEntry, featureRefKey } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import {
  atlasEventTarget,
  formatFeatureKind,
  isEditableTarget,
  isExploreEnabled,
  MAX_FEATURE_KIND_LEN,
  MAX_GAMEPADS,
  safeFeatureRefKey,
  watchGamepadButton,
} from './helpers.ts';
import { ATLAS_CSS, ATLAS_STYLE_ID } from './panel.ts';
import {
  filterByKind,
  formatCount,
  formatSectorsCounter,
  sortNewestFirst,
  visibleRange,
} from './virtual.ts';

const mkEntry = (id: number, atMs: number, kind: AtlasEntry['kind'] = 'peak'): AtlasEntry => ({
  ref: { i: 1, j: -2, id },
  kind,
  nameSeed: id + 100,
  pos: { ts0: id, s: 0, u: 0, h: 10 },
  atMs,
  how: id % 2 === 0 ? 'arrived' : 'surveyed',
});

describe('atlas virtual list helpers', () => {
  it('computes bounded visible slices with overscan for empty, small and 10k lists', () => {
    expect(visibleRange(0, 0, 300, 50)).toEqual({ start: 0, end: 0, totalHeightPx: 0 });
    expect(visibleRange(3, 0, 300, 50, 2)).toEqual({ start: 0, end: 3, totalHeightPx: 150 });
    expect(visibleRange(10_000, 0, 300, 50, 4)).toEqual({
      start: 0,
      end: 11,
      totalHeightPx: 500_000,
    });
    expect(visibleRange(10_000, 250_000, 300, 50, 4)).toEqual({
      start: 4996,
      end: 5011,
      totalHeightPx: 500_000,
    });
    expect(visibleRange(10_000, 499_900, 300, 50, 4)).toEqual({
      start: 9994,
      end: 10_000,
      totalHeightPx: 500_000,
    });
  });

  it('sorts descending, ascending (reversed) and unsorted entries newest-first without mutating input', () => {
    const desc = [mkEntry(3, 300), mkEntry(2, 200), mkEntry(1, 100)];
    expect(sortNewestFirst(desc)).toBe(desc);

    const asc = [mkEntry(1, 100), mkEntry(2, 200), mkEntry(3, 200)];
    expect(sortNewestFirst(asc).map((e) => e.ref.id)).toEqual([3, 2, 1]);
    expect(asc.map((e) => e.ref.id)).toEqual([1, 2, 3]);

    const mixed = [mkEntry(1, 200), mkEntry(2, 500), mkEntry(3, 200), mkEntry(4, 100)];
    expect(sortNewestFirst(mixed).map((e) => e.ref.id)).toEqual([2, 3, 1, 4]);

    // Equal timestamps must break ties by reverse input order even when non-increasing (#1054).
    const allEqual = [mkEntry(1, 1000), mkEntry(2, 1000), mkEntry(3, 1000)];
    expect(sortNewestFirst(allEqual).map((e) => e.ref.id)).toEqual([3, 2, 1]);
    const descWithTie = [mkEntry(1, 2000), mkEntry(2, 1000), mkEntry(3, 1000)];
    expect(sortNewestFirst(descWithTie).map((e) => e.ref.id)).toEqual([1, 3, 2]);
  });

  it('filters by feature kind without copying for all', () => {
    const entries = [mkEntry(1, 300, 'peak'), mkEntry(2, 200, 'vista'), mkEntry(3, 100, 'peak')];
    expect(filterByKind(entries, 'all')).toBe(entries);
    expect(filterByKind(entries, 'peak').map((e) => e.ref.id)).toEqual([1, 3]);
    expect(filterByKind(entries, 'canyon')).toEqual([]);
  });

  it('formats large ring sector counts and feature labels cleanly', () => {
    expect(formatCount(0)).toBe('0');
    expect(formatCount(-5)).toBe('0');
    expect(formatCount(42)).toBe('42');
    expect(formatCount(12_345_678)).toBe('12,345,678');
    expect(formatSectorsCounter(4, 120_000)).toBe('4 / 120,000');
    expect(formatSectorsCounter(4)).toBe('4');
    expect(featureRefKey({ i: 4, j: -2, id: 9 })).toBe('4/-2/9');
    expect(formatFeatureKind('waterfall')).toBe('Waterfall');
    expect(formatFeatureKind('crater')).toBe('Crater');
  });

  it('guards non-finite inputs in visibleRange, sortNewestFirst, formatCount, and safeFeatureRefKey', () => {
    expect(visibleRange(Number.NaN, 0, 300, 50)).toEqual({ start: 0, end: 0, totalHeightPx: 0 });
    expect(visibleRange(Number.POSITIVE_INFINITY, 0, 300, 50)).toEqual({
      start: 0,
      end: 0,
      totalHeightPx: 0,
    });
    expect(visibleRange(10, 0, 300, Number.NaN)).toEqual({ start: 0, end: 0, totalHeightPx: 0 });
    expect(visibleRange(10, Number.NaN, Number.NaN, 50, Number.NaN)).toEqual({
      start: 0,
      end: 6,
      totalHeightPx: 500,
    });

    // Non-finite atMs must not fool the monotonic fast-path or produce unstable sort order.
    const withNaN = [mkEntry(1, 100), mkEntry(2, Number.NaN), mkEntry(3, 500)];
    expect(sortNewestFirst(withNaN).map((e) => e.ref.id)).toEqual([3, 1, 2]);
    const twoNaNs = [mkEntry(1, Number.NaN), mkEntry(2, 200), mkEntry(3, Number.NaN)];
    expect(sortNewestFirst(twoNaNs).map((e) => e.ref.id)).toEqual([2, 3, 1]);

    // Scientific-notation counts (>= 1e21) must not have commas injected into the exponent.
    expect(formatCount(1e21)).toBe('1e+21');
    expect(formatCount(Number.POSITIVE_INFINITY)).toBe('0');

    // Malformed feature refs degrade safely without throwing RangeError.
    expect(safeFeatureRefKey({ i: 4, j: -2, id: 9 })).toBe('4/-2/9');
    expect(safeFeatureRefKey({ i: Number.NaN, j: 1.5, id: 9 })).toBe('NaN/1.5/9');
  });

  it('survives getGamepads() throwing SecurityError under strict permissions policy (#905)', () => {
    const fakeWin = {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      requestAnimationFrame: vi.fn(() => 1),
      cancelAnimationFrame: vi.fn(),
    } as unknown as Window;
    const watcher = watchGamepadButton(
      fakeWin,
      8,
      () => true,
      vi.fn(),
      () => {
        throw new DOMException('gamepad policy blocked', 'SecurityError');
      },
    );
    expect(() => watcher.sync()).not.toThrow();
    watcher.destroy();
  });

  it('guards null/non-array/Shadow DOM/ARIA inputs across atlas helpers and virtual list', () => {
    expect(formatFeatureKind(null as unknown as string)).toBe('Feature');
    expect(formatFeatureKind('   ')).toBe('Feature');
    expect(safeFeatureRefKey(null as unknown as AtlasEntry['ref'])).toBe('0/0/0');
    expect(isExploreEnabled(undefined, null as unknown as string[])).toBe(false);
    expect(sortNewestFirst(null as unknown as AtlasEntry[])).toEqual([]);
    expect(filterByKind(null as unknown as AtlasEntry[], 'peak')).toEqual([]);

    const shadowInput = { tagName: 'INPUT', type: 'text', isContentEditable: false };
    const shadowEv = {
      target: { tagName: 'AW-PANEL' },
      composedPath: () => [shadowInput],
    } as unknown as Event;
    expect(isEditableTarget(atlasEventTarget(shadowEv))).toBe(true);
    expect(
      isEditableTarget({
        tagName: 'DIV',
        getAttribute: (name: string) => (name === 'role' ? 'textbox' : null),
      } as unknown as EventTarget),
    ).toBe(true);

    const noopPad = watchGamepadButton(null as unknown as Window, -1, () => true, vi.fn());
    expect(() => noopPad.sync()).not.toThrow();
    expect(() => noopPad.destroy()).not.toThrow();
  });

  it('includes zero-!important reduced-motion, Clean View, #3053/#3088 HUD-yield, and complete forced-colors CSS rules', () => {
    expect(ATLAS_CSS).not.toContain('!important');
    expect(ATLAS_CSS).toContain(':focus-visible');
    expect(ATLAS_CSS).toContain('@media (prefers-reduced-motion: reduce)');
    expect(ATLAS_CSS).toContain('html.aw-clean .aw-panel.aw-p-atlas');
    expect(ATLAS_CSS).toContain('body.aw-clean .aw-panel.aw-p-atlas');
    expect(ATLAS_CSS).toContain('body:has(.aw-ui.aw-clean) .aw-panel.aw-p-atlas');
    expect(ATLAS_CSS).toContain('.aw-ui.aw-clean .aw-panel.aw-p-atlas');
    expect(ATLAS_CSS).toContain('.aw-clean .aw-panel.aw-p-atlas');
    expect(ATLAS_STYLE_ID).toBe('aw-atlas-style');
    expect(ATLAS_CSS).toContain('calc(100dvh - 328px)');
    const fcBlock = ATLAS_CSS.slice(ATLAS_CSS.indexOf('@media (forced-colors: active)'));
    expect(fcBlock).toContain('forced-color-adjust: auto');
    expect(fcBlock).toContain('.aw-ui button.aw-atlas-row:hover:not(:disabled)');
    expect(fcBlock).toContain(
      '.aw-ui button.aw-atlas-filter[aria-pressed="true"]:hover:not(:disabled)',
    );
    expect(fcBlock).toContain('color: GrayText;');
    expect(fcBlock).toContain('.aw-atlas-row-meta');
    expect(fcBlock).toContain('color: inherit;');
    expect(fcBlock).toContain('outline: 2px solid Highlight;');
  });

  it('sanitizes control chars in unknown feature kinds, caps gamepad scans, and isolates throwing composedPath/callbacks', () => {
    const cleanKind = formatFeatureKind(`  lava\u0000\n\u007f${'x'.repeat(120)}  `);
    expect(cleanKind.length).toBeLessThanOrEqual(MAX_FEATURE_KIND_LEN);
    expect(cleanKind.startsWith('Lava ')).toBe(true);
    expect(safeFeatureRefKey([] as unknown as AtlasEntry['ref'])).toBe('0/0/0');

    // Throwing composedPath degrades to e.target safely.
    const fallbackTarget = { tagName: 'DIV' } as unknown as EventTarget;
    expect(
      atlasEventTarget({
        target: fallbackTarget,
        composedPath: () => {
          throw new Error('path boom');
        },
      } as unknown as Event),
    ).toBe(fallbackTarget);

    // spinbutton role and contenteditable ancestor count as editable.
    expect(
      isEditableTarget({
        tagName: 'DIV',
        getAttribute: (k: string) => (k === 'role' ? 'spinbutton' : null),
      } as unknown as EventTarget),
    ).toBe(true);
    expect(
      isEditableTarget({
        tagName: 'SPAN',
        closest: () => ({}),
      } as unknown as EventTarget),
    ).toBe(true);

    // Gamepad watcher caps scanned pads at MAX_GAMEPADS and isolates throwing proxies/callbacks.
    let rafCb: (() => void) | null = null;
    const fakeWin = {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      requestAnimationFrame: vi.fn((cb: () => void) => {
        rafCb = cb;
        return 1;
      }),
      cancelAnimationFrame: vi.fn(),
    } as unknown as Window;
    let reads = 0;
    const hugePads = new Proxy([] as (Gamepad | null)[], {
      get(_target, prop) {
        if (prop === 'length') return 10_000;
        const idx = Number(prop);
        if (Number.isInteger(idx)) {
          reads++;
          if (idx === 0) {
            return {
              connected: true,
              mapping: 'standard',
              buttons: [{ pressed: false }],
            };
          }
          throw new Error('proxy boom');
        }
        return undefined;
      },
    });
    const watcher = watchGamepadButton(
      fakeWin,
      0,
      () => true,
      () => {
        throw new Error('press boom');
      },
      () => hugePads,
    );
    expect(() => watcher.sync()).not.toThrow();
    expect(reads).toBe(MAX_GAMEPADS);
    expect(() => rafCb?.()).not.toThrow();
    watcher.destroy();
    watcher.destroy();
  });
});
