import { featureName } from '@arcward/address';
import { type AtlasEntry, CIRC_QUANTUM_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import { mountFake } from '../../test-mount.ts';
import { FEATURE_KINDS } from './helpers.ts';

const C = CIRC_QUANTUM_M * 4;
const R = C / (Math.PI * 2);

function must<T>(value: T | null | undefined, label: string): T {
  if (value == null) throw new Error(`expected ${label}`);
  return value;
}

function makeEntries(count: number): AtlasEntry[] {
  const out = new Array<AtlasEntry>(count);
  for (let i = 0; i < count; i++) {
    out[i] = {
      ref: { i: Math.floor(i / 64), j: (i % 7) - 3, id: i },
      kind: must(FEATURE_KINDS[i % FEATURE_KINDS.length], 'feature kind'),
      nameSeed: i + 1000,
      pos: { ts0: i * 4, s: 12, u: (i % 5) * 100, h: 25 },
      atMs: 1_000_000 + i * 1000,
      how: i % 2 === 0 ? 'arrived' : 'surveyed',
    };
  }
  return out;
}

interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}
function parseColor(css: string): Rgba | null {
  const m = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[\s,/]+([\d.]+))?\s*\)/.exec(css);
  if (!m) return null;
  return {
    r: Number(m[1]),
    g: Number(m[2]),
    b: Number(m[3]),
    a: m[4] === undefined ? 1 : Number(m[4]),
  };
}
function composite(fg: Rgba, bg: Rgba): Rgba {
  const a = fg.a + bg.a * (1 - fg.a);
  if (a === 0) return { r: 0, g: 0, b: 0, a: 0 };
  return {
    r: (fg.r * fg.a + bg.r * bg.a * (1 - fg.a)) / a,
    g: (fg.g * fg.a + bg.g * bg.a * (1 - fg.a)) / a,
    b: (fg.b * fg.a + bg.b * bg.a * (1 - fg.a)) / a,
    a,
  };
}
function relLum(c: Rgba): number {
  const lin = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
}
function contrast(a: Rgba, b: Rgba): number {
  const la = relLum(a);
  const lb = relLum(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}
function effectiveBg(el: HTMLElement, backdrop: Rgba): Rgba {
  const chain: Rgba[] = [];
  let cur: HTMLElement | null = el;
  while (cur && !cur.classList.contains('aw-ui')) {
    const bg = parseColor(getComputedStyle(cur).backgroundColor);
    if (bg && bg.a > 0) chain.push(bg);
    cur = cur.parentElement;
  }
  let acc = backdrop;
  for (let i = chain.length - 1; i >= 0; i--) {
    const layer = chain[i];
    if (layer) acc = composite(layer, acc);
  }
  return acc;
}

describe('atlas panel', () => {
  it('stays hidden and empty when the explore flag is disabled', () => {
    const { panel } = mountFake();
    expect(panel('atlas').childElementCount).toBe(0);
    expect(getComputedStyle(panel('atlas')).display).toBe('none');
  });

  it('opens with Tab outside the overlay, orders newest first, filters by kind, marks entries and removes waypoints', () => {
    const setWaypoint = vi.fn();
    const clearWaypoint = vi.fn();
    const exitPointerLock = vi.fn();
    const entries = [
      {
        ref: { i: 0, j: 0, id: 1 },
        kind: 'peak' as const,
        nameSeed: 11,
        pos: { ts0: 1, s: 0, u: 0, h: 10 },
        atMs: 100,
        how: 'surveyed' as const,
      },
      {
        ref: { i: 0, j: -1, id: 2 },
        kind: 'vista' as const,
        nameSeed: 22,
        pos: { ts0: 2, s: 0, u: 0, h: 20 },
        atMs: 300,
        how: 'arrived' as const,
      },
      {
        ref: { i: 1, j: 0, id: 3 },
        kind: 'peak' as const,
        nameSeed: 33,
        pos: { ts0: 3, s: 0, u: 0, h: 30 },
        atMs: 200,
        how: 'arrived' as const,
      },
    ];
    const { panel } = mountFake({
      explore: true,
      setWaypoint,
      clearWaypoint,
      exitPointerLock,
      initial: {
        ring: {
          name: 'brightwater',
          ringClass: 'class-b',
          radiusM: R,
          circumferenceM: C,
          widthM: 50_000,
          totalSectors: 24_000,
          dayLengthS: 86_400,
          gravityG: 1,
        },
        address: { ring: 'brightwater', overrides: {}, flags: [] },
        dayFraction: 0.25,
        timeScale: 1,
        mode: 'walk',
        survey: null,
        atlas: {
          ringKey: '1-dev:class-b:1',
          entries,
          waypoints: [{ id: 9, pos: { ts0: 2, s: 0, u: 0, h: 20 }, label: 'Saved View' }],
          sectorsVisited: 3,
        },
      },
    });
    const el = panel('atlas');
    const sheet = must(el.querySelector<HTMLElement>('.aw-atlas-sheet'), 'atlas sheet');
    expect(sheet.hidden).toBe(true);

    // Tab outside the overlay toggles the atlas open and releases pointer lock.
    document.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'Tab', bubbles: true, cancelable: true }),
    );
    expect(sheet.hidden).toBe(false);
    expect(exitPointerLock).toHaveBeenCalledTimes(1);

    // Tab dispatched inside the overlay is NOT intercepted (no keyboard trap).
    const toggleBtn = must(el.querySelector<HTMLButtonElement>('.aw-atlas-toggle'), 'atlas toggle');
    toggleBtn.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'Tab', bubbles: true, cancelable: true }),
    );
    expect(sheet.hidden).toBe(false);

    // Counters match design 20.
    expect(el.textContent).toContain('3 / 24,000');
    expect(el.querySelector('.aw-atlas-toggle-count')?.textContent).toBe('3');

    // Ordered newest first: id 2 (300), id 3 (200), id 1 (100).
    const visibleRows = () =>
      [...el.querySelectorAll<HTMLButtonElement>('.aw-atlas-row')].filter(
        (b) => !b.closest<HTMLElement>('.aw-atlas-item')?.hidden,
      );
    expect(visibleRows().map((b) => b.querySelector('.aw-atlas-row-name')?.textContent)).toEqual([
      featureName('vista', 22),
      featureName('peak', 33),
      featureName('peak', 11),
    ]);

    // Filter to peaks only.
    el.querySelector<HTMLButtonElement>('[data-kind-filter="peak"]')?.click();
    expect(visibleRows().map((b) => b.querySelector('.aw-atlas-row-name')?.textContent)).toEqual([
      featureName('peak', 33),
      featureName('peak', 11),
    ]);

    // Selecting an entry emits setWaypoint with its exact pos, ref and generated name.
    visibleRows()[0]?.click();
    expect(setWaypoint).toHaveBeenCalledWith({
      pos: entries[2]?.pos,
      label: featureName('peak', 33),
      feature: entries[2]?.ref,
    });

    // Empty kind shows helpful empty copy.
    el.querySelector<HTMLButtonElement>('[data-kind-filter="waterfall"]')?.click();
    expect(el.querySelector<HTMLElement>('.aw-atlas-empty')?.hidden).toBe(false);

    // Removing a waypoint calls clearWaypoint.
    el.querySelector<HTMLButtonElement>('.aw-atlas-wp-rm')?.click();
    expect(clearWaypoint).toHaveBeenCalledWith(9);

    // Escape closes the sheet and returns focus to the toggle button.
    el.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'Escape', bubbles: true, cancelable: true }),
    );
    expect(sheet.hidden).toBe(true);
    expect(document.activeElement).toBe(toggleBtn);
  });

  it('virtualises 10,000 entries with 16 waypoints and stays inside the 1 ms ui.update budget', async () => {
    const entries = makeEntries(10_000);
    const waypoints = Array.from({ length: 16 }, (_, i) => ({
      id: i + 1,
      pos: { ts0: i + 1, s: 0, u: 0, h: 5 },
      label: `Waypoint ${i + 1}`,
    }));
    const { ui, panel } = mountFake({
      explore: true,
      setWaypoint: vi.fn(),
      clearWaypoint: vi.fn(),
      readViewSnapshot: (out) => {
        out.ts0 = 0;
        out.s = 0;
        out.u = 0;
        out.h = 2;
        out.yaw = 0;
        out.pitch = 0;
        out.fovRad = 1.2;
        return true;
      },
      initial: {
        ring: {
          name: 'great',
          ringClass: 'c',
          radiusM: R,
          circumferenceM: C,
          widthM: 50_000,
          totalSectors: 1_000_000,
          dayLengthS: 86_400,
          gravityG: 1,
        },
        address: { ring: 'great', overrides: {}, flags: [] },
        dayFraction: 0.25,
        timeScale: 1,
        mode: 'walk',
        survey: null,
        atlas: { ringKey: '1-dev:c:1', entries, waypoints, sectorsVisited: 412 },
      },
    });
    const el = panel('atlas');
    el.querySelector<HTMLButtonElement>('.aw-atlas-toggle')?.click();

    const rows = () =>
      [...el.querySelectorAll<HTMLButtonElement>('.aw-atlas-row')].filter(
        (b) => !b.closest<HTMLElement>('.aw-atlas-item')?.hidden,
      );
    expect(rows().length).toBeGreaterThan(0);
    expect(rows().length).toBeLessThan(32);
    // Top row is the newest entry (id 9999).
    const newest = must(entries[9999], 'newest entry');
    expect(rows()[0]?.querySelector('.aw-atlas-row-name')?.textContent).toBe(
      featureName(newest.kind, newest.nameSeed),
    );

    // Scrolling deep shifts the rendered slice without adding DOM nodes.
    const viewport = must(el.querySelector<HTMLElement>('.aw-atlas-viewport'), 'atlas viewport');
    viewport.scrollTop = 5_000 * 50;
    viewport.dispatchEvent(new Event('scroll'));
    expect(rows().length).toBeLessThan(32);
    expect(rows()[0]?.dataset.featureKey).not.toBe('156/2/9999');

    // Measure warm ui.update + flush with 10,000 entries and 16 waypoints active.
    const nextSnapshot = {
      ringKey: '1-dev:c:1',
      entries: [...entries],
      waypoints,
      sectorsVisited: 413,
    };
    let round = 0;
    const m = await measureBudget(
      () => {
        const r = round++;
        const snap = { ...nextSnapshot, entries: r % 2 === 0 ? entries : nextSnapshot.entries };
        ui.update({ atlas: snap, dayFraction: 0.25 + r * 0.001 });
        ui.flush();
      },
      { rounds: 5, warmups: 2, pauseMs: 25 },
    );
    console.log(
      `[ui atlas budget] 10,000 entries + 16 waypoints flush: raw=${m.ms.toFixed(3)} ms, norm=${m.normalisedMs.toFixed(3)} ms (runner ${m.runnerFactor.toFixed(2)}x)`,
    );
    // Real budget is 1 ms (FRAME_BUDGET_MS.ui); CI test asserts at 10x per AGENTS.md rule 9.
    expect(m.normalisedMs).toBeLessThan(10);
  });

  it('meets WCAG 2.2 AA contrast, target size and 200% text scaling across all explore panels', () => {
    const entries = makeEntries(4);
    const { root, panel } = mountFake({
      explore: true,
      setWaypoint: vi.fn(),
      clearWaypoint: vi.fn(),
      readViewSnapshot: (out) => {
        out.ts0 = 0;
        out.s = 0;
        out.u = 0;
        out.h = 0;
        out.yaw = 0;
        out.pitch = 0;
        out.fovRad = Math.PI / 2;
        return true;
      },
      initial: {
        ring: {
          name: 'r',
          ringClass: 'c',
          radiusM: R,
          circumferenceM: C,
          widthM: 50_000,
          totalSectors: 500,
          dayLengthS: 86_400,
          gravityG: 1,
        },
        address: { ring: 'r', overrides: {}, flags: [] },
        dayFraction: 0.5,
        timeScale: 1,
        mode: 'walk',
        survey: {
          kind: 'ground',
          sector: 'tavu-mirel',
          material: 2,
          distanceM: 180,
          feature: { ref: { i: 9, j: 0, id: 99 }, kind: 'peak', nameSeed: 77, discovered: false },
        },
        latestDiscovery: entries[0],
        atlas: {
          ringKey: '1-dev:c:1',
          entries,
          waypoints: [{ id: 1, pos: { ts0: 2, s: 0, u: 0, h: 0 }, label: 'North Ridge' }],
          sectorsVisited: 2,
        },
      },
    });
    const atlasEl = panel('atlas');
    atlasEl.querySelector<HTMLButtonElement>('.aw-atlas-toggle')?.click();

    const panels = [atlasEl, panel('survey-readout'), panel('discovery-toast'), panel('waypoints')];
    const white: Rgba = { r: 255, g: 255, b: 255, a: 1 };
    const black: Rgba = { r: 0, g: 0, b: 0, a: 1 };
    const seenIds = new Set<string>();

    for (const p of panels) {
      for (const withId of p.querySelectorAll<HTMLElement>('[id]')) {
        expect(seenIds.has(withId.id), `duplicate id ${withId.id}`).toBe(false);
        seenIds.add(withId.id);
      }
      for (const btn of p.querySelectorAll<HTMLButtonElement>('button')) {
        if (btn.closest('[hidden]')) continue;
        const name = (btn.getAttribute('aria-label') || btn.textContent || '').trim();
        expect(name.length, 'button accessible name').toBeGreaterThan(0);
        const rect = btn.getBoundingClientRect();
        expect(rect.width, `width of ${name}`).toBeGreaterThanOrEqual(24);
        expect(rect.height, `height of ${name}`).toBeGreaterThanOrEqual(24);
      }
      for (const node of p.querySelectorAll<HTMLElement>(
        '.aw-survey-feature-kind, .aw-survey-feature-name, .aw-survey-new, .aw-disc-kicker, .aw-disc-name, .aw-wp-label, .aw-wp-dist, .aw-atlas-row-name, .aw-atlas-row-meta, .aw-atlas-stat dt, .aw-atlas-stat dd',
      )) {
        if (node.closest('[hidden]')) continue;
        const fg = must(parseColor(getComputedStyle(node).color), `color for ${node.className}`);
        expect(
          contrast(fg, effectiveBg(node, white)),
          `white bg contrast ${node.className}`,
        ).toBeGreaterThanOrEqual(4.5);
        expect(
          contrast(fg, effectiveBg(node, black)),
          `black bg contrast ${node.className}`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }

    // Readable at 200% text scale without collapsing virtual row height.
    const host = must(root.querySelector<HTMLElement>('.aw-ui'), 'ui host');
    host.style.setProperty('--aw-scale', '2');
    atlasEl.querySelector<HTMLButtonElement>('.aw-atlas-toggle')?.click();
    atlasEl.querySelector<HTMLButtonElement>('.aw-atlas-toggle')?.click();
    const firstItem = must(
      atlasEl.querySelector<HTMLElement>('.aw-atlas-item:not([hidden])'),
      'first atlas item',
    );
    expect(firstItem.getBoundingClientRect().height).toBeGreaterThanOrEqual(85);
  });

  it('does not toggle on Tab while a modal dialog is open, handles malformed refs, and ignores events/renders after destroy', () => {
    const exitPointerLock = vi.fn();
    const { ui, panel } = mountFake({
      explore: true,
      setWaypoint: vi.fn(),
      clearWaypoint: vi.fn(),
      exitPointerLock,
      initial: {
        ring: {
          name: 'r',
          ringClass: 'c',
          radiusM: R,
          circumferenceM: C,
          widthM: 50_000,
          dayLengthS: 86_400,
          gravityG: 1,
        },
        address: { ring: 'r', overrides: {}, flags: [] },
        dayFraction: 0.5,
        timeScale: 1,
        mode: 'walk',
        survey: null,
        atlas: {
          ringKey: '1-dev:c:1',
          entries: [
            {
              ref: { i: Number.NaN, j: 0, id: 1 },
              kind: 'peak',
              nameSeed: 12,
              pos: { ts0: 1, s: 0, u: 0, h: 10 },
              atMs: 100,
              how: 'arrived',
            },
          ],
          waypoints: [],
          sectorsVisited: 1,
        },
      },
    });
    const el = panel('atlas');
    const sheet = must(el.querySelector<HTMLElement>('.aw-atlas-sheet'), 'atlas sheet');

    // Tab and Escape must not toggle or close the atlas while an open <dialog> is active.
    const dlg = document.createElement('dialog');
    dlg.setAttribute('open', '');
    document.body.append(dlg);
    try {
      document.dispatchEvent(
        new KeyboardEvent('keydown', { code: 'Tab', bubbles: true, cancelable: true }),
      );
      expect(sheet.hidden).toBe(true);
      expect(exitPointerLock).not.toHaveBeenCalled();

      el.querySelector<HTMLButtonElement>('.aw-atlas-toggle')?.click();
      expect(sheet.hidden).toBe(false);
      document.dispatchEvent(
        new KeyboardEvent('keydown', { code: 'Escape', bubbles: true, cancelable: true }),
      );
      el.dispatchEvent(
        new KeyboardEvent('keydown', { code: 'Escape', bubbles: true, cancelable: true }),
      );
      expect(sheet.hidden).toBe(false);
    } finally {
      dlg.remove();
    }

    // Reopen cleanly from closed state before malformed-ref & live-focus checks.
    el.querySelector<HTMLButtonElement>('.aw-atlas-toggle')?.click();
    expect(sheet.hidden).toBe(true);

    // Opening with a malformed ref renders cleanly without throwing.
    el.querySelector<HTMLButtonElement>('.aw-atlas-toggle')?.click();
    expect(sheet.hidden).toBe(false);
    expect(el.querySelector<HTMLButtonElement>('.aw-atlas-row')?.dataset.featureKey).toBe(
      'NaN/0/1',
    );

    // Focus stays on the same discovery row across live atlas updates and degrades safely on empty.
    const initialRow = must(el.querySelector<HTMLButtonElement>('.aw-atlas-row'), 'initial row');
    initialRow.focus();
    expect(document.activeElement).toBe(initialRow);
    const newerEntry = {
      ref: { i: 2, j: 0, id: 99 },
      kind: 'vista' as const,
      nameSeed: 99,
      pos: { ts0: 2, s: 0, u: 0, h: 10 },
      atMs: 500,
      how: 'arrived' as const,
    };
    ui.update({
      atlas: {
        ringKey: '1-dev:c:1',
        entries: [
          newerEntry,
          {
            ref: { i: Number.NaN, j: 0, id: 1 },
            kind: 'peak',
            nameSeed: 12,
            pos: { ts0: 1, s: 0, u: 0, h: 10 },
            atMs: 100,
            how: 'arrived',
          },
        ],
        waypoints: [
          { id: 1, pos: { ts0: 1, s: 0, u: 0, h: 10 }, label: 'First WP' },
          { id: 2, pos: { ts0: 2, s: 0, u: 0, h: 10 }, label: 'Second WP' },
        ],
        sectorsVisited: 2,
      },
    });
    ui.flush();
    expect((document.activeElement as HTMLButtonElement | null)?.dataset.featureKey).toBe(
      'NaN/0/1',
    );

    // Deleting a focused waypoint preserves focus on the remaining Remove button, then close button.
    const wpRms = el.querySelectorAll<HTMLButtonElement>('.aw-atlas-wp-rm');
    expect(wpRms).toHaveLength(2);
    wpRms[0]?.focus();
    ui.update({
      atlas: {
        ringKey: '1-dev:c:1',
        entries: [newerEntry],
        waypoints: [{ id: 2, pos: { ts0: 2, s: 0, u: 0, h: 10 }, label: 'Second WP' }],
        sectorsVisited: 2,
      },
    });
    ui.flush();
    const nextWpRm = el.querySelector<HTMLButtonElement>('.aw-atlas-wp-rm');
    expect(nextWpRm).not.toBeNull();
    expect(document.activeElement).toBe(nextWpRm);
    ui.update({
      atlas: {
        ringKey: '1-dev:c:1',
        entries: [newerEntry],
        waypoints: [],
        sectorsVisited: 2,
      },
    });
    ui.flush();
    expect(el.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(document.body);

    // After destroy, Escape on el and subsequent Tab/render calls are ignored.
    const callsBeforeDestroy = exitPointerLock.mock.calls.length;
    ui.destroy();
    const beforeHidden = sheet.hidden;
    el.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'Escape', bubbles: true, cancelable: true }),
    );
    document.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'Tab', bubbles: true, cancelable: true }),
    );
    expect(sheet.hidden).toBe(beforeHidden);
    expect(exitPointerLock).toHaveBeenCalledTimes(callsBeforeDestroy);
  });

  it('guards Tab/Escape against Clean View, defaultPrevented, activeElement editable focus, and post-destroy clicks (#1054)', () => {
    const exitPointerLock = vi.fn();
    const setWaypoint = vi.fn();
    const clearWaypoint = vi.fn();
    const entry: AtlasEntry = {
      ref: { i: 1, j: 0, id: 1 },
      kind: 'peak',
      nameSeed: 11,
      pos: { ts0: 1, s: 0, u: 0, h: 10 },
      atMs: 100,
      how: 'surveyed',
    };
    const { ui, panel, root } = mountFake({
      explore: true,
      exitPointerLock,
      setWaypoint,
      clearWaypoint,
      initial: {
        ring: {
          name: 'great',
          ringClass: 'c',
          radiusM: R,
          circumferenceM: C,
          widthM: 50_000,
          totalSectors: 1_000,
          dayLengthS: 86_400,
          gravityG: 1,
        },
        address: { ring: 'great', overrides: {}, flags: [] },
        dayFraction: 0.25,
        timeScale: 1,
        mode: 'walk',
        survey: null,
        atlas: {
          ringKey: '1-dev:c:1',
          entries: [entry],
          waypoints: [{ id: 5, pos: entry.pos, label: 'Camp' }],
          sectorsVisited: 1,
        },
      },
    });
    const el = panel('atlas');
    const sheet = must(el.querySelector<HTMLElement>('.aw-atlas-sheet'), 'atlas sheet');
    const host = must(root.querySelector<HTMLElement>('.aw-ui'), 'aw-ui');

    // Tab in Clean View (.aw-ui.aw-clean and html.aw-clean) must not open Atlas or release pointer lock.
    host.classList.add('aw-clean');
    const cleanTab = new KeyboardEvent('keydown', { code: 'Tab', bubbles: true, cancelable: true });
    document.dispatchEvent(cleanTab);
    expect(cleanTab.defaultPrevented).toBe(false);
    expect(sheet.hidden).toBe(true);
    expect(exitPointerLock).not.toHaveBeenCalled();
    host.classList.remove('aw-clean');

    document.documentElement.classList.add('aw-clean');
    try {
      const htmlCleanTab = new KeyboardEvent('keydown', {
        code: 'Tab',
        bubbles: true,
        cancelable: true,
      });
      document.dispatchEvent(htmlCleanTab);
      expect(htmlCleanTab.defaultPrevented).toBe(false);
      expect(sheet.hidden).toBe(true);
    } finally {
      document.documentElement.classList.remove('aw-clean');
    }

    // Tab when an editable input has activeElement focus (even if dispatched on document) is ignored.
    const input = document.createElement('input');
    document.body.append(input);
    input.focus();
    try {
      const inputTab = new KeyboardEvent('keydown', {
        code: 'Tab',
        bubbles: true,
        cancelable: true,
      });
      document.dispatchEvent(inputTab);
      expect(inputTab.defaultPrevented).toBe(false);
      expect(sheet.hidden).toBe(true);
    } finally {
      input.remove();
    }

    // Already-defaultPrevented Tab/Escape events are ignored.
    const prevTab = new KeyboardEvent('keydown', { code: 'Tab', bubbles: true, cancelable: true });
    prevTab.preventDefault();
    document.dispatchEvent(prevTab);
    expect(sheet.hidden).toBe(true);

    // Open sheet, capture row & remove buttons, destroy, then click -> must not invoke callbacks.
    document.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'Tab', bubbles: true, cancelable: true }),
    );
    expect(sheet.hidden).toBe(false);
    const prevEsc = new KeyboardEvent('keydown', {
      code: 'Escape',
      bubbles: true,
      cancelable: true,
    });
    prevEsc.preventDefault();
    el.dispatchEvent(prevEsc);
    expect(sheet.hidden).toBe(false);

    const rowBtn = must(el.querySelector<HTMLButtonElement>('.aw-atlas-row'), 'atlas row');
    // Regression (#1294): `.aw-ui button.aw-atlas-row` beats base `.aw-ui button` specificity.
    const rowStyle = getComputedStyle(rowBtn);
    expect(rowStyle.borderTopColor).toBe('rgba(0, 0, 0, 0)');
    expect(rowStyle.backgroundColor).toBe('rgba(255, 255, 255, 0.04)');
    const rmBtn = must(el.querySelector<HTMLButtonElement>('.aw-atlas-wp-rm'), 'wp remove');
    ui.destroy();
    rowBtn.click();
    rmBtn.click();
    expect(setWaypoint).not.toHaveBeenCalled();
    expect(clearWaypoint).not.toHaveBeenCalled();
  });

  it('toggles cleanly via KeyJ and ignores Tab while pointer lock is active', () => {
    let locked = true;
    const exitPointerLock = vi.fn(() => {
      locked = false;
    });
    const { panel } = mountFake({
      explore: true,
      isPointerLocked: () => locked,
      exitPointerLock,
    });
    const el = panel('atlas');
    const sheet = must(el.querySelector<HTMLElement>('.aw-atlas-sheet'), 'atlas sheet');
    expect(sheet.hidden).toBe(true);

    // While pointer-locked, Tab belongs to cursor release and must NOT pop open Atlas.
    const lockedTab = new KeyboardEvent('keydown', {
      code: 'Tab',
      bubbles: true,
      cancelable: true,
    });
    document.dispatchEvent(lockedTab);
    expect(lockedTab.defaultPrevented).toBe(false);
    expect(sheet.hidden).toBe(true);
    expect(exitPointerLock).not.toHaveBeenCalled();

    // KeyJ opens Atlas directly and releases pointer lock cleanly.
    const openJ = new KeyboardEvent('keydown', {
      code: 'KeyJ',
      bubbles: true,
      cancelable: true,
    });
    document.dispatchEvent(openJ);
    expect(openJ.defaultPrevented).toBe(true);
    expect(sheet.hidden).toBe(false);
    expect(exitPointerLock).toHaveBeenCalledTimes(1);

    // KeyJ inside Atlas toggles it closed again.
    const closeJ = new KeyboardEvent('keydown', {
      code: 'KeyJ',
      bubbles: true,
      cancelable: true,
    });
    el.dispatchEvent(closeJ);
    expect(closeJ.defaultPrevented).toBe(true);
    expect(sheet.hidden).toBe(true);

    // Once pointer lock is free, Tab outside overlay still toggles Atlas as before.
    const unlockedTab = new KeyboardEvent('keydown', {
      code: 'Tab',
      bubbles: true,
      cancelable: true,
    });
    document.dispatchEvent(unlockedTab);
    expect(unlockedTab.defaultPrevented).toBe(true);
    expect(sheet.hidden).toBe(false);
  });
});
