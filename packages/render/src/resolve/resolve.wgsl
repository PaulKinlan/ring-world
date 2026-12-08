// Temporal resolve (order 800): turns this frame's jittered image at the internal
// resolution, plus the history of resolved frames, into a stable image at the output
// resolution (34, "Image stability and the camera"; docs/tasks/render-taa.md).
//
// FRAME_UNIFORMS_WGSL is put in front of this file by pass.ts. The TypeScript mirrors of
// the maths are in reproject.ts; change both together.
//
// One full-screen pass, for each output pixel:
//   1. Find the pixel's place in the jittered input image and sample the full 3x3
//      colour footprint in 5 taps (exact centre load + 4 bilinear 2x2 corner taps) for
//      the variance clamp box, plus a single 2x2 hardware `textureGather` on depth (to
//      pick the nearest surface, so an edge keeps the history of the thing in front).
//   2. Find how far that surface moved since last frame: its motion vector if a pass
//      wrote one (skipping `motionTex` completely when no motion target is attached),
//      otherwise camera motion from its depth through `prevViewProj * invViewProj`
//      (folded with texel->NDC and NDC->prevUV into 3 flat vertex rows in `vs`).
//   3. Read the history there with a 5-tap Catmull-Rom cubic filter on moving
//      high-contrast edges, 1 bilinear fetch on smooth low-contrast regions or near
//      texel centres, or 1 direct texel load when still (skipped on reset / off-screen).
//      Bilinear would blur a little more every frame the camera moves on sharp edges;
//      the cubic's negative lobes hold the detail, and the sharpness dial deepens them
//      (see `sampleHistory`).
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
  // x: sharpness, 0 to 1: how strongly fine detail is held while the camera moves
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
  // Input (internal) size in px: width, height, 1/width, 1/height.
  inSize: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> params: ResolveParams;
@group(0) @binding(2) var sceneColor: texture_2d<f32>;
@group(0) @binding(3) var sceneDepth: texture_depth_2d;
@group(0) @binding(4) var motionTex: texture_2d<f32>;
@group(0) @binding(5) var historyTex: texture_2d<f32>;
@group(0) @binding(6) var linearClamp: sampler;
@group(0) @binding(7) var depthSampler: sampler;

// A motion value at or above this in x means "no pass wrote a motion vector here".
const MOTION_UNWRITTEN_MIN: f32 = 1.5;
// Largest value kept: above the star's radiance, below what rgba16float can hold.
const MAX_RADIANCE: f32 = 60000.0;
// Where the blend's tone map levels off, in multiples of the exposed white.
const TONE_KNEE: f32 = 8.0;
const INV_TONE_KNEE: f32 = 1.0 / TONE_KNEE;

struct VsOut {
  @builtin(position) pos: vec4<f32>,
  // Rows mapping vec4(f32(nearTexel.x), f32(nearTexel.y), nearDepth, 1.0) directly to
  // (prevUv.x * w, prevUv.y * w, w) via `frame.prevViewProj * frame.invViewProj`.
  // Computed once per vertex (3x per frame).
  @location(0) @interpolate(flat) reprojU: vec4<f32>,
  @location(1) @interpolate(flat) reprojV: vec4<f32>,
  @location(2) @interpolate(flat) reprojW: vec4<f32>,
  // x: expNow, y: invExp, z: wStore, w: invWStore
  @location(3) @interpolate(flat) expStore: vec4<f32>,
  // xy: jitterPx, zw: outSize / inSize
  @location(4) @interpolate(flat) jitterScale: vec4<f32>,
  // x: invHistoryMoving, y: 0.5 - jitterPx.x, z: 0.5 - jitterPx.y, w: expNow * INV_TONE_KNEE
  @location(5) @interpolate(flat) misc: vec4<f32>,
};

