// Tests for `#5989` Ring Atlas Journey Planner covering seam crossings, boundaries,
// missing/locked craft & forecasts, paused clocks, blocked detours, lifecycle & ring swaps.
import { fromAbsS, PROTOCOL_VERSION, type RingSpec } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import type { App, AppRingUpdate, LiveViewPose } from '../app.ts';
import { publishCraftTelemetry } from '../craft/bridge.ts';
import { attachRingAtlas } from './boot.ts';
import {
  buildJourneyCandidates,
  createDefaultJourneyEnvironment,
  MAX_TOTAL_PLAN_SAMPLES,
  planJourney,
  planJourneyAsync,
  resolveJourneyVehicleAvailability,
} from './journey-planner.ts';
import type { JourneyEnvironmentAdapter, JourneyPlaceCandidate } from './journey-types.ts';

function makeSpec(overrides: Partial<RingSpec> = {}): RingSpec {
  return { ...ringSpecFromName('amber-hollow').spec, ...overrides } as RingSpec;
}

function makeFakeApp(spec: RingSpec, flags = ['ring-atlas', 'weather']) {
  const sent: unknown[] = [];
  const atlasListeners = new Set<(m: unknown) => void>();
  const ringListeners = new Set<(u: AppRingUpdate) => void>();
  const live: LiveViewPose = {
    tick: 1,
    pos: fromAbsS(1_000, spec.circumferenceM, 0, 10),
    look: [0, 0],
  };
  let curSpec = spec;
  const app = {
    get spec() {
      return curSpec;
    },
    address: { ring: spec.name, overrides: {}, flags },
    flags,
    readLiveView: () => live,
    readCurrentView: () => ({ ...live, timeS: 3_600, mode: 'walk' as const }),
    sim: {
      send: (m: unknown) => sent.push(m),
      on: (type: string, fn: (m: unknown) => void) => {
        if (type === 'atlas') atlasListeners.add(fn);
        return () => atlasListeners.delete(fn);
      },
    },
    onRingChange: (fn: (u: AppRingUpdate) => void) => {
      ringListeners.add(fn);
      return () => ringListeners.delete(fn);
    },
  } as unknown as App;
  return {
    app,
    sent,
    emitAtlas: (snap: unknown) => {
      for (const fn of atlasListeners) fn({ v: 1, type: 'atlas', snapshot: snap });
    },
    triggerRingSwap: (nextSpec: RingSpec) => {
      curSpec = nextSpec;
      const update: AppRingUpdate = {
        spec: nextSpec,
        address: { ring: nextSpec.name, overrides: {}, flags },
        spawn: fromAbsS(500, nextSpec.circumferenceM, 0, 10),
        look: [0, 0],
        timeS: 0,
        mode: 'walk',
        fromClass: 'small',
        toClass: 'small',
        keepView: false,
      };
      for (const fn of ringListeners) fn(update);
    },
  };
}

interface FakeEl {
  tagName: string;
  className: string;
  textContent: string;
  value: string;
  hidden: boolean;
  disabled: boolean;
  open: boolean;
  focused?: boolean;
  children: FakeEl[];
  listeners: Map<string, Set<(e: unknown) => void>>;
  setAttribute(k: string, v: string): void;
  getAttribute(k: string): string | null;
  removeAttribute(k: string): void;
  appendChild(c: FakeEl): FakeEl;
  replaceChildren(...kids: FakeEl[]): void;
  addEventListener(t: string, fn: (e: unknown) => void): void;
  removeEventListener(t: string, fn: (e: unknown) => void): void;
  querySelectorAll(sel: string): FakeEl[];
  focus(): void;
  click(): void;
  showModal(): void;
  close(): void;
  remove(): void;
}

