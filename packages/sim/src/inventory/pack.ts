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

/** Maximum slot entries scanned by `importInventorySnapshot` (DoS guard). */
export const MAX_INVENTORY_IMPORT_SLOTS = 256;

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
  if (!Number.isFinite(kg)) return 0;
  const scaled = kg * 1000;
  return Number.isFinite(scaled) ? Math.round(scaled) / 1000 : kg;
}

function clampSafeCount(count: number): number {
  return Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, Math.trunc(count)));
}

function isValidPack(pack: Readonly<InventoryPack> | null | undefined): pack is InventoryPack {
  return Boolean(pack && typeof pack === 'object' && Array.isArray(pack.slots));
}

export function recomputePackWeight(pack: InventoryPack): number {
  if (!isValidPack(pack)) return 0;
  let sum = 0;
  for (let i = 0; i < pack.slots.length; i++) {
    const s = pack.slots[i];
    if (!s) continue;
    const unitKg = Number.isFinite(s.unitWeightKg) && s.unitWeightKg >= 0 ? s.unitWeightKg : 0;
    const cnt = Number.isFinite(s.count) && s.count > 0 ? s.count : 0;
    const w = roundKg(unitKg * cnt);
    s.totalWeightKg = w;
    if (Number.isFinite(sum + w)) sum += w;
  }
  pack.weightKg = roundKg(sum);
  return pack.weightKg;
}

