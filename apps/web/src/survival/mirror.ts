// Isolated Stage-1 compatibility mirror matching `sim-survival` (`#1336`), `sim-inventory`
// (`#1358`), `ui-survival` (`#1345`), and `ui-inventory` (`#1360`). Replaced cleanly with
// direct `@arcward/sim` imports as soon as `#1336` and `#1358` merge onto `main`.

export const SIM_SURVIVAL_FLAG = 'survival';

export const SURVIVAL_HUD_EVENT = 'arcward:survival';
export const SURVIVAL_READY_EVENT = 'arcward:survival-ready';
export const SURVIVAL_ACTION_EVENT = 'arcward:survival-action';

export const INVENTORY_HUD_EVENT = 'arcward:inventory';
export const INVENTORY_READY_EVENT = 'arcward:inventory-ready';
export const INVENTORY_ACTION_EVENT = 'arcward:inventory-action';

export type SurvivalAction = 'drink' | 'eat' | 'rest-warm' | 'respawn';
export type SurvivalAlertLevel = 'nominal' | 'advisory' | 'warning' | 'critical';

export interface SurvivalActionDetail {
  readonly action: SurvivalAction;
}

export interface SurvivalHazardFlags {
  dehydrated: boolean;
  hungry: boolean;
  chilled: boolean;
  hypoxia: boolean;
  overheated: boolean;
  fallImpact: boolean;
  sheltered: boolean;
  incapacitated: boolean;
}

export interface SurvivalHudDetail {
  active: boolean;
  visible?: boolean;
  hydration: number;
  nutrition: number;
  warmth: number;
  air: number;
  health: number;
  ambientTempC: number;
  airDensity: number;
  wetness: number;
  sheltered: boolean;
  pressurized: boolean;
  alert: SurvivalAlertLevel;
  hazards: SurvivalHazardFlags;
  needsRespawn: boolean;
  lastFallSpeedMps: number;
  lastFallDamage: number;
  respawnCount: number;
}

export type InventoryAction = 'craft' | 'consume' | 'drop-slot' | 'clear-overflow';
export type InventoryItemKind = 'terrain' | 'flora' | 'salvage' | 'gear' | 'ration';

