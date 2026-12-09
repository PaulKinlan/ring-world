// Reversed-Z conservative MAX quarter-res hierarchical-depth builder (1/4 x 1/4 directly from depthSrc).
// Largest reversed-Z value in each 4x4 block represents the nearest occluder (sky = 0.0, near = 1.0).

struct HiZDims {
  srcWidth: u32,
  srcHeight: u32,
  dstWidth: u32,
  dstHeight: u32,
};

@group(0) @binding(0) var<uniform> dims: HiZDims;
@group(0) @binding(1) var depthSrc: texture_depth_2d;
@group(0) @binding(2) var dstHiZ: texture_storage_2d<r32float, write>;
@group(0) @binding(3) var depthSampler: sampler;

@compute @workgroup_size(8, 8, 1)
fn csHiZQuarter(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= dims.dstWidth || gid.y >= dims.dstHeight) {
    return;
  }
  let invSrc = vec2<f32>(1.0 / f32(dims.srcWidth), 1.0 / f32(dims.srcHeight));
  let base = vec2<f32>(gid.xy * 4u);
  let g00 = textureGather(depthSrc, depthSampler, (base + vec2<f32>(1.0, 1.0)) * invSrc);
  let g10 = textureGather(depthSrc, depthSampler, (base + vec2<f32>(3.0, 1.0)) * invSrc);
  let g01 = textureGather(depthSrc, depthSampler, (base + vec2<f32>(1.0, 3.0)) * invSrc);
  let g11 = textureGather(depthSrc, depthSampler, (base + vec2<f32>(3.0, 3.0)) * invSrc);
  let m4 = max(max(g00, g10), max(g01, g11));
  let best = max(max(m4.x, m4.y), max(m4.z, m4.w));
  textureStore(dstHiZ, vec2<i32>(gid.xy), vec4<f32>(best, 0.0, 0.0, 1.0));
}
