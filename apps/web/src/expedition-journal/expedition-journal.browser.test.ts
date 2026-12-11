// Real Chromium DOM, native <dialog>, WCAG 2.2 AA contrast, storage sync & Escape tests (#3540).
import type { RingSpec } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import type { App } from '../app.ts';
import { attachExpeditionJournal, type ExpeditionJournalController } from './boot.ts';
import {
  createEmptyExpeditionRecord,
  EXPEDITION_JOURNAL_FLAG,
  EXPEDITION_JOURNAL_STORAGE_KEY,
  ringJournalKey,
  saveJournalStore,
} from './model.ts';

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

function rectsOverlap(a: DOMRect, b: DOMRect): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

function contrastRatio(
  fgRaw: string,
  bgRaw: string,
  backdrop: [number, number, number] = [255, 255, 255],
): number {
  const [fr, fg, fb] = parseRgb(fgRaw);
  const [br, bg, bb, ba] = parseRgb(bgRaw);
  const cr = br * ba + backdrop[0] * (1 - ba);
  const cg = bg * ba + backdrop[1] * (1 - ba);
  const cb = bb * ba + backdrop[2] * (1 - ba);
  const l1 = relativeLuminance(fr, fg, fb);
  const l2 = relativeLuminance(cr, cg, cb);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function createIsolatedStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear() {
      data.clear();
    },
    getItem(key: string) {
      return data.get(key) ?? null;
    },
    key(index: number) {
      return [...data.keys()][index] ?? null;
    },
    removeItem(key: string) {
      data.delete(key);
    },
    setItem(key: string, value: string) {
      data.set(key, String(value));
    },
  };
}