export interface InventoryActionDetail {
  readonly action: InventoryAction;
  readonly recipeId?: string;
  readonly slotIndex?: number;
  readonly quantity?: number;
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

export interface InventoryRecipeStatus {
  id: string;
  label: string;
  station: 'hand' | 'shelter';
  inputs: readonly { itemId: string; count: number }[];
  outputItemId: string;
  outputLabel: string;
  outputCount: number;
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
  slots: readonly InventorySlot[];
  recipes: readonly InventoryRecipeStatus[];
  harvestedCount: number;
  craftedCount: number;
  salvagedCount: number;
  dropOnDeathPolicy: 'drop-shelter';
}

export interface MirrorItemDef {
  readonly id: string;
  readonly label: string;
  readonly kind: InventoryItemKind;
  readonly unitWeightKg: number;
  readonly maxStack: number;
  readonly edibleNutrition?: number;
  readonly edibleHydration?: number;
  readonly warmthBoost?: number;
}

export interface MirrorRecipeDef {
  readonly id: string;
  readonly label: string;
  readonly station: 'hand' | 'shelter';
  readonly inputs: readonly { itemId: string; count: number }[];
  readonly outputItemId: string;
  readonly outputCount: number;
}

export const MIRROR_ITEMS: readonly MirrorItemDef[] = [
  { id: 'clay', label: 'Loam Clay', kind: 'terrain', unitWeightKg: 1.1, maxStack: 24 },
  { id: 'stone', label: 'Fractured Stone', kind: 'terrain', unitWeightKg: 1.6, maxStack: 16 },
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
];

export const MIRROR_RECIPES: readonly MirrorRecipeDef[] = [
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
];

const ITEM_BY_ID = new Map<string, MirrorItemDef>(MIRROR_ITEMS.map((i) => [i.id, i]));
const RECIPE_BY_ID = new Map<string, MirrorRecipeDef>(MIRROR_RECIPES.map((r) => [r.id, r]));

export interface MirrorInventoryState {
  readonly maxSlots: number;
  readonly maxWeightKg: number;
  readonly slots: InventorySlot[];
  weightKg: number;
  harvestedCount: number;
  craftedCount: number;
  salvagedCount: number;
}

function clamp100(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.min(Math.max(v, 0), 100);
}

export function computeMirrorAlertLevel(s: Readonly<SurvivalHudDetail>): SurvivalAlertLevel {
  if (s.needsRespawn || s.health < 25 || s.air < 20 || s.hydration < 15 || s.warmth < 15) {
    return 'critical';
  }
  if (s.health < 55 || s.air < 45 || s.hydration < 30 || s.nutrition < 25 || s.warmth < 30) {
    return 'warning';
  }
  if (s.hydration < 55 || s.nutrition < 50 || s.warmth < 50 || s.air < 75) {
    return 'advisory';
  }
  return 'nominal';
}

export function createSurvivalMirrorState(active: boolean): SurvivalHudDetail {
  return {
    active,
    visible: active,
    hydration: 100,
    nutrition: 100,
    warmth: 100,
    air: 100,
    health: 100,
    ambientTempC: 20,
    airDensity: 1,
    wetness: 0,
    sheltered: true,
    pressurized: false,
    alert: 'nominal',
    hazards: {
      dehydrated: false,
      hungry: false,
      chilled: false,
      hypoxia: false,
      overheated: false,
      fallImpact: false,
      sheltered: true,
      incapacitated: false,
    },
    needsRespawn: false,
    lastFallSpeedMps: 0,
    lastFallDamage: 0,
    respawnCount: 0,
  };
}

export interface SurvivalPollEnv {
  readonly altitudeM: number;
  readonly airDensity: number;
  readonly sunVisible: number;
  readonly inWater: boolean;
  readonly inFreshwater: boolean;
  readonly sheltered: boolean;
  readonly pressurized: boolean;
  readonly windMps: number;
  readonly exerting: boolean;
}

export function stepSurvivalMirror(s: SurvivalHudDetail, env: SurvivalPollEnv, dtS: number): void {
  if (!(dtS > 0) || !Number.isFinite(dtS)) return;
  const clampedDt = Math.min(dtS, 14_400);

  // Ambient temperature from altitude lapse (-0.0065 C/m), sunlight (14 -> 22 C), wind, & water.
  const sunTemp = 12 + 10 * Math.max(0, Math.min(1, env.sunVisible));
  const altitudeDrop = Math.max(0, env.altitudeM) * 0.0065;
  const windChill = Math.max(0, env.windMps - 4) * 0.25;
  s.ambientTempC = sunTemp - altitudeDrop - windChill + (env.sheltered ? 4 : 0);
  s.airDensity = Math.max(0, Math.min(1, env.airDensity));
  s.sheltered = env.sheltered;
  s.pressurized = env.pressurized;

  if (env.inWater) {
    s.wetness = Math.min(1, s.wetness + clampedDt * 0.35);
  } else {
    const dryRate = env.sheltered ? 0.04 : 0.015;
    s.wetness = Math.max(0, s.wetness - clampedDt * dryRate);
  }

  // Gentle 27-survival pacing: ~1 meal (86,400 s) + ~3.5 drinks per ring day.
  const exertMul = env.exerting ? 1.4 : 1;
  const heatMul = s.ambientTempC > 30 ? 1.6 : 1;
  s.hydration = clamp100(s.hydration - (100 / 24_600) * exertMul * heatMul * clampedDt);
  s.nutrition = clamp100(s.nutrition - (100 / 86_400) * exertMul * clampedDt);

  if (env.sheltered || env.pressurized) {
    s.warmth = clamp100(s.warmth + 1.8 * clampedDt);
  } else if (s.ambientTempC < 12 || s.wetness > 0.25) {
    const chill = Math.max(0, 12 - s.ambientTempC) * 0.045 + s.wetness * 0.35;
    s.warmth = clamp100(s.warmth - chill * clampedDt);
  } else {
    s.warmth = clamp100(s.warmth + 0.3 * clampedDt);
  }

  if (env.pressurized || s.airDensity >= 0.55) {
    s.air = clamp100(s.air + 12 * clampedDt);
  } else {
    const deficit = (0.55 - s.airDensity) / 0.55;
    s.air = clamp100(s.air - 6.5 * deficit * clampedDt);
  }

  if (env.inFreshwater && s.hydration < 100) {
    s.hydration = clamp100(s.hydration + 10 * clampedDt);
  }

  const criticalNeed = s.hydration <= 0 || s.nutrition <= 0 || s.warmth <= 0 || s.air <= 0;
  if (criticalNeed) {
    s.health = clamp100(s.health - 2.2 * clampedDt);
  } else if (s.sheltered && s.hydration > 35 && s.nutrition > 35 && s.warmth > 35 && s.air > 50) {
    s.health = clamp100(s.health + 0.6 * clampedDt);
  }

  s.needsRespawn = s.health <= 0;
  s.hazards.dehydrated = s.hydration < 30;
  s.hazards.hungry = s.nutrition < 25;
  s.hazards.chilled = s.warmth < 30;
  s.hazards.hypoxia = s.air < 45;
  s.hazards.overheated = s.ambientTempC > 34;
  s.hazards.sheltered = env.sheltered;
  s.hazards.incapacitated = s.needsRespawn;
  s.alert = computeMirrorAlertLevel(s);
}

export function createInventoryMirrorPack(): MirrorInventoryState {
  return {
    maxSlots: 16,
    maxWeightKg: 36,
    slots: [],
    weightKg: 0,
    harvestedCount: 0,
    craftedCount: 0,
    salvagedCount: 0,
  };
}

function recomputeWeight(pack: MirrorInventoryState): void {
  let w = 0;
  for (const slot of pack.slots) {
    slot.totalWeightKg = Math.round(slot.count * slot.unitWeightKg * 100) / 100;
    w += slot.totalWeightKg;
  }
  pack.weightKg = Math.round(w * 100) / 100;
}

export function grantMirrorItem(
  pack: MirrorInventoryState,
  itemId: string,
  count: number,
): boolean {
  const def = ITEM_BY_ID.get(itemId);
  if (!def || count <= 0) return false;
  let rem = Math.trunc(count);
  for (const slot of pack.slots) {
    if (slot.itemId === itemId && slot.count < slot.maxStack) {
      const add = Math.min(rem, slot.maxStack - slot.count);
      slot.count += add;
      rem -= add;
      if (rem <= 0) break;
    }
  }
  while (rem > 0 && pack.slots.length < pack.maxSlots) {
    const add = Math.min(rem, def.maxStack);
    pack.slots.push({
      itemId: def.id,
      label: def.label,
      kind: def.kind,
      count: add,
      maxStack: def.maxStack,
      unitWeightKg: def.unitWeightKg,
      totalWeightKg: Math.round(add * def.unitWeightKg * 100) / 100,
    });
    rem -= add;
  }
  recomputeWeight(pack);
  return rem === 0;
}

export function countMirrorItem(pack: Readonly<MirrorInventoryState>, itemId: string): number {
  let total = 0;
  for (const slot of pack.slots) {
    if (slot.itemId === itemId) total += slot.count;
  }
  return total;
}

export function removeMirrorItem(
  pack: MirrorInventoryState,
  itemId: string,
  count: number,
): boolean {
  if (countMirrorItem(pack, itemId) < count) return false;
  let rem = count;
  for (let i = pack.slots.length - 1; i >= 0 && rem > 0; i--) {
    const slot = pack.slots[i];
    if (!slot || slot.itemId !== itemId) continue;
    const take = Math.min(rem, slot.count);
    slot.count -= take;
    rem -= take;
    if (slot.count <= 0) pack.slots.splice(i, 1);
  }
  recomputeWeight(pack);
  return true;
}

export function craftMirrorRecipe(
  pack: MirrorInventoryState,
  recipeId: string,
  sheltered: boolean,
): boolean {
  const rec = RECIPE_BY_ID.get(recipeId);
  if (!rec) return false;
  if (rec.station === 'shelter' && !sheltered) return false;
  for (const ing of rec.inputs) {
    if (countMirrorItem(pack, ing.itemId) < ing.count) return false;
  }
  for (const ing of rec.inputs) removeMirrorItem(pack, ing.itemId, ing.count);
  grantMirrorItem(pack, rec.outputItemId, rec.outputCount);
  pack.craftedCount++;
  return true;
}

export function consumeMirrorSlot(
  pack: MirrorInventoryState,
  slotIndex: number,
): { hydration: number; nutrition: number; warmth: number } | null {
  const slot = pack.slots[slotIndex];
  if (!slot) return null;
  const def = ITEM_BY_ID.get(slot.itemId);
  if (!def) return null;
  const nutrition = def.edibleNutrition ?? 0;
  const hydration = def.edibleHydration ?? 0;
  const warmth = def.warmthBoost ?? 0;
  if (nutrition <= 0 && hydration <= 0 && warmth <= 0) return null;
  slot.count -= 1;
  if (slot.count <= 0) pack.slots.splice(slotIndex, 1);
  recomputeWeight(pack);
  return { hydration, nutrition, warmth };
}

export function dropMirrorSlot(pack: MirrorInventoryState, slotIndex: number, qty = 1): boolean {
  const slot = pack.slots[slotIndex];
  if (!slot) return false;
  const take = Math.min(slot.count, Math.max(1, Math.trunc(qty)));
  slot.count -= take;
  if (slot.count <= 0) pack.slots.splice(slotIndex, 1);
  recomputeWeight(pack);
  return true;
}

export function syncMirrorRecipeStatuses(
  pack: Readonly<MirrorInventoryState>,
  sheltered: boolean,
  out: InventoryRecipeStatus[],
): void {
  out.length = 0;
  for (const rec of MIRROR_RECIPES) {
    const outDef = ITEM_BY_ID.get(rec.outputItemId);
    let canCraft = rec.station === 'hand' || sheltered;
    if (canCraft) {
      for (const ing of rec.inputs) {
        if (countMirrorItem(pack, ing.itemId) < ing.count) {
          canCraft = false;
          break;
        }
      }
    }
    out.push({
      id: rec.id,
      label: rec.label,
      station: rec.station,
      inputs: rec.inputs,
      outputItemId: rec.outputItemId,
      outputLabel: outDef?.label ?? rec.outputItemId,
      outputCount: rec.outputCount,
      craftable: canCraft,
    });
  }
}

export function seedStarterInventoryMirror(pack: MirrorInventoryState): void {
  if (pack.slots.length > 0) return;
  grantMirrorItem(pack, 'freshwater-flask', 1);
  grantMirrorItem(pack, 'trail-ration', 1);
  grantMirrorItem(pack, 'native-fruit', 3);
  grantMirrorItem(pack, 'moss-kelp', 1);
  grantMirrorItem(pack, 'reed-fibre', 3);
  grantMirrorItem(pack, 'clay', 2);
  grantMirrorItem(pack, 'resin-wood', 2);
}
