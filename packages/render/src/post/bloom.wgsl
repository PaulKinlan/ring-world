// Threshold-free dual-filter (Dual-Kawase) HDR bloom in compute so all 6 downsample dispatches
// and 5 upsample dispatches share a single GPUComputePassEncoder alongside luminance exposure,
// avoiding per-mip render-pass TBDR flush/resolve overhead on tile-based GPUs (Apple Metal 3).
//
// `csDownFirst` applies per-tap Karis luminance weighting on level 0 to suppress isolated
// specular / star-edge fireflies while remaining strictly energy-conserving on uniform fields.
// `csUp` reads the matching downsample mip via `textureLoad` and mixes the 8-tap blurred coarser
// mip by `w = k / (k + 1)` so every octave carries an equal 1 / BLOOM_LEVELS energy share.

// Baseline uses `f32`; `buildBloomWgsl(true)` swaps `bf16`/`bvec3` to `f16` when `shader-f16` is supported.
alias bf16 = f32;
alias bvec3 = vec3<f32>;

override BL_USE_SPEC: bool = false;
override BL_QUARTER_BOX: bool = true;
override BL_HAS_FIREFLY: bool = true;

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

fn sanitizeHdrF32(c: vec3<f32>) -> vec3<f32> {
  // IEEE-754: `NaN >= 0.0` is strictly false, so `select` strips both NaN and negative values
  // before clamping `+Inf` to `MAX_FP16`, preventing a single NaN pixel from spreading across bloom mips.
  return min(select(vec3<f32>(0.0), c, c >= vec3<f32>(0.0)), MAX_FP16);
}

fn sanitizeHdr(c: vec3<f32>) -> bvec3 {
  return bvec3(sanitizeHdrF32(c));
}

fn karisWeightScaled(c: bvec3, baseWeight: f32, lumaScaled: vec3<f32>) -> f32 {
  return baseWeight / (1.0 + dot(vec3<f32>(c), lumaScaled));
}

