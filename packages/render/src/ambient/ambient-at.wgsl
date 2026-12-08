// Neutral ambient-occlusion stub provided by render-hifi-integration (#152).
// Replaced by render-ambient (#158), keeping this signature stable so lit passes do not change.
// `screenUv` is in [0, 1]^2 (internal target coordinates); `bakedHorizonAo` is the surface's
// baked horizon occlusion in [0, 1] (pass 1.0 when none is available); `linearDepthM` is
// camera-space linear distance in metres for bilateral upsampling.
// Scales the ambient term only, never direct star light. Returns 1.0 (unoccluded).
fn ambientAt(screenUv: vec2<f32>, bakedHorizonAo: f32, linearDepthM: f32) -> f32 {
  _ = screenUv;
  _ = bakedHorizonAo;
  _ = linearDepthM;
  return 1.0;
}
