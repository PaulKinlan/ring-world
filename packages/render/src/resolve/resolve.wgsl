// Temporal resolve (order 800): turns this frame's jittered image at the internal
// resolution, plus the history of resolved frames, into a stable image at the output
// resolution (34, "Image stability and the camera"; docs/tasks/render-taa.md).
//
// FRAME_UNIFORMS_WGSL is put in front of this file by pass.ts. The TypeScript mirrors of
// the maths are in reproject.ts; change both together.
//
// One full-screen pass, for each output pixel:
//   1. Find the pixel's place in the jittered input image and read the 3x3 input texels
//      around it for colour (the clamp box) and the 5-tap '+' texels for depth (to pick
//      the nearest surface, so an edge keeps the history of the thing in front).
//   2. Find how far that surface moved since last frame: its motion vector if a pass
//      wrote one, otherwise camera motion from its depth through `prevViewProj *
//      invViewProj` (pre-multiplied once per vertex in `vs`).
//   3. Read the history there with a cubic filter (or 1 direct texel load when the
//      pixel did not move; skipped on reset / off-screen). Bilinear would blur a little
//      more every frame the camera moves; the cubic's negative lobes hold the detail,
//      and the sharpness dial deepens them (see `sampleHistory`).
//   4. Clamp the history into the range of colours around the pixel now, in YCoCg, so
//      what is no longer there (a ghost) is pulled to what is. The same box bounds any
//      ringing from step 3.
//   5. Blend. The history's alpha is how much it has accumulated: with none, the new
//      frame is taken whole; while it fills, the blend is a running mean; when full,
//      each frame adds `1 / historyFrames`. A new sample counts for less the further its
//      centre is from this output pixel's centre, which is what makes the upscale. A
//      still pixel keeps a long history (least flicker); a moving one a shorter one
//      (least blur).
//
// Sharpening lives in the history filter and nowhere else. A still image needs none:
// its history is read at texel centres, where every cubic is exact, and the result is
// the mean of the jittered samples. Blur comes only from reading the history between
// texels while moving, so that is where it is countered.
//
// Blending happens after exposure and a reversible tone map that is close to linear up
// to display white and levels off above it, so one very bright sample does not outweigh
// the ordinary ones around it (Karis 2014), while ordinary contrast still averages
// almost as light does. The output is linear HDR again.
//
// Output: rgb is the resolved linear HDR colour at the output resolution; a is the
// accumulated weight of the history, 0..1 (not coverage).

alias res_f = f32;
alias res_v3 = vec3<f32>;
alias res_v4 = vec4<f32>;

