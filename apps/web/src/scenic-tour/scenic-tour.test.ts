// Node unit tests for `?flags=scenic-tour` — World-Aware Scenic Routes, Catmull-Rom Spline
// Director, Reduced-Motion Viewpoint Jumps, Instant Take-Over, AG3 /w/ Lock & Lazy Flag.
import {
  deltaPosS,
  type Ground,
  type RingPos,
  type RingSpec,
  type WorldAddress,
} from '@arcward/core';
import { cylinderPresets, ringSpecFromSeed } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import scenicTourFlag, { SCENIC_TOUR_FLAG } from '../flags/scenic-tour.ts';
import {
  attachScenicTour,
  isPlayerTakeoverKey,
  isSharedWorldPath,
  shouldToggleScenicTourKey,
} from './boot.ts';
import { createScenicTourDirector, interpolateTourPose } from './director.ts';
import {
  buildScenicTourRoute,
  classifyScenicWorldKind,
  getScenicGeneratorProfile,
  SCENIC_TOUR_HOTKEY_CODE,
} from './routes.ts';

const FLAT_GROUND: Ground = {
  heightAt: (_ts0: number, s: number, u: number) =>
    20 + Math.sin(s * 0.01) * 15 + Math.cos(u * 0.01) * 10,
  sample: () => ({ heightM: 20, nx: 0, ny: 0, nz: 1, slopeRad: 0, material: 2 }),
  sweepCapsule: () => null,
} as unknown as Ground;

const ORIGIN: RingPos = { ts0: 0, s: 12, u: 0, h: 12 };

function makeOpenRing(seed = 2026): RingSpec {
  return ringSpecFromSeed(BigInt(seed), 'small').spec;
}

function makeFakeApp(spec: RingSpec) {
  const sentSim: unknown[] = [];
  const ringListeners: Array<(next: AppRingUpdate) => void> = [];
  const exitPointerLock = vi.fn();

  const app = {
    spec,
    flags: [SCENIC_TOUR_FLAG],
    sim: { send: (msg: unknown) => sentSim.push(msg) },
    readLiveView: () => ({ tick: 1, pos: { ...ORIGIN }, look: [0, 0] as const }),
    onRingChange: (fn: (next: AppRingUpdate) => void) => {
      ringListeners.push(fn);
      return () => {
        const idx = ringListeners.indexOf(fn);
        if (idx >= 0) ringListeners.splice(idx, 1);
      };
    },
    exitPointerLock,
  } as unknown as App;

  return {
    app,
    sentSim,
    exitPointerLock,
    emitRingChange: (nextSpec: RingSpec, spawn: RingPos) => {
      for (const fn of [...ringListeners]) {
        fn({
          spec: nextSpec,
          address: { ring: 'next', sector: 0, s: 0, u: 0 } as unknown as WorldAddress,
          spawn,
          look: [0, 0],
          timeS: 0,
          mode: 'fly',
          fromClass: 'small',
          toClass: 'small',
          keepView: false,
        });
      }
    },
  };
}

