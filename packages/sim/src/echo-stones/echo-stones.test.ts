// Deterministic unit and budget tests for `audio-echo-stones` PR 2/3 (`docs/tasks/audio-echo-stones.md`, #193).
import { CIRC_QUANTUM_M, type Feature, type RingPos, TILE_BASE_M, type Water } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import type { FeatureSource } from '../atlas/state.ts';
import {
  CAIRN_DIRECTIONS,
  CAIRN_DISTANCES,
  CAIRN_GLYPHS,
  CAIRN_SUBJECTS,
  DEFAULT_CAIRN_PHRASE,
} from '../cairns/phrases.ts';
import { stepWorld } from '../core/sim.ts';
import { discoverSystems } from '../core/systems.ts';
import { input, testRing } from '../core/test-fixtures.ts';
import { createWorld, setRing, teleport } from '../core/world.ts';
import { setWorldWater } from '../water/state.ts';
import {
  computeEchoPatina,
  RingEchoStoneLog,
  replayEchoStoneOps,
  validateEchoStonePlacement,
} from './log.ts';
import {
  isEchoStonePosOnOptionBWindow,
  isEchoStoneRingVacuum,
  normaliseEchoStonePosSafe,
  resolveEchoStoneOptionBBandPairs,
  snapEchoStonePosToLandStripInto,
  wrapEchoStoneAbsS,
} from './option-b.ts';
import {
  echoStonesEnabled,
  exportWorldEchoStoneSnapshot,
  importWorldEchoStoneSnapshot,
  listWorldEchoStones,
  placeWorldEchoStone,
  queryNearbyWorldEchoStones,
  removeWorldEchoStone,
  setWorldEchoStoneSpawnAnchor,
  setWorldEchoStonesFeatureSource,
  stepEchoStones,
} from './state.ts';
import {
  ECHO_CADENCES,
  ECHO_STONE_AUDIBLE_RANGE_M,
  ECHO_STONE_AUTHOR_LOCAL,
  ECHO_STONE_COOLDOWN_TICKS,
  ECHO_STONE_MAX_OP_HISTORY,
  ECHO_STONE_MAX_WATER_DEPTH_M,
  ECHO_STONE_PROTECTED_RADIUS_M,
  ECHO_STONE_PROXIMITY_HUM_RANGE_M,
  ECHO_STONE_SNAPSHOT_VERSION,
  ECHO_STONE_WEATHERING_WINDOW_S,
  ECHO_STONES_FLAG,
  ECHO_TIMBRES,
  isValidEchoCadence,
  isValidEchoTimbre,
  MAX_ECHO_STONE_PLACE_REACH_M,
  MAX_ECHO_STONES_PER_RING,
} from './types.ts';

const C = 16 * CIRC_QUANTUM_M;

const EMPTY_SOURCE: FeatureSource = {
  featuresNear() {
    return [];
  },
};

function makeWorld(circumferenceM = C, enabled = true) {
  const ring = testRing(circumferenceM);
  const world = createWorld(enabled ? [ECHO_STONES_FLAG] : []);
  setRing(world, ring, { ts0: 0, s: 10, u: 0, h: 1.65 }, [0, 0]);
  setWorldEchoStonesFeatureSource(world, EMPTY_SOURCE);
  return { world, ring };
}

describe('audio-echo-stones PR 2/3 — closed validators & limits (#193)', () => {
  it('validates closed timbre and cadence vocabularies and rejects prototype-pollution keys', () => {
    expect(ECHO_STONES_FLAG).toBe('echo-stones');
    expect(ECHO_STONE_SNAPSHOT_VERSION).toBe(1);
    expect(ECHO_STONE_AUTHOR_LOCAL).toBe('local');
    expect(MAX_ECHO_STONES_PER_RING).toBe(24);
    expect(MAX_ECHO_STONE_PLACE_REACH_M).toBe(12);
    expect(ECHO_STONE_PROTECTED_RADIUS_M).toBe(35);
    expect(ECHO_STONE_MAX_WATER_DEPTH_M).toBe(0.4);
    expect(ECHO_STONE_COOLDOWN_TICKS).toBe(600);
    expect(ECHO_STONE_WEATHERING_WINDOW_S).toBe(259_200);
    expect(ECHO_STONE_MAX_OP_HISTORY).toBe(512);
    expect(ECHO_STONE_AUDIBLE_RANGE_M).toBe(64);
    expect(ECHO_STONE_PROXIMITY_HUM_RANGE_M).toBe(48);

    expect(ECHO_TIMBRES).toEqual(['crystal', 'brass', 'basalt', 'reed']);
    expect(ECHO_CADENCES).toEqual([
      'beacon',
      'welcome',
      'warning',
      'wonder',
      'farewell',
      'mystery',
    ]);

    for (const timbre of ECHO_TIMBRES) {
      expect(isValidEchoTimbre(timbre)).toBe(true);
    }
    for (const cadence of ECHO_CADENCES) {
      expect(isValidEchoCadence(cadence)).toBe(true);
    }

    const badKeys = [
      null,
      undefined,
      123,
      '',
      'voice',
      'CRYSTAL',
      '__proto__',
      'constructor',
      'toString',
      'valueOf',
      'hasOwnProperty',
    ];
    for (const bad of badKeys) {
      expect(isValidEchoTimbre(bad)).toBe(false);
      expect(isValidEchoCadence(bad)).toBe(false);
    }
  });
});

