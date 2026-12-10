import type { RingPos, RingSpec } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { GEAR_FLAG } from '@arcward/sim';
import { mountGearPanel } from '@arcward/ui';
import { afterEach, describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import type { App, AppRingUpdate } from '../app.ts';
import { createGearBridge, GEAR_BEACON_DEPLOYED_EVENT, GEAR_V3_STYLE_ID } from './bridge.ts';
import { createBrowserGearStorage } from './storage.ts';

function rectsOverlap(a: DOMRect, b: DOMRect): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

describe('web-gear-flag Chromium end-to-end (@arcward/sim + @arcward/ui, #1472)', () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    window.localStorage.clear();
    while (cleanups.length > 0) cleanups.pop()?.();
  });

  function makeHostApp() {
    const spec = ringSpecFromName('amber-reach').spec;
    return {
      spec,
      flags: [GEAR_FLAG],
      readLiveView: () => ({
        tick: 5,
        pos: { ts0: 0, s: 12, u: 3, h: 14 },
        look: [0, 0] as const,
      }),
    } as unknown as App;
  }

  function mountUiHost() {
    const uiRoot = document.createElement('div');
    uiRoot.className = 'aw-ui';
    const host = document.createElement('section');
    host.className = 'aw-panel aw-p-gear';
    uiRoot.appendChild(host);
    document.body.appendChild(uiRoot);
    const panel = mountGearPanel(host);
    return { uiRoot, host, panel };
  }

  it('wires mountGearPanel to live createGearBridge: unlocks lens & suit, deploys beacon, repairs relay, and persists across reload', () => {
    const { uiRoot, host, panel } = mountUiHost();
    const ctrl = createGearBridge(makeHostApp(), {
      storage: createBrowserGearStorage(window.localStorage),
    });
    cleanups.push(() => {
      ctrl.stop();
      panel.destroy();
      uiRoot.remove();
    });

    expect(host.hidden).toBe(false);
    const openBtn = host.querySelector<HTMLButtonElement>('button.aw-gear-open');
    expect(openBtn?.textContent).toBe('Gear · Jacket');

    openBtn?.click();
    const dialog = host.querySelector<HTMLDialogElement>('dialog.aw-gear-dialog');
    expect(dialog?.open).toBe(true);

    // 1. Unlock long-range lens from UI button -> sim-gear updates -> UI reflects Equipped
    const lensBtn = host.querySelector<HTMLButtonElement>('button[data-gear-lens="long-range"]');
    lensBtn?.click();
    expect(lensBtn?.textContent).toBe('Equipped');
    expect(ctrl.getDetail().activeLens).toBe('long-range');

    // 2. Unlock & equip pressurized rim suit
    const suitBtn = host.querySelector<HTMLButtonElement>(
      'button[data-gear-suit="pressurized-rim-suit"]',
    );
    suitBtn?.click();
    expect(suitBtn?.textContent).toBe('Equipped');
    expect(ctrl.getDetail().pressurized).toBe(true);
    expect(openBtn?.textContent).toBe('Gear · Rim Suit');

    // 3. Deploy shelter beacon at player pose
    host.querySelector<HTMLButtonElement>('button[data-gear-deploy-beacon]')?.click();
    expect(ctrl.getDetail().beacons).toHaveLength(1);
    expect(openBtn?.textContent).toBe('Gear · Rim Suit · 1/16');
    expect(host.querySelector('[data-gear-beacons]')?.textContent).toContain('28 m shelter');

    // 4. Repair artificial light relay #1
    const relay0 = host.querySelector<HTMLButtonElement>('button[data-gear-relay="0"]');
    relay0?.click();
    expect(relay0?.disabled).toBe(true);
    expect(relay0?.textContent).toBe('Relay #1: Lit');

    // 5. Simulate reload: tear down both and re-mount onto persistent localStorage
    ctrl.stop();
    expect(host.hidden).toBe(true);
    panel.destroy();
    uiRoot.remove();

    const reloadedUi = mountUiHost();
    const reloadedCtrl = createGearBridge(makeHostApp(), {
      storage: createBrowserGearStorage(window.localStorage),
    });
    cleanups.push(() => {
      reloadedCtrl.stop();
      reloadedUi.panel.destroy();
      reloadedUi.uiRoot.remove();
    });

    expect(reloadedUi.host.hidden).toBe(false);
    expect(reloadedUi.host.querySelector('button.aw-gear-open')?.textContent).toBe(
      'Gear · Rim Suit · 1/16',
    );
    expect(reloadedCtrl.getDetail().activeLens).toBe('long-range');
    expect(reloadedCtrl.getDetail().repairedLightMask).toBe(1);
  });

  it('mounts in-dialog Gear v3 tuning/Option-B strip at 1440x900 with 0 px overlap, blocks glass-bay beacon, honors Clean View & capture Escape (#5220)', async () => {
    await page.viewport(1440, 900);

    const { uiRoot, host, panel } = mountUiHost();
    cleanups.push(() => {
      panel.destroy();
      uiRoot.remove();
      document.documentElement.classList.remove('aw-clean');
      document.body.classList.remove('aw-clean');
    });

    const base = ringSpecFromName('island-three').spec;
    const { bands: _omit, ...withoutBands } = base;
    const oneillDefaulted: RingSpec = {
      ...withoutBands,
      ends: 'caps',
      circumferenceM: 20_480,
      radiusM: 3_259,
      widthM: 32_000,
      generator: 'oneill-banded-v1',
    };

    const glassAbsS = oneillDefaulted.circumferenceM * (0.72 / 3);
    let pos: RingPos = {
      ts0: Math.floor(glassAbsS / 64),
      s: glassAbsS % 64,
      u: 120,
      h: -8,
    };
    let spec = oneillDefaulted;
    const ringCallbacks: Array<(next: AppRingUpdate) => void> = [];

    const app = {
      get spec() {
        return spec;
      },
      flags: [GEAR_FLAG],
      readLiveView: () => ({ tick: 5, pos, look: [0, 0] as const }),
      onRingChange: (fn: (next: AppRingUpdate) => void) => {
        ringCallbacks.push(fn);
        return () => {
          const i = ringCallbacks.indexOf(fn);
          if (i >= 0) ringCallbacks.splice(i, 1);
        };
      },
    } as unknown as App;

    const deployed: Array<{ pos: RingPos; label: string }> = [];
    const onBeacon = (ev: Event) => {
      deployed.push((ev as CustomEvent<{ pos: RingPos; label: string }>).detail);
    };
    document.addEventListener(GEAR_BEACON_DEPLOYED_EVENT, onBeacon);
    cleanups.push(() => document.removeEventListener(GEAR_BEACON_DEPLOYED_EVENT, onBeacon));

    const ctrl = createGearBridge(app, {
      storage: createBrowserGearStorage(window.localStorage),
    });
    cleanups.push(() => ctrl.stop());

    // Zero floating pills & zero v3 strip nodes while dialog is closed
    expect(document.querySelectorAll('.aw-gear-v3-strip').length).toBe(0);
    expect(document.getElementById(GEAR_V3_STYLE_ID)).not.toBeNull();

    // Open gear dialog via Shift+G
    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        code: 'KeyG',
        key: 'G',
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(ctrl.open).toBe(true);

    const dialog = host.querySelector<HTMLDialogElement>('dialog.aw-gear-dialog');
    expect(dialog?.open).toBe(true);

    const strip = dialog?.querySelector<HTMLDivElement>('.aw-gear-v3-strip');
    expect(strip).not.toBeNull();
    expect(strip?.hidden).toBe(false);
    expect(strip?.getAttribute('data-glass-blocked')).toBe('true');
    expect(strip?.textContent).toContain("O'Neill Banded Cylinder");
    expect(strip?.textContent).toContain('Glass Bay Protected (3L+3W)');

    // Verify 0 px overlap at 1440x900
    const headEl = dialog?.querySelector<HTMLElement>('.aw-gear-head');
    const statsEl = dialog?.querySelector<HTMLElement>('.aw-gear-stats');
    expect(headEl).not.toBeNull();
    expect(statsEl).not.toBeNull();
    if (strip && headEl && statsEl && dialog) {
      const stripRect = strip.getBoundingClientRect();
      const headRect = headEl.getBoundingClientRect();
      const statsRect = statsEl.getBoundingClientRect();
      const dialogRect = dialog.getBoundingClientRect();
      expect(stripRect.width).toBeGreaterThan(200);
      expect(stripRect.height).toBeGreaterThan(20);
      expect(rectsOverlap(stripRect, headRect)).toBe(false);
      expect(rectsOverlap(stripRect, statsRect)).toBe(false);
      expect(stripRect.left).toBeGreaterThanOrEqual(dialogRect.left);
      expect(stripRect.right).toBeLessThanOrEqual(dialogRect.right + 1);
    }

    // Beacon deploy refused on defaulted Option B glass bay
    expect(ctrl.handleAction({ action: 'deploy-beacon', label: 'Glass Reject' }).ok).toBe(false);
    expect(deployed).toHaveLength(0);

    // Move to Land Strip 1 -> beacon deploys and emits exact { pos, label } wire contract
    const landAbsS = oneillDefaulted.circumferenceM * (0.25 / 3);
    pos = { ts0: Math.floor(landAbsS / 64), s: landAbsS % 64, u: 120, h: 12 };
    const okRes = ctrl.handleAction({ action: 'deploy-beacon', label: 'Strip 1 Camp' });
    expect(okRes.ok).toBe(true);
    expect(deployed).toHaveLength(1);
    expect(deployed[0]?.label).toBe('Strip 1 Camp');
    expect(deployed[0]?.pos).toEqual(pos);
    expect(strip?.getAttribute('data-glass-blocked')).toBe('false');
    expect(strip?.textContent).toContain('Land Strip 1/3 Beacon Ready');

    // Clean View body.aw-clean hides the panel & strip
    document.body.classList.add('aw-clean');
    expect(getComputedStyle(host).display).toBe('none');
    if (strip) expect(getComputedStyle(strip).display).toBe('none');
    document.body.classList.remove('aw-clean');

    // Foreign stacked <dialog open> blocks Escape from closing gear underneath
    const foreignModal = document.createElement('dialog');
    foreignModal.setAttribute('open', '');
    document.body.appendChild(foreignModal);
    cleanups.push(() => foreignModal.remove());
    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        code: 'Escape',
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(ctrl.open).toBe(true);
    foreignModal.remove();

    // Clean capture-phase Escape closes gear dialog
    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        code: 'Escape',
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(ctrl.open).toBe(false);
    expect(dialog?.open).toBe(false);

    // Ring swap updates biome tuning cleanly
    const redwoodSpec: RingSpec = {
      ...ringSpecFromName('amber-reach').spec,
      generator: 'redwood-calderas-v1',
    };
    spec = redwoodSpec;
    for (const fn of ringCallbacks) {
      fn({
        spec: redwoodSpec,
        address: { name: redwoodSpec.name } as unknown as AppRingUpdate['address'],
        spawn: { ts0: 0, s: 0, u: 0, h: 12 },
        look: [0, 0],
        timeS: 10,
        mode: 'walk',
        fromClass: 'bishop',
        toClass: 'bishop',
        keepView: false,
      });
    }
    expect(ctrl.getBiomeTuning().biomeName).toBe('Redwood Calderas');
    expect(ctrl.getBeaconAnchorInfo().optionBPairs).toBe(0);

    // Clean stop removes strip and ref-counted stylesheet
    ctrl.stop();
    expect(document.getElementById(GEAR_V3_STYLE_ID)).toBeNull();
    expect(document.querySelectorAll('.aw-gear-v3-strip').length).toBe(0);
  });
});
