import {
  type AtlasSnapshot,
  deltaPosS,
  emptyInputState,
  type Feature,
  INPUT_SNAPSHOT_BYTES,
  type RingPos,
  type RingSpec,
  type SimToMain,
  type SurveyResult,
  VIEW_SNAPSHOT_BYTES,
  type WorkerScope,
} from '@arcward/core';
import { stopObs } from '@arcward/obs';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringKey, ringSpecFromSeed, sectorSizeM } from '@arcward/ringspec';
import { ringContext, sectorFeatures } from '@arcward/worldgen';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { startPath } from '../core/path.ts';
import { stepWorld, TICK_S } from '../core/sim.ts';
import { createWorld, setMode, setRing, teleport } from '../core/world.ts';
import { createFlatGround, EYE_HEIGHT_M } from '../player/capsule.ts';
import { getPlayerState, placePlayer, setPlayerGround } from '../player/system.ts';
import { viewDirection } from '../survey/arch.ts';
import { type SimWorkerHandle, startSimWorker } from '../worker.ts';
import {
  ATLAS_SYNC_INTERVAL_TICKS,
  MAX_WAYPOINTS,
  RingAtlas,
  SIM_ATLAS_FLAG,
  withinArrivalHeight,
} from './atlas.ts';
import { type AtlasLookup, setAtlasLookup } from './lookup.ts';
import { snapFeatureOnRay } from './snap.ts';
import {
  ATLAS_OPTION_B_WINDOW_MARGIN,
  atlasEnabled,
  attachSurveyFeature,
  type FeatureSource,
  featureRefFor,
  getWorldAtlas,
  handleClearWaypoint,
  handleLoadAtlas,
  handleSetWaypoint,
  isAtlasPosOnOptionBWindow,
  normaliseAtlasPosSafe,
  resolveAtlasOptionBBandPairs,
  ringKeyForSpec,
  setAtlasClock,
  setWorldFeatureSource,
  snapAtlasPosToLandStripInto,
  stepAtlas,
  wrapAtlasAbsS,
} from './state.ts';
import { ATLAS_REACH_FLAG, invokeAtlasSurveyHook } from './survey-hook.ts';
import { system as atlasSystem } from './system.ts';

type AtlasOutMessage = Extract<SimToMain, { type: 'discovery' | 'atlas' }>;

function makeRing(seed = 7n): RingSpec {
  return ringSpecFromSeed(seed, `atlas-${seed}`, presets.small).spec;
}

function makeFeature(over: Partial<Feature> = {}): Feature {
  return {
    id: 1,
    kind: 'peak',
    pos: { ts0: 10, s: 12, u: 0, h: 100 },
    score: 0.85,
    sizeM: 40,
    nameSeed: 12345,
    ...over,
  };
}

function drainAtlasMessages(world: { outbox: SimToMain[] }): AtlasOutMessage[] {
  const out: AtlasOutMessage[] = [];
  for (const m of world.outbox) {
    if (m.type === 'discovery' || m.type === 'atlas') out.push(m);
  }
  world.outbox.length = 0;
  return out;
}

function fakeSource(features: readonly Feature[]): {
  source: FeatureSource;
  calls: number;
} {
  const tracker = {
    calls: 0,
    source: {
      featuresNear(_spec: RingSpec, _pos: RingPos, _radiusM: number): readonly Feature[] {
        tracker.calls++;
        return features;
      },
    },
  };
  return tracker;
}

