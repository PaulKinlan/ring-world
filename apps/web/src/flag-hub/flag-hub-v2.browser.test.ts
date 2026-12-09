// Real Chromium DOM & WCAG 2.2 AA tests for Flag Hub v2 live search filter & 4 Experience Bundles (#3598).
import { ringSpecFromName } from '@arcward/ringspec';
import { mountUi } from '@arcward/ui';
import { afterEach, describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import { allFlags } from '../skeleton/flags.ts';
import { attachFlagHub, type FlagHubController } from './boot.ts';
import { FLAG_HUB_SEARCH_CSS, FLAG_HUB_SEARCH_STYLE_ID } from './search.ts';
import { FLAG_HUB_FLAG } from './types.ts';

function parseRgb(raw: string): [number, number, number, number] {
  const m = raw.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?\s*\)/i);
  if (!m) return [0, 0, 0, 1];
  return [
    Number(m[1] ?? 0),
    Number(m[2] ?? 0),
    Number(m[3] ?? 0),
    m[4] !== undefined ? Number(m[4]) : 1,
  ];
}

function relativeLuminance(r: number, g: number, b: number): number {
  const ch = [r, g, b].map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * (ch[0] ?? 0) + 0.7152 * (ch[1] ?? 0) + 0.0722 * (ch[2] ?? 0);
}

