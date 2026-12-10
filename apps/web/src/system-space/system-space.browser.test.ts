// Real Chromium 1440x900 DOM, 0-overlap, Clean View, IME/Escape & live M6 System Space v3 test (#1411, #2219).
import type { MainToSim, RingPos, RingSpec } from '@arcward/core';
import { setTelemetry } from '@arcward/obs';
import { ringSpecFromName } from '@arcward/ringspec';
import { SYSTEM_SPACE_FLAG, SYSTEM_SPACE_LAUNCH_DURATION_S } from '@arcward/sim';
import {
  mountUniverseChartPanel,
  UNIVERSE_CHART_READY_EVENT,
  type UniverseChartPanelHandle,
} from '@arcward/ui';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import type { App, AppRingUpdate, LiveViewPose } from '../app.ts';
import {
  attachSystemSpace,
  SYSTEM_SPACE_CRAFT_ENVELOPE_EVENT,
  SYSTEM_SPACE_V3_STYLE_ID,
  type SystemSpaceController,
} from './boot.ts';

function rectsOverlap(a: DOMRect, b: DOMRect): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

let ctrl: SystemSpaceController | null = null;
let panelHandle: UniverseChartPanelHandle | null = null;

beforeEach(() => setTelemetry(false));
afterEach(() => {
  ctrl?.stop();
  ctrl = null;
  panelHandle?.destroy?.();
  panelHandle = null;
  document.documentElement.classList.remove('aw-clean');
  document.body.classList.remove('aw-clean');
  document.body.replaceChildren();
  document.getElementById(SYSTEM_SPACE_V3_STYLE_ID)?.remove();
  setTelemetry(false);
});

