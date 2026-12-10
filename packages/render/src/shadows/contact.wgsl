// Screen-space contact shadow compute shader (`contact.ts`).
// Prepended with `FRAME_UNIFORMS_WGSL` and `DEPTH_RECONSTRUCT_WGSL`.
// Reads internal reversed-Z `depth32float` and `normalRoughness` (`rgba8unorm`, octahedral
// local normal in `.rg`), marches 12 short world-space steps towards `frame.sunDir.xyz`,
// and writes visibility `[0, 1]` to `.r` of an `rgba8unorm` target bound by `ShadowResources`.

override CS_HAS_NR: bool = true;
override CS_SAME_DIMS: bool = false;
override CS_REDUCED_MOTION: bool = false;
alias hf = f32;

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

// Evaluates a single depth-buffer tap and returns updated occlusion in `hf`.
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
  let edge = hf(max(abs(suv.x - 0.5), abs(suv.y - 0.5)) * 2.0);
  let edgeFade = select(hf(1.0), hf(1.0) - smoothstep(hf(0.85), hf(1.0), edge), edge > hf(0.85));
  let candidate = rayFade * edgeFade * distFade;
  if (candidate <= occ) {
    return occ;
  }
  var casterWeight = hf(1.0);
  if (hasNr) {
    var hitNrCoord = coord;
    if (!CS_SAME_DIMS) {
      hitNrCoord = min(vec2<i32>(floor(suv * fNrDims)), maxNrCoord);
    }
    let hitFlags = u32(round(textureLoad(normalRoughnessTex, hitNrCoord, 0).a * 255.0));
    if ((hitFlags & 2u) != 0u) {
      // Thin grass blades and leaves transmit diffuse light; soften umbra and self-shadowing.
      casterWeight = select(hf(CONTACT_FOLIAGE_CASTER_WEIGHT), hf(CONTACT_FOLIAGE_SELF_WEIGHT), receiverIsFoliage);
    }
  }
  return max(occ, candidate * casterWeight);
}

// Issues two `depthTex` loads back-to-back before evaluating hits so Metal 3 overlaps latency.
fn contactEvalPair(
  s0: vec4<f32>,
  sd: vec4<f32>,
  tFrac0: f32,
  tFrac1: f32,
  fDims: vec2<f32>,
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
  let clip0 = s0 + sd * tFrac0;
  let invW0 = 1.0 / clip0.w;
  let suv0 = clip0.xy * invW0;
  let coord0 = min(vec2<i32>(floor(suv0 * fDims)), maxCoord);

  let clip1 = s0 + sd * tFrac1;
  let invW1 = 1.0 / clip1.w;
  let suv1 = clip1.xy * invW1;
  let coord1 = min(vec2<i32>(floor(suv1 * fDims)), maxCoord);

  let sceneDepth0 = textureLoad(depthTex, coord0, 0);
  let sceneDepth1 = textureLoad(depthTex, coord1, 0);

  var occ = contactStepCandidate(
    tFrac0, suv0, clip0.z * invW0, coord0, sceneDepth0,
    fNrDims, maxNrCoord, minDepthBias, thickness, distFade,
    hasNr, receiverIsFoliage, occIn,
  );
  if (occ < stopThresh) {
    occ = contactStepCandidate(
      tFrac1, suv1, clip1.z * invW1, coord1, sceneDepth1,
      fNrDims, maxNrCoord, minDepthBias, thickness, distFade,
      hasNr, receiverIsFoliage, occ,
    );
  }
  return occ;
}