struct ResolveParams {
  // x: sharpness, 0 to 1: how deep the history filter's negative lobes are
  // y: history length in frames for a still pixel (the new frame is 1/y of the result)
  // z: width of the clamp box in standard deviations when nothing moves
  // w: the same, when the pixel moves a pixel or more per frame
  tune: vec4<f32>,
  // x: 1 = drop the history this frame (camera cut, first frame)
  // y: 1 = there is no motion target: reproject everything from depth
  // z: falloff of a sample's weight with distance from the output pixel centre
  // w: history length in frames for a pixel that moves a pixel or more per frame
  mode: vec4<f32>,
  // Output size in px: width, height, 1/width, 1/height (the size of the target written).
  outSize: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> params: ResolveParams;
@group(0) @binding(2) var sceneColor: texture_2d<f32>;
@group(0) @binding(3) var sceneDepth: texture_depth_2d;
@group(0) @binding(4) var motionTex: texture_2d<f32>;
@group(0) @binding(5) var historyTex: texture_2d<f32>;
@group(0) @binding(6) var linearClamp: sampler;

// A motion value at or above this in x means "no pass wrote a motion vector here".
const MOTION_UNWRITTEN_MIN: f32 = 1.5;
// Largest value kept: above the star's radiance, below what rgba16float can hold.
const MAX_RADIANCE: f32 = 60000.0;
// Where the blend's tone map levels off, in multiples of the exposed white.
const TONE_KNEE: f32 = 8.0;
const INV_TONE_KNEE: f32 = 1.0 / TONE_KNEE;
const INV_LN2: f32 = 1.4426950408889634;

// Pipeline specialization overrides: when R_USE_SPEC is false (render path and baseline
// compute fallback), runtime uniforms drive reset and scale; specialized compute variants
// set R_USE_SPEC = true so Metal/Tint constant-folds these branches at pipeline compile time.
override R_USE_SPEC: bool = false;
override R_NEED_RESET: bool = false;
override R_SCALE_ONE: bool = false;

struct VsOut {
  @builtin(position) pos: vec4<f32>,
  // `frame.prevViewProj * frame.invViewProj`, computed once per vertex (3x per frame).
  @location(0) @interpolate(flat) reproj0: vec4<f32>,
  @location(1) @interpolate(flat) reproj1: vec4<f32>,
  @location(2) @interpolate(flat) reproj2: vec4<f32>,
  @location(3) @interpolate(flat) reproj3: vec4<f32>,
};

@vertex
fn vs(@builtin(vertex_index) i: u32) -> VsOut {
  // One triangle that covers the screen.
  let p = vec2<f32>(f32((i << 1u) & 2u), f32(i & 2u));
  let m = frame.prevViewProj * frame.invViewProj;
  return VsOut(vec4<f32>(p * 2.0 - 1.0, 0.0, 1.0), m[0], m[1], m[2], m[3]);
}

fn rgbToYCoCg(c: vec3<f32>) -> vec3<f32> {
  return vec3<f32>(
    0.25 * c.r + 0.5 * c.g + 0.25 * c.b,
    0.5 * c.r - 0.5 * c.b,
    -0.25 * c.r + 0.5 * c.g - 0.25 * c.b,
  );
}

fn yCoCgToRgb(c: vec3<f32>) -> vec3<f32> {
  return vec3<f32>(c.x + c.y - c.z, c.x + c.z, c.x - c.y - c.z);
}

// Keeps out negative values, and infinities and NaNs as far as min and max do: one bad
// texel in the history would otherwise spread a little further every frame.
fn sane(c: vec3<f32>) -> vec3<f32> {
  return min(max(c, vec3<f32>(0.0)), vec3<f32>(MAX_RADIANCE));
}

// The tone map the blend happens in: linear up to about the exposed white, bending over
// to TONE_KNEE above it. `c` is radiance times exposure, so 1 is roughly display white
// whatever the scene's brightness.
fn toneFwd(c: vec3<f32>) -> vec3<f32> {
  return c / (1.0 + max(c.r, max(c.g, c.b)) * INV_TONE_KNEE);
}

fn toneInv(c: vec3<f32>) -> vec3<f32> {
  return c / max(1.0 - max(c.r, max(c.g, c.b)) * INV_TONE_KNEE, 1.0 / 65536.0);
}

// Linear HDR to the space everything below works in: exposed, tone mapped, then YCoCg.
fn toWorkFast(c: vec3<f32>, expNow: f32, expInvKnee: f32) -> vec3<f32> {
  let s = sane(c);
  let mx = max(s.r, max(s.g, s.b));
  return rgbToYCoCg(s * (expNow / (1.0 + mx * expInvKnee)));
}

fn toWork(c: vec3<f32>, expNow: f32) -> vec3<f32> {
  return toWorkFast(c, expNow, expNow * INV_TONE_KNEE);
}

fn fromWork(c: vec3<f32>, invExp: f32) -> vec3<f32> {
  // After a clamp in YCoCg a component can come out a hair below zero, or reconstruct
  // radiance above MAX_RADIANCE (e.g. clamping red history to a yellow/magenta box).
  let t = clamp(yCoCgToRgb(c), vec3<f32>(0.0), vec3<f32>(TONE_KNEE * 0.9999));
  let mx = max(t.r, max(t.g, t.b));
  let scale = invExp / max(1.0 - mx * INV_TONE_KNEE, 1.0 / 65536.0);
  return sane(t * scale);
}

fn rgbToYCoCgNbr(c: res_v3) -> res_v3 {
  return res_v3(
    res_f(0.25) * c.r + res_f(0.5) * c.g + res_f(0.25) * c.b,
    res_f(0.5) * c.r - res_f(0.5) * c.b,
    res_f(-0.25) * c.r + res_f(0.5) * c.g - res_f(0.25) * c.b,
  );
}

fn saneNbr(c: res_v3) -> res_v3 {
  return min(max(c, res_v3(res_f(0.0))), res_v3(res_f(MAX_RADIANCE)));
}

// Neighbor tap conversion in native f16 (when enabled) for the 6 surround samples used to build
// the shifted variance clamp box; centre, history sample, and final blend remain f32.
fn toWorkNbr(c: res_v3, expNow: f32, expInvKnee: f32) -> res_v3 {
  let s = saneNbr(c);
  let mx = f32(max(s.r, max(s.g, s.b)));
  return rgbToYCoCgNbr(s * res_f(expNow / (1.0 + mx * expInvKnee)));
}

fn sampleWeight(distanceOutputPx: vec2<f32>, falloff: f32) -> f32 {
  return exp2((-falloff * INV_LN2) * dot(distanceOutputPx, distanceOutputPx));
}

fn reprojectFromClip(uv: vec2<f32>, c: vec4<f32>) -> vec3<f32> {
  if (!(c.w > 0.0)) {
    return vec3<f32>(uv, 0.0);
  }
  let n = c.xy / c.w;
  return vec3<f32>(n.x * 0.5 + 0.5, 0.5 - n.y * 0.5, 1.0);
}

// Where the point seen at `uv` (jitter-free, +y down) with reversed-Z `depth` was last
// frame, if only the camera moved. z is 1 when it was in front of the previous camera.
fn reprojectFromDepth(uv: vec2<f32>, depth: f32, reproj: mat4x4<f32>) -> vec3<f32> {
  // invViewProj has this frame's jitter in it, so it wants jittered NDC.
  let ndc = vec2<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0) + frame.jitter.xy;
  return reprojectFromClip(uv, reproj * vec4<f32>(ndc, depth, 1.0));
}

