// Deterministic unit and budget tests for `sim-signal-cairns` (docs/tasks/sim-signal-cairns.md, #171).
import { CIRC_QUANTUM_M, type Feature, type RingPos, TILE_BASE_M, type Water } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import type { FeatureSource } from '../atlas/state.ts';
import { stepWorld } from '../core/sim.ts';
import { discoverSystems } from '../core/systems.ts';
import { input, testRing } from '../core/test-fixtures.ts';
import { createWorld, setRing, teleport } from '../core/world.ts';
import { setWorldWater } from '../water/state.ts';
import { computeCairnPatina, RingCairnLog, replayCairnOps, validateCairnPlacement } from './log.ts';
import {
  isCairnPosOnOptionBWindow,
  normaliseCairnPosSafe,
  resolveCairnOptionBBandPairs,
  snapCairnPosToLandStripInto,
  wrapCairnAbsS,
} from './option-b.ts';
import {
  CAIRN_DIRECTIONS,
  CAIRN_DISTANCES,
  CAIRN_GLYPHS,
  CAIRN_SUBJECTS,
  type CairnPhrase,
  DEFAULT_CAIRN_PHRASE,
  decodeCairnPhraseCode,
  encodeCairnPhraseCode,
  formatCairnPhrase,
  isValidCairnPhrase,
} from './phrases.ts';
import {
  cairnsEnabled,
  exportWorldCairnSnapshot,
  importWorldCairnSnapshot,
  listWorldCairns,
  placeWorldCairn,
  queryVisibleWorldCairns,
  removeWorldCairn,
  setWorldCairnSpawnAnchor,
  setWorldCairnsFeatureSource,
  stepCairns,
} from './state.ts';
import {
  BEACON_VISIBLE_RANGE_M,
  CAIRN_AUTHOR_LOCAL,
  CAIRN_AUTO_RECHARGE_MIN_AGE_S,
  CAIRN_BEACON_COOLDOWN_TICKS,
  CAIRN_MAX_OP_HISTORY,
  CAIRN_TRAIL_COOLDOWN_TICKS,
  CAIRN_WEATHERING_WINDOW_S,
  MAX_BEACONS_PER_RING,
  MAX_TRAIL_CAIRNS_PER_RING,
  PROTECTED_ZONE_RADIUS_M,
  SIGNAL_CAIRNS_FLAG,
  TRAIL_VISIBLE_RANGE_M,
} from './types.ts';

const C = 16 * CIRC_QUANTUM_M; // 1024 m circumference (16 tiles) for exact wrap tests
const LARGE_C = 20_000 * CIRC_QUANTUM_M; // 1,280 km circumference for trail vs beacon range tests

const EMPTY_SOURCE: FeatureSource = {
  featuresNear() {
    return [];
  },
};

function makeWorld(circumferenceM = C, enabled = true) {
  const ring = testRing(circumferenceM);
  const world = createWorld(enabled ? [SIGNAL_CAIRNS_FLAG] : []);
  setRing(world, ring, { ts0: 0, s: 10, u: 0, h: 1.65 }, [0, 0]);
  setWorldCairnsFeatureSource(world, EMPTY_SOURCE);
  return { world, ring };
}

describe('sim-signal-cairns — Tier 1 phrase wheel & token codec (#171)', () => {
  it('validates closed phrase enums, rejects free text and prototype keys, and round-trips every combination', () => {
    expect(isValidCairnPhrase(DEFAULT_CAIRN_PHRASE)).toBe(true);
    expect(formatCairnPhrase(DEFAULT_CAIRN_PHRASE)).toBe('Here · Overlook · Nearby · [Compass]');

    // Reject free text, missing fields, and prototype-pollution keys.
    expect(isValidCairnPhrase(null)).toBe(false);
    expect(isValidCairnPhrase({ ...DEFAULT_CAIRN_PHRASE, direction: 'free text' })).toBe(false);
    expect(isValidCairnPhrase({ ...DEFAULT_CAIRN_PHRASE, subject: 'toString' })).toBe(false);
    expect(isValidCairnPhrase({ ...DEFAULT_CAIRN_PHRASE, distance: 'constructor' })).toBe(false);
    expect(isValidCairnPhrase({ ...DEFAULT_CAIRN_PHRASE, glyph: '__proto__' })).toBe(false);

    // Exhaustive round-trip across all closed enum values.
    for (const direction of CAIRN_DIRECTIONS) {
      for (const subject of CAIRN_SUBJECTS) {
        const phrase: CairnPhrase = {
          direction,
          subject,
          distance: CAIRN_DISTANCES[2],
          glyph: CAIRN_GLYPHS[0],
        };
        const code = encodeCairnPhraseCode(phrase);
        expect(code).toHaveLength(4);
        expect(decodeCairnPhraseCode(code)).toEqual(phrase);
        expect(decodeCairnPhraseCode(code.toUpperCase())).toEqual(phrase);
      }
    }

    // Invalid codes always decode to null.
    expect(decodeCairnPhraseCode('')).toBeNull();
    expect(decodeCairnPhraseCode('zzzz')).toBeNull();
    expect(decodeCairnPhraseCode('000')).toBeNull();
    expect(decodeCairnPhraseCode('00000')).toBeNull();
    expect(decodeCairnPhraseCode('00-0')).toBeNull();
  });
});

