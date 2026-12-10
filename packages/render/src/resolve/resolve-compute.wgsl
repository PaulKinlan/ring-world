// Zero-barrier compute fast path for temporal resolve (order 800), appended after
// resolve.wgsl by pass.ts. Uses 16x4 (2 SIMD32) workgroups with zero workgroup shared
// memory, zero workgroupBarrier() stalls, a 5-tap '+' L1 neighborhood, 1x textureGather
// 2x2 nearest-depth dilation, zero-fetch YCoCg soft-blend synthesis, and sky motion skip.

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

  // Issue 5-tap '+' sceneColor loads and 1x 2x2 sceneDepth textureGather in parallel
  // before running toWorkFast ALU so Metal 3 overlaps texture fetch latency with stats.
  let rawC = textureLoad(sceneColor, texel, 0).rgb;
  let rawL = textureLoad(sceneColor, pL, 0).rgb;
  let rawR = textureLoad(sceneColor, pR, 0).rgb;
  let rawU = textureLoad(sceneColor, pU, 0).rgb;
  let rawD = textureLoad(sceneColor, pD, 0).rgb;

  // 2x2 nearest-depth dilation straddling `inPos` via a single depth gather:
  // `(g0 + 1.0) * invInSize` lands at texel midpoint `g0 + 0.5`, avoiding boundary rounding.
  let g0 = vec2<i32>(floor(inPos - 0.5));
  let gx0 = clamp(g0.x, 0, inDim.x - 1);
  let gx1 = clamp(g0.x + 1, 0, inDim.x - 1);
  let gy0 = clamp(g0.y, 0, inDim.y - 1);
  let gy1 = clamp(g0.y + 1, 0, inDim.y - 1);
  let dQuad = textureGather(sceneDepth, linearClamp, (vec2<f32>(g0) + 1.0) * invInSize);
  var nearDepth = dQuad.w;
  var nearTexel = vec2<i32>(gx0, gy0);
  if (dQuad.z > nearDepth) { nearDepth = dQuad.z; nearTexel = vec2<i32>(gx1, gy0); }
  if (dQuad.x > nearDepth) { nearDepth = dQuad.x; nearTexel = vec2<i32>(gx0, gy1); }
  if (dQuad.y > nearDepth) { nearDepth = dQuad.y; nearTexel = vec2<i32>(gx1, gy1); }

  var motion = vec2<f32>(0.0);
  var hasMotion = false;
  if (params.mode.y <= 0.5) {
    // Prepass only writes motion on finite geometry (reversed-Z depth > 0); sky stays unwritten.
    if (nearDepth > 0.0) {
      let mDim = max(vec2<i32>(textureDimensions(motionTex)), vec2<i32>(1));
      let mCoord = clamp(nearTexel, vec2<i32>(0), mDim - vec2<i32>(1));
      motion = textureLoad(motionTex, mCoord, 0).xy;
      hasMotion = abs(motion.x) < MOTION_UNWRITTEN_MIN;
    }
  }

  // Synthesize the soft fallback in working YCoCg from the already-loaded '+' cross
  // (strictly convex inside [lo, hi]) so moving/upscaled pixels avoid a serialized tail fetch.
  let dPos = inPos - (vec2<f32>(texel) + 0.5);
  let wx = hf(clamp(abs(dPos.x), 0.0, 0.5));
  let wy = hf(clamp(abs(dPos.y), 0.0, 0.5));
  let wantR = dPos.x >= 0.0;
  let wantD = dPos.y >= 0.0;
  let centre = toWorkFast(rawC, expNow, expInvKnee);
  var soft = centre;
  var sum1 = centre;
  var sum2 = centre * centre;
  var lo = centre;
  var hi = centre;
  {
    let c = toWorkFast(rawL, expNow, expInvKnee);
    sum1 += c; sum2 += c * c; lo = min(lo, c); hi = max(hi, c);
    soft += select(hvec3(hf(0.0)), (c - centre) * wx, !wantR);
  }
  {
    let c = toWorkFast(rawR, expNow, expInvKnee);
    sum1 += c; sum2 += c * c; lo = min(lo, c); hi = max(hi, c);
    soft += select(hvec3(hf(0.0)), (c - centre) * wx, wantR);
  }
  {
    let c = toWorkFast(rawU, expNow, expInvKnee);
    sum1 += c; sum2 += c * c; lo = min(lo, c); hi = max(hi, c);
    soft += select(hvec3(hf(0.0)), (c - centre) * wy, !wantD);
  }
  {
    let c = toWorkFast(rawD, expNow, expInvKnee);
    sum1 += c; sum2 += c * c; lo = min(lo, c); hi = max(hi, c);
    soft += select(hvec3(hf(0.0)), (c - centre) * wy, wantD);
  }
  let m1 = sum1 * hf(9.0 / 5.0);
  let m2 = sum2 * hf(9.0 / 5.0);
  var inFront = true;
  if (!hasMotion) {
    let nearUv = (vec2<f32>(nearTexel) + 0.5 - jitterPx) * invInSize;
    let was = reprojectFromMatrices(nearUv, nearDepth);
    motion = nearUv - was.xy;
    inFront = was.z > 0.5;
  }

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
    nearDepth <= 0.0,
    centre,
    m1,
    m2,
    lo,
    hi,
  );
  let resolved = resolveFinalize(step, centre, soft, invExp);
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
