import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { createWorld, setRing } from '../core/world.ts';
import {
  BUDGET_INVENTORY_TICK_MS,
  consumeInventoryItem,
  craftInventoryRecipe,
  DEFAULT_MAX_INVENTORY_SLOTS,
  DEFAULT_MAX_INVENTORY_WEIGHT_KG,
  dropAllInventoryAt,
  dropInventorySlot,
  exportWorldInventorySnapshot,
  getInventoryHudDetail,
  grantDugMaterial,
  harvestNativeFlora,
  importWorldInventorySnapshot,
  inventoryEnabled,
  system as inventorySystem,
  SIM_SURVIVAL_FLAG,
  salvageBuildersRuins,
  setInventoryEnabled,
  setInventorySheltered,
} from './index.ts';

function makeRing() {
  const small = presets.small;
  if (!small) throw new Error('Missing small ring preset');
  return ringSpecFromName('inv-ring', { ...small, gravityG: 1 }).spec;
}

describe('sim/inventory (#1349)', () => {
  it('stays dormant unless ?flags=survival is active and yields zero items from foundation', () => {
    const spec = makeRing();
    const explore = createWorld();
    setRing(explore, spec, { ts0: 0, s: 0, u: 0, h: 10 }, [0, 0]);
    expect(inventoryEnabled(explore)).toBe(false);
    expect(grantDugMaterial(explore, 'soil', 4)).toEqual({
      granted: 0,
      remainder: 4,
      reason: 'inactive',
    });

    inventorySystem.tick(explore, 1 / 60);
    expect(getInventoryHudDetail(explore).active).toBe(false);

    const w = createWorld([SIM_SURVIVAL_FLAG]);
    setRing(w, spec, { ts0: 0, s: 0, u: 0, h: 10 }, [0, 0]);
    expect(inventoryEnabled(w)).toBe(true);

    // Foundation / scrith cannot yield resources per 27-survival.md / 10-digging-and-building.md.
    expect(grantDugMaterial(w, 'foundation', 5)).toEqual({
      granted: 0,
      remainder: 5,
      reason: 'foundation-unbreakable',
    });
    expect(grantDugMaterial(w, 'soil', 3)).toEqual({
      granted: 3,
      remainder: 0,
      reason: 'ok',
    });
    const detail = getInventoryHudDetail(w);
    expect(detail.active).toBe(true);
    expect(detail.usedSlots).toBe(1);
    expect(detail.slots[0]?.itemId).toBe('soil');
    expect(detail.slots[0]?.count).toBe(3);
  });

  it('enforces 16-slot / 36 kg pack bounds and supports hand vs shelter crafting atomically', () => {
    const w = createWorld([SIM_SURVIVAL_FLAG]);

    // Heavy stone reaches the 36 kg carry limit cleanly (1.6 kg * 22 = 35.2 kg).
    const stoneGrant = grantDugMaterial(w, 'stone', 30);
    expect(stoneGrant.granted).toBe(22);
    expect(stoneGrant.remainder).toBe(8);
    expect(stoneGrant.reason).toBe('weight-limit');
    expect(getInventoryHudDetail(w).weightKg).toBeLessThanOrEqual(DEFAULT_MAX_INVENTORY_WEIGHT_KG);
    expect(getInventoryHudDetail(w).usedSlots).toBeLessThanOrEqual(DEFAULT_MAX_INVENTORY_SLOTS);

    // Clear pack by dropping slots and test hand vs shelter recipe gating.
    while (getInventoryHudDetail(w).slots.length > 0) {
      dropInventorySlot(w, 0);
    }
    expect(getInventoryHudDetail(w).usedSlots).toBe(0);

    harvestNativeFlora(w, 'reed-fibre', 6);
    harvestNativeFlora(w, 'resin-wood', 2);
    grantDugMaterial(w, 'clay', 2);
    salvageBuildersRuins(w, 'builder-alloy', 1);

    // Hand recipe works unsheltered.
    expect(craftInventoryRecipe(w, 'hand-camp-torch')).toEqual({
      crafted: true,
      reason: 'ok',
      outputItemId: 'camp-torch',
      outputCount: 1,
    });

    // Shelter recipe refuses unsheltered and does NOT consume inputs.
    const slotsBefore = getInventoryHudDetail(w).slots.map((s) => `${s.itemId}:${s.count}`);
    expect(craftInventoryRecipe(w, 'shelter-insulated-wrap')).toEqual({
      crafted: false,
      reason: 'requires-shelter',
    });
    const slotsAfter = getInventoryHudDetail(w).slots.map((s) => `${s.itemId}:${s.count}`);
    expect(slotsAfter).toEqual(slotsBefore);

    // Enabling shelter unlocks workstation crafting cleanly.
    setInventorySheltered(w, true);
    expect(craftInventoryRecipe(w, 'shelter-insulated-wrap')).toEqual({
      crafted: true,
      reason: 'ok',
      outputItemId: 'insulated-wrap',
      outputCount: 1,
    });
  });

  it('supports ration consumption, S3a death drop-bundle, and snapshot serialization cleanly', () => {
    const w = createWorld([SIM_SURVIVAL_FLAG]);
    harvestNativeFlora(w, 'native-fruit', 3);
    harvestNativeFlora(w, 'moss-kelp', 2);
    salvageBuildersRuins(w, 'conduit-cell', 1);

    // Hand-craft a trail ration then consume it.
    expect(craftInventoryRecipe(w, 'hand-trail-ration').crafted).toBe(true);
    const consumed = consumeInventoryItem(w, 'trail-ration');
    expect(consumed.consumed).toBe(true);
    expect(consumed.nutritionGain).toBe(50);
    expect(consumed.hydrationGain).toBe(8);

    // Warmth gear consumption works cleanly too.
    harvestNativeFlora(w, 'reed-fibre', 2);
    harvestNativeFlora(w, 'resin-wood', 1);
    craftInventoryRecipe(w, 'hand-camp-torch');
    const torchUse = consumeInventoryItem(w, 'camp-torch');
    expect(torchUse.consumed).toBe(true);
    expect(torchUse.warmthGain).toBe(22);

    // Snapshot export -> import round-trips cleanly.
    const snap = exportWorldInventorySnapshot(w);
    const w2 = createWorld();
    setInventoryEnabled(w2, true);
    expect(importWorldInventorySnapshot(w2, snap)).toBe(true);
    expect(getInventoryHudDetail(w2).slots).toEqual(getInventoryHudDetail(w).slots);

    // Option S3a drop on incapacitation empties pack and returns dropped bundle.
    const dropped = dropAllInventoryAt(w2);
    expect(dropped.length).toBeGreaterThan(0);
    expect(getInventoryHudDetail(w2).usedSlots).toBe(0);
    expect(getInventoryHudDetail(w2).weightKg).toBe(0);
  });

  it('guards non-finite inputs and meets the <= 0.15 ms/tick budget via measureBudget', async () => {
    const spec = makeRing();
    const w = createWorld([SIM_SURVIVAL_FLAG]);
    setRing(w, spec, { ts0: 0, s: 0, u: 0, h: 10 }, [0, 0]);
    expect(grantDugMaterial(w, 'soil', Number.NaN).reason).toBe('invalid-count');
    harvestNativeFlora(w, 'native-fruit', 4);
    grantDugMaterial(w, 'clay', 2);
    salvageBuildersRuins(w, 'builder-alloy', 1);

    const ITERS = 3_000;
    // Real budget: < 0.15 ms/tick (CI 10x cap: 1.5 ms).
    const res = await measureBudget(
      () => {
        for (let i = 0; i < ITERS; i++) {
          inventorySystem.tick(w, 1 / 60);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );
    const perTickMs = res.normalisedMs / ITERS;
    // eslint-disable-next-line no-console
    console.log(
      `[sim-inventory] tick normalised=${perTickMs.toFixed(5)} ms/call (raw=${(res.ms / ITERS).toFixed(5)} ms, factor=${res.runnerFactor.toFixed(2)}, budget=${BUDGET_INVENTORY_TICK_MS} ms)`,
    );
    expect(perTickMs).toBeLessThan(BUDGET_INVENTORY_TICK_MS * 10);
  });

  it('rejects non-positive/NaN drop counts without wiping stacks, resets pack/shelter across setRing, clears hudDetail.visible when disabled, and validates counts first (#1535)', () => {
    const small = presets.small;
    if (!small) throw new Error('Missing small ring preset');
    const ringA = ringSpecFromName('inv-ring-a', { ...small, gravityG: 1 }).spec;
    const ringB = ringSpecFromName('inv-ring-b', { ...small, gravityG: 1 }).spec;

    const w = createWorld([SIM_SURVIVAL_FLAG]);
    setRing(w, ringA, { ts0: 0, s: 0, u: 0, h: 10 }, [0, 0]);
    expect(grantDugMaterial(w, 'soil', 5).granted).toBe(5);
    expect(harvestNativeFlora(w, 'reed-fibre', 3).granted).toBe(3);
    expect(salvageBuildersRuins(w, 'builder-alloy', 1).granted).toBe(1);
    setInventorySheltered(w, true);

    // 1. Explicit count <= 0 or NaN must be a safe no-op (never drop the whole stack).
    expect(dropInventorySlot(w, 0, 0)).toBeNull();
    expect(dropInventorySlot(w, 0, -2)).toBeNull();
    expect(dropInventorySlot(w, 0, Number.NaN)).toBeNull();
    expect(dropInventorySlot(w, 0, Number.POSITIVE_INFINITY)).toBeNull();
    expect(getInventoryHudDetail(w).slots[0]?.count).toBe(5);
    // Omitted count still drops the entire stack.
    expect(dropInventorySlot(w, 0)).toEqual({ itemId: 'soil', count: 5 });

    // 2. Non-finite / <= 0 counts return 'invalid-count' before kind mismatches.
    expect(harvestNativeFlora(w, 'soil', Number.NaN).reason).toBe('invalid-count');
    expect(harvestNativeFlora(w, 'soil', 0).reason).toBe('invalid-count');
    expect(salvageBuildersRuins(w, 'soil', -3).reason).toBe('invalid-count');

    // 3. Disabling flag clears both hudDetail.active AND hudDetail.visible on tick.
    const detailRef = getInventoryHudDetail(w);
    expect(detailRef.active).toBe(true);
    expect(detailRef.visible).toBe(true);
    (w.flags as Set<string>).delete(SIM_SURVIVAL_FLAG);
    inventorySystem.tick(w, 1 / 60);
    expect(detailRef.active).toBe(false);
    expect(detailRef.visible).toBe(false);
    (w.flags as Set<string>).add(SIM_SURVIVAL_FLAG);
    inventorySystem.tick(w, 1 / 60);
    expect(detailRef.active).toBe(true);
    expect(detailRef.visible).toBe(true);

    // 4. Switching rings via setRing resets pack slots, weight, counters, and sheltered state.
    setRing(w, ringB, { ts0: 0, s: 0, u: 0, h: 10 }, [0, 0]);
    const afterSwitch = getInventoryHudDetail(w);
    expect(afterSwitch.usedSlots).toBe(0);
    expect(afterSwitch.weightKg).toBe(0);
    expect(afterSwitch.harvestedCount).toBe(0);
    expect(afterSwitch.craftedCount).toBe(0);
    expect(afterSwitch.salvagedCount).toBe(0);
    expect(afterSwitch.sheltered).toBe(false);
    expect(exportWorldInventorySnapshot(w).slots).toEqual([]);
  });
});
