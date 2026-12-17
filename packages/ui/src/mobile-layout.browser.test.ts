// The phone layout (task ui-mobile-layout, #382): thumb zones stay clear at the three
// landscape phone sizes and in portrait, every M1 control is reachable through the Menu,
// opening the menu hands input to the sheet and closing it gives it back, and the laptop
// layout is untouched without the flag.
import { measureBudget } from '@arcward/perfkit';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { inThumbZone, MENU_PANEL_IDS, overlaps, thumbZones } from './mobile-layout.ts';
import { mountUi } from './mount.ts';
import { AUDIO_SOUNDSCAPE_CUE_EVENT } from './panels/audio-captions/captions.ts';
import { defaultCraftTelemetry } from './panels/craft/format.ts';
import { type FakeApi, fakeApi } from './testing.ts';
import type { UiApi, UiHandle, UiVirtualAction } from './types.ts';

const LANDSCAPE: readonly (readonly [number, number])[] = [
  [844, 390],
  [932, 430],
  [740, 360],
];
const PORTRAIT: readonly [number, number] = [390, 844];

function memoryStorage(): Pick<Storage, 'getItem' | 'setItem'> {
  const m = new Map<string, string>();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v) };
}

// Headless Chromium has a fine pointer; phones have a coarse one.
const realMatchMedia = window.matchMedia.bind(window);
let coarse = true;
function fakeMatchMedia(query: string): MediaQueryList {
  if (query.replace(/\s/g, '') === '(pointer:coarse)') {
    const fake = new EventTarget() as MediaQueryList;
    Object.defineProperties(fake, {
      matches: { get: () => coarse },
      media: { value: query },
    });
    return fake;
  }
  return realMatchMedia(query);
}

const live: { ui: UiHandle; root: HTMLElement }[] = [];

beforeEach(() => {
  coarse = true;
  window.matchMedia = fakeMatchMedia as typeof window.matchMedia;
});

afterEach(async () => {
  for (const { ui, root } of live.splice(0)) {
    ui.destroy();
    root.remove();
  }
  window.matchMedia = realMatchMedia;
  await page.viewport(1280, 720);
});

interface Mounted {
  ui: UiHandle;
  api: FakeApi;
  root: HTMLElement;
  held: Map<UiVirtualAction, boolean>;
  menuButton(): HTMLButtonElement;
  sheet(): HTMLDialogElement;
}

async function mountPhone(over: Partial<UiApi> = {}): Promise<Mounted> {
  const held = new Map<UiVirtualAction, boolean>();
  const api = fakeApi({
    dev: true,
    mobileLayout: true,
    storage: memoryStorage(),
    telemetry: true,
    gpc: false,
    setVirtualAction: (a, down) => void held.set(a, down),
    ...over,
  });
  const root = document.createElement('div');
  // As the page mounts it (apps/web): the root itself never takes touches.
  root.style.cssText = 'position:fixed;inset:0;pointer-events:none';
  document.body.append(root);
  const ui = mountUi(root, api);
  live.push({ ui, root });
  const shortSide = Math.min(window.innerWidth, window.innerHeight);
  const expectPhoneMenu = Boolean(api.mobileLayout) && coarse && shortSide < 500;
  const expectTouchControls = Boolean(api.setVirtualAction) && coarse;
  const expectSurvey = Boolean(api.initial?.survey);
  const expectPerfHud = Boolean(api.dev);
  if (expectPhoneMenu || expectTouchControls || expectSurvey || expectPerfHud) {
    await vi.waitFor(
      () => {
        if (expectPhoneMenu && !root.querySelector('.aw-menu-btn')) {
          throw new Error('waiting for lazy mobile-menu');
        }
        if (
          expectTouchControls &&
          (root.querySelector<HTMLElement>('[data-panel="touch-controls"]')?.childElementCount ??
            0) === 0
        ) {
          throw new Error('waiting for lazy touch-controls');
        }
        if (
          expectSurvey &&
          (root.querySelector<HTMLElement>('[data-panel="survey-readout"]')?.childElementCount ??
            0) === 0
        ) {
          throw new Error('waiting for lazy survey-readout');
        }
        if (
          expectPerfHud &&
          (root.querySelector<HTMLElement>('[data-panel="perf-hud"]')?.childElementCount ?? 0) === 0
        ) {
          throw new Error('waiting for lazy perf-hud');
        }
      },
      { timeout: 5_000, interval: 5 },
    );
    ui.flush();
  }
  return {
    ui,
    api,
    root,
    held,
    menuButton: () => root.querySelector<HTMLButtonElement>('.aw-menu-btn') as HTMLButtonElement,
    sheet: () => root.querySelector<HTMLDialogElement>('dialog.aw-sheet') as HTMLDialogElement,
  };
}

