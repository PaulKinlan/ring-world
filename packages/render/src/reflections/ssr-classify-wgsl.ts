// Tile classifier WGSL builders (`csClassifyTiles`) partitioning 16x16 water & wet-opaque tiles.

const SSR_CLASSIFY_HEADER_WGSL = /* wgsl */ `
struct SsrClassifyParams {
  reflSize: vec4<f32>,
  sceneSize: vec4<f32>,
  water: vec4<f32>,
  trace: vec4<f32>,
  flags: vec4<f32>,
  hiz: vec4<f32>,
  tile: vec4<f32>,
  wetSize: vec4<f32>,
};

@group(0) @binding(0) var<uniform> sp: SsrClassifyParams;
@group(0) @binding(1) var waterSurface: texture_2d<f32>;
@group(0) @binding(2) var normalRoughness: texture_2d<f32>;
@group(0) @binding(3) var<storage, read_write> indirect: array<atomic<u32>>;
@group(0) @binding(4) var<storage, read_write> tileState: array<u32>;
@group(0) @binding(5) var<storage, read_write> waterTiles: array<u32>;
@group(0) @binding(6) var<storage, read_write> clearWaterTiles: array<u32>;
@group(0) @binding(7) var<storage, read_write> wetTiles: array<u32>;
@group(0) @binding(8) var<storage, read_write> clearWetTiles: array<u32>;
@group(0) @binding(9) var nearestSampler: sampler;
`;

const SSR_CLASSIFY_COMMIT_WGSL = /* wgsl */ `
    let tileIdx = ty * tilesX + tx;
    let prev = tileState[tileIdx];
    let prevW = prev & 3u;
    let curW = (flags & 1u) != 0u;
    let allW = curW && ((flags & 4u) == 0u);
    let packed = (ty << 16u) | tx;
    let packedWater = packed | select(0u, 0x80000000u, allW);
    let quarter = sp.tile.z > 0.5;
    let wStep = select(4u, 1u, quarter);
    if (!wetOnly) {
      if (curW) {
        let rOld = atomicAdd(&indirect[4], wStep);
        waterTiles[select(rOld >> 2u, rOld, quarter)] = packedWater;
      } else if (prevW != 0u) {
        let cOld = atomicAdd(&indirect[12], wStep);
        clearWaterTiles[select(cOld >> 2u, cOld, quarter)] = packed;
      }
    }

    let prevWet = (prev >> 2u) & 1u;
    let curWet = (flags & 2u) != 0u;
    let wetStep = select(1u, 4u, scaleWetHalf);
    if (curWet) {
      let wOld = atomicAdd(&indirect[16], wetStep);
      wetTiles[select(wOld, wOld >> 2u, scaleWetHalf)] = packed;
      let _dOld = atomicAdd(&indirect[25], 1u);
    } else if (prevWet != 0u) {
      let cwOld = atomicAdd(&indirect[20], wetStep);
      clearWetTiles[select(cwOld, cwOld >> 2u, scaleWetHalf)] = packed;
    }

    if ((curW || curWet) && sp.hiz.w > 0.5) {
      let hizWgX = (u32(sp.hiz.x) + 7u) >> 3u;
      atomicStore(&indirect[0], hizWgX);
    }

    let nextW = ((prevW & 1u) << 1u) | select(0u, 1u, curW);
    let nextWet = select(0u, 4u, curWet);
    tileState[tileIdx] = nextW | nextWet;
`;

/**
 * Builds the 16x16 active/transition tile classifier WGSL (`csClassifyTiles`).
 * When `useSubgroups` is true (requires `subgroups` with `subgroupMinSize >= 32`, Refs #4798),
 * packs two independent 32-lane 16x16 tiles into each `(64, 1, 1)` workgroup (halving dispatch
 * count along X), pipelines both vertical `textureGather` quads (ILP=2), and reduces `localBits`
 * via `subgroupOr` / `subgroupShuffleXor` with zero `var<workgroup>`, zero `workgroupBarrier()`,
 * and zero workgroup atomics.
 */
