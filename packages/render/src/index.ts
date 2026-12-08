// @arcward/render: WebGPU in the render worker: device, frame loop, passes (sky, terrain, atmosphere, debug).
// Public entry point. Other packages may import only from here.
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
export type { TileSlot } from './terrain/cache.ts';
export type { TerrainTileSource } from './terrain/pass.ts';
export { type RenderWorker, type RenderWorkerHooks, startRenderWorker } from './worker.ts';
