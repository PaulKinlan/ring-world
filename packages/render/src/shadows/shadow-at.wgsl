// Neutral shadow stub provided by render-hifi-integration (#152).
// Replaced by render-shadows (#156), keeping this signature stable so lit passes do not change.
// `camRelPos` is the fragment's camera-relative local position (metres); `normal` is its unit local normal.
// Returns 1.0 (fully lit, unshadowed).
fn shadowAt(camRelPos: vec3<f32>, normal: vec3<f32>) -> f32 {
  _ = camRelPos;
  _ = normal;
  return 1.0;
}
