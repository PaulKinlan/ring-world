// @arcward/render: WebGPU in the render worker: device, frame loop, passes (sky, terrain, atmosphere, debug).
// Public entry point. Other packages may import only from here.
export {
  BUILDERS_GATE_SHADER_F16_WGSL,
  BUILDERS_GATE_SHADER_WGSL,
  BuildersGatePass,
  createBuildersGatePass,
} from './builders-gate/pass.ts';
export {
  BUILDERS_GATE_FLAG,
  BUILDERS_GATE_MAX_HDR,
  BUILDERS_GATE_PASS_ORDER,
  type BuildersGateHabitatMode,
  type BuildersGateOptions,
  type BuildersGateSkipReason,
  type BuildersGateState,
} from './builders-gate/types.ts';
export { createGpu, type Gpu, NoWebGpuError } from './device/device.ts';
export {
  attachVramTracker,
  classifyVramSubsystem,
  estimateBufferBytes,
  estimateTextureBytes,
  formatBlockLayout,
  VRAM_CEILING_BYTES,
  VRAM_METRIC,
  VRAM_SUBSYSTEMS,
  type VramFormatBlock,
  VramGovernor,
  type VramGovernorOptions,
  type VramGuidance,
  type VramPressure,
  type VramSnapshot,
  type VramSubsystem,
  VramTracker,
  type VramTrackerOptions,
  vramCeilingForQuality,
  vramTrackerFor,
} from './device/vram.ts';
export { NEAR_M } from './frame/camera.ts';
export { discoverPasses, type PassEntry, type PassModule } from './frame/passes.ts';
export {
  MAX_RECOVERIES,
  Renderer,
  type RendererOptions,
  type RendererStats,
  type SnapshotSource,
} from './frame/renderer.ts';
export { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from './frame/targets.ts';
export type { PostToneMapHook } from './frame/tonemap.ts';
export { defaultLight, type LightFill } from './frame/uniforms.ts';
export { REBASE_M } from './frame/view.ts';
export {
  createRimLaunchPlumesPass,
  RIM_LAUNCH_PLUMES_SHADER_F16_WGSL,
  RIM_LAUNCH_PLUMES_SHADER_WGSL,
  RimLaunchPlumesPass,
} from './rim-launch-plumes/pass.ts';
export {
  RIM_LAUNCH_PLUMES_FLAG,
  RIM_LAUNCH_PLUMES_MAX_HDR,
  RIM_LAUNCH_PLUMES_PASS_ORDER,
  type RimLaunchHabitatMode,
  type RimLaunchOptions,
  type RimLaunchOverride,
  type RimLaunchSkipReason,
} from './rim-launch-plumes/types.ts';
export * from './shadow-squares/public.ts';
export {
  type BuildOneillCylinderOptions,
  buildOneillCylinderRingSpec,
  type EndCapHit,
  type ExternalSolarMirrorHit,
  encodeOneillWallSentinel,
  intersectEndCaps,
  intersectExternalSolarMirror,
  isCappedCylinder,
  isOneillWindowStrip,
  ONEILL_CYLINDER_FLAG,
  ONEILL_CYLINDER_PRESETS,
  type OneillCylinderPreset,
  type OneillCylinderPresetId,
  ringEndsOf,
  SKY_ENDCAP_SENTINEL,
  windowBandPairCount,
} from './sky/oneill.ts';
export type { TileSlot } from './terrain/cache.ts';
export type { TerrainTileSource } from './terrain/pass.ts';
export { type RenderWorker, type RenderWorkerHooks, startRenderWorker } from './worker.ts';
export { buildStampAtlasTexture, evaluateStampSdf } from './world-markings/atlas.ts';
export {
  createWorldMarkingsPass,
  packVisibleMarkingsInto,
  WORLD_MARKINGS_SHADER_WGSL,
  WorldMarkingsPass,
} from './world-markings/pass.ts';
export {
  DECAL_INSTANCE_BYTES,
  DECAL_INSTANCE_FLOATS,
  MARKING_ATLAS_COLS,
  MARKING_ATLAS_ROWS,
  MARKING_ATLAS_SIZE,
  MARKING_DRAW_DISTANCE_M,
  MARKING_FADE_START_M,
  MARKING_PIGMENT_IDS,
  MARKING_PIGMENT_RENDER_SPECS,
  MARKING_STAMP_COUNT,
  MARKING_STAMP_IDS,
  MARKING_STAMP_INDEX,
  MAX_VISIBLE_DECALS,
  type MarkingPigmentId,
  type MarkingPigmentRenderSpec,
  type MarkingStampId,
  type StampAtlasTexture,
  WORLD_MARKINGS_FLAG,
  WORLD_MARKINGS_PASS_ORDER,
  type WorldMarkingRenderItem,
} from './world-markings/types.ts';
export { buildMarkingsGallery, type MarkingsWorkbenchOptions } from './world-markings/workbench.ts';
