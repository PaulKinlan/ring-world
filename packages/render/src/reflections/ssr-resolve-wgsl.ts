// SSR temporal resolve & opaque wet-reflection composite WGSL builders.

/** 5-tap cross neighborhood-clamped temporal reflection resolver (runs over active 16x16 tiles). */
const SSR_RESOLVE_BODY_WGSL = /* wgsl */ `
alias sr_hf = f32;
alias sr_hvec3 = vec3<f32>;
alias sr_hvec4 = vec4<f32>;

struct ResolveParams {
  width: u32,
  height: u32,
  alpha: f32,
  quarterTrace: f32,
  sceneW: u32,
  sceneH: u32,
  invReflX: f32,
  invReflY: f32,
};

@group(0) @binding(0) var<uniform> rp: ResolveParams;
@group(0) @binding(1) var curTex: texture_2d<f32>;
@group(0) @binding(2) var prevTex: texture_2d<f32>;
@group(0) @binding(3) var motionTex: texture_2d<f32>;
@group(0) @binding(4) var linSampler: sampler;
@group(0) @binding(5) var dstTex: texture_storage_2d<rgba16float, write>;
@group(0) @binding(6) var waterSurface: texture_2d<f32>;
@group(0) @binding(7) var nearestSampler: sampler;

@group(1) @binding(0) var<storage, read> waterTiles: array<u32>;
@group(1) @binding(1) var<storage, read> clearWaterTiles: array<u32>;

@compute @workgroup_size(8, 8, 1)
fn csClearResolveTiles(
  @builtin(workgroup_id) wid: vec3<u32>,
  @builtin(local_invocation_id) lid: vec3<u32>,
) {
  let quarter = rp.quarterTrace > 0.5;
  let packed = clearWaterTiles[select(wid.x >> 2u, wid.x, quarter)];
  let tx = packed & 0xffffu;
  let ty = (packed >> 16u) & 0x7fffu;
  if (quarter) {
    let bx = tx * 16u + lid.x * 2u;
    let by = ty * 16u + lid.y * 2u;
    for (var dy = 0u; dy < 2u; dy++) {
      let py = by + dy;
      if (py >= rp.height) {
        continue;
      }
      for (var dx = 0u; dx < 2u; dx++) {
        let px = bx + dx;
        if (px < rp.width) {
          textureStore(dstTex, vec2<i32>(i32(px), i32(py)), vec4<f32>(0.0));
        }
      }
    }
    return;
  }
  let sub = wid.x & 3u;
  let px = vec2<u32>(
    tx * 16u + (sub & 1u) * 8u + lid.x,
    ty * 16u + (sub >> 1u) * 8u + lid.y,
  );
  if (px.x < rp.width && px.y < rp.height) {
    textureStore(dstTex, vec2<i32>(px), vec4<f32>(0.0));
  }
}

@compute @workgroup_size(8, 8, 1)
fn csResolve(
  @builtin(workgroup_id) wid: vec3<u32>,
  @builtin(local_invocation_id) lid: vec3<u32>,
) {
  let packed = waterTiles[wid.x >> 2u];
  let tx = packed & 0xffffu;
  let ty = (packed >> 16u) & 0x7fffu;
  let allWater = (packed & 0x80000000u) != 0u;
  let sub = wid.x & 3u;
  let pxU = vec2<u32>(
    tx * 16u + (sub & 1u) * 8u + lid.x,
    ty * 16u + (sub >> 1u) * 8u + lid.y,
  );
  if (pxU.x >= rp.width || pxU.y >= rp.height) {
    return;
  }
  let px = vec2<i32>(pxU);
  let uv = (vec2<f32>(pxU) + vec2<f32>(0.5)) * vec2<f32>(rp.invReflX, rp.invReflY);
  if (!allWater) {
    let maxScenePx = vec2<i32>(i32(rp.sceneW) - 1, i32(rp.sceneH) - 1);
    let scenePx = clamp(vec2<i32>(uv * vec2<f32>(f32(rp.sceneW), f32(rp.sceneH))), vec2<i32>(0), maxScenePx);
    if (textureLoad(waterSurface, scenePx, 0).a <= 0.001) {
      textureStore(dstTex, px, vec4<f32>(0.0));
      return;
    }
  }

  let curMax = vec2<i32>(i32(rp.width) - 1, i32(rp.height) - 1);
  let cur = sr_hvec4(textureLoad(curTex, px, 0));
  if (cur.r + cur.g + cur.b + cur.a <= sr_hf(0.0) || rp.alpha <= 0.001) {
    textureStore(dstTex, px, vec4<f32>(cur));
    return;
  }
  let motion = textureSampleLevel(motionTex, linSampler, uv, 0.0).xy;
  let prevUv = uv - motion;
  if (prevUv.x < 0.0 || prevUv.x > 1.0 || prevUv.y < 0.0 || prevUv.y > 1.0) {
    textureStore(dstTex, px, vec4<f32>(cur));
    return;
  }
  let rawL = sr_hvec4(textureLoad(curTex, vec2<i32>(max(px.x - 1, 0), px.y), 0));
  let rawR = sr_hvec4(textureLoad(curTex, vec2<i32>(min(px.x + 1, curMax.x), px.y), 0));
  let rawU = sr_hvec4(textureLoad(curTex, vec2<i32>(px.x, max(px.y - 1, 0)), 0));
  let rawD = sr_hvec4(textureLoad(curTex, vec2<i32>(px.x, min(px.y + 1, curMax.y)), 0));
  let nL = select(cur.rgb, rawL.rgb, rawL.r + rawL.g + rawL.b + rawL.a > sr_hf(0.0));
  let nR = select(cur.rgb, rawR.rgb, rawR.r + rawR.g + rawR.b + rawR.a > sr_hf(0.0));
  let nU = select(cur.rgb, rawU.rgb, rawU.r + rawU.g + rawU.b + rawU.a > sr_hf(0.0));
  let nD = select(cur.rgb, rawD.rgb, rawD.r + rawD.g + rawD.b + rawD.a > sr_hf(0.0));
  let boxMin = min(cur.rgb, min(min(nL, nR), min(nU, nD)));
  let boxMax = max(cur.rgb, max(max(nL, nR), max(nU, nD)));
  let prev = sr_hvec4(textureSampleLevel(prevTex, linSampler, prevUv, 0.0));
  let clampedRgb = clamp(prev.rgb, boxMin, boxMax);
  let blend = sr_hf(clamp(rp.alpha, 0.0, 0.95));
  let outRgb = mix(cur.rgb, clampedRgb, blend);
  let outConf = mix(cur.a, prev.a, blend);
  textureStore(dstTex, px, vec4<f32>(sr_hvec4(outRgb, outConf)));
}

// Single-tap temporal confidence resolve when a 2x2 block has zero traced axial neighbors.
fn resolveQuarterCenter(
  bx: u32,
  by: u32,
  invRefl: vec2<f32>,
  motion: vec2<f32>,
  cur: sr_hvec4,
  blend: sr_hf,
) -> vec4<f32> {
  let qPrevUv = clamp((vec2<f32>(f32(bx), f32(by)) + vec2<f32>(1.0)) * invRefl, vec2<f32>(0.0), vec2<f32>(1.0)) - motion;
  let prevC = sr_hvec4(textureSampleLevel(prevTex, linSampler, qPrevUv, 0.0));
  return vec4<f32>(sr_hvec4(cur.rgb, mix(cur.a, prevC.a, blend)));
}

// Quarter-trace resolve: one thread per 2x2 output block. The 5-tap cross is read straight from
// curTex (no workgroup staging + barrier: Metal 3 measured -10%..-14% at 1440p, bit-exact), blocks
// with no traced neighbour store their four zeros early, !allWater interior quads cull dry 2x2
// blocks via a single textureGather before reading curTex/motionTex, and interior temporal blocks
// resolve all four texels in one unrolled step (skipping RGB clamp/mix when all 4 neighbors vanish).
@compute @workgroup_size(8, 8, 1)
fn csResolveQuarter(
  @builtin(workgroup_id) wid: vec3<u32>,
  @builtin(local_invocation_id) lid: vec3<u32>,
) {
  let packed = waterTiles[wid.x];
  let tx = packed & 0xffffu;
  let ty = (packed >> 16u) & 0x7fffu;
  let allWater = (packed & 0x80000000u) != 0u;
  let bx = tx * 16u + lid.x * 2u;
  let by = ty * 16u + lid.y * 2u;
  if (bx >= rp.width || by >= rp.height) {
    return;
  }

  let interior = (bx + 1u < rp.width) && (by + 1u < rp.height);
  let sameSize = rp.width == rp.sceneW && rp.height == rp.sceneH;
  let invRefl = vec2<f32>(rp.invReflX, rp.invReflY);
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

  let curMax = vec2<i32>(
    i32((rp.width + 1u) >> 1u) - 1,
    i32((rp.height + 1u) >> 1u) - 1,
  );
  let cq = vec2<i32>(i32(tx * 8u + lid.x), i32(ty * 8u + lid.y));
  let cqClamped = min(cq, curMax);
  var cur = sr_hvec4(textureLoad(curTex, cqClamped, 0));
  var curHas = cur.r + cur.g + cur.b + cur.a > sr_hf(0.0);
  var rawL = sr_hvec4(0.0);
  var rawR = sr_hvec4(0.0);
  var rawU = sr_hvec4(0.0);
  var rawD = sr_hvec4(0.0);
  var hasL = false;
  var hasR = false;
  var hasU = false;
  var hasD = false;
  var anyNeighbor = false;
  // In checkerboard trace mode (quarterTrace > 1.5), interior traced texels have all 4 axial
  // neighbors explicitly zeroed by csWaterSsrChecker/csClearWaterTiles; skip those 4 curTex reads.
  let checkerInterior =
    curHas
    && rp.quarterTrace > 1.5
    && cq.x > 0
    && cq.y > 0
    && cq.x < curMax.x
    && cq.y < curMax.y;
  if (!checkerInterior) {
    rawL = sr_hvec4(textureLoad(curTex, vec2<i32>(max(cqClamped.x - 1, 0), cqClamped.y), 0));
    rawR = sr_hvec4(textureLoad(curTex, vec2<i32>(min(cqClamped.x + 1, curMax.x), cqClamped.y), 0));
    rawU = sr_hvec4(textureLoad(curTex, vec2<i32>(cqClamped.x, max(cqClamped.y - 1, 0)), 0));
    rawD = sr_hvec4(textureLoad(curTex, vec2<i32>(cqClamped.x, min(cqClamped.y + 1, curMax.y)), 0));
    hasL = rawL.r + rawL.g + rawL.b + rawL.a > sr_hf(0.0);
    hasR = rawR.r + rawR.g + rawR.b + rawR.a > sr_hf(0.0);
    hasU = rawU.r + rawU.g + rawU.b + rawU.a > sr_hf(0.0);
    hasD = rawD.r + rawD.g + rawD.b + rawD.a > sr_hf(0.0);
    anyNeighbor = hasL || hasR || hasU || hasD;
  }
  if (!curHas) {
    if (anyNeighbor) {
      var sum = vec4<f32>(0.0);
      var cnt = 0.0;
      if (hasL) { sum += vec4<f32>(rawL); cnt += 1.0; }
      if (hasR) { sum += vec4<f32>(rawR); cnt += 1.0; }
      if (hasU) { sum += vec4<f32>(rawU); cnt += 1.0; }
      if (hasD) { sum += vec4<f32>(rawD); cnt += 1.0; }
      cur = sr_hvec4(sum / cnt);
      curHas = true;
    } else if (interior) {
      let ibx = i32(bx);
      let iby = i32(by);
      textureStore(dstTex, vec2<i32>(ibx, iby), vec4<f32>(0.0));
      textureStore(dstTex, vec2<i32>(ibx + 1, iby), vec4<f32>(0.0));
      textureStore(dstTex, vec2<i32>(ibx, iby + 1), vec4<f32>(0.0));
      textureStore(dstTex, vec2<i32>(ibx + 1, iby + 1), vec4<f32>(0.0));
      return;
    }
  }

  let doTemp = curHas && rp.alpha > 0.001;
  var boxMin = cur.rgb;
  var boxMax = cur.rgb;
  var motion = vec2<f32>(0.0);
  if (doTemp) {
    if (anyNeighbor) {
      let nL = select(cur.rgb, rawL.rgb, hasL);
      let nR = select(cur.rgb, rawR.rgb, hasR);
      let nU = select(cur.rgb, rawU.rgb, hasU);
      let nD = select(cur.rgb, rawD.rgb, hasD);
      boxMin = min(cur.rgb, min(min(nL, nR), min(nU, nD)));
      boxMax = max(cur.rgb, max(max(nL, nR), max(nU, nD)));
    }
    let qUv = clamp((vec2<f32>(f32(bx), f32(by)) + vec2<f32>(1.0)) * invRefl, vec2<f32>(0.0), vec2<f32>(1.0));
    motion = textureSampleLevel(motionTex, linSampler, qUv, 0.0).xy;
  }
  let blend = sr_hf(clamp(rp.alpha, 0.0, 0.95));
  let sceneSz = vec2<f32>(f32(rp.sceneW), f32(rp.sceneH));
  let maxScenePx = vec2<i32>(i32(rp.sceneW) - 1, i32(rp.sceneH) - 1);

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

    if (allWater) {
      if (all(puv00 >= vec2<f32>(0.0)) && all(puv11 <= vec2<f32>(1.0))) {
        if (!anyNeighbor) {
          let outC = resolveQuarterCenter(bx, by, invRefl, motion, cur, blend);
          textureStore(dstTex, p00, outC);
          textureStore(dstTex, p10, outC);
          textureStore(dstTex, p01, outC);
          textureStore(dstTex, p11, outC);
        } else {
          let prev00 = sr_hvec4(textureSampleLevel(prevTex, linSampler, puv00, 0.0));
          let prev10 = sr_hvec4(textureSampleLevel(prevTex, linSampler, puv10, 0.0));
          let prev01 = sr_hvec4(textureSampleLevel(prevTex, linSampler, puv01, 0.0));
          let prev11 = sr_hvec4(textureSampleLevel(prevTex, linSampler, puv11, 0.0));
          let o00 = sr_hvec4(mix(cur.rgb, clamp(prev00.rgb, boxMin, boxMax), blend), mix(cur.a, prev00.a, blend));
          let o10 = sr_hvec4(mix(cur.rgb, clamp(prev10.rgb, boxMin, boxMax), blend), mix(cur.a, prev10.a, blend));
          let o01 = sr_hvec4(mix(cur.rgb, clamp(prev01.rgb, boxMin, boxMax), blend), mix(cur.a, prev01.a, blend));
          let o11 = sr_hvec4(mix(cur.rgb, clamp(prev11.rgb, boxMin, boxMax), blend), mix(cur.a, prev11.a, blend));
          textureStore(dstTex, p00, vec4<f32>(o00));
          textureStore(dstTex, p10, vec4<f32>(o10));
          textureStore(dstTex, p01, vec4<f32>(o01));
          textureStore(dstTex, p11, vec4<f32>(o11));
        }
        return;
      }
    } else {
      if (!waterChecked) {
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
        if (!anyNeighbor) {
          let outC = resolveQuarterCenter(bx, by, invRefl, motion, cur, blend);
          textureStore(dstTex, p00, select(vec4<f32>(0.0), outC, w00));
          textureStore(dstTex, p10, select(vec4<f32>(0.0), outC, w10));
          textureStore(dstTex, p01, select(vec4<f32>(0.0), outC, w01));
          textureStore(dstTex, p11, select(vec4<f32>(0.0), outC, w11));
        } else {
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
        }
        return;
      }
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
      let clampedRgb = clamp(prev.rgb, boxMin, boxMax);
      let outRgb = mix(cur.rgb, clampedRgb, blend);
      let outConf = mix(cur.a, prev.a, blend);
      textureStore(dstTex, pxi, vec4<f32>(sr_hvec4(outRgb, outConf)));
    }
  }
}
`;

