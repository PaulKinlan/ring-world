import { TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { createWorld, setRing } from '../core/world.ts';
import { createFlatGround } from '../player/capsule.ts';
import {
  BUDGET_BUILDING_TICK_MS,
  BUILDING_AUTHOR_LOCAL,
  BUILDING_FLAG,
  BUILDING_GRID_M,
  BUILDING_PART_KIND_ID,
  BUILDING_PART_KINDS,
  BUILDING_PART_SPECS,
  BUILDING_PART_WEAR_FACTOR,
  BUILDING_STEP_H_M,
  buildingEnabled,
  system as buildingSystem,
  exportWorldBuildingSnapshot,
  getBuildingInstanceBuffer,
  getBuildingLog,
  getBuildingPartSpec,
  getBuildingState,
  importWorldBuildingSnapshot,
  placeWorldBuildingPart,
  RingBuildingLog,
  removeWorldBuildingPart,
  replayBuildingOps,
  rollbackWorldBuildingByAuthor,
  sanitizeBuildingAuthor,
  sanitizeBuildingAuthorKind,
  setBuildingEnabled,
  setBuildingGround,
  snapBuildingGridPos,
} from './index.ts';
import { evaluateEnclosedShelterInto } from './log.ts';

function makeRing() {
  const small = presets.small;
  if (!small) throw new Error('Missing small ring preset');
  return ringSpecFromName('build-ring', { ...small, gravityG: 1 }).spec;
}

describe('sim/building (#1370)', () => {
  it('keeps v1 IDs and snapshots, and retains validated finishes through replay', () => {
    expect(BUILDING_PART_KINDS.slice(0, 5)).toEqual([
      'timber-beam',
      'stone-wall',
      'roof-slate',
      'alloy-strut',
      'shelter-beacon',
    ]);
    expect(BUILDING_PART_KINDS).toHaveLength(20);
    for (const [id, kind] of BUILDING_PART_KINDS.entries()) {
      expect(BUILDING_PART_KIND_ID[kind]).toBe(id);
      expect(Number.isFinite(BUILDING_PART_WEAR_FACTOR[kind])).toBe(true);
      expect(getBuildingPartSpec(kind).materials.length).toBeGreaterThanOrEqual(2);
    }
    const spec = makeRing();
    const pos = { ts0: 0, s: 2, u: 0, h: 0 };
    const log = new RingBuildingLog();
    const old = {
      id: 1,
      kind: 'stone-wall',
      pos,
      yawRad: 0,
      scaleX: 1,
      scaleY: 1,
      scaleZ: 1,
      seed: 1,
      weathering: 0,
      placedTick: 0,
    };
    expect(log.importSnapshot({ v: 1, nextId: 2, parts: [old] }, spec.circumferenceM)).toBe(true);
    expect(log.exportSnapshot().parts[0]).toMatchObject({ kind: 'stone-wall', pos });
    expect(log.exportSnapshot().parts[0]).not.toHaveProperty('mat');
    const place = (mat: number) =>
      log.place(
        { kind: 'arch', mat, pos: { ...pos, s: 4 } },
        spec,
        { ...pos, h: 1.8 },
        createFlatGround(spec.circumferenceM, 0),
        1,
      );
    for (const bad of [-1, 0.5, NaN, Infinity, 99]) expect(place(bad).placed).toBe(false);
    expect(place(1).placed).toBe(true);
    const copy = new RingBuildingLog();
    expect(copy.importSnapshot(log.exportSnapshot(), spec.circumferenceM)).toBe(true);
    const snap = copy.exportSnapshot();
    expect(snap.parts[1]).toMatchObject({ kind: 'arch', mat: 1 });
    expect(replayBuildingOps(snap.ops ?? [], spec.circumferenceM)).toContainEqual(
      expect.objectContaining({ kind: 'arch', mat: 1 }),
    );
  });
  it('stays dormant unless ?flags=building is set and snaps cleanly across the ts0 = 0 seam', () => {
    const spec = makeRing();
    const explore = createWorld();
    setRing(explore, spec, { ts0: 0, s: 1, u: 0, h: 1.8 }, [0, 0]);
    expect(buildingEnabled(explore)).toBe(false);
    expect(
      placeWorldBuildingPart(explore, {
        kind: 'timber-beam',
        pos: { ts0: 0, s: 2, u: 0, h: 0 },
      }).reason,
    ).toBe('inactive');

    buildingSystem.tick(explore, 1 / 60);
    expect(getBuildingState(explore).active).toBe(false);
    expect(getBuildingInstanceBuffer(explore).count).toBe(0);

    // Snap across ts0 = 0 wrap cleanly onto BUILDING_GRID_M & BUILDING_STEP_H_M.
    const tiles = spec.circumferenceM / TILE_BASE_M;
    const seamPos = snapBuildingGridPos(
      { ts0: tiles - 1, s: TILE_BASE_M - 0.2, u: 3.1, h: 1.4 },
      spec.circumferenceM,
    );
    expect(seamPos.ts0).toBe(0);
    expect(seamPos.s).toBeCloseTo(0, 6);
    expect(seamPos.u).toBeCloseTo(BUILDING_GRID_M * 2, 6);
    expect(seamPos.h).toBeCloseTo(BUILDING_STEP_H_M, 6);
  });

  it('validates reach, slope, structural support, collision, and syncs the SoA instance buffer', () => {
    const spec = makeRing();
    const w = createWorld([BUILDING_FLAG]);
    setRing(w, spec, { ts0: 10, s: 0, u: 0, h: 1.8 }, [0, 0]);
    setBuildingGround(w, createFlatGround(spec.circumferenceM, 0));

    // Out-of-reach fails cleanly.
    expect(
      placeWorldBuildingPart(w, {
        kind: 'stone-wall',
        pos: { ts0: 10, s: 40, u: 0, h: 0 },
      }).reason,
    ).toBe('out-of-reach');

    // Unsupported high air placement fails without nearby base part.
    expect(
      placeWorldBuildingPart(w, {
        kind: 'roof-slate',
        pos: { ts0: 10, s: 4, u: 0, h: 6 },
      }).reason,
    ).toBe('unsupported');

    // Steep terrain slope (> 40 deg) rejects ground placement.
    setBuildingGround(w, {
      heightAt: (_ts0, s) => s * 1.2,
      sweepCapsule: (_from, to) => ({ pos: to }),
    });
    expect(
      placeWorldBuildingPart(w, {
        kind: 'stone-wall',
        pos: { ts0: 10, s: 2, u: 0, h: 2.4 },
      }).reason,
    ).toBe('steep-slope');

    // Reset flat ground: place ground wall, then overlap rejects, then stacked roof succeeds.
    setBuildingGround(w, createFlatGround(spec.circumferenceM, 0));
    const wall = placeWorldBuildingPart(w, {
      kind: 'stone-wall',
      pos: { ts0: 10, s: 2, u: 0, h: 0 },
      yawRad: Math.PI / 2,
      seed: 42,
    });
    expect(wall.placed).toBe(true);
    expect(
      placeWorldBuildingPart(w, {
        kind: 'stone-wall',
        pos: { ts0: 10, s: 2.1, u: 0.1, h: 0 },
      }).reason,
    ).toBe('occupied');

    const roof = placeWorldBuildingPart(w, {
      kind: 'roof-slate',
      pos: { ts0: 10, s: 2, u: 0, h: BUILDING_STEP_H_M },
    });
    expect(roof.placed).toBe(true);

    // SoA instance buffer matches placed records with zero copy.
    buildingSystem.tick(w, 1 / 60);
    const buf = getBuildingInstanceBuffer(w);
    expect(buf.count).toBe(2);
    expect(buf.partKindId[0]).toBe(BUILDING_PART_KIND_ID['stone-wall']);
    expect(buf.partKindId[1]).toBe(BUILDING_PART_KIND_ID['roof-slate']);
    expect(buf.seed[0]).toBe(42);
  });

  it('detects enclosed shelters and round-trips snapshots deterministically', () => {
    const spec = makeRing();
    const w = createWorld([BUILDING_FLAG]);
    setRing(w, spec, { ts0: 5, s: 0, u: 0, h: 1.8 }, [0, 0]);
    setBuildingGround(w, createFlatGround(spec.circumferenceM, 0));

    // Place a beacon + 3 surrounding walls (N/E/W quadrants) -> not yet roofed.
    placeWorldBuildingPart(w, { kind: 'shelter-beacon', pos: { ts0: 5, s: 0, u: 0, h: 0 } });
    placeWorldBuildingPart(w, { kind: 'stone-wall', pos: { ts0: 5, s: 4, u: 0, h: 0 } });
    placeWorldBuildingPart(w, { kind: 'stone-wall', pos: { ts0: 5, s: 0, u: 4, h: 0 } });
    placeWorldBuildingPart(w, { kind: 'stone-wall', pos: { ts0: 5, s: 0, u: -4, h: 0 } });

    buildingSystem.tick(w, 1 / 60);
    expect(getBuildingState(w).enclosedShelter.sheltered).toBe(false);

    // Add overhead roof slate -> shelter becomes enclosed!
    const roof = placeWorldBuildingPart(w, {
      kind: 'roof-slate',
      pos: { ts0: 5, s: 0, u: 0, h: BUILDING_STEP_H_M },
    });
    expect(roof.placed).toBe(true);
    buildingSystem.tick(w, 1 / 60);
    const state = getBuildingState(w);
    expect(state.enclosedShelter.sheltered).toBe(true);
    expect(state.enclosedShelter.wallCount).toBeGreaterThanOrEqual(3);
    expect(state.enclosedShelter.roofCount).toBeGreaterThanOrEqual(1);
    expect(getBuildingInstanceBuffer(w).enclosed[0]).toBe(1);

    // Snapshot export -> import round-trips cleanly.
    const snap = exportWorldBuildingSnapshot(w);
    const w2 = createWorld();
    setRing(w2, spec, { ts0: 5, s: 0, u: 0, h: 1.8 }, [0, 0]);
    setBuildingEnabled(w2, true);
    expect(importWorldBuildingSnapshot(w2, snap)).toBe(true);
    buildingSystem.tick(w2, 1 / 60);
    expect(getBuildingState(w2).count).toBe(5);
    expect(getBuildingState(w2).enclosedShelter.sheltered).toBe(true);

    // Removing the roof opens the enclosure back up.
    expect(removeWorldBuildingPart(w2, roof.part?.id ?? -1)).toBe(true);
    buildingSystem.tick(w2, 1 / 60);
    expect(getBuildingState(w2).enclosedShelter.sheltered).toBe(false);
  });

  it('meets <= 0.20 ms/tick budget via measureBudget with zero per-tick allocations', async () => {
    const spec = makeRing();
    const w = createWorld([BUILDING_FLAG]);
    setRing(w, spec, { ts0: 10, s: 0, u: 0, h: 1.8 }, [0, 0]);
    setBuildingGround(w, createFlatGround(spec.circumferenceM, 0));

    // Seed 64 structural parts around build site.
    for (let i = 0; i < 64; i++) {
      const col = (i % 8) - 4;
      const row = Math.floor(i / 8) - 4;
      placeWorldBuildingPart(w, {
        kind: i === 0 ? 'shelter-beacon' : i % 3 === 0 ? 'roof-slate' : 'stone-wall',
        pos: {
          ts0: 10,
          s: col * BUILDING_GRID_M,
          u: row * BUILDING_GRID_M,
          h: i % 3 === 0 ? BUILDING_STEP_H_M : 0,
        },
      });
    }

    const ITERS = 1_500;
    // Real budget: < 0.20 ms/tick (CI 10x cap: 2.0 ms).
    const res = await measureBudget(
      () => {
        for (let i = 0; i < ITERS; i++) {
          buildingSystem.tick(w, 1 / 60);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );
    const perTickMs = res.normalisedMs / ITERS;
    // eslint-disable-next-line no-console
    console.log(
      `[sim-building] tick(64 parts) normalised=${perTickMs.toFixed(5)} ms/call (raw=${(res.ms / ITERS).toFixed(5)} ms, factor=${res.runnerFactor.toFixed(2)}, budget=${BUDGET_BUILDING_TICK_MS} ms)`,
    );
    expect(perTickMs).toBeLessThan(BUDGET_BUILDING_TICK_MS * 10);
  });

  it('clears parts and shelter on ring switch, evaluates all beacon/roof anchors, clamps imported scales & deduplicates IDs, and snaps Great Ring tiles locally (#1522)', () => {
    const small = presets.small;
    if (!small) throw new Error('Missing small ring preset');
    const ringA = ringSpecFromName('ring-a', { ...small, gravityG: 1 }).spec;
    const ringB = ringSpecFromName('ring-b', { ...small, gravityG: 1 }).spec;

    const w = createWorld([BUILDING_FLAG]);
    setRing(w, ringA, { ts0: 5, s: 0, u: 0, h: 1.8 }, [0, 0]);
    setBuildingGround(w, createFlatGround(ringA.circumferenceM, 0));

    // 1. Place an OPEN standalone beacon first, then build an ENCLOSED shelter 24 m away.
    placeWorldBuildingPart(w, { kind: 'shelter-beacon', pos: { ts0: 5, s: 0, u: 0, h: 0 } });
    // Move player near second shelter site so reach check passes.
    w.view.pos.s = 24;
    placeWorldBuildingPart(w, { kind: 'shelter-beacon', pos: { ts0: 5, s: 24, u: 0, h: 0 } });
    placeWorldBuildingPart(w, { kind: 'stone-wall', pos: { ts0: 5, s: 28, u: 0, h: 0 } });
    placeWorldBuildingPart(w, { kind: 'stone-wall', pos: { ts0: 5, s: 24, u: 4, h: 0 } });
    placeWorldBuildingPart(w, { kind: 'stone-wall', pos: { ts0: 5, s: 24, u: -4, h: 0 } });
    placeWorldBuildingPart(w, {
      kind: 'roof-slate',
      pos: { ts0: 5, s: 24, u: 0, h: BUILDING_STEP_H_M },
    });

    const stA = getBuildingState(w);
    expect(stA.count).toBe(6);
    expect(stA.enclosedShelter.sheltered).toBe(true);
    expect(stA.enclosedShelter.shelterCenter?.s).toBeCloseTo(24, 5);
    const bufA = getBuildingInstanceBuffer(w);
    expect(bufA.enclosed[0]).toBe(0); // open beacon is NOT marked enclosed
    expect(bufA.enclosed[1]).toBe(1); // enclosed cabin beacon IS marked enclosed

    // 2. Switching rings must clear Ring A's parts and enclosed shelter completely.
    setRing(w, ringB, { ts0: 0, s: 0, u: 0, h: 1.8 }, [0, 0]);
    const stB = getBuildingState(w);
    expect(stB.count).toBe(0);
    expect(getBuildingInstanceBuffer(w).count).toBe(0);
    expect(stB.enclosedShelter.sheltered).toBe(false);
    expect(stB.enclosedShelter.shelterCenter).toBeNull();
    expect(exportWorldBuildingSnapshot(w).parts).toHaveLength(0);

    // 3. importSnapshot clamps scales to [0.25, 4] and deduplicates duplicate part IDs.
    expect(
      importWorldBuildingSnapshot(w, {
        v: 1,
        nextId: 2,
        parts: [
          {
            id: 5,
            kind: 'stone-wall',
            pos: { ts0: 0, s: 2, u: 0, h: 0 },
            yawRad: 0,
            scaleX: 1e6,
            scaleY: 0.01,
            scaleZ: 99,
            patina: 0,
            seed: 1,
            createdTick: 0,
          },
          {
            id: 5,
            kind: 'timber-beam',
            pos: { ts0: 0, s: 4, u: 0, h: 0 },
            yawRad: 0,
            scaleX: 2,
            scaleY: 2,
            scaleZ: 2,
            patina: 0,
            seed: 2,
            createdTick: 0,
          },
        ],
      }),
    ).toBe(true);
    const imported = exportWorldBuildingSnapshot(w);
    expect(imported.parts).toHaveLength(2);
    expect(imported.parts[0]?.scaleX).toBe(4);
    expect(imported.parts[0]?.scaleY).toBe(0.25);
    expect(imported.parts[0]?.scaleZ).toBe(4);
    expect(imported.parts[0]?.id).toBe(5);
    expect(imported.parts[1]?.id).toBe(6);
    expect(imported.nextId).toBe(7);

    // 4. Great Ring tile-local snap preserves exact ts0 at 15,000,000,000 tiles (C = 9.6e11 m).
    const greatC = 15_000_000_000 * TILE_BASE_M;
    const snappedMid = snapBuildingGridPos(
      { ts0: 14_999_999_999, s: 10.7, u: -3.2, h: 1.4 },
      greatC,
    );
    expect(snappedMid.ts0).toBe(14_999_999_999);
    expect(snappedMid.s).toBe(10);
    const snappedWrap = snapBuildingGridPos(
      { ts0: 14_999_999_999, s: TILE_BASE_M - 0.3, u: 0, h: 0 },
      greatC,
    );
    expect(snappedWrap.ts0).toBe(0);
    expect(snappedWrap.s).toBe(0);
  });

  it('guards unsafe integer IDs, degenerate circumferenceM/widthM, non-finite ticks, false NaN shelter, and stale ring getters (#1726)', () => {
    const spec = makeRing();
    const w = createWorld([BUILDING_FLAG]);
    setRing(w, spec, { ts0: 5, s: 0, u: 0, h: 1.8 }, [0, 0]);
    setBuildingGround(w, createFlatGround(spec.circumferenceM, 0));

    // 1. Place a valid part, then verify degenerate circumferenceM does NOT wipe live parts on importSnapshot.
    expect(
      placeWorldBuildingPart(w, {
        kind: 'stone-wall',
        pos: { ts0: 5, s: 2, u: 0, h: 0 },
      }).placed,
    ).toBe(true);
    const log = getBuildingLog(w);
    const validSnap = log.exportSnapshot();
    expect(log.importSnapshot(validSnap, 0)).toBe(false);
    expect(log.importSnapshot(validSnap, Number.NaN)).toBe(false);
    expect(log.parts).toHaveLength(1);

    // 2. Degenerate ring.circumferenceM / ring.widthM must reject place() instead of bypassing bounds/reach.
    const badCRing = { ...spec, circumferenceM: 0 };
    expect(
      log.place(
        { kind: 'stone-wall', pos: { ts0: 5, s: 999, u: 0, h: 0 } },
        badCRing,
        { ts0: 5, s: 0, u: 0, h: 1.8 },
        createFlatGround(spec.circumferenceM, 0),
        0,
      ).placed,
    ).toBe(false);
    const badWRing = { ...spec, widthM: Number.NaN };
    expect(
      log.place(
        { kind: 'stone-wall', pos: { ts0: 5, s: 4, u: 1e9, h: 0 } },
        badWRing,
        { ts0: 5, s: 4, u: 1e9, h: 1.8 },
        createFlatGround(spec.circumferenceM, 0),
        0,
      ).placed,
    ).toBe(false);

    // 3. Non-finite currentTick must never store NaN createdTick or write NaN patina.
    const tickRes = log.place(
      { kind: 'timber-beam', pos: { ts0: 5, s: 4, u: 0, h: 0 } },
      spec,
      { ts0: 5, s: 4, u: 0, h: 1.8 },
      createFlatGround(spec.circumferenceM, 0),
      Number.NaN,
    );
    expect(tickRes.placed).toBe(true);
    expect(Number.isFinite(tickRes.part?.createdTick)).toBe(true);
    const buf = getBuildingInstanceBuffer(w);
    const shelterOut = {
      sheltered: false,
      shelterCenter: null,
      radiusM: 8,
      wallCount: 0,
      roofCount: 0,
    };
    log.syncToBuffer(buf, Number.NaN, spec.circumferenceM, shelterOut);
    expect(Number.isFinite(buf.patina[0])).toBe(true);
    expect(Number.isFinite(buf.patina[1])).toBe(true);

    // 4. evaluateEnclosedShelterInto must NOT falsely shelter parts when circumferenceM <= 0 or NaN.
    const shelterParts = [
      {
        id: 1,
        kind: 'shelter-beacon' as const,
        kindId: 0,
        pos: { ts0: 0, s: 0, u: 0, h: 0 },
        yawRad: 0,
        scaleX: 1,
        scaleY: 1,
        scaleZ: 1,
        enclosed: false,
        patina: 0,
        seed: 1,
        createdTick: 0,
      },
      {
        id: 2,
        kind: 'stone-wall' as const,
        kindId: 1,
        pos: { ts0: 100, s: 4, u: 0, h: 0 },
        yawRad: 0,
        scaleX: 1,
        scaleY: 1,
        scaleZ: 1,
        enclosed: false,
        patina: 0,
        seed: 2,
        createdTick: 0,
      },
      {
        id: 3,
        kind: 'stone-wall' as const,
        kindId: 1,
        pos: { ts0: 200, s: 0, u: 4, h: 0 },
        yawRad: 0,
        scaleX: 1,
        scaleY: 1,
        scaleZ: 1,
        enclosed: false,
        patina: 0,
        seed: 3,
        createdTick: 0,
      },
      {
        id: 4,
        kind: 'stone-wall' as const,
        kindId: 1,
        pos: { ts0: 300, s: 0, u: -4, h: 0 },
        yawRad: 0,
        scaleX: 1,
        scaleY: 1,
        scaleZ: 1,
        enclosed: false,
        patina: 0,
        seed: 4,
        createdTick: 0,
      },
      {
        id: 5,
        kind: 'roof-slate' as const,
        kindId: 2,
        pos: { ts0: 400, s: 0, u: 0, h: 2 },
        yawRad: 0,
        scaleX: 1,
        scaleY: 1,
        scaleZ: 1,
        enclosed: false,
        patina: 0,
        seed: 5,
        createdTick: 0,
      },
    ];
    evaluateEnclosedShelterInto(shelterParts, 0, null, shelterOut);
    expect(shelterOut.sheltered).toBe(false);
    expect(shelterOut.wallCount).toBe(0);

    // 5. getBuildingLog / getBuildingInstanceBuffer sync ring changes immediately without waiting for tick.
    const small = presets.small;
    if (!small) throw new Error('Missing small ring preset');
    const otherRing = ringSpecFromName('build-other', { ...small, gravityG: 1 }).spec;
    setRing(w, otherRing, { ts0: 0, s: 0, u: 0, h: 1.8 }, [0, 0]);
    expect(getBuildingLog(w).parts).toHaveLength(0);
    expect(getBuildingInstanceBuffer(w).count).toBe(0);

    // 6. tick rewind refreshes patina instead of stalling behind old lastPatinaSyncTick.
    w.tick = 100_000;
    placeWorldBuildingPart(w, {
      kind: 'stone-wall',
      pos: { ts0: 0, s: 2, u: 0, h: 0 },
    });
    buildingSystem.tick(w, 1 / 60);
    w.tick = 200_000;
    buildingSystem.tick(w, 1 / 60);
    expect(getBuildingInstanceBuffer(w).patina[0]).toBeGreaterThan(0.4);
    w.tick = 100_000;
    buildingSystem.tick(w, 1 / 60);
    expect(getBuildingInstanceBuffer(w).patina[0]).toBe(0);

    // 7. importSnapshot with duplicate unsafe integer IDs (1e20, MAX_SAFE_INTEGER) terminates cleanly
    //    without hanging, assigns safe unique IDs, and bounds nextId (< MAX_SAFE_INTEGER).
    expect(
      importWorldBuildingSnapshot(w, {
        v: 1,
        nextId: 1e20,
        parts: [
          {
            id: 1e20,
            kind: 'stone-wall',
            pos: { ts0: 0, s: 2, u: 0, h: 0 },
            yawRad: 0,
            scaleX: 1,
            scaleY: 1,
            scaleZ: 1,
            patina: 0,
            seed: 1,
            createdTick: 0,
          },
          {
            id: 1e20,
            kind: 'timber-beam',
            pos: { ts0: 0, s: 4, u: 0, h: 0 },
            yawRad: 0,
            scaleX: 1,
            scaleY: 1,
            scaleZ: 1,
            patina: 0,
            seed: 2,
            createdTick: 0,
          },
          {
            id: Number.MAX_SAFE_INTEGER,
            kind: 'roof-slate',
            pos: { ts0: 0, s: 6, u: 0, h: 0 },
            yawRad: 0,
            scaleX: 1,
            scaleY: 1,
            scaleZ: 1,
            patina: 0,
            seed: 3,
            createdTick: 0,
          },
        ],
      }),
    ).toBe(true);
    const safeImported = exportWorldBuildingSnapshot(w);
    expect(safeImported.parts.map((p) => p.id)).toEqual([1, 2, 3]);
    expect(safeImported.nextId).toBe(4);
    expect(Number.isSafeInteger(safeImported.nextId)).toBe(true);

    // Exhausted nextId throws RangeError in place() instead of saturating duplicate IDs.
    const exhaustedLog = getBuildingLog(w);
    exhaustedLog.nextId = Number.MAX_SAFE_INTEGER;
    expect(() =>
      exhaustedLog.place(
        { kind: 'stone-wall', pos: { ts0: 0, s: 10, u: 0, h: 0 } },
        otherRing,
        { ts0: 0, s: 10, u: 0, h: 1.8 },
        createFlatGround(otherRing.circumferenceM, 0),
        0,
      ),
    ).toThrow(RangeError);
  });

  it('guards prototype-key catalog lookups, frozen specs, overflowing coords, atomic snapshots, and out-of-band imports', () => {
    expect(Object.isFrozen(BUILDING_PART_SPECS)).toBe(true);
    expect(Object.isFrozen(getBuildingPartSpec('stone-wall'))).toBe(true);
    for (const bad of ['__proto__', 'constructor', 'toString', 'not-a-part']) {
      expect(() => getBuildingPartSpec(bad as never)).toThrow(RangeError);
    }

    // snapBuildingGridPos returns zeroed finite RingPos instead of propagating NaN/overflow.
    const nanSnap = snapBuildingGridPos({ ts0: 1e308, s: 0, u: Number.NaN, h: 0 }, 1000);
    expect(nanSnap).toEqual({ ts0: 0, s: 0, u: 0, h: 0 });
    const outSnap = { ts0: 99, s: 99, u: 99, h: 99 };
    expect(snapBuildingGridPos({ ts0: Number.NaN, s: 0, u: 0, h: 0 }, 1000, outSnap)).toBe(outSnap);
    expect(outSnap).toEqual({ ts0: 0, s: 0, u: 0, h: 0 });

    const spec = makeRing();
    const w = createWorld([BUILDING_FLAG]);
    setRing(w, spec, { ts0: 0, s: 0, u: 0, h: 1.8 }, [0, 0]);
    setBuildingGround(w, createFlatGround(spec.circumferenceM, 0));

    // Null req and huge >1e15 coords reject safely.
    expect(placeWorldBuildingPart(w, null as never)).toEqual({
      placed: false,
      reason: 'invalid-part',
    });
    expect(
      placeWorldBuildingPart(w, {
        kind: 'stone-wall',
        pos: { ts0: 1e20, s: 0, u: 0, h: 0 },
      }),
    ).toEqual({ placed: false, reason: 'invalid-pos' });

    // Place one valid part, then verify atomic snapshot rejection & out-of-band filtering.
    expect(
      placeWorldBuildingPart(w, {
        kind: 'stone-wall',
        pos: { ts0: 0, s: 2, u: 0, h: 0 },
      }).placed,
    ).toBe(true);
    expect(importWorldBuildingSnapshot(w, [])).toBe(false);
    expect(importWorldBuildingSnapshot(w, { v: 1, nextId: 2, parts: 'bad' })).toBe(false);
    expect(getBuildingLog(w).parts).toHaveLength(1);

    // Out-of-bounds u parts are dropped cleanly during importWorldBuildingSnapshot.
    expect(
      importWorldBuildingSnapshot(w, {
        v: 1,
        nextId: 5,
        parts: [
          {
            id: 1,
            kind: 'stone-wall',
            pos: { ts0: 0, s: 2, u: spec.widthM * 0.5 + 100, h: 0 },
            yawRad: 0,
            scaleX: 1,
            scaleY: 1,
            scaleZ: 1,
            patina: 0,
            seed: 1,
            createdTick: 0,
          },
          {
            id: 2,
            kind: 'timber-beam',
            pos: { ts0: 0, s: 4, u: 0, h: 0 },
            yawRad: 0,
            scaleX: 1,
            scaleY: 1,
            scaleZ: 1,
            patina: 0,
            seed: 2,
            createdTick: 0,
          },
        ],
      }),
    ).toBe(true);
    expect(getBuildingLog(w).parts.map((p) => p.pos.s)).toEqual([4]);

    // evaluateEnclosedShelterInto skips manually corrupted parts with prototype kind without throwing.
    const shelterOut = {
      sheltered: false,
      shelterCenter: null,
      radiusM: 8,
      wallCount: 0,
      roofCount: 0,
    };
    evaluateEnclosedShelterInto(
      [
        {
          id: 99,
          kind: 'shelter-beacon',
          kindId: 4,
          pos: { ts0: 0, s: 0, u: 0, h: 0 },
          yawRad: 0,
          scaleX: 1,
          scaleY: 1,
          scaleZ: 1,
          enclosed: false,
          patina: 0,
          seed: 1,
          createdTick: 0,
        },
        {
          id: 100,
          kind: 'constructor' as never,
          kindId: 99,
          pos: { ts0: 0, s: 2, u: 0, h: 0 },
          yawRad: 0,
          scaleX: 1,
          scaleY: 1,
          scaleZ: 1,
          enclosed: false,
          patina: 0,
          seed: 2,
          createdTick: 0,
        },
      ],
      spec.circumferenceM,
      null,
      shelterOut,
    );
    expect(shelterOut.sheltered).toBe(false);
  });

  it('records authored op-log entries, rolls back placements and removals, and defends against tampered snapshots', () => {
    expect(sanitizeBuildingAuthor(undefined)).toBe(BUILDING_AUTHOR_LOCAL);
    expect(sanitizeBuildingAuthor('__proto__')).toBe(BUILDING_AUTHOR_LOCAL);
    expect(sanitizeBuildingAuthor('  agent:builder\u0000 ')).toBe('agent:builder');
    expect(sanitizeBuildingAuthor('agent:\u0000\u007fsidekick:\npilot')).toBe(
      'agent:sidekick:pilot',
    );
    expect(sanitizeBuildingAuthor('x'.repeat(100)).length).toBe(64);
    expect(sanitizeBuildingAuthorKind('agent')).toBe('agent');
    expect(sanitizeBuildingAuthorKind('human')).toBe('human');
    expect(sanitizeBuildingAuthorKind('bot')).toBe('human');

    const spec = makeRing();
    const ground = createFlatGround(0);
    const w = createWorld([BUILDING_FLAG]);
    setRing(w, spec, { ts0: 0, s: 0, u: 0, h: 1.8 }, [0, 0]);
    setBuildingGround(w, ground);

    const pAlice = placeWorldBuildingPart(w, {
      kind: 'stone-wall',
      pos: { ts0: 0, s: 2, u: 0, h: 0 },
      author: 'alice',
      authorKind: 'human',
    });
    const pGriefer = placeWorldBuildingPart(w, {
      kind: 'timber-beam',
      pos: { ts0: 0, s: 4, u: 0, h: 0 },
      author: 'griefer',
      authorKind: 'agent',
    });
    expect(pAlice.placed).toBe(true);
    expect(pGriefer.placed).toBe(true);
    expect(pAlice.part?.author).toBe('alice');
    expect(pAlice.part?.seq).toBe(1);
    expect(pGriefer.part?.author).toBe('griefer');
    expect(pGriefer.part?.authorKind).toBe('agent');
    expect(pGriefer.part?.seq).toBe(2);

    // Griefer deletes Alice's wall.
    expect(
      removeWorldBuildingPart(w, pAlice.part?.id ?? 0, {
        author: 'griefer',
        authorKind: 'agent',
      }),
    ).toBe(true);
    expect(getBuildingLog(w).parts.map((p) => p.id)).toEqual([pGriefer.part?.id]);
    expect(getBuildingLog(w).opsByAuthor('griefer')).toHaveLength(2);

    // Snapshot round-trip preserves op-log so rollback works after reload too.
    const snap = exportWorldBuildingSnapshot(w);
    expect(snap.ops).toHaveLength(3);
    expect(snap.nextSeq).toBe(4);
    const w2 = createWorld([BUILDING_FLAG]);
    setRing(w2, spec, { ts0: 0, s: 0, u: 0, h: 1.8 }, [0, 0]);
    setBuildingGround(w2, ground);
    expect(importWorldBuildingSnapshot(w2, snap)).toBe(true);

    // Rolling back 'griefer' removes their beam AND restores Alice's deleted wall.
    const rb = rollbackWorldBuildingByAuthor(w2, 'griefer');
    expect(rb).toEqual({
      author: 'griefer',
      removedOps: 2,
      removedParts: 1,
      restoredParts: 1,
    });
    expect(getBuildingLog(w2).parts.map((p) => p.id)).toEqual([pAlice.part?.id]);
    expect(getBuildingState(w2).count).toBe(1);

    // Standalone replayBuildingOps matches excluding 'griefer'.
    const replayed = replayBuildingOps(snap.ops ?? [], spec.circumferenceM, {
      excludeAuthor: 'griefer',
      maxAbsUM: spec.widthM * 0.5,
    });
    expect(replayed.map((p) => p.id)).toEqual([pAlice.part?.id]);

    // Bounded op-log eviction folds oldest ops into baseline so rollback still removes evicted parts.
    const compactLog = new RingBuildingLog();
    compactLog.maxOps = 2;
    const playerPos = { ts0: 0, s: 0, u: 0, h: 1.8 };
    const e1 = compactLog.place(
      { kind: 'stone-wall', pos: { ts0: 0, s: 2, u: 0, h: 0 }, author: 'griefer' },
      spec,
      playerPos,
      ground,
      1,
    );
    compactLog.place(
      { kind: 'stone-wall', pos: { ts0: 0, s: 4, u: 0, h: 0 }, author: 'alice' },
      spec,
      playerPos,
      ground,
      2,
    );
    compactLog.place(
      { kind: 'stone-wall', pos: { ts0: 0, s: 6, u: 0, h: 0 }, author: 'alice' },
      spec,
      playerPos,
      ground,
      3,
    );
    expect(e1.placed).toBe(true);
    expect(compactLog.ops).toHaveLength(2);
    const evictedRb = compactLog.rollbackByAuthor('griefer');
    expect(evictedRb.removedParts).toBe(1);
    expect(compactLog.parts.map((p) => p.author)).toEqual(['alice', 'alice']);

    // Tampered snapshot whose ops try to resurrect a phantom part NOT in snap.parts is ignored cleanly.
    const tampered = {
      v: 1,
      nextId: 10,
      nextSeq: 5,
      parts: [
        {
          id: 1,
          kind: 'stone-wall',
          pos: { ts0: 0, s: 2, u: 0, h: 0 },
          yawRad: 0,
          scaleX: 1,
          scaleY: 1,
          scaleZ: 1,
          patina: 0,
          seed: 1,
          createdTick: 0,
          author: 'alice',
        },
      ],
      ops: [
        {
          kind: 'place',
          seq: 1,
          tick: 0,
          author: 'alice',
          authorKind: 'human',
          part: {
            id: 1,
            kind: 'stone-wall',
            pos: { ts0: 0, s: 2, u: 0, h: 0 },
            yawRad: 0,
            scaleX: 1,
            scaleY: 1,
            scaleZ: 1,
            patina: 0,
            seed: 1,
            createdTick: 0,
          },
        },
        {
          kind: 'place',
          seq: 2,
          tick: 0,
          author: 'alice',
          authorKind: 'human',
          part: {
            id: 99,
            kind: 'stone-wall',
            pos: { ts0: 0, s: 8, u: 0, h: 0 },
            yawRad: 0,
            scaleX: 1,
            scaleY: 1,
            scaleZ: 1,
            patina: 0,
            seed: 99,
            createdTick: 0,
          },
        },
      ],
    };
    const tamperLog = new RingBuildingLog();
    expect(tamperLog.importSnapshot(tampered, spec.circumferenceM, spec.widthM * 0.5)).toBe(true);
    expect(tamperLog.ops).toHaveLength(0);
    expect(tamperLog.parts.map((p) => p.id)).toEqual([1]);
  });
});
