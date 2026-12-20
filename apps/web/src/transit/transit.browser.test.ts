// Real Chromium 1440x900 browser verification for M4 Under-Floor Maglev & Rim-Wall
// Transit Ride v3 (`apps/web/src/transit/**`, #5124).
import type { RingPos, RingSpec } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { mountTransitRidePanel } from '@arcward/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import type { App, AppRingUpdate } from '../app.ts';
import {
  attachTransitBoot,
  TRANSIT_RELAY_REPAIRED_EVENT,
  TRANSIT_V3_STYLE_ID,
  type TransitRelayRepairedDetail,
} from './boot.ts';

function rectsOverlap(a: DOMRect, b: DOMRect): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

function makeBrowserApp(initialSpec: RingSpec, initialPos: RingPos) {
  let spec = initialSpec;
  let pos = initialPos;
  const ringCallbacks: Array<(next: AppRingUpdate) => void> = [];
  const sentSim: unknown[] = [];

  const app: Pick<
    App,
    'spec' | 'readLiveView' | 'readCurrentView' | 'onRingChange' | 'exitPointerLock'
  > &
    Partial<Pick<App, 'sim'>> = {
    get spec() {
      return spec;
    },
    readLiveView: () => ({ pos, look: [0, 0] as [number, number], tick: 1 }),
    readCurrentView: () => ({
      pos,
      look: [0, 0] as [number, number],
      mode: 'walk' as const,
      timeS: 42,
      fov: 1.0,
      groundH: 10,
      underwater: false,
      inCave: false,
    }),
    onRingChange: (fn) => {
      ringCallbacks.push(fn);
      return () => {
        const idx = ringCallbacks.indexOf(fn);
        if (idx >= 0) ringCallbacks.splice(idx, 1);
      };
    },
    exitPointerLock: () => {},
    sim: {
      send: (msg: unknown) => {
        sentSim.push(msg);
      },
    } as unknown as App['sim'],
  };

  return {
    app,
    sentSim,
    setPos(next: RingPos) {
      pos = next;
    },
    swapRing(nextSpec: RingSpec) {
      spec = nextSpec;
      for (const fn of ringCallbacks) {
        fn({
          spec: nextSpec,
          address: { name: nextSpec.name } as unknown as AppRingUpdate['address'],
          spawn: { ts0: 0, s: 0, u: 0, h: 12 },
          look: [0, 0],
          timeS: 42,
          mode: 'walk',
          fromClass: 'bishop',
          toClass: 'bishop',
          keepView: false,
        });
      }
    },
  };
}