/** Every visible overlay box other than the touch controls: panels, their parts, toasts. */
function offenders(root: HTMLElement): string[] {
  const w = window.innerWidth;
  const hgt = window.innerHeight;
  const out: string[] = [];
  const boxes = root.querySelectorAll<HTMLElement>(
    '.aw-panel, .aw-panel *, .aw-menu-btn, .aw-toast, .aw-restore, .aw-lock-hint',
  );
  for (const el of boxes) {
    if (el.closest('[data-panel="touch-controls"]') || el.closest('dialog:not([open])')) continue;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) continue;
    if (inThumbZone(el.getBoundingClientRect(), w, hgt)) {
      out.push(el.closest<HTMLElement>('[data-panel]')?.dataset.panel ?? el.className);
    }
  }
  return [...new Set(out)];
}

describe('mobile layout: thumb zones', () => {
  for (const [w, hgt] of [...LANDSCAPE, PORTRAIT]) {
    it(`keeps both thumb zones clear at ${w}x${hgt}`, async () => {
      await page.viewport(w, hgt);
      const m = await mountPhone({
        initial: {
          ...fakeApi().initial,
          survey: {
            kind: 'ground',
            distanceM: 1234,
            sector: 'Sector 12',
            material: 'Loam',
          } as unknown as NonNullable<UiApi['initial']['survey']>,
        },
      });
      m.ui.toggleHud(true);
      m.ui.flush();
      expect(m.root.querySelector('.aw-ui')?.classList.contains('aw-phone')).toBe(true);
      expect(offenders(m.root)).toEqual([]);
      // The survey readout and the hint do not cover each other either.
      const survey = m.root.querySelector<HTMLElement>('[data-panel="survey-readout"]');
      const hint = m.root.querySelector<HTMLElement>('[data-panel="controls-hint"]');
      expect(survey?.childElementCount).toBeGreaterThan(0);
      expect(hint?.hidden).toBe(false);
      expect(
        overlaps(
          survey?.getBoundingClientRect() as DOMRect,
          hint?.getBoundingClientRect() as DOMRect,
        ),
      ).toBe(false);
      // The touch controls are there, in the right thumb zone.
      const pad = m.root.querySelector<HTMLElement>('[data-panel="touch-controls"]');
      expect(pad?.hidden).toBe(false);
      const r = pad?.getBoundingClientRect() as DOMRect;
      expect(r.right).toBeGreaterThan(w - 24);
      expect(r.bottom).toBeLessThanOrEqual(hgt);
      expect(r.top).toBeGreaterThan(thumbZones(w, hgt)[1].top);
      // The Menu button is a big enough target, at the top right.
      const b = m.menuButton().getBoundingClientRect();
      expect(b.width).toBeGreaterThanOrEqual(44);
      expect(b.height).toBeGreaterThanOrEqual(44);
      expect(b.right).toBeGreaterThan(w - 80);
      expect(b.top).toBeLessThan(40);
    });
  }

  it('lets thumbs drag through the empty corner areas on a small phone', async () => {
    await page.viewport(600, 360);
    const m = await mountPhone();
    const hit = document.elementFromPoint(600 - 150, 360 - 60);
    expect(hit === null || !m.root.contains(hit) || hit.closest('.aw-panel') !== null).toBe(true);
    const areaHit = document.elementFromPoint(40, 300) as HTMLElement | null;
    expect(areaHit?.closest('.aw-area')).toBeFalsy();
  });

  it('keeps a long toast out of the thumb zones', async () => {
    await page.viewport(740, 360);
    const m = await mountPhone();
    m.root.querySelector<HTMLButtonElement>('[data-action="fly"]')?.click();
    const toast = m.root.querySelector<HTMLElement>('.aw-toast');
    expect(toast?.classList.contains('aw-show')).toBe(true);
    await new Promise((r) => setTimeout(r, 300));
    expect(inThumbZone(toast?.getBoundingClientRect() as DOMRect, 740, 360)).toBe(false);
  });
  it('stacks audio-captions clear of controls-hint and touch-controls in both phone portrait and landscape', async () => {
    for (const [w, hgt] of [
      [390, 844],
      [844, 390],
    ] as const) {
      await page.viewport(w, hgt);
      const m = await mountPhone({
        initial: {
          ...fakeApi().initial,
          address: { ring: 'amber-hollow', overrides: {}, flags: ['audio-soundscape'] },
        },
      });
      document.dispatchEvent(
        new CustomEvent(AUDIO_SOUNDSCAPE_CUE_EVENT, {
          detail: {
            kind: 'rim-shear',
            label: 'Living canopy & chorus (ahead or ambient)',
            direction: 'ahead',
            tsMs: 12_000,
          },
        }),
      );
      m.ui.flush();
      const captions = m.root.querySelector<HTMLElement>('[data-panel="audio-captions"]');
      const hint = m.root.querySelector<HTMLElement>('[data-panel="controls-hint"]');
      const touch = m.root.querySelector<HTMLElement>('[data-panel="touch-controls"]');
      expect(captions).not.toBeNull();
      expect(hint).not.toBeNull();
      expect(touch).not.toBeNull();
      const capRect = (captions as HTMLElement).getBoundingClientRect();
      const hintRect = (hint as HTMLElement).getBoundingClientRect();
      const touchRect = (touch as HTMLElement).getBoundingClientRect();
      expect(capRect.width).toBeGreaterThan(40);
      expect(capRect.height).toBeGreaterThan(24);
      expect(inThumbZone(capRect, w, hgt), `${w}x${hgt} captions thumb zone`).toBe(false);
      expect(overlaps(capRect, hintRect), `${w}x${hgt} captions vs controls-hint`).toBe(false);
      expect(overlaps(capRect, touchRect), `${w}x${hgt} captions vs touch-controls`).toBe(false);
      expect(offenders(m.root)).toEqual([]);
    }
  });
});