describe('sim-atlas', () => {
  it('stays completely inert when the sim-atlas flag is off', () => {
    const ring = makeRing();
    const peak = makeFeature();
    const fake = fakeSource([peak]);
    const world = createWorld([]);
    setRing(world, ring, { ts0: 10, s: 12, u: 0, h: 100 + EYE_HEIGHT_M }, [0, 0]);
    setWorldFeatureSource(world, fake.source);
    stepAtlas(world);
    expect(fake.calls).toBe(0);
    expect(world.outbox).toHaveLength(0);
    expect(handleLoadAtlas(world, null)).toBeNull();
    expect(handleSetWaypoint(world, peak.pos, 'Ignored')).toBeNull();
    expect(handleClearWaypoint(world, 1)).toBe(false);
  });

  it('records one discovery per feature however long the player stands there and caches by cell', () => {
    const ring = makeRing();
    const peak = makeFeature();
    const fake = fakeSource([peak]);
    const world = createWorld([SIM_ATLAS_FLAG]);
    let clockMs = 1_700_000_000_000;
    const ground = createFlatGround(ring.circumferenceM, 100);
    setAtlasClock(world, () => clockMs);
    setWorldFeatureSource(world, fake.source);
    setPlayerGround(world, ground);
    setRing(world, ring, { ts0: 10, s: 12, u: 0, h: 100 + EYE_HEIGHT_M }, [0, 0]);
    placePlayer(world, ground, { ts0: 10, s: 12, u: 0, h: 100 }, [0, 0]);

    const consumed = { x: 0, y: 0 };
    const input = emptyInputState();
    const discoveries: AtlasOutMessage[] = [];
    for (let i = 0; i < 180; i++) {
      clockMs += 16;
      stepWorld(world, [atlasSystem], input, consumed, TICK_S);
      for (const m of drainAtlasMessages(world)) {
        if (m.type === 'discovery') discoveries.push(m);
      }
    }

    // Still player inside the same 64 m tile queries featuresNear only once.
    expect(fake.calls).toBe(1);
    expect(discoveries).toHaveLength(1);
    expect(discoveries[0]?.type).toBe('discovery');
    if (discoveries[0]?.type === 'discovery') {
      expect(discoveries[0].entry.how).toBe('arrived');
      expect(discoveries[0].entry.kind).toBe('peak');
      expect(discoveries[0].entry.nameSeed).toBe(12345);
      expect(discoveries[0].entry.atMs).toBe(1_700_000_000_016);
    }
    expect(getWorldAtlas(world)?.sectorsVisited).toBe(1);
  });

  it('looks nothing up while the player speeds past, and does once they slow down', () => {
    const ring = makeRing();
    const peak = makeFeature();
    const fake = fakeSource([peak]);
    const world = createWorld([ATLAS_REACH_FLAG]);
    setWorldFeatureSource(world, fake.source);
    setRing(world, ring, { ts0: 10_000, s: 0, u: 0, h: 101 }, [0, 0]);
    setMode(world, 'fly');
    for (let i = 0; i < 200; i++) {
      world.view.pos.ts0 = 10_000 - i * 20;
      stepAtlas(world);
    }
    expect(fake.calls).toBeLessThanOrEqual(4);
    world.view.pos.ts0 = 10;
    world.view.pos.s = 12;
    stepAtlas(world);
    stepAtlas(world);
    expect(
      getWorldAtlas(world)
        ?.snapshot()
        .entries.map((e) => e.how),
    ).toEqual(['arrived']);
  });

  it('looks nothing up in a survey when only `atlas-reach` is on', () => {
    const ring = makeRing();
    const peak = makeFeature({ pos: { ts0: 11, s: 0, u: 0, h: 100 } });
    const eye = { ts0: 10, s: 0, u: 0, h: 100 };
    const survey = (flag: string) => {
      const world = createWorld([flag]);
      setWorldFeatureSource(world, fakeSource([peak]).source);
      setRing(world, ring, eye, [0, 0]);
      const view = { pos: eye, yaw: 0, pitch: 0 };
      return invokeAtlasSurveyHook(world, ring, { kind: 'ground' }, peak.pos, 64, view);
    };
    expect(survey(ATLAS_REACH_FLAG)).toBeNull();
    expect(survey(SIM_ATLAS_FLAG)?.entry.how).toBe('surveyed');
  });

  afterEach(() => setAtlasLookup(null));
  it('asks another worker for landmarks one search at a time, and drops an answer for another ring', () => {
    const asked: { ring: RingSpec; done: Parameters<AtlasLookup>[3] }[] = [];
    const ring = makeRing();
    const world = createWorld([ATLAS_REACH_FLAG]);
    const at = { ts0: 10, s: 12, u: 0, h: 101 };
    const found = () =>
      getWorldAtlas(world)
        ?.snapshot()
        .entries.map((e) => e.how);
    setRing(world, ring, at, [0, 0]);
    setMode(world, 'fly');
    stepAtlas(world);
    setAtlasLookup((r, _pos, _radius, done) => asked.push({ ring: r, done }));
    stepAtlas(world);
    world.view.pos.ts0 = 11;
    stepAtlas(world);
    expect(asked).toHaveLength(1);

    const other = makeRing(8n);
    setRing(world, other, at, [0, 0]);
    stepAtlas(world);
    asked[0]?.done([makeFeature()]);
    stepAtlas(world);
    expect(found()).toEqual([]);
    expect(asked.map((a) => a.ring)).toEqual([ring, other]);

    asked[1]?.done([makeFeature()]);
    stepAtlas(world);
    stepAtlas(world);
    expect(found()).toEqual(['arrived']);
    expect(asked).toHaveLength(2);
  });

  it('does not count flying over a feature at height as arriving', () => {
    const ring = makeRing();
    const peak = makeFeature({ pos: { ts0: 10, s: 12, u: 0, h: 100 }, sizeM: 50 });
    const fake = fakeSource([peak]);
    const world = createWorld([SIM_ATLAS_FLAG]);
    setWorldFeatureSource(world, fake.source);
    setRing(world, ring, { ts0: 10, s: 12, u: 0, h: 160 }, [0, 0]);
    setMode(world, 'fly');

    stepAtlas(world);
    expect(getWorldAtlas(world)?.entryCount).toBe(0);
    expect(getWorldAtlas(world)?.sectorsVisited).toBe(0);
    expect(drainAtlasMessages(world)).toHaveLength(0);

    // Descending onto the peak records arrival and grounded sector visit.
    const ground = createFlatGround(ring.circumferenceM, 100);
    setPlayerGround(world, ground);
    placePlayer(world, ground, { ts0: 10, s: 12, u: 0, h: 100 }, [0, 0]);
    stepAtlas(world);
    expect(getWorldAtlas(world)?.entryCount).toBe(1);
    expect(getWorldAtlas(world)?.sectorsVisited).toBe(1);
  });

  it('snaps survey rays within 2 degrees (preferring highest score) and upgrades surveyed to arrived', () => {
    const ring = makeRing();
    const lowOnAxis = makeFeature({
      id: 1,
      pos: { ts0: 20, s: 0, u: 0, h: 0 },
      score: 0.4,
      sizeM: 5,
    });
    const highWithinCone = makeFeature({
      id: 2,
      kind: 'vista',
      // 10 tiles = 640 m ahead; 15 m sideways is ~1.34 deg (< 2 deg).
      pos: { ts0: 20, s: 0, u: 15, h: 0 },
      score: 0.92,
      sizeM: 30,
      nameSeed: 777,
    });
    const outsideCone = makeFeature({
      id: 3,
      // 40 m sideways at 640 m is ~3.58 deg (> 2 deg).
      pos: { ts0: 20, s: 0, u: 40, h: 0 },
      score: 1.0,
      sizeM: 30,
    });
    const occludedBehind = makeFeature({
      id: 4,
      pos: { ts0: 40, s: 0, u: 0, h: 0 },
      score: 1.0,
      sizeM: 30,
    });

    const origin: RingPos = { ts0: 10, s: 0, u: 0, h: 0 };
    const dir = viewDirection(0, 0);
    const snapped = snapFeatureOnRay(
      ring,
      origin,
      dir,
      [lowOnAxis, highWithinCone, outsideCone, occludedBehind],
      640,
    );
    expect(snapped?.id).toBe(2);

    const world = createWorld([SIM_ATLAS_FLAG]);
    let now = 5_000;
    setAtlasClock(world, () => now);
    setWorldFeatureSource(world, fakeSource([lowOnAxis, highWithinCone]).source);
    setRing(world, ring, origin, [0, 0]);

    const firstSurvey: SurveyResult = { kind: 'ground', distanceM: 640 };
    const firstMsg = attachSurveyFeature(
      world,
      ring,
      firstSurvey,
      highWithinCone.pos,
      640,
      world.view,
    );
    expect(firstSurvey.feature).toMatchObject({
      kind: 'vista',
      nameSeed: 777,
      discovered: false,
    });
    expect(firstMsg).toMatchObject({ type: 'discovery', entry: { how: 'surveyed', atMs: 5_000 } });

    // Second survey marks the readout as already discovered and emits no duplicate discovery event.
    const secondSurvey: SurveyResult = { kind: 'ground', distanceM: 640 };
    const secondMsg = attachSurveyFeature(
      world,
      ring,
      secondSurvey,
      highWithinCone.pos,
      640,
      world.view,
    );
    expect(secondSurvey.feature?.discovered).toBe(true);
    expect(secondMsg).toBeNull();

    // Walking onto the surveyed vista upgrades `how` to 'arrived' without a second discovery event.
    now = 9_000;
    world.tick = ATLAS_SYNC_INTERVAL_TICKS;
    teleport(world, { ts0: 20, s: 0, u: 15, h: EYE_HEIGHT_M }, [0, 0]);
    stepAtlas(world);
    const msgs = drainAtlasMessages(world);
    expect(msgs.filter((m) => m.type === 'discovery')).toHaveLength(0);
    const synced = msgs.find((m) => m.type === 'atlas');
    expect(synced?.type).toBe('atlas');
    if (synced?.type === 'atlas') {
      expect(synced.snapshot.entries).toHaveLength(1);
      expect(synced.snapshot.entries[0]).toMatchObject({ how: 'arrived', atMs: 9_000 });
    }
  });

  it('counts distinct sectors visited only while grounded in walk mode and off scripted paths', () => {
    const ring = makeRing();
    const secM = sectorSizeM(ring);
    const ground = createFlatGround(ring.circumferenceM, 10);
    const world = createWorld([SIM_ATLAS_FLAG]);
    setWorldFeatureSource(world, fakeSource([]).source);
    setPlayerGround(world, ground);
    const sec0: RingPos = { ts0: 0, s: 10, u: 0, h: 10 };
    const secTiles = Math.ceil((secM + 64) / 64);
    const sec1: RingPos = { ts0: secTiles, s: 10, u: 0, h: 10 };
    const sec2: RingPos = { ts0: secTiles * 2, s: 10, u: 0, h: 10 };

    // Before player placement initializes grounded state, walk mode does not count a sector.
    setRing(world, ring, { ...sec0, h: EYE_HEIGHT_M }, [0, 0]);
    stepAtlas(world);
    expect(getWorldAtlas(world)?.sectorsVisited).toBe(0);

    // Standing grounded on sector 0 counts once.
    placePlayer(world, ground, sec0, [0, 0]);
    expect(getPlayerState(world)?.grounded).toBe(true);
    stepAtlas(world);
    expect(getWorldAtlas(world)?.sectorsVisited).toBe(1);

    // Crossing into sector 1 while airborne in walk mode does not increment sectorsVisited.
    placePlayer(world, ground, sec1, [0, 0]);
    (getPlayerState(world) as { grounded: boolean }).grounded = false;
    stepAtlas(world);
    expect(getWorldAtlas(world)?.sectorsVisited).toBe(1);

    // Crossing into sector 2 while following a scripted path does not increment sectorsVisited.
    placePlayer(world, ground, sec2, [0, 0]);
    startPath(world, [
      { atS: 0, pos: { ...sec2, h: EYE_HEIGHT_M }, look: [0, 0] },
      { atS: 2, pos: { ...sec2, h: EYE_HEIGHT_M }, look: [0, 0] },
    ]);
    stepAtlas(world);
    expect(getWorldAtlas(world)?.sectorsVisited).toBe(1);
    world.path = null;

    // Grounded walk onto sector 1 counts, and returning to sector 0 does not double-count.
    placePlayer(world, ground, sec1, [0, 0]);
    stepAtlas(world);
    expect(getWorldAtlas(world)?.sectorsVisited).toBe(2);

    placePlayer(world, ground, sec0, [0, 0]);
    stepAtlas(world);
    expect(getWorldAtlas(world)?.sectorsVisited).toBe(2);
  });

  it('gathers foreground survey candidates along the ray segment with a radius-enforcing source', () => {
    const ring = makeRing(5n);
    const origin: RingPos = { ts0: 10, s: 0, u: 0, h: EYE_HEIGHT_M };
    // viewDirection(0, 0) aims along +s: 500 m = 7*64 + 52, 1,000 m = 15*64 + 40.
    const foreground: Feature = makeFeature({
      id: 41,
      kind: 'ridge',
      pos: { ts0: 17, s: 52, u: 0, h: EYE_HEIGHT_M },
      score: 0.95,
      sizeM: 25,
      nameSeed: 410,
    });
    const farAtHit: Feature = makeFeature({
      id: 42,
      kind: 'basin',
      pos: { ts0: 25, s: 40, u: 0, h: EYE_HEIGHT_M },
      score: 0.4,
      sizeM: 25,
      nameSeed: 420,
    });
    const all = [foreground, farAtHit];
    const radiusAware: FeatureSource = {
      featuresNear(spec, pos, radiusM) {
        return all.filter((f) => {
          const ds = deltaPosS(pos, f.pos, spec.circumferenceM);
          const du = f.pos.u - pos.u;
          return Math.hypot(ds, du) <= radiusM;
        });
      },
    };
    const world = createWorld([SIM_ATLAS_FLAG]);
    setWorldFeatureSource(world, radiusAware);
    setRing(world, ring, origin, [0, 0]);

    const survey: SurveyResult = { kind: 'ground', distanceM: 1_000 };
    const msg = attachSurveyFeature(world, ring, survey, farAtHit.pos, 1_000, world.view);
    expect(survey.feature?.ref.id).toBe(41);
    expect(survey.feature?.discovered).toBe(false);
    expect(msg?.entry.ref.id).toBe(41);
  });

  it('loads a matching snapshot, ignores wrong ring keys, avoids inflating standing or arrived sectors, and appends discoveries', () => {
    const ringA = makeRing(1n);
    const ringB = makeRing(2n);
    const keyA = ringKey(ringA);
    const keyB = ringKey(ringB);
    const ground = createFlatGround(ringA.circumferenceM, 10);
    const secTiles = Math.ceil((sectorSizeM(ringA) + 64) / 64);
    const existingEntry = {
      ref: { i: 0, j: 0, id: 10 },
      kind: 'canyon' as const,
      nameSeed: 99,
      pos: { ts0: 1, s: 0, u: 0, h: 10 },
      atMs: 1_000,
      how: 'arrived' as const,
    };
    const newPeak = makeFeature({ id: 11, pos: { ts0: 10, s: 0, u: 0, h: 0 }, sizeM: 30 });
    const world = createWorld([SIM_ATLAS_FLAG]);
    setWorldFeatureSource(world, fakeSource([newPeak]).source);
    setPlayerGround(world, ground);
    setRing(world, ringA, { ts0: secTiles, s: 10, u: 0, h: 10 + EYE_HEIGHT_M }, [0, 0]);
    placePlayer(world, ground, { ts0: secTiles, s: 10, u: 0, h: 10 }, [0, 0]);
    expect(getPlayerState(world)?.grounded).toBe(true);

    const saved: AtlasSnapshot = {
      ringKey: keyA,
      entries: [existingEntry],
      waypoints: [{ id: 5, pos: { ts0: 2, s: 0, u: 0, h: 10 }, label: 'Camp' }],
      sectorsVisited: 2,
    };
    const loaded = handleLoadAtlas(world, saved);
    expect(loaded).toEqual({ ...saved, visitedSectors: ['1/0', '0/0'] });

    // Standing in sector 1 after reload and walking back to arrived sector 0 keeps sectorsVisited at 2.
    stepAtlas(world);
    expect(getWorldAtlas(world)?.sectorsVisited).toBe(2);
    placePlayer(world, ground, { ts0: 1, s: 0, u: 0, h: 10 }, [0, 0]);
    stepAtlas(world);
    expect(getWorldAtlas(world)?.sectorsVisited).toBe(2);

    // Snapshot for another ring is ignored without touching current entries.
    expect(handleLoadAtlas(world, { ...saved, ringKey: keyB, entries: [] })).toBeNull();
    expect(getWorldAtlas(world)?.entryCount).toBe(1);

    // Walking to a second feature appends to the loaded atlas and round-trips via structuredClone.
    teleport(world, { ts0: 10, s: 0, u: 0, h: EYE_HEIGHT_M }, [0, 0]);
    stepAtlas(world);
    const snap = getWorldAtlas(world)?.snapshot();
    expect(snap?.entries.map((e) => e.ref.id)).toEqual([10, 11]);
    expect(structuredClone(snap)).toEqual(snap);
  });

  it('caps waypoints at 16 (dropping oldest), never reuses ids, and throttles dirty sync to 1 s', () => {
    const atlas = new RingAtlas('ring:1');
    const pos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
    const ids: number[] = [];
    for (let i = 0; i < MAX_WAYPOINTS + 5; i++) {
      const wp = atlas.setWaypoint(pos, `WP ${i}`);
      expect(wp).not.toBeNull();
      if (wp) ids.push(wp.id);
    }
    expect(new Set(ids).size).toBe(MAX_WAYPOINTS + 5);
    const snap = atlas.snapshot();
    expect(snap.waypoints).toHaveLength(MAX_WAYPOINTS);
    expect(snap.waypoints[0]?.id).toBe(6);
    expect(snap.waypoints[MAX_WAYPOINTS - 1]?.id).toBe(MAX_WAYPOINTS + 5);

    // Clearing the newest waypoint or resetting via loadSnapshot(null) never reuses an id.
    expect(atlas.clearWaypoint(MAX_WAYPOINTS + 5)).toBe(true);
    expect(atlas.clearWaypoint(9999)).toBe(false);
    expect(atlas.setWaypoint(pos, 'After clear')?.id).toBe(MAX_WAYPOINTS + 6);
    atlas.loadSnapshot(null);
    expect(atlas.setWaypoint(pos, 'After reset')?.id).toBe(MAX_WAYPOINTS + 7);

    // Throttling: loadSnapshot forces sync on tick 10; next dirty sync waits 60 ticks.
    expect(atlas.takePendingSnapshot(10)).not.toBeNull();
    atlas.setWaypoint(pos, 'Throttled');
    expect(atlas.takePendingSnapshot(10 + ATLAS_SYNC_INTERVAL_TICKS - 1)).toBeNull();
    expect(atlas.takePendingSnapshot(10 + ATLAS_SYNC_INTERVAL_TICKS)).not.toBeNull();
  });

  it('steps well under ten times the 0.1 ms per-tick budget once cached', async () => {
    const ring = makeRing();
    const nearby = Array.from({ length: 16 }, (_, idx) =>
      makeFeature({ id: idx + 1, pos: { ts0: 10 + (idx % 4), s: idx * 3, u: idx * 12, h: 0 } }),
    );
    const world = createWorld([SIM_ATLAS_FLAG]);
    setWorldFeatureSource(world, fakeSource(nearby).source);
    setRing(world, ring, { ts0: 10, s: 1, u: 2, h: EYE_HEIGHT_M }, [0, 0]);
    for (let i = 0; i < 64; i++) {
      world.tick = i;
      stepAtlas(world);
      world.outbox.length = 0;
    }
    const ticksPerRound = 1000;
    let tick = 64;
    const m = await measureBudget(
      () => {
        for (let i = 0; i < ticksPerRound; i++) {
          world.tick = tick++;
          stepAtlas(world);
          world.outbox.length = 0;
        }
      },
      { rounds: 3, warmups: 0 },
    );
    const perTickMs = m.normalisedMs / ticksPerRound;
    const budgetMs = 0.1;
    console.log(
      `sim-atlas tick: ${perTickMs.toFixed(4)} ms/tick after runner factor ${m.runnerFactor.toFixed(2)} (budget ${budgetMs} ms)`,
    );
    // Real budget is 0.1 ms; fail only at 10x per AGENTS.md rule 9.
    expect(perTickMs).toBeLessThan(budgetMs * 10);
  });

  it('discovers a real worldgen feature via default featuresNear with matching sector coordinates', () => {
    const ring = makeRing(7n);
    const ctx = ringContext(ring);
    let picked: { i: number; j: number; feature: Feature } | null = null;
    for (let i = 0; i < 16 && !picked; i++) {
      const sec = sectorFeatures(ctx, i, 0);
      const first = sec.features[0];
      if (first) picked = { i: sec.i, j: sec.j, feature: first };
    }
    if (!picked) throw new Error('expected at least one notable feature in sectors 0..15');

    const world = createWorld([SIM_ATLAS_FLAG]);
    setAtlasClock(world, () => 42_000);
    const f = picked.feature;
    setRing(world, ring, { ...f.pos, h: f.pos.h + EYE_HEIGHT_M }, [0, 0]);
    stepAtlas(world);

    const discoveries = drainAtlasMessages(world).filter((m) => m.type === 'discovery');
    const match = discoveries.find(
      (m) => m.entry.ref.i === picked.i && m.entry.ref.j === picked.j && m.entry.ref.id === f.id,
    );
    expect(match).toBeDefined();
    expect(match?.entry.how).toBe('arrived');
    expect(match?.entry.atMs).toBe(42_000);

    // Stepping again at the same position emits no duplicate discovery.
    stepAtlas(world);
    expect(drainAtlasMessages(world).filter((m) => m.type === 'discovery')).toHaveLength(0);
  });
});

