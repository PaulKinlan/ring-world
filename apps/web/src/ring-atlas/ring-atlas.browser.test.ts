import type { RingSpec } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import type { App, LiveViewPose } from '../app.ts';
import { attachControlsGuideStub } from '../controls-guide/stub.ts';
import { attachOptionsDrawer } from '../options-drawer/boot.ts';
import { attachDiscoveryGoals } from '../tool-dock/discovery-goals.ts';
import { attachRingAtlas } from './boot.ts';
import { RING_ATLAS_STORAGE_KEY } from './types.ts';

function parseRgb(color: string): [number, number, number] {
  const m = color.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
  if (!m) return [0, 0, 0];
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function relativeLuminance([r, g, b]: [number, number, number]): number {
  const lin = [r, g, b].map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * (lin[0] ?? 0) + 0.7152 * (lin[1] ?? 0) + 0.0722 * (lin[2] ?? 0);
}

function contrastRatio(fg: string, bg: string): number {
  const l1 = relativeLuminance(parseRgb(fg));
  const l2 = relativeLuminance(parseRgb(bg));
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function makeFakeApp(
  opts: { ends?: 'rim' | 'caps'; bands?: number; generator?: string } = {},
): App {
  const live: LiveViewPose = {
    tick: 1,
    pos: { ts0: 1, s: 16, u: 24, h: 48 },
    look: [0.25, 0.1],
  };
  return {
    spec: {
      name: 'amber-hollow',
      ends: opts.ends ?? 'caps',
      bands: opts.bands ?? 6,
      circumferenceM: 20_480,
      widthM: 32_000,
      radiusM: 3_260,
      generator: opts.generator ?? 'oneill-banded-v1',
    } as unknown as RingSpec,
    sim: { send() {} },
    readLiveView: () => live,
    readCurrentView: () => ({ ...live, timeS: 0, mode: 'walk' as const }),
    onRingChange: () => () => {},
  } as unknown as App;
}

describe('ring-atlas v2 HUD (browser)', () => {
  it('mounts WCAG dialog & pill, renders O’Neill Option B strip map, active generator/habitat badges, safe teleport, Recenter & Copy Coord Link, and cleans up', async () => {
    await page.viewport(1440, 900);
    window.localStorage.removeItem(RING_ATLAS_STORAGE_KEY);
    const navigated: string[] = [];
    const copied: string[] = [];
    const teleports: Array<{ adjusted: string; s: number }> = [];

    const ctrl = attachRingAtlas(makeFakeApp(), {
      pathname: '/r/amber-hollow',
      origin: 'https://arcward.app',
      navigate: (url) => navigated.push(url),
      copyText: (text) => {
        copied.push(text);
      },
      onTeleport: (res) => teleports.push({ adjusted: res.adjusted, s: res.s }),
    });

    const trigger = document.querySelector<HTMLButtonElement>('[data-panel="ring-atlas"]');
    const dialog = document.querySelector<HTMLDialogElement>('dialog.aw-atlas-dialog');
    expect(trigger).toBeTruthy();
    expect(dialog).toBeTruthy();
    expect(ctrl.open).toBe(false);

    // Bare KeyZ does NOT open; Alt+Shift+Z opens dialog
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyZ', bubbles: true }));
    expect(ctrl.open).toBe(false);
    window.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'KeyZ', altKey: true, shiftKey: true, bubbles: true }),
    );
    expect(ctrl.open).toBe(true);
    expect(dialog?.open).toBe(true);

    // Active generator & habitat badges in modal header
    expect(dialog?.querySelector('[data-atlas-badge="generator"]')?.textContent).toBe(
      'Gen: oneill-banded-v1',
    );
    expect(dialog?.querySelector('[data-atlas-badge="habitat"]')?.textContent).toBe(
      "O'Neill 3+3 Banded",
    );

    // O'Neill Option B 3+3 SVG strip map renders 3 Land Strips + 3 Glass Window Strips, sector summary & hidden target marker
    const landRects = dialog?.querySelectorAll('[data-strip-kind="land"]') ?? [];
    const winRects = dialog?.querySelectorAll('[data-strip-kind="window"]') ?? [];
    expect(landRects.length).toBe(3);
    expect(winRects.length).toBe(3);
    expect(dialog?.querySelector('[data-strip-sector="land-1"]')).toBeTruthy();
    expect(dialog?.querySelector('[data-strip-sector="window-3"]')).toBeTruthy();
    const sectorSummary = dialog?.querySelector<HTMLElement>(
      '[data-atlas-sector-summary="option-b"]',
    );
    expect(sectorSummary?.hidden).toBe(false);
    expect(sectorSummary?.textContent).toContain("O'Neill 3+3 Sectors");
    const initialTarget = dialog?.querySelector<SVGElement>('[data-atlas-marker="target"]');
    expect(initialTarget?.getAttribute('display')).toBe('none');
    expect(initialTarget?.getAttribute('data-marker-shape')).toBe('diamond');
    expect(
      dialog?.querySelector('[data-atlas-marker="explorer"]')?.getAttribute('data-marker-shape'),
    ).toBe('circle');
    const landmarkShapes = new Set(
      Array.from(dialog?.querySelectorAll('[data-atlas-marker="landmark"]') ?? []).map((el) =>
        el.getAttribute('data-marker-shape'),
      ),
    );
    expect(landmarkShapes.has('square')).toBe(true);
    expect(landmarkShapes.has('triangle')).toBe(true);
    if (initialTarget) expect(getComputedStyle(initialTarget).display).toBe('none');

    // v3 Landmark Search, Category Filter (`All | Peaks | Coasts | Structures | Strips`) & 1-Click Copy Pin Link
    const filterGroup = dialog?.querySelector<HTMLElement>('[data-atlas-filter-group="landmarks"]');
    expect(filterGroup?.getAttribute('role')).toBe('group');
    const countEl = dialog?.querySelector<HTMLElement>('[data-atlas-landmark-count="true"]');
    expect(countEl?.getAttribute('aria-live')).toBe('polite');
    expect(countEl?.textContent).toBe('10 landmarks');

    const stripsChip = dialog?.querySelector<HTMLButtonElement>(
      'button[data-landmark-filter="strips"]',
    );
    stripsChip?.click();
    expect(stripsChip?.getAttribute('aria-pressed')).toBe('true');
    expect(countEl?.textContent).toBe('4 landmarks');

    const searchBox = dialog?.querySelector<HTMLInputElement>('[data-atlas-search="landmarks"]');
    expect(searchBox?.getAttribute('role')).toBe('searchbox');
    if (searchBox) {
      searchBox.value = 'Window Strip 1';
      searchBox.dispatchEvent(new Event('input', { bubbles: true }));
    }
    expect(countEl?.textContent).toBe('1 landmark');

    // Clicking Copy Pin Link on the filtered landmark copies exact pin URL & announces politely
    const pinCopyBtn = dialog?.querySelector<HTMLButtonElement>(
      '[data-landmark-id="strip-window-1"] button[data-action="copy-pin-link"]',
    );
    pinCopyBtn?.click();
    await new Promise((r) => setTimeout(r, 0));
    expect(copied.at(-1)).toContain('https://arcward.app/r/amber-hollow?');
    expect(copied.at(-1)).toContain('bands=6');
    expect(dialog?.querySelector('.aw-atlas-status')?.textContent).toContain('Copied pin link');

    // Clicking Warp on the glass window landmark safely nudges onto solid land in walk mode
    const pinWarpBtn = dialog?.querySelector<HTMLButtonElement>(
      '[data-landmark-id="strip-window-1"] button[data-action="warp-landmark"]',
    );
    pinWarpBtn?.click();
    expect(teleports.at(-1)?.adjusted).toBe('snapped-to-land');

    // Reset filter to All & verify WCAG 2.2 AA contrast (>= 4.5:1) on v3 chips, searchbox, sector summary & Copy Pin Link
    const allChip = dialog?.querySelector<HTMLButtonElement>('button[data-landmark-filter="all"]');
    allChip?.click();
    if (searchBox) {
      searchBox.value = '';
      searchBox.dispatchEvent(new Event('input', { bubbles: true }));
    }
    const mapPinBtn = dialog?.querySelector<HTMLButtonElement>(
      'button[data-action="copy-selected-pin-link"]',
    );
    for (const el of [allChip, stripsChip, searchBox, sectorSummary, mapPinBtn]) {
      if (el) {
        const st = getComputedStyle(el);
        expect(contrastRatio(st.color, st.backgroundColor)).toBeGreaterThanOrEqual(4.5);
      }
    }

    // Safe teleport onto a window strip in walk mode snaps onto Land Strip & announces via aria-live="polite"
    const tp = ctrl.teleportToCoord((20_480 * 3) / 12, 0);
    expect(tp.adjusted).toBe('snapped-to-land');
    expect(teleports.at(-1)?.adjusted).toBe('snapped-to-land');
    const statusEl = dialog?.querySelector<HTMLElement>('.aw-atlas-status');
    expect(statusEl?.getAttribute('aria-live')).toBe('polite');
    expect(statusEl?.textContent).toContain('Snapped off glass window strip');

    // 1-Click Recenter on Explorer clears target marker & announces coordinates
    const recenterBtn = dialog?.querySelector<HTMLButtonElement>('button[data-action="recenter"]');
    recenterBtn?.click();
    expect(statusEl?.textContent).toContain('Recentered on explorer');
    expect(dialog?.querySelector('[data-atlas-marker="target"]')?.getAttribute('display')).toBe(
      'none',
    );

    // 1-Click Copy Shareable Coord Link copies full URL with gen, ends=caps & bands=6
    const copyCoordBtn = dialog?.querySelector<HTMLButtonElement>(
      'button[data-action="copy-coord-link"]',
    );
    copyCoordBtn?.click();
    expect(copied.at(-1)).toContain('https://arcward.app/r/amber-hollow?');
    expect(copied.at(-1)).toContain('gen=oneill-banded-v1');
    expect(copied.at(-1)).toContain('ends=caps');
    expect(copied.at(-1)).toContain('bands=6');

    // Featured Worlds: 6 cards; clicking Launch on the 6th (/w/) navigates to shared world
    const launchBtns = Array.from(
      dialog?.querySelectorAll<HTMLButtonElement>('.aw-atlas-card .aw-atlas-btn-primary') ?? [],
    );
    expect(launchBtns.length).toBe(6);
    launchBtns[5]?.click();
    expect(navigated.at(-1)).toBe(
      '/w/amber-hollow?flags=live-presence,explorer-avatars,shared-edits',
    );

    // Save Current View bookmark via UI input + button
    const input = dialog?.querySelector<HTMLInputElement>('.aw-atlas-input');
    if (input) input.value = 'High Arch Dawn';
    const saveBtn = Array.from(dialog?.querySelectorAll<HTMLButtonElement>('button') ?? []).find(
      (b) => b.textContent === 'Save Current View',
    );
    saveBtn?.click();
    expect(ctrl.getBookmarks().length).toBe(1);
    expect(ctrl.getBookmarks()[0]?.label).toBe('High Arch Dawn');

    // Copy Share URL button copies full URL
    const copyUrlBtn = Array.from(
      dialog?.querySelectorAll<HTMLButtonElement>('.aw-atlas-item button') ?? [],
    ).find((b) => b.textContent === 'Copy URL');
    copyUrlBtn?.click();
    expect(copied.at(-1)).toContain('https://arcward.app/r/amber-hollow?');

    // Cross-tab storage event refreshes bookmarks
    window.localStorage.setItem(
      RING_ATLAS_STORAGE_KEY,
      JSON.stringify({
        v: 1,
        bookmarks: [
          {
            id: 'tab2-bm',
            ringKey: 'rama-habitat',
            pathKind: '/r',
            s: 500,
            u: 0,
            h: 20,
            yaw: 0,
            pitch: 0,
            label: 'From Tab 2',
            createdAt: 1000,
          },
        ],
      }),
    );
    window.dispatchEvent(new StorageEvent('storage', { key: RING_ATLAS_STORAGE_KEY }));
    expect(ctrl.getBookmarks().map((b) => b.id)).toEqual(['tab2-bm']);

    // #3103 Escape guards: IME composing, keyCode 229, modifiers, higher stacked dialog & Clean View do NOT close Atlas
    window.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'Escape', isComposing: true, bubbles: true }),
    );
    expect(ctrl.open).toBe(true);
    window.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'Escape', ctrlKey: true, bubbles: true }),
    );
    expect(ctrl.open).toBe(true);
    window.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'Escape', shiftKey: true, bubbles: true }),
    );
    expect(ctrl.open).toBe(true);

    const higherDialog = document.createElement('dialog');
    higherDialog.setAttribute('open', '');
    document.body.appendChild(higherDialog);
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', bubbles: true }));
    expect(ctrl.open).toBe(true);
    higherDialog.remove();

    // Clean View suppresses both Escape close and triggerBtn.focus() when closing
    document.documentElement.classList.add('aw-clean');
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', bubbles: true }));
    expect(ctrl.open).toBe(true);
    let triggerFocusedInCleanView = false;
    const origFocus = trigger ? trigger.focus.bind(trigger) : null;
    if (trigger) {
      trigger.focus = () => {
        triggerFocusedInCleanView = true;
      };
    }
    ctrl.setOpen(false);
    expect(ctrl.open).toBe(false);
    expect(triggerFocusedInCleanView).toBe(false);
    if (trigger && origFocus) trigger.focus = origFocus;
    document.documentElement.classList.remove('aw-clean');

    // Re-open & verify plain capture-phase Escape closes dialog cleanly and restores focus outside Clean View
    ctrl.setOpen(true);
    expect(ctrl.open).toBe(true);
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', bubbles: true }));
    expect(ctrl.open).toBe(false);
    expect(dialog?.open).toBe(false);

    // Primary button WCAG 2.2 AA contrast (>= 4.5:1) & #3103 forced-colors stylesheet guarantees
    const primaryBtn = dialog?.querySelector<HTMLButtonElement>('.aw-atlas-btn-primary');
    if (primaryBtn) {
      const st = getComputedStyle(primaryBtn);
      expect(contrastRatio(st.color, st.backgroundColor)).toBeGreaterThanOrEqual(4.5);
    }
    expect(contrastRatio('rgb(248, 250, 252)', 'rgb(3, 105, 161)')).toBeGreaterThanOrEqual(4.5);

    // Docked centered below COMPASS clear of top-left RING picker; yields below O'Neill / first-light bars
    const styleEl = document.querySelector('style[data-aw-ring-atlas-style]');
    expect(styleEl?.textContent).not.toContain('#0284c7');
    expect(styleEl?.textContent).toContain('background: ButtonFace;');
    expect(styleEl?.textContent).toContain('background: Field;');
    expect(styleEl?.textContent).toContain('outline: 2px solid Highlight;');
    expect(styleEl?.textContent).toContain('top: 60px;');
    expect(styleEl?.textContent).toContain('left: 50%;');
    expect(styleEl?.textContent).toContain('transform: translateX(-50%);');
    expect(getComputedStyle(trigger as HTMLElement).top).toBe('60px');

    const oneillPill = document.createElement('div');
    oneillPill.className = 'aw-oneill-pill';
    document.body.appendChild(oneillPill);
    expect(getComputedStyle(trigger as HTMLElement).top).toBe('108px');
    oneillPill.hidden = true;
    expect(getComputedStyle(trigger as HTMLElement).top).toBe('60px');
    oneillPill.remove();

    const firstLight = document.createElement('div');
    firstLight.className = 'aw-first-light';
    document.body.appendChild(firstLight);
    expect(getComputedStyle(trigger as HTMLElement).top).toBe('108px');
    firstLight.hidden = true;
    expect(getComputedStyle(trigger as HTMLElement).top).toBe('60px');
    firstLight.remove();

    // v4: 3-tier top-center stacking (108px -> 152px -> 196px) vs .aw-live-presence + wide 340px Share/Help/Options,
    // 390x844 mobile dialog clamp (0 px horizontal overflow), and body.aw-clean hiding both trigger & open dialog.
    const overlaps = (a: DOMRect, b: DOMRect): boolean =>
      a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
    const stubs: HTMLElement[] = [];
    const addStub = (cls: string, css: string): HTMLElement => {
      const el = document.createElement('div');
      el.className = cls;
      el.style.cssText = css;
      document.body.appendChild(el);
      stubs.push(el);
      return el;
    };
    const livePresence = addStub(
      'aw-live-presence',
      'position:fixed;top:60px;left:50%;transform:translateX(-50%);width:220px;height:36px;',
    );
    const wideShare = addStub(
      'aw-panel aw-p-share',
      'position:fixed;top:12px;right:12px;width:340px;height:38px;',
    );
    const helpBtn = addStub(
      'aw-panel aw-p-help',
      'position:fixed;top:58px;right:12px;width:84px;height:36px;',
    );
    const optBtn = addStub(
      'aw-panel aw-p-options',
      'position:fixed;top:102px;right:12px;width:96px;height:36px;',
    );
    const compass = addStub(
      'aw-panel aw-p-compass',
      'position:fixed;top:12px;left:50%;transform:translateX(-50%);width:260px;height:40px;',
    );
    try {
      expect(getComputedStyle(trigger as HTMLElement).top).toBe('108px');
      const tr = (trigger as HTMLElement).getBoundingClientRect();
      for (const peer of [livePresence, wideShare, helpBtn, optBtn, compass]) {
        expect(overlaps(tr, peer.getBoundingClientRect())).toBe(false);
      }

      const stackedOneill = addStub(
        'aw-oneill-pill',
        'position:fixed;top:108px;left:50%;transform:translateX(-50%);width:220px;height:36px;',
      );
      expect(getComputedStyle(trigger as HTMLElement).top).toBe('152px');
      expect(
        overlaps(
          (trigger as HTMLElement).getBoundingClientRect(),
          stackedOneill.getBoundingClientRect(),
        ),
      ).toBe(false);

      const stackedFirstLight = addStub(
        'aw-first-light',
        'position:fixed;top:152px;left:50%;transform:translateX(-50%);width:220px;height:36px;',
      );
      expect(getComputedStyle(trigger as HTMLElement).top).toBe('196px');
      expect(
        overlaps(
          (trigger as HTMLElement).getBoundingClientRect(),
          stackedFirstLight.getBoundingClientRect(),
        ),
      ).toBe(false);

      // Mobile 390x844 clamp: rapid close -> reopen survives async stale <dialog> 'close' task,
      // trigger meets >= 36px touch target, and open dialog stays strictly within 8..382px (0 px horizontal overflow).
      await page.viewport(390, 844);
      ctrl.setOpen(true);
      ctrl.setOpen(false);
      ctrl.setOpen(true);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(ctrl.open).toBe(true);
      expect(dialog?.open).toBe(true);
      expect((trigger as HTMLElement).getBoundingClientRect().height).toBeGreaterThanOrEqual(35.5);
      if (dialog) {
        const dr = dialog.getBoundingClientRect();
        expect(dr.width).toBeGreaterThan(280);
        expect(dr.left).toBeGreaterThanOrEqual(8);
        expect(dr.right).toBeLessThanOrEqual(382);
        expect(dr.top).toBeGreaterThanOrEqual(0);
        expect(dr.bottom).toBeLessThanOrEqual(844);
      }

      // body.aw-clean hides BOTH trigger and open dialog cleanly.
      document.body.classList.add('aw-clean');
      expect(getComputedStyle(trigger as HTMLElement).display).toBe('none');
      if (dialog) expect(getComputedStyle(dialog).display).toBe('none');
      document.body.classList.remove('aw-clean');
    } finally {
      for (const el of stubs) el.remove();
      document.body.classList.remove('aw-clean');
      await page.viewport(1440, 900);
    }

    // Clean teardown removes trigger, dialog, and ref-counted <style>
    ctrl.stop();
    expect(document.querySelector('[data-panel="ring-atlas"]')).toBeNull();
    expect(document.querySelector('dialog.aw-atlas-dialog')).toBeNull();
    expect(document.querySelector('style[data-aw-ring-atlas-style]')).toBeNull();
    window.localStorage.removeItem(RING_ATLAS_STORAGE_KEY);
  });

  it('plans routes inside dialog with WCAG contrast, SVG seam-safe polyline, touch targets at 390x844, and setWaypoint (#5989)', async () => {
    await page.viewport(1440, 900);
    const simSent: unknown[] = [];
    const base = makeFakeApp({ ends: 'caps', bands: 6, generator: 'oneill-banded-v1' });
    const appWithSim = {
      ...base,
      sim: {
        send: (m: unknown) => simSent.push(m),
        on: () => () => {},
      },
    } as unknown as App;

    const ctrl = attachRingAtlas(appWithSim, {
      pathname: '/r/amber-hollow',
      origin: 'https://arcward.app',
      storage: null,
      journeyAvailability: () => ({ unlockedModes: ['walk', 'flycycle'], lockedModes: [] }),
    });
    try {
      ctrl.setOpen(true);

      const dialog = document.querySelector<HTMLDialogElement>('dialog.aw-atlas-dialog');
      const journeySec = dialog?.querySelector<HTMLElement>('[data-section="atlas-journey"]');
      expect(journeySec).toBeTruthy();

      const planBtn = journeySec?.querySelector<HTMLButtonElement>(
        'button[data-action="plan-journey"]',
      );
      expect(planBtn).toBeTruthy();
      planBtn?.click();
      await new Promise((r) => setTimeout(r, 20));

      const directCard = journeySec?.querySelector<HTMLElement>('[data-journey-option="direct"]');
      expect(directCard).toBeTruthy();
      expect(journeySec?.querySelector('[data-journey-distance="direct"]')?.textContent).toContain(
        'Surface travelled:',
      );
      expect(dialog?.querySelector('[data-atlas-route="direct"]')).toBeTruthy();

      if (planBtn) {
        const st = getComputedStyle(planBtn);
        expect(contrastRatio(st.color, st.backgroundColor)).toBeGreaterThanOrEqual(4.5);
      }

      const startBtn = journeySec?.querySelector<HTMLButtonElement>(
        'button[data-action="start-journey"]',
      );
      expect(startBtn).toBeTruthy();
      expect(startBtn?.disabled).toBe(false);
      startBtn?.click();
      expect(simSent.some((m) => (m as { type?: string }).type === 'setWaypoint')).toBe(true);

      await page.viewport(390, 844);
      const modeChip = journeySec?.querySelector<HTMLElement>('[data-journey-mode="walk"]');
      expect(modeChip?.getBoundingClientRect().height).toBeGreaterThanOrEqual(43.5);
    } finally {
      await page.viewport(1440, 900);
      ctrl.stop();
    }
  });

  it('stacks controls-guide, options-drawer, ring-atlas, and first-light:next without 390x844 overlap and meets 44px targets (#6082)', async () => {
    await page.viewport(390, 844);
    const base = makeFakeApp({ ends: 'caps', bands: 6, generator: 'oneill-banded-v1' });
    const flags = ['options-drawer', 'controls-guide', 'ring-atlas', 'vista-hunts'];
    const multiApp = {
      ...base,
      address: { ring: 'amber-hollow', overrides: {}, flags },
      flags,
      quality: 'high',
      qualityPreset: 'high',
    } as unknown as App;

    const stopCg = attachControlsGuideStub(multiApp);
    const optCtrl = attachOptionsDrawer(multiApp, { availableFlags: [] });
    const atlasCtrl = attachRingAtlas(multiApp, {
      pathname: '/r/amber-hollow',
      origin: 'https://arcward.app',
      storage: null,
    });
    const discoveryCtrl = attachDiscoveryGoals({
      app: multiApp,
      hasActiveFlag: (f) => f === 'vista-hunts',
      promptTimeoutMs: 0,
    });

    try {
      window.dispatchEvent(new CustomEvent('first-light:next', { detail: {} }));

      const cgBtn = document.querySelector<HTMLElement>('.aw-cg-trigger');
      const optBtn = document.querySelector<HTMLElement>('.aw-opt-trigger');
      const atlasBtn = document.querySelector<HTMLElement>('.aw-atlas-trigger');
      const flNext = document.querySelector<HTMLElement>('.aw-fl-next');
      const launchers = [cgBtn, optBtn, atlasBtn, flNext].filter(
        (el): el is HTMLElement => el !== null,
      );
      expect(launchers).toHaveLength(4);

      const rects = launchers
        .map((el) => ({ el, rect: el.getBoundingClientRect() }))
        .sort((a, b) => a.rect.top - b.rect.top);
      for (const { rect } of rects) {
        expect(rect.width).toBeGreaterThan(0);
        expect(rect.height).toBeGreaterThanOrEqual(43.5);
        expect(rect.left).toBeGreaterThanOrEqual(0);
        expect(rect.right).toBeLessThanOrEqual(390.5);
      }
      for (let i = 0; i < rects.length - 1; i += 1) {
        const cur = rects[i];
        const next = rects[i + 1];
        if (cur && next) {
          expect(cur.rect.bottom).toBeLessThanOrEqual(next.rect.top + 0.5);
        }
      }

      expect(flNext ? getComputedStyle(flNext).zIndex : '').toBe('50');
      const flActionBtn = flNext?.querySelector<HTMLElement>('.aw-fl-next-btn');
      const flCloseBtn = flNext?.querySelector<HTMLElement>('.aw-fl-next-close');
      expect(flActionBtn?.getBoundingClientRect().height).toBeGreaterThanOrEqual(43.5);
      expect(flCloseBtn?.getBoundingClientRect().height).toBeGreaterThanOrEqual(43.5);
      expect(flCloseBtn?.getBoundingClientRect().width).toBeGreaterThanOrEqual(43.5);
    } finally {
      discoveryCtrl.stop();
      atlasCtrl.stop();
      optCtrl.stop();
      stopCg();
      await page.viewport(1440, 900);
    }
  });
});
