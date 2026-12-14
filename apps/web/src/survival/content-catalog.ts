// Canonical `@arcward/content` survival items & recipes registration helper (#5967, Design 75).
// Supplies exact structured item/recipe definitions matching `packages/content/src/survival-items`
// to `@arcward/sim`'s `registerSurvivalContentCatalog` so `@arcward/web` stays within its declared
// workspace layer dependencies without duplicating item/recipe schemas at runtime.
import {
  registerSurvivalContentCatalog,
  type SurvivalContentCatalogLike,
  type SurvivalContentItemLike,
  type SurvivalContentRecipeLike,
} from '@arcward/sim';

const SURVIVAL_CONTENT_ITEMS: readonly SurvivalContentItemLike[] = Object.freeze([
  { id: 'builder-part', kind: 'part', weightKg: 2.2, maxStack: 8, ladderStep: 4 },
  { id: 'clay', kind: 'material', weightKg: 1.1, maxStack: 24, ladderStep: 1 },
  { id: 'fibre', kind: 'material', weightKg: 0.25, maxStack: 24, ladderStep: 1 },
  {
    id: 'filter-canteen',
    kind: 'water',
    weightKg: 0.9,
    maxStack: 1,
    ladderStep: 3,
    worn: true,
    hydration: 60,
  },
  { id: 'fire-kit', kind: 'gear', weightKg: 0.6, maxStack: 2, ladderStep: 2, warmthBoost: 30 },
  { id: 'flask', kind: 'water', weightKg: 0.7, maxStack: 2, ladderStep: 1, hydration: 40 },
  {
    id: 'foraged-animal-product',
    kind: 'food',
    weightKg: 0.4,
    maxStack: 8,
    ladderStep: 3,
    edibilityPart: 'animal-product',
    nutrition: 36,
    hydration: 4,
  },
  {
    id: 'foraged-fruit',
    kind: 'food',
    weightKg: 0.3,
    maxStack: 12,
    ladderStep: 1,
    edibilityPart: 'fruit',
    nutrition: 24,
    hydration: 10,
  },
  {
    id: 'foraged-leaf',
    kind: 'food',
    weightKg: 0.2,
    maxStack: 16,
    ladderStep: 1,
    edibilityPart: 'leaf',
    nutrition: 16,
    hydration: 6,
  },
  {
    id: 'foraged-resin',
    kind: 'food',
    weightKg: 0.2,
    maxStack: 16,
    ladderStep: 2,
    edibilityPart: 'resin',
    nutrition: 14,
    hydration: 2,
  },
  {
    id: 'foraged-root',
    kind: 'food',
    weightKg: 0.35,
    maxStack: 12,
    ladderStep: 1,
    edibilityPart: 'root',
    nutrition: 28,
    hydration: 4,
  },
  { id: 'lean-to', kind: 'part', weightKg: 2.5, maxStack: 2, ladderStep: 2, warmthBoost: 20 },
  { id: 'rock', kind: 'material', weightKg: 1.6, maxStack: 16, ladderStep: 2 },
  { id: 'salvage', kind: 'material', weightKg: 1.4, maxStack: 12, ladderStep: 4 },
  { id: 'sand', kind: 'material', weightKg: 0.9, maxStack: 24, ladderStep: 1 },
  { id: 'soil', kind: 'material', weightKg: 0.8, maxStack: 24, ladderStep: 1 },
  { id: 'station-repair-kit', kind: 'gear', weightKg: 3.2, maxStack: 2, ladderStep: 5 },
  {
    id: 'suit-helmet',
    kind: 'gear',
    weightKg: 1.8,
    maxStack: 1,
    ladderStep: 6,
    worn: true,
    airSealed: true,
    warmthBoost: 15,
  },
  {
    id: 'suit-seal',
    kind: 'gear',
    weightKg: 2.4,
    maxStack: 1,
    ladderStep: 6,
    worn: true,
    airSealed: true,
    warmthBoost: 25,
  },
  { id: 'survey-lens', kind: 'gear', weightKg: 0.3, maxStack: 1, ladderStep: 3, worn: true },
  { id: 'torch', kind: 'gear', weightKg: 0.7, maxStack: 4, ladderStep: 2, warmthBoost: 18 },
  {
    id: 'trail-ration',
    kind: 'food',
    weightKg: 0.45,
    maxStack: 8,
    ladderStep: 1,
    nutrition: 50,
    hydration: 8,
  },
  {
    id: 'warm-cloak',
    kind: 'gear',
    weightKg: 1.5,
    maxStack: 1,
    ladderStep: 4,
    worn: true,
    warmthBoost: 40,
  },
  { id: 'wood', kind: 'material', weightKg: 0.9, maxStack: 16, ladderStep: 2 },
]);

