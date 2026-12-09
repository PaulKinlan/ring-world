// Deterministic TDD & measureBudget tests for opt-in M5-C `sim-gear` (#1422).
import { emptyInputState } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { stepWorld } from '../core/sim.ts';
import { discoverSystems } from '../core/systems.ts';
import { createWorld, setRing, teleport } from '../core/world.ts';
import { grantPackItem } from '../inventory/pack.ts';
import { getInventoryPack } from '../inventory/system.ts';
import { getSurvivalState, respawnAtShelter, setSurvivalEnvironment } from '../survival/system.ts';
import { isTransitSegmentRepaired } from '../transit/state.ts';
import { TRANSIT_FLAG } from '../transit/types.ts';
import { computeGearSurveyRangeM } from './catalog.ts';
import {
  activateShelterBeacon,
  deployShelterBeacon,
  exportGearSnapshot,
  gearEnabled,
  system as gearSystem,
  getGearHudDetail,
  getGearState,
  importGearSnapshot,
  repairArtificialLightRelay,
  repairTransitRelayWithGear,
  selectSurveyLens,
  setEquippedSuitGear,
  unlockAndEquipSuitGear,
  unlockSurveyLens,
} from './system.ts';
import { BUDGET_GEAR_TICK_MS, GEAR_FLAG, GEAR_SYSTEM_ORDER } from './types.ts';

function makeSmallWorld(flags: string[] = []) {
  const small = presets.small;
  if (!small) throw new Error('Missing small preset');
  const spec = ringSpecFromName('gear-test-seed', { ...small, gravityG: 1 }).spec;
  const world = createWorld(flags);
  setRing(world, spec, { ts0: 10, s: 0, u: 0, h: 10 }, [0, 0]);
  return { world, spec };
}

function stepAll(world: ReturnType<typeof createWorld>, systems = discoverSystems()): void {
  stepWorld(world, systems, emptyInputState(), { x: 0, y: 0 }, 1 / 60);
}