/** Builds the SSR temporal resolve WGSL shader with optional `shader-f16` color/confidence math. */
export function buildSsrResolveWgsl(useShaderF16: boolean): string {
  if (!useShaderF16) return SSR_RESOLVE_BODY_WGSL;
  return `enable f16;\n${SSR_RESOLVE_BODY_WGSL.replace('alias sr_hf = f32;', 'alias sr_hf = f16;')
    .replace('alias sr_hvec3 = vec3<f32>;', 'alias sr_hvec3 = vec3<f16>;')
    .replace('alias sr_hvec4 = vec4<f32>;', 'alias sr_hvec4 = vec4<f16>;')}`;
}

export const SSR_RESOLVE_WGSL = buildSsrResolveWgsl(false);
export const SSR_RESOLVE_F16_WGSL = buildSsrResolveWgsl(true);

export const OPAQUE_COMPOSITE_WGSL = /* wgsl */ `
struct CompParams {
  reflSize: vec4<f32>,
};

@group(0) @binding(0) var wetTex: texture_2d<f32>;
@group(0) @binding(1) var wetSampler: sampler;
@group(0) @binding(2) var<uniform> cp: CompParams;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vsFull(@builtin(vertex_index) vi: u32) -> VOut {
  let p = vec2<f32>(f32((vi << 1u) & 2u), f32(vi & 2u));
  var o: VOut;
  o.pos = vec4<f32>(p * 2.0 - 1.0, 0.0, 1.0);
  o.uv = vec2<f32>(p.x, 1.0 - p.y);
  return o;
}

@vertex
fn vsWetTile(@builtin(vertex_index) vi: u32, @location(0) packed: u32) -> VOut {
  let tx = packed & 0xffffu;
  let ty = (packed >> 16u) & 0x7fffu;
  let u0 = f32(tx * 16u) * cp.reflSize.z;
  let v0 = f32(ty * 16u) * cp.reflSize.w;
  let u1 = min(f32((tx + 1u) * 16u) * cp.reflSize.z, 1.0);
  let v1 = min(f32((ty + 1u) * 16u) * cp.reflSize.w, 1.0);
  var c = vec2<f32>(u0, v0);
  if (vi == 1u || vi == 4u) {
    c = vec2<f32>(u1, v0);
  } else if (vi == 2u || vi == 3u) {
    c = vec2<f32>(u0, v1);
  } else if (vi == 5u) {
    c = vec2<f32>(u1, v1);
  }
  var o: VOut;
  o.pos = vec4<f32>(c.x * 2.0 - 1.0, 1.0 - c.y * 2.0, 0.0, 1.0);
  o.uv = c;
  return o;
}

@fragment
fn fsAdd(in: VOut) -> @location(0) vec4<f32> {
  let c = textureSampleLevel(wetTex, wetSampler, in.uv, 0.0).rgb;
  return vec4<f32>(c, 0.0);
}
`;