describe('M6 System Space v3 live craft-envelope bridge, O’Neill 3L+3W 45° mirrors, 0-overlap & a11y (Chromium 1440x900)', () => {
  it('mounts in-dialog telemetry strip with 0 new floating pills, 0 px HUD overlap at 1440x900, Clean View, capture Escape & clean stop', async () => {
    await page.viewport(1440, 900);

    const { spec: openSpec } = ringSpecFromName('salt-reef', {
      ringClass: 'small',
      gravityG: 1,
      radiusM: 5_000_000,
    });
    const oneillOmitted: RingSpec = {
      ...openSpec,
      name: 'island-three-banded',
      ringClass: 'oneill',
      ends: 'caps',
      bands: undefined,
      radiusM: 3_259,
      widthM: 32_000,
      circumferenceM: 20_480,
      rimWallHeightM: 0,
      spinMps: 180,
      rotationS: 114,
      generator: 'oneill-banded-v1',
    };

    let currentSpec: RingSpec = openSpec;
    let pos: RingPos = { ts0: 0, s: 10, u: 0, h: 10 };
    let mode: 'walk' | 'fly' = 'walk';
    const ringListeners = new Set<(next: AppRingUpdate) => void>();

    const app = {
      get spec() {
        return currentSpec;
      },
      address: { ring: openSpec.name, overrides: {}, flags: [SYSTEM_SPACE_FLAG] },
      flags: [SYSTEM_SPACE_FLAG],
      readLiveView: (): LiveViewPose => ({ tick: 1, pos, look: [0, 0] }),
      readCurrentView: () => ({ pos, look: [0, 0], timeS: 4, mode }),
      onRingChange: (cb: (next: AppRingUpdate) => void) => {
        ringListeners.add(cb);
        return () => ringListeners.delete(cb);
      },
      sim: {
        send(m: MainToSim) {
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

    ctrl = attachSystemSpace(app, { pollMs: 0, storage: null });
    document.dispatchEvent(new CustomEvent(UNIVERSE_CHART_READY_EVENT));

    const dialog = host.querySelector<HTMLDialogElement>('dialog.aw-uchart-dialog');
    expect(dialog).not.toBeNull();
    const strip = dialog?.querySelector<HTMLElement>('[data-ss-telemetry="true"]');
    expect(strip).not.toBeNull();
    // Hidden while idle on open ring (0 new floating pills anywhere in document.body)
    expect(strip?.hidden).toBe(true);
    expect(document.querySelectorAll('[data-ss-telemetry="true"]')).toHaveLength(1);

    // Open via Shift+U
    window.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'KeyU', shiftKey: true, bubbles: true }),
    );
    expect(ctrl.dialogOpen).toBe(true);
    expect(dialog?.open).toBe(true);

    // 1. Live bubbling document -> window craft-flight-envelope surfaces Orbital Handoff inside dialog
    document.dispatchEvent(
      new CustomEvent(SYSTEM_SPACE_CRAFT_ENVELOPE_EVENT, {
        bubbles: true,
        detail: {
          regime: 'orbital-handoff',
          altitudeM: 50_100,
          aeroAuthority: 0,
          rcsAuthority: 1,
          localGravityG: 0.96,
          orbitalHandoffReady: true,
          isOneillCylinder: false,
          ceilingExceeded: false,
          overOptionBWindow: false,
          landingSafe: true,
          landingWarning: null,
        },
      }),
    );
    expect(strip?.hidden).toBe(false);
    const badge = strip?.querySelector<HTMLElement>('[data-ss-badge="true"]');
    const meta = strip?.querySelector<HTMLElement>('[data-ss-meta="true"]');
    expect(badge?.dataset.state).toBe('handoff');
    expect(badge?.textContent).toBe('Orbital Handoff Ready');
    expect(meta?.textContent).toContain('RCS 100%');

    // 2. Launch into Rim Plume Burn -> Whole-Ring Reveal Builders' Gate Lock
    expect(ctrl.launchFromRimPort()).toBe(true);
    ctrl.stepFlight(0.5);
    expect(badge?.dataset.state).toBe('climb');
    expect(badge?.textContent).toContain('Rim Plume Burn');

    for (let i = 0; i < Math.ceil(SYSTEM_SPACE_LAUNCH_DURATION_S / 0.25) + 1; i++) {
      ctrl.stepFlight(0.25);
    }
    expect(ctrl.mode).toBe('whole-ring-reveal');
    expect(badge?.dataset.state).toBe('gate');
    expect(badge?.textContent).toBe('Builders’ Gate Lock');

    // 3. 0 px bounding-box overlap at 1440x900 against top pills, 2-row captions & toast
    const fixtures: HTMLElement[] = [];
    const mountFixed = (className: string, css: Partial<CSSStyleDeclaration>): HTMLElement => {
      const el = document.createElement('div');
      el.className = className;
      el.style.position = 'fixed';
      Object.assign(el.style, css);
      document.body.appendChild(el);
      fixtures.push(el);
      return el;
    };
    try {
      const oneillPill = mountFixed('aw-oneill-pill', {
        top: '62px',
        left: '50%',
        transform: 'translateX(-50%)',
        width: '260px',
        height: '32px',
      });
      const captions = mountFixed('aw-panel aw-p-audio-captions', {
        bottom: '14px',
        left: '50%',
        transform: 'translateX(-50%)',
        width: '320px',
        height: '76px',
      });
      const cap1 = document.createElement('div');
      cap1.className = 'aw-cap-pill';
      cap1.textContent = 'Orbital plume ignition';
      const cap2 = document.createElement('div');
      cap2.className = 'aw-cap-pill';
      cap2.textContent = 'Builders’ Gate chime';
      captions.append(cap1, cap2);

      const toast = mountFixed('aw-toast aw-show', {
        bottom: '110px',
        left: '50%',
        transform: 'translateX(-50%)',
        width: '260px',
        height: '36px',
      });

      const dialogRect = (dialog as HTMLDialogElement).getBoundingClientRect();
      for (const hud of [oneillPill, captions, toast]) {
        expect(rectsOverlap(dialogRect, hud.getBoundingClientRect())).toBe(false);
      }
    } finally {
      for (const el of fixtures) el.remove();
    }

    // 4. Ring change to O'Neill Option B (omitted bands) clears stale envelope & renders 3L+3W 45° mirrors
    currentSpec = oneillOmitted;
    for (const fn of ringListeners) {
      fn({
        spec: oneillOmitted,
        address: { ring: oneillOmitted.name, overrides: {}, flags: [SYSTEM_SPACE_FLAG] },
      } as unknown as AppRingUpdate);
    }
    expect(ctrl.craftEnvelope).toBeNull();
    expect(strip?.hidden).toBe(false);
    expect(badge?.textContent).toContain('3L+3W');
    expect(badge?.textContent).toContain('45°');

    // 5. Clean View (body.aw-clean & html.aw-clean) hides strip cleanly
    document.body.classList.add('aw-clean');
    expect(getComputedStyle(strip as HTMLElement).display).toBe('none');
    document.body.classList.remove('aw-clean');
    expect(getComputedStyle(strip as HTMLElement).display).not.toBe('none');

    // 6. Stacked modal <dialog open> prevents Escape theft; IME Escape ignored; plain Escape closes cleanly
    const otherDialog = document.createElement('dialog');
    otherDialog.setAttribute('open', '');
    document.body.appendChild(otherDialog);
    try {
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', cancelable: true }));
      expect(ctrl.dialogOpen).toBe(true);
    } finally {
      otherDialog.remove();
    }
    window.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'Escape', isComposing: true, cancelable: true }),
    );
    expect(ctrl.dialogOpen).toBe(true);
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', cancelable: true }));
    expect(ctrl.dialogOpen).toBe(false);

    // 7. stop() removes injected strip, ref-counted stylesheet & ring listeners cleanly
    ctrl.stop();
    expect(document.querySelector('[data-ss-telemetry="true"]')).toBeNull();
    expect(document.getElementById(SYSTEM_SPACE_V3_STYLE_ID)).toBeNull();
    expect(ringListeners.size).toBe(0);
  });

  it('clamps Universe Chart dialog + strip inside 390x844 mobile viewport with 0 px horizontal overflow, HUD yields & Clean View hiding', async () => {
    await page.viewport(390, 844);

    const { spec: openSpec } = ringSpecFromName('salt-reef', {
      ringClass: 'small',
      gravityG: 1,
      radiusM: 5_000_000,
    });
    const oneillSpec: RingSpec = {
      ...openSpec,
      name: 'island-three-mobile',
      ringClass: 'oneill',
      ends: 'caps',
      bands: 6,
      radiusM: 3_259,
      widthM: 32_000,
      circumferenceM: 20_480,
      rimWallHeightM: 0,
      spinMps: 180,
      rotationS: 114,
      generator: 'oneill-banded-v1',
    };

    const app = {
      spec: oneillSpec,
      address: { ring: oneillSpec.name, overrides: {}, flags: [SYSTEM_SPACE_FLAG] },
      flags: [SYSTEM_SPACE_FLAG],
      readLiveView: (): LiveViewPose => ({
        tick: 1,
        pos: { ts0: 0, s: 10, u: 0, h: 10 },
        look: [0, 0],
      }),
      readCurrentView: () => ({
        pos: { ts0: 0, s: 10, u: 0, h: 10 },
        look: [0, 0],
        timeS: 4,
        mode: 'walk' as const,
      }),
      onRingChange: () => () => {},
      sim: { send: () => {}, on: () => () => {} },
    } as unknown as App;

    const uiRoot = document.createElement('div');
    uiRoot.className = 'aw-ui';
    const host = document.createElement('div');
    uiRoot.appendChild(host);
    document.body.appendChild(uiRoot);
    panelHandle = mountUniverseChartPanel(host);

    const toolDock = document.createElement('div');
    toolDock.className = 'aw-panel aw-p-tool-dock';
    toolDock.style.position = 'fixed';
    toolDock.style.bottom = '12px';
    toolDock.style.left = '12px';
    toolDock.style.right = '12px';
    toolDock.style.height = '44px';
    const toast = document.createElement('div');
    toast.className = 'aw-toast aw-show';
    toast.style.position = 'fixed';
    toast.style.bottom = '64px';
    toast.style.left = '50%';
    toast.style.transform = 'translateX(-50%)';
    toast.style.width = '240px';
    toast.style.height = '32px';
    document.body.append(toolDock, toast);

    try {
      ctrl = attachSystemSpace(app, { pollMs: 0, storage: null });
      document.dispatchEvent(new CustomEvent(UNIVERSE_CHART_READY_EVENT));
      ctrl.toggleDialog(true);

      const dialog = host.querySelector<HTMLDialogElement>('dialog.aw-uchart-dialog');
      const strip = dialog?.querySelector<HTMLElement>('[data-ss-telemetry="true"]');
      expect(dialog?.open).toBe(true);
      expect(strip?.hidden).toBe(false);

      const dialogRect = (dialog as HTMLDialogElement).getBoundingClientRect();
      expect(dialogRect.left).toBeGreaterThanOrEqual(0);
      expect(dialogRect.right).toBeLessThanOrEqual(390.5);
      expect(dialogRect.height).toBeLessThanOrEqual(844 - 239);

      const stripRect = (strip as HTMLElement).getBoundingClientRect();
      expect(stripRect.left).toBeGreaterThanOrEqual(dialogRect.left - 0.5);
      expect(stripRect.right).toBeLessThanOrEqual(dialogRect.right + 0.5);

      // Clean View hides both dialog and strip cleanly
      document.body.classList.add('aw-clean');
      expect(getComputedStyle(dialog as HTMLDialogElement).display).toBe('none');
      expect(getComputedStyle(strip as HTMLElement).display).toBe('none');
      document.body.classList.remove('aw-clean');
      expect(getComputedStyle(dialog as HTMLDialogElement).display).not.toBe('none');
    } finally {
      toolDock.remove();
      toast.remove();
    }
  });
});
