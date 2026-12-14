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
@group(0) @binding(10) var depthSampler: sampler;
@group(0) @binding(11) var reactiveTex: texture_2d<f32>;

// A motion value at or above this in x means "no pass wrote a motion vector here".
const MOTION_UNWRITTEN_MIN: f32 = 1.5;
// Largest value kept: above the star's radiance, below what rgba16float can hold.
const MAX_RADIANCE: f32 = 60000.0;
// Where the blend's tone map levels off, in multiples of the exposed white.
const TONE_KNEE: f32 = 8.0;
const INV_TONE_KNEE: f32 = 1.0 / TONE_KNEE;

// Pipeline specialization overrides: when R_USE_SPEC is false (render path and baseline
// compute fallback), runtime uniforms drive reset and scale; specialized compute variants
// set R_USE_SPEC = true so Metal/Tint constant-folds these branches at pipeline compile time.
override R_USE_SPEC: bool = false;
override R_NEED_RESET: bool = false;
override R_SCALE_ONE: bool = false;
override R_HAS_REACTIVE: bool = true;
override R_LOW_QUALITY: bool = false;
alias hf = f32;
alias hvec3 = vec3<f32>;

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

fn rgbToYCoCg(c: hvec3) -> hvec3 {
  let t = hf(0.25) * (c.r + c.b);
  let g2 = hf(0.5) * c.g;
  return hvec3(g2 + t, hf(0.5) * (c.r - c.b), g2 - t);
}

fn yCoCgToRgb(c: hvec3) -> hvec3 {
  let tmp = c.x - c.z;
  return hvec3(tmp + c.y, c.x + c.z, tmp - c.y);
}