fn reprojectFromMatrices(uv: vec2<f32>, depth: f32) -> vec3<f32> {
  let ndc = vec2<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0) + frame.jitter.xy;
  let w = frame.invViewProj * vec4<f32>(ndc, depth, 1.0);
  let p = frame.prevViewProj;
  let cx = p[0].x * w.x + p[1].x * w.y + p[2].x * w.z + p[3].x * w.w;
  let cy = p[0].y * w.x + p[1].y * w.y + p[2].y * w.z + p[3].y * w.w;
  let cw = p[0].w * w.x + p[1].w * w.y + p[2].w * w.z + p[3].w * w.w;
  if (!(cw > 0.0)) {
    return vec3<f32>(uv, 0.0);
  }
  return vec3<f32>((cx / cw) * 0.5 + 0.5, 0.5 - (cy / cw) * 0.5, 1.0);
}

// Cubic convolution (Keys 1981) from 5 bilinear taps. `c` is the depth of the negative
// lobes: 0.5 is Catmull-Rom, the sharpness dial takes it up to 0.7. Deeper lobes hold
// fine detail better through repeated reprojection, and lift detail of 6 to 9 px per
// cycle by up to 2% per read (reproject.ts, `cubicGain`): fed back through the blend
// that settles as a mild sharpening, and the clamp box in the caller bounds it. At a
// texel centre (f = 0) every `c` returns the texel itself. The 4 corner taps of the
// 9-tap form carry about 2% of the weight and are dropped; the rest is renormalised.
// rgb is filtered; a is the bilinear value at the sample, so the negative lobes never
// touch the accumulated weight.
fn sampleHistory(uv: vec2<f32>, size: vec2<f32>, inv: vec2<f32>, c: f32) -> vec4<f32> {
  let pos = uv * size;
  let tc1 = floor(pos - 0.5) + 0.5;
  let f = pos - tc1;
  let f2 = f * f;
  let f3 = f2 * f;
  let w0 = -c * f3 + 2.0 * c * f2 - c * f;
  let w1 = (2.0 - c) * f3 - (3.0 - c) * f2 + 1.0;
  let w2 = -(2.0 - c) * f3 + (3.0 - 2.0 * c) * f2 + c * f;
  let w3 = c * f3 - c * f2;
  let w12 = w1 + w2;
  let tc0 = (tc1 - 1.0) * inv;
  let tc3 = (tc1 + 2.0) * inv;
  let tc12 = (tc1 + w2 / max(w12, vec2<f32>(1e-5))) * inv;

  let centre = res_v4(textureSampleLevel(historyTex, linearClamp, tc12, 0.0));
  let wc = w12.x * w12.y;
  let wl = w0.x * w12.y;
  let wr = w3.x * w12.y;
  let wu = w12.x * w0.y;
  let wd = w12.x * w3.y;
  // Issue all four outer-lobe bilinear fetches unconditionally so Metal 3 pipelines the
  // entire burst without branch-mask serialization stalls, matching reproject.ts cubicWeights.
  // Hold the 5 rgba16float taps in f16 registers (lossless) and accumulate negative lobes in f32.
  let cL = res_v3(textureSampleLevel(historyTex, linearClamp, vec2<f32>(tc0.x, tc12.y), 0.0).rgb);
  let cR = res_v3(textureSampleLevel(historyTex, linearClamp, vec2<f32>(tc3.x, tc12.y), 0.0).rgb);
  let cU = res_v3(textureSampleLevel(historyTex, linearClamp, vec2<f32>(tc12.x, tc0.y), 0.0).rgb);
  let cD = res_v3(textureSampleLevel(historyTex, linearClamp, vec2<f32>(tc12.x, tc3.y), 0.0).rgb);
  let sum =
    vec3<f32>(centre.rgb) * wc +
    vec3<f32>(cL) * wl +
    vec3<f32>(cR) * wr +
    vec3<f32>(cU) * wu +
    vec3<f32>(cD) * wd;
  let wsum = wc + wl + wr + wu + wd;
  return vec4<f32>(sum / max(wsum, 1e-5), f32(centre.a));
}

