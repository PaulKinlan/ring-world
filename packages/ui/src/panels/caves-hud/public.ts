// Public exports for packages/ui/src/panels/caves-hud (#1495, #2049).
export {
  CAVES_HUD_ACTION_EVENT,
  CAVES_HUD_EVENT,
  CAVES_HUD_READY_EVENT,
  type CaveHazardLevel,
  type CaveShaftKind,
  type CavesHudActionDetail,
  type CavesHudActionKind,
  type CavesHudDetail,
  deriveCaveHazard,
  FLOODED_CHAMBER_THRESHOLD_M,
  formatCaveDepthReadout,
  formatChamberSummary,
  formatShaftDistance,
  type NormalizedCavesHudDetail,
  normalizeCavesHudDetail,
} from './types.ts';
