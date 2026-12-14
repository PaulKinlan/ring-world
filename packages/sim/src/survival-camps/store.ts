// Pack-shaped camp cache helpers supporting both `@arcward/content` survival items and
// `@arcward/sim` inventory packs without adding cross-package dependencies (#5962).
import {
  countPackItem,
  createInventoryPack,
  getInventoryItemDef,
  INVENTORY_SNAPSHOT_VERSION,
  type InventoryItemKind,
  type InventoryPack,
  type InventorySlot,
  type InventorySnapshot,
  MAX_INVENTORY_IMPORT_SLOTS,
  recomputePackWeight,
} from '../inventory/public.ts';
import {
  type CampCatalogItemInput,
  type CampCatalogLike,
  type CampNormalizedItemDef,
  type CampTransferReason,
  type CampTransferResult,
  DEFAULT_CAMP_STORE_SLOTS,
  DEFAULT_CAMP_STORE_WEIGHT_KG,
} from './types.ts';

const BANNED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** Default item definitions aligned with `packages/content/src/survival-items/items/*.json`. */
const BUILTIN_SURVIVAL_ITEM_DEFS: Readonly<Record<string, CampNormalizedItemDef>> = {
  'fire-kit': {
    id: 'fire-kit',
    label: 'Fire Kit',
    kind: 'gear',
    unitWeightKg: 0.6,
    maxStack: 2,
    warmthBoost: 30,
  },
  'lean-to': {
    id: 'lean-to',
    label: 'Lean-To Shelter',
    kind: 'salvage',
    unitWeightKg: 2.5,
    maxStack: 2,
    warmthBoost: 20,
  },
  torch: {
    id: 'torch',
    label: 'Resin Torch',
    kind: 'gear',
    unitWeightKg: 0.7,
    maxStack: 4,
    warmthBoost: 18,
  },
  wood: {
    id: 'wood',
    label: 'Wood',
    kind: 'terrain',
    unitWeightKg: 0.9,
    maxStack: 16,
    warmthBoost: 0,
  },
  rock: {
    id: 'rock',
    label: 'Rock',
    kind: 'terrain',
    unitWeightKg: 1.6,
    maxStack: 16,
    warmthBoost: 0,
  },
  fibre: {
    id: 'fibre',
    label: 'Plant Fibre',
    kind: 'flora',
    unitWeightKg: 0.25,
    maxStack: 24,
    warmthBoost: 0,
  },
  flask: {
    id: 'flask',
    label: 'Clay Flask',
    kind: 'ration',
    unitWeightKg: 0.7,
    maxStack: 2,
    warmthBoost: 0,
  },
  'filter-canteen': {
    id: 'filter-canteen',
    label: 'Filter Canteen',
    kind: 'ration',
    unitWeightKg: 0.9,
    maxStack: 1,
    warmthBoost: 0,
  },
  'trail-ration': {
    id: 'trail-ration',
    label: 'Trail Ration',
    kind: 'ration',
    unitWeightKg: 0.45,
    maxStack: 8,
    warmthBoost: 0,
  },
  'warm-cloak': {
    id: 'warm-cloak',
    label: 'Warm Cloak',
    kind: 'gear',
    unitWeightKg: 1.5,
    maxStack: 1,
    warmthBoost: 40,
  },
  'builder-part': {
    id: 'builder-part',
    label: 'Builder Part',
    kind: 'salvage',
    unitWeightKg: 2.2,
    maxStack: 8,
    warmthBoost: 0,
  },
  salvage: {
    id: 'salvage',
    label: 'Builders Salvage',
    kind: 'salvage',
    unitWeightKg: 1.4,
    maxStack: 12,
    warmthBoost: 0,
  },
  'station-repair-kit': {
    id: 'station-repair-kit',
    label: 'Station Repair Kit',
    kind: 'gear',
    unitWeightKg: 3.2,
    maxStack: 2,
    warmthBoost: 0,
  },
  'survey-lens': {
    id: 'survey-lens',
    label: 'Survey Lens',
    kind: 'gear',
    unitWeightKg: 0.3,
    maxStack: 1,
    warmthBoost: 0,
  },
  'suit-helmet': {
    id: 'suit-helmet',
    label: 'Suit Helmet',
    kind: 'gear',
    unitWeightKg: 1.8,
    maxStack: 1,
    warmthBoost: 15,
  },
  'suit-seal': {
    id: 'suit-seal',
    label: 'Suit Seal',
    kind: 'gear',
    unitWeightKg: 2.4,
    maxStack: 1,
    warmthBoost: 25,
  },
};

