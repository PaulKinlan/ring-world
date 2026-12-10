// Real Chromium DOM & accessibility test for `?flags=flight-autopilot` (#331, #2219).
import type { RingSpec } from '@arcward/core';
import { afterEach, describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import type { App } from '../app.ts';
import { FLIGHT_AUTOPILOT_FLAG } from '../flags/flight-autopilot.ts';
import { attachFlightAutopilot, type FlightAutopilotController } from './boot.ts';
import { FLIGHT_AUTOPILOT_CRAFT_ENVELOPE_EVENT } from './model.ts';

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
  document.body.classList.remove('aw-clean');
});

describe('flight-autopilot browser DOM, 0-overlap dock, Alt+Shift+=, yield & Escape (#331)', () => {
  it('docks at left: 14px; top: 374px, opens via Alt+Shift+=, shows O’Neill Option B switch, yields on WASD & cleans up', async () => {
    await page.viewport(1440, 900);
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

    // Option B Stay on Land Strip switch & live Corridor Readout are visible on ends='caps', bands=6
    const corridorBox = dialog?.querySelector<HTMLElement>('[data-fa-corridor="readout"]');
    expect(corridorBox?.hidden).toBe(false);
    const stripBadge = dialog?.querySelector<HTMLElement>('[data-fa-strip-badge="true"]');
    expect(stripBadge?.textContent).toBe('Land Strip 1/3');
    expect(stripBadge?.dataset.stripKind).toBe('land');
    const corridorLayout = dialog?.querySelector<HTMLElement>('[data-fa-corridor-layout="true"]');
    expect(corridorLayout?.textContent).toBe('Option B · 3L+3W');
    const guardStatus = dialog?.querySelector<HTMLElement>('[data-fa-guard-status="true"]');
    expect(guardStatus?.dataset.guardState).toBe('armed');

    // 1-Click Altitude Presets include cylinder-only Axis 0.72 R on closed O'Neill cylinder
    const axisBtn = dialog?.querySelector<HTMLButtonElement>(
      'button[data-altitude-preset="axis-072r"]',
    );
    expect(axisBtn?.hidden).toBe(false);
    expect(axisBtn?.textContent).toContain('Axis 0.72 R');
    axisBtn?.click();
    expect(activeCtrl.active).toBe(true);
    expect(activeCtrl.altitudePreset).toBe('axis-072r');
    expect(axisBtn?.getAttribute('aria-pressed')).toBe('true');

    // Cardinal Heading Snaps update aria-pressed & live aria-live status
    const antiSpinBtn = dialog?.querySelector<HTMLButtonElement>(
      'button[data-heading-snap="anti-spin"]',
    );
    antiSpinBtn?.click();
    expect(activeCtrl.headingSnap).toBe('anti-spin');
    expect(antiSpinBtn?.getAttribute('aria-pressed')).toBe('true');
    const statusEl = dialog?.querySelector<HTMLElement>('.aw-fa-status');
    expect(statusEl?.getAttribute('aria-live')).toBe('polite');
    expect(statusEl?.textContent).toContain('Anti-Spin 180°');

    const stripRow = dialog?.querySelector<HTMLElement>('.aw-fa-strip-row');
    expect(stripRow?.hidden).toBe(false);
    const stripSwitch = dialog?.querySelector<HTMLButtonElement>('.aw-fa-switch');
    expect(stripSwitch?.getAttribute('aria-checked')).toBe('true');
    stripSwitch?.click();
    expect(activeCtrl.stayOnLandStrip).toBe(false);
    expect(stripSwitch?.getAttribute('aria-checked')).toBe('false');
    expect(guardStatus?.dataset.guardState).toBe('off');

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

  it('hides Axis 0.72 R and O’Neill Corridor Readout on open rings and shows Glass Window Strip on odd bands=3 cylinders', () => {
    const oddBandOneill: RingSpec = {
      ...makeOneillSpec(),
      bands: 3,
    };
    // Position inside Glass Window Strip 2/3 (p = 0.75 of pair 2 -> f = 1.75 / 3)
    const winS = oddBandOneill.circumferenceM * (1.75 / 3);
    let currentSpec: RingSpec = oddBandOneill;
    const ringListeners = new Set<(u: { spec: RingSpec }) => void>();
    const app = {
      get spec() {
        return currentSpec;
      },
      address: { ring: currentSpec.name, overrides: {}, flags: [FLIGHT_AUTOPILOT_FLAG] },
      flags: [FLIGHT_AUTOPILOT_FLAG],
      sim: { send: () => {}, on: () => () => {} },
      readLiveView: () => ({
        tick: 1,
        pos: { ts0: Math.floor(winS / 64), s: winS % 64, u: 0, h: 180 },
        look: [0, 0] as const,
      }),
      readCurrentView: () => ({
        pos: { ts0: Math.floor(winS / 64), s: winS % 64, u: 0, h: 180 },
        look: [0, 0] as const,
        timeS: 0,
        mode: 'fly' as const,
      }),
      onRingChange: (fn: (u: { spec: RingSpec }) => void) => {
        ringListeners.add(fn);
        return () => ringListeners.delete(fn);
      },
    } as unknown as App;

    activeCtrl = attachFlightAutopilot(app, {
      autoStartLoop: false,
      reducedMotion: true,
      sampleHeightM: () => 20,
    });
    activeCtrl.setOpen(true);

    const dialog = document.querySelector<HTMLDialogElement>('dialog.aw-fa-dialog');
    const stripBadge = dialog?.querySelector<HTMLElement>('[data-fa-strip-badge="true"]');
    expect(stripBadge?.textContent).toBe('Glass Window Strip 2/3');
    expect(stripBadge?.dataset.stripKind).toBe('window');
    expect(
      dialog?.querySelector<HTMLElement>('[data-fa-corridor-layout="true"]')?.textContent,
    ).toBe('Option B · 3L+3W');

    // Switch to open ring -> hides Axis 0.72 R and O'Neill corridor readout
    currentSpec = {
      ...oddBandOneill,
      name: 'open-ring',
      ringClass: 'bishop',
      ends: 'rim',
      bands: undefined,
    };
    for (const fn of ringListeners) fn({ spec: currentSpec });

    expect(dialog?.querySelector<HTMLElement>('[data-fa-corridor="readout"]')?.hidden).toBe(true);
    expect(
      dialog?.querySelector<HTMLButtonElement>('button[data-altitude-preset="axis-072r"]')?.hidden,
    ).toBe(true);
    expect(
      dialog?.querySelector<HTMLButtonElement>('button[data-altitude-preset="high-1600"]')?.hidden,
    ).toBe(false);
  });

  it('wires v3 Contour Follow, 4-Stop Scenic Circuit, Copy Circuit Link, and maintains 0 px bounding-box overlap with RING/TIME/PERFORMANCE and .aw-rf-dock', async () => {
    const copied: string[] = [];
    const app = {
      spec: makeOneillSpec(),
      address: { ring: 'island-three-banded', overrides: {}, flags: [FLIGHT_AUTOPILOT_FLAG] },
      flags: [FLIGHT_AUTOPILOT_FLAG],
      sim: { send: () => {}, on: () => () => {} },
      readLiveView: () => ({
        tick: 1,
        pos: { ts0: 26, s: 44, u: 0, h: 160 },
        look: [0, 0] as const,
      }),
      readCurrentView: () => ({
        pos: { ts0: 26, s: 44, u: 0, h: 160 },
        look: [0, 0] as const,
        timeS: 0,
        mode: 'fly' as const,
      }),
      onRingChange: () => () => {},
    } as unknown as App;

    activeCtrl = attachFlightAutopilot(app, {
      autoStartLoop: false,
      reducedMotion: true,
      sampleHeightM: () => 25,
      baseHref: 'https://arcward.app/r/island-three-banded?flags=flight-autopilot',
      copyText: (text) => {
        copied.push(text);
      },
    });

    const host = document.querySelector<HTMLElement>('.aw-fa-host');
    if (!host) throw new Error('expected .aw-fa-host');

    // Bounding-box 0-overlap verification against left-rail RING/TIME/PERFORMANCE stack (top: 12..354px)
    // and #3093's .aw-rf-dock Flight Tools pill (left: 14px; top: 422px;).
    const fixtureWrap = document.createElement('div');
    const leftRail = document.createElement('div');
    leftRail.style.cssText = 'position:fixed;left:14px;top:12px;width:220px;height:342px;';
    const rfDock = document.createElement('div');
    rfDock.className = 'aw-rf-dock';
    rfDock.style.cssText = 'position:fixed;left:14px;top:422px;width:160px;height:36px;';
    fixtureWrap.append(leftRail, rfDock);
    document.body.appendChild(fixtureWrap);
    try {
      const hostRect = host.getBoundingClientRect();
      const railRect = leftRail.getBoundingClientRect();
      const dockRect = rfDock.getBoundingClientRect();
      expect(hostRect.top).toBeGreaterThanOrEqual(railRect.bottom);
      expect(dockRect.top - hostRect.bottom).toBeGreaterThanOrEqual(10);
    } finally {
      fixtureWrap.remove();
    }

    // Open dialog and test Contour Follow toggle + AGL chip + 4-Stop Circuit + Loop + Copy Circuit Link.
    activeCtrl.setOpen(true);
    const dialog = document.querySelector<HTMLDialogElement>('dialog.aw-fa-dialog');
    const contourBadge = dialog?.querySelector<HTMLElement>('[data-fa-contour="true"]');
    const contourToggle = dialog?.querySelector<HTMLButtonElement>(
      'button[data-fa-contour-toggle="true"]',
    );
    const agl240Btn = dialog?.querySelector<HTMLButtonElement>('button[data-contour-agl="240"]');
    const circuitBtn = dialog?.querySelector<HTMLButtonElement>(
      'button[data-fa-action="start-circuit"]',
    );
    const loopBtn = dialog?.querySelector<HTMLButtonElement>('button[data-fa-circuit-loop="true"]');
    const circuitReadout = dialog?.querySelector<HTMLElement>('[data-fa-circuit-readout="true"]');
    const copyBtn = dialog?.querySelector<HTMLButtonElement>(
      'button[data-fa-action="copy-circuit-link"]',
    );
    const statusEl = dialog?.querySelector<HTMLElement>('.aw-fa-status');

    expect(contourBadge?.textContent).toBe('Contour · +140 m AGL');
    agl240Btn?.click();
    expect(activeCtrl.contourTargetAglM).toBe(240);
    expect(contourBadge?.textContent).toBe('Contour · +240 m AGL');
    expect(agl240Btn?.getAttribute('aria-pressed')).toBe('true');

    contourToggle?.click();
    expect(activeCtrl.contourFollow).toBe(false);
    expect(contourBadge?.textContent).toBe('Contour · Off');
    contourToggle?.click();
    expect(activeCtrl.contourFollow).toBe(true);

    circuitBtn?.click();
    expect(activeCtrl.active).toBe(true);
    expect(activeCtrl.preset).toBe('circuit');
    expect(circuitReadout?.textContent).toContain('Stop 1/4 · Lap 1');
    expect(circuitBtn?.getAttribute('aria-pressed')).toBe('true');

    loopBtn?.click();
    expect(activeCtrl.circuitLoop).toBe(false);
    expect(loopBtn?.getAttribute('aria-checked')).toBe('false');

    copyBtn?.click();
    await Promise.resolve();
    await Promise.resolve();
    expect(copied).toHaveLength(1);
    expect(copied[0]).toContain('apMode=circuit');
    expect(copied[0]).toContain('apAgl=240');
    expect(statusEl?.textContent).toContain('Copied shareable 4-Stop Scenic Circuit link');

    // Clean View via body.aw-clean also hides .aw-fa-host cleanly
    document.body.classList.add('aw-clean');
    expect(getComputedStyle(host).display).toBe('none');
    document.body.classList.remove('aw-clean');
    expect(getComputedStyle(host).display).not.toBe('none');

    // v4 Orbital Climb button & passive arcward:craft-flight-envelope banner inside <dialog>
    const envelopeBox = dialog?.querySelector<HTMLElement>('[data-fa-envelope="readout"]');
    expect(envelopeBox?.hidden).toBe(true);

    const orbitalBtn = dialog?.querySelector<HTMLButtonElement>(
      'button[data-preset="orbital-climb"]',
    );
    expect(orbitalBtn).not.toBeNull();
    orbitalBtn?.click();
    expect(activeCtrl.preset).toBe('orbital-climb');
    expect(envelopeBox?.hidden).toBe(false);

    // Dispatch bubbling arcward:craft-flight-envelope event on document (deduplicated doc -> win)
    document.dispatchEvent(
      new CustomEvent(FLIGHT_AUTOPILOT_CRAFT_ENVELOPE_EVENT, {
        bubbles: true,
        detail: {
          regime: 'oneill-axial-lowg',
          altitudeM: 2_420,
          aeroAuthority: 0.78,
          rcsAuthority: 0.22,
          localGravityG: 0.26,
          orbitalHandoffReady: false,
          isOneillCylinder: true,
          ceilingExceeded: false,
          overOptionBWindow: true,
          landingSafe: false,
          landingWarning: "Over O'Neill Option B glass bay — shift 420 m spinward to Land Strip.",
        },
      }),
    );
    const envBadge = dialog?.querySelector<HTMLElement>('[data-fa-envelope-badge="true"]');
    const envMeta = dialog?.querySelector<HTMLElement>('[data-fa-envelope-meta="true"]');
    const envDetail = dialog?.querySelector<HTMLElement>('[data-fa-envelope-detail="true"]');
    expect(envBadge?.textContent).toBe('Axial Low-G');
    expect(envBadge?.dataset.state).toBe('warn');
    expect(envMeta?.textContent).toContain('Aero 78% · RCS 22% · 0.26 g');
    expect(envDetail?.textContent).toContain('Option B glass bay');
    expect(envDetail?.dataset.warn).toBe('true');

    // Zero extra floating HUD pills added to document.body
    expect(document.querySelectorAll('.aw-fa-host')).toHaveLength(1);

    // [aria-modal="true"] blocks Escape from stealing focus from a foreign modal
    const foreignModal = document.createElement('div');
    foreignModal.setAttribute('aria-modal', 'true');
    document.body.append(foreignModal);
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }),
    );
    expect(activeCtrl.open).toBe(true);
    foreignModal.remove();

    // Verify responsive mobile viewport (390×844) keeps BOTH open dialog (0 px horizontal overflow,
    // captions+toast height yield, >= 36 px chip/close tap height) AND host fully on-screen
    await page.viewport(390, 844);
    const capWrap = document.createElement('div');
    capWrap.className = 'aw-p-audio-captions';
    const capPill = document.createElement('div');
    capPill.className = 'aw-cap-pill';
    capWrap.appendChild(capPill);
    const toastEl = document.createElement('div');
    toastEl.className = 'aw-toast aw-show';
    document.body.append(capWrap, toastEl);
    if (dialog) {
      const dlg390 = dialog.getBoundingClientRect();
      expect(dlg390.left).toBeGreaterThanOrEqual(0);
      expect(dlg390.right).toBeLessThanOrEqual(390.5);
      expect(dlg390.height).toBeLessThanOrEqual(844 - 248 + 2);
      expect(dialog.scrollWidth).toBeLessThanOrEqual(dialog.clientWidth + 1);
      const mobileChip = dialog.querySelector<HTMLButtonElement>('.aw-fa-chip');
      if (mobileChip) {
        expect(mobileChip.getBoundingClientRect().height).toBeGreaterThanOrEqual(36);
      }
    }
    capWrap.remove();
    toastEl.remove();

    activeCtrl.setOpen(false);
    const mobileHostRect = host.getBoundingClientRect();
    expect(mobileHostRect.left).toBeGreaterThanOrEqual(0);
    expect(mobileHostRect.right).toBeLessThanOrEqual(390);
    expect(mobileHostRect.top).toBeGreaterThanOrEqual(0);
    expect(mobileHostRect.bottom).toBeLessThanOrEqual(844);
  });
});
