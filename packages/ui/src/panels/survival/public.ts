// Public exports for packages/ui/src/panels/survival (#1495, #2049).
export { mountSurvivalPanel, type SurvivalPanelHandle } from './panel.ts';
export {
  formatSurvivalAlertLabel,
  formatSurvivalStatBadge,
  normalizeSurvivalHudDetail,
  SIM_SURVIVAL_FLAG,
  SURVIVAL_ACTION_EVENT,
  SURVIVAL_HUD_EVENT,
  SURVIVAL_READY_EVENT,
  type SurvivalActionDetail,
  type SurvivalActionKind,
  type SurvivalAlertLevel,
  type SurvivalHazardFlags,
  type SurvivalHudDetail,
  UI_SURVIVAL_ALERT_LABELS,
} from './types.ts';
