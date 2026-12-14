// Zero-barrier compute fast path for temporal resolve (order 800), appended after
// resolve.wgsl by pass.ts. Uses 16x4 (2 SIMD32) workgroups with zero workgroup shared
// memory, zero workgroupBarrier() stalls, and a checkerboard 7-tap ('+' cross + 2
// alternating diagonal corners) L1 neighborhood to stay under Metal 3 register/texture pressure.

@group(0) @binding(7) var historyOut: texture_storage_2d<rgba16float, write>;

struct ResolveInput {
  dim: vec2<i32>,
  invSize: vec2<f32>,
  uv: vec2<f32>,
  jitter: vec2<f32>,
  pos: vec2<f32>,
  texel: vec2<i32>,
};

struct ResolveCross {
  centre: hvec3,
  left: hvec3,
  right: hvec3,
  up: hvec3,
  down: hvec3,
};

fn resolveAt(outCoord: vec2<i32>) -> vec4<f32> {
  return resolvePixel(outCoord, resolveInput(outCoord), ResolveCross(), false);
}

fn resolveInput(outCoord: vec2<i32>) -> ResolveInput {
  let outSize = params.outSize.xy;
  let invOutSize = params.outSize.zw;
  var inDim = max(vec2<i32>(i32(outSize.x + 0.5), i32(outSize.y + 0.5)), vec2<i32>(1));
  var inSize = outSize;
  var invInSize = invOutSize;
  if (!(R_USE_SPEC && R_SCALE_ONE)) {
    inDim = max(vec2<i32>(textureDimensions(sceneColor)), vec2<i32>(1));
    inSize = vec2<f32>(inDim);
    invInSize = 1.0 / inSize;
  }
  let uv = (vec2<f32>(outCoord) + 0.5) * invOutSize;
  let jitterPx = vec2<f32>(frame.jitter.x, -frame.jitter.y) * 0.5 * inSize;
  let inPos = select(
    uv * inSize + jitterPx,
    vec2<f32>(outCoord) + 0.5 + jitterPx,
    R_USE_SPEC && R_SCALE_ONE,
  );
  let texel = clamp(vec2<i32>(floor(inPos)), vec2<i32>(0), inDim - vec2<i32>(1));

  return ResolveInput(inDim, invInSize, uv, jitterPx, inPos, texel);
}

