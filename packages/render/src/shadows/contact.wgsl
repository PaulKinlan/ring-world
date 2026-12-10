// Screen-space contact shadow compute shader (`contact.ts`).
// Prepended with `FRAME_UNIFORMS_WGSL` and `DEPTH_RECONSTRUCT_WGSL`.
// Reads internal reversed-Z `depth32float` and `normalRoughness` (`rgba8unorm`, octahedral
// local normal in `.rg`), marches 12 short world-space steps towards `frame.sunDir.xyz`,
// and writes visibility `[0, 1]` to `.r` of an `rgba8unorm` target bound by `ShadowResources`.

override CS_HAS_NR: bool = true;
override CS_SAME_DIMS: bool = false;
override CS_REDUCED_MOTION: bool = false;
alias hf = f32;
alias hvec2 = vec2<f32>;

const CONTACT_STEPS: i32 = 12;
const CONTACT_FADE_START_M: f32 = 30.0;
const CONTACT_FADE_END_M: f32 = 45.0;
const CONTACT_MIN_MARCH_M: f32 = 0.6;
const CONTACT_MAX_MARCH_M: f32 = 1.8;
const CONTACT_MARCH_DIST_SCALE: f32 = 0.12;

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var depthTex: texture_depth_2d;
@group(0) @binding(2) var normalRoughnessTex: texture_2d<f32>;
@group(0) @binding(3) var outContact: texture_storage_2d<rgba8unorm, write>;

// Interleaved gradient noise in [0, 1) keyed by pixel coordinates and frame index.
fn contactIgn(px: vec2<f32>, frameIdx: f32) -> f32 {
  let q = px + (frameIdx % 64.0) * 5.588238;
  return fract(52.9829189 * fract(0.06711056 * q.x + 0.00583715 * q.y));
}

fn octUnnormContact(e: vec2<f32>) -> vec3<f32> {
  var v = vec3<f32>(e.x, e.y, 1.0 - abs(e.x) - abs(e.y));
  if (v.z < 0.0) {
    let sx = select(-1.0, 1.0, v.x >= 0.0);
    let sy = select(-1.0, 1.0, v.y >= 0.0);
    v = vec3<f32>((1.0 - abs(v.y)) * sx, (1.0 - abs(v.x)) * sy, v.z);
  }
  return v;
}

fn octDecodeContact(e: vec2<f32>) -> vec3<f32> {
  let v = octUnnormContact(e);
  let len2 = dot(v, v);
  return select(vec3<f32>(0.0, 0.0, 1.0), v * inverseSqrt(max(len2, 1e-8)), len2 > 1e-8);
}

const CONTACT_FOLIAGE_CASTER_WEIGHT: f32 = 0.55;
const CONTACT_FOLIAGE_SELF_WEIGHT: f32 = 0.30;

// General fallback hit test (handles non-standard projection matrices or out-of-bounds rays).
fn contactStepCandidate(
  tFrac: f32,
  suv: vec2<f32>,
  rayRevZ: f32,
  coord: vec2<i32>,
  sceneDepth: f32,
  fNrDims: vec2<f32>,
  maxNrCoord: vec2<i32>,
  minDepthBias: f32,
  thickness: f32,
  distFade: hf,
  hasNr: bool,
  receiverIsFoliage: bool,
  occ: hf,
) -> hf {
  // Reversed-Z: skip when ray is in front of scene, then compare linear depth difference
  // algebraically (`near/rayRevZ - near/sceneDepth`) without per-step divisions.
  if (sceneDepth <= 0.0 || rayRevZ <= 0.0 || rayRevZ >= sceneDepth) {
    return occ;
  }
  let diffMul = REVERSED_Z_NEAR_M * (sceneDepth - rayRevZ);
  let denom = rayRevZ * sceneDepth;
  if (diffMul <= minDepthBias * denom || diffMul >= thickness * denom) {
    return occ;
  }
  let t16 = hf(tFrac);
  let rayFade = select(hf(1.0), hf(1.0) - smoothstep(hf(0.85), hf(1.0), t16), t16 > hf(0.85));
  var candidate = rayFade * distFade;
  if (candidate <= occ) {
    return occ;
  }
  let dEdge = hvec2(abs(suv - 0.5));
  let edge = max(dEdge.x, dEdge.y) * hf(2.0);
  if (edge > hf(0.85)) {
    candidate = candidate * (hf(1.0) - smoothstep(hf(0.85), hf(1.0), edge));
    if (candidate <= occ) {
      return occ;
    }
  }
  var casterWeight = hf(1.0);
  if (hasNr) {
    var hitNrCoord = coord;
    if (!CS_SAME_DIMS) {
      hitNrCoord = min(vec2<i32>(floor(suv * fNrDims)), maxNrCoord);
    }
    let hitFlags = u32(round(hf(textureLoad(normalRoughnessTex, hitNrCoord, 0).a) * hf(255.0)));
    if ((hitFlags & 2u) != 0u) {
      // Thin grass blades and leaves transmit diffuse light; soften umbra and self-shadowing.
      casterWeight = select(hf(CONTACT_FOLIAGE_CASTER_WEIGHT), hf(CONTACT_FOLIAGE_SELF_WEIGHT), receiverIsFoliage);
    }
  }
  return max(occ, candidate * casterWeight);
}

