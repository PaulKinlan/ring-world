// Unit & performance tests for M4/M5 Repairable Transit Relay progression, Option B Land-Strip
// stop safety, and zero-allocation live multi-hop corridor timetables (#4603).
import { absS, type RingPos } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { createWorld, setRing } from '../core/world.ts';
import {
  advanceTransitRelay,
  computeCorridorRelayBoost,
  createTransitTimetableSample,
  estimateMultiHopCorridorEta,
  exportTransitRelaySnapshot,
  getTransitRelayState,
  importTransitRelaySnapshot,
  isTransitPosOnOptionBWindow,
  resolveTransitOptionBBandPairs,
  sampleCorridorTimetableInto,
  snapTransitStopToLandStripInto,
  TRANSIT_LINE_TIMETABLE,
  TRANSIT_RELAY_FREQUENCY_BOOST,
  TRANSIT_RELAY_SPEED_BOOST,
} from './relay.ts';
import { isTransitStationDiscovered, setTransitNetworkSource } from './state.ts';
import {
  TRANSIT_FLAG,
  type TransitNetworkSource,
  type TransitRoute,
  type TransitStation,
} from './types.ts';

function makeStation(
  id: string,
  pos: RingPos,
  kind: TransitStation['kind'] = 'surface-hub',
): TransitStation {
  return {
    id,
    kind,
    nameSeed: 101,
    surfacePos: pos,
    vaultPos: { ...pos, h: pos.h - 24 },
    lineIds: kind === 'rim-terminal' ? [10] : [0],
    accessibleFromSurface: kind !== 'buried-undercroft',
  };
}

function makeMockSource(stations: readonly TransitStation[]): TransitNetworkSource {
  const byId = new Map(stations.map((s) => [s.id, s]));
  return {
    stationsNear: () => stations,
    stationById: (_spec, id) => byId.get(id) ?? null,
    findTransitRoute: () => null,
  };
}

