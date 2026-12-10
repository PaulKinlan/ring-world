// Public UI event and plain-data contracts for the dormant Wave M5-B Field Pack & Crafting HUD
// (`docs/tasks/ui-inventory.md`, #1350, `?flags=survival`, paired with `sim-inventory` #1349).
// Layer 6 `@arcward/ui`: strictly plain data with zero `@arcward/sim` imports.

export const INVENTORY_FLAG = 'survival';
export const INVENTORY_HUD_EVENT = 'arcward:inventory';
export const INVENTORY_READY_EVENT = 'arcward:inventory-ready';
export const INVENTORY_ACTION_EVENT = 'arcward:inventory-action';
export const MAX_INVENTORY_SLOTS = 128;
export const MAX_INVENTORY_RECIPES = 128;
export const MAX_INVENTORY_RECIPE_INPUTS = 16;
export const MAX_INVENTORY_TEXT_LEN = 128;

export const UI_INVENTORY_KINDS = ['terrain', 'flora', 'salvage', 'gear', 'ration'] as const;
export type InventoryItemKind = (typeof UI_INVENTORY_KINDS)[number];

export const UI_INVENTORY_KIND_LABELS: Readonly<Record<InventoryItemKind, string>> = {
  terrain: 'Material',
  flora: 'Flora',
  salvage: 'Salvage',
  gear: 'Gear',
  ration: 'Ration',
};

export interface InventorySlot {
  readonly itemId: string;
  readonly label: string;
  readonly kind: InventoryItemKind;
  readonly count: number;
  readonly maxStack: number;
  readonly unitWeightKg: number;
  readonly totalWeightKg: number;
}

export interface InventoryRecipeInput {
  readonly itemId: string;
  readonly count: number;
}

export interface InventoryRecipeStatus {
  readonly id: string;
  readonly label: string;
  readonly station: 'hand' | 'shelter';
  readonly inputs: readonly InventoryRecipeInput[];
  readonly outputItemId: string;
  readonly outputLabel: string;
  readonly outputCount: number;
  readonly craftable: boolean;
}

export interface InventoryHudDetail {
  readonly active: boolean;
  readonly visible?: boolean;
  readonly openDialog?: boolean;
  readonly maxSlots: number;
  readonly usedSlots: number;
  readonly weightKg: number;
  readonly maxWeightKg: number;
  readonly overloaded: boolean;
  readonly sheltered: boolean;
  readonly slots: readonly InventorySlot[];
  readonly recipes: readonly InventoryRecipeStatus[];
  readonly harvestedCount: number;
  readonly craftedCount: number;
  readonly salvagedCount: number;
  readonly dropOnDeathPolicy: 'drop-shelter';
  readonly statusMessage?: string;
}

export type InventoryActionKind = 'craft' | 'consume' | 'drop-slot' | 'clear-overflow';

export interface InventoryActionDetail {
  readonly action: InventoryActionKind;
  readonly recipeId?: string;
  readonly slotIndex?: number;
  readonly quantity?: number;
}

const VALID_KINDS = new Set<string>(UI_INVENTORY_KINDS);

function finiteNonNeg(raw: unknown, fallback = 0): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
  const clamped = Math.max(0, raw);
  return clamped === 0 ? 0 : clamped;
}

function own(obj: unknown, key: string): unknown {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return undefined;
  const r = obj as Record<string, unknown>;
  return Object.hasOwn(r, key) ? r[key] : undefined;
}

function sanitizeInventoryText(raw: unknown, maxLen = MAX_INVENTORY_TEXT_LEN): string | undefined {
  if (typeof raw !== 'string') return undefined;
  let out = '';
  for (let i = 0; i < raw.length && out.length < maxLen; i++) {
    const code = raw.charCodeAt(i);
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) continue;
    out += raw[i];
  }
  const trimmed = out.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/** Format mass cleanly to 1 decimal place in kilograms. */
export function formatWeightKg(kg: number): string {
  if (typeof kg !== 'number' || !Number.isFinite(kg) || kg <= 0) return '0.0 kg';
  const clamped = Math.min(kg, 1e9);
  return `${clamped.toFixed(1)} kg`;
}

/** Non-colour pack load indicator (`OK` / `HEAVY` / `FULL`, `30-accessibility.md`). */
export function formatLoadBadge(
  weightKg: number,
  maxWeightKg: number,
  overloaded = false,
): 'OK' | 'HEAVY' | 'FULL' {
  if (
    overloaded ||
    typeof maxWeightKg !== 'number' ||
    !Number.isFinite(maxWeightKg) ||
    maxWeightKg <= 0
  ) {
    return 'FULL';
  }
  if (typeof weightKg !== 'number' || !Number.isFinite(weightKg) || weightKg <= 0) {
    return 'OK';
  }
  const ratio = weightKg / maxWeightKg;
  if (ratio >= 1) return 'FULL';
  if (ratio >= 0.78) return 'HEAVY';
  return 'OK';
}