@compute @workgroup_size(8, 8, 1)
fn csDownFirst(@builtin(global_invocation_id) gid: vec3<u32>) {
  let outDims = textureDimensions(dstTex);
  let dstW = min(u32(max(params.dimsAndWeights.x, 0.0)), outDims.x);
  let dstH = min(u32(max(params.dimsAndWeights.y, 0.0)), outDims.y);
  if (gid.x >= dstW || gid.y >= dstH) {
    return;
  }
  let uv = (vec2<f32>(gid.xy) + vec2<f32>(0.5)) * params.texelAndInvDst.zw;
  let t = params.texelAndInvDst.xy;
  let k = params.dimsAndWeights.z;
  let isQuarterBox = select(params.dimsAndWeights.w > 0.5, BL_QUARTER_BOX, BL_USE_SPEC);
  let hasFirefly = select(k > 0.0, BL_HAS_FIREFLY, BL_USE_SPEC);
  var outCol: vec3<f32>;
  if (isQuarterBox) {
    // 4 disjoint bilinear taps at (+/-1, +/-1) source texels cover all 16 texels of the 4x4 cell
    // with equal weight, cutting level-0 pixels and srcTex fetches ~4-5x on >=512px inputs.
    if (hasFirefly) {
      let lk = LUMA_WEIGHTS * k;
      let s1 = sanitizeHdr(textureSampleLevel(srcTex, linSampler, uv + vec2<f32>(-t.x, -t.y), 0.0).rgb);
      var sumW = karisWeightScaled(s1, 1.0, lk);
      var sumCol = vec3<f32>(s1) * sumW;

      let s2 = sanitizeHdr(textureSampleLevel(srcTex, linSampler, uv + vec2<f32>(t.x, -t.y), 0.0).rgb);
      let w2 = karisWeightScaled(s2, 1.0, lk);
      sumCol += vec3<f32>(s2) * w2;
      sumW += w2;

      let s3 = sanitizeHdr(textureSampleLevel(srcTex, linSampler, uv + vec2<f32>(-t.x, t.y), 0.0).rgb);
      let w3 = karisWeightScaled(s3, 1.0, lk);
      sumCol += vec3<f32>(s3) * w3;
      sumW += w3;

      let s4 = sanitizeHdr(textureSampleLevel(srcTex, linSampler, uv + vec2<f32>(t.x, t.y), 0.0).rgb);
      let w4 = karisWeightScaled(s4, 1.0, lk);
      sumCol += vec3<f32>(s4) * w4;
      sumW += w4;

      outCol = sumCol * (1.0 / max(sumW, 1e-6));
    } else {
      var acc = sanitizeHdr(textureSampleLevel(srcTex, linSampler, uv + vec2<f32>(-t.x, -t.y), 0.0).rgb) * bf16(0.25);
      acc += sanitizeHdr(textureSampleLevel(srcTex, linSampler, uv + vec2<f32>(t.x, -t.y), 0.0).rgb) * bf16(0.25);
      acc += sanitizeHdr(textureSampleLevel(srcTex, linSampler, uv + vec2<f32>(-t.x, t.y), 0.0).rgb) * bf16(0.25);
      acc += sanitizeHdr(textureSampleLevel(srcTex, linSampler, uv + vec2<f32>(t.x, t.y), 0.0).rgb) * bf16(0.25);
      outCol = vec3<f32>(acc);
    }
  } else if (hasFirefly) {
    // Accumulate sequentially so only one HDR sample stays live in registers on Apple Metal 3.
    let lk = LUMA_WEIGHTS * k;
    let s0 = sanitizeHdr(textureSampleLevel(srcTex, linSampler, uv, 0.0).rgb);
    var sumW = karisWeightScaled(s0, 4.0, lk);
    var sumCol = vec3<f32>(s0) * sumW;

    let s1 = sanitizeHdr(textureSampleLevel(srcTex, linSampler, uv + vec2<f32>(-t.x, -t.y), 0.0).rgb);
    let w1 = karisWeightScaled(s1, 1.0, lk);
    sumCol += vec3<f32>(s1) * w1;
    sumW += w1;

    let s2 = sanitizeHdr(textureSampleLevel(srcTex, linSampler, uv + vec2<f32>(t.x, -t.y), 0.0).rgb);
    let w2 = karisWeightScaled(s2, 1.0, lk);
    sumCol += vec3<f32>(s2) * w2;
    sumW += w2;

    let s3 = sanitizeHdr(textureSampleLevel(srcTex, linSampler, uv + vec2<f32>(-t.x, t.y), 0.0).rgb);
    let w3 = karisWeightScaled(s3, 1.0, lk);
    sumCol += vec3<f32>(s3) * w3;
    sumW += w3;

    let s4 = sanitizeHdr(textureSampleLevel(srcTex, linSampler, uv + vec2<f32>(t.x, t.y), 0.0).rgb);
    let w4 = karisWeightScaled(s4, 1.0, lk);
    sumCol += vec3<f32>(s4) * w4;
    sumW += w4;

    outCol = sumCol * (1.0 / max(sumW, 1e-6));
  } else {
    var acc = sanitizeHdr(textureSampleLevel(srcTex, linSampler, uv, 0.0).rgb) * bf16(0.5);
    acc += sanitizeHdr(textureSampleLevel(srcTex, linSampler, uv + vec2<f32>(-t.x, -t.y), 0.0).rgb) * bf16(0.125);
    acc += sanitizeHdr(textureSampleLevel(srcTex, linSampler, uv + vec2<f32>(t.x, -t.y), 0.0).rgb) * bf16(0.125);
    acc += sanitizeHdr(textureSampleLevel(srcTex, linSampler, uv + vec2<f32>(-t.x, t.y), 0.0).rgb) * bf16(0.125);
    acc += sanitizeHdr(textureSampleLevel(srcTex, linSampler, uv + vec2<f32>(t.x, t.y), 0.0).rgb) * bf16(0.125);
    outCol = vec3<f32>(acc);
  }
  textureStore(dstTex, vec2<i32>(gid.xy), vec4<f32>(outCol, 1.0));
}

