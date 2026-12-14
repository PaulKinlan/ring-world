// Item and recipe catalog for the survival pack (`10-digging-and-building.md`, `27-survival.md`,
// design 75 section 11). Survival content lives in `@arcward/content` (`loadSurvivalItems()`), which
// this layer-5 package may not import, so the host passes that data to
// `registerSurvivalContentCatalog` and this file adapts it onto the pack's item and recipe shapes
// (task sim-survival-ladder, #5966). The built-in tables below are the legacy defaults used until a
// content catalog is registered; `web-survival-start` (#5967) registers content and retires them.
import type {
  InventoryCraftStation,
  InventoryItemDef,
  InventoryItemKind,
  InventoryRecipeDef,
} from './types.ts';

const BUILTIN_ITEMS: readonly InventoryItemDef[] = [
  // Dug terrain materials (`foundation` explicitly yields nothing per 27-survival.md).
  { id: 'soil', label: 'Ring Soil', kind: 'terrain', unitWeightKg: 0.8, maxStack: 24 },
  { id: 'sand', label: 'Silica Sand', kind: 'terrain', unitWeightKg: 0.9, maxStack: 24 },
  { id: 'clay', label: 'Loam Clay', kind: 'terrain', unitWeightKg: 1.1, maxStack: 24 },
  { id: 'stone', label: 'Fractured Stone', kind: 'terrain', unitWeightKg: 1.6, maxStack: 16 },
  { id: 'basalt', label: 'Plate Basalt', kind: 'terrain', unitWeightKg: 1.8, maxStack: 16 },

  // Native ring life yields (harvested flora).
  { id: 'reed-fibre', label: 'Reed Fibre', kind: 'flora', unitWeightKg: 0.25, maxStack: 24 },
  { id: 'resin-wood', label: 'Resin Wood', kind: 'flora', unitWeightKg: 0.9, maxStack: 16 },
  {
    id: 'native-fruit',
    label: 'Arch Fruit',
    kind: 'flora',
    unitWeightKg: 0.35,
    maxStack: 12,
    edibleNutrition: 28,
    edibleHydration: 12,
  },
  {
    id: 'moss-kelp',
    label: 'Tidal Kelp',
    kind: 'flora',
    unitWeightKg: 0.3,
    maxStack: 16,
    edibleNutrition: 18,
    edibleHydration: 6,
  },

  // Builders' salvage recovered from ruins and buried conduits.
  { id: 'builder-alloy', label: 'Builder Alloy', kind: 'salvage', unitWeightKg: 1.4, maxStack: 12 },
  { id: 'conduit-cell', label: 'Conduit Cell', kind: 'salvage', unitWeightKg: 1.2, maxStack: 8 },
  {
    id: 'resonator-shard',
    label: 'Resonator Shard',
    kind: 'salvage',
    unitWeightKg: 0.7,
    maxStack: 8,
  },

  // Rations & flasks.
  {
    id: 'freshwater-flask',
    label: 'Freshwater Flask',
    kind: 'ration',
    unitWeightKg: 0.75,
    maxStack: 4,
    edibleNutrition: 0,
    edibleHydration: 40,
  },
  {
    id: 'trail-ration',
    label: 'Trail Ration',
    kind: 'ration',
    unitWeightKg: 0.45,
    maxStack: 8,
    edibleNutrition: 50,
    edibleHydration: 8,
  },

  // Hand & shelter crafted gear.
  { id: 'rope-coil', label: 'Woven Rope Coil', kind: 'gear', unitWeightKg: 1.2, maxStack: 4 },
  {
    id: 'camp-torch',
    label: 'Resin Ember Torch',
    kind: 'gear',
    unitWeightKg: 0.8,
    maxStack: 4,
    warmthBoost: 22,
  },
  {
    id: 'insulated-wrap',
    label: 'Insulated Rim Cloak',
    kind: 'gear',
    unitWeightKg: 1.5,
    maxStack: 2,
    warmthBoost: 35,
  },
  {
    id: 'filter-canteen',
    label: 'Alloy Filter Canteen',
    kind: 'gear',
    unitWeightKg: 0.9,
    maxStack: 2,
    edibleHydration: 55,
  },
  {
    id: 'shelter-beacon',
    label: 'Shelter Respawn Beacon',
    kind: 'gear',
    unitWeightKg: 2.8,
    maxStack: 2,
  },
  {
    id: 'transit-relay-kit',
    label: 'Transit Relay Repair Kit',
    kind: 'gear',
    unitWeightKg: 3.2,
    maxStack: 2,
  },
];

