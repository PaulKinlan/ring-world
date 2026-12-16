import { absS } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import type { App, AppRingUpdate, AppViewSnapshot } from '../app.ts';
import { sharedMainRingContext } from '../shared-ring-context.ts';
import { allFlags } from '../skeleton/flags.ts';
import { buildRing, tAt, timeForT } from '../world.ts';
import { instantClassSwitchUiApi, registerInstantClassSwitch } from './bridge.ts';
import { createSwapController } from './swap.ts';

function fakeAppHarness(initialClass = 'great', opts?: { terrainVersion?: 1 | 2 }) {
  const { spec: startSpec } = buildRing(
    'amber-hollow',
    { ringClass: initialClass },
    opts?.terrainVersion ? { terrainVersion: opts.terrainVersion } : undefined,
  );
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

  it('uses the canonical shared profile on a class switch without the atmosphere flag', async () => {
    const { app, updates } = fakeAppHarness('great');
    const ctrl = createSwapController({ ...app, address: { ...app.address, shared: true } });
    await ctrl.swap('small', { preserveView: false });
    expect(updates[0]?.spec).toEqual(
      buildRing('amber-hollow', { ringClass: 'small' }, { classAtmosphere: true }).spec,
    );
    ctrl.stop();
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
    const withoutFlag = { ...app, flags: ['ui-onboarding-and-privacy'] };
    expect(instantClassSwitchUiApi(withoutFlag)).toEqual({});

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

  it('exposes switchPreset and queues early swaps when UI mounts before deferred flag registration', () => {
    const { app } = fakeAppHarness('great');
    // Simulate mountUi() calling instantClassSwitchUiApi() while instant-class-switch is still deferred.
    const uiApi = instantClassSwitchUiApi(app);
    expect(typeof uiApi.switchPreset).toBe('function');

    uiApi.switchPreset?.('bishop', { preserveView: true });
    const seen: Array<{ ringClass: string; preserveView: boolean }> = [];
    const dispose = registerInstantClassSwitch(app, (ringClass, opts) => {
      seen.push({ ringClass, preserveView: opts.preserveView });
    });
    expect(seen).toEqual([{ ringClass: 'bishop', preserveView: true }]);

    uiApi.switchPreset?.('tuned', { preserveView: false });
    expect(seen).toEqual([
      { ringClass: 'bishop', preserveView: true },
      { ringClass: 'tuned', preserveView: false },
    ]);

    dispose();
    expect(instantClassSwitchUiApi(app)).toEqual({});
    uiApi.switchPreset?.('great', { preserveView: true });
    expect(seen).toHaveLength(2);
  });

  it('clamps submerged seabed heights to sea level for Fly clearance (#817)', async () => {
    const heightsByClass: Record<string, number> = {
      bishop: 2400.334,
      tuned: -247.542,
      great: 11.537,
    };

    // (a) Flying at +201.65 m above land (+2400.334 m) onto submerged seabed (-247.542 m):
    // destination ground reference clamps to 0 m sea level, keeping Fly above water (~201.65 m).
    const landToOcean = fakeAppHarness('bishop');
    const initialView = landToOcean.app.readCurrentView?.();
    if (!initialView) throw new Error('expected initial view');
    landToOcean.setView({
      ...initialView,
      mode: 'fly',
      pos: { ...initialView.pos, h: 2400.334 + 201.65 },
    });

    const ctrl = createSwapController(landToOcean.app, {
      getGround: async (spec) => ({ heightAt: () => heightsByClass[spec.ringClass] ?? 0 }),
    });

    await ctrl.swap('tuned', { preserveView: true });
    expect(landToOcean.updates).toHaveLength(1);
    expect(landToOcean.updates[0]?.mode).toBe('fly');
    expect(landToOcean.updates[0]?.altM).toBeCloseTo(201.65, 2);

    // (b) Departing from submerged ocean seabed (-247.542 m) at +201.65 m onto land (11.537 m):
    // does not add seabed depth to clearance; destination altitude is ~201.65 + 11.537 m.
    await ctrl.swap('great', { preserveView: true });
    expect(landToOcean.updates).toHaveLength(2);
    expect(landToOcean.updates[1]?.mode).toBe('fly');
    expect(landToOcean.updates[1]?.altM).toBeCloseTo(201.65 + 11.537, 2);

    // (c) Non-finite ground height samples fall back safely to 0 m sea level.
    const nanHarness = fakeAppHarness('great');
    const nanView = nanHarness.app.readCurrentView?.();
    if (!nanView) throw new Error('expected initial view');
    nanHarness.setView({
      ...nanView,
      mode: 'fly',
      pos: { ...nanView.pos, h: 150 },
    });
    const nanCtrl = createSwapController(nanHarness.app, {
      getGround: async () => ({ heightAt: () => Number.NaN }),
    });
    await nanCtrl.swap('tuned', { preserveView: true });
    expect(nanHarness.updates).toHaveLength(1);
    expect(nanHarness.updates[0]?.mode).toBe('fly');
    expect(nanHarness.updates[0]?.altM).toBeCloseTo(150, 2);
  });

  it('degrades cleanly to 0 m sea level when getGround rejects or heightAt throws, and guards nullish inputs (#2013)', async () => {
    const h1 = fakeAppHarness('great');
    const ctrlReject = createSwapController(h1.app, {
      getGround: async () => {
        throw new Error('terrain load failed');
      },
    });
    await ctrlReject.swap('tuned', { preserveView: true });
    expect(h1.updates).toHaveLength(1);
    expect(h1.updates[0]?.toClass).toBe('tuned');
    expect(h1.updates[0]?.altM).toBe(350);

    const h2 = fakeAppHarness('great');
    const seenCoords: Array<[number, number, number]> = [];
    const cur2 = h2.app.readCurrentView?.();
    if (!cur2) throw new Error('expected view');
    h2.setView({
      ...cur2,
      pos: { ts0: Number.NaN, s: Number.POSITIVE_INFINITY, u: Number.NaN, h: 220 },
    });
    const ctrlThrow = createSwapController(h2.app, {
      getGround: async (spec) => ({
        heightAt: (ts0, s, u) => {
          seenCoords.push([ts0, s, u]);
          if (spec.ringClass === 'bishop') throw new Error('sampler blew up');
          return 40;
        },
      }),
    });
    await ctrlThrow.swap('bishop', { preserveView: true });
    expect(h2.updates).toHaveLength(1);
    // oldGroundH = 40, newGroundH falls back to 0 -> clearance = 220 - 40 = 180.
    expect(h2.updates[0]?.altM).toBe(180);
    // Non-finite pos coords were sanitized before reaching oldGround.heightAt().
    expect(seenCoords[0]).toEqual([0, 0, 0]);

    // Nullish opts / swapOpts / empty ringClass never throw.
    const h3 = fakeAppHarness('great');
    const ctrlNull = createSwapController(
      h3.app,
      null as unknown as Parameters<typeof createSwapController>[1],
    );
    await ctrlNull.swap('' as unknown as 'small', null as unknown as { preserveView: boolean });
    expect(h3.updates).toHaveLength(0);
    await ctrlNull.swap('small', null as unknown as { preserveView: boolean });
    expect(h3.updates).toHaveLength(1);
    expect(h3.updates[0]?.keepView).toBe(false);

    // Throwing readCurrentView degrades cleanly without propagating rejection.
    const h4 = fakeAppHarness('great');
    h4.app.readCurrentView = () => {
      throw new Error('view read boom');
    };
    const ctrlViewBoom = createSwapController(h4.app);
    await expect(ctrlViewBoom.swap('small', { preserveView: true })).resolves.toBeUndefined();
    expect(h4.updates).toHaveLength(0);

    // Array opts/swapOpts and array app in bridge must be ignored cleanly.
    expect(instantClassSwitchUiApi([] as never)).toEqual({});
    const noopDispose = registerInstantClassSwitch([] as never, () => {});
    expect(() => noopDispose()).not.toThrow();
    const h5 = fakeAppHarness('great');
    const ctrlArr = createSwapController(h5.app, [] as never);
    await ctrlArr.swap('small', [] as never);
    expect(h5.updates).toHaveLength(1);
    expect(h5.updates[0]?.keepView).toBe(false);
  });

  it('reuses sharedMainRingContext across A -> B -> A hot-swaps without duplicating RingContext (#6076)', async () => {
    const h = fakeAppHarness('great');
    const initialSpec = h.app.spec;
    if (!initialSpec) throw new Error('expected initial spec');
    const sharedBefore = sharedMainRingContext(initialSpec);
    const ctrl = createSwapController(h.app);

    await ctrl.swap('small', { preserveView: true });
    expect(sharedMainRingContext(initialSpec)).toBe(sharedBefore);
    const smallSpec = h.app.spec;
    if (!smallSpec) throw new Error('expected small spec');
    expect(smallSpec.ringClass).toBe('small');
    const sharedSmall = sharedMainRingContext(smallSpec);

    await ctrl.swap('great', { preserveView: true });
    expect(sharedMainRingContext(smallSpec)).toBe(sharedSmall);
    if (!h.app.spec) throw new Error('expected great spec');
    expect(h.app.spec.ringClass).toBe('great');
  });

  it('preserves terrainVersion=2 across class switches and falls back to URL ?terrainVersion=2 without upgrading v1 (#7010)', async () => {
    const hV2 = fakeAppHarness('small', { terrainVersion: 2 });
    expect(hV2.app.spec?.terrainVersion).toBe(2);
    const ctrlV2 = createSwapController(hV2.app);
    await ctrlV2.swap('bishop', { preserveView: true });
    expect(hV2.updates[0]?.spec.terrainVersion).toBe(2);
    expect(hV2.app.spec?.terrainVersion).toBe(2);
    await ctrlV2.swap('great', { preserveView: false });
    expect(hV2.updates[1]?.spec.terrainVersion).toBe(2);

    const hV1 = fakeAppHarness('small');
    const prevDesc = Object.getOwnPropertyDescriptor(globalThis, 'location');
    try {
      Object.defineProperty(globalThis, 'location', {
        configurable: true,
        value: { search: '?class=small&terrainVersion=1' },
      });
      const ctrlV1 = createSwapController(hV1.app);
      await ctrlV1.swap('bishop', { preserveView: false });
      expect(hV1.updates[0]?.spec.terrainVersion).toBeUndefined();

      const hQueryV2 = fakeAppHarness('small');
      Object.defineProperty(globalThis, 'location', {
        configurable: true,
        value: { search: '?class=small&terrainVersion=2' },
      });
      const ctrlQueryV2 = createSwapController(hQueryV2.app);
      await ctrlQueryV2.swap('bishop', { preserveView: false });
      expect(hQueryV2.updates[0]?.spec.terrainVersion).toBe(2);
    } finally {
      if (prevDesc) {
        Object.defineProperty(globalThis, 'location', prevDesc);
      } else {
        delete (globalThis as { location?: unknown }).location;
      }
    }
  });
});
