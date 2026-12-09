// Final post-processing fragment shader: threshold-free bloom composite, auto/manual exposure,
// star-class white balance, shadow/highlight tint ported from demos/proof-of-look POST,
// Stephen Hill ACES RRT+ODT fitted filmic curve, lift/gamma/gain grade, saturation, vignette,
// display gamma encoding and subtle dithering grain.
// Prepended with FRAME_UNIFORMS_WGSL in tonemap.ts.

const LUMA_WEIGHTS: vec3<f32> = vec3<f32>(0.2126, 0.7152, 0.0722);
const MAX_FP16: vec3<f32> = vec3<f32>(65504.0);

override GAMMA_ENCODE: bool = true;
override TM_USE_SPEC: bool = false;
override TM_DIRECT_LOAD: bool = true;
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

struct VertexOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
  // Screen-constant values hoisted from fsTonemap (3 vertices vs millions of fragments).
  @location(1) @interpolate(flat) expWbBloom: vec4<f32>,
  @location(2) @interpolate(flat) shadowGradeGrain: vec4<f32>,
  @location(3) @interpolate(flat) highlightGradeSat: vec4<f32>,
  @location(4) @interpolate(flat) invGammaFlags: vec4<f32>,
  // xy: sceneMax coords (sceneDims - 1), z: hasLiftGain (1 when non-identity), w: valid sceneDims
  @location(5) @interpolate(flat) sceneMaxLift: vec4<i32>,
  @location(6) @interpolate(flat) gainMinusLift: vec4<f32>,
};