function roundKg(v: number): number {
  return Math.round(v * 1000) / 1000;
}

function isSafeItemId(id: unknown): id is string {
  return typeof id === 'string' && id.length > 0 && id.length <= 64 && !BANNED_KEYS.has(id);
}

function mapItemKind(rawKind: string | undefined): InventoryItemKind {
  switch (rawKind) {
    case 'gear':
      return 'gear';
    case 'food':
    case 'water':
    case 'ration':
      return 'ration';
    case 'flora':
      return 'flora';
    case 'part':
    case 'salvage':
      return 'salvage';
    default:
      return 'terrain';
  }
}

function formatFallbackLabel(id: string): string {
  return id
    .split('-')
    .filter((p) => p.length > 0)
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
    .join(' ');
}

function normalizeCatalogEntry(raw: CampCatalogItemInput): CampNormalizedItemDef | null {
  if (!raw || typeof raw !== 'object' || !isSafeItemId(raw.id)) return null;
  const rawWeight =
    typeof raw.unitWeightKg === 'number'
      ? raw.unitWeightKg
      : typeof raw.weightKg === 'number'
        ? raw.weightKg
        : 0.5;
  const unitWeightKg =
    Number.isFinite(rawWeight) && rawWeight >= 0 ? roundKg(Math.min(1000, rawWeight)) : 0.5;
  const rawStack =
    typeof raw.maxStack === 'number' && Number.isFinite(raw.maxStack) && raw.maxStack >= 1
      ? Math.trunc(raw.maxStack)
      : 8;
  const warmthBoost =
    typeof raw.warmthBoost === 'number' && Number.isFinite(raw.warmthBoost)
      ? Math.max(0, raw.warmthBoost)
      : 0;
  return {
    id: raw.id,
    label:
      typeof raw.label === 'string' && raw.label.trim().length > 0
        ? raw.label
        : formatFallbackLabel(raw.id),
    kind: mapItemKind(raw.kind),
    unitWeightKg,
    maxStack: Math.max(1, Math.min(999, rawStack)),
    warmthBoost,
  };
}

function findInCatalog(itemId: string, catalog?: CampCatalogLike): CampNormalizedItemDef | null {
  if (!catalog || typeof catalog !== 'object') return null;
  if (catalog instanceof Map) {
    const hit = catalog.get(itemId);
    return hit ? normalizeCatalogEntry(hit) : null;
  }
  if (Array.isArray(catalog)) {
    for (let i = 0; i < catalog.length; i++) {
      const entry = catalog[i] as CampCatalogItemInput | undefined;
      if (entry && entry.id === itemId) return normalizeCatalogEntry(entry);
    }
    return null;
  }
  if ('items' in catalog && Array.isArray((catalog as { items?: unknown }).items)) {
    const items = (catalog as { items: readonly CampCatalogItemInput[] }).items;
    for (let i = 0; i < items.length; i++) {
      const entry = items[i];
      if (entry && entry.id === itemId) return normalizeCatalogEntry(entry);
    }
    return null;
  }
  const rec = catalog as Readonly<Record<string, CampCatalogItemInput>>;
  if (Object.hasOwn(rec, itemId)) {
    const hit = rec[itemId];
    return hit ? normalizeCatalogEntry(hit) : null;
  }
  return null;
}