/** Live item table: the built-ins, or registered content plus any built-ins it does not replace. */
const liveItems: InventoryItemDef[] = [...BUILTIN_ITEMS];
const itemById = new Map<string, InventoryItemDef>(liveItems.map((i) => [i.id, i]));
let contentRegistered = false;

/** Every item the pack knows about (updated in place by `registerSurvivalContentCatalog`). */
export const INVENTORY_ITEMS: readonly InventoryItemDef[] = liveItems;

/** Looks up a deterministic item definition by ID. */
export function getInventoryItemDef(id: string): InventoryItemDef | undefined {
  return itemById.get(id);
}

/**
 * Maps dug terrain materials to pack item IDs.
 * Unbreakable scrith foundation explicitly yields `null` (`27-survival.md`).
 */
export function resolveDugMaterialItemId(materialName: string): string | null {
  if (typeof materialName !== 'string') return null;
  const norm = materialName.trim().toLowerCase();
  switch (norm) {
    case 'foundation':
    case 'scrith':
      return null;
    case 'soil':
    case 'grass':
    case 'dirt':
    case 'loam':
      return 'soil';
    case 'sand':
      return 'sand';
    case 'clay':
    case 'mud':
      return 'clay';
    case 'stone':
    case 'rock':
      return contentRegistered && itemById.has('rock') ? 'rock' : 'stone';
    case 'basalt':
    case 'granite':
      return contentRegistered && itemById.has('rock') ? 'rock' : 'basalt';
    default:
      return null;
  }
}

const BUILTIN_RECIPES: readonly InventoryRecipeDef[] = [
  // Hand-crafted recipes (available anywhere).
  {
    id: 'hand-rope-coil',
    label: 'Woven Rope Coil',
    station: 'hand',
    inputs: [{ itemId: 'reed-fibre', count: 3 }],
    outputItemId: 'rope-coil',
    outputCount: 1,
  },
  {
    id: 'hand-camp-torch',
    label: 'Resin Ember Torch',
    station: 'hand',
    inputs: [
      { itemId: 'resin-wood', count: 1 },
      { itemId: 'reed-fibre', count: 2 },
    ],
    outputItemId: 'camp-torch',
    outputCount: 1,
  },
  {
    id: 'hand-trail-ration',
    label: 'Trail Ration',
    station: 'hand',
    inputs: [
      { itemId: 'native-fruit', count: 2 },
      { itemId: 'moss-kelp', count: 1 },
    ],
    outputItemId: 'trail-ration',
    outputCount: 1,
  },
  {
    id: 'hand-freshwater-flask',
    label: 'Clay Flask',
    station: 'hand',
    inputs: [
      { itemId: 'clay', count: 1 },
      { itemId: 'reed-fibre', count: 1 },
    ],
    outputItemId: 'freshwater-flask',
    outputCount: 1,
  },

  // Shelter workstation recipes (require sheltered === true).
  {
    id: 'shelter-insulated-wrap',
    label: 'Insulated Rim Cloak',
    station: 'shelter',
    inputs: [
      { itemId: 'reed-fibre', count: 4 },
      { itemId: 'clay', count: 2 },
      { itemId: 'resin-wood', count: 1 },
    ],
    outputItemId: 'insulated-wrap',
    outputCount: 1,
  },
  {
    id: 'shelter-filter-canteen',
    label: 'Alloy Filter Canteen',
    station: 'shelter',
    inputs: [
      { itemId: 'clay', count: 2 },
      { itemId: 'builder-alloy', count: 1 },
      { itemId: 'moss-kelp', count: 2 },
    ],
    outputItemId: 'filter-canteen',
    outputCount: 1,
  },
  {
    id: 'shelter-beacon-kit',
    label: 'Shelter Respawn Beacon',
    station: 'shelter',
    inputs: [
      { itemId: 'stone', count: 4 },
      { itemId: 'resin-wood', count: 2 },
      { itemId: 'builder-alloy', count: 1 },
    ],
    outputItemId: 'shelter-beacon',
    outputCount: 1,
  },
  {
    id: 'shelter-transit-relay-kit',
    label: 'Transit Relay Repair Kit',
    station: 'shelter',
    inputs: [
      { itemId: 'builder-alloy', count: 2 },
      { itemId: 'conduit-cell', count: 1 },
      { itemId: 'resonator-shard', count: 1 },
    ],
    outputItemId: 'transit-relay-kit',
    outputCount: 1,
  },
];

