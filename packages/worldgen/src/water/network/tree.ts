// One province's drainage tree (design 35, "Province scale: the drainage network").
//
// Facade re-exporting all constants, types, and builder entry points from modular
// `tree-types` and `tree-build` submodules with zero runtime overhead.
export { buildTree, buildTreePooled, buildTreeTs, finishTree } from './tree-build.ts';
export {
  type Build,
  CELL_BRAIDED,
  CELL_EPHEMERAL,
  CELL_IN,
  CELL_LAKE,
  CELL_OUTLET,
  CELL_RIVER,
  CELL_SEA,
  CELL_STREAM,
  CHANNEL_MIN_CELLS,
  channelShape,
  DOWN_DI,
  DOWN_DJ,
  DOWN_NONE,
  DOWN_OUTFLOW,
  downIndex,
  type Feature,
  latticeCellM,
  MAX_CELLS_PER_AXIS,
  MIN_CELL_M,
  type NetworkCrossing,
  type ProvinceLatticeBounds,
  provinceLatticeBoundsInto,
  RIVER_Q,
  STREAM_Q,
  type WaterNetwork,
} from './tree-types.ts';