describe('mobile layout: the menu', () => {
  it('puts every M1 control in the menu sheet, plus quality', async () => {
    await page.viewport(844, 390);
    const m = await mountPhone();
    const sheet = m.sheet();
    for (const id of MENU_PANEL_IDS) {
      expect(sheet.querySelector(`[data-panel="${id}"]`), id).not.toBeNull();
    }
    expect(sheet.querySelector('[data-panel="quality"] [data-quality="low"]')).not.toBeNull();
    // Ring picker with New world, time of day, walk / fly, share, privacy.
    expect(sheet.querySelector('[data-panel="ring-picker"] select')).not.toBeNull();
    expect(sheet.querySelector('[data-panel="time"] input[type="range"]')).not.toBeNull();
    expect(sheet.querySelectorAll('[data-panel="mode"] button').length).toBeGreaterThan(1);
    expect(sheet.querySelector('[data-panel="share"] button')).not.toBeNull();
    expect(sheet.querySelector('[data-panel="telemetry-notice"] button')).not.toBeNull();
  });

  it('dynamically folds active M2-M6 panels into the phone sheet with zero thumb-zone intrusion and restores them on desktop resize', async () => {
    await page.viewport(844, 390);
    const m = await mountPhone({
      explore: true,
      setCraftTier: () => {},
      initial: {
        ...fakeApi().initial,
        craft: defaultCraftTelemetry('suit', false),
      },
    });
    m.ui.flush();
    const sheet = m.sheet();
    expect(sheet.querySelector('[data-panel="atlas"]')).not.toBeNull();
    expect(
      sheet.querySelector('[data-panel="mode"] + [data-panel="craft"] .aw-collapse')?.textContent,
    ).toContain('Choose vehicle');
    expect(sheet.querySelector('[data-panel="tool-dock"]')).not.toBeNull();
    // Touch controls and top-bar HUD overlays remain outside the sheet.
    expect(sheet.querySelector('[data-panel="touch-controls"]')).toBeNull();
    expect(sheet.querySelector('[data-panel="compass"]')).toBeNull();
    expect(sheet.querySelector('[data-panel="reticle"]')).toBeNull();
    // Zero thumb-zone intrusion across all active M1-M6 panels.
    expect(offenders(m.root)).toEqual([]);

    // Growing back to desktop restores M2-M6 panels into their original corner areas.
    await page.viewport(1280, 800);
    window.dispatchEvent(new Event('resize'));
    expect(
      m.root
        .querySelector('[data-panel="atlas"]')
        ?.parentElement?.classList.contains('aw-bottom-right'),
    ).toBe(true);
    expect(
      m.root
        .querySelector('[data-panel="tool-dock"]')
        ?.parentElement?.classList.contains('aw-top-right'),
    ).toBe(true);
  });

  it('opens as a labelled modal dialog, and Escape and Close shut it', async () => {
    await page.viewport(844, 390);
    const m = await mountPhone();
    const sheet = m.sheet();
    expect(sheet.open).toBe(false);
    m.menuButton().click();
    expect(sheet.open).toBe(true);
    expect(m.menuButton().getAttribute('aria-expanded')).toBe('true');
    const label = document.getElementById(sheet.getAttribute('aria-labelledby') ?? '');
    expect(label?.textContent).toBe('Menu');
    expect(sheet.contains(document.activeElement)).toBe(true);
    // The sheet stays inside the viewport and every control in it is a usable target.
    const r = sheet.getBoundingClientRect();
    expect(r.top).toBeGreaterThanOrEqual(0);
    expect(r.bottom).toBeLessThanOrEqual(391);
    sheet.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(sheet.open).toBe(false);
    expect(m.menuButton().getAttribute('aria-expanded')).toBe('false');
    // WAI-ARIA Dialog APG: closing returns focus to the Menu trigger button (#580).
    expect(document.activeElement).toBe(m.menuButton());
    m.menuButton().click();
    // Pressing H while the modal sheet is open must not toggle clean view behind it (#580).
    sheet.dispatchEvent(new KeyboardEvent('keydown', { key: 'h', code: 'KeyH', bubbles: true }));
    expect(m.root.querySelector('.aw-ui')?.classList.contains('aw-clean')).toBe(false);
    expect(sheet.open).toBe(true);
    const close = sheet.querySelector<HTMLButtonElement>('[data-action="close"]');
    expect(close?.getAttribute('aria-label')).toBe('Close menu');
    close?.click();
    expect(sheet.open).toBe(false);
    expect(document.activeElement).toBe(m.menuButton());
  });

  it('lets go of held touch buttons and game input via releaseGameInput without blurring window, and keys stay out of the game', async () => {
    await page.viewport(844, 390);
    const m = await mountPhone();
    let blurs = 0;
    const onBlur = () => blurs++;
    window.addEventListener('blur', onBlur);
    const jump = m.root.querySelector<HTMLButtonElement>('[data-action="jump"]') as HTMLElement;
    jump.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 7, bubbles: true }));
    expect(m.held.get('jump')).toBe(true);
    expect(jump.dataset.down).toBe('true');
    m.menuButton().click();
    window.removeEventListener('blur', onBlur);
    // Input and touch buttons release via UiApi.releaseGameInput without faking a window blur.
    expect(blurs).toBe(0);
    expect(m.api.callsOf('releaseGameInput').length).toBe(1);
    expect(m.held.get('jump')).toBe(false);
    expect(jump.dataset.down).toBe('false');
    let reached = 0;
    const onKey = () => reached++;
    window.addEventListener('keydown', onKey);
    m.sheet()
      .querySelector('button')
      ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'w', code: 'KeyW', bubbles: true }));
    window.removeEventListener('keydown', onKey);
    expect(reached).toBe(0);
    m.sheet().close();
    // Closed: the canvas area is live again and the released touch button accepts a fresh press.
    expect(m.sheet().open).toBe(false);
    expect(document.querySelector('dialog[open]')).toBeNull();
    jump.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 8, bubbles: true }));
    expect(m.held.get('jump')).toBe(true);
    jump.dispatchEvent(new PointerEvent('pointerup', { pointerId: 8, bubbles: true }));
    expect(m.held.get('jump')).toBe(false);
  });

  it('marks the Menu button while the first-run privacy notice waits inside', async () => {
    await page.viewport(844, 390);
    const m = await mountPhone();
    const dot = m.root.querySelector<HTMLElement>('.aw-menu-dot');
    expect(dot?.hidden).toBe(false);
    expect(m.menuButton().getAttribute('aria-label')).toBe('Menu, a notice is waiting');
    m.menuButton().click();
    m.sheet().querySelector<HTMLButtonElement>('[data-action="dismiss"]')?.click();
    m.sheet().querySelector<HTMLButtonElement>('[data-action="close"]')?.click();
    expect(dot?.hidden).toBe(true);
    expect(m.menuButton().getAttribute('aria-label')).toBe('Menu');
  });

  it('keeps focus in the sheet after a panel button blurs itself', async () => {
    await page.viewport(844, 390);
    const m = await mountPhone();
    m.menuButton().click();
    const fly = [...m.sheet().querySelectorAll<HTMLButtonElement>('[data-panel="mode"] button')][1];
    fly?.focus();
    fly?.click();
    await new Promise((r) => setTimeout(r, 0));
    expect(m.sheet().contains(document.activeElement)).toBe(true);
    let reached = 0;
    const onKey = () => reached++;
    window.addEventListener('keydown', onKey);
    (document.activeElement as HTMLElement).dispatchEvent(
      new KeyboardEvent('keydown', { key: 'w', code: 'KeyW', bubbles: true }),
    );
    window.removeEventListener('keydown', onKey);
    expect(reached).toBe(0);
  });

  it('opens the sheet for the panel hotkeys (T for time)', async () => {
    await page.viewport(844, 390);
    const m = await mountPhone();
    document.body.dispatchEvent(
      new KeyboardEvent('keydown', { key: 't', code: 'KeyT', bubbles: true }),
    );
    expect(m.sheet().open).toBe(true);
    expect(m.sheet().querySelector('[data-panel="time"]')?.contains(document.activeElement)).toBe(
      true,
    );
  });

  it('does not open the mobile sheet for panel hotkeys while another modal dialog or clean view is active (#836)', async () => {
    await page.viewport(844, 390);
    const m = await mountPhone();
    const other = document.createElement('dialog');
    document.body.append(other);
    other.showModal();
    try {
      other.dispatchEvent(new KeyboardEvent('keydown', { key: 't', code: 'KeyT', bubbles: true }));
      expect(m.sheet().open).toBe(false);
    } finally {
      other.close();
      other.remove();
    }

    const uiRoot = m.root.querySelector('.aw-ui');
    uiRoot?.classList.add('aw-clean');
    document.body.dispatchEvent(
      new KeyboardEvent('keydown', { key: 't', code: 'KeyT', bubbles: true }),
    );
    expect(m.sheet().open).toBe(false);
    uiRoot?.classList.remove('aw-clean');
  });

  it('sets ?q= through navigate', async () => {
    await page.viewport(844, 390);
    const m = await mountPhone();
    m.menuButton().click();
    m.sheet().querySelector<HTMLButtonElement>('[data-quality="low"]')?.click();
    const [[path]] = m.api.callsOf('navigate') as [[string]];
    expect(new URL(path, 'https://x.test').searchParams.get('q')).toBe('low');
  });

  it('stacks menu sheet panels cleanly with 0 px overlap in portrait and landscape', async () => {
    const viewports: readonly (readonly [number, number])[] = [PORTRAIT, [844, 390]];
    for (const [w, h] of viewports) {
      await page.viewport(w, h);
      const m = await mountPhone({
        shareScreenshot: async () => ({
          outcome: 'downloaded',
          filename: 'shot.png',
          url: 'https://arcward.app/r/test',
          copiedLink: true,
        }),
        shareLiveLocation: async () => ({
          outcome: 'copied',
          url: 'https://arcward.app/w/test',
          liveSyncActivated: true,
        }),
      });
      m.menuButton().click();
      const body = m.sheet().querySelector<HTMLElement>('.aw-sheet-body');
      expect(body).not.toBeNull();
      const panels = Array.from(body?.children ?? []).filter((el): el is HTMLElement => {
        if (!(el instanceof HTMLElement) || el.hasAttribute('hidden')) return false;
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden') return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      });
      expect(panels.length).toBeGreaterThanOrEqual(4);
      const panelNames = panels.map((p) => p.getAttribute('data-panel') ?? p.className);
      expect(panelNames).toContain('mode');
      expect(panelNames).toContain('share');
      expect(panelNames).toContain('perf-hud');
      for (const p of panels) {
        const cs = getComputedStyle(p);
        expect(cs.overflowY, `${p.getAttribute('data-panel')} overflowY`).toBe('visible');
        expect(cs.maxHeight, `${p.getAttribute('data-panel')} maxHeight`).toBe('none');
      }
      const hits: string[] = [];
      for (let i = 0; i < panels.length; i++) {
        const a = panels[i] as HTMLElement;
        const ra = a.getBoundingClientRect();
        for (let j = i + 1; j < panels.length; j++) {
          const b = panels[j] as HTMLElement;
          const rb = b.getBoundingClientRect();
          if (overlaps(ra, rb)) {
            const ix = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left);
            const iy = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
            if (ix > 1 && iy > 1) {
              hits.push(
                `${a.getAttribute('data-panel')} vs ${b.getAttribute('data-panel')} (${Math.round(ix)}x${Math.round(iy)}px)`,
              );
            }
          }
        }
      }
      expect(hits, `sheet panel overlaps at ${w}x${h}`).toEqual([]);
      m.ui.destroy();
      m.root.remove();
      live.pop();
    }
  });

  it('shows touch wording in the hints', async () => {
    await page.viewport(844, 390);
    const m = await mountPhone();
    const text = m.root.querySelector('[data-panel="controls-hint"]')?.textContent ?? '';
    expect(text).toMatch(/right thumb/);
    expect(text).not.toMatch(/W A S D/);
  });

  it('switches hint wording when the layout starts or stops applying', async () => {
    await page.viewport(1024, 768);
    const m = await mountPhone();
    const hint = () => m.root.querySelector('[data-panel="controls-hint"]')?.textContent ?? '';
    expect(hint()).toMatch(/W A S D|drag or click/);
    await page.viewport(844, 390);
    window.dispatchEvent(new Event('resize'));
    expect(hint()).toMatch(/right thumb/);
    await page.viewport(1024, 768);
    window.dispatchEvent(new Event('resize'));
    expect(hint()).not.toMatch(/right thumb/);
  });

  it('keeps ui.update within its budget', async () => {
    await page.viewport(844, 390);
    const m = await mountPhone();
    // Budget 1 ms per update (task); fail only at ten times that (AGENTS.md rule 9).
    const n = 50;
    const b = await measureBudget(
      () => {
        for (let i = 0; i < n; i++) {
          m.ui.update({ dayFraction: i / n, mode: i % 2 ? 'fly' : 'walk' });
          m.ui.flush();
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 25 },
    );
    const rawPer = b.ms / n;
    const normPer = b.normalisedMs / n;
    console.info(
      `ui.update + flush in the phone layout: raw=${rawPer.toFixed(3)} ms, norm=${normPer.toFixed(3)} ms (runner ${b.runnerFactor.toFixed(2)}x)`,
    );
    expect(normPer).toBeLessThan(10);
  });
});

