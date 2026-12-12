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
// HDR sky (docs/design/42-hdr-sky.md). Both are false for every standard output, where
// they fold away and the shader is exactly what it was.
// TM_HDR: multiply highlights far above scene white by a gain, up to the hdrHeadroom dial.
// TM_EXTENDED: write the extended canvas encoding (hdr/encode.wgsl) instead of sRGB.
override TM_HDR: bool = false;
override TM_EXTENDED: bool = false;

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
  // x: > 0.5 to add frame.exposure.z compensation stops; y: eclipse penumbra temperature grade strength (0..2);
  // z: RCAS sharpening strength (0..1, 0 = bypass); w: HDR gain limit 0..1, read only when TM_HDR.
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
// Runs in tf16/tvec3 when shader-f16 is active using reciprocal scaling r = 1 / max(v, 1) and
// u = min(v, 1) so v^2 never overflows binary16 (> 65504) and b >= 0.238081 even under FTZ (#736).
fn acesFitted(x: tvec3) -> tvec3 {
  let c = min(max(x, tvec3(tf16(0.0))), tvec3(tf16(64000.0)));
  let v =
    tvec3(tf16(0.59719), tf16(0.07600), tf16(0.02840)) * c.x +
    tvec3(tf16(0.35458), tf16(0.90834), tf16(0.13383)) * c.y +
    tvec3(tf16(0.04823), tf16(0.01566), tf16(0.83777)) * c.z;
  let r = tvec3(tf16(1.0)) / max(v, tvec3(tf16(1.0)));
  let u = min(v, tvec3(tf16(1.0)));
  let r2 = r * r;
  let a = u * (u + tf16(0.0245786) * r) - tf16(0.000090537) * r2;
  let b = u * (tf16(0.983729) * u + tf16(0.4329510) * r) + tf16(0.238081) * r2;
  let q = a / b;
  let outRgb =
    tvec3(tf16(1.60475), tf16(-0.10208), tf16(-0.00327)) * q.x +
    tvec3(tf16(-0.53108), tf16(1.10813), tf16(-0.07276)) * q.y +
    tvec3(tf16(-0.07367), tf16(-0.00605), tf16(1.07602)) * q.z;
  return clamp(outRgb, tvec3(tf16(0.0)), tvec3(tf16(1.0)));
}

// Fast Interleaved Gradient Noise (Jimenez) — zero sin() trig instructions per fragment.
fn grainHash(p: vec2<f32>) -> f32 {
  return fract(52.9829189 * fract(dot(p, vec2<f32>(0.06711056, 0.00583715))));
}

// IEC 61966-2-1 sRGB EOTF matching frame/tonemap.ts and hardware -srgb swapchains (#1073, #5297).
// Replaces 6 SFU calls (3x log2 + 3x exp2) with 3 hardware sqrt(x) calls + centered degree-5
// Horner minimax FMA fit in u = sqrt(x) - 0.5 on [0.0031308, 1]: strictly monotonic across all
// 15,361 f16 values in [0, 1], max abs error <= 0.00048 (f32) and <= 0.00112 (f16, tighter than
// f16 exp2/log2's 0.00126, <= 1 LSB 8-bit) with 0.000000 error at 0.0 and 1.0 in f16.
fn linearToSrgb(c: tvec3) -> tvec3 {
  let x = clamp(c, tvec3(tf16(0.0)), tvec3(tf16(1.0)));
  let lo = x * tf16(12.92);
  let u = sqrt(max(x, tvec3(tf16(0.0031308)))) - tvec3(tf16(0.5));
  var hi = fma(tvec3(tf16(0.415639)), u, tvec3(tf16(-0.315585)));
  hi = fma(hi, u, tvec3(tf16(0.104910)));
  hi = fma(hi, u, tvec3(tf16(-0.146707)));
  hi = fma(hi, u, tvec3(tf16(0.987228)));
  hi = fma(hi, u, tvec3(tf16(0.536862)));
  return select(hi, lo, x <= tvec3(tf16(0.0031308)));
}

