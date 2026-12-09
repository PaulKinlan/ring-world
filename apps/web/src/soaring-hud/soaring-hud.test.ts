// Deterministic unit tests for `?flags=soaring-hud` (Total-Energy variometer, thermal-core
// centering, O'Neill low-g L/D boost, 120 Hz velocity stability, XC distance & hotkey guards).
import type { RingPos, RingSpec } from '@arcward/core';
import { cylinderPresets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import flag, { SOARING_HUD_FLAG } from '../flags/soaring-hud.ts';
import { allFlags } from '../skeleton/flags.ts';
import { SKELETON_DEFAULT_FLAGS } from '../skeleton/wire.ts';
import { attachSoaringHud } from './boot.ts';
import {
  computeEffectiveGlideRatio,
  computeThermalCenteringHint,
  computeTotalEnergyClimbMps,
  formatCenteringLabel,
  formatXcDistanceKm,
  shouldHandleSoaringHudEscape,
  shouldToggleSoaringHud,
} from './model.ts';

describe('soaring-hud (?flags=soaring-hud)', () => {
  it('stays opt-in off bare `/` defaults and registers cleanly in flag discovery', () => {
    expect(SOARING_HUD_FLAG).toBe('soaring-hud');
    expect(flag.name).toBe('soaring-hud');
    expect(flag.configure).toBeUndefined();
    expect(SKELETON_DEFAULT_FLAGS).not.toContain(SOARING_HUD_FLAG);
    expect(allFlags().some((f) => f.name === SOARING_HUD_FLAG)).toBe(true);
  });

  it("computes Total-Energy variometer (rejecting stick-thermal zooms), O'Neill low-g L/D boost, and centering hints", () => {
    // True thermal lift: constant 20 m/s airspeed while climbing +3 m/s -> TE === +3.0 m/s
    expect(computeTotalEnergyClimbMps(3, 20, 20, 0.5, 9.80665)).toBeCloseTo(3, 2);

    // Stick-thermal zoom climb: climbing +3 m/s while losing airspeed so kinetic energy cancels climb
    const zoomTe = computeTotalEnergyClimbMps(3, 18.5, 20, 1.0, 9.80665);
    expect(Math.abs(zoomTe)).toBeLessThan(0.2);

    // O'Neill Cylinder low-g glide ratio boost: 10:1 at hull -> 20:1 at h = R / 2
    const island = ringSpecFromName('island-three', cylinderPresets.islandThree).spec;
    const hullLd = computeEffectiveGlideRatio(island, 0);
    expect(hullLd.effectiveLD).toBeCloseTo(10, 1);
    expect(hullLd.lowGBoostFactor).toBeCloseTo(1, 2);

    const midLd = computeEffectiveGlideRatio(island, island.radiusM * 0.5);
    expect(midLd.effectiveLD).toBeCloseTo(20, 1);
    expect(midLd.lowGBoostFactor).toBeCloseTo(2, 2);

    // Centering hints
    expect(formatCenteringLabel(computeThermalCenteringHint(0.1, 0.1, 0))).toBe('Search Lift');
    expect(formatCenteringLabel(computeThermalCenteringHint(2.2, 2.15, 0.05))).toBe('● Centered');
    expect(formatCenteringLabel(computeThermalCenteringHint(2.5, 1.8, -0.1))).toBe('◀ Bank Left');
    expect(formatCenteringLabel(computeThermalCenteringHint(2.5, 1.8, 0.1))).toBe('Bank Right ▶');
    expect(formatXcDistanceKm(4_250)).toBe('4.25 km');
    expect(formatXcDistanceKm(12_800)).toBe('12.8 km');
  });

  it('tracks steady velocity across 120 Hz frames, accumulates wrap-safe XC distance, guards teleports, and resets on ring swap', () => {
    let currentSpec: RingSpec = ringSpecFromName('amber-hollow', { ringClass: 'tuned' }).spec;
    let now = 10_000;
    let pos: RingPos = { ts0: 0, s: 10, u: 0, h: 120 };
    let yaw = 0;
    const ringListeners = new Set<(next: AppRingUpdate) => void>();

    const app = {
      get spec() {
        return currentSpec;
      },
      readLiveView: () => ({ tick: 1, pos, look: [yaw, 0] as [number, number] }),
      onRingChange: (fn: (next: AppRingUpdate) => void) => {
        ringListeners.add(fn);
        return () => ringListeners.delete(fn);
      },
    } as unknown as App;

    const ctrl = attachSoaringHud(app, {
      doc: null,
      win: null,
      sampleMs: 0,
      nowMs: () => now,
      readGroundH: () => 20,
      mountHud: false,
    });

    // Advance across 6 consecutive 120 Hz (8 ms) frames at 25 m/s forward + 2 m/s climb
    const speeds: number[] = [];
    for (let i = 0; i < 6; i++) {
      now += 8;
      pos = { ts0: pos.ts0, s: pos.s + 25 * 0.008, u: 0, h: pos.h + 2 * 0.008 };
      speeds.push(ctrl.sampleNow().speedMps);
    }
    for (let i = 1; i < speeds.length; i++) {
      expect(speeds[i]).toBeGreaterThan(24);
    }
    expect(ctrl.getSnapshot().teClimbMps).toBeGreaterThan(0.5);

    // Sub-10 ms timer tick 2 ms later must NOT flicker speed to 0
    now += 2;
    pos = { ts0: pos.ts0, s: pos.s + 25 * 0.002, u: 0, h: pos.h };
    expect(ctrl.sampleNow().speedMps).toBeGreaterThan(24);

    // Accumulate 500 m airborne leg across wrap seam, then teleport 5,000 m (must NOT inflate XC!)
    now += 1_000;
    pos = { ts0: pos.ts0, s: pos.s + 500, u: 0, h: 160 };
    const legSnap = ctrl.sampleNow();
    expect(legSnap.bestXcDistM).toBeGreaterThanOrEqual(500);
    const bestBeforeTeleport = legSnap.bestXcDistM;

    now += 1_000;
    pos = { ts0: pos.ts0 + 100, s: 0, u: 0, h: 160 };
    expect(ctrl.sampleNow().bestXcDistM).toBeCloseTo(bestBeforeTeleport, 1);

    // Landing resets current leg while preserving XC best
    now += 1_000;
    pos = { ts0: pos.ts0, s: 10, u: 0, h: 20 };
    const landed = ctrl.sampleNow();
    expect(landed.airborne).toBe(false);
    expect(landed.currentXcDistM).toBe(0);
    expect(landed.bestXcDistM).toBeCloseTo(bestBeforeTeleport, 1);

    // Ring swap into O'Neill Island Three resets XC best & activates low-g L/D boost
    currentSpec = ringSpecFromName('island-three', cylinderPresets.islandThree).spec;
    pos = { ts0: 0, s: 100, u: 0, h: currentSpec.radiusM * 0.5 };
    yaw = 0.2;
    for (const fn of ringListeners) fn({ spec: currentSpec } as unknown as AppRingUpdate);
    const cylSnap = ctrl.getSnapshot();
    expect(cylSnap.isCylinder).toBe(true);
    expect(cylSnap.bestXcDistM).toBe(0);
    expect(cylSnap.effectiveLD).toBeCloseTo(20, 1);

    ctrl.stop();
  });

  it('guards collision-free Alt+Shift+6 against bare Digit6, Shift+6, modifiers, IME, inputs, modals & Clean View', () => {
    expect(shouldToggleSoaringHud({ code: 'Digit6' })).toBe(false);
    expect(shouldToggleSoaringHud({ code: 'Digit6', shiftKey: true })).toBe(false);
    expect(shouldToggleSoaringHud({ code: 'Digit6', altKey: true, shiftKey: true })).toBe(true);
    expect(
      shouldToggleSoaringHud({ code: 'Digit6', altKey: true, shiftKey: true, ctrlKey: true }),
    ).toBe(false);
    expect(
      shouldToggleSoaringHud({ code: 'Digit6', altKey: true, shiftKey: true, isComposing: true }),
    ).toBe(false);
    expect(
      shouldToggleSoaringHud({ code: 'Digit6', altKey: true, shiftKey: true, repeat: true }),
    ).toBe(false);
    expect(
      shouldToggleSoaringHud({
        code: 'Digit6',
        altKey: true,
        shiftKey: true,
        composedPath: () => [{ tagName: 'INPUT' }],
      }),
    ).toBe(false);
    expect(
      shouldToggleSoaringHud(
        { code: 'Digit6', altKey: true, shiftKey: true },
        { querySelector: (sel: string) => (sel === '.aw-ui.aw-clean' ? ({} as Element) : null) },
      ),
    ).toBe(false);
    // #2678 hardening: IME keyCode 229, ARIA editable roles, text-node parentElement, contentEditable string modes.
    expect(
      shouldToggleSoaringHud({ code: 'Digit6', altKey: true, shiftKey: true, keyCode: 229 }),
    ).toBe(false);
    expect(
      shouldToggleSoaringHud({
        code: 'Digit6',
        altKey: true,
        shiftKey: true,
        target: { getAttribute: (k: string) => (k === 'role' ? 'textbox' : null) },
      }),
    ).toBe(false);
    expect(
      shouldToggleSoaringHud({
        code: 'Digit6',
        altKey: true,
        shiftKey: true,
        target: { nodeType: 3, parentElement: { contentEditable: 'plaintext-only' } },
      }),
    ).toBe(false);
    expect(
      shouldToggleSoaringHud(
        { code: 'Digit6', altKey: true, shiftKey: true },
        { activeElement: { getAttribute: (k: string) => (k === 'role' ? 'combobox' : null) } },
      ),
    ).toBe(false);

    // Capture-phase Escape guards: defaultPrevented, repeat, modifiers, IME 229, editable, modals, Clean View.
    expect(shouldHandleSoaringHudEscape({ code: 'Escape' })).toBe(true);
    expect(shouldHandleSoaringHudEscape({ code: 'Escape', defaultPrevented: true })).toBe(false);
    expect(shouldHandleSoaringHudEscape({ code: 'Escape', repeat: true })).toBe(false);
    expect(shouldHandleSoaringHudEscape({ code: 'Escape', altKey: true })).toBe(false);
    expect(shouldHandleSoaringHudEscape({ code: 'Escape', isComposing: true })).toBe(false);
    expect(shouldHandleSoaringHudEscape({ code: 'Escape', keyCode: 229 })).toBe(false);
    expect(
      shouldHandleSoaringHudEscape({
        code: 'Escape',
        composedPath: () => [{ getAttribute: (k: string) => (k === 'role' ? 'searchbox' : null) }],
      }),
    ).toBe(false);
    expect(
      shouldHandleSoaringHudEscape(
        { code: 'Escape' },
        {
          querySelector: (sel: string) =>
            sel.includes('aria-modal="true"') ? ({} as Element) : null,
        },
      ),
    ).toBe(false);
    expect(
      shouldHandleSoaringHudEscape(
        { code: 'Escape' },
        { documentElement: { classList: { contains: (c: string) => c === 'aw-clean' } } },
      ),
    ).toBe(false);

    // Live capture-phase Escape in attachSoaringHud respects Clean View and IME 229 without stealing Escape.
    const keyListeners: Array<(ev: Event) => void> = [];
    let cleanActive = false;
    const fakeDoc = {
      documentElement: { classList: { contains: (c: string) => c === 'aw-clean' && cleanActive } },
      querySelector: () => null,
      activeElement: null,
      dispatchEvent: () => true,
    } as unknown as Document;
    const fakeWin = {
      addEventListener: (_type: string, fn: (ev: Event) => void) => {
        keyListeners.push(fn);
      },
      removeEventListener: () => {
        keyListeners.length = 0;
      },
    } as unknown as Window;
    const spec = ringSpecFromName('amber-hollow', { ringClass: 'tuned' }).spec;
    const app = {
      spec,
      readLiveView: () => ({ tick: 1, pos: { ts0: 0, s: 0, u: 0, h: 10 }, look: [0, 0] }),
    } as unknown as App;
    const ctrl = attachSoaringHud(app, {
      doc: fakeDoc,
      win: fakeWin,
      sampleMs: 0,
      mountHud: false,
    });
    ctrl.setExpanded(true);
    expect(ctrl.expanded).toBe(true);
    cleanActive = true;
    keyListeners[0]?.({ code: 'Escape' } as unknown as Event);
    expect(ctrl.expanded).toBe(true);
    cleanActive = false;
    keyListeners[0]?.({ code: 'Escape', keyCode: 229 } as unknown as Event);
    expect(ctrl.expanded).toBe(true);
    keyListeners[0]?.({ code: 'Escape' } as unknown as Event);
    expect(ctrl.expanded).toBe(false);
    ctrl.stop();
  });
});