describe('audio-echo-stones PR 2/3 — placement validation & seam geometry (#193)', () => {
  it('gates cleanly on ?flags=echo-stones and world.ring', () => {
    const disabled = makeWorld(C, false);
    expect(echoStonesEnabled(disabled.world)).toBe(false);
    const out = placeWorldEchoStone(disabled.world, {
      pos: { ts0: 0, s: 12, u: 0, h: 1.65 },
      timbre: 'crystal',
      cadence: 'beacon',
      phrase: DEFAULT_CAIRN_PHRASE,
    });
    expect(out).toEqual({ ok: false, reason: 'disabled', stone: null, op: null });
    expect(listWorldEchoStones(disabled.world)).toEqual([]);

    const noRing = createWorld([ECHO_STONES_FLAG]);
    expect(
      placeWorldEchoStone(noRing, {
        pos: { ts0: 0, s: 0, u: 0, h: 0 },
        timbre: 'brass',
        cadence: 'welcome',
        phrase: DEFAULT_CAIRN_PHRASE,
      }),
    ).toEqual({ ok: false, reason: 'no-ring', stone: null, op: null });
  });

  it('validates closed enums, bounds, finite/overflow positions, and s=0 seam reach', () => {
    const { world, ring } = makeWorld();
    const tiles = ring.circumferenceM / TILE_BASE_M;

    expect(
      placeWorldEchoStone(world, {
        pos: { ts0: 0, s: 11, u: 0, h: 1.65 },
        timbre: 'toString' as never,
        cadence: 'beacon',
        phrase: DEFAULT_CAIRN_PHRASE,
      }).reason,
    ).toBe('invalid-timbre');

    expect(
      placeWorldEchoStone(world, {
        pos: { ts0: 0, s: 11, u: 0, h: 1.65 },
        timbre: 'crystal',
        cadence: '__proto__' as never,
        phrase: DEFAULT_CAIRN_PHRASE,
      }).reason,
    ).toBe('invalid-cadence');

    expect(
      placeWorldEchoStone(world, {
        pos: { ts0: 0, s: 11, u: 0, h: 1.65 },
        timbre: 'crystal',
        cadence: 'beacon',
        phrase: { ...DEFAULT_CAIRN_PHRASE, subject: 'free-text' as never },
      }).reason,
    ).toBe('invalid-phrase');

    expect(
      placeWorldEchoStone(world, {
        pos: { ts0: 0, s: Number.NaN, u: 0, h: 1.65 },
        timbre: 'crystal',
        cadence: 'beacon',
        phrase: DEFAULT_CAIRN_PHRASE,
      }).reason,
    ).toBe('invalid-pos');

    expect(
      placeWorldEchoStone(world, {
        pos: { ts0: 1e308, s: 1e308, u: 0, h: 1.65 },
        timbre: 'crystal',
        cadence: 'beacon',
        phrase: DEFAULT_CAIRN_PHRASE,
      }).reason,
    ).toBe('invalid-pos');

    expect(
      placeWorldEchoStone(world, {
        pos: { ts0: 0, s: 10, u: ring.widthM * 0.5 + 1, h: 1.65 },
        timbre: 'crystal',
        cadence: 'beacon',
        phrase: DEFAULT_CAIRN_PHRASE,
      }).reason,
    ).toBe('out-of-bounds');

    // Move near the s = 0 seam (`ts0 = 0, s = 2`) and place across seam (`ts0 = tiles - 1, s = 60`, 6 m away).
    teleport(world, { ts0: 0, s: 2, u: 0, h: 1.65 }, [0, 0]);
    expect(
      placeWorldEchoStone(world, {
        pos: { ts0: tiles - 1, s: 48, u: 0, h: 1.65 }, // 18 m across seam -> out-of-reach
        timbre: 'basalt',
        cadence: 'warning',
        phrase: DEFAULT_CAIRN_PHRASE,
      }).reason,
    ).toBe('out-of-reach');

    const seamOk = placeWorldEchoStone(world, {
      pos: { ts0: tiles - 1, s: 60, u: 0, h: 1.65 }, // 6 m across seam -> ok
      timbre: 'basalt',
      cadence: 'warning',
      phrase: {
        direction: CAIRN_DIRECTIONS[1],
        subject: CAIRN_SUBJECTS[6],
        distance: CAIRN_DISTANCES[0],
        glyph: CAIRN_GLYPHS[1],
      },
    });
    expect(seamOk.ok).toBe(true);
    expect(seamOk.stone?.pos.ts0).toBe(tiles - 1);
    expect(seamOk.stone?.author).toBe(ECHO_STONE_AUTHOR_LOCAL);
  });

  it('enforces cooldown, 24/ring cap, water depth <= 0.4m, and 35m protected zones across seam', () => {
    const { world, ring } = makeWorld();
    const tiles = ring.circumferenceM / TILE_BASE_M;

    // 1. Protected zones: spawn anchor across seam and landmark feature.
    setWorldEchoStoneSpawnAnchor(world, { ts0: tiles - 1, s: 54, u: 0, h: 0 });
    teleport(world, { ts0: 0, s: 10, u: 0, h: 1.65 }, [0, 0]); // 20 m from spawnAnchor -> < 35 m
    expect(
      placeWorldEchoStone(world, {
        pos: { ts0: 0, s: 12, u: 0, h: 1.65 },
        timbre: 'reed',
        cadence: 'wonder',
        phrase: DEFAULT_CAIRN_PHRASE,
      }).reason,
    ).toBe('protected-zone');

    setWorldEchoStoneSpawnAnchor(world, null);
    setWorldEchoStonesFeatureSource(world, {
      featuresNear() {
        const f: Feature = {
          id: 7,
          kind: 'vista',
          pos: { ts0: 0, s: 15, u: 0, h: 0 },
          score: 0.9,
          sizeM: 20,
          nameSeed: 7,
        };
        return [f];
      },
    });
    expect(
      placeWorldEchoStone(world, {
        pos: { ts0: 0, s: 12, u: 0, h: 1.65 },
        timbre: 'reed',
        cadence: 'wonder',
        phrase: DEFAULT_CAIRN_PHRASE,
      }).reason,
    ).toBe('protected-zone');
    setWorldEchoStonesFeatureSource(world, EMPTY_SOURCE);

    // 2. Water depth check (`> 0.4m` and non-finite depth rejected; `0.4m` allowed).
    let mockDepth = 0.45;
    const mockWater: Water = {
      waterAt() {
        return { kind: 'river', surfaceM: 0, depthM: mockDepth, flowS: 1, flowU: 0 };
      },
    };
    setWorldWater(world, mockWater);
    expect(
      placeWorldEchoStone(world, {
        pos: { ts0: 0, s: 12, u: 0, h: 1.65 },
        timbre: 'brass',
        cadence: 'farewell',
        phrase: DEFAULT_CAIRN_PHRASE,
      }).reason,
    ).toBe('in-water');

    mockDepth = Number.NaN;
    expect(
      placeWorldEchoStone(world, {
        pos: { ts0: 0, s: 12, u: 0, h: 1.65 },
        timbre: 'brass',
        cadence: 'farewell',
        phrase: DEFAULT_CAIRN_PHRASE,
      }).reason,
    ).toBe('in-water');

    mockDepth = 0.4;
    expect(
      placeWorldEchoStone(world, {
        pos: { ts0: 0, s: 12, u: 0, h: 1.65 },
        timbre: 'brass',
        cadence: 'farewell',
        phrase: DEFAULT_CAIRN_PHRASE,
      }).ok,
    ).toBe(true);
    setWorldWater(world, null);

    // 3. Cooldown enforcement (`600` ticks).
    expect(
      placeWorldEchoStone(world, {
        pos: { ts0: 0, s: 14, u: 0, h: 1.65 },
        timbre: 'crystal',
        cadence: 'mystery',
        phrase: DEFAULT_CAIRN_PHRASE,
      }).reason,
    ).toBe('cooldown');

    world.tick += ECHO_STONE_COOLDOWN_TICKS - 1;
    expect(
      placeWorldEchoStone(world, {
        pos: { ts0: 0, s: 14, u: 0, h: 1.65 },
        timbre: 'crystal',
        cadence: 'mystery',
        phrase: DEFAULT_CAIRN_PHRASE,
      }).reason,
    ).toBe('cooldown');

    world.tick += 1;
    expect(
      placeWorldEchoStone(world, {
        pos: { ts0: 0, s: 14, u: 0, h: 1.65 },
        timbre: 'crystal',
        cadence: 'mystery',
        phrase: DEFAULT_CAIRN_PHRASE,
      }).ok,
    ).toBe(true);

    // 4. Capacity enforcement (`24` per ring) & slot recovery via remove.
    for (let i = 2; i < MAX_ECHO_STONES_PER_RING; i++) {
      const ok = placeWorldEchoStone(world, {
        pos: { ts0: 0, s: 10 + (i % 5), u: 0, h: 1.65 },
        timbre: ECHO_TIMBRES[i % ECHO_TIMBRES.length] as (typeof ECHO_TIMBRES)[number],
        cadence: ECHO_CADENCES[i % ECHO_CADENCES.length] as (typeof ECHO_CADENCES)[number],
        phrase: DEFAULT_CAIRN_PHRASE,
        ignoreCooldown: true,
      });
      expect(ok.ok).toBe(true);
    }
    expect(listWorldEchoStones(world)).toHaveLength(MAX_ECHO_STONES_PER_RING);

    const capped = placeWorldEchoStone(world, {
      pos: { ts0: 0, s: 11, u: 0, h: 1.65 },
      timbre: 'crystal',
      cadence: 'beacon',
      phrase: DEFAULT_CAIRN_PHRASE,
      ignoreCooldown: true,
    });
    expect(capped.reason).toBe('capacity');

    const firstId = listWorldEchoStones(world)[0]?.id as string;
    const removed = removeWorldEchoStone(world, firstId);
    expect(removed?.kind).toBe('remove');
    expect(removeWorldEchoStone(world, 'does-not-exist')).toBeNull();
    expect(listWorldEchoStones(world)).toHaveLength(MAX_ECHO_STONES_PER_RING - 1);

    const refilled = placeWorldEchoStone(world, {
      pos: { ts0: 0, s: 11, u: 0, h: 1.65 },
      timbre: 'crystal',
      cadence: 'beacon',
      phrase: DEFAULT_CAIRN_PHRASE,
      ignoreCooldown: true,
    });
    expect(refilled.ok).toBe(true);
    expect(listWorldEchoStones(world)).toHaveLength(MAX_ECHO_STONES_PER_RING);
  });
});

