import { absS } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import type { App, AppRingUpdate, AppViewSnapshot } from '../app.ts';
import { allFlags } from '../skeleton/flags.ts';
import { buildRing, tAt, timeForT } from '../world.ts';
import { instantClassSwitchUiApi, registerInstantClassSwitch } from './bridge.ts';
import { createSwapController } from './swap.ts';

function fakeAppHarness(initialClass = 'great') {
  const { spec: startSpec } = buildRing('amber-hollow', { ringClass: initialClass });
  let view: AppViewSnapshot = {
    pos: { ts0: 20, s: 10, u: 120, h: 350 },
    look: [1.2, 0.65],
    timeS: timeForT(startSpec, { ts0: 20, s: 10, u: 120, h: 350 }, 0.6),
    mode: 'fly',
  };
  const updates: AppRingUpdate[] = [];
  const listeners = new Set<(u: AppRingUpdate) => void>();

  let spec = startSpec;
  let address: App['address'] = {
    ring: 'amber-hollow',
    sector: 'kalo',
    x: 0,
    y: 0,
    t: 0.6,
    look: [68.75, 37.24],
    overrides: { ringClass: initialClass },
    flags: ['ui-onboarding-and-privacy', 'instant-class-switch'],
  };

  const app: App = {
    hub: { setContext: vi.fn() } as unknown as App['hub'],
    dev: false,
    get address() {
      return address;
    },
    get spec() {
      return spec;
    },
    flags: ['ui-onboarding-and-privacy', 'instant-class-switch'],
    quality: 'high',
    backingSize: { quality: 'high', width: 1280, height: 720, dpr: 1 },
    shared: true,
    render: undefined,
    sim: undefined,
    started: Promise.resolve(true),
    firstFrame: Promise.resolve(1),
    setQuality: () => {},
    onQualityChange: () => () => {},
    adjustSpeed: () => {},
    readLiveView: () => null,
    readCurrentView: () => ({
      pos: { ...view.pos },
      look: [view.look[0], view.look[1]],
      timeS: view.timeS,
      mode: view.mode,
    }),
    updateRing(next) {
      spec = next.spec;
      address = next.address;
      view = {
        pos: { ...next.spawn, h: next.altM ?? next.spawn.h },
        look: [...next.look],
        timeS: next.timeS,
        mode: next.mode,
      };
      updates.push(next);
      for (const l of listeners) l(next);
    },
    onRingChange(l) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    exitPointerLock: () => {},
    stop: () => {},
    get setView() {
      return (next: AppViewSnapshot) => {
        view = next;
      };
    },
  } as App & { setView: (v: AppViewSnapshot) => void };

  return {
    app,
    updates,
    setView(next: AppViewSnapshot) {
      view = next;
    },
  };
}

describe('instant-class-switch controller & flag (#179)', () => {
  it('registers uniquely in allFlags() under ?flags=instant-class-switch', () => {
    const matches = allFlags().filter((f) => f.name === 'instant-class-switch');
    expect(matches).toHaveLength(1);
    expect(matches[0]?.task).toBe('instant-class-switch');
  });

  it('serializes rapid consecutive 1 -> 5 -> 3 swaps while preserving AGL, look, and dayFraction', async () => {
    const { app, updates } = fakeAppHarness('great');
    const heights = new Map<string, number>([
      ['great', 50],
      ['bishop', 180],
      ['tuned', 90],
    ]);
    const ctrl = createSwapController(app, {
      getGround: async (spec) => ({
        heightAt: () => heights.get(spec.ringClass) ?? 0,
      }),
    });

    // Trigger back-to-back swaps (`great` -> `bishop` -> `tuned`) before awaiting.
    const p1 = ctrl.swap('bishop', { preserveView: true });
    const p2 = ctrl.swap('tuned', { preserveView: true });
    await Promise.all([p1, p2]);

    expect(updates).toHaveLength(2);
    expect(updates[0]?.fromClass).toBe('great');
    expect(updates[0]?.toClass).toBe('bishop');
    // AGL was 350 - 50 = 300 m; bishop ground is 180 m -> altM = 480 m.
    expect(updates[0]?.altM).toBe(480);

    expect(updates[1]?.fromClass).toBe('bishop');
    expect(updates[1]?.toClass).toBe('tuned');
    // Second swap chains off bishop's altM (480 - 180 = 300 m) onto tuned ground 90 m -> 390 m.
    expect(updates[1]?.altM).toBe(390);
    expect(updates[1]?.look).toEqual([1.2, 0.65]);
    expect(app.spec?.ringClass).toBe('tuned');
    expect(app.address.overrides.ringClass).toBe('tuned');
    const tunedSpec = app.spec;
    if (!tunedSpec) throw new Error('expected swapped spec');
    expect(
      tAt(tunedSpec, updates[1]?.spawn ?? { ts0: 0, s: 0, u: 0, h: 0 }, updates[1]?.timeS ?? 0),
    ).toBeCloseTo(0.6, 5);
  });

  it('omits altM in walk mode and lazy-loads real worldgen ground in fly mode', async () => {
    const { app, updates, setView } = fakeAppHarness('great');
    const walkStart = app.readCurrentView?.();
    if (!walkStart) throw new Error('expected initial view');
    setView({ ...walkStart, mode: 'walk' });

    const ctrl = createSwapController(app);
    await ctrl.swap('small', { preserveView: true });
    expect(updates).toHaveLength(1);
    expect('altM' in (updates[0] ?? {})).toBe(false);

    // Switch back to fly mode and verify real `@arcward/worldgen` ground path works cleanly.
    const current = app.readCurrentView?.();
    if (!current || !app.spec) throw new Error('expected spec and view');
    setView({ ...current, pos: { ...current.pos, h: 250 }, mode: 'fly' });
    await ctrl.swap('orbital', { preserveView: true });
    expect(updates).toHaveLength(2);
    expect(Number.isFinite(updates[1]?.altM)).toBe(true);
    expect(absS(updates[1]?.spawn ?? { ts0: 0, s: 0, u: 0, h: 0 })).toBeGreaterThanOrEqual(0);
  });

  it('registers bridge callbacks cleanly only while active and skips swaps after stop()', async () => {
    const { app, updates } = fakeAppHarness('great');
    expect(instantClassSwitchUiApi(app)).toEqual({});

    const seen: string[] = [];
    const dispose = registerInstantClassSwitch(app, (ringClass) => seen.push(ringClass));
    instantClassSwitchUiApi(app).switchPreset?.('bishop', { preserveView: true });
    expect(seen).toEqual(['bishop']);
    dispose();
    expect(instantClassSwitchUiApi(app)).toEqual({});

    const ctrl = createSwapController(app, {
      getGround: async () => ({ heightAt: () => 0 }),
    });
    ctrl.stop();
    await ctrl.swap('bishop', { preserveView: true });
    expect(updates).toHaveLength(0);
  });
});
