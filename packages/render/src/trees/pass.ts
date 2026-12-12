// Trees render pass (order 220, behind `?flags=render-trees`): level-2 (256 m) `genPlants`
// residency within 3 km (1.5 km on low), lazy `genTreeMesh` loading into one shared vertex and
// uint32 index buffer, amortized 8x2 (128 px) impostor atlas baking, GPU frustum + LOD band +
// rank-prefix compaction compute pass, and instanced LOD draws (full mesh -> simplified mesh ->
// impostor billboards) with complementary 20% dithered cross-fades and terrain-matched lighting.
//
// Conventions (docs/decisions/2026-12-08-render-pass-conventions.md):
// - Export `flag = 'render-trees'` so unflagged Renderer tests stay untouched.
// - Targets are already cleared by render-core: open the scene render pass with `loadOp: 'load'`,
//   `depthCompare: 'greater'` (reversed Z), `frontFace: 'cw'`, colour `rgba16float`.
// - Reuses descriptors, bind groups, indirect buffers, and typed arrays across frames so
//   `encode()` allocates nothing in steady state.
import type { PlantSpecies } from '@arcward/content';
import {
  createSeasonLook,
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  floorMod,
  memMetric,
  PASS_ORDER,
  type PlantTile,
  type PrepassKind,
  type Quality,
  RENDER_TARGETS,
  type RenderPass,
  type RenderPassFactory,
  type RingKey,
  type RingPos,
  type RingSpec,
  type SeasonLook,
  sanitizeSeasonLook,
  TILE_BASE_M,
  type TreeMesh,
  VIEW_MODE,
  type ViewState,
} from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey as computeRingKey } from '@arcward/ringspec';
import { AmbientResources, ambientSampleWgsl } from '../ambient/resources.ts';
import { NEAR_M } from '../frame/camera.ts';
import { applySharedColorViewport, type HifiFrameContext } from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import type { UniformInputs } from '../frame/uniforms.ts';
import { groveTileKeys, renderGroves, withGroveJobs } from '../groves/index.ts';
import { registerShadowCaster } from '../shadows/casters.ts';
import { ShadowResources } from '../shadows/resources.ts';
import { shadowAtWgsl } from '../shadows/shadow-at.ts';
import type { TileJobClient } from '../terrain/stream.ts';
import foliageWgsl from '../vegetation-look/foliage.wgsl?raw';
import { type Vec2Tuple, WIND_PERIOD_M, wrapWindOriginSU } from '../vegetation-look/wind.ts';
import windWgsl from '../vegetation-look/wind.wgsl?raw';
import { CYLINDER_MATH_WGSL, composeWgsl, OCTAHEDRAL_WGSL } from '../wgsl/index.ts';
import {
  advanceSmoothedAglM,
  BAND_BIT_FULL,
  BAND_BIT_IMPOSTOR,
  BAND_BIT_SIMPLE,
  FLY_ALTITUDE_START_M,
  type MutableTreeBandDistances,
  selectTileBands,
  type TreeBandDistances,
  treeBandDistances,
  treeBandDistancesInto,
} from './bands.ts';
import cullWgsl from './cull.wgsl?raw';
import impostorDrawWgsl from './impostor-draw.wgsl?raw';
import {
  DEFAULT_BAKE_VIEWS_PER_FRAME,
  IMPOSTOR_VIEWS_PER_VARIANT,
  ImpostorAtlas,
  impostorBoundingSphere,
} from './impostors.ts';
import {
  TREE_F16_ALIASES_WGSL,
  TREE_F32_ALIASES_WGSL,
  TREE_HDR_CAP,
  TREE_LIGHTING_WGSL,
} from './lighting.ts';

export { advanceSmoothedAglM, isTreePosInOneillWindow, TREE_HDR_CAP, treeOneillBandPairCount };

import {
  MAX_TREE_VARIANTS,
  TREE_VERTEX_STRIDE_BYTES,
  TreeMeshCache,
  type TreeVariantAllocation,
} from './meshes.ts';
import {
  defaultPlantSpecies,
  MAX_TREE_SPECIES,
  packSpeciesPalette,
  SPECIES_COLOR_FLOATS,
  SPECIES_PALETTE_BYTES,
} from './palette.ts';
import {
  createPlantSelectScratch,
  isTreePosInOneillWindow,
  MAX_INSTANCES_PER_TILE,
  PACKED_TREE_INSTANCE_BYTES,
  PACKED_TREE_INSTANCE_U32S,
  type PackedTileMeta,
  PLANT_TILE_EDGE_M,
  PlantResidency,
  type PlantResidencyStats,
  packPlantTile,
  qualityTreeResidencyConfig,
  type ResidentPlantDraw,
  type SelectedPlantTile,
  selectPlantTilesInto,
  type TreeResidencyConfig,
  treeOneillBandPairCount,
} from './residency.ts';
import { SEASON_LOOK_TREES_MIRROR_WGSL } from './season-mirror.ts';
import { TreeShadowCaster, type TreeShadowSources } from './shadow-caster.ts';
import treesWgsl from './trees.wgsl?raw';

export const flag = 'render-trees';

const GPU_STAGE_VERTEX = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.VERTEX : 1;
const GPU_STAGE_FRAGMENT = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.FRAGMENT : 2;
const GPU_STAGE_COMPUTE = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.COMPUTE : 4;
const GPU_BUF_COPY_DST = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.COPY_DST : 0x0008;
const GPU_BUF_INDEX = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.INDEX : 0x0010;
const GPU_BUF_UNIFORM = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.UNIFORM : 0x0040;
const GPU_BUF_STORAGE = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.STORAGE : 0x0080;
const GPU_BUF_INDIRECT = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.INDIRECT : 0x0100;

const BUCKET_GROUPS = 5; // 0: full opaque, 1: simple opaque, 2: full fade, 3: simple fade, 4: impostor
const MESH_BUCKET_COUNT = MAX_TREE_VARIANTS * 4;
const BUCKET_COUNT = MAX_TREE_VARIANTS * BUCKET_GROUPS;
const COUNTERS_U32S = BUCKET_COUNT * 3; // counts, cursors, bucketBases
const CHUNK_MASK_U32S = 512 * (MAX_INSTANCES_PER_TILE / 64) * 2; // 64-lane visibility bitmask per chunk
const MESH_ARG_STRIDE_BYTES = 20; // 5 x u32 DrawIndexedIndirectArgs
const IMPOSTOR_ARG_BASE_BYTES = MESH_BUCKET_COUNT * MESH_ARG_STRIDE_BYTES; // 5120
const IMPOSTOR_ARG_STRIDE_BYTES = 16; // 4 x u32 DrawIndirectArgs
// Indexed impostor quads (4 unique vertices, 6 indices) draw from a second 5 x u32
// DrawIndexedIndirectArgs block that `csPrefixSum` writes after the non-indexed block.
const IMPOSTOR_INDEXED_ARG_BASE_BYTES =
  IMPOSTOR_ARG_BASE_BYTES + MAX_TREE_VARIANTS * IMPOSTOR_ARG_STRIDE_BYTES; // 6144
const IMPOSTOR_INDEXED_ARG_STRIDE_BYTES = 20; // 5 x u32 DrawIndexedIndirectArgs
const INDIRECT_ARGS_BYTES =
  IMPOSTOR_INDEXED_ARG_BASE_BYTES + MAX_TREE_VARIANTS * IMPOSTOR_INDEXED_ARG_STRIDE_BYTES; // 7424
/** Two triangles over `impostor-draw.wgsl`'s 4 quad corners, in the old 6-vertex order. */
const IMPOSTOR_QUAD_INDICES = new Uint16Array([0, 1, 2, 0, 2, 3]);

const MAX_CULL_TILES = 512;
const CULL_TILE_STRIDE_FLOATS = 8; // 2 x vec4 = 32 bytes
const CULL_TILE_STRIDE_BYTES = CULL_TILE_STRIDE_FLOATS * 4;
const WORKGROUP_SIZE = 64;
const MAX_CHUNKS = MAX_CULL_TILES * (MAX_INSTANCES_PER_TILE / WORKGROUP_SIZE); // 32,768
const CULL_CONFIG_BYTES = 160; // 10 x vec4
const VARIANT_INFO_FLOATS = 12; // 3 x vec4 = 48 bytes
const VARIANT_TABLE_BYTES = MAX_TREE_VARIANTS * VARIANT_INFO_FLOATS * 4; // 3072
const DRAW_BUCKET_BYTES = 32; // ids: vec4<u32>, dims: vec4<f32>
const VISIBLE_TREE_BYTES = 32; // 2 x vec4<f32>
const MAX_VISIBLE_MESH = 32_768;
const MAX_VISIBLE_IMPOSTOR = 131_072;
const MESH_AUX_STRIDE_VEC4 = 2;
const IMP_AUX_STRIDE_VEC4 = 1;
const VISIBLE_AUX_BYTES =
  (MAX_VISIBLE_MESH * MESH_AUX_STRIDE_VEC4 + MAX_VISIBLE_IMPOSTOR * IMP_AUX_STRIDE_VEC4) * 16;
const TREE_PARAMS_BYTES = 32;
const WIND_PERIOD_S = 1024;
const PERIODIC_ANCHOR_M = 4096;
const TILES_PER_WIND_PERIOD = WIND_PERIOD_M / TILE_BASE_M;

const TREE_LIGHT_LIT_SIG_ANCHOR = [
  'fn shadeTreeLit(',
  '  shadedAlbedo: vec3<f32>,',
  '  worldN: vec3<f32>,',
  '  isLeaf: f32,',
  '  backScatter: f32,',
  ') -> vec3<f32> {',
].join('\n');
const TREE_LIGHT_LIT_SIG_HOOKED = [
  'fn shadeTreeLit(',
  '  shadedAlbedo: vec3<f32>,',
  '  worldN: vec3<f32>,',
  '  isLeaf: f32,',
  '  backScatter: f32,',
  '  viewDir: vec3<f32>,',
  '  distM: f32,',
  '  camRelPos: vec3<f32>,',
  '  screenUv: vec2<f32>,',
  '  invLinZ: f32,',
  ') -> vec3<f32> {',
].join('\n');
const TREE_LIGHT_SIG_ANCHOR = [
  'fn shadeTreeSurface(',
  '  albedo: vec3<f32>,',
  '  worldN: vec3<f32>,',
  '  viewDir: vec3<f32>,',
  '  distM: f32,',
  '  isLeaf: f32,',
  ') -> vec3<f32> {',
].join('\n');
const TREE_LIGHT_SIG_HOOKED = [
  'fn shadeTreeSurface(',
  '  albedo: vec3<f32>,',
  '  worldN: vec3<f32>,',
  '  viewDir: vec3<f32>,',
  '  distM: f32,',
  '  isLeaf: f32,',
  '  camRelPos: vec3<f32>,',
  '  screenUv: vec2<f32>,',
  ') -> vec3<f32> {',
].join('\n');
const TREE_LIGHT_SURFACE_RET_ANCHOR =
  '  return shadeTreeLit(calmedAlbedo * brightTrim, worldN, isLeaf, backScatter);';
const TREE_LIGHT_SURFACE_RET_HOOKED =
  '  return shadeTreeLit(calmedAlbedo * brightTrim, worldN, isLeaf, backScatter, viewDir, distM, camRelPos, screenUv, 1.0 / max(distM, 1e-4));';
const TREE_LIGHT_RET_ANCHOR =
  '  return treeHdrClamp(shadedAlbedo * (hemi + sunCol * ((litTerm + backScatter) * (sunVis * 2.2))) + rimAdd);';
const TREE_LIGHT_RET_HOOKED = [
  '  var ao = 1.0;',
  '  // AmbientPass fades GTAO smoothly to 1.0 by 220 m linear depth; skip the 4-tap bilateral fetch past 240 m.',
  '  if (invLinZ > (1.0 / 240.0)) {',
  '    ao = ambientAt(screenUv, 1.0, distM);',
  '  }',
  '  let ambLit = shadedAlbedo * hemi * ao;',
  '  if (sunVis <= 1e-5) {',
  '    return treeHdrClamp(ambLit);',
  '  }',
  '  let sh = shadowAt(camRelPos, N);',
  '  if (sh <= 0.0) {',
  '    return treeHdrClamp(ambLit);',
  '  }',
  '  let direct = shadedAlbedo * sunCol * ((litTerm + backScatter) * sunVis * 2.2) * sh;',
  '  let baseLit = ambLit + direct + rimAdd * sh;',
  '  if (isLeaf <= 0.0) {',
  '    return treeHdrClamp(baseLit);',
  '  }',
  '  let thickness = mix(1.0, 0.35, isLeaf);',
  '  return treeHdrClamp(shadeFoliage(baseLit, shadedAlbedo, N, viewDir, L, sunCol * sunVis, thickness, sh));',
].join('\n');
const TREE_PARAMS_WIND_ANCHOR = '  wind: vec4<f32>,';
const TREE_PARAMS_WIND_HOOKED = '  wind: vec4<f32>,\n  windOrigin: vec4<f32>,';
const TREE_POS_ANCHOR = '  @builtin(position) clipPos: vec4<f32>,';
const TREE_POS_INVARIANT = '  @invariant @builtin(position) clipPos: vec4<f32>,';
const TREE_MESH_VOUT_ANCHOR = '  @location(4) @interpolate(flat) fadeCode: f32,';
const TREE_MESH_VOUT_HOOKED = [
  '  @location(3) camRelPos: vec3<f32>,',
  '  @location(4) @interpolate(flat) fadeCode: f32,',
].join('\n');
const TREE_MESH_WIND_ANCHOR = [
  '  let ds = inst.posScale.x + ls;',
  '  let du = inst.posScale.y + lu;',
  '  let h = inst.posScale.z + lh;',
].join('\n');
const TREE_MESH_WIND_HOOKED = [
  '  var sharedWind = vec3<f32>(0.0);',
  '  if (sway > 0.0 && treeParams.windOrigin.z > 0.5) {',
  '    let hw = aux1.xy;',
  '    sharedWind = vec3<f32>(hw * sway, -min(dot(hw, hw) * (sway * sway) * 0.28, 0.35 * sway));',
  '  }',
  '  let ds = inst.posScale.x + ls + sharedWind.x;',
  '  let du = inst.posScale.y + lu + sharedWind.y;',
  '  let h = inst.posScale.z + lh + sharedWind.z;',
].join('\n');
const TREE_MESH_OUT_ANCHOR = '  out.worldNormal = worldNormal;';
const TREE_MESH_OUT_HOOKED = [
  '  out.worldNormal = worldNormal;',
  '  out.camRelPos = camRelPos;',
].join('\n');
const TREE_MESH_CALL_ANCHOR =
  '  return vec4<f32>(shadeTreeLit(in.shadedAlbedo, in.worldNormal, in.shadeData.x, in.shadeData.y), 1.0);';
const TREE_MESH_CALL_HOOKED = [
  '  let distSq = dot(in.camRelPos, in.camRelPos);',
  '  let invDist = inverseSqrt(max(distSq, 1e-8));',
  '  let distM = select(240.0, distSq * invDist, in.clipPos.w > (1.0 / 240.0));',
  '  let viewDir = -in.camRelPos * invDist;',
  '  return vec4<f32>(shadeTreeLit(in.shadedAlbedo, in.worldNormal, in.shadeData.x, in.shadeData.y, viewDir, distM, in.camRelPos, in.clipPos.xy * frame.internalSize.zw, in.clipPos.w), 1.0);',
].join('\n');
const TREE_IMP_VOUT_ANCHOR = '  @location(3) @interpolate(flat) lightParams: vec2<f32>,';
const TREE_IMP_VOUT_HOOKED = [
  '  @location(3) @interpolate(flat) lightParams: vec2<f32>,',
  '  @location(4) @interpolate(flat) hookViewDirDist: vec4<f32>,',
  '  @location(5) camRelPos: vec3<f32>,',
].join('\n');
const TREE_IMP_WIND_ANCHOR =
  '  let camRelPos = centerCamRel + worldRight * (qFit.x * halfExtent + swayOffset) + worldUp * (qFit.y * halfExtent) + worldSharedWind;';