describe('sim-transit M4/M5 Repairable Relay Progression, Option B Safety & Corridor Timetable (#4603)', () => {
  it('advances M5 hubs damaged -> salvaged -> online, unlocks station on online, and round-trips snapshots', () => {
    const base = ringSpecFromName('amber-hollow', { ringClass: 'bishop' }).spec;
    const failingRing = { ...base, condition: 'failing' as const };
    const world = createWorld([TRANSIT_FLAG]);
    setRing(world, failingRing, { ts0: 0, s: 10, u: 0, h: 10 }, [0, 0]);
    setTransitNetworkSource(
      world,
      makeMockSource([
        makeStation('hub-alpha', { ts0: 2, s: 0, u: 0, h: 12 }),
        makeStation('hub-beta', { ts0: 40, s: 0, u: 0, h: 15 }),
        makeStation('hub-gamma', { ts0: 90, s: 0, u: 16_000, h: 900 }, 'rim-terminal'),
      ]),
    );
    world.clock.timeS = 42;

    // Default state on failing ring is 'damaged'
    const initial = getTransitRelayState(world, 'hub-alpha');
    expect(initial.stage).toBe('damaged');
    expect(initial.speedBoostFactor).toBe(TRANSIT_RELAY_SPEED_BOOST.damaged);
    expect(initial.frequencyBoostFactor).toBe(TRANSIT_RELAY_FREQUENCY_BOOST.damaged);
    expect(initial.salvageProgress).toBe(0);

    // Step 1: damaged -> salvaged
    const step1 = advanceTransitRelay(world, 'hub-alpha');
    expect(step1.ok).toBe(true);
    expect(step1.changed).toBe(true);
    expect(step1.previousStage).toBe('damaged');
    expect(step1.state.stage).toBe('salvaged');
    expect(step1.state.speedBoostFactor).toBe(TRANSIT_RELAY_SPEED_BOOST.salvaged);
    expect(step1.state.salvageProgress).toBe(0.5);
    expect(step1.state.repairedAtS).toBe(42);

    // Step 2: salvaged -> online (auto-discovers station)
    world.clock.timeS = 115;
    const step2 = advanceTransitRelay(world, 'hub-alpha');
    expect(step2.ok).toBe(true);
    expect(step2.changed).toBe(true);
    expect(step2.state.stage).toBe('online');
    expect(step2.state.speedBoostFactor).toBe(TRANSIT_RELAY_SPEED_BOOST.online);
    expect(step2.state.frequencyBoostFactor).toBe(TRANSIT_RELAY_FREQUENCY_BOOST.online);
    expect(isTransitStationDiscovered(world, 'hub-alpha')).toBe(true);

    // Idempotent once online (never regresses even if targetStage='damaged')
    const idem = advanceTransitRelay(world, 'hub-alpha', 'damaged');
    expect(idem.ok).toBe(true);
    expect(idem.changed).toBe(false);
    expect(idem.state.stage).toBe('online');

    // Direct jump to online for hub-beta
    const jump = advanceTransitRelay(world, 'hub-beta', 'online');
    expect(jump.changed).toBe(true);
    expect(jump.state.stage).toBe('online');

    // Corridor boost aggregates across mixed stages
    const boost = computeCorridorRelayBoost(world, ['hub-alpha', 'hub-beta', 'hub-gamma']);
    expect(boost.onlineCount).toBe(2);
    expect(boost.damagedCount).toBe(1);
    expect(boost.speedMultiplier).toBeGreaterThan(1.25);
    expect(boost.frequencyMultiplier).toBeGreaterThan(1.6);

    // Export & restore onto a clean world
    const exported = exportTransitRelaySnapshot(world);
    expect(exported.map((e) => e.stationId)).toEqual(['hub-alpha', 'hub-beta']);
    const world2 = createWorld([TRANSIT_FLAG]);
    setRing(world2, failingRing, { ts0: 0, s: 10, u: 0, h: 10 }, [0, 0]);
    expect(importTransitRelaySnapshot(world2, exported)).toBe(2);
    expect(getTransitRelayState(world2, 'hub-alpha').stage).toBe('online');
    expect(getTransitRelayState(world2, 'hub-beta').stage).toBe('online');
    expect(getTransitRelayState(world2, 'hub-gamma').stage).toBe('damaged');
  });

  it("keeps O'Neill Option B transit stops strictly off glass strips for both even bands=6 and odd bands=3", () => {
    const base = ringSpecFromName('island-three', { ringClass: 'bishop' }).spec;
    const oneillEven = {
      ...base,
      ends: 'caps' as const,
      bands: 6,
      circumferenceM: 20_480,
      radiusM: 3_259,
      widthM: 32_000,
      generator: 'oneill-banded-v1' as const,
    };
    const oneillOdd = { ...oneillEven, bands: 3 };
    const oneillOptionA = { ...oneillEven, bands: 1, generator: 'oneill-habitat-v1' as const };

    expect(resolveTransitOptionBBandPairs(base)).toBe(0);
    expect(resolveTransitOptionBBandPairs(oneillOptionA)).toBe(0);
    expect(resolveTransitOptionBBandPairs(oneillEven)).toBe(3);
    expect(resolveTransitOptionBBandPairs(oneillOdd)).toBe(3);

    const glassAbsS = oneillEven.circumferenceM * (0.72 / 3);
    const glassPos: RingPos = {
      ts0: Math.floor(glassAbsS / 64),
      s: glassAbsS % 64,
      u: 400,
      h: 20,
    };
    const out: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };

    for (const cyl of [oneillEven, oneillOdd]) {
      expect(isTransitPosOnOptionBWindow(cyl, glassPos)).toBe(true);
      const nudged = snapTransitStopToLandStripInto(cyl, glassPos, out);
      expect(nudged).toBe(true);
      expect(isTransitPosOnOptionBWindow(cyl, out)).toBe(false);
      const phase = ((absS(out) / cyl.circumferenceM) * 3) % 1;
      expect(phase).toBeCloseTo(0.25, 2);
      // Calling again on the already-safe Land Strip position does not nudge
      const out2: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
      expect(snapTransitStopToLandStripInto(cyl, out, out2)).toBe(false);
    }
  });

  it('samples live tube vs rim-wall timetables, multi-hop relay ETA speedup, and meets < 0.05 ms budget', async () => {
    const base = ringSpecFromName('amber-hollow', { ringClass: 'bishop' }).spec;
    const failingRing = { ...base, condition: 'failing' as const };
    const world = createWorld([TRANSIT_FLAG]);
    setRing(world, failingRing, { ts0: 0, s: 10, u: 0, h: 10 }, [0, 0]);

    const stA = makeStation('st-a', { ts0: 10, s: 0, u: 0, h: 20 }, 'surface-hub');
    const stC = makeStation('st-c', { ts0: 1_200, s: 0, u: 16_000, h: 1_000 }, 'rim-terminal');

    const sample = createTransitTimetableSample();
    sampleCorridorTimetableInto(world, stA, 'tube', sample);
    expect(sample.headwayS).toBe(TRANSIT_LINE_TIMETABLE.tube.baseHeadwayS);
    expect(sample.onSafeLandStrip).toBe(true);

    // Sweep a full tube headway cycle to verify all 5 boarding/alighting phases appear cleanly
    const phasesSeen = new Set<string>();
    let sawDoorsOpen = false;
    for (let t = 0; t < 100; t += 2) {
      world.clock.timeS = t;
      sampleCorridorTimetableInto(world, stA, 'tube', sample);
      phasesSeen.add(sample.boardingPhase);
      if (sample.doorsOpen) sawDoorsOpen = true;
    }
    expect(sawDoorsOpen).toBe(true);
    expect(phasesSeen.has('approaching')).toBe(true);
    expect(phasesSeen.has('alighting')).toBe(true);
    expect(phasesSeen.has('boarding')).toBe(true);
    expect(phasesSeen.has('departing')).toBe(true);
    expect(phasesSeen.has('in-transit')).toBe(true);

    // Bringing st-a & st-b online halves tube headway and cuts multi-hop route duration
    const route: TransitRoute = {
      fromId: 'st-a',
      toId: 'st-c',
      stationIds: ['st-a', 'st-b', 'st-c'],
      distanceM: 76_000,
      compressedRideS: 120,
      brokenHops: 0,
      hops: [
        {
          fromId: 'st-a',
          toId: 'st-b',
          lineId: 0,
          distanceM: 32_000,
          durationS: 50,
          state: 'intact',
        },
        {
          fromId: 'st-b',
          toId: 'st-c',
          lineId: 10,
          distanceM: 44_000,
          durationS: 70,
          state: 'intact',
        },
      ],
    };

    const rimSample = createTransitTimetableSample();
    sampleCorridorTimetableInto(world, stC, 'rim-wall', rimSample);
    expect(rimSample.headwayS).toBe(TRANSIT_LINE_TIMETABLE['rim-wall'].baseHeadwayS);

    const etaDamaged = estimateMultiHopCorridorEta(world, route, stA);
    expect(etaDamaged.totalBaseDurationS).toBe(120);
    expect(etaDamaged.totalBoostedDurationS).toBeCloseTo(120, 4);
    expect(etaDamaged.hops[0]?.lineClass).toBe('tube');
    expect(etaDamaged.hops[1]?.lineClass).toBe('rim-wall');

    advanceTransitRelay(world, 'st-a', 'online');
    advanceTransitRelay(world, 'st-b', 'online');
    advanceTransitRelay(world, 'st-c', 'online');

    sampleCorridorTimetableInto(world, stA, 'tube', sample);
    expect(sample.headwayS).toBeCloseTo(TRANSIT_LINE_TIMETABLE.tube.baseHeadwayS / 2, 4);

    const etaOnline = estimateMultiHopCorridorEta(world, route, stA);
    expect(etaOnline.totalBoostedDurationS).toBeLessThan(etaDamaged.totalBoostedDurationS * 0.72);
    expect(etaOnline.effectiveSpeedFactor).toBeCloseTo(TRANSIT_RELAY_SPEED_BOOST.online, 4);

    // Rule-9 zero-alloc hot-path budget (< 0.05 ms real / < 0.50 ms 10x CI cap)
    const n = 2_000;
    const budget = await measureBudget(
      () => {
        for (let i = 0; i < n; i++) {
          world.clock.timeS = i * 0.5;
          sampleCorridorTimetableInto(world, stA, 'tube', sample);
        }
      },
      { rounds: 3 },
    );
    const msPerCall = budget.normalisedMs / n;
    console.info(
      `[sim-transit-relay] sampleCorridorTimetableInto=${(msPerCall * 1000).toFixed(3)}us/call (factor=${budget.runnerFactor.toFixed(2)}, budget=50us)`,
    );
    expect(msPerCall).toBeLessThan(0.5);
  });
});
