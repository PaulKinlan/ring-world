// Public UI event and plain-data contracts for the dormant Wave M5-B Field Pack & Crafting HUD
// (`docs/tasks/ui-inventory.md`, #1350, `?flags=survival`, paired with `sim-inventory` #1349).
// Layer 6 `@arcward/ui`: strictly plain data with zero `@arcward/sim` imports.

export const INVENTORY_FLAG = 'survival';
export const INVENTORY_HUD_EVENT = 'arcward:inventory';
export const INVENTORY_READY_EVENT = 'arcward:inventory-ready';
export const INVENTORY_ACTION_EVENT = 'arcward:inventory-action';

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
  return Math.max(0, raw);
}

/** Format mass cleanly to 1 decimal place in kilograms. */
export function formatWeightKg(kg: number): string {
  if (typeof kg !== 'number' || !Number.isFinite(kg) || kg <= 0) return '0.0 kg';
  return `${kg.toFixed(1)} kg`;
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
  if (typeof weightKg !== 'number' || !Number.isFinite(weightKg) || weightKg < 0) return 'OK';
  const ratio = weightKg / maxWeightKg;
  if (ratio >= 1) return 'FULL';
  if (ratio >= 0.78) return 'HEAVY';
  return 'OK';
}

function sanitizeSlot(raw: unknown): InventorySlot | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const s = raw as Record<string, unknown>;
  if (typeof s.itemId !== 'string' || !s.itemId.trim()) return null;
  if (typeof s.kind !== 'string' || !VALID_KINDS.has(s.kind)) return null;
  const itemId = s.itemId.trim();
  const count = Math.max(1, Math.round(finiteNonNeg(s.count, 1)));
  const unitWeightKg = finiteNonNeg(s.unitWeightKg, 0);
  const totalWeightKg =
    typeof s.totalWeightKg === 'number' && Number.isFinite(s.totalWeightKg)
      ? Math.max(0, s.totalWeightKg)
      : unitWeightKg * count;
  return {
    itemId,
    label: typeof s.label === 'string' && s.label.trim() ? s.label.trim() : itemId,
    kind: s.kind as InventoryItemKind,
    count,
    maxStack: Math.max(1, Math.round(finiteNonNeg(s.maxStack, 1))),
    unitWeightKg,
    totalWeightKg,
  };
}

function sanitizeRecipeInput(raw: unknown): InventoryRecipeInput | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const g = raw as Record<string, unknown>;
  if (typeof g.itemId !== 'string' || !g.itemId.trim()) return null;
  return {
    itemId: g.itemId.trim(),
    count: Math.max(1, Math.round(finiteNonNeg(g.count, 1))),
  };
}

function sanitizeRecipe(raw: unknown): InventoryRecipeStatus | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== 'string' || !r.id.trim()) return null;
  const id = r.id.trim();
  const inputsRaw = Array.isArray(r.inputs) ? r.inputs : [];
  const inputs: InventoryRecipeInput[] = [];
  for (const inp of inputsRaw) {
    const clean = sanitizeRecipeInput(inp);
    if (clean) inputs.push(clean);
  }
  return {
    id,
    label: typeof r.label === 'string' && r.label.trim() ? r.label.trim() : id,
    station: r.station === 'shelter' ? 'shelter' : 'hand',
    inputs,
    outputItemId:
      typeof r.outputItemId === 'string' && r.outputItemId.trim() ? r.outputItemId.trim() : id,
    outputLabel:
      typeof r.outputLabel === 'string' && r.outputLabel.trim() ? r.outputLabel.trim() : id,
    outputCount: Math.max(1, Math.round(finiteNonNeg(r.outputCount, 1))),
    craftable: Boolean(r.craftable),
  };
}

export function normalizeInventoryHudDetail(raw: unknown): InventoryHudDetail | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const d = raw as Record<string, unknown>;
  const slotsRaw = Array.isArray(d.slots) ? d.slots : [];
  const recipesRaw = Array.isArray(d.recipes) ? d.recipes : [];
  const slots: InventorySlot[] = [];
  const recipes: InventoryRecipeStatus[] = [];
  for (const s of slotsRaw) {
    const clean = sanitizeSlot(s);
    if (clean) slots.push(clean);
  }
  for (const r of recipesRaw) {
    const clean = sanitizeRecipe(r);
    if (clean) recipes.push(clean);
  }
  const maxSlots = Math.max(1, Math.round(finiteNonNeg(d.maxSlots, 16)));
  const usedSlots = Math.min(maxSlots, Math.round(finiteNonNeg(d.usedSlots, slots.length)));
  return {
    active: Boolean(d.active),
    visible: typeof d.visible === 'boolean' ? d.visible : true,
    openDialog: typeof d.openDialog === 'boolean' ? d.openDialog : undefined,
    maxSlots,
    usedSlots,
    weightKg: finiteNonNeg(d.weightKg, 0),
    maxWeightKg: Math.max(1, finiteNonNeg(d.maxWeightKg, 36)),
    overloaded: Boolean(d.overloaded),
    sheltered: Boolean(d.sheltered),
    slots,
    recipes,
    harvestedCount: Math.round(finiteNonNeg(d.harvestedCount, 0)),
    craftedCount: Math.round(finiteNonNeg(d.craftedCount, 0)),
    salvagedCount: Math.round(finiteNonNeg(d.salvagedCount, 0)),
    dropOnDeathPolicy: 'drop-shelter',
    statusMessage: typeof d.statusMessage === 'string' ? d.statusMessage : undefined,
  };
}