// Resolves edge fade and foliage caster weighting ONLY after a reversed-Z depth hit,
// recomputing exact UV from `cXY / clipW` so pixel coords do not occupy live VGPRs
// across the parallel `depthTex` loads on Apple Metal 3.
fn contactResolveHit(
  rayFade: hf,
  cXY: vec2<f32>,
  invFDims: vec2<f32>,
  clipW: f32,
  coord: vec2<i32>,
  fNrDims: vec2<f32>,
  maxNrCoord: vec2<i32>,
  distFade: hf,
  hasNr: bool,
  receiverIsFoliage: bool,
  occ: hf,
) -> hf {
  var candidate = rayFade * distFade;
  if (candidate <= occ) {
    return occ;
  }
  let suv = (cXY * (1.0 / clipW)) * invFDims;
  let dEdge = hvec2(abs(suv - 0.5));
  let edge = max(dEdge.x, dEdge.y) * hf(2.0);
  if (edge > hf(0.85)) {
    candidate = candidate * (hf(1.0) - smoothstep(hf(0.85), hf(1.0), edge));
    if (candidate <= occ) {
      return occ;
    }
  }
  var casterWeight = hf(1.0);
  if (hasNr) {
    var hitNrCoord = coord;
    if (!CS_SAME_DIMS) {
      hitNrCoord = min(vec2<i32>(floor(suv * fNrDims)), maxNrCoord);
    }
    let hitFlags = u32(round(hf(textureLoad(normalRoughnessTex, hitNrCoord, 0).a) * hf(255.0)));
    if ((hitFlags & 2u) != 0u) {
      casterWeight = select(hf(CONTACT_FOLIAGE_CASTER_WEIGHT), hf(CONTACT_FOLIAGE_SELF_WEIGHT), receiverIsFoliage);
    }
  }
  return max(occ, candidate * casterWeight);
}

// Pair 0 (steps 0..1): step 0 clamps `t0 >= 0.02`, step 1 uses `pBase + pStep`. Both steps
// satisfy `tFrac <= (1 + 0.98) / 12 < 0.85`, so `rayFade` is identically `1.0`.
fn contactEvalPairFirst(
  p0: vec3<f32>,
  pd: vec3<f32>,
  pBase: vec3<f32>,
  pStep: vec3<f32>,
  t0: f32,
  invFDims: vec2<f32>,
  maxCoord: vec2<i32>,
  fNrDims: vec2<f32>,
  maxNrCoord: vec2<i32>,
  minDepthBias: f32,
  thickness: f32,
  distFade: hf,
  stopThresh: hf,
  hasNr: bool,
  receiverIsFoliage: bool,
  occIn: hf,
) -> hf {
  let c0 = p0 + pd * t0;
  let w0 = c0.z;
  let coord0 = min(vec2<i32>(c0.xy * (1.0 / w0)), maxCoord);

  let c1 = pBase + pStep;
  let w1 = c1.z;
  let coord1 = min(vec2<i32>(c1.xy * (1.0 / w1)), maxCoord);

  let sd0 = textureLoad(depthTex, coord0, 0);
  let sd1 = textureLoad(depthTex, coord1, 0);

  var occ = occIn;
  let d0 = w0 * sd0 - REVERSED_Z_NEAR_M;
  if (d0 > minDepthBias * sd0 && d0 < thickness * sd0) {
    occ = contactResolveHit(
      hf(1.0), p0.xy + pd.xy * t0, invFDims, w0, coord0,
      fNrDims, maxNrCoord, distFade, hasNr, receiverIsFoliage, occ,
    );
  }
  if (occ < stopThresh) {
    let d1 = w1 * sd1 - REVERSED_Z_NEAR_M;
    if (d1 > minDepthBias * sd1 && d1 < thickness * sd1) {
      occ = contactResolveHit(
        hf(1.0), pBase.xy + pStep.xy, invFDims, w1, coord1,
        fNrDims, maxNrCoord, distFade, hasNr, receiverIsFoliage, occ,
      );
    }
  }
  return occ;
}

