// Hardware subgroup wave-aggregated bucket compaction for TreePass and TreeShadowCaster (#5376).
// Coalesces per-instance global `atomicAdd` / `atomicLoad` traffic across converged SIMD subgroups
// using `subgroupMin`, `subgroupAdd`, `subgroupExclusiveAdd`, and `subgroupOr`, falling back cleanly
// to the baseline WGSL path when `'subgroups'` is absent or rejected at pipeline creation.
import { deviceHasSubgroups } from '../device/subgroups.ts';

const TREE_SCATTER_ANCHOR = '// @TREE_SCATTER_COMPACT_BEGIN';
const SHADOW_SCATTER_ANCHOR = '// @SHADOW_SCATTER_COMPACT_BEGIN';

const TREE_SUBGROUP_SCATTER_WGSL = /* wgsl */ `// @TREE_SCATTER_COMPACT_BEGIN (subgroups)
fn reserveTreeSlotSubgroup(bucket: u32, want: bool) -> i32 {
  var absIdx: i32 = -1;
  var key = select(0xffffffffu, bucket, want);
  loop {
    let curBucket = subgroupMin(key);
    if (curBucket == 0xffffffffu) {
      break;
    }
    let isMatch = key == curBucket;
    let inc = select(0u, 1u, isMatch);
    let sgCount = subgroupAdd(inc);
    let sgRank = subgroupExclusiveAdd(inc);
    var sgBase = 0u;
    var sgLimit = 0u;
    var sgAbsBase = 0u;
    if (isMatch && sgRank == 0u) {
      sgBase = atomicAdd(&counters[CURSOR_OFFSET + curBucket], sgCount);
      sgLimit = atomicLoad(&counters[curBucket]);
      sgAbsBase = atomicLoad(&counters[BASE_OFFSET + curBucket]);
    }
    let groupBase = subgroupOr(sgBase);
    let groupLimit = subgroupOr(sgLimit);
    let groupAbsBase = subgroupOr(sgAbsBase);
    if (isMatch) {
      let slot = groupBase + sgRank;
      if (slot < groupLimit) {
        absIdx = i32(groupAbsBase + slot);
      }
      key = 0xffffffffu;
    }
  }
  return absIdx;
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

  let laneActive = (wgScatterMask[localId.x >> 5u] & (1u << (localId.x & 31u))) != 0u;
  let packedChunk = chunks[wgId.x];
  let tileIdx = packedChunk & 0xffffu;
  let localIdx = ((packedChunk >> 16u) << 6u) + localId.x;
  let tile = cullTiles[tileIdx];
  var ev: TreeEval;
  var m = 0u;
  if (laneActive && localIdx < tile.slotInfo.y) {
    let raw = packedPool[tile.slotInfo.x * MAX_INSTANCES_PER_TILE + localIdx];
    ev = evaluatePacked(tile, raw, true);
    m = ev.bucketMask;
  }
  if (!subgroupAny(m != 0u)) {
    return;
  }

  var cy = 0.0;
  var sy = 0.0;
  var posScale = vec4<f32>(0.0);
  var tintF = 0.0;
  var aux0 = vec4<f32>(0.0);
  var aux1 = vec4<f32>(0.0);
  var bM0 = 0xffffffffu;
  var fM0 = 0.0;
  var hasM0 = false;
  var bM1 = 0xffffffffu;
  var fM1 = 0.0;
  var hasM1 = false;
  var hasImp = false;
  var azIdx = 0.0;
  var elevT = cf16(0.0);

  if (m != 0u) {
    cy = cos(ev.yaw);
    sy = sin(ev.yaw);
    posScale = vec4<f32>(ev.ds, ev.du, ev.h, ev.scale);
    tintF = f32(ev.tint);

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
      aux0 = vec4<f32>(cy, sy, primaryBase, prevPrimaryBase);
      aux1 = vec4<f32>(curHoriz.x, curHoriz.y, prevHoriz.x, prevHoriz.y);

      hasM0 = true;
      if ((m & 1u) != 0u) {
        bM0 = ev.variantSlot;
        fM0 = 1.0;
      } else if ((m & 4u) != 0u) {
        bM0 = MAX_VARIANTS * 2u + ev.variantSlot;
        fM0 = f32(ev.fadeFull);
      } else if ((m & 2u) != 0u) {
        bM0 = MAX_VARIANTS + ev.variantSlot;
        fM0 = 1.0;
      } else {
        bM0 = MAX_VARIANTS * 3u + ev.variantSlot;
        fM0 = f32(ev.fadeSimple);
      }

      if ((m & 5u) != 0u && (m & 10u) != 0u) {
        hasM1 = true;
        if ((m & 2u) != 0u) {
          bM1 = MAX_VARIANTS + ev.variantSlot;
          fM1 = 1.0;
        } else {
          bM1 = MAX_VARIANTS * 3u + ev.variantSlot;
          fM1 = f32(ev.fadeSimple);
        }
      }
    }

    if ((m & 16u) != 0u) {
      hasImp = true;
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
      azIdx = floor(az * (IMPOSTOR_AZIMUTHS / TWO_PI) + 0.5) % IMPOSTOR_AZIMUTHS;
      let lz = localViewDir.z;
      if (lz >= 0.6065) {
        elevT = cf16(1.0);
      } else if (lz > 0.4175) {
        let elev = asin(clamp(lz, -1.0, 1.0));
        let elevBlend = cf16(clamp((elev - ELEV_LOW_RAD) / (ELEV_HIGH_RAD - ELEV_LOW_RAD), 0.0, 1.0));
        elevT = smoothstep(cf16(0.35), cf16(0.65), elevBlend);
      }
    }
  }

  if (subgroupAny(hasM0)) {
    let idx0 = reserveTreeSlotSubgroup(bM0, hasM0);
    if (idx0 >= 0) {
      visibleInstances[u32(idx0)] = VisibleTree(posScale, vec4<f32>(ev.yaw, tintF, fM0, ev.phase));
      let ao = u32(idx0) * MESH_AUX_STRIDE;
      visibleAux[ao] = aux0;
      visibleAux[ao + 1u] = aux1;
    }
  }

  if (subgroupAny(hasM1)) {
    let idx1 = reserveTreeSlotSubgroup(bM1, hasM1);
    if (idx1 >= 0) {
      visibleInstances[u32(idx1)] = VisibleTree(posScale, vec4<f32>(ev.yaw, tintF, fM1, ev.phase));
      let ao = u32(idx1) * MESH_AUX_STRIDE;
      visibleAux[ao] = aux0;
      visibleAux[ao + 1u] = aux1;
    }
  }

  if (subgroupAny(hasImp)) {
    let idxImp = reserveTreeSlotSubgroup(MESH_BUCKET_COUNT + ev.variantSlot, hasImp);
    if (idxImp >= 0) {
      let maxMesh = cfg.countsAndCaps.z;
      let impSlot = u32(idxImp) - maxMesh;
      visibleInstances[u32(idxImp)] = VisibleTree(
        posScale,
        vec4<f32>(ev.yaw, tintF, f32(ev.fadeImpostor), ev.phase),
      );
      visibleAux[IMP_AUX_OFFSET + impSlot * IMP_AUX_STRIDE] = vec4<f32>(
        cy,
        sy,
        azIdx * (1.0 / 8.0),
        f32(elevT),
      );
    }
  }
}
`;

