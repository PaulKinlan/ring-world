// Unit tests verifying all counting sim readers read `ringNowS(world.clock)` instead of the
// previewed `world.clock.timeS`, that `agent-api/observe.ts` reports both, and that saved
// snapshots re-anchor cleanly on cross-epoch (`free` <-> `real`) load (#5080, design 61).
import { type RingPos, type RingSpec, TILE_BASE_M, type Water } from '@arcward/core';
import { lightAt } from '@arcward/light';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { observeSurroundings } from '../agent-api/observe.ts';
import {
  exportWorldArtifactSnapshot,
  getWorldArtifactLog,
  importWorldArtifactSnapshot,
  placeWorldBottle,
  placeWorldChime,
  queryVisibleWorldArtifacts,
  removeWorldArtifact,
  stepArtifacts,
} from '../artifacts/state.ts';
import { PHYSICAL_ARTIFACTS_FLAG } from '../artifacts/types.ts';
import {
  exportWorldCairnSnapshot,
  getWorldCairnLog,
  importWorldCairnSnapshot,
  placeWorldCairn,
  queryVisibleWorldCairns,
  rechargeWorldCairn,
  removeWorldCairn,
  setWorldCairnsFeatureSource,
  stepCairns,
} from '../cairns/state.ts';
import { CAIRN_AUTO_RECHARGE_MIN_AGE_S, SIGNAL_CAIRNS_FLAG } from '../cairns/types.ts';
import { createWorld, setRing } from '../core/world.ts';
import {
  exportWorldEchoStoneSnapshot,
  getWorldEchoStoneLog,
  importWorldEchoStoneSnapshot,
  placeWorldEchoStone,
  queryNearbyWorldEchoStones,
  removeWorldEchoStone,
  setWorldEchoStonesFeatureSource,
} from '../echo-stones/state.ts';
import { ECHO_STONES_FLAG } from '../echo-stones/types.ts';
import { getEcologyGrid, setEcologySimOptions, stepEcologySim } from '../ecology/state.ts';
import { ECOLOGY_SIM_FLAG } from '../ecology/types.ts';
import {
  deployShelterBeacon,
  exportGearSnapshot,
  getGearHudDetail,
  importGearSnapshot,
} from '../gear/system.ts';
import { GEAR_FLAG } from '../gear/types.ts';
import {
  exportWorldJournalSnapshot,
  importWorldJournalSnapshot,
  listWorldJournalEntries,
  recordWorldJournalEntry,
  recordWorldProvinceVisit,
} from '../journal/state.ts';
import { FIELD_JOURNAL_FLAG } from '../journal/types.ts';
import {
  eraseWorldMarking,
  exportWorldMarkingSnapshot,
  importWorldMarkingSnapshot,
  listWorldMarkings,
  queryNearbyWorldMarkings,
  setWorldMarkingsFeatureSource,
  stampWorldMarking,
} from '../markings/state.ts';
import { WORLD_MARKINGS_FLAG } from '../markings/types.ts';
import {
  getSurvivalState,
  setSurvivalEnvironment,
  setSurvivalShelterPos,
  system as survivalSystem,
} from '../survival/system.ts';
import { SIM_SURVIVAL_FLAG } from '../survival/types.ts';
import {
  advanceTransitRelay,
  createTransitTimetableSample,
  exportTransitRelaySnapshot,
  getTransitRelayState,
  importTransitRelaySnapshot,
  sampleCorridorTimetableInto,
} from '../transit/relay.ts';
import { setTransitNetworkSource } from '../transit/state.ts';
import { TRANSIT_FLAG, type TransitStation } from '../transit/types.ts';
import { setWorldWater } from '../water/state.ts';
import {
  advanceClock,
  enterFreeTime,
  enterRealTime,
  ringNowS,
  setTime,
  setTimeScale,
  syncRingClock,
} from './clock.ts';
import {
  computeSimTimestampShiftS,
  RING_REAL_TIME_STAMP_THRESHOLD_S,
  shiftSimTimestamp,
} from './timestamp-bridge.ts';

const T0_MS = Date.UTC(2026, 11, 11, 12, 0, 0);
const DEFAULT_POS: RingPos = { ts0: 10, s: 100, u: 0, h: 12 };
const PHRASE = {
  direction: 'spinward',
  subject: 'overlook',
  distance: 'near',
  glyph: 'star',
} as const;

