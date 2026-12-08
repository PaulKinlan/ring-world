// Neutral wind-displacement stub provided by render-hifi-integration (#152).
// Replaced by render-vegetation-look (#162), keeping this signature stable so the tree and
// ground-cover passes do not change.
// `stiffness = 1.0` is rigidly pinned (zero offset); `stiffness = 0.0` is full flex.
// Returns zero offset in camera-relative local metres.
fn windOffset(worldPos: vec3<f32>, stiffness: f32, phase: f32, wind: vec4<f32>) -> vec3<f32> {
  _ = worldPos;
  _ = stiffness;
  _ = phase;
  _ = wind;
  return vec3<f32>(0.0);
}
