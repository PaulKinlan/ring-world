import { absS, fromAbsS, type RingSpec } from '@arcward/core';
import {
  CYLINDER_LIGHT_SOURCES_FLAG,
  frameDayFractionAt,
  frameTimeForDayFraction,
} from '@arcward/light';
import { buildOneillCylinderRingSpec } from '@arcward/render';
import { ringSpecFromName } from '@arcward/ringspec';
import { listWorldGenerators } from '@arcward/worldgen';
import { describe, expect, it, vi } from 'vitest';
import type { App, AppRingUpdate, LiveViewPose } from '../app.ts';
import flag, { HABITAT_TELEMETRY_FLAG } from '../flags/habitat-telemetry.ts';
import { attachHabitatTelemetry, HABITAT_TELEMETRY_CSS } from './boot.ts';
import {
  buildAstrophysicsMarkdownCard,
  buildTelemetrySnapshotText,
  classifyAtmosphereState,
  classifyMicrogravityZone,
  computeCoriolisShiftG,
  computeEffectiveGravityG,
  computeHabitatTelemetry,
  computeLevel5Region,
  computeSolarClock,
  computeStripSeamProximityM,
  cylinderBandPairs,
  extractHabitatWeather,
  formatDistanceM,
  formatGeneratorLabel,
  HABITAT_GENERATOR_LABELS,
  HABITAT_WEATHER_EVENT,
  hasCuratedHabitatGenerator,
  resolveGeneratorId,
  resolveHabitatModeLabel,
  resolveStripBadge,
  shouldToggleHabitatTelemetry,
  wrapHabitatAbsS,
} from './model.ts';

function makeOpenRingSpec(): RingSpec {
  return {
    gen: '1',
    name: 'amber-hollow',
    seed: 0x11n,
    ringClass: 'orbital',
    radiusM: 3e9,
    widthM: 1_600_000,
    circumferenceM: 262_144,
    rimWallHeightM: 1_600_000,
    gravityG: 1.0,
    spinMps: 171_500,
    rotationS: 109_900,
    star: { starClass: 'yellow', luminositySun: 1, colorRGB: [1, 1, 1], angularRadiusRad: 0.0046 },
    light: {
      kind: 'squares',
      plates: { count: 12, plateRadiusM: 1.5e9, angularLength: 0.25, periodS: 86_400, phase: 0 },
    },
    oceanFraction: 0.4,
    atmosphere: { density: 1, tintRGB: [0.6, 0.8, 1], haze: 0.2 },
    condition: 'pristine',
  };
}

function makeCylinderSpec(bands = 6): RingSpec {
  return {
    ...makeOpenRingSpec(),
    name: 'island-three',
    ringClass: 'bishop',
    ends: 'caps',
    bands,
    radiusM: 3_200,
    widthM: 32_000,
    circumferenceM: 20_480,
    rimWallHeightM: 3_200,
    gravityG: 1.0,
    spinMps: 177.1,
  };
}

