import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { discoverPanels, mountUi } from '../../mount.ts';
import { FIXTURE_FLAG_HUB_CATALOG } from './flag-hub.fixture.ts';
import { mountFlagHubPanel } from './panel.ts';
import {
  FLAG_HUB_APPLY_EVENT,
  FLAG_HUB_CONTROLS,
  FLAG_HUB_EVENT,
  FLAG_HUB_FLAG,
  FLAG_HUB_MILESTONES,
  FLAG_HUB_PRESETS,
  FLAG_HUB_READY_EVENT,
  FLAG_HUB_WORKBENCHES,
  type FlagHubApplyDetail,
} from './types.ts';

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

describe('ui/panels/flag-hub Chromium', () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()?.();
  });

  function setup() {
    const uiRoot = document.createElement('div');
    uiRoot.className = 'aw-ui';
    const host = document.createElement('section');
    host.className = 'aw-panel aw-p-flag-hub';
    uiRoot.appendChild(host);
    document.body.appendChild(uiRoot);
    const handle = mountFlagHubPanel(host, { entries: FIXTURE_FLAG_HUB_CATALOG });
    cleanups.push(() => {
      handle.destroy();
      uiRoot.remove();
    });
    return { uiRoot, host, handle };
  }

  it('stays dormant with zero DOM/style until activated, groups 5 milestones, applies presets & emits FLAG_HUB_APPLY_EVENT', () => {
    let readyCount = 0;
    const applied: FlagHubApplyDetail[] = [];
    const onReady = () => {
      readyCount++;
    };
    const onApply = (ev: Event) => {
      applied.push((ev as CustomEvent<FlagHubApplyDetail>).detail);
    };
    document.addEventListener(FLAG_HUB_READY_EVENT, onReady);
    document.addEventListener(FLAG_HUB_APPLY_EVENT, onApply);
    cleanups.push(() => {
      document.removeEventListener(FLAG_HUB_READY_EVENT, onReady);
      document.removeEventListener(FLAG_HUB_APPLY_EVENT, onApply);
    });

    const { uiRoot, host, handle } = setup();
    expect(readyCount).toBe(1);
    expect(host.hidden).toBe(true);
    expect(host.childElementCount).toBe(0);
    expect(document.getElementById('aw-flag-hub-style')).toBeNull();

    document.dispatchEvent(
      new CustomEvent(FLAG_HUB_EVENT, {
        detail: {
          visible: true,
          open: false,
          activeFlags: [FLAG_HUB_FLAG, 'walking-skeleton', 'fauna'],
          keepHubFlag: true,
        },
      }),
    );
    expect(host.hidden).toBe(false);

    const openBtn = host.querySelector<HTMLButtonElement>('button.aw-flaghub-open');
    expect(openBtn).toBeTruthy();
    expect(openBtn?.textContent).toBe('Flags (2)');
    if (openBtn) {
      const st = getComputedStyle(openBtn);
      expect(contrastRatio(st.color, st.backgroundColor)).toBeGreaterThanOrEqual(4.5);
    }

    openBtn?.click();
    const dialog = host.querySelector<HTMLDialogElement>('dialog.aw-flaghub-dialog');
    expect(dialog?.open).toBe(true);
    expect(dialog?.getAttribute('closedby')).toBe('any');
    expect(host.querySelectorAll('input, textarea, select')).toHaveLength(0);

    const milestoneHeaders = [...host.querySelectorAll('.aw-flaghub-group-title')].map(
      (n) => n.textContent,
    );
    expect(milestoneHeaders).toEqual(
      FLAG_HUB_MILESTONES.filter((m) => m.id !== 'other').map((m) => m.label),
    );

    const presetButtons = [...host.querySelectorAll<HTMLButtonElement>('button.aw-flaghub-preset')];
    expect(presetButtons).toHaveLength(FLAG_HUB_PRESETS.length);
    const workbenchLinks = [...host.querySelectorAll<HTMLAnchorElement>('a.aw-flaghub-wb')];
    expect(workbenchLinks).toHaveLength(FLAG_HUB_WORKBENCHES.length);
    expect(
      host.querySelector<HTMLAnchorElement>('a[data-flaghub-wb="ui-m3-m6"]')?.getAttribute('href'),
    ).toBe('/wb/ui/m3-m6.html');
    expect(host.querySelector('button[data-flaghub-flag="gear"]')).toBeTruthy();
    expect(host.querySelector('button[data-flaghub-flag="audio-stings"]')).toBeTruthy();
    expect(host.querySelector('button[data-flaghub-flag="caves-lighting"]')).toBeTruthy();
    expect(host.querySelector('button[data-flaghub-flag="system-space"]')).toBeTruthy();
    for (const el of [
      ...presetButtons,
      ...host.querySelectorAll<HTMLButtonElement>('button.aw-flaghub-chip'),
      ...workbenchLinks,
    ]) {
      const st = getComputedStyle(el);
      expect(contrastRatio(st.color, st.backgroundColor)).toBeGreaterThanOrEqual(4.5);
    }

    expect(host.querySelector('[data-flaghub-extra]')?.textContent).toContain('walking-skeleton');

    // Apply System Space showcase bundle
    const systemPresetBtn = host.querySelector<HTMLButtonElement>(
      'button[data-flaghub-preset="system-space"]',
    );
    systemPresetBtn?.click();
    expect(applied.at(-1)).toEqual({
      flags: [
        'flag-hub',
        'walking-skeleton',
        'system-space',
        'render-hifi',
        'atmo-hifi',
        'audio-soundscape',
      ],
      keepHub: true,
      presetId: 'system-space',
      source: 'preset',
      urlQuery:
        'flags=flag-hub,walking-skeleton,system-space,render-hifi,atmo-hifi,audio-soundscape',
    });
    expect(systemPresetBtn?.getAttribute('aria-pressed')).toBe('true');

    // Toggle an individual flag (fauna)
    const faunaChip = host.querySelector<HTMLButtonElement>('button[data-flaghub-flag="fauna"]');
    faunaChip?.click();
    expect(applied.at(-1)?.source).toBe('toggle');
    expect(applied.at(-1)?.keepHub).toBe(true);
    expect(applied.at(-1)?.flags).toContain('fauna');
    expect(faunaChip?.getAttribute('aria-pressed')).toBe('true');

    // Check 200% scale keeps dialog inside viewport
    uiRoot.style.setProperty('--aw-scale', '2');
    const rect = dialog?.getBoundingClientRect();
    expect(rect).toBeTruthy();
    if (rect) {
      expect(rect.width).toBeGreaterThan(200);
      expect(rect.right).toBeLessThanOrEqual(window.innerWidth + 1);
      expect(rect.bottom).toBeLessThanOrEqual(window.innerHeight + 1);
    }

    // Clear resets cleanly back to just flag-hub
    host.querySelector<HTMLButtonElement>('button[data-flaghub-clear]')?.click();
    expect(applied.at(-1)).toEqual({
      flags: ['flag-hub'],
      keepHub: true,
      presetId: null,
      source: 'clear',
      urlQuery: 'flags=flag-hub',
    });
    expect(handle.getFlags()).toEqual(['flag-hub']);

    // Verify web-flag-hub-flag active + visible modal toggle semantics & availableFlags discovery
    document.dispatchEvent(
      new CustomEvent(FLAG_HUB_EVENT, {
        detail: {
          active: true,
          visible: false,
          activeFlags: ['flag-hub', 'fauna'],
          availableFlags: [
            {
              name: 'runtime-experimental-demo',
              task: 'ui-demo',
              turnsOn: 'Runtime experimental surface',
              active: false,
            },
          ],
          urlPreview: '/r/amber-reach?flags=flag-hub,fauna',
        },
      }),
    );
    expect(host.hidden).toBe(false);
    expect(dialog?.open).toBe(false);
    expect(host.querySelector('[data-flaghub-query]')?.textContent).toBe(
      '/r/amber-reach?flags=flag-hub,fauna',
    );
    expect(
      host.querySelector('button[data-flaghub-flag="runtime-experimental-demo"]'),
    ).toBeTruthy();

    document.dispatchEvent(
      new CustomEvent(FLAG_HUB_EVENT, {
        detail: {
          active: true,
          visible: true,
          activeFlags: ['flag-hub', 'fauna'],
          availableFlags: [
            {
              name: 'runtime-experimental-demo',
              task: 'ui-demo',
              turnsOn: 'Runtime experimental surface',
              active: false,
            },
          ],
          urlPreview: '/r/amber-reach?flags=flag-hub,fauna',
        },
      }),
    );
    expect(dialog?.open).toBe(true);
  });

  it('meets dormant and active render budgets under mountUi', async () => {
    const overlay = document.createElement('div');
    document.body.appendChild(overlay);
    const ui = mountUi(
      overlay,
      {
        presets: [{ id: 'standard', name: 'Standard' }],
        initial: {
          ring: {
            id: 'standard',
            name: 'Standard',
            seed: '1',
            ringRadiusM: 1_500_000,
            ringWidthM: 2_000,
            floorDepthM: 50,
            gravityMps2: 9.81,
            periodS: 86_400,
            rimWallHeightM: 4_000,
            bandCount: 1,
            bandThicknessM: 20,
            starClass: 'G2',
            starLuminositySun: 1,
            condition: 1,
          } as unknown as Parameters<typeof mountUi>[1]['initial']['ring'],
          address: {
            ring: 'standard',
            overrides: {},
            flags: [],
          } as unknown as Parameters<typeof mountUi>[1]['initial']['address'],
          dayFraction: 0.25,
          timeScale: 1,
          mode: 'walk',
          survey: null,
        },
        setTimeScale: () => {},
        setTimeOfDay: () => {},
        setMode: () => {},
        dev: false,
      },
      { panels: discoverPanels() },
    );
    cleanups.push(() => {
      ui.destroy();
      overlay.remove();
    });

    const panelHost = overlay.querySelector<HTMLElement>('.aw-p-flag-hub');
    expect(panelHost).toBeTruthy();
    expect(panelHost?.hidden).toBe(true);
    expect(panelHost?.childElementCount).toBe(0);

    const N = 200;
    const dormant = await measureBudget(() => {
      for (let i = 0; i < N; i++) {
        document.dispatchEvent(new CustomEvent(FLAG_HUB_EVENT, { detail: { visible: false } }));
        if (!panelHost?.hidden) throw new Error('expected dormant hidden');
      }
    });
    const dormantPerCallMs = dormant.normalisedMs / N;
    // Real budget <= 0.02 ms; Rule-9 10x CI limit = 0.20 ms.
    expect(dormantPerCallMs).toBeLessThanOrEqual(0.2);

    const active = await measureBudget(() => {
      for (let i = 0; i < N; i++) {
        document.dispatchEvent(
          new CustomEvent(FLAG_HUB_EVENT, {
            detail: {
              visible: true,
              open: false,
              activeFlags: (i & 1) === 0 ? [FLAG_HUB_FLAG, 'fauna'] : [FLAG_HUB_FLAG, 'weather'],
            },
          }),
        );
      }
    });
    const activePerCallMs = active.normalisedMs / N;
    console.info(
      `[flag-hub/ui] dormant=${dormantPerCallMs.toFixed(5)} ms (budget 0.020 ms), ` +
        `active=${activePerCallMs.toFixed(5)} ms (budget 0.200 ms, factor=${active.runnerFactor.toFixed(2)})`,
    );
    // Real budget <= 0.20 ms; Rule-9 10x CI limit = 2.0 ms.
    expect(activePerCallMs).toBeLessThanOrEqual(2.0);
  });

  it('wires exitPointerLock & releaseGameInput once per open, restores focus on close/Escape, ref-counts styles & emits forced-colors/reduced-motion CSS (#1733)', () => {
    const exitPointerLock = vi.fn();
    const releaseGameInput = vi.fn();
    const overlay = document.createElement('div');
    document.body.appendChild(overlay);
    const ui = mountUi(
      overlay,
      {
        presets: [{ id: 'standard', name: 'Standard' }],
        initial: {
          ring: {
            id: 'standard',
            name: 'Standard',
            seed: '1',
            ringRadiusM: 1_500_000,
            ringWidthM: 2_000,
            floorDepthM: 50,
            gravityMps2: 9.81,
            periodS: 86_400,
            rimWallHeightM: 4_000,
            bandCount: 1,
            bandThicknessM: 20,
            starClass: 'G2',
            starLuminositySun: 1,
            condition: 1,
          } as unknown as Parameters<typeof mountUi>[1]['initial']['ring'],
          address: {
            ring: 'standard',
            overrides: {},
            flags: [],
          } as unknown as Parameters<typeof mountUi>[1]['initial']['address'],
          dayFraction: 0.25,
          timeScale: 1,
          mode: 'walk',
          survey: null,
        },
        setTimeScale: () => {},
        setTimeOfDay: () => {},
        setMode: () => {},
        exitPointerLock,
        releaseGameInput,
        dev: false,
      },
      { panels: discoverPanels() },
    );
    cleanups.push(() => {
      ui.destroy();
      overlay.remove();
    });

    document.dispatchEvent(
      new CustomEvent(FLAG_HUB_EVENT, {
        detail: { visible: true, open: false, activeFlags: [FLAG_HUB_FLAG, 'fauna'] },
      }),
    );
    const openBtn = overlay.querySelector<HTMLButtonElement>('button.aw-flaghub-open');
    const dialog = overlay.querySelector<HTMLDialogElement>('dialog.aw-flaghub-dialog');
    const closeBtn = overlay.querySelector<HTMLButtonElement>('button.aw-flaghub-close');
    expect(openBtn).toBeTruthy();
    expect(dialog).toBeTruthy();
    expect(closeBtn).toBeTruthy();

    openBtn?.focus();
    openBtn?.click();
    expect(dialog?.open).toBe(true);
    expect(exitPointerLock).toHaveBeenCalledTimes(1);
    expect(releaseGameInput).toHaveBeenCalledTimes(1);

    // Live updates while dialog is open must not re-fire lock/input release.
    document.dispatchEvent(
      new CustomEvent(FLAG_HUB_EVENT, {
        detail: { visible: true, open: true, activeFlags: [FLAG_HUB_FLAG, 'fauna', 'weather'] },
      }),
    );
    expect(exitPointerLock).toHaveBeenCalledTimes(1);
    expect(releaseGameInput).toHaveBeenCalledTimes(1);

    // Close button restores focus to trigger.
    closeBtn?.click();
    expect(dialog?.open).toBe(false);
    expect(document.activeElement).toBe(openBtn);

    // Re-open, then native Escape close event -> focus returns cleanly to trigger.
    openBtn?.click();
    expect(exitPointerLock).toHaveBeenCalledTimes(2);
    expect(releaseGameInput).toHaveBeenCalledTimes(2);
    dialog?.close();
    dialog?.dispatchEvent(new Event('close'));
    expect(document.activeElement).toBe(openBtn);

    // Style sheet separates Canvas dialog, ButtonFace buttons, LinkText workbenches & adds reduced-motion.
    const styleEl = document.getElementById('aw-flag-hub-style');
    const cssText = styleEl?.textContent ?? '';
    expect(cssText).toContain('@media (forced-colors: active)');
    expect(cssText).toContain('.aw-flaghub-ctrl');
    expect(cssText).toContain('background: ButtonFace;');
    expect(cssText).toContain('color: ButtonText;');
    expect(cssText).toContain('background: Canvas;');
    expect(cssText).toContain('color: LinkText;');
    expect(cssText).toContain('@media (prefers-reduced-motion: reduce)');
    expect(cssText).toContain('@starting-style');
    expect(cssText).toContain('content-visibility: auto;');
    expect(cssText).toContain(':focus-visible');

    // Controls & Active-Flag Hotkeys reference highlights active flags, checks contrast, and filters cleanly.
    const controlCards = [...overlay.querySelectorAll<HTMLElement>('[data-flaghub-control]')];
    expect(controlCards).toHaveLength(FLAG_HUB_CONTROLS.length);
    const faunaCtrl = overlay.querySelector<HTMLElement>('[data-flaghub-control="flag-fauna"]');
    const weatherCtrl = overlay.querySelector<HTMLElement>('[data-flaghub-control="flag-weather"]');
    const buildingCtrl = overlay.querySelector<HTMLElement>(
      '[data-flaghub-control="flag-building"]',
    );
    const coreMoveCtrl = overlay.querySelector<HTMLElement>('[data-flaghub-control="core-move"]');
    expect(faunaCtrl?.getAttribute('data-active')).toBe('true');
    expect(weatherCtrl?.getAttribute('data-active')).toBe('true');
    expect(buildingCtrl?.getAttribute('data-active')).toBe('false');
    expect(coreMoveCtrl?.getAttribute('data-active')).toBe('true');

    const ctrlFilterBtn = overlay.querySelector<HTMLButtonElement>(
      'button[data-flaghub-ctrl-filter]',
    );
    expect(ctrlFilterBtn).toBeTruthy();
    if (ctrlFilterBtn && faunaCtrl && buildingCtrl) {
      for (const el of [ctrlFilterBtn, faunaCtrl, buildingCtrl]) {
        const st = getComputedStyle(el);
        expect(contrastRatio(st.color, st.backgroundColor)).toBeGreaterThanOrEqual(4.5);
      }
      ctrlFilterBtn.click();
      expect(ctrlFilterBtn.getAttribute('aria-pressed')).toBe('true');
      expect(faunaCtrl.hidden).toBe(false);
      expect(coreMoveCtrl?.hidden).toBe(false);
      expect(buildingCtrl.hidden).toBe(true);
      ctrlFilterBtn.click();
      expect(buildingCtrl.hidden).toBe(false);
    }

    // Multi-instance style ref-counting keeps #aw-flag-hub-style alive while another instance is active.
    const secondHost = document.createElement('section');
    document.body.appendChild(secondHost);
    const second = mountFlagHubPanel(secondHost, {
      visible: true,
      open: false,
      activeFlags: [FLAG_HUB_FLAG],
    });
    expect(document.getElementById('aw-flag-hub-style')).toBe(styleEl);
    second.destroy();
    secondHost.remove();
    expect(document.getElementById('aw-flag-hub-style')).toBe(styleEl);
  });
});