// Pairs 1..4 (steps 2..9): `tFrac <= (9 + 0.98) / 12 = 0.8317 < 0.85`, so `rayFade` is
// identically `1.0`. Uses exact reversed-Z hit test `w * sceneDepth - near` in `(bias, thick) * sceneDepth`.
fn contactEvalPairEarly(
  pBase: vec3<f32>,
  pStep: vec3<f32>,
  k0: f32,
  k1: f32,
  invFDims: vec2<f32>,
  maxCoord: vec2<i32>,
  fNrDims: vec2<f32>,
  maxNrCoord: vec2<i32>,
  minDepthBias: f32,
  thickness: f32,
  distFade: hf,
  stopThresh: hf,
  hasNr: bool,
  receiverIsFoliage: bool,
  occIn: hf,
) -> hf {
  let c0 = pBase + pStep * k0;
  let w0 = c0.z;
  let coord0 = min(vec2<i32>(c0.xy * (1.0 / w0)), maxCoord);

  let c1 = pBase + pStep * k1;
  let w1 = c1.z;
  let coord1 = min(vec2<i32>(c1.xy * (1.0 / w1)), maxCoord);

  let sd0 = textureLoad(depthTex, coord0, 0);
  let sd1 = textureLoad(depthTex, coord1, 0);

  var occ = occIn;
  let d0 = w0 * sd0 - REVERSED_Z_NEAR_M;
  if (d0 > minDepthBias * sd0 && d0 < thickness * sd0) {
    occ = contactResolveHit(
      hf(1.0), pBase.xy + pStep.xy * k0, invFDims, w0, coord0,
      fNrDims, maxNrCoord, distFade, hasNr, receiverIsFoliage, occ,
    );
  }
  if (occ < stopThresh) {
    let d1 = w1 * sd1 - REVERSED_Z_NEAR_M;
    if (d1 > minDepthBias * sd1 && d1 < thickness * sd1) {
      occ = contactResolveHit(
        hf(1.0), pBase.xy + pStep.xy * k1, invFDims, w1, coord1,
        fNrDims, maxNrCoord, distFade, hasNr, receiverIsFoliage, occ,
      );
    }
  }
  return occ;
}

