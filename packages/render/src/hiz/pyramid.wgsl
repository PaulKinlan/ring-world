// Multi-mip reversed-Z conservative MIN Hi-Z depth pyramid builder (#5376, #5374).
// Smallest reversed-Z value in each 2x2 (or 3x3 on odd bounds) footprint represents the farthest
// occluder (sky = 0.0, near = 1.0), enabling strictly conservative GPU occlusion culling.

struct HiZPassUniforms {
  srcWidth: u32,
  srcHeight: u32,
  dstWidth: u32,
  dstHeight: u32,
};

@group(0) @binding(0) var<uniform> params: HiZPassUniforms;
@group(0) @binding(1) var depthSrc: texture_depth_2d;
@group(0) @binding(2) var dstMip: texture_storage_2d<r32float, write>;

@compute @workgroup_size(8, 8, 1)
fn csHiZFromDepth(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= params.dstWidth || gid.y >= params.dstHeight) {
    return;
  }
  let maxCoord = vec2<i32>(i32(params.srcWidth) - 1, i32(params.srcHeight) - 1);
  let base = vec2<i32>(gid.xy * 2u);
  let c00 = min(base, maxCoord);
  let c10 = min(base + vec2<i32>(1, 0), maxCoord);
  let c01 = min(base + vec2<i32>(0, 1), maxCoord);
  let c11 = min(base + vec2<i32>(1, 1), maxCoord);

  var m = min(
    min(textureLoad(depthSrc, c00, 0), textureLoad(depthSrc, c10, 0)),
    min(textureLoad(depthSrc, c01, 0), textureLoad(depthSrc, c11, 0)),
  );

  let oddX = params.srcWidth >= 3u && (params.srcWidth & 1u) != 0u;
  let oddY = params.srcHeight >= 3u && (params.srcHeight & 1u) != 0u;
  if (oddX) {
    let cx2 = min(base.x + 2, maxCoord.x);
    m = min(m, min(textureLoad(depthSrc, vec2<i32>(cx2, c00.y), 0), textureLoad(depthSrc, vec2<i32>(cx2, c01.y), 0)));
    if (oddY) {
      let cy2 = min(base.y + 2, maxCoord.y);
      m = min(m, textureLoad(depthSrc, vec2<i32>(cx2, cy2), 0));
    }
  }
  if (oddY) {
    let cy2 = min(base.y + 2, maxCoord.y);
    m = min(m, min(textureLoad(depthSrc, vec2<i32>(c00.x, cy2), 0), textureLoad(depthSrc, vec2<i32>(c10.x, cy2), 0)));
  }

  textureStore(dstMip, vec2<i32>(gid.xy), vec4<f32>(m, 0.0, 0.0, 1.0));
}

struct HiZMipParams {
  srcWidth: u32,
  srcHeight: u32,
  dstWidth: u32,
  dstHeight: u32,
};

@group(0) @binding(0) var<uniform> mipParams: HiZMipParams;
@group(0) @binding(1) var srcMipTex: texture_2d<f32>;
@group(0) @binding(2) var dstMipTex: texture_storage_2d<r32float, write>;

@compute @workgroup_size(8, 8, 1)
fn csHiZDownsample(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= mipParams.dstWidth || gid.y >= mipParams.dstHeight) {
    return;
  }
  let maxCoord = vec2<i32>(i32(mipParams.srcWidth) - 1, i32(mipParams.srcHeight) - 1);
  let base = vec2<i32>(gid.xy * 2u);
  let c00 = min(base, maxCoord);
  let c10 = min(base + vec2<i32>(1, 0), maxCoord);
  let c01 = min(base + vec2<i32>(0, 1), maxCoord);
  let c11 = min(base + vec2<i32>(1, 1), maxCoord);

  var m = min(
    min(textureLoad(srcMipTex, c00, 0).x, textureLoad(srcMipTex, c10, 0).x),
    min(textureLoad(srcMipTex, c01, 0).x, textureLoad(srcMipTex, c11, 0).x),
  );

  let oddX = mipParams.srcWidth >= 3u && (mipParams.srcWidth & 1u) != 0u;
  let oddY = mipParams.srcHeight >= 3u && (mipParams.srcHeight & 1u) != 0u;
  if (oddX) {
    let cx2 = min(base.x + 2, maxCoord.x);
    m = min(m, min(textureLoad(srcMipTex, vec2<i32>(cx2, c00.y), 0).x, textureLoad(srcMipTex, vec2<i32>(cx2, c01.y), 0).x));
    if (oddY) {
      let cy2 = min(base.y + 2, maxCoord.y);
      m = min(m, textureLoad(srcMipTex, vec2<i32>(cx2, cy2), 0).x);
    }
  }
  if (oddY) {
    let cy2 = min(base.y + 2, maxCoord.y);
    m = min(m, min(textureLoad(srcMipTex, vec2<i32>(c00.x, cy2), 0).x, textureLoad(srcMipTex, vec2<i32>(c10.x, cy2), 0).x));
  }

  textureStore(dstMipTex, vec2<i32>(gid.xy), vec4<f32>(m, 0.0, 0.0, 1.0));
}