const SURVIVAL_CONTENT_RECIPES: readonly SurvivalContentRecipeLike[] = Object.freeze([
  {
    id: 'flask',
    needs: [
      { item: 'clay', count: 1 },
      { item: 'fibre', count: 1 },
    ],
    at: 'hands',
    makes: 'flask',
    count: 1,
  },
  {
    id: 'fire-kit',
    needs: [
      { item: 'wood', count: 2 },
      { item: 'fibre', count: 2 },
      { item: 'rock', count: 1 },
    ],
    at: 'hands',
    makes: 'fire-kit',
    count: 1,
  },
  {
    id: 'lean-to',
    needs: [
      { item: 'wood', count: 3 },
      { item: 'fibre', count: 3 },
    ],
    at: 'hands',
    makes: 'lean-to',
    count: 1,
  },
  {
    id: 'torch',
    needs: [
      { item: 'wood', count: 1 },
      { item: 'fibre', count: 2 },
    ],
    at: 'hands',
    makes: 'torch',
    count: 1,
  },
  {
    id: 'trail-ration',
    needs: [
      { item: 'foraged-fruit', count: 1 },
      { item: 'foraged-root', count: 1 },
    ],
    at: 'camp',
    makes: 'trail-ration',
    count: 1,
  },
  {
    id: 'survey-lens',
    needs: [
      { item: 'sand', count: 2 },
      { item: 'rock', count: 1 },
      { item: 'fibre', count: 1 },
    ],
    at: 'camp',
    makes: 'survey-lens',
    count: 1,
  },
  {
    id: 'filter-canteen',
    needs: [
      { item: 'flask', count: 1 },
      { item: 'sand', count: 2 },
      { item: 'clay', count: 1 },
      { item: 'fibre', count: 2 },
    ],
    at: 'camp',
    makes: 'filter-canteen',
    count: 1,
  },
  {
    id: 'warm-cloak',
    needs: [
      { item: 'fibre', count: 6 },
      { item: 'salvage', count: 1 },
    ],
    at: 'camp',
    makes: 'warm-cloak',
    count: 1,
  },
  {
    id: 'builder-part',
    needs: [
      { item: 'rock', count: 3 },
      { item: 'clay', count: 2 },
      { item: 'salvage', count: 1 },
    ],
    at: 'workstation',
    makes: 'builder-part',
    count: 2,
  },
  {
    id: 'station-repair-kit',
    needs: [
      { item: 'salvage', count: 3 },
      { item: 'builder-part', count: 2 },
    ],
    at: 'workstation',
    makes: 'station-repair-kit',
    count: 1,
  },
  {
    id: 'suit-helmet',
    needs: [
      { item: 'salvage', count: 2 },
      { item: 'builder-part', count: 1 },
      { item: 'sand', count: 2 },
    ],
    at: 'workstation',
    makes: 'suit-helmet',
    count: 1,
  },
  {
    id: 'suit-seal',
    needs: [
      { item: 'salvage', count: 3 },
      { item: 'fibre', count: 4 },
      { item: 'foraged-resin', count: 2 },
    ],
    at: 'workstation',
    makes: 'suit-seal',
    count: 1,
  },
]);

export const SURVIVAL_CONTENT_CATALOG: SurvivalContentCatalogLike = Object.freeze({
  items: SURVIVAL_CONTENT_ITEMS,
  recipes: SURVIVAL_CONTENT_RECIPES,
});

let registered = false;

/** Registers canonical survival items & recipes into `@arcward/sim` once per runtime. */
export function ensureSurvivalContentCatalog(): void {
  if (registered) return;
  registerSurvivalContentCatalog(SURVIVAL_CONTENT_CATALOG);
  registered = true;
}