/** Live recipe table: the built-ins, or exactly the registered content recipes. */
const liveRecipes: InventoryRecipeDef[] = [...BUILTIN_RECIPES];
const recipeById = new Map<string, InventoryRecipeDef>(liveRecipes.map((r) => [r.id, r]));

/** Every recipe the pack can craft (updated in place by `registerSurvivalContentCatalog`). */
export const INVENTORY_RECIPES: readonly InventoryRecipeDef[] = liveRecipes;

/** Looks up a deterministic hand or shelter crafting recipe by ID. */
export function getInventoryRecipeDef(id: string): InventoryRecipeDef | undefined {
  return recipeById.get(id);
}

// --- Content adapter (#5966) ----------------------------------------------------------------

/** Structural mirror of `@arcward/content`'s `SurvivalItemDef` (sim may not import content). */
export interface SurvivalContentItemLike {
  readonly id: string;
  readonly kind: string;
  readonly weightKg: number;
  readonly maxStack: number;
  readonly ladderStep?: number;
  readonly label?: string;
  readonly worn?: boolean;
  readonly edibilityPart?: string;
  readonly nutrition?: number;
  readonly hydration?: number;
  readonly warmthBoost?: number;
  readonly airSealed?: boolean;
}

/** Structural mirror of `@arcward/content`'s `SurvivalRecipeDef`. */
export interface SurvivalContentRecipeLike {
  readonly id: string;
  readonly needs: readonly { readonly item: string; readonly count: number }[];
  readonly at: string;
  readonly makes: string;
  readonly count: number;
  readonly label?: string;
}

/** Structural mirror of `loadSurvivalItems()`'s return value. */
export interface SurvivalContentCatalogLike {
  readonly items: readonly SurvivalContentItemLike[];
  readonly recipes?: readonly SurvivalContentRecipeLike[];
}

export interface SurvivalContentRegistration {
  readonly items: number;
  readonly recipes: number;
}

const BANNED_IDS = new Set(['__proto__', 'constructor', 'prototype']);
/** Item ids that digging yields (`resolveDugMaterialItemId`); other content materials are gathered. */
const DUG_ITEM_IDS = new Set(['soil', 'sand', 'clay', 'rock', 'stone', 'basalt']);
/** Ladder step 4 is builders' salvage (design 75 section 8): materials from it on come from ruins. */
const SALVAGE_LADDER_STEP = 4;

const contentItemById = new Map<string, SurvivalContentItemLike>();

function isSafeId(id: unknown): id is string {
  return typeof id === 'string' && id.length > 0 && id.length <= 64 && !BANNED_IDS.has(id);
}

function finiteAtLeast0(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined;
}

function titleCase(id: string): string {
  return id
    .split('-')
    .filter((p) => p.length > 0)
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
    .join(' ');
}

function mapContentKind(def: SurvivalContentItemLike): InventoryItemKind {
  switch (def.kind) {
    case 'gear':
      return 'gear';
    case 'water':
      return 'ration';
    case 'food':
      return typeof def.edibilityPart === 'string' ? 'flora' : 'ration';
    case 'part':
      return 'salvage';
    default: {
      if (DUG_ITEM_IDS.has(def.id)) return 'terrain';
      const step = typeof def.ladderStep === 'number' ? def.ladderStep : 1;
      return step >= SALVAGE_LADDER_STEP ? 'salvage' : 'flora';
    }
  }
}

function mapContentStation(at: string): InventoryCraftStation | null {
  if (at === 'hands') return 'hand';
  if (at === 'camp' || at === 'workstation') return 'shelter';
  return null;
}

/** Adapts one content item onto the pack's item shape, or `null` when it is malformed. */
export function adaptSurvivalContentItem(def: SurvivalContentItemLike): InventoryItemDef | null {
  if (!def || typeof def !== 'object' || !isSafeId(def.id)) return null;
  const weight = finiteAtLeast0(def.weightKg);
  const stack = typeof def.maxStack === 'number' ? Math.trunc(def.maxStack) : Number.NaN;
  if (weight === undefined || weight > 1000 || !(stack >= 1 && stack <= 999)) return null;
  const nutrition = finiteAtLeast0(def.nutrition);
  const hydration = finiteAtLeast0(def.hydration);
  const warmth = finiteAtLeast0(def.warmthBoost);
  return {
    id: def.id,
    label: typeof def.label === 'string' && def.label.trim() ? def.label : titleCase(def.id),
    kind: mapContentKind(def),
    unitWeightKg: weight,
    maxStack: stack,
    ...(nutrition !== undefined ? { edibleNutrition: nutrition } : {}),
    ...(hydration !== undefined ? { edibleHydration: hydration } : {}),
    ...(warmth !== undefined ? { warmthBoost: warmth } : {}),
  };
}