const SHADOW_SUBGROUP_SCATTER_WGSL = /* wgsl */ `// @SHADOW_SCATTER_COMPACT_BEGIN (subgroups)
fn reserveShadowSlotSubgroup(bucket: u32, want: bool) -> i32 {
  var absIdx: i32 = -1;
  var key = select(0xffffffffu, bucket, want);
  loop {
    let curBucket = subgroupMin(key);
    if (curBucket == 0xffffffffu) {
      break;
    }
    let isMatch = key == curBucket;
    let inc = select(0u, 1u, isMatch);
    let sgCount = subgroupAdd(inc);
    let sgRank = subgroupExclusiveAdd(inc);
    var sgBase = 0u;
    var sgLimit = 0u;
    var sgAbsBase = 0u;
    if (isMatch && sgRank == 0u) {
      sgBase = atomicAdd(&counters[SHADOW_CURSOR_OFFSET + curBucket], sgCount);
      sgLimit = atomicLoad(&counters[curBucket]);
      sgAbsBase = atomicLoad(&counters[SHADOW_BASE_OFFSET + curBucket]);
    }
    let groupBase = subgroupOr(sgBase);
    let groupLimit = subgroupOr(sgLimit);
    let groupAbsBase = subgroupOr(sgAbsBase);
    if (isMatch) {
      let slot = groupBase + sgRank;
      if (slot < groupLimit) {
        absIdx = i32(groupAbsBase + slot);
      }
      key = 0xffffffffu;
    }
  }
  return absIdx;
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
  if (lid.x < 2u) {
    wgShadowScatterMask[lid.x] = atomicLoad(&counters[SHADOW_CHUNK_MASK_OFFSET + chunkIdx * 2u + lid.x]);
  }
  workgroupBarrier();
  if ((wgShadowScatterMask[0] | wgShadowScatterMask[1]) == 0u) {
    return;
  }

  let laneActive = (wgShadowScatterMask[lid.x >> 5u] & (1u << (lid.x & 31u))) != 0u;
  let packedChunk = chunks[chunkIdx];
  let tileIdx = packedChunk & 0xffffu;
  let subChunk = packedChunk >> 16u;
  let tile = cullTiles[tileIdx];
  let localIdx = subChunk * 64u + lid.x;
  var ev: ShadowEval;
  var cm = 0u;
  if (laneActive && localIdx < tile.slotInfo.y) {
    let raw = packedPool[tile.slotInfo.x * SHADOW_MAX_INSTANCES_PER_TILE + localIdx];
    ev = evaluateShadowPacked(tile, raw, true);
    cm = ev.cascadeMask;
  }
  if (!subgroupAny(cm != 0u)) {
    return;
  }

  var cy = 0.0;
  var sy = 0.0;
  var posScale = vec4<f32>(0.0);
  var primarySway = 0.0;
  if (cm != 0u) {
    cy = cos(ev.yaw);
    sy = sin(ev.yaw);
    posScale = vec4<f32>(ev.ds, ev.du, ev.h, ev.scale);
    if ((cm & 3u) != 0u && cfg.windParams.y > 0.0) {
      let ampH = sf16(min(cfg.windParams.y, 200.0)) * max(sf16(0.4), sf16(ev.scale) * (ev.baseHeight * sf16(0.06)));
      primarySway = f32(sf16(sin(cfg.windParams.x * 1.15 + ev.phase)) * (sf16(0.28) * ampH));
    }
  }

  let cCount = min(cfg.countsAndCaps.w, SHADOW_MAX_CASCADES);
  for (var c = 0u; c < cCount; c++) {
    let wantC = (cm & (1u << c)) != 0u;
    if (subgroupAny(wantC)) {
      let absIdx = reserveShadowSlotSubgroup(c * SHADOW_MAX_VARIANTS + ev.variantSlot, wantC);
      if (absIdx >= 0) {
        let swayAmt = select(0.0, primarySway, c <= 1u);
        visibleInstances[u32(absIdx)] = VisibleShadowTree(
          posScale,
          vec4<f32>(cy, sy, swayAmt, 0.0),
        );
      }
    }
  }
}
`;

