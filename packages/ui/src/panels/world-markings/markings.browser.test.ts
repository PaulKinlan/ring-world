import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { discoverPanels, mountUi } from '../../mount.ts';
import type { UiApi, UiState } from '../../types.ts';
import {
  UI_MARKING_PIGMENTS,
  UI_MARKING_STAMPS,
  WORLD_MARKINGS_ACTION_EVENT,
  WORLD_MARKINGS_EVENT,
  type WorldMarkingsActionDetail,
  type WorldMarkingsPanelDetail,
} from './types.ts';

function srgbToLinear(c: number): number {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance(rgb: [number, number, number]): number {
  return (
    0.2126 * srgbToLinear(rgb[0]) + 0.7152 * srgbToLinear(rgb[1]) + 0.0722 * srgbToLinear(rgb[2])
  );
}

function parseRgba(css: string): [number, number, number, number] {
  const m = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+))?\s*\)/.exec(css);
  if (!m) return [0, 0, 0, 1];
  return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
}

function compositeOver(
  fg: [number, number, number, number],
  bg: [number, number, number],
): [number, number, number] {
  const a = Math.min(1, Math.max(0, fg[3]));
  return [fg[0] * a + bg[0] * (1 - a), fg[1] * a + bg[1] * (1 - a), fg[2] * a + bg[2] * (1 - a)];
}

