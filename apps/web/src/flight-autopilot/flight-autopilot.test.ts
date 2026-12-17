// Deterministic unit & integration tests for `?flags=flight-autopilot` (#331, #2219).
import { absS, type RingSpec } from '@arcward/core';
import { listWorldGenerators } from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import flightAutopilotFlag, { FLIGHT_AUTOPILOT_FLAG } from '../flags/flight-autopilot.ts';
import {
  attachFlightAutopilot,
  FLIGHT_AUTOPILOT_CSS,
  isFlightAutopilotCleanViewActive,
} from './boot.ts';
import {
  applyAutopilotAltitudePreset,
  applyAutopilotHeadingSnap,
  buildAutopilotCircuitShareUrl,
  buildAutopilotScenicCircuit,
  buildAutopilotTelemetry,
  clampAutopilotAltitudeM,
  clampContourAglM,
  createFlightAutopilotSession,
  engageAutopilotPreset,
  FLIGHT_AUTOPILOT_ALTITUDE_PRESETS,
  FLIGHT_AUTOPILOT_CIRCUIT_GENERATORS,
  FLIGHT_AUTOPILOT_CONTOUR_AGL_OPTIONS,
  FLIGHT_AUTOPILOT_CRAFT_ENVELOPE_EVENT,
  FLIGHT_AUTOPILOT_CYLINDER_ALT_CAP_FRAC,
  FLIGHT_AUTOPILOT_HEADING_SNAPS,
  FLIGHT_AUTOPILOT_HOTKEY_CODE,
  FLIGHT_AUTOPILOT_MIN_CLEARANCE_M,
  FLIGHT_AUTOPILOT_ORBITAL_TARGET_ALT_M,
  FLIGHT_AUTOPILOT_PRESETS,
  formatCraftRegimeLabel,
  getVisibleAltitudePresets,
  hasCuratedAutopilotGenerator,
  isAutopilotManualOverrideKey,
  isPointerDragOverThreshold,
  resolveAutopilotAltitudePresetM,
  resolveAutopilotGeneratorDefaults,
  resolveOneillBandPairs,
  resolveOneillStripCorridor,
  resolveOrbitalClimbStatus,
  resolveOrbitalClimbTargetAltM,
  sanitizeCraftEnvelopeSnapshot,
  shouldToggleFlightAutopilotKey,
  stepAutopilotSession,
  supportsLandStripGuard,
} from './model.ts';

function makeOpenRingSpec(): RingSpec {
  return {
    gen: 'test',
    name: 'amber-hollow',
    seed: 42n,
    ringClass: 'bishop',
    radiusM: 1_000_000,
    widthM: 64_000,
    circumferenceM: 262_144,
    gravityG: 1,
    spinMps: 3_131,
    rotationS: 2_007,
    star: {
      starClass: 'yellow',
      luminositySun: 1,
      colorRGB: [1, 0.98, 0.94],
      angularRadiusRad: 0.0046,
    },
    light: { kind: 'orbital', orbit: { tiltRad: 0.05, dayLengthS: 2_007, phase: 0 } },
    oceanFraction: 0.4,
    atmosphere: { density: 1, tintRGB: [0.5, 0.78, 1], haze: 0.2 },
    condition: 'pristine',
    rimWallHeightM: 50_000,
    ends: 'rim',
  };
}

function makeOneillBandedSpec(): RingSpec {
  return {
    ...makeOpenRingSpec(),
    name: 'island-three-banded',
    ringClass: 'oneill',
    radiusM: 3_259,
    widthM: 32_000,
    circumferenceM: 20_480,
    ends: 'caps',
    bands: 6,
  };
}

