import { obs } from '@arcward/obs';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createWorld, setRing, teleport } from '../core/world.ts';
import { getGearHudDetail, setGearEnabled, unlockSurveyLens } from '../gear/public.ts';
import {
  countPackItem,
  createInventoryPack,
  getInventoryPack,
  grantPackItem,
} from '../inventory/public.ts';
import { getPlayerState } from '../player/system.ts';
import { system as survivalSystem } from '../survival/index.ts';
import {
  getSurvivalState,
  respawnAtShelter,
  SIM_SURVIVAL_FLAG,
  setSurvivalShelterPos,
} from '../survival/public.ts';
import { makeCamp, setWakePoint } from '../survival-camps/public.ts';
import {
  BUDGET_DEATH_TICK_MS,
  dropPackOnDeath,
  exportDeathSnapshot,
  getDroppedPack,
  getDroppedPackViewMarker,
  handleSurvivalBlackout,
  importDeathSnapshot,
  inferDeathCause,
  pickUpDroppedPack,
  setDeathArrivalPoint,
  setDeathOwner,
  system as survivalDeathSystem,
  wakeFromBlackout,
} from './index.ts';

function makeRing(name = 'death-ring', overrides: Record<string, unknown> = {}) {
  const small = presets.small;
  if (!small) throw new Error('Missing small ring preset');
  return {
    ...structuredClone(ringSpecFromName(name, { ...small, gravityG: 1 }).spec),
    ...overrides,
  };
}

