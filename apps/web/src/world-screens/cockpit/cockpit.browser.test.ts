// Real-DOM Chromium tests for `web-world-screen-cockpit` (#4901, design 44):
// 1. Starts with zero screens/DOM on foot or suit.
// 2. Boarding Flycycle mounts the cockpit panel fed at 10 Hz with values matching the HUD;
//    switching to Ship updates placement and craft theme.
// 3. Leaving the craft (`none` or `suit` or `mounted: false`) immediately removes the screen,
//    disposes the `WorldScreenHandle`, and removes its DOM and styles.
// 4. Existing HUD readouts stay available as the fallback when HTML-in-canvas is unsupported
//    (no unsolicited duplicate overlay panel pops open).
import type { CraftTelemetry, RingPos, RingSpec, Waypoint } from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it } from 'vitest';
import type { App } from '../../app.ts';
import { clearCraftTelemetry, publishCraftTelemetry } from '../../craft/bridge.ts';
import { attachWorldScreens } from '../boot.ts';
import {
  COCKPIT_PLACEMENT_BY_CRAFT,
  COCKPIT_REFRESH_MS,
  COCKPIT_STYLE_ID,
  type CockpitScreenDesc,
  createWorldScreenCockpitController,
} from './index.ts';

const cleanups: (() => void)[] = [];

afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
  document.getElementById(COCKPIT_STYLE_ID)?.remove();
  document.documentElement.classList.remove('aw-clean');
});

function makeCraft(overrides: Partial<CraftTelemetry> = {}): CraftTelemetry {
  return {
    tier: 'flycycle',
    mounted: true,
    speedMps: 92.5,
    velS: 92.0,
    velU: 3.0,
    velH: 1.5,
    altAglM: 48,
    energy: 0.85,
    boostActive: false,
    overWater: false,
    grounded: false,
    airDensity: 0.99,
    effectiveG: 1.0,
    rollRad: 0.08,
    reducedMotion: false,
    ...overrides,
  };
}

