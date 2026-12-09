// Bounded deterministic inventory pack & atomic crafting operations (#1349).
import { getInventoryItemDef, getInventoryRecipeDef, INVENTORY_RECIPES } from './catalog.ts';
import {
  DEFAULT_MAX_INVENTORY_SLOTS,
  DEFAULT_MAX_INVENTORY_WEIGHT_KG,
  INVENTORY_SNAPSHOT_VERSION,
  type InventoryConsumeOutcome,
  type InventoryCraftResult,
  type InventoryDropBundleEntry,
  type InventoryGrantResult,
  type InventoryRecipeStatus,
  type InventorySlot,
  type InventorySnapshot,
} from './types.ts';

export interface InventoryPack {
  readonly maxSlots: number;
  readonly maxWeightKg: number;
  readonly slots: InventorySlot[];
  weightKg: number;
  harvestedCount: number;
  craftedCount: number;
  salvagedCount: number;
}

export function createInventoryPack(
  maxSlots = DEFAULT_MAX_INVENTORY_SLOTS,
  maxWeightKg = DEFAULT_MAX_INVENTORY_WEIGHT_KG,
): InventoryPack {
  return {
    maxSlots:
      Number.isFinite(maxSlots) && maxSlots > 0
        ? Math.trunc(maxSlots)
        : DEFAULT_MAX_INVENTORY_SLOTS,
    maxWeightKg:
      Number.isFinite(maxWeightKg) && maxWeightKg > 0
        ? maxWeightKg
        : DEFAULT_MAX_INVENTORY_WEIGHT_KG,
    slots: [],
    weightKg: 0,
    harvestedCount: 0,
    craftedCount: 0,
    salvagedCount: 0,
  };
}

function roundKg(kg: number): number {
  return Number.isFinite(kg) ? Math.round(kg * 1000) / 1000 : 0;
}

function clampSafeCount(count: number): number {
  if (!Number.isFinite(count) || count <= 0) return 0;
  return Math.min(Number.MAX_SAFE_INTEGER, Math.trunc(count));
}

function safeMaxSlots(pack: Readonly<InventoryPack>): number {
  return Number.isFinite(pack.maxSlots) && pack.maxSlots > 0 ? Math.trunc(pack.maxSlots) : 0;
}

function safeMaxWeightKg(pack: Readonly<InventoryPack>): number {
  return Number.isFinite(pack.maxWeightKg) && pack.maxWeightKg > 0 ? pack.maxWeightKg : 0;
}

export function recomputePackWeight(pack: InventoryPack): number {
  let sum = 0;
  for (let i = 0; i < pack.slots.length; i++) {
    const s = pack.slots[i];
    if (!s) continue;
    s.count = clampSafeCount(s.count);
    const unitKg = Number.isFinite(s.unitWeightKg) && s.unitWeightKg >= 0 ? s.unitWeightKg : 0;
    s.unitWeightKg = unitKg;
    s.totalWeightKg = roundKg(unitKg * s.count);
    sum += s.totalWeightKg;
  }
  pack.weightKg = roundKg(sum);
  return pack.weightKg;
}

export function countPackItem(pack: Readonly<InventoryPack>, itemId: string): number {
  if (typeof itemId !== 'string') return 0;
  let total = 0;
  for (let i = 0; i < pack.slots.length; i++) {
    const s = pack.slots[i];
    if (s && s.itemId === itemId && Number.isFinite(s.count) && s.count > 0) {
      total = Math.min(Number.MAX_SAFE_INTEGER, total + Math.trunc(s.count));
    }
  }
  return total;
}

/**
 * Adds up to `count` units of `itemId` respecting stack sizes, slot limits, and carry weight.
 * Never yields partial fractions on non-integer or invalid counts.
 */
