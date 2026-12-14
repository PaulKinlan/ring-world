import type { ContentIssue, JsonModules, Loaded } from '../load.ts';
import { assertSupported, checkSchema, type Schema } from '../schema-check.ts';
import survivalItemSchema from '../schemas/survival-item.schema.json' with { type: 'json' };
import survivalRecipeSchema from '../schemas/survival-recipe.schema.json' with { type: 'json' };
import type {
  SurvivalItemDef,
  SurvivalItemsCatalog,
  SurvivalLadderStep,
  SurvivalRecipeDef,
} from './types.ts';

export const SURVIVAL_ITEM_SCHEMA: Schema = survivalItemSchema as Schema;
export const SURVIVAL_RECIPE_SCHEMA: Schema = survivalRecipeSchema as Schema;
let survivalSchemasChecked = false;

function ensureSurvivalSchemasSupported(): void {
  if (survivalSchemasChecked) return;
  assertSupported(SURVIVAL_ITEM_SCHEMA);
  assertSupported(SURVIVAL_RECIPE_SCHEMA);
  survivalSchemasChecked = true;
}

export const SURVIVAL_LADDER_STEPS: readonly SurvivalLadderStep[] = [1, 2, 3, 4, 5, 6] as const;

export interface SurvivalItemModules {
  readonly items: JsonModules;
  readonly recipes: JsonModules;
}

export interface LoadedSurvivalItems extends SurvivalItemsCatalog {
  readonly itemFiles: readonly Loaded<SurvivalItemDef>[];
  readonly recipeFiles: readonly Loaded<SurvivalRecipeDef>[];
  readonly itemById: ReadonlyMap<string, SurvivalItemDef>;
  readonly recipeById: ReadonlyMap<string, SurvivalRecipeDef>;
}

function unwrap(mod: unknown): unknown {
  if (typeof mod === 'object' && mod !== null && Object.hasOwn(mod, 'default')) {
    return (mod as { default: unknown }).default;
  }
  return mod;
}

function idOf(data: unknown): string {
  if (typeof data === 'object' && data !== null && Object.hasOwn(data, 'id')) {
    const id = (data as { id: unknown }).id;
    if (typeof id === 'string') return id;
  }
  return '';
}

function byAsciiId<T>(a: Loaded<T>, b: Loaded<T>): number {
  const x = idOf(a.data);
  const y = idOf(b.data);
  if (x !== y) return x < y ? -1 : 1;
  return a.file < b.file ? -1 : a.file > b.file ? 1 : 0;
}

function baseName(file: string): string {
  if (typeof file !== 'string') return '';
  return (file.split(/[/\\]/).pop() ?? file).replace(/\.json$/, '');
}

function loadFolder<T>(modules: JsonModules | undefined): Loaded<T>[] {
  const entries =
    modules && typeof modules === 'object' && !Array.isArray(modules)
      ? Object.entries(modules)
      : [];
  return entries
    .map(([file, mod]) => {
      const raw = unwrap(mod);
      if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
        return { file, data: raw as T };
      }
      const { $schema: _ignored, ...data } = raw as Record<string, unknown>;
      return { file, data: data as unknown as T };
    })
    .sort(byAsciiId);
}

/**
 * Loads globbed survival item and recipe JSON modules into frozen arrays sorted
 * deterministically by ASCII id. Does not validate.
 */
export function loadSurvivalItemModules(modules: SurvivalItemModules): LoadedSurvivalItems {
  const safeMods =
    modules && typeof modules === 'object' && !Array.isArray(modules)
      ? modules
      : ({} as Partial<SurvivalItemModules>);
  const itemFiles = Object.freeze(
    loadFolder<SurvivalItemDef>(Object.hasOwn(safeMods, 'items') ? safeMods.items : undefined),
  );
  const recipeFiles = Object.freeze(
    loadFolder<SurvivalRecipeDef>(
      Object.hasOwn(safeMods, 'recipes') ? safeMods.recipes : undefined,
    ),
  );
  const items = Object.freeze(itemFiles.map((entry) => entry.data));
  const recipes = Object.freeze(recipeFiles.map((entry) => entry.data));

  const itemById = new Map<string, SurvivalItemDef>();
  for (const item of items) {
    const id = idOf(item);
    if (id && !itemById.has(id)) itemById.set(id, item);
  }
  const recipeById = new Map<string, SurvivalRecipeDef>();
  for (const recipe of recipes) {
    const id = idOf(recipe);
    if (id && !recipeById.has(id)) recipeById.set(id, recipe);
  }
  return { items, recipes, itemFiles, recipeFiles, itemById, recipeById };
}

