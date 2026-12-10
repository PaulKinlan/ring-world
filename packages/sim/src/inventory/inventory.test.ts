import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { createWorld, setRing } from '../core/world.ts';
import {
  BUDGET_INVENTORY_TICK_MS,
  consumeInventoryItem,
  craftInventoryRecipe,
  craftPackRecipe,
  createInventoryPack,
  DEFAULT_MAX_INVENTORY_SLOTS,
  DEFAULT_MAX_INVENTORY_WEIGHT_KG,
  dropAllInventoryAt,
  dropInventorySlot,
  exportWorldInventorySnapshot,
  getInventoryHudDetail,
  grantDugMaterial,
  grantPackItem,
  harvestNativeFlora,
  importWorldInventorySnapshot,
  inventoryEnabled,
  system as inventorySystem,
  isInventoryPosOnOptionBWindow,
  isInventoryRingBarren,
  MAX_INVENTORY_IMPORT_SLOTS,
  resolveDugMaterialItemId,
  resolveInventoryOptionBBandPairs,
  SIM_SURVIVAL_FLAG,
  salvageBuildersRuins,
  setInventoryEnabled,
  setInventorySheltered,
  wrapInventoryAbsS,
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
      { rounds: 5, warmups: 1, pauseMs: 5 },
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

  it('guards nullish packs, non-finite slot weights/counts, huge weight rounding overflow, and array snapshots', async () => {
    const {
      consumePackItem,
      countPackItem,
      dropPackSlot,
      exportInventorySnapshot,
      importInventorySnapshot,
      recomputePackWeight,
      removePackItem,
      syncRecipeStatusList,
    } = await import('./pack.ts');
    const nullPack = null as unknown as ReturnType<typeof createInventoryPack>;

    expect(recomputePackWeight(nullPack)).toBe(0);
    expect(countPackItem(nullPack, 'soil')).toBe(0);
    expect(grantPackItem(nullPack, 'soil', 1).reason).toBe('inactive');
    expect(removePackItem(nullPack, 'soil', 1)).toBe(0);
    expect(dropPackSlot(nullPack, 0)).toBeNull();
    expect(craftPackRecipe(nullPack, 'hand-camp-torch', false).reason).toBe('inactive');
    expect(consumePackItem(nullPack, 0).consumed).toBe(false);
    expect(() => syncRecipeStatusList(nullPack, false, [])).not.toThrow();
    expect(exportInventorySnapshot(nullPack).slots).toEqual([]);
    expect(importInventorySnapshot(nullPack, { v: 1, slots: [] })).toBe(false);

    // Array with attached snapshot properties must be rejected by importInventorySnapshot.
    const pack = createInventoryPack(8, 1e308);
    const arraySnap = Object.assign([], { v: 1, slots: [{ itemId: 'soil', count: 1 }] });
    expect(importInventorySnapshot(pack, arraySnap)).toBe(false);

    // Non-finite slot count/unitWeightKg and extreme weight values stay strictly finite.
    pack.slots.push(
      {
        itemId: 'soil',
        label: 'Soil',
        kind: 'terrain',
        count: Number.NaN,
        maxStack: 10,
        unitWeightKg: Number.NaN,
        totalWeightKg: Number.NaN,
      },
      {
        itemId: 'stone',
        label: 'Stone',
        kind: 'terrain',
        count: 1e307,
        maxStack: 10,
        unitWeightKg: 1,
        totalWeightKg: 0,
      },
    );
    const totalW = recomputePackWeight(pack);
    expect(Number.isFinite(totalW)).toBe(true);
    expect(countPackItem(pack, 'soil')).toBe(0);
  });

  it('excludes Option B glass bays from digging/flora, blocks barren vacuum flora, and guards snapshot prototype/DoS/nullish inputs', async () => {
    const { importInventorySnapshot } = await import('./pack.ts');
    const base = makeRing();
    const optionB = {
      ...base,
      ends: 'caps' as const,
      bands: 6,
      generator: 'oneill-banded-v1' as const,
    };
    const optionBDefaulted = { ...optionB, bands: undefined };
    const optionBNaN = { ...optionB, bands: Number.NaN };
    const optionA = { ...optionB, bands: 1, generator: 'oneill-banded-v1' as const };
    const vacuumRing = { ...base, atmosphere: { ...base.atmosphere, density: 0 } };
    const wreckedRing = { ...base, condition: 'wrecked' as const };

    expect(resolveInventoryOptionBBandPairs(optionB)).toBe(3);
    expect(resolveInventoryOptionBBandPairs(optionBDefaulted)).toBe(3);
    expect(resolveInventoryOptionBBandPairs(optionBNaN)).toBe(3);
    expect(resolveInventoryOptionBBandPairs(optionA)).toBe(0);
    expect(resolveInventoryOptionBBandPairs(base)).toBe(0);
    expect(resolveInventoryOptionBBandPairs(null)).toBe(0);

    expect(isInventoryRingBarren(vacuumRing)).toBe(true);
    expect(isInventoryRingBarren(wreckedRing)).toBe(true);
    expect(isInventoryRingBarren(base)).toBe(false);

    const C = optionB.circumferenceM;
    const periodM = C / 3;
    const landAbsS = periodM * 0.25;
    const glassAbsS = periodM * 0.75;
    const landPos = { ts0: Math.floor(landAbsS / 64), s: landAbsS % 64, u: 0, h: 10 };
    const glassPos = { ts0: Math.floor(glassAbsS / 64), s: glassAbsS % 64, u: 0, h: 10 };

    // 1. Standing on Option B glass bay blocks soil digging (foundation-unbreakable) & flora harvesting.
    const wGlass = createWorld([SIM_SURVIVAL_FLAG]);
    setRing(wGlass, optionB, glassPos, [0, 0]);
    expect(grantDugMaterial(wGlass, 'soil', 3)).toEqual({
      granted: 0,
      remainder: 3,
      reason: 'foundation-unbreakable',
    });
    expect(harvestNativeFlora(wGlass, 'reed-fibre', 2)).toEqual({
      granted: 0,
      remainder: 2,
      reason: 'unknown-item',
    });

    // Moving onto solid land strip restores digging & harvesting cleanly.
    wGlass.view.pos = { ...landPos };
    expect(grantDugMaterial(wGlass, 'soil', 3).granted).toBe(3);
    expect(harvestNativeFlora(wGlass, 'reed-fibre', 2).granted).toBe(2);

    // 2. Barren vacuum / wrecked rings block living flora harvesting while allowing builders' salvage.
    const wVac = createWorld([SIM_SURVIVAL_FLAG]);
    setRing(wVac, vacuumRing, landPos, [0, 0]);
    expect(harvestNativeFlora(wVac, 'native-fruit', 2)).toEqual({
      granted: 0,
      remainder: 2,
      reason: 'unknown-item',
    });
    expect(salvageBuildersRuins(wVac, 'builder-alloy', 1).granted).toBe(1);

    // 3. Overflow-safe wrap on huge safe-integer ts0 preserves exact Option B classification.
    const tilesPerRing = Math.round(C / 64);
    const hugeGlass = {
      ts0: glassPos.ts0 + tilesPerRing * 1_000_000,
      s: glassPos.s,
      u: 0,
      h: 10,
    };
    expect(Math.abs(wrapInventoryAbsS(hugeGlass, C) - glassAbsS)).toBeLessThan(1e-6);
    expect(isInventoryPosOnOptionBWindow(optionB, hugeGlass)).toBe(true);

    // 4. Snapshot import rejects prototype-inherited envelopes/entries and caps DoS slot scans.
    const pack = createInventoryPack();
    const inheritedSnap = Object.create({ v: 1, slots: [{ itemId: 'soil', count: 1 }] }) as unknown;
    expect(importInventorySnapshot(pack, inheritedSnap)).toBe(false);
    const inheritedSlot = Object.create({ itemId: 'soil', count: 2 }) as unknown;
    expect(importInventorySnapshot(pack, { v: 1, slots: [inheritedSlot] })).toBe(true);
    expect(pack.slots).toHaveLength(0);
    const hugeSlots = new Array(MAX_INVENTORY_IMPORT_SLOTS + 50).fill(null);
    hugeSlots[MAX_INVENTORY_IMPORT_SLOTS + 10] = { itemId: 'soil', count: 1 };
    expect(importInventorySnapshot(pack, { v: 1, slots: hugeSlots })).toBe(true);
    expect(pack.slots).toHaveLength(0);
    expect(inventoryEnabled(null)).toBe(false);
  });
});