function makeFakeDom() {
  const all: FakeEl[] = [];
  const makeNode = (tag: string): FakeEl => {
    const attrs = new Map<string, string>();
    const el: FakeEl = {
      tagName: tag.toUpperCase(),
      className: '',
      textContent: '',
      value: '',
      hidden: false,
      disabled: false,
      open: false,
      children: [],
      listeners: new Map(),
      setAttribute(k, v) {
        attrs.set(k, v);
      },
      getAttribute: (k) => attrs.get(k) ?? null,
      removeAttribute(k) {
        attrs.delete(k);
      },
      appendChild(c) {
        el.children.push(c);
        return c;
      },
      replaceChildren(...kids) {
        el.children = [...kids];
      },
      addEventListener(t, fn) {
        let s = el.listeners.get(t);
        if (!s) {
          s = new Set();
          el.listeners.set(t, s);
        }
        s.add(fn);
      },
      removeEventListener(t, fn) {
        el.listeners.get(t)?.delete(fn);
      },
      querySelectorAll(sel) {
        const res: FakeEl[] = [];
        const walk = (n: FakeEl) => {
          for (const c of n.children) {
            if (sel === 'button:not(:disabled)' && c.tagName === 'BUTTON' && !c.disabled)
              res.push(c);
            walk(c);
          }
        };
        walk(el);
        return res;
      },
      focus() {
        el.focused = true;
      },
      click() {
        if (!el.disabled) for (const fn of el.listeners.get('click') ?? []) fn({});
      },
      showModal() {
        el.open = true;
      },
      close() {
        el.open = false;
      },
      remove: () => {},
    };
    return el;
  };
  const doc = {
    head: makeNode('head'),
    body: makeNode('body'),
    createElement: (tag: string) => {
      const n = makeNode(tag);
      all.push(n);
      return n;
    },
    createElementNS: (_ns: string, tag: string) => {
      const n = makeNode(tag);
      all.push(n);
      return n;
    },
    getElementById: () => null,
    querySelector: () => null,
    addEventListener: () => {},
    removeEventListener: () => {},
  } as unknown as Document;
  return { doc, all };
}

function flatEnv(overrides: Partial<JourneyEnvironmentAdapter> = {}): JourneyEnvironmentAdapter {
  return {
    weatherAvailable: true,
    forecastHorizonS: 3 * 86_400,
    sampleTerrainAndWater: () => ({
      available: true,
      heightM: 20,
      waterKind: 'none',
      waterSurfaceM: Number.NaN,
    }),
    sampleLight: () => ({ sunVisible: 1, skyLight: 1 }),
    sampleWeather: () => ({
      precipKind: 'none',
      precipRate: 0,
      windSpeedMps: 4,
      visibilityM: 60_000,
    }),
    ...overrides,
  };
}

function place(
  id: string,
  name: string,
  pos: ReturnType<typeof fromAbsS>,
  category = 'structures',
  source: JourneyPlaceCandidate['source'] = 'landmark',
  attractionScore = 4,
  summary = name,
): JourneyPlaceCandidate {
  return { id, name, category, source, pos, summary, addressUrl: '', attractionScore };
}

