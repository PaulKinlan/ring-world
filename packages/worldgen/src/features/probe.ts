// Shared terrain probing, 1.7m eye vista sightlines, landform classification, and scoring
// helpers for sector-scale and walking-scale notable features.
export {
  baseHeightAtAbs,
  baseHeightAtAbsTs,
  computeNameSeed,
  EYE_HEIGHT_M,
  evalStencilHeightsInto,
  heightAtAbs,
  MAX_STANDABLE_SLOPE,
  makeNormPos,
  normaliseRingPos,
  posToAbsS,
  SECTOR_ID_OFFSET,
  type StandableProbe,
  shortestDeltaS,
  WALK_CELL_M,
  WALK_ROW_STRIDE,
} from './probe-coords.ts';
export {
  probeStandableAbs,
  snapToStandableNear,
  snapToStandableNearTs,
} from './probe-standable.ts';
export {
  analyseStencil,
  evalVistaEye17,
  evalVistaEye17Ts,
  type StencilAnalysis,
} from './probe-vista.ts';
export {
  collectBlockWaterfalls,
  findCellWaterfall,
  probeAdjacentWaterM,
  scoreShoreFeature,
  scoreWaterfallFeature,
  type WaterfallCandidate,
} from './probe-water.ts';