describe('M4 Transit Ride v3 Chromium 1440x900 Verification (#5124)', () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) {
      cleanups.pop()?.();
    }
    document.documentElement.classList.remove('aw-clean');
    document.body.classList.remove('aw-clean');
  });

  it('mounts in-dialog corridor/Option-B strip with 0 px overlap, zero extra floating pills, live relay upgrade, Clean View, and capture-phase Escape', async () => {
    await page.viewport(1440, 900);

    const uiRoot = document.createElement('div');
    uiRoot.className = 'aw-ui';
    const host = document.createElement('section');
    host.className = 'aw-panel aw-p-transit-ride';
    uiRoot.appendChild(host);
    document.body.appendChild(uiRoot);
    cleanups.push(() => uiRoot.remove());

    const panelHandle = mountTransitRidePanel(host);
    cleanups.push(() => panelHandle.destroy?.());

    const base = ringSpecFromName('island-three', { ringClass: 'bishop' }).spec;
    const { bands: _omit, ...withoutBands } = base;
    const oneillDefaulted: RingSpec = {
      ...withoutBands,
      ends: 'caps',
      condition: 'failing',
      circumferenceM: 20_480,
      radiusM: 3_259,
      widthM: 32_000,
      generator: 'oneill-banded-v1',
    };

    // Start over an O'Neill Option B glass window strip (multi-tile ts0 > 0)
    const glassAbsS = oneillDefaulted.circumferenceM * (0.72 / 3);
    const glassPos: RingPos = {
      ts0: Math.floor(glassAbsS / 64),
      s: glassAbsS % 64,
      u: 200,
      h: 16,
    };

    const harness = makeBrowserApp(oneillDefaulted, glassPos);
    const boot = attachTransitBoot(harness.app, {
      doc: document,
      win: window,
      intervalMs: 0,
      enableAudio: false,
    });
    cleanups.push(() => boot.stop());
    await vi.waitFor(() => expect(boot.getSnapshot().currentStationId).toBeTruthy());

    // Zero new floating HUD pills outside the existing transit host
    expect(document.querySelectorAll('.aw-tr-v3-strip').length).toBe(0);
    expect(document.getElementById(TRANSIT_V3_STYLE_ID)).not.toBeNull();

    // Open Transit Network dialog via KeyZ
    window.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'KeyZ', key: 'z', bubbles: true, cancelable: true }),
    );
    expect(boot.getSnapshot().openDialog).toBe(true);

    const dialog = document.querySelector<HTMLDialogElement>('dialog.aw-transit-dialog');
    expect(dialog).not.toBeNull();
    expect(dialog?.open).toBe(true);

    // In-dialog v3 corridor strip mounts strictly inside dialog.aw-transit-dialog
    const strip = dialog?.querySelector<HTMLDivElement>('.aw-tr-v3-strip');
    expect(strip).not.toBeNull();
    expect(strip?.hidden).toBe(false);
    expect(strip?.getAttribute('data-glass-crossing')).toBe('true');
    expect(strip?.textContent).toContain('Banded Cylinder Spine');
    expect(strip?.textContent).toContain('Glass-Bay Margin');
    expect(strip?.textContent).toContain('Relay Damaged');

    // Verify 0 px overlap between the v3 strip, dialog head, and transit layout at 1440x900
    const headEl = dialog?.querySelector<HTMLElement>('.aw-transit-dialog-head');
    const layoutEl = dialog?.querySelector<HTMLElement>('.aw-transit-layout');
    expect(headEl).not.toBeNull();
    expect(layoutEl).not.toBeNull();
    if (strip && headEl && layoutEl && dialog) {
      const stripRect = strip.getBoundingClientRect();
      const headRect = headEl.getBoundingClientRect();
      const layoutRect = layoutEl.getBoundingClientRect();
      const dialogRect = dialog.getBoundingClientRect();
      expect(stripRect.width).toBeGreaterThan(200);
      expect(stripRect.height).toBeGreaterThan(20);
      expect(rectsOverlap(stripRect, headRect)).toBe(false);
      expect(rectsOverlap(stripRect, layoutRect)).toBe(false);
      expect(stripRect.left).toBeGreaterThanOrEqual(dialogRect.left);
      expect(stripRect.right).toBeLessThanOrEqual(dialogRect.right + 1);
    }

    // Live M5 relay repair event updates the in-dialog strip telemetry
    const originId = boot.getSnapshot().currentStationId;
    expect(originId).toBeTruthy();
    document.dispatchEvent(
      new CustomEvent<TransitRelayRepairedDetail>(TRANSIT_RELAY_REPAIRED_EVENT, {
        detail: { stationId: originId, stage: 'online' },
      }),
    );
    expect(strip?.textContent).toContain('Relay Online');
    expect(strip?.textContent).toContain('1.45×');

    // v4 Mobile 390×844 clamp: dialog & in-dialog telemetry strip stay strictly on-screen (0 px overflow)
    // alongside `.aw-p-tool-dock` and `.aw-toast.aw-show`.
    const toolDockFixture = document.createElement('section');
    toolDockFixture.className = 'aw-panel aw-p-tool-dock';
    const toastFixture = document.createElement('div');
    toastFixture.className = 'aw-toast aw-show';
    document.body.append(toolDockFixture, toastFixture);
    await page.viewport(390, 844);
    if (dialog && strip) {
      const dlgRect390 = dialog.getBoundingClientRect();
      const stripRect390 = strip.getBoundingClientRect();
      expect(dlgRect390.left).toBeGreaterThanOrEqual(0);
      expect(dlgRect390.right).toBeLessThanOrEqual(390.5);
      expect(dlgRect390.width).toBeGreaterThan(340);
      expect(dlgRect390.bottom).toBeLessThanOrEqual(844.5);
      expect(stripRect390.left).toBeGreaterThanOrEqual(dlgRect390.left - 0.5);
      expect(stripRect390.right).toBeLessThanOrEqual(dlgRect390.right + 0.5);
    }
    toolDockFixture.remove();
    toastFixture.remove();
    await page.viewport(1440, 900);

    // Clean View body.aw-clean hides both strip and dialog cleanly
    document.body.classList.add('aw-clean');
    if (strip) {
      expect(getComputedStyle(strip).display).toBe('none');
    }
    if (dialog) {
      expect(getComputedStyle(dialog).display).toBe('none');
    }
    document.body.classList.remove('aw-clean');

    // Stacked higher modal <dialog open> prevents Escape from closing Transit underneath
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
    expect(boot.getSnapshot().openDialog).toBe(true);
    foreignModal.remove();

    // IME composition (keyCode 229) does not close Transit dialog
    const imeEv = new KeyboardEvent('keydown', {
      code: 'Escape',
      key: 'Escape',
      isComposing: true,
      bubbles: true,
      cancelable: true,
    });
    window.dispatchEvent(imeEv);
    expect(boot.getSnapshot().openDialog).toBe(true);

    // Clean capture-phase Escape closes Transit dialog cleanly
    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        code: 'Escape',
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(boot.getSnapshot().openDialog).toBe(false);
    expect(dialog?.open).toBe(false);

    // Ring swap to newest worldgen generator updates flavor cleanly
    const seaStacksSpec: RingSpec = {
      ...ringSpecFromName('amber-hollow', { ringClass: 'bishop' }).spec,
      generator: 'sea-stacks-v1',
    };
    harness.swapRing(seaStacksSpec);
    await vi.waitFor(() => expect(boot.getSnapshot().currentStationId).toBeTruthy());
    expect(boot.getCorridorContext()?.corridorTitle).toBe('Sea-Stack Causeway');
    expect(boot.getCorridorContext()?.optionBPairs).toBe(0);

    // Clean stop removes strip and ref-counted stylesheet
    boot.stop();
    expect(document.getElementById(TRANSIT_V3_STYLE_ID)).toBeNull();
    expect(document.querySelectorAll('.aw-tr-v3-strip').length).toBe(0);
  });
});
