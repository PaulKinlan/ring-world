// Deterministic seeded plant cover and per-species density fields (task `worldgen-plants`).
// Facade re-exporting modular placement submodules (#6903).
export { ensureLifePass2RingParams, evalSpeciesHabitatBatch } from './density-batch.ts';
export {
  createTileCarveFast,
  prepareTileCarveFast,
  type TileCarveFast,
} from './density-carve.ts';
export {
  type CompiledPlantSpecies,
  getPlantContext,
  normaliseTS,
  type PlantContext,
  plantCover,
  speciesDensity,
} from './density-context.ts';
export { evalCellTerrainProb } from './density-eval.ts';
export {
  evalCellPreTerrain,
  evalClumpCached,
  evalCoverCached,
  PLANT_CELL_AREA_M2,
  PLANT_CELL_SIZE_M,
  PLANT_CELLS_PER_TILE,
  PLANT_TILE_CAP,
  PLANT_TILE_EDGE_M,
} from './density-noise.ts';
export {
  activeProvinceStylesInTile,
  computeTileProvinceBounds,
  createTileProvinceBounds,
  type TileProvinceBounds,
  updateTileProvinceBounds,
} from './density-province.ts';
