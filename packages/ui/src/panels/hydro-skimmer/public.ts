// Public exports for packages/ui/src/panels/hydro-skimmer (#173 Mechanic #5).
export {
  HYDRO_SKIMMER_CSS,
  type HydroSkimmerPanelHandle,
  mountHydroSkimmerPanel,
} from './panel.ts';
export {
  buildSkimmerProfileGeometry,
  classifySkimmerRegime,
  type FormattedSkimmerGauge,
  formatCascadeHandoffBadge,
  formatRiverCurrentLine,
  formatSkimmerGauge,
  formatSkimmerRegimeLabel,
  HYDRO_SKIMMER_DEFAULT_CAVITATION_MPS,
  HYDRO_SKIMMER_DEFAULT_MAX_RIDE_HEIGHT_M,
  HYDRO_SKIMMER_DEFAULT_MAX_SPEED_MPS,
  HYDRO_SKIMMER_DEFAULT_TAKEOFF_MPS,
  HYDRO_SKIMMER_EVENT,
  HYDRO_SKIMMER_READY_EVENT,
  HYDRO_SKIMMER_SVG_HEIGHT,
  HYDRO_SKIMMER_SVG_WIDTH,
  type HydroSkimmerHudDetail,
  type HydroSkimmerHudDirection,
  type HydroSkimmerHudRegime,
  type NormalizedHydroSkimmerDetail,
  normalizeHydroSkimmerDetail,
  type SkimmerProfileGeometry,
} from './types.ts';