/** Resolves item metadata from caller catalog (e.g., `loadSurvivalItems`), inventory catalog, or built-ins. */
export function resolveCampItemDef(
  itemId: string,
  catalog?: CampCatalogLike,
): CampNormalizedItemDef | null {
  if (!isSafeItemId(itemId)) return null;
  const fromCaller = findInCatalog(itemId, catalog);
  if (fromCaller) return fromCaller;

  const fromInv = getInventoryItemDef(itemId);
  if (fromInv) {
    return {
      id: fromInv.id,
      label: fromInv.label,
      kind: fromInv.kind,
      unitWeightKg: fromInv.unitWeightKg,
      maxStack: fromInv.maxStack,
      warmthBoost: fromInv.warmthBoost ?? 0,
    };
  }

  if (Object.hasOwn(BUILTIN_SURVIVAL_ITEM_DEFS, itemId)) {
    return BUILTIN_SURVIVAL_ITEM_DEFS[itemId] ?? null;
  }
  return null;
}

/** Allocates an `InventoryPack`-shaped camp store. */
export function createCampStore(
  maxSlots = DEFAULT_CAMP_STORE_SLOTS,
  maxWeightKg = DEFAULT_CAMP_STORE_WEIGHT_KG,
): InventoryPack {
  return createInventoryPack(maxSlots, maxWeightKg);
}

function isPackValid(pack: InventoryPack | null | undefined): pack is InventoryPack {
  return (
    pack != null &&
    typeof pack === 'object' &&
    Array.isArray(pack.slots) &&
    Number.isFinite(pack.maxSlots) &&
    pack.maxSlots > 0 &&
    Number.isFinite(pack.maxWeightKg) &&
    pack.maxWeightKg > 0
  );
}

function canFitInPack(
  pack: InventoryPack,
  def: CampNormalizedItemDef,
  count: number,
  isStore: boolean,
): CampTransferReason {
  recomputePackWeight(pack);
  const weightAdded = roundKg(def.unitWeightKg * count);
  if (pack.weightKg + weightAdded > pack.maxWeightKg + 1e-6) {
    return isStore ? 'store-weight-limit' : 'weight-limit';
  }
  let absorb = 0;
  for (let i = 0; i < pack.slots.length; i++) {
    const slot = pack.slots[i];
    if (slot && slot.itemId === def.id && slot.count < slot.maxStack) {
      absorb += slot.maxStack - slot.count;
    }
  }
  const extraSlots = count <= absorb ? 0 : Math.ceil((count - absorb) / def.maxStack);
  if (pack.slots.length + extraSlots > pack.maxSlots) {
    return isStore ? 'store-full' : 'pack-full';
  }
  return 'ok';
}

function addExactToPack(pack: InventoryPack, def: CampNormalizedItemDef, count: number): void {
  let remaining = count;
  for (let i = 0; i < pack.slots.length && remaining > 0; i++) {
    const slot = pack.slots[i];
    if (!slot || slot.itemId !== def.id) continue;
    const room = slot.maxStack - slot.count;
    if (room <= 0) continue;
    const add = Math.min(remaining, room);
    slot.count += add;
    slot.totalWeightKg = roundKg(slot.count * slot.unitWeightKg);
    remaining -= add;
  }
  while (remaining > 0 && pack.slots.length < pack.maxSlots) {
    const stackCount = Math.min(remaining, def.maxStack);
    const nextSlot: InventorySlot = {
      itemId: def.id,
      label: def.label,
      kind: def.kind,
      count: stackCount,
      maxStack: def.maxStack,
      unitWeightKg: def.unitWeightKg,
      totalWeightKg: roundKg(stackCount * def.unitWeightKg),
    };
    pack.slots.push(nextSlot);
    remaining -= stackCount;
  }
  recomputePackWeight(pack);
}

