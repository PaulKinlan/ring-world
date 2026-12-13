// Include for the water pass at order 280 (#323, docs/design/34 & 35).
// Exported via `REFLECTION_AT_WGSL` from `packages/render/src/reflections/pass.ts`.
// `reflection-at.wgsl` retains the neutral 0-binding compatibility stub from #152 until the
// post-Wave-6 hook-binding pass updates `src/frame/hifi.browser.test.ts`.
//
// Expects the consuming shader to bind:
//   reflectionTex: texture_2d<f32>       // PASS_ORDER.reflections output (rgb = HDR radiance, a = SSR confidence)
//   reflectionProbe: texture_2d<f32>     // pre-filtered octahedral sky-and-arch probe (5 mips)
//   reflectionSampler: sampler           // linear clamp-to-edge filtering sampler (mipmapFilter: 'linear')
//
// Also expects `octEncode(vec3<f32>) -> vec2<f32>` from `packages/render/src/wgsl/octahedral.ts`.

const REFLECTION_PROBE_MAX_MIP: f32 = 4.0;

fn sampleReflectionProbe(reflectDir: vec3<f32>, roughness: f32) -> vec3<f32> {
  let len2 = dot(reflectDir, reflectDir);
  let dir = select(vec3<f32>(0.0, 0.0, 1.0), reflectDir * inverseSqrt(max(len2, 1e-12)), len2 > 1e-12);
  let uv = octEncode(dir);
  let lod = clamp(roughness, 0.0, 1.0) * REFLECTION_PROBE_MAX_MIP;
  return textureSampleLevel(reflectionProbe, reflectionSampler, uv, lod).rgb;
}

// Samples this frame's resolved screen-space reflection at screen UV (offset by the caller's wave
// distortion when desired), smoothly blending into the pre-filtered sky-and-arch probe near edges
// or where SSR confidence drops to zero.
fn reflectionAt(uv: vec2<f32>, reflectDir: vec3<f32>, roughness: f32) -> vec3<f32> {
  let edge = max(abs(uv.x - 0.5), abs(uv.y - 0.5)) * 2.0;
  let inBounds = 1.0 - smoothstep(0.92, 1.0, edge);
  if (inBounds <= 0.0) {
    return sampleReflectionProbe(reflectDir, roughness);
  }
  let clampedUv = clamp(uv, vec2<f32>(0.0), vec2<f32>(1.0));
  let ssr = textureSampleLevel(reflectionTex, reflectionSampler, clampedUv, 0.0);
  let weight = clamp(ssr.a, 0.0, 1.0) * inBounds;
  if (weight >= 0.999) {
    return ssr.rgb;
  }
  let probe = sampleReflectionProbe(reflectDir, roughness);
  return mix(probe, ssr.rgb, weight);
}