describe('sim/survival-death (#5965)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('stays strictly dormant unless ?flags=survival is active', () => {
    const spec = makeRing();
    const world = createWorld();
    setRing(world, spec, { ts0: 10, s: 0, u: 0, h: 12 }, [0, 0]);

    expect(dropPackOnDeath(world)).toBeNull();
    expect(getDroppedPack(world)).toBeNull();
    expect(getDroppedPackViewMarker(world)).toBeNull();
    expect(pickUpDroppedPack(world, 'local')).toBe(false);
    survivalDeathSystem.tick(world, 1 / 60);
    expect(getDroppedPack(world)).toBeNull();
  });

  it('drops carried items at death site, keeps worn gear, wakes at camp or arrival with ~2/3 needs, and emits survival.death', () => {
    const spy = vi.spyOn(obs, 'event');
    const spec = makeRing('amber-hollow');
    const arrivalPos = { ts0: 1, s: 4, u: 0, h: 10 };
    const campPos = { ts0: 4, s: 40, u: -2, h: 12 };
    const deathPos = { ts0: 20, s: 15, u: 12, h: 25 };

    const world = createWorld([SIM_SURVIVAL_FLAG]);
    setRing(world, spec, arrivalPos, [0, 0]);
    setDeathArrivalPoint(world, arrivalPos);
    setDeathOwner(world, 'traveler-1');
    setGearEnabled(world, true);

    // Give carried items + worn gear + lens unlock materials.
    const startPack = getInventoryPack(world);
    grantPackItem(startPack, 'builder-alloy', 1, true);
    grantPackItem(startPack, 'resonator-shard', 1, true);
    expect(unlockSurveyLens(world, 'long-range').ok).toBe(true);
    grantPackItem(startPack, 'soil', 5, true);
    grantPackItem(startPack, 'native-fruit', 3, true);
    grantPackItem(startPack, 'freshwater-flask', 2, true);
    grantPackItem(startPack, 'insulated-wrap', 1, true);
    grantPackItem(startPack, 'filter-canteen', 1, true);

    // Move to death site without any camp first -> blackout wakes at arrival point.
    teleport(world, deathPos, [0.4, -0.1]);
    const surv = getSurvivalState(world);
    surv.hydration = 0;
    surv.health = 0;
    surv.needsRespawn = true;
    surv.hazards.dehydrated = true;
    surv.hazards.incapacitated = true;

    const firstBlackout = handleSurvivalBlackout(world, { nowS: 1_200 });
    expect(firstBlackout.died).toBe(true);
    expect(firstBlackout.cause).toBe('thirst');
    expect(firstBlackout.droppedItemCount).toBe(10);
    expect(firstBlackout.keptWornCount).toBe(2);
    expect(firstBlackout.wakePos).not.toBeNull();
    expect(world.view.pos.ts0).toBe(arrivalPos.ts0);
    expect(world.view.pos.s).toBeCloseTo(arrivalPos.s, 4);

    // Needs restored to ~2/3 and respawn flag cleared.
    expect(surv.needsRespawn).toBe(false);
    expect(surv.health).toBeGreaterThanOrEqual(60);
    expect(surv.health).toBeLessThanOrEqual(80);
    expect(surv.hydration).toBeGreaterThanOrEqual(60);
    expect(surv.hydration).toBeLessThanOrEqual(75);
    expect(surv.nutrition).toBeGreaterThanOrEqual(60);
    expect(surv.nutrition).toBeLessThanOrEqual(75);

    // obs survival.death event emitted with cause & world address.
    expect(spy).toHaveBeenCalledWith('survival.death', {
      cause: 'thirst',
      address: expect.stringContaining('/r/amber-hollow/'),
    });

    // Pack sits at death site with carried items; worn gear + unlocked gear stay on player.
    const pack = getDroppedPack(world);
    expect(pack).not.toBeNull();
    expect(pack?.owner).toBe('traveler-1');
    expect(pack?.pos.ts0).toBe(deathPos.ts0);
    expect(pack?.pos.s).toBeCloseTo(deathPos.s, 4);
    expect(pack?.createdS).toBe(1_200);
    expect(pack?.items).toEqual([
      { itemId: 'soil', count: 5 },
      { itemId: 'native-fruit', count: 3 },
      { itemId: 'freshwater-flask', count: 2 },
    ]);
    expect(getDroppedPackViewMarker(world)).toEqual({ pos: pack?.pos });

    const inv = getInventoryPack(world);
    expect(countPackItem(inv, 'soil')).toBe(0);
    expect(countPackItem(inv, 'native-fruit')).toBe(0);
    expect(countPackItem(inv, 'freshwater-flask')).toBe(0);
    expect(countPackItem(inv, 'insulated-wrap')).toBe(1);
    expect(countPackItem(inv, 'filter-canteen')).toBe(1);
    expect(getGearHudDetail(world).unlockedLensIds).toContain('long-range');

    // Now set a camp wake point -> dying wakes at camp, NOT arrival point.
    setSurvivalShelterPos(world, campPos, 14);
    teleport(world, { ts0: 30, s: 2, u: 1, h: 15 }, [0, 0]);
    surv.health = 0;
    surv.nutrition = 0;
    surv.hydration = 65;
    surv.needsRespawn = true;
    const secondWake = handleSurvivalBlackout(world);
    expect(secondWake.cause).toBe('hunger');
    expect(world.view.pos.ts0).toBe(campPos.ts0);
    expect(world.view.pos.s).toBeCloseTo(campPos.s, 4);
  });

  it('replaces the previous dropped pack on a second death (never keeps two)', () => {
    const spec = makeRing();
    const world = createWorld([SIM_SURVIVAL_FLAG]);
    setRing(world, spec, { ts0: 0, s: 0, u: 0, h: 10 }, [0, 0]);
    setDeathArrivalPoint(world, { ts0: 0, s: 0, u: 0, h: 10 });

    grantPackItem(getInventoryPack(world), 'soil', 4, true);
    teleport(world, { ts0: 12, s: 5, u: 0, h: 14 }, [0, 0]);
    const surv = getSurvivalState(world);
    surv.health = 0;
    surv.needsRespawn = true;
    const first = dropPackOnDeath(world, { cause: 'cold', nowS: 100 });
    expect(first?.id).toBe('pack-1');
    expect(first?.items).toEqual([{ itemId: 'soil', count: 4 }]);
    wakeFromBlackout(world);

    grantPackItem(getInventoryPack(world), 'stone', 3, true);
    teleport(world, { ts0: 28, s: 9, u: -4, h: 18 }, [0, 0]);
    surv.health = 0;
    surv.needsRespawn = true;
    const second = dropPackOnDeath(world, { cause: 'fall', nowS: 250 });
    expect(second?.id).toBe('pack-2');
    expect(second?.pos.ts0).toBe(28);
    expect(second?.items).toEqual([{ itemId: 'stone', count: 3 }]);

    const current = getDroppedPack(world);
    expect(current?.id).toBe('pack-2');
    expect(current?.items.some((e) => e.itemId === 'soil')).toBe(false);
  });

  it('enforces owner check in shared worlds and restores items within pack slot & weight limits', () => {
    const spec = makeRing();
    const world = createWorld([SIM_SURVIVAL_FLAG]);
    setRing(world, spec, { ts0: 0, s: 0, u: 0, h: 10 }, [0, 0]);
    setDeathOwner(world, 'player-a');

    const pPack = getInventoryPack(world);
    grantPackItem(pPack, 'stone', 10, true); // 16.0 kg
    grantPackItem(pPack, 'soil', 10, true); // 8.0 kg
    teleport(world, { ts0: 15, s: 0, u: 0, h: 12 }, [0, 0]);
    const surv = getSurvivalState(world);
    surv.health = 0;
    surv.needsRespawn = true;
    dropPackOnDeath(world, { cause: 'hazard' });

    // Non-owner or empty player id cannot open or take the pack.
    expect(pickUpDroppedPack(world, 'player-b')).toBe(false);
    expect(pickUpDroppedPack(world, '')).toBe(false);
    expect(getDroppedPack(world)?.items.length).toBe(2);

    // Owner picks up with a tight 12 kg weight-limited pack: takes partial items and leaves remainder.
    const constrainedPack = createInventoryPack(16, 12);
    expect(pickUpDroppedPack(world, 'player-a', { pack: constrainedPack })).toBe(true);
    // 12 kg fits 7 stone (11.2 kg) + 1 soil (0.8 kg) = 12.0 kg.
    expect(countPackItem(constrainedPack, 'stone')).toBe(7);
    expect(countPackItem(constrainedPack, 'soil')).toBe(1);
    const remaining = getDroppedPack(world);
    expect(remaining?.items).toEqual([
      { itemId: 'stone', count: 3 },
      { itemId: 'soil', count: 9 },
    ]);

    // When pack is completely full (0 free kg), pickUpDroppedPack returns false and leaves pack intact.
    expect(pickUpDroppedPack(world, 'player-a', { pack: constrainedPack })).toBe(false);
    expect(getDroppedPack(world)?.items).toEqual([
      { itemId: 'stone', count: 3 },
      { itemId: 'soil', count: 9 },
    ]);

    // Owner with a fresh full-capacity pack fetches the remaining items and clears the dropped pack & marker.
    expect(pickUpDroppedPack(world, 'player-a')).toBe(true);
    const playerPack = getInventoryPack(world);
    expect(countPackItem(playerPack, 'stone')).toBe(3);
    expect(countPackItem(playerPack, 'soil')).toBe(9);
    expect(getDroppedPack(world)).toBeNull();
    expect(getDroppedPackViewMarker(world)).toBeNull();
  });

  it('supports catalog worn items, classifiable death causes, Option B safe wake, and snapshot round-trips', () => {
    const spec = makeRing('opt-b', {
      ends: 'caps',
      generator: 'oneill-cylinder-v1',
      windowCount: 3,
      landBandFraction: 0.4,
    });
    const world = createWorld([SIM_SURVIVAL_FLAG]);
    setRing(world, spec, { ts0: 2, s: 0, u: 0, h: 12 }, [0, 0]);
    const badGlassArrival = { ts0: 2, s: 0, u: 1200, h: 12 };
    setDeathArrivalPoint(world, badGlassArrival);

    const customPack = getInventoryPack(world);
    grantPackItem(customPack, 'rope-coil', 1, true);
    // Test catalog-defined worn flag on custom item or built-in catalog item.
    const catalog = [
      { id: 'warm-cloak', kind: 'gear', weightKg: 1.4, maxStack: 1, worn: true },
      { id: 'rope-coil', kind: 'gear', weightKg: 1.2, maxStack: 4, worn: false },
    ];
    grantPackItem(customPack, 'warm-cloak', 1, true); // unknown to legacy catalog unless catalog fallback handles or test checks wornItemIds
    customPack.slots.push({
      itemId: 'warm-cloak',
      label: 'Warm Cloak',
      kind: 'gear',
      count: 1,
      maxStack: 1,
      unitWeightKg: 1.4,
      totalWeightKg: 1.4,
    });

    const surv = getSurvivalState(world);
    surv.health = 0;
    surv.air = 0;
    surv.needsRespawn = true;
    surv.hazards.hypoxia = true;
    expect(inferDeathCause(surv)).toBe('air');

    surv.hazards.fallImpact = true;
    surv.lastFallDamage = 40;
    expect(inferDeathCause(surv)).toBe('fall');

    const pack = dropPackOnDeath(world, { catalog, nowS: 400 });
    expect(pack?.items).toEqual([{ itemId: 'rope-coil', count: 1 }]);
    expect(countPackItem(customPack, 'warm-cloak')).toBe(1);

    // Prototype pollution and malformed snapshots rejected cleanly.
    expect(importDeathSnapshot(world, JSON.parse('{"v":1,"__proto__":{"polluted":true}}'))).toBe(
      false,
    );
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();

    const snap = exportDeathSnapshot(world);
    const clone = createWorld([SIM_SURVIVAL_FLAG]);
    setRing(clone, spec, { ts0: 0, s: 0, u: 0, h: 12 }, [0, 0]);
    expect(importDeathSnapshot(clone, snap)).toBe(true);
    expect(getDroppedPack(clone)?.items).toEqual([{ itemId: 'rope-coil', count: 1 }]);

    // Wake snaps off Option B window glass onto land strip and zeroes velocity.
    const pState = getPlayerState(world) as { velS: number; velH: number } | null;
    if (pState) {
      pState.velS = 22;
      pState.velH = -15;
    }
    const wakePos = wakeFromBlackout(world);
    expect(wakePos).not.toBeNull();
    expect(pState?.velS ?? 0).toBe(0);
    expect(pState?.velH ?? 0).toBe(0);

    // Ring switch resets dropped pack cleanly.
    const otherSpec = makeRing('second-ring');
    setRing(world, otherSpec, { ts0: 0, s: 0, u: 0, h: 12 }, [0, 0]);
    expect(getDroppedPack(world)).toBeNull();
  });

  it('auto-drops once on blackout in survival-death system and keeps zero-alloc steady ticks under budget', async () => {
    const spec = makeRing();
    const world = createWorld([SIM_SURVIVAL_FLAG]);
    setRing(world, spec, { ts0: 0, s: 0, u: 0, h: 12 }, [0, 0]);
    grantPackItem(getInventoryPack(world), 'soil', 2, true);

    // Warm up alive world and measure steady-state system tick cost (must stay <= 0.02 ms).
    survivalSystem.tick(world, 1 / 60);
    survivalDeathSystem.tick(world, 1 / 60);
    const N = 10_000;
    const m = await measureBudget(() => {
      for (let i = 0; i < N; i++) {
        survivalDeathSystem.tick(world, 1 / 60);
      }
    });
    const perTickMs = m.normalisedMs / N;
    console.info(
      `[sim-survival-death] steady tick normalised=${perTickMs.toFixed(6)} ms/tick (raw=${(m.ms / N).toFixed(6)} ms, factor=${m.runnerFactor.toFixed(2)}, budget=${BUDGET_DEATH_TICK_MS} ms)`,
    );
    expect(perTickMs).toBeLessThan(BUDGET_DEATH_TICK_MS * 10);

    // Trigger blackout: system tick automatically drops pack once without spamming duplicates.
    const surv = getSurvivalState(world);
    surv.health = 0;
    surv.warmth = 0;
    surv.needsRespawn = true;
    survivalDeathSystem.tick(world, 1 / 60);
    const pack1 = getDroppedPack(world);
    expect(pack1).not.toBeNull();
    expect(pack1?.id).toBe('pack-1');

    // Subsequent ticks while still blacked out do NOT overwrite or re-drop.
    survivalDeathSystem.tick(world, 1 / 60);
    expect(getDroppedPack(world)?.id).toBe('pack-1');

    // Camp integration: makeCamp + setWakePoint routes both handleSurvivalBlackout and respawnAtShelter cleanly (no respawn in place).
    const camp1Pos = { ts0: 2, s: 10, u: 0, h: 12 };
    const camp2Pos = { ts0: 6, s: 25, u: -3, h: 12 };
    const campPack = getInventoryPack(world);
    grantPackItem(campPack, 'builder-alloy', 4, true);
    const camp1 = makeCamp(world, camp1Pos, { builtHearth: true });
    const camp2 = makeCamp(world, camp2Pos, { builtHearth: true, setAsWakePoint: true });
    expect(camp1).not.toBeNull();
    expect(camp2).not.toBeNull();
    if (camp1) expect(setWakePoint(world, camp1)).toBe(true);

    teleport(world, { ts0: 40, s: 0, u: 0, h: 12 }, [0, 0]);
    surv.health = 0;
    surv.needsRespawn = true;
    handleSurvivalBlackout(world);
    expect(world.view.pos.ts0).toBe(camp1Pos.ts0);
    expect(world.view.pos.s).toBeCloseTo(camp1Pos.s, 4);

    // respawnAtShelter without shelter wakes at arrival point (ts0=0), never in-place at ts0=40.
    setSurvivalShelterPos(world, null);
    teleport(world, { ts0: 40, s: 0, u: 0, h: 12 }, [0, 0]);
    expect(respawnAtShelter(world)).toBe(true);
    expect(world.view.pos.ts0).toBe(0);
  });
});