export function applyTreeCullSubgroupsWgsl(body: string): string {
  const idx = body.indexOf(TREE_SCATTER_ANCHOR);
  if (idx < 0) {
    throw new Error('trees/cull.wgsl subgroup scatter anchor not found');
  }
  return `${body.slice(0, idx)}${TREE_SUBGROUP_SCATTER_WGSL}`;
}

export function applyShadowCullSubgroupsWgsl(body: string): string {
  const idx = body.indexOf(SHADOW_SCATTER_ANCHOR);
  if (idx < 0) {
    throw new Error('trees/shadow-cull.wgsl subgroup scatter anchor not found');
  }
  return `${body.slice(0, idx)}${SHADOW_SUBGROUP_SCATTER_WGSL}`;
}

export function buildWgslEnablePrefix(useShaderF16: boolean, useSubgroups: boolean): string {
  let prefix = '';
  if (useShaderF16) prefix += 'enable f16;\n';
  if (useSubgroups) prefix += 'enable subgroups;\n';
  return prefix;
}

const SHADOW_CULL_ENTRYPOINTS = [
  'csShadowClear',
  'csShadowCount',
  'csShadowPrefix',
  'csShadowScatter',
] as const;

const SHADOW_CULL_STAGE_LABELS = [
  'trees shadow clear',
  'trees shadow count',
  'trees shadow prefix',
  'trees shadow scatter',
] as const;

