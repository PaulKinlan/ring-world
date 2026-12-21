// render-compat-depth-copy (#7358): read scene depth the same way on every device.
//
// A full WebGPU device reads the `depth32float` scene depth directly. A compatibility
// device may not call `textureLoad` on a depth texture, so `DepthCopyPass` copies it into
// an `r32float` texture once a frame and passes read that instead. `sceneDepthWgsl(level)`
// in `frame/depth-copy.ts` fills in the texture type and the load below for the device's
// level (a pipeline-overridable constant cannot change a binding's type, so the choice is
// made when the shader text is built).
//
// A pass switches with a one-line change to its declaration
//   var sceneDepthTex: SceneDepthTexture;
// and calls `sceneDepthLoad(sceneDepthTex, px)` where it called
// `textureLoad(sceneDepthTex, px, 0)`.

alias SceneDepthTexture = SCENE_DEPTH_TEXTURE;

/** Reversed-Z scene depth at integer pixel `px` (0 = far plane), as `textureLoad` gave it. */
fn sceneDepthLoad(t: SceneDepthTexture, px: vec2<i32>) -> f32 {
  return SCENE_DEPTH_LOAD;
}
