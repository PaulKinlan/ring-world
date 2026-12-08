// Final post-processing fragment shader: threshold-free bloom composite, auto/manual exposure,
// star-class white balance, shadow/highlight tint ported from demos/proof-of-look POST,
// Stephen Hill ACES RRT+ODT fitted filmic curve, lift/gamma/gain grade, saturation, vignette,
// display gamma encoding and subtle dithering grain.
// Prepended with FRAME_UNIFORMS_WGSL in tonemap.ts.

const LUMA_WEIGHTS: vec3<f32> = vec3<f32>(0.2126, 0.7152, 0.0722);
const MAX_FP16: vec3<f32> = vec3<f32>(65504.0);

override GAMMA_ENCODE: bool = true;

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
};

@vertex
fn vsFull(@builtin(vertex_index) vi: u32) -> VertexOut {
  let p = vec2<f32>(f32((vi << 1u) & 2u), f32(vi & 2u));
  var out: VertexOut;
  out.pos = vec4<f32>(p * 2.0 - 1.0, 0.0, 1.0);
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
  let v = m1 * clamp(max(x, vec3<f32>(0.0)), vec3<f32>(0.0), MAX_FP16);
  let a = v * (v + 0.0245786) - 0.000090537;
  let b = v * (0.983729 * v + 0.4329510) + 0.238081;
  return clamp(m2 * (a / b), vec3<f32>(0.0), vec3<f32>(1.0));
}

fn grainHash(p: vec2<f32>) -> f32 {
  return fract(sin(dot(p, vec2<f32>(12.9898, 78.233))) * 43758.5453);
}

fn linearToSrgb(c: vec3<f32>) -> vec3<f32> {
  let x = clamp(c, vec3<f32>(0.0), vec3<f32>(1.0));
  let lo = x * 12.92;
  let hi = 1.055 * pow(max(x, vec3<f32>(0.0031308)), vec3<f32>(1.0 / 2.4)) - 0.055;
  return select(hi, lo, x <= vec3<f32>(0.0031308));
}

fn srgbToLinear(c: vec3<f32>) -> vec3<f32> {
  let x = clamp(c, vec3<f32>(0.0), vec3<f32>(1.0));
  let lo = x / 12.92;
  let hi = pow((x + 0.055) / 1.055, vec3<f32>(2.4));
  return select(hi, lo, x <= vec3<f32>(0.04045));
}

@fragment
fn fsTonemap(in: VertexOut) -> @location(0) vec4<f32> {
  let useFrameArt = params.gainPad.w > 0.5;
  let frameBloomDial = select(1.0, max(frame.artDials.z, 0.0), useFrameArt);
  let frameGrainDial = select(1.0, max(frame.artDials.w, 0.0), useFrameArt);
  let hdr = max(textureSampleLevel(sceneTex, linSampler, in.uv, 0.0).rgb, vec3<f32>(0.0));
  let bloomMix = clamp(params.exposureBloom.x * frameBloomDial, 0.0, 1.0);
  var c = hdr;
  if (bloomMix > 0.0) {
    let bloom = max(textureSampleLevel(bloomTex, linSampler, in.uv, 0.0).rgb, vec3<f32>(0.0));
    c = mix(hdr, bloom, bloomMix);
  }

  let rawFrameExp = select(frame.time.w, frame.exposure.x, frame.exposure.x > 0.0);
  let frameExp = select(1.0, rawFrameExp, rawFrameExp > 0.0);
  let frameComp = select(0.0, frame.exposure.z, params.reserved.x > 0.5);
  let baseExp = select(1.0, exposureState[0].x, params.exposureBloom.w > 0.5 && exposureState[0].x > 0.0);
  let exposure = baseExp * params.exposureBloom.y * frameExp * exp2(params.exposureBloom.z + frameComp);
  c = max(c * exposure * params.whiteBalanceVignette.xyz, vec3<f32>(0.0));

  // Gentle warm-highlight / cool-shadow split ported from demos/proof-of-look POST,
  // deepened subtly across shadow-square penumbra edges (0 < sunVis < 1, #252).
  let sunVis = clamp(frame.sunDir.w, 0.0, 1.0);
  let penumbra = clamp(4.0 * sunVis * (1.0 - sunVis), 0.0, 1.0) * clamp(params.reserved.y, 0.0, 2.0);
  let shadowGrade = mix(params.shadowTintPreScale.xyz, vec3<f32>(0.80, 0.88, 1.24), 0.65 * penumbra);
  let highlightGrade = mix(params.highlightTintSat.xyz, vec3<f32>(1.18, 0.96, 0.78), 0.65 * penumbra);
  let lumaIn = dot(c, LUMA_WEIGHTS);
  let splitT = smoothstep(0.05, 0.6, lumaIn);
  c = mix(c * shadowGrade, c * highlightGrade, splitT);

  // Filmic tone map.
  c = acesFitted(c * params.shadowTintPreScale.w);

  // Display-linear lift / gamma / gain grade (exact identity at lift=0, gamma=1, gain=1).
  let lift = params.liftGrain.xyz;
  let gamma = max(params.gammaSeed.xyz, vec3<f32>(0.05));
  let gain = max(params.gainPad.xyz, vec3<f32>(0.0));
  c = clamp(c * gain + lift * (vec3<f32>(1.0) - c), vec3<f32>(0.0), vec3<f32>(1.0));
  c = pow(c, vec3<f32>(1.0) / gamma);

  // Saturation and vignette (also carries comfort vignette when boosted per design 30).
  let lumaOut = dot(c, LUMA_WEIGHTS);
  c = max(mix(vec3<f32>(lumaOut), c, params.highlightTintSat.w), vec3<f32>(0.0));
  let q = in.uv - vec2<f32>(0.5);
  c *= clamp(1.0 - dot(q, q) * params.whiteBalanceVignette.w, 0.0, 1.0);

  if (GAMMA_ENCODE) {
    c = pow(max(c, vec3<f32>(0.0)), vec3<f32>(1.0 / 2.2));
  }

  let grainAmp = params.liftGrain.w * frameGrainDial;
  if (grainAmp > 0.0) {
    let n = (grainHash(in.pos.xy + vec2<f32>(params.gammaSeed.w)) - 0.5) * grainAmp;
    if (GAMMA_ENCODE) {
      c = clamp(c + n, vec3<f32>(0.0), vec3<f32>(1.0));
    } else {
      // Apply dithering grain in sRGB code-value space before hardware sRGB store encoding.
      c = srgbToLinear(clamp(linearToSrgb(c) + n, vec3<f32>(0.0), vec3<f32>(1.0)));
    }
  }

  return vec4<f32>(clamp(c, vec3<f32>(0.0), vec3<f32>(1.0)), 1.0);
}
