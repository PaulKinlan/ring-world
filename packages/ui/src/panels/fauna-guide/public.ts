// Public exports for packages/ui/src/panels/fauna-guide (#1495, #2049).
export {
  type FaunaGuidePanelHandle,
  type FaunaGuidePanelOptions,
  mountFaunaGuidePanel,
} from './panel.ts';
export {
  FAUNA_ACTIVITY_CYCLES,
  FAUNA_BEHAVIORS,
  FAUNA_BODY_PLANS,
  FAUNA_DIETS,
  FAUNA_GUIDE_ACTION_EVENT,
  FAUNA_GUIDE_EVENT,
  FAUNA_GUIDE_FLAG,
  FAUNA_GUIDE_READY_EVENT,
  type FaunaGuideActionDetail,
  type FaunaGuideActivityCycle,
  type FaunaGuideBehavior,
  type FaunaGuideBodyPlan,
  type FaunaGuideDetail,
  type FaunaGuideDiet,
  type FaunaGuideSpeciesEntry,
  formatFaunaGuidePillLabel,
  type NormalizedFaunaGuideDetail,
  type NormalizedFaunaGuideSpecies,
  normalizeFaunaGuideDetail,
  summarizeScatterStatus,
} from './types.ts';