// Pair 5 (steps 10..11): only steps where `tFrac` can exceed `0.85` and apply `rayFade`.
fn contactEvalPairTail(
  pBase: vec3<f32>,
  pStep: vec3<f32>,
  jitter: f32,
  invSteps: f32,
  invFDims: vec2<f32>,
  maxCoord: vec2<i32>,
  fNrDims: vec2<f32>,
  maxNrCoord: vec2<i32>,
  minDepthBias: f32,
  thickness: f32,
  distFade: hf,
  stopThresh: hf,
  hasNr: bool,
  receiverIsFoliage: bool,
  occIn: hf,
) -> hf {
  let c0 = pBase + pStep * 10.0;
  let w0 = c0.z;
  let coord0 = min(vec2<i32>(c0.xy * (1.0 / w0)), maxCoord);

  let c1 = pBase + pStep * 11.0;
  let w1 = c1.z;
  let coord1 = min(vec2<i32>(c1.xy * (1.0 / w1)), maxCoord);

  let sd0 = textureLoad(depthTex, coord0, 0);
  let sd1 = textureLoad(depthTex, coord1, 0);

  var occ = occIn;
  let d0 = w0 * sd0 - REVERSED_Z_NEAR_M;
  if (d0 > minDepthBias * sd0 && d0 < thickness * sd0) {
    let t10 = hf((10.0 + jitter) * invSteps);
    let rf0 = select(hf(1.0), hf(1.0) - smoothstep(hf(0.85), hf(1.0), t10), t10 > hf(0.85));
    occ = contactResolveHit(
      rf0, pBase.xy + pStep.xy * 10.0, invFDims, w0, coord0,
      fNrDims, maxNrCoord, distFade, hasNr, receiverIsFoliage, occ,
    );
  }
  if (occ < stopThresh) {
    let d1 = w1 * sd1 - REVERSED_Z_NEAR_M;
    if (d1 > minDepthBias * sd1 && d1 < thickness * sd1) {
      let t11 = hf((11.0 + jitter) * invSteps);
      let rf1 = hf(1.0) - smoothstep(hf(0.85), hf(1.0), t11);
      occ = contactResolveHit(
        rf1, pBase.xy + pStep.xy * 11.0, invFDims, w1, coord1,
        fNrDims, maxNrCoord, distFade, hasNr, receiverIsFoliage, occ,
      );
    }
  }
  return occ;
}

