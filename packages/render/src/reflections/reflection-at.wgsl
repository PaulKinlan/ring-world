// Neutral reflection stub provided by render-hifi-integration (#152).
// Replaced by render-reflections (#160), keeping these signatures stable so the water pass
// does not change.
// Returns vec3<f32>(0.0) (no reflected radiance).

fn sampleReflectionProbe(reflectDir: vec3<f32>, roughness: f32) -> vec3<f32> {
  _ = reflectDir;
  _ = roughness;
  return vec3<f32>(0.0);
}

fn reflectionAt(uv: vec2<f32>, reflectDir: vec3<f32>, roughness: f32) -> vec3<f32> {
  _ = uv;
  _ = reflectDir;
  _ = roughness;
  return vec3<f32>(0.0);
}