struct ResolveStep {
  hist: vec3<f32>,
  result: vec3<f32>,
  alpha: f32,
  fromSample: f32,
  weight: f32,
  sampleW: f32,
  wMax: f32,
  wStore: f32,
  needSoft: bool,
};

fn resolvePrepare(
  outCoord: vec2<i32>,
  outSize: vec2<f32>,
  invOutSize: vec2<f32>,
  invInSize: vec2<f32>,
  uv: vec2<f32>,
  jitterPx: vec2<f32>,
  inPos: vec2<f32>,
  texel: vec2<i32>,
  expNow: f32,
  expInvKnee: f32,
  motionIn: vec2<f32>,
  inFront: bool,
  centre: vec3<f32>,
  m1: vec3<f32>,
  m2: vec3<f32>,
  lo: vec3<f32>,
  hi: vec3<f32>,
) -> ResolveStep {
  let prevUv = uv - motionIn;
  let onScreen = inFront && all(prevUv >= vec2<f32>(0.0)) && all(prevUv <= vec2<f32>(1.0));
  let distPx = length(motionIn * outSize);
  // 0 for a still pixel, 1 from a pixel per frame up.
  let moving = clamp(distPx, 0.0, 1.0);

  // 3 & 4. History, and clamp to what is around the pixel now. A moving pixel keeps less;
  // a still pixel lands on its own texel centre and skips the cubic fetch; smooth low-
  // contrast neighbourhoods match cubic within the clamp box using 1 bilinear fetch;
  // reset or off-screen skips reading and clamping history (plus sqrt variance) altogether.
  let wMax = max(mix(params.tune.y, params.mode.w, moving) - 1.0, 1.0);
  let wStore = max(params.tune.y - 1.0, 1.0);
  var hist = centre;
  var weight = 0.0;
  let resetHistory = select(params.mode.x >= 0.5, R_NEED_RESET, R_USE_SPEC);
  if (onScreen && !resetHistory) {
    let mean = m1 / 9.0;
    let sigma = sqrt(max(m2 / 9.0 - mean * mean, vec3<f32>(0.0)));
    var h = vec4<f32>(0.0);
    if (distPx < 0.01) {
      let histDim = max(vec2<i32>(textureDimensions(historyTex)), vec2<i32>(1));
      let histCoord = clamp(outCoord, vec2<i32>(0), histDim - vec2<i32>(1));
      h = textureLoad(historyTex, histCoord, 0);
    } else {
      let spread = hi - lo;
      let flatCutoff = max(0.025, 0.02 * centre.x);
      if (max(spread.x, max(spread.y, spread.z)) < flatCutoff) {
        h = textureSampleLevel(historyTex, linearClamp, prevUv, 0.0);
      } else {
        h = sampleHistory(prevUv, outSize, invOutSize, 0.5 + 0.2 * params.tune.x);
      }
    }
    weight = min(clamp(h.a, 0.0, 1.0) * wStore, wMax);
    let width = mix(params.tune.z, params.tune.w, moving);
    let boxLo = max(lo, mean - sigma * width);
    let boxHi = min(hi, mean + sigma * width);
    hist = clamp(toWorkFast(h.rgb, expNow, expInvKnee), boxLo, boxHi);
  }

  // 5. Blend. The new sample is the nearest input texel; it counts by how close its
  // centre is to this output pixel's centre, in output pixels.
  let texelCentre = vec2<f32>(texel) + 0.5;
  let dist = select(
    (texelCentre - inPos) * (outSize * invInSize),
    texelCentre - inPos,
    R_USE_SPEC && R_SCALE_ONE,
  );
  let sampleW = sampleWeight(dist, params.mode.z);
  let alphaSample = sampleW / max(weight + sampleW, 1e-6);
  // A moving pixel takes at least 1/n of every new frame (n = its history length), so
  // its history cannot outstay its welcome just because this frame's sample fell far
  // from the pixel centre. What the sample itself does not cover comes from the
  // bilinear image: softer, but of this frame and in the right place.
  let alpha = max(alphaSample, moving / max(params.mode.w, 1.0));
  let result = mix(hist, centre, alpha);
  let trust = clamp(weight, 0.0, 1.0);
  let fromSample = alphaSample * trust;
  return ResolveStep(
    hist,
    result,
    alpha,
    fromSample,
    weight,
    sampleW,
    wMax,
    wStore,
    alpha - fromSample > 0.03,
  );
}

