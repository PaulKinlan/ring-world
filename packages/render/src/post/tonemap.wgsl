// Final post-processing fragment shader: threshold-free bloom composite, auto/manual exposure,
// star-class white balance, shadow/highlight tint ported from demos/proof-of-look POST,
// Stephen Hill ACES RRT+ODT fitted filmic curve, lift/gamma/gain grade, saturation, vignette,
// display gamma encoding and subtle dithering grain.
// Prepended with FRAME_UNIFORMS_WGSL in tonemap.ts.

// Baseline uses `f32`; `buildTonemapWgsl(true)` swaps `tf16`/`tvec3` to `f16` when `shader-f16` is supported.
alias tf16 = f32;
alias tvec3 = vec3<f32>;

const LUMA_WEIGHTS: vec3<f32> = vec3<f32>(0.2126, 0.7152, 0.0722);
const MAX_FP16: vec3<f32> = vec3<f32>(65504.0);

override GAMMA_ENCODE: bool = true;
override TM_USE_SPEC: bool = false;
override TM_HAS_BLOOM: bool = true;
override TM_HAS_GRAIN: bool = true;
override TM_HAS_GAMMA: bool = false;
override TM_HAS_LIFT_GAIN: bool = false;
override TM_HAS_VIGNETTE: bool = true;
override TM_CHECK_ART_DIAL: bool = false;

struct TonemapParams {
  // x: bloomMix (0..1), y: manualExposure, z: compensationStops, w: autoExposureEnabled (> 0.5)
  exposureBloom: vec4<f32>,
  // xyz: star-class white-balance gain, w: vignette strength
  whiteBalanceVignette: vec4<f32>,
  // xyz: shadow tint, w: preExposureScale (1.1 in proof-of-look POST)
  shadowTintPreScale: vec4<f32>,
  // xyz: highlight tint, w: post-ACES saturation (1.08 in proof-of-look POST)
  highlightTintSat: vec4<f32>,
  // xyz: shadow-weighted lift, w: effective grain amplitude (1.5 / 255 at default dial)
  liftGrain: vec4<f32>,
  // xyz: midtone gamma, w: per-frame grain seed
  gammaSeed: vec4<f32>,
  // xyz: highlight gain, w: > 0.5 to multiply bloom & grain by frame.artDials.zw
  gainPad: vec4<f32>,
  // x: > 0.5 to add frame.exposure.z compensation stops; y: eclipse penumbra temperature grade strength (0..2); zw reserved.
  reserved: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> params: TonemapParams;
@group(0) @binding(2) var sceneTex: texture_2d<f32>;
@group(0) @binding(3) var bloomTex: texture_2d<f32>;
@group(0) @binding(4) var linSampler: sampler;
@group(0) @binding(5) var<storage, read> exposureState: array<vec4<f32>, 1>;

// Keep VertexOut minimal (position + uv only; zero flat varyings) so Apple Metal 3's
// hardware preamble shader hoists uniform/exposure/grade math into constant registers (-34% fragment cost).
struct VertexOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vsFull(@builtin(vertex_index) vi: u32) -> VertexOut {
  let p = vec2<f32>(f32((vi << 1u) & 2u), f32(vi & 2u));
  var zOut = 0.0;
  if (params.exposureBloom.w <= 0.5 && vi == 0u) {
    let sceneDims = vec2<i32>(textureDimensions(sceneTex, 0));
    if (sceneDims.x > 0 && sceneDims.y > 0) {
      // Manual exposure skips exposure's compute pass, which otherwise lets Metal 3 TBDR start
      // vsFull (and its beginRenderPass timestamp) inside earlier passes (#5060). One vertex
      // texel read keeps vsFull ordered cleanly after sceneTex (and bloomTex) with zero autoExposure cost.
      zOut += textureLoad(sceneTex, vec2<i32>(0), 0).a * 0.0;
      let useFrameArt = params.gainPad.w > 0.5;
      let frameBloomDial = select(1.0, max(frame.artDials.z, 0.0), useFrameArt);
      if (clamp(params.exposureBloom.x * frameBloomDial, 0.0, 1.0) > 0.0) {
        let bDims = vec2<i32>(textureDimensions(bloomTex, 0));
        if (bDims.x > 0 && bDims.y > 0) {
          zOut += textureLoad(bloomTex, vec2<i32>(0), 0).a * 0.0;
        }
      }
    }
  }

