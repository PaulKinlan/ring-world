import { type MainToRender, type MainToSim, PROTOCOL_VERSION, type RingPos } from '@arcward/core';
import { setTelemetry } from '@arcward/obs';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { craftAirThicknessM } from '@arcward/sim';
import {
  CHORD_DRIVE_ACTION_EVENT,
  CHORD_DRIVE_EVENT,
  CHORD_DRIVE_READY_EVENT,
  type ChordArcPanelHandle,
  type ChordDriveHudDetail,
  mountChordArcPanel,
} from '@arcward/ui';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { App, LiveViewPose } from '../app.ts';
import { attachChordDrive, type ChordDriveController } from '../chord-drive/boot.ts';
import { publishCraftTelemetry, registerCraftBridge } from '../craft/bridge.ts';

let ctrl: ChordDriveController | null = null;
let cleanupBridge: (() => void) | null = null;
let panelHandle: ChordArcPanelHandle | null = null;

beforeEach(() => setTelemetry(false));
afterEach(() => {
  ctrl?.stop();
  ctrl = null;
  panelHandle?.destroy();
  panelHandle = null;
  cleanupBridge?.();
  cleanupBridge = null;
  document.documentElement.classList.remove('aw-clean');
  document.body.replaceChildren();
  setTelemetry(false);
});

