import { ringSpecFromName } from '@arcward/ringspec';
import { GEAR_FLAG } from '@arcward/sim';
import { mountGearPanel } from '@arcward/ui';
import { afterEach, describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import { createGearBridge } from './bridge.ts';
import { createBrowserGearStorage } from './storage.ts';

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
});
