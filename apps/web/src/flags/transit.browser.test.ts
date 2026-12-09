import type { MainToSim, RingPos, RingSpec } from '@arcward/core';
import { setTelemetry } from '@arcward/obs';
import { ringSpecFromName } from '@arcward/ringspec';
import { mountTransitRidePanel, type TransitRidePanelHandle } from '@arcward/ui';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { App, LiveViewPose } from '../app.ts';
import { attachTransitBoot, type TransitBootHandle } from '../transit/boot.ts';

let bootCtrl: TransitBootHandle | null = null;
let panelHandle: TransitRidePanelHandle | null = null;

function createMockBrowserApp(spec: RingSpec, initialPos: RingPos) {
  let pos = { ...initialPos };
  let mode: 'walk' | 'fly' = 'walk';
  const simMsgs: MainToSim[] = [];

  const app = {
    spec,
    flags: ['transit'],
    sim: {
      send(msg: MainToSim) {
        simMsgs.push(msg);
        if (msg.type === 'teleport') pos = { ...msg.pos };
        if (msg.type === 'setMode') mode = msg.mode;
      },
      on: () => () => {},
    },
    exitPointerLock: () => {},
    readLiveView: (): LiveViewPose => ({ tick: 1, pos, look: [0, 0] }),
    readCurrentView: () => ({ pos, look: [0, 0] as const, timeS: 0, mode }),
    onRingChange: () => () => {},
  } as unknown as App;

  return { app, simMsgs, getPos: () => pos, getMode: () => mode };
}

beforeEach(() => {
  setTelemetry(false);
});

afterEach(() => {
  bootCtrl?.stop();
  bootCtrl = null;
  panelHandle?.destroy?.();
  panelHandle = null;
  document.documentElement.classList.remove('aw-clean');
  document.body.replaceChildren();
  setTelemetry(false);
});

describe('flags/transit end-to-end with UI panel (Chromium)', () => {
  it('mounts dormant UI panel, hydrates live stations, toggles KeyZ dialog with guards, repairs, boards, and lands', () => {
    const wreckedSpec = { ...ringSpecFromName('amber-arc').spec, condition: 'wrecked' as const };
    const host = document.createElement('div');
    host.className = 'aw-ui';
    document.body.appendChild(host);

    // 1. Mount UI panel BEFORE transit boot attaches (dormant until active: true).
    panelHandle = mountTransitRidePanel(host);
    expect(host.hidden).toBe(true);
    expect(host.children.length).toBe(0);

    const mock = createMockBrowserApp(wreckedSpec, { ts0: 0, s: 0, u: 0, h: 12 });
    bootCtrl = attachTransitBoot(mock.app, { intervalMs: 0 });

    // Panel becomes visible immediately after hydration.
    expect(host.hidden).toBe(false);
    const openBtn = host.querySelector<HTMLButtonElement>('button.aw-transit-open');
    expect(openBtn).not.toBeNull();

    // 2. Clean view & foreign modal guard KeyZ, then plain KeyZ opens Transit Network <dialog>.
    document.documentElement.classList.add('aw-clean');
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyZ', bubbles: true }));
    expect(host.querySelector<HTMLDialogElement>('dialog.aw-transit-dialog')?.open).toBe(false);
    document.documentElement.classList.remove('aw-clean');

    const input = document.createElement('input');
    document.body.appendChild(input);
    input.focus();
    input.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyZ', bubbles: true }));
    expect(host.querySelector<HTMLDialogElement>('dialog.aw-transit-dialog')?.open).toBe(false);
    input.remove();

    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyZ', bubbles: true }));
    const dialog = host.querySelector<HTMLDialogElement>('dialog.aw-transit-dialog');
    expect(dialog?.open).toBe(true);

    // 3. Repair any broken segment in preview and board destination route.
    const repairBtn = host.querySelector<HTMLButtonElement>('button.aw-transit-repair');
    if (repairBtn && !repairBtn.hidden) {
      repairBtn.click();
    }
    const boardBtn = host.querySelector<HTMLButtonElement>('button.aw-transit-board');
    expect(boardBtn).not.toBeNull();
    expect(boardBtn?.disabled).toBe(false);
    boardBtn?.click();

    // Live compressed-ride HUD appears and advances smoothly via teleport to arrival.
    const rideCard = host.querySelector<HTMLElement>('.aw-transit-ride-card');
    expect(rideCard?.hidden).toBe(false);

    for (let i = 0; i < 30 && bootCtrl.getSnapshot().ride !== null; i++) {
      bootCtrl.tick(1.0);
    }
    expect(bootCtrl.getSnapshot().ride).toBeNull();
    expect(mock.simMsgs.some((m) => m.type === 'teleport')).toBe(true);
    expect(mock.simMsgs.at(-1)?.type).toBe('teleport');

    // Teardown cleanly returns panel to dormant hidden state.
    bootCtrl.stop();
    expect(host.hidden).toBe(true);
  });
});
