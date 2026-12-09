import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { createWorld, setRing } from '../core/world.ts';
import {
  BUDGET_INVENTORY_TICK_MS,
  consumeInventoryItem,
  consumePackItem,
  countPackItem,
  craftInventoryRecipe,
  craftPackRecipe,
  createInventoryPack,
  DEFAULT_MAX_INVENTORY_SLOTS,
  DEFAULT_MAX_INVENTORY_WEIGHT_KG,
  dropAllInventoryAt,
  dropInventorySlot,
  dropPackSlot,
  exportInventorySnapshot,
  exportWorldInventorySnapshot,
  getInventoryHudDetail,
  grantDugMaterial,
  grantPackItem,
  harvestNativeFlora,
  INVENTORY_ITEMS,
  INVENTORY_RECIPES,
  importInventorySnapshot,
  importWorldInventorySnapshot,
  inventoryEnabled,
  system as inventorySystem,
  recomputePackWeight,
  removePackItem,
  resolveDugMaterialItemId,
  SIM_SURVIVAL_FLAG,
  salvageBuildersRuins,
  setInventoryEnabled,
  setInventorySheltered,
  syncRecipeStatusList,
} from './index.ts';
import type { InventoryRecipeStatus } from './types.ts';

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

  it('guards non-string materialName, syncs disabled ring-switch HUD, prevents craftPackRecipe rounding loss, and caps safe-int counts (#1747)', () => {
    // 1. Non-string materialName must not throw TypeError.
    expect(resolveDugMaterialItemId(null as unknown as string)).toBeNull();
    expect(resolveDugMaterialItemId(123 as unknown as string)).toBeNull();

    const specA = makeRing();
    const small = presets.small;
    if (!small) throw new Error('Missing small ring preset');
    const specB = ringSpecFromName('inv-ring-guard-b', { ...small, gravityG: 1 }).spec;
    const w = createWorld([SIM_SURVIVAL_FLAG]);
    setRing(w, specA, { ts0: 0, s: 0, u: 0, h: 10 }, [0, 0]);
    expect(grantDugMaterial(w, null as unknown as string, 2)).toEqual({
      granted: 0,
      remainder: 2,
      reason: 'unknown-item',
    });

    // 2. Huge counts clamp to MAX_SAFE_INTEGER in grantPackItem and importInventorySnapshot.
    const hugeRes = grantDugMaterial(w, 'soil', 1e308);
    expect(hugeRes.remainder).toBeLessThanOrEqual(Number.MAX_SAFE_INTEGER);
    expect(Number.isSafeInteger(hugeRes.remainder)).toBe(true);

    expect(
      importWorldInventorySnapshot(w, {
        v: 1,
        maxSlots: 16,
        maxWeightKg: 36,
        harvestedCount: 1e308,
        craftedCount: 1e308,
        salvagedCount: -5,
        slots: [{ itemId: 'reed-fibre', count: 3 }],
      }),
    ).toBe(true);
    const detailRef = getInventoryHudDetail(w);
    expect(detailRef.harvestedCount).toBe(Number.MAX_SAFE_INTEGER);
    expect(detailRef.craftedCount).toBe(Number.MAX_SAFE_INTEGER);
    expect(detailRef.salvagedCount).toBe(0);

    // 3. Disabling flag then switching rings syncs hudDetail counters/slots on disabled tick.
    (w.flags as Set<string>).delete(SIM_SURVIVAL_FLAG);
    setRing(w, specB, { ts0: 0, s: 0, u: 0, h: 10 }, [0, 0]);
    inventorySystem.tick(w, 1 / 60);
    expect(detailRef.active).toBe(false);
    expect(detailRef.visible).toBe(false);
    expect(detailRef.usedSlots).toBe(0);
    expect(detailRef.weightKg).toBe(0);
    expect(detailRef.harvestedCount).toBe(0);
    expect(detailRef.craftedCount).toBe(0);

    // 4. craftPackRecipe recomputes stale weightKg & matches grantPackItem's exact weight limit so inputs are never lost.
    const tightPack = createInventoryPack(4, 1.1996);
    grantPackItem(tightPack, 'reed-fibre', 3); // 0.75 kg
    tightPack.weightKg = 0; // simulate stale weightKg
    // hand-rope-coil consumes 3 reed-fibre (0.75 kg) and outputs 1 rope-coil (1.2 kg > 1.1996 kg).
    expect(craftPackRecipe(tightPack, 'hand-rope-coil', false, true)).toEqual({
      crafted: false,
      reason: 'weight-limit',
    });
    expect(tightPack.slots[0]?.itemId).toBe('reed-fibre');
    expect(tightPack.slots[0]?.count).toBe(3);
  });

  it('hardens corrupt maxSlots/maxWeightKg/slot NaN bounds, stale pack weight bypasses, safe-int saturation, oversized snapshots, and seeded fuzzing (#4726)', () => {
    // 1. Corrupt pack.maxWeightKg = NaN or maxSlots = NaN must fail closed (never write NaN slot counts).
    const brokenWeightPack = createInventoryPack(4, 10);
    (brokenWeightPack as { maxWeightKg: number }).maxWeightKg = Number.NaN;
    const nanRes = grantPackItem(brokenWeightPack, 'stone', 3, true);
    expect(nanRes).toEqual({ granted: 0, remainder: 3, reason: 'weight-limit' });
    expect(brokenWeightPack.slots).toHaveLength(0);
    expect(Number.isFinite(brokenWeightPack.weightKg)).toBe(true);

    const brokenSlotPack = createInventoryPack(4, 10);
    (brokenSlotPack as { maxSlots: number }).maxSlots = Number.NaN;
    expect(grantPackItem(brokenSlotPack, 'soil', 3, true)).toEqual({
      granted: 0,
      remainder: 3,
      reason: 'pack-full',
    });
    expect(brokenSlotPack.slots).toHaveLength(0);

    // 2. Stale pack.weightKg = 0 or mutated corrupt slot NaN must not bypass grantPackItem / craftPackRecipe.
    const stalePack = createInventoryPack(4, 2.0);
    expect(grantPackItem(stalePack, 'stone', 1, true).granted).toBe(1); // 1.6 kg
    stalePack.weightKg = 0; // simulate external stale weight
    expect(grantPackItem(stalePack, 'stone', 1, true)).toEqual({
      granted: 0,
      remainder: 1,
      reason: 'weight-limit',
    });
    expect(stalePack.weightKg).toBeCloseTo(1.6, 6);

    const corruptSlotPack = createInventoryPack(4, 10);
    corruptSlotPack.slots.push({
      itemId: 'reed-fibre',
      label: 'Reed Fibre',
      kind: 'flora',
      count: Number.NaN,
      maxStack: 24,
      unitWeightKg: Number.NaN,
      totalWeightKg: Number.NaN,
    });
    expect(countPackItem(corruptSlotPack, 'reed-fibre')).toBe(0);
    expect(dropPackSlot(corruptSlotPack, 0)).toBeNull();
    expect(consumePackItem(corruptSlotPack, 0).consumed).toBe(false);
    expect(craftPackRecipe(corruptSlotPack, 'hand-rope-coil', false, true).reason).toBe(
      'missing-inputs',
    );
    expect(Number.isFinite(recomputePackWeight(corruptSlotPack))).toBe(true);
    expect(removePackItem(corruptSlotPack, 'reed-fibre', 5)).toBe(0);
    expect(corruptSlotPack.slots).toHaveLength(0);

    // 3. syncRecipeStatusList rebuilds if caller passes stale truncated array.
    const statusOut: InventoryRecipeStatus[] = [];
    syncRecipeStatusList(corruptSlotPack, false, statusOut);
    statusOut.length = 2;
    syncRecipeStatusList(corruptSlotPack, true, statusOut);
    expect(statusOut).toHaveLength(INVENTORY_RECIPES.length);

    // 4. Safe-integer saturation + oversized malformed snapshot bounding + prototype keys.
    const w = createWorld([SIM_SURVIVAL_FLAG]);
    const bigSnap = {
      v: 1,
      maxSlots: 16,
      maxWeightKg: 36,
      harvestedCount: Number.MAX_SAFE_INTEGER,
      craftedCount: Number.MAX_SAFE_INTEGER,
      salvagedCount: Number.MAX_SAFE_INTEGER,
      slots: [
        { itemId: '__proto__', count: 5 },
        { itemId: 'soil', count: 2 },
        ...Array.from({ length: 20_000 }, () => ({ itemId: 'unknown-spam', count: 1 })),
      ],
    };
    expect(importWorldInventorySnapshot(w, bigSnap)).toBe(true);
    expect(harvestNativeFlora(w, 'reed-fibre', 2).granted).toBe(2);
    expect(salvageBuildersRuins(w, 'resonator-shard', 1).granted).toBe(1);
    const det = getInventoryHudDetail(w);
    expect(det.harvestedCount).toBe(Number.MAX_SAFE_INTEGER);
    expect(det.salvagedCount).toBe(Number.MAX_SAFE_INTEGER);
    expect(det.usedSlots).toBeLessThanOrEqual(DEFAULT_MAX_INVENTORY_SLOTS);
    expect(det.weightKg).toBeLessThanOrEqual(DEFAULT_MAX_INVENTORY_WEIGHT_KG + 1e-6);

    const cappedPack = createInventoryPack(
      DEFAULT_MAX_INVENTORY_SLOTS,
      DEFAULT_MAX_INVENTORY_WEIGHT_KG,
    );
    expect(
      importInventorySnapshot(cappedPack, {
        v: 1,
        maxSlots: 16,
        maxWeightKg: 36,
        harvestedCount: 0,
        craftedCount: 0,
        salvagedCount: 0,
        slots: Array.from({ length: 20_000 }, () => ({ itemId: 'soil', count: 1 })),
      }),
    ).toBe(true);
    expect(cappedPack.slots.length).toBeLessThanOrEqual(DEFAULT_MAX_INVENTORY_SLOTS);
    expect(cappedPack.weightKg).toBeLessThanOrEqual(DEFAULT_MAX_INVENTORY_WEIGHT_KG + 1e-6);

    // 5. Seeded 250-op deterministic fuzz across grant/craft/consume/drop/remove/snapshot invariants.
    const fuzzPack = createInventoryPack(
      DEFAULT_MAX_INVENTORY_SLOTS,
      DEFAULT_MAX_INVENTORY_WEIGHT_KG,
    );
    let seed = 0x1357_2468;
    const nextInt = (mod: number): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed % mod;
    };
    for (let step = 0; step < 250; step++) {
      const op = nextInt(6);
      const item = INVENTORY_ITEMS[nextInt(INVENTORY_ITEMS.length)];
      const recipe = INVENTORY_RECIPES[nextInt(INVENTORY_RECIPES.length)];
      if (op === 0 || op === 1) {
        grantPackItem(fuzzPack, item?.id ?? 'soil', nextInt(6) - 1, true);
      } else if (op === 2 && recipe) {
        craftPackRecipe(fuzzPack, recipe.id, nextInt(2) === 1, true);
      } else if (op === 3) {
        consumePackItem(fuzzPack, nextInt(Math.max(1, fuzzPack.slots.length + 1)), true);
      } else if (op === 4) {
        dropPackSlot(fuzzPack, nextInt(Math.max(1, fuzzPack.slots.length + 1)), nextInt(4));
      } else if (op === 5) {
        const snap = exportInventorySnapshot(fuzzPack);
        const clone = createInventoryPack(
          DEFAULT_MAX_INVENTORY_SLOTS,
          DEFAULT_MAX_INVENTORY_WEIGHT_KG,
        );
        expect(importInventorySnapshot(clone, snap)).toBe(true);
        expect(clone.slots).toEqual(fuzzPack.slots);
        expect(clone.weightKg).toBe(fuzzPack.weightKg);
      }
      expect(fuzzPack.slots.length).toBeLessThanOrEqual(fuzzPack.maxSlots);
      expect(fuzzPack.weightKg).toBeGreaterThanOrEqual(0);
      expect(fuzzPack.weightKg).toBeLessThanOrEqual(fuzzPack.maxWeightKg + 1e-6);
      expect(fuzzPack.weightKg).toBe(recomputePackWeight(fuzzPack));
      for (const s of fuzzPack.slots) {
        expect(Number.isSafeInteger(s.count) && s.count >= 1 && s.count <= s.maxStack).toBe(true);
      }
    }
  });
});
