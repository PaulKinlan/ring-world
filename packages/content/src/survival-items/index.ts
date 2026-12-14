import { loadSurvivalItemModules, validateLoadedSurvivalItems } from './load.ts';
import type { SurvivalItemDef, SurvivalItemsCatalog, SurvivalRecipeDef } from './types.ts';

export {
  type LoadedSurvivalItems,
  loadSurvivalItemModules,
  SURVIVAL_ITEM_SCHEMA,
  SURVIVAL_LADDER_STEPS,
  SURVIVAL_RECIPE_SCHEMA,
  type SurvivalItemModules,
  validateLoadedSurvivalItems,
} from './load.ts';
export type {
  SurvivalCraftAt,
  SurvivalEdibilityPart,
  SurvivalItemDef,
  SurvivalItemKind,
  SurvivalItemsCatalog,
  SurvivalLadderStep,
  SurvivalRecipeDef,
  SurvivalRecipeNeed,
} from './types.ts';

/** Shipped survival items and recipes, discovered by folder scan. */
const loadedSurvivalItems = /* @__PURE__ */ loadSurvivalItemModules({
  items: import.meta.glob('./items/*.json', { eager: true }),
  recipes: import.meta.glob('./recipes/*.json', { eager: true }),
});

/** Returns all shipped survival items and recipes, sorted by ASCII id. */
export function loadSurvivalItems(): SurvivalItemsCatalog {
  return {
    items: loadedSurvivalItems.items,
    recipes: loadedSurvivalItems.recipes,
  };
}

/** Validates the shipped survival items and recipes against their schemas and cross-file rules. */
export function validateSurvivalItems(): ReturnType<typeof validateLoadedSurvivalItems> {
  return validateLoadedSurvivalItems(loadedSurvivalItems);
}

/** Looks up a shipped survival item by id. */
export function survivalItem(id: string): SurvivalItemDef | undefined {
  return typeof id === 'string' ? loadedSurvivalItems.itemById.get(id) : undefined;
}

/** Looks up a shipped survival recipe by id. */
export function survivalRecipe(id: string): SurvivalRecipeDef | undefined {
  return typeof id === 'string' ? loadedSurvivalItems.recipeById.get(id) : undefined;
}
