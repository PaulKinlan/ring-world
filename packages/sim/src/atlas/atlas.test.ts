import { emptyInputState, type RingPos, type RingSpec } from '@arcward/core';
import { presets, ringKey, ringSpecFromSeed, sectorSizeM } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { stepWorld, TICK_S } from '../core/sim.ts';
import { createWorld, setMode, setRing, teleport } from '../core/world.ts';
import { EYE_HEIGHT_M } from '../player/capsule.ts';
import { viewDirection } from '../survey/arch.ts';
import { ATLAS_SYNC_INTERVAL_TICKS, MAX_WAYPOINTS, RingAtlas, SIM_ATLAS_FLAG } from './atlas.ts';
import type {
  AtlasSnapshot,
  ExploreSimToMain,
  Feature,
  FeatureSource,
  SurveyResultWithFeature,
} from './contract-mirror.ts';
import { snapFeatureOnRay } from './snap.ts';
import {
  attachSurveyFeature,
  getWorldAtlas,
  handleClearWaypoint,
  handleLoadAtlas,
  handleSetWaypoint,
  setAtlasClock,
  setWorldFeatureSource,
  stepAtlas,
} from './state.ts';
import { system as atlasSystem } from './system.ts';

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

function drainAtlasMessages(world: { outbox: unknown[] }): ExploreSimToMain[] {
  const out: ExploreSimToMain[] = [];
  for (const m of world.outbox) {
    const typed = m as ExploreSimToMain;
    if (typed.type === 'discovery' || typed.type === 'atlas') out.push(typed);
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
    setAtlasClock(world, () => clockMs);
    setWorldFeatureSource(world, fake.source);
    setRing(world, ring, { ts0: 10, s: 12, u: 0, h: 100 + EYE_HEIGHT_M }, [0, 0]);

    const consumed = { x: 0, y: 0 };
    const input = emptyInputState();
    const discoveries: ExploreSimToMain[] = [];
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

    // Descending onto the peak records arrival.
    setMode(world, 'walk');
    teleport(world, { ts0: 10, s: 12, u: 0, h: 100 + EYE_HEIGHT_M }, [0, 0]);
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

    const firstSurvey: SurveyResultWithFeature = { kind: 'ground', distanceM: 640 };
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
    const secondSurvey: SurveyResultWithFeature = { kind: 'ground', distanceM: 640 };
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

  it('counts distinct sectors visited as the player walks across sector boundaries', () => {
    const ring = makeRing();
    const secM = sectorSizeM(ring);
    const world = createWorld([SIM_ATLAS_FLAG]);
    setWorldFeatureSource(world, fakeSource([]).source);
    setRing(world, ring, { ts0: 0, s: 10, u: 0, h: EYE_HEIGHT_M }, [0, 0]);
    stepAtlas(world);
    expect(getWorldAtlas(world)?.sectorsVisited).toBe(1);

    // Move into the next sector along +s, then return to sector 0.
    const secTiles = Math.ceil((secM + 64) / 64);
    teleport(world, { ts0: secTiles, s: 10, u: 0, h: EYE_HEIGHT_M }, [0, 0]);
    stepAtlas(world);
    expect(getWorldAtlas(world)?.sectorsVisited).toBe(2);

    teleport(world, { ts0: 0, s: 10, u: 0, h: EYE_HEIGHT_M }, [0, 0]);
    stepAtlas(world);
    expect(getWorldAtlas(world)?.sectorsVisited).toBe(2);
  });

  it('loads a matching snapshot, ignores wrong ring keys, avoids inflating current sector, and appends discoveries', () => {
    const ringA = makeRing(1n);
    const ringB = makeRing(2n);
    const keyA = ringKey(ringA);
    const keyB = ringKey(ringB);
    const existingEntry = {
      ref: { i: 0, j: 0, id: 10 },
      kind: 'canyon' as const,
      nameSeed: 99,
      pos: { ts0: 1, s: 0, u: 0, h: 0 },
      atMs: 1_000,
      how: 'arrived' as const,
    };
    const newPeak = makeFeature({ id: 11, pos: { ts0: 10, s: 0, u: 0, h: 0 }, sizeM: 30 });
    const world = createWorld([SIM_ATLAS_FLAG]);
    setWorldFeatureSource(world, fakeSource([newPeak]).source);
    setRing(world, ringA, { ts0: 1, s: 0, u: 0, h: EYE_HEIGHT_M }, [0, 0]);

    const saved: AtlasSnapshot = {
      ringKey: keyA,
      entries: [existingEntry],
      waypoints: [{ id: 5, pos: { ts0: 2, s: 0, u: 0, h: 0 }, label: 'Camp' }],
      sectorsVisited: 3,
    };
    const loaded = handleLoadAtlas(world, saved);
    expect(loaded).toEqual(saved);

    // Standing in the same sector after reload keeps sectorsVisited at 3 (no +1 inflation).
    stepAtlas(world);
    expect(getWorldAtlas(world)?.sectorsVisited).toBe(3);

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

  it('steps well under ten times the 0.1 ms per-tick budget once cached', () => {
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
    const samples: number[] = [];
    for (let i = 64; i < 1064; i++) {
      world.tick = i;
      const t0 = performance.now();
      stepAtlas(world);
      samples.push(performance.now() - t0);
      world.outbox.length = 0;
    }
    samples.sort((a, b) => a - b);
    const p95 = samples[Math.floor(samples.length * 0.95)] ?? 0;
    const budgetMs = 0.1;
    console.log(`sim-atlas tick p95: ${p95.toFixed(4)} ms (budget ${budgetMs} ms)`);
    // Real budget is 0.1 ms p95; fail only at 10x per AGENTS.md rule 9.
    expect(p95).toBeLessThan(budgetMs * 10);
  });
});
