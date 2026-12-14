// @arcward/content: Content as data: ring classes, star classes, materials, province styles. One JSON file each, found by folder scan.
// Public entry point. Other packages may import only from here.
// Adding a file to a folder adds it to the game: there is no list to edit (09).
import type { RingClass, StarClass } from '@arcward/core';
import {
  type ContentIssue,
  formatIssues,
  type LoadedContent,
  loadContent,
  validateContent,
} from './load.ts';
import { validateSurvivalItems } from './survival-items/index.ts';
import type { MaterialData, ProvinceStyleData, RingClassData, StarClassData } from './types.ts';
import {
  loadedWaterLooks,
  resolveWaterLook,
  validateWaterLooks,
  type WaterLook,
} from './water/index.ts';

export {
  autumnColourOf,
  DEFAULT_AUTUMN_COLOUR,
  leafHabitOf,
  plantSpecies,
  plantSpeciesFor,
} from './life/index.ts';
export type {
  ContentIssue,
  ContentModules,
  JsonModules,
  LoadedContent,
} from './load.ts';
export { formatIssues, loadContent, validateContent } from './load.ts';
export {
  type LoadedSurvivalItems,
  loadSurvivalItemModules,
  loadSurvivalItems,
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
} from './survival-items/index.ts';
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
  type LoadedWaterLooks,
  loadWaterLooks,
  validateWaterLooks,
  WATER_LOOK_SCHEMA,
  type WaterLook,
  type WaterLookRefs,
} from './water/index.ts';

const content: LoadedContent = loadContent({
  ringClasses: import.meta.glob('./ring-classes/*.json', { eager: true }),
  starClasses: import.meta.glob('./star-classes/*.json', { eager: true }),
  materials: import.meta.glob('./materials/*.json', { eager: true }),
  provinceStyles: import.meta.glob('./province-styles/*.json', { eager: true }),
});

/** All ring classes, sorted by id. */
export const ringClasses: readonly RingClassData[] = content.ringClasses;
/** All star classes, sorted by id. */
export const starClasses: readonly StarClassData[] = content.starClasses;
/** All terrain materials, sorted by numeric id. */
export const materials: readonly MaterialData[] = content.materials;
/** All province styles, sorted by id. */
export const provinceStyles: readonly ProvinceStyleData[] = content.provinceStyles;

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
