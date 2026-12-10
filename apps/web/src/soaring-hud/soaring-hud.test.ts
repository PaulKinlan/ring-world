// Deterministic unit tests for `?flags=soaring-hud` (Total-Energy variometer, thermal-core
// centering, O'Neill low-g L/D boost, 120 Hz velocity stability, XC distance & hotkey guards).
import type { RingPos, RingSpec } from '@arcward/core';
import { cylinderPresets, ringSpecFromName } from '@arcward/ringspec';
import { listWorldGenerators } from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import flag, { SOARING_HUD_FLAG } from '../flags/soaring-hud.ts';
import { allFlags } from '../skeleton/flags.ts';
import { SKELETON_DEFAULT_FLAGS } from '../skeleton/wire.ts';
import {
  attachSoaringHud,
  formatSystemSpaceBadge,
  hasCuratedSoaringBiomeGenerator,
  parseSystemSpaceRenderDetail,
  resolveSoaringBiomeThermalContext,
  SOARING_BIOME_GENERATORS,
  SOARING_BIOME_THERMALS,
  SOARING_HUD_CSS,
  SOARING_SYSTEM_SPACE_EVENT,
} from './boot.ts';
import {
  classifyFlightRegime,
  classifyLiftAdvisor,
  computeEffectiveGlideRatio,
  computeOneillFlightEnvelope,
  computeThermalCenteringHint,
  computeTotalEnergyClimbMps,
  createSoaringTracker,
  formatCenteringLabel,
  formatCraftEnvelopeRegimeBadge,
  formatFlightRegimeLabel,
  formatSoaringSpeed,
  formatSoaringTelemetrySnapshot,
  formatSoaringVario,
  formatXcDistanceKm,
  parseCraftEnvelopeEventDetail,
  resolveSoaringOneillBandPairs,
  resolveSoaringOneillStrip,
  SOARING_CRAFT_ENVELOPE_EVENT,
  SOARING_CYLINDER_CEILING_FRAC,
  safeSoaringDeltaS,
  shouldHandleSoaringHudEscape,
  shouldToggleSoaringHud,
  stepSoaringTracker,
  wrapSoaringAbsS,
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

  it("computes O'Neill flight envelope (g(h), 0.85 R ceiling headroom, even 6 & odd 3 Option B strip parity), speed units & flight regimes", () => {
    const openRing = ringSpecFromName('amber-hollow', { ringClass: 'tuned' }).spec;
    const islandBase = ringSpecFromName('island-three', cylinderPresets.islandThree).spec;
    const even6: RingSpec = { ...islandBase, bands: 6 };
    const odd3: RingSpec = { ...islandBase, bands: 3 };
    const optionA: RingSpec = { ...islandBase, bands: undefined };

    // Open ring hides O'Neill envelope & strip banner
    const openEnv = computeOneillFlightEnvelope(openRing, { ts0: 0, s: 100, u: 0, h: 400 });
    expect(openEnv.supported).toBe(false);
    expect(openEnv.strip.supported).toBe(false);
    expect(resolveSoaringOneillBandPairs(openRing)).toBe(0);

    // Even (6) & odd (3) Option B cylinders normalize identically to 3L+3W
    expect(resolveSoaringOneillBandPairs(even6)).toBe(3);
    expect(resolveSoaringOneillBandPairs(odd3)).toBe(3);
    expect(resolveSoaringOneillBandPairs(optionA)).toBe(0);

    // Land Strip 1/3 at h = 0.5 R -> g(h) = 0.50 g, headroom = 0.85 R - 0.5 R > 0
    const landS = even6.circumferenceM * (0.25 / 3);
    const landPos: RingPos = {
      ts0: Math.floor(landS / 64),
      s: landS % 64,
      u: 0,
      h: even6.radiusM * 0.5,
    };
    const envEven = computeOneillFlightEnvelope(even6, landPos);
    const envOdd = computeOneillFlightEnvelope(odd3, landPos);
    expect(envEven).toEqual(envOdd);
    expect(envEven.supported).toBe(true);
    expect(envEven.effectiveGravityG).toBeCloseTo(0.5, 2);
    expect(envEven.ceilingM).toBe(Math.floor(even6.radiusM * SOARING_CYLINDER_CEILING_FRAC));
    expect(envEven.ceilingHeadroomM).toBeGreaterThan(0);
    expect(envEven.nearCeiling).toBe(false);
    expect(envEven.strip.supported).toBe(true);
    expect(envEven.strip.stripKind).toBe('land');
    expect(envEven.strip.stripIndex).toBe(1);
    expect(envEven.strip.stripLabel).toBe('Land Strip 1/3');
    expect(envEven.strip.layoutLabel).toBe('3L+3W');

    // Glass Window Strip 3/3 near axial ceiling (h = 0.84 R -> nearCeiling = true, Zero-G Axis!)
    const winS = even6.circumferenceM * (2.75 / 3);
    const winPos: RingPos = {
      ts0: Math.floor(winS / 64),
      s: winS % 64,
      u: 0,
      h: even6.radiusM * 0.84,
    };
    const winStripEven = resolveSoaringOneillStrip(even6, winPos);
    const winStripOdd = resolveSoaringOneillStrip(odd3, winPos);
    expect(winStripEven).toEqual(winStripOdd);
    expect(winStripEven.stripKind).toBe('window');
    expect(winStripEven.stripIndex).toBe(3);
    expect(winStripEven.stripLabel).toBe('Glass Window Strip 3/3');

    const highEnv = computeOneillFlightEnvelope(even6, winPos);
    expect(highEnv.nearCeiling).toBe(true);
    expect(highEnv.effectiveGravityG).toBeLessThan(0.2);

    // Option A cylinder shows g(h) + ceiling envelope, hides Option B strip banner
    const optAEnv = computeOneillFlightEnvelope(optionA, landPos);
    expect(optAEnv.supported).toBe(true);
    expect(optAEnv.strip.supported).toBe(false);

    // Speed & vario unit formatting (m/s | km/h)
    expect(formatSoaringSpeed(25, 'mps')).toBe('25.0 m/s');
    expect(formatSoaringSpeed(25, 'kmh')).toBe('90.0 km/h');
    expect(formatSoaringVario(2.5, 'mps')).toBe('+2.5 m/s');
    expect(formatSoaringVario(2.5, 'kmh')).toBe('+9.0 km/h');
    expect(formatSoaringVario(-1.0, 'kmh')).toBe('-3.6 km/h');

    // Flight regime classification across all 4 regimes
    expect(formatFlightRegimeLabel(classifyFlightRegime(true, 0.16, 0, 0))).toBe('Zero-G Axis');
    expect(formatFlightRegimeLabel(classifyFlightRegime(false, 1.0, 1.4, 1.4))).toBe('Climbing');
    expect(formatFlightRegimeLabel(classifyFlightRegime(false, 1.0, -1.2, -1.2))).toBe('Gliding');
    expect(formatFlightRegimeLabel(classifyFlightRegime(false, 1.0, 0.1, 0.0))).toBe('Cruising');
  });

  it('Soaring HUD v3 provides Thermal Lift/Ridge Glide/Descend advisor, glide range, Copy Telemetry Snapshot & #5106-clean 8-state bottom-yield CSS', async () => {
    // 1. Lift advisor classifies all 3 regimes cleanly with glide-range advice.
    const lift = classifyLiftAdvisor(1.8, 12, 6_000);
    expect(lift.mode).toBe('thermal-lift');
    expect(lift.label).toBe('Thermal Lift');
    expect(lift.advice).toContain('+1.8 m/s');

    const glide = classifyLiftAdvisor(0.1, 20, 12_000);
    expect(glide.mode).toBe('ridge-glide');
    expect(glide.label).toBe('Ridge Glide');
    expect(glide.advice).toContain('12.0 km');

    const sink = classifyLiftAdvisor(-1.4, 10, 2_500);
    expect(sink.mode).toBe('descend');
    expect(sink.label).toBe('Descend');
    expect(sink.advice).toContain('2.50 km');

    // 2. Controller computes glideRangeM, formats snapshot with O'Neill 0.85 R envelope & Option B strip,
    // and copies via opts.copyText cleanly.
    const island = ringSpecFromName('island-three', cylinderPresets.islandThree).spec;
    const spec: RingSpec = { ...island, bands: 6 };
    const landS = spec.circumferenceM * (0.25 / 3);
    const copied: string[] = [];
    let tickNow = 1_000;
    let curH = spec.radiusM * 0.5;
    const app = {
      spec,
      readLiveView: () => ({
        tick: 1,
        pos: { ts0: Math.floor(landS / 64), s: landS % 64, u: 0, h: curH },
        look: [0, 0] as [number, number],
      }),
    } as unknown as App;

    const ctrl = attachSoaringHud(app, {
      doc: null,
      win: null,
      sampleMs: 0,
      nowMs: () => tickNow,
      readGroundH: () => 20,
      copyText: (text) => {
        copied.push(text);
      },
    });
    tickNow += 500;
    curH += 1.5;
    const snap = ctrl.sampleNow();
    expect(snap.glideRangeM).toBeGreaterThan(20_000);
    expect(snap.liftAdvisor.mode).toBe('thermal-lift');
    expect(snap.oneill.strip.stripLabel).toBe('Land Strip 1/3');

    const text = formatSoaringTelemetrySnapshot(snap, 'kmh');
    expect(text).toContain('Thermal Lift');
    expect(text).toContain('km/h');
    expect(text).toContain('0.85 R cap');
    expect(text).toContain('Land Strip 1/3 (3L+3W)');

    expect(await ctrl.copyTelemetrySnapshot()).toBe(true);
    expect(copied).toEqual([ctrl.getTelemetrySnapshotText()]);

    // 3. #5106 CSS hygiene + all progressive :where(:has(...)) bottom-center yield rules present.
    expect(SOARING_HUD_CSS).not.toContain('!important');
    expect(SOARING_HUD_CSS).toContain(
      'body:where(:has(.aw-p-audio-captions:not([hidden]):not(:empty))) .aw-sh-root',
    );
    expect(SOARING_HUD_CSS).toContain('bottom: 198px;');
    ctrl.stop();
  });

  it('tracks passive arcward:craft-flight-envelope signals with doc->win dedup, ring-swap clear & stop teardown', () => {
    expect(parseCraftEnvelopeEventDetail(null)).toBeNull();
    expect(parseCraftEnvelopeEventDetail({ regime: 'unknown' })).toBeNull();

    const orbitalSig = parseCraftEnvelopeEventDetail({
      regime: 'orbital-handoff',
      aeroAuthority: 0,
      rcsAuthority: 1,
      orbitalHandoffReady: true,
      ceilingExceeded: false,
      overOptionBWindow: false,
      landingSafe: true,
      landingWarning: null,
      lateralNudgeSM: 0,
    });
    expect(orbitalSig).not.toBeNull();
    if (!orbitalSig) throw new Error('expected orbital signal');
    const orbitalBadge = formatCraftEnvelopeRegimeBadge(orbitalSig);
    expect(orbitalBadge.mode).toBe('orbital');
    expect(orbitalBadge.label).toBe('Orbital Handoff Ready');

    const glassSig = parseCraftEnvelopeEventDetail({
      regime: 'surface-aero',
      aeroAuthority: 0.9,
      rcsAuthority: 0.1,
      orbitalHandoffReady: false,
      ceilingExceeded: false,
      overOptionBWindow: true,
      landingSafe: false,
      landingWarning: "Over O'Neill Option B glass bay — shift 1400 m spinward to Land Strip.",
      lateralNudgeSM: 1400,
    });
    expect(glassSig).not.toBeNull();
    if (!glassSig) throw new Error('expected glass signal');
    expect(formatCraftEnvelopeRegimeBadge(glassSig).mode).toBe('warn');
    expect(formatCraftEnvelopeRegimeBadge(glassSig).label).toBe('Glass Bay Warning');

    const ceilingSig = parseCraftEnvelopeEventDetail({
      regime: 'oneill-axial-lowg',
      aeroAuthority: 0.2,
      rcsAuthority: 0.8,
      orbitalHandoffReady: false,
      ceilingExceeded: true,
      overOptionBWindow: false,
      landingSafe: false,
      landingWarning: "Above O'Neill 0.85 R interior flight ceiling.",
      lateralNudgeSM: 0,
    });
    expect(ceilingSig).not.toBeNull();
    if (!ceilingSig) throw new Error('expected ceiling signal');
    expect(formatCraftEnvelopeRegimeBadge(ceilingSig).label).toBe('0.85 R Ceiling');

    // Live passive doc -> win deduplication + ring swap reset + stop() teardown
    const spec = ringSpecFromName('amber-hollow', { ringClass: 'bishop' }).spec;
    let onRing: (() => void) | undefined;
    const fakeApp = {
      spec,
      readLiveView: () => ({ pos: { ts0: 0, s: 0, u: 0, h: 120 }, look: [0, 0] }),
      sim: { on: () => () => {} },
      onRingChange: (fn: () => void) => {
        onRing = fn;
        return () => {
          onRing = undefined;
        };
      },
    } as unknown as Parameters<typeof attachSoaringHud>[0];
    const doc = new EventTarget() as unknown as Document;
    const win = new EventTarget() as unknown as Window;

    const ctrl = attachSoaringHud(fakeApp, { doc, win, sampleMs: 0, mountHud: false });
    expect(ctrl.getCraftEnvelope()).toBeNull();

    const sharedEvent = new CustomEvent(SOARING_CRAFT_ENVELOPE_EVENT, { detail: orbitalSig });
    doc.dispatchEvent(sharedEvent);
    win.dispatchEvent(sharedEvent); // Deduplicated cleanly via WeakSet<Event>
    expect(ctrl.getCraftEnvelope()?.orbitalHandoffReady).toBe(true);

    onRing?.();
    expect(ctrl.getCraftEnvelope()).toBeNull();

    win.dispatchEvent(new CustomEvent(SOARING_CRAFT_ENVELOPE_EVENT, { detail: glassSig }));
    expect(ctrl.getCraftEnvelope()?.overOptionBWindow).toBe(true);

    ctrl.stop();
    expect(ctrl.getCraftEnvelope()).toBeNull();
    doc.dispatchEvent(new CustomEvent(SOARING_CRAFT_ENVELOPE_EVENT, { detail: orbitalSig }));
    expect(ctrl.getCraftEnvelope()).toBeNull();
  });

  it('normalizes defaulted oneill-banded-v1 (omitted bands), covers all >= 26 live worldgen generators + future fallback, and couples arcward:system-space-render (#5304)', () => {
    const base = ringSpecFromName('island-three').spec;
    const { bands: _omit, ...withoutBands } = base;
    const oneillDefaulted: RingSpec = {
      ...withoutBands,
      ends: 'caps',
      circumferenceM: 20_480,
      radiusM: 3_259,
      widthM: 32_000,
      generator: 'oneill-banded-v1',
    };
    const oneillOptionA: RingSpec = {
      ...oneillDefaulted,
      bands: 1,
      generator: 'oneill-habitat-v1',
    };

    expect(resolveSoaringOneillBandPairs(oneillDefaulted)).toBe(3);
    expect(resolveSoaringOneillBandPairs(oneillOptionA)).toBe(0);

    // Multi-tile ts0 > 100 glass window strip on pair #2
    const glassAbsS = oneillDefaulted.circumferenceM * (1.72 / 3);
    const glassPos: RingPos = {
      ts0: Math.floor(glassAbsS / 64),
      s: glassAbsS % 64,
      u: 100,
      h: 400,
    };
    expect(glassPos.ts0).toBeGreaterThan(100);
    const glassStrip = resolveSoaringOneillStrip(oneillDefaulted, glassPos);
    expect(glassStrip.supported).toBe(true);
    expect(glassStrip.stripKind).toBe('window');
    expect(glassStrip.stripIndex).toBe(2);
    expect(glassStrip.layoutLabel).toBe('3L+3W');

    // All >= 26 live worldgen generators covered + graceful future fallback
    const live = listWorldGenerators();
    expect(live.length).toBeGreaterThanOrEqual(26);
    expect(SOARING_BIOME_GENERATORS.length).toBeGreaterThanOrEqual(26);
    for (const gen of live) {
      const ctx = resolveSoaringBiomeThermalContext({ ends: 'rim', generator: gen.id });
      expect(ctx.generator).toBe(gen.id);
      expect(ctx.liftBiasLabel.length).toBeGreaterThan(6);
      expect(ctx.ridgeTip.length).toBeGreaterThan(12);
    }
    expect(SOARING_BIOME_THERMALS['bioluminescent-fjords-v1']).toBeDefined();
    expect(SOARING_BIOME_THERMALS['redwood-calderas-v1']).toBeDefined();

    const future = resolveSoaringBiomeThermalContext({
      ends: 'rim',
      generator: 'obsidian-glacier-v9',
    });
    expect(future.biomeName).toBe('Obsidian Glacier');
    expect(future.ridgeTip).toContain('Obsidian Glacier');

    // Passive arcward:system-space-render parsing (exact live SystemSpaceRenderSnapshot + fallback),
    // WeakSet dedup, ring-swap reset & stop detach
    const parsedLive = parseSystemSpaceRenderDetail({
      active: true,
      blendAlpha: 0.9,
      plumeClimbPhase: 'orbital-handoff',
      oneillBandPairs: 3,
      mirrorDeploy: 1,
      ringPos: { ts0: 0, s: 0, u: 0, h: 42_500 },
    });
    expect(parsedLive?.active).toBe(true);
    expect(parsedLive?.jumpPhase).toBe('orbital-handoff');
    expect(parsedLive?.isOneillOptionB).toBe(true);
    expect(parsedLive?.orbitalAltitudeKm).toBe(42.5);
    expect(parsedLive && formatSystemSpaceBadge(parsedLive).label).toBe(
      'M6 Jump · orbital-handoff',
    );
    expect(parsedLive && formatSystemSpaceBadge(parsedLive).detail).toContain('3L+3W 45° Mirrors');

    const parsedGroundExterior = parseSystemSpaceRenderDetail({
      active: true,
      plumeClimbPhase: 'ground',
      oneillBandPairs: 0,
      mirrorDeploy: 0,
      ringPos: { ts0: 0, s: 0, u: 0, h: 120_000 },
    });
    expect(parsedGroundExterior && formatSystemSpaceBadge(parsedGroundExterior)).toEqual({
      mode: 'orbital',
      label: 'M6 System Space',
      detail: 'Orbital 120.0 km',
    });

    const parsedJump = parseSystemSpaceRenderDetail({
      active: true,
      jumpPhase: 'Transit',
      isOneillOptionB: true,
      targetRingName: 'amber-reach',
      orbitalAltitudeKm: 420,
    });
    expect(parsedJump?.active).toBe(true);
    expect(parsedJump && formatSystemSpaceBadge(parsedJump).label).toContain('M6 Jump');

    let onRing: (() => void) | undefined;
    const fakeApp = {
      spec: oneillDefaulted,
      readLiveView: () => ({ pos: glassPos, look: [0, 0] as const }),
      sim: { on: () => () => {} },
      onRingChange: (fn: () => void) => {
        onRing = fn;
        return () => {
          onRing = undefined;
        };
      },
    } as unknown as Parameters<typeof attachSoaringHud>[0];
    const doc = new EventTarget() as unknown as Document;
    const win = new EventTarget() as unknown as Window;

    const ctrl = attachSoaringHud(fakeApp, { doc, win, sampleMs: 0, mountHud: false });
    expect(ctrl.getSystemSpaceSignal()).toBeNull();
    expect(ctrl.getBiomeThermalContext().generator).toBe('oneill-banded-v1');

    const sharedEv = new CustomEvent(SOARING_SYSTEM_SPACE_EVENT, {
      detail: { active: true, jumpPhase: 'Charging', isOneillOptionB: true },
    });
    doc.dispatchEvent(sharedEv);
    win.dispatchEvent(sharedEv);
    expect(ctrl.getSystemSpaceSignal()?.active).toBe(true);
    expect(ctrl.getSystemSpaceSignal()?.jumpPhase).toBe('Charging');

    onRing?.();
    expect(ctrl.getSystemSpaceSignal()).toBeNull();
    ctrl.stop();
  });

  it('guards body.aw-clean & maintains forced-colors button/container CSS separation (#5304)', () => {
    const cleanBodyDoc = {
      activeElement: null,
      documentElement: { classList: { contains: () => false } },
      body: { classList: { contains: (c: string) => c === 'aw-clean' } },
      querySelector: () => null,
    };

    expect(
      shouldToggleSoaringHud(
        { code: 'Digit6', altKey: true, shiftKey: true, ctrlKey: false, metaKey: false },
        cleanBodyDoc,
      ),
    ).toBe(false);
    expect(shouldHandleSoaringHudEscape({ code: 'Escape', key: 'Escape' }, cleanBodyDoc)).toBe(
      false,
    );

    expect(SOARING_HUD_CSS).not.toContain('!important');
    expect(SOARING_HUD_CSS).toContain('body.aw-clean .aw-sh-root');
    expect(SOARING_HUD_CSS).toContain('@media (forced-colors: active)');
    expect(SOARING_HUD_CSS).toContain('ButtonFace');
    expect(SOARING_HUD_CSS).toContain('ButtonText');
    expect(SOARING_HUD_CSS).toContain('GrayText');
    expect(SOARING_HUD_CSS).toContain('CanvasText');
    expect(SOARING_HUD_CSS).toContain('Highlight');
  });

  it('hardens biome prototype keys, case-insensitive/NaN Option B pairs, extreme ts0 wrap, event payload prototypes & v6 tool-dock/mobile CSS', () => {
    // 1. Prototype-key safety & case-insensitive lookup on SOARING_BIOME_THERMALS
    for (const protoKey of ['toString', 'constructor', '__proto__', 'valueOf']) {
      expect(hasCuratedSoaringBiomeGenerator(protoKey)).toBe(false);
      const ctx = resolveSoaringBiomeThermalContext({
        ends: 'rim',
        generator: protoKey as RingSpec['generator'],
      });
      expect(typeof ctx.biomeName).toBe('string');
      expect(ctx.biomeName.length).toBeGreaterThan(0);
      expect(typeof ctx.liftBiasLabel).toBe('string');
      expect(typeof ctx.ridgeTip).toBe('string');
    }
    expect(hasCuratedSoaringBiomeGenerator(' ALPINE-FJORD-V1 ')).toBe(true);
    expect(
      resolveSoaringBiomeThermalContext({
        ends: 'rim',
        generator: ' ALPINE-FJORD-V1 ' as RingSpec['generator'],
      }).biomeName,
    ).toBe('Alpine Fjord');

    // 2. NaN bands & case-insensitive oneill-banded-v1 on ends:'caps' -> 3 pairs; Option A bands:1 & open ring -> 0
    const base = ringSpecFromName('island-three', cylinderPresets.islandThree).spec;
    expect(
      resolveSoaringOneillBandPairs({
        ends: 'caps',
        bands: Number.NaN,
        generator: ' ONEILL-BANDED-V1 ' as RingSpec['generator'],
      }),
    ).toBe(3);
    expect(
      resolveSoaringOneillBandPairs({
        ends: 'caps',
        bands: 1,
        generator: 'oneill-banded-v1',
      }),
    ).toBe(0);
    expect(
      resolveSoaringOneillBandPairs({
        ends: 'rim',
        bands: undefined,
        generator: 'oneill-banded-v1',
      }),
    ).toBe(0);

    // 3. Extreme ts0 = 1e305 produces finite strip banner without NaN
    const extremeStrip = resolveSoaringOneillStrip(
      {
        ...base,
        ends: 'caps',
        bands: 6,
        circumferenceM: 20_480,
        generator: 'oneill-banded-v1',
      },
      { ts0: 1e305, s: 12, u: 0, h: 400 },
    );
    expect(extremeStrip.supported).toBe(true);
    expect(Number.isFinite(extremeStrip.stripIndex)).toBe(true);
    expect(extremeStrip.stripIndex).toBeGreaterThanOrEqual(1);
    expect(extremeStrip.stripIndex).toBeLessThanOrEqual(3);
    expect(extremeStrip.stripLabel).not.toContain('NaN');

    // 4. Prototype-chain spoofing rejected/isolated in craft & system-space event parsers
    const protoCraft = Object.create({
      regime: 'orbital-handoff',
      orbitalHandoffReady: true,
      ceilingExceeded: true,
    });
    expect(parseCraftEnvelopeEventDetail(protoCraft)).toBeNull();
    const mixedCraft = Object.assign(
      Object.create({
        orbitalHandoffReady: true,
        ceilingExceeded: true,
        landingSafe: false,
        landingWarning: 'proto-spoof',
      }),
      { regime: 'surface-aero' },
    );
    const parsedCraft = parseCraftEnvelopeEventDetail(mixedCraft);
    expect(parsedCraft?.orbitalHandoffReady).toBe(false);
    expect(parsedCraft?.ceilingExceeded).toBe(false);
    expect(parsedCraft?.landingSafe).toBe(true);
    expect(parsedCraft?.landingWarning).toBeNull();

    const protoSys = Object.create({ active: true, plumeClimbPhase: 'plume-burn' });
    expect(parseSystemSpaceRenderDetail(protoSys)).toBeNull();
    const mixedSys = Object.assign(
      Object.create({
        plumeClimbPhase: 'proto-phase',
        oneillBandPairs: 3,
        targetRingName: 'proto-ring',
        orbitalAltitudeKm: 500,
      }),
      { active: true },
    );
    const parsedSys = parseSystemSpaceRenderDetail(mixedSys);
    expect(parsedSys?.active).toBe(true);
    expect(parsedSys?.jumpPhase).toBe('idle');
    expect(parsedSys?.isOneillOptionB).toBe(false);
    expect(parsedSys?.targetRingName).toBeNull();
    expect(parsedSys?.orbitalAltitudeKm).toBe(0);

    // 5. CSS v6 cascade: .aw-p-tool-dock bottom yield, @media (max-width: 600px) clamp, forced-colors last with zero hex/rgba
    expect(SOARING_HUD_CSS).not.toContain('!important');
    expect(SOARING_HUD_CSS).toContain('.aw-p-tool-dock:not([hidden])');
    expect(SOARING_HUD_CSS).toContain('bottom: 242px;');
    const mobileIdx = SOARING_HUD_CSS.indexOf('@media (max-width: 600px)');
    const forcedIdx = SOARING_HUD_CSS.indexOf('@media (forced-colors: active)');
    expect(mobileIdx).toBeGreaterThan(-1);
    expect(forcedIdx).toBeGreaterThan(mobileIdx);
    const forcedBlock = SOARING_HUD_CSS.slice(forcedIdx);
    expect(forcedBlock).not.toMatch(/#[0-9a-fA-F]{3,8}|rgba?\(/);

    // 6. Extreme ts0 = 1e305 stepSoaringTracker remains finite without deltaPosS overflow
    const tracker = createSoaringTracker();
    stepSoaringTracker(tracker, base, { ts0: 1e305, s: 100, u: 0, h: 120 }, 0, 1_000, 0);
    const extremeStep = stepSoaringTracker(
      tracker,
      base,
      { ts0: 1e305, s: 120, u: 0, h: 124 },
      0,
      2_000,
      0,
    );
    expect(Number.isFinite(extremeStep.speedMps)).toBe(true);
    expect(Number.isFinite(extremeStep.teClimbMps)).toBe(true);
    expect(Number.isFinite(extremeStep.currentXcDistM)).toBe(true);
    expect(extremeStep.currentXcDistM).toBeGreaterThan(0);
    expect(
      Number.isFinite(
        safeSoaringDeltaS(
          { ts0: 1e305, s: 0, u: 0, h: 0 },
          { ts0: 0, s: 10, u: 0, h: 0 },
          base.circumferenceM,
        ),
      ),
    ).toBe(true);
    expect(Object.is(wrapSoaringAbsS({ ts0: 0, s: -0, u: 0, h: 0 }, base.circumferenceM), 0)).toBe(
      true,
    );

    // Array spec safely returns fallback without throwing
    expect(resolveSoaringOneillBandPairs([] as never)).toBe(0);
    expect(resolveSoaringBiomeThermalContext([] as never).generator).toBe('ring-v1');
  });
});