export function grantPackItem(
  pack: InventoryPack,
  itemId: string,
  count: number,
  active = true,
): InventoryGrantResult {
  if (!active) {
    const req = Number.isFinite(count) && count > 0 ? clampSafeCount(count) : 0;
    return { granted: 0, remainder: req, reason: 'inactive' };
  }
  if (!Number.isFinite(count) || Math.trunc(count) <= 0) {
    return { granted: 0, remainder: 0, reason: 'invalid-count' };
  }
  const requested = clampSafeCount(count);
  if (typeof itemId !== 'string') {
    return { granted: 0, remainder: requested, reason: 'unknown-item' };
  }
  const def = getInventoryItemDef(itemId);
  if (!def || !(def.maxStack > 0)) {
    return { granted: 0, remainder: requested, reason: 'unknown-item' };
  }

  recomputePackWeight(pack);
  const maxSlots = safeMaxSlots(pack);
  const maxWeight = safeMaxWeightKg(pack);
  const unitKg = Number.isFinite(def.unitWeightKg) && def.unitWeightKg > 0 ? def.unitWeightKg : 0;
  let remaining = requested;
  let granted = 0;
  let stopReason: InventoryGrantResult['reason'] = 'ok';

  // First fill existing partial stacks of this itemId.
  for (let i = 0; i < pack.slots.length && remaining > 0; i++) {
    const slot = pack.slots[i];
    if (!slot || slot.itemId !== itemId || slot.count >= slot.maxStack) continue;
    const roomStack = slot.maxStack - slot.count;
    const rawRoomWeight =
      unitKg > 0 ? Math.floor((maxWeight - pack.weightKg + 1e-6) / unitKg) : roomStack;
    const roomWeight = Number.isFinite(rawRoomWeight) ? Math.max(0, rawRoomWeight) : 0;
    const add = Math.min(remaining, roomStack, roomWeight);
    if (!(add > 0)) {
      stopReason = 'weight-limit';
      break;
    }
    slot.count += add;
    slot.totalWeightKg = roundKg(slot.count * slot.unitWeightKg);
    pack.weightKg = roundKg(pack.weightKg + add * unitKg);
    remaining -= add;
    granted += add;
    if (remaining > 0 && roomWeight < Math.min(remaining + add, roomStack)) {
      stopReason = 'weight-limit';
      break;
    }
  }

  // Open new stacks if space & weight permit.
  while (remaining > 0 && stopReason === 'ok') {
    if (pack.slots.length >= maxSlots) {
      stopReason = 'pack-full';
      break;
    }
    const rawRoomWeight =
      unitKg > 0 ? Math.floor((maxWeight - pack.weightKg + 1e-6) / unitKg) : remaining;
    const roomWeight = Number.isFinite(rawRoomWeight) ? Math.max(0, rawRoomWeight) : 0;
    const add = Math.min(remaining, def.maxStack, roomWeight);
    if (!(add > 0)) {
      stopReason = 'weight-limit';
      break;
    }
    pack.slots.push({
      itemId: def.id,
      label: def.label,
      kind: def.kind,
      count: add,
      maxStack: def.maxStack,
      unitWeightKg: unitKg,
      totalWeightKg: roundKg(add * unitKg),
    });
    pack.weightKg = roundKg(pack.weightKg + add * unitKg);
    remaining -= add;
    granted += add;
  }

  recomputePackWeight(pack);
  if (remaining > 0 && stopReason === 'ok') stopReason = 'pack-full';
  return {
    granted,
    remainder: remaining,
    reason: remaining === 0 ? 'ok' : stopReason,
  };
}

/** Removes up to `count` units of `itemId` across matching stacks cleanly. */
export function removePackItem(pack: InventoryPack, itemId: string, count: number): number {
  if (typeof itemId !== 'string' || !Number.isFinite(count) || Math.trunc(count) <= 0) return 0;
  let remaining = clampSafeCount(count);
  let removed = 0;
  for (let i = pack.slots.length - 1; i >= 0 && remaining > 0; i--) {
    const slot = pack.slots[i];
    if (!slot || slot.itemId !== itemId) continue;
    const safeCount = clampSafeCount(slot.count);
    if (safeCount <= 0) {
      pack.slots.splice(i, 1);
      continue;
    }
    const take = Math.min(remaining, safeCount);
    slot.count = safeCount - take;
    remaining -= take;
    removed += take;
    if (slot.count <= 0) {
      pack.slots.splice(i, 1);
    }
  }
  recomputePackWeight(pack);
  return removed;
}

/** Drops up to `count` items (or entire stack if omitted) from slot `slotIndex`. */
export function dropPackSlot(
  pack: InventoryPack,
  slotIndex: number,
  count?: number,
): InventoryDropBundleEntry | null {
  if (!Number.isInteger(slotIndex) || slotIndex < 0 || slotIndex >= pack.slots.length) return null;
  const slot = pack.slots[slotIndex];
  if (!slot || !Number.isFinite(slot.count) || slot.count <= 0) return null;
  const available = clampSafeCount(slot.count);
  let take: number;
  if (count === undefined) {
    take = available;
  } else {
    if (!Number.isFinite(count) || Math.trunc(count) <= 0) return null;
    take = Math.min(available, Math.trunc(count));
  }
  const itemId = slot.itemId;
  slot.count = available - take;
  if (slot.count <= 0) {
    pack.slots.splice(slotIndex, 1);
  }
  recomputePackWeight(pack);
  return { itemId, count: take };
}