fn traceContactShadow(
  uv: vec2<f32>,
  invOutDims: vec2<f32>,
  pxCoord: vec2<f32>,
  depth: f32,
  normal: vec3<f32>,
  depthDims: vec2<i32>,
  nrDims: vec2<i32>,
  hasNr: bool,
  receiverIsFoliage: bool,
) -> f32 {
  let sun = frame.sunDir.xyz;
  let ndc0 = vec2<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0);
  let pos = unprojectReversedZ(ndc0, depth, frame.invViewProj);
  let dist2 = dot(pos, pos);
  if (dist2 >= CONTACT_FADE_END_M * CONTACT_FADE_END_M) {
    return 1.0;
  }
  let dist = sqrt(dist2);
  let jitterFrame = select(frame.time.z, 0.0, CS_REDUCED_MOTION);
  let jitter = clamp(contactIgn(pxCoord, jitterFrame), 0.02, 0.98);

  let marchLen = clamp(dist * CONTACT_MARCH_DIST_SCALE, CONTACT_MIN_MARCH_M, CONTACT_MAX_MARCH_M);
  let normalBias = max(0.015, dist * (1.0 / max(1.0, f32(depthDims.y))) * 1.5);
  let thickness = max(0.25, marchLen * 0.55);
  let minDepthBias = max(0.012, dist * 0.002);
  let start = pos + normal * normalBias;
  let distFade = hf(1.0 - smoothstep(CONTACT_FADE_START_M, CONTACT_FADE_END_M, dist));

  let maxCoord = depthDims - vec2<i32>(1);
  let fDims = vec2<f32>(depthDims);
  let invFDims = select(1.0 / fDims, invOutDims, CS_SAME_DIMS);
  // Project ray start and hoist uniform `viewProj * vec4(sun, 0)` before scaling by `marchLen`.
  let clipStart = frame.viewProj * vec4<f32>(start, 1.0);
  let clipSun = frame.viewProj * vec4<f32>(sun, 0.0);
  let sdSun = vec4<f32>(
    clipSun.xy * vec2<f32>(0.5, -0.5) + 0.5 * clipSun.w,
    clipSun.z,
    clipSun.w,
  );
  let s0 = vec4<f32>(
    clipStart.xy * vec2<f32>(0.5, -0.5) + 0.5 * clipStart.w,
    clipStart.z,
    clipStart.w,
  );
  let sd = vec4<f32>(sdSun * marchLen);
  let midDist = dist >= 18.0;
  let invSteps = select(1.0 / f32(CONTACT_STEPS), 1.0 / 8.0, midDist);
  let fNrDims = select(vec2<f32>(1.0), vec2<f32>(nrDims), hasNr && !CS_SAME_DIMS);
  let maxNrCoord = select(vec2<i32>(0), nrDims - vec2<i32>(1), hasNr && !CS_SAME_DIMS);
  // Convexity in homogeneous clip space: when both endpoints have positive w inside (0, w)^2,
  // every interpolated sample t in [0.02, 1] stays inside (0, 1)^2, so the fast path omits
  // per-step clip.w and screen-bounds branches. Standard infinite reversed-Z (`viewProjection`)
  // has `s0.z == REVERSED_Z_NEAR_M` and `sd.z == 0`, collapsing the hit check to `w * d - near`.
  let s1 = s0 + sd;
  let bothInBounds =
    s0.w > 1e-5 && s1.w > 1e-5 &&
    all(s0.xy > vec2<f32>(0.0)) && all(s0.xy < vec2<f32>(s0.w)) &&
    all(s1.xy > vec2<f32>(0.0)) && all(s1.xy < vec2<f32>(s1.w));
  let stdRevZ = abs(s0.z - REVERSED_Z_NEAR_M) < 1e-6 && abs(sd.z) < 1e-6;
  let stopThresh = distFade - hf(0.0019);
  var occ = hf(0.0);
  if (bothInBounds && stdRevZ) {
    // Fold `fDims` into homogeneous pixel coords (`p0`, `pd`) and precompute uniform step
    // vector (`pStep`) so each tap drops `* fDims`, `floor()`, `clip.z`, and live `px` VGPRs.
    let p0 = vec3<f32>(s0.xy * fDims, s0.w);
    let pd = vec3<f32>(sd.xy * fDims, sd.w);
    let pStep = pd * invSteps;
    let pBase = p0 + pStep * jitter;
    let t0 = max(jitter * invSteps, 0.02);
    loop {
      occ = contactEvalPairFirst(
        p0, pd, pBase, pStep, t0, invFDims, maxCoord, fNrDims, maxNrCoord,
        minDepthBias, thickness, distFade, stopThresh, hasNr, receiverIsFoliage, occ,
      );
      if (occ >= stopThresh) { break; }
      occ = contactEvalPairEarly(
        pBase, pStep, 2.0, 3.0, invFDims, maxCoord, fNrDims, maxNrCoord,
        minDepthBias, thickness, distFade, stopThresh, hasNr, receiverIsFoliage, occ,
      );
      if (occ >= stopThresh) { break; }
      occ = contactEvalPairEarly(
        pBase, pStep, 4.0, 5.0, invFDims, maxCoord, fNrDims, maxNrCoord,
        minDepthBias, thickness, distFade, stopThresh, hasNr, receiverIsFoliage, occ,
      );
      if (occ >= stopThresh) { break; }
      occ = contactEvalPairEarly(
        pBase, pStep, 6.0, 7.0, invFDims, maxCoord, fNrDims, maxNrCoord,
        minDepthBias, thickness, distFade, stopThresh, hasNr, receiverIsFoliage, occ,
      );
      if (occ >= stopThresh || midDist) { break; }
      occ = contactEvalPairEarly(
        pBase, pStep, 8.0, 9.0, invFDims, maxCoord, fNrDims, maxNrCoord,
        minDepthBias, thickness, distFade, stopThresh, hasNr, receiverIsFoliage, occ,
      );
      if (occ >= stopThresh) { break; }
      occ = contactEvalPairTail(
        pBase, pStep, jitter, invSteps, invFDims, maxCoord, fNrDims, maxNrCoord,
        minDepthBias, thickness, distFade, stopThresh, hasNr, receiverIsFoliage, occ,
      );
      break;
    }
  } else {
    let steps = select(CONTACT_STEPS, 8, midDist);
    for (var i = 0; i < steps; i++) {
      let tFrac = clamp((f32(i) + jitter) * invSteps, 0.02, 1.0);
      let clip = s0 + sd * tFrac;
      if (clip.w <= 1e-5) {
        break;
      }
      let invW = 1.0 / clip.w;
      let suv = clip.xy * invW;
      if (suv.x <= 0.0 || suv.x >= 1.0 || suv.y <= 0.0 || suv.y >= 1.0) {
        break;
      }
      let coord = clamp(vec2<i32>(floor(suv * fDims)), vec2<i32>(0), maxCoord);
      let sceneDepth = textureLoad(depthTex, coord, 0);
      occ = contactStepCandidate(
        tFrac, suv, clip.z * invW, coord, sceneDepth,
        fNrDims, maxNrCoord, minDepthBias, thickness, distFade,
        hasNr, receiverIsFoliage, occ,
      );
      if (occ >= stopThresh) {
        break;
      }
    }
  }
  let vis = f32(hf(1.0) - occ);
  return select(1.0, clamp(vis, 0.0, 1.0), vis >= 0.0);
}