describe('audio-echo-stones PR 2/3 — weathering patina, spatial query, replay & snapshot (#193)', () => {
  it('computes patina over 72 sim-hours and queries nearby stones cleanly across s=0', () => {
    const { world, ring } = makeWorld();
    const tiles = ring.circumferenceM / TILE_BASE_M;

    world.clock.timeS = 1_000;
    const nearA = placeWorldEchoStone(world, {
      pos: { ts0: 0, s: 8, u: 0, h: 1.65 },
      timbre: 'crystal',
      cadence: 'welcome',
      phrase: DEFAULT_CAIRN_PHRASE,
      ignoreCooldown: true,
    });
    expect(nearA.ok).toBe(true);

    teleport(world, { ts0: tiles - 1, s: 56, u: 0, h: 1.65 }, [0, 0]);
    world.clock.timeS = 1_000 + ECHO_STONE_WEATHERING_WINDOW_S * 0.5;
    const acrossSeam = placeWorldEchoStone(world, {
      pos: { ts0: tiles - 1, s: 50, u: 0, h: 1.65 },
      timbre: 'reed',
      cadence: 'mystery',
      phrase: DEFAULT_CAIRN_PHRASE,
      ignoreCooldown: true,
    });
    expect(acrossSeam.ok).toBe(true);

    // Move far away so both are outside default range, then query from seam origin.
    teleport(world, { ts0: 0, s: 0, u: 0, h: 1.65 }, [0, 0]); // 8m from nearA, 14m from acrossSeam
    world.clock.timeS = 1_000 + ECHO_STONE_WEATHERING_WINDOW_S;
    const nearby = queryNearbyWorldEchoStones(world, 64, 8);
    expect(nearby).toHaveLength(2);
    expect(nearby[0]?.stone.id).toBe(nearA.stone?.id);
    expect(nearby[0]?.distanceM).toBeCloseTo(8, 6);
    expect(nearby[0]?.patina).toBe(1);
    expect(nearby[1]?.stone.id).toBe(acrossSeam.stone?.id);
    expect(nearby[1]?.distanceM).toBeCloseTo(14, 6);
    expect(nearby[1]?.patina).toBeCloseTo(0.5, 6);

    // Caller mutations on returned objects must not alias log state.
    if (nearby[0]) {
      nearby[0].stone.pos.s = 999;
    }
    const reread = queryNearbyWorldEchoStones(world, 64, 1);
    expect(reread).toHaveLength(1);
    expect(reread[0]?.stone.pos.s).toBe(8);

    // Switching ring resets the active ring's runtime log cleanly.
    const ring2 = testRing(32 * CIRC_QUANTUM_M);
    setRing(world, ring2, { ts0: 0, s: 10, u: 0, h: 1.65 }, [0, 0]);
    expect(listWorldEchoStones(world)).toEqual([]);
    setRing(world, ring, { ts0: 0, s: 0, u: 0, h: 1.65 }, [0, 0]);
    expect(listWorldEchoStones(world)).toEqual([]);

    // `computeEchoPatina` guards against non-finite & negative elapsed times.
    expect(computeEchoPatina({ createdSimS: Number.NaN }, 100)).toBe(0);
    expect(computeEchoPatina({ createdSimS: 200 }, 100)).toBe(0);
    expect(computeEchoPatina({ createdSimS: 0 }, Number.POSITIVE_INFINITY)).toBe(0);
  });

  it('replays ops deterministically regardless of input shuffle and imports snapshots atomically', () => {
    const { world, ring } = makeWorld();
    const s1 = placeWorldEchoStone(world, {
      pos: { ts0: 0, s: 10, u: 0, h: 1.65 },
      timbre: 'crystal',
      cadence: 'beacon',
      phrase: DEFAULT_CAIRN_PHRASE,
      ignoreCooldown: true,
    });
    const s2 = placeWorldEchoStone(world, {
      pos: { ts0: 0, s: 12, u: 0, h: 1.65 },
      timbre: 'brass',
      cadence: 'welcome',
      phrase: { ...DEFAULT_CAIRN_PHRASE, subject: 'water' },
      ignoreCooldown: true,
    });
    const s3 = placeWorldEchoStone(world, {
      pos: { ts0: 0, s: 14, u: 0, h: 1.65 },
      timbre: 'basalt',
      cadence: 'wonder',
      phrase: { ...DEFAULT_CAIRN_PHRASE, glyph: 'wave' },
      ignoreCooldown: true,
    });
    expect(s1.ok && s2.ok && s3.ok).toBe(true);
    removeWorldEchoStone(world, s2.stone?.id as string);

    const snap = exportWorldEchoStoneSnapshot(world);
    if (!snap) throw new Error('expected snapshot');
    expect(snap.version).toBe(ECHO_STONE_SNAPSHOT_VERSION);
    expect(snap.stones).toHaveLength(2);
    expect(snap.ops).toHaveLength(4);

    // Shuffle ops & replay independently.
    const shuffled = [...snap.ops].reverse();
    const replayed = replayEchoStoneOps(snap.ringKey, shuffled, ring.circumferenceM);
    expect(replayed.list()).toEqual(listWorldEchoStones(world));

    // Import into a second world cleanly.
    const target = makeWorld();
    expect(importWorldEchoStoneSnapshot(target.world, snap)).toBe(true);
    expect(listWorldEchoStones(target.world)).toEqual(listWorldEchoStones(world));

    // Reject corrupt snapshots atomically without mutating live stones.
    const validCount = listWorldEchoStones(target.world).length;
    const corruptPayloads: unknown[] = [
      null,
      'corrupt',
      { ...snap, version: 2 },
      { ...snap, ringKey: 'wrong-ring-key' },
      { ...snap, nextSeq: 0 },
      { ...snap, nextSeq: Number.MAX_SAFE_INTEGER + 1 },
      {
        ...snap,
        stones: [{ ...(snap?.stones[0] as object), timbre: 'constructor' }],
      },
      {
        ...snap,
        stones: [
          {
            ...(snap?.stones[0] as object),
            pos: { ts0: 0, s: Number.NaN, u: 0, h: 0 } satisfies RingPos,
          },
        ],
      },
      {
        ...snap,
        stones: Array.from({ length: MAX_ECHO_STONES_PER_RING + 1 }, (_, i) => ({
          ...(snap?.stones[0] as object),
          id: `es:${i + 100}`,
          seq: i + 100,
        })),
      },
      {
        ...snap,
        ops: [{ ...(snap?.ops[0] as object), seq: Number.MAX_SAFE_INTEGER }],
      },
    ];
    for (const bad of corruptPayloads) {
      expect(importWorldEchoStoneSnapshot(target.world, bad)).toBe(false);
    }
    expect(listWorldEchoStones(target.world)).toHaveLength(validCount);
  });

  it('keeps op history bounded to ECHO_STONE_MAX_OP_HISTORY and enforces safe seq bounds', () => {
    const log = new RingEchoStoneLog('1/0' as never);
    for (let i = 0; i < ECHO_STONE_MAX_OP_HISTORY + 20; i++) {
      const placed = log.applyPlace(
        { ts0: 0, s: 10, u: 0, h: 0 },
        'crystal',
        'beacon',
        DEFAULT_CAIRN_PHRASE,
        i,
        C,
      );
      log.applyRemove(placed.stone.id, i + 0.5);
    }
    const snap = log.exportSnapshot();
    expect(snap.ops).toHaveLength(ECHO_STONE_MAX_OP_HISTORY);
    expect(log.count).toBe(0);
  });

  it('rejects MAX_SAFE_INTEGER nextSeq in importSnapshot, enforces 24-stone cap in replayEchoStoneOps & resets state on null ring/flag disable (#1719)', () => {
    const { world, ring } = makeWorld();
    const placed = placeWorldEchoStone(world, {
      pos: { ts0: 0, s: 12, u: 0, h: 1.65 },
      timbre: 'crystal',
      cadence: 'beacon',
      phrase: DEFAULT_CAIRN_PHRASE,
    });
    expect(placed.ok).toBe(true);
    const snap = exportWorldEchoStoneSnapshot(world);
    if (!snap) throw new Error('expected snapshot');

    // 1. importSnapshot rejects nextSeq === Number.MAX_SAFE_INTEGER so subsequent applyPlace cannot throw RangeError.
    const log = new RingEchoStoneLog(snap.ringKey);
    expect(
      log.importSnapshot({ ...snap, nextSeq: Number.MAX_SAFE_INTEGER }, ring.circumferenceM),
    ).toBe(false);

    // 2. replayEchoStoneOps enforces MAX_ECHO_STONES_PER_RING (24) & skips non-object ops, yielding an importable snapshot.
    const overCapOps = [
      null,
      123,
      'bad',
      ...Array.from({ length: MAX_ECHO_STONES_PER_RING + 6 }, (_, i) => ({
        kind: 'place' as const,
        seq: i + 1,
        author: ECHO_STONE_AUTHOR_LOCAL,
        simTimeS: i,
        id: `es:cap-${i + 1}`,
        pos: { ts0: 0, s: 10 + (i % 5), u: 0, h: 1.65 },
        timbre: 'crystal' as const,
        cadence: 'beacon' as const,
        phrase: DEFAULT_CAIRN_PHRASE,
      })),
    ] as unknown as readonly (typeof snap.ops)[number][];
    const replayed = replayEchoStoneOps(snap.ringKey, overCapOps, ring.circumferenceM);
    expect(replayed.count).toBe(MAX_ECHO_STONES_PER_RING);
    expect(log.importSnapshot(replayed.exportSnapshot(), ring.circumferenceM)).toBe(true);

    // 3. Clearing world.ring (ring -> null -> ring) resets stale stones, spawn anchor, and cooldowns.
    setWorldEchoStoneSpawnAnchor(world, { ts0: 0, s: 12, u: 0, h: 1.65 });
    world.ring = null;
    stepEchoStones(world);
    setRing(world, ring, { ts0: 0, s: 10, u: 0, h: 1.65 }, [0, 0]);
    expect(listWorldEchoStones(world)).toEqual([]);
    expect(
      placeWorldEchoStone(world, {
        pos: { ts0: 0, s: 12, u: 0, h: 1.65 },
        timbre: 'brass',
        cadence: 'welcome',
        phrase: DEFAULT_CAIRN_PHRASE,
      }).ok,
    ).toBe(true);

    // Disabling ?flags=echo-stones also clears stale stones on stepEchoStones.
    (world.flags as Set<string>).delete(ECHO_STONES_FLAG);
    stepEchoStones(world);
    (world.flags as Set<string>).add(ECHO_STONES_FLAG);
    expect(listWorldEchoStones(world)).toEqual([]);
  });
});

