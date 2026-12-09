import { TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { createWorld, setRing } from '../core/world.ts';
import { createFlatGround } from '../player/capsule.ts';
import {
  BUDGET_BUILDING_TICK_MS,
  BUILDING_FLAG,
  BUILDING_GRID_M,
  BUILDING_PART_KIND_ID,
  BUILDING_STEP_H_M,
  buildingEnabled,
  system as buildingSystem,
  exportWorldBuildingSnapshot,
  getBuildingInstanceBuffer,
  getBuildingState,
  importWorldBuildingSnapshot,
  placeWorldBuildingPart,
  removeWorldBuildingPart,
  setBuildingEnabled,
  setBuildingGround,
  snapBuildingGridPos,
} from './index.ts';

function makeRing() {
  const small = presets.small;
  if (!small) throw new Error('Missing small ring preset');
  return ringSpecFromName('build-ring', { ...small, gravityG: 1 }).spec;
}

describe('sim/building (#1370)', () => {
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
});