// Keeps out negative values, NaNs, and infinities using ordered comparisons safe under
// Apple Metal 3 -ffast-math: one bad texel in the history would otherwise spread every frame.
// `NaN >= 0.0` is false so `select` strips NaN and negative values before clamping `+Inf`.
fn sane(c: vec3<f32>) -> vec3<f32> {
  return min(select(vec3<f32>(0.0), c, c >= vec3<f32>(0.0)), vec3<f32>(MAX_RADIANCE));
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
// Output is bounded in [0, TONE_KNEE] (Y) and [-TONE_KNEE/2, TONE_KNEE/2] (Co/Cg),
// safely representable in `hvec3` (`vec3<f16>` on shader-f16 hardware).
fn toWorkFast(c: vec3<f32>, expNow: f32, expInvKnee: f32) -> hvec3 {
  let s = sane(c);
  let mx = max(s.r, max(s.g, s.b));
  return rgbToYCoCg(hvec3(s * (expNow / (1.0 + mx * expInvKnee))));
}

// 16-bit bounded working-space conversion for rgba16float sceneColor neighbors & history.
fn toWorkFastH(c: hvec3, expNow: f32, expInvKnee: f32) -> hvec3 {
  let s = min(select(hvec3(hf(0.0)), c, c >= hvec3(hf(0.0))), hvec3(hf(MAX_RADIANCE)));
  let mx = f32(max(s.r, max(s.g, s.b)));
  return rgbToYCoCg(s * hf(expNow / (1.0 + mx * expInvKnee)));
}

fn toWork(c: vec3<f32>, expNow: f32) -> hvec3 {
  return toWorkFast(c, expNow, expNow * INV_TONE_KNEE);
}

fn fromWork(c: hvec3, invExp: f32) -> vec3<f32> {
  // After a clamp in YCoCg a component can come out a hair below zero, or reconstruct
  // radiance above MAX_RADIANCE (e.g. clamping red history to a yellow/magenta box).
  let t = vec3<f32>(clamp(yCoCgToRgb(c), hvec3(hf(0.0)), hvec3(hf(TONE_KNEE * 0.9999))));
  let mx = max(t.r, max(t.g, t.b));
  let scale = invExp / max(1.0 - mx * INV_TONE_KNEE, 1.0 / 65536.0);
  return min(t * scale, vec3<f32>(MAX_RADIANCE));
}

fn sampleWeight(distanceOutputPx: vec2<f32>, falloff: f32) -> f32 {
  return exp2((-1.44269504 * falloff) * dot(distanceOutputPx, distanceOutputPx));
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
  var w = frame.invViewProj[0] * ndc.x + frame.invViewProj[1] * ndc.y + frame.invViewProj[3];
  if (depth > 0.0) {
    w += frame.invViewProj[2] * depth;
  }
  let c =
    vec3<f32>(frame.prevViewProj[0].xy, frame.prevViewProj[0].w) * w.x +
    vec3<f32>(frame.prevViewProj[1].xy, frame.prevViewProj[1].w) * w.y +
    vec3<f32>(frame.prevViewProj[2].xy, frame.prevViewProj[2].w) * w.z +
    vec3<f32>(frame.prevViewProj[3].xy, frame.prevViewProj[3].w) * w.w;
  if (!(c.z > 0.0)) {
    return vec3<f32>(uv, 0.0);
  }
  return vec3<f32>((c.x / c.z) * 0.5 + 0.5, 0.5 - (c.y / c.z) * 0.5, 1.0);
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
  let omf = 1.0 - f;
  let cf = c * f * omf;
  let w0 = -cf * omf;
  let w3 = -cf * f;
  let w12 = 1.0 + cf;
  let w2 = f * (c + f * (3.0 - 2.0 * c - (2.0 - c) * f));
  let tc0 = (tc1 - 1.0) * inv;
  let tc3 = (tc1 + 2.0) * inv;
  let tc12 = (tc1 + w2 / w12) * inv;

  let centre = textureSampleLevel(historyTex, linearClamp, tc12, 0.0);
  let wc = w12.x * w12.y;
  let wl = w0.x * w12.y;
  let wr = w3.x * w12.y;
  let wu = w12.x * w0.y;
  let wd = w12.x * w3.y;
  // Issue all four outer-lobe bilinear fetches unconditionally so Metal 3 pipelines the
  // entire burst without branch-mask serialization stalls, matching reproject.ts cubicWeights.
  let cL = textureSampleLevel(historyTex, linearClamp, vec2<f32>(tc0.x, tc12.y), 0.0).rgb;
  let cR = textureSampleLevel(historyTex, linearClamp, vec2<f32>(tc3.x, tc12.y), 0.0).rgb;
  let cU = textureSampleLevel(historyTex, linearClamp, vec2<f32>(tc12.x, tc0.y), 0.0).rgb;
  let cD = textureSampleLevel(historyTex, linearClamp, vec2<f32>(tc12.x, tc3.y), 0.0).rgb;
  let wsum = w12.x + w12.y - wc;
  let sum = (centre.rgb * wc + cL * wl + cR * wr + cU * wu + cD * wd) * (1.0 / max(wsum, 1e-5));
  return vec4<f32>(sum, centre.a);
}

struct ResolveStep {
  result: hvec3,
  alpha: hf,
  fromSample: hf,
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
  isSky: bool,
  centre: hvec3,
  m1: hvec3,
  m2: hvec3,
  lo: hvec3,
  hi: hvec3,
  reactive: f32,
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
    let mean = m1;
    let sigma = sqrt(max(m2 - mean * mean, hvec3(hf(0.0))));
    var h = vec4<f32>(0.0);
    if (R_LOW_QUALITY) {
      h = textureSampleLevel(historyTex, linearClamp, prevUv, 0.0);
    } else if (distPx < 0.01) {
      let histDim = max(vec2<i32>(textureDimensions(historyTex)), vec2<i32>(1));
      let histCoord = clamp(outCoord, vec2<i32>(0), histDim - vec2<i32>(1));
      h = textureLoad(historyTex, histCoord, 0);
    } else {
      let spread = hi - lo;
      let flatCutoff = max(hf(0.08), hf(0.06) * centre.x);
      if (isSky || max(spread.x, max(spread.y, spread.z)) < flatCutoff) {
        h = textureSampleLevel(historyTex, linearClamp, prevUv, 0.0);
      } else {
        h = sampleHistory(prevUv, outSize, invOutSize, 0.5 + 0.2 * params.tune.x);
      }
    }
    let safeHa = select(0.0, clamp(h.a, 0.0, 1.0), h.a >= 0.0 && h.a <= 1.0);
    let useReactive = R_HAS_REACTIVE && reactive > 0.001;
    let rAtten = select(1.0, 1.0 - 0.65 * reactive, useReactive);
    weight = min(safeHa * wStore, wMax) * rAtten;
    let width = hf(mix(params.tune.z, params.tune.w, moving) * rAtten);
    let boxLo = max(lo, mean - sigma * width);
    let boxHi = min(hi, mean + sigma * width);
    hist = clamp(toWorkFastH(hvec3(h.rgb), expNow, expInvKnee), boxLo, boxHi);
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
  let alphaSample = hf(sampleW / max(weight + sampleW, 1e-6));
  // A moving pixel takes at least 1/n of every new frame (n = its history length), so
  // its history cannot outstay its welcome just because this frame's sample fell far
  // from the pixel centre. What the sample itself does not cover comes from the
  // bilinear image: softer, but of this frame and in the right place.
  var alpha = max(alphaSample, hf(moving / max(params.mode.w, 1.0)));
  if (R_HAS_REACTIVE && reactive > 0.001) {
    alpha = max(alpha, hf(0.85 * reactive));
  }
  let result = mix(hist, centre, alpha);
  let trust = hf(min(weight, 1.0));
  let fromSample = alphaSample * trust;
  let spread = hi - lo;
  return ResolveStep(
    result,
    alpha,
    fromSample,
    weight,
    sampleW,
    wMax,
    wStore,
    alpha - fromSample > hf(0.03) && max(spread.x, max(spread.y, spread.z)) >= hf(0.02),
  );
}

fn resolveFinalize(
  step: ResolveStep,
  centre: hvec3,
  soft: hvec3,
  invExp: f32,
) -> vec4<f32> {
  var result = step.result;
  if (step.needSoft) {
    result = step.result + (soft - centre) * (step.alpha - step.fromSample);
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
  isSky: bool,
  centre: hvec3,
  m1: hvec3,
  m2: hvec3,
  lo: hvec3,
  hi: hvec3,
  reactive: f32,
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
    isSky,
    centre,
    m1,
    m2,
    lo,
    hi,
    reactive,
  );
  var soft = centre;
  if (step.needSoft) {
    if (R_LOW_QUALITY) {
      soft = m1;
    } else {
      soft = toWorkFastH(
        hvec3(textureSampleLevel(sceneColor, linearClamp, inPos * invInSize, 0.0).rgb),
        expNow,
        expInvKnee,
      );
    }
  }
  return resolveFinalize(step, centre, soft, invExp);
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

  var centre = hvec3(hf(0.0));
  var m1 = hvec3(hf(0.0));
  var m2 = hvec3(hf(0.0));
  var lo = hvec3(hf(10000.0));
  var hi = hvec3(hf(-10000.0));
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
  // Single-instruction hardware 2x2 reversed-Z depth gather around `inPos` (replaces 5
  // `textureLoad(sceneDepth)` calls, cutting depth TMU ops 80% while dilating silhouettes).
  let gBase = clamp(vec2<i32>(floor(inPos - 0.5)), vec2<i32>(0), inDim - vec2<i32>(1));
  let gX1 = min(gBase.x + 1, inDim.x - 1);
  let gY1 = min(gBase.y + 1, inDim.y - 1);
  let dg = textureGather(sceneDepth, depthSampler, (vec2<f32>(gBase) + 1.0) * invInSize);
  var nearDepth = dg.w;
  var nearTexel = gBase;
  if (dg.z > nearDepth) { nearDepth = dg.z; nearTexel = vec2<i32>(gX1, gBase.y); }
  if (dg.x > nearDepth) { nearDepth = dg.x; nearTexel = vec2<i32>(gBase.x, gY1); }
  if (dg.y > nearDepth) { nearDepth = dg.y; nearTexel = vec2<i32>(gX1, gY1); }

  let reproj = mat4x4<f32>(v.reproj0, v.reproj1, v.reproj2, v.reproj3);
  let surf = resolveSurfaceMotion(nearTexel, nearDepth, jitterPx, invInSize, reproj);
  let reactDim = max(vec2<i32>(textureDimensions(reactiveTex)), vec2<i32>(1));
  var reactive = 0.0;
  if (reactDim.x > 1 || reactDim.y > 1) {
    let rCoord = clamp(texel, vec2<i32>(0), reactDim - vec2<i32>(1));
    reactive = clamp(textureLoad(reactiveTex, rCoord, 0).r, 0.0, 1.0);
  }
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
    nearDepth <= 0.0,
    centre,
    m1 * hf(1.0 / 9.0),
    m2 * hf(1.0 / 9.0),
    lo,
    hi,
    reactive,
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