fn resolveFinalize(
  step: ResolveStep,
  centre: vec3<f32>,
  soft: vec3<f32>,
  invExp: f32,
) -> vec4<f32> {
  var result = step.result;
  if (step.needSoft) {
    result =
      step.hist * (1.0 - step.alpha) +
      centre * step.fromSample +
      soft * (step.alpha - step.fromSample);
  }
  let newWeight = min(step.weight + step.sampleW, step.wMax);
  return vec4<f32>(fromWork(result, invExp), newWeight / step.wStore);
}

fn resolveFinish(
  outCoord: vec2<i32>,
  outSize: vec2<f32>,
  invOutSize: vec2<f32>,
  invInSize: vec2<f32>,
  uv: vec2<f32>,
  jitterPx: vec2<f32>,
  inPos: vec2<f32>,
  texel: vec2<i32>,
  expNow: f32,
  invExp: f32,
  expInvKnee: f32,
  motion: vec2<f32>,
  inFront: bool,
  centre: vec3<f32>,
  m1: vec3<f32>,
  m2: vec3<f32>,
  lo: vec3<f32>,
  hi: vec3<f32>,
) -> vec4<f32> {
  let step = resolvePrepare(
    outCoord,
    outSize,
    invOutSize,
    invInSize,
    uv,
    jitterPx,
    inPos,
    texel,
    expNow,
    expInvKnee,
    motion,
    inFront,
    centre,
    m1,
    m2,
    lo,
    hi,
  );
  var soft = centre;
  if (step.needSoft) {
    soft = toWorkFast(
      textureSampleLevel(sceneColor, linearClamp, inPos * invInSize, 0.0).rgb,
      expNow,
      expInvKnee,
    );
  }
  return resolveFinalize(step, centre, soft, invExp);
}