describe('audio-echo-stones PR 2/3 — auto-discovered system & CPU budgets (#193)', () => {
  it('registers system at order 222 after atlas/cairns/artifacts/markings and meets idle/active budgets', async () => {
    const systems = discoverSystems();
    const echoSys = systems.find((s) => s.name === 'echo-stones');
    const markingsSys = systems.find((s) => s.name === 'markings');
    const artifactsSys = systems.find((s) => s.name === 'artifacts');
    const cairnsSys = systems.find((s) => s.name === 'cairns');
    expect(echoSys?.order).toBe(222);
    expect((echoSys?.order ?? 0) > (markingsSys?.order ?? 0)).toBe(true);
    expect((echoSys?.order ?? 0) > (artifactsSys?.order ?? 0)).toBe(true);
    expect((echoSys?.order ?? 0) > (cairnsSys?.order ?? 0)).toBe(true);

    // 1. Idle tick budget (`?flags=echo-stones` absent): < 0.005 ms real budget (10x = 0.05 ms CI guard).
    const idleWorld = makeWorld(C, false).world;
    const consumed = { x: 0, y: 0 };
    for (let i = 0; i < 200; i++)
      stepWorld(idleWorld, [echoSys as NonNullable<typeof echoSys>], input(), consumed);
    const idleIters = 10_000;
    const idleM = await measureBudget(
      () => {
        for (let i = 0; i < idleIters; i++) {
          stepEchoStones(idleWorld);
        }
      },
      { rounds: 3, pauseMs: 5 },
    );
    const idleMs = idleM.normalisedMs / idleIters;
    console.info(
      `echo-stones idle stepEchoStones: ${(idleMs * 1000).toFixed(3)} us/tick (factor ${idleM.runnerFactor.toFixed(2)}, budget 5 us)`,
    );
    expect(idleMs).toBeLessThan(0.05); // real budget 0.005 ms (10x Rule 9 CI guard)

    // 2. Active tick budget (`24` stones placed, flag enabled): < 0.05 ms real budget (10x = 0.50 ms CI guard).
    const activeWorld = makeWorld(C, true).world;
    for (let i = 0; i < MAX_ECHO_STONES_PER_RING; i++) {
      const ok = placeWorldEchoStone(activeWorld, {
        pos: { ts0: 0, s: 10 + (i % 5), u: 0, h: 1.65 },
        timbre: 'crystal',
        cadence: 'beacon',
        phrase: DEFAULT_CAIRN_PHRASE,
        ignoreCooldown: true,
      });
      expect(ok.ok).toBe(true);
    }
    const activeIters = 10_000;
    const activeM = await measureBudget(
      () => {
        for (let i = 0; i < activeIters; i++) {
          stepEchoStones(activeWorld);
        }
      },
      { rounds: 3, pauseMs: 5 },
    );
    const activeMs = activeM.normalisedMs / activeIters;
    console.info(
      `echo-stones active(24) stepEchoStones: ${(activeMs * 1000).toFixed(3)} us/tick (factor ${activeM.runnerFactor.toFixed(2)}, budget 50 us)`,
    );
    expect(activeMs).toBeLessThan(0.5); // real budget 0.05 ms (10x Rule 9 CI guard)

    // 3. importSnapshot rejects array payloads, prototype IDs, seq = MAX_SAFE_INTEGER-1, and huge ops payloads.
    const baseSnap = exportWorldEchoStoneSnapshot(activeWorld);
    if (!baseSnap) throw new Error('expected snapshot');
    const guardLog = new RingEchoStoneLog(baseSnap.ringKey);
    expect(guardLog.importSnapshot([], C)).toBe(false);
    expect(
      guardLog.importSnapshot(
        {
          ...baseSnap,
          stones: baseSnap.stones.map((s, idx) => (idx === 0 ? { ...s, id: 'constructor' } : s)),
        },
        C,
      ),
    ).toBe(false);
    expect(
      guardLog.importSnapshot(
        {
          ...baseSnap,
          stones: baseSnap.stones.map((s, idx) =>
            idx === 0 ? { ...s, seq: Number.MAX_SAFE_INTEGER - 1 } : s,
          ),
        },
        C,
      ),
    ).toBe(false);
    const hugeOps = new Array(ECHO_STONE_MAX_OP_HISTORY * 8 + 1).fill(baseSnap.ops[0]);
    expect(guardLog.importSnapshot({ ...baseSnap, ops: hugeOps }, C)).toBe(false);
    expect(guardLog.count).toBe(0);
  });

  it("enforces O'Neill Option B (3L+3W) glass-bay exclusion, vacuum helper, overflow-safe wrapping, throwing providers & NaN cooldown guards", () => {
    const largeC = 20_000 * CIRC_QUANTUM_M;
    const base = testRing(largeC);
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

    // 1. Canonical Option B band-pair normalization & vacuum acoustic helper.
    expect(resolveEchoStoneOptionBBandPairs(base)).toBe(0);
    expect(resolveEchoStoneOptionBBandPairs(oneillOptionA)).toBe(0);
    expect(resolveEchoStoneOptionBBandPairs(oneillDefaulted)).toBe(3);
    expect(resolveEchoStoneOptionBBandPairs({ ...oneillDefaulted, bands: Number.NaN })).toBe(3);
    expect(resolveEchoStoneOptionBBandPairs({ ...oneillDefaulted, bands: 6 })).toBe(3);
    expect(resolveEchoStoneOptionBBandPairs({ ...oneillDefaulted, bands: 3 })).toBe(3);
    expect(isEchoStoneRingVacuum(base)).toBe(false);
    expect(isEchoStoneRingVacuum({ atmosphere: { ...base.atmosphere, density: 0 } })).toBe(true);
    expect(isEchoStoneRingVacuum({ atmosphere: { ...base.atmosphere, density: Number.NaN } })).toBe(
      true,
    );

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
    expect(isEchoStonePosOnOptionBWindow(oneillDefaulted, glassPos)).toBe(true);
    expect(isEchoStonePosOnOptionBWindow(oneillDefaulted, landPos)).toBe(false);
    expect(isEchoStonePosOnOptionBWindow(oneillOptionA, glassPos)).toBe(false);

    const snapped: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
    expect(snapEchoStonePosToLandStripInto(oneillDefaulted, glassPos, snapped)).toBe(true);
    expect(isEchoStonePosOnOptionBWindow(oneillDefaulted, snapped)).toBe(false);
    expect(snapEchoStonePosToLandStripInto(oneillDefaulted, landPos, snapped)).toBe(false);

    // 3. Rejects placement on Option B glass bay with 0 waterAt/featuresNear calls; allows land strip.
    const world = createWorld([ECHO_STONES_FLAG]);
    setRing(world, oneillDefaulted, { ...glassPos, h: 1.65 }, [0, 0]);
    let waterCalls = 0;
    let featureCalls = 0;
    setWorldWater(world, {
      waterAt() {
        waterCalls++;
        return { kind: 'none', surfaceM: 0, depthM: 0, flowS: 0, flowU: 0 };
      },
    });
    setWorldEchoStonesFeatureSource(world, {
      featuresNear() {
        featureCalls++;
        return [];
      },
    });
    const onGlass = placeWorldEchoStone(world, {
      pos: glassPos,
      timbre: 'crystal',
      cadence: 'beacon',
      phrase: DEFAULT_CAIRN_PHRASE,
    });
    expect(onGlass.ok).toBe(false);
    expect(onGlass.reason).toBe('out-of-bounds');
    expect(waterCalls).toBe(0);
    expect(featureCalls).toBe(0);

    teleport(world, { ...landPos, h: 1.65 }, [0, 0]);
    const onLand = placeWorldEchoStone(world, {
      pos: landPos,
      timbre: 'crystal',
      cadence: 'beacon',
      phrase: DEFAULT_CAIRN_PHRASE,
    });
    expect(onLand.ok).toBe(true);
    expect(waterCalls).toBe(1);
    expect(featureCalls).toBe(1);

    // 4. queryNearby filters glass-bay stones & importWorldEchoStoneSnapshot rejects tampered glass-bay snapshots atomically.
    const validSnap = exportWorldEchoStoneSnapshot(world);
    if (!validSnap) throw new Error('expected echo-stone snapshot');
    const tamperedGlassSnap = {
      ...validSnap,
      stones: validSnap.stones.map((s) => ({ ...s, pos: glassPos })),
    };
    expect(importWorldEchoStoneSnapshot(world, tamperedGlassSnap)).toBe(false);
    expect(listWorldEchoStones(world)).toHaveLength(1);
    expect(listWorldEchoStones(world)[0]?.pos.ts0).toBe(landPos.ts0);

    const directLog = new RingEchoStoneLog(validSnap.ringKey);
    directLog.applyPlace(
      glassPos,
      'crystal',
      'beacon',
      DEFAULT_CAIRN_PHRASE,
      100,
      oneillDefaulted.circumferenceM,
    );
    expect(
      directLog.queryNearby(oneillDefaulted, glassPos, ECHO_STONE_AUDIBLE_RANGE_M, 8, 100),
    ).toHaveLength(0);

    // 5. Overflow-safe wrapping on huge safe-integer ts0 works across wrapEchoStoneAbsS, normalise & queryNearby.
    const tilesPerRing = oneillDefaulted.circumferenceM / TILE_BASE_M;
    const hugeTs0Pos: RingPos = {
      ts0: landPos.ts0 + tilesPerRing * 1_000_000,
      s: landPos.s,
      u: 0,
      h: 0,
    };
    expect(wrapEchoStoneAbsS(hugeTs0Pos, oneillDefaulted.circumferenceM)).toBeCloseTo(landAbsS, 3);
    const normHuge = normaliseEchoStonePosSafe(hugeTs0Pos, oneillDefaulted.circumferenceM);
    expect(normHuge.ts0).toBe(landPos.ts0);
    teleport(world, { ...hugeTs0Pos, h: 1.65 }, [0, 0]);
    expect(queryNearbyWorldEchoStones(world, ECHO_STONE_AUDIBLE_RANGE_M, 8)).toHaveLength(1);

    // 6. Throwing waterAt fails closed as 'in-water'; throwing featureSource degrades safely without throwing.
    setWorldWater(world, {
      waterAt() {
        throw new Error('water provider boom');
      },
    });
    teleport(world, { ...landPos, h: 1.65 }, [0, 0]);
    const throwingWaterRes = placeWorldEchoStone(world, {
      pos: { ...landPos, s: landPos.s + 1 },
      timbre: 'brass',
      cadence: 'welcome',
      phrase: DEFAULT_CAIRN_PHRASE,
      ignoreCooldown: true,
    });
    expect(throwingWaterRes.ok).toBe(false);
    expect(throwingWaterRes.reason).toBe('in-water');
    setWorldWater(world, null);
    setWorldEchoStonesFeatureSource(world, {
      featuresNear() {
        throw new Error('worldgen boom');
      },
    });
    const throwingFeatureRes = placeWorldEchoStone(world, {
      pos: { ...landPos, s: landPos.s + 1 },
      timbre: 'brass',
      cadence: 'welcome',
      phrase: DEFAULT_CAIRN_PHRASE,
      ignoreCooldown: true,
    });
    expect(throwingFeatureRes.ok).toBe(true);

    // 7. NaN world.tick during ignoreCooldown placement does NOT poison cooldown; NaN lastPlaceTick is rejected as 'cooldown'.
    const { world: coolWorld, ring: coolRing } = makeWorld(C, true);
    coolWorld.tick = 100;
    expect(
      placeWorldEchoStone(coolWorld, {
        pos: { ts0: 0, s: 11, u: 0, h: 1.65 },
        timbre: 'crystal',
        cadence: 'beacon',
        phrase: DEFAULT_CAIRN_PHRASE,
      }).ok,
    ).toBe(true);
    coolWorld.tick = Number.NaN;
    expect(
      placeWorldEchoStone(coolWorld, {
        pos: { ts0: 0, s: 11.5, u: 0, h: 1.65 },
        timbre: 'crystal',
        cadence: 'beacon',
        phrase: DEFAULT_CAIRN_PHRASE,
        ignoreCooldown: true,
      }).ok,
    ).toBe(true);
    coolWorld.tick = 150;
    expect(
      placeWorldEchoStone(coolWorld, {
        pos: { ts0: 0, s: 12, u: 0, h: 1.65 },
        timbre: 'crystal',
        cadence: 'beacon',
        phrase: DEFAULT_CAIRN_PHRASE,
      }).reason,
    ).toBe('cooldown');

    const nanLastTickReject = validateEchoStonePlacement(
      new RingEchoStoneLog('r:test'),
      {
        pos: { ts0: 0, s: 11, u: 0, h: 1.65 },
        timbre: 'crystal',
        cadence: 'beacon',
        phrase: DEFAULT_CAIRN_PHRASE,
      },
      {
        spec: coolRing,
        playerPos: { ts0: 0, s: 10, u: 0, h: 1.65 },
        tick: 1000,
        lastPlaceTick: Number.NaN,
      },
    );
    expect(nanLastTickReject).toBe('cooldown');

    // 8. Nullish inputs & array ops are safely rejected without throwing.
    expect(computeEchoPatina(null, 500)).toBe(0);
    expect(
      placeWorldEchoStone(coolWorld, null as unknown as Parameters<typeof placeWorldEchoStone>[1])
        .reason,
    ).toBe('invalid-timbre');
    expect(
      replayEchoStoneOps('r:test', null as unknown as Parameters<typeof replayEchoStoneOps>[1], C)
        .count,
    ).toBe(0);
    expect(
      directLog.importSnapshot({ ...validSnap, ops: [[]] }, oneillDefaulted.circumferenceM),
    ).toBe(false);
  });
});
