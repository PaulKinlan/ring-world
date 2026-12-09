// Auto-discovered M5 opt-in Inventory system (`order: 232`, strictly dormant unless
// `?flags=survival` or `setInventoryEnabled(world, true)`).
import type { RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { System, World } from '../core/types.ts';
import { getInventoryItemDef, resolveDugMaterialItemId } from './catalog.ts';
import {
  consumePackItem,
  craftPackRecipe,
  createInventoryPack,
  dropPackSlot,
  exportInventorySnapshot,
  grantPackItem,
  type InventoryPack,
  importInventorySnapshot,
  recomputePackWeight,
  syncRecipeStatusList,
} from './pack.ts';
import {
  DEFAULT_MAX_INVENTORY_SLOTS,
  DEFAULT_MAX_INVENTORY_WEIGHT_KG,
  type InventoryConsumeOutcome,
  type InventoryCraftResult,
  type InventoryDropBundleEntry,
  type InventoryGrantResult,
  type InventoryHudDetail,
  type InventoryRecipeStatus,
  type InventorySnapshot,
  SIM_SURVIVAL_FLAG,
} from './types.ts';

interface InventoryRuntime {
  readonly pack: InventoryPack;
  readonly recipeStatuses: InventoryRecipeStatus[];
  readonly hudDetail: InventoryHudDetail;
  lastRing: RingSpec | null;
  enabledOverride: boolean | undefined;
  sheltered: boolean;
}

const runtimes = new WeakMap<World, InventoryRuntime>();

function syncRingState(rt: InventoryRuntime, world: World): void {
  const ring = world.ring;
  if (rt.lastRing === ring) return;
  if (rt.lastRing !== null) {
    rt.pack.slots.length = 0;
    rt.pack.weightKg = 0;
    rt.pack.harvestedCount = 0;
    rt.pack.craftedCount = 0;
    rt.pack.salvagedCount = 0;
    rt.sheltered = false;
  }
  rt.lastRing = ring;
}

function getOrCreateRuntime(world: World): InventoryRuntime {
  let rt = runtimes.get(world);
  if (!rt) {
    const pack = createInventoryPack(DEFAULT_MAX_INVENTORY_SLOTS, DEFAULT_MAX_INVENTORY_WEIGHT_KG);
    const recipeStatuses: InventoryRecipeStatus[] = [];
    const active = world.flags.has(SIM_SURVIVAL_FLAG);
    syncRecipeStatusList(pack, false, recipeStatuses);
    rt = {
      pack,
      recipeStatuses,
      lastRing: world.ring,
      enabledOverride: undefined,
      sheltered: false,
      hudDetail: {
        active,
        visible: active,
        maxSlots: pack.maxSlots,
        usedSlots: 0,
        weightKg: 0,
        maxWeightKg: pack.maxWeightKg,
        overloaded: false,
        sheltered: false,
        slots: pack.slots,
        recipes: recipeStatuses,
        harvestedCount: 0,
        craftedCount: 0,
        salvagedCount: 0,
        dropOnDeathPolicy: 'drop-shelter',
      },
    };
    runtimes.set(world, rt);
  }
  syncRingState(rt, world);
  return rt;
}

function syncHudDetail(world: World, rt: InventoryRuntime): InventoryHudDetail {
  const active = inventoryEnabled(world);
  const d = rt.hudDetail;
  d.active = active;
  d.visible = active;
  d.maxSlots = rt.pack.maxSlots;
  d.usedSlots = rt.pack.slots.length;
  d.weightKg = rt.pack.weightKg;
  d.maxWeightKg = rt.pack.maxWeightKg;
  d.overloaded = rt.pack.weightKg >= rt.pack.maxWeightKg - 0.01;
  d.sheltered = rt.sheltered;
  d.harvestedCount = rt.pack.harvestedCount;
  d.craftedCount = rt.pack.craftedCount;
  d.salvagedCount = rt.pack.salvagedCount;
  syncRecipeStatusList(rt.pack, rt.sheltered, rt.recipeStatuses);
  return d;
}

/** True when opt-in survival inventory is active on `world`. */
export function inventoryEnabled(world: World): boolean {
  const rt = runtimes.get(world);
  if (rt && rt.enabledOverride !== undefined) return rt.enabledOverride;
  return world.flags.has(SIM_SURVIVAL_FLAG);
}

/** Programmatically enables or clears override for survival inventory on `world`. */
export function setInventoryEnabled(world: World, enabled: boolean | undefined): void {
  const rt = getOrCreateRuntime(world);
  rt.enabledOverride = enabled;
  syncHudDetail(world, rt);
}

/** Sets whether the explorer is near a shelter crafting station (`27-survival.md`). */
export function setInventorySheltered(world: World, sheltered: boolean): void {
  const rt = getOrCreateRuntime(world);
  rt.sheltered = Boolean(sheltered);
  syncHudDetail(world, rt);
}

/** Returns mutable pack state (primarily for tests/snapshots). */
export function getInventoryPack(world: World): InventoryPack {
  return getOrCreateRuntime(world).pack;
}

/** Returns zero-allocation UI-ready HUD detail mirroring `ui-inventory`. */
export function getInventoryHudDetail(world: World): InventoryHudDetail {
  const rt = getOrCreateRuntime(world);
  return syncHudDetail(world, rt);
}

/** Yields pack materials from dug terrain (`foundation` yields nothing per 27-survival.md). */
export function grantDugMaterial(
  world: World,
  materialName: string,
  count = 1,
): InventoryGrantResult {
  const rt = getOrCreateRuntime(world);
  if (!inventoryEnabled(world)) {
    const req = Number.isFinite(count) && count > 0 ? Math.trunc(count) : 0;
    return { granted: 0, remainder: req, reason: 'inactive' };
  }
  if (!Number.isFinite(count) || Math.trunc(count) <= 0) {
    return { granted: 0, remainder: 0, reason: 'invalid-count' };
  }
  const itemId = resolveDugMaterialItemId(materialName);
  if (!itemId) {
    const norm = materialName.trim().toLowerCase();
    const isFoundation = norm === 'foundation' || norm === 'scrith';
    return {
      granted: 0,
      remainder: Math.trunc(count),
      reason: isFoundation ? 'foundation-unbreakable' : 'unknown-item',
    };
  }
  const res = grantPackItem(rt.pack, itemId, count, true);
  if (res.granted > 0) {
    obs.event('inventory.dig_yield', { itemId, granted: res.granted });
  }
  syncHudDetail(world, rt);
  return res;
}

/** Harvests native ring flora (`reed-fibre`, `resin-wood`, `native-fruit`, `moss-kelp`). */
export function harvestNativeFlora(world: World, itemId: string, count = 1): InventoryGrantResult {
  const rt = getOrCreateRuntime(world);
  const active = inventoryEnabled(world);
  if (!active) {
    const req = Number.isFinite(count) && count > 0 ? Math.trunc(count) : 0;
    return { granted: 0, remainder: req, reason: 'inactive' };
  }
  if (!Number.isFinite(count) || Math.trunc(count) <= 0) {
    return { granted: 0, remainder: 0, reason: 'invalid-count' };
  }
  const def = getInventoryItemDef(itemId);
  if (def && def.kind !== 'flora') {
    return { granted: 0, remainder: Math.trunc(count), reason: 'unknown-item' };
  }
  const res = grantPackItem(rt.pack, itemId, count, true);
  if (res.granted > 0) {
    rt.pack.harvestedCount += res.granted;
    obs.event('inventory.harvest', { itemId, granted: res.granted });
  }
  syncHudDetail(world, rt);
  return res;
}

/** Recovers rare builders' salvage (`builder-alloy`, `conduit-cell`, `resonator-shard`). */
export function salvageBuildersRuins(
  world: World,
  itemId: string,
  count = 1,
): InventoryGrantResult {
  const rt = getOrCreateRuntime(world);
  const active = inventoryEnabled(world);
  if (!active) {
    const req = Number.isFinite(count) && count > 0 ? Math.trunc(count) : 0;
    return { granted: 0, remainder: req, reason: 'inactive' };
  }
  if (!Number.isFinite(count) || Math.trunc(count) <= 0) {
    return { granted: 0, remainder: 0, reason: 'invalid-count' };
  }
  const def = getInventoryItemDef(itemId);
  if (def && def.kind !== 'salvage') {
    return { granted: 0, remainder: Math.trunc(count), reason: 'unknown-item' };
  }
  const res = grantPackItem(rt.pack, itemId, count, true);
  if (res.granted > 0) {
    rt.pack.salvagedCount += res.granted;
    obs.event('inventory.salvage', { itemId, granted: res.granted });
  }
  syncHudDetail(world, rt);
  return res;
}

/** Crafts a hand or shelter recipe atomically. */
export function craftInventoryRecipe(
  world: World,
  recipeId: string,
  shelteredOverride?: boolean,
): InventoryCraftResult {
  const rt = getOrCreateRuntime(world);
  const sheltered = shelteredOverride ?? rt.sheltered;
  const res = craftPackRecipe(rt.pack, recipeId, sheltered, inventoryEnabled(world));
  if (res.crafted) {
    obs.event('inventory.craft', { recipeId, outputItemId: res.outputItemId });
  }
  syncHudDetail(world, rt);
  return res;
}

/** Consumes one ration, flask, or ember warmth item by slot index or itemId. */
export function consumeInventoryItem(
  world: World,
  slotOrItemId: number | string,
): InventoryConsumeOutcome {
  const rt = getOrCreateRuntime(world);
  const out = consumePackItem(rt.pack, slotOrItemId, inventoryEnabled(world));
  if (out.consumed && out.itemId) {
    obs.event('inventory.consume', {
      itemId: out.itemId,
      nutritionGain: out.nutritionGain,
      hydrationGain: out.hydrationGain,
      warmthGain: out.warmthGain,
    });
  }
  syncHudDetail(world, rt);
  return out;
}

/** Drops items from a single pack slot cleanly. */
export function dropInventorySlot(
  world: World,
  slotIndex: number,
  count?: number,
): InventoryDropBundleEntry | null {
  const rt = getOrCreateRuntime(world);
  if (!inventoryEnabled(world)) return null;
  const dropped = dropPackSlot(rt.pack, slotIndex, count);
  if (dropped) {
    obs.event('inventory.drop', { itemId: dropped.itemId, count: dropped.count });
  }
  syncHudDetail(world, rt);
  return dropped;
}

/** Empties pack cleanly on S3a incapacitation/drop policy and returns the dropped bundle. */
export function dropAllInventoryAt(world: World): InventoryDropBundleEntry[] {
  const rt = getOrCreateRuntime(world);
  if (!inventoryEnabled(world)) return [];
  const bundle: InventoryDropBundleEntry[] = [];
  for (let i = 0; i < rt.pack.slots.length; i++) {
    const s = rt.pack.slots[i];
    if (s && s.count > 0) bundle.push({ itemId: s.itemId, count: s.count });
  }
  rt.pack.slots.length = 0;
  recomputePackWeight(rt.pack);
  if (bundle.length > 0) {
    obs.event('inventory.drop_all', { slotCount: bundle.length });
  }
  syncHudDetail(world, rt);
  return bundle;
}

export function exportWorldInventorySnapshot(world: World): InventorySnapshot {
  return exportInventorySnapshot(getOrCreateRuntime(world).pack);
}

export function importWorldInventorySnapshot(world: World, snap: unknown): boolean {
  const rt = getOrCreateRuntime(world);
  const ok = importInventorySnapshot(rt.pack, snap);
  if (ok) syncHudDetail(world, rt);
  return ok;
}

/** Auto-discovered survival inventory system (`order: 232`). Zero per-tick heap allocations. */
export const system: System = {
  name: 'inventory',
  order: 232,
  tick(world: World): void {
    const rt = runtimes.get(world);
    if (rt) syncRingState(rt, world);
    if (!inventoryEnabled(world)) {
      if (rt) {
        rt.hudDetail.active = false;
        rt.hudDetail.visible = false;
      }
      return;
    }
    if (rt) syncHudDetail(world, rt);
  },
};
