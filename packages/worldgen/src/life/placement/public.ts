// Public exports for packages/worldgen/src/life/placement (#1495, #2049).
export {
  PLANT_CELL_AREA_M2,
  PLANT_CELL_SIZE_M,
  PLANT_CELLS_PER_TILE,
  PLANT_TILE_CAP,
  PLANT_TILE_EDGE_M,
  plantCover,
  speciesDensity,
} from './density.ts';
export { placePlants } from './place.ts';
export {
  type GeneratorCanopyProfile,
  getGeneratorCanopyProfile,
  isPlantInOneillOptionBWindow,
  isPlantPosInOneillOptionBWindow,
  listGeneratorCanopyProfiles,
  PLANT_ONEILL_SEAM_MARGIN_PHASE,
  resolveGeneratorCanopyProfileForSpec,
  resolvePlantOptionBBandPairs,
} from './profiles.ts';
