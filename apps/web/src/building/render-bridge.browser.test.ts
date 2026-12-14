import type { RingSpec, WorkerScope } from '@arcward/core';
import { discoverPasses } from '@arcward/render';
import { ringSpecFromName } from '@arcward/ringspec';
import { BUILDING_ACTION_EVENT, type BuildingPanelHandle, mountBuildingPanel } from '@arcward/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import type { App, AppOptions } from '../app.ts';
import buildingFlag from '../flags/building.ts';
import { configureDeclarativeBoot } from '../skeleton/flag-helpers.ts';
import { attachBuildingBridge, type BuildingBridgeController } from './boot.ts';
import { BUILDING_ENCLOSURE_EVENT, type BuildingEnclosureDetail } from './enclosure.ts';
import { attachBuildingRenderBridge, isBuildingRenderPortMessage } from './render-bridge.ts';

let bridgeCtrl: BuildingBridgeController | null = null;
let panelHandle: BuildingPanelHandle | null = null;

afterEach(() => {
  bridgeCtrl?.stop();
  bridgeCtrl = null;
  panelHandle?.destroy?.();
  panelHandle = null;
  document.documentElement.classList.remove('aw-clean');
  document.body.replaceChildren();
});

describe('building render-bridge end-to-end with UI panel & BuildingPass (Chromium)', () => {
  it('streams placed shelter parts over buildingFlag MessageChannel into discovered BuildingPass and clears on stop()', async () => {
    await page.viewport(1440, 900);
    const spec: RingSpec = ringSpecFromName('amber-reach').spec;
    const passEntry = discoverPasses().find((p) => p.id === 'building');
    expect(passEntry).toBeDefined();
    const realBuildingPass = passEntry?.module.default();
    expect(realBuildingPass?.name).toBe('building');

    const setBatchSpy = vi.spyOn(
      realBuildingPass as unknown as {
        setBuildingBatch(batch: unknown): void;
      },
      'setBuildingBatch',
    );
    const setReducedSpy = vi.spyOn(
      realBuildingPass as unknown as {
        setReducedMotion(reduced: boolean): void;
      },
      'setReducedMotion',
    );

    const scopeListeners = new Set<(ev: MessageEvent) => void>();
    const hooks = attachBuildingRenderBridge({
      addEventListener: ((_type: string, fn: (ev: MessageEvent) => void) => {
        scopeListeners.add(fn);
      }) as Pick<WorkerScope, 'addEventListener'>['addEventListener'],
    });
    hooks.onPasses?.([realBuildingPass as NonNullable<typeof realBuildingPass>], spec);

    // 1. Run buildingFlag.configure(boot) to extract transferred render MessagePort cleanly.
    let transferredPort: MessagePort | null = null;
    const bootConfig = {
      workers: (_kind: 'render' | 'sim') =>
        ({
          postMessage(msg: unknown) {
            if (isBuildingRenderPortMessage(msg)) {
              transferredPort = msg.port;
              for (const fn of scopeListeners) {
                fn({ data: msg } as MessageEvent);
              }
            }
          },
        }) as unknown as Worker,
    };
    const cleanupConfigure = configureDeclarativeBoot(
      buildingFlag,
      bootConfig as unknown as AppOptions,
    );
    expect(typeof cleanupConfigure).toBe('function');
    bootConfig.workers('render');
    expect(transferredPort).not.toBeNull();

    // 2. Mount dormant building panel and extract claimed port1 via attachBuildingBridge or direct port pair.
    const host = document.createElement('div');
    host.className = 'aw-ui';
    document.body.appendChild(host);
    panelHandle = mountBuildingPanel(host);
    expect(host.hidden).toBe(true);

    // Claim port1 cleanly through buildingFlag.apply-compatible boot wiring, or clean channel test:
    cleanupConfigure?.();
    const channel = new MessageChannel();
    for (const fn of scopeListeners) {
      fn({ data: { __arcwardBuildingRenderPort: true, port: channel.port2 } } as MessageEvent);
    }

    let pos = { ts0: 0, s: 10, u: 0, h: 10 };
    const app = {
      spec,
      flags: ['building'],
      // No view direction: Build cannot aim, so it places at the player's position (the
      // behaviour before #4832), which is what this render-bridge test is about.
      readLiveView: () => ({ tick: 1, pos }),
      readCurrentView: () => ({ pos, timeS: 0, mode: 'walk' as const }),
      onRingChange: () => () => {},
    } as unknown as App;

    const encEvents: BuildingEnclosureDetail[] = [];
    const onEnc = (ev: Event) => {
      encEvents.push((ev as CustomEvent<BuildingEnclosureDetail>).detail);
    };
    document.addEventListener(BUILDING_ENCLOSURE_EVENT, onEnc);

    bridgeCtrl = attachBuildingBridge(app, {
      enableAudio: false,
      storage: null,
      renderPort: channel.port1,
    });
    expect(host.hidden).toBe(true);

    // Shift+B opens Builder Kit HUD -> mounts panel cleanly.
    window.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'KeyB', shiftKey: true, bubbles: true }),
    );
    expect(bridgeCtrl.panelOpen).toBe(true);
    expect(host.hidden).toBe(false);

    // Place 2 walls -> BuildingPass.setBuildingBatch receives transferred 2-part SoA batch.
    document.dispatchEvent(
      new CustomEvent(BUILDING_ACTION_EVENT, {
        detail: {
          action: 'place-part',
          partKind: 'stone-wall',
          yawDeg: 0,
          snapEnabled: true,
        },
      }),
    );
    pos = { ts0: 0, s: 12, u: 0, h: 10 };
    document.dispatchEvent(
      new CustomEvent(BUILDING_ACTION_EVENT, {
        detail: {
          action: 'place-part',
          partKind: 'roof-slate',
          yawDeg: 90,
          snapEnabled: true,
        },
      }),
    );

    // Live enclosure event updates cleanly for M5 survival & shelter-hearth audio
    expect(encEvents.at(-1)?.enclosure).toBeGreaterThan(0.4);
    expect(encEvents.at(-1)?.material).toBe('stone');

    // Guarded capture-phase Escape closes panel cleanly (ignoring IME & Clean View)
    window.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'Escape', isComposing: true, bubbles: true }),
    );
    expect(bridgeCtrl.panelOpen).toBe(true);
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', bubbles: true }));
    expect(bridgeCtrl.panelOpen).toBe(false);

    await vi.waitFor(
      () => {
        const lastArg = setBatchSpy.mock.calls.at(-1)?.[0] as { count?: number } | null | undefined;
        expect(lastArg?.count).toBe(2);
      },
      { interval: 5 },
    );
    expect(setReducedSpy).toHaveBeenCalled();

    // Stopping bridge sends clear -> BuildingPass.setBuildingBatch(null) and hides UI panel.
    bridgeCtrl.stop();
    document.removeEventListener(BUILDING_ENCLOSURE_EVENT, onEnc);
    expect(encEvents.at(-1)?.active).toBe(false);
    expect(encEvents.at(-1)?.enclosure).toBe(0);
    await vi.waitFor(
      () => {
        expect(setBatchSpy.mock.calls.at(-1)?.[0]).toBeNull();
      },
      { interval: 5 },
    );
    expect(host.hidden).toBe(true);
    channel.port2.close();
  });
});
