// Node unit tests for `?flags=scenic-tour` — World-Aware Scenic Routes, Catmull-Rom Spline
// Director, Reduced-Motion Viewpoint Jumps, Instant Take-Over, AG3 /w/ Lock & Lazy Flag.
import {
  deltaPosS,
  type Ground,
  type RingPos,
  type RingSpec,
  type WorldAddress,
} from '@arcward/core';
import { cylinderPresets, ringSpecFromName, ringSpecFromSeed } from '@arcward/ringspec';
import { listWorldGenerators } from '@arcward/worldgen';
import { describe, expect, it, vi } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import scenicTourFlag, { SCENIC_TOUR_FLAG } from '../flags/scenic-tour.ts';
import {
  attachScenicTour,
  isPlayerTakeoverKey,
  isSharedWorldPath,
  SCENIC_TOUR_CSS,
  SCENIC_TOUR_TICK_MS,
  shouldToggleScenicTourKey,
} from './boot.ts';
import {
  createScenicTourDirector,
  interpolateTourPose,
  SCENIC_TOUR_PACE_MULTIPLIERS,
  SCENIC_TOUR_PACES,
  type ScenicTourPace,
} from './director.ts';
import {
  buildScenicTourRoute,
  buildScenicTourShareUrl,
  CYLINDER_MAX_H_FRAC,
  classifyScenicWorldKind,
  computeScenicLegMetrics,
  formatScenicLegDistance,
  getScenicGeneratorProfile,
  hasCuratedScenicGeneratorProfile,
  isScenicPosOnOptionBWindow,
  normalizeOptionBBandPairs,
  SCENIC_ALTITUDE_PROFILE_SCALES,
  SCENIC_ALTITUDE_PROFILES,
  SCENIC_TOUR_CURATED_GENERATORS,
  SCENIC_TOUR_HOTKEY_CODE,
  type ScenicTourStop,
  wrapScenicAbsS,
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

  it('provides curated Scenic Tour v3 itineraries for all 13 built-in generators, Island Three 3+3 banded flythrough, and Calm/Scenic/Brisk pace selector (#3954)', () => {
    // 1. All 11 live + 2 upcoming built-in world generators have dedicated curated itineraries.
    expect(SCENIC_TOUR_CURATED_GENERATORS.length).toBeGreaterThanOrEqual(13);
    for (const id of [
      'ring-v1',
      'archipelago-v1',
      'canyon-rift-v1',
      'alpine-fjord-v1',
      'terraced-garden-v1',
      'volcanic-caldera-v1',
      'coral-atoll-v1',
      'desert-dunes-v1',
      'glacial-icecap-v1',
      'karst-towers-v1',
      'braided-delta-v1',
      'oneill-habitat-v1',
      'oneill-banded-v1',
    ]) {
      const profile = getScenicGeneratorProfile(id);
      expect(profile.generatorId).toBe(id);
      expect(profile.stops).toHaveLength(5);
      expect(profile.title.length).toBeGreaterThan(6);
    }

    // 2. Newly added Desert, Glacial, Karst, and Delta open-ring routes use distinct bespoke titles & copy.
    const baseOpen = makeOpenRing();
    const desertRoute = buildScenicTourRoute(
      { ...baseOpen, generator: 'desert-dunes-v1' },
      ORIGIN,
      { ground: FLAT_GROUND },
    );
    expect(desertRoute.title).toContain('Desert Dunes');
    expect(desertRoute.stops[0]?.label).toContain('Dune');

    const karstRoute = buildScenicTourRoute({ ...baseOpen, generator: 'karst-towers-v1' }, ORIGIN, {
      ground: FLAT_GROUND,
    });
    expect(karstRoute.title).toContain('Karst Towers');

    const deltaRoute = buildScenicTourRoute(
      { ...baseOpen, generator: 'braided-delta-v1' },
      ORIGIN,
      { ground: FLAT_GROUND },
    );
    expect(deltaRoute.title).toContain('Braided River Delta');

    // 3. Dedicated O'Neill Island Three 3+3 Banded Flythrough handles both even (6) and odd (3) bands,
    // landing Stop 1 & Stop 5 squarely on habitable land strips (phase ~ 0.25) and Stop 2 on window mirror vista.
    const cylBase = ringSpecFromSeed(202n, 'small', cylinderPresets.islandThreeBanded).spec;
    for (const bands of [3, 6]) {
      const route = buildScenicTourRoute({ ...cylBase, bands }, ORIGIN, { ground: FLAT_GROUND });
      expect(route.kind).toBe('oneill-banded');
      expect(route.title).toContain('3+3 Banded Flythrough');
      expect(route.stops[0]?.label).toBe('Land Strip Overlook');
      expect(route.stops[1]?.label).toContain('45° Mirror');
      expect(route.stops[2]?.label).toBe('High Zero-G Axis Panorama');
      expect(route.stops[3]?.label).toBe('End-Cap Basin Approach');
      expect(route.stops[4]?.label).toBe('Opposite Land Strip Ridge');
      // Verify Stop 5 lands cleanly inside a habitable land strip (phase in [0.1, 0.4]).
      const stop5 = route.stops[4];
      const sAbs5 = (stop5?.pos.ts0 ?? 0) * 64 + (stop5?.pos.s ?? 0);
      const bandPhase5 = ((sAbs5 / cylBase.circumferenceM) * 3) % 1;
      expect(bandPhase5).toBeGreaterThan(0.1);
      expect(bandPhase5).toBeLessThan(0.4);
    }

    // 4. Tour Pace Selector (Calm | Scenic | Brisk) scales progression speed cleanly.
    expect(SCENIC_TOUR_PACES).toEqual(['calm', 'scenic', 'brisk']);
    expect(SCENIC_TOUR_PACE_MULTIPLIERS.calm).toBeLessThan(SCENIC_TOUR_PACE_MULTIPLIERS.scenic);
    expect(SCENIC_TOUR_PACE_MULTIPLIERS.brisk).toBeGreaterThan(SCENIC_TOUR_PACE_MULTIPLIERS.scenic);

    const route = buildScenicTourRoute(baseOpen, ORIGIN, { ground: FLAT_GROUND });
    const calmDir = createScenicTourDirector(route, baseOpen, { pace: 'calm' });
    const briskDir = createScenicTourDirector(route, baseOpen, { pace: 'brisk' });
    calmDir.play();
    briskDir.play();
    for (let i = 0; i < 10; i++) {
      calmDir.step(0.5);
      briskDir.step(0.5);
    }
    expect(calmDir.snapshot().pace).toBe('calm');
    expect(calmDir.snapshot().phase).toBe('dwell'); // 5s * 0.6 = 3.0s < 4.5s dwell
    expect(briskDir.snapshot().pace).toBe('brisk');
    expect(briskDir.snapshot().phase).toBe('transit'); // 5s * 1.75 = 8.75s > 4.5s dwell

    // Controller setPace updates live snapshot cleanly.
    const solo = makeFakeApp(baseOpen);
    const ctrl = attachScenicTour(solo.app, {
      pathname: '/r/pace-test',
      autoStartLoop: false,
      route,
    });
    expect(ctrl.pace).toBe('scenic');
    ctrl.setPace('brisk');
    expect(ctrl.pace).toBe('brisk');
    expect(ctrl.snapshot()?.pace).toBe('brisk');
    ctrl.stop();
  });

  it('Scenic Tour v4 covers all 18 live @arcward/worldgen generators, strict Option B land-strip stops & 0.85*R cap, 3 altitude profiles, leg ETA & Copy Tour Link', async () => {
    // 1. Every live built-in generator in @arcward/worldgen (18+) has a curated Scenic Tour v4 itinerary.
    const liveIds = listWorldGenerators().map((g) => g.id);
    expect(liveIds.length).toBeGreaterThanOrEqual(18);
    expect(SCENIC_TOUR_CURATED_GENERATORS.length).toBeGreaterThanOrEqual(18);
    const baseOpen = makeOpenRing(4040);
    // A generator added without a hand-written itinerary still gets a derived five-stop tour, so
    // adding one in @arcward/worldgen never turns main red here (AGENTS.md rule 8, #3183).
    for (const id of SCENIC_TOUR_CURATED_GENERATORS) expect(liveIds).toContain(id);
    expect(getScenicGeneratorProfile('badlands-hoodoos-v1').title).toContain('Hoodoos');
    const derived = getScenicGeneratorProfile('not-yet-curated-v1');
    expect(derived.generatorId).toBe('not-yet-curated-v1');
    expect(derived.stops).toHaveLength(5);
    expect(derived.title).toContain('Scenic Flyover');
    for (const id of liveIds) {
      const profile = getScenicGeneratorProfile(id);
      expect(profile.generatorId).toBe(id);
      expect(profile.stops).toHaveLength(5);
      const route = buildScenicTourRoute({ ...baseOpen, generator: id }, ORIGIN, {
        ground: FLAT_GROUND,
      });
      expect(route.stops).toHaveLength(5);
      expect(route.generatorId).toBe(id);
    }

    // Spot-check the 5 newly curated v4 generators.
    expect(getScenicGeneratorProfile('fist-of-god-v1').title).toContain('Impact Spire');
    expect(getScenicGeneratorProfile('mesa-buttes-v1').title).toContain('Mesas');
    expect(getScenicGeneratorProfile('basalt-columns-v1').title).toContain('Basalt Columns');
    expect(getScenicGeneratorProfile('salt-flats-v1').title).toContain('Salt Flats');
    expect(getScenicGeneratorProfile('cloud-forest-v1').title).toContain('Cloud Forest');

    // 2. Every single O'Neill Option B stop (1..5) stays on a solid Land Strip (phase in (0, 0.5))
    // and strictly <= 0.85 * R across both even (6) and odd (3) band counts & all 3 altitude profiles.
    expect(CYLINDER_MAX_H_FRAC).toBe(0.85);
    const cylBase = ringSpecFromSeed(303n, 'small', cylinderPresets.islandThreeBanded).spec;
    for (const bands of [3, 6]) {
      for (const altProfile of SCENIC_ALTITUDE_PROFILES) {
        const cylSpec: RingSpec = { ...cylBase, bands };
        const cylRoute = buildScenicTourRoute(cylSpec, ORIGIN, {
          ground: FLAT_GROUND,
          altitudeProfile: altProfile,
        });
        expect(cylRoute.altitudeProfile).toBe(altProfile);
        for (const stop of cylRoute.stops) {
          expect(stop.pos.h).toBeLessThanOrEqual(cylSpec.radiusM * 0.85 + 1e-6);
          const absS = stop.pos.ts0 * 64 + stop.pos.s;
          const bandPhase = ((((absS / cylSpec.circumferenceM) * 3) % 1) + 1) % 1;
          expect(bandPhase).toBeGreaterThan(0.05);
          expect(bandPhase).toBeLessThan(0.49);
        }
      }
    }

    // 3. Altitude profiles (Ridge Skim < Vista Cruise < High Panorama) scale open-ring stop AGL cleanly.
    expect(SCENIC_ALTITUDE_PROFILES).toEqual(['ridge-skim', 'vista-cruise', 'high-panorama']);
    expect(SCENIC_ALTITUDE_PROFILE_SCALES['ridge-skim']).toBeLessThan(
      SCENIC_ALTITUDE_PROFILE_SCALES['vista-cruise'],
    );
    expect(SCENIC_ALTITUDE_PROFILE_SCALES['high-panorama']).toBeGreaterThan(
      SCENIC_ALTITUDE_PROFILE_SCALES['vista-cruise'],
    );
    const lowRoute = buildScenicTourRoute(baseOpen, ORIGIN, {
      ground: FLAT_GROUND,
      altitudeProfile: 'ridge-skim',
    });
    const midRoute = buildScenicTourRoute(baseOpen, ORIGIN, {
      ground: FLAT_GROUND,
      altitudeProfile: 'vista-cruise',
    });
    const highRoute = buildScenicTourRoute(baseOpen, ORIGIN, {
      ground: FLAT_GROUND,
      altitudeProfile: 'high-panorama',
    });
    expect(lowRoute.stops[4]?.pos.h ?? 0).toBeLessThan(midRoute.stops[4]?.pos.h ?? 0);
    expect(highRoute.stops[4]?.pos.h ?? 0).toBeGreaterThan(midRoute.stops[4]?.pos.h ?? 0);

    // 4. Leg distance & ETA metrics + shareable Tour URL + controller setAltitudeProfile / copyTourLink.
    const [firstStop, secondStop] = midRoute.stops;
    if (!firstStop || !secondStop) throw new Error('expected at least 2 tour stops');
    const metrics = computeScenicLegMetrics(firstStop, secondStop, baseOpen.circumferenceM, 1.0);
    expect(metrics.distanceM).toBeGreaterThan(100);
    expect(metrics.etaS).toBeGreaterThanOrEqual(1);
    expect(formatScenicLegDistance(420)).toBe('420 m');
    expect(formatScenicLegDistance(1_460)).toBe('1.5 km');

    const copied: string[] = [];
    const solo = makeFakeApp({ ...baseOpen, generator: 'cloud-forest-v1' });
    const ctrl = attachScenicTour(solo.app, {
      pathname: '/r/tepui-tour',
      baseHref: 'https://arcward.app/r/tepui-tour?flags=scenic-tour',
      autoStartLoop: false,
      ground: FLAT_GROUND,
      copyText: (text) => {
        copied.push(text);
      },
    });
    ctrl.goTo(2);
    ctrl.setAltitudeProfile('high-panorama');
    expect(ctrl.altitudeProfile).toBe('high-panorama');
    expect(ctrl.snapshot()?.stopIndex).toBe(2);
    expect(ctrl.snapshot()?.legDistanceM ?? 0).toBeGreaterThan(0);
    expect(ctrl.snapshot()?.legEtaS ?? 0).toBeGreaterThanOrEqual(1);

    const shareUrl = ctrl.getTourShareUrl();
    expect(shareUrl).not.toBeNull();
    expect(shareUrl).toContain('flags=scenic-tour');
    expect(shareUrl).toContain('generator=cloud-forest-v1');
    expect(shareUrl).toContain('tourStop=3');
    expect(shareUrl).toContain('tourAlt=high-panorama');
    expect(await ctrl.copyTourLink()).toBe(true);
    expect(copied).toEqual([shareUrl]);

    const directUrl = buildScenicTourShareUrl(baseOpen, firstStop, {
      baseHref: 'https://arcward.app/r/demo?flags=craft',
      pace: 'calm',
    });
    expect(directUrl).toContain('flags=craft%2Cscenic-tour');
    expect(directUrl).toContain('tourPace=calm');

    // #5106 CSS hygiene & #3160 forced-colors button/hover/focus-visible parity.
    expect(SCENIC_TOUR_CSS).not.toContain('!important');
    expect(SCENIC_TOUR_CSS).toContain('background: ButtonFace;');
    expect(SCENIC_TOUR_CSS).toContain('color: ButtonText;');
    expect(SCENIC_TOUR_CSS).toContain('.aw-st-copy-btn:hover');
    expect(SCENIC_TOUR_CSS).toContain('outline: 2px solid Highlight;');
    ctrl.stop();
  });

  it('supports v6 26 curated live generator itineraries (+ 27+ future fallback), Option B even/odd/defaulted Land-Strip & <=0.85*R safety, and Clean View / IME / modal / forced-colors parity', () => {
    // 1. All 26 live built-in worldgen generators (including bioluminescent-fjords-v1 & redwood-calderas-v1) have bespoke 5-stop itineraries.
    const liveGens = listWorldGenerators();
    expect(liveGens.length).toBeGreaterThanOrEqual(26);
    expect(SCENIC_TOUR_CURATED_GENERATORS.length).toBe(27);
    for (const g of liveGens) {
      expect(hasCuratedScenicGeneratorProfile(g.id)).toBe(true);
      const profile = getScenicGeneratorProfile(g.id);
      expect(profile.generatorId).toBe(g.id);
      expect(profile.title.length).toBeGreaterThan(0);
      expect(profile.stops).toHaveLength(5);
    }
    for (const id of [
      'badlands-hoodoos-v1',
      'glacial-lagoons-v1',
      'sea-stacks-v1',
      'limestone-cenotes-v1',
      'mangrove-deltas-v1',
      'obsidian-steppes-v1',
      'bioluminescent-fjords-v1',
      'redwood-calderas-v1',
    ]) {
      expect(SCENIC_TOUR_CURATED_GENERATORS).toContain(id);
      const profile = getScenicGeneratorProfile(id);
      expect(profile.title).not.toMatch(/Scenic Flyover$/);
      expect(profile.stops).toHaveLength(5);
    }
    // Future 27+ slugs fall back cleanly to title-cased derived itineraries.
    expect(hasCuratedScenicGeneratorProfile('aurora-glaciers-v1')).toBe(false);
    const futureProfile = getScenicGeneratorProfile('aurora-glaciers-v1');
    expect(futureProfile.title).toBe('Aurora Glaciers Scenic Flyover');
    expect(futureProfile.stops).toHaveLength(5);

    // CSS hygiene: 4-selector Clean View, zero !important, forced-colors :hover:not(:disabled) & CanvasText container border.
    expect(SCENIC_TOUR_CSS).not.toMatch(/!important/i);
    expect(SCENIC_TOUR_CSS).toContain('.aw-ui.aw-clean .aw-st-root');
    expect(SCENIC_TOUR_CSS).toContain('border: 1px solid CanvasText');
    expect(SCENIC_TOUR_CSS).toContain('.aw-st-btn:hover:not(:disabled)');
    expect(SCENIC_TOUR_CSS).toContain('.aw-st-btn[aria-pressed="true"]:hover:not(:disabled)');

    // 2. Option B even (6), odd (3), and defaulted oneill-banded-v1 normalize to 3L+3W; every stop stays on Land Strips & <= 0.85*R across all 3 altitude profiles.
    const baseCyl = ringSpecFromSeed(404n, 'small', cylinderPresets.islandThreeBanded).spec;
    const defaultedBanded: RingSpec = {
      ...baseCyl,
      generator: 'oneill-banded-v1',
      bands: undefined as unknown as number,
    };
    expect(normalizeOptionBBandPairs({ ...baseCyl, bands: 6 })).toBe(3);
    expect(normalizeOptionBBandPairs({ ...baseCyl, bands: 3 })).toBe(3);
    expect(normalizeOptionBBandPairs(defaultedBanded)).toBe(3);
    expect(classifyScenicWorldKind(defaultedBanded)).toBe('oneill-banded');
    expect(normalizeOptionBBandPairs(makeOpenRing(707))).toBe(0);

    for (const spec of [{ ...baseCyl, bands: 6 }, { ...baseCyl, bands: 3 }, defaultedBanded]) {
      // Confirm window detector catches a glass-strip coordinate and accepts land-strip stops.
      expect(
        isScenicPosOnOptionBWindow(spec, {
          ts0: 0,
          s: (spec.circumferenceM * 0.75) / 3,
          u: 0,
          h: 40,
        }),
      ).toBe(true);
      for (const altitudeProfile of SCENIC_ALTITUDE_PROFILES) {
        const route = buildScenicTourRoute(spec, ORIGIN, { ground: FLAT_GROUND, altitudeProfile });
        expect(route.kind).toBe('oneill-banded');
        expect(route.stops).toHaveLength(5);
        for (const stop of route.stops) {
          expect(isScenicPosOnOptionBWindow(spec, stop.pos)).toBe(false);
          expect(stop.pos.h).toBeLessThanOrEqual(spec.radiusM * CYLINDER_MAX_H_FRAC + 1e-6);
          expect(Math.abs(stop.pos.u)).toBeLessThanOrEqual(spec.widthM * 0.42 + 1e-6);
        }
      }
    }

    // 3. Hotkey & takeover guards reject IME keyCode 229, defaultPrevented, ARIA textbox, [aria-modal="true"], html.aw-clean & body.aw-clean.
    expect(
      shouldToggleScenicTourKey({
        altKey: true,
        shiftKey: true,
        ctrlKey: false,
        metaKey: false,
        repeat: false,
        isComposing: false,
        keyCode: 229,
        defaultPrevented: false,
        code: SCENIC_TOUR_HOTKEY_CODE,
        target: {},
      } as unknown as KeyboardEvent),
    ).toBe(false);
    expect(
      shouldToggleScenicTourKey(
        {
          altKey: true,
          shiftKey: true,
          ctrlKey: false,
          metaKey: false,
          repeat: false,
          isComposing: false,
          defaultPrevented: false,
          code: SCENIC_TOUR_HOTKEY_CODE,
          target: {},
        } as unknown as KeyboardEvent,
        {
          documentElement: { classList: { contains: () => false } },
          body: { classList: { contains: (c: string) => c === 'aw-clean' } },
          querySelector: () => null,
        } as unknown as Document,
      ),
    ).toBe(false);
    expect(
      shouldToggleScenicTourKey(
        {
          altKey: true,
          shiftKey: true,
          ctrlKey: false,
          metaKey: false,
          repeat: false,
          isComposing: false,
          defaultPrevented: false,
          code: SCENIC_TOUR_HOTKEY_CODE,
          target: {},
        } as unknown as KeyboardEvent,
        {
          documentElement: { classList: { contains: () => false } },
          body: { classList: { contains: () => false } },
          querySelector: (sel: string) => (sel === '[aria-modal="true"]:not([hidden])' ? {} : null),
        } as unknown as Document,
      ),
    ).toBe(false);
    expect(
      isPlayerTakeoverKey({
        code: 'KeyW',
        isComposing: false,
        keyCode: 229,
        altKey: false,
        ctrlKey: false,
        metaKey: false,
        target: {},
      } as unknown as KeyboardEvent),
    ).toBe(false);

    // 4. Clean View & forced-colors CSS parity assertions.
    expect(SCENIC_TOUR_CSS).toContain('html.aw-clean .aw-st-root');
    expect(SCENIC_TOUR_CSS).toContain('body.aw-clean .aw-st-root');
    expect(SCENIC_TOUR_CSS).toContain('.aw-st-btn:disabled');
    expect(SCENIC_TOUR_CSS).toContain('color: GrayText;');
    expect(SCENIC_TOUR_CSS).toContain('opacity: 1;');
    expect(SCENIC_TOUR_CSS).toContain('.aw-st-btn[aria-pressed="true"]:focus-visible');
  });

  it('guards prototype generator keys, wraps extreme ts0 = 1e305 safely, enforces strict http(s) share URLs, and adds 5th Clean View selector + mobile tap targets (v5)', () => {
    // 1. Prototype keys ('toString', 'constructor', '__proto__') must NOT crash getScenicGeneratorProfile or buildScenicTourRoute!
    const open = makeOpenRing(5050);
    for (const protoKey of ['toString', 'constructor', '__proto__']) {
      expect(hasCuratedScenicGeneratorProfile(protoKey)).toBe(false);
      const profile = getScenicGeneratorProfile(protoKey);
      expect(profile.stops).toHaveLength(5);
      expect(profile.title).toContain('Scenic Flyover');
      const route = buildScenicTourRoute({ ...open, generator: protoKey }, ORIGIN, {
        ground: FLAT_GROUND,
      });
      expect(route.stops).toHaveLength(5);
    }

    // 2. Overflow-safe wrapScenicAbsS handles extreme ts0 = 1e305 across Option B window detection & leg metrics.
    const circ = 24_576;
    const wrapped = wrapScenicAbsS({ ts0: 1e305, s: 12 }, circ);
    expect(Number.isFinite(wrapped)).toBe(true);
    expect(wrapped).toBeGreaterThanOrEqual(0);
    expect(wrapped).toBeLessThan(circ);

    const route = buildScenicTourRoute(open, ORIGIN, { ground: FLAT_GROUND });
    const s0 = route.stops[0];
    const s1 = route.stops[1];
    if (!s0 || !s1) throw new Error('expected tour stops');
    const extremeMetrics = computeScenicLegMetrics(
      { ...s0, pos: { ts0: 1e305, s: 10, u: 0, h: 20 } },
      { ...s1, pos: { ts0: 1e305, s: 90, u: 0, h: 20 } },
      circ,
      1.0,
    );
    expect(Number.isFinite(extremeMetrics.distanceM)).toBe(true);
    expect(extremeMetrics.etaS).toBeGreaterThanOrEqual(1);

    // 3. Share URL enforces strict http(s) protocol, rejects protocol-relative '//' pathname, and sanitizes non-finite coords.
    const jsUrl = buildScenicTourShareUrl(
      open,
      { ...s0, pos: { ts0: 1e305, s: 10, u: Number.NaN, h: Number.POSITIVE_INFINITY } },
      { baseHref: 'javascript:alert(1)', pathname: '//evil.example/hijack' },
    );
    expect(jsUrl.startsWith('https://arcward.app/r/')).toBe(true);
    expect(jsUrl).not.toContain('evil.example');
    expect(jsUrl).not.toContain('NaN');
    expect(jsUrl).not.toContain('Infinity');

    // 4. 5th Clean View selector + mobile 36px tap target + throwing readLiveView isolation.
    expect(SCENIC_TOUR_CSS).toContain('.aw-clean .aw-st-root');
    expect(SCENIC_TOUR_CSS).toContain('overflow-wrap: anywhere;');
    expect(SCENIC_TOUR_CSS).toContain('min-height: 36px;');

    const throwingApp = {
      spec: open,
      flags: [SCENIC_TOUR_FLAG],
      sim: { send: () => {} },
      readLiveView: () => {
        throw new Error('live view boom');
      },
      readCurrentView: () => {
        throw new Error('current view boom');
      },
    } as unknown as App;
    const ctrl = attachScenicTour(throwingApp, {
      pathname: '/r/safe-pos',
      autoStartLoop: false,
      ground: FLAT_GROUND,
    });
    expect(ctrl.route?.stops).toHaveLength(5);
    ctrl.stop();
  });

  it('guards 100dvw CSS, extreme ts0 overflow, tickMs NaN clamp, hidden-tab timer pause, NaN goTo, and control chars in share URLs', () => {
    expect(SCENIC_TOUR_CSS).toContain('calc(100dvw - 24px)');
    expect(SCENIC_TOUR_CSS).not.toContain('100vw');

    // Exact modular wrap stays finite at ts0 = 1e305 with huge circumferenceM.
    const hugeCirc = 1e307;
    const wrappedHuge = wrapScenicAbsS({ ts0: 1e305, s: 1e306 }, hugeCirc);
    expect(Number.isFinite(wrappedHuge)).toBe(true);
    expect(wrappedHuge).toBeGreaterThanOrEqual(0);
    expect(wrappedHuge).toBeLessThan(hugeCirc);
    expect(wrapScenicAbsS(null as unknown as RingPos, 10_000)).toBe(0);
    expect(normalizeOptionBBandPairs([] as unknown as RingSpec)).toBe(0);
    expect(classifyScenicWorldKind([] as unknown as RingSpec)).toBe('ringworld');

    // Share URL rejects control chars in baseHref/pathname and tolerates null opts + -0 coords.
    const open = ringSpecFromName('scenic-hardening', { ringClass: 'ringlet' }).spec;
    const route = buildScenicTourRoute(
      open,
      { ts0: 0, s: 0, u: 0, h: 12 },
      { ground: FLAT_GROUND },
    );
    const stop0 = route.stops[0] as ScenicTourStop;
    const urlNull = buildScenicTourShareUrl(
      open,
      { ...stop0, pos: { ts0: -0, s: -0, u: -0, h: -0 } },
      null as unknown as Parameters<typeof buildScenicTourShareUrl>[2],
    );
    expect(urlNull.startsWith('https://arcward.app/r/')).toBe(true);
    expect(urlNull).not.toContain('-0');

    const urlCtrl = buildScenicTourShareUrl(open, stop0, {
      baseHref: 'https://evil.example/\r\nX-Hdr: 1',
      pathname: '/r/good\n/bad',
    });
    expect(urlCtrl.startsWith('https://arcward.app/r/')).toBe(true);

    // Director guards invalid pace ('toString') and NaN goTo / interpolateTourPose without crashing.
    const dir = createScenicTourDirector(route, open, {
      pace: 'toString' as unknown as ScenicTourPace,
    });
    expect(dir.snapshot().pace).toBe('scenic');
    expect(() => dir.goTo(Number.NaN)).not.toThrow();
    expect(dir.snapshot().stopIndex).toBe(0);
    const interpEmpty = interpolateTourPose([], 0, Number.NaN, 0);
    expect(interpEmpty.pos).toEqual({ ts0: 0, s: 0, u: 0, h: 0 });

    // attachScenicTour clamps tickMs: NaN cleanly and skips interval stepping when document is hidden.
    let capturedIntervalMs = -1;
    const intervalTicks: Array<() => void> = [];
    let hidden = true;
    const fakeDoc = {
      get hidden() {
        return hidden;
      },
      get visibilityState() {
        return hidden ? 'hidden' : 'visible';
      },
      dispatchEvent: () => true,
    } as unknown as Document;
    const fakeWin = {
      location: { pathname: '/r/test', href: 'https://arcward.app/r/test' },
      addEventListener: () => {},
      removeEventListener: () => {},
      setInterval: (cb: () => void, ms: number) => {
        intervalTicks.push(cb);
        capturedIntervalMs = ms;
        return 42;
      },
      clearInterval: () => {},
    } as unknown as Window;
    const sent: unknown[] = [];
    const fakeApp = {
      spec: open,
      flags: [SCENIC_TOUR_FLAG],
      sim: {
        send: (m: unknown) => sent.push(m),
      },
      readLiveView: () => ({ pos: { ts0: 0, s: 0, u: 0, h: 12 }, look: [0, 0] }),
    } as unknown as App;
    const ctrl = attachScenicTour(fakeApp, {
      doc: fakeDoc,
      win: fakeWin,
      tickMs: Number.NaN,
      ground: FLAT_GROUND,
    });
    expect(capturedIntervalMs).toBe(SCENIC_TOUR_TICK_MS);
    ctrl.play();
    const beforeHiddenCount = sent.length;
    for (const cb of intervalTicks) cb();
    expect(sent.length).toBe(beforeHiddenCount);
    hidden = false;
    for (const cb of intervalTicks) cb();
    expect(sent.length).toBeGreaterThan(beforeHiddenCount);
    ctrl.stop();
  });
});