fn applyRcasHdr(uv: vec2<f32>, centerHdr: tvec3, sharpness: f32) -> tvec3 {
  let invSize = vec2<f32>(1.0) / max(vec2<f32>(textureDimensions(sceneTex, 0)), vec2<f32>(1.0));
  let nRaw = textureSampleLevel(sceneTex, linSampler, uv + vec2<f32>(0.0, -invSize.y), 0.0).rgb;
  let sRaw = textureSampleLevel(sceneTex, linSampler, uv + vec2<f32>(0.0, invSize.y), 0.0).rgb;
  let wRaw = textureSampleLevel(sceneTex, linSampler, uv + vec2<f32>(-invSize.x, 0.0), 0.0).rgb;
  let eRaw = textureSampleLevel(sceneTex, linSampler, uv + vec2<f32>(invSize.x, 0.0), 0.0).rgb;
  let c = vec3<f32>(centerHdr);
  let cK = c / (1.0 + max(c.r, max(c.g, c.b)));
  let nS = min(select(vec3<f32>(0.0), nRaw, nRaw >= vec3<f32>(0.0)), MAX_FP16);
  let sS = min(select(vec3<f32>(0.0), sRaw, sRaw >= vec3<f32>(0.0)), MAX_FP16);
  let wS = min(select(vec3<f32>(0.0), wRaw, wRaw >= vec3<f32>(0.0)), MAX_FP16);
  let eS = min(select(vec3<f32>(0.0), eRaw, eRaw >= vec3<f32>(0.0)), MAX_FP16);
  let nK = nS / (1.0 + max(nS.r, max(nS.g, nS.b)));
  let sK = sS / (1.0 + max(sS.r, max(sS.g, sS.b)));
  let wK = wS / (1.0 + max(wS.r, max(wS.g, wS.b)));
  let eK = eS / (1.0 + max(eS.r, max(eS.g, eS.b)));
  let mn4 = min(min(nK, sK), min(wK, eK));
  let mx4 = max(max(nK, sK), max(wK, eK));
  let mn = min(cK, mn4);
  let mx = max(cK, mx4);
  let hitMin = mn / max(4.0 * mx4, vec3<f32>(1e-5));
  let hitMax = (1.0 - mx) / max(4.0 - 4.0 * mn4, vec3<f32>(1e-5));
  let lobeRgb = max(-hitMin, -hitMax);
  let lobe = clamp(max(lobeRgb.r, max(lobeRgb.g, lobeRgb.b)), -0.1875, 0.0) * clamp(sharpness, 0.0, 1.0);
  let rcasK = clamp((cK + lobe * (nK + sK + wK + eK)) / max(1.0 + 4.0 * lobe, 0.25), vec3<f32>(0.0), vec3<f32>(0.99998));
  let invDen = max(1.0 - max(rcasK.r, max(rcasK.g, rcasK.b)), 1.0 / 65504.0);
  return tvec3(min(rcasK / invDen, MAX_FP16));
}