/**
 * Adapts one content recipe onto the pack's recipe shape. `hands` crafts anywhere; `camp` and
 * `workstation` both need shelter (the pack has two stations). `null` when malformed or when it
 * names an item `knows` does not have.
 */
export function adaptSurvivalContentRecipe(
  def: SurvivalContentRecipeLike,
  knows: (id: string) => boolean,
): InventoryRecipeDef | null {
  if (!def || typeof def !== 'object' || !isSafeId(def.id) || !isSafeId(def.makes)) return null;
  const station = mapContentStation(def.at);
  const outCount = typeof def.count === 'number' ? Math.trunc(def.count) : 0;
  if (!station || outCount < 1 || !knows(def.makes) || !Array.isArray(def.needs)) return null;
  if (def.needs.length === 0) return null;
  const inputs: { itemId: string; count: number }[] = [];
  for (const need of def.needs) {
    const count = need && typeof need.count === 'number' ? Math.trunc(need.count) : 0;
    if (!need || !isSafeId(need.item) || count < 1 || !knows(need.item)) return null;
    inputs.push({ itemId: need.item, count });
  }
  const label =
    typeof def.label === 'string' && def.label.trim() ? def.label : titleCase(def.makes);
  return { id: def.id, label, station, inputs, outputItemId: def.makes, outputCount: outCount };
}

function rebuild(items: readonly InventoryItemDef[], recipes: readonly InventoryRecipeDef[]): void {
  liveItems.length = 0;
  liveItems.push(...items);
  itemById.clear();
  for (const i of liveItems) itemById.set(i.id, i);
  liveRecipes.length = 0;
  liveRecipes.push(...recipes);
  recipeById.clear();
  for (const r of liveRecipes) recipeById.set(r.id, r);
}

/**
 * Makes the pack use survival content (`loadSurvivalItems()` from `@arcward/content`): content
 * items replace built-ins with the same id, built-ins it does not name stay (so old saves still
 * load), and the recipe list becomes exactly the content recipes. Call once at boot, before any
 * world shows its recipe list. A malformed catalog changes nothing.
 */
export function registerSurvivalContentCatalog(
  catalog: SurvivalContentCatalogLike,
): SurvivalContentRegistration {
  if (!catalog || typeof catalog !== 'object' || !Array.isArray(catalog.items)) {
    return { items: 0, recipes: 0 };
  }
  const adapted = new Map<string, InventoryItemDef>();
  const raw = new Map<string, SurvivalContentItemLike>();
  for (const def of catalog.items) {
    const item = adaptSurvivalContentItem(def);
    if (item && !adapted.has(item.id)) {
      adapted.set(item.id, item);
      raw.set(item.id, def);
    }
  }
  if (adapted.size === 0) return { items: 0, recipes: 0 };
  const items: InventoryItemDef[] = [...adapted.values()];
  for (const b of BUILTIN_ITEMS) if (!adapted.has(b.id)) items.push(b);
  const known = new Set(items.map((i) => i.id));
  const knows = (id: string): boolean => known.has(id);
  const recipes: InventoryRecipeDef[] = [];
  const seen = new Set<string>();
  for (const def of Array.isArray(catalog.recipes) ? catalog.recipes : []) {
    const r = adaptSurvivalContentRecipe(def, knows);
    if (r && !seen.has(r.id)) {
      seen.add(r.id);
      recipes.push(r);
    }
  }
  rebuild(items, recipes);
  contentItemById.clear();
  for (const [id, def] of raw) contentItemById.set(id, def);
  contentRegistered = true;
  return { items: adapted.size, recipes: recipes.length };
}

/** Goes back to the built-in legacy tables (tests, or leaving survival content). */
export function resetSurvivalContentCatalog(): void {
  rebuild(BUILTIN_ITEMS, BUILTIN_RECIPES);
  contentItemById.clear();
  contentRegistered = false;
}

/** The registered content item for `id` (its ladder step, edible part, air seal), if any. */
export function getSurvivalContentItem(id: string): SurvivalContentItemLike | undefined {
  return contentItemById.get(id);
}
