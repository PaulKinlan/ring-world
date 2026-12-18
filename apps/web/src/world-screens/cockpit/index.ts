// Public surface of `apps/web/src/world-screens/cockpit` (#4901, design 44).
export {
  type ActiveCockpitPanel,
  type CockpitScreenDesc,
  type CockpitViewMode,
  type CockpitViewState,
  createWorldScreenCockpitController,
  type WorldScreenCockpitController,
  type WorldScreenCockpitOptions,
} from './controller.ts';
export {
  buildCockpitViewModel,
  COCKPIT_REFRESH_HZ,
  COCKPIT_REFRESH_MS,
  type CockpitModelInput,
  type CockpitViewModel,
  cockpitSignature,
} from './model.ts';
export {
  COCKPIT_PLACEMENT_BY_CRAFT,
  type CockpitCraftTier,
  type CockpitPanelPlacement,
  type CockpitPlacementSpec,
  computeCockpitPanelPose,
  isCockpitCraft,
} from './pose.ts';
export {
  acquireCockpitStyles,
  COCKPIT_CSS,
  COCKPIT_HEIGHT_PX,
  COCKPIT_STYLE_ID,
  COCKPIT_WIDTH_PX,
  type CockpitPresentation,
  type CockpitView,
  createCockpitView,
} from './view.ts';
