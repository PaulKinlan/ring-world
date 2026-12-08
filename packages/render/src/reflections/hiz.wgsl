// Reversed-Z conservative MAX hierarchical-depth (Hi-Z) pyramid builder.
// Largest reversed-Z value in each 2x2 tile represents the nearest occluder (sky = 0.0, near = 1.0).

struct HiZDims {
  srcWidth: u32,
  srcHeight: u32,
  dstWidth: u32,
  dstHeight: u32,
};

@group(0) @binding(0) var<uniform> dims: HiZDims;
@group(0) @binding(1) var depthSrc: texture_depth_2d;
@group(0) @binding(2) var dstHiZ: texture_storage_2d<r32float, write>;

@group(0) @binding(3) var hizSrc: texture_2d<f32>;

@compute @workgroup_size(8, 8, 1)
fn csHiZInit(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= dims.dstWidth || gid.y >= dims.dstHeight) {
    return;
  }
  let maxCoord = vec2<i32>(i32(dims.srcWidth) - 1, i32(dims.srcHeight) - 1);
  let base = vec2<i32>(gid.xy) * 2;
  let d00 = textureLoad(depthSrc, clamp(base, vec2<i32>(0), maxCoord), 0);
  let d10 = textureLoad(depthSrc, clamp(base + vec2<i32>(1, 0), vec2<i32>(0), maxCoord), 0);
  let d01 = textureLoad(depthSrc, clamp(base + vec2<i32>(0, 1), vec2<i32>(0), maxCoord), 0);
  let d11 = textureLoad(depthSrc, clamp(base + vec2<i32>(1, 1), vec2<i32>(0), maxCoord), 0);
  var best = max(max(d00, d10), max(d01, d11));
  if ((dims.srcWidth & 1u) != 0u && gid.x + 1u == dims.dstWidth) {
    let e0 = textureLoad(depthSrc, clamp(base + vec2<i32>(2, 0), vec2<i32>(0), maxCoord), 0);
    let e1 = textureLoad(depthSrc, clamp(base + vec2<i32>(2, 1), vec2<i32>(0), maxCoord), 0);
    best = max(best, max(e0, e1));
  }
  if ((dims.srcHeight & 1u) != 0u && gid.y + 1u == dims.dstHeight) {
    let e0 = textureLoad(depthSrc, clamp(base + vec2<i32>(0, 2), vec2<i32>(0), maxCoord), 0);
    let e1 = textureLoad(depthSrc, clamp(base + vec2<i32>(1, 2), vec2<i32>(0), maxCoord), 0);
    best = max(best, max(e0, e1));
  }
  textureStore(dstHiZ, vec2<i32>(gid.xy), vec4<f32>(best, 0.0, 0.0, 1.0));
}

@compute @workgroup_size(8, 8, 1)
fn csHiZDown(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= dims.dstWidth || gid.y >= dims.dstHeight) {
    return;
  }
  let maxCoord = vec2<i32>(i32(dims.srcWidth) - 1, i32(dims.srcHeight) - 1);
  let base = vec2<i32>(gid.xy) * 2;
  let d00 = textureLoad(hizSrc, clamp(base, vec2<i32>(0), maxCoord), 0).x;
  let d10 = textureLoad(hizSrc, clamp(base + vec2<i32>(1, 0), vec2<i32>(0), maxCoord), 0).x;
  let d01 = textureLoad(hizSrc, clamp(base + vec2<i32>(0, 1), vec2<i32>(0), maxCoord), 0).x;
  let d11 = textureLoad(hizSrc, clamp(base + vec2<i32>(1, 1), vec2<i32>(0), maxCoord), 0).x;
  let best = max(max(d00, d10), max(d01, d11));
  textureStore(dstHiZ, vec2<i32>(gid.xy), vec4<f32>(best, 0.0, 0.0, 1.0));
}
