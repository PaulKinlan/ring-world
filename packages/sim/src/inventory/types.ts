// Shared types and UI event contract for opt-in M5 Inventory (`?flags=survival`, #1349).
// Aligned with `docs/design/10-digging-and-building.md`, `27-survival.md`, and `ui-inventory`.

/** Feature flag enabling opt-in M5 survival pack & crafting (`?flags=survival`). */
export const SIM_SURVIVAL_FLAG = 'survival';
/** Alias exported cleanly at `@arcward/sim` root without colliding with `survival`'s flag symbol. */
export const INVENTORY_FLAG = SIM_SURVIVAL_FLAG;

/** Real per-tick CPU budget target for `inventory/system.ts` in milliseconds. */
export const BUDGET_INVENTORY_TICK_MS = 0.15;

/** Pack bounds sized per `27-survival.md` so choices matter on long ring trips. */
export const DEFAULT_MAX_INVENTORY_SLOTS = 16;
export const DEFAULT_MAX_INVENTORY_WEIGHT_KG = 36;
export const INVENTORY_SNAPSHOT_VERSION = 1;

/** CustomEvent dispatched by the web bridge to update `ui-inventory`. */
export const INVENTORY_HUD_EVENT = 'arcward:inventory';

/** CustomEvent dispatched synchronously by `ui-inventory` on mount for immediate replay. */
export const INVENTORY_READY_EVENT = 'arcward:inventory-ready';

/** CustomEvent dispatched by `ui-inventory` buttons (`craft`, `consume`, `drop-slot`, `clear-overflow`). */
export const INVENTORY_ACTION_EVENT = 'arcward:inventory-action';

export const INVENTORY_ACTIONS = ['craft', 'consume', 'drop-slot', 'clear-overflow'] as const;
export type InventoryAction = (typeof INVENTORY_ACTIONS)[number];

export interface InventoryActionDetail {
  readonly action: InventoryAction;
  readonly recipeId?: string;
  readonly slotIndex?: number;
  readonly quantity?: number;
}

export type InventoryItemKind = 'terrain' | 'flora' | 'salvage' | 'gear' | 'ration';
export type InventoryCraftStation = 'hand' | 'shelter';

export interface InventoryItemDef {
  readonly id: string;
  readonly label: string;
  readonly kind: InventoryItemKind;
  readonly unitWeightKg: number;
  readonly maxStack: number;
  readonly edibleNutrition?: number;
  readonly edibleHydration?: number;
  readonly warmthBoost?: number;
}

export interface InventorySlot {
  itemId: string;
  label: string;
  kind: InventoryItemKind;
  count: number;
  maxStack: number;
  unitWeightKg: number;
  totalWeightKg: number;
}

export interface InventoryRecipeInput {
  readonly itemId: string;
  readonly count: number;
}

export interface InventoryRecipeDef {
  readonly id: string;
  readonly label: string;
  readonly station: InventoryCraftStation;
  readonly inputs: readonly InventoryRecipeInput[];
  readonly outputItemId: string;
  readonly outputCount: number;
}

export interface InventoryRecipeStatus {
  readonly id: string;
  readonly label: string;
  readonly station: InventoryCraftStation;
  readonly inputs: readonly InventoryRecipeInput[];
  readonly outputItemId: string;
  readonly outputLabel: string;
  readonly outputCount: number;
  craftable: boolean;
}

export interface InventoryHudDetail {
  active: boolean;
  visible?: boolean;
  maxSlots: number;
  usedSlots: number;
  weightKg: number;
  maxWeightKg: number;
  overloaded: boolean;
  sheltered: boolean;
  readonly slots: readonly InventorySlot[];
  readonly recipes: readonly InventoryRecipeStatus[];
  harvestedCount: number;
  craftedCount: number;
  salvagedCount: number;
  readonly dropOnDeathPolicy: 'drop-shelter';
}

export type InventoryGrantReason =
  | 'ok'
  | 'inactive'
  | 'unknown-item'
  | 'invalid-count'
  | 'foundation-unbreakable'
  | 'weight-limit'
  | 'pack-full';

export interface InventoryGrantResult {
  readonly granted: number;
  readonly remainder: number;
  readonly reason: InventoryGrantReason;
}

export type InventoryCraftReason =
  | 'ok'
  | 'inactive'
  | 'unknown-recipe'
  | 'requires-shelter'
  | 'missing-inputs'
  | 'pack-full'
  | 'weight-limit';

export interface InventoryCraftResult {
  readonly crafted: boolean;
  readonly reason: InventoryCraftReason;
  readonly outputItemId?: string;
  readonly outputCount?: number;
}

export interface InventoryConsumeOutcome {
  readonly consumed: boolean;
  readonly itemId?: string;
  readonly nutritionGain: number;
  readonly hydrationGain: number;
  readonly warmthGain: number;
}

export interface InventoryDropBundleEntry {
  readonly itemId: string;
  readonly count: number;
}

export interface InventorySnapshot {
  readonly v: typeof INVENTORY_SNAPSHOT_VERSION;
  readonly maxSlots: number;
  readonly maxWeightKg: number;
  readonly harvestedCount: number;
  readonly craftedCount: number;
  readonly salvagedCount: number;
  readonly slots: readonly InventoryDropBundleEntry[];
}