function makeSpec(name = 'amber-hollow'): RingSpec {
  const small = presets.small;
  if (!small) throw new Error('Missing small ring preset');
  return ringSpecFromName(name, { ...small, gravityG: 1 }).spec;
}

function makeDryWater(): Water {
  return {
    waterAt: () => ({
      kind: 'none',
      surfaceM: 0,
      depthM: 0,
      flowS: 0,
      flowU: 0,
    }),
  };
}

function makeRiverWater(): Water {
  return {
    waterAt: () => ({
      kind: 'river',
      surfaceM: 12,
      depthM: 2,
      flowS: 1.5,
      flowU: 0,
    }),
  };
}

describe('saved-timestamp cross-epoch bridge (#5080)', () => {
  it('returns 0 shift within the same epoch and anchors newest stamp to ringNowS across epochs', () => {
    const spec = makeSpec();
    const free = { timeS: 1_200, scale: 1 };
    const real = { timeS: 0, scale: 1 };
    enterRealTime(real, spec, T0_MS);
    const realNow = ringNowS(real);
    expect(realNow).toBeGreaterThan(RING_REAL_TIME_STAMP_THRESHOLD_S);

    // Same-epoch loads do not alter timestamps.
    expect(computeSimTimestampShiftS([100, 600], free)).toBe(0);
    expect(computeSimTimestampShiftS([realNow - 3_600, realNow - 60], real)).toBe(0);

    // Free -> Real shifts newest stamp to realNow (age 0), preserving relative gap.
    const toReal = computeSimTimestampShiftS([100, 600], real);
    expect(shiftSimTimestamp(600, toReal)).toBeCloseTo(realNow, 6);
    expect(shiftSimTimestamp(100, toReal)).toBeCloseTo(realNow - 500, 6);

    // Real -> Free shifts newest stamp to free.timeS and clamps older stamps >= 0.
    const toFree = computeSimTimestampShiftS([realNow - 5_000, realNow - 200], free);
    expect(shiftSimTimestamp(realNow - 200, toFree)).toBeCloseTo(1_200, 6);
    expect(shiftSimTimestamp(realNow - 5_000, toFree)).toBe(0);
  });
});

