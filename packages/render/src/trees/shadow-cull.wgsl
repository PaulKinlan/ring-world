// GPU per-cascade sun-cylinder culling and compaction compute shader for TreePass CSM shadows (#1067).
// Prepended with FRAME_UNIFORMS_WGSL and CYLINDER_MATH_WGSL.
// Uses MAX_CASCADES (4) x MAX_VARIANTS (64) = 256 buckets, writing DrawIndexedIndirectArgs using
// simplified LOD 1 meshes (falling back to LOD 0 when lod1IndexCount == 0).

const SHADOW_MAX_CASCADES: u32 = 4u;
const SHADOW_MAX_VARIANTS: u32 = 64u;
const SHADOW_BUCKET_COUNT: u32 = 256u; // 4 cascades x 64 variants
const SHADOW_CURSOR_OFFSET: u32 = 256u;
const SHADOW_BASE_OFFSET: u32 = 512u;
const SHADOW_MAX_INSTANCES_PER_TILE: u32 = 4096u;
const SHADOW_PLANT_TILE_EDGE_M: f32 = 256.0;
const SHADOW_MAX_PACKED_SCALE: f32 = 16.0;
const SHADOW_TWO_PI: f32 = 6.283185307179586;
const SHADOW_INV_65535: f32 = 1.0 / 65535.0;
const SHADOW_INV_4096: f32 = 1.0 / 4096.0;

struct ShadowCullConfig {
  // xyz: unit direction towards the star (camera-relative local frame), w: treeShadowReachM
  sunAndReach: vec4<f32>,
  // Per cascade (0..3): xyz = camera-relative sphere center (m), w = sphere radius (m)
  spheres: array<vec4<f32>, 4>,
  // x: variantCount, y: chunkCount, z: maxVisible, w: cascadeCount (1..3)
  countsAndCaps: vec4<u32>,
  // Per-cascade max normalized rank in [0, 1] (0 disables cascade)
  limits: vec4<f32>,
  // Per-cascade maximum emitted shadow instances (#1198)
  cascadeCaps: vec4<u32>,
  // Per-cascade minimum unpadded bound radius (m) to filter sub-texel saplings (cascades 0..3)
  minBoundR: vec4<f32>,
  // x: wrapped wind time (s), y: wind strength, zw: reserved
  windParams: vec4<f32>,
};

struct ShadowVariantInfo {
  header: vec4<u32>, // x: species, y: flags (bit 0 = meshReady), z: baseVertex, w: reserved
  lods: vec4<u32>,   // x: lod0FirstIndex, y: lod0IndexCount, z: lod1FirstIndex, w: lod1IndexCount
  dims: vec4<f32>,   // x: heightM, y: radiusM, z: boundRadiusM, w: reserved
};

struct ShadowVariantTable {
  entries: array<ShadowVariantInfo, 64>,
};

struct ShadowCullTile {
  // xy: camera-relative tile corner (ds, du) m; zw: periodic 4096 m anchor (s, u) for wind phase
  originAndAnchor: vec4<f32>,
  // x: poolSlotIndex, y: instanceCount, z: 4-bit cascade overlap mask, w: reserved
  slotInfo: vec4<u32>,
};

