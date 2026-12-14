// Cloudflare Workers (`workerd`) conditional entry point for `@arcward/content` (#878).
// Uses the CI-verified generated static JSON manifest (`workerd-manifest.generated.ts`) instead
// of Vite-only `import.meta.glob`, so `wrangler` / `esbuild` bundles `@arcward/content` cleanly.
import type { RingClass, StarClass } from '@arcward/core';
import { type LoadedPlantSpecies, loadPlantSpecies } from './life/load.ts';

export { autumnColourOf, DEFAULT_AUTUMN_COLOUR, leafHabitOf } from './life/leaf-habit.ts';

import {
  type ContentIssue,
  formatIssues,
  type LoadedContent,
  loadContent,
  validateContent,
} from './load.ts';
import {
  type LoadedSurvivalItems,
  loadSurvivalItemModules,
  SURVIVAL_ITEM_SCHEMA,
  SURVIVAL_LADDER_STEPS,
  SURVIVAL_RECIPE_SCHEMA,
  type SurvivalItemModules,
  validateLoadedSurvivalItems,
} from './survival-items/load.ts';
import type {
  SurvivalCraftAt,
  SurvivalEdibilityPart,
  SurvivalItemDef,
  SurvivalItemKind,
  SurvivalItemsCatalog,
  SurvivalLadderStep,
  SurvivalRecipeDef,
  SurvivalRecipeNeed,
} from './survival-items/types.ts';
import {
  loadSurvivalItems,
  survivalItem,
  survivalRecipe,
  validateSurvivalItems,
} from './survival-items/workerd.ts';
import type {
  MaterialData,
  PlantSpecies,
  ProvinceStyleData,
  RingClassData,
  StarClassData,
} from './types.ts';
import {
  DEFAULT_WATER_LOOK,
  type LoadedWaterLooks,
  loadWaterLooks,
  resolveWaterLook,
  validateWaterLooks,
  WATER_LOOK_SCHEMA,
  type WaterLookRefs,
} from './water/load.ts';
import type { WaterLook } from './water/types.ts';
import {
  WORKERD_CONTENT_MODULES,
  WORKERD_PLANT_SPECIES_MODULES,
  WORKERD_WATER_LOOK_MODULES,
} from './workerd-manifest.generated.ts';

export type {
  ContentIssue,
  ContentModules,
  JsonModules,
  LoadedContent,
} from './load.ts';
export { formatIssues, loadContent, validateContent } from './load.ts';
export type {
  ContentSet,
  GroundcoverSpecies,
  LightOption,
  MaterialData,
  PlantCrown,
  PlantKind,
  PlantLeaf,
  PlantLeafHabit,
  PlantShape,
  PlantSpecies,
  PlantSpeciesBase,
  ProvinceStyleData,
  Range,
  RingAtmosphereProfile,
  RingClassData,
  StarClassData,
  TreeSpecies,
} from './types.ts';
export {
  DEFAULT_WATER_LOOK,
  type LoadedSurvivalItems,
  type LoadedWaterLooks,
  loadSurvivalItemModules,
  loadSurvivalItems,
  loadWaterLooks,
  SURVIVAL_ITEM_SCHEMA,
  SURVIVAL_LADDER_STEPS,
  SURVIVAL_RECIPE_SCHEMA,
  type SurvivalCraftAt,
  type SurvivalEdibilityPart,
  type SurvivalItemDef,
  type SurvivalItemKind,
  type SurvivalItemModules,
  type SurvivalItemsCatalog,
  type SurvivalLadderStep,
  type SurvivalRecipeDef,
  type SurvivalRecipeNeed,
  survivalItem,
  survivalRecipe,
  validateLoadedSurvivalItems,
  validateSurvivalItems,
  validateWaterLooks,
  WATER_LOOK_SCHEMA,
  type WaterLook,
  type WaterLookRefs,
};

const EMPTY_INDICES: readonly number[] = Object.freeze([]);

const content: LoadedContent = /* @__PURE__ */ loadContent(WORKERD_CONTENT_MODULES);
const loadedPlantSpecies: LoadedPlantSpecies = /* @__PURE__ */ loadPlantSpecies(
  WORKERD_PLANT_SPECIES_MODULES,
);
const loadedWaterLooks: LoadedWaterLooks = /* @__PURE__ */ loadWaterLooks(
  WORKERD_WATER_LOOK_MODULES,
);

/** All ring classes, sorted by id. */
export const ringClasses: readonly RingClassData[] = content.ringClasses;
/** All star classes, sorted by id. */
export const starClasses: readonly StarClassData[] = content.starClasses;
/** All terrain materials, sorted by numeric id. */
export const materials: readonly MaterialData[] = content.materials;
/** All province styles, sorted by id. */
export const provinceStyles: readonly ProvinceStyleData[] = content.provinceStyles;

/** All prototype plant species in stable ASCII id order. */
export function plantSpecies(): readonly PlantSpecies[] {
  return loadedPlantSpecies.species;
}

/**
 * Ascending indices into `plantSpecies()` for every species that can grow in
 * `provinceStyleId`. Returns an empty list if no species lists that style.
 */
export function plantSpeciesFor(provinceStyleId: string): readonly number[] {
  if (typeof provinceStyleId !== 'string') return EMPTY_INDICES;
  return loadedPlantSpecies.byProvinceStyle.get(provinceStyleId) ?? EMPTY_INDICES;
}

/** Checks this package's own data. Returns an empty list when valid. */
export function validate(): ContentIssue[] {
  return [...validateContent(content), ...validateWater(), ...validateSurvivalItems()];
}

/** Like validate(), but throws one error listing every problem. */
export function assertValid(): void {
  const issues = validate();
  if (issues.length > 0) throw new Error(`invalid content:\n${formatIssues(issues)}`);
}

function safeKeyText(value: unknown): string {
  return typeof value === 'string' ? value : typeof value;
}

/** The ring class with this id. Throws if there is no file for it. */
export function ringClass(id: RingClass): RingClassData {
  const rc = typeof id === 'string' ? ringClasses.find((r) => r.id === id) : undefined;
  if (!rc) throw new Error(`no ring class "${safeKeyText(id)}"`);
  return rc;
}

/** The star class with this id. Throws if there is no file for it. */
export function starClass(id: StarClass): StarClassData {
  const sc = typeof id === 'string' ? starClasses.find((s) => s.id === id) : undefined;
  if (!sc) throw new Error(`no star class "${safeKeyText(id)}"`);
  return sc;
}

/** The material with this key, e.g. 'rock'. Throws if there is none. */
export function material(key: string): MaterialData {
  const m = typeof key === 'string' ? materials.find((x) => x.key === key) : undefined;
  if (!m) throw new Error(`no material "${safeKeyText(key)}"`);
  return m;
}

/** All water looks, sorted by key. */
export function waterLooks(): readonly WaterLook[] {
  return loadedWaterLooks.looks;
}

/**
 * The water look for a province style (by its id): the one its `waterLook` field names,
 * or the `default` look when it names none or the style is unknown.
 */
export function waterLookFor(provinceStyleKey: string): WaterLook {
  return resolveWaterLook(loadedWaterLooks, { provinceStyles }, provinceStyleKey);
}

/** Checks the shipped water looks and the province styles' references to them. */
export function validateWater(): ContentIssue[] {
  return validateWaterLooks(loadedWaterLooks, { provinceStyles });
}
