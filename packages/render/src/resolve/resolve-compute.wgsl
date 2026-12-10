// Zero-barrier compute fast path for temporal resolve (order 800), appended after
// resolve.wgsl by pass.ts. Uses 16x4 (2 SIMD32) workgroups with zero workgroup shared
// memory, zero workgroupBarrier() stalls, and a checkerboard 7-tap ('+' cross + 2
// alternating diagonal corners) L1 neighborhood to stay under Metal 3 register/texture pressure.

@group(0) @binding(7) var historyOut: texture_storage_2d<rgba16float, write>;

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
  let outSize = params.outSize.xy;
  let invOutSize = params.outSize.zw;
  let inDim = max(vec2<i32>(textureDimensions(sceneColor)), vec2<i32>(1));
  let inSize = vec2<f32>(inDim);
  let invInSize = 1.0 / inSize;
  let expNow = max(frame.exposure.x, 1e-6);
  let invExp = 1.0 / expNow;
  let expInvKnee = expNow * INV_TONE_KNEE;

  let uv = (vec2<f32>(outCoord) + 0.5) * invOutSize;
  let jitterPx = vec2<f32>(frame.jitter.x, -frame.jitter.y) * 0.5 * inSize;
  let inPos = select(
    uv * inSize + jitterPx,
    vec2<f32>(outCoord) + 0.5 + jitterPx,
    R_USE_SPEC && R_SCALE_ONE,
  );
  let texel = clamp(vec2<i32>(floor(inPos)), vec2<i32>(0), inDim - vec2<i32>(1));

  let xm = max(texel.x - 1, 0);
  let xp = min(texel.x + 1, inDim.x - 1);
  let ym = max(texel.y - 1, 0);
  let yp = min(texel.y + 1, inDim.y - 1);
  let pL = vec2<i32>(xm, texel.y);
  let pR = vec2<i32>(xp, texel.y);
  let pU = vec2<i32>(texel.x, ym);
  let pD = vec2<i32>(texel.x, yp);

  // 5-tap '+' depth dilation + motion lookup first so 7 raw HDR color vectors are not live
  // across depth loads or reprojection matrices on Metal 3.
  var nearDepth = textureLoad(sceneDepth, texel, 0);
  var nearTexel = texel;
  let dL = textureLoad(sceneDepth, pL, 0);
  let dR = textureLoad(sceneDepth, pR, 0);
  let dU = textureLoad(sceneDepth, pU, 0);
  let dD = textureLoad(sceneDepth, pD, 0);
  if (dL > nearDepth) { nearDepth = dL; nearTexel = pL; }
  if (dR > nearDepth) { nearDepth = dR; nearTexel = pR; }
  if (dU > nearDepth) { nearDepth = dU; nearTexel = pU; }
  if (dD > nearDepth) { nearDepth = dD; nearTexel = pD; }

  var motion = vec2<f32>(0.0);
  var hasMotion = false;
  if (params.mode.y <= 0.5) {
    let mDim = max(vec2<i32>(textureDimensions(motionTex)), vec2<i32>(1));
    let mCoord = clamp(nearTexel, vec2<i32>(0), mDim - vec2<i32>(1));
    motion = textureLoad(motionTex, mCoord, 0).xy;
    hasMotion = abs(motion.x) < MOTION_UNWRITTEN_MIN;
  }
  var inFront = true;
  if (!hasMotion) {
    let nearUv = (vec2<f32>(nearTexel) + 0.5 - jitterPx) * invInSize;
    let was = reprojectFromMatrices(nearUv, nearDepth);
    motion = nearUv - was.xy;
    inFront = was.z > 0.5;
  }

  // Batch checkerboard 7-tap sceneColor fetches in two compact waves and convert immediately
  // into bounded `hvec3` working YCoCg so live register pressure stays minimal.
  let flip = ((outCoord.x ^ outCoord.y) & 1) == 0;
  let pD0 = select(vec2<i32>(xp, ym), vec2<i32>(xm, ym), flip);
  let pD1 = select(vec2<i32>(xm, yp), vec2<i32>(xp, yp), flip);
  let rawC = textureLoad(sceneColor, texel, 0).rgb;
  let rawL = textureLoad(sceneColor, pL, 0).rgb;
  let rawR = textureLoad(sceneColor, pR, 0).rgb;
  let rawU = textureLoad(sceneColor, pU, 0).rgb;
  let rawD = textureLoad(sceneColor, pD, 0).rgb;

  let centre = toWorkFast(rawC, expNow, expInvKnee);
  var sum1 = centre;
  var sum2 = vec3<f32>(centre) * vec3<f32>(centre);
  var lo = centre;
  var hi = centre;
  { let c = toWorkFast(rawL, expNow, expInvKnee); let cf = vec3<f32>(c); sum1 += c; sum2 += cf * cf; lo = min(lo, c); hi = max(hi, c); }
  { let c = toWorkFast(rawR, expNow, expInvKnee); let cf = vec3<f32>(c); sum1 += c; sum2 += cf * cf; lo = min(lo, c); hi = max(hi, c); }
  { let c = toWorkFast(rawU, expNow, expInvKnee); let cf = vec3<f32>(c); sum1 += c; sum2 += cf * cf; lo = min(lo, c); hi = max(hi, c); }
  { let c = toWorkFast(rawD, expNow, expInvKnee); let cf = vec3<f32>(c); sum1 += c; sum2 += cf * cf; lo = min(lo, c); hi = max(hi, c); }

  let rawD0 = textureLoad(sceneColor, pD0, 0).rgb;
  let rawD1 = textureLoad(sceneColor, pD1, 0).rgb;
  { let c = toWorkFast(rawD0, expNow, expInvKnee); let cf = vec3<f32>(c); sum1 += c; sum2 += cf * cf; lo = min(lo, c); hi = max(hi, c); }
  { let c = toWorkFast(rawD1, expNow, expInvKnee); let cf = vec3<f32>(c); sum1 += c; sum2 += cf * cf; lo = min(lo, c); hi = max(hi, c); }
  let m1 = sum1 * hf(9.0 / 7.0);
  let m2 = sum2 * (9.0 / 7.0);

  let resolved = resolveFinish(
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
    centre,
    m1,
    m2,
    lo,
    hi,
  );
  textureStore(historyOut, outCoord, resolved);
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