describe('flags/chord-drive end-to-end (Chromium)', () => {
  it('enforces KeyG/KeyH precedence, input/dialog/clean-view guards, READY replay, and abort/handoff actions', () => {
    const o = presets.small;
    if (!o) throw new Error('Missing small ring preset');
    const spec = ringSpecFromName('amber-hollow', { ...o, gravityG: 1 }).spec;
    const airTop = craftAirThicknessM(spec);

    let pos: RingPos = { ts0: 100, s: 0, u: 0, h: 10 };
    let mode: 'walk' | 'fly' = 'walk';
    const simMsgs: MainToSim[] = [];
    const renderMsgs: MainToRender[] = [];

    const app = {
      spec,
      sim: {
        send(m: MainToSim) {
          simMsgs.push(m);
          if (m.type === 'teleport') pos = { ...m.pos };
          if (m.type === 'setMode') mode = m.mode;
        },
        on: () => () => {},
      },
      render: {
        send(m: MainToRender) {
          renderMsgs.push(m);
        },
        on: () => () => {},
      },
      readLiveView: (): LiveViewPose => ({ tick: 1, pos, look: [0, 0.1] }),
      readCurrentView: () => ({ pos, look: [0, 0.1], timeS: 0, mode }),
      onRingChange: () => () => {},
    } as unknown as App;

    // Register craft bridge so `?flags=craft,chord-drive` tier gating is exercised realistically.
    cleanupBridge = registerCraftBridge(app, {
      setCraftTier() {},
      setCraftReducedMotion() {},
    });
    publishCraftTelemetry(app, {
      tier: 'ship',
      mounted: true,
      speedMps: 0,
      velS: 0,
      velU: 0,
      velH: 0,
      altAglM: 10,
      energy: 1,
      boostActive: false,
      overWater: false,
      grounded: false,
      airDensity: 1,
      effectiveG: 1,
      rollRad: 0,
      reducedMotion: false,
    });

    const received: ChordDriveHudDetail[] = [];
    const onChordEvent = (ev: Event) => {
      received.push((ev as CustomEvent<ChordDriveHudDetail>).detail);
    };
    document.addEventListener(CHORD_DRIVE_EVENT, onChordEvent);

    try {
      ctrl = attachChordDrive(app, {
        pollMs: 60_000,
        getGroundHeightM: () => 25,
        getSectorName: () => 'banse-gen',
      });

      // 1. Below air slab: phase === 'locked' and KeyG must NOT be preventDefaulted (craft cycling stays free).
      expect(ctrl.phase).toBe('locked');
      const lowKeyG = new KeyboardEvent('keydown', {
        code: 'KeyG',
        bubbles: true,
        cancelable: true,
      });
      document.dispatchEvent(lowKeyG);
      expect(lowKeyG.defaultPrevented).toBe(false);
      expect(ctrl.phase).toBe('locked');

      // 2. Climb ship above air slab -> standby; READY replay delivers immediately to late-mounted UI!
      pos = { ts0: 100, s: 0, u: 0, h: airTop + 1_500 };
      ctrl.sampleNow();
      expect(ctrl.phase).toBe('standby');

      const beforeReady = received.length;
      document.dispatchEvent(new CustomEvent(CHORD_DRIVE_READY_EVENT));
      expect(received.length).toBeGreaterThan(beforeReady);
      expect(received.at(-1)?.phase).toBe('standby');
      expect(received.at(-1)?.aboveAirSlab).toBe(true);

      // 3. KeyG ignored when typing inside input, when <dialog open>, or in html.aw-clean.
      const input = document.createElement('input');
      document.body.append(input);
      input.focus();
      const inputKeyG = new KeyboardEvent('keydown', {
        code: 'KeyG',
        bubbles: true,
        cancelable: true,
      });
      input.dispatchEvent(inputKeyG);
      expect(inputKeyG.defaultPrevented).toBe(false);
      expect(ctrl.phase).toBe('standby');
      input.blur();

      const dlg = document.createElement('dialog');
      dlg.setAttribute('open', '');
      document.body.append(dlg);
      const dlgKeyG = new KeyboardEvent('keydown', {
        code: 'KeyG',
        bubbles: true,
        cancelable: true,
      });
      document.dispatchEvent(dlgKeyG);
      expect(dlgKeyG.defaultPrevented).toBe(false);
      dlg.remove();

      document.documentElement.classList.add('aw-clean');
      const cleanKeyG = new KeyboardEvent('keydown', {
        code: 'KeyG',
        bubbles: true,
        cancelable: true,
      });
      document.dispatchEvent(cleanKeyG);
      expect(cleanKeyG.defaultPrevented).toBe(false);
      document.documentElement.classList.remove('aw-clean');

      // 4. Bare KeyH while standby yields cleanly to Clean View toggle (does NOT preventDefault).
      const standbyKeyH = new KeyboardEvent('keydown', {
        code: 'KeyH',
        bubbles: true,
        cancelable: true,
      });
      document.dispatchEvent(standbyKeyH);
      expect(standbyKeyH.defaultPrevented).toBe(false);

      // 5. Above air slab, bare KeyG locks chord target (preventDefault stops craft tier unmounting!).
      const lockKeyG = new KeyboardEvent('keydown', {
        code: 'KeyG',
        bubbles: true,
        cancelable: true,
      });
      document.dispatchEvent(lockKeyG);
      expect(lockKeyG.defaultPrevented).toBe(true);
      expect(ctrl.phase).toBe('armed');
      expect(received.at(-1)?.previewPoints?.length).toBe(32);

      // 6. Bare KeyH while armed launches pulse climb (preventDefault prevents Clean View flicker!),
      //    and KeyH again cleanly aborts mid-flight back to ship hover control.
      const launchKeyH = new KeyboardEvent('keydown', {
        code: 'KeyH',
        bubbles: true,
        cancelable: true,
      });
      document.dispatchEvent(launchKeyH);
      expect(launchKeyH.defaultPrevented).toBe(true);
      expect(ctrl.phase).toBe('climb');

      ctrl.stepFrame(0.5);
      expect(
        simMsgs.some((m) => m.type === 'setMode' && m.mode === 'fly') &&
          simMsgs.some((m) => m.type === 'teleport'),
      ).toBe(true);

      const abortKeyH = new KeyboardEvent('keydown', {
        code: 'KeyH',
        bubbles: true,
        cancelable: true,
      });
      document.dispatchEvent(abortKeyH);
      expect(abortKeyH.defaultPrevented).toBe(true);
      expect(ctrl.phase).toBe('abort');
      expect(simMsgs.at(-1)).toEqual({
        v: PROTOCOL_VERSION,
        type: 'setCraftTier',
        tier: 'ship',
      });

      // 7. Panel button ACTION_EVENT target -> engage -> abort works smoothly.
      document.dispatchEvent(
        new CustomEvent(CHORD_DRIVE_ACTION_EVENT, { detail: { action: 'target' } }),
      );
      expect(ctrl.phase).toBe('armed');
      document.dispatchEvent(
        new CustomEvent(CHORD_DRIVE_ACTION_EVENT, { detail: { action: 'engage' } }),
      );
      expect(ctrl.phase).toBe('climb');
      document.dispatchEvent(
        new CustomEvent(CHORD_DRIVE_ACTION_EVENT, { detail: { action: 'abort' } }),
      );
      expect(ctrl.phase).toBe('abort');

      ctrl.stop();
      ctrl = null;
      expect(received.at(-1)?.active).toBe(false);
      expect(renderMsgs.some((m) => m.type === 'setCraftState')).toBe(true);
    } finally {
      document.removeEventListener(CHORD_DRIVE_EVENT, onChordEvent);
    }
  });

  it('integrates end-to-end with @arcward/ui mountChordArcPanel from dormant pill through weightless chord coast and teardown', () => {
    const o = presets.small;
    if (!o) throw new Error('Missing small ring preset');
    const spec = ringSpecFromName('amber-hollow', { ...o, gravityG: 1 }).spec;
    const airTop = craftAirThicknessM(spec);

    let pos: RingPos = { ts0: 100, s: 0, u: 0, h: airTop + 2_000 };
    let mode: 'walk' | 'fly' = 'walk';
    const simMsgs: MainToSim[] = [];

    const app = {
      spec,
      sim: {
        send(m: MainToSim) {
          simMsgs.push(m);
          if (m.type === 'teleport') pos = { ...m.pos };
          if (m.type === 'setMode') mode = m.mode;
        },
        on: () => () => {},
      },
      render: {
        send() {},
        on: () => () => {},
      },
      readLiveView: (): LiveViewPose => ({ tick: 1, pos, look: [Math.PI, 0.08] }),
      readCurrentView: () => ({ pos, look: [Math.PI, 0.08], timeS: 0, mode }),
      onRingChange: () => () => {},
    } as unknown as App;

    const panelHost = document.createElement('section');
    document.body.append(panelHost);
    panelHandle = mountChordArcPanel(panelHost);
    expect(panelHost.hidden).toBe(true);

    ctrl = attachChordDrive(app, {
      pollMs: 60_000,
      maxTargetRangeM: 120_000,
      getGroundHeightM: () => 25,
      getSectorName: () => 'banse-gen',
    });

    expect(panelHost.hidden).toBe(false);
    const btn = panelHost.querySelector('button.aw-ca-btn') as HTMLButtonElement | null;
    expect(btn?.textContent).toBe('Lock Target (G)');

    btn?.click();
    expect(ctrl.phase).toBe('armed');
    const svg = panelHost.querySelector('svg.aw-ca-arc');
    const svgPath = panelHost.querySelector('svg.aw-ca-arc path')?.getAttribute('d') ?? '';
    expect(svg).not.toBeNull();
    expect(svg?.hasAttribute('hidden')).toBe(false);
    expect(svgPath.startsWith('M')).toBe(true);
    expect(btn?.textContent).toBe('Engage Pulse (H)');

    btn?.click();
    expect(ctrl.phase).toBe('climb');
    expect(btn?.textContent).toBe('Abort Chord (H)');

    // Advance into ballistic coast and verify weightless readout in real UI panel DOM.
    for (let i = 0; i < 60 && ctrl.phase === 'climb'; i++) {
      ctrl.stepFrame(0.05);
    }
    expect(ctrl.phase).toBe('coast');
    const badge = panelHost.querySelector('.aw-ca-gbadge');
    expect(badge?.getAttribute('data-weightless')).toBe('true');
    expect(badge?.textContent).toBe('0.00 g · Weightless');

    btn?.click();
    expect(ctrl.phase).toBe('abort');
    expect(simMsgs.some((m) => m.type === 'teleport')).toBe(true);

    ctrl.stop();
    ctrl = null;
    expect(panelHost.hidden).toBe(true);
  });
});
