// GPU frustum + LOD band + rank-thinning compaction compute shader (prepended with
// FRAME_UNIFORMS_WGSL and CYLINDER_MATH_WGSL). Splits non-fading opaque trees from the narrow
// 20% cross-fade ramps so the opaque render pipeline has no `discard` (preserving hardware HSR
// and early-Z rejection on TBDR GPUs such as Apple Metal 3). Keeps firstInstance = 0 in every
// indirect draw command for WebGPU core spec compatibility.

alias cf16 = f32;

const MAX_VARIANTS: u32 = 64u;
// Buckets:
//   0..63    Band 0 (LOD 0 full) opaque (no discard)
//   64..127  Band 1 (LOD 1 simple) opaque (no discard)
//   128..191 Band 0 (LOD 0 full) dither cross-fade
//   192..255 Band 1 (LOD 1 simple) dither cross-fade
//   256..319 Band 2 impostor billboards
const MESH_BUCKET_COUNT: u32 = 256u;
const BUCKET_COUNT: u32 = 320u;
const CURSOR_OFFSET: u32 = 320u;
const BASE_OFFSET: u32 = 640u;
const IMPOSTOR_ARGS_U32_OFFSET: u32 = 1280u; // 256 * 5 u32s for mesh DrawIndexedIndirectArgs
const IMPOSTOR_INDEXED_ARGS_U32_OFFSET: u32 = 1536u; // + 64 * 4 u32s of DrawIndirectArgs
const MAX_INSTANCES_PER_TILE: u32 = 4096u;
const PLANT_TILE_EDGE_M: f32 = 256.0;
const MAX_PACKED_SCALE: f32 = 16.0;
const TWO_PI: f32 = 6.283185307179586;
const INV_65535: f32 = 1.0 / 65535.0;
const INV_1023: f32 = 1.0 / 1023.0;
const INV_4096: f32 = 1.0 / 4096.0;
const IMP_MID_KEEP: f32 = 0.5;
const IMP_FAR_KEEP: f32 = 0.2;
const IMP_ULTRA_KEEP: f32 = 0.1;
const OPAQUE_THRESHOLD: f32 = 0.999;
const MAX_VISIBLE_MESH_SLOTS: u32 = 32768u;
const MESH_AUX_STRIDE: u32 = 2u;
const IMP_AUX_OFFSET: u32 = 65536u;
const IMP_AUX_STRIDE: u32 = 1u;
const IMPOSTOR_AZIMUTHS: f32 = 8.0;
const ELEV_LOW_RAD: f32 = 0.17453292519943295;  // 10 deg
const ELEV_HIGH_RAD: f32 = 0.9075712110370514;  // 52 deg

struct CullTreeParams {
  wind: vec4<f32>,
  windOrigin: vec4<f32>,
};

struct CullConfig {
  plane0: vec4<f32>,
  plane1: vec4<f32>,
  plane2: vec4<f32>,
  plane3: vec4<f32>,
  plane4: vec4<f32>,
  // fullFadeStart, fullEnd, simpleFadeStart, simpleEnd
  meshBands: vec4<f32>,
  // denseFadeStart, denseEnd, midFadeStart, midEnd
  impThinBands: vec4<f32>,
  // farFadeStart, farEnd, ultraFadeStart (0 on ground), ultraEnd (0 on ground)
  impFarBands: vec4<f32>,
  // x: variantCount, y: chunkCount, z: maxVisibleMesh, w: maxVisibleImpostor
  countsAndCaps: vec4<u32>,
  // x: frustumCull (0 or 1), yzw: unused
  options: vec4<u32>,
  // x: flags (bit 0 = enabled, bit 1 = usePrevViewProj), y: mipCount, z: mip0Width, w: mip0Height
  hizControl: vec4<u32>,
  // x: biasEpsilon, y: windStrength, zw: unused
  hizTuning: vec4<f32>,
};

struct VariantInfo {
  // x: species, y: flags (bit 0 = meshReady, bit 1 = impostorReady), z: baseVertex, w: reserved
  header: vec4<u32>,
  // x: lod0FirstIndex, y: lod0IndexCount, z: lod1FirstIndex, w: lod1IndexCount
  lods: vec4<u32>,
  // x: heightM, y: radiusM, z: boundRadiusM, w: reserved
  dims: vec4<f32>,
};

struct VariantTable {
  entries: array<VariantInfo, 64>,
};

struct CullTile {
  // xy: camera-relative tile corner (ds, du) m; zw: periodic 4096 m anchor (s, u) for wind phase
  originAndAnchor: vec4<f32>,
  // x: poolSlotIndex, y: activePrefixCount, z: bandMask, w: arrivalFadeU16 (0 = opaque)
  slotInfo: vec4<u32>,
};