  var out: VertexOut;
  out.pos = vec4<f32>(p * 2.0 - 1.0, zOut, 1.0);
  out.uv = vec2<f32>(p.x, 1.0 - p.y);
  return out;
}

// Column-major ACES RRT+ODT fit (Stephen Hill / BakingLab), matching demos/proof-of-look POST.
fn acesFitted(x: vec3<f32>) -> vec3<f32> {
  let m1 = mat3x3<f32>(
    0.59719, 0.07600, 0.02840,
    0.35458, 0.90834, 0.13383,
    0.04823, 0.01566, 0.83777,
  );
  let m2 = mat3x3<f32>(
    1.60475, -0.10208, -0.00327,
    -0.53108, 1.10813, -0.07276,
    -0.07367, -0.00605, 1.07602,
  );
  let v = m1 * min(max(x, vec3<f32>(0.0)), MAX_FP16);
  let a = v * (v + 0.0245786) - 0.000090537;
  let b = v * (0.983729 * v + 0.4329510) + 0.238081;
  return clamp(m2 * (a / b), vec3<f32>(0.0), vec3<f32>(1.0));
}

// Fast Interleaved Gradient Noise (Jimenez) — zero sin() trig instructions per fragment.
fn grainHash(p: vec2<f32>) -> f32 {
  return fract(52.9829189 * fract(dot(p, vec2<f32>(0.06711056, 0.00583715))));
}

// Exact IEC 61966-2-1 sRGB EOTF matching frame/tonemap.ts and hardware -srgb swapchains (#1073).
// Runs in tf16/tvec3 (native dual-issue FP16 exp2/log2 when shader-f16 is active, f32 fallback otherwise).
fn linearToSrgb(c: tvec3) -> tvec3 {
  let x = clamp(c, tvec3(tf16(0.0)), tvec3(tf16(1.0)));
  let lo = x * tf16(12.92);
  // Clamp log2 base strictly positive so eager select() never evaluates log2(0.0) UB (#1531).
  let hi = tf16(1.055) * exp2(log2(max(x, tvec3(tf16(0.0031308)))) * tf16(1.0 / 2.4)) - tf16(0.055);
  return select(hi, lo, x <= tvec3(tf16(0.0031308)));
}

@fragment
fn fsTonemap(in: VertexOut) -> @location(0) vec4<f32> {
  // Screen-constant uniform math hoisted into Metal 3 hardware preamble constant registers.
  let useFrameArt = params.gainPad.w > 0.5;
  let frameBloomDial = select(1.0, max(frame.artDials.z, 0.0), useFrameArt);
  let frameGrainDial = select(1.0, max(frame.artDials.w, 0.0), useFrameArt);
  let bloomMix = clamp(params.exposureBloom.x * frameBloomDial, 0.0, 1.0);
  let grainAmp = clamp(params.liftGrain.w * frameGrainDial, 0.0, 64.0);

  let rawFrameExp = select(frame.time.w, frame.exposure.x, frame.exposure.x > 0.0);
  let frameExp = select(1.0, rawFrameExp, rawFrameExp > 0.0 && rawFrameExp <= 65504.0);
  let frameCompRaw = select(
    0.0,
    clamp(frame.exposure.z, -20.0, 20.0),
    frame.exposure.z >= -1e20 && frame.exposure.z <= 1e20,
  );
  let frameComp = select(0.0, frameCompRaw, params.reserved.x > 0.5);
  let baseExpRaw = exposureState[0].x;
  let baseExp = select(1.0, baseExpRaw, params.exposureBloom.w > 0.5 && baseExpRaw > 0.0 && baseExpRaw <= 65504.0);
  let expComp = clamp(params.exposureBloom.z + frameComp, -20.0, 20.0);
  let expRaw = baseExp * max(params.exposureBloom.y, 0.0) * frameExp * exp2(expComp);
  let exposure = select(1.0, min(expRaw, 65504.0), expRaw >= 0.0);
  let expWb = exposure * params.whiteBalanceVignette.xyz;

  // Gentle warm-highlight / cool-shadow split ported from demos/proof-of-look POST,
  // deepened subtly across shadow-square penumbra edges (0 < sunVis < 1, #252).
  let sunVis = select(0.0, min(frame.sunDir.w, 1.0), frame.sunDir.w >= 0.0);
  let penumbra = clamp(4.0 * sunVis * (1.0 - sunVis), 0.0, 1.0) * clamp(params.reserved.y, 0.0, 2.0);
  let preScale = params.shadowTintPreScale.w;
  let shadowGrade =
    mix(params.shadowTintPreScale.xyz, vec3<f32>(0.80, 0.88, 1.24), 0.65 * penumbra) * preScale;
  let highlightGrade =
    mix(params.highlightTintSat.xyz, vec3<f32>(1.18, 0.96, 0.78), 0.65 * penumbra) * preScale;
  let dGrade = highlightGrade - shadowGrade;

  // Sample sceneTex via the hardware TMU fast-path (bit-exact at 1:1 pixel centers and smooth under
  // dynamic resolution scaling; -8.6%..-9.2% faster than clamped integer textureLoad on Metal 3).
  // Sanitize NaN/Inf/negative HDR texels to finite [0, 65504] before ACES and f16 conversion.
  let rawHdr = textureSampleLevel(sceneTex, linSampler, in.uv, 0.0).rgb;
  let hdr = min(select(vec3<f32>(0.0), rawHdr, rawHdr >= vec3<f32>(0.0)), vec3<f32>(65504.0));
  var c = hdr;
  if (select(bloomMix > 0.0, TM_HAS_BLOOM && (!TM_CHECK_ART_DIAL || bloomMix > 0.0), TM_USE_SPEC)) {
    let rawBloom = textureSampleLevel(bloomTex, linSampler, in.uv, 0.0).rgb;
    let bloom = min(select(vec3<f32>(0.0), rawBloom, rawBloom >= vec3<f32>(0.0)), vec3<f32>(65504.0));
    c = mix(hdr, bloom, bloomMix);
  }

  c = c * expWb;

  let lumaIn = dot(c, LUMA_WEIGHTS);
  let splitT = smoothstep(0.05, 0.6, lumaIn);
  c *= fma(dGrade, vec3<f32>(splitT), shadowGrade);

  // Filmic tone map (shadow/highlight grades already include params.shadowTintPreScale.w).
  c = acesFitted(c);

  // Display-linear lift / gamma / gain grade (identity bypass when lift=0 and gain=1).
  let lift = params.liftGrain.xyz;
  let gain = max(params.gainPad.xyz, vec3<f32>(0.0));
  let hasLiftGain = any(abs(gain - vec3<f32>(1.0)) > vec3<f32>(1e-5)) || any(abs(lift) > vec3<f32>(1e-5));
  if ((TM_USE_SPEC && TM_HAS_LIFT_GAIN) || (!TM_USE_SPEC && hasLiftGain)) {
    c = clamp(fma(c, gain - lift, lift), vec3<f32>(0.0), vec3<f32>(1.0));
  }
  let gamma = max(params.gammaSeed.xyz, vec3<f32>(0.05));
  let hasGamma = any(abs(gamma - vec3<f32>(1.0)) > vec3<f32>(1e-4));
  if ((TM_USE_SPEC && TM_HAS_GAMMA) || (!TM_USE_SPEC && hasGamma)) {
    let invGamma = vec3<f32>(1.0) / gamma;
    c = select(
      vec3<f32>(0.0),
      exp2(log2(max(c, vec3<f32>(1e-7))) * invGamma),
      c > vec3<f32>(0.0),
    );
  }

  // Post-ACES values are bounded in [0, 1]; execute saturation, vignette, sRGB EOTF and dithering
  // grain in tf16/tvec3 for dual-issue FP16 throughput on Apple Metal 3 with f32 fallback.
  var co = tvec3(c);
  let lumaOut = dot(co, tvec3(LUMA_WEIGHTS));
  let satVal = select(1.0, min(params.highlightTintSat.w, 64.0), params.highlightTintSat.w >= 0.0);
  co = max(mix(tvec3(lumaOut), co, tf16(satVal)), tvec3(tf16(0.0)));
  if (!TM_USE_SPEC || TM_HAS_VIGNETTE) {
    let q = in.uv - vec2<f32>(0.5);
    let vigRaw = select(0.0, min(params.whiteBalanceVignette.w, 16.0), params.whiteBalanceVignette.w >= 0.0);
    co *= tf16(clamp(1.0 - dot(q, q) * vigRaw, 0.0, 1.0));
  }

  if (GAMMA_ENCODE) {
    co = linearToSrgb(co);
  }

  if (select(grainAmp > 0.0, TM_HAS_GRAIN && (!TM_CHECK_ART_DIAL || grainAmp > 0.0), TM_USE_SPEC)) {
    let n = tf16((grainHash(in.pos.xy + vec2<f32>(params.gammaSeed.w)) - 0.5) * grainAmp);
    if (GAMMA_ENCODE) {
      co = clamp(co + n, tvec3(tf16(0.0)), tvec3(tf16(1.0)));
    } else {
      // First-order sRGB->linear derivative d(sRGB^-1)/d(sRGB) ≈ max(1/12.92, 2.2 * sqrt(c)):
      // avoids 6 exponent calls per pixel on -srgb swapchains while dithering evenly in code-value space.
      let dLin = max(tvec3(tf16(1.0 / 12.92)), tf16(2.2) * sqrt(max(co, tvec3(tf16(0.0)))));
      co = clamp(co + n * dLin, tvec3(tf16(0.0)), tvec3(tf16(1.0)));
    }
  }

  return vec4<f32>(vec3<f32>(clamp(co, tvec3(tf16(0.0)), tvec3(tf16(1.0)))), 1.0);
}