export async function compileCullStagePipelines(
  device: GPUDevice,
  label: string,
  code: string,
  layout: GPUPipelineLayout,
  entryPoints: readonly [string, string, string, string],
  stageLabels: readonly [string, string, string, string],
): Promise<
  readonly [GPUComputePipeline, GPUComputePipeline, GPUComputePipeline, GPUComputePipeline]
> {
  const mod = device.createShaderModule({ label, code });
  const list = await Promise.all([
    device.createComputePipelineAsync({
      label: stageLabels[0],
      layout,
      compute: { module: mod, entryPoint: entryPoints[0] },
    }),
    device.createComputePipelineAsync({
      label: stageLabels[1],
      layout,
      compute: { module: mod, entryPoint: entryPoints[1] },
    }),
    device.createComputePipelineAsync({
      label: stageLabels[2],
      layout,
      compute: { module: mod, entryPoint: entryPoints[2] },
    }),
    device.createComputePipelineAsync({
      label: stageLabels[3],
      layout,
      compute: { module: mod, entryPoint: entryPoints[3] },
    }),
  ]);
  return list as unknown as readonly [
    GPUComputePipeline,
    GPUComputePipeline,
    GPUComputePipeline,
    GPUComputePipeline,
  ];
}

export function compileTreeShadowCullPipelines(
  device: GPUDevice,
  layout: GPUPipelineLayout,
  hasF16: boolean,
  allowSubgroups: boolean,
  isCancelled: () => boolean,
  variants: readonly [string, string, string, string],
) {
  return compileCullVariantPipelines(
    device,
    hasF16,
    isCancelled,
    (useF16, useSubgroups) =>
      compileCullStagePipelines(
        device,
        `trees shadow cull${useSubgroups ? '.subgroups' : ''}${useF16 ? '.f16' : ''}`,
        variants[(useSubgroups ? 2 : 0) | (useF16 ? 1 : 0)] ?? variants[0],
        layout,
        SHADOW_CULL_ENTRYPOINTS,
        SHADOW_CULL_STAGE_LABELS,
      ),
    allowSubgroups,
  );
}

export async function compileCullVariantPipelines<T>(
  device: GPUDevice,
  hasF16: boolean,
  isCancelled: () => boolean,
  buildVariant: (useF16: boolean, useSubgroups: boolean) => Promise<T>,
  allowSubgroups = true,
): Promise<{ usedF16: boolean; usedSubgroups: boolean; pipelines: T }> {
  const wantsSubgroups = allowSubgroups && deviceHasSubgroups(device);
  const attempts: readonly [boolean, boolean][] =
    hasF16 && wantsSubgroups
      ? [
          [true, true],
          [true, false],
          [false, true],
          [false, false],
        ]
      : hasF16
        ? [
            [true, false],
            [false, false],
          ]
        : wantsSubgroups
          ? [
              [false, true],
              [false, false],
            ]
          : [[false, false]];

  let lastErr: unknown;
  for (const [useF16, useSubgroups] of attempts) {
    try {
      const pipelines = await buildVariant(useF16, useSubgroups);
      return { usedF16: useF16, usedSubgroups: useSubgroups, pipelines };
    } catch (err) {
      if (isCancelled()) throw err;
      lastErr = err;
    }
  }
  throw lastErr;
}