function removeExactFromPack(pack: InventoryPack, itemId: string, count: number): number {
  let remaining = count;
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

/**
 * Grants a survival or inventory item into any `InventoryPack` (player pack or camp store),
 * supporting `'fire-kit'`, `'lean-to'`, or custom `@arcward/content` items atomically.
 */
export function grantCampItem(
  pack: InventoryPack,
  itemId: string,
  count = 1,
  catalog?: CampCatalogLike,
): CampTransferResult {
  if (!isPackValid(pack)) return { ok: false, reason: 'inactive', count: 0 };
  if (!Number.isFinite(count) || Math.trunc(count) <= 0) {
    return { ok: false, reason: 'invalid-count', count: 0 };
  }
  const safeCount = Math.min(Number.MAX_SAFE_INTEGER, Math.trunc(count));
  const def = resolveCampItemDef(itemId, catalog);
  if (!def) return { ok: false, reason: 'unknown-item', count: 0 };
  const fit = canFitInPack(pack, def, safeCount, false);
  if (fit !== 'ok') return { ok: false, reason: fit, count: 0 };
  addExactToPack(pack, def, safeCount);
  return { ok: true, reason: 'ok', count: safeCount };
}

/** Atomically checks `fire-kit` and `lean-to` availability and removes 1 of each from `pack`. */
export function consumeCampKitMaterials(
  pack: InventoryPack | null | undefined,
  fireKitId: string,
  leanToId: string,
): boolean {
  if (!isPackValid(pack)) return false;
  if (countPackItem(pack, fireKitId) < 1 || countPackItem(pack, leanToId) < 1) {
    return false;
  }
  const removedFire = removeExactFromPack(pack, fireKitId, 1);
  const removedLeanTo = removeExactFromPack(pack, leanToId, 1);
  return removedFire === 1 && removedLeanTo === 1;
}

/** Moves or deposits `count` of `itemId` into `store` (optionally taking from `sourcePack`). */
export function transferToCampStore(
  store: InventoryPack,
  itemId: string,
  count: number,
  sourcePack: InventoryPack | null,
  catalog?: CampCatalogLike,
): CampTransferResult {
  if (!isPackValid(store)) return { ok: false, reason: 'missing-camp', count: 0 };
  if (!Number.isFinite(count) || Math.trunc(count) <= 0) {
    return { ok: false, reason: 'invalid-count', count: 0 };
  }
  const safeCount = Math.min(Number.MAX_SAFE_INTEGER, Math.trunc(count));
  if (sourcePack && countPackItem(sourcePack, itemId) < safeCount) {
    return { ok: false, reason: 'missing-item', count: 0 };
  }
  const def = resolveCampItemDef(itemId, catalog);
  if (!def) return { ok: false, reason: 'unknown-item', count: 0 };
  const fit = canFitInPack(store, def, safeCount, true);
  if (fit !== 'ok') return { ok: false, reason: fit, count: 0 };
  if (sourcePack) {
    const taken = removeExactFromPack(sourcePack, itemId, safeCount);
    if (taken !== safeCount) return { ok: false, reason: 'missing-item', count: 0 };
  }
  addExactToPack(store, def, safeCount);
  return { ok: true, reason: 'ok', count: safeCount };
}

/** Withdraws `count` of `itemId` from `store` (optionally granting into `targetPack`). */
export function transferFromCampStore(
  store: InventoryPack,
  itemId: string,
  count: number,
  targetPack: InventoryPack | null,
  catalog?: CampCatalogLike,
): CampTransferResult {
  if (!isPackValid(store)) return { ok: false, reason: 'missing-camp', count: 0 };
  if (!Number.isFinite(count) || Math.trunc(count) <= 0) {
    return { ok: false, reason: 'invalid-count', count: 0 };
  }
  const safeCount = Math.min(Number.MAX_SAFE_INTEGER, Math.trunc(count));
  if (countPackItem(store, itemId) < safeCount) {
    return { ok: false, reason: 'missing-item', count: 0 };
  }
  if (targetPack) {
    if (!isPackValid(targetPack)) return { ok: false, reason: 'inactive', count: 0 };
    let def = resolveCampItemDef(itemId, catalog);
    if (!def) {
      const slot = store.slots.find((s) => s.itemId === itemId);
      if (slot) {
        def = {
          id: slot.itemId,
          label: slot.label,
          kind: slot.kind,
          unitWeightKg: slot.unitWeightKg,
          maxStack: slot.maxStack,
          warmthBoost: 0,
        };
      }
    }
    if (!def) return { ok: false, reason: 'unknown-item', count: 0 };
    const fit = canFitInPack(targetPack, def, safeCount, false);
    if (fit !== 'ok') return { ok: false, reason: fit, count: 0 };
    const removed = removeExactFromPack(store, itemId, safeCount);
    if (removed !== safeCount) return { ok: false, reason: 'missing-item', count: 0 };
    addExactToPack(targetPack, def, safeCount);
    return { ok: true, reason: 'ok', count: safeCount };
  }
  const removed = removeExactFromPack(store, itemId, safeCount);
  return {
    ok: removed === safeCount,
    reason: removed === safeCount ? 'ok' : 'missing-item',
    count: removed,
  };
}

/** Serializes a camp store using canonical `InventorySnapshot` shape without calling `localStorage`. */
export function exportCampStoreSnapshot(store: Readonly<InventoryPack>): InventorySnapshot {
  const slots = [];
  for (let i = 0; i < store.slots.length; i++) {
    const s = store.slots[i];
    if (s && s.count > 0) slots.push({ itemId: s.itemId, count: s.count });
  }
  return {
    v: INVENTORY_SNAPSHOT_VERSION,
    maxSlots: store.maxSlots,
    maxWeightKg: store.maxWeightKg,
    harvestedCount: 0,
    craftedCount: 0,
    salvagedCount: 0,
    slots,
  };
}

/** Restores a serialized camp store snapshot including survival-only items (`fire-kit`, `lean-to`). */
export function importCampStoreSnapshot(
  raw: unknown,
  catalog?: CampCatalogLike,
): InventoryPack | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (!Object.hasOwn(raw, 'v') || !Object.hasOwn(raw, 'slots')) return null;
  const s = raw as Partial<InventorySnapshot>;
  if (s.v !== INVENTORY_SNAPSHOT_VERSION || !Array.isArray(s.slots)) return null;
  const maxSlots =
    Object.hasOwn(s, 'maxSlots') &&
    typeof s.maxSlots === 'number' &&
    Number.isFinite(s.maxSlots) &&
    s.maxSlots >= 1 &&
    s.maxSlots <= MAX_INVENTORY_IMPORT_SLOTS
      ? Math.trunc(s.maxSlots)
      : DEFAULT_CAMP_STORE_SLOTS;
  const maxWeightKg =
    Object.hasOwn(s, 'maxWeightKg') &&
    typeof s.maxWeightKg === 'number' &&
    Number.isFinite(s.maxWeightKg) &&
    s.maxWeightKg > 0 &&
    s.maxWeightKg <= 10_000
      ? s.maxWeightKg
      : DEFAULT_CAMP_STORE_WEIGHT_KG;
  const store = createCampStore(maxSlots, maxWeightKg);
  const limit = Math.min(s.slots.length, MAX_INVENTORY_IMPORT_SLOTS);
  for (let i = 0; i < limit; i++) {
    const entry = s.slots[i] as { itemId?: unknown; count?: unknown } | undefined;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    if (!Object.hasOwn(entry, 'itemId') || !Object.hasOwn(entry, 'count')) continue;
    if (!isSafeItemId(entry.itemId)) continue;
    if (typeof entry.count !== 'number' || !Number.isFinite(entry.count)) continue;
    const count = Math.trunc(entry.count);
    if (count <= 0) continue;
    const def = resolveCampItemDef(entry.itemId, catalog);
    if (!def) continue;
    const fit = canFitInPack(store, def, count, true);
    if (fit !== 'ok') continue;
    addExactToPack(store, def, count);
  }
  return store;
}