function makeFakeApp(spec: RingSpec) {
  const sent: Array<Record<string, unknown>> = [];
  const ringListeners = new Set<(u: AppRingUpdate) => void>();
  let currentSpec = spec;
  const app = {
    get spec() {
      return currentSpec;
    },
    address: { ring: spec.name, overrides: {}, flags: [FLIGHT_AUTOPILOT_FLAG] },
    flags: [FLIGHT_AUTOPILOT_FLAG],
    sim: {
      send: (msg: Record<string, unknown>) => {
        sent.push(msg);
      },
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
    onRingChange: (fn: (u: AppRingUpdate) => void) => {
      ringListeners.add(fn);
      return () => ringListeners.delete(fn);
    },
  } as unknown as App;

  return {
    app,
    sent,
    emitRingChange(nextSpec: RingSpec) {
      currentSpec = nextSpec;
      for (const fn of ringListeners) {
        fn({
          spec: nextSpec,
          address: { ring: nextSpec.name, overrides: {}, flags: [] },
        } as unknown as AppRingUpdate);
      }
    },
  };
}

describe('flight-autopilot model & guards (#331, #2219)', () => {
  it('registers thin cold-boot-safe flag metadata and exposes all 7 expected presets', () => {
    expect(flightAutopilotFlag.name).toBe('flight-autopilot');
    expect(FLIGHT_AUTOPILOT_PRESETS.map((p) => p.id)).toEqual([
      'off',
      'low-skim',
      'scenic',
      'horizon',
      'orbit',
      'circuit',
      'orbital-climb',
    ]);
  });

  it('guards Alt+Shift+Equal strictly against bare Equal, Shift+Equal, Ctrl/Meta, repeat, and IME', () => {
    expect(
      shouldToggleFlightAutopilotKey({
        code: FLIGHT_AUTOPILOT_HOTKEY_CODE,
        altKey: true,
        shiftKey: true,
        ctrlKey: false,
        metaKey: false,
      }),
    ).toBe(true);
    expect(
      shouldToggleFlightAutopilotKey({
        code: 'Equal',
        altKey: false,
        shiftKey: false,
        ctrlKey: false,
        metaKey: false,
      }),
    ).toBe(false);
    expect(
      shouldToggleFlightAutopilotKey({
        code: 'Equal',
        altKey: false,
        shiftKey: true,
        ctrlKey: false,
        metaKey: false,
      }),
    ).toBe(false);
    expect(
      shouldToggleFlightAutopilotKey({
        code: 'Equal',
        altKey: true,
        shiftKey: true,
        ctrlKey: true,
        metaKey: false,
      }),
    ).toBe(false);
    expect(
      shouldToggleFlightAutopilotKey({
        code: 'Equal',
        altKey: true,
        shiftKey: true,
        ctrlKey: false,
        metaKey: false,
        repeat: true,
      }),
    ).toBe(false);
    expect(
      shouldToggleFlightAutopilotKey({
        code: 'Equal',
        altKey: true,
        shiftKey: true,
        ctrlKey: false,
        metaKey: false,
        isComposing: true,
      }),
    ).toBe(false);
  });

  it('detects manual WASD/Arrow override keys and pointer-drag threshold accurately', () => {
    for (const code of [
      'KeyW',
      'KeyA',
      'KeyS',
      'KeyD',
      'ArrowUp',
      'ArrowDown',
      'ArrowLeft',
      'ArrowRight',
    ]) {
      expect(
        isAutopilotManualOverrideKey({
          code,
          altKey: false,
          shiftKey: false,
          ctrlKey: false,
          metaKey: false,
        }),
      ).toBe(true);
    }
    expect(
      isAutopilotManualOverrideKey({
        code: 'KeyW',
        altKey: true,
        shiftKey: false,
        ctrlKey: false,
        metaKey: false,
      }),
    ).toBe(false);
    expect(isPointerDragOverThreshold(3, 4)).toBe(false);
    expect(isPointerDragOverThreshold(6, 6)).toBe(true);
  });

  it('climbs over an approaching cliff in Low Skim (35 m) and stays wrap-safe across s = C', () => {
    const spec = makeOpenRingSpec();
    const session = createFlightAutopilotSession();
    engageAutopilotPreset(session, 'low-skim', spec, {
      pos: { ts0: 4094, s: 44, u: 0, h: 45 },
      look: [0, 0],
    });

    // Steep 180 m mesa rising ahead across the s = 0 / C wrap boundary
    const sampler = (ts0: number, s: number) => {
      const sAbs = ts0 * 64 + s;
      return sAbs < 600 || sAbs > spec.circumferenceM - 24 ? 180 : 10;
    };

    let sawCliffAvoid = false;
    for (let i = 0; i < 60; i++) {
      const pose = stepAutopilotSession(session, spec, 0.05, sampler, false);
      expect(pose).not.toBeNull();
      if (session.guidance.cliffAvoidanceActive) sawCliffAvoid = true;
    }

    expect(sawCliffAvoid).toBe(true);
    expect(session.pos.h).toBeGreaterThan(185);
    const wrappedS = absS(session.pos);
    expect(wrappedS).toBeGreaterThanOrEqual(0);
    expect(wrappedS).toBeLessThan(spec.circumferenceM);
  });

  it('executes smooth Orbit Here loiter and enforces O’Neill Option B land-strip guard', () => {
    const oneill = makeOneillBandedSpec();
    expect(supportsLandStripGuard(makeOpenRingSpec())).toBe(false);
    expect(supportsLandStripGuard(oneill)).toBe(true);

    // 1. Orbit Here turns continuously around captured center
    const orbitSession = createFlightAutopilotSession();
    engageAutopilotPreset(orbitSession, 'orbit', oneill, {
      pos: { ts0: 26, s: 44, u: 0, h: 200 },
      look: [0, 0],
    });
    expect(orbitSession.orbitTarget).not.toBeNull();
    const startYaw = orbitSession.yawRad;
    for (let i = 0; i < 40; i++) {
      stepAutopilotSession(orbitSession, oneill, 0.05, () => 0, false);
    }
    expect(Math.abs(orbitSession.yawRad - startYaw)).toBeGreaterThan(0.15);

    // 2. Option B land-strip guard triggers when cruising into a glass window band (p ~ 0.72)
    const stripSession = createFlightAutopilotSession(undefined, true);
    const windowS = oneill.circumferenceM * (0.72 / 3);
    engageAutopilotPreset(stripSession, 'scenic', oneill, {
      pos: { ts0: Math.floor(windowS / 64), s: windowS % 64, u: 0, h: 240 },
      look: [0, 0],
    });
    stepAutopilotSession(stripSession, oneill, 0.05, () => 0, false);
    const telem = buildAutopilotTelemetry(stripSession, oneill);
    expect(telem.supportsLandStrip).toBe(true);
    expect(telem.activeGuards).toContain('Land Strip');
  });

  it('switches to fly mode on engage and yields immediately on manual keys, pointer drag, Escape, ring change, and stop', () => {
    const openSpec = makeOpenRingSpec();
    const oneillSpec = makeOneillBandedSpec();
    const { app, sent, emitRingChange } = makeFakeApp(openSpec);
    const listeners = new Map<string, Set<(ev: unknown) => void>>();
    const win = {
      addEventListener(type: string, fn: (ev: unknown) => void) {
        let set = listeners.get(type);
        if (!set) {
          set = new Set();
          listeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener(type: string, fn: (ev: unknown) => void) {
        listeners.get(type)?.delete(fn);
      },
    } as unknown as Window;

    const fire = (type: string, ev: Record<string, unknown>) => {
      for (const fn of [...(listeners.get(type) ?? [])]) {
        fn({
          preventDefault() {},
          stopPropagation() {},
          ...ev,
        });
      }
    };

    const ctrl = attachFlightAutopilot(app, {
      win,
      doc: undefined,
      autoStartLoop: false,
      sampleHeightM: () => 20,
    });

    // Engage Scenic Cruise -> sends setMode('fly')
    ctrl.setPreset('scenic');
    expect(ctrl.active).toBe(true);
    expect(ctrl.preset).toBe('scenic');
    expect(sent.some((m) => m.type === 'setMode' && m.mode === 'fly')).toBe(true);

    // Stepping sends teleport pose
    const pose = ctrl.step(0.05);
    expect(pose).not.toBeNull();
    expect(sent.some((m) => m.type === 'teleport')).toBe(true);

    // Manual WASD immediately yields
    fire('keydown', {
      code: 'KeyW',
      altKey: false,
      shiftKey: false,
      ctrlKey: false,
      metaKey: false,
    });
    expect(ctrl.active).toBe(false);
    expect(ctrl.preset).toBe('off');

    // Re-engage -> pointer drag >= 8px yields immediately
    ctrl.setPreset('horizon');
    expect(ctrl.active).toBe(true);
    fire('pointerdown', { clientX: 100, clientY: 100, target: null });
    fire('pointermove', { clientX: 103, clientY: 102, target: null });
    expect(ctrl.active).toBe(true);
    fire('pointermove', { clientX: 112, clientY: 102, target: null });
    expect(ctrl.active).toBe(false);

    // Re-engage -> Escape yields immediately when dialog is closed
    ctrl.setPreset('low-skim');
    expect(ctrl.active).toBe(true);
    fire('keydown', {
      code: 'Escape',
      altKey: false,
      shiftKey: false,
      ctrlKey: false,
      metaKey: false,
    });
    expect(ctrl.active).toBe(false);

    // Re-engage -> ring change yields immediately and updates Option B capability
    ctrl.setPreset('orbit');
    expect(ctrl.active).toBe(true);
    emitRingChange(oneillSpec);
    expect(ctrl.active).toBe(false);
    expect(ctrl.telemetry().supportsLandStrip).toBe(true);

    // Idempotent stop detaches every listener
    ctrl.stop();
    ctrl.stop();
    for (const set of listeners.values()) {
      expect(set.size).toBe(0);
    }
  });

  it('resolves 1-click Altitude Presets with strict <= 0.85 * R O’Neill cylinder clamping', () => {
    const openSpec = makeOpenRingSpec();
    const islandThree = makeOneillBandedSpec();
    const compactCylinder: RingSpec = {
      ...islandThree,
      name: 'compact-drum',
      radiusM: 1_200,
    };

    expect(FLIGHT_AUTOPILOT_ALTITUDE_PRESETS.map((p) => p.id)).toEqual([
      'low-180',
      'vista-650',
      'high-1600',
      'axis-072r',
    ]);
    // Open rings show 3 presets (hide cylinder-only Axis 0.72 R); closed cylinders show all 4.
    expect(getVisibleAltitudePresets(openSpec).map((p) => p.id)).toEqual([
      'low-180',
      'vista-650',
      'high-1600',
    ]);
    expect(getVisibleAltitudePresets(islandThree).map((p) => p.id)).toEqual([
      'low-180',
      'vista-650',
      'high-1600',
      'axis-072r',
    ]);

    // Standard open-ring presets
    expect(resolveAutopilotAltitudePresetM('low-180', openSpec)).toBe(180);
    expect(resolveAutopilotAltitudePresetM('vista-650', openSpec)).toBe(650);
    expect(resolveAutopilotAltitudePresetM('high-1600', openSpec)).toBe(1600);

    // Island Three (R = 3,259 m -> 0.72 R = 2,346 m, cap 0.85 R = 2,770 m)
    const axisIslandThree = resolveAutopilotAltitudePresetM('axis-072r', islandThree);
    expect(axisIslandThree).toBe(Math.round(islandThree.radiusM * 0.72));
    expect(axisIslandThree).toBeLessThanOrEqual(
      islandThree.radiusM * FLIGHT_AUTOPILOT_CYLINDER_ALT_CAP_FRAC,
    );

    // Compact cylinder (R = 1,200 m -> 0.85 R = 1,020 m): High 1,600 m MUST clamp strictly <= 0.85 R
    const highCompact = resolveAutopilotAltitudePresetM('high-1600', compactCylinder);
    expect(highCompact).toBe(1020);
    expect(clampAutopilotAltitudeM(5000, compactCylinder)).toBe(1020);

    // Stepping with Axis 0.72 R climbs cleanly and never exceeds 0.85 * R
    const session = createFlightAutopilotSession();
    engageAutopilotPreset(session, 'scenic', compactCylinder, {
      pos: { ts0: 16, s: 0, u: 0, h: 120 },
      look: [0, 0],
    });
    const applied = applyAutopilotAltitudePreset(session, 'axis-072r', compactCylinder);
    expect(applied).toBe(Math.round(compactCylinder.radiusM * 0.72));
    for (let i = 0; i < 300; i++) {
      stepAutopilotSession(session, compactCylinder, 0.1, () => 0, false);
    }
    expect(session.pos.h).toBeGreaterThan(780);
    expect(session.pos.h).toBeLessThanOrEqual(
      compactCylinder.radiusM * FLIGHT_AUTOPILOT_CYLINDER_ALT_CAP_FRAC,
    );
  });

  it('snaps cruise heading cleanly onto all 4 cardinal directions (0° / 90° / 180° / 270°)', () => {
    const openSpec = makeOpenRingSpec();
    expect(FLIGHT_AUTOPILOT_HEADING_SNAPS.map((s) => s.headingDeg)).toEqual([0, 90, 180, 270]);

    const session = createFlightAutopilotSession();
    engageAutopilotPreset(session, 'scenic', openSpec, {
      pos: { ts0: 20, s: 0, u: 0, h: 260 },
      look: [0.4, 0],
    });

    for (const snap of FLIGHT_AUTOPILOT_HEADING_SNAPS) {
      applyAutopilotHeadingSnap(session, snap.id);
      for (let i = 0; i < 80; i++) {
        stepAutopilotSession(session, openSpec, 0.05, () => 0, false);
      }
      const telem = buildAutopilotTelemetry(session, openSpec);
      expect(telem.headingSnapId).toBe(snap.id);
      const diff = Math.abs(((telem.headingDeg - snap.headingDeg + 540) % 360) - 180);
      expect(diff).toBeLessThanOrEqual(2);
    }
  });

  it('normalizes even (bands: 6) and odd (bands: 3) O’Neill Option B strips identically to 3L+3W', () => {
    const even6 = makeOneillBandedSpec();
    const odd3: RingSpec = { ...even6, bands: 3 };
    const openSpec = makeOpenRingSpec();

    expect(resolveOneillBandPairs(openSpec)).toBe(0);
    expect(resolveOneillBandPairs(even6)).toBe(3);
    expect(resolveOneillBandPairs(odd3)).toBe(3);

    // Strip 1 Land (p = 0.25 of pair 1 -> f = 0.25 / 3)
    const landS = even6.circumferenceM * (0.25 / 3);
    const landPos = { ts0: Math.floor(landS / 64), s: landS % 64, u: 0, h: 180 };
    const landEven = resolveOneillStripCorridor(even6, landPos, true, false);
    const landOdd = resolveOneillStripCorridor(odd3, landPos, true, false);
    expect(landEven).toEqual(landOdd);
    expect(landEven.supported).toBe(true);
    expect(landEven.stripKind).toBe('land');
    expect(landEven.stripIndex).toBe(1);
    expect(landEven.stripLabel).toBe('Land Strip 1/3');
    expect(landEven.layoutLabel).toBe('3L+3W');
    expect(landEven.guardStatus).toBe('armed');

    // Strip 2 Glass Window (p = 0.75 of pair 2 -> f = 1.75 / 3)
    const winS = even6.circumferenceM * (1.75 / 3);
    const winPos = { ts0: Math.floor(winS / 64), s: winS % 64, u: 0, h: 180 };
    const winEven = resolveOneillStripCorridor(even6, winPos, true, true);
    const winOdd = resolveOneillStripCorridor(odd3, winPos, true, true);
    expect(winEven).toEqual(winOdd);
    expect(winEven.stripKind).toBe('window');
    expect(winEven.stripIndex).toBe(2);
    expect(winEven.stripLabel).toBe('Glass Window Strip 2/3');
    expect(winEven.guardStatus).toBe('steering');

    // Guard off -> free window flight
    const freeFlight = resolveOneillStripCorridor(even6, winPos, false, false);
    expect(freeFlight.guardStatus).toBe('off');
    expect(freeFlight.guardLabel).toContain('free window flight');

    // Open ring -> unsupported
    const openCorridor = resolveOneillStripCorridor(openSpec, landPos, true, false);
    expect(openCorridor.supported).toBe(false);
    expect(openCorridor.stripKind).toBe('open');
  });

  it('auto-engages fly cruise when clicking an altitude preset or cardinal heading snap from standby', () => {
    const oneill = makeOneillBandedSpec();
    const { app, sent } = makeFakeApp(oneill);
    const ctrl = attachFlightAutopilot(app, {
      doc: undefined,
      win: undefined,
      autoStartLoop: false,
      sampleHeightM: () => 15,
    });

    expect(ctrl.active).toBe(false);
    const targetM = ctrl.setAltitudePreset('vista-650');
    expect(targetM).toBe(650);
    expect(ctrl.active).toBe(true);
    expect(ctrl.altitudePreset).toBe('vista-650');
    expect(sent.some((m) => m.type === 'setMode' && m.mode === 'fly')).toBe(true);

    ctrl.snapHeading('anti-spin');
    expect(ctrl.headingSnap).toBe('anti-spin');
    expect(ctrl.telemetry().targetAglM).toBe(650);

    ctrl.stop();
  });

  it('Flight Autopilot v3 wires #3057 Terrain-Contour AGL Following (80–500 m, <= 0.85 R clamp) and 4-Stop Scenic Circuit across all 20 curated generators + future fallbacks', async () => {
    // 1. All 20 curated circuit profiles map cleanly, and every live @arcward/worldgen generator
    // (including future 22+ additions) builds a valid 4-stop scenic circuit without failing.
    const liveIds = listWorldGenerators().map((g) => g.id);
    expect(liveIds.length).toBeGreaterThanOrEqual(18);
    expect(FLIGHT_AUTOPILOT_CIRCUIT_GENERATORS.length).toBeGreaterThanOrEqual(20);
    const openSpec = makeOpenRingSpec();
    const origin = { ts0: 20, s: 12, u: 0, h: 160 };
    for (const id of new Set([...liveIds, ...FLIGHT_AUTOPILOT_CIRCUIT_GENERATORS])) {
      const plan = buildAutopilotScenicCircuit({ ...openSpec, generator: id }, origin, {
        sampleHeightM: () => 40,
      });
      expect(plan.generatorId).toBe(id);
      expect(plan.waypoints).toHaveLength(4);
    }

    // 2. O'Neill Option B circuit normalizes even (6) & odd (3) bands -> 3L+3W and puts all 4 stops on solid Land Strips <= 0.85 * R.
    const oneillEven = makeOneillBandedSpec();
    const oneillOdd: RingSpec = { ...oneillEven, bands: 3 };
    const tinyCyl: RingSpec = { ...oneillEven, radiusM: 400 }; // 0.85 * 400 = 340 m < 500 m max contour AGL
    expect(clampContourAglM(500, tinyCyl)).toBe(340);
    expect(clampContourAglM(20, openSpec)).toBe(80);
    expect(clampContourAglM(900, openSpec)).toBe(500);
    expect(FLIGHT_AUTOPILOT_CONTOUR_AGL_OPTIONS).toEqual([80, 140, 240, 360, 500]);

    for (const cylSpec of [oneillEven, oneillOdd]) {
      const plan = buildAutopilotScenicCircuit(
        cylSpec,
        { ts0: 26, s: 0, u: 0, h: 120 },
        {
          sampleHeightM: () => 25,
        },
      );
      expect(plan.waypoints).toHaveLength(4);
      for (const wp of plan.waypoints) {
        expect(wp.pos.h).toBeLessThanOrEqual(
          cylSpec.radiusM * FLIGHT_AUTOPILOT_CYLINDER_ALT_CAP_FRAC,
        );
        const corridor = resolveOneillStripCorridor(cylSpec, wp.pos, true, false);
        expect(corridor.stripKind).toBe('land');
      }
    }

    // 3. Stepping terrain-contour following tracks undulating ridges & ocean floor guard cleanly.
    const session = createFlightAutopilotSession();
    engageAutopilotPreset(session, 'scenic', openSpec, { pos: origin, look: [0, 0] });
    session.contourFollow = true;
    session.contourTargetAglM = 140;
    session.contourAglExplicit = true;
    for (let i = 0; i < 40; i++) {
      stepAutopilotSession(
        session,
        openSpec,
        0.1,
        (ts0, s) => Math.max(-20, Math.sin((ts0 * 64 + s) * 0.002) * 180),
        false,
      );
    }
    const contourTelem = buildAutopilotTelemetry(session, openSpec);
    expect(contourTelem.contourFollow).toBe(true);
    expect(contourTelem.contourFollowActive).toBe(true);
    expect(contourTelem.contourBadgeLabel).toBe('Contour · +140 m AGL');
    expect(contourTelem.activeGuards).toContain('Contour AGL');

    // 4. Controller 4-Stop Scenic Circuit, Loop toggle, Contour toggle, and Copy Circuit Link.
    const copied: string[] = [];
    const { app } = makeFakeApp({ ...openSpec, generator: 'cloud-forest-v1' });
    const ctrl = attachFlightAutopilot(app, {
      doc: undefined,
      win: undefined,
      autoStartLoop: false,
      baseHref: 'https://arcward.app/r/tepui?flags=craft',
      pathname: '/r/tepui',
      sampleHeightM: () => 30,
      copyText: (text) => {
        copied.push(text);
      },
    });
    expect(ctrl.contourFollow).toBe(true);
    expect(ctrl.setContourTargetAgl(240)).toBe(240);
    expect(ctrl.contourTargetAglM).toBe(240);
    ctrl.setContourFollow(false);
    expect(ctrl.contourFollow).toBe(false);
    expect(ctrl.telemetry().contourBadgeLabel).toBe('Contour · Off');
    ctrl.setContourFollow(true);

    ctrl.startScenicCircuit();
    expect(ctrl.active).toBe(true);
    expect(ctrl.preset).toBe('circuit');
    expect(ctrl.telemetry().circuit.active).toBe(true);
    expect(ctrl.telemetry().circuit.readoutLabel).toBe('Stop 1/4 · Lap 1');
    ctrl.step(0.05);
    expect(ctrl.telemetry().circuit.distanceToStopM).toBeGreaterThan(0);

    ctrl.setCircuitLoop(false);
    expect(ctrl.circuitLoop).toBe(false);
    expect(ctrl.telemetry().circuit.loop).toBe(false);

    const url = ctrl.getCircuitShareUrl();
    expect(url).not.toBeNull();
    expect(url).toContain('flags=craft%2Cflight-autopilot');
    expect(url).toContain('generator=cloud-forest-v1');
    expect(url).toContain('apMode=circuit');
    expect(url).toContain('apLoop=0');
    expect(url).toContain('apAgl=240');
    expect(await ctrl.copyCircuitLink()).toBe(true);
    expect(copied).toEqual([url]);

    const directUrl = buildAutopilotCircuitShareUrl(openSpec, origin, {
      loop: true,
      contourFollow: true,
      contourTargetAglM: 140,
      stopNumber: 2,
    });
    expect(directUrl).toContain('apStop=2');
    expect(directUrl).toContain('apLoop=1');

    // #5106 CSS hygiene + preserved .aw-fa-host left: 14px; top: 374px;
    expect(FLIGHT_AUTOPILOT_CSS).not.toContain('!important');
    expect(FLIGHT_AUTOPILOT_CSS).toContain('left: 14px;');
    expect(FLIGHT_AUTOPILOT_CSS).toContain('top: 374px;');
    expect(FLIGHT_AUTOPILOT_CSS).toContain('body.aw-clean .aw-fa-host');
    expect(FLIGHT_AUTOPILOT_CSS).toContain('.aw-fa-btn[aria-pressed="true"]:hover');
    expect(FLIGHT_AUTOPILOT_CSS).toContain('.aw-fa-chip:disabled');
    ctrl.stop();
  });

  it('Flight Autopilot v4 climbs to M6 Orbital Handoff (50 km) on open rings, clamps <= 0.85 R on O’Neill cylinders, covers all 22 curated generators, and pairs passively with arcward:craft-flight-envelope', () => {
    const openSpec = makeOpenRingSpec();
    const oneillEven = makeOneillBandedSpec();
    const oneillOdd: RingSpec = { ...oneillEven, bands: 3 };

    // 1. All 22 curated generators including sea-stacks-v1 & limestone-cenotes-v1
    expect(FLIGHT_AUTOPILOT_CIRCUIT_GENERATORS.length).toBeGreaterThanOrEqual(22);
    expect(FLIGHT_AUTOPILOT_CIRCUIT_GENERATORS).toContain('sea-stacks-v1');
    expect(FLIGHT_AUTOPILOT_CIRCUIT_GENERATORS).toContain('limestone-cenotes-v1');

    // 2. Open Ringworld Orbital Climb climbs smoothly from Aero -> RCS -> Orbital Handoff (50 km)
    expect(resolveOrbitalClimbTargetAltM(openSpec)).toBe(FLIGHT_AUTOPILOT_ORBITAL_TARGET_ALT_M);
    const openSession = createFlightAutopilotSession();
    engageAutopilotPreset(openSession, 'orbital-climb', openSpec, {
      pos: { ts0: 20, s: 0, u: 0, h: 400 },
      look: [0, 0],
    });
    let sawAero = false;
    let sawRcs = false;
    let sawHandoff = false;
    for (let i = 0; i < 1200; i++) {
      stepAutopilotSession(openSession, openSpec, 0.1, () => 25, false);
      const st = resolveOrbitalClimbStatus(true, openSession.pos.h, openSpec);
      if (st.phase === 'aero-climb') sawAero = true;
      if (st.phase === 'rcs-transition') sawRcs = true;
      if (st.phase === 'orbital-handoff' && st.handoffReady) sawHandoff = true;
    }
    expect(sawAero).toBe(true);
    expect(sawRcs).toBe(true);
    expect(sawHandoff).toBe(true);
    expect(openSession.pos.h).toBeGreaterThanOrEqual(FLIGHT_AUTOPILOT_ORBITAL_TARGET_ALT_M * 0.96);
    const openTelem = buildAutopilotTelemetry(openSession, openSpec);
    expect(openTelem.orbital.handoffReady).toBe(true);
    expect(openTelem.activeGuards).toContain('Orbital Handoff');

    // 3. O'Neill Option B cylinder (both even 6 and odd 3) strictly clamps <= 0.85 * R, never
    // reports orbital handoff ready, and still fires Land Strip corridor guard over glass windows.
    for (const cyl of [oneillEven, oneillOdd]) {
      const capM = Math.floor(cyl.radiusM * FLIGHT_AUTOPILOT_CYLINDER_ALT_CAP_FRAC);
      expect(resolveOrbitalClimbTargetAltM(cyl)).toBe(capM);
      const cylSession = createFlightAutopilotSession(undefined, true);
      const winS = cyl.circumferenceM * (0.72 / 3);
      engageAutopilotPreset(cylSession, 'orbital-climb', cyl, {
        pos: { ts0: Math.floor(winS / 64), s: winS % 64, u: 0, h: 180 },
        look: [0, 0],
      });
      let sawLandGuard = false;
      for (let i = 0; i < 200; i++) {
        stepAutopilotSession(cylSession, cyl, 0.1, () => 20, false);
        expect(cylSession.pos.h).toBeLessThanOrEqual(capM);
        if (cylSession.guidance.landStripGuardActive) sawLandGuard = true;
      }
      expect(sawLandGuard).toBe(true);
      const cylTelem = buildAutopilotTelemetry(cylSession, cyl);
      expect(cylTelem.orbital.cylinderClamped).toBe(true);
      expect(cylTelem.orbital.handoffReady).toBe(false);
      expect(cylTelem.orbital.phase).toBe('cylinder-ceiling');
      expect(cylTelem.activeGuards).toContain('Axis Ceiling');
    }

    // 4. Passive arcward:craft-flight-envelope sanitizer + WeakSet doc->win deduplication + ring reset
    expect(sanitizeCraftEnvelopeSnapshot(null)).toBeNull();
    expect(sanitizeCraftEnvelopeSnapshot({ regime: 'unknown-regime' })).toBeNull();
    expect(formatCraftRegimeLabel('stratosphere-blend')).toBe('Aero/RCS Blend');
    expect(formatCraftRegimeLabel('orbital-handoff')).toBe('Orbital Handoff');

    const { app, emitRingChange } = makeFakeApp(openSpec);
    const docListeners = new Map<string, Set<(ev: unknown) => void>>();
    const winListeners = new Map<string, Set<(ev: unknown) => void>>();
    const fakeDoc = {
      addEventListener(type: string, fn: (ev: unknown) => void) {
        let s = docListeners.get(type);
        if (!s) {
          s = new Set();
          docListeners.set(type, s);
        }
        s.add(fn);
      },
      removeEventListener(type: string, fn: (ev: unknown) => void) {
        docListeners.get(type)?.delete(fn);
      },
    } as unknown as Document;
    const fakeWin = {
      addEventListener(type: string, fn: (ev: unknown) => void) {
        let s = winListeners.get(type);
        if (!s) {
          s = new Set();
          winListeners.set(type, s);
        }
        s.add(fn);
      },
      removeEventListener(type: string, fn: (ev: unknown) => void) {
        winListeners.get(type)?.delete(fn);
      },
    } as unknown as Window;

    const ctrl = attachFlightAutopilot(app, {
      doc: fakeDoc,
      win: fakeWin,
      autoStartLoop: false,
      sampleHeightM: () => 20,
    });
    ctrl.startOrbitalClimb();
    expect(ctrl.preset).toBe('orbital-climb');

    // Same Event object bubbling doc -> win is handled cleanly without throwing or duplicating.
    const sharedEv = {
      detail: {
        regime: 'exosphere-rcs',
        altitudeM: 34_200,
        aeroAuthority: 0.08,
        rcsAuthority: 0.92,
        localGravityG: 0.97,
        orbitalHandoffReady: false,
        isOneillCylinder: false,
        ceilingExceeded: false,
        overOptionBWindow: false,
        landingSafe: true,
        landingWarning: null,
      },
    };
    for (const fn of [...(docListeners.get(FLIGHT_AUTOPILOT_CRAFT_ENVELOPE_EVENT) ?? [])]) {
      fn(sharedEv);
    }
    for (const fn of [...(winListeners.get(FLIGHT_AUTOPILOT_CRAFT_ENVELOPE_EVENT) ?? [])]) {
      fn(sharedEv);
    }
    expect(ctrl.craftEnvelope?.regime).toBe('exosphere-rcs');
    expect(ctrl.craftEnvelope?.rcsAuthority).toBeCloseTo(0.92, 6);

    // IME keyCode 229 Escape is ignored cleanly
    for (const fn of [...(winListeners.get('keydown') ?? [])]) {
      fn({ code: 'Escape', keyCode: 229, preventDefault() {}, stopPropagation() {} });
    }
    expect(ctrl.active).toBe(true);

    // Ring change resets passive craftEnvelope snapshot
    emitRingChange(oneillEven);
    expect(ctrl.craftEnvelope).toBeNull();

    // stop() detaches both doc and win listeners cleanly
    ctrl.stop();
    expect(docListeners.get(FLIGHT_AUTOPILOT_CRAFT_ENVELOPE_EVENT)?.size ?? 0).toBe(0);
    expect(winListeners.get(FLIGHT_AUTOPILOT_CRAFT_ENVELOPE_EVENT)?.size ?? 0).toBe(0);
  });

  it('Flight Autopilot v6 delivers 26/26 live generator parity (+ 27+ fallback), defaulted Option B 3L+3W guard, lookahead terrain-clearance floor, and Clean View / forced-colors hygiene', () => {
    // 1. All 26 live worldgen generators resolve to curated autopilot defaults & circuits.
    const liveGens = listWorldGenerators();
    expect(liveGens.length).toBeGreaterThanOrEqual(26);
    expect(FLIGHT_AUTOPILOT_CIRCUIT_GENERATORS.length).toBe(27);
    for (const g of liveGens) {
      expect(hasCuratedAutopilotGenerator(g.id)).toBe(true);
      const defs = resolveAutopilotGeneratorDefaults({ generator: g.id });
      expect(defs.curated).toBe(true);
      expect(defs.defaultAglM).toBeGreaterThanOrEqual(100);
      expect(defs.speedMps).toBeGreaterThanOrEqual(70);
    }
    for (const id of [
      'mangrove-deltas-v1',
      'obsidian-steppes-v1',
      'bioluminescent-fjords-v1',
      'redwood-calderas-v1',
    ]) {
      expect(FLIGHT_AUTOPILOT_CIRCUIT_GENERATORS).toContain(id);
    }
    const futureDefs = resolveAutopilotGeneratorDefaults({ generator: 'aurora-glaciers-v1' });
    expect(futureDefs.curated).toBe(false);
    expect(futureDefs.title).toBe('Aurora Glaciers Scenic Circuit');

    // 2. Defaulted oneill-banded-v1 (omitted bands) normalizes to 3 pairs (3L+3W) and activates Land-Strip guard.
    const baseCyl = makeOneillBandedSpec();
    const defaultedBanded: RingSpec = {
      ...baseCyl,
      generator: 'oneill-banded-v1',
      bands: undefined as unknown as number,
    };
    const explicitOptionA: RingSpec = { ...baseCyl, generator: 'oneill-habitat-v1', bands: 1 };
    expect(resolveOneillBandPairs(defaultedBanded)).toBe(3);
    expect(supportsLandStripGuard(defaultedBanded)).toBe(true);
    expect(resolveOneillBandPairs(explicitOptionA)).toBe(0);
    expect(supportsLandStripGuard(explicitOptionA)).toBe(false);

    const winS = defaultedBanded.circumferenceM * (0.72 / 3);
    const corridor = resolveOneillStripCorridor(
      defaultedBanded,
      { ts0: Math.floor(winS / 64), s: winS % 64, u: 0, h: 180 },
      true,
      true,
    );
    expect(corridor.supported).toBe(true);
    expect(corridor.bandPairs).toBe(3);
    expect(corridor.stripKind).toBe('window');
    expect(corridor.layoutLabel).toBe('3L+3W');

    // 3. Lookahead terrain-clearance floor keeps aircraft >= peakGroundH + 18 m above steep ridges & water.
    const openSpec = makeOpenRingSpec();
    const session = createFlightAutopilotSession();
    engageAutopilotPreset(session, 'low-skim', openSpec, {
      pos: { ts0: 10, s: 0, u: 0, h: 35 },
      look: [0, 0],
    });
    const cliffAhead: (ts0: number, s: number, u: number) => number = (ts0, s) => {
      const dist = ts0 * 64 + s - 640;
      return dist > 40 ? 220 : 12;
    };
    const pose = stepAutopilotSession(session, openSpec, 0.1, cliffAhead, false);
    expect(pose).not.toBeNull();
    expect(pose?.pos.h).toBeGreaterThanOrEqual(220 + FLIGHT_AUTOPILOT_MIN_CLEARANCE_M);

    // 4. Clean View helper & CSS hygiene (4 selectors, zero !important, forced-colors :hover:not(:disabled) & opacity: 1).
    expect(isFlightAutopilotCleanViewActive(undefined)).toBe(false);
    expect(FLIGHT_AUTOPILOT_CSS).not.toMatch(/!important/i);
    expect(FLIGHT_AUTOPILOT_CSS).toContain('.aw-ui.aw-clean .aw-fa-host');
    expect(FLIGHT_AUTOPILOT_CSS).toContain('body.aw-clean dialog.aw-fa-dialog');
    expect(FLIGHT_AUTOPILOT_CSS).toContain('forced-color-adjust: auto');
    expect(FLIGHT_AUTOPILOT_CSS).toContain('.aw-fa-btn:hover:not(:disabled)');
    expect(FLIGHT_AUTOPILOT_CSS).toContain('.aw-fa-btn[aria-pressed="true"]:hover:not(:disabled)');
    expect(FLIGHT_AUTOPILOT_CSS).toContain('opacity: 1');
    expect(FLIGHT_AUTOPILOT_CSS).toContain('color: inherit');
  });

  it('guards capture Escape (editable, modifiers, Clean View, aria-modal), syncs dialog close, skips Clean View focus, ignores padding clicks, and covers forced-colors (#2890, #3023)', () => {
    expect(FLIGHT_AUTOPILOT_CSS).not.toContain('!important');
    const forcedIdx = FLIGHT_AUTOPILOT_CSS.indexOf('@media (forced-colors: active)');
    expect(forcedIdx).toBeGreaterThan(-1);
    const forcedCss = FLIGHT_AUTOPILOT_CSS.slice(forcedIdx);
    for (const sel of [
      '.aw-fa-kbd',
      '.aw-fa-sub',
      '.aw-fa-btn-desc',
      '.aw-fa-btn[aria-pressed="true"] .aw-fa-btn-desc',
      '.aw-fa-hint',
      '.aw-fa-status',
      '.aw-fa-guard-text[data-guard-state="steering"]',
      '.aw-fa-strip-badge[data-strip-kind="window"]',
      '.aw-fa-copy-btn:focus-visible',
      'Highlight',
      'HighlightText',
      'ButtonFace',
      'ButtonText',
    ]) {
      expect(forcedCss).toContain(sel);
    }

    type Listener = (ev: unknown) => void;
    const makeFakeEl = (tag: string) => {
      const attrs = new Map<string, string>();
      const listeners = new Map<string, Set<Listener>>();
      let focusCount = 0;
      const el = {
        tagName: tag.toUpperCase(),
        className: '',
        textContent: '',
        hidden: false,
        open: false,
        dataset: {} as Record<string, string>,
        style: {} as Record<string, string>,
        children: [] as unknown[],
        get focusCalls() {
          return focusCount;
        },
        setAttribute(k: string, v: string) {
          attrs.set(k, v);
        },
        getAttribute(k: string) {
          return attrs.get(k) ?? null;
        },
        removeAttribute(k: string) {
          attrs.delete(k);
        },
        addEventListener(type: string, fn: Listener) {
          let s = listeners.get(type);
          if (!s) {
            s = new Set();
            listeners.set(type, s);
          }
          s.add(fn);
        },
        removeEventListener(type: string, fn: Listener) {
          listeners.get(type)?.delete(fn);
        },
        dispatch(type: string, ev: unknown = {}) {
          for (const fn of [...(listeners.get(type) ?? [])]) fn(ev);
        },
        append(...nodes: unknown[]) {
          el.children.push(...nodes);
        },
        appendChild(node: unknown) {
          el.children.push(node);
          return node;
        },
        remove() {},
        contains(target: unknown) {
          return target === el;
        },
        focus() {
          focusCount++;
        },
        showModal() {
          el.open = true;
        },
        close() {
          el.open = false;
        },
        getBoundingClientRect() {
          return { left: 100, top: 100, right: 600, bottom: 500, width: 500, height: 400 };
        },
      };
      return el;
    };

    type FakeEl = ReturnType<typeof makeFakeEl>;
    const cleanTokens = new Set<string>();
    let externalAriaModal = false;
    const domRefs: { dialog: FakeEl | null; pill: FakeEl | null } = { dialog: null, pill: null };
    const docListeners = new Map<string, Set<Listener>>();
    const winListeners = new Map<string, Set<Listener>>();
    const bodyEl = makeFakeEl('body');
    const headEl = makeFakeEl('head');

    const fakeDoc = {
      head: headEl,
      body: bodyEl,
      activeElement: null as unknown,
      documentElement: {
        classList: {
          contains: (tok: string) => cleanTokens.has(tok),
        },
      },
      createElement(tag: string) {
        const el = makeFakeEl(tag);
        if (tag === 'dialog') domRefs.dialog = el;
        if (tag === 'button' && !domRefs.pill) domRefs.pill = el;
        return el;
      },
      getElementById: () => null,
      querySelector(sel: string) {
        if (sel.includes('[aria-modal="true"]') && externalAriaModal) return {};
        return null;
      },
      querySelectorAll(sel: string) {
        const out: unknown[] = [];
        if (sel.includes('dialog[open]') && domRefs.dialog?.open) out.push(domRefs.dialog);
        if (sel.includes('[aria-modal="true"]') && externalAriaModal) out.push({});
        return out;
      },
      addEventListener(type: string, fn: Listener) {
        let s = docListeners.get(type);
        if (!s) {
          s = new Set();
          docListeners.set(type, s);
        }
        s.add(fn);
      },
      removeEventListener(type: string, fn: Listener) {
        docListeners.get(type)?.delete(fn);
      },
    } as unknown as Document;

    const fakeWin = {
      addEventListener(type: string, fn: Listener) {
        let s = winListeners.get(type);
        if (!s) {
          s = new Set();
          winListeners.set(type, s);
        }
        s.add(fn);
      },
      removeEventListener(type: string, fn: Listener) {
        winListeners.get(type)?.delete(fn);
      },
    } as unknown as Window;

    const { app } = makeFakeApp(makeOpenRingSpec());
    const ctrl = attachFlightAutopilot(app, {
      doc: fakeDoc,
      win: fakeWin,
      autoStartLoop: false,
      sampleHeightM: () => 20,
    });

    const fireWinKey = (ev: Record<string, unknown>) => {
      let prevented = false;
      let stoppedProp = false;
      const fullEv = {
        ...ev,
        defaultPrevented: Boolean(ev.defaultPrevented),
        preventDefault() {
          prevented = true;
        },
        stopPropagation() {
          stoppedProp = true;
        },
      };
      for (const fn of [...(winListeners.get('keydown') ?? [])]) fn(fullEv);
      return { prevented, stoppedProp };
    };

    ctrl.setPreset('scenic');
    ctrl.setOpen(true);
    expect(ctrl.open).toBe(true);
    expect(domRefs.dialog).not.toBeNull();
    expect(domRefs.pill).not.toBeNull();

    // 1. Clicking inside dialog's padding box (e.target === dialogEl, inside getBoundingClientRect) MUST NOT close modal
    domRefs.dialog?.dispatch('click', { target: domRefs.dialog, clientX: 108, clientY: 108 });
    expect(ctrl.open).toBe(true);

    // 2. Clicking outside dialog's rect (backdrop) closes modal and returns focus when Clean View is inactive
    const focusBeforeClose = domRefs.pill?.focusCalls ?? 0;
    domRefs.dialog?.dispatch('click', { target: domRefs.dialog, clientX: 20, clientY: 20 });
    expect(ctrl.open).toBe(false);
    expect(domRefs.pill?.focusCalls).toBe(focusBeforeClose + 1);

    // 3. Native <dialog> 'close' event resyncs open + aria-expanded, and Clean View blocks pill focus theft
    ctrl.setOpen(true);
    expect(ctrl.open).toBe(true);
    cleanTokens.add('aw-clean');
    domRefs.dialog?.dispatch('close', {});
    expect(ctrl.open).toBe(false);
    expect(domRefs.pill?.getAttribute('aria-expanded')).toBe('false');
    expect(domRefs.pill?.focusCalls).toBe(focusBeforeClose + 1);

    // 4. Clean View blocks Escape disengage when dialog is closed
    expect(ctrl.active).toBe(true);
    const cleanEsc = fireWinKey({ key: 'Escape', code: 'Escape' });
    expect(cleanEsc.prevented).toBe(false);
    expect(ctrl.active).toBe(true);
    cleanTokens.delete('aw-clean');

    // 5. Editable target, modifier keys, repeat, defaultPrevented, and external [aria-modal="true"] do not trigger Escape
    const editableEsc = fireWinKey({
      key: 'Escape',
      code: 'Escape',
      target: { tagName: 'INPUT', type: 'text' },
    });
    expect(editableEsc.prevented).toBe(false);
    expect(ctrl.active).toBe(true);

    const modEsc = fireWinKey({ key: 'Escape', code: 'Escape', ctrlKey: true });
    expect(modEsc.prevented).toBe(false);
    expect(ctrl.active).toBe(true);

    externalAriaModal = true;
    const modalEsc = fireWinKey({ key: 'Escape', code: 'Escape' });
    expect(modalEsc.prevented).toBe(false);
    expect(ctrl.active).toBe(true);
    externalAriaModal = false;

    // 6. Clean unmodified Escape outside modals/inputs disengages active cruise
    const realEsc = fireWinKey({ key: 'Escape', code: 'Escape' });
    expect(realEsc.prevented).toBe(true);
    expect(realEsc.stoppedProp).toBe(true);
    expect(ctrl.active).toBe(false);

    ctrl.stop();
  });

  it('guards prototype generator keys, extreme ts0 = 1e305 wrap, non-http(s) share URLs, prototype craft envelopes, throwing height samplers & 5-selector Clean View', () => {
    // 1. Prototype-key safety on generator profiles (no Object.prototype.toString crash!)
    for (const badGen of ['toString', 'constructor', '__proto__']) {
      const defaults = resolveAutopilotGeneratorDefaults({ generator: badGen });
      expect(defaults.curated).toBe(false);
      expect(defaults.defaultAglM).toBe(180);
      expect(defaults.speedMps).toBe(88);

      const circuit = buildAutopilotScenicCircuit(
        { ...makeOpenRingSpec(), generator: badGen },
        { ts0: 0, s: 100, u: 0, h: 120 },
      );
      expect(circuit.waypoints).toHaveLength(4);
      expect(circuit.waypoints[0]?.label).toBe('Origin Leg');

      const sess = createFlightAutopilotSession();
      const tel = buildAutopilotTelemetry(sess, { ...makeOpenRingSpec(), generator: badGen });
      expect(tel.circuit.title).toBe('4-Stop Scenic Circuit');
    }

    // 2. Extreme ts0 = 1e305 overflow safety on Option B corridor, circuit, orbit & step
    const oneill = makeOneillBandedSpec();
    const hugePos = { ts0: 1e305, s: 120, u: 0, h: 180 };
    const corridor = resolveOneillStripCorridor(oneill, hugePos, true, false);
    expect(corridor.stripLabel).not.toContain('NaN');
    expect(corridor.stripIndex).toBeGreaterThanOrEqual(1);
    expect(corridor.stripIndex).toBeLessThanOrEqual(3);

    const hugeCircuit = buildAutopilotScenicCircuit(oneill, hugePos);
    expect(hugeCircuit.waypoints).toHaveLength(4);
    for (const wp of hugeCircuit.waypoints) {
      expect(Number.isFinite(wp.pos.ts0)).toBe(true);
      expect(Number.isFinite(wp.pos.s)).toBe(true);
    }

    // 3. Throwing sampleHeightM during stepAutopilotSession is isolated cleanly
    const sess = createFlightAutopilotSession({ pos: hugePos, look: [0, 0] });
    engageAutopilotPreset(sess, 'scenic', oneill, { pos: hugePos, look: [0, 0] });
    const pose = stepAutopilotSession(sess, oneill, 0.05, () => {
      throw new Error('height sampler offline');
    });
    expect(pose).not.toBeNull();
    expect(Number.isFinite(pose?.pos.ts0)).toBe(true);
    expect(Number.isFinite(pose?.pos.h)).toBe(true);

    // 4. buildAutopilotCircuitShareUrl rejects javascript:/file: origins, blocks //evil path, preserves /w/ & finite coords
    const jsUrl = buildAutopilotCircuitShareUrl(
      oneill,
      { ts0: 1e305, s: 120, u: Number.NaN, h: Number.NaN },
      { baseHref: 'javascript:alert(1)', pathname: '//evil.example/steal' },
    );
    expect(jsUrl.startsWith('https://arcward.app/r/')).toBe(true);
    expect(jsUrl).not.toContain('Infinity');
    expect(jsUrl).not.toContain('NaN');

    const sharedWorldUrl = buildAutopilotCircuitShareUrl(
      oneill,
      { ts0: 10, s: 20, u: 30, h: 200 },
      { baseHref: 'https://arcward.app/w/alpha-world', pathname: '/w/alpha-world' },
    );
    expect(sharedWorldUrl.startsWith('https://arcward.app/w/alpha-world?')).toBe(true);

    // 5. sanitizeCraftEnvelopeSnapshot rejects arrays & prototype-inherited fields
    expect(sanitizeCraftEnvelopeSnapshot(['orbital-handoff'])).toBeNull();
    const protoEnv = Object.create({
      regime: 'orbital-handoff',
      orbitalHandoffReady: true,
      altitudeM: 50_000,
    });
    expect(sanitizeCraftEnvelopeSnapshot(protoEnv)).toBeNull();

    // 6. CSS hygiene: box-sizing: border-box, overscroll-behavior: contain, 100dvh, 5th Clean View selector, captions/toast yields
    expect(FLIGHT_AUTOPILOT_CSS).not.toContain('!important');
    expect(FLIGHT_AUTOPILOT_CSS).toContain('box-sizing: border-box;');
    expect(FLIGHT_AUTOPILOT_CSS).toContain('overscroll-behavior: contain;');
    expect(FLIGHT_AUTOPILOT_CSS).toContain('.aw-clean dialog.aw-fa-dialog');
    expect(FLIGHT_AUTOPILOT_CSS).toContain('.aw-p-audio-captions:not([hidden])');
    expect(FLIGHT_AUTOPILOT_CSS).toContain('.aw-toast.aw-show');
  });

  it('limits vertical acceleration and keeps horizon pitch calm over bumpy terrain (#7182)', () => {
    const spec = makeOpenRingSpec();
    const session = createFlightAutopilotSession();
    engageAutopilotPreset(session, 'scenic', spec, {
      pos: { ts0: 10, s: 0, u: 0, h: 300 },
      look: [0, -0.05],
    });

    const bumpy = (ts0: number, s: number) =>
      60 + 25 * Math.sin(((ts0 * 64 + s) * Math.PI * 2) / 220);
    const dt = 0.05;
    let prevVz = session.verticalSpeedMps;
    let maxVertAccel = 0;
    let minPitch = Number.POSITIVE_INFINITY;
    let maxPitch = Number.NEGATIVE_INFINITY;
    let minH = Number.POSITIVE_INFINITY;
    let maxH = Number.NEGATIVE_INFINITY;

    for (let i = 0; i < 320; i++) {
      const pose = stepAutopilotSession(session, spec, dt, bumpy, false);
      expect(pose).not.toBeNull();
      const accel = Math.abs(session.verticalSpeedMps - prevVz) / dt;
      if (accel > maxVertAccel) maxVertAccel = accel;
      prevVz = session.verticalSpeedMps;
      if (i >= 120 && pose) {
        if (pose.look[1] < minPitch) minPitch = pose.look[1];
        if (pose.look[1] > maxPitch) maxPitch = pose.look[1];
        if (pose.pos.h < minH) minH = pose.pos.h;
        if (pose.pos.h > maxH) maxH = pose.pos.h;
      }
    }

    expect(maxVertAccel).toBeLessThanOrEqual(12.01);
    expect(maxPitch - minPitch).toBeLessThan(0.05);
    expect(maxH - minH).toBeLessThan(8);
  });
});