describe('sim-signal-cairns — placement validation, protected zones, seam wrap, op replay & snapshots (#171)', () => {
  it('auto-discovers cairns system at order 215 and stays inert when ?flags=signal-cairns is off', () => {
    const systems = discoverSystems();
    const cairnsSys = systems.find((s) => s.name === 'cairns');
    const atlasSys = systems.find((s) => s.name === 'atlas');
    expect(cairnsSys).toBeDefined();
    expect(atlasSys).toBeDefined();
    expect(cairnsSys?.order).toBe(215);
    expect((cairnsSys?.order ?? 0) > (atlasSys?.order ?? 0)).toBe(true);

    const { world } = makeWorld(C, false);
    expect(cairnsEnabled(world)).toBe(false);
    const out = placeWorldCairn(world, {
      kind: 'trail',
      pos: { ts0: 0, s: 11, u: 0, h: 0 },
      phrase: DEFAULT_CAIRN_PHRASE,
    });
    expect(out.ok).toBe(false);
    expect(out.reason).toBe('disabled');
    expect(listWorldCairns(world)).toEqual([]);
  });

  it('enforces protected zones (notable features & spawn anchor), water depth, reach, ring bounds, cooldown, and per-kind caps', () => {
    const { world, ring } = makeWorld(C, true);
    const playerPos: RingPos = { ts0: 0, s: 10, u: 0, h: 1.65 };
    teleport(world, playerPos, [0, 0]);

    // 1. Out of reach (> 12 m).
    const far = placeWorldCairn(world, {
      kind: 'trail',
      pos: { ts0: 0, s: 30, u: 0, h: 0 },
      phrase: DEFAULT_CAIRN_PHRASE,
    });
    expect(far.ok).toBe(false);
    expect(far.reason).toBe('out-of-reach');

    // 2. Out of ring width bounds.
    const oob = placeWorldCairn(world, {
      kind: 'trail',
      pos: { ts0: 0, s: 10, u: ring.widthM, h: 0 },
      phrase: DEFAULT_CAIRN_PHRASE,
    });
    expect(oob.ok).toBe(false);
    expect(oob.reason).toBe('out-of-bounds');

    // 3. Invalid phrase / non-finite pos.
    const badPos = placeWorldCairn(world, {
      kind: 'trail',
      pos: { ts0: 0, s: Number.NaN, u: 0, h: 0 },
      phrase: DEFAULT_CAIRN_PHRASE,
    });
    expect(badPos.reason).toBe('invalid-pos');

    // 4. Deep water (> 0.4 m) rejected.
    const deepWater: Water = {
      waterAt() {
        return { kind: 'lake', surfaceM: 2, depthM: 1.5, flowS: 0, flowU: 0 };
      },
    };
    setWorldWater(world, deepWater);
    const wet = placeWorldCairn(world, {
      kind: 'trail',
      pos: { ts0: 0, s: 11, u: 0, h: 0 },
      phrase: DEFAULT_CAIRN_PHRASE,
    });
    expect(wet.reason).toBe('in-water');
    setWorldWater(world, null);

    // 5. Protected zone around spawn anchor (< 35 m).
    setWorldCairnSpawnAnchor(world, { ts0: 0, s: 10, u: 0, h: 0 });
    const nearSpawn = placeWorldCairn(world, {
      kind: 'trail',
      pos: { ts0: 0, s: 11, u: 0, h: 0 },
      phrase: DEFAULT_CAIRN_PHRASE,
    });
    expect(nearSpawn.reason).toBe('protected-zone');
    setWorldCairnSpawnAnchor(world, null);

    // 6. Protected zone around notable feature (< 35 m across s = 0 seam!).
    const lastTile = ring.circumferenceM / TILE_BASE_M - 1;
    const seamFeature: Feature = {
      id: 7,
      kind: 'peak',
      pos: { ts0: lastTile, s: TILE_BASE_M - 5, u: 0, h: 0 }, // 15 m behind player at ts0=0, s=10
      score: 0.9,
      sizeM: 20,
      nameSeed: 123,
    };
    setWorldCairnsFeatureSource(world, {
      featuresNear() {
        return [seamFeature];
      },
    });
    const nearFeature = placeWorldCairn(world, {
      kind: 'trail',
      pos: { ts0: 0, s: 11, u: 0, h: 0 },
      phrase: DEFAULT_CAIRN_PHRASE,
    });
    expect(nearFeature.reason).toBe('protected-zone');
    expect(PROTECTED_ZONE_RADIUS_M).toBe(35);
    setWorldCairnsFeatureSource(world, EMPTY_SOURCE);

    // 7. Cooldown enforcement for trail and beacon independently.
    const firstTrail = placeWorldCairn(world, {
      kind: 'trail',
      pos: { ts0: 0, s: 11, u: 0, h: 0 },
      phrase: DEFAULT_CAIRN_PHRASE,
    });
    expect(firstTrail.ok).toBe(true);
    expect(firstTrail.cairn?.author).toBe(CAIRN_AUTHOR_LOCAL);
    expect(firstTrail.op?.author).toBe(CAIRN_AUTHOR_LOCAL);

    const secondTrailTooSoon = placeWorldCairn(world, {
      kind: 'trail',
      pos: { ts0: 0, s: 12, u: 0, h: 0 },
      phrase: DEFAULT_CAIRN_PHRASE,
    });
    expect(secondTrailTooSoon.reason).toBe('cooldown');

    world.tick += CAIRN_TRAIL_COOLDOWN_TICKS;
    const secondTrailOk = placeWorldCairn(world, {
      kind: 'trail',
      pos: { ts0: 0, s: 12, u: 0, h: 0 },
      phrase: DEFAULT_CAIRN_PHRASE,
    });
    expect(secondTrailOk.ok).toBe(true);

    const firstBeacon = placeWorldCairn(world, {
      kind: 'beacon',
      pos: { ts0: 0, s: 13, u: 0, h: 0 },
      phrase: { direction: 'spinward', subject: 'hatch', distance: '40m', glyph: 'relay' },
    });
    expect(firstBeacon.ok).toBe(true);
    world.tick += CAIRN_BEACON_COOLDOWN_TICKS - 1;
    expect(
      placeWorldCairn(world, {
        kind: 'beacon',
        pos: { ts0: 0, s: 14, u: 0, h: 0 },
        phrase: DEFAULT_CAIRN_PHRASE,
      }).reason,
    ).toBe('cooldown');

    // 8. Per-kind capacity caps (64 trail, 16 beacon).
    for (let i = 2; i < MAX_TRAIL_CAIRNS_PER_RING; i++) {
      const r = placeWorldCairn(world, {
        kind: 'trail',
        pos: { ts0: 0, s: 10 + (i % 5) * 0.5, u: 0, h: 0 },
        phrase: DEFAULT_CAIRN_PHRASE,
        ignoreCooldown: true,
      });
      expect(r.ok).toBe(true);
    }
    expect(
      placeWorldCairn(world, {
        kind: 'trail',
        pos: { ts0: 0, s: 10, u: 0, h: 0 },
        phrase: DEFAULT_CAIRN_PHRASE,
        ignoreCooldown: true,
      }).reason,
    ).toBe('capacity');

    for (let i = 1; i < MAX_BEACONS_PER_RING; i++) {
      const r = placeWorldCairn(world, {
        kind: 'beacon',
        pos: { ts0: 0, s: 10 + (i % 5) * 0.5, u: 0, h: 0 },
        phrase: DEFAULT_CAIRN_PHRASE,
        ignoreCooldown: true,
      });
      expect(r.ok).toBe(true);
    }
    expect(
      placeWorldCairn(world, {
        kind: 'beacon',
        pos: { ts0: 0, s: 10, u: 0, h: 0 },
        phrase: DEFAULT_CAIRN_PHRASE,
        ignoreCooldown: true,
      }).reason,
    ).toBe('capacity');
  });

  it('computes deterministic weathering patina, proximity auto-recharge, s = 0 seam visibility, op-log replay, and atomic snapshot import', () => {
    const { world, ring } = makeWorld(LARGE_C, true);
    world.clock.timeS = 1000;
    teleport(world, { ts0: 0, s: 5, u: 0, h: 1.65 }, [0, 0]);

    // Place a trail cairn right across the s = 0 seam (8 m behind player at ts0=0, s=5).
    const lastLargeTile = ring.circumferenceM / TILE_BASE_M - 1;
    const seamPos: RingPos = { ts0: lastLargeTile, s: TILE_BASE_M - 3, u: 0, h: 0 };
    const placed = placeWorldCairn(world, {
      kind: 'trail',
      pos: seamPos,
      phrase: { direction: 'spinward', subject: 'water', distance: '40m', glyph: 'wave' },
    });
    expect(placed.ok).toBe(true);
    const trailId = placed.cairn?.id as string;

    // Move 50 km away and place a regional beacon, then return to origin: beacon stays visible, trail > 20 km does not.
    const distTiles = Math.floor(50_000 / TILE_BASE_M);
    teleport(world, { ts0: distTiles, s: 0, u: 0, h: 1.65 }, [0, 0]);
    const farTrail = placeWorldCairn(world, {
      kind: 'trail',
      pos: { ts0: distTiles, s: 1, u: 0, h: 0 },
      phrase: DEFAULT_CAIRN_PHRASE,
      ignoreCooldown: true,
    });
    const farBeacon = placeWorldCairn(world, {
      kind: 'beacon',
      pos: { ts0: distTiles, s: 2, u: 0, h: 0 },
      phrase: { direction: 'up', subject: 'ruin', distance: '1km', glyph: 'arch' },
      ignoreCooldown: true,
    });
    expect(farTrail.ok && farBeacon.ok).toBe(true);
    expect(TRAIL_VISIBLE_RANGE_M).toBe(20_000);
    expect(BEACON_VISIBLE_RANGE_M).toBe(500_000);

    // Advance half a weathering window (12 sim-hours) and query from ts0=0, s=5.
    world.clock.timeS = 1000 + CAIRN_WEATHERING_WINDOW_S * 0.5;
    teleport(world, { ts0: 0, s: 5, u: 0, h: 1.65 }, [0, 0]);
    const vis = queryVisibleWorldCairns(world, 12);
    // Beacons sort first, then seam trail cairn; far 50 km trail cairn is filtered out.
    expect(vis.map((v) => v.cairn.id)).toEqual([farBeacon.cairn?.id, trailId]);
    expect(vis[0]?.patina).toBeCloseTo(0.5, 6);
    expect(vis[1]?.distanceM).toBeLessThan(9);
    expect(vis[1]?.patina).toBeCloseTo(0.5, 6);

    // Walk within 8 m of the seam trail cairn -> stepCairns auto-recharges its patina back to 0.
    teleport(world, { ts0: lastLargeTile, s: TILE_BASE_M - 1, u: 0, h: 1.65 }, [0, 0]);
    stepCairns(world);
    const visAfter = queryVisibleWorldCairns(world, 12);
    const recharged = visAfter.find((v) => v.cairn.id === trailId);
    expect(recharged?.patina).toBe(0);
    expect(computeCairnPatina({ lastVisitedSimS: Number.NaN }, 500)).toBe(0);

    // Remove the far trail cairn and verify op-log replay reproduces exact cairn state bit-for-bit.
    expect(removeWorldCairn(world, farTrail.cairn?.id as string)).not.toBeNull();
    const snap = exportWorldCairnSnapshot(world);
    expect(snap).not.toBeNull();
    if (!snap) throw new Error('expected snapshot');
    const replayed = replayCairnOps(snap.ringKey, snap.ops, ring.circumferenceM);
    expect(replayed.list()).toEqual(snap.cairns);

    // Atomic importSnapshot rejects tampered / mismatched inputs without mutating live state.
    const freshLog = new RingCairnLog(snap.ringKey);
    expect(freshLog.importSnapshot(snap, ring.circumferenceM)).toBe(true);
    expect(freshLog.list()).toEqual(snap.cairns);

    expect(
      freshLog.importSnapshot({ ...snap, ringKey: 'wrong-ring-key' }, ring.circumferenceM),
    ).toBe(false);
    expect(
      freshLog.importSnapshot(
        {
          ...snap,
          cairns: [
            {
              ...(snap.cairns[0] as (typeof snap.cairns)[number]),
              phrase: { direction: 'free-text', subject: 'water', distance: 'near', glyph: 'wave' },
            },
          ],
        },
        ring.circumferenceM,
      ),
    ).toBe(false);
    // Live state remains untouched after rejected imports.
    expect(freshLog.list()).toEqual(snap.cairns);

    // World-level import round-trip.
    const { world: world2 } = makeWorld(LARGE_C, true);
    expect(importWorldCairnSnapshot(world2, snap)).toBe(true);
    expect(listWorldCairns(world2)).toEqual(snap.cairns);
    expect(CAIRN_AUTO_RECHARGE_MIN_AGE_S).toBe(60);
  });

  it('meets idle (< 0.005 ms) and active 80-cairn (< 0.05 ms) per-tick CPU budgets (10x CI cap)', async () => {
    const { world } = makeWorld(LARGE_C, false);
    const systems = discoverSystems().filter((s) => s.name === 'cairns');
    const consumed = { x: 0, y: 0 };
    const idleN = 5_000;
    const idleM = await measureBudget(
      () => {
        for (let i = 0; i < idleN; i++) stepWorld(world, systems, input(), consumed);
      },
      { rounds: 3, pauseMs: 5 },
    );
    const idleMs = idleM.normalisedMs / idleN;

    const { world: activeWorld } = makeWorld(LARGE_C, true);
    activeWorld.clock.timeS = 500;
    for (let i = 0; i < MAX_TRAIL_CAIRNS_PER_RING; i++) {
      placeWorldCairn(activeWorld, {
        kind: 'trail',
        pos: { ts0: 0, s: 10 + (i % 8) * 0.5, u: 0, h: 0 },
        phrase: DEFAULT_CAIRN_PHRASE,
        ignoreCooldown: true,
      });
    }
    for (let i = 0; i < MAX_BEACONS_PER_RING; i++) {
      placeWorldCairn(activeWorld, {
        kind: 'beacon',
        pos: { ts0: 0, s: 10 + (i % 8) * 0.5, u: 0, h: 0 },
        phrase: DEFAULT_CAIRN_PHRASE,
        ignoreCooldown: true,
      });
    }
    // Move away so the 80-cairn steady-state proximity check scans all 80 entries every tick.
    teleport(activeWorld, { ts0: 100, s: 0, u: 0, h: 1.65 }, [0, 0]);
    activeWorld.clock.timeS = 10_000;
    const activeN = 1_500;
    const activeM = await measureBudget(
      () => {
        for (let i = 0; i < activeN; i++) stepCairns(activeWorld);
      },
      { rounds: 3, pauseMs: 5 },
    );
    const activeMs = activeM.normalisedMs / activeN;

    console.info(
      `[sim-signal-cairns] idle=${(idleMs * 1000).toFixed(3)} us/tick (factor ${idleM.runnerFactor.toFixed(2)}, budget 5 us), active(80)=${(activeMs * 1000).toFixed(2)} us/tick (factor ${activeM.runnerFactor.toFixed(2)}, budget 50 us)`,
    );
    // Real budgets: idle < 0.005 ms (5 us), active(80) < 0.05 ms (50 us); test guard at 10x (AGENTS.md rule 9).
    expect(idleMs).toBeLessThan(0.05);
    expect(activeMs).toBeLessThan(0.5);
  });

  it('rejects NaN water depth & NaN tick cooldown, hardens importSnapshot/replayCairnOps, and clears state on world.ring === null (#1661)', () => {
    const { world, ring } = makeWorld(C, true);

    // 1. Non-finite surface-water depth must be rejected as 'in-water' (never allowed as dry land).
    const nanWater: Water = {
      waterAt: () => ({ kind: 'sea', surfaceM: 0, depthM: Number.NaN, flowS: 0, flowU: 0 }),
    };
    setWorldWater(world, nanWater);
    const wetOut = placeWorldCairn(world, {
      kind: 'trail',
      pos: { ts0: 0, s: 11, u: 0, h: 0 },
      phrase: DEFAULT_CAIRN_PHRASE,
    });
    expect(wetOut.ok).toBe(false);
    expect(wetOut.reason).toBe('in-water');
    setWorldWater(world, null);

    // NaN world.tick must be rejected as 'cooldown' when ignoreCooldown is not set.
    world.tick = Number.NaN;
    const nanTickOut = placeWorldCairn(world, {
      kind: 'trail',
      pos: { ts0: 0, s: 11, u: 0, h: 0 },
      phrase: DEFAULT_CAIRN_PHRASE,
    });
    expect(nanTickOut.ok).toBe(false);
    expect(nanTickOut.reason).toBe('cooldown');
    world.tick = 10;

    // 2. importSnapshot validates ALL ops (even before CAIRN_MAX_OP_HISTORY tail), MAX_SAFE_INTEGER, circumferenceM, and author type.
    const okPlace = placeWorldCairn(world, {
      kind: 'trail',
      pos: { ts0: 0, s: 11, u: 0, h: 0 },
      phrase: DEFAULT_CAIRN_PHRASE,
    });
    expect(okPlace.ok).toBe(true);
    const snap = exportWorldCairnSnapshot(world);
    if (!snap) throw new Error('expected cairn snapshot');

    const log = new RingCairnLog(snap.ringKey);
    expect(log.importSnapshot(snap, Number.NaN)).toBe(false);
    expect(log.importSnapshot(snap, -100)).toBe(false);
    expect(
      log.importSnapshot({ ...snap, nextSeq: Number.MAX_SAFE_INTEGER }, ring.circumferenceM),
    ).toBe(false);
    expect(
      log.importSnapshot(
        {
          ...snap,
          cairns: [
            { ...(snap.cairns[0] as (typeof snap.cairns)[number]), seq: Number.MAX_SAFE_INTEGER },
          ],
        },
        ring.circumferenceM,
      ),
    ).toBe(false);
    expect(
      log.importSnapshot(
        {
          ...snap,
          cairns: [
            {
              ...(snap.cairns[0] as (typeof snap.cairns)[number]),
              author: 123 as unknown as string,
            },
          ],
        },
        ring.circumferenceM,
      ),
    ).toBe(false);

    // Corrupt op placed BEFORE the last CAIRN_MAX_OP_HISTORY entries must still cause rejection!
    const validOp = snap.ops[0] as (typeof snap.ops)[number];
    const longOps = [
      { ...validOp, kind: 'bogus' as unknown as 'place' },
      ...Array.from({ length: CAIRN_MAX_OP_HISTORY }, (_, idx) => ({
        ...validOp,
        seq: idx + 2,
      })),
    ];
    expect(log.importSnapshot({ ...snap, ops: longOps }, ring.circumferenceM)).toBe(false);
    expect(log.count).toBe(0);

    // 3. replayCairnOps safely ignores null/malformed ops and breaks equal-seq ties deterministically (place -> recharge -> remove).
    const replayed = replayCairnOps(
      snap.ringKey,
      [
        null as unknown as (typeof snap.ops)[number],
        { kind: 'remove', seq: 5, author: 'a', simTimeS: 20, id: 'c:tie' },
        {
          kind: 'place',
          seq: 5,
          author: 'a',
          simTimeS: 10,
          id: 'c:tie',
          cairnKind: 'trail',
          pos: { ts0: 0, s: 12, u: 0, h: 0 },
          phrase: DEFAULT_CAIRN_PHRASE,
        },
      ],
      ring.circumferenceM,
    );
    expect(replayed.count).toBe(0);

    // 4. Clearing world.ring = null and stepping resets stale log & spawnAnchor if same RingSpec is re-attached.
    setWorldCairnSpawnAnchor(world, { ts0: 0, s: 10, u: 0, h: 0 });
    expect(listWorldCairns(world)).toHaveLength(1);
    world.ring = null;
    stepCairns(world);
    world.ring = ring;
    expect(listWorldCairns(world)).toHaveLength(0);

    // 5. importSnapshot rejects arrays, prototype IDs, extreme pos coordinates, seq = MAX_SAFE_INTEGER-1, and huge ops payloads.
    const guardLog = new RingCairnLog(snap.ringKey);
    expect(guardLog.importSnapshot([], ring.circumferenceM)).toBe(false);
    expect(
      guardLog.importSnapshot(
        {
          ...snap,
          cairns: snap.cairns.map((c) => ({ ...c, id: '__proto__' })),
        },
        ring.circumferenceM,
      ),
    ).toBe(false);
    expect(
      guardLog.importSnapshot(
        {
          ...snap,
          cairns: snap.cairns.map((c) => ({ ...c, seq: Number.MAX_SAFE_INTEGER - 1 })),
        },
        ring.circumferenceM,
      ),
    ).toBe(false);
    expect(
      guardLog.importSnapshot(
        {
          ...snap,
          cairns: snap.cairns.map((c) => ({ ...c, pos: { ts0: 0, s: 1e308, u: 0, h: 0 } })),
        },
        ring.circumferenceM,
      ),
    ).toBe(false);
    const hugeOps = new Array(CAIRN_MAX_OP_HISTORY * 8 + 1).fill(snap.ops[0]);
    expect(guardLog.importSnapshot({ ...snap, ops: hugeOps }, ring.circumferenceM)).toBe(false);
    expect(guardLog.count).toBe(0);
  });

  it("enforces O'Neill Option B (3L+3W) glass-bay exclusion, overflow-safe wrapping, throwing providers, and NaN cooldown guards", () => {
    const base = testRing(LARGE_C);
    const oneillDefaulted = {
      ...base,
      ends: 'caps' as const,
      generator: 'oneill-banded-v1' as const,
      bands: undefined,
    };
    const oneillOptionA = {
      ...base,
      ends: 'caps' as const,
      generator: 'oneill-banded-v1' as const,
      bands: 1,
    };

    // 1. Canonical Option B band-pair normalization (even, odd, defaulted, Option A, open).
    expect(resolveCairnOptionBBandPairs(base)).toBe(0);
    expect(resolveCairnOptionBBandPairs(oneillOptionA)).toBe(0);
    expect(resolveCairnOptionBBandPairs(oneillDefaulted)).toBe(3);
    expect(resolveCairnOptionBBandPairs({ ...oneillDefaulted, bands: Number.NaN })).toBe(3);
    expect(resolveCairnOptionBBandPairs({ ...oneillDefaulted, bands: 6 })).toBe(3);
    expect(resolveCairnOptionBBandPairs({ ...oneillDefaulted, bands: 3 })).toBe(3);

    // 2. Glass bay (p = 0.75 of first period) vs land strip (p = 0.25 of first period).
    const periodM = oneillDefaulted.circumferenceM / 3;
    const glassAbsS = periodM * 0.75;
    const landAbsS = periodM * 0.25;
    const glassPos: RingPos = {
      ts0: Math.floor(glassAbsS / TILE_BASE_M),
      s: glassAbsS - Math.floor(glassAbsS / TILE_BASE_M) * TILE_BASE_M,
      u: 0,
      h: 0,
    };
    const landPos: RingPos = {
      ts0: Math.floor(landAbsS / TILE_BASE_M),
      s: landAbsS - Math.floor(landAbsS / TILE_BASE_M) * TILE_BASE_M,
      u: 0,
      h: 0,
    };
    expect(isCairnPosOnOptionBWindow(oneillDefaulted, glassPos)).toBe(true);
    expect(isCairnPosOnOptionBWindow(oneillDefaulted, landPos)).toBe(false);
    expect(isCairnPosOnOptionBWindow(oneillOptionA, glassPos)).toBe(false);

    // Zero-alloc snap onto nearest safe land strip.
    const snapped: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
    expect(snapCairnPosToLandStripInto(oneillDefaulted, glassPos, snapped)).toBe(true);
    expect(isCairnPosOnOptionBWindow(oneillDefaulted, snapped)).toBe(false);
    expect(snapCairnPosToLandStripInto(oneillDefaulted, landPos, snapped)).toBe(false);

    // 3. Rejects placement on Option B glass bay with 0 waterAt/featuresNear calls; allows land strip.
    const world = createWorld([SIGNAL_CAIRNS_FLAG]);
    setRing(world, oneillDefaulted, { ...glassPos, h: 1.65 }, [0, 0]);
    let waterCalls = 0;
    let featureCalls = 0;
    setWorldWater(world, {
      waterAt() {
        waterCalls++;
        return { kind: 'none', surfaceM: 0, depthM: 0, flowS: 0, flowU: 0 };
      },
    });
    setWorldCairnsFeatureSource(world, {
      featuresNear() {
        featureCalls++;
        return [];
      },
    });
    const onGlass = placeWorldCairn(world, {
      kind: 'trail',
      pos: glassPos,
      phrase: DEFAULT_CAIRN_PHRASE,
    });
    expect(onGlass.ok).toBe(false);
    expect(onGlass.reason).toBe('out-of-bounds');
    expect(waterCalls).toBe(0);
    expect(featureCalls).toBe(0);

    teleport(world, { ...landPos, h: 1.65 }, [0, 0]);
    const onLand = placeWorldCairn(world, {
      kind: 'trail',
      pos: landPos,
      phrase: DEFAULT_CAIRN_PHRASE,
    });
    expect(onLand.ok).toBe(true);
    expect(waterCalls).toBe(1);
    expect(featureCalls).toBe(1);

    // 4. queryVisible filters out glass-bay cairns & importWorldCairnSnapshot rejects tampered glass-bay snapshots atomically.
    const validSnap = exportWorldCairnSnapshot(world);
    if (!validSnap) throw new Error('expected snapshot');
    const tamperedGlassSnap = {
      ...validSnap,
      cairns: validSnap.cairns.map((c) => ({ ...c, pos: glassPos })),
    };
    expect(importWorldCairnSnapshot(world, tamperedGlassSnap)).toBe(false);
    expect(listWorldCairns(world)).toHaveLength(1);
    expect(listWorldCairns(world)[0]?.pos.ts0).toBe(landPos.ts0);

    const directLog = new RingCairnLog(validSnap.ringKey);
    directLog.applyPlace(
      glassPos,
      'trail',
      DEFAULT_CAIRN_PHRASE,
      100,
      oneillDefaulted.circumferenceM,
    );
    expect(directLog.queryVisible(oneillDefaulted, glassPos, 100, 12)).toHaveLength(0);

    // 5. Overflow-safe wrapping on huge ts0 (exact safe-integer multiple of tilesPerRing) works across placement, query & stepCairns.
    const tilesPerRing = oneillDefaulted.circumferenceM / TILE_BASE_M;
    const hugeTs0Pos: RingPos = {
      ts0: landPos.ts0 + tilesPerRing * 1_000_000,
      s: landPos.s,
      u: 0,
      h: 0,
    };
    expect(wrapCairnAbsS(hugeTs0Pos, oneillDefaulted.circumferenceM)).toBeCloseTo(landAbsS, 3);
    const normHuge = normaliseCairnPosSafe(hugeTs0Pos, oneillDefaulted.circumferenceM);
    expect(normHuge.ts0).toBe(landPos.ts0);
    world.clock.timeS = 5_000;
    teleport(world, { ...hugeTs0Pos, h: 1.65 }, [0, 0]);
    stepCairns(world);
    expect(queryVisibleWorldCairns(world, 12)[0]?.patina).toBe(0);

    // 6. Throwing waterAt fails closed as 'in-water'; throwing featureSource degrades safely without throwing.
    setWorldWater(world, {
      waterAt() {
        throw new Error('water provider boom');
      },
    });
    teleport(world, { ...landPos, h: 1.65 }, [0, 0]);
    const throwingWaterRes = placeWorldCairn(world, {
      kind: 'beacon',
      pos: { ...landPos, s: landPos.s + 1 },
      phrase: DEFAULT_CAIRN_PHRASE,
      ignoreCooldown: true,
    });
    expect(throwingWaterRes.ok).toBe(false);
    expect(throwingWaterRes.reason).toBe('in-water');
    setWorldWater(world, null);
    setWorldCairnsFeatureSource(world, {
      featuresNear() {
        throw new Error('worldgen boom');
      },
    });
    const throwingFeatureRes = placeWorldCairn(world, {
      kind: 'beacon',
      pos: { ...landPos, s: landPos.s + 1 },
      phrase: DEFAULT_CAIRN_PHRASE,
      ignoreCooldown: true,
    });
    expect(throwingFeatureRes.ok).toBe(true);

    // 7. NaN world.tick during ignoreCooldown placement does NOT poison cooldown; NaN lastTick is rejected as 'cooldown'.
    const { world: coolWorld, ring: coolRing } = makeWorld(C, true);
    coolWorld.tick = 100;
    expect(
      placeWorldCairn(coolWorld, {
        kind: 'trail',
        pos: { ts0: 0, s: 11, u: 0, h: 0 },
        phrase: DEFAULT_CAIRN_PHRASE,
      }).ok,
    ).toBe(true);
    coolWorld.tick = Number.NaN;
    expect(
      placeWorldCairn(coolWorld, {
        kind: 'trail',
        pos: { ts0: 0, s: 11.5, u: 0, h: 0 },
        phrase: DEFAULT_CAIRN_PHRASE,
        ignoreCooldown: true,
      }).ok,
    ).toBe(true);
    coolWorld.tick = 150;
    expect(
      placeWorldCairn(coolWorld, {
        kind: 'trail',
        pos: { ts0: 0, s: 12, u: 0, h: 0 },
        phrase: DEFAULT_CAIRN_PHRASE,
      }).reason,
    ).toBe('cooldown');

    const nanLastTickReject = validateCairnPlacement(
      new RingCairnLog('r:test'),
      {
        kind: 'trail',
        pos: { ts0: 0, s: 11, u: 0, h: 0 },
        phrase: DEFAULT_CAIRN_PHRASE,
      },
      {
        spec: coolRing,
        playerPos: { ts0: 0, s: 10, u: 0, h: 1.65 },
        tick: 1000,
        lastTrailTick: Number.NaN,
        lastBeaconTick: Number.NEGATIVE_INFINITY,
      },
    );
    expect(nanLastTickReject).toBe('cooldown');

    // 8. Prototype-inherited phrase properties, nullish inputs, and array ops are safely rejected.
    const inheritedPhrase = Object.create(DEFAULT_CAIRN_PHRASE);
    expect(isValidCairnPhrase(inheritedPhrase)).toBe(false);
    expect(isValidCairnPhrase([])).toBe(false);
    expect(formatCairnPhrase(null as unknown as CairnPhrase)).toBe(
      formatCairnPhrase(DEFAULT_CAIRN_PHRASE),
    );
    expect(() => encodeCairnPhraseCode(null as unknown as CairnPhrase)).toThrow(RangeError);
    expect(computeCairnPatina(null, 500)).toBe(0);
    expect(
      placeWorldCairn(coolWorld, null as unknown as Parameters<typeof placeWorldCairn>[1]).reason,
    ).toBe('invalid-kind');
    expect(
      replayCairnOps('r:test', null as unknown as Parameters<typeof replayCairnOps>[1], C).count,
    ).toBe(0);
  });
});
