// Real Chromium DOM & accessibility test for `?flags=flight-autopilot` (#331, #2219).
import type { RingSpec } from '@arcward/core';
import { afterEach, describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import { FLIGHT_AUTOPILOT_FLAG } from '../flags/flight-autopilot.ts';
import { attachFlightAutopilot, type FlightAutopilotController } from './boot.ts';

function makeOneillSpec(): RingSpec {
  return {
    gen: 'test',
    name: 'island-three-banded',
    seed: 77n,
    ringClass: 'oneill',
    radiusM: 3_259,
    widthM: 32_000,
    circumferenceM: 20_480,
    gravityG: 1,
    spinMps: 179,
    rotationS: 114,
    star: {
      starClass: 'yellow',
      luminositySun: 1,
      colorRGB: [1, 0.98, 0.94],
      angularRadiusRad: 0.0046,
    },
    light: { kind: 'orbital', orbit: { tiltRad: 0.05, dayLengthS: 86_400, phase: 0 } },
    oceanFraction: 0.35,
    atmosphere: { density: 1, tintRGB: [0.5, 0.78, 1], haze: 0.2 },
    condition: 'pristine',
    rimWallHeightM: 0,
    ends: 'caps',
    bands: 6,
  };
}

let activeCtrl: FlightAutopilotController | null = null;

afterEach(() => {
  activeCtrl?.stop();
  activeCtrl = null;
  document.documentElement.classList.remove('aw-clean');
});

describe('flight-autopilot browser DOM, 0-overlap dock, Alt+Shift+=, yield & Escape (#331)', () => {
  it('docks at left: 14px; top: 374px, opens via Alt+Shift+=, shows O’Neill Option B switch, yields on WASD & cleans up', () => {
    const simSent: Array<Record<string, unknown>> = [];
    const app = {
      spec: makeOneillSpec(),
      address: { ring: 'island-three-banded', overrides: {}, flags: [FLIGHT_AUTOPILOT_FLAG] },
      flags: [FLIGHT_AUTOPILOT_FLAG],
      sim: {
        send: (msg: Record<string, unknown>) => simSent.push(msg),
        on: () => () => {},
      },
      readLiveView: () => ({
        tick: 1,
        pos: { ts0: 26, s: 44, u: 0, h: 120 },
        look: [0, 0] as const,
      }),
      readCurrentView: () => ({
        pos: { ts0: 26, s: 44, u: 0, h: 120 },
        look: [0, 0] as const,
        timeS: 0,
        mode: 'walk' as const,
      }),
      onRingChange: () => () => {},
    } as unknown as App;

    activeCtrl = attachFlightAutopilot(app, {
      autoStartLoop: false,
      reducedMotion: true,
      sampleHeightM: () => 25,
    });

    const host = document.querySelector<HTMLElement>('.aw-fa-host');
    expect(host).not.toBeNull();
    const cs = getComputedStyle(host as HTMLElement);
    expect(cs.position).toBe('fixed');
    expect(cs.left).toBe('14px');
    expect(cs.top).toBe('374px');

    // Clean View hides the trigger host cleanly
    document.documentElement.classList.add('aw-clean');
    expect(getComputedStyle(host as HTMLElement).display).toBe('none');
    document.documentElement.classList.remove('aw-clean');
    expect(getComputedStyle(host as HTMLElement).display).not.toBe('none');

    // Bare Equal is ignored; Alt+Shift+= opens native <dialog>
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Equal', bubbles: true }));
    expect(activeCtrl.open).toBe(false);

    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        code: 'Equal',
        altKey: true,
        shiftKey: true,
        bubbles: true,
      }),
    );
    expect(activeCtrl.open).toBe(true);
    const dialog = document.querySelector<HTMLDialogElement>('dialog.aw-fa-dialog');
    expect(dialog?.open).toBe(true);

    // Option B Stay on Land Strip switch is visible and toggleable on ends='caps', bands=6
    const stripRow = dialog?.querySelector<HTMLElement>('.aw-fa-strip-row');
    expect(stripRow?.hidden).toBe(false);
    const stripSwitch = dialog?.querySelector<HTMLButtonElement>('.aw-fa-switch');
    expect(stripSwitch?.getAttribute('aria-checked')).toBe('true');
    stripSwitch?.click();
    expect(activeCtrl.stayOnLandStrip).toBe(false);
    expect(stripSwitch?.getAttribute('aria-checked')).toBe('false');

    // Click Scenic Cruise (240 m) -> engages fly mode & updates quick-off visibility
    const scenicBtn = dialog?.querySelector<HTMLButtonElement>('button[data-preset="scenic"]');
    scenicBtn?.click();
    expect(activeCtrl.active).toBe(true);
    expect(activeCtrl.preset).toBe('scenic');
    expect(simSent.some((m) => m.type === 'setMode' && m.mode === 'fly')).toBe(true);
    const quickOff = host?.querySelector<HTMLButtonElement>('.aw-fa-quick-off');
    expect(quickOff?.hidden).toBe(false);

    // Step emits teleport command
    activeCtrl.step(0.05);
    expect(simSent.some((m) => m.type === 'teleport')).toBe(true);

    // Capture-phase Escape closes dialog first without crashing
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', bubbles: true }));
    expect(activeCtrl.open).toBe(false);
    expect(dialog?.open).toBe(false);
    expect(activeCtrl.active).toBe(true);

    // Manual KeyW yields autopilot immediately
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW', bubbles: true }));
    expect(activeCtrl.active).toBe(false);
    expect(quickOff?.hidden).toBe(true);

    // Idempotent stop cleans up DOM & ref-counted style tag
    activeCtrl.stop();
    expect(document.querySelector('.aw-fa-host')).toBeNull();
    expect(document.querySelector('dialog.aw-fa-dialog')).toBeNull();
    expect(document.getElementById('aw-flight-autopilot-styles')).toBeNull();
  });
});