describe('scenic-tour routes & wrap-safe Catmull-Rom director (?flags=scenic-tour)', () => {
  it('builds 5 tailored stops for Open Ringworlds, O’Neill Continuous, and O’Neill Banded worlds', () => {
    const open = makeOpenRing();
    const openRoute = buildScenicTourRoute(open, ORIGIN, { ground: FLAT_GROUND });
    expect(openRoute.kind).toBe('ringworld');
    expect(openRoute.stops).toHaveLength(5);
    expect(openRoute.stops[0]?.id).toBe('coastal-bay-glide');
    expect(openRoute.stops[4]?.id).toBe('high-altitude-cruise');
    expect(openRoute.stops[4]?.pos.h ?? 0).toBeGreaterThanOrEqual(650);

    const optA = ringSpecFromSeed(100n, 'small', cylinderPresets.islandThree).spec;
    const optARoute = buildScenicTourRoute(optA, ORIGIN, { ground: FLAT_GROUND });
    expect(classifyScenicWorldKind(optA)).toBe('oneill-continuous');
    expect(optARoute.kind).toBe('oneill-continuous');
    expect(optARoute.stops).toHaveLength(5);
    expect(optARoute.stops[2]?.id).toBe('axial-microgravity');

    const optB: RingSpec = { ...optA, bands: 6 };
    const optBRoute = buildScenicTourRoute(optB, ORIGIN, { ground: FLAT_GROUND });
    expect(classifyScenicWorldKind(optB)).toBe('oneill-banded');
    expect(optBRoute.kind).toBe('oneill-banded');
    expect(optBRoute.stops).toHaveLength(5);
    expect(optBRoute.stops[1]?.id).toBe('window-mirror-vista');
    expect(optBRoute.stops[1]?.label).toContain('45° Mirror');
  });

  it('interpolates smoothly across the s = 0 circumference wrap seam without teleporting the long way round', () => {
    const spec = makeOpenRing();
    const C = spec.circumferenceM;
    const [b0, b1, b2, b3, b4] = buildScenicTourRoute(spec, ORIGIN, { ground: FLAT_GROUND }).stops;
    if (!b0 || !b1 || !b2 || !b3 || !b4) throw new Error('expected 5 stops');
    const wrapStops = [
      { ...b0, pos: { ts0: Math.floor((C - 128) / 64), s: 20, u: 0, h: 60 } },
      { ...b1, pos: { ts0: 0, s: 20, u: 40, h: 80 } },
      { ...b2, pos: { ts0: 2, s: 10, u: 80, h: 100 } },
      { ...b3, pos: { ts0: 4, s: 10, u: 20, h: 90 } },
      { ...b4, pos: { ts0: Math.floor((C - 256) / 64), s: 10, u: -20, h: 70 } },
    ] as const;

    const mid = interpolateTourPose(wrapStops, 0, 0.5, C);
    const gapFromStart = Math.abs(deltaPosS(wrapStops[0].pos, mid.pos, C));
    const gapToEnd = Math.abs(deltaPosS(mid.pos, wrapStops[1].pos, C));
    expect(gapFromStart).toBeLessThan(150);
    expect(gapToEnd).toBeLessThan(150);
    expect(mid.pos.s).toBeGreaterThanOrEqual(0);
    expect(mid.pos.s).toBeLessThan(64);
  });

  it('supports smooth spline transit when full-motion and calm discrete jumps when prefers-reduced-motion is on', () => {
    const spec = makeOpenRing();
    const route = buildScenicTourRoute(spec, ORIGIN, { ground: FLAT_GROUND });

    // Full-motion transitions from dwell -> transit -> next stop.
    const smooth = createScenicTourDirector(route, spec, { reducedMotion: false });
    expect(smooth.play()).toBe(true);
    for (let i = 0; i < 12; i++) smooth.step(0.5); // 6s > dwellS (4.5s) -> in transit
    expect(smooth.snapshot().phase).toBe('transit');
    for (let i = 0; i < 20; i++) smooth.step(0.5); // arrives at stop 1
    expect(smooth.snapshot().stopIndex).toBe(1);

    // Reduced-motion stays in dwell (zero continuous spline frames) then steps discretely to stop 1.
    const calm = createScenicTourDirector(route, spec, { reducedMotion: true });
    expect(calm.play()).toBe(true);
    const startPos = calm.snapshot().pose.pos;
    calm.step(0.5);
    expect(calm.snapshot().phase).toBe('dwell');
    expect(calm.snapshot().pose.pos.s).toBe(startPos.s);
    for (let i = 0; i < 25; i++) calm.step(0.5);
    expect(calm.snapshot().stopIndex).toBe(1);
    expect(calm.snapshot().phase).toBe('dwell');
  });

  it("enforces strict O'Neill cylinder interior bounds (h <= 0.86*R, |u| <= 0.42*W) across stops and spline transit, and adapts profiles per pluggable world generator", () => {
    // O'Neill Option B with both even (6) and odd (3) band counts classifies as banded & stays strictly inside cylinder envelope.
    const baseCyl = ringSpecFromSeed(101n, 'small', cylinderPresets.islandThreeBanded).spec;
    for (const bands of [3, 6]) {
      const cylSpec: RingSpec = { ...baseCyl, bands };
      expect(classifyScenicWorldKind(cylSpec)).toBe('oneill-banded');
      const cylRoute = buildScenicTourRoute(cylSpec, ORIGIN, { ground: FLAT_GROUND });
      expect(cylRoute.stops).toHaveLength(5);
      expect(cylRoute.stops[2]?.pos.h).toBeCloseTo(cylSpec.radiusM * 0.82, 0);
      for (const stop of cylRoute.stops) {
        expect(stop.pos.h).toBeLessThanOrEqual(cylSpec.radiusM * 0.86 + 1e-6);
        expect(Math.abs(stop.pos.u)).toBeLessThanOrEqual(cylSpec.widthM * 0.42 + 1e-6);
      }

      // Spline director transit clamps Catmull-Rom overshoot strictly inside h <= 0.86*R and |u| <= 0.42*W.
      const dir = createScenicTourDirector(cylRoute, cylSpec, { reducedMotion: false });
      dir.play();
      for (let i = 0; i < 160; i++) {
        const pose = dir.step(0.4);
        expect(pose.pos.h).toBeLessThanOrEqual(cylSpec.radiusM * 0.86 + 1e-6);
        expect(Math.abs(pose.pos.u)).toBeLessThanOrEqual(cylSpec.widthM * 0.42 + 1e-6);
      }
    }

    // Pluggable world generator profiles tailor titles, captions & stop altitudes cleanly.
    const open = makeOpenRing(3030);
    const archRoute = buildScenicTourRoute({ ...open, generator: 'archipelago-v1' }, ORIGIN, {
      ground: FLAT_GROUND,
    });
    expect(archRoute.generatorId).toBe('archipelago-v1');
    expect(archRoute.title).toContain('Archipelago');
    expect(archRoute.stops[0]?.label).toContain('Lagoon');

    const canyonRoute = buildScenicTourRoute({ ...open, generator: 'canyon-rift-v1' }, ORIGIN, {
      ground: FLAT_GROUND,
    });
    expect(canyonRoute.title).toContain('Canyon Rift');
    expect(canyonRoute.stops[1]?.label).toContain('Mesa');

    const fjordRoute = buildScenicTourRoute({ ...open, generator: 'alpine-fjord-v1' }, ORIGIN, {
      ground: FLAT_GROUND,
    });
    expect(fjordRoute.title).toContain('Alpine Fjord');
    expect(fjordRoute.stops[0]?.label).toContain('Fjord');

    const gardenRoute = buildScenicTourRoute({ ...open, generator: 'terraced-garden-v1' }, ORIGIN, {
      ground: FLAT_GROUND,
    });
    expect(gardenRoute.title).toContain('Terraced Garden');
    expect(gardenRoute.stops[0]?.label).toContain('Canal');

    // Future unregistered/newly registered generators fall back cleanly with readable titles.
    const futureProfile = getScenicGeneratorProfile('volcanic-caldera-v1');
    expect(futureProfile.title).toContain('Volcanic Caldera');
    const unknownProfile = getScenicGeneratorProfile('mystic-dunes-v1');
    expect(unknownProfile.title).toBe('Mystic Dunes Scenic Flyover');
    expect(unknownProfile.stops).toHaveLength(5);
  });
});