@fragment
fn fsTonemap(in: VertexOut) -> @location(0) vec4<tf16> {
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
  let shadowGrade = clamp(
    mix(params.shadowTintPreScale.xyz, vec3<f32>(0.80, 0.88, 1.24), 0.65 * penumbra) * preScale,
    vec3<f32>(0.0),
    vec3<f32>(64000.0),
  );
  let highlightGrade = clamp(
    mix(params.highlightTintSat.xyz, vec3<f32>(1.18, 0.96, 0.78), 0.65 * penumbra) * preScale,
    vec3<f32>(0.0),
    vec3<f32>(64000.0),
  );
  let dGrade = highlightGrade - shadowGrade;
  let safeExpWb = clamp(expWb, vec3<f32>(0.0), vec3<f32>(64000.0));
  let maxGrade = max(max(shadowGrade, highlightGrade), vec3<f32>(1.0));
  let maxPreScaleH = tvec3(vec3<f32>(64000.0) / max(safeExpWb * maxGrade, vec3<f32>(1.0)));
  let expWbH = tvec3(safeExpWb);
  let shadowGradeH = tvec3(shadowGrade);
  let dGradeH = tvec3(dGrade);

  // Sample sceneTex via the hardware TMU fast-path (bit-exact at 1:1 pixel centers and smooth under
  // dynamic resolution scaling; -8.6%..-9.2% faster than clamped integer textureLoad on Metal 3).
  // Sanitize NaN/Inf/negative HDR texels to finite [0, 65504] before f16 conversion and ACES.
  let rawHdr = textureSampleLevel(sceneTex, linSampler, in.uv, 0.0).rgb;
  var hdr = tvec3(min(select(vec3<f32>(0.0), rawHdr, rawHdr >= vec3<f32>(0.0)), vec3<f32>(65504.0)));
  let rcasSharp = clamp(params.reserved.z, 0.0, 1.0);
  if (rcasSharp > 0.0) {
    hdr = applyRcasHdr(in.uv, hdr, rcasSharp);
  }
  var c = hdr;
  if (select(bloomMix > 0.0, TM_HAS_BLOOM && (!TM_CHECK_ART_DIAL || bloomMix > 0.0), TM_USE_SPEC)) {
    let rawBloom = textureSampleLevel(bloomTex, linSampler, in.uv, 0.0).rgb;
    let bloom = tvec3(min(select(vec3<f32>(0.0), rawBloom, rawBloom >= vec3<f32>(0.0)), vec3<f32>(65504.0)));
    c = mix(hdr, bloom, tf16(bloomMix));
  }

  // Bound c * expWb * grade <= 64000 so dual-issue FP16 exposure, split-tone, and ACES never overflow (#736).
  c = min(c, maxPreScaleH) * expWbH;

  let lumaIn = dot(min(c, tvec3(tf16(16.0))), tvec3(LUMA_WEIGHTS));
  let splitT = smoothstep(tf16(0.05), tf16(0.6), lumaIn);
  c *= fma(dGradeH, tvec3(splitT), shadowGradeH);

  // 42-hdr-sky: how far this pixel's exposed scene luminance (the value going into the
  // filmic curve, 1.0 = scene white) is above white: 0 up to one stop over, 1 from four stops.
  var hdrT = 0.0;
  if (TM_HDR) {
    let sceneL = dot(vec3<f32>(c), LUMA_WEIGHTS);
    hdrT = smoothstep(1.0, 4.0, log2(max(sceneL, 1e-4)));
  }

  // Filmic tone map (shadow/highlight grades already include params.shadowTintPreScale.w).
  var co = acesFitted(c);

  // Display-linear lift / gamma / gain grade (identity bypass when lift=0 and gain=1).
  let lift = params.liftGrain.xyz;
  let gain = max(params.gainPad.xyz, vec3<f32>(0.0));
  let hasLiftGain = any(abs(gain - vec3<f32>(1.0)) > vec3<f32>(1e-5)) || any(abs(lift) > vec3<f32>(1e-5));
  if ((TM_USE_SPEC && TM_HAS_LIFT_GAIN) || (!TM_USE_SPEC && hasLiftGain)) {
    let liftH = tvec3(clamp(lift, vec3<f32>(-16.0), vec3<f32>(16.0)));
    let gainMinusLiftH = tvec3(clamp(gain - lift, vec3<f32>(-16.0), vec3<f32>(16.0)));
    co = clamp(fma(co, gainMinusLiftH, liftH), tvec3(tf16(0.0)), tvec3(tf16(1.0)));
  }
  let gamma = max(params.gammaSeed.xyz, vec3<f32>(0.05));
  let hasGamma = any(abs(gamma - vec3<f32>(1.0)) > vec3<f32>(1e-4));
  if ((TM_USE_SPEC && TM_HAS_GAMMA) || (!TM_USE_SPEC && hasGamma)) {
    let c = vec3<f32>(co);
    let invGamma = vec3<f32>(1.0) / gamma;
    co = tvec3(select(
      vec3<f32>(0.0),
      exp2(log2(max(c, vec3<f32>(1e-7))) * invGamma),
      c > vec3<f32>(0.0),
    ));
  }

  // Post-ACES values are bounded in [0, 1]; stay in tf16/tvec3 for dual-issue FP16 throughput on Apple Metal 3.
  let lumaOut = dot(co, tvec3(LUMA_WEIGHTS));
  let satVal = select(1.0, min(params.highlightTintSat.w, 64.0), params.highlightTintSat.w >= 0.0);
  co = max(mix(tvec3(lumaOut), co, tf16(satVal)), tvec3(tf16(0.0)));
  if (!TM_USE_SPEC || TM_HAS_VIGNETTE) {
    let q = in.uv - vec2<f32>(0.5);
    let vigRaw = select(0.0, min(params.whiteBalanceVignette.w, 16.0), params.whiteBalanceVignette.w >= 0.0);
    co *= tf16(clamp(1.0 - dot(q, q) * vigRaw, 0.0, 1.0));
  }

  if (TM_HDR) {
    // gain = 1 + (H - 1) * t * limit, on linear colour so hue does not shift. H is the
    // hdrHeadroom dial (frame.exposure.w; 0 or 1 is off), limit is areaLimit * flashLimit.
    // With H = 1 or limit = 0 the gain is exactly 1.0 and the picture is today's.
    let headroom = clamp(select(1.0, frame.exposure.w, frame.exposure.w >= 1.0), 1.0, 4.0);
    let limit = clamp(select(0.0, params.reserved.w, params.reserved.w >= 0.0), 0.0, 1.0);
    co = co * tf16(1.0 + (headroom - 1.0) * hdrT * limit);
  }

  if (TM_EXTENDED) {
    // Extended canvas: Display P3 container, sRGB curve continued above 1, no clamp at white.
    var e = hdrEncodeCanvas(vec3<f32>(co));
    if (select(grainAmp > 0.0, TM_HAS_GRAIN && (!TM_CHECK_ART_DIAL || grainAmp > 0.0), TM_USE_SPEC)) {
      e += vec3<f32>((grainHash(in.pos.xy + vec2<f32>(params.gammaSeed.w)) - 0.5) * grainAmp);
    }
    return vec4<tf16>(tvec3(min(max(e, vec3<f32>(0.0)), MAX_FP16)), tf16(1.0));
  }

  if (GAMMA_ENCODE) {
    co = linearToSrgb(co);
  }

  if (select(grainAmp > 0.0, TM_HAS_GRAIN && (!TM_CHECK_ART_DIAL || grainAmp > 0.0), TM_USE_SPEC)) {
    let n = tf16((grainHash(in.pos.xy + vec2<f32>(params.gammaSeed.w)) - 0.5) * grainAmp);
    if (GAMMA_ENCODE) {
      co += n;
    } else {
      // First-order sRGB->linear derivative d(sRGB^-1)/d(sRGB) ≈ max(1/12.92, 2.2 * sqrt(c)):
      // avoids 6 exponent calls per pixel on -srgb swapchains while dithering evenly in code-value space.
      let dLin = max(tvec3(tf16(1.0 / 12.92)), tf16(2.2) * sqrt(max(co, tvec3(tf16(0.0)))));
      co = fma(tvec3(n), dLin, co);
    }
  }

  return vec4<tf16>(clamp(co, tvec3(tf16(0.0)), tvec3(tf16(1.0))), tf16(1.0));
}
