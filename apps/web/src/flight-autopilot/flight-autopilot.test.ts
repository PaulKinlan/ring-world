// Deterministic unit & integration tests for `?flags=flight-autopilot` (#331, #2219).
import { absS, type RingSpec } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import flightAutopilotFlag, { FLIGHT_AUTOPILOT_FLAG } from '../flags/flight-autopilot.ts';
import { attachFlightAutopilot } from './boot.ts';
import {
  buildAutopilotTelemetry,
  createFlightAutopilotSession,
  engageAutopilotPreset,
  FLIGHT_AUTOPILOT_HOTKEY_CODE,
  FLIGHT_AUTOPILOT_PRESETS,
  isAutopilotManualOverrideKey,
  isPointerDragOverThreshold,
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
  it('registers thin cold-boot-safe flag metadata and exposes all 5 expected presets', () => {
    expect(flightAutopilotFlag.name).toBe('flight-autopilot');
    expect(FLIGHT_AUTOPILOT_PRESETS.map((p) => p.id)).toEqual([
      'off',
      'low-skim',
      'scenic',
      'horizon',
      'orbit',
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
});
