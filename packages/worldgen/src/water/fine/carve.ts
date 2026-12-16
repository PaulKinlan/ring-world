// Convert leaf nested sub-lattices into `ProvinceCarve` blocks for fine rivers/lakes (design 35, #340).
//
// Facade re-exporting all fine-carve preparation, grid lookup, and cache APIs from modular
// `carve-prepare` and `carve-grid` submodules with zero runtime overhead.
export {
  clearFineCarveCache,
  createFineCarveGrid,
  type FineCarveGrid,
  fineBlockCacheKey,
  fineBlockEdgeM,
  fineCarveBlockAt,
  gatherFineCarves,
} from './carve-grid.ts';
export { prepareSubLattice, prepareSubLatticeTs } from './carve-prepare.ts';