const TREE_IMP_WIND_HOOKED = [
  '  if (topMask > 0.0 && distM < 600.0 && treeParams.windOrigin.z > 0.5) {',
  '    let windFade = 1.0 - smoothstep(420.0, 600.0, distM);',
  '    let windPos = vec3<f32>(treeParams.windOrigin.x + ds, treeParams.windOrigin.y + du, baseH);',
  '    let sharedWind = windOffset(windPos, 1.0 - topMask * topMask, phase, frame.wind) * windFade;',
  '    worldSharedWind = vec3<f32>(sharedWind.x * cosTheta - sharedWind.z * sinTheta, sharedWind.y, sharedWind.x * sinTheta + sharedWind.z * cosTheta);',
  '  }',
  '  let camRelPos = centerCamRel + worldRight * (qFit.x * halfExtent + swayOffset) + worldUp * (qFit.y * halfExtent) + worldSharedWind;',
].join('\n');
const TREE_IMP_OUT_ANCHOR = '  out.lightParams = vec2<f32>(distCalm, backScatter);';
const TREE_IMP_OUT_HOOKED = [
  '  out.lightParams = vec2<f32>(distCalm, backScatter);',
  '  out.hookViewDirDist = vec4<f32>(g.worldViewDir, g.distM);',
  '  out.camRelPos = g.camRelPos;',
].join('\n');
const TREE_IMP_CALL_ANCHOR =
  '  let color = shadeTreeLit(shadedAlbedo, worldN, 0.72, in.lightParams.y);';
const TREE_IMP_CALL_HOOKED = [
  '  let screenUvTmp = in.clipPos.xy * frame.internalSize.zw;',
  '  let color = shadeTreeLit(shadedAlbedo, worldN, 0.72, in.lightParams.y, in.hookViewDirDist.xyz, in.hookViewDirDist.w, in.camRelPos, screenUvTmp, in.clipPos.w);',
].join('\n');

const TREE_MESH_PREPASS_WGSL = /* wgsl */ `
struct TreeMeshPrepassVOut {
  @invariant @builtin(position) clipPos: vec4<f32>,
  @location(0) worldNormal: vec3<f32>,
  @location(1) prevUvNum: vec3<f32>,
  // x: signed fadeCode (flat per instance), y: isLeaf
  @location(2) prepassMeta: vec2<f32>,
  // xyz: object-space leaf tuft cell coord, w: leaf retention threshold (1.0 = keep all)
  @location(3) leafCellAndKeep: vec4<f32>,
};

struct TreePrepassOut {
  @location(0) normalRoughness: vec4<f32>,
  @location(1) motion: vec2<f32>,
};

@vertex
fn vsPrepass(in: VIn, @builtin(instance_index) instIdx: u32) -> TreeMeshPrepassVOut {
  let g = computeTreeMeshGeom(in, instIdx);
  let sway = g.sway;
  let prevWindT = treeParams.wind.z;
  let prevWindStr = treeParams.wind.w;
  var prevCamRelPos = g.camRelPos;
  if (sway > 0.0 && (treeParams.wind.x != prevWindT || treeParams.wind.y != prevWindStr)) {
    let inst = g.inst;
    let scale = inst.posScale.w;
    let phase = inst.yawTintFadePhase.w;
    var prevLs = g.baseLs;
    var prevLu = g.baseLu;
    if (prevWindStr > 0.0) {
      let pAmp = prevWindStr * max(0.4, scale * (bucket.dims.x * 0.06));
      let pBend = sway * sqrt(sway);
      let pPrimary = g.aux0.w * pBend;
      let pSecondary = cos(prevWindT * 1.87 + phase * 1.7 + g.lh * 0.22) * (0.13 * pAmp * sway * sway);
      var pFlutter = 0.0;
      if ((bucket.ids.x & 64u) == 0u && in.attrs.x > 0.0) {
        pFlutter = sin(prevWindT * 4.3 + phase * 3.1 + in.position.x * 1.9 + in.position.z * 2.3) *
          (0.06 * prevWindStr * sway * in.attrs.x);
      }
      prevLs += pPrimary * 0.84 - pSecondary * 0.54 + pFlutter;
      prevLu += pPrimary * 0.54 + pSecondary * 0.84 - pFlutter * 0.6;
    }
    prevCamRelPos = treeCylinderCamRelPos(
      inst.posScale.x + prevLs,
      inst.posScale.y + prevLu,
      inst.posScale.z + g.lh,
      frame.cameraRing.z,
      frame.ring.x,
    );
  }
  let prevClip = frame.prevViewProj * vec4<f32>(prevCamRelPos, 1.0);
  let pBias = vec2<f32>(0.5 + frame.jitter.x * 0.5, 0.5 - frame.jitter.y * 0.5);
  let spIdx = min(bucket.ids.y, 63u);
  let isLeaf = clamp(in.attrs.x, 0.0, 1.0);
  let isDeciduous = palette.entries[spIdx].autumn.a;
  let leafKeepThresh = select(1.0, seasonLeaf(), isDeciduous > 0.5 && isLeaf > 0.5);
  var out: TreeMeshPrepassVOut;
  out.clipPos = select(
    frame.viewProj * vec4<f32>(g.camRelPos, 1.0),
    vec4<f32>(2.0, 2.0, 2.0, 1.0),
    leafKeepThresh <= 0.01,
  );
  out.worldNormal = g.worldNormal;
  out.prevUvNum = vec3<f32>(
    prevClip.x * 0.5 + prevClip.w * pBias.x,
    prevClip.w * pBias.y - prevClip.y * 0.5,
    prevClip.w,
  );
  out.prepassMeta = vec2<f32>(g.inst.yawTintFadePhase.z, isLeaf);
  out.leafCellAndKeep = vec4<f32>(
    in.position * 2.2 + vec3<f32>(g.inst.yawTintFadePhase.w * 7.13),
    leafKeepThresh,
  );
  return out;
}

fn octEncodeTreeMeshH(n: tvec3) -> vec2<tf16> {
  let invL1 = tf16(1.0) / max(abs(n.x) + abs(n.y) + abs(n.z), tf16(1e-4));
  var p = n.xy * invL1;
  if (n.z < tf16(0.0)) {
    let sx = select(tf16(-1.0), tf16(1.0), p.x >= tf16(0.0));
    let sy = select(tf16(-1.0), tf16(1.0), p.y >= tf16(0.0));
    p = (vec2<tf16>(tf16(1.0)) - abs(p.yx)) * vec2<tf16>(sx, sy);
  }
  return clamp(p * tf16(0.5) + tf16(0.5), vec2<tf16>(tf16(0.0)), vec2<tf16>(tf16(1.0)));
}

fn buildTreeMeshPrepass(in: TreeMeshPrepassVOut) -> TreePrepassOut {
  let rawN = tvec3(in.worldNormal);
  let N = rawN * inverseSqrt(max(dot(rawN, rawN), tf16(1e-4)));
  let roughness = mix(tf16(0.88), tf16(0.72), tf16(in.prepassMeta.y));
  var motionUv = vec2<f32>(2.0, 2.0);
  if (in.prevUvNum.z > 1e-6) {
    motionUv = in.clipPos.xy * frame.internalSize.zw - (in.prevUvNum.xy / in.prevUvNum.z);
  }
  // Flag byte 3 = opaque/foliage vegetation.
  var out: TreePrepassOut;
  out.normalRoughness = vec4<f32>(vec2<f32>(octEncodeTreeMeshH(N)), f32(roughness), 3.0 / 255.0);
  out.motion = motionUv;
  return out;
}

@fragment
fn fsPrepassOpaque(in: TreeMeshPrepassVOut) -> TreePrepassOut {
  return buildTreeMeshPrepass(in);
}

@fragment
fn fsPrepassFade(in: TreeMeshPrepassVOut) -> TreePrepassOut {
  if (!treeDitherKeep(in.clipPos.xy, in.prepassMeta.x)) {
    discard;
  }
  if (!treeLeafThinKeep(in.leafCellAndKeep.xyz, in.leafCellAndKeep.w)) {
    discard;
  }
  return buildTreeMeshPrepass(in);
}
`;

// Matches impostor-draw.wgsl (#409): omits \`@builtin(frag_depth)\` so Early-Z stays active
// and \`#impostorEqualPipeline\` matches the invariant quad clip depth written here.
const TREE_IMP_PREPASS_WGSL = /* wgsl */ `
struct TreeImpPrepassVOut {
  @invariant @builtin(position) clipPos: vec4<f32>,
  @location(0) quadUv: vec2<f32>,
  @location(1) prevUvNum: vec3<f32>,
  // x: cos(yaw), y: sin(yaw), z: sin(theta), w: cos(theta)
  @location(2) @interpolate(flat) rotTrig: vec4<f32>,
  // x: azimuthIndex * invAzimuths, y: elevT (0..1), z: signed fadeCode, w: distM
  @location(3) @interpolate(flat) impMeta: vec4<f32>,
  @location(4) @interpolate(flat) farOct: vec2<f32>,
  @location(5) @interpolate(flat) instPhase: f32,
};

struct TreeImpPrepassOut {
  @location(0) normalRoughness: vec4<f32>,
  @location(1) motion: vec2<f32>,
};

@vertex
fn vsPrepass(@builtin(vertex_index) vertIdx: u32, @builtin(instance_index) instIdx: u32) -> TreeImpPrepassVOut {
  let g = computeTreeImpGeom(vertIdx, instIdx);
  let topMask = g.windMeta.y;
  let prevWindT = treeParams.wind.z;
  let prevWindStr = treeParams.wind.w;
  var prevCamRelPos = g.camRelPos;
  if (topMask > 0.0 && g.distM < 600.0 && (treeParams.wind.x != prevWindT || treeParams.wind.y != prevWindStr)) {
    let effScale = g.posScale.w;
    let phase = g.windMeta.x;
    let topSq = topMask * topMask;
    var prevSwayOffset = 0.0;
    if (prevWindStr > 0.0) {
      prevSwayOffset = sin(prevWindT * 1.15 + phase) * (0.16 * prevWindStr * effScale * topSq);
    }
    let prevWindDelta = g.worldRight * (prevSwayOffset - g.windMeta.z);
    prevCamRelPos = g.camRelPos + prevWindDelta;
  }
  let prevClip = frame.prevViewProj * vec4<f32>(prevCamRelPos, 1.0);
  let pBias = vec2<f32>(0.5 + frame.jitter.x * 0.5, 0.5 - frame.jitter.y * 0.5);
  var out: TreeImpPrepassVOut;
  out.clipPos = frame.viewProj * vec4<f32>(g.camRelPos, 1.0);
  out.quadUv = g.quadUv;
  out.prevUvNum = vec3<f32>(
    prevClip.x * 0.5 + prevClip.w * pBias.x,
    prevClip.w * pBias.y - prevClip.y * 0.5,
    prevClip.w,
  );
  out.rotTrig = g.rotTrig;
  out.impMeta = vec4<f32>(g.atlasMeta.x, g.atlasMeta.y, g.atlasMeta.z, g.distM);
  out.farOct = octEncode(vec3<f32>(-g.rotTrig.z, 0.0, g.rotTrig.w));
  out.instPhase = g.windMeta.x;
  return out;
}

override IMP_ALLOW_CLOSE_NORMAL: bool = true;

fn octEncodeTreeImpH(n: tvec3) -> vec2<tf16> {
  let invL1 = tf16(1.0) / max(abs(n.x) + abs(n.y) + abs(n.z), tf16(1e-4));
  var p = n.xy * invL1;
  if (n.z < tf16(0.0)) {
    let sx = select(tf16(-1.0), tf16(1.0), p.x >= tf16(0.0));
    let sy = select(tf16(-1.0), tf16(1.0), p.y >= tf16(0.0));
    p = (vec2<tf16>(tf16(1.0)) - abs(p.yx)) * vec2<tf16>(sx, sy);
  }
  return clamp(p * tf16(0.5) + tf16(0.5), vec2<tf16>(tf16(0.0)), vec2<tf16>(tf16(1.0)));
}

@fragment
fn fsPrepass(in: TreeImpPrepassVOut) -> TreeImpPrepassOut {
  if (!treeDitherKeep(in.clipPos.xy, in.impMeta.z)) {
    discard;
  }
  let elevT = in.impMeta.y;
  var elevRow = select(0.0, IMPOSTOR_INV_ELEVATIONS, elevT >= 1.0);
  if (elevT > 0.0 && elevT < 1.0) {
    let elevNoise = treeDitherNoise(in.clipPos.xy + vec2<f32>(17.0, 31.0));
    elevRow = select(0.0, IMPOSTOR_INV_ELEVATIONS, elevNoise < elevT);
  }
  let inset = clamp(in.quadUv, vec2<f32>(TILE_UV_MIN), vec2<f32>(TILE_UV_MAX));
  let atlasUv = vec2<f32>(
    fma(inset.x, IMPOSTOR_INV_AZIMUTHS, in.impMeta.x),
    fma(inset.y, IMPOSTOR_INV_ELEVATIONS, elevRow),
  );
  let layer = i32(bucket.ids.z);
  let albedoSample = textureSampleLevel(albedoAtlas, linearSampler, atlasUv, layer, 0.0);
  if (albedoSample.a < 0.45) {
    discard;
  }
  if (!impostorSeasonKeep(
    albedoSample.rgb / max(albedoSample.a, 0.45),
    in.quadUv,
    in.instPhase,
    palette.entries[min(bucket.ids.y, 63u)],
  )) {
    discard;
  }
  var encN = in.farOct;
  // Beyond 240 m (past GTAO 220 m and contact-shadow 40 m fades; foliage roughness 0.76 never
  // triggers wet SSR), skip the normalDepthAtlas fetch and use the precomputed flat canopy up normal.
  // On high quality (simpleFadeStartM > 240 m), pipeline specialization folds this branch away completely.
  if (IMP_ALLOW_CLOSE_NORMAL && in.impMeta.w <= 240.0) {
    let ndSample = textureSampleLevel(normalDepthAtlas, linearSampler, atlasUv, layer, 0.0);
    let nLocal = tvec3(ndSample.rgb) * tf16(2.0) - tf16(1.0);
    let cy = tf16(in.rotTrig.x);
    let sy = tf16(in.rotTrig.y);
    let sinTheta = tf16(in.rotTrig.z);
    let cosTheta = tf16(in.rotTrig.w);
    let nTanX = nLocal.x * cy - nLocal.y * sy;
    let nTanY = nLocal.x * sy + nLocal.y * cy;
    let rawWorldN = tvec3(
      nTanX * cosTheta - nLocal.z * sinTheta,
      nTanY,
      nTanX * sinTheta + nLocal.z * cosTheta,
    );
    let worldN = rawWorldN * inverseSqrt(max(dot(rawWorldN, rawWorldN), tf16(1e-4)));
    encN = vec2<f32>(octEncodeTreeImpH(worldN));
  }
  var motionUv = vec2<f32>(2.0, 2.0);
  if (in.prevUvNum.z > 1e-6) {
    motionUv = in.clipPos.xy * frame.internalSize.zw - (in.prevUvNum.xy / in.prevUvNum.z);
  }
  var out: TreeImpPrepassOut;
  out.normalRoughness = vec4<f32>(encN, 0.76, 3.0 / 255.0);
  out.motion = motionUv;
  return out;
}
`;