describe('apps/web/src/habitat-telemetry', () => {
  it("computes authentic O'Neill Cylinder gravity taper, microgravity zones, end-cap distance & Option B strip badges", () => {
    const cyl = makeCylinderSpec(6);
    expect(cylinderBandPairs(cyl)).toBe(3);
    expect(cylinderBandPairs(makeCylinderSpec(1))).toBe(0);
    expect(cylinderBandPairs(makeOpenRingSpec())).toBe(0);

    // At floor (h = 0, v_s = 0) -> 1.0g, surface
    const floor = computeEffectiveGravityG(cyl, 0, 0);
    expect(floor.effectiveGravityG).toBeCloseTo(1.0, 3);
    expect(floor.zeroGFactor).toBe(0);
    expect(classifyMicrogravityZone(floor.zeroGFactor)).toBe('surface');

    // Halfway to axis (h = 1,600 m, v_s = 0) -> 0.5g, low-g
    const mid = computeEffectiveGravityG(cyl, 1_600, 0);
    expect(mid.effectiveGravityG).toBeCloseTo(0.5, 3);
    expect(mid.zeroGFactor).toBeCloseTo(0.5, 3);
    expect(classifyMicrogravityZone(mid.zeroGFactor)).toBe('low-g');

    // Spinward velocity increases effective gravity; anti-spinward reduces it
    const spinward = computeEffectiveGravityG(cyl, 0, 50);
    const antiSpin = computeEffectiveGravityG(cyl, 0, -50);
    expect(spinward.effectiveGravityG).toBeGreaterThan(1.0);
    expect(antiSpin.effectiveGravityG).toBeLessThan(1.0);

    // At central axis (h >= R) -> exact 0g, zero-g
    const axis = computeEffectiveGravityG(cyl, 3_200, 0);
    expect(axis.effectiveGravityG).toBe(0);
    expect(axis.zeroGFactor).toBe(1);
    expect(classifyMicrogravityZone(axis.zeroGFactor)).toBe('zero-g');

    // Exact Option B bands=6 strip classification (C = 20,480 -> 3 pairs of 6,826.67 m; 0..3413.33 Land 1/3, 3413.33..6826.67 Window 1/3)
    expect(resolveStripBadge(cyl, 1_000)).toEqual({
      kind: 'land',
      index: 1,
      total: 3,
      label: 'Land Strip 1/3',
    });
    expect(resolveStripBadge(cyl, 4_500)).toEqual({
      kind: 'window',
      index: 1,
      total: 3,
      label: 'Window Strip 1/3',
    });
    expect(resolveStripBadge(cyl, 15_000)).toEqual({
      kind: 'land',
      index: 3,
      total: 3,
      label: 'Land Strip 3/3',
    });
    expect(resolveStripBadge(makeCylinderSpec(1), 4_500).kind).toBe('continuous');

    // Full cylinder telemetry snapshot: u = 12,000 m out of halfW = 16,000 m -> End-Cap distance = 4,000 m
    const snap = computeHabitatTelemetry(
      cyl,
      { ts0: 0, s: 4_500, u: 12_000, h: 2_600 },
      { vs: 0, vu: 0, vh: 0 },
    );
    expect(snap.isCylinder).toBe(true);
    expect(snap.boundaryDistM).toBe(4_000);
    expect(snap.microgravityZone).toBe('micro-g');
    expect(snap.stripBadge.label).toBe('Window Strip 1/3');
  });

  it('computes open-ring AGL, speed, wrap-safe Level-5 region (rs, ru), rim-wall distance & live velocity updates', () => {
    const open = makeOpenRingSpec();
    // Wrap across s = 0 / C = 262,144 (128 Level-5 regions of 2,048 m)
    expect(computeLevel5Region({ ts0: 0, s: -10, u: -2_050, h: 10 }, 262_144)).toEqual({
      rs: 127,
      ru: -2,
    });
    expect(computeLevel5Region({ ts0: 4_096, s: 100, u: 4_100, h: 10 }, 262_144)).toEqual({
      rs: 0,
      ru: 2,
    });

    let now = 1_000;
    let currentSpec: RingSpec = open;
    let pose: LiveViewPose = {
      tick: 1,
      pos: { ts0: 0, s: 6_200, u: 100_000, h: 150 },
      look: [0, 0],
    };
    const ringListeners = new Set<(next: AppRingUpdate) => void>();

    const app = {
      get spec() {
        return currentSpec;
      },
      readLiveView: () => pose,
      onRingChange: (fn: (next: AppRingUpdate) => void) => {
        ringListeners.add(fn);
        return () => ringListeners.delete(fn);
      },
    } as unknown as App;

    const ctrl = attachHabitatTelemetry(app, {
      doc: null,
      win: null,
      nowMs: () => now,
      sampleMs: 0,
      readGroundH: () => 50,
      mountHud: false,
    });

    const s1 = ctrl.getSnapshot();
    expect(s1.isCylinder).toBe(false);
    expect(s1.aglM).toBe(100);
    expect(s1.region).toEqual({ rs: 3, ru: 48 });
    expect(s1.boundaryDistM).toBe(700_000);
    expect(formatDistanceM(s1.boundaryDistM)).toBe('700.0 km');

    // Advance 1 s by +30 m along s -> speedMps === 30 m/s
    now += 1_000;
    pose = { tick: 2, pos: { ts0: 0, s: 6_230, u: 100_000, h: 150 }, look: [0, 0] };
    const s2 = ctrl.sampleNow();
    expect(s2.speedMps).toBeCloseTo(30, 1);

    // Hot-swap into banded O'Neill cylinder resets velocity and switches telemetry mode cleanly
    currentSpec = makeCylinderSpec(6);
    pose = { tick: 3, pos: { ts0: 0, s: 1_000, u: 0, h: 1_600 }, look: [0, 0] };
    for (const fn of ringListeners) {
      fn({ spec: currentSpec } as unknown as AppRingUpdate);
    }
    const s3 = ctrl.getSnapshot();
    expect(s3.isCylinder).toBe(true);
    expect(s3.speedMps).toBe(0);
    expect(s3.effectiveGravityG).toBeCloseTo(0.5, 2);
    expect(s3.stripBadge.label).toBe('Land Strip 1/3');

    ctrl.stop();
  });

  it('preserves steady velocity across 120 Hz (8 ms) frames and sub-10 ms timer ticks without flickering to 0', () => {
    let now = 10_000;
    let s = 1_000;
    let tick = 1;
    const spec = makeCylinderSpec(6);
    const app = {
      spec,
      readLiveView: () => ({
        tick,
        pos: { ts0: 0, s, u: 0, h: 0 },
        look: [0, 0] as [number, number],
      }),
    } as unknown as App;

    const ctrl = attachHabitatTelemetry(app, {
      doc: null,
      win: null,
      sampleMs: 0,
      nowMs: () => now,
      mountHud: false,
    });

    // Advance at 30 m/s across 6 consecutive 120 Hz (8 ms) frames + a 2 ms timer tick
    const speedSamples: number[] = [];
    for (let i = 0; i < 6; i++) {
      now += 8;
      s += 30 * 0.008;
      tick += 1;
      speedSamples.push(ctrl.sampleNow().speedMps);
    }
    // After the first >= 10 ms window closes (tick index 1 at +16 ms), speed stays ~30 m/s on every frame
    for (let i = 1; i < speedSamples.length; i++) {
      expect(speedSamples[i]).toBeCloseTo(30, 1);
    }
    // Spinward Coriolis weight shift is also live (v_s = +30 m/s > 0 -> g > 1.00 g at h = 0)
    expect(ctrl.getSnapshot().effectiveGravityG).toBeGreaterThan(1.0);

    // Sub-10 ms interval firing 2 ms later must reuse last velocity instead of flickering to 0
    now += 2;
    s += 30 * 0.002;
    tick += 1;
    expect(ctrl.sampleNow().speedMps).toBeCloseTo(30, 1);

    ctrl.stop();
  });

  it('guards collision-free Alt+Shift+Y against bare KeyY, Shift+Y, modifiers, IME, inputs, modals & Clean View', () => {
    expect(HABITAT_TELEMETRY_FLAG).toBe('habitat-telemetry');
    expect(flag.name).toBe('habitat-telemetry');

    // Bare KeyY (artifacts) & Shift+Y (sky-patrol) must NOT trigger habitat-telemetry
    expect(shouldToggleHabitatTelemetry({ code: 'KeyY' })).toBe(false);
    expect(shouldToggleHabitatTelemetry({ code: 'KeyY', shiftKey: true })).toBe(false);
    expect(shouldToggleHabitatTelemetry({ code: 'KeyY', altKey: true, shiftKey: true })).toBe(true);
    expect(
      shouldToggleHabitatTelemetry({ code: 'KeyY', altKey: true, shiftKey: true, ctrlKey: true }),
    ).toBe(false);
    expect(
      shouldToggleHabitatTelemetry({
        code: 'KeyY',
        altKey: true,
        shiftKey: true,
        isComposing: true,
      }),
    ).toBe(false);
    expect(
      shouldToggleHabitatTelemetry({ code: 'KeyY', altKey: true, shiftKey: true, repeat: true }),
    ).toBe(false);
    expect(
      shouldToggleHabitatTelemetry({
        code: 'KeyY',
        altKey: true,
        shiftKey: true,
        composedPath: () => [{ tagName: 'INPUT' }],
      }),
    ).toBe(false);
    expect(
      shouldToggleHabitatTelemetry(
        { code: 'KeyY', altKey: true, shiftKey: true },
        { querySelector: (sel: string) => (sel === '.aw-ui.aw-clean' ? ({} as Element) : null) },
      ),
    ).toBe(false);
  });

  it('computes generator & habitat badges, Coriolis Δg, tAt() solar clock, live arcward:weather subscription, Markdown physics card & #5106 CSS compliance', () => {
    const cyl = { ...makeCylinderSpec(6), generator: 'oneill-banded-v1' } as RingSpec;
    const solid = { ...makeCylinderSpec(1), generator: 'alpine-fjord-v1' } as RingSpec;
    const open = makeOpenRingSpec();

    expect(resolveGeneratorId(cyl)).toBe('oneill-banded-v1');
    expect(resolveGeneratorId(open)).toBe('ring-v1');
    expect(resolveHabitatModeLabel(cyl)).toBe("O'Neill Option B (3L+3W)");
    expect(resolveHabitatModeLabel(solid)).toBe("O'Neill Option A (Solid)");
    expect(resolveHabitatModeLabel(open)).toBe('Open Ring (orbital)');

    expect(computeCoriolisShiftG(cyl, 0)).toBe(0);
    expect(computeCoriolisShiftG(cyl, 50)).toBeGreaterThan(0.5);
    expect(computeCoriolisShiftG(cyl, -50)).toBeLessThan(-0.5);

    expect(computeSolarClock(0.25)).toEqual({
      dayFraction: 0.25,
      localTimeLabel: '06:00 LT',
      phase: 'Dawn',
    });
    expect(computeSolarClock(0.5)).toEqual({
      dayFraction: 0.5,
      localTimeLabel: '12:00 LT',
      phase: 'Day',
    });
    expect(computeSolarClock(0.77)).toMatchObject({ phase: 'Twilight' });
    expect(computeSolarClock(0.05)).toMatchObject({ localTimeLabel: '01:12 LT', phase: 'Night' });

    const stormWeather = extractHabitatWeather({
      precipKind: 'rain',
      precipRate: 0.72,
      windSpeedMps: 14.5,
      severity: 'storm',
      stormCellDistM: 4_500,
    });
    expect(stormWeather?.summaryLabel).toBe('Rain · 14.5 m/s · Storm');
    expect(extractHabitatWeather(null)).toBeNull();
    expect(extractHabitatWeather({})).toBeNull();

    // Live window arcward:weather subscription + real app.readCurrentView().timeS -> tAt() + Markdown card + stop() cleanup
    const winListeners = new Map<string, Set<(ev: Event) => void>>();
    const docListeners = new Map<string, Set<(ev: Event) => void>>();
    const mockWin = {
      addEventListener(type: string, fn: (ev: Event) => void) {
        let set = winListeners.get(type);
        if (!set) {
          set = new Set();
          winListeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener(type: string, fn: (ev: Event) => void) {
        winListeners.get(type)?.delete(fn);
      },
    } as unknown as Window;
    const mockDoc = {
      addEventListener(type: string, fn: (ev: Event) => void) {
        let set = docListeners.get(type);
        if (!set) {
          set = new Set();
          docListeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener(type: string, fn: (ev: Event) => void) {
        docListeners.get(type)?.delete(fn);
      },
    } as unknown as Document;

    const app = {
      spec: cyl,
      readLiveView: () => ({
        tick: 1,
        pos: { ts0: 0, s: 4_500, u: 2_000, h: 1_600 },
        look: [0, 0] as [number, number],
      }),
      readCurrentView: () => ({
        pos: { ts0: 0, s: 4_500, u: 2_000, h: 1_600 },
        look: [0, 0] as [number, number],
        timeS: 43_200,
      }),
    } as unknown as App;

    const ctrl = attachHabitatTelemetry(app, {
      win: mockWin,
      doc: mockDoc,
      sampleMs: 0,
      mountHud: false,
    });

    const initial = ctrl.getSnapshot();
    expect(initial.generatorId).toBe('oneill-banded-v1');
    expect(initial.habitatModeLabel).toBe("O'Neill Option B (3L+3W)");
    expect(initial.solarClock.localTimeLabel).toMatch(/^\d{2}:\d{2} LT$/);
    expect(initial.weather).toBeNull();

    // Dispatch arcward:weather on window and verify live snapshot + Markdown card update
    for (const fn of winListeners.get(HABITAT_WEATHER_EVENT) ?? []) {
      fn({
        type: HABITAT_WEATHER_EVENT,
        detail: {
          precipKind: 'rain',
          precipRate: 0.72,
          windSpeedMps: 14.5,
          severity: 'storm',
        },
      } as unknown as Event);
    }
    const updated = ctrl.getSnapshot();
    expect(updated.weather?.summaryLabel).toBe('Rain · 14.5 m/s · Storm');

    const card = ctrl.getPhysicsCardMarkdown();
    expect(card).toBe(buildAstrophysicsMarkdownCard(updated));
    expect(card).toContain('island-three');
    expect(card).toContain('`oneill-banded-v1`');
    expect(card).toContain('R = 3.20 km');
    expect(card).toContain('C = 20.5 km');
    expect(card).toContain('g(h) = 0.50 g');
    expect(card).toContain('Coriolis Δg =');
    expect(card).toContain('Window Strip 1/3');
    expect(card).toContain('Rain · 14.5 m/s · Storm');

    // #5106 CSS compliance
    expect(HABITAT_TELEMETRY_CSS).not.toMatch(/\.aw-ui\s*\[hidden\]/);
    expect(HABITAT_TELEMETRY_CSS).toContain('body:has(.aw-ui.aw-clean)');
    expect(HABITAT_TELEMETRY_CSS).toContain('prefers-reduced-motion: reduce');
    expect(HABITAT_TELEMETRY_CSS).toContain('forced-colors: active');

    // stop() detaches both window and document arcward:weather listeners
    ctrl.stop();
    expect(winListeners.get(HABITAT_WEATHER_EVENT)?.size ?? 0).toBe(0);
    expect(docListeners.get(HABITAT_WEATHER_EVENT)?.size ?? 0).toBe(0);
  });

  it('v3: formats all 18+ generator labels, classifies Breathable/Thin/Airless atmosphere, computes Option B seam proximity (even 6 & odd 3) & telemetry snapshot', async () => {
    expect(formatGeneratorLabel('salt-flats-v1')).toBe('Salar Salt Flats');
    expect(formatGeneratorLabel('cloud-forest-v1')).toBe('Tepui Cloud Forest');
    expect(formatGeneratorLabel('mesa-buttes-v1')).toBe('Mesa Buttes');
    expect(formatGeneratorLabel('basalt-columns-v1')).toBe('Basalt Columns');
    expect(formatGeneratorLabel('karst-towers-v1')).toBe('Karst Towers');
    expect(formatGeneratorLabel('braided-delta-v1')).toBe('Braided Delta');
    expect(formatGeneratorLabel('custom-crystal-ridge-v2')).toBe('Custom Crystal Ridge');

    const breathable = makeCylinderSpec(6);
    const thin: RingSpec = {
      ...breathable,
      atmosphere: { density: 0.25, tintRGB: [0.6, 0.8, 1], haze: 0.1 },
    };
    const vacuum: RingSpec = {
      ...breathable,
      atmosphere: { density: 0, tintRGB: [0, 0, 0], haze: 0 },
    };
    expect(classifyAtmosphereState(breathable)).toEqual({ density: 1, state: 'Breathable' });
    expect(classifyAtmosphereState(thin)).toEqual({ density: 0.25, state: 'Thin' });
    expect(classifyAtmosphereState(vacuum)).toEqual({ density: 0, state: 'Airless Vacuum' });

    // Option B seam proximity: even bands=6 & odd bands=3 both normalize to 3L+3W (bandWidth = 20,480 / 6 = 3,413.33 m).
    const oddCyl = makeCylinderSpec(3);
    const open = makeOpenRingSpec();
    expect(computeStripSeamProximityM(open, 4_500)).toBeNull();
    expect(computeStripSeamProximityM(makeCylinderSpec(1), 4_500)).toBeNull();
    expect(computeStripSeamProximityM(breathable, 0)).toBe(0);
    expect(computeStripSeamProximityM(breathable, 1_706.67)).toBe(1_707);
    expect(computeStripSeamProximityM(breathable, 4_500)).toBe(1_087);
    expect(computeStripSeamProximityM(oddCyl, 4_500)).toBe(1_087);

    // Full v3 snapshot & 1-click Copy Telemetry Snapshot seam
    const copied: string[] = [];
    const cylSpec = { ...breathable, generator: 'salt-flats-v1' } as RingSpec;
    const app = {
      spec: cylSpec,
      readLiveView: () => ({
        tick: 1,
        pos: { ts0: 0, s: 4_500, u: 2_000, h: 1_600 },
        look: [0, 0] as [number, number],
      }),
    } as unknown as App;
    const ctrl = attachHabitatTelemetry(app, {
      doc: null,
      win: null,
      sampleMs: 0,
      mountHud: false,
      copyText: (text) => {
        copied.push(text);
        return true;
      },
    });
    const snap = ctrl.getSnapshot();
    expect(snap.generatorLabel).toBe('Salar Salt Flats');
    expect(snap.surfaceGravityG).toBe(1);
    expect(snap.effectiveGravityG).toBeCloseTo(0.5, 2);
    expect(snap.atmosphereState).toBe('Breathable');
    expect(snap.stripSeamProximityM).toBe(1_087);

    const ok = await ctrl.copyTelemetrySnapshot();
    expect(ok).toBe(true);
    expect(copied.length).toBe(1);
    expect(copied[0]).toBe(buildTelemetrySnapshotText(snap));
    expect(copied[0]).toContain('Salar Salt Flats (salt-flats-v1)');
    expect(copied[0]).toContain('g0=1.00g -> g(h)=0.50g');
    expect(copied[0]).toContain('Atmosphere: Breathable (1.00 atm)');
    expect(copied[0]).toContain('Window Strip 1/3 (1.09 km to nearest seam)');
    expect(HABITAT_TELEMETRY_CSS).toContain('html.aw-clean .aw-ht-root');
    expect(HABITAT_TELEMETRY_CSS).toContain('body:has(.aw-oneill-pill:not([hidden])) .aw-ht-root');
    ctrl.stop();
  });

  it('v4: pins 26/26 live world generators with Object.hasOwn prototype safety, defaulted Option B 3L+3W, body.aw-clean & 3-tier yield CSS', () => {
    const live = listWorldGenerators();
    expect(live.length).toBeGreaterThanOrEqual(26);
    for (const g of live) {
      expect(hasCuratedHabitatGenerator(g.id)).toBe(true);
      expect(Object.hasOwn(HABITAT_GENERATOR_LABELS, g.id)).toBe(true);
      const label = formatGeneratorLabel(g.id);
      expect(typeof label).toBe('string');
      expect(label.length).toBeGreaterThan(2);
    }

    // Prototype keys never collide with Object.prototype methods; 27+ future IDs format cleanly.
    for (const protoKey of ['toString', 'constructor', '__proto__', 'valueOf']) {
      expect(hasCuratedHabitatGenerator(protoKey)).toBe(false);
      const formatted = formatGeneratorLabel(protoKey);
      expect(typeof formatted).toBe('string');
      expect(formatted.length).toBeGreaterThan(0);
    }
    expect(formatGeneratorLabel('future-crystal-spire-v3')).toBe('Future Crystal Spire');

    // Defaulted Option B: omitted or NaN bands on ends === 'caps' + oneill-banded-v1 -> 3L+3W.
    const omittedBands = {
      ...makeCylinderSpec(6),
      bands: undefined,
      generator: 'oneill-banded-v1',
    } as RingSpec;
    const nanBands = {
      ...makeCylinderSpec(6),
      bands: Number.NaN,
      generator: 'ONEILL-BANDED-V1',
    } as RingSpec;
    const explicitOptionA = {
      ...makeCylinderSpec(1),
      generator: 'oneill-banded-v1',
    } as RingSpec;
    const openBanded = {
      ...makeOpenRingSpec(),
      bands: undefined,
      generator: 'oneill-banded-v1',
    } as RingSpec;

    expect(cylinderBandPairs(omittedBands)).toBe(3);
    expect(cylinderBandPairs(nanBands)).toBe(3);
    expect(resolveHabitatModeLabel(omittedBands)).toBe("O'Neill Option B (3L+3W)");
    expect(resolveStripBadge(omittedBands, 4_500)).toEqual({
      kind: 'window',
      index: 1,
      total: 3,
      label: 'Window Strip 1/3',
    });
    expect(computeStripSeamProximityM(omittedBands, 4_500)).toBe(1_087);
    expect(cylinderBandPairs(explicitOptionA)).toBe(0);
    expect(resolveHabitatModeLabel(explicitOptionA)).toBe("O'Neill Option A (Solid)");
    expect(computeStripSeamProximityM(explicitOptionA, 4_500)).toBeNull();
    expect(cylinderBandPairs(openBanded)).toBe(0);

    // Clean View blocks hotkey on html.aw-clean and body.aw-clean as well as .aw-ui.aw-clean.
    expect(
      shouldToggleHabitatTelemetry(
        { code: 'KeyY', altKey: true, shiftKey: true },
        {
          querySelector: () => null,
          body: { classList: { contains: (t: string) => t === 'aw-clean' } },
        },
      ),
    ).toBe(false);
    expect(
      shouldToggleHabitatTelemetry(
        { code: 'KeyY', altKey: true, shiftKey: true },
        {
          querySelector: () => null,
          documentElement: { classList: { contains: (t: string) => t === 'aw-clean' } },
        },
      ),
    ).toBe(false);

    // 3-tier yield stack, 4-selector Clean View, mobile clamp, zero !important.
    expect(HABITAT_TELEMETRY_CSS).not.toContain('!important');
    expect(HABITAT_TELEMETRY_CSS).toContain('body.aw-clean .aw-ht-root');
    expect(HABITAT_TELEMETRY_CSS).toContain(
      'body:has(.aw-live-presence:not([hidden])) .aw-ht-root',
    );
    expect(HABITAT_TELEMETRY_CSS).toContain('body:has(.aw-mcpc-trigger:not([hidden])) .aw-ht-root');
    expect(HABITAT_TELEMETRY_CSS).toContain('top: 152px;');
    expect(HABITAT_TELEMETRY_CSS).toContain('top: 196px;');
    expect(HABITAT_TELEMETRY_CSS).toContain('@media (max-width: 600px)');
  });

  it('v5: overflow-safe ts0=1e305 wrap, prototype-safe weather detail, sanitized labels, isolated copyText/readLiveView & 100dvh/36px mobile CSS', async () => {
    const cyl = makeCylinderSpec(6);
    // Extreme ts0 = 1e305 must stay finite and match Option B strip classification cleanly.
    const hugePos = { ts0: 1e305, s: 4_500, u: 0, h: 10 };
    const wrappedS = wrapHabitatAbsS(hugePos, cyl.circumferenceM);
    expect(Number.isFinite(wrappedS)).toBe(true);
    expect(wrappedS).toBeGreaterThanOrEqual(0);
    expect(wrappedS).toBeLessThan(cyl.circumferenceM);
    const snapHuge = computeHabitatTelemetry(
      { ...cyl, name: 'Test\u0000\u001fRing\u007f' },
      hugePos,
      { vs: 0, vu: 0, vh: 0 },
    );
    expect(snapHuge.ringName).toBe('TestRing');
    expect(Number.isFinite(snapHuge.absSM)).toBe(true);
    expect(snapHuge.stripSeamProximityM).not.toBeNull();

    // Prototype-inherited weather detail and arrays are ignored; control chars are stripped.
    const inherited = Object.create({ windSpeedMps: 25, severity: 'storm' });
    expect(extractHabitatWeather(inherited)).toBeNull();
    expect(extractHabitatWeather(['bad'])).toBeNull();
    const cleanWeather = extractHabitatWeather({
      windSpeedMps: 12.3,
      precipKind: 'rain\u0007',
      precipRate: 0.4,
      severity: 'advisory\u001b',
    });
    expect(cleanWeather?.precipKind).toBe('rain');
    expect(cleanWeather?.stormSeverity).toBe('advisory');

    // Throwing readLiveView / copyText are isolated without unhandled rejections.
    const throwingApp = {
      spec: cyl,
      readLiveView: () => {
        throw new Error('view unavailable');
      },
    } as unknown as App;
    const ctrl = attachHabitatTelemetry(throwingApp, {
      doc: null,
      win: null,
      sampleMs: 0,
      mountHud: false,
      copyText: () => Promise.reject(new Error('clipboard denied')),
    });
    expect(() => ctrl.sampleNow()).not.toThrow();
    await expect(ctrl.copyTelemetrySnapshot()).resolves.toBe(false);
    ctrl.stop();

    expect(HABITAT_TELEMETRY_CSS).toContain('calc(100dvh - 132px)');
    expect(HABITAT_TELEMETRY_CSS).toContain('min-height: 36px;');
    expect(HABITAT_TELEMETRY_CSS).toContain('overflow-wrap: anywhere;');
  });

  it('v6: exact modular wrap at huge circumferenceM, array spec/pos guards, 100dvw mobile CSS & hidden-tab skip', () => {
    // 1. Exact modular mulModFinite stays finite when ts0 * TILE_BASE_M AND circumferenceM are huge.
    const hugeCircumferenceM = 1e307;
    const hugeWrapped = wrapHabitatAbsS({ ts0: 1e305, s: 123.5, u: 0, h: 0 }, hugeCircumferenceM);
    expect(Number.isFinite(hugeWrapped)).toBe(true);
    expect(hugeWrapped).toBeGreaterThanOrEqual(0);
    expect(hugeWrapped).toBeLessThan(hugeCircumferenceM);
    expect(Object.is(wrapHabitatAbsS({ ts0: 0, s: -0, u: 0, h: 0 }, 1000), -0)).toBe(false);
    expect(
      wrapHabitatAbsS([] as unknown as { ts0: number; s: number; u: number; h: number }, 1000),
    ).toBe(0);

    // 2. Array inputs are rejected by spec classifiers and band-pair resolvers.
    const arrSpec = [] as unknown as RingSpec;
    expect(resolveGeneratorId(arrSpec)).toBe('ring-v1');
    expect(classifyAtmosphereState(arrSpec)).toEqual({ density: 1, state: 'Breathable' });
    expect(cylinderBandPairs(arrSpec)).toBe(0);

    // 3. Responsive CSS uses dynamic viewport width (100dvw, zero 100vw).
    expect(HABITAT_TELEMETRY_CSS).toContain('calc(100dvw - 28px)');
    expect(HABITAT_TELEMETRY_CSS).toContain('calc(100dvw - 16px)');
    expect(HABITAT_TELEMETRY_CSS).not.toContain('100vw');

    // 4. Hidden-tab guard skips background interval ticks until tab becomes visible.
    let reads = 0;
    const cyl = makeCylinderSpec(3);
    const fakeDoc = {
      hidden: true,
      visibilityState: 'hidden',
      getElementById: () => null,
      createElement: () => ({}),
      head: null,
      body: null,
    } as unknown as Document;
    const app = {
      spec: cyl,
      readLiveView: () => {
        reads += 1;
        return {
          pos: { ts0: 0, s: 100, u: 0, h: 10 },
          vel: { vs: 0, vu: 0, vh: 0 },
          yaw: 0,
          pitch: 0,
          speedMps: 0,
        };
      },
    } as unknown as App;
    vi.useFakeTimers();
    try {
      const ctrl = attachHabitatTelemetry(app, {
        doc: fakeDoc,
        win: null,
        sampleMs: 500,
        mountHud: false,
      });
      const readsAfterBoot = reads;
      vi.advanceTimersByTime(1500);
      expect(reads).toBe(readsAfterBoot);
      (fakeDoc as unknown as { hidden: boolean; visibilityState: string }).hidden = false;
      (fakeDoc as unknown as { hidden: boolean; visibilityState: string }).visibilityState =
        'visible';
      vi.advanceTimersByTime(500);
      expect(reads).toBe(readsAfterBoot + 1);
      ctrl.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('v7: evaluates solar clock against active cylinder-light-sources clock on deep and banded cylinders (#6271)', () => {
    const baseSpec = ringSpecFromName('glasshouse', {}).spec;
    for (const [sel, sFrac] of [
      ['deep-cylinder', 0],
      ['banded-cylinder', 1 / 12],
    ] as const) {
      const spec = buildOneillCylinderRingSpec(baseSpec, sel);
      const pos = fromAbsS(spec.circumferenceM * sFrac, spec.circumferenceM, 0, 12);
      const sAbs = absS(pos);
      const sourceNoonS = frameTimeForDayFraction(spec, sAbs, 0.5, true);
      expect(Math.abs(frameDayFractionAt(spec, sAbs, sourceNoonS, false) - 0.5)).toBeGreaterThan(
        0.05,
      );

      const fakeDoc = {
        hidden: false,
        visibilityState: 'visible',
        getElementById: () => null,
        createElement: () => ({}),
        head: null,
        body: null,
      } as unknown as Document;

      const withSourceFlags = attachHabitatTelemetry(
        {
          spec,
          flags: ['oneill-cylinder', CYLINDER_LIGHT_SOURCES_FLAG, HABITAT_TELEMETRY_FLAG],
          readLiveView: () => ({
            pos,
            vel: { vs: 0, vu: 0, vh: 0 },
            yaw: 0,
            pitch: 0,
            speedMps: 0,
          }),
          readCurrentView: () => ({ pos, look: [0, 0] as const, timeS: sourceNoonS, mode: 'fly' }),
        } as unknown as App,
        { doc: fakeDoc, win: null, sampleMs: 0, mountHud: false },
      );

      const snapSource = withSourceFlags.getSnapshot();
      expect(snapSource.solarClock).toEqual({
        dayFraction: 0.5,
        localTimeLabel: '12:00 LT',
        phase: 'Day',
      });
      withSourceFlags.stop();

      // Without cylinder-light-sources, keeps reading the orbital scheme clock cleanly.
      const withoutSourceFlags = attachHabitatTelemetry(
        {
          spec,
          flags: ['oneill-cylinder', HABITAT_TELEMETRY_FLAG],
          readLiveView: () => ({
            pos,
            vel: { vs: 0, vu: 0, vh: 0 },
            yaw: 0,
            pitch: 0,
            speedMps: 0,
          }),
          readCurrentView: () => ({ pos, look: [0, 0] as const, timeS: sourceNoonS, mode: 'fly' }),
        } as unknown as App,
        { doc: fakeDoc, win: null, sampleMs: 0, mountHud: false },
      );

      expect(
        Math.abs(withoutSourceFlags.getSnapshot().solarClock.dayFraction - 0.5),
      ).toBeGreaterThan(0.05);
      withoutSourceFlags.stop();
    }
  });
});
