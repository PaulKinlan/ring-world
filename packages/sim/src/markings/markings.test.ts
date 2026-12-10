import { emptyInputState, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { createVolumeStore, heightAt, ringContext } from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import type { FeatureSource } from '../atlas/state.ts';
import { stepWorld } from '../core/sim.ts';
import { discoverSystems } from '../core/systems.ts';
import { createWorld, setRing } from '../core/world.ts';
import {
  isValidPigmentId,
  isValidStampId,
  MARKING_PIGMENT_SPECS,
  MARKING_PIGMENTS,
  MARKING_STAMP_META,
  MARKING_STAMPS,
  pigmentSpec,
  stampMeta,
} from './catalog.ts';
import {
  computeWeathering,
  markingCellKey,
  RingMarkingLog,
  replayMarkingOps,
  validateMarkingPlacement,
} from './log.ts';
import {
  isMarkingPosOnOptionBWindow,
  normaliseMarkingPosSafe,
  resolveMarkingOptionBBandPairs,
  snapMarkingPosToLandStripInto,
  wrapMarkingAbsS,
} from './option-b.ts';
import {
  eraseWorldMarking,
  exportWorldMarkingSnapshot,
  importWorldMarkingSnapshot,
  listWorldMarkings,
  markingsEnabled,
  queryNearbyWorldMarkings,
  setWorldMarkingSpawnAnchor,
  setWorldMarkingsFeatureSource,
  stampWorldMarking,
  stepMarkings,
} from './state.ts';
import { sampleMarkingSurface } from './surface.ts';
import {
  MARKING_AUTHOR_LOCAL,
  MARKING_DEFAULT_RADIUS_M,
  MARKING_EXPOSED_WEATHERING_S,
  MARKING_MAX_RADIUS_M,
  MARKING_MIN_RADIUS_M,
  MARKING_PLACE_COOLDOWN_TICKS,
  MARKING_SHELTER_WEATHERING_SCALE,
  MAX_MARKING_REACH_M,
  MAX_MARKINGS_PER_CELL,
  MAX_MARKINGS_PER_RING,
  WORLD_MARKINGS_FLAG,
} from './types.ts';

function makeRing(name = 'ochre-canyon'): RingSpec {
  return ringSpecFromName(name, presets.small).spec;
}

function makeWorld(flagOn = true, ring = makeRing()) {
  const world = createWorld(flagOn ? [WORLD_MARKINGS_FLAG] : []);
  setRing(world, ring, { ts0: 0, s: 0, u: 0, h: 10 }, [0, 0]);
  setWorldMarkingsFeatureSource(world, { featuresNear: () => [] });
  return world;
}

describe('world-markings closed Stamp & Stencil catalog (#172)', () => {
  it('defines 16 stable 0..15 stamps and 6 mineral pigments, rejecting free text and prototype keys', () => {
    expect(MARKING_STAMPS.length).toBe(16);
    expect(MARKING_PIGMENTS.length).toBe(6);

    const seenIndices = new Set<number>();
    for (let i = 0; i < MARKING_STAMPS.length; i++) {
      const id = MARKING_STAMPS[i];
      if (!id) throw new Error('missing stamp id');
      expect(isValidStampId(id)).toBe(true);
      const meta = MARKING_STAMP_META[id];
      expect(meta.atlasIndex).toBe(i);
      seenIndices.add(meta.atlasIndex);
      expect(meta.label.length).toBeGreaterThan(0);
    }
    expect(seenIndices.size).toBe(16);

    for (const pid of MARKING_PIGMENTS) {
      expect(isValidPigmentId(pid)).toBe(true);
      const spec = MARKING_PIGMENT_SPECS[pid];
      expect(spec.roughness).toBeGreaterThan(0);
      expect(spec.roughness).toBeLessThanOrEqual(1);
    }
    // Only spore-ink carries cave emissive luminance.
    expect(MARKING_PIGMENT_SPECS['spore-ink'].emissiveRgb[1]).toBeGreaterThan(0.5);
    expect(MARKING_PIGMENT_SPECS.ochre.emissiveRgb).toEqual([0, 0, 0]);

    for (const bad of [
      '',
      'hello world',
      '__proto__',
      'constructor',
      'toString',
      'hasOwnProperty',
      123,
      null,
      undefined,
    ]) {
      expect(isValidStampId(bad)).toBe(false);
      expect(isValidPigmentId(bad)).toBe(false);
    }
  });
});

describe('world-markings deterministic surface anchor sampler (#172)', () => {
  it('samples orthonormal frames on dry terrain, detects cave shelter in edited volumes, and rejects water / out-of-reach', () => {
    const spec = makeRing('cave-paint-test');
    const ctx = ringContext(spec);

    // Find a dry spot above sea level.
    let dryPos: RingPos | null = null;
    let waterPos: RingPos | null = null;
    for (let ts0 = 0; ts0 < 400 && (!dryPos || !waterPos); ts0 += 3) {
      const h = heightAt(ctx, ts0, 16, 0);
      if (!dryPos && h > 40) dryPos = { ts0, s: 16, u: 0, h };
      if (!waterPos && h <= ctx.waterLevelM - 2) waterPos = { ts0, s: 16, u: 0, h };
    }
    expect(dryPos).not.toBeNull();
    if (!dryPos) throw new Error('expected dry position');
    const ground = dryPos;

    // 1. Open sky ground sample looking straight down within reach.
    const openSample = sampleMarkingSurface(
      ctx,
      null,
      {
        pos: { ts0: ground.ts0, s: ground.s, u: ground.u, h: ground.h + 3 },
        yaw: 0.4,
        pitch: -Math.PI * 0.48,
      },
      MAX_MARKING_REACH_M,
      Math.PI * 0.25,
    );
    expect(openSample.hit).toBe(true);
    expect(openSample.rejectedWater).toBe(false);
    expect(openSample.distM).toBeLessThanOrEqual(MAX_MARKING_REACH_M);
    expect(openSample.sheltered).toBe(false);

    // Unit orthonormal (normal, tangent) check.
    const nLen = Math.hypot(openSample.normal[0], openSample.normal[1], openSample.normal[2]);
    const tLen = Math.hypot(openSample.tangent[0], openSample.tangent[1], openSample.tangent[2]);
    const ntDot =
      openSample.normal[0] * openSample.tangent[0] +
      openSample.normal[1] * openSample.tangent[1] +
      openSample.normal[2] * openSample.tangent[2];
    expect(Math.abs(nLen - 1)).toBeLessThan(1e-6);
    expect(Math.abs(tLen - 1)).toBeLessThan(1e-6);
    expect(Math.abs(ntDot)).toBeLessThan(1e-6);
    expect(openSample.normal[2]).toBeGreaterThan(0.2);

    // 2. Out-of-reach miss when 20 m above ground (> MAX_MARKING_REACH_M = 8 m).
    const farMiss = sampleMarkingSurface(ctx, null, {
      pos: { ts0: ground.ts0, s: ground.s, u: ground.u, h: ground.h + 20 },
      yaw: 0,
      pitch: -Math.PI * 0.49,
    });
    expect(farMiss.hit).toBe(false);

    // 3. Built solid rock overhang/roof detects `sheltered: true` on both sheltered floor and ceiling.
    const store = createVolumeStore(ctx);
    const roofCenter: RingPos = { ts0: ground.ts0, s: ground.s, u: ground.u, h: ground.h + 5.5 };
    store.applyBrush({
      kind: 'fill',
      centre: roofCenter,
      radiusM: 3,
      strength: 1,
      material: ctx.materialIds.rock,
    });
    const shelteredFloorSample = sampleMarkingSurface(ctx, store, {
      pos: { ts0: ground.ts0, s: ground.s, u: ground.u, h: ground.h + 2 },
      yaw: 0,
      pitch: -Math.PI * 0.48,
    });
    expect(shelteredFloorSample.hit).toBe(true);
    expect(shelteredFloorSample.sheltered).toBe(true);
    expect(shelteredFloorSample.normal[2]).toBeGreaterThan(0.2);

    const ceilingSample = sampleMarkingSurface(ctx, store, {
      pos: { ts0: ground.ts0, s: ground.s, u: ground.u, h: ground.h + 1.5 },
      yaw: 0,
      pitch: Math.PI * 0.48,
    });
    expect(ceilingSample.hit).toBe(true);
    expect(ceilingSample.sheltered).toBe(true);
    expect(ceilingSample.normal[2]).toBeLessThan(-0.35);

    // 4. Water surface rejected cleanly.
    if (waterPos) {
      const waterSample = sampleMarkingSurface(ctx, null, {
        pos: { ts0: waterPos.ts0, s: waterPos.s, u: waterPos.u, h: ctx.waterLevelM + 2 },
        yaw: 0,
        pitch: -Math.PI * 0.49,
      });
      expect(waterSample.hit).toBe(false);
    }

    // 5. Non-finite pose rejected cleanly.
    expect(
      sampleMarkingSurface(ctx, null, {
        pos: { ts0: Number.NaN, s: 0, u: 0, h: 10 },
        yaw: 0,
        pitch: -1,
      }).hit,
    ).toBe(false);
  });
});

describe('world-markings RingMarkingLog, validation, weathering, and atomic snapshots (#172)', () => {
  it('enforces flag inertness, reach, bounds, cooldown, protected zones across s=0, cell/ring caps, and replay', () => {
    const ring = makeRing('marking-rules');
    const C = ring.circumferenceM;
    const tiles0 = C / TILE_BASE_M;

    // 1. Flag off -> strictly inert.
    const disabledWorld = makeWorld(false, ring);
    expect(markingsEnabled(disabledWorld)).toBe(false);
    expect(
      stampWorldMarking(disabledWorld, {
        pos: { ts0: 0, s: 10, u: 0, h: 5 },
        normal: [0, 0, 1],
        tangent: [1, 0, 0],
        stampId: 'handprint',
        pigment: 'ochre',
        sheltered: false,
      }),
    ).toEqual({ ok: false, reason: 'disabled', marking: null, op: null });
    expect(listWorldMarkings(disabledWorld)).toEqual([]);

    // 2. Flag on -> valid placement succeeds with author='local' and exact simTimeS.
    const world = makeWorld(true, ring);
    world.view.pos = { ts0: 10, s: 5, u: 100, h: 12 };
    world.clock.timeS = 1000;
    world.tick = 100;

    const ok1 = stampWorldMarking(world, {
      pos: { ts0: 10, s: 7, u: 100, h: 12 },
      normal: [0, 0, 1],
      tangent: [1, 0, 0],
      radiusM: MARKING_DEFAULT_RADIUS_M,
      stampId: 'handprint',
      pigment: 'ochre',
      sheltered: false,
    });
    expect(ok1.ok).toBe(true);
    expect(ok1.marking?.author).toBe(MARKING_AUTHOR_LOCAL);
    expect(ok1.marking?.createdSimS).toBe(1000);
    expect(ok1.op?.kind).toBe('stamp');

    // 3. Cooldown rejection before MARKING_PLACE_COOLDOWN_TICKS elapses.
    world.tick += MARKING_PLACE_COOLDOWN_TICKS - 1;
    expect(
      stampWorldMarking(world, {
        pos: { ts0: 10, s: 8, u: 100, h: 12 },
        normal: [0, 0, 1],
        tangent: [1, 0, 0],
        stampId: 'arrow',
        pigment: 'chalk',
        sheltered: false,
      }).reason,
    ).toBe('cooldown');

    // 4. Invalid radius, frame, reach, and ring width band rejections.
    world.tick += 2;
    expect(
      stampWorldMarking(world, {
        pos: { ts0: 10, s: 8, u: 100, h: 12 },
        normal: [0, 0, 1],
        tangent: [1, 0, 0],
        radiusM: MARKING_MIN_RADIUS_M - 0.05,
        stampId: 'arrow',
        pigment: 'chalk',
        sheltered: false,
      }).reason,
    ).toBe('invalid-radius');
    expect(
      stampWorldMarking(world, {
        pos: { ts0: 10, s: 8, u: 100, h: 12 },
        normal: [0, 0, 1],
        tangent: [0, 0, 1], // collinear with normal!
        stampId: 'arrow',
        pigment: 'chalk',
        sheltered: false,
      }).reason,
    ).toBe('invalid-frame');
    expect(
      stampWorldMarking(world, {
        pos: { ts0: 10, s: 25, u: 100, h: 12 },
        normal: [0, 0, 1],
        tangent: [1, 0, 0],
        stampId: 'arrow',
        pigment: 'chalk',
        sheltered: false,
      }).reason,
    ).toBe('out-of-reach');
    world.view.pos = { ts0: 10, s: 5, u: ring.widthM * 0.5 + 2, h: 12 };
    expect(
      stampWorldMarking(world, {
        pos: { ts0: 10, s: 6, u: ring.widthM * 0.5 + 1, h: 12 },
        normal: [0, 0, 1],
        tangent: [1, 0, 0],
        stampId: 'arrow',
        pigment: 'chalk',
        sheltered: false,
      }).reason,
    ).toBe('out-of-bounds');

    // 5. Protected-zone exclusion across the s = 0 seam (both spawnAnchor & notable feature).
    setWorldMarkingSpawnAnchor(world, { ts0: tiles0 - 1, s: 60, u: 0, h: 10 });
    world.view.pos = { ts0: 0, s: 5, u: 0, h: 10 };
    expect(
      stampWorldMarking(world, {
        pos: { ts0: 0, s: 6, u: 0, h: 10 }, // 10 m across s = 0 from spawnAnchor (< 25 m)
        normal: [0, 0, 1],
        tangent: [1, 0, 0],
        stampId: 'glyph-shelter',
        pigment: 'spore-ink',
        sheltered: true,
      }).reason,
    ).toBe('protected-zone');

    setWorldMarkingSpawnAnchor(world, null);
    const featureNearSeam: FeatureSource = {
      featuresNear: () => [
        {
          id: 'seam-landmark',
          kind: 'spire',
          name: 'Seam Spire',
          pos: { ts0: tiles0 - 1, s: 58, u: 0, h: 10 },
          radiusM: 12,
          elevationM: 10,
          seed: 1,
        } as never,
      ],
    };
    setWorldMarkingsFeatureSource(world, featureNearSeam);
    expect(
      stampWorldMarking(world, {
        pos: { ts0: 0, s: 5, u: 0, h: 10 }, // 11 m across s = 0 from feature (< 25 m)
        normal: [0, 0, 1],
        tangent: [1, 0, 0],
        stampId: 'glyph-star',
        pigment: 'chalk',
        sheltered: false,
      }).reason,
    ).toBe('protected-zone');

    // Beyond MARKING_PROTECTED_RADIUS_M succeeds cleanly across s = 0 and shows up in seam query.
    setWorldMarkingsFeatureSource(world, { featuresNear: () => [] });
    world.view.pos = { ts0: tiles0 - 1, s: 62, u: 0, h: 10 };
    const seamStamp = stampWorldMarking(world, {
      pos: { ts0: 0, s: 1, u: 0, h: 10 }, // 3 m across s = 0 seam
      normal: [0, 0, 1],
      tangent: [1, 0, 0],
      radiusM: MARKING_MAX_RADIUS_M,
      stampId: 'glyph-passage',
      pigment: 'spore-ink',
      sheltered: true,
    });
    expect(seamStamp.ok).toBe(true);
    const nearby = queryNearbyWorldMarkings(world, 20, 10);
    expect(nearby.length).toBe(1);
    expect(nearby[0]?.record.id).toBe(seamStamp.marking?.id);
    expect(nearby[0]?.distM).toBeCloseTo(3, 6);

    // 6. Sheltered vs exposed weathering (pure simTimeS, zero Date.now()).
    const exposed = ok1.marking;
    const sheltered = seamStamp.marking;
    if (!exposed || !sheltered) throw new Error('expected stamped markings');
    const halfWindow = 1000 + MARKING_EXPOSED_WEATHERING_S * 0.5;
    expect(computeWeathering(exposed, 1000)).toBe(0);
    expect(computeWeathering(exposed, halfWindow)).toBeCloseTo(0.5, 6);
    expect(computeWeathering(sheltered, halfWindow)).toBeCloseTo(
      0.5 * MARKING_SHELTER_WEATHERING_SCALE,
      6,
    );
    expect(computeWeathering(exposed, 1000 + MARKING_EXPOSED_WEATHERING_S * 3)).toBe(1);

    // 7. Erase + deterministic replay equivalence.
    const snapBeforeErase = exportWorldMarkingSnapshot(world);
    if (!snapBeforeErase) throw new Error('expected snapshot');
    const eraseOp = eraseWorldMarking(world, exposed.id);
    expect(eraseOp?.kind).toBe('erase');
    expect(listWorldMarkings(world).length).toBe(1);
    const snapAfterErase = exportWorldMarkingSnapshot(world);
    if (!snapAfterErase) throw new Error('expected snapshot after erase');
    const replayed = replayMarkingOps(snapAfterErase.ringKey, snapAfterErase.ops, C);
    expect(replayed.list()).toEqual(listWorldMarkings(world));

    // 8. Atomic importSnapshot rejects corrupt / wrong-ring / unknown-enum without mutating live state.
    expect(importWorldMarkingSnapshot(world, null)).toBe(false);
    expect(
      importWorldMarkingSnapshot(world, {
        ...snapBeforeErase,
        version: 99,
      }),
    ).toBe(false);
    expect(
      importWorldMarkingSnapshot(world, {
        ...snapBeforeErase,
        ringKey: 'wrong-ring-key',
      }),
    ).toBe(false);
    const firstMark = snapBeforeErase.markings[0];
    if (!firstMark) throw new Error('expected marking in snapshot');
    expect(
      importWorldMarkingSnapshot(world, {
        ...snapBeforeErase,
        markings: [
          {
            ...firstMark,
            stampId: 'free-text-hack',
          },
        ],
      }),
    ).toBe(false);
    // Live state untouched after all rejected imports.
    expect(listWorldMarkings(world).length).toBe(1);

    // Valid snapshot restores cleanly.
    expect(importWorldMarkingSnapshot(world, snapBeforeErase)).toBe(true);
    expect(listWorldMarkings(world).length).toBe(2);
  });

  it('enforces per-2km-cell cap (32) and per-ring cap (256)', async () => {
    const ring = makeRing('marking-caps');
    const world = makeWorld(true, ring);

    // Fill one 2 km cell to MAX_MARKINGS_PER_CELL = 32.
    for (let i = 0; i < MAX_MARKINGS_PER_CELL; i++) {
      world.tick = (i + 1) * MARKING_PLACE_COOLDOWN_TICKS;
      const pos: RingPos = { ts0: 2, s: (i * 1.5) % 60, u: 10 + i * 0.5, h: 10 };
      world.view.pos = pos;
      const res = stampWorldMarking(world, {
        pos,
        normal: [0, 0, 1],
        tangent: [1, 0, 0],
        stampId: 'handprint',
        pigment: 'ochre',
        sheltered: false,
      });
      expect(res.ok).toBe(true);
    }
    world.tick += MARKING_PLACE_COOLDOWN_TICKS;
    const extraInSameCell: RingPos = { ts0: 2, s: 5, u: 10, h: 10 };
    world.view.pos = extraInSameCell;
    expect(
      stampWorldMarking(world, {
        pos: extraInSameCell,
        normal: [0, 0, 1],
        tangent: [1, 0, 0],
        stampId: 'arrow',
        pigment: 'chalk',
        sheltered: false,
      }).reason,
    ).toBe('cell-cap');

    // Fill across distinct 2 km cells up to MAX_MARKINGS_PER_RING = 256.
    let placed = MAX_MARKINGS_PER_CELL;
    for (let cell = 1; placed < MAX_MARKINGS_PER_RING; cell++) {
      const ts0Base = cell * 40; // 40 * 64 m = 2560 m (> 2000 m cell width)
      for (let j = 0; j < MAX_MARKINGS_PER_CELL && placed < MAX_MARKINGS_PER_RING; j++) {
        world.tick += MARKING_PLACE_COOLDOWN_TICKS;
        const pos: RingPos = { ts0: ts0Base, s: 10, u: 10 + j, h: 10 };
        world.view.pos = pos;
        const res = stampWorldMarking(world, {
          pos,
          normal: [0, 0, 1],
          tangent: [1, 0, 0],
          stampId: 'arch-motif',
          pigment: 'iron-red',
          sheltered: false,
        });
        expect(res.ok).toBe(true);
        placed++;
      }
    }
    expect(listWorldMarkings(world).length).toBe(MAX_MARKINGS_PER_RING);

    // Next placement in a brand-new empty cell hits ring-cap.
    world.tick += MARKING_PLACE_COOLDOWN_TICKS;
    const freshCellPos: RingPos = { ts0: 600, s: 10, u: 10, h: 10 };
    world.view.pos = freshCellPos;
    expect(markingCellKey(freshCellPos, ring.circumferenceM)).not.toBe(
      markingCellKey(extraInSameCell, ring.circumferenceM),
    );
    expect(
      stampWorldMarking(world, {
        pos: freshCellPos,
        normal: [0, 0, 1],
        tangent: [1, 0, 0],
        stampId: 'glyph-water',
        pigment: 'copper-oxide',
        sheltered: false,
      }).reason,
    ).toBe('ring-cap');

    // Auto-discovery + CPU budget micro-bench (test guard 10x per AGENTS.md rule 9:
    // real budgets: idle < 0.005 ms, active 256 markings < 0.05 ms).
    const systems = discoverSystems();
    const entry = systems.find((s) => s.name === 'markings');
    expect(entry?.order).toBe(218);

    const idleWorld = makeWorld(false, ring);
    const input = emptyInputState();
    const N = 2000;
    const idleM = await measureBudget(
      () => {
        for (let i = 0; i < N; i++) stepMarkings(idleWorld);
      },
      { rounds: 3 },
    );
    const idleMs = idleM.normalisedMs / N;

    const activeM = await measureBudget(
      () => {
        for (let i = 0; i < N; i++) stepMarkings(world);
      },
      { rounds: 3 },
    );
    const activeMs = activeM.normalisedMs / N;

    // Also run full stepWorld once to prove auto-discovered system integrates cleanly.
    stepWorld(world, systems, input, { x: 0, y: 0 });

    console.info(
      `[world-markings] idle=${(idleMs * 1000).toFixed(3)} us/tick (factor ${idleM.runnerFactor.toFixed(2)}, budget 5 us), active(256)=${(activeMs * 1000).toFixed(3)} us/tick (factor ${activeM.runnerFactor.toFixed(2)}, budget 50 us)`,
    );
    expect(idleMs).toBeLessThan(0.05); // 10x of 0.005 ms budget
    expect(activeMs).toBeLessThan(0.5); // 10x of 0.05 ms budget
  });

  it('keeps RingMarkingLog.queryNearby deterministic on equal distances across s = 0', () => {
    const ring = makeRing('tie-break');
    const C = ring.circumferenceM;
    const log = new RingMarkingLog('ring-tie');
    log.applyStamp(
      { ts0: 0, s: 10, u: 0, h: 0 },
      [0, 0, 1],
      [1, 0, 0],
      0.5,
      'handprint',
      'ochre',
      false,
      0,
      C,
      'local',
      'm-b',
    );
    log.applyStamp(
      { ts0: C / TILE_BASE_M - 1, s: 54, u: 0, h: 0 }, // exact 10 m on other side of s = 0
      [0, 0, 1],
      [1, 0, 0],
      0.5,
      'arrow',
      'chalk',
      false,
      0,
      C,
      'local',
      'm-a',
    );
    const res = log.queryNearby(ring, { ts0: 0, s: 0, u: 0, h: 0 }, 20, 10, 0);
    expect(res.map((r) => r.record.id)).toEqual(['m-a', 'm-b']);
  });

  it('guards direct applyStamp invalid inputs, NaN radiusM, NaN queryNearby maxCount, and NaN cooldown tick (#1016)', () => {
    const ring = makeRing('edge-guards');
    const C = ring.circumferenceM;
    const log = new RingMarkingLog('ring-edges');

    // Non-finite radiusM falls back to default radius instead of storing NaN.
    const { marking } = log.applyStamp(
      { ts0: 0, s: 10, u: 0, h: 0 },
      [0, 0, 1],
      [1, 0, 0],
      Number.NaN,
      'handprint',
      'ochre',
      false,
      0,
      C,
    );
    expect(marking.radiusM).toBe(MARKING_DEFAULT_RADIUS_M);

    // Invalid pos / circumferenceM / stampId / pigment throw RangeError cleanly instead of storing NaN.
    expect(() =>
      log.applyStamp(
        { ts0: Number.NaN, s: 0, u: 0, h: 0 },
        [0, 0, 1],
        [1, 0, 0],
        0.5,
        'handprint',
        'ochre',
        false,
        0,
        C,
      ),
    ).toThrow(RangeError);
    expect(() =>
      log.applyStamp(
        { ts0: 0, s: 10, u: 0, h: 0 },
        [0, 0, 1],
        [1, 0, 0],
        0.5,
        'handprint',
        'ochre',
        false,
        0,
        0,
      ),
    ).toThrow(RangeError);
    expect(() =>
      log.applyStamp(
        { ts0: 0, s: 10, u: 0, h: 0 },
        [0, 0, 1],
        [1, 0, 0],
        0.5,
        'not-a-stamp' as never,
        'ochre',
        false,
        0,
        C,
      ),
    ).toThrow(RangeError);

    // NaN maxCount returns [] instead of returning all records.
    expect(log.queryNearby(ring, { ts0: 0, s: 10, u: 0, h: 0 }, 50, Number.NaN, 0)).toEqual([]);

    // NaN tick cannot bypass placement cooldown.
    expect(
      validateMarkingPlacement(
        log,
        {
          pos: { ts0: 0, s: 10, u: 0, h: 0 },
          normal: [0, 0, 1],
          tangent: [1, 0, 0],
          stampId: 'handprint',
          pigment: 'ochre',
          sheltered: false,
        },
        {
          spec: ring,
          playerPos: { ts0: 0, s: 10, u: 0, h: 0 },
          tick: Number.NaN,
          lastPlaceTick: 0,
          featureSource: null,
          spawnAnchor: null,
        },
      ),
    ).toBe('cooldown');
  });

  it('guards MAX_SAFE_INTEGER seq saturation, null/malformed replay ops, ring-detach/disable teardown, and degenerate surface circumference (#1700)', () => {
    const ring = makeRing('markings-1700');
    const C = ring.circumferenceM;
    const log = new RingMarkingLog('ring-1700');

    // 1. importSnapshot rejects MAX_SAFE_INTEGER in nextSeq, markings[].seq, and ops[].seq.
    const baseSnap = log.exportSnapshot();
    expect(
      log.importSnapshot({ ...baseSnap, nextSeq: Number.MAX_SAFE_INTEGER }, C, ring.widthM * 0.5),
    ).toBe(false);
    expect(
      log.importSnapshot(
        {
          ...baseSnap,
          nextSeq: 2,
          markings: [
            {
              id: 'm-max',
              pos: { ts0: 0, s: 10, u: 0, h: 0 },
              normal: [0, 0, 1],
              tangent: [1, 0, 0],
              radiusM: 0.5,
              stampId: 'handprint',
              pigment: 'ochre',
              sheltered: false,
              author: 'local',
              createdSimS: 0,
              seq: Number.MAX_SAFE_INTEGER,
            },
          ],
        },
        C,
        ring.widthM * 0.5,
      ),
    ).toBe(false);
    expect(
      log.importSnapshot(
        {
          ...baseSnap,
          nextSeq: 2,
          ops: [
            {
              kind: 'erase',
              seq: Number.MAX_SAFE_INTEGER,
              author: 'local',
              simTimeS: 0,
              id: 'm-1',
            },
          ],
        },
        C,
        ring.widthM * 0.5,
      ),
    ).toBe(false);

    // Loading nextSeq = MAX_SAFE_INTEGER - 1 allows one allocation, then throws RangeError on exhaustion.
    expect(
      log.importSnapshot(
        { ...baseSnap, nextSeq: Number.MAX_SAFE_INTEGER - 1 },
        C,
        ring.widthM * 0.5,
      ),
    ).toBe(true);
    const lastValid = log.applyStamp(
      { ts0: 0, s: 10, u: 0, h: 0 },
      [0, 0, 1],
      [1, 0, 0],
      0.5,
      'handprint',
      'ochre',
      false,
      10,
      C,
    );
    expect(lastValid.marking.seq).toBe(Number.MAX_SAFE_INTEGER - 1);
    expect(() =>
      log.applyStamp(
        { ts0: 0, s: 12, u: 0, h: 0 },
        [0, 0, 1],
        [1, 0, 0],
        0.5,
        'arrow',
        'chalk',
        false,
        11,
        C,
      ),
    ).toThrow(RangeError);
    expect(() => log.applyErase(lastValid.marking.id, 12)).toThrow(RangeError);

    // Overlong explicitId (> 64 chars) rejected cleanly so snapshot round-trips stay valid.
    const freshLog = new RingMarkingLog('ring-id-len');
    expect(() =>
      freshLog.applyStamp(
        { ts0: 0, s: 10, u: 0, h: 0 },
        [0, 0, 1],
        [1, 0, 0],
        0.5,
        'handprint',
        'ochre',
        false,
        0,
        C,
        'local',
        'x'.repeat(65),
      ),
    ).toThrow(RangeError);

    // 2. replayMarkingOps handles null/undefined/malformed ops, deterministic tie-breaking, and bad circumferenceM.
    const stampOp = {
      kind: 'stamp' as const,
      seq: 5,
      author: 'local',
      simTimeS: 10,
      id: 'm-tie',
      pos: { ts0: 0, s: 15, u: 0, h: 0 },
      normal: [0, 0, 1] as [number, number, number],
      tangent: [1, 0, 0] as [number, number, number],
      radiusM: 0.5,
      stampId: 'handprint' as const,
      pigment: 'ochre' as const,
      sheltered: false,
    };
    const eraseOp = {
      kind: 'erase' as const,
      seq: 5,
      author: 'local',
      simTimeS: 10,
      id: 'm-tie',
    };
    const keepOp = {
      ...stampOp,
      seq: 2,
      id: 'm-keep',
    };
    const badFrameOp = {
      ...stampOp,
      seq: 3,
      id: 'm-bad',
      normal: [0, 0, 0] as [number, number, number],
    };
    const replayedA = replayMarkingOps(
      'ring-replay',
      [
        null as never,
        undefined as never,
        { kind: 'bogus' } as never,
        eraseOp,
        badFrameOp,
        stampOp,
        keepOp,
      ],
      C,
    );
    const replayedB = replayMarkingOps('ring-replay', [keepOp, stampOp, eraseOp], C);
    // At equal seq=5, stamp runs before erase deterministically regardless of input order.
    expect(replayedA.list().map((m) => m.id)).toEqual(['m-keep']);
    expect(replayedB.list().map((m) => m.id)).toEqual(['m-keep']);
    expect(replayMarkingOps('ring-bad-c', [keepOp], 0).count).toBe(0);
    expect(replayMarkingOps('ring-bad-c', [keepOp], Number.NaN).count).toBe(0);

    // Non-finite featureSource pos does not falsely reject placement.
    expect(
      validateMarkingPlacement(
        freshLog,
        {
          pos: { ts0: 0, s: 10, u: 0, h: 0 },
          normal: [0, 0, 1],
          tangent: [1, 0, 0],
          stampId: 'handprint',
          pigment: 'ochre',
          sheltered: false,
        },
        {
          spec: ring,
          playerPos: { ts0: 0, s: 10, u: 0, h: 0 },
          tick: 100,
          lastPlaceTick: Number.NEGATIVE_INFINITY,
          featureSource: {
            featuresNear: () => [
              {
                kind: 'landmark',
                id: 'bad',
                pos: { ts0: Number.NaN, s: 0, u: 0, h: 0 },
                radiusM: 20,
              } as never,
            ],
          },
          spawnAnchor: null,
        },
      ),
    ).toBeNull();

    // 3. Ring detach (ring -> null -> same ring) and flag disable clear stale markings, anchor & cooldown.
    const world = makeWorld(true, ring);
    world.view.pos = { ts0: 0, s: 200, u: 0, h: 10 };
    world.tick = 50;
    setWorldMarkingSpawnAnchor(world, { ts0: 0, s: 10, u: 0, h: 10 });
    expect(
      stampWorldMarking(world, {
        pos: { ts0: 0, s: 201, u: 0, h: 10 },
        normal: [0, 0, 1],
        tangent: [1, 0, 0],
        stampId: 'handprint',
        pigment: 'ochre',
        sheltered: false,
      }).ok,
    ).toBe(true);
    expect(listWorldMarkings(world).length).toBe(1);

    // Detach ring -> tick -> re-attach SAME RingSpec object.
    world.ring = null;
    stepMarkings(world);
    world.ring = ring;
    expect(listWorldMarkings(world).length).toBe(0);
    // Cooldown & spawn anchor were cleared, so stamping at spawn pos on same tick succeeds.
    world.view.pos = { ts0: 0, s: 10, u: 0, h: 10 };
    expect(
      stampWorldMarking(world, {
        pos: { ts0: 0, s: 11, u: 0, h: 10 },
        normal: [0, 0, 1],
        tangent: [1, 0, 0],
        stampId: 'arrow',
        pigment: 'chalk',
        sheltered: false,
      }).ok,
    ).toBe(true);
    expect(listWorldMarkings(world).length).toBe(1);

    // Disable flag -> tick -> re-enable flag clears stale state.
    world.flags = new Set();
    stepMarkings(world);
    world.flags = new Set([WORLD_MARKINGS_FLAG]);
    expect(listWorldMarkings(world).length).toBe(0);

    // Degenerate ring widthM rejects importWorldMarkingSnapshot instead of bypassing halfWidthM.
    const snapBefore = exportWorldMarkingSnapshot(world);
    expect(snapBefore).not.toBeNull();
    const badWidthRing = { ...ring, widthM: Number.NaN };
    world.ring = badWidthRing;
    expect(importWorldMarkingSnapshot(world, snapBefore)).toBe(false);

    // 4. sampleMarkingSurface rejects degenerate ctx.spec.circumferenceM cleanly.
    const validCtx = ringContext(ring);
    const badCtx = { ...validCtx, spec: { ...validCtx.spec, circumferenceM: 0 } };
    expect(
      sampleMarkingSurface(badCtx, null, {
        pos: { ts0: 0, s: 10, u: 0, h: 50 },
        yaw: 0,
        pitch: -Math.PI * 0.48,
      }).hit,
    ).toBe(false);

    // 5. Prototype-safe & frozen catalog lookups + overflowing ts0 / null request / out-of-bounds op guards.
    expect(Object.isFrozen(stampMeta('handprint'))).toBe(true);
    const ochre = pigmentSpec('ochre');
    expect(Object.isFrozen(ochre)).toBe(true);
    expect(Object.isFrozen(ochre.linearRgb)).toBe(true);
    expect(Object.isFrozen(ochre.emissiveRgb)).toBe(true);
    for (const bad of ['__proto__', 'constructor', 'toString', 'not-valid']) {
      expect(() => stampMeta(bad as never)).toThrow(RangeError);
      expect(() => pigmentSpec(bad as never)).toThrow(RangeError);
    }

    expect(markingCellKey({ ts0: 1e308, s: 0, u: 0, h: 0 }, C)).toBe('0:0');
    expect(stampWorldMarking(world, null as never)).toEqual({
      ok: false,
      reason: 'invalid-stamp',
      marking: null,
      op: null,
    });
    expect(eraseWorldMarking(world, '   ')).toBeNull();
    expect(replayMarkingOps('ring-null-ops', null as never, C).count).toBe(0);

    // Overflowing spawnAnchor does not crash or silently stay active.
    world.ring = ring;
    world.tick = 500;
    world.view.pos = { ts0: 0, s: 10, u: 0, h: 10 };
    setWorldMarkingSpawnAnchor(world, { ts0: 1e308, s: 0, u: 0, h: 0 });
    expect(
      stampWorldMarking(world, {
        pos: { ts0: 0, s: 11, u: 0, h: 10 },
        normal: [0, 0, 1],
        tangent: [1, 0, 0],
        stampId: 'handprint',
        pigment: 'ochre',
        sheltered: false,
      }).ok,
    ).toBe(true);

    // Whitespace-only explicitId rejects cleanly; importSnapshot rejects arrays, whitespace IDs & out-of-bounds ops.
    expect(() =>
      log.applyStamp(
        { ts0: 0, s: 10, u: 0, h: 0 },
        [0, 0, 1],
        [1, 0, 0],
        0.5,
        'handprint',
        'ochre',
        false,
        0,
        C,
        'local',
        '   ',
      ),
    ).toThrow(RangeError);
    expect(importWorldMarkingSnapshot(world, [])).toBe(false);
    expect(
      log.importSnapshot(
        {
          ...baseSnap,
          nextSeq: 2,
          ops: [
            {
              kind: 'stamp',
              seq: 1,
              author: 'local',
              simTimeS: 0,
              id: 'm-oob',
              pos: { ts0: 0, s: 10, u: ring.widthM, h: 0 },
              normal: [0, 0, 1],
              tangent: [1, 0, 0],
              radiusM: 0.5,
              stampId: 'handprint',
              pigment: 'ochre',
              sheltered: false,
            },
          ],
        },
        C,
        ring.widthM * 0.5,
      ),
    ).toBe(false);
    expect(
      sampleMarkingSurface(validCtx, null, {
        pos: { ts0: 1e308, s: 10, u: 0, h: 50 },
        yaw: 0,
        pitch: -Math.PI * 0.48,
      }).hit,
    ).toBe(false);

    // 6. setWorldMarkingSpawnAnchor does not alias caller's pos object (#2216 review).
    const anchorInput = { ts0: 0, s: 10, u: 0, h: 10 };
    world.ring = ring;
    world.tick = 1000;
    setWorldMarkingSpawnAnchor(world, anchorInput);
    anchorInput.s = 900;
    world.view.pos = { ts0: 0, s: 11, u: 0, h: 10 };
    expect(
      stampWorldMarking(world, {
        pos: { ts0: 0, s: 12, u: 0, h: 10 },
        normal: [0, 0, 1],
        tangent: [1, 0, 0],
        stampId: 'handprint',
        pigment: 'ochre',
        sheltered: false,
      }),
    ).toMatchObject({ ok: false, reason: 'protected-zone' });

    // Replaying padded explicit IDs keeps stamp/erase consistent without stranding records (#2216 review).
    const paddedLog = replayMarkingOps(
      'ring-padded-id',
      [
        { ...stampOp, seq: 1, id: ' x' },
        { ...eraseOp, seq: 2, id: ' x' },
      ],
      C,
    );
    expect(paddedLog.count).toBe(0);
    expect(() =>
      log.applyStamp(
        { ts0: 0, s: 10, u: 0, h: 0 },
        [0, 0, 1],
        [1, 0, 0],
        0.5,
        'handprint',
        'ochre',
        false,
        0,
        C,
        'local',
        ` ${'x'.repeat(64)}`,
      ),
    ).toThrow(RangeError);
  });

  it("enforces O'Neill Option B (3L+3W) glass-bay exclusion, overflow-safe wrapping, prototype-ID rejection, throwing providers & replay cell caps", () => {
    const base = makeRing('markings-optionb');
    const oneillDefaulted: RingSpec = {
      ...base,
      ends: 'caps',
      generator: 'oneill-banded-v1',
      bands: undefined,
    };
    const oneillOptionA: RingSpec = {
      ...base,
      ends: 'caps',
      generator: 'oneill-banded-v1',
      bands: 1,
    };

    // 1. Canonical Option B band-pair normalization.
    expect(resolveMarkingOptionBBandPairs(base)).toBe(0);
    expect(resolveMarkingOptionBBandPairs(oneillOptionA)).toBe(0);
    expect(resolveMarkingOptionBBandPairs(oneillDefaulted)).toBe(3);
    expect(resolveMarkingOptionBBandPairs({ ...oneillDefaulted, bands: Number.NaN })).toBe(3);
    expect(resolveMarkingOptionBBandPairs({ ...oneillDefaulted, bands: 6 })).toBe(3);
    expect(resolveMarkingOptionBBandPairs({ ...oneillDefaulted, bands: 3 })).toBe(3);

    // 2. Glass bay (p = 0.75) vs land strip (p = 0.25) + zero-alloc land snap.
    const periodM = oneillDefaulted.circumferenceM / 3;
    const glassAbsS = periodM * 0.75;
    const landAbsS = periodM * 0.25;
    const glassPos: RingPos = {
      ts0: Math.floor(glassAbsS / TILE_BASE_M),
      s: glassAbsS - Math.floor(glassAbsS / TILE_BASE_M) * TILE_BASE_M,
      u: 0,
      h: 10,
    };
    const landPos: RingPos = {
      ts0: Math.floor(landAbsS / TILE_BASE_M),
      s: landAbsS - Math.floor(landAbsS / TILE_BASE_M) * TILE_BASE_M,
      u: 0,
      h: 10,
    };
    expect(isMarkingPosOnOptionBWindow(oneillDefaulted, glassPos)).toBe(true);
    expect(isMarkingPosOnOptionBWindow(oneillDefaulted, landPos)).toBe(false);
    expect(isMarkingPosOnOptionBWindow(oneillOptionA, glassPos)).toBe(false);

    const snapped: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
    expect(snapMarkingPosToLandStripInto(oneillDefaulted, glassPos, snapped)).toBe(true);
    expect(isMarkingPosOnOptionBWindow(oneillDefaulted, snapped)).toBe(false);
    expect(snapMarkingPosToLandStripInto(oneillDefaulted, landPos, snapped)).toBe(false);

    // 3. Rejects stamping on Option B glass bay with 0 featuresNear queries; allows land strip.
    const world = makeWorld(true, oneillDefaulted);
    let featureCalls = 0;
    setWorldMarkingsFeatureSource(world, {
      featuresNear() {
        featureCalls++;
        return [];
      },
    });
    world.view.pos = { ...glassPos };
    world.tick = 100;
    const onGlass = stampWorldMarking(world, {
      pos: glassPos,
      normal: [0, 0, 1],
      tangent: [1, 0, 0],
      stampId: 'handprint',
      pigment: 'ochre',
      sheltered: false,
    });
    expect(onGlass.ok).toBe(false);
    expect(onGlass.reason).toBe('out-of-bounds');
    expect(featureCalls).toBe(0);

    // sampleMarkingSurface also rejects hits on Option B glass skylight bays.
    const oneillCtx = ringContext(oneillDefaulted);
    const groundGlass = heightAt(oneillCtx, glassPos.ts0, glassPos.s, glassPos.u);
    expect(
      sampleMarkingSurface(oneillCtx, null, {
        pos: { ...glassPos, h: groundGlass + 2.5 },
        yaw: 0,
        pitch: -Math.PI * 0.48,
      }).hit,
    ).toBe(false);

    world.view.pos = { ...landPos };
    const onLand = stampWorldMarking(world, {
      pos: landPos,
      normal: [0, 0, 1],
      tangent: [1, 0, 0],
      stampId: 'handprint',
      pigment: 'ochre',
      sheltered: false,
    });
    expect(onLand.ok).toBe(true);
    expect(featureCalls).toBe(1);

    // 4. queryNearby filters glass-bay markings & importWorldMarkingSnapshot rejects tampered glass-bay snapshots atomically.
    const validSnap = exportWorldMarkingSnapshot(world);
    if (!validSnap) throw new Error('expected marking snapshot');
    const tamperedGlassSnap = {
      ...validSnap,
      markings: validSnap.markings.map((m) => ({ ...m, pos: glassPos })),
    };
    expect(importWorldMarkingSnapshot(world, tamperedGlassSnap)).toBe(false);
    expect(listWorldMarkings(world)).toHaveLength(1);
    expect(listWorldMarkings(world)[0]?.pos.ts0).toBe(landPos.ts0);

    const directLog = new RingMarkingLog(validSnap.ringKey);
    directLog.applyStamp(
      glassPos,
      [0, 0, 1],
      [1, 0, 0],
      0.5,
      'handprint',
      'ochre',
      false,
      100,
      oneillDefaulted.circumferenceM,
    );
    expect(directLog.queryNearby(oneillDefaulted, glassPos, 160, 64, 100)).toHaveLength(0);

    // 5. Overflow-safe wrapping on huge safe-integer ts0 across wrapMarkingAbsS, normalise & queryNearby.
    const tilesPerRing = oneillDefaulted.circumferenceM / TILE_BASE_M;
    const hugeTs0Pos: RingPos = {
      ts0: landPos.ts0 + tilesPerRing * 1_000_000,
      s: landPos.s,
      u: 0,
      h: 10,
    };
    expect(wrapMarkingAbsS(hugeTs0Pos, oneillDefaulted.circumferenceM)).toBeCloseTo(landAbsS, 3);
    const normHuge = normaliseMarkingPosSafe(hugeTs0Pos, oneillDefaulted.circumferenceM);
    expect(normHuge.ts0).toBe(landPos.ts0);
    world.view.pos = { ...hugeTs0Pos };
    expect(queryNearbyWorldMarkings(world, 160, 64)).toHaveLength(1);

    // 6. Throwing featureSource degrades safely without crashing stampWorldMarking.
    setWorldMarkingsFeatureSource(world, {
      featuresNear() {
        throw new Error('worldgen boom');
      },
    });
    world.view.pos = { ...landPos };
    world.tick = 200;
    const throwingFeatureRes = stampWorldMarking(world, {
      pos: { ...landPos, s: landPos.s + 1 },
      normal: [0, 0, 1],
      tangent: [1, 0, 0],
      stampId: 'arrow',
      pigment: 'chalk',
      sheltered: false,
    });
    expect(throwingFeatureRes.ok).toBe(true);

    // 7. Prototype IDs, array entries, null computeWeathering, and over-cell-cap replays are cleanly guarded.
    expect(computeWeathering(null, 500)).toBe(0);
    for (const protoId of ['__proto__', 'constructor', 'prototype']) {
      expect(() =>
        directLog.applyStamp(
          landPos,
          [0, 0, 1],
          [1, 0, 0],
          0.5,
          'handprint',
          'ochre',
          false,
          0,
          oneillDefaulted.circumferenceM,
          'local',
          protoId,
        ),
      ).toThrow(RangeError);
      expect(
        directLog.importSnapshot(
          {
            ...validSnap,
            markings: validSnap.markings.map((m) => ({ ...m, id: protoId })),
          },
          oneillDefaulted.circumferenceM,
        ),
      ).toBe(false);
    }
    expect(
      directLog.importSnapshot({ ...validSnap, markings: [[]] }, oneillDefaulted.circumferenceM),
    ).toBe(false);
    expect(
      directLog.importSnapshot({ ...validSnap, ops: [[]] }, oneillDefaulted.circumferenceM),
    ).toBe(false);

    // replayMarkingOps enforces MAX_MARKINGS_PER_CELL (32) so replayed snapshots remain importable.
    const overCellOps = Array.from({ length: MAX_MARKINGS_PER_CELL + 8 }, (_, idx) => ({
      kind: 'stamp' as const,
      seq: idx + 1,
      author: MARKING_AUTHOR_LOCAL,
      simTimeS: idx,
      id: `m-cell-${idx + 1}`,
      pos: { ts0: 0, s: 10 + (idx % 4) * 0.1, u: 0, h: 10 },
      normal: [0, 0, 1] as const,
      tangent: [1, 0, 0] as const,
      radiusM: 0.5,
      stampId: 'handprint' as const,
      pigment: 'ochre' as const,
      sheltered: false,
    }));
    const replayedCapped = replayMarkingOps('ring-cap-test', overCellOps, base.circumferenceM);
    expect(replayedCapped.count).toBe(MAX_MARKINGS_PER_CELL);
    const verifyImportLog = new RingMarkingLog('ring-cap-test');
    expect(
      verifyImportLog.importSnapshot(replayedCapped.exportSnapshot(), base.circumferenceM),
    ).toBe(true);
  });
});
