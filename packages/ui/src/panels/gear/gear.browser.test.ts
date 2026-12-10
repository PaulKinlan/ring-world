import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { discoverPanels, mountUi } from '../../mount.ts';
import { mountGearPanel } from './panel.ts';
import {
  GEAR_ACTION_EVENT,
  GEAR_HUD_EVENT,
  GEAR_READY_EVENT,
  type GearActionDetail,
  type GearHudDetail,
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

const SAMPLE_ACTIVE_HUD: GearHudDetail = {
  active: true,
  visible: false,
  activeLens: 'script-decoder',
  unlockedLensIds: ['standard', 'script-decoder'],
  equippedSuit: 'climbing-rig',
  unlockedSuitTiers: ['none', 'climbing-rig'],
  pressurized: false,
  climbGripFactor: 1.35,
  warmthProtection: 0.35,
  surveyRangeFactor: 1.5,
  scriptDecodeRangeM: 180,
  thermalRevealRangeM: 0,
  activeBeaconId: 'b-1',
  beacons: [
    {
      id: 'b-1',
      label: 'Overlook Shelter',
      ringKey: 'R1',
      radiusM: 28,
      deployedAtTimeS: 120,
    },
  ],
  repairedTransitCount: 1,
  repairedLightMask: 0b0001,
  repairedLightCount: 1,
};

describe('ui/panels/gear Chromium', () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()?.();
  });

  function setup() {
    const uiRoot = document.createElement('div');
    uiRoot.className = 'aw-ui';
    const host = document.createElement('section');
    host.className = 'aw-panel aw-p-gear';
    uiRoot.appendChild(host);
    document.body.appendChild(uiRoot);
    const handle = mountGearPanel(host);
    cleanups.push(() => {
      handle.destroy();
      uiRoot.remove();
    });
    return { uiRoot, host, handle };
  }

  it('stays dormant with zero DOM/style until GEAR_HUD_EVENT, emits all gear/repair actions & meets WCAG AA across 1x–2x scale', () => {
    let readyCount = 0;
    const actions: GearActionDetail[] = [];
    const onReady = () => {
      readyCount++;
    };
    const onAction = (ev: Event) => {
      actions.push((ev as CustomEvent<GearActionDetail>).detail);
    };
    document.addEventListener(GEAR_READY_EVENT, onReady);
    document.addEventListener(GEAR_ACTION_EVENT, onAction);
    cleanups.push(() => {
      document.removeEventListener(GEAR_READY_EVENT, onReady);
      document.removeEventListener(GEAR_ACTION_EVENT, onAction);
    });

    const { uiRoot, host } = setup();
    expect(readyCount).toBe(1);
    expect(host.hidden).toBe(true);
    expect(host.childElementCount).toBe(0);
    expect(document.getElementById('aw-gear-style')).toBeNull();

    document.dispatchEvent(new CustomEvent(GEAR_HUD_EVENT, { detail: SAMPLE_ACTIVE_HUD }));
    expect(host.hidden).toBe(false);

    const openBtn = host.querySelector<HTMLButtonElement>('button.aw-gear-open');
    expect(openBtn?.textContent).toBe('Gear · Climb Rig · 1/16');
    if (openBtn) {
      const st = getComputedStyle(openBtn);
      expect(contrastRatio(st.color, st.backgroundColor)).toBeGreaterThanOrEqual(4.5);
    }

    openBtn?.click();
    const dialog = host.querySelector<HTMLDialogElement>('dialog.aw-gear-dialog');
    expect(dialog?.open).toBe(true);
    expect(host.querySelectorAll('input, textarea, select')).toHaveLength(0);

    for (const btn of host.querySelectorAll<HTMLButtonElement>(
      'button.aw-gear-btn, button.aw-gear-relay, button.aw-gear-close',
    )) {
      const st = getComputedStyle(btn);
      expect(contrastRatio(st.color, st.backgroundColor)).toBeGreaterThanOrEqual(4.5);
    }

    // Unlock locked lens (`long-range`), unlock locked suit (`pressurized-rim-suit`), deploy beacon, repair relay #2
    host.querySelector<HTMLButtonElement>('button[data-gear-lens="long-range"]')?.click();
    expect(actions.at(-1)).toEqual({ action: 'unlock-lens', lensId: 'long-range' });

    host.querySelector<HTMLButtonElement>('button[data-gear-suit="pressurized-rim-suit"]')?.click();
    expect(actions.at(-1)).toEqual({
      action: 'unlock-suit',
      suitTier: 'pressurized-rim-suit',
    });

    host.querySelector<HTMLButtonElement>('button[data-gear-deploy-beacon]')?.click();
    expect(actions.at(-1)).toEqual({ action: 'deploy-beacon' });

    const relay0 = host.querySelector<HTMLButtonElement>('button[data-gear-relay="0"]');
    const relay1 = host.querySelector<HTMLButtonElement>('button[data-gear-relay="1"]');
    expect(relay0?.disabled).toBe(true);
    expect(relay1?.disabled).toBe(false);
    relay1?.click();
    expect(actions.at(-1)).toEqual({ action: 'repair-light-relay', lightRelayIndex: 1 });

    // Check 200% scale keeps dialog inside viewport
    uiRoot.style.setProperty('--aw-scale', '2');
    const rect = dialog?.getBoundingClientRect();
    expect(rect).toBeTruthy();
    if (rect) {
      expect(rect.width).toBeGreaterThan(200);
      expect(rect.right).toBeLessThanOrEqual(window.innerWidth + 1);
      expect(rect.bottom).toBeLessThanOrEqual(window.innerHeight + 1);
    }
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

    const panelHost = overlay.querySelector<HTMLElement>('.aw-p-gear');
    expect(panelHost).toBeTruthy();
    expect(panelHost?.hidden).toBe(true);
    expect(panelHost?.childElementCount).toBe(0);

    const N = 200;
    const dormant = await measureBudget(() => {
      for (let i = 0; i < N; i++) {
        document.dispatchEvent(
          new CustomEvent(GEAR_HUD_EVENT, { detail: { ...SAMPLE_ACTIVE_HUD, active: false } }),
        );
        if (!panelHost?.hidden) throw new Error('expected dormant hidden');
      }
    });
    const dormantPerCallMs = dormant.normalisedMs / N;
    // Real budget <= 0.02 ms; Rule-9 10x CI limit = 0.20 ms.
    expect(dormantPerCallMs).toBeLessThanOrEqual(0.2);

    const active = await measureBudget(() => {
      for (let i = 0; i < N; i++) {
        document.dispatchEvent(
          new CustomEvent(GEAR_HUD_EVENT, {
            detail: {
              ...SAMPLE_ACTIVE_HUD,
              repairedLightMask: (i & 1) === 0 ? 1 : 3,
              repairedLightCount: (i & 1) === 0 ? 1 : 2,
            },
          }),
        );
      }
    });
    const activePerCallMs = active.normalisedMs / N;
    console.info(
      `[gear/ui] dormant=${dormantPerCallMs.toFixed(5)} ms (budget 0.020 ms), ` +
        `active=${activePerCallMs.toFixed(5)} ms (budget 0.200 ms, factor=${active.runnerFactor.toFixed(2)})`,
    );
    // Real budget <= 0.20 ms; Rule-9 10x CI limit = 2.0 ms.
    expect(activePerCallMs).toBeLessThanOrEqual(2.0);
  });

  it('wires exitPointerLock & releaseGameInput once per open, restores focus on close/Escape, preserves beacon focus across live ticks, ref-counts styles & emits forced-colors/reduced-motion CSS', () => {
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

    document.dispatchEvent(new CustomEvent(GEAR_HUD_EVENT, { detail: SAMPLE_ACTIVE_HUD }));
    const openBtn = overlay.querySelector<HTMLButtonElement>('button.aw-gear-open');
    const dialog = overlay.querySelector<HTMLDialogElement>('dialog.aw-gear-dialog');
    const closeBtn = overlay.querySelector<HTMLButtonElement>('button.aw-gear-close');
    expect(openBtn).toBeTruthy();
    expect(dialog).toBeTruthy();
    expect(closeBtn).toBeTruthy();

    // Opening via trigger releases pointer lock and held game input once.
    openBtn?.focus();
    openBtn?.click();
    expect(dialog?.open).toBe(true);
    expect(exitPointerLock).toHaveBeenCalledTimes(1);
    expect(releaseGameInput).toHaveBeenCalledTimes(1);

    // Focus a beacon button inside the dialog; a live HUD tick with unchanged beacons
    // must NOT re-trigger lock/input release or rebuild the beacon node & drop focus.
    const beaconBtnBefore = overlay.querySelector<HTMLButtonElement>(
      'button[data-gear-activate-beacon="b-1"]',
    );
    expect(beaconBtnBefore).toBeTruthy();
    beaconBtnBefore?.focus();
    expect(document.activeElement).toBe(beaconBtnBefore);

    document.dispatchEvent(
      new CustomEvent(GEAR_HUD_EVENT, {
        detail: {
          ...SAMPLE_ACTIVE_HUD,
          visible: true,
          repairedLightMask: 0b0011,
          repairedLightCount: 2,
        },
      }),
    );
    expect(exitPointerLock).toHaveBeenCalledTimes(1);
    expect(releaseGameInput).toHaveBeenCalledTimes(1);
    const beaconBtnAfter = overlay.querySelector<HTMLButtonElement>(
      'button[data-gear-activate-beacon="b-1"]',
    );
    expect(beaconBtnAfter).toBe(beaconBtnBefore);
    expect(document.activeElement).toBe(beaconBtnBefore);

    // Closing via button restores focus to the trigger.
    closeBtn?.click();
    expect(dialog?.open).toBe(false);
    expect(document.activeElement).toBe(openBtn);

    // Re-open, then close natively (Escape path) -> focus still returns to trigger.
    openBtn?.click();
    expect(exitPointerLock).toHaveBeenCalledTimes(2);
    expect(releaseGameInput).toHaveBeenCalledTimes(2);
    dialog?.close();
    dialog?.dispatchEvent(new Event('close'));
    expect(document.activeElement).toBe(openBtn);

    // Style tag includes proper forced-colors ButtonFace/Canvas separation & reduced-motion.
    const styleEl = document.getElementById('aw-gear-style');
    const cssText = styleEl?.textContent ?? '';
    expect(cssText).toContain('@media (forced-colors: active)');
    expect(cssText).toContain('background: ButtonFace;');
    expect(cssText).toContain('color: ButtonText;');
    expect(cssText).toContain('background: Canvas;');
    expect(cssText).toContain('@media (prefers-reduced-motion: reduce)');
    expect(cssText).toContain(':focus-visible');

    // Ref-counted style lifecycle: destroying a second mounted instance must not strip
    // #aw-gear-style while the first instance is still active.
    const secondHost = document.createElement('section');
    document.body.appendChild(secondHost);
    const second = mountGearPanel(secondHost, { initial: SAMPLE_ACTIVE_HUD });
    expect(document.getElementById('aw-gear-style')).toBe(styleEl);
    second.destroy();
    secondHost.remove();
    expect(document.getElementById('aw-gear-style')).toBe(styleEl);
  });
});