fn resolveFinishShifted(
  outCoord: vec2<i32>,
  outSize: vec2<f32>,
  invOutSize: vec2<f32>,
  invInSize: vec2<f32>,
  uv: vec2<f32>,
  inPos: vec2<f32>,
  texel: vec2<i32>,
  expNow: f32,
  invExp: f32,
  expInvKnee: f32,
  motionIn: vec2<f32>,
  inFront: bool,
  centre: vec3<f32>,
  sum1d: res_v3,
  sum2d: res_v3,
  loH: res_v3,
  hiH: res_v3,
) -> vec4<f32> {
  let prevUv = uv - motionIn;
  let onScreen = inFront && all(prevUv >= vec2<f32>(0.0)) && all(prevUv <= vec2<f32>(1.0));
  let distPx = length(motionIn * outSize);
  let moving = clamp(distPx, 0.0, 1.0);
  let wMax = max(mix(params.tune.y, params.mode.w, moving) - 1.0, 1.0);
  let wStore = max(params.tune.y - 1.0, 1.0);
  var hist = centre;
  var weight = 0.0;
  let resetHistory = select(params.mode.x >= 0.5, R_NEED_RESET, R_USE_SPEC);
  if (onScreen && !resetHistory) {
    let meanD = vec3<f32>(sum1d) * (1.0 / 7.0);
    let mean = centre + meanD;
    let sigma = sqrt(max(vec3<f32>(sum2d) * (1.0 / 7.0) - meanD * meanD, vec3<f32>(0.0)));
    var h = vec4<f32>(0.0);
    if (distPx < 0.01) {
      let histDim = max(vec2<i32>(textureDimensions(historyTex)), vec2<i32>(1));
      let histCoord = clamp(outCoord, vec2<i32>(0), histDim - vec2<i32>(1));
      h = textureLoad(historyTex, histCoord, 0);
    } else {
      let spread = hiH - loH;
      let flatCutoff = max(res_f(0.025), res_f(0.02) * res_f(centre.x));
      if (max(spread.x, max(spread.y, spread.z)) < flatCutoff) {
        h = textureSampleLevel(historyTex, linearClamp, prevUv, 0.0);
      } else {
        h = sampleHistory(prevUv, outSize, invOutSize, 0.5 + 0.2 * params.tune.x);
      }
    }
    weight = min(clamp(h.a, 0.0, 1.0) * wStore, wMax);
    let width = mix(params.tune.z, params.tune.w, moving);
    let boxLo = max(min(centre, vec3<f32>(loH)), mean - sigma * width);
    let boxHi = min(max(centre, vec3<f32>(hiH)), mean + sigma * width);
    hist = clamp(toWorkFast(h.rgb, expNow, expInvKnee), boxLo, boxHi);
  }

  let texelCentre = vec2<f32>(texel) + 0.5;
  let dist = select(
    (texelCentre - inPos) * (outSize * invInSize),
    texelCentre - inPos,
    R_USE_SPEC && R_SCALE_ONE,
  );
  let sampleW = sampleWeight(dist, params.mode.z);
  let alphaSample = sampleW / max(weight + sampleW, 1e-6);
  let alpha = max(alphaSample, moving / max(params.mode.w, 1.0));
  var result = mix(hist, centre, alpha);
  let trust = clamp(weight, 0.0, 1.0);
  let fromSample = alphaSample * trust;
  if (alpha - fromSample > 0.03) {
    let soft = toWorkFast(
      textureSampleLevel(sceneColor, linearClamp, inPos * invInSize, 0.0).rgb,
      expNow,
      expInvKnee,
    );
    result = hist * (1.0 - alpha) + centre * fromSample + soft * (alpha - fromSample);
  }
  let newWeight = min(weight + sampleW, wMax);
  return vec4<f32>(fromWork(result, invExp), newWeight / wStore);
}

fn resolveSurfaceMotion(
  nearTexel: vec2<i32>,
  nearDepth: f32,
  jitterPx: vec2<f32>,
  invInSize: vec2<f32>,
  reproj: mat4x4<f32>,
) -> vec3<f32> {
  if (params.mode.y <= 0.5) {
    let mDim = max(vec2<i32>(textureDimensions(motionTex)), vec2<i32>(1));
    let mCoord = clamp(nearTexel, vec2<i32>(0), mDim - vec2<i32>(1));
    let m = textureLoad(motionTex, mCoord, 0).xy;
    if (abs(m.x) < MOTION_UNWRITTEN_MIN) {
      return vec3<f32>(m, 1.0);
    }
  }
  let nearUv = (vec2<f32>(nearTexel) + 0.5 - jitterPx) * invInSize;
  let was = reprojectFromDepth(nearUv, nearDepth, reproj);
  return vec3<f32>(nearUv - was.xy, was.z);
}