// 8x32 workgroup (256 threads = 8 Apple SIMD32 groups) improves Metal 3 latency hiding.
@compute @workgroup_size(8, 32)
fn csContact(@builtin(global_invocation_id) id: vec3<u32>) {
  let outDims = textureDimensions(outContact);
  if (id.x >= outDims.x || id.y >= outDims.y) {
    return;
  }
  if (!(frame.sunDir.z > 0.0) || !(frame.sunDir.w > 0.0)) {
    textureStore(outContact, vec2<i32>(id.xy), vec4<f32>(1.0, 0.0, 0.0, 1.0));
    return;
  }
  let depthDims = vec2<i32>(textureDimensions(depthTex));
  if (depthDims.x <= 0 || depthDims.y <= 0) {
    textureStore(outContact, vec2<i32>(id.xy), vec4<f32>(1.0, 0.0, 0.0, 1.0));
    return;
  }
  var coord = vec2<i32>(id.xy);
  var uv = vec2<f32>(0.0);
  var invOutDims = vec2<f32>(0.0);
  if (!CS_SAME_DIMS) {
    invOutDims = 1.0 / vec2<f32>(outDims);
    uv = (vec2<f32>(id.xy) + 0.5) * invOutDims;
    coord = clamp(vec2<i32>(floor(uv * vec2<f32>(depthDims))), vec2<i32>(0), depthDims - vec2<i32>(1));
  }
  let depth = textureLoad(depthTex, coord, 0);
  // Early-out sky and pixels beyond CONTACT_FADE_END_M without division (`near / depth >= 45`).
  if (!(depth * CONTACT_FADE_END_M > REVERSED_Z_NEAR_M)) {
    textureStore(outContact, vec2<i32>(id.xy), vec4<f32>(1.0, 0.0, 0.0, 1.0));
    return;
  }
  let nrDims = vec2<i32>(textureDimensions(normalRoughnessTex));
  let hasNr = CS_HAS_NR && nrDims.x > 1 && nrDims.y > 1;
  var normal = vec3<f32>(0.0, 0.0, 1.0);
  var receiverIsFoliage = false;
  if (hasNr) {
    var nrCoord = vec2<i32>(id.xy);
    if (!CS_SAME_DIMS) {
      nrCoord = clamp(vec2<i32>(floor(uv * vec2<f32>(nrDims))), vec2<i32>(0), nrDims - vec2<i32>(1));
    }
    let nr = textureLoad(normalRoughnessTex, nrCoord, 0);
    let rawN = octUnnormContact(nr.rg * 2.0 - 1.0);
    let len2 = dot(rawN, rawN);
    if (len2 > 1e-8 && !(dot(rawN, frame.sunDir.xyz) > 0.0)) {
      textureStore(outContact, vec2<i32>(id.xy), vec4<f32>(1.0, 0.0, 0.0, 1.0));
      return;
    }
    normal = select(vec3<f32>(0.0, 0.0, 1.0), rawN * inverseSqrt(max(len2, 1e-8)), len2 > 1e-8);
    receiverIsFoliage = (u32(round(hf(nr.a) * hf(255.0))) & 2u) != 0u;
  }
  if (CS_SAME_DIMS) {
    invOutDims = 1.0 / vec2<f32>(outDims);
    uv = (vec2<f32>(id.xy) + 0.5) * invOutDims;
  }
  let vis = traceContactShadow(
    uv, invOutDims, vec2<f32>(id.xy), depth, normal, depthDims, nrDims, hasNr, receiverIsFoliage,
  );
  textureStore(outContact, vec2<i32>(id.xy), vec4<f32>(vis, 0.0, 0.0, 1.0));
}
