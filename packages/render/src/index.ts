// @arcward/render: WebGPU in the render worker: device, frame loop, passes (sky, terrain, atmosphere, debug).
// Public entry point. Other packages may import only from here.
export { createGpu, type Gpu, NoWebGpuError } from './device/device.ts';
export { NEAR_M, PITCH_LIMIT_RAD } from './frame/camera.ts';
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
export { LOOK_RAD_PER_PX, REBASE_M, SIM_TICK_MS } from './frame/view.ts';
export { type RenderWorker, startRenderWorker } from './worker.ts';