// Fused 2-level quarter-res downsample: computes the 4-tap Karis-weighted quarter-res cells in
// 16x8 workgroup tiles and reduces every 2x2 quad directly into the 1/8-res target (`down1`),
// eliminating the intermediate `down0` texture, its VRAM, the full-GPU compute barrier, and the
// second dispatch on Apple Metal 3. Accumulates sequentially in low registers and pre-scales
// `cellCol` by 0.25 into `bvec3` (bounded <= 16376 so the 4-way sum <= 65504 never overflows f16, #5297).
var<workgroup> quadTile: array<bvec3, 128>;

@compute @workgroup_size(16, 8, 1)
fn csDownFused(
  @builtin(global_invocation_id) gid: vec3<u32>,
  @builtin(local_invocation_id) lid: vec3<u32>,
) {
  let outDims = textureDimensions(dstTex);
  let dstW = min(u32(max(params.dimsAndWeights.x, 0.0)), outDims.x);
  let dstH = min(u32(max(params.dimsAndWeights.y, 0.0)), outDims.y);
  let qW = dstW * 2u;
  let qH = dstH * 2u;
  var cellCol = bvec3(bf16(0.0));
  if (gid.x < qW && gid.y < qH) {
    // params.texelAndInvDst.zw holds 1 / quarterSize (= 0.5 / dstSize).
    let uv = (vec2<f32>(gid.xy) + vec2<f32>(0.5)) * params.texelAndInvDst.zw;
    let t = params.texelAndInvDst.xy;
    let k = params.dimsAndWeights.z;
    let hasFirefly = select(k > 0.0, BL_HAS_FIREFLY, BL_USE_SPEC);
    if (hasFirefly) {
      let lk = LUMA_WEIGHTS * k;
      let s1 = sanitizeHdr(textureSampleLevel(srcTex, linSampler, uv + vec2<f32>(-t.x, -t.y), 0.0).rgb);
      var sumW = karisWeightScaled(s1, 1.0, lk);
      var sumCol = vec3<f32>(s1) * sumW;

      let s2 = sanitizeHdr(textureSampleLevel(srcTex, linSampler, uv + vec2<f32>(t.x, -t.y), 0.0).rgb);
      let w2 = karisWeightScaled(s2, 1.0, lk);
      sumCol += vec3<f32>(s2) * w2;
      sumW += w2;

      let s3 = sanitizeHdr(textureSampleLevel(srcTex, linSampler, uv + vec2<f32>(-t.x, t.y), 0.0).rgb);
      let w3 = karisWeightScaled(s3, 1.0, lk);
      sumCol += vec3<f32>(s3) * w3;
      sumW += w3;

      let s4 = sanitizeHdr(textureSampleLevel(srcTex, linSampler, uv + vec2<f32>(t.x, t.y), 0.0).rgb);
      let w4 = karisWeightScaled(s4, 1.0, lk);
      sumCol += vec3<f32>(s4) * w4;
      sumW += w4;

      cellCol = bvec3(sumCol * (0.25 / max(sumW, 1e-6)));
    } else {
      var acc = sanitizeHdr(textureSampleLevel(srcTex, linSampler, uv + vec2<f32>(-t.x, -t.y), 0.0).rgb) * bf16(0.0625);
      acc += sanitizeHdr(textureSampleLevel(srcTex, linSampler, uv + vec2<f32>(t.x, -t.y), 0.0).rgb) * bf16(0.0625);
      acc += sanitizeHdr(textureSampleLevel(srcTex, linSampler, uv + vec2<f32>(-t.x, t.y), 0.0).rgb) * bf16(0.0625);
      acc += sanitizeHdr(textureSampleLevel(srcTex, linSampler, uv + vec2<f32>(t.x, t.y), 0.0).rgb) * bf16(0.0625);
      cellCol = acc;
    }
  }
  let idx = lid.y * 16u + lid.x;
  quadTile[idx] = cellCol;
  workgroupBarrier();
  if (((lid.x | lid.y) & 1u) == 0u) {
    let outCoord = gid.xy >> vec2<u32>(1u);
    if (outCoord.x < dstW && outCoord.y < dstH) {
      let avg = quadTile[idx] + quadTile[idx + 1u] + quadTile[idx + 16u] + quadTile[idx + 17u];
      textureStore(dstTex, vec2<i32>(outCoord), vec4<f32>(min(vec3<f32>(avg), MAX_FP16), 1.0));
    }
  }
}