describe('sim-atlas worker message wiring', () => {
  let handle: SimWorkerHandle | null = null;
  let ports: MessagePort[] = [];

  afterEach(() => {
    handle?.stop();
    handle = null;
    stopObs();
    for (const p of ports) p.close();
    ports = [];
  });

  it('round-trips loadAtlas (matching and mismatched ring), setWaypoint, and clearWaypoint', async () => {
    const listeners = new Set<(ev: MessageEvent) => void>();
    const posted: SimToMain[] = [];
    const scope = {
      crossOriginIsolated: true,
      postMessage(data: SimToMain) {
        posted.push(data);
      },
      addEventListener(type: string, fn: (ev: MessageEvent) => void) {
        if (type === 'message') listeners.add(fn);
      },
      removeEventListener(type: string, fn: (ev: MessageEvent) => void) {
        if (type === 'message') listeners.delete(fn);
      },
    } as unknown as WorkerScope;
    const deliver = (data: unknown) => {
      for (const fn of listeners) fn({ data } as MessageEvent);
    };

    const obsCh = new MessageChannel();
    const snapCh = new MessageChannel();
    ports.push(obsCh.port1, obsCh.port2, snapCh.port1, snapCh.port2);

    const ringA = makeRing(11n);
    const ringB = makeRing(12n);
    const keyA = ringKey(ringA);
    const keyB = ringKey(ringB);

    handle = startSimWorker(scope);
    deliver({
      v: 1,
      type: 'init',
      flags: [SIM_ATLAS_FLAG],
      snapshots: {
        input: new SharedArrayBuffer(INPUT_SNAPSHOT_BYTES),
        view: new SharedArrayBuffer(VIEW_SNAPSHOT_BYTES),
      },
      snapshotPort: snapCh.port2,
      obs: obsCh.port2,
    });
    expect(handle.world).not.toBeNull();
    if (handle.world) setWorldFeatureSource(handle.world, fakeSource([]).source);
    deliver({
      v: 1,
      type: 'setRing',
      spec: ringA,
      spawn: { ts0: 0, s: 0, u: 0, h: EYE_HEIGHT_M },
      look: [0, 0],
    });

    const saved: AtlasSnapshot = {
      ringKey: keyA,
      entries: [
        {
          ref: { i: 0, j: 0, id: 7 },
          kind: 'peak',
          nameSeed: 321,
          pos: { ts0: 5, s: 0, u: 0, h: 20 },
          atMs: 9_000,
          how: 'surveyed',
        },
      ],
      waypoints: [{ id: 3, pos: { ts0: 2, s: 0, u: 0, h: 0 }, label: 'Origin' }],
      sectorsVisited: 2,
    };
    deliver({ v: 1, type: 'loadAtlas', snapshot: saved });
    await vi.waitFor(() => {
      expect(posted.filter((m) => m.type === 'atlas')).toHaveLength(1);
    });
    const atlasReplies = posted.filter((m) => m.type === 'atlas');
    expect(atlasReplies[0]?.snapshot).toEqual({ ...saved, visitedSectors: ['0/0'] });

    // Snapshot for a different ring is ignored with no replacement `atlas` reply.
    deliver({ v: 1, type: 'loadAtlas', snapshot: { ...saved, ringKey: keyB, entries: [] } });
    expect(posted.filter((m) => m.type === 'atlas')).toHaveLength(1);
    expect(handle.world && getWorldAtlas(handle.world)?.entryCount).toBe(1);

    // Waypoints are assigned session-monotonic ids (> loaded max 3) and removed cleanly.
    deliver({
      v: 1,
      type: 'setWaypoint',
      pos: { ts0: 9, s: 4, u: -12, h: 15 },
      label: 'Ridge',
      feature: { i: 0, j: 0, id: 7 },
    });
    const afterSet = handle.world ? getWorldAtlas(handle.world)?.snapshot() : undefined;
    expect(afterSet?.waypoints).toHaveLength(2);
    const addedId = afterSet?.waypoints[1]?.id ?? 0;
    expect(addedId).toBeGreaterThan(3);

    deliver({ v: 1, type: 'clearWaypoint', id: addedId });
    const afterClear = handle.world ? getWorldAtlas(handle.world)?.snapshot() : undefined;
    expect(afterClear?.waypoints.map((w) => w.id)).toEqual([3]);
  });

  it('guards non-finite sectors/timestamps, deduplicates loaded waypoint ids, and hardens snap/stepAtlas (#662)', () => {
    const ring = makeRing(19n);
    const key = ringKey(ring);
    const atlas = new RingAtlas(key);

    // Non-safe-integer sectors are rejected instead of adding "NaN/0".
    expect(atlas.visitSector(Number.NaN, 0)).toBe(false);
    expect(atlas.visitSector(0, Number.POSITIVE_INFINITY)).toBe(false);
    expect(atlas.visitSector(1.5, 0)).toBe(false);
    expect(atlas.sectorsVisited).toBe(0);

    // Non-finite atMs is normalised to 0.
    const peak = makeFeature();
    const rec = atlas.recordDiscovery({ i: 0, j: 0, id: peak.id }, peak, 'surveyed', Number.NaN);
    expect(rec.entry.atMs).toBe(0);

    // Duplicate waypoint ids in loadSnapshot are deduplicated (latest wins) and non-array fields do not throw.
    const dupSnap: AtlasSnapshot = {
      ringKey: key,
      entries: [],
      waypoints: [
        { id: 4, pos: { ts0: 1, s: 0, u: 0, h: 0 }, label: 'Old' },
        { id: 5, pos: { ts0: 2, s: 0, u: 0, h: 0 }, label: 'Five' },
        { id: 4, pos: { ts0: 3, s: 0, u: 0, h: 0 }, label: 'Updated' },
      ],
      sectorsVisited: 1e300,
    };
    expect(atlas.loadSnapshot(dupSnap)).toBe(true);
    expect(atlas.snapshot().waypoints.map((w) => [w.id, w.label])).toEqual([
      [5, 'Five'],
      [4, 'Updated'],
    ]);
    expect(atlas.clearWaypoint(4)).toBe(true);
    expect(atlas.clearWaypoint(4)).toBe(false);
    expect(Number.isSafeInteger(atlas.sectorsVisited)).toBe(true);
    expect(
      atlas.loadSnapshot({
        ringKey: key,
        entries: null as unknown as AtlasSnapshot['entries'],
        waypoints: null as unknown as AtlasSnapshot['waypoints'],
        sectorsVisited: 0,
      }),
    ).toBe(true);

    // snapFeatureOnRay rejects Infinity dir, NaN snapRad, and NaN feature score/sizeM.
    const origin: RingPos = { ts0: 10, s: 0, u: 0, h: 0 };
    const validAhead = makeFeature({ id: 2, pos: { ts0: 10, s: 50, u: 0, h: 0 }, score: 0.5 });
    const nanScore = makeFeature({
      id: 1,
      pos: { ts0: 10, s: 50, u: 0, h: 0 },
      score: Number.NaN,
    });
    const behind = makeFeature({ id: 3, pos: { ts0: 9, s: 10, u: 0, h: 0 }, score: 1 });
    expect(
      snapFeatureOnRay(ring, origin, [Number.POSITIVE_INFINITY, 0, 0], [validAhead]),
    ).toBeNull();
    expect(snapFeatureOnRay(ring, origin, [1, 0, 0], [behind], undefined, Number.NaN)).toBeNull();
    expect(snapFeatureOnRay(ring, origin, [1, 0, 0], [nanScore, validAhead])?.id).toBe(2);

    // stepAtlas and attachSurveyFeature do not call featuresNear or poison sectors on non-finite pos.
    const world = createWorld([SIM_ATLAS_FLAG]);
    const fake = fakeSource([validAhead]);
    setWorldFeatureSource(world, fake.source);
    setRing(world, ring, origin, [0, 0]);
    world.view.pos.s = Number.NaN;
    stepAtlas(world);
    stepAtlas(world);
    expect(fake.calls).toBe(0);
    expect(getWorldAtlas(world)?.sectorsVisited).toBe(0);
    const survey: SurveyResult = { kind: 'ground', distanceM: 50 };
    expect(attachSurveyFeature(world, ring, survey, origin, 50, world.view)).toBeNull();
    expect(fake.calls).toBe(0);
  });

  it('persists visitedSectors across reloads so revisiting empty sectors never inflates sectorsVisited (#542, #681)', () => {
    const ring = makeRing(23n);
    const key = ringKey(ring);
    const secTiles = Math.ceil((sectorSizeM(ring) + 64) / 64);
    const ground = createFlatGround(ring.circumferenceM, 10);

    // Session 1: walk across 3 sectors with zero discoveries.
    const world1 = createWorld([SIM_ATLAS_FLAG]);
    setWorldFeatureSource(world1, fakeSource([]).source);
    setPlayerGround(world1, ground);
    setRing(world1, ring, { ts0: 1, s: 10, u: 0, h: 10 + EYE_HEIGHT_M }, [0, 0]);
    placePlayer(world1, ground, { ts0: 1, s: 10, u: 0, h: 10 }, [0, 0]);
    stepAtlas(world1);
    placePlayer(world1, ground, { ts0: secTiles + 1, s: 10, u: 0, h: 10 }, [0, 0]);
    stepAtlas(world1);
    placePlayer(world1, ground, { ts0: secTiles * 2 + 1, s: 10, u: 0, h: 10 }, [0, 0]);
    stepAtlas(world1);

    const saved = getWorldAtlas(world1)?.snapshot();
    expect(saved?.sectorsVisited).toBe(3);
    expect(saved?.visitedSectors).toEqual(['0/0', '1/0', '2/0']);

    // Session 2: reload standing in sector 2/0, then walk back through empty sectors 0/0 and 1/0.
    const world2 = createWorld([SIM_ATLAS_FLAG]);
    setWorldFeatureSource(world2, fakeSource([]).source);
    setPlayerGround(world2, ground);
    setRing(world2, ring, { ts0: secTiles * 2 + 1, s: 10, u: 0, h: 10 + EYE_HEIGHT_M }, [0, 0]);
    placePlayer(world2, ground, { ts0: secTiles * 2 + 1, s: 10, u: 0, h: 10 }, [0, 0]);
    expect(saved).toBeDefined();
    const loaded = handleLoadAtlas(world2, saved ?? null);
    expect(loaded?.visitedSectors).toEqual(['0/0', '1/0', '2/0']);

    stepAtlas(world2);
    expect(getWorldAtlas(world2)?.sectorsVisited).toBe(3);
    placePlayer(world2, ground, { ts0: 1, s: 10, u: 0, h: 10 }, [0, 0]);
    stepAtlas(world2);
    placePlayer(world2, ground, { ts0: secTiles + 1, s: 10, u: 0, h: 10 }, [0, 0]);
    stepAtlas(world2);
    expect(getWorldAtlas(world2)?.sectorsVisited).toBe(3);

    // Entering an unvisited 4th sector increments the count once.
    placePlayer(world2, ground, { ts0: secTiles * 3 + 1, s: 10, u: 0, h: 10 }, [0, 0]);
    stepAtlas(world2);
    expect(getWorldAtlas(world2)?.sectorsVisited).toBe(4);
    expect(getWorldAtlas(world2)?.snapshot().visitedSectors).toEqual(['0/0', '1/0', '2/0', '3/0']);

    // loadSnapshot ignores non-canonical or non-string visitedSectors entries and preserves sectorsVisited floor.
    const atlas = new RingAtlas(key);
    expect(
      atlas.loadSnapshot({
        ringKey: key,
        entries: [],
        waypoints: [],
        sectorsVisited: 3,
        visitedSectors: ['0/0', '01/2', '-0/0', 'bad', 42 as unknown as string, '-3/4', '0/0'],
      }),
    ).toBe(true);
    expect(atlas.sectorsVisited).toBe(3);
    expect(atlas.snapshot().visitedSectors).toEqual(['0/0', '-3/4']);
    expect(atlas.visitSector(0, 0)).toBe(false);
    expect(atlas.visitSector(-3, 4)).toBe(false);
    expect(atlas.visitSector(5, 0)).toBe(true);
    expect(atlas.sectorsVisited).toBe(4);
  });

  it('sanitizes corrupt snapshot nameSeed and waypoint labels and skips invalid external features (#838)', () => {
    const ring = makeRing(29n);
    const key = ringKey(ring);
    const atlas = new RingAtlas(key);
    expect(
      atlas.loadSnapshot({
        ringKey: key,
        entries: [
          {
            ref: { i: 0, j: 0, id: 1 },
            kind: 'peak',
            nameSeed: Number.NaN,
            pos: { ts0: 1, s: 0, u: 0, h: 10 },
            atMs: 500,
            how: 'surveyed',
          },
          {
            ref: { i: 0, j: 0, id: 2 },
            kind: 'basin',
            nameSeed: 42.9,
            pos: { ts0: 2, s: 0, u: 0, h: 5 },
            atMs: 600,
            how: 'arrived',
          },
        ],
        waypoints: [
          { id: 1, pos: { ts0: 1, s: 0, u: 0, h: 10 }, label: undefined as unknown as string },
        ],
        sectorsVisited: 1,
      }),
    ).toBe(true);
    const snap = atlas.snapshot();
    expect(snap.entries[0]?.nameSeed).toBe(0);
    expect(snap.entries[1]?.nameSeed).toBe(42);
    expect(snap.waypoints[0]?.label).toBe('');
    expect(atlas.setWaypoint({ ts0: 1, s: 0, u: 0, h: 10 }, null as unknown as string)?.label).toBe(
      '',
    );

    const world = createWorld([SIM_ATLAS_FLAG]);
    const validPeak = makeFeature({
      id: 9,
      pos: { ts0: 10, s: 0, u: 0, h: 100 },
      sizeM: 30,
      nameSeed: 555,
    });
    const invalidFeatures: Feature[] = [
      makeFeature({ id: Number.NaN, pos: { ts0: 10, s: 0, u: 0, h: 100 } }),
      makeFeature({ id: 10, pos: { ts0: 10, s: Number.NaN, u: 0, h: 100 } }),
      makeFeature({
        id: 11,
        kind: 'invalid-kind' as unknown as Feature['kind'],
        pos: { ts0: 10, s: 0, u: 0, h: 100 },
      }),
      makeFeature({ id: 12, sizeM: -5, pos: { ts0: 10, s: 0, u: 0, h: 100 } }),
      validPeak,
    ];
    setWorldFeatureSource(world, fakeSource(invalidFeatures).source);
    setRing(world, ring, { ts0: 10, s: 0, u: 0, h: 100 + EYE_HEIGHT_M }, [0, 0]);
    stepAtlas(world);
    const entries = getWorldAtlas(world)?.snapshot().entries ?? [];
    expect(entries.map((e) => e.ref.id)).toEqual([9]);

    const survey: SurveyResult = { kind: 'ground', distanceM: 20 };
    attachSurveyFeature(world, ring, survey, validPeak.pos, 20, {
      pos: { ts0: 10, s: -20, u: 0, h: validPeak.pos.h },
      yaw: 0,
      pitch: 0,
    });
    expect(survey.feature?.ref.id).toBe(9);
  });

  it('guards degenerate ring geometry, clears atlas state on ring detach/disable, and blocks MAX_SAFE_INTEGER waypoint IDs (#1673)', () => {
    const ring = makeRing(41n);
    const key = ringKey(ring);

    // 1. loadSnapshot rejects undefined/primitive payloads without throwing and drops MAX_SAFE_INTEGER waypoint IDs.
    const atlas = new RingAtlas(key);
    expect(atlas.loadSnapshot(undefined as unknown as AtlasSnapshot)).toBe(false);
    expect(atlas.loadSnapshot('corrupt' as unknown as AtlasSnapshot)).toBe(false);
    expect(
      atlas.loadSnapshot({
        ringKey: key,
        entries: [],
        waypoints: [
          {
            id: Number.MAX_SAFE_INTEGER,
            pos: { ts0: 1, s: 0, u: 0, h: 10 },
            label: 'overflow',
          },
          { id: 5, pos: { ts0: 2, s: 0, u: 0, h: 10 }, label: 'ok' },
        ],
        sectorsVisited: 0,
      }),
    ).toBe(true);
    expect(atlas.snapshot().waypoints.map((w) => w.id)).toEqual([5]);
    const nextWp = atlas.setWaypoint({ ts0: 3, s: 0, u: 0, h: 10 }, 'fresh');
    expect(nextWp?.id).toBe(6);

    // 2. Detaching world.ring (spec -> null -> same spec) clears stale discoveries & waypoints.
    const world = createWorld([SIM_ATLAS_FLAG]);
    const peak = makeFeature({
      id: 77,
      pos: { ts0: 5, s: 0, u: 0, h: 10 },
      sizeM: 25,
    });
    setWorldFeatureSource(world, fakeSource([peak]).source);
    setRing(world, ring, { ts0: 5, s: 0, u: 0, h: 10 + EYE_HEIGHT_M }, [0, 0]);
    stepAtlas(world);
    handleSetWaypoint(world, { ts0: 5, s: 0, u: 0, h: 10 }, 'camp');
    expect(getWorldAtlas(world)?.entryCount).toBe(1);
    expect(getWorldAtlas(world)?.waypointCount).toBe(1);

    world.ring = null;
    stepAtlas(world);
    expect(getWorldAtlas(world)).toBeNull();

    // Re-attaching the exact same RingSpec reference starts with a fresh atlas!
    setRing(world, ring, { ts0: 100, s: 0, u: 0, h: 10 + EYE_HEIGHT_M }, [0, 0]);
    expect(getWorldAtlas(world)?.entryCount).toBe(0);
    expect(getWorldAtlas(world)?.waypointCount).toBe(0);

    // 3. Degenerate ring geometry (circumferenceM <= 0 / widthM <= 0) skips stepAtlas safely without NaN sectors.
    const badRing = { ...ring, circumferenceM: 0, widthM: Number.NaN };
    setRing(world, badRing, { ts0: 0, s: 0, u: 0, h: 10 + EYE_HEIGHT_M }, [0, 0]);
    expect(() => stepAtlas(world)).not.toThrow();
    expect(getWorldAtlas(world)?.sectorsVisited).toBe(0);
  });

  it('guards NaN feature sizeM, NaN/backward snapshot ticks, null-proto labels, extreme ts0, and throwing feature sources', () => {
    const ring = makeRing(53n);
    const key = ringKey(ring);

    // 1. withinArrivalHeight falls back to minimum 8m tolerance when sizeM is NaN, and guards nullish inputs.
    expect(withinArrivalHeight(10, { pos: { ts0: 0, s: 0, u: 0, h: 10 }, sizeM: Number.NaN })).toBe(
      true,
    );
    expect(withinArrivalHeight(Number.NaN, { pos: { ts0: 0, s: 0, u: 0, h: 10 }, sizeM: 20 })).toBe(
      false,
    );
    expect(withinArrivalHeight(10, null as unknown as Feature)).toBe(false);

    // 2. RingAtlas sanitizes null-prototype labels and guards NaN / backward ticks in takePendingSnapshot().
    const atlas = new RingAtlas(key);
    const nullProto = Object.create(null) as unknown as string;
    const wp = atlas.setWaypoint({ ts0: 0, s: 0, u: 0, h: 0 }, nullProto);
    expect(wp?.label).toBe('');
    expect(atlas.takePendingSnapshot(Number.NaN)).toBeNull();
    expect(atlas.takePendingSnapshot(100)).not.toBeNull();
    atlas.visitSector(1, 0);
    // Backward tick jump rebases cleanly so dirty snapshot is still emitted.
    expect(atlas.takePendingSnapshot(10)).not.toBeNull();

    // 3. snapFeatureOnRay clamps snapRad > PI and guards nullish inputs/entries.
    const f = makeFeature({ id: 5, pos: { ts0: 1, s: 0, u: 0, h: 0 }, sizeM: 20, score: 10 });
    expect(
      snapFeatureOnRay(
        ring,
        { ts0: 0, s: 0, u: 0, h: 0 },
        [-1, 0, 0],
        [null as unknown as Feature, f],
        undefined,
        Math.PI * 2,
      )?.id,
    ).toBe(5);
    expect(
      snapFeatureOnRay(
        null as unknown as typeof ring,
        { ts0: 0, s: 0, u: 0, h: 0 },
        [1, 0, 0],
        [f],
      ),
    ).toBeNull();
    expect(
      snapFeatureOnRay(ring, { ts0: 0, s: 0, u: 0, h: 0 }, [-1, 0, 0], [f], undefined, -0.1),
    ).toBeNull();

    // 4. stepAtlas & featureRefFor survive extreme ts0 = 1e308 and throwing featureSource / clock.
    const world = createWorld([SIM_ATLAS_FLAG]);
    setWorldFeatureSource(world, {
      featuresNear() {
        throw new Error('source boom');
      },
    });
    setAtlasClock(world, () => {
      throw new Error('clock boom');
    });
    setRing(world, ring, { ts0: 1e308, s: 0, u: 0, h: 10 + EYE_HEIGHT_M }, [0, 0]);
    expect(() => stepAtlas(world)).not.toThrow();
    const ref = featureRefFor(ring, { id: 9, pos: { ts0: 1e308, s: 0, u: 0, h: 0 } });
    expect(Number.isSafeInteger(ref.i)).toBe(true);
    expect(Number.isSafeInteger(ref.j)).toBe(true);
    expect(atlasEnabled(null as unknown as typeof world)).toBe(false);
    expect(ringKeyForSpec(null as unknown as typeof ring)).toBe('fixture:unknown:0:0');
  });

  it('excludes Option B glass bays from arrival discovery, survey snapping, loaded snapshots, and snaps waypoints onto solid land strips', () => {
    const base = makeRing(71n);
    const optionB: RingSpec = {
      ...base,
      ends: 'caps',
      bands: 6,
      generator: 'oneill-banded-v1',
    };
    const optionBOdd: RingSpec = { ...optionB, bands: 3 };
    const optionBDefaulted: RingSpec = {
      ...optionB,
      bands: undefined,
    };
    const optionBNaN: RingSpec = { ...optionB, bands: Number.NaN };
    const optionA: RingSpec = { ...base, ends: 'caps', bands: 1, generator: 'oneill-v1' };

    expect(resolveAtlasOptionBBandPairs(optionB)).toBe(3);
    expect(resolveAtlasOptionBBandPairs(optionBOdd)).toBe(3);
    expect(resolveAtlasOptionBBandPairs(optionBDefaulted)).toBe(3);
    expect(resolveAtlasOptionBBandPairs(optionBNaN)).toBe(3);
    expect(resolveAtlasOptionBBandPairs(optionA)).toBe(0);
    expect(resolveAtlasOptionBBandPairs(base)).toBe(0);
    expect(resolveAtlasOptionBBandPairs(null)).toBe(0);

    const C = optionB.circumferenceM;
    const periodM = C / 3;
    const landAbsS = periodM * 0.25;
    const glassAbsS = periodM * 0.75;
    const seamAbsS = periodM * 0.49;
    const landPos: RingPos = { ts0: Math.floor(landAbsS / 64), s: landAbsS % 64, u: 0, h: 12 };
    const glassPos: RingPos = { ts0: Math.floor(glassAbsS / 64), s: glassAbsS % 64, u: 0, h: 12 };
    const seamPos: RingPos = { ts0: Math.floor(seamAbsS / 64), s: seamAbsS % 64, u: 0, h: 12 };

    expect(isAtlasPosOnOptionBWindow(optionB, landPos, ATLAS_OPTION_B_WINDOW_MARGIN)).toBe(false);
    expect(isAtlasPosOnOptionBWindow(optionB, glassPos)).toBe(true);
    expect(isAtlasPosOnOptionBWindow(optionB, seamPos, ATLAS_OPTION_B_WINDOW_MARGIN)).toBe(true);
    expect(isAtlasPosOnOptionBWindow(base, glassPos)).toBe(false);

    // Zero-alloc snap moves glass & seam-margin targets onto safe land interior and leaves safe land intact.
    const snapped: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
    expect(snapAtlasPosToLandStripInto(optionB, glassPos, snapped)).toBe(true);
    expect(isAtlasPosOnOptionBWindow(optionB, snapped, ATLAS_OPTION_B_WINDOW_MARGIN)).toBe(false);
    expect(snapAtlasPosToLandStripInto(optionB, seamPos, snapped)).toBe(true);
    expect(isAtlasPosOnOptionBWindow(optionB, snapped, ATLAS_OPTION_B_WINDOW_MARGIN)).toBe(false);
    expect(snapAtlasPosToLandStripInto(optionB, landPos, snapped)).toBe(false);
    expect(Math.abs(deltaPosS(snapped, landPos, C))).toBeLessThan(1e-6);

    // 1. Arrival discovery & survey snapping filter out glass-bay features while preserving land-strip features.
    const landPeak = makeFeature({ id: 101, pos: landPos, sizeM: 30, score: 0.9 });
    const glassPeak = makeFeature({ id: 102, pos: glassPos, sizeM: 30, score: 0.95 });
    const world = createWorld([SIM_ATLAS_FLAG]);
    setAtlasClock(world, () => 12_345);
    setWorldFeatureSource(world, fakeSource([landPeak, glassPeak]).source);
    setRing(world, optionB, { ...glassPos, h: glassPos.h + EYE_HEIGHT_M }, [0, 0]);
    stepAtlas(world);
    expect(getWorldAtlas(world)?.entryCount).toBe(0);

    const glassSurvey: SurveyResult = { kind: 'ground', distanceM: 25 };
    expect(
      attachSurveyFeature(world, optionB, glassSurvey, glassPos, 25, {
        pos: { ts0: glassPos.ts0, s: glassPos.s - 25, u: 0, h: glassPos.h },
        yaw: 0,
        pitch: 0,
      }),
    ).toBeNull();
    expect(glassSurvey.feature).toBeUndefined();

    // Survey snapping hits the solid land-strip peak (`surveyed`), then arrival upgrades it to `arrived`.
    const landSurvey: SurveyResult = { kind: 'ground', distanceM: 25 };
    const surveyMsg = attachSurveyFeature(world, optionB, landSurvey, landPos, 25, {
      pos: { ts0: landPos.ts0, s: landPos.s - 25, u: 0, h: landPos.h },
      yaw: 0,
      pitch: 0,
    });
    expect(surveyMsg?.entry.ref.id).toBe(101);
    expect(surveyMsg?.entry.how).toBe('surveyed');
    expect(landSurvey.feature?.ref.id).toBe(101);

    world.view.pos = { ...landPos, h: landPos.h + EYE_HEIGHT_M };
    stepAtlas(world);
    const afterArrive = getWorldAtlas(world)?.snapshot().entries ?? [];
    expect(afterArrive.map((e) => [e.ref.id, e.how])).toEqual([[101, 'arrived']]);

    // 2. handleSetWaypoint snaps glass-bay targets onto safe solid land strips and strips C0/DEL control bytes.
    const rawLabel = `Ridge\u0000\u0007\u001f\u007f${'X'.repeat(160)}`;
    const wp = handleSetWaypoint(world, glassPos, rawLabel);
    expect(wp).not.toBeNull();
    if (!wp) throw new Error('expected snapped waypoint');
    expect(isAtlasPosOnOptionBWindow(optionB, wp.pos, ATLAS_OPTION_B_WINDOW_MARGIN)).toBe(false);
    expect(wp.label.length).toBe(128);
    expect(wp.label.startsWith('RidgeXXXX')).toBe(true);

    // 3. handleLoadAtlas filters glass-bay entries/waypoints and rejects array-typed payloads.
    const keyB = ringKeyForSpec(optionB);
    expect(handleLoadAtlas(world, [] as unknown as AtlasSnapshot)).toBeNull();
    const loaded = handleLoadAtlas(world, {
      ringKey: keyB,
      entries: [
        {
          ref: { i: 0, j: 0, id: 101 },
          kind: 'peak',
          nameSeed: 1,
          pos: landPos,
          atMs: 100,
          how: 'arrived',
        },
        {
          ref: { i: 1, j: 0, id: 102 },
          kind: 'peak',
          nameSeed: 2,
          pos: glassPos,
          atMs: 200,
          how: 'surveyed',
        },
      ],
      waypoints: [
        { id: 1, pos: landPos, label: 'Land\nCamp' },
        { id: 2, pos: glassPos, label: 'GlassBay' },
      ],
      sectorsVisited: 2,
    });
    expect(loaded?.entries.map((e) => e.ref.id)).toEqual([101]);
    expect(loaded?.waypoints.map((w) => [w.id, w.label])).toEqual([[1, 'LandCamp']]);

    // 4. Overflow-safe circumferential wrap on huge safe-integer ts0 discovers land feature cleanly.
    const tilesPerRing = Math.round(C / 64);
    const hugeTs0Pos: RingPos = {
      ts0: landPos.ts0 + tilesPerRing * 1_000_000,
      s: landPos.s,
      u: landPos.u,
      h: landPos.h + EYE_HEIGHT_M,
    };
    expect(Math.abs(wrapAtlasAbsS(hugeTs0Pos, C) - landAbsS)).toBeLessThan(1e-6);
    const norm = normaliseAtlasPosSafe(hugeTs0Pos, C);
    expect(Math.abs(deltaPosS(norm, landPos, C))).toBeLessThan(1e-6);

    const worldHuge = createWorld([SIM_ATLAS_FLAG]);
    setWorldFeatureSource(worldHuge, fakeSource([landPeak]).source);
    setRing(worldHuge, optionB, hugeTs0Pos, [0, 0]);
    stepAtlas(worldHuge);
    expect(
      getWorldAtlas(worldHuge)
        ?.snapshot()
        .entries.map((e) => e.ref.id),
    ).toEqual([101]);

    // Malformed feature / spec passed to featureRefFor never throws.
    expect(featureRefFor(optionB, null as unknown as Feature)).toEqual({ i: 0, j: 0, id: 0 });
    expect(featureRefFor(null as unknown as RingSpec, landPeak)).toEqual({ i: 0, j: 0, id: 0 });
  });
});
