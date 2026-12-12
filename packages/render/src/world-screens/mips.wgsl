// Mip chain for a world screen's picture (`?flags=world-screens`, #4898). The pass owns an
// `rgba8unorm-srgb` copy of each picture so filtering happens in linear light and far screens
// average their text instead of shimmering. Level 0 is copied texel for texel (decoding sRGB
// when the source is a plain unorm texture holding sRGB values); each further level is a 2x2
// box from the one above via one bilinear tap at the shared corner.

@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var srcSampler: sampler;

struct BlitVOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vsBlit(@builtin(vertex_index) vid: u32) -> BlitVOut {
  // One triangle covering the target.
  let x = f32((vid << 1u) & 2u);
  let y = f32(vid & 2u);
  var out: BlitVOut;
  out.pos = vec4<f32>(x * 2.0 - 1.0, 1.0 - y * 2.0, 0.0, 1.0);
  out.uv = vec2<f32>(x, y);
  return out;
}

fn wsSrgbToLinear(c: vec3<f32>) -> vec3<f32> {
  let lo = c / 12.92;
  let hi = pow((c + 0.055) / 1.055, vec3<f32>(2.4));
  return select(hi, lo, c <= vec3<f32>(0.04045));
}

fn wsLoadSrc(pos: vec4<f32>) -> vec4<f32> {
  let dims = vec2<i32>(textureDimensions(src, 0));
  let p = clamp(vec2<i32>(pos.xy), vec2<i32>(0), dims - vec2<i32>(1));
  return textureLoad(src, p, 0);
}

// Source already in linear light (an `-srgb` texture): copy as is.
@fragment
fn fsCopyLinear(in: BlitVOut) -> @location(0) vec4<f32> {
  return wsLoadSrc(in.pos);
}

// Source is a plain unorm texture holding sRGB-encoded values (what canvas and HTML draw).
@fragment
fn fsCopyDecode(in: BlitVOut) -> @location(0) vec4<f32> {
  let t = wsLoadSrc(in.pos);
  return vec4<f32>(wsSrgbToLinear(clamp(t.rgb, vec3<f32>(0.0), vec3<f32>(1.0))), t.a);
}

@fragment
fn fsDown(in: BlitVOut) -> @location(0) vec4<f32> {
  return textureSampleLevel(src, srcSampler, in.uv, 0.0);
}
