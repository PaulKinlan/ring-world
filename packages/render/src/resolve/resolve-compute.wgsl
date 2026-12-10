// Zero-barrier compute fast path for temporal resolve (order 800), appended after
// resolve.wgsl by pass.ts. Uses 16x4 (2 SIMD32) workgroups with zero workgroup shared
// memory, zero workgroupBarrier() stalls, a checkerboard 7-tap ('+' cross + 2
// alternating diagonal corners) L1 neighborhood, and native f16 surround tap/variance
// storage (when shader-f16 is active) while keeping centre, cubic history, and final
// blend in f32.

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
  let inDim = select(
    max(vec2<i32>(textureDimensions(sceneColor)), vec2<i32>(1)),
    outDim,
    R_USE_SPEC && R_SCALE_ONE,
  );
  let inSize = select(vec2<f32>(inDim), outSize, R_USE_SPEC && R_SCALE_ONE);
  let invInSize = select(1.0 / inSize, invOutSize, R_USE_SPEC && R_SCALE_ONE);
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

  // Issue raw sceneColor + sceneDepth + motionTex loads before running YCoCg ALU
  // so Metal 3 overlaps texture fetch latency with neighborhood conversion and stats.
  // sceneColor is rgba16float, so holding raw taps in res_v3 (vec3<f16> when enabled) is lossless.
  let flip = ((outCoord.x ^ outCoord.y) & 1) == 0;
  let pD0 = select(vec2<i32>(xp, ym), vec2<i32>(xm, ym), flip);
  let pD1 = select(vec2<i32>(xm, yp), vec2<i32>(xp, yp), flip);
  let rawC = res_v3(textureLoad(sceneColor, texel, 0).rgb);
  let rawL = res_v3(textureLoad(sceneColor, pL, 0).rgb);
  let rawR = res_v3(textureLoad(sceneColor, pR, 0).rgb);
  let rawU = res_v3(textureLoad(sceneColor, pU, 0).rgb);
  let rawD = res_v3(textureLoad(sceneColor, pD, 0).rgb);
  let rawD0 = res_v3(textureLoad(sceneColor, pD0, 0).rgb);
  let rawD1 = res_v3(textureLoad(sceneColor, pD1, 0).rgb);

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

  // Keep centre in f32; compute shifted 6-neighbor variance around centre in res_v3
  // to avoid catastrophic cancellation in f16 while cutting live register pressure.
  let centre = toWorkFast(vec3<f32>(rawC), expNow, expInvKnee);
  let centreH = res_v3(centre);
  var sum1d = res_v3(res_f(0.0));
  var sum2d = res_v3(res_f(0.0));
  var lo = centreH;
  var hi = centreH;
  { let c = toWorkNbr(rawL, expNow, expInvKnee); let d = c - centreH; sum1d += d; sum2d += d * d; lo = min(lo, c); hi = max(hi, c); }
  { let c = toWorkNbr(rawR, expNow, expInvKnee); let d = c - centreH; sum1d += d; sum2d += d * d; lo = min(lo, c); hi = max(hi, c); }
  { let c = toWorkNbr(rawU, expNow, expInvKnee); let d = c - centreH; sum1d += d; sum2d += d * d; lo = min(lo, c); hi = max(hi, c); }
  { let c = toWorkNbr(rawD, expNow, expInvKnee); let d = c - centreH; sum1d += d; sum2d += d * d; lo = min(lo, c); hi = max(hi, c); }
  { let c = toWorkNbr(rawD0, expNow, expInvKnee); let d = c - centreH; sum1d += d; sum2d += d * d; lo = min(lo, c); hi = max(hi, c); }
  { let c = toWorkNbr(rawD1, expNow, expInvKnee); let d = c - centreH; sum1d += d; sum2d += d * d; lo = min(lo, c); hi = max(hi, c); }

  var inFront = true;
  if (!hasMotion) {
    let nearUv = (vec2<f32>(nearTexel) + 0.5 - jitterPx) * invInSize;
    let was = reprojectFromMatrices(nearUv, nearDepth);
    motion = nearUv - was.xy;
    inFront = was.z > 0.5;
  }

  let resolved = resolveFinishShifted(
    outCoord,
    outSize,
    invOutSize,
    invInSize,
    uv,
    inPos,
    texel,
    expNow,
    invExp,
    expInvKnee,
    motion,
    inFront,
    centre,
    sum1d,
    sum2d,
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
