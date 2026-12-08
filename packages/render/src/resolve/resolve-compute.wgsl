// Zero-barrier compute fast path for temporal resolve (order 800), appended after
// resolve.wgsl by pass.ts. Uses 8x4 (single SIMD32) workgroups with zero workgroup
// shared memory and zero workgroupBarrier() stalls so Apple Metal 3 maintains full SIMD
// occupancy while L1 texture cache coalesces neighboring 3x3 sceneColor / '+' sceneDepth
// loads and writes directly to historyOut (skipping render-pass attachment setup).

@group(0) @binding(7) var historyOut: texture_storage_2d<rgba16float, write>;

@compute @workgroup_size(8, 4, 1)
fn csResolve(@builtin(global_invocation_id) gid: vec3<u32>) {
  let outDim = vec2<i32>(i32(params.outSize.x + 0.5), i32(params.outSize.y + 0.5));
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

  var motion = vec2<f32>(0.0);
  var hasMotion = false;
  if (params.mode.y <= 0.5) {
    motion = textureLoad(motionTex, nearTexel, 0).xy;
    hasMotion = abs(motion.x) < MOTION_UNWRITTEN_MIN;
  }
  var inFront = true;
  if (!hasMotion) {
    let nearUv = (vec2<f32>(nearTexel) + 0.5 - jitterPx) * invInSize;
    let was = reprojectFromMatrices(nearUv, nearDepth);
    motion = nearUv - was.xy;
    inFront = was.z > 0.5;
  }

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

@compute @workgroup_size(8, 4, 1)
fn csUpscale(@builtin(global_invocation_id) gid: vec3<u32>) {
  let outDim = vec2<i32>(i32(params.outSize.x + 0.5), i32(params.outSize.y + 0.5));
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
