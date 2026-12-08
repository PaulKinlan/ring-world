// Neutral shadow stub shared with render-hifi-integration (#152) until lit passes bind
// ShadowResources at @group(1). Bound shader code lives in `shadow-sample.wgsl` and is
// included via `shadowAtWgsl(group)` (`shadow-at.ts`).
// `camRelPos` is the fragment's camera-relative local position (metres); `normal` is its
// unit local normal. Returns 1.0 (fully lit, unshadowed).
fn shadowAt(camRelPos: vec3<f32>, normal: vec3<f32>) -> f32 {
  _ = camRelPos;
  _ = normal;
  return 1.0;
}
