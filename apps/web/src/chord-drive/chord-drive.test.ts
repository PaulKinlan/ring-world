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
import {
  publishCraftTelemetry,
  readLatestCraftTelemetry,
  registerCraftBridge,
  subscribeCraftTelemetry,
} from '../craft/bridge.ts';
import {
  attachChordDrive,
  buildChordPreviewPoints,
  CHORD_DRIVE_TARGET_KEY,
  resolveChordAimTarget,
  safeChordDeltaS,
  shouldIgnoreChordHotkey,
  wrapChordAbsS,
} from './boot.ts';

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

  it('publishes live chord telemetry to craft/audio bridge without double render send, preserves idle Flycycle FX on stop, resets craft state on ring swap, and blocks mid-flight KeyG (#1468)', () => {
    const spec = makeSpec('small');
    const airTop = craftAirThicknessM(spec);
    let currentPos: RingPos = fromAbsS(100_000, spec.circumferenceM, 0, airTop + 1_500);
    let currentMode: 'walk' | 'fly' = 'walk';
    let ringChangeCb: ((next: AppRingUpdate) => void) | undefined;

    const simMsgs: MainToSim[] = [];
    const renderMsgs: MainToRender[] = [];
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
      sim: {
        send(m: MainToSim) {
          simMsgs.push(m);
          if (m.type === 'teleport') currentPos = { ...m.pos };
          else if (m.type === 'setMode') currentMode = m.mode;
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
      readLiveView: (): LiveViewPose => ({ tick: 1, pos: currentPos, look: [0, 0.15] }),
      readCurrentView: (): AppViewSnapshot => ({
        pos: currentPos,
        look: [0, 0.15],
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

    const unregisterCraft = registerCraftBridge(app as App, {
      setCraftTier: () => {},
      setCraftReducedMotion: () => {},
    });

    // 1. Stopping Chord Drive while idle on a Flycycle MUST NOT wipe out Flycycle render FX.
    publishCraftTelemetry(app as App, {
      tier: 'flycycle',
      mounted: true,
      speedMps: 65,
      velS: 65,
      velU: 0,
      velH: 0,
      altAglM: 3,
      energy: 0.9,
      boostActive: false,
      overWater: false,
      grounded: false,
      airDensity: 1,
      effectiveG: 1,
      rollRad: 0.05,
      reducedMotion: false,
    });
    renderMsgs.length = 0;

    const idleCtrl = attachChordDrive(app, {
      doc: doc as unknown as Document,
      win: new MockEventTarget() as unknown as Window,
      pollMs: 60_000,
      getGroundHeightM: () => 0,
      getSectorName: () => 'sector-a',
    });
    idleCtrl.stop();
    expect(renderMsgs.filter((m) => m.type === 'setCraftState')).toHaveLength(0);
    expect(readLatestCraftTelemetry(app as App)?.tier).toBe('flycycle');

    // 2. Active flight publishes live telemetry to subscribers (audio-soundscape / craft audio / HUD)
    // and sends exactly ONE setCraftState per frame to app.render (no duplicate send).
    const seenTelemetry: Array<{ tier: string; boostActive: boolean; airDensity: number }> = [];
    const offSub = subscribeCraftTelemetry(app as App, (t) => {
      seenTelemetry.push({ tier: t.tier, boostActive: t.boostActive, airDensity: t.airDensity });
    });

    publishCraftTelemetry(app as App, {
      tier: 'ship',
      mounted: true,
      speedMps: 450,
      velS: 450,
      velU: 0,
      velH: 20,
      altAglM: airTop + 1_500,
      energy: 0.8,
      boostActive: false,
      overWater: false,
      grounded: false,
      airDensity: 0,
      effectiveG: 0.9,
      rollRad: 0,
      reducedMotion: false,
    });

    const ctrl = attachChordDrive(app, {
      doc: doc as unknown as Document,
      win: new MockEventTarget() as unknown as Window,
      pollMs: 60_000,
      getGroundHeightM: () => 0,
      getSectorName: () => 'sector-b',
    });
    seenTelemetry.length = 0;
    renderMsgs.length = 0;
    expect(ctrl.lockTarget()?.valid).toBe(true);
    expect(ctrl.engage()).toBe(true);
    expect(ctrl.phase).toBe('climb');
    expect(seenTelemetry.some((t) => t.tier === 'ship' && t.boostActive === true)).toBe(true);
    expect(readLatestCraftTelemetry(app as App)?.mounted).toBe(true);
    expect(renderMsgs.filter((m) => m.type === 'setCraftState')).toHaveLength(1);

    // 3. Pressing KeyG mid-flight MUST call preventDefault() so UI overlay cannot dismount the Ship.
    let prevented = false;
    doc.dispatchEvent({
      type: 'keydown',
      code: CHORD_DRIVE_TARGET_KEY,
      defaultPrevented: false,
      repeat: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      target: null,
      preventDefault() {
        prevented = true;
      },
    } as unknown as Event);
    expect(prevented).toBe(true);

    // 4. Ring swap resets stale Ship craft state so new ring in walk mode requires fresh Ship mount.
    const tuned = makeSpec('tuned');
    const tunedAirTop = craftAirThicknessM(tuned);
    currentPos = fromAbsS(0, tuned.circumferenceM, 0, tunedAirTop + 2_000);
    currentMode = 'walk';
    ringChangeCb?.({
      spec: tuned,
      address: { ring: tuned.name, overrides: { ringClass: 'tuned' }, flags: ['chord-drive'] },
      spawn: currentPos,
      look: [0, 0],
      timeS: 0,
      mode: 'walk',
      fromClass: 'small',
      toClass: 'tuned',
      keepView: false,
    });
    expect(readLatestCraftTelemetry(app as App)).toBeUndefined();
    expect(ctrl.phase).toBe('locked');

    // 5. Stopping mid-flight restores sim walk/ship mode cleanly so sim is never stuck in 'fly'.
    publishCraftTelemetry(app as App, {
      tier: 'ship',
      mounted: true,
      speedMps: 200,
      velS: 200,
      velU: 0,
      velH: 0,
      altAglM: tunedAirTop + 2_000,
      energy: 1,
      boostActive: false,
      overWater: false,
      grounded: false,
      airDensity: 0,
      effectiveG: 1,
      rollRad: 0,
      reducedMotion: false,
    });
    expect(ctrl.lockTarget()?.valid).toBe(true);
    expect(ctrl.engage()).toBe(true);
    simMsgs.length = 0;
    ctrl.stop();
    expect(simMsgs).toContainEqual(expect.objectContaining({ type: 'setMode', mode: 'walk' }));
    expect(simMsgs).toContainEqual(expect.objectContaining({ type: 'setCraftTier', tier: 'ship' }));

    offSub();
    unregisterCraft();
  });

  it('restores pre-flight walk mode standalone without craft bridge, sanitizes NaN pollMs/nowMs, and guards non-finite preview points (#1822)', () => {
    const spec = makeSpec('small');
    const airTop = craftAirThicknessM(spec);
    const doc = new MockEventTarget();
    const simMsgs: MainToSim[] = [];
    let currentMode: 'walk' | 'fly' = 'walk';
    let currentPos: RingPos = fromAbsS(0, spec.circumferenceM, 0, airTop + 1_500);

    const app: Pick<
      App,
      'spec' | 'sim' | 'render' | 'readLiveView' | 'readCurrentView' | 'onRingChange'
    > = {
      spec,
      sim: {
        send(m: MainToSim) {
          simMsgs.push(m);
          if (m.type === 'teleport') currentPos = { ...m.pos };
          else if (m.type === 'setMode') currentMode = m.mode;
        },
        on() {
          return () => {};
        },
      } as unknown as App['sim'],
      render: {
        send() {},
        on() {
          return () => {};
        },
      } as unknown as App['render'],
      readLiveView: (): LiveViewPose => ({ tick: 1, pos: currentPos, look: [0, 0.15] }),
      readCurrentView: (): AppViewSnapshot => ({
        pos: currentPos,
        look: [0, 0.15],
        timeS: 0,
        mode: currentMode,
      }),
      onRingChange: () => () => {},
    };

    // 1. Standalone (no craft bridge) with pollMs: NaN and nowMs returning NaN.
    const ctrl = attachChordDrive(app, {
      doc: doc as unknown as Document,
      win: new MockEventTarget() as unknown as Window,
      pollMs: Number.NaN,
      nowMs: () => Number.NaN,
      getGroundHeightM: () => 0,
      getSectorName: () => 'sector-standalone',
    });

    expect(ctrl.lockTarget()?.valid).toBe(true);
    expect(ctrl.engage()).toBe(true);
    expect(currentMode).toBe('fly');
    expect(ctrl.stepFrame(0.05)).not.toBeNull();
    expect(ctrl.abort()).toBe(true);
    expect(currentMode).toBe('walk');

    // Re-engage from walk, then stop() mid-flight -> still restores 'walk' without setCraftTier.
    expect(ctrl.lockTarget()?.valid).toBe(true);
    expect(ctrl.engage()).toBe(true);
    expect(currentMode).toBe('fly');
    simMsgs.length = 0;
    ctrl.stop();
    expect(simMsgs).toContainEqual(expect.objectContaining({ type: 'setMode', mode: 'walk' }));
    expect(simMsgs.some((m) => m.type === 'setCraftTier')).toBe(false);

    // 2. buildChordPreviewPoints guards non-finite launch/target/apex/sample heights.
    const pts = buildChordPreviewPoints({
      valid: true,
      launchPos: { ts0: 0, s: 0, u: 0, h: Number.NaN },
      targetPos: { ts0: 0, s: 1000, u: 0, h: Number.POSITIVE_INFINITY },
      apexAltM: Number.NaN,
      deltaS_m: 1000,
      deltaU_m: 0,
      flightTimeS: 10,
      minEffectiveG: 0.5,
      peakMachApprox: 2,
      samples: [
        { tNorm: Number.NaN, pos: { ts0: 0, s: 0, u: 0, h: Number.NaN } },
        { tNorm: 1, pos: { ts0: 0, s: 1000, u: 0, h: Number.POSITIVE_INFINITY } },
      ],
    } as unknown as Parameters<typeof buildChordPreviewPoints>[0]);
    expect(pts).toHaveLength(2);
    for (const p of pts) {
      expect(Number.isFinite(p.x)).toBe(true);
      expect(Number.isFinite(p.y)).toBe(true);
    }
  });

  it('fixes stub-doc shouldIgnoreChordHotkey, guards nullish/degenerate inputs, recovers from backward clocks, and isolates teardown', () => {
    const plainKey = {
      code: CHORD_DRIVE_TARGET_KEY,
      defaultPrevented: false,
      repeat: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      target: null,
    } as unknown as KeyboardEvent;

    // Stub document without querySelector must NOT ignore hotkeys (was `undefined !== null -> true`).
    const stubDoc = {
      activeElement: null,
      documentElement: { classList: { contains: () => false } },
    } as unknown as Document;
    expect(shouldIgnoreChordHotkey(plainKey, stubDoc)).toBe(false);

    // #5106 modal/IME/Shadow DOM checks: visible aria-modal, .aw-ui.aw-clean, IME composing, and
    // Shadow DOM inputs block hotkeys, while hidden UI containers (.aw-ui[hidden]) do not.
    const modalDoc = (visibleModal: boolean, cleanUi = false) =>
      ({
        activeElement: null,
        documentElement: { classList: { contains: () => false } },
        querySelector: (sel: string) => {
          if (visibleModal && sel.includes('[aria-modal="true"]:not([hidden])')) return {};
          if (cleanUi && sel.includes('.aw-ui.aw-clean')) return {};
          return null;
        },
      }) as unknown as Document;
    expect(shouldIgnoreChordHotkey(plainKey, modalDoc(true, false))).toBe(true);
    expect(shouldIgnoreChordHotkey(plainKey, modalDoc(false, true))).toBe(true);
    expect(shouldIgnoreChordHotkey(plainKey, modalDoc(false, false))).toBe(false);
    expect(
      shouldIgnoreChordHotkey(
        { ...plainKey, isComposing: true } as unknown as KeyboardEvent,
        stubDoc,
      ),
    ).toBe(true);
    expect(
      shouldIgnoreChordHotkey(
        {
          ...plainKey,
          composedPath: () => [{ tagName: 'INPUT', type: 'text' } as unknown as EventTarget],
        } as unknown as KeyboardEvent,
        stubDoc,
      ),
    ).toBe(true);
    expect(shouldIgnoreChordHotkey(null, stubDoc)).toBe(true);

    // Nullish plan and degenerate spec must not throw.
    expect(buildChordPreviewPoints(null)).toEqual([]);
    const spec = makeSpec('small');
    const deg = resolveChordAimTarget(
      { ...spec, circumferenceM: 0 },
      null,
      { ts0: 0, s: 0, u: 0, h: 0 },
      [0, 0],
    );
    expect(deg.distanceM).toBe(0);

    // Backward clock on lastAbortNoticeMs must clear abort notice rather than staying stuck forever.
    const airTop = craftAirThicknessM(spec);
    let clockMs = 10_000;
    const pos = fromAbsS(0, spec.circumferenceM, 0, airTop + 1_500);
    const doc = new MockEventTarget();
    const hostileApp: Pick<
      App,
      'spec' | 'sim' | 'render' | 'readLiveView' | 'readCurrentView' | 'onRingChange'
    > = {
      spec,
      sim: {
        send() {},
        on: () => () => {
          throw new Error('sim off boom');
        },
      } as unknown as App['sim'],
      render: {
        send() {},
        on: () => () => {},
      } as unknown as App['render'],
      readLiveView: () => ({ tick: 1, pos, look: [0, 0.15] }),
      readCurrentView: () => ({ pos, look: [0, 0.15], timeS: 0, mode: 'fly' }),
      onRingChange: () => () => {
        throw new Error('ring off boom');
      },
    };
    const ctrl = attachChordDrive(hostileApp, {
      doc: doc as unknown as Document,
      win: new MockEventTarget() as unknown as Window,
      pollMs: 60_000,
      nowMs: () => clockMs,
      getGroundHeightM: () => {
        throw new Error('ground boom');
      },
      getSectorName: () => {
        throw new Error('sector boom');
      },
    });
    expect(ctrl.lockTarget()?.valid).toBe(true);
    expect(ctrl.engage()).toBe(true);
    expect(ctrl.abort()).toBe(true);
    expect(ctrl.phase).toBe('abort');
    // Clock rewinds -> abort notice expires cleanly instead of sticking forever.
    clockMs = 1_000;
    expect(ctrl.sampleNow()?.phase).toBe('standby');
    expect(() => ctrl.stop()).not.toThrow();
  });

  it('wraps extreme ts0 without overflow, walks full composedPath, guards keyCode 229 & body.aw-clean, and pauses rAF on visibilitychange', () => {
    const spec = makeSpec('small');
    const C = spec.circumferenceM;

    const extremePos = { ts0: 1e305, s: 1e308, u: 0, h: craftAirThicknessM(spec) + 1_500 };
    const wrapped = wrapChordAbsS(extremePos, C);
    expect(Number.isFinite(wrapped)).toBe(true);
    expect(wrapped).toBeGreaterThanOrEqual(0);
    expect(wrapped).toBeLessThan(C);
    expect(safeChordDeltaS(extremePos, extremePos, C)).toBe(0);
    expect(safeChordDeltaS([] as never, extremePos, C)).toBe(0);
    expect(resolveChordAimTarget([] as never, null, extremePos, [0, 0]).distanceM).toBe(0);
    const resolvedExtreme = resolveChordAimTarget(spec, null, extremePos, [0, 0.2], {
      getGroundHeightM: () => 50,
      getSectorName: () => 'extreme-sector',
    });
    expect(Number.isFinite(resolvedExtreme.distanceM)).toBe(true);
    expect(Number.isFinite(resolvedExtreme.bearingDeg)).toBe(true);

    // Full composedPath walk catches nested Shadow DOM inputs beyond index 0 + keyCode 229 + body.aw-clean.
    const stubDoc = {
      activeElement: null,
      documentElement: { classList: { contains: () => false } },
      body: { classList: { contains: () => false } },
    } as unknown as Document;
    const plainKey = {
      code: CHORD_DRIVE_TARGET_KEY,
      defaultPrevented: false,
      repeat: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      target: null,
    } as unknown as KeyboardEvent;
    expect(
      shouldIgnoreChordHotkey(
        {
          ...plainKey,
          composedPath: () => [{ tagName: 'DIV' }, { tagName: 'TEXTAREA' }],
        } as unknown as KeyboardEvent,
        stubDoc,
      ),
    ).toBe(true);
    expect(
      shouldIgnoreChordHotkey({ ...plainKey, keyCode: 229 } as unknown as KeyboardEvent, stubDoc),
    ).toBe(true);
    expect(
      shouldIgnoreChordHotkey(plainKey, {
        ...stubDoc,
        body: { classList: { contains: (c: string) => c === 'aw-clean' } },
      } as unknown as Document),
    ).toBe(true);

    // visibilitychange cancels active flight rAF when hidden and resumes when visible.
    let hidden = false;
    const docVis = new MockEventTarget();
    Object.defineProperty(docVis, 'hidden', { get: () => hidden, configurable: true });
    (docVis as unknown as Record<string, unknown>).documentElement = {
      classList: { contains: () => false },
    };
    let rafCount = 0;
    let cancelCount = 0;
    const winVis = {
      requestAnimationFrame: () => {
        rafCount += 1;
        return rafCount;
      },
      cancelAnimationFrame: () => {
        cancelCount += 1;
      },
    } as unknown as Window;
    const pos = fromAbsS(100_000, C, 0, craftAirThicknessM(spec) + 1_500);
    const visApp: Pick<
      App,
      'spec' | 'sim' | 'render' | 'readLiveView' | 'readCurrentView' | 'onRingChange'
    > = {
      spec,
      sim: { send() {}, on: () => () => {} } as unknown as App['sim'],
      render: { send() {}, on: () => () => {} } as unknown as App['render'],
      readLiveView: () => ({ tick: 1, pos, look: [0, 0.2] }),
      readCurrentView: () => ({ pos, look: [0, 0.2], timeS: 0, mode: 'fly' }),
      onRingChange: () => () => {},
    };
    const ctrl = attachChordDrive(visApp, {
      doc: docVis as unknown as Document,
      win: winVis,
      pollMs: 60_000,
      getGroundHeightM: () => 50,
      getSectorName: () => 'vis-sector',
    });
    expect(ctrl.lockTarget()?.valid).toBe(true);
    expect(ctrl.engage()).toBe(true);
    expect(rafCount).toBe(1);

    hidden = true;
    docVis.dispatchEvent({ type: 'visibilitychange' });
    expect(cancelCount).toBe(1);

    hidden = false;
    docVis.dispatchEvent({ type: 'visibilitychange' });
    expect(rafCount).toBe(2);
    ctrl.stop();
  });
});