export function countPackItem(pack: Readonly<InventoryPack>, itemId: string): number {
  if (!isValidPack(pack) || typeof itemId !== 'string') return 0;
  let total = 0;
  for (let i = 0; i < pack.slots.length; i++) {
    const s = pack.slots[i];
    if (s && s.itemId === itemId && Number.isFinite(s.count) && s.count > 0) {
      total += s.count;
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
  if (!active || !isValidPack(pack)) {
    const req = Number.isFinite(count) && count > 0 ? clampSafeCount(count) : 0;
    return { granted: 0, remainder: req, reason: 'inactive' };
  }
  if (!Number.isFinite(count) || Math.trunc(count) <= 0) {
    return { granted: 0, remainder: 0, reason: 'invalid-count' };
  }
  const requested = clampSafeCount(count);
  const def = typeof itemId === 'string' ? getInventoryItemDef(itemId) : undefined;
  if (!def) {
    return { granted: 0, remainder: requested, reason: 'unknown-item' };
  }

  const safeMaxSlots =
    Number.isFinite(pack.maxSlots) && pack.maxSlots > 0
      ? Math.trunc(pack.maxSlots)
      : DEFAULT_MAX_INVENTORY_SLOTS;
  const safeMaxWeightKg =
    Number.isFinite(pack.maxWeightKg) && pack.maxWeightKg > 0
      ? pack.maxWeightKg
      : DEFAULT_MAX_INVENTORY_WEIGHT_KG;
  recomputePackWeight(pack);

  let remaining = requested;
  let granted = 0;
  let stopReason: InventoryGrantResult['reason'] = 'ok';

  // First fill existing partial stacks of this itemId.
  for (let i = 0; i < pack.slots.length && remaining > 0; i++) {
    const slot = pack.slots[i];
    if (!slot || slot.itemId !== itemId || slot.count >= slot.maxStack) continue;
    const roomStack = slot.maxStack - slot.count;
    const roomWeight =
      def.unitWeightKg > 0
        ? Math.floor((safeMaxWeightKg - pack.weightKg + 1e-6) / def.unitWeightKg)
        : roomStack;
    const add = Math.min(remaining, roomStack, Math.max(0, roomWeight));
    if (add <= 0) {
      stopReason = 'weight-limit';
      break;
    }
    slot.count += add;
    slot.totalWeightKg = roundKg(slot.count * slot.unitWeightKg);
    pack.weightKg = roundKg(pack.weightKg + add * def.unitWeightKg);
    remaining -= add;
    granted += add;
    if (add < remaining + add && roomWeight < Math.min(remaining + add, roomStack)) {
      stopReason = 'weight-limit';
      break;
    }
  }

  // Open new stacks if space & weight permit.
  while (remaining > 0 && stopReason === 'ok') {
    if (pack.slots.length >= safeMaxSlots) {
      stopReason = 'pack-full';
      break;
    }
    const roomWeight =
      def.unitWeightKg > 0
        ? Math.floor((safeMaxWeightKg - pack.weightKg + 1e-6) / def.unitWeightKg)
        : remaining;
    const add = Math.min(remaining, def.maxStack, Math.max(0, roomWeight));
    if (add <= 0) {
      stopReason = 'weight-limit';
      break;
    }
    pack.slots.push({
      itemId: def.id,
      label: def.label,
      kind: def.kind,
      count: add,
      maxStack: def.maxStack,
      unitWeightKg: def.unitWeightKg,
      totalWeightKg: roundKg(add * def.unitWeightKg),
    });
    pack.weightKg = roundKg(pack.weightKg + add * def.unitWeightKg);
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
  if (
    !isValidPack(pack) ||
    typeof itemId !== 'string' ||
    !Number.isFinite(count) ||
    Math.trunc(count) <= 0
  ) {
    return 0;
  }
  let remaining = Math.trunc(count);
  let removed = 0;
  for (let i = pack.slots.length - 1; i >= 0 && remaining > 0; i--) {
    const slot = pack.slots[i];
    if (!slot || slot.itemId !== itemId) continue;
    const take = Math.min(remaining, slot.count);
    slot.count -= take;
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
  if (
    !isValidPack(pack) ||
    !Number.isInteger(slotIndex) ||
    slotIndex < 0 ||
    slotIndex >= pack.slots.length
  ) {
    return null;
  }
  const slot = pack.slots[slotIndex];
  if (!slot) return null;
  let take: number;
  if (count === undefined) {
    take = slot.count;
  } else {
    if (!Number.isFinite(count) || Math.trunc(count) <= 0) return null;
    take = Math.min(slot.count, Math.trunc(count));
  }
  const itemId = slot.itemId;
  slot.count -= take;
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
  if (!active || !isValidPack(pack)) return { crafted: false, reason: 'inactive' };
  const recipe = typeof recipeId === 'string' ? getInventoryRecipeDef(recipeId) : undefined;
  if (!recipe) return { crafted: false, reason: 'unknown-recipe' };
  if (recipe.station === 'shelter' && !sheltered) {
    return { crafted: false, reason: 'requires-shelter' };
  }

  recomputePackWeight(pack);
  let consumedWeight = 0;
  let freedSlots = 0;

  for (let i = 0; i < recipe.inputs.length; i++) {
    const req = recipe.inputs[i];
    if (!req) continue;
    const have = countPackItem(pack, req.itemId);
    if (have < req.count) return { crafted: false, reason: 'missing-inputs' };
    const def = getInventoryItemDef(req.itemId);
    if (def) consumedWeight += def.unitWeightKg * req.count;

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
  if (!outDef) return { crafted: false, reason: 'unknown-recipe' };
  const postConsumeWeight = roundKg(Math.max(0, pack.weightKg - consumedWeight));
  const projectedWeight = postConsumeWeight + outDef.unitWeightKg * recipe.outputCount;
  if (projectedWeight > pack.maxWeightKg + 1e-6) {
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
  if (pack.slots.length - freedSlots + newSlotsNeeded > pack.maxSlots) {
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
  if (!active || !isValidPack(pack)) {
    return { consumed: false, nutritionGain: 0, hydrationGain: 0, warmthGain: 0 };
  }
  let slot: InventorySlot | undefined;
  let slotIndex = -1;
  if (typeof slotOrItemId === 'number') {
    if (Number.isInteger(slotOrItemId) && slotOrItemId >= 0 && slotOrItemId < pack.slots.length) {
      slotIndex = slotOrItemId;
      slot = pack.slots[slotIndex];
    }
  } else {
    for (let i = 0; i < pack.slots.length; i++) {
      if (pack.slots[i]?.itemId === slotOrItemId) {
        slotIndex = i;
        slot = pack.slots[i];
        break;
      }
    }
  }
  if (!slot) {
    return { consumed: false, nutritionGain: 0, hydrationGain: 0, warmthGain: 0 };
  }
  const def = getInventoryItemDef(slot.itemId);
  const nutritionGain = def?.edibleNutrition ?? 0;
  const hydrationGain = def?.edibleHydration ?? 0;
  const warmthGain = def?.warmthBoost ?? 0;
  if (nutritionGain <= 0 && hydrationGain <= 0 && warmthGain <= 0) {
    return { consumed: false, nutritionGain: 0, hydrationGain: 0, warmthGain: 0 };
  }
  const itemId = slot.itemId;
  dropPackSlot(pack, slotIndex, 1);
  return {
    consumed: true,
    itemId,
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
  if (!isValidPack(pack) || !Array.isArray(out)) return;
  if (out.length === 0) {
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
  if (!isValidPack(pack)) {
    return {
      v: INVENTORY_SNAPSHOT_VERSION,
      maxSlots: DEFAULT_MAX_INVENTORY_SLOTS,
      maxWeightKg: DEFAULT_MAX_INVENTORY_WEIGHT_KG,
      harvestedCount: 0,
      craftedCount: 0,
      salvagedCount: 0,
      slots: [],
    };
  }
  const slots: InventoryDropBundleEntry[] = [];
  for (let i = 0; i < pack.slots.length; i++) {
    const s = pack.slots[i];
    if (s && s.count > 0) slots.push({ itemId: s.itemId, count: s.count });
  }
  return {
    v: INVENTORY_SNAPSHOT_VERSION,
    maxSlots: pack.maxSlots,
    maxWeightKg: pack.maxWeightKg,
    harvestedCount: pack.harvestedCount,
    craftedCount: pack.craftedCount,
    salvagedCount: pack.salvagedCount,
    slots,
  };
}

export function importInventorySnapshot(pack: InventoryPack, raw: unknown): boolean {
  if (!isValidPack(pack) || !raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  if (!Object.hasOwn(raw, 'v') || !Object.hasOwn(raw, 'slots')) return false;
  const s = raw as Partial<InventorySnapshot>;
  if (s.v !== INVENTORY_SNAPSHOT_VERSION || !Array.isArray(s.slots)) return false;
  pack.slots.length = 0;
  pack.weightKg = 0;
  const scanLimit = Math.min(s.slots.length, MAX_INVENTORY_IMPORT_SLOTS);
  for (let i = 0; i < scanLimit; i++) {
    const entry = s.slots[i] as Partial<InventoryDropBundleEntry> | undefined;
    if (
      !entry ||
      typeof entry !== 'object' ||
      Array.isArray(entry) ||
      !Object.hasOwn(entry, 'itemId') ||
      !Object.hasOwn(entry, 'count')
    ) {
      continue;
    }
    if (typeof entry.itemId !== 'string') continue;
    if (typeof entry.count !== 'number' || !Number.isFinite(entry.count)) continue;
    grantPackItem(pack, entry.itemId, Math.trunc(entry.count), true);
  }
  pack.harvestedCount =
    Object.hasOwn(s, 'harvestedCount') &&
    typeof s.harvestedCount === 'number' &&
    Number.isFinite(s.harvestedCount)
      ? clampSafeCount(s.harvestedCount)
      : 0;
  pack.craftedCount =
    Object.hasOwn(s, 'craftedCount') &&
    typeof s.craftedCount === 'number' &&
    Number.isFinite(s.craftedCount)
      ? clampSafeCount(s.craftedCount)
      : 0;
  pack.salvagedCount =
    Object.hasOwn(s, 'salvagedCount') &&
    typeof s.salvagedCount === 'number' &&
    Number.isFinite(s.salvagedCount)
      ? clampSafeCount(s.salvagedCount)
      : 0;
  recomputePackWeight(pack);
  return true;
}