@fragment
fn fsResolve(v: VsOut) -> @location(0) vec4<f32> {
  let outSize = params.outSize.xy;
  let invOutSize = params.outSize.zw;
  let inDim = max(vec2<i32>(textureDimensions(sceneColor)), vec2<i32>(1));
  let inSize = vec2<f32>(inDim);
  let invInSize = 1.0 / inSize;
  let uv = v.pos.xy * invOutSize;
  let expNow = max(frame.exposure.x, 1e-6);
  let invExp = 1.0 / expNow;
  let expInvKnee = expNow * INV_TONE_KNEE;

  // 1. This pixel in the jittered input image. The jitter moved the image by this many
  // input pixels (+y down; NDC is +y up).
  let jitterPx = vec2<f32>(frame.jitter.x, -frame.jitter.y) * 0.5 * inSize;
  let inPos = uv * inSize + jitterPx;
  let texel = clamp(vec2<i32>(floor(inPos)), vec2<i32>(0), inDim - vec2<i32>(1));

  var centre = vec3<f32>(0.0);
  var m1 = vec3<f32>(0.0);
  var m2 = vec3<f32>(0.0);
  var lo = vec3<f32>(1e9);
  var hi = vec3<f32>(-1e9);
  for (var y = -1; y <= 1; y++) {
    let py = clamp(texel.y + y, 0, inDim.y - 1);
    for (var x = -1; x <= 1; x++) {
      let p = vec2<i32>(clamp(texel.x + x, 0, inDim.x - 1), py);
      let c = toWorkFast(textureLoad(sceneColor, p, 0).rgb, expNow, expInvKnee);
      m1 += c;
      m2 += c * c;
      lo = min(lo, c);
      hi = max(hi, c);
      if (x == 0 && y == 0) {
        centre = c;
      }
    }
  }
  // 5-tap '+' reversed-Z depth dilation: largest depth is nearest surface.
  let pL = vec2<i32>(max(texel.x - 1, 0), texel.y);
  let pR = vec2<i32>(min(texel.x + 1, inDim.x - 1), texel.y);
  let pU = vec2<i32>(texel.x, max(texel.y - 1, 0));
  let pD = vec2<i32>(texel.x, min(texel.y + 1, inDim.y - 1));
  var nearDepth = textureLoad(sceneDepth, texel, 0);
  var nearTexel = texel;
  let dL = textureLoad(sceneDepth, pL, 0);
  if (dL > nearDepth) { nearDepth = dL; nearTexel = pL; }
  let dR = textureLoad(sceneDepth, pR, 0);
  if (dR > nearDepth) { nearDepth = dR; nearTexel = pR; }
  let dU = textureLoad(sceneDepth, pU, 0);
  if (dU > nearDepth) { nearDepth = dU; nearTexel = pU; }
  let dD = textureLoad(sceneDepth, pD, 0);
  if (dD > nearDepth) { nearDepth = dD; nearTexel = pD; }

  let reproj = mat4x4<f32>(v.reproj0, v.reproj1, v.reproj2, v.reproj3);
  let surf = resolveSurfaceMotion(nearTexel, nearDepth, jitterPx, invInSize, reproj);
  return resolveFinish(
    vec2<i32>(v.pos.xy),
    outSize,
    invOutSize,
    invInSize,
    uv,
    jitterPx,
    inPos,
    texel,
    expNow,
    invExp,
    expInvKnee,
    surf.xy,
    surf.z > 0.5,
    centre,
    m1,
    m2,
    lo,
    hi,
  );
}

// `taa: false`: a plain bilinear upscale of this frame, no history. Alpha 0 says "nothing
// accumulated", so switching anti-aliasing on later starts from a clean history.
@fragment
fn fsUpscale(v: VsOut) -> @location(0) vec4<f32> {
  let inSize = max(vec2<f32>(textureDimensions(sceneColor)), vec2<f32>(1.0));
  let uv = v.pos.xy * params.outSize.zw;
  // The frame loop sends no jitter when anti-aliasing is off; if it does, undo it.
  let jitterPx = vec2<f32>(frame.jitter.x, -frame.jitter.y) * 0.5 * inSize;
  let c = textureSampleLevel(sceneColor, linearClamp, (uv * inSize + jitterPx) / inSize, 0.0).rgb;
  return vec4<f32>(sane(c), 0.0);
}
