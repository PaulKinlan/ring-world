// TEMPORARY LOCAL SHIM matching `packages/render/src/reflections/reflection-at.wgsl` from
// render-hifi-integration (#152, PR #368) and render-reflections (#160, PR #362).
// DELETE THIS FILE once #152 and #160 land on `main` and import `../reflections/reflection-at.wgsl?raw`.
//
// Expects the consuming shader to bind `reflectionTex`, `reflectionProbe`, `reflectionSampler`,
// and compose `OCTAHEDRAL_WGSL` (`octEncode`).

const REFLECTION_PROBE_MAX_MIP: f32 = 4.0;

fn sampleReflectionProbe(reflectDir: vec3<f32>, roughness: f32) -> vec3<f32> {
  let len2 = dot(reflectDir, reflectDir);
  let dir = select(vec3<f32>(0.0, 0.0, 1.0), reflectDir * inverseSqrt(len2), len2 > 1e-12);
  let uv = octEncode(dir);
  let lod = clamp(roughness, 0.0, 1.0) * REFLECTION_PROBE_MAX_MIP;
  return textureSampleLevel(reflectionProbe, reflectionSampler, uv, lod).rgb;
}

fn reflectionAt(uv: vec2<f32>, reflectDir: vec3<f32>, roughness: f32) -> vec3<f32> {
  let clampedUv = clamp(uv, vec2<f32>(0.0), vec2<f32>(1.0));
  let ssr = textureSampleLevel(reflectionTex, reflectionSampler, clampedUv, 0.0);
  let probe = sampleReflectionProbe(reflectDir, roughness);
  let edge = max(abs(uv.x - 0.5), abs(uv.y - 0.5)) * 2.0;
  let inBounds = 1.0 - smoothstep(0.92, 1.0, edge);
  let weight = clamp(ssr.a, 0.0, 1.0) * inBounds;
  return mix(probe, ssr.rgb, weight);
}