@compute @workgroup_size(8, 8, 1)
fn csDown(@builtin(global_invocation_id) gid: vec3<u32>) {
  let outDims = textureDimensions(dstTex);
  let dstW = min(u32(max(params.dimsAndWeights.x, 0.0)), outDims.x);
  let dstH = min(u32(max(params.dimsAndWeights.y, 0.0)), outDims.y);
  if (gid.x >= dstW || gid.y >= dstH) {
    return;
  }
  // On 2x mips, sampling at dst texel center hits the exact midpoint between 4 src texels,
  // matching the 4-tap box average in a single hardware bilinear fetch.
  let uv = (vec2<f32>(gid.xy) + vec2<f32>(0.5)) * params.texelAndInvDst.zw;
  let outCol = sanitizeHdr(textureSampleLevel(srcTex, linSampler, uv, 0.0).rgb);
  textureStore(dstTex, vec2<i32>(gid.xy), vec4<f32>(vec3<f32>(outCol), 1.0));
}

@compute @workgroup_size(8, 8, 1)
fn csUp(@builtin(global_invocation_id) gid: vec3<u32>) {
  let outDims = textureDimensions(dstTex);
  let dstW = min(u32(max(params.dimsAndWeights.x, 0.0)), outDims.x);
  let dstH = min(u32(max(params.dimsAndWeights.y, 0.0)), outDims.y);
  if (gid.x >= dstW || gid.y >= dstH) {
    return;
  }
  let uv = (vec2<f32>(gid.xy) + vec2<f32>(0.5)) * params.texelAndInvDst.zw;
  let t = params.texelAndInvDst.xy;
  // Energy-conserving 4-tap bilinear tent filter pre-scaled by 0.25 so f16 registers never saturate > 65504.
  var blurred = sanitizeHdr(textureSampleLevel(srcTex, linSampler, uv + vec2<f32>(-t.x, -t.y), 0.0).rgb) * bf16(0.25);
  blurred += sanitizeHdr(textureSampleLevel(srcTex, linSampler, uv + vec2<f32>(t.x, -t.y), 0.0).rgb) * bf16(0.25);
  blurred += sanitizeHdr(textureSampleLevel(srcTex, linSampler, uv + vec2<f32>(-t.x, t.y), 0.0).rgb) * bf16(0.25);
  blurred += sanitizeHdr(textureSampleLevel(srcTex, linSampler, uv + vec2<f32>(t.x, t.y), 0.0).rgb) * bf16(0.25);
  let baseDims = vec2<i32>(textureDimensions(baseTex, 0));
  var base = bvec3(0.0);
  if (baseDims.x > 0 && baseDims.y > 0) {
    let baseCoord = clamp(vec2<i32>(gid.xy), vec2<i32>(0), baseDims - vec2<i32>(1));
    base = sanitizeHdr(textureLoad(baseTex, baseCoord, 0).rgb);
  }
  let outCol = mix(base, blurred, bf16(params.dimsAndWeights.w));
  textureStore(dstTex, vec2<i32>(gid.xy), vec4<f32>(vec3<f32>(outCol), 1.0));
}
