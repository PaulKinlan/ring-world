// Public barrel for the lazy `?flags=sidekick` main-thread integration (#4881).
export {
  attachSidekick,
  type SidekickBootOptions,
  type SidekickController,
} from './boot.ts';
export {
  createSidekickCapabilityTools,
  mapMaterialToCardSurface,
  projectSidekickRenderState,
  SIDEKICK_CAPABILITIES,
  SIDEKICK_TERRAFORM_PACK,
  type SidekickCapability,
  type SidekickCapabilityContext,
  type SidekickCapabilityResult,
  type SidekickCardSurface,
} from './capabilities.ts';