function sanitizeSlot(raw: unknown): InventorySlot | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const itemId = sanitizeInventoryText(own(raw, 'itemId'), 64);
  if (!itemId) return null;
  const rawKind = own(raw, 'kind');
  if (typeof rawKind !== 'string' || !VALID_KINDS.has(rawKind)) return null;
  const count = Math.max(1, Math.round(finiteNonNeg(own(raw, 'count'), 1)));
  const unitWeightKg = finiteNonNeg(own(raw, 'unitWeightKg'), 0);
  const rawTotal = own(raw, 'totalWeightKg');
  const totalWeightKg =
    typeof rawTotal === 'number' && Number.isFinite(rawTotal)
      ? Math.max(0, rawTotal) === 0
        ? 0
        : Math.max(0, rawTotal)
      : unitWeightKg * count;
  return {
    itemId,
    label: sanitizeInventoryText(own(raw, 'label')) ?? itemId,
    kind: rawKind as InventoryItemKind,
    count,
    maxStack: Math.max(1, Math.round(finiteNonNeg(own(raw, 'maxStack'), 1))),
    unitWeightKg,
    totalWeightKg,
  };
}

function sanitizeRecipeInput(raw: unknown): InventoryRecipeInput | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const itemId = sanitizeInventoryText(own(raw, 'itemId'), 64);
  if (!itemId) return null;
  return {
    itemId,
    count: Math.max(1, Math.round(finiteNonNeg(own(raw, 'count'), 1))),
  };
}

function sanitizeRecipe(raw: unknown): InventoryRecipeStatus | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const id = sanitizeInventoryText(own(raw, 'id'), 64);
  if (!id) return null;
  const rawInputs = own(raw, 'inputs');
  const inputsRaw = Array.isArray(rawInputs) ? rawInputs : [];
  const inputs: InventoryRecipeInput[] = [];
  for (let i = 0; i < inputsRaw.length && inputs.length < MAX_INVENTORY_RECIPE_INPUTS; i++) {
    const clean = sanitizeRecipeInput(inputsRaw[i]);
    if (clean) inputs.push(clean);
  }
  return {
    id,
    label: sanitizeInventoryText(own(raw, 'label')) ?? id,
    station: own(raw, 'station') === 'shelter' ? 'shelter' : 'hand',
    inputs,
    outputItemId: sanitizeInventoryText(own(raw, 'outputItemId'), 64) ?? id,
    outputLabel: sanitizeInventoryText(own(raw, 'outputLabel')) ?? id,
    outputCount: Math.max(1, Math.round(finiteNonNeg(own(raw, 'outputCount'), 1))),
    craftable: Boolean(own(raw, 'craftable')),
  };
}

export function normalizeInventoryHudDetail(raw: unknown): InventoryHudDetail | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rawSlots = own(raw, 'slots');
  const rawRecipes = own(raw, 'recipes');
  const slotsRaw = Array.isArray(rawSlots) ? rawSlots : [];
  const recipesRaw = Array.isArray(rawRecipes) ? rawRecipes : [];
  const slots: InventorySlot[] = [];
  const recipes: InventoryRecipeStatus[] = [];
  for (let i = 0; i < slotsRaw.length && slots.length < MAX_INVENTORY_SLOTS; i++) {
    const clean = sanitizeSlot(slotsRaw[i]);
    if (clean) slots.push(clean);
  }
  for (let i = 0; i < recipesRaw.length && recipes.length < MAX_INVENTORY_RECIPES; i++) {
    const clean = sanitizeRecipe(recipesRaw[i]);
    if (clean) recipes.push(clean);
  }
  const maxSlots = Math.max(1, Math.round(finiteNonNeg(own(raw, 'maxSlots'), 16)));
  const usedSlots = Math.min(
    maxSlots,
    Math.round(finiteNonNeg(own(raw, 'usedSlots'), slots.length)),
  );
  const rawVisible = own(raw, 'visible');
  const rawOpenDialog = own(raw, 'openDialog');
  return {
    active: Boolean(own(raw, 'active')),
    visible: typeof rawVisible === 'boolean' ? rawVisible : true,
    openDialog: typeof rawOpenDialog === 'boolean' ? rawOpenDialog : undefined,
    maxSlots,
    usedSlots,
    weightKg: finiteNonNeg(own(raw, 'weightKg'), 0),
    maxWeightKg: Math.max(1, finiteNonNeg(own(raw, 'maxWeightKg'), 36)),
    overloaded: Boolean(own(raw, 'overloaded')),
    sheltered: Boolean(own(raw, 'sheltered')),
    slots,
    recipes,
    harvestedCount: Math.round(finiteNonNeg(own(raw, 'harvestedCount'), 0)),
    craftedCount: Math.round(finiteNonNeg(own(raw, 'craftedCount'), 0)),
    salvagedCount: Math.round(finiteNonNeg(own(raw, 'salvagedCount'), 0)),
    dropOnDeathPolicy: 'drop-shelter',
    statusMessage: sanitizeInventoryText(own(raw, 'statusMessage')),
  };
}
