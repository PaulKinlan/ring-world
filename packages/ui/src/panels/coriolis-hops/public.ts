// Public exports for packages/ui/src/panels/coriolis-hops (#173).
export {
  CORIOLIS_HOPS_CSS,
  type CoriolisHopsPanelHandle,
  mountCoriolisHopsPanel,
} from './panel.ts';
export {
  buildHopArcGeometry,
  CORIOLIS_GAUGE_MAX_G_RATIO,
  CORIOLIS_HOPS_EVENT,
  CORIOLIS_HOPS_READY_EVENT,
  CORIOLIS_SVG_HEIGHT,
  CORIOLIS_SVG_WIDTH,
  type CoriolisGravityRegime,
  type CoriolisHopArcSummary,
  type CoriolisHopDirection,
  type CoriolisHopsHudDetail,
  classifyGravityRegime,
  computeHopMarkerPoint,
  type FormattedGravityReadout,
  formatGravityReadout,
  formatGravityRegimeLabel,
  formatHopComparisonLine,
  formatTangentialSpeedLine,
  type HopArcGeometry,
  type HopMarkerPoint,
  type NormalizedCoriolisHopsDetail,
  normalizeCoriolisHopsDetail,
} from './types.ts';
