// Tests for `?flags=topopolis-sim` (`order: 54`), verifying dormant zero-cost guard,
// frame-sliced macro biosphere stepping, 96-slot SoA local entities within 600 m,
// alternating counter-flow current advection, EcologyGrid stress coupling, and <0.5 ms budget.
import { floorMod } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { createWorld } from '../core/world.ts';
import { getEcologyGrid, stepEcologySim } from '../ecology/state.ts';
import {
  getTopopolisLocalEntities,
  getTopopolisSimSnapshot,
  jumpTopopolisSimYears,
  resetTopopolisSim,
  setTopopolisSimControls,
  setTopopolisSimScenario,
  stepTopopolisSim,
  TOPOPOLIS_SIM_LOCAL_RADIUS_M,
  TOPOPOLIS_SIM_MAX_LOCAL_ENTITIES,
  topopolisLocalEntityKindLabel,
  topopolisSimEnabled,
} from './public.ts';
import { system as topopolisSystem } from './system.ts';

function makeTopopolisWorld(flags: readonly string[] = ['topopolis-sim']) {
  const world = createWorld(flags);
  const spec = {
    ...ringSpecFromName('topo-sim-test', cylinderPresets.islandThree).spec,
    generator: 'topopolis-v1' as const,
  };
  world.ring = spec;
  world.view.pos = { ts0: 2, s: 12, u: 0, h: 12 };
  return world;
}

describe('topopolis-sim runtime system (order: 54)', () => {
  it('stays completely dormant (0.000 ms, null snapshot) when flag is off or ring is open-ring', () => {
    const noFlag = makeTopopolisWorld([]);
    expect(topopolisSimEnabled(noFlag)).toBe(false);
    topopolisSystem.tick(noFlag, 1 / 60);
    expect(getTopopolisSimSnapshot(noFlag)).toBeNull();
    expect(getTopopolisLocalEntities(noFlag)).toBeNull();

    const openRing = createWorld(['topopolis-sim']);
    openRing.ring = ringSpecFromName('open-ring-sim', presets.small).spec;
    expect(topopolisSimEnabled(openRing)).toBe(false);
    topopolisSystem.tick(openRing, 1 / 60);
    expect(getTopopolisSimSnapshot(openRing)).toBeNull();
    expect(getTopopolisLocalEntities(openRing)).toBeNull();
  });

  it('steps frame-sliced macro biosphere & populates 96-slot SoA within 600 m with counter-flow advection', () => {
    const world = makeTopopolisWorld(['topopolis-sim']);
    expect(topopolisSimEnabled(world)).toBe(true);
    expect(topopolisSystem.name).toBe('topopolis-sim');
    expect(topopolisSystem.order).toBe(54);

    // Advance simulated clock so frame-sliced macro hours accumulate.
    for (let t = 0; t < 24; t++) {
      world.clock.timeS += 30;
      topopolisSystem.tick(world, 1 / 60);
    }

    const snap = getTopopolisSimSnapshot(world);
    const local = getTopopolisLocalEntities(world);
    expect(snap).not.toBeNull();
    expect(local).not.toBeNull();
    if (!snap || !local) return;

    expect(snap.state.stepCount).toBeGreaterThan(0);
    expect(local.capacity).toBe(TOPOPOLIS_SIM_MAX_LOCAL_ENTITIES);
    expect(local.count).toBeGreaterThan(20);

    const circumferenceM = world.ring?.circumferenceM ?? 1;
    let catamaranEvenDeltaU = 0;
    let catamaranOddDeltaU = 0;
    const beforeU = new Float32Array(local.uM);
    topopolisSystem.tick(world, 0.5);
    for (let i = 0; i < local.capacity; i++) {
      const ds =
        floorMod((local.sM[i] ?? 0) - local.originAbsSM + circumferenceM * 0.5, circumferenceM) -
        circumferenceM * 0.5;
      const du = (local.uM[i] ?? 0) - local.originUM;
      expect(Math.hypot(ds, du)).toBeLessThanOrEqual(TOPOPOLIS_SIM_LOCAL_RADIUS_M + 1);

      const label = topopolisLocalEntityKindLabel(local.kind[i] ?? 6);
      if (label === 'catamaran' || label === 'paddle-barge') {
        const lane = local.lane[i] ?? 0;
        const delta = (local.uM[i] ?? 0) - (beforeU[i] ?? 0);
        if (lane % 2 === 0 && catamaranEvenDeltaU === 0) catamaranEvenDeltaU = delta;
        if (lane % 2 === 1 && catamaranOddDeltaU === 0) catamaranOddDeltaU = delta;
      }
    }
    expect(catamaranEvenDeltaU).toBeGreaterThan(0);
    expect(catamaranOddDeltaU).toBeLessThan(0);

    // Scenario, controls & time jump helpers mutate the runtime cleanly.
    expect(setTopopolisSimScenario(world, 'impeller-outage')).toBe(true);
    expect(setTopopolisSimControls(world, { governorStrictness: 0.9 })).toBe(true);
    expect(jumpTopopolisSimYears(world, 2)).toBe(true);
    const afterJump = getTopopolisSimSnapshot(world);
    expect(afterJump?.summary.activeScenario).toBe('impeller-outage');
    expect(afterJump?.summary.simYears).toBeGreaterThanOrEqual(2);

    resetTopopolisSim(world);
  });

  it('couples topopolis stress cleanly into @arcward/sim EcologyGrid when ecology flag is enabled', () => {
    const world = makeTopopolisWorld(['topopolis-sim', 'ecology']);
    setTopopolisSimScenario(world, 'impeller-outage');
    jumpTopopolisSimYears(world, 2);

    for (let i = 0; i < 8; i++) {
      world.clock.timeS += 10;
      stepEcologySim(world);
      stepTopopolisSim(world, 1 / 60);
    }

    const grid = getEcologyGrid(world);
    const snap = getTopopolisSimSnapshot(world);
    expect(grid).not.toBeNull();
    expect(snap?.ecologyCoupledDrops ?? 0).toBeGreaterThan(0);
  });

  it('meets < 0.5 ms per tick CPU budget via @arcward/perfkit measureBudget', async () => {
    const world = makeTopopolisWorld(['topopolis-sim']);
    stepTopopolisSim(world, 1 / 60);
    const budget = await measureBudget(
      () => {
        for (let i = 0; i < 60; i++) {
          world.clock.timeS += 1;
          stepTopopolisSim(world, 1 / 60);
        }
      },
      { rounds: 5, warmups: 2 },
    );
    const perTickNormalisedMs = budget.normalisedMs / 60;
    console.info(
      `[sim-topopolis] stepTopopolisSim=${perTickNormalisedMs.toFixed(4)} ms/tick (raw=${(budget.ms / 60).toFixed(4)} ms, factor=${budget.runnerFactor.toFixed(2)}, budget 0.5 ms)`,
    );
    expect(perTickNormalisedMs).toBeLessThan(0.5);
  });
});
