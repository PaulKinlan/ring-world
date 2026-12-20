// Pure types, presets, generator catalog, and shareable URL builder for the World Lab
// Geometry & Generator Switcher (`?flags=world-lab`, #2219). Zero DOM or worker dependencies.

export {
  ONEILL_CYLINDER_FLAG,
  WORLD_LAB_APPLY_EVENT,
  WORLD_LAB_BAND_OPTIONS,
  WORLD_LAB_EVENT,
  WORLD_LAB_FLAG,
  WORLD_LAB_LIVING_EXPLORE_FLAG,
  WORLD_LAB_PRESETS,
  WORLD_LAB_READY_EVENT,
  type WorldLabApplyDetail,
  type WorldLabBands,
  type WorldLabCylinderPhysics,
  type WorldLabDetail,
  type WorldLabEnds,
  type WorldLabGeneratorCategory,
  type WorldLabGeneratorOption,
  type WorldLabPreset,
  type WorldLabPresetId,
  type WorldLabSelection,
  type WorldLabSpecPhysics,
} from './types/core.ts';
export { WORLD_LAB_DEFAULT_GENERATORS } from './types/generators.ts';
export {
  computeCylinderPhysicsReadout,
  formatCylinderPhysicsReadout,
  MAX_WORLD_LAB_GENERATORS,
  normalizeWorldLabDetail,
} from './types/normalize.ts';
export {
  buildShowcaseCardUrl,
  filterWorldLabShowcaseCards,
  WORLD_LAB_SHOWCASE_CARDS,
  WORLD_LAB_SHOWCASE_CATEGORIES,
  type WorldLabShowcaseCard,
  type WorldLabShowcaseCategory,
} from './types/showcase.ts';
export {
  buildWorldLabUrl,
  extractWorldSeedFromHref,
  parseWorldLabSelectionFromHref,
  presetById,
  rollWorldLabSeed,
  sanitizeGeneratorId,
  sanitizeWorldSeedSlug,
  WORLD_LAB_SEED_PREFIXES,
  WORLD_LAB_SEED_SUFFIXES,
} from './types/url.ts';
