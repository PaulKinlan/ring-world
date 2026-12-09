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

@compute @workgroup_size(8, 8, 1)
fn csHiZQuarter(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= dims.dstWidth || gid.y >= dims.dstHeight) {
    return;
  }
  let maxCoord = vec2<i32>(i32(dims.srcWidth) - 1, i32(dims.srcHeight) - 1);
  let base = vec2<i32>(gid.xy) * 4;
  var best: f32 = 0.0;
  if (base.x + 3 <= maxCoord.x && base.y + 3 <= maxCoord.y) {
    for (var dy: i32 = 0; dy < 4; dy++) {
      let sy = base.y + dy;
      let r0 = textureLoad(depthSrc, vec2<i32>(base.x, sy), 0);
      let r1 = textureLoad(depthSrc, vec2<i32>(base.x + 1, sy), 0);
      let r2 = textureLoad(depthSrc, vec2<i32>(base.x + 2, sy), 0);
      let r3 = textureLoad(depthSrc, vec2<i32>(base.x + 3, sy), 0);
      best = max(best, max(max(r0, r1), max(r2, r3)));
    }
  } else {
    for (var dy: i32 = 0; dy < 4; dy++) {
      let sy = min(base.y + dy, maxCoord.y);
      let r0 = textureLoad(depthSrc, vec2<i32>(min(base.x, maxCoord.x), sy), 0);
      let r1 = textureLoad(depthSrc, vec2<i32>(min(base.x + 1, maxCoord.x), sy), 0);
      let r2 = textureLoad(depthSrc, vec2<i32>(min(base.x + 2, maxCoord.x), sy), 0);
      let r3 = textureLoad(depthSrc, vec2<i32>(min(base.x + 3, maxCoord.x), sy), 0);
      best = max(best, max(max(r0, r1), max(r2, r3)));
    }
  }
  textureStore(dstHiZ, vec2<i32>(gid.xy), vec4<f32>(best, 0.0, 0.0, 1.0));
}