function contrastOverWhite(fgCss: string, bgCss: string, surfaceBgCss?: string): number {
  const baseBg: [number, number, number] = surfaceBgCss
    ? compositeOver(parseRgba(surfaceBgCss), [255, 255, 255])
    : [255, 255, 255];
  const resolvedBg = compositeOver(parseRgba(bgCss), baseBg);
  const resolvedFg = compositeOver(parseRgba(fgCss), resolvedBg);
  const l1 = relativeLuminance(resolvedFg);
  const l2 = relativeLuminance(resolvedBg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function makeState(): UiState {
  return {
    ring: {
      name: 'amber-reach',
      ringClass: 'ringlet',
      radiusM: 20_860,
      circumferenceM: 131_072,
      widthM: 8000,
      dayLengthS: 1440,
      gravityG: 1,
    },
    address: {
      ring: 'amber-reach',
      overrides: {},
      flags: ['world-markings'],
    },
    dayFraction: 0.35,
    timeScale: 1,
    mode: 'walk',
    survey: null,
  };
}

let cleanupRoot: HTMLElement | null = null;
let cleanupHandle: { destroy(): void } | null = null;

afterEach(() => {
  cleanupHandle?.destroy();
  cleanupHandle = null;
  cleanupRoot?.remove();
  cleanupRoot = null;
});

function mountTestUi(): {
  root: HTMLElement;
  exitLockCount: { count: number };
  releaseInputCount: { count: number };
} {
  const root = document.createElement('div');
  root.style.position = 'fixed';
  root.style.inset = '0';
  root.style.width = '1280px';
  root.style.height = '720px';
  document.body.append(root);
  cleanupRoot = root;

  const exitLockCount = { count: 0 };
  const releaseInputCount = { count: 0 };

  const api: UiApi = {
    presets: [{ id: 'ringlet', name: 'Ringlet' }],
    initial: makeState(),
    dev: false,
    setTimeScale() {},
    setTimeOfDay() {},
    setMode() {},
    exitPointerLock() {
      exitLockCount.count++;
    },
    releaseGameInput() {
      releaseInputCount.count++;
    },
  };

  const panel = discoverPanels().find((p) => p.id === 'world-markings');
  expect(panel).toBeDefined();
  cleanupHandle = mountUi(root, api, { panels: panel ? [panel] : [] });
  return { root, exitLockCount, releaseInputCount };
}

function dispatchMarkings(detail: WorldMarkingsPanelDetail): void {
  document.dispatchEvent(new CustomEvent(WORLD_MARKINGS_EVENT, { detail }));
}

describe('ui/panels/world-markings (Chromium)', () => {
  it('stays completely dormant with zero mounted DOM until activated via WORLD_MARKINGS_EVENT and emits ready handshake on mount', () => {
    const seen: WorldMarkingsActionDetail[] = [];
    const onReady = (e: Event) => {
      seen.push((e as CustomEvent<WorldMarkingsActionDetail>).detail);
    };
    document.addEventListener(WORLD_MARKINGS_ACTION_EVENT, onReady);
    try {
      const { root } = mountTestUi();
      const panelEl = root.querySelector<HTMLElement>('.aw-p-world-markings');
      expect(panelEl).not.toBeNull();
      expect(panelEl?.hidden).toBe(true);
      expect(panelEl?.childElementCount).toBe(0);
      expect(root.querySelector('.aw-markings-dialog')).toBeNull();
      expect(seen).toEqual([{ type: 'ready' }]);
    } finally {
      document.removeEventListener(WORLD_MARKINGS_ACTION_EVENT, onReady);
    }
  });

  it('opens an accessible Stamp & Stencil <dialog> with 16 motifs, 6 mineral pigments, WCAG 2.2 AA contrast, and zero free-text inputs', () => {
    const { root, exitLockCount, releaseInputCount } = mountTestUi();
    const actions: WorldMarkingsActionDetail[] = [];
    const onAction = (e: Event) => {
      actions.push((e as CustomEvent<WorldMarkingsActionDetail>).detail);
    };
    document.addEventListener(WORLD_MARKINGS_ACTION_EVENT, onAction);

    try {
      dispatchMarkings({
        active: true,
        counts: { ringCount: 3, maxRing: 256, cellCount: 2, maxCell: 32, nearbyCount: 1 },
        canEraseNearest: true,
        nearestLabel: 'Handprint (Ochre)',
      });

      const panelEl = root.querySelector<HTMLElement>('.aw-p-world-markings');
      expect(panelEl?.hidden).toBe(false);

      const openBtn = root.querySelector<HTMLButtonElement>('.aw-markings-open-btn');
      expect(openBtn).not.toBeNull();
      expect(openBtn?.getAttribute('aria-keyshortcuts')).toBe('x');
      expect(openBtn?.textContent).toContain('3');

      openBtn?.focus();
      openBtn?.click();

      const dialog = root.querySelector<HTMLDialogElement>('.aw-markings-dialog');
      expect(dialog).not.toBeNull();
      if (!dialog) return;
      expect(dialog.parentElement?.classList.contains('aw-ui')).toBe(true);
      expect(getComputedStyle(dialog).pointerEvents).toBe('auto');
      expect(dialog.open).toBe(true);
      expect(exitLockCount.count).toBe(1);
      expect(releaseInputCount.count).toBe(1);

      // Zero free-text inputs anywhere (MP2 zero-moderation v1 guarantee).
      expect(
        dialog.querySelectorAll('input[type="text"], input[type="search"], textarea').length,
      ).toBe(0);

      // All 16 stamps (8 Explorer Marks + 8 Builders' Script Glyphs) + 6 mineral pigments rendered with rich aria-labels.
      const stampBtns = [...dialog.querySelectorAll<HTMLButtonElement>('.aw-markings-stamp-btn')];
      expect(stampBtns).toHaveLength(UI_MARKING_STAMPS.length);
      for (const btn of stampBtns) {
        const label = btn.getAttribute('aria-label') ?? '';
        expect(label.trim().length).toBeGreaterThan(8);
        expect(btn.tabIndex).toBeGreaterThanOrEqual(0);
      }

      const pigmentBtns = [
        ...dialog.querySelectorAll<HTMLButtonElement>('.aw-markings-pigment-btn'),
      ];
      expect(pigmentBtns).toHaveLength(UI_MARKING_PIGMENTS.length);
      for (const btn of pigmentBtns) {
        const label = btn.getAttribute('aria-label') ?? '';
        expect(label.trim().length).toBeGreaterThan(10);
        // Never rely on color alone: visible text label + finish tag must exist inside button.
        expect(btn.textContent?.trim().length).toBeGreaterThan(4);
      }

      // Verify prefers-reduced-motion and forced-colors rules exist in panel stylesheet.
      const panelStyle = panelEl?.querySelector('style')?.sheet;
      expect(panelStyle).toBeTruthy();
      const mediaRules = [...(panelStyle?.cssRules ?? [])].filter(
        (r): r is CSSMediaRule => r instanceof CSSMediaRule,
      );
      expect(mediaRules.some((r) => r.conditionText.includes('prefers-reduced-motion'))).toBe(true);
      expect(mediaRules.some((r) => r.conditionText.includes('forced-colors'))).toBe(true);

      // Verify WCAG 2.2 AA contrast (>= 4.5:1) over worst-case white backdrop.
      const dialogBg = getComputedStyle(dialog).backgroundColor;
      const titleEl = dialog.querySelector<HTMLElement>('.aw-markings-title');
      const summaryEl = dialog.querySelector<HTMLElement>('.aw-markings-summary');
      const stampBtn = stampBtns[0];
      const pigmentBtn = pigmentBtns[2]; // charcoal swatch button text must remain >= 4.5:1
      const submitBtn = dialog.querySelector<HTMLButtonElement>('button[data-action="stamp"]');
      expect(titleEl && summaryEl && stampBtn && pigmentBtn && submitBtn).toBeTruthy();
      if (!titleEl || !summaryEl || !stampBtn || !pigmentBtn || !submitBtn) return;

      // .aw-ui button must NOT override opaque #141a28 / #2b261d / #362a16 composer surfaces (#1264).
      const unselectedStampBtn = stampBtns.find((b) => b.getAttribute('aria-pressed') === 'false');
      const pressedStampBtn = stampBtns.find((b) => b.getAttribute('aria-pressed') === 'true');
      expect(unselectedStampBtn && pressedStampBtn).toBeTruthy();
      if (unselectedStampBtn && pressedStampBtn) {
        expect(getComputedStyle(unselectedStampBtn).backgroundColor).toBe('rgb(20, 26, 40)');
        expect(getComputedStyle(pressedStampBtn).backgroundColor).toBe('rgb(43, 38, 29)');
      }
      expect(getComputedStyle(pigmentBtn).backgroundColor).toBe('rgb(20, 26, 40)');
      expect(getComputedStyle(submitBtn).backgroundColor).toBe('rgb(54, 42, 22)');

      expect(contrastOverWhite(getComputedStyle(titleEl).color, dialogBg)).toBeGreaterThanOrEqual(
        4.5,
      );
      expect(
        contrastOverWhite(
          getComputedStyle(summaryEl).color,
          getComputedStyle(summaryEl).backgroundColor,
          dialogBg,
        ),
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastOverWhite(
          getComputedStyle(stampBtn).color,
          getComputedStyle(stampBtn).backgroundColor,
          dialogBg,
        ),
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastOverWhite(
          getComputedStyle(pigmentBtn).color,
          getComputedStyle(pigmentBtn).backgroundColor,
          dialogBg,
        ),
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastOverWhite(
          getComputedStyle(submitBtn).color,
          getComputedStyle(submitBtn).backgroundColor,
          dialogBg,
        ),
      ).toBeGreaterThanOrEqual(4.5);

      // Select Builders' Script glyph, Spore Ink pigment, 0.90 m radius, +45° roll, then Stamp & Erase.
      dialog
        .querySelector<HTMLButtonElement>('.aw-markings-stamp-btn[data-stamp-id="glyph-star"]')
        ?.click();
      dialog
        .querySelector<HTMLButtonElement>('.aw-markings-pigment-btn[data-pigment-id="spore-ink"]')
        ?.click();
      const sizeSlider = dialog.querySelector<HTMLInputElement>('input[type="range"]');
      expect(sizeSlider).not.toBeNull();
      if (sizeSlider) {
        sizeSlider.value = '0.9';
        sizeSlider.dispatchEvent(new Event('input'));
      }
      dialog.querySelector<HTMLButtonElement>('.aw-markings-roll-btn[data-roll="45"]')?.click();

      expect(summaryEl.textContent).toContain('Star · Spore Ink (Cave glow) · 0.90 m · +45°');

      submitBtn.click();
      dialog.querySelector<HTMLButtonElement>('button[data-action="erase-nearest"]')?.click();

      expect(actions).toEqual([
        {
          type: 'stamp',
          stampId: 'glyph-star',
          pigment: 'spore-ink',
          radiusM: 0.9,
          rollDeg: 45,
        },
        {
          type: 'eraseNearest',
        },
      ]);

      // Toggle nonce closes an open dialog and restores focus; another toggle opens it again.
      dispatchMarkings({ active: true, toggleDialogNonce: 1 });
      expect(dialog.open).toBe(false);
      expect(document.activeElement).toBe(openBtn);

      dispatchMarkings({ active: true, toggleDialogNonce: 2 });
      expect(dialog.open).toBe(true);

      // Escape keydown from a focused button inside the dialog closes it before `.aw-ui` swallows Escape.
      submitBtn.focus();
      submitBtn.dispatchEvent(
        new KeyboardEvent('keydown', { code: 'Escape', bubbles: true, cancelable: true }),
      );
      expect(dialog.open).toBe(false);
      expect(document.activeElement).toBe(openBtn);

      // Re-open via toggle nonce and also verify native `cancel` event restores focus.
      dispatchMarkings({ active: true, toggleDialogNonce: 3 });
      expect(dialog.open).toBe(true);
      dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
      expect(dialog.open).toBe(false);
      expect(document.activeElement).toBe(openBtn);

      // Deactivating hides the panel again.
      dispatchMarkings({ active: false });
      expect(panelEl?.hidden).toBe(true);
    } finally {
      document.removeEventListener(WORLD_MARKINGS_ACTION_EVENT, onAction);
    }
  });

  it('meets < 0.2 ms update budget (10x CI guard) and incurs zero layout shift (CLS = 0)', async () => {
    const { root } = mountTestUi();
    dispatchMarkings({
      active: true,
      counts: { ringCount: 1, maxRing: 256, cellCount: 1, maxCell: 32, nearbyCount: 1 },
      canEraseNearest: true,
      statusMessage: { kind: 'info', text: 'Marked rock face', nonce: 1 },
    });
    const panelEl = root.querySelector<HTMLElement>('.aw-p-world-markings') as HTMLElement;
    const before = panelEl.getBoundingClientRect();

    const N = 200;
    const m = await measureBudget(
      () => {
        for (let i = 0; i < N; i++) {
          dispatchMarkings({
            active: true,
            counts: { ringCount: 12, maxRing: 256, cellCount: 4, maxCell: 32, nearbyCount: 2 },
            canEraseNearest: true,
            statusMessage: { kind: 'info', text: 'Marked rock face', nonce: 1 },
          });
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 25 },
    );
    const rawMs = m.ms / N;
    const normMs = m.normalisedMs / N;
    const after = panelEl.getBoundingClientRect();

    console.log(
      `[world-markings-ui] panelUpdate: raw=${rawMs.toFixed(4)} ms, norm=${normMs.toFixed(4)} ms (runner ${m.runnerFactor.toFixed(2)}x, budget 0.200 ms)`,
    );
    // Real budget: < 0.2 ms; CI guard at 10x = 2.0 ms per AGENTS.md rule 9.
    expect(normMs).toBeLessThan(2.0);
    // Zero layout shift (CLS = 0) across steady-state updates.
    expect(after.x).toBe(before.x);
    expect(after.y).toBe(before.y);
    expect(after.width).toBe(before.width);
    expect(after.height).toBe(before.height);
  });
});
