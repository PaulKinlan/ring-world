// Threshold-free dual-filter (Dual-Kawase) HDR bloom shaders.
// Level 0 downsample applies per-tap Karis luminance weighting to suppress single-pixel fireflies
// without darkening uniform bright regions. Upsample runs in-place with constant blend factors
// set by BloomPyramid so all 6 levels combine with equal 1/6 weights (energy-conserving).

const LUMA_WEIGHTS: vec3<f32> = vec3<f32>(0.2126, 0.7152, 0.0722);
const MAX_FP16: vec3<f32> = vec3<f32>(65504.0);

struct BloomParams {
  texelSize: vec2<f32>,
  fireflyStrength: f32,
  isFirst: f32,
};

@group(0) @binding(0) var srcTex: texture_2d<f32>;
@group(0) @binding(1) var linSampler: sampler;
@group(0) @binding(2) var<uniform> params: BloomParams;

struct VertexOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vsFull(@builtin(vertex_index) vi: u32) -> VertexOut {
  let p = vec2<f32>(f32((vi << 1u) & 2u), f32(vi & 2u));
  var out: VertexOut;
  out.pos = vec4<f32>(p * 2.0 - 1.0, 0.0, 1.0);
  out.uv = vec2<f32>(p.x, 1.0 - p.y);
  return out;
}

fn sanitizeHdr(c: vec3<f32>) -> vec3<f32> {
  return clamp(max(c, vec3<f32>(0.0)), vec3<f32>(0.0), MAX_FP16);
}

fn karisWeight(c: vec3<f32>, baseWeight: f32, strength: f32) -> f32 {
  let l = dot(c, LUMA_WEIGHTS);
  return baseWeight / (1.0 + l * strength);
}

@fragment
fn fsDown(in: VertexOut) -> @location(0) vec4<f32> {
  let t = params.texelSize;
  let s0 = sanitizeHdr(textureSampleLevel(srcTex, linSampler, in.uv, 0.0).rgb);
  let s1 = sanitizeHdr(textureSampleLevel(srcTex, linSampler, in.uv + vec2<f32>(-t.x, -t.y), 0.0).rgb);
  let s2 = sanitizeHdr(textureSampleLevel(srcTex, linSampler, in.uv + vec2<f32>(t.x, -t.y), 0.0).rgb);
  let s3 = sanitizeHdr(textureSampleLevel(srcTex, linSampler, in.uv + vec2<f32>(-t.x, t.y), 0.0).rgb);
  let s4 = sanitizeHdr(textureSampleLevel(srcTex, linSampler, in.uv + vec2<f32>(t.x, t.y), 0.0).rgb);

  if (params.isFirst > 0.5 && params.fireflyStrength > 0.0) {
    let k = params.fireflyStrength;
    let w0 = karisWeight(s0, 4.0, k);
    let w1 = karisWeight(s1, 1.0, k);
    let w2 = karisWeight(s2, 1.0, k);
    let w3 = karisWeight(s3, 1.0, k);
    let w4 = karisWeight(s4, 1.0, k);
    let invW = 1.0 / max(w0 + w1 + w2 + w3 + w4, 1e-6);
    return vec4<f32>((s0 * w0 + s1 * w1 + s2 * w2 + s3 * w3 + s4 * w4) * invW, 1.0);
  }

  return vec4<f32>((s0 * 4.0 + s1 + s2 + s3 + s4) * 0.125, 1.0);
}

@fragment
fn fsUp(in: VertexOut) -> @location(0) vec4<f32> {
  let t = params.texelSize;
  var acc = vec3<f32>(0.0);
  acc += textureSampleLevel(srcTex, linSampler, in.uv + vec2<f32>(-t.x * 2.0, 0.0), 0.0).rgb;
  acc += textureSampleLevel(srcTex, linSampler, in.uv + vec2<f32>(-t.x, t.y), 0.0).rgb * 2.0;
  acc += textureSampleLevel(srcTex, linSampler, in.uv + vec2<f32>(0.0, t.y * 2.0), 0.0).rgb;
  acc += textureSampleLevel(srcTex, linSampler, in.uv + vec2<f32>(t.x, t.y), 0.0).rgb * 2.0;
  acc += textureSampleLevel(srcTex, linSampler, in.uv + vec2<f32>(t.x * 2.0, 0.0), 0.0).rgb;
  acc += textureSampleLevel(srcTex, linSampler, in.uv + vec2<f32>(t.x, -t.y), 0.0).rgb * 2.0;
  acc += textureSampleLevel(srcTex, linSampler, in.uv + vec2<f32>(0.0, -t.y * 2.0), 0.0).rgb;
  acc += textureSampleLevel(srcTex, linSampler, in.uv + vec2<f32>(-t.x, -t.y), 0.0).rgb * 2.0;
  return vec4<f32>(acc * (1.0 / 12.0), 1.0);
}
