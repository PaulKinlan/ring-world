// Threshold-free dual-filter (Dual-Kawase) HDR bloom in compute so all 6 downsample dispatches
// and 5 upsample dispatches share a single GPUComputePassEncoder alongside luminance exposure,
// avoiding per-mip render-pass TBDR flush/resolve overhead on tile-based GPUs (Apple Metal 3).
//
// `csDownFirst` applies per-tap Karis luminance weighting on level 0 to suppress isolated
// specular / star-edge fireflies while remaining strictly energy-conserving on uniform fields.
// `csUp` reads the matching downsample mip via `textureLoad` and mixes the 8-tap blurred coarser
// mip by `w = k / (k + 1)` so every octave carries an equal 1 / BLOOM_LEVELS energy share.

const LUMA_WEIGHTS: vec3<f32> = vec3<f32>(0.2126, 0.7152, 0.0722);
const MAX_FP16: vec3<f32> = vec3<f32>(65504.0);

struct BloomStepParams {
  // xy: sampling offset in UV units, zw: 1 / dstSize
  texelAndInvDst: vec4<f32>,
  // x: dstWidth, y: dstHeight, z: fireflyStrength (level 0), w: upsample blend weight
  dimsAndWeights: vec4<f32>,
};

@group(0) @binding(0) var srcTex: texture_2d<f32>;
@group(0) @binding(1) var linSampler: sampler;
@group(0) @binding(2) var dstTex: texture_storage_2d<rgba16float, write>;
@group(0) @binding(3) var<uniform> params: BloomStepParams;

@group(0) @binding(4) var baseTex: texture_2d<f32>;

fn sanitizeHdr(c: vec3<f32>) -> vec3<f32> {
  return clamp(max(c, vec3<f32>(0.0)), vec3<f32>(0.0), MAX_FP16);
}

fn karisWeight(c: vec3<f32>, baseWeight: f32, strength: f32) -> f32 {
  return baseWeight / (1.0 + dot(c, LUMA_WEIGHTS) * strength);
}

@compute @workgroup_size(8, 8, 1)
fn csDownFirst(@builtin(global_invocation_id) gid: vec3<u32>) {
  let dstW = u32(params.dimsAndWeights.x);
  let dstH = u32(params.dimsAndWeights.y);
  if (gid.x >= dstW || gid.y >= dstH) {
    return;
  }
  let uv = (vec2<f32>(gid.xy) + vec2<f32>(0.5)) * params.texelAndInvDst.zw;
  let t = params.texelAndInvDst.xy;
  let s0 = sanitizeHdr(textureSampleLevel(srcTex, linSampler, uv, 0.0).rgb);
  let s1 = sanitizeHdr(textureSampleLevel(srcTex, linSampler, uv + vec2<f32>(-t.x, -t.y), 0.0).rgb);
  let s2 = sanitizeHdr(textureSampleLevel(srcTex, linSampler, uv + vec2<f32>(t.x, -t.y), 0.0).rgb);
  let s3 = sanitizeHdr(textureSampleLevel(srcTex, linSampler, uv + vec2<f32>(-t.x, t.y), 0.0).rgb);
  let s4 = sanitizeHdr(textureSampleLevel(srcTex, linSampler, uv + vec2<f32>(t.x, t.y), 0.0).rgb);

  let k = params.dimsAndWeights.z;
  var outCol: vec3<f32>;
  if (k > 0.0) {
    let w0 = karisWeight(s0, 4.0, k);
    let w1 = karisWeight(s1, 1.0, k);
    let w2 = karisWeight(s2, 1.0, k);
    let w3 = karisWeight(s3, 1.0, k);
    let w4 = karisWeight(s4, 1.0, k);
    let invW = 1.0 / max(w0 + w1 + w2 + w3 + w4, 1e-6);
    outCol = (s0 * w0 + s1 * w1 + s2 * w2 + s3 * w3 + s4 * w4) * invW;
  } else {
    outCol = (s0 * 4.0 + s1 + s2 + s3 + s4) * 0.125;
  }
  textureStore(dstTex, vec2<i32>(gid.xy), vec4<f32>(outCol, 1.0));
}

@compute @workgroup_size(8, 8, 1)
fn csDown(@builtin(global_invocation_id) gid: vec3<u32>) {
  let dstW = u32(params.dimsAndWeights.x);
  let dstH = u32(params.dimsAndWeights.y);
  if (gid.x >= dstW || gid.y >= dstH) {
    return;
  }
  let uv = (vec2<f32>(gid.xy) + vec2<f32>(0.5)) * params.texelAndInvDst.zw;
  let t = params.texelAndInvDst.xy;
  let s0 = textureSampleLevel(srcTex, linSampler, uv, 0.0).rgb;
  let s1 = textureSampleLevel(srcTex, linSampler, uv + vec2<f32>(-t.x, -t.y), 0.0).rgb;
  let s2 = textureSampleLevel(srcTex, linSampler, uv + vec2<f32>(t.x, -t.y), 0.0).rgb;
  let s3 = textureSampleLevel(srcTex, linSampler, uv + vec2<f32>(-t.x, t.y), 0.0).rgb;
  let s4 = textureSampleLevel(srcTex, linSampler, uv + vec2<f32>(t.x, t.y), 0.0).rgb;
  let outCol = (s0 * 4.0 + s1 + s2 + s3 + s4) * 0.125;
  textureStore(dstTex, vec2<i32>(gid.xy), vec4<f32>(outCol, 1.0));
}

@compute @workgroup_size(8, 8, 1)
fn csUp(@builtin(global_invocation_id) gid: vec3<u32>) {
  let dstW = u32(params.dimsAndWeights.x);
  let dstH = u32(params.dimsAndWeights.y);
  if (gid.x >= dstW || gid.y >= dstH) {
    return;
  }
  let uv = (vec2<f32>(gid.xy) + vec2<f32>(0.5)) * params.texelAndInvDst.zw;
  let t = params.texelAndInvDst.xy;
  var acc = vec3<f32>(0.0);
  acc += textureSampleLevel(srcTex, linSampler, uv + vec2<f32>(-t.x * 2.0, 0.0), 0.0).rgb;
  acc += textureSampleLevel(srcTex, linSampler, uv + vec2<f32>(-t.x, t.y), 0.0).rgb * 2.0;
  acc += textureSampleLevel(srcTex, linSampler, uv + vec2<f32>(0.0, t.y * 2.0), 0.0).rgb;
  acc += textureSampleLevel(srcTex, linSampler, uv + vec2<f32>(t.x, t.y), 0.0).rgb * 2.0;
  acc += textureSampleLevel(srcTex, linSampler, uv + vec2<f32>(t.x * 2.0, 0.0), 0.0).rgb;
  acc += textureSampleLevel(srcTex, linSampler, uv + vec2<f32>(t.x, -t.y), 0.0).rgb * 2.0;
  acc += textureSampleLevel(srcTex, linSampler, uv + vec2<f32>(0.0, -t.y * 2.0), 0.0).rgb;
  acc += textureSampleLevel(srcTex, linSampler, uv + vec2<f32>(-t.x, -t.y), 0.0).rgb * 2.0;
  let blurred = acc * (1.0 / 12.0);
  let base = textureLoad(baseTex, vec2<i32>(gid.xy), 0).rgb;
  let outCol = mix(base, blurred, params.dimsAndWeights.w);
  textureStore(dstTex, vec2<i32>(gid.xy), vec4<f32>(outCol, 1.0));
}
