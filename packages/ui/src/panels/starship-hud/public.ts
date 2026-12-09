// Public exports for packages/ui/src/panels/starship-hud.
export { STARSHIP_HUD_CSS } from './panel.ts';
export {
  type DeltaTone,
  type DockingGuidancePhase,
  type DockingTone,
  formatDockingDistance,
  formatDockingLockBadge,
  formatDockingVectors,
  formatGhostDeltaMs,
  formatRaceClockMs,
  type NormalizedStarshipDocking,
  type NormalizedStarshipHudDetail,
  type NormalizedStarshipRace,
  normalizeStarshipHudDetail,
  STARSHIP_HUD_EVENT,
  STARSHIP_HUD_READY_EVENT,
  type StarshipDockingInput,
  type StarshipHudDetail,
  type StarshipRaceInput,
} from './types.ts';