/** Atomically validates station, ingredients, slots, and weight before crafting a recipe. */
export function craftPackRecipe(
  pack: InventoryPack,
  recipeId: string,
  sheltered: boolean,
  active = true,
): InventoryCraftResult {
  if (!active) return { crafted: false, reason: 'inactive' };
  if (typeof recipeId !== 'string') return { crafted: false, reason: 'unknown-recipe' };
  const recipe = getInventoryRecipeDef(recipeId);
  if (!recipe || !(recipe.outputCount > 0)) return { crafted: false, reason: 'unknown-recipe' };
  if (recipe.station === 'shelter' && !sheltered) {
    return { crafted: false, reason: 'requires-shelter' };
  }

  recomputePackWeight(pack);
  const maxSlots = safeMaxSlots(pack);
  const maxWeight = safeMaxWeightKg(pack);
  let consumedWeight = 0;
  let freedSlots = 0;

  for (let i = 0; i < recipe.inputs.length; i++) {
    const req = recipe.inputs[i];
    if (!req) continue;
    const have = countPackItem(pack, req.itemId);
    if (have < req.count) return { crafted: false, reason: 'missing-inputs' };
    const def = getInventoryItemDef(req.itemId);
    if (def && Number.isFinite(def.unitWeightKg) && def.unitWeightKg > 0) {
      consumedWeight += def.unitWeightKg * req.count;
    }

    // Count exact slots emptied by consuming req.count (matching removePackItem backwards drain).
    let rem = req.count;
    for (let sIdx = pack.slots.length - 1; sIdx >= 0 && rem > 0; sIdx--) {
      const slot = pack.slots[sIdx];
      if (!slot || slot.itemId !== req.itemId) continue;
      if (slot.count <= rem) freedSlots++;
      rem -= slot.count;
    }
  }

  const outDef = getInventoryItemDef(recipe.outputItemId);
  if (!outDef || !(outDef.maxStack > 0)) return { crafted: false, reason: 'unknown-recipe' };
  const postConsumeWeight = roundKg(Math.max(0, pack.weightKg - consumedWeight));
  const outUnitKg =
    Number.isFinite(outDef.unitWeightKg) && outDef.unitWeightKg > 0 ? outDef.unitWeightKg : 0;
  const projectedWeight = postConsumeWeight + outUnitKg * recipe.outputCount;
  if (!Number.isFinite(projectedWeight) || projectedWeight > maxWeight + 1e-6) {
    return { crafted: false, reason: 'weight-limit' };
  }

  // Check if output stacks cleanly into remaining partial output stack or freed/new slot.
  let absorb = 0;
  for (let i = 0; i < pack.slots.length; i++) {
    const slot = pack.slots[i];
    if (slot && slot.itemId === outDef.id && slot.count < slot.maxStack) {
      absorb += slot.maxStack - slot.count;
    }
  }
  const newSlotsNeeded =
    recipe.outputCount <= absorb ? 0 : Math.ceil((recipe.outputCount - absorb) / outDef.maxStack);
  if (pack.slots.length - freedSlots + newSlotsNeeded > maxSlots) {
    return { crafted: false, reason: 'pack-full' };
  }

  // Commit atomically.
  for (let i = 0; i < recipe.inputs.length; i++) {
    const req = recipe.inputs[i];
    if (req) removePackItem(pack, req.itemId, req.count);
  }
  grantPackItem(pack, recipe.outputItemId, recipe.outputCount, true);
  pack.craftedCount = clampSafeCount(pack.craftedCount + 1);
  return {
    crafted: true,
    reason: 'ok',
    outputItemId: recipe.outputItemId,
    outputCount: recipe.outputCount,
  };
}

/** Consumes one edible ration, flask, or warmth torch/wrap from pack (by slotIndex or itemId). */
export function consumePackItem(
  pack: InventoryPack,
  slotOrItemId: number | string,
  active = true,
): InventoryConsumeOutcome {
  if (!active) {
    return { consumed: false, nutritionGain: 0, hydrationGain: 0, warmthGain: 0 };
  }
  let slot: InventorySlot | undefined;
  let slotIndex = -1;
  if (typeof slotOrItemId === 'number') {
    if (Number.isInteger(slotOrItemId) && slotOrItemId >= 0 && slotOrItemId < pack.slots.length) {
      slotIndex = slotOrItemId;
      slot = pack.slots[slotIndex];
    }
  } else if (typeof slotOrItemId === 'string') {
    for (let i = 0; i < pack.slots.length; i++) {
      if (pack.slots[i]?.itemId === slotOrItemId) {
        slotIndex = i;
        slot = pack.slots[i];
        break;
      }
    }
  }
  if (!slot || !Number.isFinite(slot.count) || slot.count <= 0) {
    return { consumed: false, nutritionGain: 0, hydrationGain: 0, warmthGain: 0 };
  }
  const def = getInventoryItemDef(slot.itemId);
  const nutritionGain = def?.edibleNutrition ?? 0;
  const hydrationGain = def?.edibleHydration ?? 0;
  const warmthGain = def?.warmthBoost ?? 0;
  if (nutritionGain <= 0 && hydrationGain <= 0 && warmthGain <= 0) {
    return { consumed: false, nutritionGain: 0, hydrationGain: 0, warmthGain: 0 };
  }
  const dropped = dropPackSlot(pack, slotIndex, 1);
  if (!dropped) {
    return { consumed: false, nutritionGain: 0, hydrationGain: 0, warmthGain: 0 };
  }
  return {
    consumed: true,
    itemId: dropped.itemId,
    nutritionGain,
    hydrationGain,
    warmthGain,
  };
}

