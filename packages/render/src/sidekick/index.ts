// Public module entry for `?flags=sidekick` SK4 Survey Drone rendering (#4870).
export {
  createSidekickDronePass,
  default,
  flag,
  SidekickDronePass,
  type SidekickDronePassOptions,
  type SidekickDronePassStats,
} from './drone-pass.ts';
export {
  buildSidekickEffectsShaderWgsl,
  SIDEKICK_EFFECTS_SHADER_F16_WGSL,
  SIDEKICK_EFFECTS_SHADER_WGSL,
  SidekickEffectsRenderer,
} from './effects.ts';
export { buildSk4DroneModels, SK4_CONCEPT_SKETCH, SK4_MODEL_ROLES } from './model.ts';
export { packSidekickFrameInto } from './pack.ts';
export {
  applySidekickTrackUpdate,
  getSidekickTierBudget,
  isSidekickPosInOneillWindow,
  resolveSidekickQualityPreset,
  SIDEKICK_EFFECT_INSTANCE_FLOATS,
  SIDEKICK_EFFECT_KIND,
  SIDEKICK_EFFECT_MAX_DUST,
  SIDEKICK_EFFECT_MAX_INSTANCES,
  SIDEKICK_EFFECT_MAX_PER_DRONE,
  SIDEKICK_EFFECT_MAX_SPARKS,
  SIDEKICK_EFFECT_STORAGE_BYTES,
  SIDEKICK_EFFECT_STORAGE_FLOATS,
  SIDEKICK_EFFECT_UNIFORM_BYTES,
  SIDEKICK_EFFECT_UNIFORM_FLOATS,
  SIDEKICK_FLAG,
  SIDEKICK_HDR_CAP,
  SIDEKICK_MAX_DRONES,
  SIDEKICK_MAX_MODEL_INSTANCES,
  SIDEKICK_MODEL_SUBMESHES,
  SIDEKICK_ONEILL_SEAM_MARGIN,
  SIDEKICK_PASS_ORDER,
  SIDEKICK_PULSE_HZ,
  SIDEKICK_TIER_BUDGETS,
  type SidekickPackResult,
  type SidekickTierBudget,
  type SidekickTrack,
  safeSidekickDeltaS,
  stepSidekickTracks,
} from './types.ts';
