import {
  type MainToRender,
  type MainToSim,
  PROTOCOL_VERSION,
  parseFlags,
  type SimToMain,
} from '@arcward/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import flag, { HULL_WALK_FLAG } from '../flags/web-hull-walk.ts';
import { allFlags, flagsOn } from '../skeleton/flags.ts';
import { resolveSkeletonDefaultFlags, SKELETON_DEFAULT_FLAGS } from '../skeleton/wire.ts';
import { attachHullWalk } from './boot.ts';
import {
  HULL_DRIFT_ROLL_RATE_RAD_S,
  HULL_FALL_LIMITS,
  hullCameraRollRad,
  hullFallLimits,
  readReducedMotionPreference,
  resolveHullWalkComfort,
} from './comfort.ts';
import {
  beginHatchCycleIn,
  beginHatchCycleOut,
  createHatchCycle,
  HATCH_CYCLE_DURATION_S,
  hatchCycleStage,
  stepHatchCycle,
} from './hatch-cycle.ts';
import { createHullWalkIndicator, describeHullWalkStatus } from './indicator.ts';
import { createWorkerHullWalkSource, hullCameraBasisWithRoll } from './live-source.ts';
import { createScriptedHullWalkSource } from './scripted-source.ts';
import type { HullWalkComfortSettings, HullWalkEventLike, HullWalkViewState } from './types.ts';

afterEach(async () => {
  await vi.dynamicImportSettled();
});

const STANDARD: HullWalkComfortSettings = {
  reducedMotion: false,
  showFloorGrid: false,
  fixedHorizon: false,
};
const REDUCED: HullWalkComfortSettings = {
  reducedMotion: true,
  showFloorGrid: true,
  fixedHorizon: true,
};

