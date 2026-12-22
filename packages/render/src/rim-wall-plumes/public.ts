// Compact public re-export barrel for `@arcward/render` (`src/index.ts` stays <= 600 LOC).
export {
  buildRimWallPlumesShaderWgsl,
  createRimWallPlumesPass,
  RIM_WALL_PLUMES_SHADER_F16_WGSL,
  RIM_WALL_PLUMES_SHADER_WGSL,
  type RimWallPlumesDebugOverride,
  RimWallPlumesPass,
  type RimWallPlumesPassOptions,
} from './pass.ts';
export {
  RIM_WALL_PLUMES_FLAG,
  RIM_WALL_PLUMES_HDR_CAP,
  RIM_WALL_PLUMES_PASS_ORDER,
  type RimWallPlumesHabitatMode,
  type RimWallPlumesPackOptions,
  type RimWallPlumesPassStats,
  type RimWallPlumesSkipReason,
} from './types.ts';