fn resolvePixel(outCoord: vec2<i32>, input: ResolveInput, taps: ResolveCross, paired: bool) -> vec4<f32> {
  let outSize = params.outSize.xy;
  let invOutSize = params.outSize.zw;
  let inDim = input.dim;
  let invInSize = input.invSize;
  let uv = input.uv;
  let jitterPx = input.jitter;
  let inPos = input.pos;
  let texel = input.texel;
  let expNow = max(frame.exposure.x, 1e-6);
  let invExp = 1.0 / expNow;
  let expInvKnee = expNow * INV_TONE_KNEE;
  let xm = max(texel.x - 1, 0);
  let xp = min(texel.x + 1, inDim.x - 1);
  let ym = max(texel.y - 1, 0);
  let yp = min(texel.y + 1, inDim.y - 1);
  let pL = vec2<i32>(xm, texel.y);
  let pR = vec2<i32>(xp, texel.y);
  let pU = vec2<i32>(texel.x, ym);
  let pD = vec2<i32>(texel.x, yp);

  // Issue raw sceneColor + sceneDepth + motionTex loads before running toWorkFast ALU
  // so Metal 3 overlaps texture fetch latency with neighborhood conversion and stats.
  // Drop diagonal taps to a 5-tap '+' cross under R_LOW_QUALITY.
  var rawC: vec3<f32>;
  var rawL: vec3<f32>;
  var rawR: vec3<f32>;
  var rawU: vec3<f32>;
  var rawD: vec3<f32>;
  if (!paired) {
    rawC = textureLoad(sceneColor, texel, 0).rgb;
    rawL = textureLoad(sceneColor, pL, 0).rgb;
    rawR = textureLoad(sceneColor, pR, 0).rgb;
    rawU = textureLoad(sceneColor, pU, 0).rgb;
    rawD = textureLoad(sceneColor, pD, 0).rgb;
  }
  var rawD0 = vec3<f32>(0.0);
  var rawD1 = vec3<f32>(0.0);
  if (!R_LOW_QUALITY) {
    let flip = ((outCoord.x ^ outCoord.y) & 1) == 0;
    let pD0 = select(vec2<i32>(xp, ym), vec2<i32>(xm, ym), flip);
    let pD1 = select(vec2<i32>(xm, yp), vec2<i32>(xp, yp), flip);
    rawD0 = textureLoad(sceneColor, pD0, 0).rgb;
    rawD1 = textureLoad(sceneColor, pD1, 0).rgb;
  }

  // Single-instruction hardware 2x2 reversed-Z depth gather around `inPos` (replaces 5
  // `textureLoad(sceneDepth)` calls, cutting depth TMU ops 80% while preserving silhouette
  // motion dilation). WGSL textureGather order: .w=(x0,y0), .z=(x1,y0), .x=(x0,y1), .y=(x1,y1).
  let gBase = clamp(vec2<i32>(floor(inPos - 0.5)), vec2<i32>(0), inDim - vec2<i32>(1));
  let gX1 = min(gBase.x + 1, inDim.x - 1);
  let gY1 = min(gBase.y + 1, inDim.y - 1);
  let dg = textureGather(sceneDepth, depthSampler, (vec2<f32>(gBase) + 1.0) * invInSize);
  var nearDepth = dg.w;
  var nearTexel = gBase;
  if (dg.z > nearDepth) { nearDepth = dg.z; nearTexel = vec2<i32>(gX1, gBase.y); }
  if (dg.x > nearDepth) { nearDepth = dg.x; nearTexel = vec2<i32>(gBase.x, gY1); }
  if (dg.y > nearDepth) { nearDepth = dg.y; nearTexel = vec2<i32>(gX1, gY1); }

  var motion = vec2<f32>(0.0);
  var hasMotion = false;
  if (params.mode.y <= 0.5) {
    if (nearDepth > 0.0) {
      let mDim = max(vec2<i32>(textureDimensions(motionTex)), vec2<i32>(1));
      let mCoord = clamp(nearTexel, vec2<i32>(0), mDim - vec2<i32>(1));
      motion = textureLoad(motionTex, mCoord, 0).xy;
      hasMotion = abs(motion.x) < MOTION_UNWRITTEN_MIN;
    }
  }

  var reactive = 0.0;
  if (R_HAS_REACTIVE) {
    let reactDim = max(vec2<i32>(textureDimensions(reactiveTex)), vec2<i32>(1));
    if (reactDim.x > 1 || reactDim.y > 1) {
      let rCoord = clamp(texel, vec2<i32>(0), reactDim - vec2<i32>(1));
      reactive = textureLoad(reactiveTex, rCoord, 0).r;
    }
  }

  var crossTaps = taps;
  if (!paired) {
    let centre = toWorkFast(rawC, expNow, expInvKnee);
    crossTaps = ResolveCross(
      centre,
      toWorkFast(rawL, expNow, expInvKnee),
      toWorkFast(rawR, expNow, expInvKnee),
      toWorkFast(rawU, expNow, expInvKnee),
      toWorkFast(rawD, expNow, expInvKnee),
    );
  }
  let centre = crossTaps.centre;
  var sum1 = centre;
  var sum2 = centre * centre;
  var lo = centre;
  var hi = centre;
  { let c = crossTaps.left; sum1 += c; sum2 += c * c; lo = min(lo, c); hi = max(hi, c); }
  { let c = crossTaps.right; sum1 += c; sum2 += c * c; lo = min(lo, c); hi = max(hi, c); }
  { let c = crossTaps.up; sum1 += c; sum2 += c * c; lo = min(lo, c); hi = max(hi, c); }
  { let c = crossTaps.down; sum1 += c; sum2 += c * c; lo = min(lo, c); hi = max(hi, c); }
  if (!R_LOW_QUALITY) {
    { let c = toWorkFast(rawD0, expNow, expInvKnee); sum1 += c; sum2 += c * c; lo = min(lo, c); hi = max(hi, c); }
    { let c = toWorkFast(rawD1, expNow, expInvKnee); sum1 += c; sum2 += c * c; lo = min(lo, c); hi = max(hi, c); }
  }
  let invN = select(hf(1.0 / 7.0), hf(1.0 / 5.0), R_LOW_QUALITY);
  let m1 = sum1 * invN;
  let m2 = sum2 * invN;
  var inFront = true;
  if (!hasMotion) {
    let nearUv = (vec2<f32>(nearTexel) + 0.5 - jitterPx) * invInSize;
    let was = reprojectFromMatrices(nearUv, nearDepth);
    motion = nearUv - was.xy;
    inFront = was.z > 0.5;
  }

  return resolveFinish(
    outCoord,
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
    motion,
    inFront,
    nearDepth <= 0.0,
    centre,
    m1,
    m2,
    lo,
    hi,
    reactive,
  );
}

@compute @workgroup_size(16, 4, 1)
fn csResolve(@builtin(global_invocation_id) gid: vec3<u32>) {
  let storageDim = vec2<i32>(textureDimensions(historyOut));
  let outDim = min(
    vec2<i32>(i32(params.outSize.x + 0.5), i32(params.outSize.y + 0.5)),
    storageDim,
  );
  let outCoord = vec2<i32>(gid.xy);
  if (outCoord.x >= outDim.x || outCoord.y >= outDim.y) {
    return;
  }
  textureStore(historyOut, outCoord, resolveAt(outCoord));
}

@compute @workgroup_size(16, 4, 1)
fn csUpscale(@builtin(global_invocation_id) gid: vec3<u32>) {
  let storageDim = vec2<i32>(textureDimensions(historyOut));
  let outDim = min(
    vec2<i32>(i32(params.outSize.x + 0.5), i32(params.outSize.y + 0.5)),
    storageDim,
  );
  let outCoord = vec2<i32>(gid.xy);
  if (outCoord.x >= outDim.x || outCoord.y >= outDim.y) {
    return;
  }
  let inSize = max(vec2<f32>(textureDimensions(sceneColor)), vec2<f32>(1.0));
  let uv = (vec2<f32>(outCoord) + 0.5) * params.outSize.zw;
  let jitterPx = vec2<f32>(frame.jitter.x, -frame.jitter.y) * 0.5 * inSize;
  let c = textureSampleLevel(sceneColor, linearClamp, uv + jitterPx / inSize, 0.0).rgb;
  textureStore(historyOut, outCoord, vec4<f32>(sane(c), 0.0));
}