describe('World-screen craft cockpit panel (Chromium, #4901)', () => {
  it('mounts on Flycycle/Ship at 10 Hz with HUD-matched values and removes the screen when leaving the craft', () => {
    const spec = ringSpecFromName('amber-hollow', presets.small).spec as RingSpec;
    const pos: RingPos = { ts0: 10, s: 10, u: 0, h: 160 };
    const look: readonly [number, number] = [0, 0];

    const fakeApp = {
      spec,
      flags: ['craft', 'world-screens'],
      readLiveView: () => ({ tick: 1, pos, look }),
      readCurrentView: () => ({ pos, look, timeS: 100, mode: 'fly' as const }),
    } as unknown as App;
    cleanups.push(() => clearCraftTelemetry(fakeApp));

    const canvas = document.createElement('canvas');
    canvas.width = 800;
    canvas.height = 600;
    document.body.appendChild(canvas);
    cleanups.push(() => canvas.remove());

    const screenSnapshots: (readonly CockpitScreenDesc[])[] = [];
    let nowMs = 1_000;

    const ctrl = createWorldScreenCockpitController({
      doc: document,
      app: fakeApp,
      canvas,
      forcedUnsupported: true,
      getView: () => ({ spec, pos, look }),
      now: () => nowMs,
      onScreensChange: (_rk, screens) => screenSnapshots.push(screens),
    });
    cleanups.push(() => ctrl.stop());

    // 1. On foot / no craft telemetry -> no cockpit screen, no styles.
    ctrl.tick(nowMs);
    expect(ctrl.isActive()).toBe(false);
    expect(ctrl.getActivePanel()).toBeNull();
    expect(document.getElementById(COCKPIT_STYLE_ID)).toBeNull();

    // 2. Mount Flycycle -> cockpit mounts, does NOT pop an unsolicited fallback overlay over the HUD.
    const waypoints: Waypoint[] = [
      { id: 1, label: 'North Beacon', pos: { ts0: 10, s: 1_210, u: 0, h: 160 } },
    ];
    ctrl.applyWaypoints(waypoints);
    publishCraftTelemetry(fakeApp, makeCraft({ tier: 'flycycle', speedMps: 92.5, altAglM: 48 }));
    ctrl.tick(nowMs);

    expect(ctrl.isActive()).toBe(true);
    expect(ctrl.getViewMode()).toBe('chase');
    expect(ctrl.getScreenDescs()).toHaveLength(0);
    const flyPanel = ctrl.getActivePanel();
    expect(flyPanel).not.toBeNull();
    expect(flyPanel?.tier).toBe('flycycle');
    expect(flyPanel?.presentation).toBe('hud-strip');
    expect(flyPanel?.screen).toBeNull();
    expect(flyPanel?.element.getAttribute('data-presentation')).toBe('hud-strip');
    expect(flyPanel?.element.parentElement).toBe(document.body);
    expect(flyPanel?.sizeM).toEqual([
      COCKPIT_PLACEMENT_BY_CRAFT.flycycle.widthM,
      COCKPIT_PLACEMENT_BY_CRAFT.flycycle.heightM,
    ]);
    expect(flyPanel?.element.querySelector('[data-field="speed"]')?.textContent).toBe('92.5 m/s');
    expect(flyPanel?.element.querySelector('[data-field="height"]')?.textContent).toBe('48 m AGL');
    expect(flyPanel?.element.querySelector('[data-field="heading"]')?.textContent).toBe('000° N');
    expect(flyPanel?.element.querySelector('[data-field="view-hint"]')?.textContent).toBe('V View');
    expect(flyPanel?.element.querySelector('[data-field="waypoint"]')?.textContent).toBe(
      'North Beacon',
    );
    const bankBar = flyPanel?.element.querySelector(
      '[data-field="bank-bar"]',
    ) as HTMLElement | null;
    expect(bankBar?.style.transform).toContain('rotate(');

    // 2b. Switching to first-person opt-in switches cleanly to the 3D world-screen handle,
    // then switching back to chase restores the jitter-free HUD strip with zero 3D quads.
    ctrl.setViewMode('first-person');
    const fpPanel = ctrl.getActivePanel();
    expect(fpPanel?.presentation).toBe('world-screen');
    expect(fpPanel?.screen).not.toBeNull();
    expect(fpPanel?.screen?.panelOpen).toBe(false);
    ctrl.setViewMode('chase');
    expect(ctrl.getActivePanel()?.presentation).toBe('hud-strip');
    expect(ctrl.getScreenDescs()).toHaveLength(0);
    const flyPanelChase = ctrl.getActivePanel();

    // 3. 10 Hz throttle: updating within < 100 ms skips text DOM rewrite; at >= 100 ms it updates.
    publishCraftTelemetry(fakeApp, makeCraft({ tier: 'flycycle', speedMps: 118.2, altAglM: 64 }));
    nowMs += 40;
    ctrl.tick(nowMs);
    expect(flyPanelChase?.element.querySelector('[data-field="speed"]')?.textContent).toBe(
      '92.5 m/s',
    );

    nowMs += COCKPIT_REFRESH_MS;
    ctrl.tick(nowMs);
    expect(flyPanelChase?.element.querySelector('[data-field="speed"]')?.textContent).toBe(
      '118.2 m/s',
    );
    expect(flyPanelChase?.element.querySelector('[data-field="height"]')?.textContent).toBe(
      '64 m AGL',
    );

    // 4. Switch directly to Ship -> updates placement & craft badge.
    publishCraftTelemetry(fakeApp, makeCraft({ tier: 'ship', speedMps: 540.0, altAglM: 1200 }));
    nowMs += COCKPIT_REFRESH_MS;
    ctrl.tick(nowMs);
    const shipPanel = ctrl.getActivePanel();
    expect(shipPanel?.tier).toBe('ship');
    expect(shipPanel?.sizeM).toEqual([
      COCKPIT_PLACEMENT_BY_CRAFT.ship.widthM,
      COCKPIT_PLACEMENT_BY_CRAFT.ship.heightM,
    ]);
    expect(shipPanel?.element.getAttribute('data-craft')).toBe('ship');
    expect(shipPanel?.element.querySelector('[data-field="speed"]')?.textContent).toBe('540.0 m/s');

    // 5. Leaving the craft (`none`) immediately removes the screen and releases styles!
    publishCraftTelemetry(fakeApp, makeCraft({ tier: 'none', mounted: false, speedMps: 0 }));
    nowMs += COCKPIT_REFRESH_MS;
    ctrl.tick(nowMs);
    expect(ctrl.isActive()).toBe(false);
    expect(ctrl.getActivePanel()).toBeNull();
    expect(document.querySelector('.aw-ws-cockpit')).toBeNull();
    expect(document.getElementById(COCKPIT_STYLE_ID)).toBeNull();

    // Suit also stays off-cockpit.
    publishCraftTelemetry(fakeApp, makeCraft({ tier: 'suit', mounted: true, speedMps: 24 }));
    nowMs += COCKPIT_REFRESH_MS;
    ctrl.tick(nowMs);
    expect(ctrl.isActive()).toBe(false);
  });

  it('wires cockpit controller into attachWorldScreens boot and tears down cleanly on stop', () => {
    const spec = ringSpecFromName('amber-hollow', presets.small).spec as RingSpec;
    const pos: RingPos = { ts0: 10, s: 10, u: 0, h: 160 };
    const look: readonly [number, number] = [0, 0];

    const fakeApp = {
      spec,
      fovDeg: 80,
      flags: ['world-screens'],
      readLiveView: () => ({ tick: 1, pos, look }),
      readCurrentView: () => ({ pos, look, timeS: 100, mode: 'fly' as const }),
      onRingChange: () => () => {},
      exitPointerLock: () => {},
    } as unknown as App;
    cleanups.push(() => clearCraftTelemetry(fakeApp));

    const canvas = document.createElement('canvas');
    canvas.width = 800;
    canvas.height = 600;
    document.body.appendChild(canvas);
    cleanups.push(() => canvas.remove());

    const boot = attachWorldScreens(fakeApp, {
      doc: document,
      canvas,
      forcedUnsupported: true,
    });
    cleanups.push(() => boot.stop());

    const cockpit = boot.getCockpitController();
    expect(cockpit).not.toBeNull();
    expect(cockpit?.isActive()).toBe(false);

    publishCraftTelemetry(fakeApp, makeCraft({ tier: 'flycycle', speedMps: 105.0, altAglM: 72 }));
    expect(cockpit?.isActive()).toBe(true);
    expect(cockpit?.getActivePanel()?.tier).toBe('flycycle');

    publishCraftTelemetry(fakeApp, makeCraft({ tier: 'none', mounted: false, speedMps: 0 }));
    expect(cockpit?.isActive()).toBe(false);

    publishCraftTelemetry(fakeApp, makeCraft({ tier: 'ship', speedMps: 420.0, altAglM: 800 }));
    expect(cockpit?.isActive()).toBe(true);
    boot.stop();
    expect(boot.getCockpitController()).toBeNull();
    expect(document.getElementById(COCKPIT_STYLE_ID)).toBeNull();
  });

  it('toggles chase <-> first-person cockpit view on V while mounted, ignores typing in inputs, and resets on dismount (#6897)', () => {
    const spec = ringSpecFromName('amber-hollow', presets.small).spec as RingSpec;
    const pos: RingPos = { ts0: 10, s: 10, u: 0, h: 160 };
    const look: readonly [number, number] = [0, 0];

    const fakeApp = {
      spec,
      flags: ['craft', 'world-screens'],
      readLiveView: () => ({ tick: 1, pos, look }),
      readCurrentView: () => ({ pos, look, timeS: 100, mode: 'walk' as const }),
    } as unknown as App;
    cleanups.push(() => clearCraftTelemetry(fakeApp));

    const canvas = document.createElement('canvas');
    canvas.width = 800;
    canvas.height = 600;
    document.body.appendChild(canvas);
    cleanups.push(() => canvas.remove());

    const ctrl = createWorldScreenCockpitController({
      doc: document,
      app: fakeApp,
      canvas,
      forcedUnsupported: true,
      getView: () => ({ spec, pos, look }),
    });
    cleanups.push(() => ctrl.stop());

    // Press V while dismounted -> ignored, not prevented.
    const footEv = new KeyboardEvent('keydown', { key: 'v', code: 'KeyV', cancelable: true });
    window.dispatchEvent(footEv);
    expect(footEv.defaultPrevented).toBe(false);
    expect(ctrl.getViewMode()).toBe('chase');

    // Mount Flycycle -> starts in chase HUD strip with V View hint.
    publishCraftTelemetry(fakeApp, makeCraft({ tier: 'flycycle', mounted: true }));
    expect(ctrl.getViewMode()).toBe('chase');
    expect(ctrl.getActivePanel()?.presentation).toBe('hud-strip');

    // Press V while typing inside an <input> -> ignored.
    const input = document.createElement('input');
    document.body.appendChild(input);
    cleanups.push(() => input.remove());
    input.focus();
    const inputEv = new KeyboardEvent('keydown', {
      key: 'v',
      code: 'KeyV',
      cancelable: true,
      bubbles: true,
    });
    input.dispatchEvent(inputEv);
    expect(ctrl.getViewMode()).toBe('chase');
    input.blur();

    // Press V while mounted -> switches to first-person 3D cockpit console.
    const toFp = new KeyboardEvent('keydown', { key: 'v', code: 'KeyV', cancelable: true });
    window.dispatchEvent(toFp);
    expect(toFp.defaultPrevented).toBe(true);
    expect(ctrl.getViewMode()).toBe('first-person');
    expect(ctrl.getActivePanel()?.presentation).toBe('world-screen');

    // Dismount -> restores chase view cleanly so next mount starts in chase mode.
    publishCraftTelemetry(fakeApp, makeCraft({ tier: 'none', mounted: false }));
    expect(ctrl.isActive()).toBe(false);
    expect(ctrl.getViewMode()).toBe('chase');

    // Re-mount Ship -> starts in chase HUD strip, V toggles to first-person and back.
    publishCraftTelemetry(fakeApp, makeCraft({ tier: 'ship', mounted: true }));
    expect(ctrl.getActivePanel()?.presentation).toBe('hud-strip');
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'v', code: 'KeyV', cancelable: true }),
    );
    expect(ctrl.getViewMode()).toBe('first-person');
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'v', code: 'KeyV', cancelable: true }),
    );
    expect(ctrl.getViewMode()).toBe('chase');
    expect(ctrl.getActivePanel()?.presentation).toBe('hud-strip');
  });
});