function replaceAnchor(src: string, anchor: string, replacement: string, label: string): string {
  if (!src.includes(anchor)) throw new Error(`${label} anchor not found`);
  return src.replace(anchor, replacement);
}

function replaceAllAnchor(src: string, anchor: string, replacement: string, label: string): string {
  if (!src.includes(anchor)) throw new Error(`${label} anchor not found`);
  return src.replaceAll(anchor, replacement);
}

function buildTreeLightingWgsl(): string {
  let hooked = replaceAnchor(
    TREE_LIGHTING_WGSL,
    TREE_LIGHT_LIT_SIG_ANCHOR,
    TREE_LIGHT_LIT_SIG_HOOKED,
    'trees/lighting.ts shadeTreeLit signature',
  );
  hooked = replaceAnchor(hooked, TREE_LIGHT_RET_ANCHOR, TREE_LIGHT_RET_HOOKED, 'trees/lighting.ts');
  hooked = replaceAnchor(
    hooked,
    TREE_LIGHT_SIG_ANCHOR,
    TREE_LIGHT_SIG_HOOKED,
    'trees/lighting.ts shadeTreeSurface signature',
  );
  return replaceAnchor(
    hooked,
    TREE_LIGHT_SURFACE_RET_ANCHOR,
    TREE_LIGHT_SURFACE_RET_HOOKED,
    'trees/lighting.ts shadeTreeSurface call',
  );
}

/** Trees bind @group(0)=pass, @group(1)=bucket, @group(2)=shadows, leaving @group(3) for ambient within maxBindGroups=4. */
const TREE_AMBIENT_BIND_GROUP = 3;

/** Composes trees.wgsl with invariant clip position, M1.5 neutral hooks, optional shader-f16, and opaque/fade prepass. */
export function buildTreeMeshShaderWgsl(useF16 = false): string {
  let hooked = replaceAnchor(
    treesWgsl,
    TREE_PARAMS_WIND_ANCHOR,
    TREE_PARAMS_WIND_HOOKED,
    'trees.wgsl TreeParams',
  );
  hooked = replaceAnchor(hooked, TREE_POS_ANCHOR, TREE_POS_INVARIANT, 'trees.wgsl position');
  hooked = replaceAnchor(hooked, TREE_MESH_VOUT_ANCHOR, TREE_MESH_VOUT_HOOKED, 'trees.wgsl VOut');
  hooked = replaceAnchor(hooked, TREE_MESH_WIND_ANCHOR, TREE_MESH_WIND_HOOKED, 'trees.wgsl wind');
  hooked = replaceAnchor(hooked, TREE_MESH_OUT_ANCHOR, TREE_MESH_OUT_HOOKED, 'trees.wgsl out');
  hooked = replaceAllAnchor(
    hooked,
    TREE_MESH_CALL_ANCHOR,
    TREE_MESH_CALL_HOOKED,
    'trees.wgsl shade call',
  );
  return composeWgsl(
    useF16 ? TREE_F16_ALIASES_WGSL : TREE_F32_ALIASES_WGSL,
    FRAME_UNIFORMS_WGSL,
    SEASON_LOOK_TREES_MIRROR_WGSL,
    CYLINDER_MATH_WGSL,
    OCTAHEDRAL_WGSL,
    ambientSampleWgsl(TREE_AMBIENT_BIND_GROUP),
    shadowAtWgsl(2, useF16),
    foliageWgsl,
    windWgsl,
    buildTreeLightingWgsl(),
    hooked,
    TREE_MESH_PREPASS_WGSL,
  );
}

/** Composes impostor-draw.wgsl with invariant clip position, M1.5 neutral hooks, optional shader-f16, and fsPrepass. */
export function buildTreeImpostorShaderWgsl(useF16 = false): string {
  let hooked = replaceAnchor(
    impostorDrawWgsl,
    TREE_PARAMS_WIND_ANCHOR,
    TREE_PARAMS_WIND_HOOKED,
    'impostor-draw.wgsl TreeParams',
  );
  hooked = replaceAnchor(
    hooked,
    TREE_POS_ANCHOR,
    TREE_POS_INVARIANT,
    'impostor-draw.wgsl position',
  );
  hooked = replaceAnchor(
    hooked,
    TREE_IMP_VOUT_ANCHOR,
    TREE_IMP_VOUT_HOOKED,
    'impostor-draw.wgsl VOut',
  );
  hooked = replaceAnchor(
    hooked,
    TREE_IMP_WIND_ANCHOR,
    TREE_IMP_WIND_HOOKED,
    'impostor-draw.wgsl wind',
  );
  hooked = replaceAnchor(
    hooked,
    TREE_IMP_OUT_ANCHOR,
    TREE_IMP_OUT_HOOKED,
    'impostor-draw.wgsl out',
  );
  hooked = replaceAnchor(
    hooked,
    TREE_IMP_CALL_ANCHOR,
    TREE_IMP_CALL_HOOKED,
    'impostor-draw.wgsl shade call',
  );
  return composeWgsl(
    useF16 ? TREE_F16_ALIASES_WGSL : TREE_F32_ALIASES_WGSL,
    FRAME_UNIFORMS_WGSL,
    SEASON_LOOK_TREES_MIRROR_WGSL,
    CYLINDER_MATH_WGSL,
    OCTAHEDRAL_WGSL,
    ambientSampleWgsl(TREE_AMBIENT_BIND_GROUP),
    shadowAtWgsl(2, useF16),
    foliageWgsl,
    windWgsl,
    buildTreeLightingWgsl(),
    hooked,
    TREE_IMP_PREPASS_WGSL,
  );
}

/** Composes cull.wgsl with optional `shader-f16` fade/tint/wind-amplitude precision (`f32` fallback). */
export function buildTreeCullShaderWgsl(useShaderF16 = false): string {
  const body = useShaderF16 ? cullWgsl.replace('alias cf16 = f32;', 'alias cf16 = f16;') : cullWgsl;
  return `${useShaderF16 ? 'enable f16;\n' : ''}${composeWgsl(
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    windWgsl,
    body,
  )}`;
}

/** Compiled shader source exports so browser smoke tests can inspect them directly. */
export const TREE_CULL_SHADER_WGSL = buildTreeCullShaderWgsl(false);
export const TREE_CULL_SHADER_F16_WGSL = buildTreeCullShaderWgsl(true);
export const TREE_MESH_SHADER_WGSL = buildTreeMeshShaderWgsl(false);
export const TREE_MESH_SHADER_F16_WGSL = buildTreeMeshShaderWgsl(true);
export const TREE_IMPOSTOR_SHADER_WGSL = buildTreeImpostorShaderWgsl(false);
export const TREE_IMPOSTOR_SHADER_F16_WGSL = buildTreeImpostorShaderWgsl(true);

export interface TreePassOptions {
  /** Worldgen `JobPool<GenJob, GenResult>` (or compatible `TileJobClient`). */
  pool?: TileJobClient | null;
  /** Optional explicit ringKey override (defaults to `@arcward/ringspec` `ringKey`). */
  ringKey?: RingKey;
  /** Species colour/kind definitions (defaults to `plantSpecies()` from `@arcward/content`). */
  species?: readonly PlantSpecies[];
  /** Optional residency pool sizing override. */
  residencyConfig?: Partial<TreeResidencyConfig>;
  /** Initial quality tier before the first `encode()` call (default `'low'`). */
  initialQuality?: Quality;
  /** Impostor atlas tile views rendered per frame during warmup (default `4`). */
  bakeViewsPerFrame?: number;
  /** Enable frustum culling (default `true`). */
  frustumCull?: boolean;
  /** Wind sway amplitude multiplier (default `1`, `0` disables sway). */
  windStrength?: number;
  /** Initial `prefers-reduced-motion` state freezing foliage wind sway & leaf flutter cleanly. */
  reducedMotion?: boolean;
}

export interface TreePassStats {
  selectedTiles: number;
  visibleTiles: number;
  residentTiles: number;
  cacheCapacity: number;
  activeChunks: number;
  loadedVariants: number;
  inFlightMeshes: number;
  bakedVariants: number;
  pendingBakeViews: number;
  maxDistM: number;
  lastEncodeCpuMs: number;
  stream: PlantResidencyStats;
}

function writeNormalizedPlane(
  out: Float32Array,
  offset: number,
  nx: number,
  ny: number,
  nz: number,
  d: number,
): void {
  const len = Math.hypot(nx, ny, nz);
  const inv = len > 1e-8 ? 1 / len : 1;
  out[offset] = nx * inv;
  out[offset + 1] = ny * inv;
  out[offset + 2] = nz * inv;
  out[offset + 3] = d * inv;
}

export class TreePass implements RenderPass {
  readonly name = 'trees';
  readonly order = PASS_ORDER.trees;
  readonly prepassKind: PrepassKind = 'opaque';
  readonly prepassHasDiscard = true;