@vertex
fn vsFull(@builtin(vertex_index) vi: u32) -> VertexOut {
  let p = vec2<f32>(f32((vi << 1u) & 2u), f32(vi & 2u));
  let useFrameArt = params.gainPad.w > 0.5;
  let frameBloomDial = select(1.0, max(frame.artDials.z, 0.0), useFrameArt);
  let frameGrainDial = select(1.0, max(frame.artDials.w, 0.0), useFrameArt);
  let bloomMix = clamp(params.exposureBloom.x * frameBloomDial, 0.0, 1.0);
  let grainAmp = params.liftGrain.w * frameGrainDial;

  let rawFrameExp = select(frame.time.w, frame.exposure.x, frame.exposure.x > 0.0);
  let frameExp = select(1.0, rawFrameExp, rawFrameExp > 0.0);
  let frameComp = select(0.0, frame.exposure.z, params.reserved.x > 0.5);
  let baseExp = select(1.0, exposureState[0].x, params.exposureBloom.w > 0.5 && exposureState[0].x > 0.0);
  let expComp = clamp(params.exposureBloom.z + frameComp, -20.0, 20.0);
  let exposure = clamp(baseExp * max(params.exposureBloom.y, 0.0) * frameExp * exp2(expComp), 0.0, 65504.0);

  // Gentle warm-highlight / cool-shadow split ported from demos/proof-of-look POST,
  // deepened subtly across shadow-square penumbra edges (0 < sunVis < 1, #252).
  let sunVis = clamp(frame.sunDir.w, 0.0, 1.0);
  let penumbra = clamp(4.0 * sunVis * (1.0 - sunVis), 0.0, 1.0) * clamp(params.reserved.y, 0.0, 2.0);
  // Pre-multiply preExposureScale into shadow/highlight grade once per vertex instead of per fragment.
  let preScale = params.shadowTintPreScale.w;
  let shadowGrade =
    mix(params.shadowTintPreScale.xyz, vec3<f32>(0.80, 0.88, 1.24), 0.65 * penumbra) * preScale;
  let highlightGrade =
    mix(params.highlightTintSat.xyz, vec3<f32>(1.18, 0.96, 0.78), 0.65 * penumbra) * preScale;

  let gamma = max(params.gammaSeed.xyz, vec3<f32>(0.05));
  let hasGamma = any(abs(gamma - vec3<f32>(1.0)) > vec3<f32>(1e-4));
  let lift = params.liftGrain.xyz;
  let gain = max(params.gainPad.xyz, vec3<f32>(0.0));
  let hasLiftGain = any(abs(gain - vec3<f32>(1.0)) > vec3<f32>(1e-5)) || any(abs(lift) > vec3<f32>(1e-5));
  let sceneDims = vec2<i32>(textureDimensions(sceneTex, 0));
  var sMax = vec2<i32>(0);
  var validScene = 0;
  var zOut = 0.0;
  if (sceneDims.x > 0 && sceneDims.y > 0) {
    sMax = sceneDims - vec2<i32>(1);
    validScene = 1;
    if (params.exposureBloom.w <= 0.5 && vi == 0u) {
      // Manual exposure skips exposure's compute pass, which otherwise lets Metal 3 TBDR start
      // vsFull (and its beginRenderPass timestamp) inside earlier passes (#5060). One vertex
      // texel read keeps vsFull ordered cleanly after sceneTex (and bloomTex) with zero autoExposure cost.
      zOut += textureLoad(sceneTex, vec2<i32>(0), 0).a * 0.0;
      if (bloomMix > 0.0) {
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
  out.expWbBloom = vec4<f32>(exposure * params.whiteBalanceVignette.xyz, bloomMix);
  out.shadowGradeGrain = vec4<f32>(shadowGrade, grainAmp);
  out.highlightGradeSat = vec4<f32>(highlightGrade, params.highlightTintSat.w);
  out.invGammaFlags = vec4<f32>(vec3<f32>(1.0) / gamma, select(0.0, 1.0, hasGamma));
  out.sceneMaxLift = vec4<i32>(sMax, select(0, 1, hasLiftGain), validScene);
  out.gainMinusLift = vec4<f32>(gain - lift, 0.0);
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
fn linearToSrgb(c: vec3<f32>) -> vec3<f32> {
  let x = clamp(c, vec3<f32>(0.0), vec3<f32>(1.0));
  let lo = x * 12.92;
  // Clamp pow() base strictly positive so eager select() never evaluates pow(0.0, 1.0/2.4) UB (#1531).
  let hi = 1.055 * pow(max(x, vec3<f32>(0.0031308)), vec3<f32>(1.0 / 2.4)) - 0.055;
  return select(hi, lo, x <= vec3<f32>(0.0031308));
}

@fragment
fn fsTonemap(in: VertexOut) -> @location(0) vec4<f32> {
  var hdrRaw = vec3<f32>(0.0);
  if ((TM_USE_SPEC && TM_DIRECT_LOAD) || (!TM_USE_SPEC && params.reserved.z > 0.5)) {
    if (in.sceneMaxLift.w > 0) {
      let loadCoord = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0), in.sceneMaxLift.xy);
      hdrRaw = textureLoad(sceneTex, loadCoord, 0).rgb;
    }
  } else {
    hdrRaw = textureSampleLevel(sceneTex, linSampler, in.uv, 0.0).rgb;
  }
  let hdr = max(hdrRaw, vec3<f32>(0.0));
  let bloomMix = in.expWbBloom.w;
  var c = hdr;
  if (select(bloomMix > 0.0, TM_HAS_BLOOM && (!TM_CHECK_ART_DIAL || bloomMix > 0.0), TM_USE_SPEC)) {
    let bloom = max(textureSampleLevel(bloomTex, linSampler, in.uv, 0.0).rgb, vec3<f32>(0.0));
    c = mix(hdr, bloom, bloomMix);
  }

  c = c * in.expWbBloom.xyz;

  let lumaIn = dot(c, LUMA_WEIGHTS);
  let splitT = smoothstep(0.05, 0.6, lumaIn);
  c *= mix(in.shadowGradeGrain.xyz, in.highlightGradeSat.xyz, splitT);

  // Filmic tone map (shadow/highlight grades already include params.shadowTintPreScale.w from vsFull).
  c = acesFitted(c);

  // Display-linear lift / gamma / gain grade (identity bypass when lift=0 and gain=1).
  if ((TM_USE_SPEC && TM_HAS_LIFT_GAIN) || (!TM_USE_SPEC && in.sceneMaxLift.z > 0)) {
    c = clamp(fma(c, in.gainMinusLift.xyz, params.liftGrain.xyz), vec3<f32>(0.0), vec3<f32>(1.0));
  }
  if ((TM_USE_SPEC && TM_HAS_GAMMA) || (!TM_USE_SPEC && in.invGammaFlags.w > 0.5)) {
    c = select(
      vec3<f32>(0.0),
      pow(max(c, vec3<f32>(1e-7)), in.invGammaFlags.xyz),
      c > vec3<f32>(0.0),
    );
  }

  // Saturation and vignette (also carries comfort vignette when boosted per design 30).
  let lumaOut = dot(c, LUMA_WEIGHTS);
  c = max(mix(vec3<f32>(lumaOut), c, in.highlightGradeSat.w), vec3<f32>(0.0));
  if (!TM_USE_SPEC || TM_HAS_VIGNETTE) {
    let q = in.uv - vec2<f32>(0.5);
    c *= clamp(1.0 - dot(q, q) * params.whiteBalanceVignette.w, 0.0, 1.0);
  }

  if (GAMMA_ENCODE) {
    c = linearToSrgb(c);
  }

  let grainAmp = in.shadowGradeGrain.w;
  if (select(grainAmp > 0.0, TM_HAS_GRAIN && (!TM_CHECK_ART_DIAL || grainAmp > 0.0), TM_USE_SPEC)) {
    let n = (grainHash(in.pos.xy + vec2<f32>(params.gammaSeed.w)) - 0.5) * grainAmp;
    if (GAMMA_ENCODE) {
      c = clamp(c + n, vec3<f32>(0.0), vec3<f32>(1.0));
    } else {
      // First-order sRGB->linear derivative d(sRGB^-1)/d(sRGB) ≈ max(1/12.92, 2.2 * sqrt(c)):
      // avoids 6 pow() calls per pixel on -srgb swapchains while dithering evenly in code-value space.
      let dLin = max(vec3<f32>(1.0 / 12.92), 2.2 * sqrt(max(c, vec3<f32>(0.0))));
      c = clamp(c + n * dLin, vec3<f32>(0.0), vec3<f32>(1.0));
    }
  }

  return vec4<f32>(clamp(c, vec3<f32>(0.0), vec3<f32>(1.0)), 1.0);
}