/** Minimal DOM stand-in for Node tests: enough of Element for the indicator and overlay. */
class FakeElement {
  readonly tagName: string;
  readonly children: FakeElement[] = [];
  readonly attrs = new Map<string, string>();
  readonly listeners = new Map<string, Array<(ev: unknown) => void>>();
  readonly style: Record<string, string> & { setProperty(k: string, v: string): void } = {
    setProperty(k: string, v: string) {
      (this as Record<string, unknown>)[k] = v;
    },
  } as Record<string, string> & { setProperty(k: string, v: string): void };
  className = '';
  textContent = '';
  hidden = false;
  type = '';
  width = 0;
  height = 0;
  parent: FakeElement | null = null;
  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }
  append(...nodes: FakeElement[]): void {
    for (const n of nodes) {
      n.parent = this;
      this.children.push(n);
    }
  }
  appendChild(n: FakeElement): FakeElement {
    this.append(n);
    return n;
  }
  remove(): void {
    if (!this.parent) return;
    const i = this.parent.children.indexOf(this);
    if (i >= 0) this.parent.children.splice(i, 1);
    this.parent = null;
  }
  setAttribute(k: string, v: string): void {
    this.attrs.set(k, v);
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  removeAttribute(k: string): void {
    this.attrs.delete(k);
  }
  addEventListener(type: string, fn: (ev: unknown) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  removeEventListener(type: string, fn: (ev: unknown) => void): void {
    const list = this.listeners.get(type) ?? [];
    this.listeners.set(
      type,
      list.filter((f) => f !== fn),
    );
  }
  click(): void {
    for (const fn of this.listeners.get('click') ?? []) fn({ preventDefault() {} });
  }
  getContext(): null {
    return null;
  }
  find(cls: string): FakeElement | undefined {
    if (this.className.split(' ').includes(cls)) return this;
    for (const c of this.children) {
      const hit = c.find(cls);
      if (hit) return hit;
    }
    return undefined;
  }
}

function fakeDoc(reducedAttr = false) {
  const head = new FakeElement('head');
  const body = new FakeElement('body');
  const documentElement = new FakeElement('html');
  if (reducedAttr) documentElement.setAttribute('data-aw-reduced-motion', 'true');
  return {
    head,
    body,
    documentElement,
    createElement: (tag: string) => new FakeElement(tag),
  };
}

function viewState(patch: Partial<HullWalkViewState> = {}): HullWalkViewState {
  return {
    active: true,
    phase: 'walking',
    driftElapsedS: 0,
    driftDistanceM: 0,
    radialSeparationM: 0,
    tetherProgress: 0,
    lastReleaseReason: null,
    canExitAtHatch: false,
    outwardGravityG: 1,
    holdLoad: 0.4,
    lastHatchId: 'hh:0:0',
    surfaceMaterial: 'plate',
    ...patch,
  };
}

describe('web-hull-walk (#4954, Idea G10, design 60)', () => {
  it('reduced motion shortens the fall and removes camera roll', () => {
    // Fall limits mirror sim-hull-walk's tether: the comfort setting catches you sooner.
    const std = hullFallLimits(STANDARD);
    const red = hullFallLimits(REDUCED);
    expect(std).toEqual(HULL_FALL_LIMITS.standard);
    expect(red).toEqual(HULL_FALL_LIMITS.reduced);
    expect(red.maxDriftDistanceM).toBeLessThan(std.maxDriftDistanceM);
    expect(red.maxDriftDurationS).toBeLessThan(std.maxDriftDurationS);
    expect(red.returnDurationS).toBeLessThan(std.returnDurationS);

    // While drifting, the standard view tumbles; reduced motion and a fixed horizon never roll.
    const drifting = viewState({ phase: 'drifting', driftElapsedS: 2 });
    expect(hullCameraRollRad(drifting, STANDARD)).toBeCloseTo(2 * HULL_DRIFT_ROLL_RATE_RAD_S, 9);
    expect(hullCameraRollRad(drifting, REDUCED)).toBe(0);
    expect(hullCameraRollRad(drifting, { ...STANDARD, fixedHorizon: true })).toBe(0);
    expect(hullCameraRollRad(drifting, { ...STANDARD, reducedMotion: true })).toBe(0);
    // Walking on the hull never rolls; the tether return unwinds the roll to zero on arrival.
    expect(hullCameraRollRad(viewState(), STANDARD)).toBe(0);
    const returning = viewState({
      phase: 'tether-returning',
      driftElapsedS: 2,
      tetherProgress: 1,
    });
    expect(hullCameraRollRad(returning, STANDARD)).toBe(0);
    const half = hullCameraRollRad({ ...returning, tetherProgress: 0.5 }, STANDARD);
    expect(half).toBeGreaterThan(0);
    expect(half).toBeLessThan(hullCameraRollRad(drifting, STANDARD));
    // Roll is bounded so a long fall never spins the camera without limit.
    expect(
      Math.abs(hullCameraRollRad(viewState({ phase: 'drifting', driftElapsedS: 1e6 }), STANDARD)),
    ).toBeLessThanOrEqual(Math.PI);

    // Comfort resolution: the OS / page setting turns reduced motion on, with its grid and horizon;
    // an explicit stored choice wins.
    expect(resolveHullWalkComfort({ prefersReducedMotion: true })).toEqual(REDUCED);
    expect(resolveHullWalkComfort({ documentReducedMotion: true })).toEqual(REDUCED);
    expect(resolveHullWalkComfort({})).toEqual(STANDARD);
    expect(
      resolveHullWalkComfort({ prefersReducedMotion: true, stored: { reducedMotion: false } }),
    ).toEqual({ reducedMotion: false, showFloorGrid: false, fixedHorizon: false });
    expect(resolveHullWalkComfort({ stored: { showFloorGrid: true } })).toEqual({
      ...STANDARD,
      showFloorGrid: true,
    });
    expect(
      readReducedMotionPreference({
        documentElement: {
          getAttribute: (k: string) => (k === 'data-aw-reduced-motion' ? 'true' : null),
        },
      }),
    ).toEqual({ documentReducedMotion: true, prefersReducedMotion: false });

    // Hatch cycling is shorter under reduced motion too.
    expect(HATCH_CYCLE_DURATION_S.reduced).toBeLessThan(HATCH_CYCLE_DURATION_S.standard);
  });

  it('runs the hatch cycle out and back in through seal, depressurise, and open stages', () => {
    const cycle = createHatchCycle();
    expect(hatchCycleStage(cycle, 0)).toEqual({ phase: 'idle', stage: 'closed', progress: 0 });
    expect(beginHatchCycleIn(cycle, 0, STANDARD)).toBe(false);
    expect(beginHatchCycleOut(cycle, 10, STANDARD)).toBe(true);
    expect(beginHatchCycleOut(cycle, 10.1, STANDARD)).toBe(false);

    const D = HATCH_CYCLE_DURATION_S.standard;
    expect(hatchCycleStage(cycle, 10 + D * 0.1).stage).toBe('seal');
    expect(hatchCycleStage(cycle, 10 + D * 0.5).stage).toBe('depressurise');
    expect(hatchCycleStage(cycle, 10 + D * 0.9).stage).toBe('open');
    expect(stepHatchCycle(cycle, 10 + D * 0.5)).toBeNull();
    expect(stepHatchCycle(cycle, 10 + D + 0.01)).toBe('entered-hull');
    expect(cycle.phase).toBe('outside');
    expect(stepHatchCycle(cycle, 20)).toBeNull();

    expect(beginHatchCycleIn(cycle, 30, REDUCED)).toBe(true);
    const R = HATCH_CYCLE_DURATION_S.reduced;
    expect(hatchCycleStage(cycle, 30 + R * 0.5).stage).toBe('repressurise');
    expect(stepHatchCycle(cycle, 30 + R + 0.01)).toBe('returned-inside');
    expect(cycle.phase).toBe('idle');
  });

  it('shows a tether indicator that follows walk, release, tether, and return, with pure DOM', () => {
    const doc = fakeDoc();
    const indicator = createHullWalkIndicator(doc as unknown as Document);
    const root = indicator.root as unknown as FakeElement;
    expect(root.getAttribute('role')).toBe('status');
    expect(root.getAttribute('aria-live')).toBe('polite');
    indicator.update(null, STANDARD);
    expect(root.hidden).toBe(true);

    indicator.update(viewState({ canExitAtHatch: true }), STANDARD);
    expect(root.hidden).toBe(false);
    expect(root.find('aw-hw-label')?.textContent).toContain('Boots holding');
    expect(root.find('aw-hw-cycle-in')?.hidden).toBe(false);
    expect(root.find('aw-hw-recall')?.hidden).toBe(true);

    const drift = viewState({
      phase: 'drifting',
      driftElapsedS: 3,
      driftDistanceM: 60,
      lastReleaseReason: 'jump',
    });
    indicator.update(drift, STANDARD);
    expect(root.find('aw-hw-label')?.textContent).toContain('Let go');
    expect(root.find('aw-hw-detail')?.textContent).toContain('jumped');
    expect(root.find('aw-hw-fill')?.style.width).toBe('50%');
    expect(root.find('aw-hw-recall')?.hidden).toBe(false);
    expect(root.find('aw-hw-cycle-in')?.hidden).toBe(true);

    // Reduced motion: the same 60 m drift has already reached the shorter tether.
    indicator.update(drift, REDUCED);
    expect(root.find('aw-hw-fill')?.style.width).toBe('100%');

    indicator.update(viewState({ phase: 'tether-returning', tetherProgress: 0.25 }), STANDARD);
    expect(root.find('aw-hw-label')?.textContent).toContain('Tether');
    expect(root.find('aw-hw-fill')?.style.width).toBe('75%');

    expect(
      describeHullWalkStatus(viewState({ lastReleaseReason: 'speed', phase: 'drifting' })).detail,
    ).toContain('too fast');
    indicator.destroy();
  });

  it('walks hatch -> hull -> fall -> tether -> return -> inside with comfort settings respected', () => {
    const doc = fakeDoc(true);
    const source = createScriptedHullWalkSource();
    const events: HullWalkEventLike[] = [];
    source.subscribe((e) => events.push(e));
    const ctrl = attachHullWalk({ flags: [HULL_WALK_FLAG] } as unknown as App, {
      doc: doc as unknown as Document,
      source,
      now: () => 0,
      schedule: null,
    });
    // Reduced motion came from the page's a11y attribute and reached the source.
    expect(ctrl.comfort()).toEqual(REDUCED);
    expect(source.comfort()).toEqual(REDUCED);

    const log: string[] = [];
    const record = (t: number) => {
      ctrl.tick(t);
      const v = source.read();
      log.push(
        `${t.toFixed(1)}s ${ctrl.cyclePhase()} ${v?.phase ?? 'inside'} roll=${ctrl.cameraRollRad().toFixed(3)}`,
      );
    };

    expect(ctrl.cycleOut(1)).toBe(true);
    record(1.2);
    expect(source.read()).toBeNull();
    record(1 + HATCH_CYCLE_DURATION_S.reduced + 0.05);
    expect(source.read()?.phase).toBe('walking');

    source.release('jump');
    let t = 2;
    for (; t < 10 && source.read()?.phase !== 'walking'; t += 0.1) {
      source.advance(0.1);
      record(t);
      expect(ctrl.cameraRollRad()).toBe(0);
    }
    expect(source.read()?.phase).toBe('walking');
    const arrived = events.find((e) => e.type === 'tetherReturn' && e.stage === 'arrived');
    expect(arrived).toBeDefined();
    if (arrived?.type === 'tetherReturn') {
      expect(arrived.driftDurationS).toBeLessThanOrEqual(
        HULL_FALL_LIMITS.reduced.maxDriftDurationS + 0.11,
      );
    }

    expect(ctrl.cycleIn(t)).toBe(true);
    record(t + HATCH_CYCLE_DURATION_S.reduced + 0.05);
    expect(source.read()).toBeNull();
    expect(ctrl.cyclePhase()).toBe('idle');
    expect(log.length).toBeGreaterThan(5);
    console.log(`[web-hull-walk] walk-through (reduced motion):\n${log.join('\n')}`);

    ctrl.stop();
    expect((doc.body as FakeElement).children).toHaveLength(0);
  });

  it('is registered once as ?flags=hull-walk, off by default, and loads lazily', async () => {
    expect(HULL_WALK_FLAG).toBe('hull-walk');
    expect(flag.name).toBe('hull-walk');
    expect(flag.task).toBe('web-hull-walk');
    expect(flag.defaultEnabled).not.toBe(true);
    const all = allFlags();
    expect(all.filter((f) => f.name === HULL_WALK_FLAG)).toHaveLength(1);
    expect(SKELETON_DEFAULT_FLAGS).not.toContain(HULL_WALK_FLAG);
    const defaults = resolveSkeletonDefaultFlags(new Set());
    expect(flagsOn(defaults, all).some((f) => f.name === HULL_WALK_FLAG)).toBe(false);
    expect(
      flagsOn([...parseFlags('?flags=hull-walk'), ...defaults], all).some(
        (f) => f.name === HULL_WALK_FLAG,
      ),
    ).toBe(true);

    // Without a ring spec (or a DOM) apply is a safe no-op; teardown before import settles is clean.
    const off = flag.apply?.({ spec: undefined, flags: [HULL_WALK_FLAG] } as unknown as App);
    expect(typeof off).toBe('function');
    off?.();
    await vi.dynamicImportSettled();
  });

  it('wires live sim hullWalk/hullWalkState and render setHullView with comfort roll respected', () => {
    const simSent: MainToSim[] = [];
    const renderSent: MainToRender[] = [];
    const simHandlers = new Set<(msg: Extract<SimToMain, { type: 'hullWalkState' }>) => void>();

    const fakeApp = {
      flags: [HULL_WALK_FLAG],
      sim: {
        send: (m: MainToSim) => simSent.push(m),
        on: (type: string, fn: (m: Extract<SimToMain, { type: 'hullWalkState' }>) => void) => {
          if (type === 'hullWalkState') simHandlers.add(fn);
          return () => {
            if (type === 'hullWalkState') simHandlers.delete(fn);
          };
        },
      },
      render: {
        send: (m: MainToRender) => renderSent.push(m),
      },
      readLiveView: () => ({ tick: 1, pos: { ts0: 0, s: 0, u: 0, h: -521.65 }, look: [0, -0.2] }),
    } as unknown as App;

    const doc = fakeDoc(false);
    const ctrl = attachHullWalk(fakeApp, {
      doc: doc as unknown as Document,
      now: () => 0,
      schedule: null,
    });
    expect(simSent.some((m) => m.type === 'hullWalk' && m.op === 'setComfort')).toBe(true);

    // Sim reports standard-motion drifting: render receives a rolled basis.
    const driftMsg: Extract<SimToMain, { type: 'hullWalkState' }> = {
      v: PROTOCOL_VERSION,
      type: 'hullWalkState',
      state: {
        active: true,
        phase: 'drifting',
        footPos: { ts0: 0, s: 4, u: 0, h: -532 },
        eyePos: { ts0: 0, s: 4, u: 0, h: -533.65 },
        deckH: -520,
        driftElapsedS: 2,
        driftDistanceM: 18,
        radialSeparationM: 12,
        tetherProgress: 0,
        lastReleaseReason: 'jump',
        canExitAtHatch: false,
        outwardGravityG: 1,
        holdLoad: 1,
        lastHatchId: 'hh:0:0',
        surfaceMaterial: 'plate',
      },
      events: [{ type: 'released', reason: 'jump', hatchId: 'hh:0:0', timeS: 10 }],
    };
    for (const fn of simHandlers) fn(driftMsg);
    ctrl.tick(5);

    const rolledView = renderSent.find(
      (m): m is Extract<MainToRender, { type: 'setHullView' }> =>
        m.type === 'setHullView' && m.view !== null,
    );
    expect(rolledView?.view?.basis).toEqual(
      hullCameraBasisWithRoll(0, -0.2, 2 * HULL_DRIFT_ROLL_RATE_RAD_S),
    );

    // Turning reducedMotion on sends setComfort to sim and pins setHullView roll to 0 (no rolled basis).
    renderSent.length = 0;
    ctrl.setComfort({ reducedMotion: true });
    ctrl.tick(5.1);
    const flatView = renderSent.find(
      (m): m is Extract<MainToRender, { type: 'setHullView' }> =>
        m.type === 'setHullView' && m.view !== null,
    );
    expect(flatView?.view?.basis).toBeUndefined();

    // Teardown clears HullPass back to null cleanly.
    renderSent.length = 0;
    ctrl.stop();
    expect(renderSent).toContainEqual({ v: PROTOCOL_VERSION, type: 'setHullView', view: null });

    // Direct source check for createWorkerHullWalkSource enter/exit/recall commands.
    const direct = createWorkerHullWalkSource(fakeApp);
    expect(direct.enter()).toBe(true);
    expect(direct.recall()).toBe(true);
    expect(direct.exit()).toBe(true);
    direct.dispose?.();
    expect(simSent.map((m) => (m.type === 'hullWalk' ? m.op : ''))).toContain('recall');
  });
});