fn traceContactShadow(
  uv: vec2<f32>,
  depth: f32,
  normal: vec3<f32>,
  depthDims: vec2<i32>,
  nrDims: vec2<i32>,
  receiverIsFoliage: bool,
  jitter: f32,
) -> f32 {
  let sun = frame.sunDir.xyz;
  if (depth <= 0.0 || sun.z <= 0.0 || frame.sunDir.w <= 0.0 || depthDims.x <= 0 || depthDims.y <= 0) {
    return 1.0;
  }
  if (dot(normal, sun) <= 0.0) {
    return 1.0;
  }

  let ndc0 = vec2<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0);
  let pos = unprojectReversedZ(ndc0, depth, frame.invViewProj);
  let dist2 = dot(pos, pos);
  if (dist2 >= CONTACT_FADE_END_M * CONTACT_FADE_END_M) {
    return 1.0;
  }
  let dist = sqrt(dist2);

  let marchLen = clamp(dist * CONTACT_MARCH_DIST_SCALE, CONTACT_MIN_MARCH_M, CONTACT_MAX_MARCH_M);
  let normalBias = max(0.015, dist * (1.0 / max(1.0, f32(depthDims.y))) * 1.5);
  let thickness = max(0.25, marchLen * 0.55);
  let minDepthBias = max(0.012, dist * 0.002);
  let start = pos + normal * normalBias;
  let distFade = hf(1.0 - smoothstep(CONTACT_FADE_START_M, CONTACT_FADE_END_M, dist));

  let maxCoord = depthDims - vec2<i32>(1);
  let fDims = vec2<f32>(depthDims);
  // Project ray endpoints once and fold viewport UV scale/bias into homogeneous coords
  // so each step avoids repeating `* vec2(0.5, -0.5) + 0.5`.
  let clipStart = frame.viewProj * vec4<f32>(start, 1.0);
  let clipDelta = frame.viewProj * vec4<f32>(sun * marchLen, 0.0);
  let s0 = vec4<f32>(
    clipStart.xy * vec2<f32>(0.5, -0.5) + 0.5 * clipStart.w,
    clipStart.z,
    clipStart.w,
  );
  let sd = vec4<f32>(
    clipDelta.xy * vec2<f32>(0.5, -0.5) + 0.5 * clipDelta.w,
    clipDelta.z,
    clipDelta.w,
  );
  let invSteps = 1.0 / f32(CONTACT_STEPS);
  let hasNr = CS_HAS_NR && nrDims.x > 1 && nrDims.y > 1;
  let fNrDims = select(vec2<f32>(1.0), vec2<f32>(nrDims), hasNr && !CS_SAME_DIMS);
  let maxNrCoord = select(vec2<i32>(0), nrDims - vec2<i32>(1), hasNr && !CS_SAME_DIMS);
  // Convexity in homogeneous clip space: when both endpoints have positive w inside (0, w)^2,
  // every interpolated sample t in [0.02, 1] stays inside (0, 1)^2, so the fast loop omits
  // per-step clip.w and screen-bounds branches.
  let s1 = s0 + sd;
  let bothInBounds =
    s0.w > 1e-5 && s1.w > 1e-5 &&
    all(s0.xy > vec2<f32>(0.0)) && all(s0.xy < vec2<f32>(s0.w)) &&
    all(s1.xy > vec2<f32>(0.0)) && all(s1.xy < vec2<f32>(s1.w));
  let stopThresh = distFade - hf(0.0019);
  var occ = hf(0.0);
  if (bothInBounds) {
    // Unroll 12 steps into 6 pairs of parallel `textureLoad(depthTex)` taps (measured ~16-17%
    // faster on Apple Metal 3 than a serial loop or stride-2 for-loop).
    loop {
      occ = contactEvalPair(
        s0, sd, max(jitter * invSteps, 0.02), (1.0 + jitter) * invSteps,
        fDims, maxCoord, fNrDims, maxNrCoord, minDepthBias, thickness, distFade, stopThresh,
        hasNr, receiverIsFoliage, occ,
      );
      if (occ >= stopThresh) { break; }
      occ = contactEvalPair(
        s0, sd, (2.0 + jitter) * invSteps, (3.0 + jitter) * invSteps,
        fDims, maxCoord, fNrDims, maxNrCoord, minDepthBias, thickness, distFade, stopThresh,
        hasNr, receiverIsFoliage, occ,
      );
      if (occ >= stopThresh) { break; }
      occ = contactEvalPair(
        s0, sd, (4.0 + jitter) * invSteps, (5.0 + jitter) * invSteps,
        fDims, maxCoord, fNrDims, maxNrCoord, minDepthBias, thickness, distFade, stopThresh,
        hasNr, receiverIsFoliage, occ,
      );
      if (occ >= stopThresh) { break; }
      occ = contactEvalPair(
        s0, sd, (6.0 + jitter) * invSteps, (7.0 + jitter) * invSteps,
        fDims, maxCoord, fNrDims, maxNrCoord, minDepthBias, thickness, distFade, stopThresh,
        hasNr, receiverIsFoliage, occ,
      );
      if (occ >= stopThresh) { break; }
      occ = contactEvalPair(
        s0, sd, (8.0 + jitter) * invSteps, (9.0 + jitter) * invSteps,
        fDims, maxCoord, fNrDims, maxNrCoord, minDepthBias, thickness, distFade, stopThresh,
        hasNr, receiverIsFoliage, occ,
      );
      if (occ >= stopThresh) { break; }
      occ = contactEvalPair(
        s0, sd, (10.0 + jitter) * invSteps, (11.0 + jitter) * invSteps,
        fDims, maxCoord, fNrDims, maxNrCoord, minDepthBias, thickness, distFade, stopThresh,
        hasNr, receiverIsFoliage, occ,
      );
      break;
    }
  } else {
    for (var i = 0; i < CONTACT_STEPS; i++) {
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
  return f32(hf(1.0) - occ);
}

@compute @workgroup_size(16, 16)
fn csContact(@builtin(global_invocation_id) id: vec3<u32>) {
  let outDims = textureDimensions(outContact);
  if (id.x >= outDims.x || id.y >= outDims.y) {
    return;
  }
  if (frame.sunDir.z <= 0.0 || frame.sunDir.w <= 0.0) {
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
  if (!CS_SAME_DIMS) {
    uv = (vec2<f32>(id.xy) + 0.5) / vec2<f32>(outDims);
    coord = clamp(vec2<i32>(floor(uv * vec2<f32>(depthDims))), vec2<i32>(0), depthDims - vec2<i32>(1));
  }
  let depth = textureLoad(depthTex, coord, 0);
  // Early-out sky and pixels beyond CONTACT_FADE_END_M without division (`near / depth >= 45`).
  if (!(depth * CONTACT_FADE_END_M > REVERSED_Z_NEAR_M)) {
    textureStore(outContact, vec2<i32>(id.xy), vec4<f32>(1.0, 0.0, 0.0, 1.0));
    return;
  }
  let nrDims = vec2<i32>(textureDimensions(normalRoughnessTex));
  var normal = vec3<f32>(0.0, 0.0, 1.0);
  var receiverIsFoliage = false;
  if (CS_HAS_NR && nrDims.x > 1 && nrDims.y > 1) {
    var nrCoord = vec2<i32>(id.xy);
    if (!CS_SAME_DIMS) {
      nrCoord = clamp(vec2<i32>(floor(uv * vec2<f32>(nrDims))), vec2<i32>(0), nrDims - vec2<i32>(1));
    }
    let nr = textureLoad(normalRoughnessTex, nrCoord, 0);
    let rawN = octUnnormContact(nr.rg * 2.0 - 1.0);
    let len2 = dot(rawN, rawN);
    if (len2 > 1e-8 && dot(rawN, frame.sunDir.xyz) <= 0.0) {
      textureStore(outContact, vec2<i32>(id.xy), vec4<f32>(1.0, 0.0, 0.0, 1.0));
      return;
    }
    normal = select(vec3<f32>(0.0, 0.0, 1.0), rawN * inverseSqrt(max(len2, 1e-8)), len2 > 1e-8);
    receiverIsFoliage = (u32(round(nr.a * 255.0)) & 2u) != 0u;
  } else if (dot(normal, frame.sunDir.xyz) <= 0.0) {
    textureStore(outContact, vec2<i32>(id.xy), vec4<f32>(1.0, 0.0, 0.0, 1.0));
    return;
  }
  if (CS_SAME_DIMS) {
    uv = (vec2<f32>(id.xy) + 0.5) / vec2<f32>(outDims);
  }
  let jitterFrame = select(frame.time.z, 0.0, CS_REDUCED_MOTION);
  let jitter = clamp(contactIgn(vec2<f32>(id.xy), jitterFrame), 0.02, 0.98);
  let vis = traceContactShadow(uv, depth, normal, depthDims, nrDims, receiverIsFoliage, jitter);
  textureStore(outContact, vec2<i32>(id.xy), vec4<f32>(vis, 0.0, 0.0, 1.0));
}