function checkUniqueIdsAndNames<T extends { readonly id: string }>(
  files: readonly Loaded<T>[],
  add: (file: string, message: string) => void,
): void {
  const seen = new Map<string, string>();
  for (const { file, data } of files) {
    const prev = seen.get(data.id);
    if (prev !== undefined) {
      add(file, `id ${JSON.stringify(data.id)} is already used by ${prev}`);
    }
    seen.set(data.id, file);
    if (baseName(file) !== data.id) {
      add(file, `file name must be "${data.id}.json" to match its id`);
    }
  }
}

/**
 * Validates survival item and recipe files against their schemas and cross-file rules:
 * unique ids, matching filenames, worn-only gear/water, food edibility part rules,
 * every recipe input/output existing, unique recipe inputs, no self-crafting, and
 * coverage of all six ladder steps.
 */
export function validateLoadedSurvivalItems(loaded: LoadedSurvivalItems): ContentIssue[] {
  const issues: ContentIssue[] = [];
  const add = (file: string, message: string) => issues.push({ file, message });
  if (
    !loaded ||
    typeof loaded !== 'object' ||
    Array.isArray(loaded) ||
    !Array.isArray(loaded.itemFiles) ||
    !Array.isArray(loaded.recipeFiles)
  ) {
    add('survival-items/', 'loaded survival items missing');
    return issues;
  }

  ensureSurvivalSchemasSupported();
  for (const entry of loaded.itemFiles) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      add('survival-items/items/', 'malformed loaded survival item entry');
      continue;
    }
    const file = typeof entry.file === 'string' ? entry.file : 'survival-items/items/';
    for (const msg of checkSchema(entry.data, SURVIVAL_ITEM_SCHEMA)) add(file, msg);
  }
  for (const entry of loaded.recipeFiles) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      add('survival-items/recipes/', 'malformed loaded survival recipe entry');
      continue;
    }
    const file = typeof entry.file === 'string' ? entry.file : 'survival-items/recipes/';
    for (const msg of checkSchema(entry.data, SURVIVAL_RECIPE_SCHEMA)) add(file, msg);
  }
  if (issues.length > 0) return issues;

  checkUniqueIdsAndNames(loaded.itemFiles, add);
  checkUniqueIdsAndNames(loaded.recipeFiles, add);

  const itemIds = new Set(loaded.itemFiles.map((entry) => entry.data.id));
  const craftedOutputs = new Set(loaded.recipeFiles.map((entry) => entry.data.makes));
  const coveredSteps = new Set<number>();

  for (const { file, data } of loaded.itemFiles) {
    coveredSteps.add(data.ladderStep);
    if (data.worn === true && data.kind !== 'gear' && data.kind !== 'water') {
      add(file, `worn is only allowed on gear or water items, got kind "${data.kind}"`);
    }
    if (data.airSealed === true && data.kind !== 'gear') {
      add(file, `airSealed is only allowed on gear items, got kind "${data.kind}"`);
    }
    if (data.edibilityPart !== undefined && data.kind !== 'food') {
      add(file, `edibilityPart is only allowed on food items, got kind "${data.kind}"`);
    }
    if (data.kind === 'food' && data.edibilityPart === undefined && !craftedOutputs.has(data.id)) {
      add(file, 'foraged food items must set edibilityPart (unless crafted by a recipe)');
    }
  }

  for (const step of SURVIVAL_LADDER_STEPS) {
    if (!coveredSteps.has(step)) {
      add('survival-items/items/', `ladderStep ${step} has no survival item`);
    }
  }

  for (const { file, data } of loaded.recipeFiles) {
    if (!itemIds.has(data.makes)) {
      add(file, `makes: unknown survival item "${data.makes}"`);
    }
    const seenInputs = new Set<string>();
    for (const [i, need] of data.needs.entries()) {
      if (!itemIds.has(need.item)) {
        add(file, `needs/${i}/item: unknown survival item "${need.item}"`);
      }
      if (need.item === data.makes) {
        add(file, `needs/${i}/item: recipe cannot consume its own output "${data.makes}"`);
      }
      if (seenInputs.has(need.item)) {
        add(file, `needs/${i}/item: duplicate input item "${need.item}"`);
      }
      seenInputs.add(need.item);
    }
  }

  return issues;
}