describe('sim readers use ringNowS instead of previewed clock.timeS (#5080)', () => {
  it('ecology: 1000x preview does not fast-forward steps, real time does, and free->real re-anchors cleanly', () => {
    const spec = makeSpec('eco-ring-time');
    const world = createWorld([ECOLOGY_SIM_FLAG]);
    setRing(world, spec, DEFAULT_POS, [0, 0]);
    setEcologySimOptions(world, { colsPerTick: 64 });
    enterRealTime(world.clock, spec, T0_MS);

    // Initial tick initializes the grid at ring time.
    stepEcologySim(world);
    const grid = getEcologyGrid(world);
    expect(grid).not.toBeNull();
    const stepGameS = grid?.stepGameS ?? 3_600;
    const startStep = grid?.stepIndex ?? 0;

    // Preview at 1000x for 30 s of real ticks: preview clock jumps 30,000 s (> 8 steps),
    // while ring time advances only 30 s (< stepGameS).
    setTimeScale(world.clock, 1_000);
    for (let i = 0; i < 30; i++) {
      advanceClock(world.clock, 1);
      stepEcologySim(world);
    }
    expect(world.clock.timeS - ringNowS(world.clock)).toBeGreaterThan(20_000);
    expect(getEcologyGrid(world)?.stepIndex).toBe(startStep);
    expect(getEcologyGrid(world)?.inStep).toBe(false);

    // Now advance real ring time past one full ecology step and drain slices.
    syncRingClock(world.clock, T0_MS + Math.ceil((stepGameS + 60) * 1_000));
    for (let i = 0; i < 64; i++) stepEcologySim(world);
    expect(getEcologyGrid(world)?.stepIndex).toBeGreaterThan(startStep);

    // Switching free -> real on a live world must re-anchor without scheduling catch-up steps.
    const freeWorld = createWorld([ECOLOGY_SIM_FLAG]);
    setRing(freeWorld, spec, DEFAULT_POS, [0, 0]);
    setEcologySimOptions(freeWorld, { colsPerTick: 64 });
    stepEcologySim(freeWorld);
    const beforeSwitchStep = getEcologyGrid(freeWorld)?.stepIndex ?? 0;
    enterRealTime(freeWorld.clock, spec, T0_MS);
    for (let i = 0; i < 16; i++) stepEcologySim(freeWorld);
    expect(getEcologyGrid(freeWorld)?.inStep).toBe(false);
    expect(getEcologyGrid(freeWorld)?.stepIndex).toBe(beforeSwitchStep);
  });

  it('cairns: stamps, patina, and auto-recharge follow ringNowS and re-anchor snapshots across epochs', () => {
    const spec = makeSpec('cairn-ring-time');
    const world = createWorld([SIGNAL_CAIRNS_FLAG]);
    setRing(world, spec, DEFAULT_POS, [0, 0]);
    setWorldCairnsFeatureSource(world, { featuresNear: () => [] });
    enterRealTime(world.clock, spec, T0_MS);
    const now0 = ringNowS(world.clock);

    // Jump preview far ahead before placing.
    setTime(world.clock, now0 + 500_000);
    const placed = placeWorldCairn(world, {
      pos: { ts0: 10, s: 102, u: 0, h: 12 },
      kind: 'trail',
      phrase: PHRASE,
    });
    expect(placed.ok).toBe(true);
    expect(placed.cairn?.createdSimS).toBeCloseTo(now0, 6);

    // Even with preview 10 days ahead, patina stays 0 and proximity stepCairns does NOT recharge.
    setTime(world.clock, now0 + 1_000_000);
    const visPreview = queryVisibleWorldCairns(world);
    expect(visPreview[0]?.patina).toBe(0);
    stepCairns(world);
    expect(getWorldCairnLog(world)?.get(placed.cairn?.id ?? '')?.lastVisitedSimS).toBeCloseTo(
      now0,
      6,
    );

    // Advancing real ring time past CAIRN_AUTO_RECHARGE_MIN_AGE_S allows proximity recharge.
    const laterMs = T0_MS + (CAIRN_AUTO_RECHARGE_MIN_AGE_S + 30) * 1_000;
    syncRingClock(world.clock, laterMs);
    const now1 = ringNowS(world.clock);
    expect(queryVisibleWorldCairns(world)[0]?.patina ?? 0).toBeGreaterThan(0);
    stepCairns(world);
    expect(getWorldCairnLog(world)?.get(placed.cairn?.id ?? '')?.lastVisitedSimS).toBeCloseTo(
      now1,
      4,
    );

    // Manual recharge & remove also stamp ringNowS (not preview timeS).
    setTime(world.clock, now1 + 999_999);
    const reOp = rechargeWorldCairn(world, placed.cairn?.id ?? '');
    expect(reOp?.simTimeS).toBeCloseTo(now1, 4);
    const rmOp = removeWorldCairn(world, placed.cairn?.id ?? '');
    expect(rmOp?.simTimeS).toBeCloseTo(now1, 4);

    // Cross-epoch snapshot: legacy free-clock save imported into real-time world.
    const legacyWorld = createWorld([SIGNAL_CAIRNS_FLAG]);
    setRing(legacyWorld, spec, DEFAULT_POS, [0, 0]);
    setWorldCairnsFeatureSource(legacyWorld, { featuresNear: () => [] });
    legacyWorld.clock.timeS = 100;
    const old1 = placeWorldCairn(legacyWorld, {
      pos: { ts0: 10, s: 102, u: 0, h: 12 },
      kind: 'trail',
      phrase: PHRASE,
      ignoreCooldown: true,
    });
    legacyWorld.clock.timeS = 500;
    const old2 = placeWorldCairn(legacyWorld, {
      pos: { ts0: 10, s: 104, u: 0, h: 12 },
      kind: 'trail',
      phrase: PHRASE,
      ignoreCooldown: true,
    });
    expect(old1.ok && old2.ok).toBe(true);
    const freeSnap = exportWorldCairnSnapshot(legacyWorld);
    expect(freeSnap).not.toBeNull();

    // Import into real-time world: newest cairn has age 0, older retains 400 s gap, log marked dirty.
    expect(importWorldCairnSnapshot(world, freeSnap)).toBe(true);
    const realLog = getWorldCairnLog(world);
    expect(realLog?.dirty).toBe(true);
    const c1 = realLog?.get(old1.cairn?.id ?? '');
    const c2 = realLog?.get(old2.cairn?.id ?? '');
    expect(c2?.createdSimS).toBeCloseTo(now1, 4);
    expect((c2?.createdSimS ?? 0) - (c1?.createdSimS ?? 0)).toBeCloseTo(400, 4);
    const visImported = queryVisibleWorldCairns(world);
    const visC2 = visImported.find((v) => v.cairn.id === old2.cairn?.id);
    expect(visC2?.patina).toBe(0);

    // Same-epoch re-import stays untouched (dirty remains false).
    const realSnap = exportWorldCairnSnapshot(world);
    expect(importWorldCairnSnapshot(world, realSnap)).toBe(true);
    expect(getWorldCairnLog(world)?.dirty).toBe(false);

    // Reverse cross-epoch: importing real-time snapshot into a free-clock world re-anchors <= now
    // so proximity recharge still works instead of waiting 11 months.
    const freeTarget = createWorld([SIGNAL_CAIRNS_FLAG]);
    setRing(freeTarget, spec, DEFAULT_POS, [0, 0]);
    setWorldCairnsFeatureSource(freeTarget, { featuresNear: () => [] });
    freeTarget.clock.timeS = 1_000;
    expect(importWorldCairnSnapshot(freeTarget, realSnap)).toBe(true);
    const backC2 = getWorldCairnLog(freeTarget)?.get(old2.cairn?.id ?? '');
    expect(backC2?.lastVisitedSimS).toBeCloseTo(1_000, 4);
    expect((backC2?.createdSimS ?? 0) <= (backC2?.lastVisitedSimS ?? 0)).toBe(true);
    freeTarget.clock.timeS = 1_000 + CAIRN_AUTO_RECHARGE_MIN_AGE_S + 10;
    stepCairns(freeTarget);
    expect(getWorldCairnLog(freeTarget)?.get(old2.cairn?.id ?? '')?.lastVisitedSimS).toBeCloseTo(
      freeTarget.clock.timeS,
      4,
    );
  });

  it('markings, echo-stones, artifacts, and journal stamp/age on ringNowS and re-anchor across epochs', () => {
    const spec = makeSpec('stores-ring-time');
    const flags = [
      WORLD_MARKINGS_FLAG,
      ECHO_STONES_FLAG,
      PHYSICAL_ARTIFACTS_FLAG,
      FIELD_JOURNAL_FLAG,
    ];
    const world = createWorld(flags);
    setRing(world, spec, DEFAULT_POS, [0, 0]);
    setWorldWater(world, makeDryWater());
    setWorldMarkingsFeatureSource(world, { featuresNear: () => [] });
    setWorldEchoStonesFeatureSource(world, { featuresNear: () => [] });
    enterRealTime(world.clock, spec, T0_MS);
    const now0 = ringNowS(world.clock);

    // Push preview 10 days ahead.
    setTime(world.clock, now0 + 864_000);

    // Markings
    const mark = stampWorldMarking(world, {
      pos: { ts0: 10, s: 101, u: 0, h: 12 },
      normal: [0, 0, 1],
      tangent: [1, 0, 0],
      stampId: 'handprint',
      pigment: 'ochre',
      sheltered: false,
    });
    expect(mark.ok).toBe(true);
    expect(mark.marking?.createdSimS).toBeCloseTo(now0, 6);
    expect(queryNearbyWorldMarkings(world)[0]?.weathering).toBe(0);
    const eraseOp = eraseWorldMarking(world, mark.marking?.id ?? '');
    expect(eraseOp?.simTimeS).toBeCloseTo(now0, 6);

    // Echo-stones
    const stone = placeWorldEchoStone(world, {
      pos: { ts0: 10, s: 102, u: 0, h: 12 },
      timbre: 'crystal',
      cadence: 'beacon',
      phrase: PHRASE,
    });
    expect(stone.ok).toBe(true);
    expect(stone.stone?.createdSimS).toBeCloseTo(now0, 6);
    expect(queryNearbyWorldEchoStones(world)[0]?.patina).toBe(0);
    const rmStone = removeWorldEchoStone(world, stone.stone?.id ?? '');
    expect(rmStone?.simTimeS).toBeCloseTo(now0, 6);

    // Artifacts (chime on dry ground + bottle in river)
    const chime = placeWorldChime(world, {
      pos: { ts0: 10, s: 102, u: 0, h: 12 },
      scale: 'pentatonic',
      material: 'brass',
      ignoreCooldown: true,
    });
    expect(chime.ok).toBe(true);
    expect(chime.artifact?.createdSimS).toBeCloseTo(now0, 6);
    expect(queryVisibleWorldArtifacts(world)[0]?.patina).toBe(0);
    const rmChime = removeWorldArtifact(world, chime.artifact?.id ?? '');
    expect(rmChime?.simTimeS).toBeCloseTo(now0, 6);

    // Journal
    const jEntry = recordWorldJournalEntry(world, {
      kind: 'landmark',
      pos: DEFAULT_POS,
    });
    expect(jEntry?.ok).toBe(true);
    if (jEntry?.ok) {
      expect(jEntry.entry.simTimeS).toBeCloseTo(now0, 6);
    }
    const pEntry = recordWorldProvinceVisit(world, 7, DEFAULT_POS);
    expect(pEntry?.ok).toBe(true);
    if (pEntry?.ok) {
      expect(pEntry.entry.simTimeS).toBeCloseTo(now0, 6);
    }

    // Cross-epoch snapshot re-anchoring across all 4 stores (including drifting bottle sync!).
    const legacy = createWorld(flags);
    setRing(legacy, spec, DEFAULT_POS, [0, 0]);
    setWorldWater(legacy, makeDryWater());
    setWorldMarkingsFeatureSource(legacy, { featuresNear: () => [] });
    setWorldEchoStonesFeatureSource(legacy, { featuresNear: () => [] });
    legacy.clock.timeS = 250;

    expect(
      stampWorldMarking(legacy, {
        pos: { ts0: 10, s: 101, u: 0, h: 12 },
        normal: [0, 0, 1],
        tangent: [1, 0, 0],
        stampId: 'handprint',
        pigment: 'ochre',
        sheltered: false,
      }).ok,
    ).toBe(true);
    expect(
      placeWorldEchoStone(legacy, {
        pos: { ts0: 10, s: 102, u: 0, h: 12 },
        timbre: 'crystal',
        cadence: 'beacon',
        phrase: PHRASE,
        ignoreCooldown: true,
      }).ok,
    ).toBe(true);
    expect(
      placeWorldChime(legacy, {
        pos: { ts0: 10, s: 102, u: 1, h: 12 },
        scale: 'pentatonic',
        material: 'brass',
        ignoreCooldown: true,
      }).ok,
    ).toBe(true);
    setWorldWater(legacy, makeRiverWater());
    const bottle = placeWorldBottle(legacy, {
      pos: { ts0: 10, s: 101, u: 0, h: 12 },
      phrase: PHRASE,
      ignoreCooldown: true,
    });
    expect(bottle.ok).toBe(true);
    expect(recordWorldJournalEntry(legacy, { kind: 'landmark', pos: DEFAULT_POS })?.ok).toBe(true);

    const markSnap = exportWorldMarkingSnapshot(legacy);
    const stoneSnap = exportWorldEchoStoneSnapshot(legacy);
    const artSnap = exportWorldArtifactSnapshot(legacy);
    const journalSnap = exportWorldJournalSnapshot(legacy);

    // Import into real-time world -> all timestamps re-anchored to now0 (patina / weathering === 0).
    setWorldWater(world, makeRiverWater());
    expect(importWorldMarkingSnapshot(world, markSnap)).toBe(true);
    expect(listWorldMarkings(world)[0]?.createdSimS).toBeCloseTo(now0, 4);
    expect(queryNearbyWorldMarkings(world)[0]?.weathering).toBe(0);

    expect(importWorldEchoStoneSnapshot(world, stoneSnap)).toBe(true);
    expect(getWorldEchoStoneLog(world)?.dirty).toBe(true);
    const nearStone = queryNearbyWorldEchoStones(world)[0];
    expect(nearStone?.stone.createdSimS).toBeCloseTo(now0, 4);
    expect(nearStone?.patina).toBe(0);

    expect(importWorldArtifactSnapshot(world, artSnap)).toBe(true);
    expect(getWorldArtifactLog(world)?.dirty).toBe(true);
    const visArts = queryVisibleWorldArtifacts(world);
    expect(visArts.length).toBe(2);
    for (const v of visArts) {
      expect(v.artifact.createdSimS).toBeCloseTo(now0, 4);
      expect(v.patina).toBe(0);
    }
    // Verify `#drifting` reference remained synced with `#bottles` after re-anchoring!
    const bottleBefore = getWorldArtifactLog(world)?.get(bottle.artifact?.id ?? '');
    stepArtifacts(world, 1);
    const bottleAfter = getWorldArtifactLog(world)?.get(bottle.artifact?.id ?? '');
    expect(bottleAfter?.kind).toBe('bottle');
    if (bottleBefore?.kind === 'bottle' && bottleAfter?.kind === 'bottle') {
      expect(bottleAfter.traveledM).toBeGreaterThan(bottleBefore.traveledM);
      expect(bottleAfter.lastSimS).toBeGreaterThan(bottleBefore.lastSimS);
    }

    expect(importWorldJournalSnapshot(world, journalSnap)).toBe(true);
    expect(listWorldJournalEntries(world)[0]?.entry.simTimeS).toBeCloseTo(now0, 4);

    // Reverse cross-epoch (`real -> free`): re-anchors all 4 stores back down to free clock time.
    const freeBack = createWorld(flags);
    setRing(freeBack, spec, DEFAULT_POS, [0, 0]);
    setWorldWater(freeBack, makeRiverWater());
    setWorldMarkingsFeatureSource(freeBack, { featuresNear: () => [] });
    setWorldEchoStonesFeatureSource(freeBack, { featuresNear: () => [] });
    freeBack.clock.timeS = 750;

    expect(importWorldMarkingSnapshot(freeBack, exportWorldMarkingSnapshot(world))).toBe(true);
    expect(listWorldMarkings(freeBack)[0]?.createdSimS).toBeCloseTo(750, 4);
    expect(importWorldEchoStoneSnapshot(freeBack, exportWorldEchoStoneSnapshot(world))).toBe(true);
    expect(queryNearbyWorldEchoStones(freeBack)[0]?.stone.createdSimS).toBeCloseTo(750, 4);
    expect(importWorldArtifactSnapshot(freeBack, exportWorldArtifactSnapshot(world))).toBe(true);
    for (const v of queryVisibleWorldArtifacts(freeBack)) {
      expect(v.artifact.createdSimS).toBeLessThanOrEqual(750 + 1e-3);
      expect(v.artifact.createdSimS).toBeGreaterThanOrEqual(0);
    }
    expect(importWorldJournalSnapshot(freeBack, exportWorldJournalSnapshot(world))).toBe(true);
    expect(listWorldJournalEntries(freeBack)[0]?.entry.simTimeS).toBeCloseTo(750, 4);
  });

  it('gear and transit relay stamp/sample on ringNowS and re-anchor snapshots across epochs', () => {
    const baseSpec = makeSpec('gear-transit-ring-time');
    const failingSpec: RingSpec = { ...baseSpec, condition: 'failing' };
    const world = createWorld([GEAR_FLAG, TRANSIT_FLAG]);
    setRing(world, failingSpec, DEFAULT_POS, [0, 0]);
    enterRealTime(world.clock, failingSpec, T0_MS);
    const now0 = ringNowS(world.clock);

    // Preview shifted far ahead.
    setTime(world.clock, now0 + 50_000);

    // Gear shelter beacon deployedAtTimeS uses ringNowS.
    const beaconRes = deployShelterBeacon(world, {
      label: 'Camp North',
      consumeBeaconItem: false,
    });
    expect(beaconRes.ok).toBe(true);
    expect(getGearHudDetail(world).beacons[0]?.deployedAtTimeS).toBeCloseTo(now0, 4);

    // Gear snapshot cross-epoch re-anchor.
    const legacyGearSnap = exportGearSnapshot(world);
    const fakeLegacyGear = {
      ...legacyGearSnap,
      beacons: legacyGearSnap.beacons.map((b) => ({ ...b, deployedAtTimeS: 120 })),
    };
    expect(importGearSnapshot(world, fakeLegacyGear)).toBe(true);
    expect(getGearHudDetail(world).beacons[0]?.deployedAtTimeS).toBeCloseTo(now0, 4);

    // Transit relay stage stamp & corridor timetable phase use ringNowS, ignoring preview jump.
    const station: TransitStation = {
      id: 'hub-alpha',
      kind: 'surface-hub',
      nameSeed: 101,
      surfacePos: { ts0: 10, s: 120, u: 0, h: 12 },
      vaultPos: { ts0: 10, s: 120, u: 0, h: -12 },
      lineIds: [0],
      accessibleFromSurface: true,
    };
    setTransitNetworkSource(world, {
      stationsNear: () => [station],
      stationById: (_s, id) => (id === station.id ? station : null),
      findTransitRoute: () => null,
    });
    const adv = advanceTransitRelay(world, station.id);
    expect(adv.ok && adv.changed).toBe(true);
    expect(adv.state?.repairedAtS).toBeCloseTo(now0, 4);

    const ttA = createTransitTimetableSample();
    const ttB = createTransitTimetableSample();
    sampleCorridorTimetableInto(world, station, 'tube', ttA);
    setTime(world.clock, now0 + 99_999);
    sampleCorridorTimetableInto(world, station, 'tube', ttB);
    expect(ttB.nextDepartureEtaS).toBeCloseTo(ttA.nextDepartureEtaS, 6);
    expect(ttB.boardingPhase).toBe(ttA.boardingPhase);

    // Transit relay snapshot re-anchors repaired entries (even if repairedAtS was 0)
    // while preserving damaged sentinel repairedAtS === 0.
    importTransitRelaySnapshot(world, [
      { stationId: 'hub-alpha', stage: 'online', repairedAtS: 0 },
      { stationId: 'hub-beta', stage: 'damaged', repairedAtS: 0 },
    ]);
    expect(getTransitRelayState(world, 'hub-alpha').repairedAtS).toBeCloseTo(now0, 4);
    expect(getTransitRelayState(world, 'hub-beta').repairedAtS).toBe(0);
    const realRelaySnap = exportTransitRelaySnapshot(world);
    expect(realRelaySnap.length).toBe(2);

    // Reverse cross-epoch (`real -> free`) on both gear and transit relay snapshots.
    const freeWorld = createWorld([GEAR_FLAG, TRANSIT_FLAG]);
    setRing(freeWorld, failingSpec, DEFAULT_POS, [0, 0]);
    freeWorld.clock.timeS = 400;
    expect(importGearSnapshot(freeWorld, exportGearSnapshot(world))).toBe(true);
    expect(getGearHudDetail(freeWorld).beacons[0]?.deployedAtTimeS).toBeCloseTo(400, 4);
    importTransitRelaySnapshot(freeWorld, realRelaySnap);
    expect(getTransitRelayState(freeWorld, 'hub-alpha').repairedAtS).toBeCloseTo(400, 4);
    expect(getTransitRelayState(freeWorld, 'hub-beta').repairedAtS).toBe(0);
  });

  it('survival: paused noon preview during ring-time night does not keep the explorer warm', () => {
    const spec = makeSpec('survival-ring-time');
    const absSM = DEFAULT_POS.ts0 * TILE_BASE_M + DEFAULT_POS.s;
    const dayS =
      spec.light.kind === 'orbital'
        ? spec.light.orbit.dayLengthS
        : spec.light.kind === 'squares'
          ? spec.light.plates.periodS
          : 86_400;

    // Locate a real-clock timestamp where ring time is strictly dark (sunVisible === 0)
    // and a preview offset where sunVisible === 1 (noon).
    let nightMs = T0_MS;
    let foundNight = false;
    for (let step = 0; step < 96; step++) {
      const candidateMs = T0_MS + Math.round((step / 96) * dayS * 1_000);
      const probe = { timeS: 0, scale: 1 };
      enterRealTime(probe, spec, candidateMs);
      if (lightAt(spec, absSM, DEFAULT_POS.u, ringNowS(probe)).sunVisible < 0.05) {
        nightMs = candidateMs;
        foundNight = true;
        break;
      }
    }
    expect(foundNight).toBe(true);

    const probeNight = { timeS: 0, scale: 1 };
    enterRealTime(probeNight, spec, nightMs);
    const nightRingS = ringNowS(probeNight);
    let noonPreviewS = nightRingS;
    let foundNoon = false;
    for (let step = 0; step < 96; step++) {
      const t = nightRingS + (step / 96) * dayS;
      if (lightAt(spec, absSM, DEFAULT_POS.u, t).sunVisible > 0.95) {
        noonPreviewS = t;
        foundNoon = true;
        break;
      }
    }
    expect(foundNoon).toBe(true);

    // World A: live ring-time night (no preview), outdoors away from shelter.
    const nightWorld = createWorld([SIM_SURVIVAL_FLAG]);
    setRing(nightWorld, spec, DEFAULT_POS, [0, 0]);
    setSurvivalShelterPos(nightWorld, null);
    setSurvivalEnvironment(nightWorld, { biomeHeatC: -4, windMps: 6 });
    enterRealTime(nightWorld.clock, spec, nightMs);

    // World B: same ring-time night, but preview jumped to bright noon and paused!
    const previewNoonWorld = createWorld([SIM_SURVIVAL_FLAG]);
    setRing(previewNoonWorld, spec, DEFAULT_POS, [0, 0]);
    setSurvivalShelterPos(previewNoonWorld, null);
    setSurvivalEnvironment(previewNoonWorld, { biomeHeatC: -4, windMps: 6 });
    enterRealTime(previewNoonWorld.clock, spec, nightMs);
    setTime(previewNoonWorld.clock, noonPreviewS);
    setTimeScale(previewNoonWorld.clock, 0);

    // World C: actually daytime ring time (control proving sunVisible affects warmth).
    const dayMs = nightMs + Math.round((noonPreviewS - nightRingS) * 1_000);
    const realDayWorld = createWorld([SIM_SURVIVAL_FLAG]);
    setRing(realDayWorld, spec, DEFAULT_POS, [0, 0]);
    setSurvivalShelterPos(realDayWorld, null);
    setSurvivalEnvironment(realDayWorld, { biomeHeatC: -4, windMps: 6 });
    enterRealTime(realDayWorld.clock, spec, dayMs);

    for (let i = 0; i < 120; i++) {
      survivalSystem.tick(nightWorld, 1);
      survivalSystem.tick(previewNoonWorld, 1);
      survivalSystem.tick(realDayWorld, 1);
    }

    const wNight = getSurvivalState(nightWorld).warmth;
    const wPreviewNoon = getSurvivalState(previewNoonWorld).warmth;
    const wRealDay = getSurvivalState(realDayWorld).warmth;
    expect(wPreviewNoon).toBeCloseTo(wNight, 6);
    expect(wRealDay).toBeGreaterThan(wPreviewNoon);
  });

  it('agent-api/observe reports both simTimeS (preview) and ringTimeS (ring time)', () => {
    const spec = makeSpec('observe-ring-time');

    // Ringless early-return path reports both fields.
    const emptyWorld = createWorld();
    enterRealTime(emptyWorld.clock, spec, T0_MS);
    setTime(emptyWorld.clock, ringNowS(emptyWorld.clock) + 4_200);
    const emptyObs = observeSurroundings(emptyWorld);
    expect(emptyObs.ringTimeS).toBeCloseTo(ringNowS(emptyWorld.clock), 6);
    expect(emptyObs.simTimeS).toBeCloseTo(emptyWorld.clock.timeS, 6);
    expect(emptyObs.simTimeS - emptyObs.ringTimeS).toBeCloseTo(4_200, 6);

    // Ring-loaded path in real mode with preview.
    const world = createWorld();
    setRing(world, spec, DEFAULT_POS, [0, 0]);
    enterRealTime(world.clock, spec, T0_MS);
    const now0 = ringNowS(world.clock);
    setTime(world.clock, now0 + 7_500);
    const obsReal = observeSurroundings(world);
    expect(obsReal.ringTimeS).toBeCloseTo(now0, 6);
    expect(obsReal.simTimeS).toBeCloseTo(now0 + 7_500, 6);

    // In free mode both fields match world.clock.timeS.
    enterFreeTime(world.clock);
    setTime(world.clock, 321);
    const obsFree = observeSurroundings(world);
    expect(obsFree.simTimeS).toBe(321);
    expect(obsFree.ringTimeS).toBe(321);
  });
});