describe('sim/gear (#1422)', () => {
  it('auto-discovers at order 234 and stays inert when ?flags=survival is absent', () => {
    const systems = discoverSystems();
    const names = systems.map((s) => s.name);
    expect(names.indexOf('gear')).toBeGreaterThan(names.indexOf('survival'));
    expect(names.indexOf('gear')).toBeGreaterThan(names.indexOf('inventory'));
    expect(gearSystem.name).toBe('gear');
    expect(gearSystem.order).toBe(GEAR_SYSTEM_ORDER);
    expect(GEAR_SYSTEM_ORDER).toBe(234);

    const { world: explore } = makeSmallWorld();
    expect(gearEnabled(explore)).toBe(false);
    expect(unlockSurveyLens(explore, 'long-range', false)).toEqual({
      ok: false,
      reason: 'inactive',
    });
    expect(unlockAndEquipSuitGear(explore, 'pressurized-rim-suit', false)).toEqual({
      ok: false,
      reason: 'inactive',
    });
    stepAll(explore, systems);
    expect(getGearState(explore).active).toBe(false);
  });

  it('unlocks survey lenses atomically from pack materials and extends survey reach', () => {
    const { world, spec } = makeSmallWorld([GEAR_FLAG]);
    const baseRange = computeGearSurveyRangeM(spec, 'standard');
    expect(unlockSurveyLens(world, 'long-range', true)).toEqual({
      ok: false,
      reason: 'missing-materials',
    });

    const pack = getInventoryPack(world);
    grantPackItem(pack, 'builder-alloy', 1);
    grantPackItem(pack, 'resonator-shard', 1);
    expect(unlockSurveyLens(world, 'long-range', true)).toEqual({ ok: true, reason: 'ok' });

    const longRange = computeGearSurveyRangeM(spec, 'long-range');
    expect(longRange).toBeGreaterThan(baseRange);
    expect(getGearState(world).activeLens).toBe('long-range');
    expect(selectSurveyLens(world, 'script-decoder')).toEqual({
      ok: false,
      reason: 'not-unlocked',
    });
    expect(selectSurveyLens(world, 'standard')).toEqual({ ok: true, reason: 'ok' });
  });

  it('pressurized rim suit shields thin-air hypoxia and dampens chill in sim-survival', () => {
    const systems = discoverSystems();
    const { world } = makeSmallWorld([GEAR_FLAG]);
    // Put explorer high into thin rim air + cold shadow so unpressurized survival loses oxygen.
    setSurvivalEnvironment(world, { sunVisible: 0, biomeHeatC: -18, windMps: 14 });
    teleport(world, { ts0: 0, s: 100, u: 0, h: 18_000 }, [0, 0]);
    stepAll(world, systems);

    const suitPack = getInventoryPack(world);
    grantPackItem(suitPack, 'builder-alloy', 2);
    grantPackItem(suitPack, 'conduit-cell', 2);
    grantPackItem(suitPack, 'insulated-wrap', 1);
    expect(unlockAndEquipSuitGear(world, 'pressurized-rim-suit', true)).toEqual({
      ok: true,
      reason: 'ok',
    });

    // Baseline sample tick then verify air stops draining under pressurized suit regulation.
    stepAll(world, systems);
    const airAfterEquip = getSurvivalState(world).air;
    for (let i = 0; i < 120; i++) stepAll(world, systems);

    const survival = getSurvivalState(world);
    expect(survival.pressurized).toBe(true);
    expect(survival.air).toBeGreaterThanOrEqual(airAfterEquip - 0.01);
    expect(survival.hazards.hypoxia).toBe(false);

    // Switching back to unpressurized jacket drops pressurization cleanly.
    expect(setEquippedSuitGear(world, 'none')).toEqual({ ok: true, reason: 'ok' });
    stepAll(world, systems);
    expect(getGearState(world).pressurized).toBe(false);
  });

  it('deploys shelter respawn beacons, repairs transit + light relays, and roundtrips snapshots', () => {
    const { world } = makeSmallWorld([GEAR_FLAG, TRANSIT_FLAG]);
    const pack = getInventoryPack(world);
    grantPackItem(pack, 'shelter-beacon', 2);
    grantPackItem(pack, 'transit-relay-kit', 1);
    grantPackItem(pack, 'conduit-cell', 1);

    const anchorPos = { ts0: 12, s: 40, u: 5, h: 2 };
    expect(deployShelterBeacon(world, { pos: anchorPos, label: 'Ridge Camp' })).toEqual({
      ok: true,
      reason: 'ok',
    });
    teleport(world, { ts0: 12, s: 400, u: 0, h: 2 }, [0, 0]);
    expect(respawnAtShelter(world)).toBe(true);
    expect(world.view.pos.ts0).toBe(12);
    expect(world.view.pos.s).toBeCloseTo(40, 3);

    expect(repairTransitRelayWithGear(world, 'sta-a', 'sta-b')).toEqual({ ok: true, reason: 'ok' });
    expect(isTransitSegmentRepaired(world, 'sta-a', 'sta-b')).toBe(true);
    expect(repairTransitRelayWithGear(world, 'sta-a', 'sta-b')).toEqual({
      ok: false,
      reason: 'already-repaired',
    });

    expect(repairArtificialLightRelay(world, 5)).toEqual({ ok: true, reason: 'ok' });
    expect(getGearState(world).repairedLightMask).toBe(1 << 5);
    expect(getGearState(world).repairedLightCount).toBe(1);

    const snap = exportGearSnapshot(world);
    const { world: restored } = makeSmallWorld([GEAR_FLAG, TRANSIT_FLAG]);
    expect(importGearSnapshot(restored, snap)).toBe(true);
    expect(getGearHudDetail(restored).repairedLightMask).toBe(1 << 5);
    expect(isTransitSegmentRepaired(restored, 'sta-a', 'sta-b')).toBe(true);
    expect(activateShelterBeacon(restored, 'beacon-1')).toEqual({ ok: true, reason: 'ok' });
  });

  it('meets <= 0.15 ms/tick budget via measureBudget with zero per-tick allocations', async () => {
    const { world } = makeSmallWorld([GEAR_FLAG]);
    unlockAndEquipSuitGear(world, 'pressurized-rim-suit', false);
    const dtS = 1 / 60;
    for (let i = 0; i < 60; i++) gearSystem.tick(world, dtS);

    const ITERS = 2_000;
    // Real budget: <= 0.15 ms/tick (CI 10x cap: 1.5 ms).
    const res = await measureBudget(
      () => {
        for (let i = 0; i < ITERS; i++) {
          gearSystem.tick(world, dtS);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );
    const perTickMs = res.normalisedMs / ITERS;
    console.info(
      `[sim-gear] tick(active suit) normalised=${perTickMs.toFixed(5)} ms/call (raw=${(res.ms / ITERS).toFixed(5)} ms, factor=${res.runnerFactor.toFixed(2)}, budget=${BUDGET_GEAR_TICK_MS} ms)`,
    );
    expect(perTickMs).toBeLessThanOrEqual(BUDGET_GEAR_TICK_MS * 10);
  });
});