describe('mobile layout: when it applies', () => {
  it('puts everything back when the viewport grows past phone size', async () => {
    await page.viewport(844, 390);
    const m = await mountPhone();
    const time = m.root.querySelector<HTMLElement>('[data-panel="time"]');
    expect(time?.closest('dialog')).not.toBeNull();
    await page.viewport(1280, 800);
    window.dispatchEvent(new Event('resize'));
    expect(m.root.querySelector('.aw-ui')?.classList.contains('aw-phone')).toBe(false);
    expect(time?.closest('dialog')).toBeNull();
    expect(time?.parentElement?.classList.contains('aw-bottom-left')).toBe(true);
    expect(m.root.querySelector('.aw-menu-btn')).toBeNull();
  });

  it('does nothing on a fine pointer, or without the flag', async () => {
    await page.viewport(844, 390);
    coarse = false;
    const a = await mountPhone();
    expect(a.root.querySelector('.aw-phone')).toBeNull();
    expect(a.root.querySelector('[data-panel="mobile-menu"]')?.childElementCount).toBe(0);
    coarse = true;
    const b = await mountPhone({ mobileLayout: false });
    expect(b.root.querySelector('.aw-phone')).toBeNull();
    const menu = b.root.querySelector<HTMLElement>('[data-panel="mobile-menu"]');
    expect(menu?.childElementCount).toBe(0);
    expect(getComputedStyle(menu as HTMLElement).display).toBe('none');
    expect(b.root.querySelector('style')?.textContent).not.toContain('aw-phone');
  });
});