describe('expedition-journal browser UI', () => {
  let activeCtrl: ExpeditionJournalController | null = null;

  beforeEach(() => {
    try {
      localStorage.removeItem(EXPEDITION_JOURNAL_STORAGE_KEY);
    } catch {
      // Ignore storage cleanup failures.
    }
  });

  afterEach(() => {
    activeCtrl?.stop();
    activeCtrl = null;
    document.documentElement.classList.remove('aw-clean');
    document.body.classList.remove('aw-clean');
    for (const el of document.querySelectorAll('.aw-ui, dialog')) el.remove();
    try {
      localStorage.removeItem(EXPEDITION_JOURNAL_STORAGE_KEY);
    } catch {
      // Ignore storage cleanup failures.
    }
  });

  it('mounts mid-left zero-overlap trigger, opens native <dialog> on Alt+Shift+1, syncs storage, copies travelogue, yields Escape to higher dialog & cleans up', async () => {
    await page.viewport(1440, 900);
    const { spec: baseSpec } = ringSpecFromName('amber-hollow', { ringClass: 'tuned' });
    const cylSpec: RingSpec = {
      ...baseSpec,
      generator: 'oneill-banded-v1',
      ends: 'caps',
      bands: 6,
      radiusM: 3200,
      circumferenceM: 20480,
      widthM: 32000,
      gravityG: 1.0,
    };
    let pos = { ts0: 0, s: 100, u: 0, h: 4 };
    let mode: 'walk' | 'fly' = 'walk';
    let clock = 1000;
    let copiedText = '';

    const app = {
      spec: cylSpec,
      address: { ring: 'amber-hollow', overrides: {}, flags: [EXPEDITION_JOURNAL_FLAG] },
      flags: [EXPEDITION_JOURNAL_FLAG],
      readLiveView: () => ({ tick: 1, pos, look: [0, 0] as const }),
      readCurrentView: () => ({ pos, look: [0, 0] as const, timeS: 0, mode }),
    } as unknown as App;

    // Isolate persistence from concurrent `chromium-isolated` suites sharing origin `localStorage` (#4818).
    const storage = createIsolatedStorage();

    activeCtrl = attachExpeditionJournal(app, {
      doc: document,
      win: window,
      storage,
      sampleMs: 10000,
      now: () => clock,
      copyText: async (txt) => {
        copiedText = txt;
      },
    });

    const host = document.querySelector<HTMLElement>('.aw-ej-host');
    const trigger = document.querySelector<HTMLButtonElement>('.aw-ej-trigger');
    const dialog = document.querySelector<HTMLDialogElement>('dialog.aw-ej-dialog');
    expect(host).not.toBeNull();
    expect(trigger).not.toBeNull();
    expect(dialog?.getAttribute('closedby')).toBe('any');
    expect(dialog?.open).toBe(false);

    // Zero-overlap left placement (`left: 14px; top: 326px` — clears RING + controls-hint (`b <= 309px`),
    // above fast-travel (`t >= 432px`) & TIME (`t >= 616px`)).
    if (host) {
      const cs = getComputedStyle(host);
      expect(cs.position).toBe('fixed');
      expect(cs.left).toBe('14px');
      expect(cs.top).toBe('326px');
    }

    // Bare Digit1 does NOT open dialog; Alt+Shift+1 opens native <dialog>.
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Digit1', cancelable: true }));
    expect(dialog?.open).toBe(false);
    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        code: 'Digit1',
        altKey: true,
        shiftKey: true,
        cancelable: true,
      }),
    );
    expect(activeCtrl.open).toBe(true);
    expect(dialog?.open).toBe(true);

    // Advance walk + microgravity flight samples and verify odometer & milestones update live.
    pos = { ts0: 0, s: 130, u: 0, h: 4 };
    clock += 2000;
    activeCtrl.sampleNow(clock);
    pos = { ts0: 0, s: 250, u: 0, h: 2400 };
    mode = 'fly';
    clock += 2000;
    activeCtrl.sampleNow(clock);
    expect(document.querySelector('[data-value="walk"]')?.textContent).toBe('30 m');
    expect(document.querySelector('[data-stat="gravity"]')?.hasAttribute('hidden')).toBe(false);
    expect(document.querySelector('[data-value="gravity"]')?.textContent).toBe('0.25 g');
    expect(
      document.querySelector('[data-milestone="oneill-microgravity"] .aw-ej-badge')?.textContent,
    ).toBe('UNLOCKED');

    // Cross-tab storage sync merges higher remote distance losslessly.
    saveJournalStore(storage, {
      v: 1,
      rings: {
        [ringJournalKey(cylSpec)]: {
          ...createEmptyExpeditionRecord(),
          walkDistanceM: 1250,
          milestones: { 'one-km-foot': 5000 },
        },
      },
    });
    window.dispatchEvent(new StorageEvent('storage', { key: EXPEDITION_JOURNAL_STORAGE_KEY }));
    expect(document.querySelector('[data-value="walk"]')?.textContent).toBe('1.25 km');
    expect(document.querySelector('[data-milestone="one-km-foot"] .aw-ej-badge')?.textContent).toBe(
      'UNLOCKED',
    );

    // 1-click Copy Travelogue updates aria-live="polite" status & copies Markdown.
    const copyBtn = document.querySelector<HTMLButtonElement>(
      'button[data-action="copy-travelogue"]',
    );
    const statusEl = document.querySelector<HTMLElement>('[data-status="journal"]');
    expect(statusEl?.getAttribute('aria-live')).toBe('polite');
    copyBtn?.click();
    await new Promise((r) => setTimeout(r, 20));
    expect(copiedText).toContain('1.25 km');
    expect(statusEl?.textContent).toContain('Copied');

    // v2/v3: Habitat & Generator auto-stamp strip, log entry form, searchbox, habitat/bookmark filters & Copy Markdown Log.
    const stampGen = document.querySelector<HTMLElement>('[data-journal-stamp="generator"]');
    const stampHab = document.querySelector<HTMLElement>('[data-journal-stamp="habitat"]');
    const stampStrip = document.querySelector<HTMLElement>('[data-journal-stamp="strip"]');
    expect(stampGen?.dataset.generatorId).toBe(cylSpec.generator ?? 'ring-v1');
    expect(stampGen?.textContent).toContain("O'Neill Banded");
    expect(stampGen?.textContent).toContain(cylSpec.generator ?? 'ring-v1');
    expect(stampHab?.textContent).toBe('Island Three');
    expect(stampStrip?.hidden).toBe(false);
    expect(stampStrip?.textContent).toBe('Land Strip 1/3');

    const noteInput = document.querySelector<HTMLInputElement>('input[data-input="entry-note"]');
    const addBtn = document.querySelector<HTMLButtonElement>('button[data-action="add-entry"]');
    if (noteInput) noteInput.value = 'High-altitude cylinder vista';
    addBtn?.click();
    expect(document.querySelectorAll('.aw-ej-entry-item').length).toBe(1);
    expect(document.querySelector('[data-journal-count="entries"]')?.textContent).toBe('1 entry');
    expect(
      document.querySelector('[data-journal-count="entries"]')?.getAttribute('aria-live'),
    ).toBe('polite');

    // Pin entry, verify Open Ring / O'Neill / Bookmarks filter chips + live searchbox + Clear button.
    const pinBtn = document.querySelector<HTMLButtonElement>('button[data-action="toggle-pin"]');
    expect(pinBtn?.getAttribute('aria-pressed')).toBe('false');
    pinBtn?.click();
    const pinnedBtn = document.querySelector<HTMLButtonElement>('button[data-action="toggle-pin"]');
    expect(pinnedBtn?.getAttribute('aria-pressed')).toBe('true');

    const filterOpenRing = document.querySelector<HTMLButtonElement>(
      'button[data-filter="open-ring"]',
    );
    const filterOneill = document.querySelector<HTMLButtonElement>('button[data-filter="oneill"]');
    const filterPinned = document.querySelector<HTMLButtonElement>('button[data-filter="pinned"]');
    filterOpenRing?.click();
    expect(filterOpenRing?.getAttribute('aria-pressed')).toBe('true');
    expect(document.querySelectorAll('.aw-ej-entry-item').length).toBe(0);
    expect(document.querySelector<HTMLElement>('[data-journal-empty="true"]')?.hidden).toBe(false);

    filterOneill?.click();
    expect(filterOneill?.getAttribute('aria-pressed')).toBe('true');
    expect(document.querySelectorAll('.aw-ej-entry-item').length).toBe(1);

    const searchInput = document.querySelector<HTMLInputElement>(
      'input[data-input="entry-search"][role="searchbox"]',
    );
    const clearSearchBtn = document.querySelector<HTMLButtonElement>(
      'button[data-action="clear-search"]',
    );
    expect(searchInput).not.toBeNull();
    expect(clearSearchBtn?.hidden).toBe(true);
    if (searchInput) {
      searchInput.value = 'no-such-biome';
      searchInput.dispatchEvent(new Event('input', { bubbles: true }));
    }
    expect(clearSearchBtn?.hidden).toBe(false);
    expect(document.querySelectorAll('.aw-ej-entry-item').length).toBe(0);
    expect(document.querySelector('[data-journal-count="entries"]')?.textContent).toBe(
      '0 of 1 entry',
    );
    clearSearchBtn?.click();
    expect(clearSearchBtn?.hidden).toBe(true);
    expect(document.querySelectorAll('.aw-ej-entry-item').length).toBe(1);

    filterPinned?.click();
    expect(filterPinned?.getAttribute('aria-pressed')).toBe('true');
    expect(document.querySelectorAll('.aw-ej-entry-item').length).toBe(1);

    const copyLogBtn = document.querySelector<HTMLButtonElement>(
      'button[data-action="copy-markdown-log"]',
    );
    copyLogBtn?.click();
    await new Promise((r) => setTimeout(r, 20));
    expect(copiedText).toContain('# Arcward Expedition Log — Pinned (1)');
    expect(copiedText).toContain("O'Neill Banded");
    expect(copiedText).toContain('High-altitude cylinder vista');
    expect(copiedText).toContain('Land Strip 1/3');
    expect(statusEl?.textContent).toContain('Copied 1 entry (Pinned) as Markdown.');

    // WCAG 2.2 AA (>= 4.5:1) across controls + WCAG AAA (>= 7:1) on 1-click Copy Markdown Log.
    if (trigger && dialog) {
      const trigCs = getComputedStyle(trigger);
      expect(contrastRatio(trigCs.color, trigCs.backgroundColor)).toBeGreaterThanOrEqual(4.5);
      const dlgCs = getComputedStyle(dialog);
      const title = dialog.querySelector<HTMLElement>('.aw-ej-title');
      if (title) {
        expect(
          contrastRatio(getComputedStyle(title).color, dlgCs.backgroundColor),
        ).toBeGreaterThanOrEqual(4.5);
      }
      if (copyLogBtn) {
        const copyCs = getComputedStyle(copyLogBtn);
        expect(contrastRatio(copyCs.color, copyCs.backgroundColor)).toBeGreaterThanOrEqual(7.0);
      }
      for (const sel of [
        '.aw-ej-primary',
        '.aw-ej-log-btn',
        'button[data-filter="pinned"]',
        'button[data-filter="open-ring"]',
        'button[data-filter="oneill"]',
        'button[data-filter="all"]',
        'button[data-action="toggle-pin"]',
        '[data-journal-stamp="generator"]',
      ]) {
        const el = dialog.querySelector<HTMLElement>(sel);
        if (el) {
          const cs = getComputedStyle(el);
          expect(contrastRatio(cs.color, cs.backgroundColor)).toBeGreaterThanOrEqual(4.5);
        }
      }
    }

    // Real Chromium HUD overlap check: 0 px bounding-box overlap for host & open dialog against
    // `.aw-oneill-pill`, `.aw-first-light`, dormant empty + active `.aw-p-audio-captions`, and `.aw-toast.aw-show`.
    const hudNodes: HTMLElement[] = [];
    const mkHud = (cls: string, styles: Partial<CSSStyleDeclaration>, text = ''): HTMLElement => {
      const el = document.createElement('div');
      el.className = cls;
      el.textContent = text;
      el.style.position = 'fixed';
      Object.assign(el.style, styles);
      document.body.appendChild(el);
      hudNodes.push(el);
      return el;
    };
    const baselineMaxHeight = dialog ? getComputedStyle(dialog).maxHeight : '';
    const emptyCaptions = mkHud('aw-panel aw-p-audio-captions', {
      bottom: '62px',
      left: '50%',
      transform: 'translateX(-50%)',
      width: '360px',
      height: '0px',
    });
    // Dormant empty `.aw-p-audio-captions` must NOT falsely trigger bottom-banner yield.
    if (dialog) {
      expect(getComputedStyle(dialog).maxHeight).toBe(baselineMaxHeight);
    }
    const oneillPill = mkHud(
      'aw-oneill-pill',
      { top: '14px', left: '50%', transform: 'translateX(-50%)', width: '280px', height: '32px' },
      'O’Neill Banded · 1.00 g',
    );
    const firstLight = mkHud(
      'aw-first-light',
      { top: '60px', left: '50%', transform: 'translateX(-50%)', width: '320px', height: '32px' },
      'First Light',
    );
    const toast = mkHud(
      'aw-toast aw-show',
      {
        bottom: '14px',
        left: '50%',
        transform: 'translateX(-50%)',
        width: '260px',
        height: '36px',
      },
      'Saved',
    );
    try {
      emptyCaptions.style.height = '44px';
      emptyCaptions.textContent = 'Wind rushing along the valley ridge';
      if (host && dialog) {
        const hostRect = host.getBoundingClientRect();
        const dlgRect = dialog.getBoundingClientRect();
        for (const peer of [oneillPill, firstLight, emptyCaptions, toast]) {
          const peerRect = peer.getBoundingClientRect();
          expect(rectsOverlap(hostRect, peerRect)).toBe(false);
          expect(rectsOverlap(dlgRect, peerRect)).toBe(false);
        }
      }
    } finally {
      for (const node of hudNodes) node.remove();
    }

    // Capture-phase Escape yields to a higher <dialog open>, then closes journal & restores focus.
    const higher = document.createElement('dialog');
    higher.setAttribute('open', '');
    document.body.appendChild(higher);
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', cancelable: true }));
    expect(activeCtrl.open).toBe(true);
    higher.remove();

    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', cancelable: true }));
    expect(activeCtrl.open).toBe(false);
    expect(dialog?.open).toBe(false);
    expect(document.activeElement).toBe(trigger);

    // v4: Live M3/M4/M5/M6 passive hooks via bubbling document events (WeakSet doc -> win dedup,
    // surface-aero ignored cleanly, entries render inside existing drawer with zero new pills).
    document.querySelector<HTMLButtonElement>('button[data-filter="all"]')?.click();
    document.dispatchEvent(
      new CustomEvent('arcward:fauna-call', {
        bubbles: true,
        detail: { speciesId: 'sky-heron', callKind: 'chorus' },
      }),
    );
    document.dispatchEvent(
      new CustomEvent('arcward:craft-flight-envelope', {
        bubbles: true,
        detail: { regime: 'surface-aero' },
      }),
    );
    document.dispatchEvent(
      new CustomEvent('arcward:craft-flight-envelope', {
        bubbles: true,
        detail: { regime: 'orbital-handoff', orbitalHandoffReady: true },
      }),
    );
    expect(activeCtrl.entries.length).toBe(3);
    expect(document.querySelectorAll('.aw-ej-entry-item').length).toBe(3);
    expect(document.querySelector('.aw-ej-entry-list')?.textContent).toContain(
      'M6 Flight: Reached Orbital Handoff envelope',
    );
    expect(document.querySelector('.aw-ej-entry-list')?.textContent).toContain(
      'M3 Fauna: Heard Sky Heron (chorus)',
    );

    // Wide bare-/ top-right stack (340px Share + ? Help + Options + Compass) clears host & dialog with 0 px overlap at 1440x900.
    activeCtrl.setOpen(true);
    expect(dialog?.open).toBe(true);
    const wideChrome: HTMLElement[] = [];
    const makeFixed = (cls: string, css: string): HTMLElement => {
      const el = document.createElement('div');
      el.className = cls;
      el.style.cssText = css;
      document.body.appendChild(el);
      wideChrome.push(el);
      return el;
    };
    const wideShare = makeFixed(
      'aw-panel aw-p-share',
      'position:fixed;top:12px;right:12px;width:340px;height:38px;',
    );
    const helpBtn = makeFixed(
      'aw-panel aw-p-help',
      'position:fixed;top:58px;right:12px;width:84px;height:36px;',
    );
    const optBtn = makeFixed(
      'aw-panel aw-p-options',
      'position:fixed;top:102px;right:12px;width:96px;height:36px;',
    );
    const compassEl = makeFixed(
      'aw-panel aw-p-compass',
      'position:fixed;top:12px;left:50%;transform:translateX(-50%);width:260px;height:40px;',
    );
    try {
      if (host && dialog) {
        const hr = host.getBoundingClientRect();
        const dr = dialog.getBoundingClientRect();
        expect(dr.width).toBeGreaterThan(200);
        for (const peer of [wideShare, helpBtn, optBtn, compassEl]) {
          const pr = peer.getBoundingClientRect();
          expect(rectsOverlap(hr, pr)).toBe(false);
          expect(rectsOverlap(dr, pr)).toBe(false);
        }
      }
    } finally {
      for (const el of wideChrome) el.remove();
    }

    // Mobile 390x844 clamp: host trigger (>= 36px touch target) and open dialog stay strictly on-screen with 0 horizontal overflow,
    // even after rapid Escape -> synchronous setOpen(true) across an async macrotask (regression test for stale <dialog> 'close' flake).
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(activeCtrl.open).toBe(true);
    expect(dialog?.open).toBe(true);
    await page.viewport(390, 844);
    if (host && trigger && dialog) {
      const hr = host.getBoundingClientRect();
      const tr = trigger.getBoundingClientRect();
      const dr = dialog.getBoundingClientRect();
      expect(hr.left).toBeGreaterThanOrEqual(8);
      expect(hr.right).toBeLessThanOrEqual(382);
      expect(tr.height).toBeGreaterThanOrEqual(35.5);
      expect(dr.width).toBeGreaterThan(200);
      expect(dr.left).toBeGreaterThanOrEqual(8);
      expect(dr.right).toBeLessThanOrEqual(382);
      expect(dr.top).toBeGreaterThanOrEqual(0);
      expect(dr.bottom).toBeLessThanOrEqual(844);
    }

    // Clean View (`body:has(.aw-ui.aw-clean)` and `body.aw-clean`) hides BOTH host and open dialog cleanly.
    const hud = document.createElement('div');
    hud.className = 'aw-ui aw-clean';
    document.body.appendChild(hud);
    if (host) expect(getComputedStyle(host).display).toBe('none');
    if (dialog) expect(getComputedStyle(dialog).display).toBe('none');
    hud.remove();

    document.body.classList.add('aw-clean');
    if (host) expect(getComputedStyle(host).display).toBe('none');
    if (dialog) expect(getComputedStyle(dialog).display).toBe('none');
    document.body.classList.remove('aw-clean');

    // Full idempotent stop().
    activeCtrl.stop();
    activeCtrl.stop();
    expect(document.querySelector('.aw-ej-host')).toBeNull();
    expect(document.getElementById('aw-expedition-journal-style')).toBeNull();
  });
});
