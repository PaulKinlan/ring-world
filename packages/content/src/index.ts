// @arcward/content: Content as data: ring classes, star classes, materials, province styles. One JSON file each, found by folder scan.
// Public entry point. Other packages may import only from here.
// Adding a file to a folder adds it to the game: there is no list to edit (09).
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
export { ringClass, ringClasses, starClass, starClasses } from './rings.ts';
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
export { material, materials, provinceStyles } from './terrain.ts';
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
export { assertValid, validate } from './validate.ts';
export {
  DEFAULT_WATER_LOOK,
  type LoadedWaterLooks,
  loadWaterLooks,
  validateWater,
  validateWaterLooks,
  WATER_LOOK_SCHEMA,
  type WaterLook,
  type WaterLookRefs,
  waterLookFor,
  waterLooks,
} from './water/index.ts';