struct VisibleShadowTree {
  // x: camera-relative ds (m), y: camera-relative du (m), z: terrain h (m), w: uniform scale
  posScale: vec4<f32>,
  // x: cos(yaw), y: sin(yaw), z: precomputed primary wind sway (m, 0 on cascades >= 2), w: reserved
  yawAndSway: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> cfg: ShadowCullConfig;
@group(0) @binding(2) var<uniform> variants: ShadowVariantTable;
@group(0) @binding(3) var<storage, read> cullTiles: array<ShadowCullTile>;
@group(0) @binding(4) var<storage, read> chunks: array<u32>;
@group(0) @binding(5) var<storage, read> packedPool: array<vec4<u32>>;
@group(0) @binding(6) var<storage, read_write> counters: array<atomic<u32>>;
@group(0) @binding(7) var<storage, read_write> indirectArgs: array<u32>;
@group(0) @binding(8) var<storage, read_write> visibleInstances: array<VisibleShadowTree>;

struct ShadowEval {
  cascadeMask: u32,
  variantSlot: u32,
  ds: f32,
  du: f32,
  h: f32,
  scale: f32,
  baseHeight: f32,
  yaw: f32,
  phase: f32,
};

fn evaluateShadowPacked(tile: ShadowCullTile, raw: vec4<u32>, needAngles: bool) -> ShadowEval {
  var res: ShadowEval;
  res.cascadeMask = 0u;

  let cCount = min(cfg.countsAndCaps.w, SHADOW_MAX_CASCADES);
  // Reject rank-thinned or disabled cascades before unpacking coordinates or cylinder projection.
  var effMask = tile.slotInfo.z & ((1u << cCount) - 1u);
  let rankNorm = f32((raw.w >> 18u) & 0xfffu) * SHADOW_INV_4096;
  if (cfg.limits.x <= 0.0 || rankNorm > cfg.limits.x) {
    effMask = effMask & ~1u;
  }
  if (cfg.limits.y <= 0.0 || rankNorm > cfg.limits.y) {
    effMask = effMask & ~2u;
  }
  if (cfg.limits.z <= 0.0 || rankNorm > cfg.limits.z) {
    effMask = effMask & ~4u;
  }
  if (cfg.limits.w <= 0.0 || rankNorm > cfg.limits.w) {
    effMask = effMask & ~8u;
  }
  if (effMask == 0u) {
    return res;
  }

  let vSlot = raw.w & 0xffu;
  if (vSlot >= cfg.countsAndCaps.x || vSlot >= SHADOW_MAX_VARIANTS) {
    return res;
  }
  let vInfo = variants.entries[vSlot];
  if ((vInfo.header.y & 1u) == 0u || (vInfo.lods.w == 0u && vInfo.lods.y == 0u)) {
    return res;
  }

  let scale = f32((raw.z >> 16u) & 0xffffu) * SHADOW_INV_65535 * SHADOW_MAX_PACKED_SCALE;
  if (!(scale > 0.0)) {
    return res;
  }

  // Filter sub-texel saplings per cascade before cylinder projection.
  let rawBoundR = vInfo.dims.z * scale;
  if (rawBoundR < cfg.minBoundR.y) {
    effMask = effMask & ~2u;
  }
  if (rawBoundR < cfg.minBoundR.z) {
    effMask = effMask & ~4u;
  }
  if (rawBoundR < cfg.minBoundR.w) {
    effMask = effMask & ~8u;
  }
  if (effMask == 0u) {
    return res;
  }

  let localDs = f32(raw.x & 0xffffu) * SHADOW_INV_65535 * SHADOW_PLANT_TILE_EDGE_M;
  let localDu = f32((raw.x >> 16u) & 0xffffu) * SHADOW_INV_65535 * SHADOW_PLANT_TILE_EDGE_M;
  let h = bitcast<f32>(raw.y);
  let ds = tile.originAndAnchor.x + localDs;
  let du = tile.originAndAnchor.y + localDu;
  let heightM = vInfo.dims.x * scale;
  let boundR = rawBoundR * 1.12 + 1.5;
  let centerH = h + 0.5 * heightM;
  let camRelCenter = cylinderCamRelPos(ds, du, centerH, frame.cameraRing.z, frame.ring.x);

  let sun = cfg.sunAndReach.xyz;
  let reach = cfg.sunAndReach.w;
  var hitMask: u32 = 0u;

  for (var c = 0u; c < cCount; c++) {
    let bit = 1u << c;
    if ((effMask & bit) == 0u) {
      continue;
    }
    let sph = cfg.spheres[c];
    let rel = camRelCenter - sph.xyz;
    let rSum = sph.w + boundR;
    let proj = dot(rel, sun);
    if (proj < -rSum || proj > rSum + reach) {
      continue;
    }
    let perpSq = max(0.0, dot(rel, rel) - proj * proj);
    if (perpSq <= rSum * rSum) {
      hitMask = hitMask | bit;
    }
  }

  if (hitMask == 0u) {
    return res;
  }

  res.cascadeMask = hitMask;
  res.variantSlot = vSlot;
  res.ds = ds;
  res.du = du;
  res.h = h;
  res.scale = scale;
  res.baseHeight = vInfo.dims.x;
  if (needAngles) {
    res.yaw = f32(raw.z & 0xffffu) * SHADOW_INV_65535 * SHADOW_TWO_PI;
    if ((hitMask & 3u) != 0u && cfg.windParams.y > 0.0) {
      let anchorS = tile.originAndAnchor.z + localDs;
      let anchorU = tile.originAndAnchor.w + localDu;
      res.phase = fract(sin(anchorS * 0.0713 + anchorU * 0.1137) * 43758.5453) * SHADOW_TWO_PI;
    }
  }
  return res;
}

var<workgroup> wgCounts: array<atomic<u32>, SHADOW_BUCKET_COUNT>;

@compute @workgroup_size(64)
fn csShadowClear(@builtin(global_invocation_id) gid: vec3<u32>) {
  let b = gid.x;
  if (b >= SHADOW_BUCKET_COUNT) {
    return;
  }
  atomicStore(&counters[b], 0u);
  atomicStore(&counters[SHADOW_CURSOR_OFFSET + b], 0u);
  atomicStore(&counters[SHADOW_BASE_OFFSET + b], 0u);
  let ao = b * 5u;
  indirectArgs[ao] = 0u;
  indirectArgs[ao + 1u] = 0u;
  indirectArgs[ao + 2u] = 0u;
  indirectArgs[ao + 3u] = 0u;
  indirectArgs[ao + 4u] = 0u;
}

@compute @workgroup_size(64)
fn csShadowCount(
  @builtin(workgroup_id) wid: vec3<u32>,
  @builtin(local_invocation_id) lid: vec3<u32>,
) {
  for (var i = lid.x; i < SHADOW_BUCKET_COUNT; i += 64u) {
    atomicStore(&wgCounts[i], 0u);
  }
  workgroupBarrier();

  let chunkIdx = wid.x;
  if (chunkIdx < cfg.countsAndCaps.y) {
    let packedChunk = chunks[chunkIdx];
    let tileIdx = packedChunk & 0xffffu;
    let subChunk = packedChunk >> 16u;
    let tile = cullTiles[tileIdx];
    let localIdx = subChunk * 64u + lid.x;
    if (localIdx < tile.slotInfo.y) {
      let raw = packedPool[tile.slotInfo.x * SHADOW_MAX_INSTANCES_PER_TILE + localIdx];
      let ev = evaluateShadowPacked(tile, raw, false);
      if (ev.cascadeMask != 0u) {
        let cCount = min(cfg.countsAndCaps.w, SHADOW_MAX_CASCADES);
        for (var c = 0u; c < cCount; c++) {
          if ((ev.cascadeMask & (1u << c)) != 0u) {
            atomicAdd(&wgCounts[c * SHADOW_MAX_VARIANTS + ev.variantSlot], 1u);
          }
        }
      }
    }
  }
  workgroupBarrier();

  for (var i = lid.x; i < SHADOW_BUCKET_COUNT; i += 64u) {
    let n = atomicLoad(&wgCounts[i]);
    if (n > 0u) {
      atomicAdd(&counters[i], n);
    }
  }
}

@compute @workgroup_size(1)
fn csShadowPrefix() {
  let maxVis = cfg.countsAndCaps.z;
  let cCount = min(cfg.countsAndCaps.w, SHADOW_MAX_CASCADES);
  var running: u32 = 0u;
  for (var c = 0u; c < cCount; c++) {
    let cascadeLimit = cfg.cascadeCaps[c];
    var cascadeUsed: u32 = 0u;
    for (var v = 0u; v < SHADOW_MAX_VARIANTS; v++) {
      let b = c * SHADOW_MAX_VARIANTS + v;
      let rawCount = atomicLoad(&counters[b]);
      let availGlobal = select(0u, maxVis - running, running < maxVis);
      let availCascade = select(0u, cascadeLimit - cascadeUsed, cascadeUsed < cascadeLimit);
      let capped = min(rawCount, min(availGlobal, availCascade));
      atomicStore(&counters[SHADOW_BASE_OFFSET + b], running);
      atomicStore(&counters[b], capped);
      running += capped;
      cascadeUsed += capped;

      let vInfo = variants.entries[v];
      // Use simplified LOD 1 across all active shadow cascades (falling back to LOD 0 only when
      // lod1IndexCount == 0) to keep PCF-filtered tree shadows crisp at 3-4x lower vertex cost (#1198).
      let useLod1 = vInfo.lods.w > 0u;
      let idxCount = select(vInfo.lods.y, vInfo.lods.w, useLod1);
      let firstIdx = select(vInfo.lods.x, vInfo.lods.z, useLod1);
      let ao = b * 5u;
      indirectArgs[ao] = idxCount;
      indirectArgs[ao + 1u] = select(0u, capped, idxCount > 0u);
      indirectArgs[ao + 2u] = firstIdx;
      indirectArgs[ao + 3u] = vInfo.header.z;
      indirectArgs[ao + 4u] = 0u;
    }
  }
}

@compute @workgroup_size(64)
fn csShadowScatter(
  @builtin(workgroup_id) wid: vec3<u32>,
  @builtin(local_invocation_id) lid: vec3<u32>,
) {
  let chunkIdx = wid.x;
  if (chunkIdx >= cfg.countsAndCaps.y) {
    return;
  }
  let packedChunk = chunks[chunkIdx];
  let tileIdx = packedChunk & 0xffffu;
  let subChunk = packedChunk >> 16u;
  let tile = cullTiles[tileIdx];
  let localIdx = subChunk * 64u + lid.x;
  if (localIdx >= tile.slotInfo.y) {
    return;
  }
  let raw = packedPool[tile.slotInfo.x * SHADOW_MAX_INSTANCES_PER_TILE + localIdx];
  let ev = evaluateShadowPacked(tile, raw, true);
  if (ev.cascadeMask == 0u) {
    return;
  }
  let cy = cos(ev.yaw);
  let sy = sin(ev.yaw);
  var primarySway = 0.0;
  if ((ev.cascadeMask & 3u) != 0u && cfg.windParams.y > 0.0) {
    let amp = cfg.windParams.y * max(0.4, ev.scale * (ev.baseHeight * 0.06));
    primarySway = sin(cfg.windParams.x * 1.15 + ev.phase) * (0.28 * amp);
  }
  let cCount = min(cfg.countsAndCaps.w, SHADOW_MAX_CASCADES);
  for (var c = 0u; c < cCount; c++) {
    if ((ev.cascadeMask & (1u << c)) != 0u) {
      let b = c * SHADOW_MAX_VARIANTS + ev.variantSlot;
      let limit = atomicLoad(&counters[b]);
      let idx = atomicAdd(&counters[SHADOW_CURSOR_OFFSET + b], 1u);
      if (idx < limit) {
        let base = atomicLoad(&counters[SHADOW_BASE_OFFSET + b]);
        let swayAmt = select(0.0, primarySway, c <= 1u);
        visibleInstances[base + idx] = VisibleShadowTree(
          vec4<f32>(ev.ds, ev.du, ev.h, ev.scale),
          vec4<f32>(cy, sy, swayAmt, 0.0),
        );
      }
    }
  }
}
