// Real Chromium DOM & accessibility test for `?flags=fast-travel` (#331, #2219).
import type { RingSpec } from '@arcward/core';
import { afterEach, describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import type { App } from '../app.ts';
import { FAST_TRAVEL_FLAG } from '../flags/fast-travel.ts';
import { attachFastTravel, type FastTravelController } from './boot.ts';
import {
  FAST_TRAVEL_BEACON_EVENT,
  FAST_TRAVEL_RELAY_EVENT,
  FAST_TRAVEL_STORAGE_KEY,
} from './model.ts';

function rectsOverlap(a: DOMRect, b: DOMRect): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

function makeSpec(): RingSpec {
  return {
    gen: 'test',
    name: 'velvet-ridge',
    seed: 19n,
    ringClass: 'bishop',
    radiusM: 1_000_000,
    widthM: 64_000,
    circumferenceM: 262_144,
    gravityG: 1,
    spinMps: 3_131,
    rotationS: 2_007,
    star: {
      starClass: 'yellow',
      luminositySun: 1,
      colorRGB: [1, 0.98, 0.94],
      angularRadiusRad: 0.0046,
    },
    light: { kind: 'orbital', orbit: { tiltRad: 0.05, dayLengthS: 2_007, phase: 0 } },
    oceanFraction: 0.4,
    atmosphere: { density: 1, tintRGB: [0.5, 0.78, 1], haze: 0.2 },
    condition: 'pristine',
    rimWallHeightM: 50_000,
  };
}

let activeCtrl: FastTravelController | null = null;

afterEach(() => {
  activeCtrl?.stop();
  activeCtrl = null;
  document.documentElement.classList.remove('aw-clean');
  document.body.classList.remove('aw-clean');
  window.localStorage.removeItem(FAST_TRAVEL_STORAGE_KEY);
});

describe('fast-travel browser DOM, zero-overlap dock, Alt+Shift+2 & Escape (#331)', () => {
  it('mounts left-center trigger pill, opens native dialog via Alt+Shift+2, saves bookmarks & cleans up', async () => {
    await page.viewport(1440, 900);
    const simSent: unknown[] = [];
    const app = {
      spec: makeSpec(),
      address: { ring: 'velvet-ridge', overrides: {}, flags: [FAST_TRAVEL_FLAG] },
      flags: [FAST_TRAVEL_FLAG],
      sim: {
        send: (msg: unknown) => simSent.push(msg),
        on: () => () => {},
      },
      readCurrentView: () => ({
        pos: { ts0: 2, s: 10, u: 0, h: 80 },
        look: [0, 0] as const,
        timeS: 0,
        mode: 'walk' as const,
      }),
      onRingChange: () => () => {},
    } as unknown as App;

    activeCtrl = attachFastTravel(app, {
      reducedMotion: true,
      sampleHeightM: (_ts0, _s, u) => 40 + u * 0.01,
    });

    const host = document.querySelector<HTMLElement>('.aw-ft-host');
    expect(host).not.toBeNull();
    const cs = getComputedStyle(host as HTMLElement);
    expect(cs.position).toBe('fixed');
    expect(cs.left).toBe('14px');

    // Clean View hides the trigger host cleanly via html.aw-clean and body.aw-clean
    document.documentElement.classList.add('aw-clean');
    expect(getComputedStyle(host as HTMLElement).display).toBe('none');
    document.documentElement.classList.remove('aw-clean');
    expect(getComputedStyle(host as HTMLElement).display).not.toBe('none');

    document.body.classList.add('aw-clean');
    expect(getComputedStyle(host as HTMLElement).display).toBe('none');
    document.body.classList.remove('aw-clean');
    expect(getComputedStyle(host as HTMLElement).display).not.toBe('none');

    // Bare Digit2 is ignored; Alt+Shift+2 opens dialog
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Digit2', bubbles: true }));
    expect(activeCtrl.open).toBe(false);

    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        code: 'Digit2',
        altKey: true,
        shiftKey: true,
        bubbles: true,
      }),
    );
    expect(activeCtrl.open).toBe(true);
    const dialog = document.querySelector<HTMLDialogElement>('dialog.aw-ft-dialog');
    expect(dialog?.open).toBe(true);

    // Save bookmark & verify DOM renders it
    const saved = activeCtrl.saveCurrentBookmark('Ridge Look');
    expect(saved?.name).toBe('Ridge Look');
    expect(dialog?.textContent).toContain('Ridge Look');

    // Arrival Altitude selector updates aria-pressed & applies chosen fly altitude on warp
    const cruiseBtn = dialog?.querySelector<HTMLButtonElement>(
      'button[data-arrival-profile="low-cruise"]',
    );
    expect(cruiseBtn).not.toBeNull();
    cruiseBtn?.click();
    expect(activeCtrl.arrivalProfile).toBe('low-cruise');
    expect(cruiseBtn?.getAttribute('aria-pressed')).toBe('true');

    // Curated generator destinations render inside the dialog
    await activeCtrl.refreshDestinations();
    expect(activeCtrl.curatedDestinations).toHaveLength(3);
    const curatedSection = dialog?.querySelector<HTMLElement>('[data-ft-section="curated"]');
    expect(curatedSection?.hidden).toBe(false);
    expect(curatedSection?.querySelectorAll('.aw-ft-card').length).toBe(3);

    // Paste & Go Coordinate / Deep-Link Importer handles invalid feedback & valid warp cleanly
    const importInput = dialog?.querySelector<HTMLInputElement>('[data-ft-import-input="true"]');
    const importBtn = dialog?.querySelector<HTMLButtonElement>('button[data-action="import-warp"]');
    const statusEl = dialog?.querySelector<HTMLElement>('.aw-ft-status');
    expect(importInput).not.toBeNull();
    expect(importBtn).not.toBeNull();
    expect(statusEl?.getAttribute('aria-live')).toBe('polite');

    if (importInput) importInput.value = 'not-a-coord';
    importBtn?.click();
    expect(statusEl?.textContent).toContain('Unrecognized format');
    expect(activeCtrl.open).toBe(true);

    if (importInput) importInput.value = '?s=12000&u=350&alt=260';
    importBtn?.click();
    expect(activeCtrl.history.length).toBeGreaterThanOrEqual(1);
    expect(statusEl?.textContent).toContain('Arrived at Imported Link');

    // Re-open dialog via Alt+Shift+2 and verify Back button enabled from history
    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        code: 'Digit2',
        altKey: true,
        shiftKey: true,
        bubbles: true,
      }),
    );
    expect(activeCtrl.open).toBe(true);
    const backBtn = dialog?.querySelector<HTMLButtonElement>('button[data-action="warp-back"]');
    expect(backBtn?.disabled).toBe(false);

    // Capture-phase Escape closes dialog cleanly
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', bubbles: true }));
    expect(activeCtrl.open).toBe(false);
    expect(dialog?.open).toBe(false);

    // Idempotent teardown removes DOM and ref-counted style tag
    activeCtrl.stop();
    expect(document.querySelector('.aw-ft-host')).toBeNull();
    expect(document.querySelector('dialog.aw-ft-dialog')).toBeNull();
    expect(document.getElementById('aw-fast-travel-styles')).toBeNull();
  });

  it('supports v4 category chips, searchbox, 5-jump breadcrumb, Option B Axis Vista & 0 px HUD overlap at 1440x900', async () => {
    await page.viewport(1440, 900);
    const oneillOdd: RingSpec = {
      ...makeSpec(),
      name: 'island-three-banded',
      generator: 'oneill-banded-v1',
      ends: 'caps',
      bands: 3,
      radiusM: 1_200,
      widthM: 32_000,
      circumferenceM: 20_480,
      rimWallHeightM: 0,
    };

    let currentPose = {
      pos: { ts0: 26, s: 44, u: 0, h: 32 },
      look: [0, 0] as const,
      timeS: 0,
      mode: 'walk' as 'walk' | 'fly',
    };
    const app = {
      spec: oneillOdd,
      address: { ring: oneillOdd.name, overrides: {}, flags: [FAST_TRAVEL_FLAG] },
      flags: [FAST_TRAVEL_FLAG],
      sim: {
        send: (msg: Record<string, unknown>) => {
          if (msg.type === 'teleport' && msg.pos) {
            currentPose = { ...currentPose, pos: msg.pos as typeof currentPose.pos };
          }
          if (msg.type === 'setMode' && (msg.mode === 'fly' || msg.mode === 'walk')) {
            currentPose = { ...currentPose, mode: msg.mode };
          }
        },
        on: () => () => {},
      },
      readCurrentView: () => currentPose,
      onRingChange: () => () => {},
    } as unknown as App;

    activeCtrl = attachFastTravel(app, {
      reducedMotion: true,
      sampleHeightM: () => 22,
    });
    activeCtrl.setOpen(true);
    await activeCtrl.refreshDestinations();

    const host = document.querySelector<HTMLElement>('.aw-ft-host');
    const dialog = document.querySelector<HTMLDialogElement>('dialog.aw-ft-dialog');
    expect(host).not.toBeNull();
    expect(dialog?.open).toBe(true);

    // 1. O'Neill Option B odd bands=3 -> 3 Land Strip cards + 1 ceiling-safe Axis Vista (0.85 R) card
    const stripSection = dialog?.querySelector<HTMLElement>('[data-ft-section="oneill-strips"]');
    expect(stripSection?.hidden).toBe(false);
    expect(stripSection?.querySelectorAll('[data-kind="land-strip"]').length).toBe(3);
    const axisCard = stripSection?.querySelector<HTMLElement>('[data-oneill-axis-vista="true"]');
    expect(axisCard?.textContent).toContain('Axis Vista (0.85 R)');

    // 2. Category filter chips + searchbox + Clear button + aria-live match count
    const aridChip = dialog?.querySelector<HTMLButtonElement>(
      'button[data-ft-category="arid-volcanic"]',
    );
    expect(aridChip).not.toBeNull();
    aridChip?.click();
    expect(aridChip?.getAttribute('aria-pressed')).toBe('true');
    expect(dialog?.textContent).toContain('Painted Hoodoo Amphitheater');

    const searchInput = dialog?.querySelector<HTMLInputElement>('[data-ft-search="true"]');
    const clearBtn = dialog?.querySelector<HTMLButtonElement>('button[data-action="clear-search"]');
    const countEl = dialog?.querySelector<HTMLElement>('[data-ft-filter-count="true"]');
    expect(searchInput?.getAttribute('role')).toBe('searchbox');
    expect(countEl?.getAttribute('aria-live')).toBe('polite');
    if (searchInput) {
      searchInput.value = 'hoodoo';
      searchInput.dispatchEvent(new Event('input', { bubbles: true }));
    }
    expect(clearBtn?.disabled).toBe(false);
    expect(countEl?.textContent).toContain('hoodoo');
    clearBtn?.click();
    expect(searchInput?.value).toBe('');
    dialog?.querySelector<HTMLButtonElement>('button[data-ft-category="all"]')?.click();
    expect(activeCtrl.curatedDestinations).toHaveLength(3);

    // 3. Recent Jumps Breadcrumb caps at 5 chips and 1-click Jump Back warps cleanly
    for (let i = 1; i <= 6; i++) {
      activeCtrl.warpTo(
        { pos: { ts0: 26 + i * 10, s: 0, u: 0, h: 120 + i * 10 }, look: [0, 0], mode: 'fly' },
        `Hop ${i}`,
      );
    }
    activeCtrl.setOpen(true);
    const breadcrumb = dialog?.querySelector<HTMLElement>('[data-ft-breadcrumb="true"]');
    expect(breadcrumb?.hidden).toBe(false);
    const crumbs = breadcrumb?.querySelectorAll<HTMLButtonElement>('button[data-ft-jump-back]');
    expect(crumbs?.length).toBe(5);
    crumbs?.[0]?.click();
    expect(activeCtrl.open).toBe(false);

    // 4. Zero-overlap bounding-box check at 1440x900 against top pills, 2-row captions & toast
    activeCtrl.setOpen(true);
    const fixtures: HTMLElement[] = [];
    const mountFixed = (className: string, css: Partial<CSSStyleDeclaration>): HTMLElement => {
      const el = document.createElement('div');
      el.className = className;
      el.style.position = 'fixed';
      Object.assign(el.style, css);
      document.body.appendChild(el);
      fixtures.push(el);
      return el;
    };
    try {
      const oneillPill = mountFixed('aw-oneill-pill', {
        top: '62px',
        left: '50%',
        transform: 'translateX(-50%)',
        width: '260px',
        height: '32px',
      });
      const firstLight = mountFixed('aw-first-light', {
        top: '104px',
        left: '50%',
        transform: 'translateX(-50%)',
        width: '280px',
        height: '34px',
      });
      const captions = mountFixed('aw-panel aw-p-audio-captions', {
        bottom: '14px',
        left: '50%',
        transform: 'translateX(-50%)',
        width: '320px',
        height: '76px',
      });
      const cap1 = document.createElement('div');
      cap1.className = 'aw-cap-pill';
      cap1.textContent = 'Wind across highland rim';
      const cap2 = document.createElement('div');
      cap2.className = 'aw-cap-pill';
      cap2.textContent = 'Distant surf below';
      captions.append(cap1, cap2);

      const toast = mountFixed('aw-toast aw-show', {
        bottom: '110px',
        left: '50%',
        transform: 'translateX(-50%)',
        width: '260px',
        height: '36px',
      });

      const hostRect = (host as HTMLElement).getBoundingClientRect();
      const dialogRect = (dialog as HTMLDialogElement).getBoundingClientRect();
      for (const hud of [oneillPill, firstLight, captions, toast]) {
        const hudRect = hud.getBoundingClientRect();
        expect(rectsOverlap(hostRect, hudRect)).toBe(false);
        expect(rectsOverlap(dialogRect, hudRect)).toBe(false);
      }
    } finally {
      for (const el of fixtures) el.remove();
    }

    // 5. v5 Live Shelter Beacon & Online Relay destinations render inside dialog (0 new floating pills)
    const liveSection = dialog?.querySelector<HTMLElement>('[data-ft-section="live-beacons"]');
    expect(liveSection?.hidden).toBe(true);
    document.dispatchEvent(
      new CustomEvent(FAST_TRAVEL_BEACON_EVENT, {
        bubbles: true,
        detail: {
          pos: { ts0: 26, s: 20, u: 0, h: 30 },
          label: 'Shelter Beacon',
        },
      }),
    );
    document.dispatchEvent(
      new CustomEvent(FAST_TRAVEL_RELAY_EVENT, {
        bubbles: true,
        detail: {
          stationId: 'rim-alpha',
          stage: 'online',
          worldPos: { ts0: 30, s: 10, u: 120, h: 45 },
        },
      }),
    );
    expect(liveSection?.hidden).toBe(false);
    expect(activeCtrl.liveDestinations).toHaveLength(2);
    expect(liveSection?.textContent).toContain('Jump to Shelter Beacon');
    expect(liveSection?.textContent).toContain('Jump to Online Relay · rim-alpha');
    expect(document.querySelectorAll('.aw-ft-host')).toHaveLength(1);

    const relayWarpBtn = liveSection?.querySelector<HTMLButtonElement>(
      'button[data-action="warp-online-relay"]',
    );
    relayWarpBtn?.click();
    expect(activeCtrl.open).toBe(false);
  });

  it('supports v6 defaulted Option B 3L+3W shortcuts, 0 px overlap vs Live-Presence & 4-panel top-right, 390x844 mobile clamp & body.aw-clean dialog hide', async () => {
    await page.viewport(1440, 900);
    const defaultedOptionB: RingSpec = {
      ...makeSpec(),
      name: 'island-three-default-v6',
      generator: 'oneill-banded-v1',
      ends: 'caps',
      bands: undefined,
      radiusM: 1_200,
      widthM: 32_000,
      circumferenceM: 20_480,
      rimWallHeightM: 0,
    };

    const app = {
      spec: defaultedOptionB,
      address: { ring: defaultedOptionB.name, overrides: {}, flags: [FAST_TRAVEL_FLAG] },
      flags: [FAST_TRAVEL_FLAG],
      sim: {
        send: () => {},
        on: () => () => {},
      },
      readCurrentView: () => ({
        pos: { ts0: 26, s: 44, u: 0, h: 32 },
        look: [0, 0] as const,
        timeS: 0,
        mode: 'walk' as const,
      }),
      onRingChange: () => () => {},
    } as unknown as App;

    activeCtrl = attachFastTravel(app, {
      reducedMotion: true,
      sampleHeightM: () => 22,
    });
    activeCtrl.setOpen(true);
    await activeCtrl.refreshDestinations();

    const host = document.querySelector<HTMLElement>('.aw-ft-host');
    const dialog = document.querySelector<HTMLDialogElement>('dialog.aw-ft-dialog');
    expect(host).not.toBeNull();
    expect(dialog?.open).toBe(true);
    if (!host || !dialog) {
      throw new Error('Expected fast-travel host and dialog');
    }

    // Defaulted Option B renders 3 Land Strip shortcuts even when bands is omitted
    const stripSection = dialog.querySelector<HTMLElement>('[data-ft-section="oneill-strips"]');
    expect(stripSection?.hidden).toBe(false);
    expect(stripSection?.querySelectorAll('[data-kind="land-strip"]').length).toBe(3);

    // 0 px overlap at 1440x900 against live top-right 4-panel cluster + top-center Live-Presence + MCPC
    const fixtures: HTMLElement[] = [];
    const mountFixed = (className: string, css: Partial<CSSStyleDeclaration>): HTMLElement => {
      const el = document.createElement('div');
      el.className = className;
      el.style.position = 'fixed';
      Object.assign(el.style, css);
      document.body.appendChild(el);
      fixtures.push(el);
      return el;
    };

    try {
      const share = mountFixed('aw-panel aw-p-share', {
        top: '12px',
        right: '12px',
        width: '340px',
        height: '44px',
      });
      const help = mountFixed('aw-panel aw-p-help', {
        top: '12px',
        right: '360px',
        width: '68px',
        height: '40px',
      });
      const options = mountFixed('aw-panel aw-p-options', {
        top: '12px',
        right: '436px',
        width: '88px',
        height: '40px',
      });
      const presence = mountFixed('aw-live-presence', {
        top: '64px',
        left: '50%',
        transform: 'translateX(-50%)',
        width: '200px',
        height: '36px',
      });
      const mcpc = mountFixed('aw-mcpc-trigger', {
        top: '108px',
        left: '50%',
        transform: 'translateX(-50%)',
        width: '180px',
        height: '36px',
      });

      const hostRect = host.getBoundingClientRect();
      const dialogRect = dialog.getBoundingClientRect();
      for (const hud of [share, help, options, presence, mcpc]) {
        const hudRect = hud.getBoundingClientRect();
        expect(rectsOverlap(hostRect, hudRect)).toBe(false);
        expect(rectsOverlap(dialogRect, hudRect)).toBe(false);
      }

      // 390x844 mobile viewport: 0 px horizontal overflow on both host pill and open dialog,
      // and >= 36px tap height on dialog buttons/chips
      await page.viewport(390, 844);
      const mobHostRect = host.getBoundingClientRect();
      const mobDialogRect = dialog.getBoundingClientRect();
      expect(mobHostRect.left).toBeGreaterThanOrEqual(0);
      expect(mobHostRect.right).toBeLessThanOrEqual(390);
      expect(mobDialogRect.left).toBeGreaterThanOrEqual(0);
      expect(mobDialogRect.right).toBeLessThanOrEqual(390);
      const mobBtn = dialog.querySelector<HTMLButtonElement>('.aw-ft-btn');
      if (mobBtn) {
        expect(mobBtn.getBoundingClientRect().height).toBeGreaterThanOrEqual(35.5);
      }

      // body.aw-clean hides BOTH .aw-ft-host AND open dialog.aw-ft-dialog cleanly
      document.body.classList.add('aw-clean');
      expect(getComputedStyle(host).display).toBe('none');
      expect(getComputedStyle(dialog).display).toBe('none');
    } finally {
      document.body.classList.remove('aw-clean');
      for (const el of fixtures) el.remove();
      await page.viewport(1440, 900);
    }
  });
});
