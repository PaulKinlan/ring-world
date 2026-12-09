import type { MainToSim, RingPos } from '@arcward/core';
import { setTelemetry } from '@arcward/obs';
import { ringSpecFromName } from '@arcward/ringspec';
import {
  mountUniverseChartPanel,
  UNIVERSE_CHART_ACTION_EVENT,
  UNIVERSE_CHART_READY_EVENT,
  type UniverseChartPanelHandle,
} from '@arcward/ui';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { App, AppRingUpdate, LiveViewPose } from '../app.ts';
import { attachSystemSpace, type SystemSpaceController } from '../system-space/boot.ts';
import {
  SYSTEM_SPACE_FLAG,
  SYSTEM_SPACE_LAUNCH_DURATION_S,
  SYSTEM_SPACE_RETURN_DURATION_S,
} from '../system-space/mirror.ts';

let ctrl: SystemSpaceController | null = null;
let panelHandle: UniverseChartPanelHandle | null = null;

beforeEach(() => setTelemetry(false));
afterEach(() => {
  ctrl?.stop();
  ctrl = null;
  panelHandle?.destroy?.();
  panelHandle = null;
  document.documentElement.classList.remove('aw-clean');
  document.body.replaceChildren();
  setTelemetry(false);
});

describe('flags/system-space end-to-end with @arcward/ui universe-chart (Chromium)', () => {
  it('mounts universe chart panel, opens via Shift+U, launches/returns via buttons, and swaps rings cleanly', () => {
    const { spec } = ringSpecFromName('salt-reef', {
      ringClass: 'small',
      gravityG: 1,
      radiusM: 5_000_000,
    });
    let pos: RingPos = { ts0: 0, s: 10, u: 0, h: 10 };
    let mode: 'walk' | 'fly' = 'walk';
    const simMsgs: MainToSim[] = [];
    const ringUpdates: AppRingUpdate[] = [];
    let onRingCb: ((next: AppRingUpdate) => void) | null = null;

    const app = {
      spec,
      address: {
        ring: spec.name,
        overrides: { ringClass: spec.ringClass },
        flags: [SYSTEM_SPACE_FLAG],
      },
      flags: [SYSTEM_SPACE_FLAG],
      readLiveView: (): LiveViewPose => ({ tick: 1, pos, look: [0, 0] }),
      readCurrentView: () => ({ pos, look: [0, 0], timeS: 4, mode }),
      onRingChange: (cb: (next: AppRingUpdate) => void) => {
        onRingCb = cb;
        return () => {
          onRingCb = null;
        };
      },
      updateRing: (next: AppRingUpdate) => {
        ringUpdates.push(next);
        onRingCb?.(next);
      },
      sim: {
        send(m: MainToSim) {
          simMsgs.push(m);
          if (m.type === 'teleport') pos = { ...m.pos };
          if (m.type === 'setMode') mode = m.mode;
        },
        on: () => () => {},
      },
    } as unknown as App;

    const uiRoot = document.createElement('div');
    uiRoot.className = 'aw-ui';
    const host = document.createElement('div');
    uiRoot.appendChild(host);
    document.body.appendChild(uiRoot);
    panelHandle = mountUniverseChartPanel(host);

    ctrl = attachSystemSpace(app, { pollMs: 60_000, storage: null });
    document.dispatchEvent(new CustomEvent(UNIVERSE_CHART_READY_EVENT));

    expect(host.hidden).toBe(false);
    const openBtn = host.querySelector('button.aw-uchart-open') as HTMLButtonElement | null;
    expect(openBtn).not.toBeNull();

    // Non-Shift KeyU does NOT open the chart (reserved for sky-arch-beacons).
    window.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'KeyU', shiftKey: false, bubbles: true }),
    );
    expect(ctrl.dialogOpen).toBe(false);

    // Shift+U opens dialog cleanly.
    window.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'KeyU', shiftKey: true, bubbles: true }),
    );
    expect(ctrl.dialogOpen).toBe(true);

    // Dispatch launch & step through whole-ring reveal.
    document.dispatchEvent(
      new CustomEvent(UNIVERSE_CHART_ACTION_EVENT, { detail: { action: 'launch-rim-port' } }),
    );
    expect(ctrl.mode).toBe('rim-launch');
    expect(simMsgs.some((m) => m.type === 'setMode' && m.mode === 'fly')).toBe(true);

    for (let i = 0; i < Math.ceil(SYSTEM_SPACE_LAUNCH_DURATION_S / 0.25) + 1; i++) {
      ctrl.stepFlight(0.25);
    }
    expect(ctrl.mode).toBe('whole-ring-reveal');

    // Return & jump cleanly.
    document.dispatchEvent(
      new CustomEvent(UNIVERSE_CHART_ACTION_EVENT, { detail: { action: 'return-rim-port' } }),
    );
    for (let i = 0; i < Math.ceil(SYSTEM_SPACE_RETURN_DURATION_S / 0.25) + 1; i++) {
      ctrl.stepFlight(0.25);
    }
    expect(ctrl.mode).toBe('on-ring');

    document.dispatchEvent(
      new CustomEvent(UNIVERSE_CHART_ACTION_EVENT, {
        detail: { action: 'jump-system', systemId: 'pale-span', method: 'gate' },
      }),
    );
    expect(ringUpdates).toHaveLength(1);
    expect(ringUpdates[0]?.spec.name).toBe('pale-span');

    ctrl.stop();
    expect(host.hidden).toBe(true);
  });
});
