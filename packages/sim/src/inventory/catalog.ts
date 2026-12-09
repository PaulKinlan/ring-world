// Deterministic catalog of dug terrain yields, native flora materials, builders' salvage,
// crafted survival gear, and hand/shelter recipes (`10-digging-and-building.md`, `27-survival.md`).
import type { InventoryItemDef, InventoryRecipeDef } from './types.ts';

export const INVENTORY_ITEMS: readonly InventoryItemDef[] = [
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

const ITEM_BY_ID = new Map<string, InventoryItemDef>(INVENTORY_ITEMS.map((i) => [i.id, i]));

/** Looks up a deterministic item definition by ID. */
export function getInventoryItemDef(id: string): InventoryItemDef | undefined {
  return ITEM_BY_ID.get(id);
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
      return 'stone';
    case 'basalt':
    case 'granite':
      return 'basalt';
    default:
      return null;
  }
}

export const INVENTORY_RECIPES: readonly InventoryRecipeDef[] = [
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

const RECIPE_BY_ID = new Map<string, InventoryRecipeDef>(INVENTORY_RECIPES.map((r) => [r.id, r]));

/** Looks up a deterministic hand or shelter crafting recipe by ID. */
export function getInventoryRecipeDef(id: string): InventoryRecipeDef | undefined {
  return RECIPE_BY_ID.get(id);
}
