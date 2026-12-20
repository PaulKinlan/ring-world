// @arcward/render-webgl2: scoped lazy-loaded raw WebGL2 mobile fallback renderer (layer 6).
export {
  type BackingResolution,
  clampBackingResolution,
  classifyGlVendorGroup,
  classifyGlVendorString,
  type GlVendorGroup,
} from './context/limits.ts';
export { compileProgram, compileShader } from './context/program.ts';
export {
  FRAME_UNIFORMS_UBO_BINDING,
  NoWebGl2Error,
  WEBGL2_CONTEXT_ATTRIBUTES,
  type WebGl2CanvasLike,
  WebGl2Context,
  type WebGl2ContextOptions,
} from './context/webgl2-context.ts';
export {
  type WebGl2Mat4,
  webgl2Invert,
  webgl2Mat4,
  webgl2Transform,
  webgl2ViewProjection,
} from './frame/camera.ts';
export type { WebGl2FrameState, WebGl2Pass, WebGl2PassContext } from './frame/pass.ts';
export {
  type WebGl2CaptureResult,
  WebGl2Renderer,
  type WebGl2RendererOptions,
  type WebGl2RendererStats,
  type WebGl2SnapshotSource,
} from './frame/renderer.ts';
export {
  FRAME_UNIFORMS_GLSL,
  FRAME_UNIFORMS_GLSL_FIELDS,
  type GlslUniformFieldSpec,
  WebGl2UniformWriter,
} from './frame/uniforms-glsl.ts';
export {
  startWebGl2RenderWorker,
  type WebGl2RenderWorker,
  type WebGl2WorkerHooks,
} from './worker.ts';