describe('scenic-tour hotkey guards, AG3 /w/ lock, ring hot-swap & lazy flag', () => {
  it('enforces collision-free Alt+Shift+U, takeover key guards, AG3 /w/ read-only lock, and ring swaps', () => {
    expect(isSharedWorldPath('/w/habitat')).toBe(true);
    expect(isSharedWorldPath('/r/solo')).toBe(false);

    expect(
      shouldToggleScenicTourKey({
        altKey: true,
        shiftKey: true,
        ctrlKey: false,
        metaKey: false,
        repeat: false,
        isComposing: false,
        code: SCENIC_TOUR_HOTKEY_CODE,
        target: {},
      } as unknown as KeyboardEvent),
    ).toBe(true);

    // Bare KeyU (sky-arch-beacons) and Shift+U (system-space) must NOT toggle scenic-tour.
    expect(
      shouldToggleScenicTourKey({
        altKey: false,
        shiftKey: false,
        ctrlKey: false,
        metaKey: false,
        repeat: false,
        isComposing: false,
        code: SCENIC_TOUR_HOTKEY_CODE,
        target: {},
      } as unknown as KeyboardEvent),
    ).toBe(false);
    expect(
      shouldToggleScenicTourKey({
        altKey: false,
        shiftKey: true,
        ctrlKey: false,
        metaKey: false,
        repeat: false,
        isComposing: false,
        code: SCENIC_TOUR_HOTKEY_CODE,
        target: {},
      } as unknown as KeyboardEvent),
    ).toBe(false);

    expect(
      isPlayerTakeoverKey({
        code: 'KeyW',
        altKey: false,
        ctrlKey: false,
        metaKey: false,
        isComposing: false,
        target: {},
      } as unknown as KeyboardEvent),
    ).toBe(true);
    expect(
      isPlayerTakeoverKey({
        code: 'KeyW',
        altKey: false,
        ctrlKey: false,
        metaKey: false,
        isComposing: false,
        target: { tagName: 'INPUT', type: 'text' },
      } as unknown as KeyboardEvent),
    ).toBe(false);

    // Headless solo playback sends v:1 teleport, then ring swap switches cleanly to O'Neill route.
    const open = makeOpenRing();
    const solo = makeFakeApp(open);
    const ctrl = attachScenicTour(solo.app, {
      pathname: '/r/solo',
      autoStartLoop: false,
      route: buildScenicTourRoute(open, ORIGIN, { ground: FLAT_GROUND }),
    });
    expect(ctrl.play()).toBe(true);
    expect(solo.sentSim.length).toBeGreaterThanOrEqual(2);
    expect(solo.sentSim[0]).toEqual({ v: 1, type: 'setMode', mode: 'fly' });
    expect((solo.sentSim[1] as { v: number; type: string }).v).toBe(1);
    expect((solo.sentSim[1] as { type: string }).type).toBe('teleport');

    // Subsequent step reuses fly mode (does not spam setMode every 60 ms).
    ctrl.next();
    expect(solo.sentSim.filter((m) => (m as { type: string }).type === 'setMode')).toHaveLength(1);

    const oneill = ringSpecFromSeed(99n, 'small', cylinderPresets.islandThree).spec;
    solo.emitRingChange(oneill, ORIGIN);
    expect(ctrl.playing).toBe(false);
    expect(ctrl.route?.kind).toBe('oneill-continuous');
    // Ring swap resets flyModeSent so the new world re-asserts fly mode cleanly on next play.
    expect(ctrl.play()).toBe(true);
    expect(solo.sentSim.filter((m) => (m as { type: string }).type === 'setMode')).toHaveLength(2);
    ctrl.stop();

    // Shared /w/ world strictly blocks play() and never sends teleport messages (AG3).
    const shared = makeFakeApp(open);
    const sharedCtrl = attachScenicTour(shared.app, {
      pathname: '/w/shared-ring',
      autoStartLoop: false,
      route: buildScenicTourRoute(open, ORIGIN, { ground: FLAT_GROUND }),
    });
    expect(sharedCtrl.isSharedWorld).toBe(true);
    expect(sharedCtrl.play()).toBe(false);
    sharedCtrl.next();
    expect(shared.sentSim).toHaveLength(0);
    sharedCtrl.stop();
  });

  it('exports cold-boot-diet-safe ?flags=scenic-tour FeatureFlag', () => {
    expect(scenicTourFlag.name).toBe(SCENIC_TOUR_FLAG);
    expect(scenicTourFlag.task).toBe('scenic-tour-flyover');
    expect(typeof scenicTourFlag.apply).toBe('function');
  });
});