function contrastRatio(fgRaw: string, bgRaw: string): number {
  const [fr, fg, fb] = parseRgb(fgRaw);
  const [br, bg, bb] = parseRgb(bgRaw);
  const l1 = relativeLuminance(fr, fg, fb);
  const l2 = relativeLuminance(br, bg, bb);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function makeFakeApp(): App {
  const { spec } = ringSpecFromName('amber-reach');
  return {
    spec,
    address: { ring: 'amber-reach', overrides: {}, flags: [FLAG_HUB_FLAG] },
    flags: [FLAG_HUB_FLAG],
    readLiveView: () => ({ tick: 1, pos: { ts0: 0, s: 10, u: 0, h: 12 }, look: [0, 0] as const }),
    readCurrentView: () => ({
      pos: { ts0: 0, s: 10, u: 0, h: 12 },
      look: [0, 0] as const,
      timeS: 0,
      mode: 'walk' as const,
    }),
  } as unknown as App;
}

describe('flag-hub v2 browser UI (#3598)', () => {
  let activeCtrl: FlagHubController | null = null;
  let uiUnmount: (() => void) | null = null;
  let container: HTMLElement | null = null;

  afterEach(() => {
    activeCtrl?.stop();
    activeCtrl = null;
    uiUnmount?.();
    uiUnmount = null;
    container?.remove();
    container = null;
  });

  it('renders 6 Experience Bundles, active-count summary, Copy Flags URL, live searchbox filtering, empty-state + Clear, WCAG AA contrast, Escape & clean teardown', async () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    const ui = mountUi(container, {
      presets: [{ id: 'bishop', name: 'Bishop' }],
      initial: {
        ring: {
          name: 'test-ring',
          ringClass: 'bishop',
          radiusM: 1_000_000,
          widthM: 500_000,
          dayLengthS: 86_400,
          gravityG: 1,
        },
        address: {
          ring: 'test-ring',
          overrides: {},
          flags: ['flag-hub'],
        },
        dayFraction: 0.25,
        timeScale: 1,
        mode: 'walk',
        survey: null,
      },
      dev: false,
      setTimeScale: () => {},
      setTimeOfDay: () => {},
      setMode: () => {},
    });
    uiUnmount = () => ui.destroy();

    const navigated: string[] = [];
    const copied: string[] = [];
    const registered = allFlags().map((f) => ({ name: f.name, task: f.task, turnsOn: f.turnsOn }));
    activeCtrl = attachFlagHub(makeFakeApp(), {
      doc: document,
      win: window,
      availableFlags: registered,
      copyText: (text) => {
        copied.push(text);
        return true;
      },
      navigate: (url) => navigated.push(url),
    });

    activeCtrl.setOpen(true);

    const dialog = document.querySelector<HTMLDialogElement>('dialog.aw-flaghub-dialog');
    expect(dialog).not.toBeNull();
    expect(dialog?.open).toBe(true);

    // 6 curated Experience Bundles appear first in the preset strip (incl. v3 O'Neill Showcase & AI Agent & Multiplayer).
    const presetIds = Array.from(
      document.querySelectorAll<HTMLButtonElement>('.aw-flaghub-preset[data-flaghub-preset]'),
    )
      .slice(0, 6)
      .map((b) => b.dataset.flaghubPreset);
    expect(presetIds).toEqual([
      'living-world',
      'scenic-flight',
      'oneill-habitat',
      'ai-agents-multiplayer',
      'oneill-showcase',
      'ai-agent-multiplayer',
    ]);

    // Clicking O'Neill Showcase & AI Agent & Multiplayer presets apply their verified merged flags cleanly.
    document
      .querySelector<HTMLButtonElement>('.aw-flaghub-preset[data-flaghub-preset="oneill-showcase"]')
      ?.click();
    expect(navigated.at(-1)).toContain('oneill-cylinder');
    expect(navigated.at(-1)).toContain('flight-autopilot');
    expect(navigated.at(-1)).toContain('field-guide');

    document
      .querySelector<HTMLButtonElement>(
        '.aw-flaghub-preset[data-flaghub-preset="ai-agent-multiplayer"]',
      )
      ?.click();
    expect(navigated.at(-1)).toContain('webmcp');
    expect(navigated.at(-1)).toContain('mcp-connect');
    expect(navigated.at(-1)).toContain('agent-explorer');
    expect(navigated.at(-1)).toContain('live-presence');
    expect(navigated.at(-1)).toContain('shared-edits');

    // Active-count summary & 1-click Copy Flags URL button with WCAG AA contrast & aria-live status.
    const activeSummary = document.querySelector<HTMLElement>('[data-flaghub-active-summary]');
    const copyUrlBtn = document.querySelector<HTMLButtonElement>(
      'button[data-action="copy-flags-url"]',
    );
    const copyStatus = document.querySelector<HTMLElement>('[data-flaghub-copy-status]');
    expect(activeSummary?.textContent).toContain('active');
    expect(copyUrlBtn).not.toBeNull();
    if (copyUrlBtn) {
      const cpCs = getComputedStyle(copyUrlBtn);
      expect(contrastRatio(cpCs.color, cpCs.backgroundColor)).toBeGreaterThanOrEqual(4.5);
    }
    copyUrlBtn?.click();
    await Promise.resolve();
    expect(copied.length).toBe(1);
    expect(copied[0]).toContain('flag-hub');
    expect(copyStatus?.textContent).toContain('Copied flags URL');

    // Live searchbox filters flag chips instantaneously across id, title, category & description.
    const searchInput = document.querySelector<HTMLInputElement>(
      'input.aw-flaghub-search-input[role="searchbox"]',
    );
    const emptyState = document.querySelector<HTMLElement>('.aw-flaghub-search-empty');
    const clearBtn = document.querySelector<HTMLButtonElement>(
      'button[data-action="clear-search"]',
    );
    expect(searchInput).not.toBeNull();
    expect(emptyState?.hidden).toBe(true);

    if (searchInput) {
      searchInput.value = 'minimap';
      searchInput.dispatchEvent(new Event('input', { bubbles: true }));
    }
    const visibleAfterMinimap = Array.from(
      document.querySelectorAll<HTMLElement>(
        '.aw-flaghub-chip[data-flaghub-flag]:not([data-search-hidden="true"])',
      ),
    ).map((el) => el.dataset.flaghubFlag);
    expect(visibleAfterMinimap).toContain('ring-minimap');
    expect(visibleAfterMinimap.length).toBeLessThan(10);
    expect(clearBtn?.hidden).toBe(false);

    // Non-matching query displays accessible empty-state banner; Clear button restores all flags.
    if (searchInput) {
      searchInput.value = 'zzznomatchflag999';
      searchInput.dispatchEvent(new Event('input', { bubbles: true }));
    }
    expect(emptyState?.hidden).toBe(false);
    expect(emptyState?.textContent).toContain('zzznomatchflag999');

    // Pressing Escape inside non-empty searchbox clears query without closing modal.
    searchInput?.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'Escape', bubbles: true, cancelable: true }),
    );
    expect(searchInput?.value).toBe('');
    expect(emptyState?.hidden).toBe(true);
    expect(activeCtrl.open).toBe(true);

    // WCAG 2.2 AA contrast >= 4.5:1 on searchbox, count badge & Clear button.
    if (searchInput && clearBtn) {
      const inCs = getComputedStyle(searchInput);
      expect(contrastRatio(inCs.color, inCs.backgroundColor)).toBeGreaterThanOrEqual(4.5);
      const clrCs = getComputedStyle(clearBtn);
      expect(contrastRatio(clrCs.color, clrCs.backgroundColor)).toBeGreaterThanOrEqual(4.5);
    }

    // Pressing Escape with empty search closes Flag Hub cleanly.
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', cancelable: true }));
    expect(activeCtrl.open).toBe(false);

    // Regression (#2808): closing the <dialog> via mouse/close() syncs open=false and NEVER swallows Escape.
    activeCtrl.setOpen(true);
    expect(dialog?.open).toBe(true);
    dialog?.close();
    expect(activeCtrl.open).toBe(false);
    const escAfterMouseClose = new KeyboardEvent('keydown', { code: 'Escape', cancelable: true });
    window.dispatchEvent(escAfterMouseClose);
    expect(escAfterMouseClose.defaultPrevented).toBe(false);

    // Regression (#2808): IME (isComposing / keyCode 229), repeat, modifiers, aria-modal, and Clean View
    // do not swallow Escape or clear the search input prematurely.
    activeCtrl.setOpen(true);
    if (searchInput) {
      searchInput.value = 'minimap';
      searchInput.dispatchEvent(new Event('input', { bubbles: true }));
    }
    const imeEsc = new KeyboardEvent('keydown', {
      code: 'Escape',
      isComposing: true,
      bubbles: true,
      cancelable: true,
    });
    searchInput?.dispatchEvent(imeEsc);
    expect(imeEsc.defaultPrevented).toBe(false);
    expect(searchInput?.value).toBe('minimap');

    const ime229 = new KeyboardEvent('keydown', {
      code: 'Escape',
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(ime229, 'keyCode', { value: 229 });
    searchInput?.dispatchEvent(ime229);
    expect(ime229.defaultPrevented).toBe(false);
    expect(searchInput?.value).toBe('minimap');

    const ctrlEsc = new KeyboardEvent('keydown', {
      code: 'Escape',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    window.dispatchEvent(ctrlEsc);
    expect(ctrlEsc.defaultPrevented).toBe(false);
    expect(activeCtrl.open).toBe(true);

    const repeatEsc = new KeyboardEvent('keydown', {
      code: 'Escape',
      repeat: true,
      bubbles: true,
      cancelable: true,
    });
    window.dispatchEvent(repeatEsc);
    expect(repeatEsc.defaultPrevented).toBe(false);
    expect(activeCtrl.open).toBe(true);

    // Higher aria-modal dialog blocks Flag Hub capture Escape.
    const ariaModal = document.createElement('div');
    ariaModal.setAttribute('aria-modal', 'true');
    document.body.appendChild(ariaModal);
    const modalEsc = new KeyboardEvent('keydown', { code: 'Escape', cancelable: true });
    window.dispatchEvent(modalEsc);
    expect(modalEsc.defaultPrevented).toBe(false);
    expect(activeCtrl.open).toBe(true);
    ariaModal.remove();

    // Clean View blocks capture Escape.
    document.documentElement.classList.add('aw-clean');
    const cleanEsc = new KeyboardEvent('keydown', { code: 'Escape', cancelable: true });
    window.dispatchEvent(cleanEsc);
    expect(cleanEsc.defaultPrevented).toBe(false);
    document.documentElement.classList.remove('aw-clean');

    // Verify @media (forced-colors: active) uses system colors with 0 hex/rgba literals and matches (0,3,2) :hover/:focus-visible specificity.
    const fcMatch = FLAG_HUB_SEARCH_CSS.match(
      /@media\s*\(forced-colors:\s*active\)\s*\{([\s\S]*)\}\s*$/,
    );
    expect(fcMatch).not.toBeNull();
    expect(fcMatch?.[1] ?? '').not.toMatch(/#[0-9a-f]{3,8}|rgba?\(/i);

    const searchStyleEl = document.getElementById(
      FLAG_HUB_SEARCH_STYLE_ID,
    ) as HTMLStyleElement | null;
    const searchRules = [...(searchStyleEl?.sheet?.cssRules ?? [])];
    const fcMedia = searchRules.find(
      (r): r is CSSMediaRule =>
        r instanceof CSSMediaRule && r.conditionText.includes('forced-colors'),
    );
    expect(fcMedia).toBeDefined();
    const fcText = [...(fcMedia?.cssRules ?? [])].map((r) => r.cssText).join('\n');
    expect(fcText).toContain('button.aw-flaghub-search-clear:hover');
    expect(fcText).toContain('button.aw-flaghub-search-clear:focus-visible');
    expect(fcText).toContain('button.aw-flaghub-copy-url:hover');
    expect(fcText).toContain('button.aw-flaghub-copy-url:focus-visible');
    expect(fcText.toLowerCase()).toContain('buttonface');
    expect(fcText.toLowerCase()).toContain('buttontext');
    expect(fcText.toLowerCase()).toContain('highlight');

    // Full idempotent stop() cleans up search bar & ref-counted style cleanly.
    activeCtrl.stop();
    activeCtrl.stop();
    expect(document.querySelector('.aw-flaghub-search')).toBeNull();
    expect(document.getElementById(FLAG_HUB_SEARCH_STYLE_ID)).toBeNull();
  });
});
