// Nested fine drainage lattice for large rings (design 35, issue #340): recursively refines
// coarse cells (cellM > MAX_FINE_CELL_M) to 1–2 km walkable lattices with bit-exact boundary
// crossings across adjacent cells and deterministic pure arithmetic.
export { buildSubLattice, buildSubLatticeTs } from './sublattice-build.ts';
export {
  cachedRootGrid,
  cachedSubLattice,
  cellIndexAt,
  clearFineLatticeCache,
  fineSubLatticeAt,
  resolveCoarseCell,
} from './sublattice-cache.ts';
export { cellCrossings, internalCrossing, networkAsGrid } from './sublattice-crossings.ts';
export {
  fineLeafCellM,
  fineNestingDepth,
  interiorRimU,
  type LatticeGrid,
  MAX_FINE_CELL_M,
  MAX_SUB_DIV,
  needsFineLattice,
  STEP_SUB_DIV,
  type SubCrossing,
  type SubLattice,
  subDivForCellM,
  TARGET_FINE_CELL_M,
} from './sublattice-types.ts';