@vertex
fn vs(@builtin(vertex_index) i: u32) -> VsOut {
  // One triangle that covers the screen.
  let p = vec2<f32>(f32((i << 1u) & 2u), f32(i & 2u));
  let m = frame.prevViewProj * frame.invViewProj;
  // Extract rows X, Y, W of m, then fold NDC->prevUV and nearTexel->jitteredNDC into them:
  // nearTexel -> ndc: x = tx * sx + ox, y = ty * sy + oy (jitter cancels analytically).
  let rX = vec4<f32>(m[0].x, m[1].x, m[2].x, m[3].x);
  let rY = vec4<f32>(m[0].y, m[1].y, m[2].y, m[3].y);
  let rW = vec4<f32>(m[0].w, m[1].w, m[2].w, m[3].w);
  let uNdc = 0.5 * rX + 0.5 * rW;
  let vNdc = -0.5 * rY + 0.5 * rW;
  let sx = 2.0 * params.inSize.z;
  let ox = params.inSize.z - 1.0;
  let sy = -2.0 * params.inSize.w;
  let oy = 1.0 - params.inSize.w;
  let reprojU = vec4<f32>(uNdc.x * sx, uNdc.y * sy, uNdc.z, uNdc.x * ox + uNdc.y * oy + uNdc.w);
  let reprojV = vec4<f32>(vNdc.x * sx, vNdc.y * sy, vNdc.z, vNdc.x * ox + vNdc.y * oy + vNdc.w);
  let reprojW = vec4<f32>(rW.x * sx, rW.y * sy, rW.z, rW.x * ox + rW.y * oy + rW.w);

  let expNow = max(frame.exposure.x, 1e-6);
  let wStore = max(params.tune.y - 1.0, 1.0);
  let jitterPx = vec2<f32>(frame.jitter.x, -frame.jitter.y) * 0.5 * params.inSize.xy;
  let outOverIn = params.outSize.xy * params.inSize.zw;
  let invHistoryMoving = 1.0 / max(params.mode.w, 1.0);
  return VsOut(
    vec4<f32>(p * 2.0 - 1.0, 0.0, 1.0),
    reprojU,
    reprojV,
    reprojW,
    vec4<f32>(expNow, 1.0 / expNow, wStore, 1.0 / wStore),
    vec4<f32>(jitterPx, outOverIn),
    vec4<f32>(invHistoryMoving, 0.5 - jitterPx.x, 0.5 - jitterPx.y, expNow * INV_TONE_KNEE),
  );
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
// Fuses `expNow * INV_TONE_KNEE` (precomputed in `vs`) so each tap saves 3 muls.
fn toWork(c: vec3<f32>, expNow: f32, expKnee: f32) -> vec3<f32> {
  let cl = sane(c);
  let scale = expNow / (1.0 + max(cl.r, max(cl.g, cl.b)) * expKnee);
  return rgbToYCoCg(cl * scale);
}

fn fromWork(c: vec3<f32>, invExp: f32) -> vec3<f32> {
  // After a clamp in YCoCg a component can come out a hair below zero, or reconstruct
  // radiance above MAX_RADIANCE (e.g. clamping red history to a yellow/magenta box).
  let t = clamp(yCoCgToRgb(c), vec3<f32>(0.0), vec3<f32>(TONE_KNEE * 0.9999));
  return sane(toneInv(t) * invExp);
}

fn sampleWeight(distanceOutputPx: vec2<f32>, falloff: f32) -> f32 {
  return exp(-falloff * dot(distanceOutputPx, distanceOutputPx));
}

// 5-tap Catmull-Rom history filter (Jimenez / Filmic SMAA), used on moving high-contrast
// edges. Smooth low-sigma regions and near-integer subpixel offsets skip the 4 outer
// taps (1 bilinear fetch = 80% less historyTex traffic). rgb is filtered; a is centre.
fn sampleHistory(uv: vec2<f32>, outSize: vec2<f32>, invOut: vec2<f32>, c: f32) -> vec4<f32> {
  let pos = uv * outSize;
  let tc1 = floor(pos - 0.5) + 0.5;
  let f = pos - tc1;
  let f2 = f * f;
  let f3 = f2 * f;
  let w0 = c * (-f + 2.0 * f2 - f3);
  let w1 = (2.0 - c) * f3 + (c - 3.0) * f2 + 1.0;
  let w2 = (c - 2.0) * f3 + (3.0 - 2.0 * c) * f2 + c * f;
  let w3 = c * (f3 - f2);
  let w12 = w1 + w2;
  let tc12 = (tc1 + w2 / max(w12, vec2<f32>(1e-5))) * invOut;
  let centre = textureSampleLevel(historyTex, linearClamp, tc12, 0.0);
  let blur = f * (1.0 - f);
  if (blur.x + blur.y < 0.025) {
    return centre;
  }
  let tc0 = (tc1 - 1.0) * invOut;
  let tc3 = (tc1 + 2.0) * invOut;
  let wc = w12.x * w12.y;
  let wl = w0.x * w12.y;
  let wr = w3.x * w12.y;
  let wu = w12.x * w0.y;
  let wd = w12.x * w3.y;
  var sum = centre.rgb * wc;
  sum += textureSampleLevel(historyTex, linearClamp, vec2<f32>(tc0.x, tc12.y), 0.0).rgb * wl;
  sum += textureSampleLevel(historyTex, linearClamp, vec2<f32>(tc3.x, tc12.y), 0.0).rgb * wr;
  sum += textureSampleLevel(historyTex, linearClamp, vec2<f32>(tc12.x, tc0.y), 0.0).rgb * wu;
  sum += textureSampleLevel(historyTex, linearClamp, vec2<f32>(tc12.x, tc3.y), 0.0).rgb * wd;
  return vec4<f32>(sum / (wc + wl + wr + wu + wd), centre.a);
}

@fragment
fn fsResolve(v: VsOut) -> @location(0) vec4<f32> {
  let outSize = params.outSize.xy;
  let invOut = params.outSize.zw;
  let inSize = params.inSize.xy;
  let invInSize = params.inSize.zw;
  let inMax = vec2<i32>(inSize) - vec2<i32>(1);
  let uv = v.pos.xy * invOut;
  let expNow = v.expStore.x;
  let invExp = v.expStore.y;
  let wStore = v.expStore.z;
  let invWStore = v.expStore.w;
  let expKnee = v.misc.w;
  let jitterPx = v.jitterScale.xy;

  // 1. 5-tap full-3x3-footprint colour neighbourhood: exact centre load `c0` plus 4
  //    bilinear 2x2 corner taps folded sequentially into `m1`/`m2` (covers all 9 texels
  //    including diagonals in 5 loads & 5 toWork divides vs 9, with minimal registers).
  let inPos = uv * inSize + jitterPx;
  let texel = clamp(vec2<i32>(floor(inPos)), vec2<i32>(0), inMax);
  let t0 = vec2<f32>(texel) * invInSize;
  let t1 = (vec2<f32>(texel) + 1.0) * invInSize;

  let c0 = toWork(textureLoad(sceneColor, texel, 0).rgb, expNow, expKnee);
  var m1 = c0;
  var m2 = c0 * c0;
  var b = toWork(textureSampleLevel(sceneColor, linearClamp, t0, 0.0).rgb, expNow, expKnee);
  m1 += b; m2 += b * b;
  b = toWork(textureSampleLevel(sceneColor, linearClamp, vec2<f32>(t1.x, t0.y), 0.0).rgb, expNow, expKnee);
  m1 += b; m2 += b * b;
  b = toWork(textureSampleLevel(sceneColor, linearClamp, vec2<f32>(t0.x, t1.y), 0.0).rgb, expNow, expKnee);
  m1 += b; m2 += b * b;
  b = toWork(textureSampleLevel(sceneColor, linearClamp, t1, 0.0).rgb, expNow, expKnee);
  m1 += b; m2 += b * b;

  let mean = m1 * 0.2;
  // Scale sigma by 2.0 (exact sqrt(4) factor for 2x2 bilinear averages).
  let sigma = sqrt(max(m2 * 0.2 - mean * mean, vec3<f32>(0.0))) * 2.0;
  let isEdge = max(sigma.x, max(sigma.y, sigma.z)) > 0.25 * max(mean.x, 0.05);

  // 2x2 reversed-Z depth dilation via 1 hardware textureGather (1 fetch vs 5).
  let g0 = clamp(vec2<i32>(floor(inPos - 0.5)), vec2<i32>(0), max(inMax - vec2<i32>(1), vec2<i32>(0)));
  let g1 = min(g0 + vec2<i32>(1), inMax);
  let dg = textureGather(sceneDepth, depthSampler, (vec2<f32>(g0) + 1.0) * invInSize);
  var nearDepth = dg.w;
  var nearTexel = g0;
  if (dg.z > nearDepth) { nearDepth = dg.z; nearTexel = vec2<i32>(g1.x, g0.y); }
  if (dg.x > nearDepth) { nearDepth = dg.x; nearTexel = vec2<i32>(g0.x, g1.y); }
  if (dg.y > nearDepth) { nearDepth = dg.y; nearTexel = g1; }

  // 2. How far the nearest surface moved since last frame, in uv.
  var motion = vec2<f32>(MOTION_UNWRITTEN_MIN);
  var inFront = true;
  if (params.mode.y < 0.5) {
    motion = textureLoad(motionTex, nearTexel, 0).xy;
  }
  if (abs(motion.x) >= MOTION_UNWRITTEN_MIN) {
    let q = vec4<f32>(vec2<f32>(nearTexel), nearDepth, 1.0);
    let w = dot(v.reprojW, q);
    inFront = w > 0.0;
    if (inFront) {
      let nearUv = (vec2<f32>(nearTexel) + v.misc.yz) * invInSize;
      let wasUv = vec2<f32>(dot(v.reprojU, q), dot(v.reprojV, q)) / w;
      motion = nearUv - wasUv;
    } else {
      motion = vec2<f32>(0.0);
    }
  }
  let prevUv = uv - motion;
  let onScreen = inFront && all(prevUv >= vec2<f32>(0.0)) && all(prevUv <= vec2<f32>(1.0));
  let distPx = length(motion * outSize);
  let moving = clamp(distPx, 0.0, 1.0);

  // 3. History: 1 direct texel load when still; 1 bilinear fetch on smooth regions
  //    (`!isEdge`); 5-tap Catmull-Rom on moving high-contrast edges (`isEdge`).
  let wMax = max(mix(params.tune.y, params.mode.w, moving) - 1.0, 1.0);
  var h = vec4<f32>(0.0);
  var weight = 0.0;
  if (onScreen && params.mode.x < 0.5) {
    if (distPx < 0.01) {
      h = textureLoad(historyTex, vec2<i32>(v.pos.xy), 0);
    } else if (isEdge) {
      h = sampleHistory(prevUv, outSize, invOut, 0.5 + 0.2 * params.tune.x);
    } else {
      h = textureSampleLevel(historyTex, linearClamp, prevUv, 0.0);
    }
    weight = min(clamp(h.a, 0.0, 1.0) * wStore, wMax);
  }

  // 4. Clamp history to the variance box (pure Salvi variance clip on the 5-tap full-3x3
  //    footprint; 2 px away from bright highlights all 5 taps are identical so sigma = 0).
  let width = mix(params.tune.z, params.tune.w, moving);
  let boxLo = mean - sigma * width;
  let boxHi = mean + sigma * width;
  let hist = clamp(toWork(h.rgb, expNow, expKnee), boxLo, boxHi);

  // 5. Blend. On smooth regions (`!isEdge`) `soft == c0`, so skip the extra `sceneColor`
  //    bilinear fetch and `toWork` divide completely.
  let texelCentre = vec2<f32>(texel) + 0.5;
  let dist = (texelCentre - inPos) * v.jitterScale.zw;
  let sampleW = sampleWeight(dist, params.mode.z);
  let alphaSample = sampleW / max(weight + sampleW, 1e-6);
  let alpha = max(alphaSample, moving * v.misc.x);
  var result = mix(hist, c0, alpha);
  let trust = clamp(weight, 0.0, 1.0);
  let fromSample = alphaSample * trust;
  if (isEdge && alpha - fromSample > 0.001) {
    let soft = toWork(textureSampleLevel(sceneColor, linearClamp, inPos * invInSize, 0.0).rgb, expNow, expKnee);
    result = hist * (1.0 - alpha) + c0 * fromSample + soft * (alpha - fromSample);
  }
  let newWeight = min(weight + sampleW, wMax);
  return vec4<f32>(fromWork(result, invExp), newWeight * invWStore);
}

// `taa: false`: a plain bilinear upscale of this frame, no history. Alpha 0 says "nothing
// accumulated", so switching anti-aliasing on later starts from a clean history.
@fragment
fn fsUpscale(v: VsOut) -> @location(0) vec4<f32> {
  let uv = v.pos.xy * params.outSize.zw;
  let inPos = uv * params.inSize.xy + v.jitterScale.xy;
  let c = textureSampleLevel(sceneColor, linearClamp, inPos * params.inSize.zw, 0.0).rgb;
  return vec4<f32>(sane(c), 0.0);
}