  readonly #opts: TreePassOptions;
  readonly #residency: PlantResidency;
  readonly #selectScratch = createPlantSelectScratch(MAX_CULL_TILES);
  readonly #packScratch = new Uint32Array(MAX_INSTANCES_PER_TILE * PACKED_TREE_INSTANCE_U32S);
  readonly #speciesPaletteData = new Float32Array(MAX_TREE_SPECIES * SPECIES_COLOR_FLOATS);
  readonly #cullConfigBuf = new ArrayBuffer(CULL_CONFIG_BYTES);
  readonly #cullConfigF32 = new Float32Array(this.#cullConfigBuf);
  readonly #cullConfigU32 = new Uint32Array(this.#cullConfigBuf);
  readonly #variantTableBuf = new ArrayBuffer(VARIANT_TABLE_BYTES);
  readonly #variantTableF32 = new Float32Array(this.#variantTableBuf);
  readonly #variantTableU32 = new Uint32Array(this.#variantTableBuf);
  readonly #cullTileBuf = new ArrayBuffer(MAX_CULL_TILES * CULL_TILE_STRIDE_BYTES);
  readonly #cullTileF32 = new Float32Array(this.#cullTileBuf);
  readonly #cullTileU32 = new Uint32Array(this.#cullTileBuf);
  readonly #chunkData = new Uint32Array(MAX_CHUNKS);
  readonly #treeParamsData = new Float32Array(8);
  readonly #treeParamsU32 = new Uint32Array(
    this.#treeParamsData.buffer,
    this.#treeParamsData.byteOffset,
    this.#treeParamsData.length,
  );
  readonly #lastUploadedTreeParamsU32 = new Uint32Array(this.#treeParamsData.length);
  #hasUploadedTreeParams = false;
  #lastParamsUploadedBytes = 0;
  readonly #windOrigin: Vec2Tuple = [0, 0];
  readonly #camPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  readonly #bandsScratch: MutableTreeBandDistances = {
    fullFadeStartM: 0,
    fullEndM: 0,
    simpleFadeStartM: 0,
    simpleEndM: 0,
    impostorDenseFadeStartM: 0,
    impostorDenseEndM: 0,
    impostorMidFadeStartM: 0,
    impostorMidEndM: 0,
    impostorUltraFadeStartM: 0,
    impostorUltraEndM: 0,
    impostorFadeStartM: 0,
    impostorEndM: 0,
  };
  readonly #dynOffset: [number] = [0];
  readonly #color: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #depth: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView,
    depthLoadOp: 'load',
    depthStoreOp: 'store',
  };
  readonly #depthReadOnly: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView,
    depthReadOnly: true,
  };
  readonly #passDesc: GPURenderPassDescriptor = {
    label: 'trees',
    colorAttachments: [this.#color],
    depthStencilAttachment: this.#depth,
  };
  readonly #passDescReadOnly: GPURenderPassDescriptor = {
    label: 'trees',
    colorAttachments: [this.#color],
    depthStencilAttachment: this.#depthReadOnly,
  };
  readonly #computeDesc: GPUComputePassDescriptor = { label: 'trees cull' };

  #species: readonly PlantSpecies[];
  #poolClient: TileJobClient | null;
  /** `#poolClient` wrapped so grove tiles go to `genGrovePlants` (#5133); kept per client. */
  #groveWrapped: { inner: TileJobClient; outer: TileJobClient } | null = null;
  #unsubscribeGroves: (() => void) | null = null;
  #device: GPUDevice | null = null;
  #ring: RingSpec | null = null;
  #ringKey: RingKey = '';
  #explicitRingKey: RingKey | undefined;
  #quality: Quality;
  readonly #frustumCull: boolean;
  #windStrength: number;
  #reducedMotion: boolean;
  #usingF16 = false;
  #cullUsingF16 = false;
  #pendingPipelines = 0;
  #initPromise: Promise<void> | null = null;
  #bakeViewsPerFrame: number;
  #flushImpostors = false;
  #poolCapacity = 0;
  #uploadBytesPerFrame = 0;
  #poolGen = 0;
  #bucketStrideBytes = 256;
  #bucketUniformData = new ArrayBuffer(BUCKET_COUNT * 256);
  #bucketUniformF32 = new Float32Array(this.#bucketUniformData);
  #bucketUniformU32 = new Uint32Array(this.#bucketUniformData);
  #variantsDirty = true;
  #paletteDirty = true;
  #frame = 0;
  #lastSelected = 0;
  #lastVisible = 0;
  #lastChunks = 0;
  #lastEncodeCpuMs = 0;
  #lastLocalGroundH = Number.NaN;
  #hasNearbyGround = false;
  #smoothedAglM = 0;
  #hasSmoothedAgl = false;
  #lastMaxDistM = 0;

  #meshes: TreeMeshCache | null = null;
  #impostors: ImpostorAtlas | null = null;
  #packedPoolBuffer: GPUBuffer | null = null;
  // Two-slot deferred retirement queue so an earlier pass in the same GPUCommandEncoder
  // (e.g. CascadeShadowPart -> TreeShadowCaster at order 100) never submits with a destroyed
  // pool buffer when quality toggles mid-frame (#1221).
  #retirePoolPrev: GPUBuffer | null = null;
  #retirePoolNow: GPUBuffer | null = null;
  #cullConfigBuffer: GPUBuffer | null = null;
  #variantTableBuffer: GPUBuffer | null = null;
  #cullTilesBuffer: GPUBuffer | null = null;
  #chunksBuffer: GPUBuffer | null = null;
  #countersBuffer: GPUBuffer | null = null;
  #indirectArgsBuffer: GPUBuffer | null = null;
  #impostorIndexBuffer: GPUBuffer | null = null;
  #visibleInstancesBuffer: GPUBuffer | null = null;
  #visibleAuxBuffer: GPUBuffer | null = null;
  #speciesPaletteBuffer: GPUBuffer | null = null;
  #treeParamsBuffer: GPUBuffer | null = null;
  #bucketUniformBuffer: GPUBuffer | null = null;
  #sampler: GPUSampler | null = null;

  #cullBgl: GPUBindGroupLayout | null = null;
  #meshBgl: GPUBindGroupLayout | null = null;
  #impostorBgl: GPUBindGroupLayout | null = null;
  #bucketBgl: GPUBindGroupLayout | null = null;
  #cullBindGroup: GPUBindGroup | null = null;
  #meshBindGroup: GPUBindGroup | null = null;
  #shadows: ShadowResources | null = null;
  #shadowCaster: TreeShadowCaster | null = null;
  #unregisterShadowCaster: (() => void) | null = null;
  readonly #variantHeightsM = new Float32Array(MAX_TREE_VARIANTS);
  readonly #variantDeciduous = new Uint8Array(MAX_TREE_VARIANTS);
  readonly #seasonLook: SeasonLook = createSeasonLook();
  readonly #shadowSourcesScratch: {
    ringKey: RingKey;
    slots: readonly import('./residency.ts').PlantTileSlot[];
    meshes: TreeMeshCache;
    packedPoolBuffer: GPUBuffer;
    poolGen: number;
    variantTableBuffer: GPUBuffer;
    windTimeS: number;
    windStrength: number;
    variantCount: number;
    bucketHeightsM: Float32Array;
    seasonLeaf: number;
    variantDeciduous: Uint8Array;
  } = {
    ringKey: '',
    slots: [],
    meshes: undefined as unknown as TreeMeshCache,
    packedPoolBuffer: undefined as unknown as GPUBuffer,
    poolGen: 0,
    variantTableBuffer: undefined as unknown as GPUBuffer,
    windTimeS: 0,
    windStrength: 0,
    variantCount: 0,
    bucketHeightsM: this.#variantHeightsM,
    seasonLeaf: 1,
    variantDeciduous: this.#variantDeciduous,
  };
  #treeParamsFrameSeq = -1;
  #ambient: AmbientResources | null = null;
  #impostorBindGroup: GPUBindGroup | null = null;
  readonly #oneillWindowFilter = { circumferenceM: 0, bandPairs: 0 };
  #bucketBindGroup: GPUBindGroup | null = null;
  #boundUniforms: GPUBuffer | null = null;
  #boundPoolGen = -1;
  #boundAtlasGen = -1;

  #clearPipeline: GPUComputePipeline | null = null;
  #countPipeline: GPUComputePipeline | null = null;
  #prefixPipeline: GPUComputePipeline | null = null;
  #scatterPipeline: GPUComputePipeline | null = null;
  #meshOpaquePipeline: GPURenderPipeline | null = null;
  #meshFadePipeline: GPURenderPipeline | null = null;
  #impostorPipeline: GPURenderPipeline | null = null;
  #meshOpaqueEqualPipeline: GPURenderPipeline | null = null;
  #impostorEqualPipeline: GPURenderPipeline | null = null;
  #meshOpaquePrepassPipeline: GPURenderPipeline | null = null;
  #meshFadePrepassPipeline: GPURenderPipeline | null = null;
  #impostorPrepassPipeline: GPURenderPipeline | null = null;
  #impostorPrepassFarPipeline: GPURenderPipeline | null = null;
  #preparedImpSkipCloseNormal = false;
  #preparedFrameSeq = -1;
  #opaquePrepassFrameSeq = -1;
  #preparedReady = false;
  #preparedBandMask = 0;
  #preparedVariantCount = 0;
  #preparedFullMaskLo = 0;
  #preparedFullMaskHi = 0;
  #preparedSimpleMaskLo = 0;
  #preparedSimpleMaskHi = 0;
  #preparedImpostorMaskLo = 0;
  #preparedImpostorMaskHi = 0;
  #prevWindTime = 0;
  #prevWindStrength = 0;
  #hasPrevWind = false;
  #initGen = 0;

  readonly #variantSlotLookup = (species: number, variant: number): number => {
    const sp = this.#species[species];
    if (sp?.kind !== 'tree') return -1;
    const meshes = this.#meshes;
    if (!meshes) return -1;
    const prevCount = meshes.atlas.slotCount;
    const slot = meshes.ensureVariant(species, variant);
    if (slot >= 0 && meshes.atlas.slotCount !== prevCount) {
      this.#variantsDirty = true;
    }
    return slot;
  };

  readonly #handleTileUpload = (slotIndex: number, tile: PlantTile): PackedTileMeta => {
    return this.#packAndUploadTile(slotIndex, tile);
  };

  readonly #handleMeshReady = (alloc: TreeVariantAllocation): void => {
    this.#variantsDirty = true;
    const impostors = this.#impostors;
    if (impostors && alloc.slot < impostors.maxLayers) {
      impostors.queue.enqueue(alloc.slot);
    }
  };

  readonly #handleImpostorReady = (_slot: number): void => {
    this.#variantsDirty = true;
  };

  constructor(opts: TreePassOptions = {}) {
    this.#opts = opts;
    this.#species = opts.species ?? defaultPlantSpecies();
    packSpeciesPalette(this.#species, this.#speciesPaletteData);
    this.#poolClient = opts.pool ?? null;
    this.#explicitRingKey = opts.ringKey;
    this.#quality = opts.initialQuality ?? 'low';
    this.#frustumCull = opts.frustumCull ?? true;
    this.#windStrength =
      opts.windStrength !== undefined && Number.isFinite(opts.windStrength)
        ? Math.max(0, opts.windStrength)
        : 1;
    this.#reducedMotion = Boolean(opts.reducedMotion);
    const bakeViews = opts.bakeViewsPerFrame ?? DEFAULT_BAKE_VIEWS_PER_FRAME;
    this.#bakeViewsPerFrame = Number.isFinite(bakeViews)
      ? Math.max(1, Math.floor(bakeViews))
      : DEFAULT_BAKE_VIEWS_PER_FRAME;
    const cfg = this.#resolveResidencyConfig(this.#quality);
    this.#poolCapacity = cfg.capacity;
    this.#uploadBytesPerFrame = cfg.uploadBytesPerFrame;
    this.#lastMaxDistM = treeBandDistances(this.#quality).impostorEndM;
    this.#residency = new PlantResidency(this.#groveJobs(this.#poolClient), {
      capacity: cfg.capacity,
      maxOutstanding: cfg.maxOutstanding,
    });
  }

  /** Planted groves (#5133): plant tiles a grove can reach are asked for as `genGrovePlants`. */
  #groveJobs(pool: TileJobClient | null): TileJobClient | null {
    if (!pool) return null;
    if (this.#groveWrapped?.inner !== pool) {
      const outer = withGroveJobs(pool, {
        store: renderGroves,
        circumferenceM: () => this.#ring?.circumferenceM ?? 0,
      });
      this.#groveWrapped = { inner: pool, outer };
    }
    return this.#groveWrapped.outer;
  }

  /** Attaches or swaps the shared worldgen `JobPool<GenJob, GenResult>` (matching `TerrainPass`). */
  setJobPool(pool: TileJobClient | null, ringKey?: RingKey): void {
    this.#poolClient = pool;
    this.#residency.setJobClient(this.#groveJobs(pool));
    this.#meshes?.setJobClient(pool);
    if (ringKey !== undefined) {
      this.#explicitRingKey = ringKey;
      if (ringKey !== this.#ringKey) {
        this.#resetForRing(ringKey);
      }
    }
  }

  /** Replaces the linear bark/leaf colour table (e.g. for custom biome presets in tests). */
  setSpecies(species: readonly PlantSpecies[]): void {
    this.#species = species;
    packSpeciesPalette(species, this.#speciesPaletteData);
    this.#paletteDirty = true;
    this.#variantsDirty = true;
    this.#shadowCaster?.markVariantsDirty();
  }

  /**
   * Synchronises the pass's CPU-side `SeasonLook` (62, #5208) with `Renderer` before
   * `writeFrameUniforms`, driving leaf-thinning pipeline routing and shadow-caster thinning
   * with zero allocations and zero impostor re-bakes.
   */
  prepareFrameUniforms(
    _ring: RingSpec,
    _view: Readonly<ViewState>,
    _timeS: number,
    _quality: Quality,
    inputs: UniformInputs,
  ): void {
    const sl = (inputs as { season?: Readonly<SeasonLook> }).season;
    if (sl !== undefined) {
      sanitizeSeasonLook(sl, this.#seasonLook);
    }
  }

  /** Updates the pass's CPU-side `SeasonLook` directly (#5208). `null` restores neutral. */
  setSeasonLook(look: Readonly<SeasonLook> | null): void {
    sanitizeSeasonLook(look, this.#seasonLook);
  }

  /** Active CPU-side `SeasonLook` used for leaf-thinning pipeline & shadow routing. */
  get seasonLook(): Readonly<SeasonLook> {
    return this.#seasonLook;
  }

  /** True when active mesh and impostor pipelines compiled with hardware `shader-f16`. */
  get usingF16(): boolean {
    return this.#usingF16;
  }

  /** Mirror of `usingF16` matching other core render passes' diagnostic interface. */
  get lastUsedF16(): boolean {
    return this.#usingF16;
  }

  /** True when active cull compute pipelines compiled with hardware `shader-f16`. */
  get cullUsingF16(): boolean {
    return this.#cullUsingF16;
  }

  /** Byte count uploaded to the tree params uniform buffer on the most recent distinct frame (`0` when deduplicated). */
  get lastParamsUploadedBytes(): number {
    return this.#lastParamsUploadedBytes;
  }

  /** Number of asynchronous GPU pipeline compilations currently in flight for this pass. */
  get pendingSpecializedPipelineCount(): number {
    return this.#pendingPipelines;
  }

  /** Resolves once any in-flight asynchronous pipeline compilation settles. */
  async waitForPendingPipelines(): Promise<void> {
    const p = this.#initPromise;
    if (p) {
      await p.catch(() => undefined);
    }
  }

  /** True when `prefers-reduced-motion` freezes canopy wind sway and leaf flutter cleanly. */
  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  /** Enables or disables `prefers-reduced-motion` foliage wind freeze without overwriting `windStrength`. */
  setReducedMotion(reduced: boolean): void {
    const next = Boolean(reduced);
    if (this.#reducedMotion !== next) {
      this.#reducedMotion = next;
      this.#treeParamsFrameSeq = -1;
    }
  }

  /** Adjusts the vertex-shader wind sway multiplier (`0` locks trees completely still). */
  setWindStrength(strength: number): void {
    if (Number.isFinite(strength)) {
      this.#windStrength = Math.max(0, strength);
    }
  }

  /** Requests that all currently queued impostor views finish baking on the next encoded frame(s). */
  flushImpostorsNextFrame(): void {
    this.#flushImpostors = true;
  }

  /** Synchronously inserts a `PlantTile` into the GPU slot pool (deterministic tests/workbenches). */
  preloadTile(tile: PlantTile): boolean {
    if (!this.#device || !this.#packedPoolBuffer || !this.#meshes) return false;
    const meta = packPlantTile(
      tile,
      this.#packScratch,
      this.#variantSlotLookup,
      this.#oneillWindowFilter.bandPairs > 0 ? this.#oneillWindowFilter : null,
    );
    const slot = this.#residency.preload(tile, meta, this.#frame);
    if (!slot) return false;
    if (meta.count > 0) {
      const byteOffset = slot.slot * MAX_INSTANCES_PER_TILE * PACKED_TREE_INSTANCE_BYTES;
      this.#device.queue.writeBuffer(
        this.#packedPoolBuffer,
        byteOffset,
        this.#packScratch.buffer,
        this.#packScratch.byteOffset,
        meta.count * PACKED_TREE_INSTANCE_BYTES,
      );
    }
    return true;
  }

  /** Synchronously registers a `TreeMesh` for upload on the next `encode()` call. */
  preloadMesh(mesh: TreeMesh): boolean {
    if (!this.#meshes) return false;
    const slot = this.#meshes.preload(mesh);
    if (slot >= 0) this.#variantsDirty = true;
    return slot >= 0;
  }

  get stats(): TreePassStats {
    return {
      selectedTiles: this.#lastSelected,
      visibleTiles: this.#lastVisible,
      residentTiles: this.#residency.pool.size,
      cacheCapacity: this.#poolCapacity,
      activeChunks: this.#lastChunks,
      loadedVariants: this.#meshes?.loadedCount ?? 0,
      inFlightMeshes: this.#meshes?.inFlightCount ?? 0,
      bakedVariants: this.#impostors?.queue.readyCount ?? 0,
      pendingBakeViews: this.#impostors?.queue.pendingViews ?? 0,
      maxDistM: this.#lastMaxDistM,
      lastEncodeCpuMs: this.#lastEncodeCpuMs,
      stream: this.#residency.stats,
    };
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    const run = this.#initInternal(device, ring);
    this.#initPromise = run;
    try {
      await run;
    } finally {
      if (this.#initPromise === run) {
        this.#initPromise = null;
      }
    }
  }

  async #initInternal(device: GPUDevice, ring: RingSpec): Promise<void> {
    // Support clean re-initialization after device loss on the same instance.
    if (this.#device) this.destroy();
    const gen = ++this.#initGen;
    this.#pendingPipelines = 1;
    this.#hasUploadedTreeParams = false;
    this.#lastParamsUploadedBytes = 0;
    try {
      this.#device = device;
      this.#ring = ring;
      this.#syncOneillWindowFilter(ring);
      this.#ringKey = this.#explicitRingKey ?? computeRingKey(ring);
      this.#bucketStrideBytes = Math.max(256, device.limits.minUniformBufferOffsetAlignment);
      if (this.#bucketUniformData.byteLength !== BUCKET_COUNT * this.#bucketStrideBytes) {
        this.#bucketUniformData = new ArrayBuffer(BUCKET_COUNT * this.#bucketStrideBytes);
        this.#bucketUniformF32 = new Float32Array(this.#bucketUniformData);
        this.#bucketUniformU32 = new Uint32Array(this.#bucketUniformData);
      }

      const cfg = this.#resolveResidencyConfig(this.#quality);
      this.#poolCapacity = cfg.capacity;
      this.#uploadBytesPerFrame = cfg.uploadBytesPerFrame;
      this.#residency.reconfigure(cfg.capacity, cfg.maxOutstanding);
      this.#residency.setJobClient(this.#groveJobs(this.#poolClient));
      this.#unsubscribeGroves?.();
      this.#unsubscribeGroves = renderGroves.subscribe((change) => {
        const c = this.#ring?.circumferenceM ?? 0;
        if (change.ringKey !== this.#ringKey || !(c > 0)) return;
        this.#residency.refreshTiles(change.ringKey, groveTileKeys(change.changed, c));
      });

      this.#speciesPaletteBuffer = device.createBuffer({
        label: 'trees species palette',
        size: SPECIES_PALETTE_BYTES,
        usage: GPU_BUF_UNIFORM | GPU_BUF_COPY_DST,
      });
      device.queue.writeBuffer(this.#speciesPaletteBuffer, 0, this.#speciesPaletteData);
      this.#paletteDirty = false;

      this.#meshes = new TreeMeshCache(device, this.#poolClient, this.#ringKey);
      this.#createPackedPoolBuffer(device, cfg.capacity);

      this.#cullConfigBuffer = device.createBuffer({
        label: 'trees cull config',
        size: CULL_CONFIG_BYTES,
        usage: GPU_BUF_UNIFORM | GPU_BUF_COPY_DST,
      });
      this.#variantTableBuffer = device.createBuffer({
        label: 'trees variant table',
        size: VARIANT_TABLE_BYTES,
        usage: GPU_BUF_UNIFORM | GPU_BUF_COPY_DST,
      });
      this.#cullTilesBuffer = device.createBuffer({
        label: 'trees cull tiles',
        size: MAX_CULL_TILES * CULL_TILE_STRIDE_BYTES,
        usage: GPU_BUF_STORAGE | GPU_BUF_COPY_DST,
      });
      this.#chunksBuffer = device.createBuffer({
        label: 'trees cull chunks',
        size: MAX_CHUNKS * 4,
        usage: GPU_BUF_STORAGE | GPU_BUF_COPY_DST,
      });
      this.#countersBuffer = device.createBuffer({
        label: 'trees counters',
        size: (COUNTERS_U32S + CHUNK_MASK_U32S) * 4,
        usage: GPU_BUF_STORAGE,
      });
      this.#indirectArgsBuffer = device.createBuffer({
        label: 'trees indirect args',
        size: INDIRECT_ARGS_BYTES,
        usage: GPU_BUF_STORAGE | GPU_BUF_INDIRECT,
      });
      this.#impostorIndexBuffer = device.createBuffer({
        label: 'trees impostor quad indices',
        size: IMPOSTOR_QUAD_INDICES.byteLength,
        usage: GPU_BUF_INDEX | GPU_BUF_COPY_DST,
      });
      device.queue.writeBuffer(this.#impostorIndexBuffer, 0, IMPOSTOR_QUAD_INDICES);
      this.#visibleInstancesBuffer = device.createBuffer({
        label: 'trees visible instances',
        size: (MAX_VISIBLE_MESH + MAX_VISIBLE_IMPOSTOR) * VISIBLE_TREE_BYTES,
        usage: GPU_BUF_STORAGE,
      });
      this.#visibleAuxBuffer = device.createBuffer({
        label: 'trees visible aux',
        size: VISIBLE_AUX_BYTES,
        usage: GPU_BUF_STORAGE,
      });
      this.#treeParamsBuffer = device.createBuffer({
        label: 'trees params',
        size: TREE_PARAMS_BYTES,
        usage: GPU_BUF_UNIFORM | GPU_BUF_COPY_DST,
      });
      this.#bucketUniformBuffer = device.createBuffer({
        label: 'trees draw buckets',
        size: BUCKET_COUNT * this.#bucketStrideBytes,
        usage: GPU_BUF_UNIFORM | GPU_BUF_COPY_DST,
      });
      this.#sampler = device.createSampler({
        label: 'trees impostor linear',
        addressModeU: 'clamp-to-edge',
        addressModeV: 'clamp-to-edge',
        magFilter: 'linear',
        minFilter: 'linear',
      });

      this.#cullBgl = device.createBindGroupLayout({
        label: 'trees cull',
        entries: [
          { binding: 0, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'uniform' } },
          { binding: 1, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'uniform' } },
          { binding: 2, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'uniform' } },
          { binding: 3, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'read-only-storage' } },
          { binding: 4, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'read-only-storage' } },
          { binding: 5, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'read-only-storage' } },
          { binding: 6, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'storage' } },
          { binding: 7, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'storage' } },
          { binding: 8, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'storage' } },
          { binding: 9, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'uniform' } },
          { binding: 10, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'storage' } },
        ],
      });
      this.#bucketBgl = device.createBindGroupLayout({
        label: 'trees draw bucket',
        entries: [
          {
            binding: 0,
            visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
            buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: DRAW_BUCKET_BYTES },
          },
        ],
      });
      this.#bucketBindGroup = device.createBindGroup({
        label: 'trees draw buckets',
        layout: this.#bucketBgl,
        entries: [
          {
            binding: 0,
            resource: { buffer: this.#bucketUniformBuffer, offset: 0, size: DRAW_BUCKET_BYTES },
          },
        ],
      });
      this.#meshBgl = device.createBindGroupLayout({
        label: 'trees mesh',
        entries: [
          {
            binding: 0,
            visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
            buffer: { type: 'uniform' },
          },
          { binding: 1, visibility: GPU_STAGE_VERTEX, buffer: { type: 'uniform' } },
          { binding: 2, visibility: GPU_STAGE_VERTEX, buffer: { type: 'uniform' } },
          { binding: 3, visibility: GPU_STAGE_VERTEX, buffer: { type: 'read-only-storage' } },
          { binding: 4, visibility: GPU_STAGE_VERTEX, buffer: { type: 'read-only-storage' } },
          { binding: 5, visibility: GPU_STAGE_VERTEX, buffer: { type: 'read-only-storage' } },
        ],
      });
      this.#impostorBgl = device.createBindGroupLayout({
        label: 'trees impostor',
        entries: [
          {
            binding: 0,
            visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
            buffer: { type: 'uniform' },
          },
          { binding: 1, visibility: GPU_STAGE_VERTEX, buffer: { type: 'uniform' } },
          { binding: 2, visibility: GPU_STAGE_VERTEX, buffer: { type: 'read-only-storage' } },
          { binding: 3, visibility: GPU_STAGE_VERTEX, buffer: { type: 'read-only-storage' } },
          {
            binding: 4,
            visibility: GPU_STAGE_FRAGMENT,
            texture: { sampleType: 'float', viewDimension: '2d-array' },
          },
          {
            binding: 5,
            visibility: GPU_STAGE_FRAGMENT,
            texture: { sampleType: 'float', viewDimension: '2d-array' },
          },
          { binding: 6, visibility: GPU_STAGE_FRAGMENT, sampler: { type: 'filtering' } },
          { binding: 7, visibility: GPU_STAGE_VERTEX, buffer: { type: 'read-only-storage' } },
          {
            binding: 8,
            visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
            buffer: { type: 'uniform' },
          },
        ],
      });

      const hasF16 =
        typeof device.features?.has === 'function' && device.features.has('shader-f16');
      const cullLayout = device.createPipelineLayout({ bindGroupLayouts: [this.#cullBgl] });

      this.#shadows?.release();
      const shadows = ShadowResources.acquire(device);
      this.#shadows = shadows;
      const prevAmbient = this.#ambient;
      const ambient = AmbientResources.acquire(device);
      this.#ambient = ambient;
      prevAmbient?.release();
      const meshPipelineLayout = device.createPipelineLayout({
        bindGroupLayouts: [this.#meshBgl, this.#bucketBgl, shadows.layout, ambient.layout],
      });
      const meshPrepassPipelineLayout = device.createPipelineLayout({
        bindGroupLayouts: [this.#meshBgl, this.#bucketBgl],
      });
      const meshVertexBuffers: GPUVertexBufferLayout[] = [
        {
          arrayStride: TREE_VERTEX_STRIDE_BYTES,
          attributes: [
            { shaderLocation: 0, offset: 0, format: 'float32x3' },
            { shaderLocation: 1, offset: 12, format: 'float32x3' },
            { shaderLocation: 2, offset: 24, format: 'float32x2' },
          ],
        },
      ];

      const impostorPipelineLayout = device.createPipelineLayout({
        bindGroupLayouts: [this.#impostorBgl, this.#bucketBgl, shadows.layout, ambient.layout],
      });
      const impostorPrepassPipelineLayout = device.createPipelineLayout({
        bindGroupLayouts: [this.#impostorBgl, this.#bucketBgl],
      });
      const prepassTargets: GPUColorTargetState[] = [
        { format: RENDER_TARGETS.normalRoughness.format },
        { format: RENDER_TARGETS.motion.format },
      ];
      const meshPrimitive: GPUPrimitiveState = {
        topology: 'triangle-list',
        cullMode: 'back',
        frontFace: 'cw',
      };
      const impostorPrimitive: GPUPrimitiveState = {
        topology: 'triangle-list',
        cullMode: 'none',
      };
      const depthGreater: GPUDepthStencilState = {
        format: SCENE_DEPTH_FORMAT,
        depthWriteEnabled: true,
        depthCompare: 'greater',
      };
      const depthEqual: GPUDepthStencilState = {
        format: SCENE_DEPTH_FORMAT,
        depthWriteEnabled: false,
        depthCompare: 'equal',
      };

      const buildDrawPipelines = (useF16: boolean) => {
        const meshModule = device.createShaderModule({
          label: useF16 ? 'trees mesh.f16' : 'trees mesh',
          code: useF16 ? TREE_MESH_SHADER_F16_WGSL : TREE_MESH_SHADER_WGSL,
        });
        const impostorModule = device.createShaderModule({
          label: useF16 ? 'trees impostor.f16' : 'trees impostor',
          code: useF16 ? TREE_IMPOSTOR_SHADER_F16_WGSL : TREE_IMPOSTOR_SHADER_WGSL,
        });
        const meshVertex: GPUVertexState = {
          module: meshModule,
          entryPoint: 'vs',
          buffers: meshVertexBuffers,
        };
        const meshPrepassVertex: GPUVertexState = {
          module: meshModule,
          entryPoint: 'vsPrepass',
          buffers: meshVertexBuffers,
        };
        return Promise.all([
          device.createRenderPipelineAsync({
            label: 'trees mesh opaque',
            layout: meshPipelineLayout,
            vertex: meshVertex,
            fragment: {
              module: meshModule,
              entryPoint: 'fsOpaque',
              targets: [{ format: SCENE_COLOR_FORMAT }],
            },
            primitive: meshPrimitive,
            depthStencil: depthGreater,
          }),
          device.createRenderPipelineAsync({
            label: 'trees mesh fade',
            layout: meshPipelineLayout,
            vertex: meshVertex,
            fragment: {
              module: meshModule,
              entryPoint: 'fs',
              targets: [{ format: SCENE_COLOR_FORMAT }],
            },
            primitive: meshPrimitive,
            depthStencil: depthGreater,
          }),
          device.createRenderPipelineAsync({
            label: 'trees impostor',
            layout: impostorPipelineLayout,
            vertex: { module: impostorModule, entryPoint: 'vs' },
            fragment: {
              module: impostorModule,
              entryPoint: 'fs',
              targets: [{ format: SCENE_COLOR_FORMAT }],
            },
            primitive: impostorPrimitive,
            depthStencil: depthGreater,
          }),
          device.createRenderPipelineAsync({
            label: 'trees mesh opaque equal',
            layout: meshPipelineLayout,
            vertex: meshVertex,
            fragment: {
              module: meshModule,
              entryPoint: 'fsOpaque',
              targets: [{ format: SCENE_COLOR_FORMAT }],
            },
            primitive: meshPrimitive,
            depthStencil: depthEqual,
          }),
          device.createRenderPipelineAsync({
            label: 'trees impostor equal',
            layout: impostorPipelineLayout,
            vertex: { module: impostorModule, entryPoint: 'vs' },
            fragment: {
              module: impostorModule,
              entryPoint: 'fsEqual',
              targets: [{ format: SCENE_COLOR_FORMAT }],
            },
            primitive: impostorPrimitive,
            depthStencil: depthEqual,
          }),
          device.createRenderPipelineAsync({
            label: 'trees mesh opaque prepass',
            layout: meshPrepassPipelineLayout,
            vertex: meshPrepassVertex,
            fragment: {
              module: meshModule,
              entryPoint: 'fsPrepassOpaque',
              targets: prepassTargets,
            },
            primitive: meshPrimitive,
            depthStencil: depthGreater,
          }),
          device.createRenderPipelineAsync({
            label: 'trees mesh fade prepass',
            layout: meshPrepassPipelineLayout,
            vertex: meshPrepassVertex,
            fragment: {
              module: meshModule,
              entryPoint: 'fsPrepassFade',
              targets: prepassTargets,
            },
            primitive: meshPrimitive,
            depthStencil: depthGreater,
          }),
          device.createRenderPipelineAsync({
            label: 'trees impostor prepass',
            layout: impostorPrepassPipelineLayout,
            vertex: { module: impostorModule, entryPoint: 'vsPrepass' },
            fragment: {
              module: impostorModule,
              entryPoint: 'fsPrepass',
              targets: prepassTargets,
            },
            primitive: impostorPrimitive,
            depthStencil: depthGreater,
          }),
          device.createRenderPipelineAsync({
            label: 'trees impostor prepass far',
            layout: impostorPrepassPipelineLayout,
            vertex: { module: impostorModule, entryPoint: 'vsPrepass' },
            fragment: {
              module: impostorModule,
              entryPoint: 'fsPrepass',
              targets: prepassTargets,
              constants: { IMP_ALLOW_CLOSE_NORMAL: 0 },
            },
            primitive: impostorPrimitive,
            depthStencil: depthGreater,
          }),
        ]);
      };

      const compileDrawPipelines = async (): Promise<{
        usedF16: boolean;
        pipelines: Awaited<ReturnType<typeof buildDrawPipelines>>;
      }> => {
        if (!hasF16) {
          return { usedF16: false, pipelines: await buildDrawPipelines(false) };
        }
        try {
          return { usedF16: true, pipelines: await buildDrawPipelines(true) };
        } catch (err) {
          if (gen !== this.#initGen) throw err;
          return { usedF16: false, pipelines: await buildDrawPipelines(false) };
        }
      };

      const impostorsPromise = ImpostorAtlas.create(device, this.#speciesPaletteBuffer).then(
        (impostors) => {
          if (gen !== this.#initGen) {
            impostors.destroy();
            return null;
          }
          this.#impostors = impostors;
          return impostors;
        },
      );
      const shadowCasterPromise = TreeShadowCaster.create(device, {
        syncForShadow: (ctx) => this.#syncForShadow(ctx),
      }).then((shadowCaster) => {
        if (gen !== this.#initGen) {
          shadowCaster.destroy();
          return null;
        }
        this.#shadowCaster = shadowCaster;
        return shadowCaster;
      });

      const buildCullPipelines = (useF16: boolean) => {
        const cullModule = device.createShaderModule({
          label: useF16 ? 'trees cull.f16' : 'trees cull',
          code: useF16 ? TREE_CULL_SHADER_F16_WGSL : TREE_CULL_SHADER_WGSL,
        });
        return Promise.all([
          device.createComputePipelineAsync({
            label: 'trees cull clear',
            layout: cullLayout,
            compute: { module: cullModule, entryPoint: 'csClear' },
          }),
          device.createComputePipelineAsync({
            label: 'trees cull count',
            layout: cullLayout,
            compute: { module: cullModule, entryPoint: 'csCount' },
          }),
          device.createComputePipelineAsync({
            label: 'trees cull prefix',
            layout: cullLayout,
            compute: { module: cullModule, entryPoint: 'csPrefixSum' },
          }),
          device.createComputePipelineAsync({
            label: 'trees cull scatter',
            layout: cullLayout,
            compute: { module: cullModule, entryPoint: 'csScatter' },
          }),
        ]);
      };

      const compileCullPipelines = async (): Promise<{
        usedF16: boolean;
        pipelines: Awaited<ReturnType<typeof buildCullPipelines>>;
      }> => {
        if (!hasF16) {
          return { usedF16: false, pipelines: await buildCullPipelines(false) };
        }
        try {
          return { usedF16: true, pipelines: await buildCullPipelines(true) };
        } catch (err) {
          if (gen !== this.#initGen) throw err;
          return { usedF16: false, pipelines: await buildCullPipelines(false) };
        }
      };

      const [impostors, shadowCaster, cullRes, drawRes] = await Promise.all([
        impostorsPromise,
        shadowCasterPromise,
        compileCullPipelines(),
        compileDrawPipelines(),
      ]);

      if (gen !== this.#initGen || !impostors || !shadowCaster) return;
      const [clearP, countP, prefixP, scatterP] = cullRes.pipelines;
      const [
        meshOpaqueP,
        meshFadeP,
        impostorP,
        meshOpaqueEqP,
        impostorEqP,
        meshOpaquePreP,
        meshFadePreP,
        impostorPreP,
        impostorPreFarP,
      ] = drawRes.pipelines;
      this.#clearPipeline = clearP;
      this.#countPipeline = countP;
      this.#prefixPipeline = prefixP;
      this.#scatterPipeline = scatterP;
      this.#meshOpaquePipeline = meshOpaqueP;
      this.#meshFadePipeline = meshFadeP;
      this.#impostorPipeline = impostorP;
      this.#meshOpaqueEqualPipeline = meshOpaqueEqP;
      this.#impostorEqualPipeline = impostorEqP;
      this.#meshOpaquePrepassPipeline = meshOpaquePreP;
      this.#meshFadePrepassPipeline = meshFadePreP;
      this.#impostorPrepassPipeline = impostorPreP;
      this.#impostorPrepassFarPipeline = impostorPreFarP;
      this.#usingF16 = drawRes.usedF16;
      this.#cullUsingF16 = cullRes.usedF16;
      this.#variantsDirty = true;
      if (this.#shadowCaster) {
        this.#unregisterShadowCaster = registerShadowCaster(device, this.#shadowCaster);
      }
      this.#reportMemory();
    } catch (err) {
      if (gen === this.#initGen) this.destroy();
      throw err;
    } finally {
      if (gen === this.#initGen) {
        this.#pendingPipelines = 0;
      }
    }
  }

  setRing(ring: RingSpec, ringKey?: RingKey): void {
    this.#ring = ring;
    this.#syncOneillWindowFilter(ring);
    if (ringKey !== undefined) this.#explicitRingKey = ringKey;
    const nextKey = this.#explicitRingKey ?? computeRingKey(ring);
    if (nextKey !== this.#ringKey) {
      this.#resetForRing(nextKey);
    }
  }

  resetHistory(): void {
    this.#hasPrevWind = false;
  }

  #resetForRing(nextKey: RingKey): void {
    this.#ringKey = nextKey;
    this.#residency.reset();
    this.#meshes?.reset(nextKey);
    this.#impostors?.reset();
    this.#variantsDirty = true;
    this.#preparedFrameSeq = -1;
    this.#opaquePrepassFrameSeq = -1;
    this.#preparedReady = false;
    this.#hasPrevWind = false;
    this.#treeParamsFrameSeq = -1;
    this.#lastLocalGroundH = Number.NaN;
    this.#hasNearbyGround = false;
    this.#smoothedAglM = 0;
    this.#hasSmoothedAgl = false;
    this.#lastMaxDistM = treeBandDistances(this.#quality).impostorEndM;
  }

  get hasPrepassWork(): boolean {
    return this.#preparedReady;
  }

  /** Uploads tree/impostor work and dispatches GPU culling before `PrepassPass` opens its encoder. */
  preparePrepass(baseCtx: FrameContext): void {
    this.#opaquePrepassFrameSeq = -1;
    this.#prepareCull(baseCtx as HifiFrameContext);
  }

  /**
   * Draws only discard-free opaque Band 0/1 tree meshes in `PrepassPass` Phase (a) before
   * base terrain so hardware HSR / Early-Z rejects covered terrain prepass fragments (#794).
   */
  prepassOpaque(baseCtx: FrameContext, rpass: GPURenderPassEncoder): void {
    const ctx = baseCtx as HifiFrameContext;
    if (ctx.frameSeq !== undefined && this.#preparedFrameSeq !== ctx.frameSeq) return;
    if (
      !this.#preparedReady ||
      !this.#meshOpaquePrepassPipeline ||
      !this.#meshFadePrepassPipeline ||
      !this.#impostorPrepassPipeline
    ) {
      return;
    }
    const thinningActive = this.#seasonLook.leaf < 0.999;
    // When deciduous leaves are partially thinned, defer opaque mesh buckets to prepass() Phase (c)
    // using the discard-capable #meshFadePrepassPipeline so object-space leaf thinning writes exact depth.
    if (thinningActive) return;
    const impPrepass =
      this.#preparedImpSkipCloseNormal && this.#impostorPrepassFarPipeline
        ? this.#impostorPrepassFarPipeline
        : this.#impostorPrepassPipeline;
    this.#opaquePrepassFrameSeq = ctx.frameSeq !== undefined ? ctx.frameSeq : -2;
    this.#recordDraws(
      rpass,
      this.#meshOpaquePrepassPipeline,
      this.#meshFadePrepassPipeline,
      impPrepass,
      true,
      true,
      false,
    );
  }

  /**
   * Draws fading meshes and impostor billboards in `PrepassPass` Phase (c) after base terrain
   * (and also includes opaque meshes when invoked standalone without `prepassOpaque`).
   */
  prepass(baseCtx: FrameContext, rpass: GPURenderPassEncoder): void {
    const ctx = baseCtx as HifiFrameContext;
    if (ctx.frameSeq !== undefined && this.#preparedFrameSeq !== ctx.frameSeq) return;
    if (
      !this.#preparedReady ||
      !this.#meshOpaquePrepassPipeline ||
      !this.#meshFadePrepassPipeline ||
      !this.#impostorPrepassPipeline
    ) {
      return;
    }
    const seq = ctx.frameSeq;
    const opaqueAlreadyRan =
      (seq !== undefined && this.#opaquePrepassFrameSeq === seq) ||
      (seq === undefined && this.#opaquePrepassFrameSeq === -2);
    const impPrepass =
      this.#preparedImpSkipCloseNormal && this.#impostorPrepassFarPipeline
        ? this.#impostorPrepassFarPipeline
        : this.#impostorPrepassPipeline;
    const thinningActive = this.#seasonLook.leaf < 0.999;
    this.#opaquePrepassFrameSeq = -1;
    this.#recordDraws(
      rpass,
      thinningActive ? this.#meshFadePrepassPipeline : this.#meshOpaquePrepassPipeline,
      this.#meshFadePrepassPipeline,
      impPrepass,
      true,
      !opaqueAlreadyRan,
      true,
    );
  }

  encode(baseCtx: FrameContext): void {
    const ctx = baseCtx as HifiFrameContext;
    const t0 = performance.now();
    const seq = ctx.frameSeq;
    const reused = seq !== undefined && this.#preparedFrameSeq === seq;
    if (!reused) {
      this.#prepareCull(ctx);
    }
    this.#preparedFrameSeq = -1;
    if (!this.#preparedReady) return;

    const useEqual = ctx.prepassRan === true;
    const thinningActive = this.#seasonLook.leaf < 0.999;
    const opaqueP = useEqual
      ? this.#meshOpaqueEqualPipeline
      : thinningActive
        ? this.#meshFadePipeline
        : this.#meshOpaquePipeline;
    // After PrepassPass already executed dither & leaf-thinning rejection, meshes reuse the
    // discard-free equal-depth pipeline so Metal 3 TBDR Early-Z stays active and one setPipeline switch is saved.
    const fadeP = useEqual ? this.#meshOpaqueEqualPipeline : this.#meshFadePipeline;
    const impostorP = useEqual ? this.#impostorEqualPipeline : this.#impostorPipeline;
    if (!opaqueP || !fadeP || !impostorP) return;

    // 2. Scene render pass: front-to-back by band (full mesh -> simplified mesh -> impostors).
    // When prepass already ran `#prepareCull` (`reused === true`, so no compute pass flushed
    // `ctx.encoder` during `encode`), coalesce directly into `ctx.sharedColorPass` (#1170).
    const shared = ctx.sharedColorPass;
    if (reused && useEqual && shared?.hasDepth) {
      applySharedColorViewport(
        shared.encoder,
        ctx.targets?.internalWidth,
        ctx.targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      this.#recordDraws(shared.encoder, opaqueP, fadeP, impostorP);
    } else {
      let rpass: GPURenderPassEncoder | null = null;
      try {
        this.#color.view = ctx.colorView;
        let desc: GPURenderPassDescriptor;
        if (useEqual) {
          this.#depthReadOnly.view = ctx.depthView;
          desc = this.#passDescReadOnly;
        } else {
          this.#depth.view = ctx.depthView;
          desc = this.#passDesc;
        }
        rpass = ctx.encoder.beginRenderPass(desc);
        applySharedColorViewport(
          rpass,
          ctx.targets?.internalWidth,
          ctx.targets?.internalHeight,
          ctx.width,
          ctx.height,
        );
        this.#recordDraws(rpass, opaqueP, fadeP, impostorP);
      } finally {
        try {
          rpass?.end();
        } finally {
          const none = undefined as unknown as GPUTextureView;
          this.#color.view = none;
          this.#depth.view = none;
          this.#depthReadOnly.view = none;
        }
      }
    }
    this.#lastEncodeCpuMs = reused
      ? this.#lastEncodeCpuMs + (performance.now() - t0)
      : performance.now() - t0;
  }

  #prepareCull(ctx: HifiFrameContext): void {
    this.#preparedReady = false;
    this.#preparedFrameSeq = ctx.frameSeq ?? -2;
    const device = this.#device;
    const meshes = this.#meshes;
    const impostors = this.#impostors;
    if (
      !device ||
      !meshes ||
      !impostors ||
      !this.#clearPipeline ||
      !this.#countPipeline ||
      !this.#prefixPipeline ||
      !this.#scatterPipeline ||
      !this.#meshOpaquePipeline ||
      !this.#meshFadePipeline ||
      !this.#impostorPipeline ||
      !this.#bucketBindGroup ||
      !this.#indirectArgsBuffer ||
      !this.#cullConfigBuffer ||
      !this.#cullTilesBuffer ||
      !this.#chunksBuffer ||
      !this.#treeParamsBuffer ||
      !this.#speciesPaletteBuffer
    ) {
      return;
    }

    const t0 = performance.now();
    this.#frame++;
    this.#flushRetiredPool();

    if (ctx.quality !== this.#quality) {
      this.#quality = ctx.quality;
      const cfg = this.#resolveResidencyConfig(ctx.quality);
      this.#uploadBytesPerFrame = cfg.uploadBytesPerFrame;
      if (this.#residency.reconfigure(cfg.capacity, cfg.maxOutstanding)) {
        this.#poolCapacity = cfg.capacity;
        this.#createPackedPoolBuffer(device, cfg.capacity);
        this.#reportMemory();
      }
    }

    if (this.#ring !== ctx.ring) {
      this.setRing(ctx.ring);
    }

    if (this.#paletteDirty) {
      device.queue.writeBuffer(this.#speciesPaletteBuffer, 0, this.#speciesPaletteData);
      this.#paletteDirty = false;
      // Re-bake existing variant impostors so atlas albedo matches the updated palette.
      impostors.reset();
      const slots = meshes.atlas.slots;
      for (let i = 0; i < slots.length; i++) {
        const s = slots[i];
        if (s?.ready) impostors.queue.enqueue(s.slot);
      }
      this.#variantsDirty = true;
    }

    const cam = this.#camPos;
    cam.ts0 = ctx.view.ts0;
    cam.s = ctx.view.s;
    cam.u = ctx.view.u;
    cam.h = ctx.view.h;

    const safeCamH = Number.isFinite(cam.h) ? cam.h : 0;
    const localGroundH = Number.isFinite(this.#lastLocalGroundH) ? this.#lastLocalGroundH : 0;
    const keepAerialFallback =
      ctx.view.mode !== VIEW_MODE.walk ||
      (this.#hasSmoothedAgl && this.#smoothedAglM > FLY_ALTITUDE_START_M);
    const rawAglM = this.#hasNearbyGround
      ? Math.max(0, safeCamH - localGroundH)
      : keepAerialFallback
        ? Math.max(0, safeCamH - localGroundH)
        : 0;
    this.#smoothedAglM = advanceSmoothedAglM(this.#smoothedAglM, this.#hasSmoothedAgl, rawAglM);
    this.#hasSmoothedAgl = true;
    const bands = treeBandDistancesInto(ctx.quality, this.#smoothedAglM, this.#bandsScratch);
    this.#lastMaxDistM = bands.impostorEndM;

    const aspect = Math.max(1, ctx.width) / Math.max(1, ctx.height);
    const selectedCount = selectPlantTilesInto(
      {
        ring: ctx.ring,
        cam,
        maxDistM: bands.impostorEndM,
        yaw: ctx.view.yaw,
        pitch: ctx.view.pitch,
        fovRad: ctx.view.fovRad,
        aspect,
        frustumCull: this.#frustumCull,
      },
      this.#selectScratch,
    );
    this.#lastSelected = selectedCount;

    const residentDraws = this.#residency.update(
      this.#selectScratch.tiles,
      selectedCount,
      this.#ringKey,
      this.#frame,
      t0,
      this.#uploadBytesPerFrame,
      this.#handleTileUpload,
    );

    // Track local terrain elevation from the closest resident tiles (<= 1 km) so flying
    // above elevated plateaus measures true AGL instead of elevation above sea datum.
    let nearGroundSum = 0;
    let nearGroundCount = 0;
    for (let i = 0; i < residentDraws.length && nearGroundCount < 6; i++) {
      const draw = residentDraws[i] as ResidentPlantDraw;
      if (draw.selected.minDistM > 1024) break;
      if (draw.slot.count <= 0) continue;
      nearGroundSum += 0.5 * (draw.slot.minH + draw.slot.maxH);
      nearGroundCount++;
    }
    this.#hasNearbyGround = nearGroundCount > 0;
    if (nearGroundCount > 0) {
      this.#lastLocalGroundH = nearGroundSum / nearGroundCount;
    }

    meshes.retryPending(t0);
    const prevMeshBytes = meshes.byteLength;
    meshes.flushUploads(ctx.encoder, this.#handleMeshReady);
    if (meshes.byteLength !== prevMeshBytes) this.#reportMemory();

    // Amortize impostor atlas view bakes across frames (or drain up to one full variant when flushed).
    impostors.retireSubmitted(ctx.encoder);
    if (impostors.queue.pendingViews > 0) {
      const budget = this.#flushImpostors ? IMPOSTOR_VIEWS_PER_VARIANT : this.#bakeViewsPerFrame;
      impostors.encodePending(
        ctx.encoder,
        meshes.vertexBuffer,
        meshes.indexBuffer,
        (slot) => meshes.atlas.getSlot(slot),
        budget,
        this.#handleImpostorReady,
      );
      if (impostors.queue.pendingViews === 0) {
        this.#flushImpostors = false;
      }
    } else {
      this.#flushImpostors = false;
    }

    if (this.#variantsDirty) {
      this.#syncVariantBuffers(device, meshes, impostors);
      this.#variantsDirty = false;
      this.#reportMemory();
    }

    const variantCount = meshes.atlas.slotCount;
    if (residentDraws.length === 0 || variantCount === 0 || meshes.loadedCount === 0) {
      this.#lastVisible = 0;
      this.#lastChunks = 0;
      this.#lastEncodeCpuMs = performance.now() - t0;
      return;
    }

    // Build visible tile descriptors and 64-instance compute chunk table (allocation-free).
    const R = Math.max(1000, ctx.ring.radiusM);
    const camH = cam.h;
    const tileF32 = this.#cullTileF32;
    const tileU32 = this.#cullTileU32;
    const chunkData = this.#chunkData;
    let visibleTileCount = 0;
    let chunkCount = 0;
    let fullMaskLo = 0;
    let fullMaskHi = 0;
    let simpleMaskLo = 0;
    let simpleMaskHi = 0;
    let impostorMaskLo = 0;
    let impostorMaskHi = 0;
    let frameBandMask = 0;

    const maxTiles = Math.min(residentDraws.length, MAX_CULL_TILES);
    for (let i = 0; i < maxTiles; i++) {
      const draw = residentDraws[i] as ResidentPlantDraw;
      const sel: SelectedPlantTile = draw.selected;
      const slot = draw.slot;
      const dzMin = camH < slot.minH ? slot.minH - camH : camH > slot.maxH ? camH - slot.maxH : 0;
      const dzMax = Math.max(Math.abs(camH - slot.minH), Math.abs(camH - slot.maxH));
      // Conservative ring-curvature sagitta shift over the tile's furthest horizontal corner.
      const sagitta = (sel.maxDistM * sel.maxDistM) / (2 * R);
      const minDist3D = Math.max(0, Math.hypot(sel.minDistM, dzMin) - sagitta);
      const maxDist3D = Math.hypot(sel.maxDistM, dzMax + sagitta);
      const bandSel = selectTileBands(minDist3D, maxDist3D, slot.count, bands);
      if (bandSel.bandMask === 0 || bandSel.activePrefix === 0) continue;

      const tileChunks = Math.ceil(bandSel.activePrefix / WORKGROUP_SIZE);
      if (chunkCount + tileChunks > MAX_CHUNKS) break;

      const tIdx = visibleTileCount++;
      const o = tIdx * CULL_TILE_STRIDE_FLOATS;
      tileF32[o] = sel.originCamRelS;
      tileF32[o + 1] = sel.originCamRelU;
      tileF32[o + 2] = floorMod(sel.key.ts * PLANT_TILE_EDGE_M, PERIODIC_ANCHOR_M);
      tileF32[o + 3] = floorMod(sel.key.tu * PLANT_TILE_EDGE_M, PERIODIC_ANCHOR_M);
      tileU32[o + 4] = slot.slot >>> 0;
      tileU32[o + 5] = bandSel.activePrefix >>> 0;
      tileU32[o + 6] = bandSel.bandMask >>> 0;
      tileU32[o + 7] = 0;

      for (let c = 0; c < tileChunks; c++) {
        chunkData[chunkCount++] = ((c << 16) | tIdx) >>> 0;
      }
      if ((bandSel.bandMask & BAND_BIT_FULL) !== 0) {
        fullMaskLo = (fullMaskLo | slot.variantMaskLo) >>> 0;
        fullMaskHi = (fullMaskHi | slot.variantMaskHi) >>> 0;
      }
      if ((bandSel.bandMask & BAND_BIT_SIMPLE) !== 0) {
        simpleMaskLo = (simpleMaskLo | slot.variantMaskLo) >>> 0;
        simpleMaskHi = (simpleMaskHi | slot.variantMaskHi) >>> 0;
      }
      if ((bandSel.bandMask & BAND_BIT_IMPOSTOR) !== 0) {
        impostorMaskLo = (impostorMaskLo | slot.variantMaskLo) >>> 0;
        impostorMaskHi = (impostorMaskHi | slot.variantMaskHi) >>> 0;
      }
      frameBandMask |= bandSel.bandMask;
    }

    this.#lastVisible = visibleTileCount;
    this.#lastChunks = chunkCount;
    if (visibleTileCount === 0 || chunkCount === 0) {
      this.#lastEncodeCpuMs = performance.now() - t0;
      return;
    }

    this.#ensureBindGroups(device, ctx.frameUniforms, impostors);
    if (!this.#cullBindGroup || !this.#meshBindGroup || !this.#impostorBindGroup) {
      this.#lastEncodeCpuMs = performance.now() - t0;
      return;
    }

    // Upload per-frame normalized camera frustum planes, band radii, and wind phase.
    this.#writeCullConfig(
      ctx.view.yaw,
      ctx.view.pitch,
      ctx.view.fovRad,
      aspect,
      variantCount,
      chunkCount,
      bands,
    );
    device.queue.writeBuffer(this.#cullConfigBuffer, 0, this.#cullConfigBuf);
    device.queue.writeBuffer(
      this.#cullTilesBuffer,
      0,
      this.#cullTileBuf,
      0,
      visibleTileCount * CULL_TILE_STRIDE_BYTES,
    );
    device.queue.writeBuffer(
      this.#chunksBuffer,
      0,
      chunkData.buffer,
      chunkData.byteOffset,
      chunkCount * 4,
    );
    this.#writeTreeParams(device, ctx);

    // 1. GPU frustum + band + rank-prefix compaction.
    const cpass = ctx.encoder.beginComputePass(this.#computeDesc);
    try {
      cpass.setBindGroup(0, this.#cullBindGroup);
      cpass.setPipeline(this.#clearPipeline);
      cpass.dispatchWorkgroups(Math.ceil(BUCKET_COUNT / WORKGROUP_SIZE));
      cpass.setPipeline(this.#countPipeline);
      cpass.dispatchWorkgroups(chunkCount);
      cpass.setPipeline(this.#prefixPipeline);
      cpass.dispatchWorkgroups(1);
      cpass.setPipeline(this.#scatterPipeline);
      cpass.dispatchWorkgroups(chunkCount);
    } finally {
      cpass.end();
    }

    this.#preparedBandMask = frameBandMask;
    this.#preparedVariantCount = variantCount;
    this.#preparedFullMaskLo = fullMaskLo;
    this.#preparedFullMaskHi = fullMaskHi;
    this.#preparedSimpleMaskLo = simpleMaskLo;
    this.#preparedSimpleMaskHi = simpleMaskHi;
    this.#preparedImpostorMaskLo = impostorMaskLo;
    this.#preparedImpostorMaskHi = impostorMaskHi;
    this.#preparedReady = true;
    this.#lastEncodeCpuMs = performance.now() - t0;
  }

  #recordDraws(
    rpass: GPURenderPassEncoder,
    opaquePipeline: GPURenderPipeline,
    fadePipeline: GPURenderPipeline,
    impostorPipeline: GPURenderPipeline,
    isPrepass = false,
    drawOpaque = true,
    drawDiscard = true,
  ): void {
    const meshes = this.#meshes;
    const impostors = this.#impostors;
    const indirect = this.#indirectArgsBuffer;
    if (!meshes || !impostors || !indirect || !this.#bucketBindGroup) return;
    const frameBandMask = this.#preparedBandMask;
    const variantCount = this.#preparedVariantCount;
    const fullMaskLo = this.#preparedFullMaskLo;
    const fullMaskHi = this.#preparedFullMaskHi;
    const simpleMaskLo = this.#preparedSimpleMaskLo;
    const simpleMaskHi = this.#preparedSimpleMaskHi;
    const impostorMaskLo = this.#preparedImpostorMaskLo;
    const impostorMaskHi = this.#preparedImpostorMaskHi;
    const slots = meshes.atlas.slots;
    const stride = this.#bucketStrideBytes;
    let shadowBg: GPUBindGroup | null = null;
    let ambientBg: GPUBindGroup | null = null;
    if (!isPrepass) {
      const shadows = this.#shadows;
      const ambient = this.#ambient;
      if (!shadows || !ambient) return;
      shadows.flush();
      shadowBg = shadows.bindGroup;
      ambientBg = ambient.bindGroup;
    }
    const dyn = this.#dynOffset;

    if (
      (drawOpaque || drawDiscard) &&
      (frameBandMask & (BAND_BIT_FULL | BAND_BIT_SIMPLE)) !== 0 &&
      this.#meshBindGroup
    ) {
      rpass.setBindGroup(0, this.#meshBindGroup);
      if (shadowBg && ambientBg) {
        rpass.setBindGroup(2, shadowBg);
        rpass.setBindGroup(TREE_AMBIENT_BIND_GROUP, ambientBg);
      }
      rpass.setVertexBuffer(0, meshes.vertexBuffer);
      rpass.setIndexBuffer(meshes.indexBuffer, 'uint32');

      if (drawOpaque) {
        // Opaque non-fading meshes first (no `discard` -> hardware HSR + early-Z fill depth buffer).
        rpass.setPipeline(opaquePipeline);
        if ((frameBandMask & BAND_BIT_FULL) !== 0) {
          for (let v = 0; v < variantCount; v++) {
            if (!this.#variantActive(v, fullMaskLo, fullMaskHi)) continue;
            const alloc = slots[v];
            if (!alloc?.ready || alloc.lod0IndexCount === 0) continue;
            dyn[0] = v * stride;
            rpass.setBindGroup(1, this.#bucketBindGroup, dyn);
            rpass.drawIndexedIndirect(indirect, v * MESH_ARG_STRIDE_BYTES);
          }
        }
        if ((frameBandMask & BAND_BIT_SIMPLE) !== 0) {
          for (let v = 0; v < variantCount; v++) {
            if (!this.#variantActive(v, simpleMaskLo, simpleMaskHi)) continue;
            const alloc = slots[v];
            if (!alloc?.ready || alloc.lod1IndexCount === 0) continue;
            const bucket = MAX_TREE_VARIANTS + v;
            dyn[0] = bucket * stride;
            rpass.setBindGroup(1, this.#bucketBindGroup, dyn);
            rpass.drawIndexedIndirect(indirect, bucket * MESH_ARG_STRIDE_BYTES);
          }
        }
      }

      if (drawDiscard) {
        // Narrow 20% cross-fade ramps rendered after opaque geometry with complementary IGN dither.
        if (!drawOpaque || fadePipeline !== opaquePipeline) {
          rpass.setPipeline(fadePipeline);
        }
        if ((frameBandMask & BAND_BIT_FULL) !== 0) {
          for (let v = 0; v < variantCount; v++) {
            if (!this.#variantActive(v, fullMaskLo, fullMaskHi)) continue;
            const alloc = slots[v];
            if (!alloc?.ready || alloc.lod0IndexCount === 0) continue;
            const bucket = MAX_TREE_VARIANTS * 2 + v;
            dyn[0] = bucket * stride;
            rpass.setBindGroup(1, this.#bucketBindGroup, dyn);
            rpass.drawIndexedIndirect(indirect, bucket * MESH_ARG_STRIDE_BYTES);
          }
        }
        if ((frameBandMask & BAND_BIT_SIMPLE) !== 0) {
          for (let v = 0; v < variantCount; v++) {
            if (!this.#variantActive(v, simpleMaskLo, simpleMaskHi)) continue;
            const alloc = slots[v];
            if (!alloc?.ready || alloc.lod1IndexCount === 0) continue;
            const bucket = MAX_TREE_VARIANTS * 3 + v;
            dyn[0] = bucket * stride;
            rpass.setBindGroup(1, this.#bucketBindGroup, dyn);
            rpass.drawIndexedIndirect(indirect, bucket * MESH_ARG_STRIDE_BYTES);
          }
        }
      }
    }

    if (
      drawDiscard &&
      (frameBandMask & BAND_BIT_IMPOSTOR) !== 0 &&
      impostors.queue.readyCount > 0 &&
      this.#impostorBindGroup &&
      this.#impostorIndexBuffer
    ) {
      rpass.setPipeline(impostorPipeline);
      rpass.setBindGroup(0, this.#impostorBindGroup);
      if (shadowBg && ambientBg) {
        rpass.setBindGroup(2, shadowBg);
        rpass.setBindGroup(TREE_AMBIENT_BIND_GROUP, ambientBg);
      }
      // Indexed 4-corner quads run the heavy per-instance impostor vertex shader 4 times per
      // billboard instead of 6, drawing the same two triangles as the old 6-vertex list.
      rpass.setIndexBuffer(this.#impostorIndexBuffer, 'uint16');
      for (let v = 0; v < variantCount; v++) {
        if (!this.#variantActive(v, impostorMaskLo, impostorMaskHi)) continue;
        if (!impostors.queue.isReady(v)) continue;
        const bucket = MESH_BUCKET_COUNT + v;
        dyn[0] = bucket * stride;
        rpass.setBindGroup(1, this.#bucketBindGroup, dyn);
        rpass.drawIndexedIndirect(
          indirect,
          IMPOSTOR_INDEXED_ARG_BASE_BYTES + v * IMPOSTOR_INDEXED_ARG_STRIDE_BYTES,
        );
      }
    }
  }

  destroy(): void {
    this.#initGen++;
    this.#unsubscribeGroves?.();
    this.#unsubscribeGroves = null;
    this.#usingF16 = false;
    this.#cullUsingF16 = false;
    this.#pendingPipelines = 0;
    this.#initPromise = null;
    this.#unregisterShadowCaster?.();
    this.#unregisterShadowCaster = null;
    this.#shadowCaster?.destroy();
    this.#shadowCaster = null;
    this.#treeParamsFrameSeq = -1;
    this.#hasUploadedTreeParams = false;
    this.#lastParamsUploadedBytes = 0;
    this.#residency.reset();
    this.#meshes?.destroy();
    this.#meshes = null;
    this.#impostors?.destroy();
    this.#impostors = null;
    this.#retirePoolPrev?.destroy();
    this.#retirePoolPrev = null;
    this.#retirePoolNow?.destroy();
    this.#retirePoolNow = null;
    this.#packedPoolBuffer?.destroy();
    this.#packedPoolBuffer = null;
    this.#cullConfigBuffer?.destroy();
    this.#cullConfigBuffer = null;
    this.#variantTableBuffer?.destroy();
    this.#variantTableBuffer = null;
    this.#cullTilesBuffer?.destroy();
    this.#cullTilesBuffer = null;
    this.#chunksBuffer?.destroy();
    this.#chunksBuffer = null;
    this.#countersBuffer?.destroy();
    this.#countersBuffer = null;
    this.#indirectArgsBuffer?.destroy();
    this.#indirectArgsBuffer = null;
    this.#impostorIndexBuffer?.destroy();
    this.#impostorIndexBuffer = null;
    this.#visibleInstancesBuffer?.destroy();
    this.#visibleInstancesBuffer = null;
    this.#visibleAuxBuffer?.destroy();
    this.#visibleAuxBuffer = null;
    this.#speciesPaletteBuffer?.destroy();
    this.#speciesPaletteBuffer = null;
    this.#treeParamsBuffer?.destroy();
    this.#treeParamsBuffer = null;
    this.#bucketUniformBuffer?.destroy();
    this.#bucketUniformBuffer = null;
    this.#sampler = null;
    this.#cullBgl = null;
    this.#meshBgl = null;
    this.#impostorBgl = null;
    this.#bucketBgl = null;
    this.#cullBindGroup = null;
    this.#meshBindGroup = null;
    this.#shadows?.release();
    this.#shadows = null;
    this.#ambient?.release();
    this.#ambient = null;
    this.#impostorBindGroup = null;
    this.#bucketBindGroup = null;
    this.#clearPipeline = null;
    this.#countPipeline = null;
    this.#prefixPipeline = null;
    this.#scatterPipeline = null;
    this.#meshOpaquePipeline = null;
    this.#meshFadePipeline = null;
    this.#impostorPipeline = null;
    this.#meshOpaqueEqualPipeline = null;
    this.#impostorEqualPipeline = null;
    this.#meshOpaquePrepassPipeline = null;
    this.#meshFadePrepassPipeline = null;
    this.#impostorPrepassPipeline = null;
    this.#impostorPrepassFarPipeline = null;
    this.#preparedImpSkipCloseNormal = false;
    this.#preparedFrameSeq = -1;
    this.#opaquePrepassFrameSeq = -1;
    this.#preparedReady = false;
    this.#hasPrevWind = false;
    this.#boundUniforms = null;
    this.#boundPoolGen = -1;
    this.#boundAtlasGen = -1;
    const none = undefined as unknown as GPUTextureView;
    this.#color.view = none;
    this.#depth.view = none;
    this.#depthReadOnly.view = none;
    this.#device = null;
    this.#lastSelected = 0;
    this.#lastVisible = 0;
    this.#lastChunks = 0;
    this.#lastLocalGroundH = Number.NaN;
    this.#hasNearbyGround = false;
    this.#smoothedAglM = 0;
    this.#hasSmoothedAgl = false;
    this.#lastMaxDistM = treeBandDistances(this.#quality).impostorEndM;
  }

  #variantActive(slot: number, maskLo: number, maskHi: number): boolean {
    if (slot < 32) return (maskLo & (1 << slot)) !== 0;
    return (maskHi & (1 << (slot - 32))) !== 0;
  }

  #resolveResidencyConfig(quality: Quality): TreeResidencyConfig {
    const base = qualityTreeResidencyConfig(quality);
    const ov = this.#opts.residencyConfig;
    return {
      capacity: Math.max(1, Math.min(MAX_CULL_TILES, Math.floor(ov?.capacity ?? base.capacity))),
      uploadBytesPerFrame: ov?.uploadBytesPerFrame ?? base.uploadBytesPerFrame,
      maxOutstanding: ov?.maxOutstanding ?? base.maxOutstanding,
    };
  }

  #flushRetiredPool(): void {
    this.#retirePoolPrev?.destroy();
    this.#retirePoolPrev = this.#retirePoolNow;
    this.#retirePoolNow = null;
  }

  #createPackedPoolBuffer(device: GPUDevice, capacity: number): void {
    const next = device.createBuffer({
      label: `trees plant pool (${capacity})`,
      size: capacity * MAX_INSTANCES_PER_TILE * PACKED_TREE_INSTANCE_BYTES,
      usage: GPU_BUF_STORAGE | GPU_BUF_COPY_DST,
    });
    const prev = this.#packedPoolBuffer;
    if (prev) {
      if (this.#retirePoolNow) {
        this.#retirePoolPrev?.destroy();
        this.#retirePoolPrev = this.#retirePoolNow;
      }
      this.#retirePoolNow = prev;
    }
    this.#packedPoolBuffer = next;
    this.#poolGen++;
  }

  #syncOneillWindowFilter(ring: RingSpec): void {
    const pairs = treeOneillBandPairCount(ring);
    this.#oneillWindowFilter.bandPairs = pairs;
    this.#oneillWindowFilter.circumferenceM =
      pairs > 0 && Number.isFinite(ring.circumferenceM) && ring.circumferenceM > 0
        ? ring.circumferenceM
        : 0;
  }

  #packAndUploadTile(slotIndex: number, tile: PlantTile): PackedTileMeta {
    const meta = packPlantTile(
      tile,
      this.#packScratch,
      this.#variantSlotLookup,
      this.#oneillWindowFilter.bandPairs > 0 ? this.#oneillWindowFilter : null,
    );
    if (meta.count > 0 && this.#device && this.#packedPoolBuffer) {
      const byteOffset = slotIndex * MAX_INSTANCES_PER_TILE * PACKED_TREE_INSTANCE_BYTES;
      this.#device.queue.writeBuffer(
        this.#packedPoolBuffer,
        byteOffset,
        this.#packScratch.buffer,
        this.#packScratch.byteOffset,
        meta.count * PACKED_TREE_INSTANCE_BYTES,
      );
    }
    return meta;
  }

  #syncVariantBuffers(device: GPUDevice, meshes: TreeMeshCache, impostors: ImpostorAtlas): void {
    if (!this.#variantTableBuffer || !this.#bucketUniformBuffer) return;
    const vf = this.#variantTableF32;
    const vu = this.#variantTableU32;
    vu.fill(0);
    const bf = this.#bucketUniformF32;
    const bu = this.#bucketUniformU32;
    const strideWords = this.#bucketStrideBytes / 4;
    const slots = meshes.atlas.slots;

    for (let v = 0; v < slots.length && v < MAX_TREE_VARIANTS; v++) {
      const s = slots[v] as TreeVariantAllocation;
      const flags = (s.ready ? 1 : 0) | (impostors.queue.isReady(v) ? 2 : 0);
      const { halfExtent } = impostorBoundingSphere(s.heightM, s.radiusM);
      const vo = v * VARIANT_INFO_FLOATS;
      vu[vo] = s.species >>> 0;
      vu[vo + 1] = flags >>> 0;
      vu[vo + 2] = s.baseVertex >>> 0;
      vu[vo + 3] = 0;
      vu[vo + 4] = s.lod0FirstIndex >>> 0;
      vu[vo + 5] = s.lod0IndexCount >>> 0;
      vu[vo + 6] = s.lod1FirstIndex >>> 0;
      vu[vo + 7] = s.lod1IndexCount >>> 0;
      vf[vo + 8] = s.heightM;
      vf[vo + 9] = s.radiusM;
      vf[vo + 10] = halfExtent;
      vf[vo + 11] = halfExtent;
      this.#variantHeightsM[v] = s.heightM;
      const spSlot = Math.min(s.species >>> 0, MAX_TREE_SPECIES - 1);
      this.#variantDeciduous[v] =
        (this.#speciesPaletteData[spSlot * SPECIES_COLOR_FLOATS + 15] ?? 0) > 0.5 ? 1 : 0;

      for (let group = 0; group < BUCKET_GROUPS; group++) {
        const bucket = group * MAX_TREE_VARIANTS + v;
        const bo = bucket * strideWords;
        bu[bo] = bucket >>> 0;
        bu[bo + 1] = s.species >>> 0;
        bu[bo + 2] = v >>> 0;
        bu[bo + 3] = 0;
        bf[bo + 4] = s.heightM;
        bf[bo + 5] = s.radiusM;
        bf[bo + 6] = halfExtent;
        bf[bo + 7] = 0;
      }
    }

    device.queue.writeBuffer(this.#variantTableBuffer, 0, this.#variantTableBuf);
    device.queue.writeBuffer(this.#bucketUniformBuffer, 0, this.#bucketUniformData);
    this.#shadowCaster?.markVariantsDirty();
  }

  #writeTreeParams(device: GPUDevice, ctx: HifiFrameContext): void {
    if (!this.#treeParamsBuffer) return;
    const seq = ctx.frameSeq;
    if (seq !== undefined && seq === this.#treeParamsFrameSeq) return;
    const curWindTime = this.#reducedMotion ? 0 : floorMod(ctx.timeS, WIND_PERIOD_S);
    const curWindStrength = this.#reducedMotion ? 0 : this.#windStrength;
    const camWindS = floorMod(ctx.view.ts0, TILES_PER_WIND_PERIOD) * TILE_BASE_M + ctx.view.s;
    const windOrigin = wrapWindOriginSU(camWindS, ctx.view.u, this.#windOrigin);
    this.#treeParamsData[0] = curWindTime;
    this.#treeParamsData[1] = curWindStrength;
    this.#treeParamsData[2] = this.#hasPrevWind ? this.#prevWindTime : curWindTime;
    this.#treeParamsData[3] = this.#hasPrevWind ? this.#prevWindStrength : curWindStrength;
    this.#treeParamsData[4] = windOrigin[0];
    this.#treeParamsData[5] = windOrigin[1];
    this.#treeParamsData[6] = this.#reducedMotion ? 0 : 1;
    this.#treeParamsData[7] = 0;
    this.#prevWindTime = curWindTime;
    this.#prevWindStrength = curWindStrength;
    this.#hasPrevWind = true;
    this.#treeParamsFrameSeq = seq ?? -1;
    let unchanged = this.#hasUploadedTreeParams;
    if (unchanged) {
      for (let i = 0; i < this.#treeParamsU32.length; i++) {
        if (this.#treeParamsU32[i] !== this.#lastUploadedTreeParamsU32[i]) {
          unchanged = false;
          break;
        }
      }
    }
    if (unchanged) {
      this.#lastParamsUploadedBytes = 0;
      return;
    }
    this.#lastUploadedTreeParamsU32.set(this.#treeParamsU32);
    this.#hasUploadedTreeParams = true;
    this.#lastParamsUploadedBytes = TREE_PARAMS_BYTES;
    device.queue.writeBuffer(this.#treeParamsBuffer, 0, this.#treeParamsData);
  }

  #syncForShadow(baseCtx: FrameContext): TreeShadowSources | null {
    const device = this.#device;
    const meshes = this.#meshes;
    const impostors = this.#impostors;
    const packedPoolBuffer = this.#packedPoolBuffer;
    const variantTableBuffer = this.#variantTableBuffer;
    const treeParamsBuffer = this.#treeParamsBuffer;
    if (
      !device ||
      !meshes ||
      !impostors ||
      !packedPoolBuffer ||
      !variantTableBuffer ||
      !treeParamsBuffer
    ) {
      return null;
    }
    if (this.#ring !== baseCtx.ring) {
      this.setRing(baseCtx.ring);
    }
    const prevMeshBytes = meshes.byteLength;
    meshes.flushUploads(baseCtx.encoder, this.#handleMeshReady);
    if (meshes.byteLength !== prevMeshBytes) this.#reportMemory();
    if (this.#variantsDirty) {
      this.#syncVariantBuffers(device, meshes, impostors);
      this.#variantsDirty = false;
      this.#reportMemory();
    }
    const variantCount = meshes.atlas.slotCount;
    if (variantCount <= 0 || meshes.loadedCount <= 0 || this.#residency.pool.size <= 0) {
      return null;
    }
    const s = this.#shadowSourcesScratch;
    s.ringKey = this.#ringKey;
    s.slots = this.#residency.pool.slots;
    s.meshes = meshes;
    s.packedPoolBuffer = packedPoolBuffer;
    s.poolGen = this.#poolGen;
    s.variantTableBuffer = variantTableBuffer;
    s.windTimeS = this.#reducedMotion ? 0 : floorMod(baseCtx.timeS, WIND_PERIOD_S);
    s.windStrength = this.#reducedMotion ? 0 : this.#windStrength;
    s.variantCount = variantCount;
    s.bucketHeightsM = this.#variantHeightsM;
    s.seasonLeaf = this.#seasonLook.leaf;
    s.variantDeciduous = this.#variantDeciduous;
    return s;
  }

  #writeCullConfig(
    yaw: number,
    pitch: number,
    fovRad: number,
    aspect: number,
    variantCount: number,
    chunkCount: number,
    b: TreeBandDistances,
  ): void {
    const cy = Math.cos(yaw);
    const sy = Math.sin(yaw);
    const cp = Math.cos(pitch);
    const sp = Math.sin(pitch);
    const fx = cp * cy;
    const fy = cp * sy;
    const fz = sp;
    const rx = -sy;
    const ry = cy;
    const ux = -sp * cy;
    const uy = -sp * sy;
    const uz = cp;
    const f = 1 / Math.tan(Math.max(0.1, fovRad) * 0.5);
    const fa = f / Math.max(0.1, aspect);

    const f32 = this.#cullConfigF32;
    const u32 = this.#cullConfigU32;
    writeNormalizedPlane(f32, 0, fx, fy, fz, -NEAR_M);
    writeNormalizedPlane(f32, 4, fx + fa * rx, fy + fa * ry, fz, 0);
    writeNormalizedPlane(f32, 8, fx - fa * rx, fy - fa * ry, fz, 0);
    writeNormalizedPlane(f32, 12, fx + f * ux, fy + f * uy, fz + f * uz, 0);
    writeNormalizedPlane(f32, 16, fx - f * ux, fy - f * uy, fz - f * uz, 0);

    f32[20] = b.fullFadeStartM;
    f32[21] = b.fullEndM;
    f32[22] = b.simpleFadeStartM;
    this.#preparedImpSkipCloseNormal = b.simpleFadeStartM > 240.0;
    f32[23] = b.simpleEndM;
    f32[24] = b.impostorDenseFadeStartM;
    f32[25] = b.impostorDenseEndM;
    f32[26] = b.impostorMidFadeStartM;
    f32[27] = b.impostorMidEndM;
    f32[28] = b.impostorFadeStartM;
    f32[29] = b.impostorEndM;
    f32[30] = b.impostorUltraFadeStartM;
    f32[31] = b.impostorUltraEndM;

    u32[32] = variantCount >>> 0;
    u32[33] = chunkCount >>> 0;
    u32[34] = MAX_VISIBLE_MESH >>> 0;
    u32[35] = MAX_VISIBLE_IMPOSTOR >>> 0;
    u32[36] = this.#frustumCull ? 1 : 0;
    u32[37] = 0;
    u32[38] = 0;
    u32[39] = 0;
  }

  #ensureBindGroups(device: GPUDevice, frameUniforms: GPUBuffer, impostors: ImpostorAtlas): void {
    const uniformsChanged = this.#boundUniforms !== frameUniforms;
    const poolChanged = this.#boundPoolGen !== this.#poolGen;
    const atlasChanged = this.#boundAtlasGen !== impostors.generation;
    if (!uniformsChanged && !poolChanged && !atlasChanged && this.#cullBindGroup) return;

    if (
      (uniformsChanged || poolChanged || !this.#cullBindGroup) &&
      this.#cullBgl &&
      this.#cullConfigBuffer &&
      this.#variantTableBuffer &&
      this.#cullTilesBuffer &&
      this.#chunksBuffer &&
      this.#packedPoolBuffer &&
      this.#countersBuffer &&
      this.#indirectArgsBuffer &&
      this.#visibleInstancesBuffer &&
      this.#treeParamsBuffer &&
      this.#visibleAuxBuffer
    ) {
      this.#cullBindGroup = device.createBindGroup({
        label: 'trees cull',
        layout: this.#cullBgl,
        entries: [
          { binding: 0, resource: { buffer: frameUniforms } },
          { binding: 1, resource: { buffer: this.#cullConfigBuffer } },
          { binding: 2, resource: { buffer: this.#variantTableBuffer } },
          { binding: 3, resource: { buffer: this.#cullTilesBuffer } },
          { binding: 4, resource: { buffer: this.#chunksBuffer } },
          { binding: 5, resource: { buffer: this.#packedPoolBuffer } },
          { binding: 6, resource: { buffer: this.#countersBuffer } },
          { binding: 7, resource: { buffer: this.#indirectArgsBuffer } },
          { binding: 8, resource: { buffer: this.#visibleInstancesBuffer } },
          { binding: 9, resource: { buffer: this.#treeParamsBuffer } },
          { binding: 10, resource: { buffer: this.#visibleAuxBuffer } },
        ],
      });
    }

    if (
      (uniformsChanged || !this.#meshBindGroup) &&
      this.#meshBgl &&
      this.#treeParamsBuffer &&
      this.#speciesPaletteBuffer &&
      this.#countersBuffer &&
      this.#visibleInstancesBuffer &&
      this.#visibleAuxBuffer
    ) {
      this.#meshBindGroup = device.createBindGroup({
        label: 'trees mesh',
        layout: this.#meshBgl,
        entries: [
          { binding: 0, resource: { buffer: frameUniforms } },
          { binding: 1, resource: { buffer: this.#treeParamsBuffer } },
          { binding: 2, resource: { buffer: this.#speciesPaletteBuffer } },
          { binding: 3, resource: { buffer: this.#countersBuffer } },
          { binding: 4, resource: { buffer: this.#visibleInstancesBuffer } },
          { binding: 5, resource: { buffer: this.#visibleAuxBuffer } },
        ],
      });
    }

    if (
      (uniformsChanged || atlasChanged || !this.#impostorBindGroup) &&
      this.#impostorBgl &&
      this.#treeParamsBuffer &&
      this.#speciesPaletteBuffer &&
      this.#countersBuffer &&
      this.#visibleInstancesBuffer &&
      this.#sampler &&
      this.#visibleAuxBuffer
    ) {
      this.#impostorBindGroup = device.createBindGroup({
        label: 'trees impostor',
        layout: this.#impostorBgl,
        entries: [
          { binding: 0, resource: { buffer: frameUniforms } },
          { binding: 1, resource: { buffer: this.#treeParamsBuffer } },
          { binding: 2, resource: { buffer: this.#countersBuffer } },
          { binding: 3, resource: { buffer: this.#visibleInstancesBuffer } },
          { binding: 4, resource: impostors.albedoView },
          { binding: 5, resource: impostors.normalDepthView },
          { binding: 6, resource: this.#sampler },
          { binding: 7, resource: { buffer: this.#visibleAuxBuffer } },
          { binding: 8, resource: { buffer: this.#speciesPaletteBuffer } },
        ],
      });
    }

    this.#boundUniforms = frameUniforms;
    this.#boundPoolGen = this.#poolGen;
    this.#boundAtlasGen = impostors.generation;
  }

  #reportMemory(): void {
    const poolBytes = this.#poolCapacity * MAX_INSTANCES_PER_TILE * PACKED_TREE_INSTANCE_BYTES;
    const meshBytes = this.#meshes?.byteLength ?? 0;
    const impBytes = this.#impostors?.byteLength ?? 0;
    const scratchBytes =
      (MAX_VISIBLE_MESH + MAX_VISIBLE_IMPOSTOR) * VISIBLE_TREE_BYTES + VISIBLE_AUX_BYTES;
    obs.gauge(memMetric('trees'), poolBytes + meshBytes + impBytes + scratchBytes);
  }
}

const factory: RenderPassFactory = () => new TreePass();
export default factory;