describe('ring-atlas Journey Planner (#5989)', () => {
  it('compares Direct vs Scenic with deduplicated stops, storm & dusk warnings, addresses, and distinct travelled distance', () => {
    const spec = makeSpec({ circumferenceM: 100_000, widthM: 32_000 });
    const lakePos = fromAbsS(2_600, spec.circumferenceM, 1_400, 12);
    const ruinPos = fromAbsS(4_200, spec.circumferenceM, 0, 220);

    const plan = planJourney({
      spec,
      originPos: fromAbsS(1_000, spec.circumferenceM, 0, 20),
      destination: place('ruin-1', 'Builder Ruin', ruinPos, 'structures', 'landmark'),
      clock: { nowMs: 1_700_000_000_000, nowGameS: 10_000, rate: 1 },
      availability: { unlockedModes: ['walk', 'flycycle'], lockedModes: [] },
      requestedMode: 'flycycle',
      landmarks: [],
      curatedWaypoints: [],
      extraCandidates: [
        place(
          'poi:mirror-lake',
          'Mirror Lake',
          lakePos,
          'coast',
          'watched',
          5,
          'Calm highland lake shore before the final climb',
        ),
        place(
          'dup:mirror-lake-2',
          'Mirror Lake Shore',
          fromAbsS(2_640, spec.circumferenceM, 1_410, 12),
          'bookmark',
          'bookmark',
          5,
        ),
        place(
          'poi:ridge-overlook',
          'Ridge Overlook',
          fromAbsS(3_100, spec.circumferenceM, 1_100, 180),
          'peaks',
          'landmark',
          4,
        ),
      ],
      env: flatEnv({
        sampleLight: (pos, t) => ({
          sunVisible: Math.abs(pos.s - ruinPos.s) < 50 && t > 10_018 ? 0.25 : 1,
          skyLight: 1,
        }),
        sampleWeather: (pos) =>
          Math.abs(pos.u - lakePos.u) < 100
            ? {
                precipKind: 'rain',
                precipRate: 0.6,
                windSpeedMps: 22,
                visibilityM: 1_800,
                stormDue: { kind: 'rain', startS: 10_008, endS: 10_950 },
              }
            : { precipKind: 'none', precipRate: 0, windSpeedMps: 5, visibilityM: 80_000 },
      }),
    });

    expect(plan.options.length).toBe(2);
    const [direct, scenic] = plan.options;
    expect(direct && scenic).toBeTruthy();
    if (!direct || !scenic) return;
    expect(scenic.travelledM).toBeGreaterThan(direct.travelledM);
    expect(scenic.straightLineM).toBeCloseTo(direct.straightLineM, 2);
    expect(scenic.stops.filter((s) => s.name.includes('Mirror Lake')).length).toBe(1);
    expect(scenic.stops[0]?.attractionReason).toContain('lake');
    expect(scenic.destinationAddress).toContain('/r/amber-hollow');
    expect(
      scenic.warnings.some((w) => w.code === 'storm' && w.locationName === 'Mirror Lake'),
    ).toBe(true);
    expect(scenic.arrivalLight).toBe('twilight');
    expect(scenic.warnings.some((w) => w.code === 'dusk_arrival')).toBe(true);
    expect(scenic.etaMaxS ?? -1).toBeGreaterThanOrEqual(scenic.etaMinS ?? 0);
  });

  it('handles seam crossing, origin==dest, cylinder boundary, blocked direct bypass, no vehicle, missing forecast, paused clock & unsampled gaps', () => {
    const spec = makeSpec({ circumferenceM: 24_000, widthM: 10_000, ends: 'caps', bands: 6 });

    const seamPlan = planJourney({
      spec,
      originPos: fromAbsS(23_800, 24_000, 0, 10),
      destination: place('seam-dest', 'Seam Post', fromAbsS(200, 24_000, 0, 10)),
      availability: { unlockedModes: ['walk'], lockedModes: [] },
      landmarks: [],
      curatedWaypoints: [],
      env: flatEnv(),
    });
    expect(seamPlan.options[0]?.straightLineM).toBeCloseTo(400, 0);

    const sameSpot = planJourney({
      spec,
      originPos: fromAbsS(1_000, 24_000, 0, 15),
      destination: place('here', 'Here', fromAbsS(1_000.5, 24_000, 0, 15), 'pin', 'pin'),
      availability: { unlockedModes: ['walk'], lockedModes: [] },
      env: flatEnv(),
    });
    expect(sameSpot.atDestination).toBe(true);
    expect(sameSpot.options.length).toBe(1);
    expect(sameSpot.options[0]?.etaMinS).toBe(0);

    const winPlan = planJourney({
      spec,
      originPos: fromAbsS(2_000, 24_000, 4_950, 10),
      destination: place('beyond-win', 'Far Shore', fromAbsS(6_000, 24_000, 4_950, 10), 'coasts'),
      availability: { unlockedModes: ['walk'], lockedModes: [] },
      landmarks: [],
      curatedWaypoints: [],
      env: flatEnv(),
    });
    expect(winPlan.options[0]?.feasible).toBe(false);
    expect(winPlan.options[0]?.etaMinS).toBeNull();
    expect(winPlan.options[0]?.warnings.some((w) => w.code === 'end_cap_boundary')).toBe(true);
    expect(winPlan.options[0]?.warnings.some((w) => w.code === 'window_strip')).toBe(true);

    const bypass = planJourney({
      spec,
      originPos: fromAbsS(1_000, 24_000, 0, 10),
      destination: place('far-ruin', 'Far Ruin', fromAbsS(2_200, 24_000, 0, 10)),
      clock: { nowMs: 1_700_000_000_000, nowGameS: 500, rate: 0 },
      availability: { unlockedModes: ['walk'], lockedModes: [] },
      landmarks: [],
      curatedWaypoints: [],
      extraCandidates: [
        place(
          'pass-bridge',
          'South Bridge',
          fromAbsS(1_600, 24_000, -700, 10),
          'coast',
          'curated',
          5,
        ),
      ],
      env: flatEnv({
        weatherAvailable: false,
        sampleTerrainAndWater: (p) => {
          const sAbs = (p.ts0 * 64 + p.s) % 24_000;
          if (Math.abs(p.u) < 250 && sAbs > 1_300 && sAbs < 1_900) {
            return { available: true, heightM: 0, waterKind: 'lake', waterSurfaceM: 5 };
          }
          return { available: true, heightM: 12, waterKind: 'none', waterSurfaceM: Number.NaN };
        },
      }),
    });
    expect(bypass.options[0]?.feasible).toBe(false);
    expect(bypass.options[1]?.feasible).toBe(true);
    expect(bypass.options[1]?.forecastStatus).toBe('missing');
    expect(bypass.options[1]?.wallArrivalText).toContain('paused');

    const noVeh = planJourney({
      spec,
      originPos: fromAbsS(1_000, 24_000, 0, 10),
      destination: place('d1', 'North Crest', fromAbsS(1_600, 24_000, 0, 10), 'peaks'),
      availability: { unlockedModes: [], lockedModes: [{ mode: 'flycycle', reason: 'Locked' }] },
      env: flatEnv({
        sampleTerrainAndWater: () => ({
          available: false,
          heightM: 0,
          waterKind: 'none',
          waterSurfaceM: Number.NaN,
        }),
      }),
    });
    expect(noVeh.options[0]?.feasible).toBe(false);
    expect(noVeh.options[0]?.etaMinS).toBeNull();
    expect(noVeh.options[0]?.verifiedCoverage).toBe('unavailable');
    expect(noVeh.options[0]?.warnings.some((w) => w.code === 'unsampled_stretch')).toBe(true);
    expect(noVeh.options[0]?.warnings.some((w) => w.code === 'no_usable_vehicle')).toBe(true);

    const { app } = makeFakeApp(spec, ['ring-atlas', 'craft']);
    expect(resolveJourneyVehicleAvailability(app).unlockedModes).toEqual(['walk']);
  });

  it('bounds samples & computes fast on ring-great Great Ring using @arcward/worldgen', () => {
    const great = ringSpecFromName('ring-great').spec;
    expect(great.circumferenceM).toBeGreaterThan(500_000_000);
    const env = createDefaultJourneyEnvironment(great, ['weather']);
    const input = {
      spec: great,
      originPos: fromAbsS(0, great.circumferenceM, 0, 100),
      destination: place(
        'far',
        'Antipode Station',
        fromAbsS(great.circumferenceM * 0.25, great.circumferenceM, 2_000, 120),
      ),
      clock: { nowMs: 1_700_000_000_000, nowGameS: 1_000, rate: 1 },
      availability: { unlockedModes: ['ship'] as const, lockedModes: [] },
      env,
    };
    const resCold = planJourney(input);
    const resWarm = planJourney(input);
    console.info(
      `[ring-atlas/journey] ring-great cold=${resCold.computeTimeMs.toFixed(2)} ms warm=${resWarm.computeTimeMs.toFixed(2)} ms samples=${resWarm.sampleCount} horizon=${resWarm.options[0]?.forecastStatus}`,
    );
    // Budgets: 300 ms cold, 20 ms warm. Allow 10× under shared test load (AGENTS.md rule 9).
    expect(resCold.computeTimeMs).toBeLessThan(3_000);
    expect(resWarm.computeTimeMs).toBeLessThan(200);
    expect(resWarm.sampleCount).toBeLessThanOrEqual(MAX_TOTAL_PLAN_SAMPLES);
    expect(resWarm.sampleCount).toBeLessThanOrEqual(24);
    expect(resWarm.options[0]?.verifiedCoverage).toBe('sampled-coarse');
    expect(resWarm.options[0]?.safety).not.toBe('passable');
    expect(resWarm.options[0]?.warnings.some((w) => w.code === 'unsampled_stretch')).toBe(true);
    expect(resWarm.options[0]?.forecastStatus).toBe('beyond-horizon');
    expect(resWarm.fastTravelNote).toContain('13-fast-travel');
  });

  it('memoizes repeated terrain endpoints per plan without cross-call leaks and keeps regional sample resolution', () => {
    const spec = makeSpec({ circumferenceM: 100_000, widthM: 32_000 });
    let probeCalls = 0;
    const seenKeys = new Set<string>();
    const env = flatEnv({
      sampleTerrainAndWater(p) {
        probeCalls += 1;
        seenKeys.add(`${p.ts0}:${p.s}:${p.u}`);
        return { available: true, heightM: 20, waterKind: 'none', waterSurfaceM: Number.NaN };
      },
    });
    const origin = fromAbsS(1_000, spec.circumferenceM, 0, 20);
    const stop = fromAbsS(2_600, spec.circumferenceM, 400, 20);
    const dest = fromAbsS(4_200, spec.circumferenceM, 0, 20);
    const first = planJourney({
      spec,
      originPos: origin,
      destination: place('dest', 'East Spire', dest),
      landmarks: [],
      curatedWaypoints: [],
      extraCandidates: [place('mid', 'Mid Arch', stop, 'structures', 'landmark', 5)],
      env,
    });
    const firstCalls = probeCalls;
    // Endpoints (origin, stop, dest) are shared across Direct & Scenic legs without duplicate calls.
    expect(firstCalls).toBeLessThan(first.sampleCount);
    expect(firstCalls).toBe(seenKeys.size);
    // Short regional routes keep full sample budget (Direct 21 + Scenic > 24).
    expect(first.sampleCount).toBeGreaterThan(24);

    // Second planJourney call must not leak cached terrain samples from the first call.
    planJourney({
      spec,
      originPos: origin,
      destination: place('dest', 'East Spire', dest),
      landmarks: [],
      curatedWaypoints: [],
      extraCandidates: [place('mid', 'Mid Arch', stop, 'structures', 'landmark', 5)],
      env,
    });
    expect(probeCalls).toBe(firstCalls * 2);
  });

  it('performs zero work while closed, starts/skips/cancels preserving unrelated pins, supports keyboard nav, and discards stale ring-switch plan', async () => {
    const spec1 = makeSpec({ name: 'amber-hollow', circumferenceM: 48_000 });
    const spec2 = makeSpec({ name: 'velvet-ridge', circumferenceM: 64_000 });
    const { app, sent, emitAtlas, triggerRingSwap } = makeFakeApp(spec1);
    const { doc, all } = makeFakeDom();
    let terrainCalls = 0;
    const pendingYields: (() => void)[] = [];
    let holdAsync = false;

    const ctrl = attachRingAtlas(app, {
      doc,
      win: null,
      storage: null,
      journeyAvailability: () => ({ unlockedModes: ['walk', 'flycycle'], lockedModes: [] }),
      journeyEnvFactory: () =>
        flatEnv({
          sampleTerrainAndWater: () => {
            terrainCalls += 1;
            return { available: true, heightM: 15, waterKind: 'none', waterSurfaceM: Number.NaN };
          },
        }),
      journeyYieldStep: () =>
        holdAsync ? new Promise<void>((r) => pendingYields.push(r)) : Promise.resolve(),
    });

    expect(ctrl.open).toBe(false);
    await ctrl.journey?.planNow();
    expect(terrainCalls).toBe(0);

    ctrl.setOpen(true);
    const plan = await ctrl.journey?.setDestination(
      place('dest-ruin', 'Ridge Ruin', fromAbsS(4_000, spec1.circumferenceM, 0, 50)),
    );
    expect(plan).toBeTruthy();
    expect(terrainCalls).toBeGreaterThan(0);

    const active1 = ctrl.journey?.startRoute((plan?.options.length ?? 0) > 1 ? 'scenic' : 'direct');
    expect(active1).toBeTruthy();
    const wpMsg = sent.find((m) => (m as { type?: string }).type === 'setWaypoint') as {
      label: string;
    };
    expect(wpMsg.label).toBe(active1?.stops[0]?.name);

    emitAtlas({
      ringKey: 'amber-hollow',
      waypoints: [
        { id: 11, label: 'Unrelated Player Pin', pos: { ts0: 0, s: 10, u: 0, h: 1 } },
        { id: 12, label: active1?.stops[0]?.name ?? '', pos: active1?.stops[0]?.pos },
      ],
    });
    if ((active1?.stops.length ?? 0) > 1) {
      expect(ctrl.journey?.skipStop()?.skippedStopIds.length).toBe(1);
    }
    ctrl.journey?.cancelRoute();
    const clears = sent.filter((m) => (m as { type?: string }).type === 'clearWaypoint') as {
      id: number;
    }[];
    expect(clears.every((c) => c.id !== 11)).toBe(true);

    const walkBtn = all.find((el) => el.getAttribute('data-journey-mode') === 'walk');
    const flycycleBtn = all.find((el) => el.getAttribute('data-journey-mode') === 'flycycle');
    const modeGroup = all.find((el) => el.getAttribute('data-journey-modes') === 'true');
    expect(walkBtn && flycycleBtn && modeGroup).toBeTruthy();
    for (const fn of modeGroup?.listeners.get('keydown') ?? []) {
      fn({ key: 'ArrowRight', target: walkBtn, preventDefault: vi.fn() });
    }
    expect(flycycleBtn?.focused).toBe(true);

    holdAsync = true;
    const inflight = ctrl.journey?.planNow();
    triggerRingSwap(spec2);
    holdAsync = false;
    while (pendingYields.length > 0) pendingYields.shift()?.();
    expect(await inflight).toBeNull();
    expect(ctrl.journey?.getActiveJourney()).toBeNull();

    let swapped = false;
    const fallbackDest = buildJourneyCandidates({
      spec: spec1,
      address: { ring: 'amber-hollow', overrides: {}, flags: [] },
    })[0];
    expect(fallbackDest).toBeTruthy();
    if (fallbackDest) {
      const staleDirect = await planJourneyAsync(
        {
          spec: spec1,
          originPos: fromAbsS(100, spec1.circumferenceM, 0, 10),
          destination: fallbackDest,
          env: flatEnv(),
        },
        {
          isStale: () => swapped,
          yieldStep: async () => {
            swapped = true;
          },
        },
      );
      expect(staleDirect).toBeNull();
    }

    ctrl.stop();
    publishCraftTelemetry(app, {
      tier: 'ship',
      mounted: true,
      speedMps: 500,
      velS: 500,
      velU: 0,
      velH: 0,
      altAglM: 100,
      energy: 1,
      boostActive: false,
      overWater: false,
      grounded: false,
      airDensity: 1,
      effectiveG: 1,
      rollRad: 0,
      reducedMotion: false,
    });
    expect(PROTOCOL_VERSION).toBe(1);
  });
});