export function buildSsrClassifyWgsl(useSubgroups = false): string {
  if (!useSubgroups) {
    return /* wgsl */ `${SSR_CLASSIFY_HEADER_WGSL}
var<workgroup> wgFlags: atomic<u32>;

@compute @workgroup_size(8, 8, 1)
fn csClassifyTiles(
  @builtin(workgroup_id) wid: vec3<u32>,
  @builtin(local_invocation_id) lid: vec3<u32>,
  @builtin(local_invocation_index) lidx: u32,
) {
  if (lidx == 0u) {
    atomicStore(&wgFlags, 0u);
  }
  workgroupBarrier();

  let tx = wid.x;
  let ty = wid.y;
  let tilesX = u32(sp.tile.x);
  let tilesY = u32(sp.tile.y);
  let outW = u32(sp.reflSize.x);
  let outH = u32(sp.reflSize.y);
  let sceneW = u32(sp.sceneSize.x);
  let sceneH = u32(sp.sceneSize.y);
  let maxScenePx = vec2<i32>(i32(sceneW) - 1, i32(sceneH) - 1);
  let wetW = u32(sp.wetSize.x);
  let wetH = u32(sp.wetSize.y);
  let scaleWetHalf = wetW > tilesX * 8u;

  var foundW = false;
  var foundWet = false;
  var hasDry = false;
  let wantWet = sp.tile.w > 0.5;
  let wetOnly = sp.tile.w > 1.5;

  if (tx < tilesX && ty < tilesY) {
    if (!wetOnly) {
      let bx = tx * 16u + lid.x * 2u;
      let by = ty * 16u + lid.y * 2u;
      if (outW == sceneW && outH == sceneH && bx + 1u < outW && by + 1u < outH) {
        let gUv = vec2<f32>(f32(bx + 1u), f32(by + 1u)) * sp.sceneSize.zw;
        let wsA = textureGather(3, waterSurface, nearestSampler, gUv);
        let hit4 = wsA > vec4<f32>(0.001);
        foundW = any(hit4);
        hasDry = !all(hit4);
      } else {
        if (bx + 1u >= outW || by + 1u >= outH) {
          hasDry = true;
        }
        for (var dy = 0u; dy < 2u; dy++) {
          let py = by + dy;
          if (py >= outH) {
            continue;
          }
          for (var dx = 0u; dx < 2u; dx++) {
            let px = bx + dx;
            if (px >= outW) {
              continue;
            }
            let uv = (vec2<f32>(f32(px), f32(py)) + vec2<f32>(0.5)) * sp.reflSize.zw;
            let scenePx = clamp(vec2<i32>(uv * sp.sceneSize.xy), vec2<i32>(0), maxScenePx);
            if (textureLoad(waterSurface, scenePx, 0).a > 0.001) {
              foundW = true;
            } else {
              hasDry = true;
            }
          }
        }
      }
    }

    if (wantWet) {
      if (!scaleWetHalf) {
        let wetPx = vec2<u32>(tx * 8u + lid.x, ty * 8u + lid.y);
        if (wetPx.x < wetW && wetPx.y < wetH) {
          let uv = (vec2<f32>(wetPx) + vec2<f32>(0.5)) * sp.wetSize.zw;
          let scenePx = clamp(vec2<i32>(uv * sp.sceneSize.xy), vec2<i32>(0), maxScenePx);
          let nr = textureLoad(normalRoughness, scenePx, 0);
          if (nr.a > 0.01 && nr.b <= sp.trace.z) {
            foundWet = true;
          }
        }
      } else {
        let wbx = tx * 16u + lid.x * 2u;
        let wby = ty * 16u + lid.y * 2u;
        for (var dy = 0u; dy < 2u; dy++) {
          let wy = wby + dy;
          if (wy >= wetH) {
            continue;
          }
          for (var dx = 0u; dx < 2u; dx++) {
            let wx = wbx + dx;
            if (wx >= wetW) {
              continue;
            }
            let uv = (vec2<f32>(f32(wx), f32(wy)) + vec2<f32>(0.5)) * sp.wetSize.zw;
            let scenePx = clamp(vec2<i32>(uv * sp.sceneSize.xy), vec2<i32>(0), maxScenePx);
            let nr = textureLoad(normalRoughness, scenePx, 0);
            if (nr.a > 0.01 && nr.b <= sp.trace.z) {
              foundWet = true;
            }
          }
        }
      }
    }
  }

  let localBits = u32(foundW) | (u32(foundWet) << 1u) | (u32(hasDry) << 2u);
  if (localBits != 0u) {
    atomicOr(&wgFlags, localBits);
  }
  workgroupBarrier();

  if (lidx == 0u && tx < tilesX && ty < tilesY) {
    let flags = atomicLoad(&wgFlags);${SSR_CLASSIFY_COMMIT_WGSL}
  }
}
`;
  }

  return /* wgsl */ `enable subgroups;
${SSR_CLASSIFY_HEADER_WGSL}
// Two-tile-per-workgroup SIMD32+ classifier (64 threads = 2 independent 32-lane 16x16 tiles):
// halves threadgroup dispatch count (7,220 vs 14,440 WGs at Retina 2429x1518), pipelines both
// vertical textureGather quads per lane (ILP=2), and reduces via subgroupOr (SIMD32) or
// 5-step subgroupShuffleXor (Wave64+) with zero shared memory and zero barrier stalls.
@compute @workgroup_size(64, 1, 1)
fn csClassifyTiles(
  @builtin(workgroup_id) wid: vec3<u32>,
  @builtin(local_invocation_index) lidx: u32,
  @builtin(subgroup_invocation_id) sgId: u32,
  @builtin(subgroup_size) sgSize: u32,
) {
  let sg = select(min(subgroupBroadcastFirst(lidx) >> 5u, 1u), sgId >> 5u, sgSize >= 64u);
  let lane = sgId & 31u;
  let lx = lane & 7u;
  let ly = lane >> 3u;
  let tx = wid.x * 2u + sg;
  let ty = wid.y;
  let tilesX = u32(sp.tile.x);
  let tilesY = u32(sp.tile.y);
  let outW = u32(sp.reflSize.x);
  let outH = u32(sp.reflSize.y);
  let sceneW = u32(sp.sceneSize.x);
  let sceneH = u32(sp.sceneSize.y);
  let maxScenePx = vec2<i32>(i32(sceneW) - 1, i32(sceneH) - 1);
  let wetW = u32(sp.wetSize.x);
  let wetH = u32(sp.wetSize.y);
  let scaleWetHalf = wetW > tilesX * 8u;

  var foundW = false;
  var foundWet = false;
  var hasDry = false;
  let wantWet = sp.tile.w > 0.5;
  let wetOnly = sp.tile.w > 1.5;

  if (tx < tilesX && ty < tilesY) {
    let bx = tx * 16u + lx * 2u;
    let row0 = ly * 2u;
    let row1 = row0 + 1u;
    if (!wetOnly) {
      let by0 = ty * 16u + row0 * 2u;
      let by1 = ty * 16u + row1 * 2u;
      if (outW == sceneW && outH == sceneH && bx + 1u < outW && by1 + 1u < outH) {
        let gUv0 = vec2<f32>(f32(bx + 1u), f32(by0 + 1u)) * sp.sceneSize.zw;
        let gUv1 = vec2<f32>(f32(bx + 1u), f32(by1 + 1u)) * sp.sceneSize.zw;
        let wsA0 = textureGather(3, waterSurface, nearestSampler, gUv0);
        let wsA1 = textureGather(3, waterSurface, nearestSampler, gUv1);
        let hit0 = wsA0 > vec4<f32>(0.001);
        let hit1 = wsA1 > vec4<f32>(0.001);
        foundW = any(hit0) || any(hit1);
        hasDry = !all(hit0) || !all(hit1);
      } else {
        for (var subY = 0u; subY < 2u; subY++) {
          let by = ty * 16u + (row0 + subY) * 2u;
          if (bx + 1u >= outW || by + 1u >= outH) {
            hasDry = true;
          }
          for (var dy = 0u; dy < 2u; dy++) {
            let py = by + dy;
            if (py >= outH) {
              continue;
            }
            for (var dx = 0u; dx < 2u; dx++) {
              let px = bx + dx;
              if (px >= outW) {
                continue;
              }
              let uv = (vec2<f32>(f32(px), f32(py)) + vec2<f32>(0.5)) * sp.reflSize.zw;
              let scenePx = clamp(vec2<i32>(uv * sp.sceneSize.xy), vec2<i32>(0), maxScenePx);
              if (textureLoad(waterSurface, scenePx, 0).a > 0.001) {
                foundW = true;
              } else {
                hasDry = true;
              }
            }
          }
        }
      }
    }

    if (wantWet) {
      if (!scaleWetHalf) {
        let wx = tx * 8u + lx;
        let wy0 = ty * 8u + row0;
        let wy1 = ty * 8u + row1;
        if (wx < wetW && wy0 < wetH) {
          let uv0 = (vec2<f32>(f32(wx), f32(wy0)) + vec2<f32>(0.5)) * sp.wetSize.zw;
          let scenePx0 = clamp(vec2<i32>(uv0 * sp.sceneSize.xy), vec2<i32>(0), maxScenePx);
          let nr0 = textureLoad(normalRoughness, scenePx0, 0);
          if (nr0.a > 0.01 && nr0.b <= sp.trace.z) {
            foundWet = true;
          }
        }
        if (wx < wetW && wy1 < wetH) {
          let uv1 = (vec2<f32>(f32(wx), f32(wy1)) + vec2<f32>(0.5)) * sp.wetSize.zw;
          let scenePx1 = clamp(vec2<i32>(uv1 * sp.sceneSize.xy), vec2<i32>(0), maxScenePx);
          let nr1 = textureLoad(normalRoughness, scenePx1, 0);
          if (nr1.a > 0.01 && nr1.b <= sp.trace.z) {
            foundWet = true;
          }
        }
      } else {
        for (var subY = 0u; subY < 2u; subY++) {
          let wby = ty * 16u + (row0 + subY) * 2u;
          for (var dy = 0u; dy < 2u; dy++) {
            let wy = wby + dy;
            if (wy >= wetH) {
              continue;
            }
            for (var dx = 0u; dx < 2u; dx++) {
              let wx = bx + dx;
              if (wx >= wetW) {
                continue;
              }
              let uv = (vec2<f32>(f32(wx), f32(wy)) + vec2<f32>(0.5)) * sp.wetSize.zw;
              let scenePx = clamp(vec2<i32>(uv * sp.sceneSize.xy), vec2<i32>(0), maxScenePx);
              let nr = textureLoad(normalRoughness, scenePx, 0);
              if (nr.a > 0.01 && nr.b <= sp.trace.z) {
                foundWet = true;
              }
            }
          }
        }
      }
    }
  }

  let localBits = u32(foundW) | (u32(foundWet) << 1u) | (u32(hasDry) << 2u);
  var flags: u32 = 0u;
  if (sgSize == 32u) {
    flags = subgroupOr(localBits);
  } else {
    var b = localBits;
    b = b | subgroupShuffleXor(b, 1u);
    b = b | subgroupShuffleXor(b, 2u);
    b = b | subgroupShuffleXor(b, 4u);
    b = b | subgroupShuffleXor(b, 8u);
    b = b | subgroupShuffleXor(b, 16u);
    flags = b;
  }

  if (lane == 0u && tx < tilesX && ty < tilesY) {${SSR_CLASSIFY_COMMIT_WGSL}
  }
}
`;
}

/** Tile classifier building compact 16x16 active & transition-clear lists for indirect dispatch. */
export const SSR_CLASSIFY_WGSL = buildSsrClassifyWgsl(false);
/** Zero-barrier SIMD32+ subgroup tile classifier (`enable subgroups;`, Refs #4798). */
export const SSR_CLASSIFY_SUBGROUP_WGSL = buildSsrClassifyWgsl(true);