struct VisibleTree {
  // x: camera-relative ds (m), y: camera-relative du (m), z: terrain h (m), w: uniform scale
  posScale: vec4<f32>,
  // x: yaw (rad), y: tint (0..1), z: signed fadeCode (-1..1), w: deterministic wind phase (rad)
  yawTintFadePhase: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> cfg: CullConfig;
@group(0) @binding(2) var<uniform> variants: VariantTable;
@group(0) @binding(3) var<storage, read> cullTiles: array<CullTile>;
@group(0) @binding(4) var<storage, read> chunks: array<u32>;
@group(0) @binding(5) var<storage, read> packedPool: array<vec4<u32>>;
@group(0) @binding(6) var<storage, read_write> counters: array<atomic<u32>>;
@group(0) @binding(7) var<storage, read_write> indirectArgs: array<u32>;
@group(0) @binding(8) var<storage, read_write> visibleInstances: array<VisibleTree>;
@group(0) @binding(9) var<uniform> treeParams: CullTreeParams;
@group(0) @binding(10) var<storage, read_write> visibleAux: array<vec4<f32>>;
@group(0) @binding(11) var hizTex: texture_2d<f32>;

fn treeSincSafe(x: f32) -> f32 {
  let ax = abs(x);
  if (ax < 0.08) {
    let x2 = x * x;
    return 1.0 - x2 * (1.0 / 6.0 - x2 / 120.0);
  }
  return sin(x) / x;
}

fn ramp01H(edge0: f32, edge1: f32, x: f32) -> cf16 {
  let span = edge1 - edge0;
  if (span <= 0.0) {
    return select(cf16(0.0), cf16(1.0), x >= edge1);
  }
  return cf16(clamp((x - edge0) / span, 0.0, 1.0));
}

fn sphereInsideFrustum(center: vec3<f32>, radius: f32) -> bool {
  if (cfg.options.x == 0u) {
    return true;
  }
  if (!(dot(cfg.plane0.xyz, center) + cfg.plane0.w >= -radius)) { return false; }
  if (!(dot(cfg.plane1.xyz, center) + cfg.plane1.w >= -radius)) { return false; }
  if (!(dot(cfg.plane2.xyz, center) + cfg.plane2.w >= -radius)) { return false; }
  if (!(dot(cfg.plane3.xyz, center) + cfg.plane3.w >= -radius)) { return false; }
  if (!(dot(cfg.plane4.xyz, center) + cfg.plane4.w >= -radius)) { return false; }
  return true;
}

fn isTreeOccludedByHiZ(aabbMin: vec3<f32>, aabbMax: vec3<f32>) -> bool {
  let flags = cfg.hizControl.x;
  if ((flags & 1u) == 0u || cfg.hizControl.y == 0u) {
    return false;
  }
  let usePrev = (flags & 2u) != 0u;
  var vp = frame.viewProj;
  if (usePrev) {
    vp = frame.prevViewProj;
    // Reject prev-frame screen-edge straddling trees so rapid camera pans never pop.
    var pMin = vec2<f32>(1.0, 1.0);
    var pMax = vec2<f32>(-1.0, -1.0);
    for (var c: u32 = 0u; c < 8u; c = c + 1u) {
      let p = vec3<f32>(
        select(aabbMin.x, aabbMax.x, (c & 1u) != 0u),
        select(aabbMin.y, aabbMax.y, (c & 2u) != 0u),
        select(aabbMin.z, aabbMax.z, (c & 4u) != 0u),
      );
      let clip = vp * vec4<f32>(p, 1.0);
      if (clip.w <= 1e-4 || clip.z >= clip.w) {
        return false;
      }
      let ndc = clip.xy / clip.w;
      pMin = min(pMin, ndc);
      pMax = max(pMax, ndc);
    }
    if (pMin.x < -0.98 || pMax.x > 0.98 || pMin.y < -0.98 || pMax.y > 0.98) {
      return false;
    }
  }
  return isAabbOccludedByHiZ(
    aabbMin,
    aabbMax,
    vp,
    hizTex,
    vec2<f32>(f32(cfg.hizControl.z), f32(cfg.hizControl.w)),
    cfg.hizControl.y,
    cfg.hizTuning.x,
  );
}

struct EvalResult {
  // bit 0 = full opaque, bit 1 = simple opaque, bit 2 = full fade, bit 3 = simple fade, bit 4 = impostor
  bucketMask: u32,
  variantSlot: u32,
  ds: f32,
  du: f32,
  h: f32,
  scale: f32,
  yaw: f32,
  tint: cf16,
  phase: f32,
  fadeFull: cf16,
  fadeSimple: cf16,
  fadeImpostor: cf16,
  arcX: f32,
  arcZ: f32,
  sinTheta: f32,
  twoSinHalfSq: f32,
  heightM0: f32,
};

fn evaluatePacked(tile: CullTile, raw: vec4<u32>, needPhase: bool) -> EvalResult {
  var res: EvalResult;
  res.bucketMask = 0u;

  let vSlot = raw.w & 0xffu;
  if (vSlot >= cfg.countsAndCaps.x || vSlot >= MAX_VARIANTS) {
    return res;
  }
  let vInfo = variants.entries[vSlot];
  let readyFlags = vInfo.header.y;
  let tileMask = tile.slotInfo.z;
  let meshReady = (readyFlags & 1u) != 0u;
  let impReady = (readyFlags & 2u) != 0u;
  let meshAllowed = meshReady && (tileMask & 3u) != 0u;
  let impAllowed = impReady && (tileMask & 4u) != 0u;
  if (!meshAllowed && !impAllowed) {
    return res;
  }

  let fullFadeStart = cfg.meshBands.x;
  let fullEnd = cfg.meshBands.y;
  let simpleFadeStart = cfg.meshBands.z;
  let simpleEnd = cfg.meshBands.w;
  let impEnd = cfg.impFarBands.y;
  let hasUltra = cfg.impFarBands.w > 0.0;

  // Tighten per-tree outer distance using its exact rank-thinning tier before unpacking
  // coordinates or running trig/frustum math, rejecting thinned-out distant trees early (#736).
  let rankNorm = f32((raw.w >> 18u) & 0xfffu) * INV_4096;
  var impTierEnd = impEnd;
  if (impAllowed) {
    if (rankNorm >= IMP_MID_KEEP) {
      impTierEnd = min(impEnd, max(simpleEnd, cfg.impThinBands.y));
    } else if (rankNorm >= IMP_FAR_KEEP) {
      impTierEnd = min(impEnd, max(simpleEnd, cfg.impThinBands.w));
    } else if (hasUltra && rankNorm >= IMP_ULTRA_KEEP) {
      impTierEnd = min(impEnd, max(simpleEnd, cfg.impFarBands.w));
    }
  }
  let meshMaxEnd = select(fullEnd, max(fullEnd, simpleEnd), (tileMask & 2u) != 0u);
  let maxDistM = select(
    select(0.0, meshMaxEnd, meshAllowed),
    select(impTierEnd, max(meshMaxEnd, impTierEnd), meshAllowed),
    impAllowed,
  );
  if (!(maxDistM > 0.0)) {
    return res;
  }
  let maxDistSq = maxDistM * maxDistM;

  let localDs = f32(raw.x & 0xffffu) * INV_65535 * PLANT_TILE_EDGE_M;
  let localDu = f32((raw.x >> 16u) & 0xffffu) * INV_65535 * PLANT_TILE_EDGE_M;
  let h = bitcast<f32>(raw.y);
  let scale = f32((raw.z >> 16u) & 0xffffu) * INV_65535 * MAX_PACKED_SCALE;

  let ds = tile.originAndAnchor.x + localDs;
  let du = tile.originAndAnchor.y + localDu;
  let camH = frame.cameraRing.z;
  let R = max(1000.0, frame.ring.x);
  // Exact zero-trig distance lower bounds on the inner ring cylinder (#794):
  // dist^2 >= du^2 + (h - camH)^2 everywhere, and for |ds| <= 0.05 * R law-of-cosines chord
  // bound adds >= 0.999 * (max(0, 1 - max(camH, h) / R))^2 * ds^2 before any sincSafe/sqrt.
  let dh = h - camH;
  let duDhSq = du * du + dh * dh;
  if (!(duDhSq < maxDistSq)) {
    return res;
  }
  if (abs(ds) <= 0.05 * R) {
    let rScale = max(0.0, 1.0 - max(camH, h) / R);
    if (duDhSq + 0.999 * (rScale * rScale) * (ds * ds) >= maxDistSq) {
      return res;
    }
  }
  let heightM = vInfo.dims.x * scale;
  let boundR = vInfo.dims.z * scale;

  // Evaluate inner-cylinder trig once and reuse for both base distance and bounding-sphere center.
  let theta = ds / R;
  let halfTheta = 0.5 * theta;
  let s1 = treeSincSafe(theta);
  let s2 = treeSincSafe(halfTheta);
  let sinTheta = theta * s1;
  let sinHalf = halfTheta * s2;
  let twoSinHalfSq = 2.0 * sinHalf * sinHalf;
  let arcX = ds * s1;
  let arcZ = ds * (s2 * sinHalf);
  let baseCamRel = vec3<f32>(
    arcX - h * sinTheta,
    du,
    dh + arcZ - h * twoSinHalfSq,
  );
  let distSq = dot(baseCamRel, baseCamRel);
  if (!(distSq < maxDistSq)) {
    return res;
  }
  if (!meshAllowed && distSq < simpleFadeStart * simpleFadeStart) {
    return res;
  }
  let distM = sqrt(distSq);

  // Exact frustum cull at constant 1.0x true world scale (trees never shrink or grow with distance).
  let centerH = h + 0.5 * heightM;
  let centerCamRel = vec3<f32>(
    arcX - centerH * sinTheta,
    du,
    (centerH - camH) + arcZ - centerH * twoSinHalfSq,
  );
  let cullR = boundR * 1.12 + 2.0;
  if (!sphereInsideFrustum(centerCamRel, cullR)) {
    return res;
  }
  if ((cfg.hizControl.x & 1u) != 0u && cfg.hizControl.y > 0u) {
    let radiusM = vInfo.dims.y * scale;
    let cosTheta = 1.0 - twoSinHalfSq;
    let swayPadM = cfg.hizTuning.y * (max(0.4, heightM * 0.06) * 1.2 + 0.1);
    let envR = max(radiusM, boundR);
    let rootSkirtM = max(1.0, heightM * 0.15);
    let topPadM = max(0.5, heightM * 0.05);
    let radMin = min(-rootSkirtM, 0.5 * heightM - envR);
    let radMax = max(heightM + topPadM, 0.5 * heightM + envR) + swayPadM * 0.25;
    let aabbCenterH = h + 0.5 * (radMin + radMax);
    let aabbCenter = vec3<f32>(
      arcX - aabbCenterH * sinTheta,
      du,
      (aabbCenterH - camH) + arcZ - aabbCenterH * twoSinHalfSq,
    );
    let halfTan = envR + swayPadM + 0.5;
    let halfRadial = 0.5 * (radMax - radMin);
    let absCos = abs(cosTheta);
    let absSin = abs(sinTheta);
    let ext = vec3<f32>(
      halfTan * absCos + halfRadial * absSin,
      halfTan,
      halfTan * absSin + halfRadial * absCos,
    );
    if (isTreeOccludedByHiZ(aabbCenter - ext, aabbCenter + ext)) {
      return res;
    }
  }

  var mask: u32 = 0u;
  let opaqueThreshH = cf16(OPAQUE_THRESHOLD);
  let minFadeH = cf16(0.001);
  let rawTileFade = tile.slotInfo.w;
  let tileFade = select(
    cf16(1.0),
    cf16(f32(rawTileFade) * INV_65535),
    rawTileFade > 0u && rawTileFade < 65535u,
  );
  let t01 = select(cf16(0.0), ramp01H(fullFadeStart, fullEnd, distM), meshAllowed && distM < fullEnd);
  let t12 = select(
    cf16(0.0),
    ramp01H(simpleFadeStart, simpleEnd, distM),
    distM >= simpleFadeStart && distM < simpleEnd,
  );

  if (meshReady && (tileMask & 1u) != 0u && vInfo.lods.y > 0u && distM < fullEnd) {
    let wFull = (cf16(1.0) - t01) * tileFade;
    if (wFull >= opaqueThreshH) {
      mask = mask | 1u;
      res.fadeFull = cf16(1.0);
    } else if (wFull > minFadeH) {
      mask = mask | 4u;
      res.fadeFull = wFull;
    }
  }

  if (
    meshReady &&
    (tileMask & 2u) != 0u &&
    vInfo.lods.w > 0u &&
    distM >= fullFadeStart &&
    distM < simpleEnd
  ) {
    if (distM < fullEnd) {
      let wIn = t01 * tileFade;
      if (wIn >= opaqueThreshH) {
        mask = mask | 2u;
        res.fadeSimple = cf16(1.0);
      } else if (wIn > minFadeH) {
        mask = mask | 8u;
        res.fadeSimple = -wIn;
      }
    } else if (!impReady) {
      // Impostor atlas is still baking for this newly-seen variant; hold Band 1 solid
      // across the cross-fade ramp instead of dithering trees into thin air.
      if (tileFade >= opaqueThreshH) {
        mask = mask | 2u;
        res.fadeSimple = cf16(1.0);
      } else if (tileFade > minFadeH) {
        mask = mask | 8u;
        res.fadeSimple = tileFade;
      }
    } else {
      let wOut = (cf16(1.0) - t12) * tileFade;
      if (wOut >= opaqueThreshH) {
        mask = mask | 2u;
        res.fadeSimple = cf16(1.0);
      } else if (wOut > minFadeH) {
        mask = mask | 8u;
        res.fadeSimple = wOut;
      }
    }
  }

  if (impAllowed && distM >= simpleFadeStart && distM < impTierEnd) {
    if (distM < simpleEnd) {
      let wImpIn = t12 * tileFade;
      if (wImpIn > minFadeH) {
        mask = mask | 16u;
        res.fadeImpostor = -wImpIn;
      }
    } else {
      // Pure stochastic IGN dither thinning at constant 1.0x world scale (zero tree shrinking/growing).
      // Evaluate only this tree's active rank-thinning ramp instead of all four tiers (#736).
      var keepOut = cf16(0.0);
      if (rankNorm >= IMP_MID_KEEP) {
        keepOut = cf16(1.0) - ramp01H(cfg.impThinBands.x, cfg.impThinBands.y, distM);
      } else if (rankNorm >= IMP_FAR_KEEP) {
        keepOut = cf16(1.0) - ramp01H(cfg.impThinBands.z, cfg.impThinBands.w, distM);
      } else if (hasUltra && rankNorm >= IMP_ULTRA_KEEP) {
        keepOut = cf16(1.0) - ramp01H(cfg.impFarBands.z, cfg.impFarBands.w, distM);
      } else {
        keepOut = cf16(1.0) - ramp01H(cfg.impFarBands.x, impEnd, distM);
      }
      let wImpOut = keepOut * tileFade;
      if (wImpOut > minFadeH) {
        mask = mask | 16u;
        res.fadeImpostor = wImpOut;
      }
    }
  }

  if (mask == 0u) {
    return res;
  }

  res.bucketMask = mask;
  res.variantSlot = vSlot;
  if (needPhase) {
    let yaw = f32(raw.z & 0xffffu) * INV_65535 * TWO_PI;
    let tint = cf16(f32((raw.w >> 8u) & 0x3ffu) * INV_1023);
    let anchorS = tile.originAndAnchor.z + localDs;
    let anchorU = tile.originAndAnchor.w + localDu;
    res.ds = ds;
    res.du = du;
    res.h = h;
    res.scale = scale;
    res.yaw = yaw;
    res.tint = tint;
    res.phase = fract(anchorS * 0.0731 + anchorU * 0.1193 + yaw * 0.15915) * TWO_PI;
    res.arcX = arcX;
    res.arcZ = arcZ;
    res.sinTheta = sinTheta;
    res.twoSinHalfSq = twoSinHalfSq;
    res.heightM0 = vInfo.dims.x;
  }
  return res;
}

@compute @workgroup_size(64)
fn csClear(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x;
  if (i < BUCKET_COUNT) {
    atomicStore(&counters[i], 0u);
    atomicStore(&counters[CURSOR_OFFSET + i], 0u);
    atomicStore(&counters[BASE_OFFSET + i], 0u);
  }
}

const CHUNK_MASK_OFFSET: u32 = 960u;

var<workgroup> localCounts: array<atomic<u32>, 320>;
var<workgroup> wgLaneMasks: array<atomic<u32>, 2>;
var<workgroup> wgScatterMask: array<u32, 2>;

@compute @workgroup_size(64)
fn csCount(
  @builtin(workgroup_id) wgId: vec3<u32>,
  @builtin(local_invocation_id) localId: vec3<u32>,
) {
  // wgId.x and tileMask are uniform across the workgroup; skip inactive band groups (typically
  // 4 of 5 groups on distant impostor-only tiles) and skip global flushes on empty chunks (#794).
  if (wgId.x >= cfg.countsAndCaps.y) {
    return;
  }
  let packedChunk = chunks[wgId.x];
  let tileIdx = packedChunk & 0xffffu;
  let tile = cullTiles[tileIdx];
  let tileMask = tile.slotInfo.z;
  let hasFull = (tileMask & 1u) != 0u;
  let hasSimple = (tileMask & 2u) != 0u;
  let hasImp = (tileMask & 4u) != 0u;
  if (!(hasFull || hasSimple || hasImp)) {
    if (localId.x < 2u) {
      atomicStore(&counters[CHUNK_MASK_OFFSET + wgId.x * 2u + localId.x], 0u);
    }
    return;
  }

  let activeVars = min(cfg.countsAndCaps.x, MAX_VARIANTS);
  if (localId.x < 2u) {
    atomicStore(&wgLaneMasks[localId.x], 0u);
  }
  if (localId.x < activeVars) {
    if (hasFull) {
      atomicStore(&localCounts[localId.x], 0u);
      atomicStore(&localCounts[MAX_VARIANTS * 2u + localId.x], 0u);
    }
    if (hasSimple) {
      atomicStore(&localCounts[MAX_VARIANTS + localId.x], 0u);
      atomicStore(&localCounts[MAX_VARIANTS * 3u + localId.x], 0u);
    }
    if (hasImp) {
      atomicStore(&localCounts[MESH_BUCKET_COUNT + localId.x], 0u);
    }
  }
  workgroupBarrier();

  let localIdx = ((packedChunk >> 16u) << 6u) + localId.x;
  if (localIdx < tile.slotInfo.y) {
    let raw = packedPool[tile.slotInfo.x * MAX_INSTANCES_PER_TILE + localIdx];
    let ev = evaluatePacked(tile, raw, false);
    let m = ev.bucketMask;
    if (m != 0u) {
      atomicOr(&wgLaneMasks[localId.x >> 5u], 1u << (localId.x & 31u));
      if ((m & 1u) != 0u) { atomicAdd(&localCounts[ev.variantSlot], 1u); }
      if ((m & 2u) != 0u) { atomicAdd(&localCounts[MAX_VARIANTS + ev.variantSlot], 1u); }
      if ((m & 4u) != 0u) { atomicAdd(&localCounts[MAX_VARIANTS * 2u + ev.variantSlot], 1u); }
      if ((m & 8u) != 0u) { atomicAdd(&localCounts[MAX_VARIANTS * 3u + ev.variantSlot], 1u); }
      if ((m & 16u) != 0u) { atomicAdd(&localCounts[MESH_BUCKET_COUNT + ev.variantSlot], 1u); }
    }
  }
  workgroupBarrier();

  if (localId.x < 2u) {
    atomicStore(
      &counters[CHUNK_MASK_OFFSET + wgId.x * 2u + localId.x],
      atomicLoad(&wgLaneMasks[localId.x]),
    );
  }
  if ((atomicLoad(&wgLaneMasks[0]) | atomicLoad(&wgLaneMasks[1])) == 0u) {
    return;
  }
  if (localId.x < activeVars) {
    if (hasFull) {
      let c0 = atomicLoad(&localCounts[localId.x]);
      if (c0 > 0u) { atomicAdd(&counters[localId.x], c0); }
      let b2 = MAX_VARIANTS * 2u + localId.x;
      let c2 = atomicLoad(&localCounts[b2]);
      if (c2 > 0u) { atomicAdd(&counters[b2], c2); }
    }
    if (hasSimple) {
      let b1 = MAX_VARIANTS + localId.x;
      let c1 = atomicLoad(&localCounts[b1]);
      if (c1 > 0u) { atomicAdd(&counters[b1], c1); }
      let b3 = MAX_VARIANTS * 3u + localId.x;
      let c3 = atomicLoad(&localCounts[b3]);
      if (c3 > 0u) { atomicAdd(&counters[b3], c3); }
    }
    if (hasImp) {
      let b4 = MESH_BUCKET_COUNT + localId.x;
      let c4 = atomicLoad(&localCounts[b4]);
      if (c4 > 0u) { atomicAdd(&counters[b4], c4); }
    }
  }
}

var<workgroup> prefixScan: array<u32, MESH_BUCKET_COUNT>;

// Parallel Hillis-Steele prefix sum over all 256 mesh buckets and 64 impostor buckets.
@compute @workgroup_size(256)
fn csPrefixSum(@builtin(local_invocation_id) localId: vec3<u32>) {
  let lid = localId.x;
  let maxMesh = cfg.countsAndCaps.z;
  let maxImp = cfg.countsAndCaps.w;

  let requestedMesh = atomicLoad(&counters[lid]);
  prefixScan[lid] = requestedMesh;
  workgroupBarrier();
  for (var offset: u32 = 1u; offset < MESH_BUCKET_COUNT; offset = offset << 1u) {
    var addVal: u32 = 0u;
    if (lid >= offset) {
      addVal = prefixScan[lid - offset];
    }
    workgroupBarrier();
    if (lid >= offset) {
      prefixScan[lid] = prefixScan[lid] + addVal;
    }
    workgroupBarrier();
  }

  var prevMesh: u32 = 0u;
  if (lid > 0u) {
    prevMesh = prefixScan[lid - 1u];
  }
  let meshStart = min(prevMesh, maxMesh);
  let meshEnd = min(prefixScan[lid], maxMesh);
  let grantedMesh = meshEnd - meshStart;
  atomicStore(&counters[lid], grantedMesh);
  atomicStore(&counters[BASE_OFFSET + lid], meshStart);
  atomicStore(&counters[CURSOR_OFFSET + lid], 0u);

  let groupIdx = lid / MAX_VARIANTS;
  let vSlot = lid % MAX_VARIANTS;
  let isLod1 = (groupIdx & 1u) != 0u;
  let vInfo = variants.entries[vSlot];
  let argBase = lid * 5u;
  indirectArgs[argBase + 0u] = select(vInfo.lods.y, vInfo.lods.w, isLod1);
  indirectArgs[argBase + 1u] = grantedMesh;
  indirectArgs[argBase + 2u] = select(vInfo.lods.x, vInfo.lods.z, isLod1);
  indirectArgs[argBase + 3u] = vInfo.header.z;
  indirectArgs[argBase + 4u] = 0u;

  var requestedImp: u32 = 0u;
  if (lid < MAX_VARIANTS) {
    requestedImp = atomicLoad(&counters[MESH_BUCKET_COUNT + lid]);
  }
  workgroupBarrier();
  prefixScan[lid] = requestedImp;
  workgroupBarrier();
  for (var offset: u32 = 1u; offset < MAX_VARIANTS; offset = offset << 1u) {
    var addVal: u32 = 0u;
    if (lid < MAX_VARIANTS && lid >= offset) {
      addVal = prefixScan[lid - offset];
    }
    workgroupBarrier();
    if (lid < MAX_VARIANTS && lid >= offset) {
      prefixScan[lid] = prefixScan[lid] + addVal;
    }
    workgroupBarrier();
  }

  if (lid < MAX_VARIANTS) {
    let b = MESH_BUCKET_COUNT + lid;
    var prevImp: u32 = 0u;
    if (lid > 0u) {
      prevImp = prefixScan[lid - 1u];
    }
    let impStart = min(prevImp, maxImp);
    let impEnd = min(prefixScan[lid], maxImp);
    let grantedImp = impEnd - impStart;
    atomicStore(&counters[b], grantedImp);
    atomicStore(&counters[BASE_OFFSET + b], maxMesh + impStart);
    atomicStore(&counters[CURSOR_OFFSET + b], 0u);

    let impArgBase = IMPOSTOR_ARGS_U32_OFFSET + lid * 4u;
    indirectArgs[impArgBase + 0u] = 6u;
    indirectArgs[impArgBase + 1u] = grantedImp;
    indirectArgs[impArgBase + 2u] = 0u;
    indirectArgs[impArgBase + 3u] = 0u;

    // Indexed 4-corner quad args (6 indices) used by TreePass. Skipped when the bound buffer
    // only holds the non-indexed block, so smaller test buffers are never written out of range.
    let impIdxArgBase = IMPOSTOR_INDEXED_ARGS_U32_OFFSET + lid * 5u;
    if (impIdxArgBase + 4u < arrayLength(&indirectArgs)) {
      indirectArgs[impIdxArgBase + 0u] = 6u;
      indirectArgs[impIdxArgBase + 1u] = grantedImp;
      indirectArgs[impIdxArgBase + 2u] = 0u;
      indirectArgs[impIdxArgBase + 3u] = 0u;
      indirectArgs[impIdxArgBase + 4u] = 0u;
    }
  }
}

fn emitTree(bucket: u32, tree: VisibleTree) -> i32 {
  let limit = atomicLoad(&counters[bucket]);
  let slot = atomicAdd(&counters[CURSOR_OFFSET + bucket], 1u);
  if (slot < limit) {
    let base = atomicLoad(&counters[BASE_OFFSET + bucket]);
    let absIdx = base + slot;
    visibleInstances[absIdx] = tree;
    return i32(absIdx);
  }
  return -1;
}

@compute @workgroup_size(64)
fn csScatter(
  @builtin(workgroup_id) wgId: vec3<u32>,
  @builtin(local_invocation_id) localId: vec3<u32>,
) {
  if (wgId.x >= cfg.countsAndCaps.y) {
    return;
  }
  if (localId.x < 2u) {
    wgScatterMask[localId.x] = atomicLoad(&counters[CHUNK_MASK_OFFSET + wgId.x * 2u + localId.x]);
  }
  workgroupBarrier();
  if ((wgScatterMask[0] | wgScatterMask[1]) == 0u) {
    return;
  }
  if ((wgScatterMask[localId.x >> 5u] & (1u << (localId.x & 31u))) == 0u) {
    return;
  }
  let packedChunk = chunks[wgId.x];
  let tileIdx = packedChunk & 0xffffu;
  let localIdx = ((packedChunk >> 16u) << 6u) + localId.x;
  let tile = cullTiles[tileIdx];
  if (localIdx >= tile.slotInfo.y) {
    return;
  }
  let raw = packedPool[tile.slotInfo.x * MAX_INSTANCES_PER_TILE + localIdx];
  let ev = evaluatePacked(tile, raw, true);
  let m = ev.bucketMask;
  if (m == 0u) {
    return;
  }

  let cy = cos(ev.yaw);
  let sy = sin(ev.yaw);
  let posScale = vec4<f32>(ev.ds, ev.du, ev.h, ev.scale);
  let tintF = f32(ev.tint);

  if ((m & 15u) != 0u) {
    let curWindT = treeParams.wind.x;
    let curWindStr = treeParams.wind.y;
    let prevWindT = treeParams.wind.z;
    let prevWindStr = treeParams.wind.w;
    let windChanged = curWindT != prevWindT || curWindStr != prevWindStr;
    var prevFrameWind = frame.wind;
    if (windChanged) {
      var dtWind = curWindT - prevWindT;
      if (dtWind < -512.0) { dtWind += 1024.0; } else if (dtWind > 512.0) { dtWind -= 1024.0; }
      prevFrameWind = vec4<f32>(frame.wind.xy, frame.wind.z, frame.wind.w - dtWind);
    }
    let windPos = vec3<f32>(treeParams.windOrigin.x + ev.ds, treeParams.windOrigin.y + ev.du, ev.h);
    let ampScaleH = max(cf16(0.4), cf16(min(ev.scale * (ev.heightM0 * 0.06), 256.0)));
    let curAmpH = cf16(min(curWindStr, 200.0)) * ampScaleH;
    let primaryBase = select(
      0.0,
      f32(cf16(sin(curWindT * 1.15 + ev.phase)) * (cf16(0.28) * curAmpH)),
      curWindStr > 0.0,
    );
    var prevPrimaryBase = 0.0;
    if (windChanged && prevWindStr > 0.0) {
      let prevAmpH = cf16(min(prevWindStr, 200.0)) * ampScaleH;
      prevPrimaryBase = f32(cf16(sin(prevWindT * 1.15 + ev.phase)) * (cf16(0.28) * prevAmpH));
    }
    let sharedWindOn = treeParams.windOrigin.z > 0.5;
    var curHoriz = vec2<f32>(0.0);
    if (sharedWindOn) {
      curHoriz = windOffset(windPos, 0.0, ev.phase, frame.wind).xy;
    }
    var prevHoriz = curHoriz;
    if (windChanged) {
      prevHoriz = vec2<f32>(0.0);
      if (sharedWindOn) {
        prevHoriz = windOffset(windPos, 0.0, ev.phase, prevFrameWind).xy;
      }
    }
    let aux0 = vec4<f32>(cy, sy, primaryBase, prevPrimaryBase);
    let aux1 = vec4<f32>(curHoriz.x, curHoriz.y, prevHoriz.x, prevHoriz.y);

    if ((m & 1u) != 0u) {
      let idx = emitTree(
        ev.variantSlot,
        VisibleTree(posScale, vec4<f32>(ev.yaw, tintF, 1.0, ev.phase)),
      );
      if (idx >= 0) {
        let ao = u32(idx) * MESH_AUX_STRIDE;
        visibleAux[ao] = aux0;
        visibleAux[ao + 1u] = aux1;
      }
    }
    if ((m & 2u) != 0u) {
      let idx = emitTree(
        MAX_VARIANTS + ev.variantSlot,
        VisibleTree(posScale, vec4<f32>(ev.yaw, tintF, 1.0, ev.phase)),
      );
      if (idx >= 0) {
        let ao = u32(idx) * MESH_AUX_STRIDE;
        visibleAux[ao] = aux0;
        visibleAux[ao + 1u] = aux1;
      }
    }
    if ((m & 4u) != 0u) {
      let idx = emitTree(
        MAX_VARIANTS * 2u + ev.variantSlot,
        VisibleTree(posScale, vec4<f32>(ev.yaw, tintF, f32(ev.fadeFull), ev.phase)),
      );
      if (idx >= 0) {
        let ao = u32(idx) * MESH_AUX_STRIDE;
        visibleAux[ao] = aux0;
        visibleAux[ao + 1u] = aux1;
      }
    }
    if ((m & 8u) != 0u) {
      let idx = emitTree(
        MAX_VARIANTS * 3u + ev.variantSlot,
        VisibleTree(posScale, vec4<f32>(ev.yaw, tintF, f32(ev.fadeSimple), ev.phase)),
      );
      if (idx >= 0) {
        let ao = u32(idx) * MESH_AUX_STRIDE;
        visibleAux[ao] = aux0;
        visibleAux[ao + 1u] = aux1;
      }
    }
  }

  if ((m & 16u) != 0u) {
    let heightM = ev.heightM0 * ev.scale;
    let centerH = ev.h + 0.5 * heightM;
    let cosTheta = 1.0 - ev.twoSinHalfSq;
    let centerCamRel = vec3<f32>(
      ev.arcX - centerH * ev.sinTheta,
      ev.du,
      (centerH - frame.cameraRing.z) + ev.arcZ - centerH * ev.twoSinHalfSq,
    );
    let worldViewDir = -centerCamRel * inverseSqrt(max(dot(centerCamRel, centerCamRel), 1e-8));

    let rawTanView = vec3<f32>(
      worldViewDir.x * cosTheta + worldViewDir.z * ev.sinTheta,
      worldViewDir.y,
      -worldViewDir.x * ev.sinTheta + worldViewDir.z * cosTheta,
    );
    let tanViewLen2 = dot(rawTanView, rawTanView);
    let tanViewDir = select(
      vec3<f32>(1.0, 0.0, 0.0),
      rawTanView * inverseSqrt(max(tanViewLen2, 1e-12)),
      tanViewLen2 > 1e-12,
    );

    let localViewDir = vec3<f32>(
      tanViewDir.x * cy + tanViewDir.y * sy,
      -tanViewDir.x * sy + tanViewDir.y * cy,
      tanViewDir.z,
    );
    let hasAz = localViewDir.x * localViewDir.x + localViewDir.y * localViewDir.y > 1e-12;
    var az = select(0.0, atan2(localViewDir.y, select(1.0, localViewDir.x, hasAz)), hasAz);
    if (az < 0.0) {
      az += TWO_PI;
    }
    let azNorm = fract(az * (1.0 / TWO_PI));
    let lz = localViewDir.z;
    var elevT = cf16(0.0);
    if (lz >= 0.6065) {
      elevT = cf16(1.0);
    } else if (lz > 0.4175) {
      let elev = asin(clamp(lz, -1.0, 1.0));
      let elevBlend = cf16(clamp((elev - ELEV_LOW_RAD) / (ELEV_HIGH_RAD - ELEV_LOW_RAD), 0.0, 1.0));
      elevT = smoothstep(cf16(0.35), cf16(0.65), elevBlend);
    }

    let idx = emitTree(
      MESH_BUCKET_COUNT + ev.variantSlot,
      VisibleTree(posScale, vec4<f32>(ev.yaw, tintF, f32(ev.fadeImpostor), ev.phase)),
    );
    if (idx >= 0) {
      let maxMesh = cfg.countsAndCaps.z;
      let impSlot = u32(idx) - maxMesh;
      visibleAux[IMP_AUX_OFFSET + impSlot * IMP_AUX_STRIDE] = vec4<f32>(
        cy,
        sy,
        azNorm,
        f32(elevT),
      );
    }
  }
}
