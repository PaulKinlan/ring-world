import type { PlantSpecies } from '../types.ts';
import {
  type LoadedPlantSpecies,
  loadPlantSpecies,
  PLANT_SPECIES_SCHEMA,
  type PlantSpeciesRefs,
  validatePlantSpecies,
} from './load.ts';

export { autumnColourOf, DEFAULT_AUTUMN_COLOUR, leafHabitOf } from './leaf-habit.ts';
export {
  type LoadedPlantSpecies,
  loadPlantSpecies,
  PLANT_SPECIES_SCHEMA,
  type PlantSpeciesRefs,
  validatePlantSpecies,
};

const EMPTY_INDICES: readonly number[] = Object.freeze([]);

/** Loaded plant species files, discovered by folder scan and sorted by ASCII id. */
export const loadedPlantSpecies: LoadedPlantSpecies = /* @__PURE__ */ loadPlantSpecies(
  import.meta.glob('./plant-species/*.json', { eager: true }),
);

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
