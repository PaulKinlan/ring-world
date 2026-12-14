/**
 * Checkerboard-trace resolve WGSL (`csResolveChecker`), concatenated into `SSR_RESOLVE_BODY_WGSL`.
 *
 * `@workgroup_size(8, 8, 1)` splits cleanly into two uniform 32-lane Metal SIMD waves without
 * 50/50 parity divergence or paired-block register pressure:
 * - Wave 0 (`lid.y < 4u`): traced parity texels; 1 `curTex` load, 0 neighbor loads, 1 `prevTex` tap for conf.
 * - Wave 1 (`lid.y >= 4u`): skipped parity texels; 0 self loads (so `csWaterSsrChecker` omits `skipQy` stores),
 *   bounds-checked 4-neighbor hole fill without clamping onto stale opposite-parity texels.
 */
export const SSR_RESOLVE_CHECKER_WGSL = /* wgsl */ `
@compute @workgroup_size(8, 8, 1)
fn csResolveChecker(
  @builtin(workgroup_id) wid: vec3<u32>,
  @builtin(local_invocation_id) lid: vec3<u32>,
) {
  let packed = waterTiles[wid.x];
  let tx = packed & 0xffffu;
  let ty = (packed >> 16u) & 0x7fffu;
  let allWater = (packed & 0x80000000u) != 0u;
  let parity = select(0u, 1u, rp.quarterTrace > 2.5);
  let rowParity = ((lid.x ^ parity) & 1u) ^ (lid.y >> 2u);
  let qx = tx * 8u + lid.x;
  let qy = ty * 8u + (lid.y & 3u) * 2u + rowParity;
  let bx = qx * 2u;
  let by = qy * 2u;
  if (bx >= rp.width || by >= rp.height) {
    return;
  }

  let interior = (bx + 1u < rp.width) && (by + 1u < rp.height);
  let sameSize = rp.width == rp.sceneW && rp.height == rp.sceneH;
  let invRefl = vec2<f32>(rp.invReflX, rp.invReflY);
  let blend = sr_hf(clamp(rp.alpha, 0.0, 0.95));
  let sceneSz = vec2<f32>(f32(rp.sceneW), f32(rp.sceneH));
  let maxScenePx = vec2<i32>(i32(rp.sceneW) - 1, i32(rp.sceneH) - 1);

  var w00 = true;
  var w10 = true;
  var w01 = true;
  var w11 = true;
  var waterChecked = false;
  if (!allWater && interior && sameSize) {
    let gUv = vec2<f32>(f32(bx + 1u), f32(by + 1u)) * invRefl;
    let wsA = textureGather(3, waterSurface, nearestSampler, gUv);
    w00 = wsA.w > 0.001;
    w10 = wsA.z > 0.001;
    w01 = wsA.x > 0.001;
    w11 = wsA.y > 0.001;
    waterChecked = true;
    if (!(w00 || w10 || w01 || w11)) {
      let ibx = i32(bx);
      let iby = i32(by);
      textureStore(dstTex, vec2<i32>(ibx, iby), vec4<f32>(0.0));
      textureStore(dstTex, vec2<i32>(ibx + 1, iby), vec4<f32>(0.0));
      textureStore(dstTex, vec2<i32>(ibx, iby + 1), vec4<f32>(0.0));
      textureStore(dstTex, vec2<i32>(ibx + 1, iby + 1), vec4<f32>(0.0));
      return;
    }
  }

  // Wave 0 (lid.y < 4u): exclusively traced texels.
  if (lid.y < 4u) {
    let cur = sr_hvec4(textureLoad(curTex, vec2<i32>(i32(qx), i32(qy)), 0));
    let curHas = cur.r + cur.g + cur.b + cur.a > sr_hf(0.0);
    if (!curHas) {
      if (interior) {
        let ibx = i32(bx);
        let iby = i32(by);
        textureStore(dstTex, vec2<i32>(ibx, iby), vec4<f32>(0.0));
        textureStore(dstTex, vec2<i32>(ibx + 1, iby), vec4<f32>(0.0));
        textureStore(dstTex, vec2<i32>(ibx, iby + 1), vec4<f32>(0.0));
        textureStore(dstTex, vec2<i32>(ibx + 1, iby + 1), vec4<f32>(0.0));
      } else {
        for (var dy = 0u; dy < 2u; dy++) {
          let py = by + dy;
          if (py >= rp.height) { continue; }
          for (var dx = 0u; dx < 2u; dx++) {
            let px = bx + dx;
            if (px < rp.width) {
              textureStore(dstTex, vec2<i32>(i32(px), i32(py)), vec4<f32>(0.0));
            }
          }
        }
      }
      return;
    }

    var outVal = vec4<f32>(cur);
    if (rp.alpha > 0.001) {
      let uvC = clamp((vec2<f32>(f32(bx), f32(by)) + vec2<f32>(1.0)) * invRefl, vec2<f32>(0.0), vec2<f32>(1.0));
      let motion = textureSampleLevel(motionTex, linSampler, uvC, 0.0).xy;
      let puvC = uvC - motion;
      if (all(puvC >= vec2<f32>(0.0)) && all(puvC <= vec2<f32>(1.0))) {
        let prevA = sr_hf(textureSampleLevel(prevTex, linSampler, puvC, 0.0).a);
        outVal = vec4<f32>(sr_hvec4(cur.rgb, mix(cur.a, prevA, blend)));
      }
    }

    if (interior) {
      let ibx = i32(bx);
      let iby = i32(by);
      let p00 = vec2<i32>(ibx, iby);
      let p10 = vec2<i32>(ibx + 1, iby);
      let p01 = vec2<i32>(ibx, iby + 1);
      let p11 = vec2<i32>(ibx + 1, iby + 1);
      if (allWater) {
        textureStore(dstTex, p00, outVal);
        textureStore(dstTex, p10, outVal);
        textureStore(dstTex, p01, outVal);
        textureStore(dstTex, p11, outVal);
      } else {
        if (!waterChecked) {
          let uv00 = (vec2<f32>(f32(bx), f32(by)) + vec2<f32>(0.5)) * invRefl;
          let uv10 = (vec2<f32>(f32(bx + 1u), f32(by)) + vec2<f32>(0.5)) * invRefl;
          let uv01 = (vec2<f32>(f32(bx), f32(by + 1u)) + vec2<f32>(0.5)) * invRefl;
          let uv11 = (vec2<f32>(f32(bx + 1u), f32(by + 1u)) + vec2<f32>(0.5)) * invRefl;
          w00 = textureLoad(waterSurface, clamp(vec2<i32>(uv00 * sceneSz), vec2<i32>(0), maxScenePx), 0).a > 0.001;
          w10 = textureLoad(waterSurface, clamp(vec2<i32>(uv10 * sceneSz), vec2<i32>(0), maxScenePx), 0).a > 0.001;
          w01 = textureLoad(waterSurface, clamp(vec2<i32>(uv01 * sceneSz), vec2<i32>(0), maxScenePx), 0).a > 0.001;
          w11 = textureLoad(waterSurface, clamp(vec2<i32>(uv11 * sceneSz), vec2<i32>(0), maxScenePx), 0).a > 0.001;
        }
        textureStore(dstTex, p00, select(vec4<f32>(0.0), outVal, w00));
        textureStore(dstTex, p10, select(vec4<f32>(0.0), outVal, w10));
        textureStore(dstTex, p01, select(vec4<f32>(0.0), outVal, w01));
        textureStore(dstTex, p11, select(vec4<f32>(0.0), outVal, w11));
      }
      return;
    }

    for (var dy = 0u; dy < 2u; dy++) {
      let py = by + dy;
      if (py >= rp.height) { continue; }
      for (var dx = 0u; dx < 2u; dx++) {
        let px = bx + dx;
        if (px >= rp.width) { continue; }
        let pxi = vec2<i32>(i32(px), i32(py));
        if (!allWater) {
          let uv = (vec2<f32>(f32(px), f32(py)) + vec2<f32>(0.5)) * invRefl;
          let scenePx = clamp(vec2<i32>(uv * sceneSz), vec2<i32>(0), maxScenePx);
          if (textureLoad(waterSurface, scenePx, 0).a <= 0.001) {
            textureStore(dstTex, pxi, vec4<f32>(0.0));
            continue;
          }
        }
        textureStore(dstTex, pxi, outVal);
      }
    }
    return;
  }

  // Wave 1 (lid.y >= 4u): exclusively skipped texels (reconstruct from 4 traced neighbors).
  let curMax = vec2<i32>(
    i32((rp.width + 1u) >> 1u) - 1,
    i32((rp.height + 1u) >> 1u) - 1,
  );
  let iqx = i32(qx);
  let iqy = i32(qy);
  let rawL = select(
    sr_hvec4(0.0),
    sr_hvec4(textureLoad(curTex, vec2<i32>(max(iqx - 1, 0), iqy), 0)),
    iqx > 0,
  );
  let rawR = select(
    sr_hvec4(0.0),
    sr_hvec4(textureLoad(curTex, vec2<i32>(min(iqx + 1, curMax.x), iqy), 0)),
    iqx < curMax.x,
  );
  let rawU = select(
    sr_hvec4(0.0),
    sr_hvec4(textureLoad(curTex, vec2<i32>(iqx, max(iqy - 1, 0)), 0)),
    iqy > 0,
  );
  let rawD = select(
    sr_hvec4(0.0),
    sr_hvec4(textureLoad(curTex, vec2<i32>(iqx, min(iqy + 1, curMax.y)), 0)),
    iqy < curMax.y,
  );
  let hasL = rawL.r + rawL.g + rawL.b + rawL.a > sr_hf(0.0);
  let hasR = rawR.r + rawR.g + rawR.b + rawR.a > sr_hf(0.0);
  let hasU = rawU.r + rawU.g + rawU.b + rawU.a > sr_hf(0.0);
  let hasD = rawD.r + rawD.g + rawD.b + rawD.a > sr_hf(0.0);
  let anyNeighbor = hasL || hasR || hasU || hasD;
  if (!anyNeighbor) {
    if (interior) {
      let ibx = i32(bx);
      let iby = i32(by);
      textureStore(dstTex, vec2<i32>(ibx, iby), vec4<f32>(0.0));
      textureStore(dstTex, vec2<i32>(ibx + 1, iby), vec4<f32>(0.0));
      textureStore(dstTex, vec2<i32>(ibx, iby + 1), vec4<f32>(0.0));
      textureStore(dstTex, vec2<i32>(ibx + 1, iby + 1), vec4<f32>(0.0));
    } else {
      for (var dy = 0u; dy < 2u; dy++) {
        let py = by + dy;
        if (py >= rp.height) { continue; }
        for (var dx = 0u; dx < 2u; dx++) {
          let px = bx + dx;
          if (px < rp.width) {
            textureStore(dstTex, vec2<i32>(i32(px), i32(py)), vec4<f32>(0.0));
          }
        }
      }
    }
    return;
  }

  var sum = vec4<f32>(0.0);
  var cnt = 0.0;
  if (hasL) { sum += vec4<f32>(rawL); cnt += 1.0; }
  if (hasR) { sum += vec4<f32>(rawR); cnt += 1.0; }
  if (hasU) { sum += vec4<f32>(rawU); cnt += 1.0; }
  if (hasD) { sum += vec4<f32>(rawD); cnt += 1.0; }
  let cur = sr_hvec4(sum / cnt);

  let nL = select(cur.rgb, rawL.rgb, hasL);
  let nR = select(cur.rgb, rawR.rgb, hasR);
  let nU = select(cur.rgb, rawU.rgb, hasU);
  let nD = select(cur.rgb, rawD.rgb, hasD);
  let boxMin = min(cur.rgb, min(min(nL, nR), min(nU, nD)));
  let boxMax = max(cur.rgb, max(max(nL, nR), max(nU, nD)));
  let doTemp = rp.alpha > 0.001;
  var motion = vec2<f32>(0.0);
  if (doTemp) {
    let qUv = clamp((vec2<f32>(f32(bx), f32(by)) + vec2<f32>(1.0)) * invRefl, vec2<f32>(0.0), vec2<f32>(1.0));
    motion = textureSampleLevel(motionTex, linSampler, qUv, 0.0).xy;
  }

  if (interior && doTemp) {
    let ibx = i32(bx);
    let iby = i32(by);
    let p00 = vec2<i32>(ibx, iby);
    let p10 = vec2<i32>(ibx + 1, iby);
    let p01 = vec2<i32>(ibx, iby + 1);
    let p11 = vec2<i32>(ibx + 1, iby + 1);
    let uv00 = (vec2<f32>(f32(bx), f32(by)) + vec2<f32>(0.5)) * invRefl;
    let uv10 = (vec2<f32>(f32(bx + 1u), f32(by)) + vec2<f32>(0.5)) * invRefl;
    let uv01 = (vec2<f32>(f32(bx), f32(by + 1u)) + vec2<f32>(0.5)) * invRefl;
    let uv11 = (vec2<f32>(f32(bx + 1u), f32(by + 1u)) + vec2<f32>(0.5)) * invRefl;
    let puv00 = uv00 - motion;
    let puv10 = uv10 - motion;
    let puv01 = uv01 - motion;
    let puv11 = uv11 - motion;

    if (!allWater && !waterChecked) {
      w00 = textureLoad(waterSurface, clamp(vec2<i32>(uv00 * sceneSz), vec2<i32>(0), maxScenePx), 0).a > 0.001;
      w10 = textureLoad(waterSurface, clamp(vec2<i32>(uv10 * sceneSz), vec2<i32>(0), maxScenePx), 0).a > 0.001;
      w01 = textureLoad(waterSurface, clamp(vec2<i32>(uv01 * sceneSz), vec2<i32>(0), maxScenePx), 0).a > 0.001;
      w11 = textureLoad(waterSurface, clamp(vec2<i32>(uv11 * sceneSz), vec2<i32>(0), maxScenePx), 0).a > 0.001;
      if (!(w00 || w10 || w01 || w11)) {
        textureStore(dstTex, p00, vec4<f32>(0.0));
        textureStore(dstTex, p10, vec4<f32>(0.0));
        textureStore(dstTex, p01, vec4<f32>(0.0));
        textureStore(dstTex, p11, vec4<f32>(0.0));
        return;
      }
    }
    if (all(puv00 >= vec2<f32>(0.0)) && all(puv11 <= vec2<f32>(1.0))) {
      let prev00 = sr_hvec4(textureSampleLevel(prevTex, linSampler, puv00, 0.0));
      let prev10 = sr_hvec4(textureSampleLevel(prevTex, linSampler, puv10, 0.0));
      let prev01 = sr_hvec4(textureSampleLevel(prevTex, linSampler, puv01, 0.0));
      let prev11 = sr_hvec4(textureSampleLevel(prevTex, linSampler, puv11, 0.0));
      let o00 = sr_hvec4(mix(cur.rgb, clamp(prev00.rgb, boxMin, boxMax), blend), mix(cur.a, prev00.a, blend));
      let o10 = sr_hvec4(mix(cur.rgb, clamp(prev10.rgb, boxMin, boxMax), blend), mix(cur.a, prev10.a, blend));
      let o01 = sr_hvec4(mix(cur.rgb, clamp(prev01.rgb, boxMin, boxMax), blend), mix(cur.a, prev01.a, blend));
      let o11 = sr_hvec4(mix(cur.rgb, clamp(prev11.rgb, boxMin, boxMax), blend), mix(cur.a, prev11.a, blend));
      textureStore(dstTex, p00, select(vec4<f32>(0.0), vec4<f32>(o00), w00));
      textureStore(dstTex, p10, select(vec4<f32>(0.0), vec4<f32>(o10), w10));
      textureStore(dstTex, p01, select(vec4<f32>(0.0), vec4<f32>(o01), w01));
      textureStore(dstTex, p11, select(vec4<f32>(0.0), vec4<f32>(o11), w11));
      return;
    }
  }

  for (var dy = 0u; dy < 2u; dy++) {
    let py = by + dy;
    if (py >= rp.height) {
      continue;
    }
    for (var dx = 0u; dx < 2u; dx++) {
      let px = bx + dx;
      if (px >= rp.width) {
        continue;
      }
      let pxi = vec2<i32>(i32(px), i32(py));
      let uv = (vec2<f32>(f32(px), f32(py)) + vec2<f32>(0.5)) * invRefl;
      if (!allWater) {
        let scenePx = clamp(vec2<i32>(uv * sceneSz), vec2<i32>(0), maxScenePx);
        if (textureLoad(waterSurface, scenePx, 0).a <= 0.001) {
          textureStore(dstTex, pxi, vec4<f32>(0.0));
          continue;
        }
      }
      if (!doTemp) {
        textureStore(dstTex, pxi, vec4<f32>(cur));
        continue;
      }
      let prevUv = uv - motion;
      if (prevUv.x < 0.0 || prevUv.x > 1.0 || prevUv.y < 0.0 || prevUv.y > 1.0) {
        textureStore(dstTex, pxi, vec4<f32>(cur));
        continue;
      }
      let prev = sr_hvec4(textureSampleLevel(prevTex, linSampler, prevUv, 0.0));
      let outRgb = mix(cur.rgb, clamp(prev.rgb, boxMin, boxMax), blend);
      let outConf = mix(cur.a, prev.a, blend);
      textureStore(dstTex, pxi, vec4<f32>(sr_hvec4(outRgb, outConf)));
    }
  }
}
`;
