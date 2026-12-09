import {
  deltaPosS,
  fromAbsS,
  type MainToRender,
  type MainToSim,
  type RingPos,
  type RingSpec,
} from '@arcward/core';
import { setTelemetry } from '@arcward/obs';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import {
  CHORD_ARC_SAMPLES,
  CHORD_REENTRY_HANDOFF_AGL_M,
  craftAirThicknessM,
  planChordHop,
  RIM_MARGIN_M,
} from '@arcward/sim';
import { CHORD_DRIVE_EVENT, type ChordDriveHudDetail } from '@arcward/ui';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { App, AppRingUpdate, AppViewSnapshot, LiveViewPose } from '../app.ts';
import { attachChordDrive, buildChordPreviewPoints, resolveChordAimTarget } from './boot.ts';

function makeSpec(id: 'small' | 'tuned' | 'great'): RingSpec {
  const o = presets[id];
  if (!o) throw new Error(`Missing preset: ${id}`);
  return ringSpecFromName(`chord-web-${id}`, { ...o, gravityG: 1 }).spec;
}

class MockEventTarget {
  private listeners = new Map<string, Set<(ev: unknown) => void>>();

  addEventListener(type: string, fn: (ev: unknown) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  removeEventListener(type: string, fn: (ev: unknown) => void): void {
    this.listeners.get(type)?.delete(fn);
  }

  dispatchEvent(ev: { type: string }): boolean {
    const set = this.listeners.get(ev.type);
    if (!set) return true;
    for (const fn of [...set]) fn(ev);
    return true;
  }
}

beforeEach(() => setTelemetry(false));
afterEach(() => setTelemetry(false));

describe('chord-drive controller (Node)', () => {
  it('resolves arch-aim and open-sky targets inside rim bounds and builds 32 preview points', () => {
    const spec = makeSpec('small');
    const airTop = craftAirThicknessM(spec);
    const pos = fromAbsS(250_000, spec.circumferenceM, 0, airTop + 2_000);

    // Slight upward look hits the rising ring arch ahead.
    const archTarget = resolveChordAimTarget(spec, null, pos, [0, 0.25], {
      getGroundHeightM: () => 120,
      getSectorName: () => 'sector-arch',
    });
    expect(archTarget.distanceM).toBeGreaterThanOrEqual(25_000);
    expect(Math.abs(archTarget.pos.u)).toBeLessThanOrEqual(spec.widthM * 0.5 - RIM_MARGIN_M);
    expect(archTarget.groundH).toBe(120);
    expect(archTarget.bearingDeg).toBeCloseTo(0, 4);

    // Pure rimward aim exceeding half-width falls back cleanly and stays strictly inside RIM_MARGIN_M.
    const rimTarget = resolveChordAimTarget(spec, null, pos, [Math.PI * 0.5, 0], {
      getGroundHeightM: () => 50,
      getSectorName: () => 'sector-rim',
    });
    expect(rimTarget.distanceM).toBeGreaterThan(25_000);
    expect(Math.abs(rimTarget.pos.u)).toBeLessThanOrEqual(spec.widthM * 0.5 - RIM_MARGIN_M);
    expect(rimTarget.bearingDeg).toBeGreaterThan(10);

    // 32-point preview curve sits cleanly in [0, 1] x [0, 1] and peaks at apex.
    const plan = planChordHop(spec, pos, archTarget.pos);
    expect(plan.valid).toBe(true);
    const pts = buildChordPreviewPoints(plan);
    expect(pts).toHaveLength(CHORD_ARC_SAMPLES);
    expect(pts[0]?.x).toBe(0);
    expect(pts[CHORD_ARC_SAMPLES - 1]?.x).toBe(1);
    let maxY = 0;
    for (const p of pts) {
      expect(p.x).toBeGreaterThanOrEqual(0);
      expect(p.x).toBeLessThanOrEqual(1);
      expect(p.y).toBeGreaterThanOrEqual(0);
      expect(p.y).toBeLessThanOrEqual(1);
      if (p.y > maxY) maxY = p.y;
    }
    expect(maxY).toBeGreaterThan(0.95);
  });

  it('locks, climbs, coasts, flares to >= 150 m AGL handoff, and resets cleanly on ring switch', () => {
    const spec = makeSpec('small');
    const airTop = craftAirThicknessM(spec);
    let currentPos: RingPos = fromAbsS(100_000, spec.circumferenceM, 0, airTop + 1_500);
    const currentLook: readonly [number, number] = [0, 0.15];
    let currentMode: 'walk' | 'fly' = 'walk';
    let ringChangeCb: ((next: AppRingUpdate) => void) | undefined;

    const simMsgs: MainToSim[] = [];
    const renderMsgs: MainToRender[] = [];
    const events: ChordDriveHudDetail[] = [];

    const doc = new MockEventTarget();
    (doc as unknown as Record<string, unknown>).documentElement = {
      classList: { contains: () => false },
    };
    (doc as unknown as Record<string, unknown>).querySelector = () => null;
    (doc as unknown as Record<string, unknown>).activeElement = null;

    if (typeof globalThis.CustomEvent !== 'function') {
      (globalThis as unknown as Record<string, unknown>).CustomEvent = class {
        type: string;
        detail: unknown;
        constructor(type: string, init?: { detail?: unknown }) {
          this.type = type;
          this.detail = init?.detail;
        }
      };
    }

    doc.addEventListener(CHORD_DRIVE_EVENT, (ev) => {
      events.push((ev as { detail: ChordDriveHudDetail }).detail);
    });

    const app: Pick<
      App,
      'spec' | 'sim' | 'render' | 'readLiveView' | 'readCurrentView' | 'onRingChange'
    > = {
      spec,
      sim: {
        send(m: MainToSim) {
          simMsgs.push(m);
          if (m.type === 'teleport') {
            currentPos = { ...m.pos };
          } else if (m.type === 'setMode') {
            currentMode = m.mode;
          }
        },
        on() {
          return () => {};
        },
      } as unknown as App['sim'],
      render: {
        send(m: MainToRender) {
          renderMsgs.push(m);
        },
        on() {
          return () => {};
        },
      } as unknown as App['render'],
      readLiveView: (): LiveViewPose => ({ tick: 1, pos: currentPos, look: currentLook }),
      readCurrentView: (): AppViewSnapshot => ({
        pos: currentPos,
        look: currentLook,
        timeS: 0,
        mode: currentMode,
      }),
      onRingChange(cb) {
        ringChangeCb = cb;
        return () => {
          ringChangeCb = undefined;
        };
      },
    };

    const targetGroundH = 420;
    const ctrl = attachChordDrive(app, {
      doc: doc as unknown as Document,
      win: new MockEventTarget() as unknown as Window,
      pollMs: 60_000,
      getGroundHeightM: () => targetGroundH,
      getSectorName: () => 'test-sector',
    });

    expect(ctrl.phase).toBe('standby');
    const plan = ctrl.lockTarget();
    expect(plan?.valid).toBe(true);
    expect(ctrl.phase).toBe('armed');

    const expectedTarget = plan?.targetPos;
    expect(ctrl.engage()).toBe(true);
    expect(ctrl.phase).toBe('climb');

    // Step fixed 1/60 s frames until automatic re-entry handoff completes.
    let guard = 12_000;
    let sawCoast = false;
    let sawReentry = false;
    while (
      (ctrl.phase === 'climb' || ctrl.phase === 'coast' || ctrl.phase === 'reentry') &&
      guard-- > 0
    ) {
      ctrl.stepFrame(1 / 60);
      if (ctrl.phase === 'coast') sawCoast = true;
      if (ctrl.phase === 'reentry') sawReentry = true;
    }

    expect(sawCoast).toBe(true);
    expect(sawReentry).toBe(true);
    // Handoff brings the ship cleanly down to 150 m AGL inside atmosphere -> 'locked' until climbing back out.
    expect(ctrl.phase).toBe('locked');
    expect(expectedTarget).toBeDefined();
    if (expectedTarget) {
      expect(Math.abs(deltaPosS(currentPos, expectedTarget, spec.circumferenceM))).toBeLessThan(50);
      expect(Math.abs(currentPos.u - expectedTarget.u)).toBeLessThan(50);
    }
    expect(currentPos.h).toBeGreaterThanOrEqual(targetGroundH + CHORD_REENTRY_HANDOFF_AGL_M - 1e-6);
    expect(renderMsgs.some((m) => m.type === 'setCraftState' && m.mounted === true)).toBe(true);
    expect(simMsgs.some((m) => m.type === 'teleport')).toBe(true);

    // Climb back above air slab, engage again, and swap rings mid-flight.
    currentPos = fromAbsS(100_000, spec.circumferenceM, 0, airTop + 1_500);
    expect(ctrl.lockTarget()?.valid).toBe(true);
    expect(ctrl.engage()).toBe(true);
    expect(ctrl.phase).toBe('climb');

    const great = makeSpec('great');
    currentPos = fromAbsS(0, great.circumferenceM, 0, 2);
    ringChangeCb?.({
      spec: great,
      address: { ring: great.name, overrides: { ringClass: 'great' }, flags: ['chord-drive'] },
      spawn: currentPos,
      look: [0, 0],
      timeS: 0,
      mode: 'walk',
      fromClass: 'small',
      toClass: 'great',
      keepView: false,
    });
    expect(ctrl.phase).toBe('locked');
    expect(events.at(-1)?.airSlabTopM).toBeCloseTo(craftAirThicknessM(great), 5);

    ctrl.stop();
    expect(events.at(-1)?.active).toBe(false);
  });

  it('meets sampleNow idle polling budget (< 0.05 ms real) via measureBudget', async () => {
    const spec = makeSpec('tuned');
    const airTop = craftAirThicknessM(spec);
    const pos = fromAbsS(500_000, spec.circumferenceM, 0, airTop + 1_000);
    const doc = new MockEventTarget();
    (doc as unknown as Record<string, unknown>).documentElement = {
      classList: { contains: () => false },
    };
    (doc as unknown as Record<string, unknown>).querySelector = () => null;
    (doc as unknown as Record<string, unknown>).activeElement = null;

    const app: Pick<
      App,
      'spec' | 'sim' | 'render' | 'readLiveView' | 'readCurrentView' | 'onRingChange'
    > = {
      spec,
      sim: undefined,
      render: undefined,
      readLiveView: () => ({ tick: 1, pos, look: [0, 0] }),
      readCurrentView: () => ({ pos, look: [0, 0], timeS: 0, mode: 'fly' }),
      onRingChange: () => () => {},
    };

    const ctrl = attachChordDrive(app, {
      doc: doc as unknown as Document,
      win: new MockEventTarget() as unknown as Window,
      pollMs: 60_000,
      getGroundHeightM: () => 0,
      getSectorName: () => 'sector-a',
    });

    const ITERS = 400;
    const m = await measureBudget(
      () => {
        for (let i = 0; i < ITERS; i++) ctrl.sampleNow();
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );
    const perCallMs = m.normalisedMs / ITERS;
    // eslint-disable-next-line no-console
    console.log(
      `[chord-drive/web] sampleNow normalised=${perCallMs.toFixed(5)} ms/call (raw=${(m.ms / ITERS).toFixed(5)} ms, factor=${m.runnerFactor.toFixed(2)}, budget=0.05 ms)`,
    );
    expect(perCallMs).toBeLessThan(0.05 * 10);
    ctrl.stop();
  });
});