/** Populates recipe craftability flags in place onto `out` without allocating each tick. */
export function syncRecipeStatusList(
  pack: Readonly<InventoryPack>,
  sheltered: boolean,
  out: InventoryRecipeStatus[],
): void {
  if (out.length !== INVENTORY_RECIPES.length) {
    out.length = 0;
    for (let i = 0; i < INVENTORY_RECIPES.length; i++) {
      const r = INVENTORY_RECIPES[i];
      if (!r) continue;
      const outDef = getInventoryItemDef(r.outputItemId);
      out.push({
        id: r.id,
        label: r.label,
        station: r.station,
        inputs: r.inputs,
        outputItemId: r.outputItemId,
        outputLabel: outDef?.label ?? r.outputItemId,
        outputCount: r.outputCount,
        craftable: false,
      });
    }
  }
  for (let i = 0; i < INVENTORY_RECIPES.length; i++) {
    const r = INVENTORY_RECIPES[i];
    const target = out[i];
    if (!r || !target) continue;
    let ok = r.station === 'hand' || sheltered;
    for (let k = 0; ok && k < r.inputs.length; k++) {
      const req = r.inputs[k];
      if (req && countPackItem(pack, req.itemId) < req.count) ok = false;
    }
    target.craftable = ok;
  }
}

export function exportInventorySnapshot(pack: Readonly<InventoryPack>): InventorySnapshot {
  const slots: InventoryDropBundleEntry[] = [];
  for (let i = 0; i < pack.slots.length; i++) {
    const s = pack.slots[i];
    if (s && Number.isFinite(s.count) && s.count > 0) {
      slots.push({ itemId: s.itemId, count: clampSafeCount(s.count) });
    }
  }
  return {
    v: INVENTORY_SNAPSHOT_VERSION,
    maxSlots: safeMaxSlots(pack),
    maxWeightKg: safeMaxWeightKg(pack),
    harvestedCount: clampSafeCount(pack.harvestedCount),
    craftedCount: clampSafeCount(pack.craftedCount),
    salvagedCount: clampSafeCount(pack.salvagedCount),
    slots,
  };
}

export function importInventorySnapshot(pack: InventoryPack, raw: unknown): boolean {
  if (!raw || typeof raw !== 'object') return false;
  const s = raw as Partial<InventorySnapshot>;
  if (s.v !== INVENTORY_SNAPSHOT_VERSION || !Array.isArray(s.slots)) return false;
  pack.slots.length = 0;
  pack.weightKg = 0;
  const maxEntries = Math.min(
    s.slots.length,
    Math.min(16_384, Math.max(256, safeMaxSlots(pack) * 8)),
  );
  for (let i = 0; i < maxEntries; i++) {
    const entry = s.slots[i] as Partial<InventoryDropBundleEntry> | undefined;
    if (!entry || typeof entry.itemId !== 'string') continue;
    if (typeof entry.count !== 'number' || !Number.isFinite(entry.count)) continue;
    grantPackItem(pack, entry.itemId, Math.trunc(entry.count), true);
  }
  pack.harvestedCount =
    typeof s.harvestedCount === 'number' && Number.isFinite(s.harvestedCount)
      ? clampSafeCount(s.harvestedCount)
      : 0;
  pack.craftedCount =
    typeof s.craftedCount === 'number' && Number.isFinite(s.craftedCount)
      ? clampSafeCount(s.craftedCount)
      : 0;
  pack.salvagedCount =
    typeof s.salvagedCount === 'number' && Number.isFinite(s.salvagedCount)
      ? clampSafeCount(s.salvagedCount)
      : 0;
  recomputePackWeight(pack);
  return true;
}
