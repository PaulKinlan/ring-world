// Terrain render pass (order 200, behind `?flags=render-terrain`): CDLOD quadtree selection,
// tile streaming over JobPool<GenJob, GenResult>, fixed-pool LRU texture-array cache, and
// instanced 65x65 curved-cylinder drawing.
//
// Conventions (docs/decisions/2026-12-08-render-pass-conventions.md):
// - Export `flag = 'render-terrain'` so unflagged Renderer tests stay green.
// - Targets are already cleared by render-core: open render pass with `loadOp: 'load'`,
//   `depthCompare: 'greater'` (reversed Z), `frontFace: 'cw'` (mirrored left-handed view).
// - GPU timing is wrapped by render-core into `obs.hist('gpu.terrain')`.
// - Reuses descriptors, bind groups, and typed-array scratch buffers across frames so
//   `encode()` allocates nothing in steady state.
import type { ProvinceStyleData } from '@arcward/content';
import {
  type CraftTelemetry,
  createSeasonLook,
  deltaPosS,
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  floorMod,
  PASS_ORDER,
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
  TILE_QUADS,
  type TileData,
  type TileKey,
  tileEdgeM,
  tilesAround,
  type ViewState,
  wrapTs,
} from '@arcward/core';
import { ringKey as computeRingKey } from '@arcward/ringspec';
import { AMBIENT_BIND_GROUP, AmbientResources, ambientSampleWgsl } from '../ambient/resources.ts';
import {
  CRAFT_LOOKAHEAD_MAX_TILES,
  type CraftPrefetchSlot,
  computeCraftLookaheadInto,
  createCraftLookaheadVector,
  planCraftPrefetchTilesInto,
  resetCraftLookaheadVector,
} from '../craft/lookahead.ts';
import {
  copyCraftTelemetry,
  defaultCraftTelemetry,
  type MutableCraftTelemetry,
} from '../craft/pass.ts';
import { applySharedColorViewport, type HifiFrameContext } from '../frame/hifi-hooks.ts';
import type { UniformInputs } from '../frame/uniforms.ts';
import { deltaAlong } from '../frame/view.ts';
import { SEASON_LOOK_WGSL } from '../season-look/index.ts';
import { ShadowResources } from '../shadows/resources.ts';
import { shadowAtWgsl } from '../shadows/shadow-at.ts';
import { windowBandPairCount } from '../sky/oneill.ts';
import {
  TerrainClipmapAdapter,
  type TerrainClipmapAdapterStats,
} from '../terrain-clipmap/index.ts';
import { composeWgsl, OCTAHEDRAL_WGSL } from '../wgsl/index.ts';
import {
  GpuTileCache,
  qualityTerrainConfig,
  type TerrainQualityConfig,
  TILE_LAYER_FLAG_CANOPY,
  TILE_LAYER_FLAG_SLOPE_20,
  TILE_LAYER_FLAG_SLOPE_28,
  TILE_LAYER_FLAG_SNOW_MAT,
  TILE_LAYER_FLAG_WATER,
  TILE_LAYER_FLAG_WET,
  type TileSlot,
} from './cache.ts';
import {
  computeEffectiveSnowLineM,
  computeTerrainSnowAltitudeThresholdM,
  createSurfaceLibrary,
  DEFAULT_SURFACE_BIND_GROUP,
  hasSeasonLyingSnow,
  type ProvinceSurfaceSet,
  type SurfaceLibrary,
  type SurfaceLibraryOptions,
  type SurfaceTier,
  terrainMaterialWgsl,
} from './materials/index.ts';
import {
  DEFAULT_TERRAIN_MATERIALS,
  resolveCoastalFallbackMaterial,
  resolveWaterMaterial,
  type TerrainMaterialColor,
} from './materials.ts';
import {
  buildTerrainCoarseIndices,
  buildTerrainGridMesh,
  GRID_VERTEX_STRIDE_BYTES,
} from './mesh.ts';
import { computeRimSlabDepthM, RimEdgeRenderer } from './rim-edge.ts';
import {
  createSelectScratch,
  MAX_TILE_LEVEL,
  maxTerrainLevelForCircumference,
  type SelectedTile,
  type SelectParams,
  selectTilesInto,
} from './select.ts';
import {
  buildM1SpecConstants,
  buildM1VertSpecConstants,
  buildPrepassFarSpecConstants,
  buildPrepassFarVertSpecConstants,
  buildPrepassSpecConstants,
  buildPrepassVertSpecConstants,
  buildSurfFarSpecConstants,
  buildSurfFarVertSpecConstants,
  buildSurfSpecConstants,
  buildSurfVertSpecConstants,
} from './spec-constants.ts';
import {
  type CraftTileBiasContext,
  type ResolvedDrawTile,
  type TileJobClient,
  type TileStore,
  TileStreamer,
  type TileStreamStats,
} from './stream.ts';
import terrainWgsl from './terrain.wgsl?raw';

export const flag = 'render-terrain';

/** Hue-preserving finite HDR output ceiling matching `TERRAIN_HDR_CAP` in `terrain.wgsl`. */
export const TERRAIN_HDR_CAP = 32;

/** Maximum tile instances drawn in a single frame (storage buffer capacity). */
export const MAX_DRAW_TILES = 1024;
/** Bytes per TileInstance struct in terrain.wgsl (4 * vec4 = 64 bytes). */
const TILE_INSTANCE_BYTES = 64;
const TILE_INSTANCE_FLOATS = TILE_INSTANCE_BYTES / 4;
/** TerrainParams uniform buffer size: world + waterMaterial + detail + seabedMaterial = 64 bytes. */
const WATER_LEVEL_M = 0;
const TERRAIN_PARAMS_FLOATS = 16;
const TERRAIN_PARAMS_BYTES = TERRAIN_PARAMS_FLOATS * 4;
/** Maximum active digging cutout footprints uploaded to `TerrainPass` (`digCutouts.rects`). */
export const MAX_TERRAIN_DIG_CUTOUTS = 256;
/** Uniform header (meta: vec4<u32> + union bounds: vec4<f32>) + 256 * vec4<f32> rects = 4,128 B. */
const DIG_CUTOUT_HEADER_FLOATS = 8;
const DIG_CUTOUT_BUFFER_FLOATS = DIG_CUTOUT_HEADER_FLOATS + MAX_TERRAIN_DIG_CUTOUTS * 4;
const DIG_CUTOUT_BUFFER_BYTES = DIG_CUTOUT_BUFFER_FLOATS * 4;
/** Inward inset (m) on non-adjacent outer cutout rims so DiggingPass meets TerrainPass without hairline cracks. */
const DIG_CUTOUT_OUTER_INSET_M = 0.05;
/** Tolerance (m) for recognizing two edited chunks that share an interior seam (0 inset across shared seams). */
const DIG_CUTOUT_SEAM_EPS_M = 0.05;
/** Distant tile levels >= this switch to the stride-2 33x33 coarse grid index buffer (#1055, #1632, #4722). */
const COARSE_MESH_MIN_LEVEL_LOW = 3;
const COARSE_MESH_MIN_LEVEL_HIGH = 4;
/**
 * 3D distance threshold (m) beyond which fine surface textures (<=160 m), triplanar cliff
 * sampling (<=160 m), and close patch noise (<=145 m) fade strictly to 0 (#4722).
 */
const SURFACES_FINE_MAX_RADIUS_M = 164;
const SURFACES_FINE_MAX_RADIUS_SQ = SURFACES_FINE_MAX_RADIUS_M * SURFACES_FINE_MAX_RADIUS_M;
/**
 * 3D distance threshold (m) matching fsPrepass 225 m normal/surface cutoff and GTAO 220 m range
 * (+3 m pad for cylinder chord margin). Tiles in [164, 228) run fsPrepass near and AO-enabled
 * macro-only color shading (`TER_HAS_FINE=0`, `TER_HAS_TRIPLANAR=0`).
 */
const PREPASS_NEAR_RADIUS_M = 228;
const PREPASS_NEAR_RADIUS_SQ = PREPASS_NEAR_RADIUS_M * PREPASS_NEAR_RADIUS_M;
/**
 * 3D distance threshold (m) beyond which fine (<=160 m), triplanar (<=160 m), macro (<=360 m),
 * CSM cascades (~360 m), and GTAO (<=220 m) have all faded to 0 (#4722).
 */
const SURFACES_FAR_MIN_RADIUS_M = 374;
const SURFACES_FAR_MIN_RADIUS_SQ = SURFACES_FAR_MIN_RADIUS_M * SURFACES_FAR_MIN_RADIUS_M;
/** Aggregated bucket snow flag (either snow/ice texel or maxH above snowLine - 90 m). */
const TILE_BAND_FLAG_SNOW = 1 << 6;
/** Aggregated bucket rim-edge flag (tile touches +/-widthM/2 rim skirt). */
const TILE_BAND_FLAG_RIM_EDGE = 1 << 7;
/** Draw partition buckets ordered contiguous by Prepass band (< 226 vs >= 226) and Color band + slope. */
const BUCKET_COUNT = 8;
const BUCKET_PRE_NEAR_FLAT = 0;
const BUCKET_PRE_NEAR_STEEP = 1;
const BUCKET_RING_NEAR_FLAT = 2;
const BUCKET_RING_NEAR_STEEP = 3;
const BUCKET_MID_FLAT = 4;
const BUCKET_MID_STEEP = 5;
const BUCKET_FAR_FLAT = 6;
const BUCKET_FAR_STEEP = 7;
/** Velocity look-ahead prefetch thresholds (#212: speed > 50 m/s, 2-4 s horizon). */
const LOOKAHEAD_MIN_SPEED_MPS = 50;
const LOOKAHEAD_HORIZON_S = 3.5;
const LOOKAHEAD_MAX_PARENTS = 6;
const TELEPORT_JUMP_M = 50_000;
const TELEPORT_SPEED_MPS = 250_000;

const TERRAIN_POS_ANCHOR = '  @builtin(position) pos: vec4<f32>,';
const TERRAIN_POS_INVARIANT = '  @invariant @builtin(position) pos: vec4<f32>,';
const TERRAIN_DETAIL_ANCHOR = '  let detailQuality = terrain.detail.x;';
const TERRAIN_DETAIL_ZERO = '  let detailQuality = 0.0;';
const TERRAIN_NORMAL_ANCHOR = [
  '  let localN = normalize(vec3<f32>(-slope.x, -slope.y, 1.0));',
  '  let cosTheta = in.cylAndMorph.x;',
  '  let sinTheta = in.cylAndMorph.y;',
  '  var N = normalize(vec3<f32>(',
  '    localN.x * cosTheta - localN.z * sinTheta,',
  '    localN.y,',
  '    localN.x * sinTheta + localN.z * cosTheta,',
  '  ));',
].join('\n');
const TERRAIN_NORMAL_HOOKED = [
  '  var localN = normalize(vec3<f32>(-slope.x, -slope.y, 1.0));',
  '  let cosTheta = in.cylAndMorph.x;',
  '  let sinTheta = in.cylAndMorph.y;',
  '  let surfDetailPos = vec3<f32>(in.detailCoord, in.waterState.x);',
  '  var surfDx: vec3<f32>;',
  '  var surfDy: vec3<f32>;',
  '  if (TER_HAS_TRIPLANAR) {',
  '    surfDx = dpdx(surfDetailPos);',
  '    surfDy = dpdy(surfDetailPos);',
  '  } else {',
  '    surfDx = vec3<f32>(dpdx(in.detailCoord), 0.0);',
  '    surfDy = vec3<f32>(dpdy(in.detailCoord), 0.0);',
  '  }',
  '  var N: vec3<f32>;',
  '  if (TER_SURFACES_ACTIVE) {',
  '    if (surfaceMat.flags.x > 0.0 && shoreWater <= 0.5) {',
  '      // Classify and shade from pre-wet-rim `mat.rgb`/`mat.a` so wet beaches are never',
  '      // misclassified as low-roughness ice (`5u`), then apply the darkened wet-sand swash rim.',
  '      let surfMatId = classifyTerrainSurfaceId(shoreWater, mat.rgb, mat.a, localN.z);',
  '      let surfMoisture = terrainSurfaceMoisture(in.waterState.x, localN.z);',
  '      let surfRes = evaluateTerrainSurfaceGrad(',
  '        surfDetailPos,',
  '        surfDx,',
  '        surfDy,',
  '        localN,',
  '        mat.rgb,',
  '        mat.a,',
  '        surfMoisture,',
  '        surfMatId,',
  '        distM,',
  '        vec2<f32>(cosTheta, sinTheta),',
  '      );',
  '      albedo = tv3(surfRes.albedo);',
  '      roughness = tf(surfRes.roughness);',
  '      localN = surfRes.localNormal;',
  '      N = surfRes.normal;',
  '      if (TER_HAS_WET && landClearanceM > -0.08 && landClearanceM < 2.25) {',
  '        let shoreNoise = surfaceNoiseValH(surfDetailPos.xy * 0.125, 511);',
  '        let wetCrestM = 1.65 + f32(shoreNoise) * 0.55;',
  '        let wetRamp = 1.0 - smoothstep(0.0, wetCrestM, max(landClearanceM, 0.0));',
  '        let safeWetRamp = max(wetRamp, 0.0);',
  '        let surfWetShore = tf(',
  '          (1.0 - shoreWater) *',
  '          sqrt(safeWetRamp * sqrt(safeWetRamp)) *',
  '          smoothstep(-0.08, 0.0, landClearanceM) *',
  '          (1.0 - smoothstep(0.18, 0.48, 1.0 - localN.z)) *',
  '          clamp(surfaceMat.flags.x, 0.0, 1.0));',
  '        albedo *= mix(tf(1.0), tf(0.46), surfWetShore);',
  '        roughness = mix(roughness, tf(0.16), surfWetShore * tf(0.90));',
  '      }',
  '    } else {',
  '      N = vec3<f32>(',
  '        localN.x * cosTheta - localN.z * sinTheta,',
  '        localN.y,',
  '        localN.x * sinTheta + localN.z * cosTheta,',
  '      );',
  '    }',
  '  } else {',
  '    N = vec3<f32>(',
  '      localN.x * cosTheta - localN.z * sinTheta,',
  '      localN.y,',
  '      localN.x * sinTheta + localN.z * cosTheta,',
  '    );',
  '  }',
].join('\n');
const TERRAIN_NORMAL_SURFACES_FAR_HOOKED = [
  '  var localN = normalize(vec3<f32>(-slope.x, -slope.y, 1.0));',
  '  let cosTheta = in.cylAndMorph.x;',
  '  let sinTheta = in.cylAndMorph.y;',
  '  let surfDetailPos = vec3<f32>(in.detailCoord, in.waterState.x);',
  '  var N: vec3<f32>;',
  '  if (TER_SURFACES_ACTIVE) {',
  '    if (surfaceMat.flags.x > 0.0 && shoreWater <= 0.5) {',
  '      let surfMatId = classifyTerrainSurfaceId(shoreWater, mat.rgb, mat.a, localN.z);',
  '      let surfMoisture = terrainSurfaceMoisture(in.waterState.x, localN.z);',
  '      let surfRes = evaluateTerrainSurfaceFar(',
  '        surfDetailPos,',
  '        localN,',
  '        mat.rgb,',
  '        mat.a,',
  '        surfMoisture,',
  '        surfMatId,',
  '        distM,',
  '        vec2<f32>(cosTheta, sinTheta),',
  '      );',
  '      albedo = tv3(surfRes.albedo);',
  '      roughness = tf(surfRes.roughness);',
  '      localN = surfRes.localNormal;',
  '      N = surfRes.normal;',
  '      if (TER_HAS_WET && landClearanceM > -0.08 && landClearanceM < 1.95) {',
  '        let wetRamp = 1.0 - smoothstep(0.0, 1.925, max(landClearanceM, 0.0));',
  '        let safeWetRamp = max(wetRamp, 0.0);',
  '        let surfWetShore = tf(',
  '          (1.0 - shoreWater) *',
  '          sqrt(safeWetRamp * sqrt(safeWetRamp)) *',
  '          smoothstep(-0.08, 0.0, landClearanceM) *',
  '          (1.0 - smoothstep(0.18, 0.48, 1.0 - localN.z)) *',
  '          clamp(surfaceMat.flags.x, 0.0, 1.0));',
  '        albedo *= mix(tf(1.0), tf(0.46), surfWetShore);',
  '        roughness = mix(roughness, tf(0.16), surfWetShore * tf(0.90));',
  '      }',
  '    } else {',
  '      N = vec3<f32>(',
  '        localN.x * cosTheta - localN.z * sinTheta,',
  '        localN.y,',
  '        localN.x * sinTheta + localN.z * cosTheta,',
  '      );',
  '    }',
  '  } else {',
  '    N = vec3<f32>(',
  '      localN.x * cosTheta - localN.z * sinTheta,',
  '      localN.y,',
  '      localN.x * sinTheta + localN.z * cosTheta,',
  '    );',
  '  }',
].join('\n');
const TERRAIN_LIT_COLOR_ANCHOR = '  let color = shadedAlbedo * hemi + diffuse + spec;';
const TERRAIN_LIT_COLOR_HOOKED = [
  '  var ao: tf = tf(1.0);',
  '  if (TER_HAS_AO) {',
  '    if (distM < 240.0) {',
  '      let screenUv = in.pos.xy * frame.internalSize.zw;',
  '      ao = tf(ambientAt(screenUv, 1.0, distM));',
  '    }',
  '  }',
  '  var shadow: tf = tf(1.0);',
  '  if (ndotl > 0.0 && sunVis > 1e-5) {',
  '    if (TER_HAS_NEAR_SHADOW) {',
  '      shadow = tf(shadowAt(in.camRelPos, N));',
  '    } else {',
  '      shadow = tf(shadowAtFar(in.camRelPos, N));',
  '    }',
  '  }',
  '  let color = shadedAlbedo * hemi * ao + (diffuse + spec) * shadow;',
].join('\n');
const TERRAIN_LIT_COLOR_FAR_HOOKED = [
  '  var shadow: tf = tf(1.0);',
  '  if (ndotl > 0.0 && sunVis > 1e-5) {',
  '    shadow = tf(shadowAtFar(in.camRelPos, N));',
  '  }',
  '  let color = shadedAlbedo * hemi + (diffuse + spec) * shadow;',
].join('\n');

const TERRAIN_SURFACE_HELPERS_WGSL = /* wgsl */ `
override TER_HAS_AO: bool = true;
override TER_HAS_NEAR_SHADOW: bool = true;
override TER_SURFACES_ACTIVE: bool = true;

fn classifyTerrainSurfaceId(
  shoreWater: f32,
  albedo: vec3<f32>,
  roughness: f32,
  localNz: f32,
) -> u32 {
  if (shoreWater > 0.5) {
    return 0u;
  }
  if (roughness < 0.72 && min(albedo.r, min(albedo.g, albedo.b)) > 0.55) {
    return 4u;
  }
  if (roughness < 0.50) {
    return 5u;
  }
  if (1.0 - localNz > 0.16) {
    return 3u;
  }
  if (roughness >= 0.85 && albedo.r - albedo.g > 0.03) {
    return 1u;
  }
  if (
    roughness >= 0.82 &&
    abs(albedo.r - albedo.g) <= 0.045 &&
    albedo.g <= albedo.r + 0.025 &&
    max(albedo.r, albedo.b) < 0.45
  ) {
    return 3u;
  }
  return 2u;
}

fn terrainSurfaceMoisture(heightAboveWaterM: f32, localNz: f32) -> f32 {
  if (!TER_HAS_WET || heightAboveWaterM >= 12.0 || localNz <= 0.65) {
    return 0.0;
  }
  let nearShore = 1.0 - smoothstep(0.0, 12.0, heightAboveWaterM);
  let flatEnough = 1.0 - smoothstep(0.12, 0.35, 1.0 - localNz);
  return clamp(nearShore, 0.0, 1.0) * flatEnough;
}

// Analytical surface shading for >= 530 m tiles where fine (<= 220 m), triplanar (<= 260 m),
// and macro (<= 520 m) textures have faded to zero. Matches evaluateTerrainSurfaceGrad verbatim
// with zero @group(3) texture fetches or screen-space derivatives.
fn evaluateTerrainSurfaceFar(
  detailPosM: vec3<f32>,
  macroNormal: vec3<f32>,
  baseAlbedo: vec3<f32>,
  baseRoughness: f32,
  moisture: f32,
  materialId: u32,
  distM: f32,
  cylCosSin: vec2<f32>,
) -> SurfaceMaterialResult {
  let macroN = surfaceSafeNormalize(macroNormal, vec3<f32>(0.0, 0.0, 1.0));
  let isWater = materialId == 0u;
  let flagByte = select(1.0 / 255.0, 2.0 / 255.0, isWater);
  let enabledMix = clamp(surfaceMat.flags.x, 0.0, 1.0);
  if (enabledMix <= 0.0 || isWater) {
    let worldN = vec3<f32>(
      macroN.x * cylCosSin.x - macroN.z * cylCosSin.y,
      macroN.y,
      macroN.x * cylCosSin.y + macroN.z * cylCosSin.x,
    );
    let rClamp = clamp(baseRoughness, 0.04, 1.0);
    var passOut: SurfaceMaterialResult;
    passOut.albedo = max(baseAlbedo, vec3<f32>(0.0));
    passOut.normal = worldN;
    passOut.localNormal = macroN;
    passOut.roughness = rClamp;
    passOut.normalRoughness = select(
      vec4<f32>(0.0),
      vec4<f32>(surfaceOctEncode(worldN), rClamp, flagByte),
      TER_HAS_NORMAL_ROUGHNESS,
    );
    return passOut;
  }

  let slope = clamp(1.0 - clamp(macroN.z, 0.0, 1.0), 0.0, 1.0);
  let maxLayers = surfaceMat.flags.y;
  let d = max(distM, 0.0);
  let tintBlend = sm_f(clamp(surfaceMat.strataColorB.a, 0.0, 1.0));
  let safeBase = max(sm_v3(baseAlbedo), sm_v3(0.0));
  let sandOverride = materialId == 1u && surfaceMat.layerIds.x != 4u && surfaceMat.layerIds.x != 9u;
  let flatTintBlend = select(tintBlend, tintBlend * sm_f(0.12), sandOverride);

  let snowMask = select(
    0.0,
    surfaceSnowFactor(detailPosM.z, slope, materialId, surfaceMat.strata.w),
    TER_HAS_SNOW,
  );
  let snowFull = TER_HAS_SNOW && snowMask >= 0.995;
  var albedo = safeBase;
  var roughness = sm_f(clamp(baseRoughness, 0.04, 1.0));
  let macroH = sm_v3(macroN);
  var localN = macroH;

  if (!snowFull) {
    let baseW = sm_v4(surfaceLayerWeights(slope, detailPosM.z, moisture, materialId, maxLayers));
    let col0 = mix(safeBase, sm_v3(surfaceMat.layerTint0.rgb), flatTintBlend);
    let col1 = mix(safeBase, sm_v3(surfaceMat.layerTint1.rgb), tintBlend);
    let col2 = mix(safeBase, sm_v3(surfaceMat.layerTint2.rgb), tintBlend);
    let col3 = mix(safeBase, sm_v3(surfaceMat.layerTint3.rgb), tintBlend);
    albedo = col0 * baseW.x + col1 * baseW.y + col2 * baseW.z + col3 * baseW.w;
    let r0 = sm_f(clamp(select(surfaceMat.layerTint0.a, 0.90, sandOverride), 0.06, 0.98));
    let r1 = sm_f(clamp(surfaceMat.layerTint1.a, 0.06, 0.98));
    let r2 = sm_f(clamp(surfaceMat.layerTint2.a, 0.06, 0.98));
    let r3 = sm_f(clamp(surfaceMat.layerTint3.a, 0.06, 0.98));
    roughness = r0 * baseW.x + r1 * baseW.y + r2 * baseW.z + r3 * baseW.w;

    if (TER_HAS_STRATA && surfaceMat.strata.x > 0.0 && surfaceMat.strata.y > 0.0) {
      let rockExposure = clamp(f32(baseW.z) + f32(baseW.y) * 0.45 + 0.15 * smoothstep(0.05, 0.25, slope), 0.0, 1.0);
      if (rockExposure > 0.001) {
        let strataFade = 1.0 - smoothstep(1800.0, 6000.0, d) * 0.45;
        let strataMod = surfaceStrataTint(
          detailPosM.xy,
          detailPosM.z,
          surfaceMat.strata.x * rockExposure * strataFade,
          surfaceMat.strata.y,
          surfaceMat.strataColorA.rgb,
          surfaceMat.strataColorB.rgb,
        );
        albedo = clamp(albedo * strataMod, sm_v3(0.0), sm_v3(1.5));
      }
    }

    var hasFarMassif = false;
    var farMassifX = sm_f(0.5);
    if (d < 24000.0) {
      let geoVis = 1.0 - smoothstep(10000.0, 24000.0, d);
      if (geoVis > 0.005) {
        let rockness = clamp(f32(baseW.z) + f32(baseW.y) * 0.55 + smoothstep(0.06, 0.24, slope) * 0.45, 0.0, 1.0);
        let tonalAmp = sm_f(mix(0.48, 1.0, rockness) * geoVis);
        let farNoiseUv = vec2<f32>(
          detailPosM.x * 0.0078125 + detailPosM.z * 0.015625,
          detailPosM.y * 0.0078125 - detailPosM.z * 0.011,
        );
        if (d < 16000.0) {
          let midGradFade = 1.0 - smoothstep(1600.0, 6000.0, d);
          var gMidX = sm_f(0.0);
          var gMidGrad = sm_v2(0.0, 0.0);
          if (midGradFade > 0.001) {
            let gMid = surfaceNoiseGradH(detailPosM.xy * 0.03125, 127);
            gMidX = gMid.x;
            gMidGrad = gMid.yz;
          } else {
            gMidX = surfaceNoiseValH(detailPosM.xy * 0.03125, 127);
          }
          let gFar = surfaceNoiseGradH(farNoiseUv, 31);
          let gMassif = surfaceNoiseGradH(detailPosM.xy * 0.00390625, 15);
          hasFarMassif = true;
          farMassifX = gMassif.x;
          let tonalDelta =
            (gMidX - sm_f(0.5)) * sm_f(0.28) +
            (gFar.x - sm_f(0.5)) * sm_f(0.36) +
            (gMassif.x - sm_f(0.5)) * sm_f(0.26);
          albedo = clamp(albedo * (sm_f(1.0) + tonalDelta * tonalAmp), sm_v3(0.0), sm_v3(1.5));
          let cragSlope =
            (gMidGrad * sm_f(0.14 * midGradFade) +
              gFar.yz * sm_f(0.13) +
              gMassif.yz * sm_f(0.09)) *
            sm_f(mix(0.38, 1.0, rockness) * geoVis * (1.0 - smoothstep(3500.0, 16000.0, d)));
          localN = surfaceSafeNormalizeH(
            sm_v3(localN.x - cragSlope.x, localN.y - cragSlope.y, localN.z),
            macroH,
          );
        } else {
          let gMidX = surfaceNoiseValH(detailPosM.xy * 0.03125, 127);
          let gFarX = surfaceNoiseValH(farNoiseUv, 31);
          let gMassifX = surfaceNoiseValH(detailPosM.xy * 0.00390625, 15);
          hasFarMassif = true;
          farMassifX = gMassifX;
          let tonalDelta =
            (gMidX - sm_f(0.5)) * sm_f(0.28) +
            (gFarX - sm_f(0.5)) * sm_f(0.36) +
            (gMassifX - sm_f(0.5)) * sm_f(0.26);
          albedo = clamp(albedo * (sm_f(1.0) + tonalDelta * tonalAmp), sm_v3(0.0), sm_v3(1.5));
        }
      }
    }

    // Talus/scree foothill transition & steep cliff geological strata/crevices (matching evaluateTerrainSurfaceGrad).
    if (TER_HAS_GEOLOGY && slope > 0.30 && d < 4800.0 && materialId != 0u && snowMask < 0.95) {
      if (slope < 0.50 && d < 1200.0) {
        let talusRes = applyTalusScreeTransition(
          detailPosM,
          macroN,
          albedo,
          roughness,
          localN,
          slope,
          materialId,
          snowMask,
          d,
        );
        albedo = talusRes.albedo;
        roughness = talusRes.roughness;
        localN = talusRes.localNormal;
      }
      if (slope > 0.42) {
        let cliffRes = applyCliffGeology(
          detailPosM,
          macroN,
          albedo,
          roughness,
          localN,
          slope,
          materialId,
          snowMask,
          d,
        );
        albedo = cliffRes.albedo;
        roughness = cliffRes.roughness;
        localN = cliffRes.localNormal;
      }
    }

    // Seasonal dry-grass straw tint (#5210, matching evaluateTerrainSurfaceGrad).
    albedo = surfaceApplyDryGrass(albedo, slope, materialId);

    // Province-canopy-matched macro forest continuity (> 260 m, matching evaluateTerrainSurfaceGrad).
    if (TER_HAS_CANOPY && materialId == 2u && d > 260.0 && d < 26000.0 && slope < 0.38 && snowMask < 0.95) {
      let canopyRes = applyFarForestCanopyCore(
        detailPosM,
        macroN,
        albedo,
        roughness,
        localN,
        slope,
        materialId,
        snowMask,
        d,
        hasFarMassif,
        farMassifX,
      );
      albedo = canopyRes.albedo;
      roughness = canopyRes.roughness;
      localN = canopyRes.localNormal;
    }
  }

  if (TER_HAS_SNOW && snowMask > 0.005) {
    let rawSnowAlb = mix(safeBase, sm_v3(surfaceMat.snowColor.rgb), tintBlend);
    let rawSnowR = sm_f(clamp(surfaceMat.strataColorA.a, 0.08, 0.96));
    let sastrugi = applyAlpineSnowSastrugi(
      detailPosM,
      macroN,
      rawSnowAlb,
      rawSnowR,
      macroH,
      slope,
      d,
    );
    let snowAlb = sastrugi.albedo;
    let snowR = sastrugi.roughness;
    let snowN = sastrugi.localNormal;
    let snowH = sm_f(snowMask);
    if (snowFull) {
      albedo = snowAlb;
      roughness = snowR;
      localN = snowN;
    } else {
      albedo = mix(albedo, snowAlb, snowH);
      roughness = mix(roughness, snowR, snowH);
      localN = surfaceSafeNormalizeH(mix(localN, snowN, snowH), macroH);
    }
  }

  let enabledH = sm_f(enabledMix);
  let finalAlbedo = vec3<f32>(mix(safeBase, albedo, enabledH));
  let finalRough = clamp(mix(baseRoughness, f32(roughness), enabledMix), 0.04, 1.0);
  let finalLocalN = surfaceSafeNormalize(mix(macroN, vec3<f32>(localN), enabledMix), macroN);
  let worldN = vec3<f32>(
    finalLocalN.x * cylCosSin.x - finalLocalN.z * cylCosSin.y,
    finalLocalN.y,
    finalLocalN.x * cylCosSin.y + finalLocalN.z * cylCosSin.x,
  );

  var out: SurfaceMaterialResult;
  out.albedo = finalAlbedo;
  out.normal = worldN;
  out.localNormal = finalLocalN;
  out.roughness = finalRough;
  out.normalRoughness = select(
    vec4<f32>(0.0),
    vec4<f32>(surfaceOctEncode(worldN), finalRough, flagByte),
    TER_HAS_NORMAL_ROUGHNESS,
  );
  return out;
}
`;

const TERRAIN_PREPASS_WGSL = /* wgsl */ `
struct PrepassVOut {
  @invariant @builtin(position) pos: vec4<f32>,
  @location(0) camRelPos: vec3<f32>,
  @location(1) atlasUv: vec2<f32>,
  @location(2) detailCoord: vec2<f32>,
  // xyz: cosTheta, sinTheta, morph
  @location(3) cylAndMorph: vec3<f32>,
  // xy: waterClearanceM, waterMask; z: unwrapped Option B cylinder sBandCoord
  @location(4) waterState: vec3<f32>,
  @location(5) @interpolate(flat) layerInfo: vec2<u32>,
  @location(6) prevClip: vec4<f32>,
  @location(7) digSU: vec2<f32>,
  @location(8) rimFaceSign: f32,
};

@vertex
fn vsPrepass(in: VIn, @builtin(instance_index) instIdx: u32) -> PrepassVOut {
  let base = computeTerrainVert(in, instIdx);
  var out: PrepassVOut;
  out.pos = base.pos;
  out.camRelPos = base.camRelPos;
  out.atlasUv = base.atlasUv;
  out.detailCoord = base.detailCoord;
  out.cylAndMorph = base.cylAndMorph.xyz;
  out.waterState = vec3<f32>(base.waterState.xy, base.waterState.w);
  out.layerInfo = base.layerInfo;
  out.prevClip = frame.prevViewProj * vec4<f32>(base.camRelPos, 1.0);
  out.digSU = base.digSU;
  out.rimFaceSign = base.rimState.x;
  return out;
}

struct PrepassOut {
  @location(0) normalRoughness: vec4<f32>,
  @location(1) motion: vec2<f32>,
};

struct PrepassFarVOut {
  @invariant @builtin(position) pos: vec4<f32>,
  @location(0) prevClip: vec4<f32>,
  // xy: cylCosSin, z: unwrapped Option B cylinder sBandCoord
  @location(1) cylCosSin: vec3<f32>,
  @location(2) digSU: vec2<f32>,
  @location(3) rimFaceSign: f32,
};

@vertex
fn vsPrepassFar(in: VIn, @builtin(instance_index) instIdx: u32) -> PrepassFarVOut {
  let base = computeTerrainVert(in, instIdx);
  var out: PrepassFarVOut;
  out.pos = base.pos;
  out.prevClip = frame.prevViewProj * vec4<f32>(base.camRelPos, 1.0);
  out.cylCosSin = vec3<f32>(base.cylAndMorph.xy, base.waterState.w);
  out.digSU = base.digSU;
  out.rimFaceSign = base.rimState.x;
  return out;
}

fn terrainOctSignH(v: tv2) -> tv2 {
  return tv2(
    select(tf(-1.0), tf(1.0), v.x >= tf(0.0)),
    select(tf(-1.0), tf(1.0), v.y >= tf(0.0)),
  );
}

fn terrainOctEncodeH(n: tv3) -> tv2 {
  let invL1 = tf(1.0) / max(abs(n.x) + abs(n.y) + abs(n.z), tf(1e-4));
  var p = n.xy * invL1;
  if (n.z < tf(0.0)) {
    p = (tv2(tf(1.0)) - abs(p.yx)) * terrainOctSignH(p);
  }
  return clamp(p * tf(0.5) + tf(0.5), tv2(tf(0.0)), tv2(tf(1.0)));
}

@fragment
fn fsPrepassFar(in: PrepassFarVOut) -> PrepassOut {
  if (TER_HAS_WINDOW_CUTOUT && terrain.detail.z > 0.0) {
    let wPhase = fract(in.cylCosSin.z);
    if (wPhase > 0.5125 && wPhase < 0.9875) {
      discard;
    }
  }
  if (TER_HAS_DIG_CUTOUT && isInDigCutout(in.digSU)) {
    discard;
  }
  let curUv =
    in.pos.xy * frame.internalSize.zw - vec2<f32>(frame.jitter.x * 0.5, -frame.jitter.y * 0.5);
  var motionUv = vec2<f32>(2.0, 2.0);
  if (in.prevClip.w > 1e-6) {
    let prevNdc = in.prevClip.xy / in.prevClip.w;
    let prevUv = vec2<f32>(prevNdc.x * 0.5 + 0.5, 0.5 - prevNdc.y * 0.5);
    motionUv = curUv - prevUv;
  }
  let cylUp = tv3(-tf(in.cylCosSin.y), tf(0.0), tf(in.cylCosSin.x));
  let isRim = abs(in.rimFaceSign) > 0.0001;
  let preN = select(cylUp, tv3(tf(0.0), tf(select(-1.0, 1.0, in.rimFaceSign > 0.0)), tf(0.0)), isRim);
  var out: PrepassOut;
  out.normalRoughness = vec4<f32>(vec2<f32>(terrainOctEncodeH(preN)), select(0.85, 0.52, isRim), 1.0 / 255.0);
  out.motion = motionUv;
  return out;
}

@fragment
fn fsPrepass(in: PrepassVOut) -> PrepassOut {
  let surfacesOn = TER_SURFACES_ACTIVE && surfaceMat.flags.x > 0.0;
  // Derivatives must be evaluated in uniform control flow before non-uniform distance early-out or discard.
  var surfDx = vec2<f32>(0.0);
  var surfDy = vec2<f32>(0.0);
  if (surfacesOn) {
    surfDx = dpdx(in.detailCoord);
    surfDy = dpdy(in.detailCoord);
  }
  if (TER_HAS_WINDOW_CUTOUT && terrain.detail.z > 0.0) {
    let wPhase = fract(in.waterState.z);
    if (wPhase > 0.5125 && wPhase < 0.9875) {
      discard;
    }
  }
  if (TER_HAS_DIG_CUTOUT && isInDigCutout(in.digSU)) {
    discard;
  }

  // Unjittered screen UV (viewProj bakes clip.xy += frame.jitter.xy * clip.w).
  let curUv =
    in.pos.xy * frame.internalSize.zw - vec2<f32>(frame.jitter.x * 0.5, -frame.jitter.y * 0.5);
  var motionUv = vec2<f32>(2.0, 2.0);
  if (in.prevClip.w > 1e-6) {
    let prevNdc = in.prevClip.xy / in.prevClip.w;
    let prevUv = vec2<f32>(prevNdc.x * 0.5 + 0.5, 0.5 - prevNdc.y * 0.5);
    motionUv = curUv - prevUv;
  }

  let cosTheta = in.cylAndMorph.x;
  let sinTheta = in.cylAndMorph.y;
  let dist2 = dot(in.camRelPos, in.camRelPos);

  var out: PrepassOut;
  out.motion = motionUv;
  if (abs(in.rimFaceSign) > 0.0001) {
    let rimN = tv3(tf(0.0), tf(select(-1.0, 1.0, in.rimFaceSign > 0.0)), tf(0.0));
    out.normalRoughness = vec4<f32>(vec2<f32>(terrainOctEncodeH(rimN)), 0.52, 1.0 / 255.0);
    return out;
  }

  // GTAO exits at 220 m, contact shadows exit at 45 m, and SSR skips terrain (nr.a <= 0.01).
  // Beyond 225 m only depth, motion, and coarse flag metadata are needed — skip all tile/surface taps.
  if (dist2 >= 225.0 * 225.0) {
    let farWater = in.waterState.y > 0.5 && in.waterState.x < 0.15;
    let flags = select(1.0 / 255.0, 2.0 / 255.0, farWater);
    let cylUp = tv3(-tf(sinTheta), tf(0.0), tf(cosTheta));
    out.normalRoughness = vec4<f32>(vec2<f32>(terrainOctEncodeH(cylUp)), 0.85, flags);
    return out;
  }

  let distM = sqrt(dist2);
  let minUv = vec2<f32>(MAT_UV_MIN);
  let maxUv = vec2<f32>(MAT_UV_MAX);
  let matUv = clamp((in.atlasUv * 64.0 + 0.5) * (1.0 / 65.0), minUv, maxUv);
  let layer = in.layerInfo.x;
  let packedParent = in.layerInfo.y;
  let morph = in.cylAndMorph.z;

  var slope = textureSampleLevel(slopeTex, linearSampler, matUv, i32(layer), 0.0).rg;
  let waterClearanceM = in.waterState.x;
  let waterMask = clamp(in.waterState.y, 0.0, 1.0);
  // distM < 225 m is well below the 1800 m contour transition, so shoreWater reduces to closeShoreWater.
  let shoreWater = waterMask * (1.0 - smoothstep(0.01, 0.15, waterClearanceM));

  if (!surfacesOn) {
    var slopeH = tv2(slope);
    if (morph > 0.002 && (packedParent & 0x80000000u) != 0u) {
      let pMatUv = terrainParentMatUv(matUv, packedParent);
      let parentLayer = (packedParent >> 2u) & 0x03ffffffu;
      let pSlope = textureSampleLevel(slopeTex, linearSampler, pMatUv, i32(parentLayer), 0.0).rg;
      slopeH = mix(slopeH, tv2(pSlope), tf(morph));
    }
    slopeH = slopeH * tf(1.0 - shoreWater);
    let localNH = normalize(tv3(-slopeH.x, -slopeH.y, tf(1.0)));
    let cH = tf(cosTheta);
    let sH = tf(sinTheta);
    let NH = tv3(
      localNH.x * cH - localNH.z * sH,
      localNH.y,
      localNH.x * sH + localNH.z * cH,
    );
    let flags = select(1.0 / 255.0, 2.0 / 255.0, shoreWater > 0.5);
    out.normalRoughness = vec4<f32>(vec2<f32>(terrainOctEncodeH(NH)), 0.85, flags);
    return out;
  }

  let matSample = textureSampleLevel(materialTex, linearSampler, matUv, i32(layer), 0.0);
  var albedo = matSample.rgb;
  var roughness = matSample.a;
  if (morph > 0.002 && (packedParent & 0x80000000u) != 0u) {
    let pMatUv = terrainParentMatUv(matUv, packedParent);
    let parentLayer = (packedParent >> 2u) & 0x03ffffffu;
    let pMat = textureSampleLevel(materialTex, linearSampler, pMatUv, i32(parentLayer), 0.0);
    let pSlope = textureSampleLevel(slopeTex, linearSampler, pMatUv, i32(parentLayer), 0.0).rg;
    let pIsWater =
      (1.0 - smoothstep(0.01, 0.08, length(pMat.rgb - terrain.waterMaterial.rgb))) *
      (1.0 - smoothstep(0.02, 0.12, abs(pMat.a - terrain.waterMaterial.a)));
    albedo = mix(albedo, mix(pMat.rgb, albedo, pIsWater), morph);
    roughness = mix(roughness, mix(pMat.a, roughness, pIsWater), morph);
    slope = mix(slope, mix(pSlope, slope, pIsWater), morph);
  }

  albedo = mix(albedo, terrain.waterMaterial.rgb, shoreWater);
  roughness = mix(roughness, terrain.waterMaterial.a, shoreWater);
  slope = slope * (1.0 - shoreWater);

  // evaluateTerrainSurfacePrepassGrad normalizes macroNormal internally via surfaceSafeNormalize (#736).
  let localN = vec3<f32>(-slope.x, -slope.y, 1.0);
  let rawNormZ = inverseSqrt(1.0 + dot(slope, slope));
  let surfDetailPos = vec3<f32>(in.detailCoord, waterClearanceM);
  let surfMatId = classifyTerrainSurfaceId(shoreWater, albedo, roughness, rawNormZ);
  let surfMoisture = terrainSurfaceMoisture(waterClearanceM, rawNormZ);
  out.normalRoughness = evaluateTerrainSurfacePrepassGrad(
    surfDetailPos,
    vec3<f32>(surfDx, 0.0),
    vec3<f32>(surfDy, 0.0),
    localN,
    roughness,
    surfMoisture,
    surfMatId,
    distM,
    vec2<f32>(cosTheta, sinTheta),
  );
  return out;
}
`;

const TERRAIN_FS_ENTRY_ANCHOR = '@fragment\nfn fs(in: VOut) -> @location(0) vec4<f32> {';
const TERRAIN_FS_M1_ANCHOR = '@fragment\nfn fsM1(in: VOut) -> @location(0) vec4<f32> {';
const TERRAIN_FS_SURFACES_FAR_ANCHOR =
  '@fragment\nfn fsSurfacesFar(in: VOut) -> @location(0) vec4<f32> {';
const TERRAIN_NORMAL_M1_ROTATED = [
  '  let localN = normalize(vec3<f32>(-slope.x, -slope.y, 1.0));',
  '  let cosTheta = in.cylAndMorph.x;',
  '  let sinTheta = in.cylAndMorph.y;',
  '  if (shoreWater <= 0.5 && (frame.season.z > 0.0 || frame.season.w > 0.0 || frame.seasonExtra.w < 0.0)) {',
  '    let m1MatId = classifyTerrainSurfaceId(shoreWater, mat.rgb, mat.a, localN.z);',
  '    let m1Slope = clamp(1.0 - clamp(localN.z, 0.0, 1.0), 0.0, 1.0);',
  '    if (m1MatId == 2u && frame.season.w > 0.0) {',
  '      let grassMask = 1.0 - smoothstep(0.20, 0.42, m1Slope);',
  '      if (grassMask > 0.001) {',
  '        albedo = mix(albedo, tv3(seasonDryTint(vec3<f32>(albedo))), tf(grassMask));',
  '      }',
  '    }',
  '    if (frame.season.z > 0.0 || frame.seasonExtra.w < 0.0) {',
  '      let m1Snow = surfaceSnowFactor(in.waterState.x, m1Slope, m1MatId, 420.0);',
  '      if (m1Snow > 0.005) {',
  '        let snowMaskH = tf(m1Snow);',
  '        albedo = mix(albedo, tv3(0.84, 0.87, 0.91), snowMaskH);',
  '        roughness = mix(roughness, tf(0.42), snowMaskH);',
  '      }',
  '    }',
  '  }',
  '  var N = vec3<f32>(',
  '    localN.x * cosTheta - localN.z * sinTheta,',
  '    localN.y,',
  '    localN.x * sinTheta + localN.z * cosTheta,',
  '  );',
].join('\n');

const F16_MATERIAL_ALIASES = [
  'alias sm_f = f32;',
  'alias sm_v2 = vec2<f32>;',
  'alias sm_v3 = vec3<f32>;',
  'alias sm_v4 = vec4<f32>;',
].join('\n');

const F16_MATERIAL_ALIASES_ENABLED = [
  'alias sm_f = f16;',
  'alias sm_v2 = vec2<f16>;',
  'alias sm_v3 = vec3<f16>;',
  'alias sm_v4 = vec4<f16>;',
].join('\n');

const F16_TERRAIN_ALIASES = [
  'alias tf = f32;',
  'alias tv2 = vec2<f32>;',
  'alias tv3 = vec3<f32>;',
  'alias tv4 = vec4<f32>;',
].join('\n');

const F16_TERRAIN_ALIASES_ENABLED = [
  'alias tf = f16;',
  'alias tv2 = vec2<f16>;',
  'alias tv3 = vec3<f16>;',
  'alias tv4 = vec4<f16>;',
].join('\n');

const TERRAIN_COLOR_TARGETS: GPUColorTargetState[] = [{ format: 'rgba16float' }];
const TERRAIN_PREPASS_TARGETS: GPUColorTargetState[] = [
  { format: RENDER_TARGETS.normalRoughness.format },
  { format: RENDER_TARGETS.motion.format },
];
const TERRAIN_PRIMITIVE_STATE: GPUPrimitiveState = {
  topology: 'triangle-list',
  cullMode: 'back',
  frontFace: 'cw',
};
const TERRAIN_DEPTH_GREATER: GPUDepthStencilState = {
  format: 'depth32float',
  depthWriteEnabled: true,
  depthCompare: 'greater',
};
const TERRAIN_DEPTH_EQUAL: GPUDepthStencilState = {
  format: 'depth32float',
  depthWriteEnabled: false,
  depthCompare: 'equal',
};

/** Composes terrain.wgsl with invariant clip position, ambientAt/shadowAt/surfaceMat hooks, M1 fsM1 and far surfaces specializations, and opaque prepass. */
export function buildTerrainShaderWgsl(useShaderF16 = false): string {
  if (!terrainWgsl.includes(TERRAIN_POS_ANCHOR)) {
    throw new Error('terrain.wgsl position output anchor not found');
  }
  if (!terrainWgsl.includes(TERRAIN_DETAIL_ANCHOR)) {
    throw new Error('terrain.wgsl detail quality anchor not found');
  }
  if (!terrainWgsl.includes(TERRAIN_NORMAL_ANCHOR)) {
    throw new Error('terrain.wgsl normal evaluation anchor not found');
  }
  if (!terrainWgsl.includes(TERRAIN_LIT_COLOR_ANCHOR)) {
    throw new Error('terrain.wgsl lighting hook anchor not found');
  }
  const fsIdx = terrainWgsl.indexOf(TERRAIN_FS_ENTRY_ANCHOR);
  if (fsIdx < 0) {
    throw new Error('terrain.wgsl fs entry anchor not found');
  }
  const hooked = terrainWgsl
    .replace(TERRAIN_POS_ANCHOR, TERRAIN_POS_INVARIANT)
    .replace(TERRAIN_DETAIL_ANCHOR, TERRAIN_DETAIL_ZERO)
    .replace(TERRAIN_NORMAL_ANCHOR, TERRAIN_NORMAL_HOOKED)
    .replace(TERRAIN_LIT_COLOR_ANCHOR, TERRAIN_LIT_COLOR_HOOKED);
  // Dedicated M1 entry point avoids compiling evaluateTerrainSurfaceGrad when surfaces are off (#794).
  const hookedM1Fs = terrainWgsl
    .slice(fsIdx)
    .replace(TERRAIN_FS_ENTRY_ANCHOR, TERRAIN_FS_M1_ANCHOR)
    .replace(TERRAIN_NORMAL_ANCHOR, TERRAIN_NORMAL_M1_ROTATED)
    .replace(TERRAIN_LIT_COLOR_ANCHOR, TERRAIN_LIT_COLOR_HOOKED);
  // Far surfaces entry point (>= 530 m) omits @group(3) texture fetches, triplanar loops, and ambientAt.
  const hookedSurfacesFarFs = terrainWgsl
    .slice(fsIdx)
    .replace(TERRAIN_FS_ENTRY_ANCHOR, TERRAIN_FS_SURFACES_FAR_ANCHOR)
    .replace(TERRAIN_DETAIL_ANCHOR, TERRAIN_DETAIL_ZERO)
    .replace(TERRAIN_NORMAL_ANCHOR, TERRAIN_NORMAL_SURFACES_FAR_HOOKED)
    .replace(TERRAIN_LIT_COLOR_ANCHOR, TERRAIN_LIT_COLOR_FAR_HOOKED);
  let composed = composeWgsl(
    FRAME_UNIFORMS_WGSL,
    SEASON_LOOK_WGSL,
    OCTAHEDRAL_WGSL,
    ambientSampleWgsl(AMBIENT_BIND_GROUP),
    shadowAtWgsl(1, useShaderF16),
    terrainMaterialWgsl(DEFAULT_SURFACE_BIND_GROUP),
    TERRAIN_SURFACE_HELPERS_WGSL,
    hooked,
    hookedM1Fs,
    hookedSurfacesFarFs,
    TERRAIN_PREPASS_WGSL,
  );
  if (useShaderF16) {
    if (!composed.includes(F16_MATERIAL_ALIASES) || !composed.includes(F16_TERRAIN_ALIASES)) {
      throw new Error('terrain shader f16 precision aliases not found');
    }
    composed = `enable f16;\n${composed
      .replace(F16_MATERIAL_ALIASES, F16_MATERIAL_ALIASES_ENABLED)
      .replace(F16_TERRAIN_ALIASES, F16_TERRAIN_ALIASES_ENABLED)}`;
  }
  return composed;
}

/** Standard `f32` composed terrain render/prepass WGSL. */
export const TERRAIN_SHADER_WGSL = buildTerrainShaderWgsl(false);

/** `shader-f16` bounded shading/albedo composed terrain render/prepass WGSL. */
export const TERRAIN_SHADER_F16_WGSL = buildTerrainShaderWgsl(true);

/**
 * Resolves O'Neill cylinder Option B window band pair count for terrain clipping:
 * defaults omitted/non-finite `bands` on `ends === 'caps'` + trimmed lowercase
 * `'oneill-banded-v1'` to `3` pairs (`3L+3W`), while keeping explicit Option A
 * (`bands < 2 -> 0`) and open rings (`0`).
 */
export function terrainBandPairCount(ring: RingSpec | null | undefined): number {
  if (ring?.ends !== 'caps') return 0;
  const raw = ring.bands;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return raw >= 2 ? windowBandPairCount(ring) : 0;
  }
  const gen = typeof ring.generator === 'string' ? ring.generator.trim().toLowerCase() : '';
  return gen === 'oneill-banded-v1' ? 3 : 0;
}

const MAX_SUPPRESS_FLAT_WATER_M = 1e20;

function sanitizeSuppressFlatWaterM(distanceM: number | undefined): number {
  if (distanceM === undefined || Number.isNaN(distanceM) || distanceM <= 0) return 0;
  return Number.isFinite(distanceM)
    ? Math.min(distanceM, MAX_SUPPRESS_FLAT_WATER_M)
    : MAX_SUPPRESS_FLAT_WATER_M;
}

function detailLevelFor(quality: Quality, enabled: boolean): number {
  if (!enabled) return 0;
  return quality === 'high' ? 1 : 0.5;
}

/**
 * Horizontal terrain footprint carved by an active `DiggingPass` volume chunk.
 * `TerrainPass` discards fragments inside active footprints so carved craters and shafts
 * rendered by `DiggingPass` (`order = 205`) are never occluded by the untouched heightfield lid.
 */
export interface TerrainDigCutoutRect {
  readonly key: string;
  /** Chunk origin in ring coordinates `{ ts0, s, u, h }`. */
  readonly origin: RingPos;
  /** Horizontal footprint span in metres (e.g. `16`). */
  readonly spanM: number;
}

interface InternalDigCutout {
  readonly key: string;
  readonly ts0: number;
  readonly s: number;
  readonly u: number;
  readonly h: number;
  readonly spanM: number;
}

interface ActiveDigCutoutWork {
  ds: number;
  du: number;
  spanM: number;
  baseS0: number;
  baseS1: number;
  baseU0: number;
  baseU1: number;
  distSq: number;
}

export interface TerrainPassOptions {
  /** Worldgen JobPool<GenJob, GenResult> (or compatible TileJobClient). */
  pool?: TileJobClient | null;
  /** Optional explicit ringKey (overrides @arcward/ringspec ringKey when provided). */
  ringKey?: RingKey;
  /** Optional persistent/worker tile cache seam (OPFS in a follow-up task). */
  store?: TileStore;
  /** Material palette override (defaults to DEFAULT_TERRAIN_MATERIALS from @arcward/content). */
  materials?: readonly TerrainMaterialColor[];
  /** Optional cache config override (for tests or benches). */
  cacheConfig?: Partial<TerrainQualityConfig>;
  /** Initial quality before the first frame (default 'low'). */
  initialQuality?: Quality;
  /** Toggle frustum culling (default true). */
  frustumCull?: boolean;
  /** Enable close-up procedural micro-detail (default true; off switch per design 34). */
  detail?: boolean;
  /**
   * Horizontal distance (m) from the camera within which M1 flat-water clamping and shading are
   * suppressed so submerged carved seabeds render beneath `WaterPass` (#323, #413).
   * Ramps smoothly back to M1 flat water across `[d, d * 1.15]`. Default `0` (M1 flat water).
   */
  suppressFlatWaterBeforeM?: number;
  /** Enable hybrid colour-free terrain surface shading at `@group(3)` (#161). Default `false`. */
  surfaces?: boolean;
  /** Automatically stream surface detail texture arrays on first drawn frame when enabled (default `true`). */
  surfaceAutoStream?: boolean;
  /** Optional configuration forwarded to `createSurfaceLibrary(...)`. */
  surfaceOptions?: Omit<SurfaceLibraryOptions, 'quality' | 'enabled'>;
  /** Enable amortized toroidal material clipmap baking & sampling (#5376). Default `false`. */
  materialClipmap?: boolean;
  clipmapBlocksPerFrame?: number;
}

export interface TerrainPassStats {
  selectedTiles: number;
  drawnTiles: number;
  residentTiles: number;
  cacheCapacity: number;
  stream: TileStreamStats;
  tilesPerSecond: number;
  meanRequestToVisibleMs: number;
  lastEncodeCpuMs: number;
}

/**
 * Read-only view of TerrainPass's resident GPU tile cache and slot lookup for downstream
 * passes (`GroundCoverPass`, `TreesPass`) so they reuse TerrainPass's texture arrays with
 * zero redundant GPU tile memory (#309).
 */
export interface TerrainTileSource {
  readonly ringKey: RingKey;
  readonly heightView: GPUTextureView;
  readonly slopeView: GPUTextureView;
  readonly materialView: GPUTextureView;
  readonly generation: number;
  readonly capacity: number;
  readonly residentTiles: number;
  /** Read-only resident tile lookup (does not alter LRU order). Defaults `ringKey` to current ring. */
  lookupSlot(key: TileKey, ringKey?: RingKey): Readonly<TileSlot> | null;
}

export class TerrainPass implements RenderPass {
  readonly name = 'terrain';
  readonly order = PASS_ORDER.terrain;
  readonly prepassKind: PrepassKind = 'opaque';

  readonly #opts: TerrainPassOptions;
  readonly #streamer: TileStreamer;
  readonly #waterMaterial: TerrainMaterialColor;
  readonly #scratch = createSelectScratch(512);
  readonly #instanceBufData = new ArrayBuffer(MAX_DRAW_TILES * TILE_INSTANCE_BYTES);
  readonly #instanceF32 = new Float32Array(this.#instanceBufData);
  readonly #instanceU32 = new Uint32Array(this.#instanceBufData);
  readonly #paramsData = new Float32Array(TERRAIN_PARAMS_FLOATS);
  readonly #paramsU32 = new Uint32Array(this.#paramsData.buffer);
  readonly #lastUploadedParamsU32 = new Uint32Array(TERRAIN_PARAMS_FLOATS);
  #hasUploadedParams = false;
  #lastParamsUploadedBytes = 0;
  readonly #camPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  readonly #prevCamPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  readonly #lookAheadScratch = createSelectScratch(64);
  readonly #imminentParents: (SelectedTile | null)[] = new Array(LOOKAHEAD_MAX_PARENTS).fill(null);
  readonly #imminentDists = new Float64Array(LOOKAHEAD_MAX_PARENTS);
  readonly #probeKey: TileKey = { level: 0, ts: 0, tu: 0 };
  readonly #boundsScratch: [number, number] = [0, 0];
  readonly #sortedDraws: ResolvedDrawTile[] = [];
  readonly #fineBuckets: ResolvedDrawTile[][] = Array.from({ length: BUCKET_COUNT }, () => []);
  readonly #coarseBuckets: ResolvedDrawTile[][] = Array.from({ length: BUCKET_COUNT }, () => []);
  readonly #fineBucketCounts = new Uint16Array(BUCKET_COUNT);
  readonly #coarseBucketCounts = new Uint16Array(BUCKET_COUNT);
  readonly #bucketMetaFlags = new Uint8Array(BUCKET_COUNT);
  readonly #colorBucketPipes: (GPURenderPipeline | null)[] = new Array<GPURenderPipeline | null>(
    BUCKET_COUNT,
  ).fill(null);
  readonly #selectParams: SelectParams;
  #rootLevel = MAX_TILE_LEVEL;
  #hasPrevCam = false;
  #prevCamTimeS = 0;
  #velS = 0;
  #velU = 0;
  #velH = 0;
  #velSpeedMps = 0;
  #coherentVelFrames = 0;
  readonly #craftTelemetry: MutableCraftTelemetry = defaultCraftTelemetry();
  #craftLookaheadEnabled = false;
  readonly #craftLookahead = createCraftLookaheadVector();
  readonly #craftPrefetchSlots: CraftPrefetchSlot[] = Array.from(
    { length: CRAFT_LOOKAHEAD_MAX_TILES },
    () => ({ level: 0, ts: 0, tu: 0, forwardM: 0 }),
  );
  readonly #craftPrefetchSeen = new Set<string>();
  readonly #craftBiasCtx: CraftTileBiasContext = {
    lookahead: this.#craftLookahead,
    viewPos: this.#camPos,
  };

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
    label: 'terrain',
    colorAttachments: [this.#color],
    depthStencilAttachment: this.#depth,
  };
  readonly #passDescEqual: GPURenderPassDescriptor = {
    label: 'terrain.equal',
    colorAttachments: [this.#color],
    depthStencilAttachment: this.#depthReadOnly,
  };

  #device: GPUDevice | null = null;
  readonly #rimEdge = new RimEdgeRenderer();
  #initToken = 0;
  #useShaderF16 = false;
  #shaderModule: GPUShaderModule | null = null;
  #pipelineLayout: GPUPipelineLayout | null = null;
  #vertexState: GPUVertexState | null = null;
  #prepassVertexState: GPUVertexState | null = null;
  #prepassFarVertexState: GPUVertexState | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #pipelineEqual: GPURenderPipeline | null = null;
  #pipelineSurfaces: GPURenderPipeline | null = null;
  #pipelineSurfacesEqual: GPURenderPipeline | null = null;
  #pipelineSurfacesFar: GPURenderPipeline | null = null;
  #pipelineSurfacesFarEqual: GPURenderPipeline | null = null;
  #prepassPipeline: GPURenderPipeline | null = null;
  #prepassFarPipeline: GPURenderPipeline | null = null;
  readonly #specM1 = new Map<number, GPURenderPipeline>();
  readonly #specM1Pending = new Set<number>();
  readonly #specSurf = new Map<number, GPURenderPipeline>();
  readonly #specSurfPending = new Set<number>();
  readonly #specSurfFar = new Map<number, GPURenderPipeline>();
  readonly #specSurfFarPending = new Set<number>();
  readonly #specPrepass = new Map<number, GPURenderPipeline>();
  readonly #specPrepassPending = new Set<number>();
  readonly #specPrepassFar = new Map<number, GPURenderPipeline>();
  readonly #specPrepassFarPending = new Set<number>();
  readonly #pendingSpecPromises = new Set<Promise<void>>();
  #destroyWaiter: Promise<void> | null = null;
  #resolveDestroyWaiter: (() => void) | null = null;
  #preparedFrameSeq = -1;
  #preparedFineCount = 0;
  #preparedCoarseCount = 0;
  #preparedPreNearFineCount = 0;
  #preparedPreNearCoarseCount = 0;
  #bindGroupLayout: GPUBindGroupLayout | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #shadows: ShadowResources | null = null;
  #ambient: AmbientResources | null = null;
  #surfaces: SurfaceLibrary | null = null;
  #surfacesEnabled: boolean;
  #materialClipmapEnabled: boolean;
  #clipmap: TerrainClipmapAdapter | null = null;
  readonly #surfaceAutoStream: boolean;
  #surfaceProvince: string | ProvinceStyleData | ProvinceSurfaceSet | undefined;
  #surfaceStreamTier: SurfaceTier | null = null;
  #boundUniforms: GPUBuffer | null = null;
  #boundCacheGen = -1;
  #vertexBuffer: GPUBuffer | null = null;
  #indexBuffer: GPUBuffer | null = null;
  #coarseIndexBuffer: GPUBuffer | null = null;
  #indexCount = 0;
  #coarseIndexCount = 0;
  #instanceBuffer: GPUBuffer | null = null;
  #paramsBuffer: GPUBuffer | null = null;
  #digCutoutBuffer: GPUBuffer | null = null;
  readonly #digCutoutBufData = new ArrayBuffer(DIG_CUTOUT_BUFFER_BYTES);
  readonly #digCutoutF32 = new Float32Array(this.#digCutoutBufData);
  readonly #digCutoutU32 = new Uint32Array(this.#digCutoutBufData);
  readonly #lastDigCutoutU32 = new Uint32Array(DIG_CUTOUT_BUFFER_FLOATS);
  readonly #digCutouts: InternalDigCutout[] = [];
  readonly #digCutoutWork: ActiveDigCutoutWork[] = [];
  #digCutoutActiveCount = 0;
  #digCutoutUploadedCount = 0;
  #hasUploadedDigCutout = false;
  #sampler: GPUSampler | null = null;
  #cache: GpuTileCache | null = null;
  #tileSource: TerrainTileSource | null = null;
  #ring: RingSpec | null = null;
  #ringKey: RingKey = '';
  #explicitRingKey: RingKey | undefined;
  #quality: Quality;
  readonly #detailEnabled: boolean;
  #suppressFlatWaterBeforeM: number;
  #frame = 0;
  #startTimeMs = 0;
  #lastSelected = 0;
  #lastDrawn = 0;
  #lastEncodeCpuMs = 0;
  readonly #seasonLook: SeasonLook = createSeasonLook();
  readonly #uploadLayer = (layer: number, data: TileData): void => {
    this.#cache?.uploadLayer(layer, data);
    this.#clipmap?.invalidateForTile(data);
  };

  constructor(opts: TerrainPassOptions = {}) {
    this.#opts = opts;
    const materials = opts.materials ?? DEFAULT_TERRAIN_MATERIALS;
    this.#waterMaterial = resolveWaterMaterial(materials);
    const seabedMaterial = resolveCoastalFallbackMaterial(materials);
    this.#detailEnabled = opts.detail ?? true;
    this.#surfacesEnabled = opts.surfaces ?? false;
    this.#materialClipmapEnabled = opts.materialClipmap ?? false;
    this.#surfaceAutoStream = opts.surfaceAutoStream ?? true;
    this.#surfaceProvince = opts.surfaceOptions?.province;
    this.#suppressFlatWaterBeforeM = sanitizeSuppressFlatWaterM(opts.suppressFlatWaterBeforeM);
    this.#quality = opts.initialQuality ?? 'low';
    this.#paramsData[4] = this.#waterMaterial.baseColorRGB[0];
    this.#paramsData[5] = this.#waterMaterial.baseColorRGB[1];
    this.#paramsData[6] = this.#waterMaterial.baseColorRGB[2];
    this.#paramsData[7] = this.#waterMaterial.roughness;
    this.#paramsData[8] = detailLevelFor(this.#quality, this.#detailEnabled);
    this.#paramsData[9] = this.#suppressFlatWaterBeforeM;
    this.#paramsData[12] = seabedMaterial.baseColorRGB[0];
    this.#paramsData[13] = seabedMaterial.baseColorRGB[1];
    this.#paramsData[14] = seabedMaterial.baseColorRGB[2];
    this.#paramsData[15] = seabedMaterial.roughness;
    this.#explicitRingKey = opts.ringKey;
    this.#streamer = new TileStreamer(opts.pool ?? null, { store: opts.store });
    this.#selectParams = {
      ring: undefined as unknown as RingSpec,
      cam: this.#camPos,
      yaw: 0,
      pitch: 0,
      fovRad: 1.2,
      aspect: 16 / 9,
      viewportHeight: 1080,
      quality: this.#quality,
      refH: 0,
      frustumCull: opts.frustumCull ?? true,
      tileHeightBounds: (level, ts, tu) => this.#lookupTileHeightBounds(level, ts, tu),
    };
  }

  /**
   * Synchronises the CPU-side snow altitude threshold and bucket snow flag with `Renderer`'s
   * active `SeasonLook` (62, #5210) before `writeFrameUniforms`, allocating nothing and
   * triggering zero tile re-uploads.
   */
  prepareFrameUniforms(
    _ring: RingSpec,
    _view: Readonly<ViewState>,
    _timeS: number,
    _quality: Quality,
    inputs: UniformInputs,
  ): void {
    if (inputs.season !== undefined) {
      sanitizeSeasonLook(inputs.season, this.#seasonLook);
    }
  }

  /**
   * Updates the pass's CPU-side `SeasonLook` directly (#5210). `null` restores neutral.
   * Allocates nothing and triggers zero tile re-uploads.
   */
  setSeasonLook(look: Readonly<SeasonLook> | null): void {
    sanitizeSeasonLook(look, this.#seasonLook);
  }

  /** Active effective snow line in metres (`province.snowLineM + season.snowLineShiftM`). */
  get effectiveSnowLineM(): number {
    return computeEffectiveSnowLineM(this.#surfaces?.province.snowLineM ?? 420, this.#seasonLook);
  }

  /** Active snow altitude threshold in metres (`effectiveSnowLineM - 90`), matching `surfaceSnowFactor`. */
  get snowAltitudeThresholdM(): number {
    return computeTerrainSnowAltitudeThresholdM(
      this.#surfaces?.province.snowLineM ?? 420,
      this.#seasonLook,
    );
  }

  /** Attaches or replaces the worldgen JobPool<GenJob, GenResult> (workaround for #148). */
  setJobPool(pool: TileJobClient | null, ringKey?: RingKey): void {
    if (ringKey !== undefined) {
      this.#explicitRingKey = ringKey;
      this.#ringKey = ringKey;
    }
    this.#streamer.setPool(pool);
  }

  /**
   * Updates velocity-predictive craft LOD look-ahead telemetry (`#1101`, `?flags=craft`).
   * Strictly inert when `enabled` is false (preserves exact default radial streaming).
   */
  setCraftLookaheadState(state: CraftTelemetry, enabled: boolean): void {
    copyCraftTelemetry(this.#craftTelemetry, state);
    this.#craftLookaheadEnabled = enabled;
    if (!enabled) {
      resetCraftLookaheadVector(this.#craftLookahead);
    }
  }

  /**
   * Synchronously inserts a tile directly into the GPU cache (useful for deterministic
   * rendering tests without async worker timing). Returns false if the device is not ready.
   */
  preloadTile(data: TileData): boolean {
    const cache = this.#cache;
    if (!cache) return false;
    const slot = cache.pool.allocate(data, this.#frame);
    if (!slot) return false;
    this.#uploadLayer(slot.layer, data);
    return true;
  }

  get shaderF16Enabled(): boolean {
    return this.#useShaderF16;
  }

  /** Standardized cross-pass alias for `shaderF16Enabled` (reset in `init()` and `destroy()`). */
  get usingF16(): boolean {
    return this.#useShaderF16;
  }

  /** Telemetry mirror of `usingF16` (`false` before `init`, after `destroy`, or on `f16 -> f32` fallback). */
  get lastUsedF16(): boolean {
    return this.#useShaderF16;
  }

  /** Byte count uploaded by the most recent `#paramsBuffer` flush (`0` when bit-identical). */
  get lastParamsUploadedBytes(): number {
    return this.#lastParamsUploadedBytes;
  }

  /** Number of specialized render pipelines currently compiling asynchronously. */
  get pendingSpecializedPipelineCount(): number {
    return this.#pendingSpecPromises.size;
  }

  /**
   * Waits for all in-flight specialized render pipeline compilations triggered by prior
   * `encode()` / `prepass()` calls to settle so subsequent frames render deterministically
   * through the compiled specialized pipelines instead of swapping mid-frame (#3014).
   * Resolves promptly if `destroy()` or re-`init()` invalidates the current device generation.
   */
  async waitForPendingPipelines(): Promise<void> {
    const token = this.#initToken;
    while (this.#pendingSpecPromises.size > 0 && token === this.#initToken) {
      if (!this.#destroyWaiter) {
        this.#destroyWaiter = new Promise<void>((resolve) => {
          this.#resolveDestroyWaiter = resolve;
        });
      }
      await Promise.race([Promise.all([...this.#pendingSpecPromises]), this.#destroyWaiter]);
    }
  }

  get suppressFlatWaterBeforeM(): number {
    return this.#suppressFlatWaterBeforeM;
  }

  /** Number of sanitized active digging cutout footprints registered on this pass. */
  get digCutoutCount(): number {
    return this.#digCutouts.length;
  }

  /**
   * Registers active horizontal `DiggingPass` chunk footprints that `TerrainPass` discards
   * across prepass and lit shading passes so carved craters are never occluded by the untouched
   * terrain heightfield. Passing `[]` restores `TER_HAS_DIG_CUTOUT = 0` (zero discard overhead).
   */
  setDigCutouts(rects: readonly TerrainDigCutoutRect[]): void {
    this.#digCutouts.length = 0;
    if (!Array.isArray(rects) || rects.length === 0) {
      return;
    }
    for (let i = 0; i < rects.length; i++) {
      const r = rects[i];
      if (!r || typeof r !== 'object') continue;
      const key = typeof r.key === 'string' ? r.key : '';
      const origin = r.origin;
      const spanM = r.spanM;
      if (
        !key ||
        !origin ||
        typeof origin !== 'object' ||
        !Number.isFinite(origin.ts0) ||
        !Number.isFinite(origin.s) ||
        !Number.isFinite(origin.u) ||
        !Number.isFinite(origin.h) ||
        !Number.isFinite(spanM) ||
        !(spanM > 0)
      ) {
        continue;
      }
      this.#digCutouts.push({
        key,
        ts0: origin.ts0,
        s: origin.s,
        u: origin.u,
        h: origin.h,
        spanM,
      });
    }
  }

  /**
   * Read-only GPU tile cache and slot-lookup handle for downstream passes (`GroundCoverPass`,
   * `TreesPass`), or null before `init()` / after `destroy()`. The returned handle stays live
   * across ring switches and quality reconfigurations (updating `ringKey`, views, and `generation`).
   */
  get terrainTileSource(): TerrainTileSource | null {
    return this.#tileSource;
  }

  /** Active colour-free terrain surface texture library bound at `@group(3)`, or `null` before `init()`. */
  get surfaceLibrary(): SurfaceLibrary | null {
    return this.#surfaces;
  }

  /** Toggles hybrid terrain surface shading (`@group(3)`, #161). Safe before `init()`. */
  setSurfacesEnabled(enabled: boolean): void {
    if (this.#surfacesEnabled === enabled) return;
    this.#surfacesEnabled = enabled;
    this.#clipmap?.invalidateAll();
    const surfaces = this.#surfaces;
    if (!surfaces) return;
    surfaces.setEnabled(enabled);
    if (!enabled) {
      surfaces.abort();
      if (surfaces.state === 'idle') this.#surfaceStreamTier = null;
    }
  }

  /** Selects the province style tinting the colour-free terrain surface library (#161). */
  setSurfaceProvince(styleOrId?: string | ProvinceStyleData | ProvinceSurfaceSet): void {
    this.#surfaceProvince = styleOrId;
    this.#surfaces?.setProvince(styleOrId);
    this.#clipmap?.invalidateAll();
  }

  get materialClipmapEnabled(): boolean { return this.#materialClipmapEnabled; }
  get clipmapStats(): TerrainClipmapAdapterStats | null { return this.#clipmap?.stats() ?? null; }
  setMaterialClipmap(enabled: boolean): void {
    if (this.#materialClipmapEnabled === enabled) return;
    this.#materialClipmapEnabled = enabled;
    if (enabled && this.#device && !this.#clipmap) void this.#initClipmap(this.#initToken);
    else this.#clipmap?.invalidateAll();
  }

  /** Method alias for `terrainTileSource` (for duck-typed pass wiring in `worldgen-link`). */
  getTerrainTileSource(): TerrainTileSource | null {
    return this.#tileSource;
  }

  /**
   * Samples resident CPU terrain elevation (metres) at `(ts0, sOffsetM, uM)` using bilinear
   * interpolation matching `terrain.wgsl`, preferring the finest resident LOD level.
   * Returns `null` when uninitialized/destroyed, out of bounds across `±widthM/2`, or when no
   * resident tile (or ancestor) covers the point. Allocates zero heap objects (`#3153`).
   */
  sampleResidentHeight(ts0: number, sOffsetM: number, uM: number): number | null {
    const cache = this.#cache;
    const ring = this.#ring;
    if (
      !cache ||
      !ring ||
      !Number.isFinite(ts0) ||
      !Number.isFinite(sOffsetM) ||
      !Number.isFinite(uM)
    ) {
      return null;
    }
    const C = ring.circumferenceM;
    const W = ring.widthM;
    if (!Number.isFinite(C) || C <= 0 || !Number.isFinite(W) || W <= 0) {
      return null;
    }
    if (uM < -0.5 * W || uM > 0.5 * W) {
      return null;
    }
    const tilesL0 = C / TILE_BASE_M;
    if (!Number.isInteger(tilesL0) || tilesL0 <= 0) {
      return null;
    }
    const carry = Math.floor(sOffsetM / TILE_BASE_M);
    const sInTile0 = sOffsetM - carry * TILE_BASE_M;
    const wrappedTs0 = floorMod(ts0 + carry, tilesL0);
    const ringKey = this.#ringKey;
    const pool = cache.pool;
    const probe = this.#probeKey;
    const rootLevel = this.#rootLevel;

    for (let level = 0; level <= rootLevel; level++) {
      const edge = tileEdgeM(level);
      const scale = 1 << level;
      const ts = Math.floor(wrappedTs0 / scale);
      const tu = Math.floor(uM / edge);
      probe.level = level;
      probe.ts = wrapTs(ts, level, C);
      probe.tu = tu;
      const slot = pool.get(probe, ringKey);
      if (!slot) continue;

      const subS = wrappedTs0 - ts * scale;
      const normS = (subS * TILE_BASE_M + sInTile0) / edge;
      const normU = (uM - tu * edge) / edge;
      const h = cache.sampleLayerHeight(slot.layer, normS, normU);
      if (h !== null) {
        return h;
      }
    }
    return null;
  }

  /**
   * Updates the horizontal radius (m) inside which submerged carved seabeds stay unclamped for
   * `WaterPass` (#323, #413). Toggling between `0` and `> 0` clears cached GPU tiles so uploaded
   * layers re-bake with matching height/slope preservation.
   */
  setSuppressFlatWaterBeforeM(distanceM: number): void {
    const next = sanitizeSuppressFlatWaterM(distanceM);
    if (next === this.#suppressFlatWaterBeforeM) return;
    this.#suppressFlatWaterBeforeM = next;
    this.#paramsData[9] = next;
    if (this.#device && this.#paramsBuffer) {
      this.#device.queue.writeBuffer(this.#paramsBuffer, 9 * 4, this.#paramsData, 9, 1);
    }
    if (this.#cache?.setPreserveSeabed(next > 0)) {
      this.#streamer.reset();
      this.#cache.clear();
    }
  }

  get stats(): TerrainPassStats {
    const s = this.#streamer.stats;
    const elapsedS = Math.max(0.001, (performance.now() - this.#startTimeMs) / 1000);
    return {
      selectedTiles: this.#lastSelected,
      drawnTiles: this.#lastDrawn,
      residentTiles: this.#cache?.pool.size ?? 0,
      cacheCapacity: this.#cache?.capacity ?? 0,
      stream: s,
      tilesPerSecond: s.uploaded / elapsedS,
      meanRequestToVisibleMs:
        s.visibleSamples > 0 ? s.totalRequestToVisibleMs / s.visibleSamples : 0,
      lastEncodeCpuMs: this.#lastEncodeCpuMs,
    };
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    try {
      this.#device = device;
      this.#ring = ring;
      this.#rootLevel = maxTerrainLevelForCircumference(ring.circumferenceM);
      this.#ringKey = this.#explicitRingKey ?? computeRingKey(ring);
      this.#startTimeMs = performance.now();

      const cfg = this.#resolveCacheConfig(device, this.#quality);
      const cache = new GpuTileCache(
        device,
        cfg,
        this.#opts.materials ?? DEFAULT_TERRAIN_MATERIALS,
        this.#suppressFlatWaterBeforeM > 0,
      );
      this.#cache = cache;
      this.#tileSource = this.#createTileSource(cache);
      this.#sampler = device.createSampler({
        label: 'terrain linear',
        addressModeU: 'clamp-to-edge',
        addressModeV: 'clamp-to-edge',
        magFilter: 'linear',
        minFilter: 'linear',
      });

      // Build shared 65 x 65 grid + skirt buffers once.
      const bufVertexCopyDst =
        typeof GPUBufferUsage !== 'undefined'
          ? GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST
          : 0x0020 | 0x0008;
      const bufIndexCopyDst =
        typeof GPUBufferUsage !== 'undefined'
          ? GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST
          : 0x0010 | 0x0008;
      const bufStorageCopyDst =
        typeof GPUBufferUsage !== 'undefined'
          ? GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
          : 0x0080 | 0x0008;
      const bufUniformCopyDst =
        typeof GPUBufferUsage !== 'undefined'
          ? GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
          : 0x0040 | 0x0008;
      const stageVertex = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.VERTEX : 0x1;
      const stageFragment = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.FRAGMENT : 0x2;
      const stageVertFrag = stageVertex | stageFragment;

      const mesh = buildTerrainGridMesh(TILE_QUADS);
      this.#indexCount = mesh.indexCount;
      this.#vertexBuffer = device.createBuffer({
        label: 'terrain grid vertices',
        size: mesh.vertices.byteLength,
        usage: bufVertexCopyDst,
      });
      device.queue.writeBuffer(this.#vertexBuffer, 0, mesh.vertices);

      // Pad index buffer byte lengths to a multiple of 4 for WebGPU.
      const idxBytes = Math.ceil(mesh.indices.byteLength / 4) * 4;
      this.#indexBuffer = device.createBuffer({
        label: 'terrain grid indices',
        size: idxBytes,
        usage: bufIndexCopyDst,
      });
      device.queue.writeBuffer(this.#indexBuffer, 0, mesh.indices);

      const coarseIndices = buildTerrainCoarseIndices(TILE_QUADS, 2);
      this.#coarseIndexCount = coarseIndices.length;
      const coarseIdxBytes = Math.ceil(coarseIndices.byteLength / 4) * 4;
      this.#coarseIndexBuffer = device.createBuffer({
        label: 'terrain coarse grid indices',
        size: coarseIdxBytes,
        usage: bufIndexCopyDst,
      });
      device.queue.writeBuffer(this.#coarseIndexBuffer, 0, coarseIndices);

      this.#instanceBuffer = device.createBuffer({
        label: 'terrain tile instances',
        size: MAX_DRAW_TILES * TILE_INSTANCE_BYTES,
        usage: bufStorageCopyDst,
      });

      this.#paramsBuffer = device.createBuffer({
        label: 'terrain params',
        size: TERRAIN_PARAMS_BYTES,
        usage: bufUniformCopyDst,
      });
      this.#digCutoutBuffer = device.createBuffer({
        label: 'terrain dig cutouts',
        size: DIG_CUTOUT_BUFFER_BYTES,
        usage: bufUniformCopyDst,
      });
      this.#digCutoutU32.fill(0, 0, DIG_CUTOUT_HEADER_FLOATS);
      this.#lastDigCutoutU32.fill(0);
      this.#digCutoutActiveCount = 0;
      this.#digCutoutUploadedCount = 0;
      this.#hasUploadedDigCutout = true;
      device.queue.writeBuffer(
        this.#digCutoutBuffer,
        0,
        this.#digCutoutBufData,
        0,
        DIG_CUTOUT_HEADER_FLOATS * 4,
      );
      this.#hasUploadedParams = false;
      this.#lastParamsUploadedBytes = 0;
      this.#uploadParams(ring);

      this.#bindGroupLayout = device.createBindGroupLayout({
        label: 'terrain',
        entries: [
          {
            binding: 0,
            visibility: stageVertFrag,
            buffer: { type: 'uniform' },
          },
          {
            binding: 1,
            visibility: stageVertFrag,
            buffer: { type: 'uniform' },
          },
          {
            binding: 2,
            visibility: stageVertex,
            buffer: { type: 'read-only-storage' },
          },
          {
            binding: 3,
            visibility: stageVertex,
            texture: { sampleType: 'unfilterable-float', viewDimension: '2d-array' },
          },
          {
            binding: 4,
            visibility: stageFragment,
            texture: { sampleType: 'float', viewDimension: '2d-array' },
          },
          {
            binding: 5,
            visibility: stageFragment,
            texture: { sampleType: 'float', viewDimension: '2d-array' },
          },
          {
            binding: 6,
            visibility: stageFragment,
            sampler: { type: 'filtering' },
          },
          {
            binding: 7,
            visibility: stageFragment,
            buffer: { type: 'uniform' },
          },
        ],
      });

      const prevShadows = this.#shadows;
      const shadows = ShadowResources.acquire(device);
      this.#shadows = shadows;
      prevShadows?.release();
      this.#surfaces?.destroy();
      const surfaceOpts: SurfaceLibraryOptions = {
        ...this.#opts.surfaceOptions,
        quality: this.#quality,
        enabled: this.#surfacesEnabled,
        ...(this.#surfaceProvince !== undefined ? { province: this.#surfaceProvince } : {}),
      };
      const surfaces = createSurfaceLibrary(device, surfaceOpts);
      this.#surfaces = surfaces;
      this.#surfaceStreamTier = null;
      const prevAmbient = this.#ambient;
      const ambient = AmbientResources.acquire(device);
      this.#ambient = ambient;
      prevAmbient?.release();
      const pipelineLayout = device.createPipelineLayout({
        bindGroupLayouts: [
          this.#bindGroupLayout,
          shadows.layout,
          ambient.layout,
          surfaces.bindGroupLayout,
        ],
      });
      const primitiveState = TERRAIN_PRIMITIVE_STATE;

      const compileTerrainPipelines = async (shaderF16: boolean) => {
        const mod = device.createShaderModule({
          label: 'terrain',
          code: shaderF16 ? TERRAIN_SHADER_F16_WGSL : TERRAIN_SHADER_WGSL,
        });
        const vState: GPUVertexState = {
          module: mod,
          entryPoint: 'vs',
          buffers: [
            {
              arrayStride: GRID_VERTEX_STRIDE_BYTES,
              attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x4' }],
            },
          ],
        };
        const preVState: GPUVertexState = { ...vState, entryPoint: 'vsPrepass' };
        const preFarVState: GPUVertexState = { ...vState, entryPoint: 'vsPrepassFar' };
        const pipes = await Promise.all([
          device.createRenderPipelineAsync({
            label: 'terrain',
            layout: pipelineLayout,
            vertex: vState,
            fragment: {
              module: mod,
              entryPoint: 'fsM1',
              targets: TERRAIN_COLOR_TARGETS,
            },
            primitive: primitiveState,
            depthStencil: TERRAIN_DEPTH_GREATER,
          }),
          device.createRenderPipelineAsync({
            label: 'terrain.equal',
            layout: pipelineLayout,
            vertex: vState,
            fragment: {
              module: mod,
              entryPoint: 'fsM1',
              targets: TERRAIN_COLOR_TARGETS,
            },
            primitive: primitiveState,
            depthStencil: TERRAIN_DEPTH_EQUAL,
          }),
          device.createRenderPipelineAsync({
            label: 'terrain.surfaces',
            layout: pipelineLayout,
            vertex: vState,
            fragment: {
              module: mod,
              entryPoint: 'fs',
              targets: TERRAIN_COLOR_TARGETS,
            },
            primitive: primitiveState,
            depthStencil: TERRAIN_DEPTH_GREATER,
          }),
          device.createRenderPipelineAsync({
            label: 'terrain.surfaces.equal',
            layout: pipelineLayout,
            vertex: vState,
            fragment: {
              module: mod,
              entryPoint: 'fs',
              targets: TERRAIN_COLOR_TARGETS,
            },
            primitive: primitiveState,
            depthStencil: TERRAIN_DEPTH_EQUAL,
          }),
          device.createRenderPipelineAsync({
            label: 'terrain.surfaces.far',
            layout: pipelineLayout,
            vertex: vState,
            fragment: {
              module: mod,
              entryPoint: 'fsSurfacesFar',
              targets: TERRAIN_COLOR_TARGETS,
            },
            primitive: primitiveState,
            depthStencil: TERRAIN_DEPTH_GREATER,
          }),
          device.createRenderPipelineAsync({
            label: 'terrain.surfaces.far.equal',
            layout: pipelineLayout,
            vertex: vState,
            fragment: {
              module: mod,
              entryPoint: 'fsSurfacesFar',
              targets: TERRAIN_COLOR_TARGETS,
            },
            primitive: primitiveState,
            depthStencil: TERRAIN_DEPTH_EQUAL,
          }),
          device.createRenderPipelineAsync({
            label: 'terrain.prepass',
            layout: pipelineLayout,
            vertex: preVState,
            fragment: {
              module: mod,
              entryPoint: 'fsPrepass',
              targets: TERRAIN_PREPASS_TARGETS,
            },
            primitive: primitiveState,
            depthStencil: TERRAIN_DEPTH_GREATER,
          }),
          device.createRenderPipelineAsync({
            label: 'terrain.prepass.far',
            layout: pipelineLayout,
            vertex: preFarVState,
            fragment: {
              module: mod,
              entryPoint: 'fsPrepassFar',
              targets: TERRAIN_PREPASS_TARGETS,
            },
            primitive: primitiveState,
            depthStencil: TERRAIN_DEPTH_GREATER,
          }),
        ]);
        return { mod, vState, preVState, preFarVState, pipes };
      };

      const rimInitPromise = this.#rimEdge.init(device);
      rimInitPromise.catch(() => {});
      const requestedF16 = Boolean(device.features?.has('shader-f16'));
      let useF16 = requestedF16;
      let compiled: Awaited<ReturnType<typeof compileTerrainPipelines>>;
      if (requestedF16) {
        try {
          compiled = await compileTerrainPipelines(true);
        } catch {
          useF16 = false;
          compiled = await compileTerrainPipelines(false);
        }
      } else {
        compiled = await compileTerrainPipelines(false);
      }
      await rimInitPromise;
      if (token !== this.#initToken) return;
      const {
        mod: module,
        vState: vertexState,
        preVState: prepassVertexState,
        preFarVState: prepassFarVertexState,
        pipes: [
          pipeline,
          pipelineEqual,
          pipelineSurfaces,
          pipelineSurfacesEqual,
          pipelineSurfacesFar,
          pipelineSurfacesFarEqual,
          prepassPipeline,
          prepassFarPipeline,
        ],
      } = compiled;
      this.#useShaderF16 = useF16;
      this.#shaderModule = module;
      this.#pipelineLayout = pipelineLayout;
      this.#vertexState = vertexState;
      this.#prepassVertexState = prepassVertexState;
      this.#prepassFarVertexState = prepassFarVertexState;
      this.#pipeline = pipeline;
      this.#pipelineEqual = pipelineEqual;
      this.#pipelineSurfaces = pipelineSurfaces;
      this.#pipelineSurfacesEqual = pipelineSurfacesEqual;
      this.#pipelineSurfacesFar = pipelineSurfacesFar;
      this.#pipelineSurfacesFarEqual = pipelineSurfacesFarEqual;
      this.#prepassPipeline = prepassPipeline;
      this.#prepassFarPipeline = prepassFarPipeline;
      this.#specM1.clear();
      this.#specM1Pending.clear();
      this.#specSurf.clear();
      this.#specSurfPending.clear();
      this.#specSurfFar.clear();
      this.#specSurfFarPending.clear();
      this.#specPrepass.clear();
      this.#specPrepassPending.clear();
      this.#specPrepassFar.clear();
      this.#specPrepassFarPending.clear();
      this.#pendingSpecPromises.clear();
      if (this.#materialClipmapEnabled) await this.#initClipmap(token);
    } catch (err) {
      if (token === this.#initToken) this.destroy();
      throw err;
    }
  }

  setRing(ring: RingSpec, ringKey?: RingKey): void {
    this.#ring = ring;
    this.#rootLevel = maxTerrainLevelForCircumference(ring.circumferenceM);
    if (ringKey !== undefined) this.#explicitRingKey = ringKey;
    const nextKey = this.#explicitRingKey ?? computeRingKey(ring);
    if (nextKey !== this.#ringKey) {
      this.#ringKey = nextKey;
      this.#streamer.reset();
      this.#resetVelocity();
      this.#cache?.clear();
      this.#digCutouts.length = 0;
      this.#digCutoutActiveCount = 0;
      this.#clipmap?.invalidateAll();
    }
    this.#uploadParams(ring);
  }

  prepass(ctx: FrameContext, pass: GPURenderPassEncoder): void {
    const device = this.#device;
    const prepassPipeline = this.#prepassPipeline;
    const cache = this.#cache;
    const instanceBuffer = this.#instanceBuffer;
    const vertexBuffer = this.#vertexBuffer;
    const indexBuffer = this.#indexBuffer;
    if (
      !pass ||
      !ctx?.encoder ||
      !ctx?.ring ||
      !ctx?.view ||
      !ctx?.origin ||
      !ctx?.frameUniforms ||
      !device ||
      !prepassPipeline ||
      !cache ||
      !instanceBuffer ||
      !vertexBuffer ||
      !indexBuffer
    ) {
      return;
    }
    const t0 = performance.now();
    const hasDraws = this.#prepareDraws(ctx, device, cache, instanceBuffer, t0);
    const seq = (ctx as HifiFrameContext).frameSeq;
    this.#preparedFrameSeq = seq !== undefined ? seq : -2;
    if (hasDraws) {
      const hasCutout = (this.#paramsData[10] ?? 0) > 0;
      const hasDigCutout = this.#digCutoutActiveCount > 0;
      const preFlags =
        (this.#bucketMetaFlags[BUCKET_PRE_NEAR_FLAT] ?? 0) |
        (this.#bucketMetaFlags[BUCKET_PRE_NEAR_STEEP] ?? 0) |
        (this.#bucketMetaFlags[BUCKET_RING_NEAR_FLAT] ?? 0) |
        (this.#bucketMetaFlags[BUCKET_RING_NEAR_STEEP] ?? 0);
      const preWater = (preFlags & TILE_LAYER_FLAG_WATER) !== 0;
      const preVertSup = this.#suppressFlatWaterBeforeM > 0 && preWater;
      // Prepass normals serve only half-res 1.5-4 m GTAO and < 45 m contact-shadow bias (SSR skips
      // terrain via flagByte <= 2/255, and TerrainPass.fs computes its own full-res surface normals).
      // Keeping TER_SURFACES_ACTIVE=0 in prepass skips materialTex, 2-3x surfaceNormalTex fetches,
      // and dpdx/dpdy(detailCoord) in fsPrepass (-0.35..-0.46 ms on Retina, #4722).
      const prepassKey =
        (hasCutout ? 2 : 0) |
        (preWater ? 32 : 0) |
        (preVertSup ? 64 : 0) |
        (hasDigCutout ? 128 : 0);
      const activePrepass = this.#resolveSpecializedPipeline(
        this.#specPrepass,
        this.#specPrepassPending,
        prepassKey,
        prepassPipeline,
        'terrain.prepass',
        'fsPrepass',
        TERRAIN_PREPASS_TARGETS,
        this.#prepassVertexState,
        TERRAIN_DEPTH_GREATER,
        buildPrepassSpecConstants,
        buildPrepassVertSpecConstants,
      );
      const hasFarPre =
        this.#preparedFineCount +
          this.#preparedCoarseCount -
          this.#preparedPreNearFineCount -
          this.#preparedPreNearCoarseCount >
        0;
      const farFallback = this.#prepassFarPipeline ?? activePrepass;
      let preFarFlags = 0;
      if (hasFarPre) {
        for (let b = BUCKET_MID_FLAT; b < BUCKET_COUNT; b++) {
          preFarFlags |= this.#bucketMetaFlags[b] ?? 0;
        }
      }
      const preFarWater = (preFarFlags & TILE_LAYER_FLAG_WATER) !== 0;
      const preFarVertSup = this.#suppressFlatWaterBeforeM > 0 && preFarWater;
      const prepassFarKey =
        (hasCutout ? 1 : 0) |
        (preFarWater ? 2 : 0) |
        (preFarVertSup ? 4 : 0) |
        (hasDigCutout ? 8 : 0);
      const activePrepassFar = hasFarPre
        ? this.#resolveSpecializedPipeline(
            this.#specPrepassFar,
            this.#specPrepassFarPending,
            prepassFarKey,
            farFallback,
            'terrain.prepass.far',
            'fsPrepassFar',
            TERRAIN_PREPASS_TARGETS,
            this.#prepassFarVertexState,
            TERRAIN_DEPTH_GREATER,
            buildPrepassFarSpecConstants,
            buildPrepassFarVertSpecConstants,
          )
        : farFallback;
      this.#drawGeometry(pass, activePrepass, vertexBuffer, indexBuffer, true, activePrepassFar);
      this.#rimEdge.draw(pass, 'prepass');
    }
    this.#lastEncodeCpuMs = performance.now() - t0;
  }

  encode(ctx: FrameContext): void {
    const device = this.#device;
    const pipeline = this.#pipeline;
    const cache = this.#cache;
    const instanceBuffer = this.#instanceBuffer;
    const vertexBuffer = this.#vertexBuffer;
    const indexBuffer = this.#indexBuffer;
    if (
      !ctx?.encoder ||
      !ctx?.colorView ||
      !ctx?.depthView ||
      !ctx?.ring ||
      !ctx?.view ||
      !ctx?.origin ||
      !ctx?.frameUniforms ||
      !device ||
      !pipeline ||
      !cache ||
      !instanceBuffer ||
      !vertexBuffer ||
      !indexBuffer
    ) {
      return;
    }

    const hifiCtx = ctx as HifiFrameContext;
    const seq = hifiCtx.frameSeq;
    const reusedPrepass =
      (seq !== undefined && this.#preparedFrameSeq === seq) ||
      (seq === undefined && this.#preparedFrameSeq === -2);
    this.#preparedFrameSeq = -1;

    const t0 = performance.now();
    const hasDraws = reusedPrepass
      ? this.#preparedFineCount + this.#preparedCoarseCount > 0
      : this.#prepareDraws(ctx, device, cache, instanceBuffer, t0);
    if (!hasDraws) {
      if (!reusedPrepass) this.#lastEncodeCpuMs = performance.now() - t0;
      return;
    }

    const useEqual = !!hifiCtx.prepassRan && this.#pipelineEqual !== null;
    const depthState = useEqual ? TERRAIN_DEPTH_EQUAL : TERRAIN_DEPTH_GREATER;
    const hasAo = (this.#ambient?.gtaoStrength ?? 0) > 0;
    const hasDetail = this.#detailEnabled;
    const hasSuppress = this.#suppressFlatWaterBeforeM > 0;
    const hasCutout = (this.#paramsData[10] ?? 0) > 0;
    const hasDigCutout = this.#digCutoutActiveCount > 0;
    const prov = this.#surfaces?.province;
    const hasStrata = prov ? prov.strataStepM > 0 && prov.strataStrength > 0 : true;
    const hasCanopy = prov ? (prov.canopyStrength ?? 0) > 0.001 : true;
    // Lean 2-slot sampler across terrain color buckets halves VGPR pressure on Apple Metal 3 (#4722).
    const max2 = true;

    let activePipeline: GPURenderPipeline;
    let useBucketPipes = false;
    const clip = this.#materialClipmapEnabled && this.#clipmap?.ready ? this.#clipmap : null;
    if (clip && this.#surfaces && this.#sampler) {
      clip.updateAndEncode(ctx, cache, this.#ringKey, this.#surfaces, this.#paramsData, this.#seasonLook, this.#surfacesEnabled, hasSuppress, this.#sampler, this.#camPos);
      const r = clip.resolveBuckets({ useEqual, surfacesEnabled: this.#surfacesEnabled, detailEnabled: hasDetail, hasAo, hasSuppress, hasStrata, hasCanopy, hasCutout, hasDigCutout, fineCounts: this.#fineBucketCounts, coarseCounts: this.#coarseBucketCounts, bucketMetaFlags: this.#bucketMetaFlags, colorBucketPipes: this.#colorBucketPipes, waterFlag: TILE_LAYER_FLAG_WATER, snowFlag: TILE_BAND_FLAG_SNOW, wetFlag: TILE_LAYER_FLAG_WET, canopyFlag: TILE_LAYER_FLAG_CANOPY, rimFlag: TILE_BAND_FLAG_RIM_EDGE });
      activePipeline = r.activePipeline;
      useBucketPipes = r.useBucketPipes;
    } else if (this.#surfacesEnabled) {
      useBucketPipes = true;
      const surfFallback = useEqual
        ? (this.#pipelineSurfacesEqual ?? (this.#pipelineEqual as GPURenderPipeline))
        : (this.#pipelineSurfaces ?? pipeline);
      const farFallback = useEqual
        ? (this.#pipelineSurfacesFarEqual ?? surfFallback)
        : (this.#pipelineSurfacesFar ?? surfFallback);
      const fineCounts = this.#fineBucketCounts;
      const coarseCounts = this.#coarseBucketCounts;
      const flagsArr = this.#bucketMetaFlags;
      const bucketPipes = this.#colorBucketPipes;
      const equalSurfBit = useEqual ? 2048 : 0;
      const equalFarBit = useEqual ? 64 : 0;
      const strataBit = hasStrata ? 4 : 0;
      const canopyBit = hasCanopy ? 8 : 0;
      const max2Bit = max2 ? 512 : 0;
      const cutoutSurfBit = hasCutout ? 1024 : 0;
      const digCutoutSurfBit = hasDigCutout ? 8192 : 0;
      const farStrataBit = hasStrata ? 2 : 0;
      const farCutoutBit = hasCutout ? 32 : 0;
      const farDigCutoutBit = hasDigCutout ? 256 : 0;

      const nearFlatActive =
        (fineCounts[BUCKET_PRE_NEAR_FLAT] ?? 0) + (coarseCounts[BUCKET_PRE_NEAR_FLAT] ?? 0) > 0;
      const nearSteepActive =
        (fineCounts[BUCKET_PRE_NEAR_STEEP] ?? 0) + (coarseCounts[BUCKET_PRE_NEAR_STEEP] ?? 0) > 0;
      const flatNearFlags = flagsArr[BUCKET_PRE_NEAR_FLAT] ?? 0;
      const steepNearFlags = flagsArr[BUCKET_PRE_NEAR_STEEP] ?? 0;
      const nearFlags = flatNearFlags | steepNearFlags;
      const nearSup = hasSuppress && (nearFlags & TILE_LAYER_FLAG_WATER) !== 0;
      const nearSnow = (nearFlags & TILE_BAND_FLAG_SNOW) !== 0;
      const nearWet = (nearFlags & TILE_LAYER_FLAG_WET) !== 0;
      const nearCanopy = hasCanopy && (nearFlags & TILE_LAYER_FLAG_CANOPY) !== 0;
      const nearBaseKey =
        (hasAo ? 1 : 0) |
        (nearSup ? 2 : 0) |
        strataBit |
        (nearCanopy ? canopyBit : 0) |
        (nearSnow ? 16 : 0) |
        (nearWet ? 32 : 0) |
        256 | // TER_HAS_FINE (< 164 m 3D)
        32768 | // TER_HAS_NEAR_SHADOW (< 164 m 3D; ring/mid >= 164 m use shadowAtFar)
        max2Bit |
        cutoutSurfBit |
        digCutoutSurfBit |
        equalSurfBit;
      const flatNearWaterBit = (flatNearFlags & TILE_LAYER_FLAG_WATER) !== 0 ? 4096 : 0;
      const steepNearWaterBit = (steepNearFlags & TILE_LAYER_FLAG_WATER) !== 0 ? 4096 : 0;
      const nearFlatRim = (flatNearFlags & TILE_BAND_FLAG_RIM_EDGE) !== 0 ? 16384 : 0;
      const nearSteepRim = (steepNearFlags & TILE_BAND_FLAG_RIM_EDGE) !== 0 ? 16384 : 0;
      const nearFlatPipe = nearFlatActive
        ? this.#resolveSpecializedPipeline(
            this.#specSurf,
            this.#specSurfPending,
            nearBaseKey | flatNearWaterBit | nearFlatRim,
            surfFallback,
            useEqual ? 'terrain.surfaces.equal' : 'terrain.surfaces',
            'fs',
            TERRAIN_COLOR_TARGETS,
            this.#vertexState,
            depthState,
            buildSurfSpecConstants,
            buildSurfVertSpecConstants,
          )
        : surfFallback;
      const nearSteepPipe = nearSteepActive
        ? this.#resolveSpecializedPipeline(
            this.#specSurf,
            this.#specSurfPending,
            nearBaseKey | 64 | 128 | steepNearWaterBit | nearSteepRim, // TER_HAS_TRIPLANAR | TER_HAS_GEOLOGY
            surfFallback,
            useEqual ? 'terrain.surfaces.equal' : 'terrain.surfaces',
            'fs',
            TERRAIN_COLOR_TARGETS,
            this.#vertexState,
            depthState,
            buildSurfSpecConstants,
            buildSurfVertSpecConstants,
          )
        : surfFallback;
      bucketPipes[BUCKET_PRE_NEAR_FLAT] = nearFlatPipe;
      bucketPipes[BUCKET_PRE_NEAR_STEEP] = nearSteepPipe;

      const ringNearFlatActive =
        (fineCounts[BUCKET_RING_NEAR_FLAT] ?? 0) + (coarseCounts[BUCKET_RING_NEAR_FLAT] ?? 0) > 0;
      const ringNearSteepActive =
        (fineCounts[BUCKET_RING_NEAR_STEEP] ?? 0) + (coarseCounts[BUCKET_RING_NEAR_STEEP] ?? 0) > 0;
      if (ringNearFlatActive || ringNearSteepActive) {
        const ringFlatFlags = flagsArr[BUCKET_RING_NEAR_FLAT] ?? 0;
        const ringSteepFlags = flagsArr[BUCKET_RING_NEAR_STEEP] ?? 0;
        const ringFlags = ringFlatFlags | ringSteepFlags;
        const ringSup = hasSuppress && (ringFlags & TILE_LAYER_FLAG_WATER) !== 0;
        const ringSnow = (ringFlags & TILE_BAND_FLAG_SNOW) !== 0;
        const ringWet = (ringFlags & TILE_LAYER_FLAG_WET) !== 0;
        const ringCanopy = hasCanopy && (ringFlags & TILE_LAYER_FLAG_CANOPY) !== 0;
        // [164, 228) m 3D: AO stays active, while fine (<= 160 m), triplanar (<= 160 m), and
        // close patch noise (<= 145 m) have all faded strictly to 0 (#4722).
        const ringBaseKey =
          (hasAo ? 1 : 0) |
          (ringSup ? 2 : 0) |
          strataBit |
          (ringCanopy ? canopyBit : 0) |
          (ringSnow ? 16 : 0) |
          (ringWet ? 32 : 0) |
          max2Bit |
          cutoutSurfBit |
          digCutoutSurfBit |
          equalSurfBit;
        const ringFlatWaterBit = (ringFlatFlags & TILE_LAYER_FLAG_WATER) !== 0 ? 4096 : 0;
        const ringSteepWaterBit = (ringSteepFlags & TILE_LAYER_FLAG_WATER) !== 0 ? 4096 : 0;
        const ringFlatRim = (ringFlatFlags & TILE_BAND_FLAG_RIM_EDGE) !== 0 ? 16384 : 0;
        const ringSteepRim = (ringSteepFlags & TILE_BAND_FLAG_RIM_EDGE) !== 0 ? 16384 : 0;
        bucketPipes[BUCKET_RING_NEAR_FLAT] = ringNearFlatActive
          ? this.#resolveSpecializedPipeline(
              this.#specSurf,
              this.#specSurfPending,
              ringBaseKey | ringFlatWaterBit | ringFlatRim,
              surfFallback,
              useEqual ? 'terrain.surfaces.ring.equal' : 'terrain.surfaces.ring',
              'fs',
              TERRAIN_COLOR_TARGETS,
              this.#vertexState,
              depthState,
              buildSurfSpecConstants,
              buildSurfVertSpecConstants,
            )
          : surfFallback;
        bucketPipes[BUCKET_RING_NEAR_STEEP] = ringNearSteepActive
          ? this.#resolveSpecializedPipeline(
              this.#specSurf,
              this.#specSurfPending,
              ringBaseKey | 128 | ringSteepWaterBit | ringSteepRim, // TER_HAS_GEOLOGY
              surfFallback,
              useEqual ? 'terrain.surfaces.ring.equal' : 'terrain.surfaces.ring',
              'fs',
              TERRAIN_COLOR_TARGETS,
              this.#vertexState,
              depthState,
              buildSurfSpecConstants,
              buildSurfVertSpecConstants,
            )
          : surfFallback;
      } else {
        bucketPipes[BUCKET_RING_NEAR_FLAT] = surfFallback;
        bucketPipes[BUCKET_RING_NEAR_STEEP] = surfFallback;
      }

      const midFlatActive =
        (fineCounts[BUCKET_MID_FLAT] ?? 0) + (coarseCounts[BUCKET_MID_FLAT] ?? 0) > 0;
      const midSteepActive =
        (fineCounts[BUCKET_MID_STEEP] ?? 0) + (coarseCounts[BUCKET_MID_STEEP] ?? 0) > 0;
      if (midFlatActive || midSteepActive) {
        const midFlatFlags = flagsArr[BUCKET_MID_FLAT] ?? 0;
        const midSteepFlags = flagsArr[BUCKET_MID_STEEP] ?? 0;
        const midFlags = midFlatFlags | midSteepFlags;
        const midSup = hasSuppress && (midFlags & TILE_LAYER_FLAG_WATER) !== 0;
        const midSnow = (midFlags & TILE_BAND_FLAG_SNOW) !== 0;
        const midWet = (midFlags & TILE_LAYER_FLAG_WET) !== 0;
        const midCanopy = hasCanopy && (midFlags & TILE_LAYER_FLAG_CANOPY) !== 0;
        // TER_HAS_AO=0, TER_HAS_FINE=0, TER_HAS_TRIPLANAR=0 beyond 228 m 3D
        const midBaseKey =
          (midSup ? 2 : 0) |
          strataBit |
          (midCanopy ? canopyBit : 0) |
          (midSnow ? 16 : 0) |
          (midWet ? 32 : 0) |
          max2Bit |
          cutoutSurfBit |
          digCutoutSurfBit |
          equalSurfBit;
        const midFlatWaterBit = (midFlatFlags & TILE_LAYER_FLAG_WATER) !== 0 ? 4096 : 0;
        const midSteepWaterBit = (midSteepFlags & TILE_LAYER_FLAG_WATER) !== 0 ? 4096 : 0;
        const midFlatRim = (midFlatFlags & TILE_BAND_FLAG_RIM_EDGE) !== 0 ? 16384 : 0;
        const midSteepRim = (midSteepFlags & TILE_BAND_FLAG_RIM_EDGE) !== 0 ? 16384 : 0;
        bucketPipes[BUCKET_MID_FLAT] = midFlatActive
          ? this.#resolveSpecializedPipeline(
              this.#specSurf,
              this.#specSurfPending,
              midBaseKey | midFlatWaterBit | midFlatRim,
              surfFallback,
              useEqual ? 'terrain.surfaces.mid.equal' : 'terrain.surfaces.mid',
              'fs',
              TERRAIN_COLOR_TARGETS,
              this.#vertexState,
              depthState,
              buildSurfSpecConstants,
              buildSurfVertSpecConstants,
            )
          : surfFallback;
        bucketPipes[BUCKET_MID_STEEP] = midSteepActive
          ? this.#resolveSpecializedPipeline(
              this.#specSurf,
              this.#specSurfPending,
              midBaseKey | 128 | midSteepWaterBit | midSteepRim, // TER_HAS_GEOLOGY
              surfFallback,
              useEqual ? 'terrain.surfaces.mid.equal' : 'terrain.surfaces.mid',
              'fs',
              TERRAIN_COLOR_TARGETS,
              this.#vertexState,
              depthState,
              buildSurfSpecConstants,
              buildSurfVertSpecConstants,
            )
          : surfFallback;
      } else {
        bucketPipes[BUCKET_MID_FLAT] = surfFallback;
        bucketPipes[BUCKET_MID_STEEP] = surfFallback;
      }

      const farFlatActive =
        (fineCounts[BUCKET_FAR_FLAT] ?? 0) + (coarseCounts[BUCKET_FAR_FLAT] ?? 0) > 0;
      const farSteepActive =
        (fineCounts[BUCKET_FAR_STEEP] ?? 0) + (coarseCounts[BUCKET_FAR_STEEP] ?? 0) > 0;
      if (farFlatActive || farSteepActive) {
        const farFlatFlags = flagsArr[BUCKET_FAR_FLAT] ?? 0;
        const farSteepFlags = flagsArr[BUCKET_FAR_STEEP] ?? 0;
        const farFlags = farFlatFlags | farSteepFlags;
        const farSup = hasSuppress && (farFlags & TILE_LAYER_FLAG_WATER) !== 0;
        const farSnow = (farFlags & TILE_BAND_FLAG_SNOW) !== 0;
        const farWet = (farFlags & TILE_LAYER_FLAG_WET) !== 0;
        const farCanopy = hasCanopy && (farFlags & TILE_LAYER_FLAG_CANOPY) !== 0;
        const farBaseKey =
          (farSup ? 1 : 0) |
          farStrataBit |
          (farCanopy ? 4 : 0) |
          (farSnow ? 8 : 0) |
          farCutoutBit |
          farDigCutoutBit |
          (farWet ? 512 : 0) |
          equalFarBit;
        const farFlatWaterBit = (farFlatFlags & TILE_LAYER_FLAG_WATER) !== 0 ? 128 : 0;
        const farSteepWaterBit = (farSteepFlags & TILE_LAYER_FLAG_WATER) !== 0 ? 128 : 0;
        const farFlatRim = (farFlatFlags & TILE_BAND_FLAG_RIM_EDGE) !== 0 ? 1024 : 0;
        const farSteepRim = (farSteepFlags & TILE_BAND_FLAG_RIM_EDGE) !== 0 ? 1024 : 0;
        bucketPipes[BUCKET_FAR_FLAT] = farFlatActive
          ? this.#resolveSpecializedPipeline(
              this.#specSurfFar,
              this.#specSurfFarPending,
              farBaseKey | farFlatWaterBit | farFlatRim,
              farFallback,
              useEqual ? 'terrain.surfaces.far.equal' : 'terrain.surfaces.far',
              'fsSurfacesFar',
              TERRAIN_COLOR_TARGETS,
              this.#vertexState,
              depthState,
              buildSurfFarSpecConstants,
              buildSurfFarVertSpecConstants,
            )
          : farFallback;
        bucketPipes[BUCKET_FAR_STEEP] = farSteepActive
          ? this.#resolveSpecializedPipeline(
              this.#specSurfFar,
              this.#specSurfFarPending,
              farBaseKey | 16 | farSteepWaterBit | farSteepRim, // TER_HAS_GEOLOGY
              farFallback,
              useEqual ? 'terrain.surfaces.far.equal' : 'terrain.surfaces.far',
              'fsSurfacesFar',
              TERRAIN_COLOR_TARGETS,
              this.#vertexState,
              depthState,
              buildSurfFarSpecConstants,
              buildSurfFarVertSpecConstants,
            )
          : farFallback;
      } else {
        bucketPipes[BUCKET_FAR_FLAT] = farFallback;
        bucketPipes[BUCKET_FAR_STEEP] = farFallback;
      }

      activePipeline = nearFlatPipe;
    } else {
      const m1Fallback = useEqual ? (this.#pipelineEqual as GPURenderPipeline) : pipeline;
      let allFlags = 0;
      for (let b = 0; b < BUCKET_COUNT; b++) {
        allFlags |= this.#bucketMetaFlags[b] ?? 0;
      }
      const m1Water = (allFlags & TILE_LAYER_FLAG_WATER) !== 0;
      const m1Rim = (allFlags & TILE_BAND_FLAG_RIM_EDGE) !== 0;
      const m1Key =
        (hasAo ? 1 : 0) |
        (hasDetail ? 2 : 0) |
        (hasSuppress ? 4 : 0) |
        (hasCutout ? 8 : 0) |
        (useEqual ? 16 : 0) |
        (m1Water ? 32 : 0) |
        (hasDigCutout ? 64 : 0) |
        (m1Rim ? 128 : 0);
      activePipeline = this.#resolveSpecializedPipeline(
        this.#specM1,
        this.#specM1Pending,
        m1Key,
        m1Fallback,
        useEqual ? 'terrain.equal' : 'terrain',
        'fsM1',
        TERRAIN_COLOR_TARGETS,
        this.#vertexState,
        depthState,
        buildM1SpecConstants,
        buildM1VertSpecConstants,
      );
    }
    this.#color.view = ctx.colorView;
    const desc = useEqual ? this.#passDescEqual : this.#passDesc;
    if (useEqual) {
      this.#depthReadOnly.view = ctx.depthView;
    } else {
      this.#depth.view = ctx.depthView;
    }
    const targets = (ctx as HifiFrameContext).targets;
    try {
      const pass = ctx.encoder.beginRenderPass(desc);
      try {
        applySharedColorViewport(
          pass,
          targets?.internalWidth,
          targets?.internalHeight,
          ctx.width,
          ctx.height,
        );
        this.#drawGeometry(
          pass,
          activePipeline,
          vertexBuffer,
          indexBuffer,
          false,
          null,
          useBucketPipes ? this.#colorBucketPipes : null,
          clip?.sampleBindGroup ?? null,
        );
        this.#rimEdge.draw(pass, useEqual ? 'color-equal' : 'color');
      } finally {
        pass.end();
      }
    } finally {
      const none = undefined as unknown as GPUTextureView;
      this.#color.view = none;
      this.#depth.view = none;
      this.#depthReadOnly.view = none;
    }

    const elapsed = performance.now() - t0;
    this.#lastEncodeCpuMs = reusedPrepass ? this.#lastEncodeCpuMs + elapsed : elapsed;
  }

  #drawGeometry(
    pass: GPURenderPassEncoder,
    pipeline: GPURenderPipeline,
    vertexBuffer: GPUBuffer,
    indexBuffer: GPUBuffer,
    isPrepass = false,
    prepassFarPipeline: GPURenderPipeline | null = null,
    colorBucketPipes: (GPURenderPipeline | null)[] | null = null,
    clipSampleBindGroup: GPUBindGroup | null = null,
  ): void {
    const shadows = this.#shadows;
    const ambient = this.#ambient;
    const surfaces = this.#surfaces;
    if (!shadows || !ambient || !surfaces) return;
    shadows.flush();
    pass.setBindGroup(0, this.#bindGroup);
    pass.setBindGroup(1, shadows.bindGroup);
    // Prepass runs before AmbientPass and never samples ambientAt; bind the permanent fallback so
    // AmbientPass resizing/destroying history textures later in the same encoder never invalidates submit.
    pass.setBindGroup(
      AMBIENT_BIND_GROUP,
      isPrepass ? ambient.fallbackBindGroup : ambient.bindGroup,
    );
    pass.setBindGroup(3, !isPrepass && clipSampleBindGroup ? clipSampleBindGroup : surfaces.bindGroup);
    pass.setVertexBuffer(0, vertexBuffer);

    const fineCount = this.#preparedFineCount;
    const coarseCount = this.#preparedCoarseCount;

    if (!isPrepass) {
      if (!colorBucketPipes) {
        pass.setPipeline(pipeline);
        if (fineCount > 0) {
          pass.setIndexBuffer(indexBuffer, 'uint16');
          pass.drawIndexed(this.#indexCount, fineCount, 0, 0, 0);
        }
        if (coarseCount > 0 && this.#coarseIndexBuffer) {
          pass.setIndexBuffer(this.#coarseIndexBuffer, 'uint16');
          pass.drawIndexed(this.#coarseIndexCount, coarseCount, 0, 0, fineCount);
        }
        return;
      }

      let boundColor: GPURenderPipeline | null = null;
      const drawCoalesced = (counts: Uint16Array, idxCount: number, baseInst: number): void => {
        let off = baseInst;
        let b = 0;
        while (b < BUCKET_COUNT) {
          const cnt = counts[b] ?? 0;
          if (cnt === 0) {
            b++;
            continue;
          }
          const pipe = (colorBucketPipes[b] as GPURenderPipeline | null) ?? pipeline;
          let runCnt = cnt;
          let next = b + 1;
          while (next < BUCKET_COUNT) {
            const nextCnt = counts[next] ?? 0;
            if (
              nextCnt > 0 &&
              ((colorBucketPipes[next] as GPURenderPipeline | null) ?? pipeline) !== pipe
            ) {
              break;
            }
            runCnt += nextCnt;
            next++;
          }
          if (boundColor !== pipe) {
            pass.setPipeline(pipe);
            boundColor = pipe;
          }
          pass.drawIndexed(idxCount, runCnt, 0, 0, off);
          off += runCnt;
          b = next;
        }
      };

      if (fineCount > 0) {
        pass.setIndexBuffer(indexBuffer, 'uint16');
        drawCoalesced(this.#fineBucketCounts, this.#indexCount, 0);
      }
      if (coarseCount > 0 && this.#coarseIndexBuffer) {
        pass.setIndexBuffer(this.#coarseIndexBuffer, 'uint16');
        drawCoalesced(this.#coarseBucketCounts, this.#coarseIndexCount, fineCount);
      }
      return;
    }

    const farPipeline = prepassFarPipeline ?? this.#prepassFarPipeline ?? pipeline;
    const nearFine = this.#preparedPreNearFineCount;
    const farFine = fineCount - nearFine;
    const nearCoarse = this.#preparedPreNearCoarseCount;
    const farCoarse = coarseCount - nearCoarse;
    let boundPipeline: GPURenderPipeline | null = null;
    const bindPrepass = (next: GPURenderPipeline): void => {
      if (boundPipeline !== next) {
        pass.setPipeline(next);
        boundPipeline = next;
      }
    };

    if (fineCount > 0) {
      pass.setIndexBuffer(indexBuffer, 'uint16');
      if (nearFine > 0) {
        bindPrepass(pipeline);
        pass.drawIndexed(this.#indexCount, nearFine, 0, 0, 0);
      }
      if (farFine > 0) {
        bindPrepass(farPipeline);
        pass.drawIndexed(this.#indexCount, farFine, 0, 0, nearFine);
      }
    }
    if (coarseCount > 0 && this.#coarseIndexBuffer) {
      pass.setIndexBuffer(this.#coarseIndexBuffer, 'uint16');
      if (nearCoarse > 0) {
        bindPrepass(pipeline);
        pass.drawIndexed(this.#coarseIndexCount, nearCoarse, 0, 0, fineCount);
      }
      if (farCoarse > 0) {
        bindPrepass(farPipeline);
        pass.drawIndexed(this.#coarseIndexCount, farCoarse, 0, 0, fineCount + nearCoarse);
      }
    }
  }

  #prepareDraws(
    ctx: FrameContext,
    device: GPUDevice,
    cache: GpuTileCache,
    instanceBuffer: GPUBuffer,
    t0: number,
  ): boolean {
    this.#frame++;
    cache.flushRetired(ctx.encoder);
    this.#surfaces?.flushRetired();

    // React to quality changes without reallocating unless texture-array capacity changed.
    if (ctx.quality !== this.#quality) {
      this.#quality = ctx.quality;
      this.#paramsData[8] = detailLevelFor(ctx.quality, this.#detailEnabled);
      this.#surfaces?.setQuality(ctx.quality);
      cache.reconfigure(this.#resolveCacheConfig(device, ctx.quality));
    }
    const surfaces = this.#surfaces;
    if (
      surfaces &&
      this.#surfacesEnabled &&
      this.#surfaceAutoStream &&
      (surfaces.state === 'idle' || surfaces.state === 'error') &&
      this.#surfaceStreamTier !== surfaces.tier
    ) {
      this.#surfaceStreamTier = surfaces.tier;
      void surfaces.startStreaming();
    }

    // Keep ring params synchronized if ring object changed.
    if (this.#ring !== ctx.ring) {
      this.setRing(ctx.ring);
    }

    this.#ensureBindGroup(device, ctx.frameUniforms, cache);

    const C = ctx.ring.circumferenceM;
    const v = ctx.view;
    if (
      !Number.isFinite(C) ||
      !(C > 0) ||
      !Number.isFinite(ctx.ring.widthM) ||
      !(ctx.ring.widthM > 0) ||
      !Number.isFinite(ctx.origin.absS) ||
      !Number.isFinite(ctx.origin.u) ||
      !Number.isFinite(v.ts0) ||
      !Number.isFinite(v.s) ||
      !Number.isFinite(v.u) ||
      !Number.isFinite(v.h) ||
      !Number.isFinite(v.yaw) ||
      !Number.isFinite(v.pitch) ||
      !Number.isFinite(v.fovRad)
    ) {
      this.#lastSelected = 0;
      this.#lastDrawn = 0;
      this.#preparedFineCount = 0;
      this.#preparedCoarseCount = 0;
      this.#preparedPreNearFineCount = 0;
      this.#preparedPreNearCoarseCount = 0;
      this.#fineBucketCounts.fill(0);
      this.#coarseBucketCounts.fill(0);
      this.#bucketMetaFlags.fill(0);
      return false;
    }

    // Copy camera view into reusable RingPos (zero allocation).
    const cam = this.#camPos;
    cam.ts0 = v.ts0;
    cam.s = v.s;
    cam.u = v.u;
    cam.h = v.h;

    this.#uploadDigCutouts(device, cam, C);
    this.#rimEdge.prepare(ctx);

    // Estimate ground elevation directly under the camera from the finest resident tile
    // so standing 2 m above a high mountain still selects level 0 underfoot.
    const refH = this.#sampleReferenceHeight(cam, C, cache);

    const safeW = Number.isFinite(ctx.width) && ctx.width >= 1 ? ctx.width : 1;
    const safeH = Number.isFinite(ctx.height) && ctx.height >= 1 ? ctx.height : 1;
    const sp = this.#selectParams;
    sp.ring = ctx.ring;
    sp.yaw = v.yaw;
    sp.pitch = v.pitch;
    sp.fovRad = v.fovRad;
    sp.aspect = safeW / safeH;
    sp.viewportHeight = safeH;
    sp.quality = ctx.quality;
    sp.refH = refH;
    sp.maxTiles = cache.capacity;

    const selectedCount = selectTilesInto(sp, this.#scratch);
    this.#lastSelected = selectedCount;

    const prefetchCount = this.#updateLookAhead(ctx, cam, cache, selectedCount);

    const draws = this.#streamer.update(
      this.#scratch.tiles,
      cache.pool,
      ctx.ring,
      this.#ringKey,
      this.#frame,
      t0,
      cache.budget.limitBytes,
      this.#uploadLayer,
      selectedCount,
      this.#lookAheadScratch.tiles,
      prefetchCount,
      this.#craftLookahead.active ? this.#craftBiasCtx : null,
    );

    const drawCount = Math.min(draws.length, MAX_DRAW_TILES);
    this.#lastDrawn = drawCount;
    if (drawCount === 0) {
      this.#preparedFineCount = 0;
      this.#preparedCoarseCount = 0;
      this.#preparedPreNearFineCount = 0;
      this.#preparedPreNearCoarseCount = 0;
      this.#fineBucketCounts.fill(0);
      this.#coarseBucketCounts.fill(0);
      this.#bucketMetaFlags.fill(0);
      return false;
    }

    // Update camera-relative rim limits in float64 on CPU so terrain.wgsl never adds/subtracts
    // large absolute camera u in float32 (preserves sub-mm precision even at u = 4e8 m).
    if (this.#paramsBuffer) {
      const halfW = ctx.ring.widthM * 0.5;
      const bandPairs = terrainBandPairCount(ctx.ring);
      this.#paramsData[0] = -halfW - ctx.view.u;
      this.#paramsData[1] = halfW - ctx.view.u;
      this.#paramsData[2] = ctx.ring.rimWallHeightM;
      this.#paramsData[3] = WATER_LEVEL_M;
      this.#paramsData[10] = bandPairs;
      this.#paramsData[11] = bandPairs > 0 && C > 0 ? bandPairs / C : 0;
      this.#flushParams(device);
    }

    // Sort front-to-back by distanceM (allocation-free once warm) and partition into fine
    // (65x65, level < COARSE_MESH_MIN_LEVEL) and coarse (33x33, level >= COARSE_MESH_MIN_LEVEL).
    const sorted = this.#sortedDraws;
    const nDraws = draws.length;
    for (let i = 0; i < nDraws; i++) {
      sorted[i] = draws[i] as ResolvedDrawTile;
    }
    for (let i = 1; i < nDraws; i++) {
      const cur = sorted[i] as ResolvedDrawTile;
      const curDist = cur.selected.distanceM;
      let j = i - 1;
      while (j >= 0 && (sorted[j] as ResolvedDrawTile).selected.distanceM > curDist) {
        sorted[j + 1] = sorted[j] as ResolvedDrawTile;
        j--;
      }
      sorted[j + 1] = cur;
    }
    const coarseMinLevel =
      this.#quality === 'high' ? COARSE_MESH_MIN_LEVEL_HIGH : COARSE_MESH_MIN_LEVEL_LOW;
    const fineBuckets = this.#fineBuckets;
    const coarseBuckets = this.#coarseBuckets;
    const fineCounts = this.#fineBucketCounts;
    const coarseCounts = this.#coarseBucketCounts;
    const bucketFlags = this.#bucketMetaFlags;
    fineCounts.fill(0);
    coarseCounts.fill(0);
    bucketFlags.fill(0);
    const probePre = this.#probeKey;
    const rootLevelPre = maxTerrainLevelForCircumference(C);
    const snowLineM = this.#surfaces?.province.snowLineM ?? 420;
    const snowAltThresholdM = computeTerrainSnowAltitudeThresholdM(snowLineM, this.#seasonLook);
    const seasonLyingSnow = hasSeasonLyingSnow(this.#seasonLook);

    const invTwoR = 0.5 / Math.max(1000, ctx.ring.radiusM);
    const halfWidthM = ctx.ring.widthM * 0.5;
    const southRimRel = -halfWidthM - cam.u;
    const northRimRel = halfWidthM - cam.u;

    for (let i = 0; i < drawCount; i++) {
      const d = sorted[i] as ResolvedDrawTile;
      const sel = d.selected;
      const k = sel.key;
      const edgeM = tileEdgeM(k.level);
      const scale0 = 1 << k.level;
      const tileTs0 = k.ts * scale0;
      const centerTs0 = k.level === 0 ? tileTs0 : tileTs0 + (scale0 >> 1);
      const centerS = k.level === 0 ? TILE_BASE_M * 0.5 : 0;
      const dsCam0 = deltaAlong(cam.ts0, cam.s, centerTs0, centerS, C) - edgeM * 0.5;
      const dsCam1 = dsCam0 + edgeM;
      const duCam0 = k.tu * edgeM - cam.u;
      const duCam1 = duCam0 + edgeM;
      const minCamS = dsCam0 > 0 ? dsCam0 : Math.min(dsCam1, 0);
      const minCamU = duCam0 > 0 ? duCam0 : Math.min(duCam1, 0);
      const minDistSq = minCamS * minCamS + minCamU * minCamU;

      let flags = cache.layerMetaFlags(d.residentLayer);
      let maxH = cache.layerMaxH(d.residentLayer);
      if (
        d.residentLevel === k.level &&
        k.level < rootLevelPre &&
        sel.distanceM + edgeM * Math.SQRT2 >= sel.morphStart
      ) {
        probePre.level = k.level + 1;
        probePre.ts = Math.floor(k.ts / 2);
        probePre.tu = Math.floor(k.tu / 2);
        const parentSlot = cache.pool.get(probePre, this.#ringKey);
        if (parentSlot) {
          flags |= cache.layerMetaFlags(parentSlot.layer);
          if (parentSlot.maxH > maxH) maxH = parentSlot.maxH;
        }
      }
      if (seasonLyingSnow || (flags & TILE_LAYER_FLAG_SNOW_MAT) !== 0 || maxH > snowAltThresholdM) {
        flags |= TILE_BAND_FLAG_SNOW;
      }
      if (duCam1 >= northRimRel - 1 || duCam0 <= southRimRel + 1) {
        flags |= TILE_BAND_FLAG_RIM_EDGE;
      }

      // Conservative 3D lower bound when the camera flies above a curved cylinder tile so elevated
      // views skip fine/triplanar/macro buckets once vertical clearance exceeds shader cutoffs (#4722).
      let dz = 0;
      if (Number.isFinite(maxH)) {
        const effMaxH =
          (flags & TILE_LAYER_FLAG_WATER) !== 0 ? Math.max(maxH, WATER_LEVEL_M) : maxH;
        const maxAbsS = Math.max(Math.abs(dsCam0), Math.abs(dsCam1));
        const sagittaM = maxAbsS * maxAbsS * invTwoR;
        if (cam.h > effMaxH + sagittaM) {
          dz = cam.h - (effMaxH + sagittaM);
        }
      }
      const minDist3DSq = minDistSq + dz * dz;

      let bucket: number;
      if (minDist3DSq < SURFACES_FINE_MAX_RADIUS_SQ) {
        bucket =
          (flags & TILE_LAYER_FLAG_SLOPE_20) !== 0 ? BUCKET_PRE_NEAR_STEEP : BUCKET_PRE_NEAR_FLAT;
      } else if (minDist3DSq < PREPASS_NEAR_RADIUS_SQ) {
        bucket =
          (flags & TILE_LAYER_FLAG_SLOPE_28) !== 0 ? BUCKET_RING_NEAR_STEEP : BUCKET_RING_NEAR_FLAT;
      } else if (minDist3DSq < SURFACES_FAR_MIN_RADIUS_SQ) {
        bucket = (flags & TILE_LAYER_FLAG_SLOPE_28) !== 0 ? BUCKET_MID_STEEP : BUCKET_MID_FLAT;
      } else {
        bucket = (flags & TILE_LAYER_FLAG_SLOPE_28) !== 0 ? BUCKET_FAR_STEEP : BUCKET_FAR_FLAT;
      }

      bucketFlags[bucket] = (bucketFlags[bucket] ?? 0) | flags;
      if (k.level >= coarseMinLevel) {
        const idx = coarseCounts[bucket] ?? 0;
        (coarseBuckets[bucket] as ResolvedDrawTile[])[idx] = d;
        coarseCounts[bucket] = idx + 1;
      } else {
        const idx = fineCounts[bucket] ?? 0;
        (fineBuckets[bucket] as ResolvedDrawTile[])[idx] = d;
        fineCounts[bucket] = idx + 1;
      }
    }

    let writeIdx = 0;
    let fineCount = 0;
    for (let b = 0; b < BUCKET_COUNT; b++) {
      const cnt = fineCounts[b] ?? 0;
      const list = fineBuckets[b] as ResolvedDrawTile[];
      for (let i = 0; i < cnt; i++) {
        sorted[writeIdx++] = list[i] as ResolvedDrawTile;
      }
      fineCount += cnt;
    }
    let coarseCount = 0;
    for (let b = 0; b < BUCKET_COUNT; b++) {
      const cnt = coarseCounts[b] ?? 0;
      const list = coarseBuckets[b] as ResolvedDrawTile[];
      for (let i = 0; i < cnt; i++) {
        sorted[writeIdx++] = list[i] as ResolvedDrawTile;
      }
      coarseCount += cnt;
    }

    // Compute float64 tile corner offsets from the floating origin (exact wrap via tile center, zero alloc).
    const origX = floorMod(ctx.origin.absS, C);
    const origTs0 = Math.floor(origX / TILE_BASE_M);
    const origS = origX - origTs0 * TILE_BASE_M;
    const origU = ctx.origin.u;
    const f32 = this.#instanceF32;
    const u32 = this.#instanceU32;
    const probe = this.#probeKey;
    const keepParentWarm = cache.pool.size < Math.max(16, cache.capacity - 24);

    for (let i = 0; i < drawCount; i++) {
      const isCoarseBatch = i >= fineCount;
      const d = sorted[i];
      if (!d) continue;
      const sel = d.selected;
      const k = sel.key;
      const edgeM = tileEdgeM(k.level);
      const scale0 = 1 << k.level;
      const tileTs0 = k.ts * scale0;
      const centerTs0 = k.level === 0 ? tileTs0 : tileTs0 + (scale0 >> 1);
      const centerS = k.level === 0 ? TILE_BASE_M * 0.5 : 0;
      const dsCenter = deltaAlong(origTs0, origS, centerTs0, centerS, C);
      const tileOriginS = dsCenter - edgeM * 0.5;
      const tileOriginU = k.tu * edgeM - origU;
      const skirtDepthM = Math.max(4, edgeM * 0.04);
      // Periodic 4096 m (64 level-0 tiles) origin anchor keeps procedural close-up detail
      // bit-exact across floating-origin rebases on great rings (9.6e11 m).
      const detailOriginS = floorMod(tileTs0, 64) * TILE_BASE_M;
      const detailOriginU = floorMod(k.tu * scale0, 64) * TILE_BASE_M;

      // Opportunistically pass the resident parent layer only when the tile reaches the morph zone.
      const isCoarseFlag = isCoarseBatch ? 0x40000000 : 0;
      const parentIsCoarseFlag = k.level + 1 >= coarseMinLevel ? 0x20000000 : 0;
      const residentIsCoarseFlag = d.residentLevel >= coarseMinLevel ? 0x10000000 : 0;
      let packedParent = (isCoarseFlag | parentIsCoarseFlag | residentIsCoarseFlag) >>> 0;
      const rootLevel = maxTerrainLevelForCircumference(C);
      if (
        d.residentLevel === k.level &&
        k.level < rootLevel &&
        sel.distanceM + edgeM * Math.SQRT2 >= sel.morphStart
      ) {
        probe.level = k.level + 1;
        probe.ts = Math.floor(k.ts / 2);
        probe.tu = Math.floor(k.tu / 2);
        const parentSlot = keepParentWarm
          ? cache.pool.touch(probe, this.#ringKey, this.#frame)
          : cache.pool.get(probe, this.#ringKey);
        if (parentSlot) {
          const subS = k.ts & 1;
          const subU = k.tu & 1;
          packedParent =
            (packedParent |
              0x80000000 |
              ((parentSlot.layer & 0x03ffffff) << 2) |
              (subU << 1) |
              subS) >>>
            0;
        }
      }

      const o = i * TILE_INSTANCE_FLOATS;
      f32[o] = tileOriginS;
      f32[o + 1] = tileOriginU;
      f32[o + 2] = edgeM;
      f32[o + 3] = skirtDepthM;

      f32[o + 4] = d.uvOffsetS;
      f32[o + 5] = d.uvOffsetU;
      f32[o + 6] = d.uvScale;
      f32[o + 7] = detailOriginS;

      f32[o + 8] = sel.morphStart;
      f32[o + 9] = sel.morphEnd;
      f32[o + 10] = refH;
      f32[o + 11] = detailOriginU;

      u32[o + 12] = d.residentLayer >>> 0;
      u32[o + 13] = k.level >>> 0;
      u32[o + 14] = d.residentLevel >>> 0;
      u32[o + 15] = packedParent;
    }

    device.queue.writeBuffer(
      instanceBuffer,
      0,
      this.#instanceBufData,
      0,
      drawCount * TILE_INSTANCE_BYTES,
    );
    this.#preparedFineCount = fineCount;
    this.#preparedCoarseCount = coarseCount;
    this.#preparedPreNearFineCount =
      (fineCounts[BUCKET_PRE_NEAR_FLAT] ?? 0) +
      (fineCounts[BUCKET_PRE_NEAR_STEEP] ?? 0) +
      (fineCounts[BUCKET_RING_NEAR_FLAT] ?? 0) +
      (fineCounts[BUCKET_RING_NEAR_STEEP] ?? 0);
    this.#preparedPreNearCoarseCount =
      (coarseCounts[BUCKET_PRE_NEAR_FLAT] ?? 0) +
      (coarseCounts[BUCKET_PRE_NEAR_STEEP] ?? 0) +
      (coarseCounts[BUCKET_RING_NEAR_FLAT] ?? 0) +
      (coarseCounts[BUCKET_RING_NEAR_STEEP] ?? 0);
    return true;
  }

  destroy(): void {
    this.#initToken++;
    this.#streamer.reset();
    this.#resetVelocity();
    resetCraftLookaheadVector(this.#craftLookahead);
    this.#craftPrefetchSeen.clear();
    this.#tileSource = null;
    this.#clipmap?.destroy();
    this.#clipmap = null;
    this.#rimEdge.destroy();
    this.#cache?.destroy();
    this.#cache = null;
    this.#vertexBuffer?.destroy();
    this.#vertexBuffer = null;
    this.#indexBuffer?.destroy();
    this.#indexBuffer = null;
    this.#coarseIndexBuffer?.destroy();
    this.#coarseIndexBuffer = null;
    this.#instanceBuffer?.destroy();
    this.#instanceBuffer = null;
    this.#paramsBuffer?.destroy();
    this.#paramsBuffer = null;
    this.#digCutoutBuffer?.destroy();
    this.#digCutoutBuffer = null;
    this.#digCutouts.length = 0;
    this.#digCutoutWork.length = 0;
    this.#digCutoutActiveCount = 0;
    this.#digCutoutUploadedCount = 0;
    this.#hasUploadedDigCutout = false;
    this.#lastDigCutoutU32.fill(0);
    this.#sampler = null;
    this.#ring = null;
    this.#color.view = undefined as unknown as GPUTextureView;
    this.#depth.view = undefined as unknown as GPUTextureView;
    this.#depthReadOnly.view = undefined as unknown as GPUTextureView;
    this.#pipeline = null;
    this.#pipelineEqual = null;
    this.#pipelineSurfaces = null;
    this.#pipelineSurfacesEqual = null;
    this.#pipelineSurfacesFar = null;
    this.#pipelineSurfacesFarEqual = null;
    this.#prepassPipeline = null;
    this.#prepassFarPipeline = null;
    this.#useShaderF16 = false;
    this.#hasUploadedParams = false;
    this.#lastParamsUploadedBytes = 0;
    this.#shaderModule = null;
    this.#pipelineLayout = null;
    this.#vertexState = null;
    this.#prepassVertexState = null;
    this.#prepassFarVertexState = null;
    this.#specM1.clear();
    this.#specM1Pending.clear();
    this.#specSurf.clear();
    this.#specSurfPending.clear();
    this.#specSurfFar.clear();
    this.#specSurfFarPending.clear();
    this.#specPrepass.clear();
    this.#specPrepassPending.clear();
    this.#specPrepassFar.clear();
    this.#specPrepassFarPending.clear();
    this.#pendingSpecPromises.clear();
    this.#resolveDestroyWaiter?.();
    this.#resolveDestroyWaiter = null;
    this.#destroyWaiter = null;
    this.#colorBucketPipes.fill(null);
    this.#fineBucketCounts.fill(0);
    this.#coarseBucketCounts.fill(0);
    this.#bucketMetaFlags.fill(0);
    this.#preparedFrameSeq = -1;
    this.#preparedFineCount = 0;
    this.#preparedCoarseCount = 0;
    this.#preparedPreNearFineCount = 0;
    this.#preparedPreNearCoarseCount = 0;
    this.#bindGroupLayout = null;
    this.#bindGroup = null;
    this.#shadows?.release();
    this.#shadows = null;
    this.#ambient?.release();
    this.#ambient = null;
    this.#surfaces?.destroy();
    this.#surfaces = null;
    this.#surfaceStreamTier = null;
    this.#boundUniforms = null;
    this.#boundCacheGen = -1;
    this.#device = null;
  }

  #resolveSpecializedPipeline(
    cache: Map<number, GPURenderPipeline>,
    pending: Set<number>,
    key: number,
    fallback: GPURenderPipeline,
    label: string,
    entryPoint: string,
    targets: GPUColorTargetState[],
    vertexState: GPUVertexState | null,
    depthStencil: GPUDepthStencilState,
    buildConstants: (k: number) => Record<string, number>,
    buildVertexConstants?: (k: number) => Record<string, number>,
  ): GPURenderPipeline {
    const cached = cache.get(key);
    if (cached) return cached;
    const device = this.#device;
    const module = this.#shaderModule;
    const layout = this.#pipelineLayout;
    if (
      !pending.has(key) &&
      device &&
      module &&
      layout &&
      vertexState &&
      typeof device.createRenderPipelineAsync === 'function'
    ) {
      pending.add(key);
      const token = this.#initToken;
      const vConstants = buildVertexConstants ? buildVertexConstants(key) : undefined;
      const compilePromise: Promise<void> = device
        .createRenderPipelineAsync({
          label,
          layout,
          vertex: vConstants ? { ...vertexState, constants: vConstants } : vertexState,
          fragment: {
            module,
            entryPoint,
            targets,
            constants: buildConstants(key),
          },
          primitive: TERRAIN_PRIMITIVE_STATE,
          depthStencil,
        })
        .then(
          (compiled) => {
            this.#pendingSpecPromises.delete(compilePromise);
            if (token === this.#initToken) {
              cache.set(key, compiled);
            }
          },
          () => {
            this.#pendingSpecPromises.delete(compilePromise);
            // Keep baseline pipeline if specialized async compilation fails.
          },
        );
      this.#pendingSpecPromises.add(compilePromise);
    }
    return fallback;
  }

  #initClipmap(token: number): Promise<void> {
    if (!this.#device || !this.#bindGroupLayout || !this.#shadows || !this.#ambient || !this.#surfaces || !this.#vertexState) return Promise.resolve();
    const adapter = this.#clipmap ?? new TerrainClipmapAdapter(this.#quality, this.#opts.clipmapBlocksPerFrame);
    this.#clipmap = adapter;
    const p = adapter.init({ device: this.#device, quality: this.#quality, useShaderF16: this.#useShaderF16, terrainBindGroupLayout: this.#bindGroupLayout, shadowLayout: this.#shadows.layout, ambientLayout: this.#ambient.layout, surfaceUniformBuffer: this.#surfaces.uniformBuffer, vertexState: this.#vertexState, colorTargets: TERRAIN_COLOR_TARGETS, primitiveState: TERRAIN_PRIMITIVE_STATE, depthGreater: TERRAIN_DEPTH_GREATER, depthEqual: TERRAIN_DEPTH_EQUAL, pendingSpecPromises: this.#pendingSpecPromises, isAlive: () => token === this.#initToken }).finally(() => { this.#pendingSpecPromises.delete(p); });
    this.#pendingSpecPromises.add(p);
    return p;
  }

  #createTileSource(cache: GpuTileCache): TerrainTileSource {
    const pass = this;
    return {
      get ringKey(): RingKey {
        return pass.#ringKey;
      },
      get heightView(): GPUTextureView {
        return cache.heightView;
      },
      get slopeView(): GPUTextureView {
        return cache.slopeView;
      },
      get materialView(): GPUTextureView {
        return cache.materialView;
      },
      get generation(): number {
        return cache.generation;
      },
      get capacity(): number {
        return cache.capacity;
      },
      get residentTiles(): number {
        return pass.#cache === cache ? cache.pool.size : 0;
      },
      lookupSlot(key: TileKey, ringKey?: RingKey): Readonly<TileSlot> | null {
        if (pass.#cache !== cache) return null;
        return cache.pool.get(key, ringKey ?? pass.#ringKey);
      },
    };
  }

  #resolveCacheConfig(device: GPUDevice, quality: Quality): TerrainQualityConfig {
    const maxLayers = device.limits.maxTextureArrayLayers;
    const base = qualityTerrainConfig(quality, maxLayers);
    const ov = this.#opts.cacheConfig;
    const capacity =
      ov?.capacity !== undefined && Number.isFinite(ov.capacity) && ov.capacity >= 1
        ? Math.min(Math.floor(ov.capacity), maxLayers)
        : base.capacity;
    const uploadBytesPerFrame =
      ov?.uploadBytesPerFrame !== undefined &&
      Number.isFinite(ov.uploadBytesPerFrame) &&
      ov.uploadBytesPerFrame >= 0
        ? ov.uploadBytesPerFrame
        : base.uploadBytesPerFrame;
    return { capacity, uploadBytesPerFrame };
  }

  #uploadParams(ring: RingSpec): void {
    const halfW = ring.widthM * 0.5;
    const bandPairs = terrainBandPairCount(ring);
    const circ = ring.circumferenceM;
    this.#paramsData[0] = -halfW;
    this.#paramsData[1] = halfW;
    this.#paramsData[2] = ring.rimWallHeightM;
    this.#paramsData[3] = WATER_LEVEL_M;
    this.#paramsData[10] = bandPairs;
    this.#paramsData[11] =
      bandPairs > 0 && Number.isFinite(circ) && circ > 0 ? bandPairs / circ : 0;
    if (this.#device) {
      this.#flushParams(this.#device);
    }
  }

  #flushParams(device: GPUDevice): void {
    const paramsBuf = this.#paramsBuffer;
    if (!paramsBuf) {
      this.#lastParamsUploadedBytes = 0;
      return;
    }
    const cur = this.#paramsU32;
    const prev = this.#lastUploadedParamsU32;
    let changed = !this.#hasUploadedParams;
    if (!changed) {
      for (let i = 0; i < cur.length; i++) {
        if (cur[i] !== prev[i]) {
          changed = true;
          break;
        }
      }
    }
    if (changed) {
      prev.set(cur);
      this.#hasUploadedParams = true;
      this.#lastParamsUploadedBytes = TERRAIN_PARAMS_BYTES;
      device.queue.writeBuffer(paramsBuf, 0, this.#paramsData);
    } else {
      this.#lastParamsUploadedBytes = 0;
    }
  }

  #uploadDigCutouts(device: GPUDevice, cam: RingPos, circ: number): void {
    const buf = this.#digCutoutBuffer;
    const rawList = this.#digCutouts;
    if (rawList.length === 0) {
      this.#digCutoutActiveCount = 0;
      if (buf && (this.#digCutoutUploadedCount > 0 || !this.#hasUploadedDigCutout)) {
        this.#digCutoutU32.fill(0, 0, DIG_CUTOUT_HEADER_FLOATS);
        this.#lastDigCutoutU32.fill(0, 0, DIG_CUTOUT_HEADER_FLOATS);
        this.#digCutoutUploadedCount = 0;
        this.#hasUploadedDigCutout = true;
        device.queue.writeBuffer(buf, 0, this.#digCutoutBufData, 0, DIG_CUTOUT_HEADER_FLOATS * 4);
      }
      return;
    }

    const work = this.#digCutoutWork;
    let workCount = 0;
    for (let i = 0; i < rawList.length; i++) {
      const r = rawList[i] as InternalDigCutout;
      let ds = deltaPosS(cam, r, circ);
      if (!Number.isFinite(ds)) {
        ds = deltaAlong(cam.ts0, cam.s, r.ts0, r.s, circ);
      }
      const du = r.u - cam.u;
      if (!Number.isFinite(ds) || !Number.isFinite(du)) continue;

      const spanM = r.spanM;
      const halfShift = Math.min(0.5, spanM * 0.25);
      const baseS0 = ds - halfShift;
      const baseS1 = baseS0 + spanM;
      const baseU0 = du - halfShift;
      const baseU1 = baseU0 + spanM;

      // Deduplicate vertically stacked chunks sharing the same horizontal (s, u, spanM) footprint.
      let dup = false;
      for (let j = 0; j < workCount; j++) {
        const w = work[j] as ActiveDigCutoutWork;
        if (
          Math.abs(w.baseS0 - baseS0) < 1e-3 &&
          Math.abs(w.baseU0 - baseU0) < 1e-3 &&
          Math.abs(w.spanM - spanM) < 1e-3
        ) {
          dup = true;
          break;
        }
      }
      if (dup) continue;

      const cs = 0.5 * (baseS0 + baseS1);
      const cu = 0.5 * (baseU0 + baseU1);
      const distSq = cs * cs + cu * cu;
      let entry = work[workCount];
      if (!entry) {
        entry = { ds, du, spanM, baseS0, baseS1, baseU0, baseU1, distSq };
        work[workCount] = entry;
      } else {
        entry.ds = ds;
        entry.du = du;
        entry.spanM = spanM;
        entry.baseS0 = baseS0;
        entry.baseS1 = baseS1;
        entry.baseU0 = baseU0;
        entry.baseU1 = baseU1;
        entry.distSq = distSq;
      }
      workCount++;
    }

    if (workCount > MAX_TERRAIN_DIG_CUTOUTS) {
      // Partial selection keeps the nearest MAX_TERRAIN_DIG_CUTOUTS footprints in O(N * K).
      for (let i = 0; i < MAX_TERRAIN_DIG_CUTOUTS; i++) {
        let bestIdx = i;
        let bestDist = (work[i] as ActiveDigCutoutWork).distSq;
        for (let j = i + 1; j < workCount; j++) {
          const d = (work[j] as ActiveDigCutoutWork).distSq;
          if (d < bestDist) {
            bestDist = d;
            bestIdx = j;
          }
        }
        if (bestIdx !== i) {
          const tmp = work[i] as ActiveDigCutoutWork;
          work[i] = work[bestIdx] as ActiveDigCutoutWork;
          work[bestIdx] = tmp;
        }
      }
      workCount = MAX_TERRAIN_DIG_CUTOUTS;
    }

    if (workCount === 0) {
      this.#digCutoutActiveCount = 0;
      if (buf && (this.#digCutoutUploadedCount > 0 || !this.#hasUploadedDigCutout)) {
        this.#digCutoutU32.fill(0, 0, DIG_CUTOUT_HEADER_FLOATS);
        this.#lastDigCutoutU32.fill(0, 0, DIG_CUTOUT_HEADER_FLOATS);
        this.#digCutoutUploadedCount = 0;
        this.#hasUploadedDigCutout = true;
        device.queue.writeBuffer(buf, 0, this.#digCutoutBufData, 0, DIG_CUTOUT_HEADER_FLOATS * 4);
      }
      return;
    }

    const f32 = this.#digCutoutF32;
    const u32 = this.#digCutoutU32;
    let allSMin = Number.POSITIVE_INFINITY;
    let allUMin = Number.POSITIVE_INFINITY;
    let allSMax = Number.NEGATIVE_INFINITY;
    let allUMax = Number.NEGATIVE_INFINITY;

    for (let i = 0; i < workCount; i++) {
      const wi = work[i] as ActiveDigCutoutWork;
      let adjNegS = false;
      let adjPosS = false;
      let adjNegU = false;
      let adjPosU = false;
      for (let j = 0; j < workCount; j++) {
        if (j === i) continue;
        const wj = work[j] as ActiveDigCutoutWork;
        const uOverlap = Math.min(wi.baseU1, wj.baseU1) - Math.max(wi.baseU0, wj.baseU0) > 0.5;
        if (uOverlap) {
          if (Math.abs(wj.baseS1 - wi.baseS0) <= DIG_CUTOUT_SEAM_EPS_M) adjNegS = true;
          if (Math.abs(wj.baseS0 - wi.baseS1) <= DIG_CUTOUT_SEAM_EPS_M) adjPosS = true;
        }
        const sOverlap = Math.min(wi.baseS1, wj.baseS1) - Math.max(wi.baseS0, wj.baseS0) > 0.5;
        if (sOverlap) {
          if (Math.abs(wj.baseU1 - wi.baseU0) <= DIG_CUTOUT_SEAM_EPS_M) adjNegU = true;
          if (Math.abs(wj.baseU0 - wi.baseU1) <= DIG_CUTOUT_SEAM_EPS_M) adjPosU = true;
        }
      }
      const inset = Math.min(DIG_CUTOUT_OUTER_INSET_M, wi.spanM * 0.125);
      const sMin = wi.baseS0 + (adjNegS ? 0 : inset);
      const sMax = wi.baseS1 - (adjPosS ? 0 : inset);
      const uMin = wi.baseU0 + (adjNegU ? 0 : inset);
      const uMax = wi.baseU1 - (adjPosU ? 0 : inset);

      const o = DIG_CUTOUT_HEADER_FLOATS + i * 4;
      f32[o] = sMin;
      f32[o + 1] = uMin;
      f32[o + 2] = sMax;
      f32[o + 3] = uMax;

      if (sMin < allSMin) allSMin = sMin;
      if (uMin < allUMin) allUMin = uMin;
      if (sMax > allSMax) allSMax = sMax;
      if (uMax > allUMax) allUMax = uMax;
    }

    u32[0] = workCount >>> 0;
    u32[1] = 0;
    u32[2] = 0;
    u32[3] = 0;
    f32[4] = allSMin;
    f32[5] = allUMin;
    f32[6] = allSMax;
    f32[7] = allUMax;
    this.#digCutoutActiveCount = workCount;

    if (!buf) return;
    const wordCount = DIG_CUTOUT_HEADER_FLOATS + workCount * 4;
    const prev = this.#lastDigCutoutU32;
    let changed = !this.#hasUploadedDigCutout || this.#digCutoutUploadedCount !== workCount;
    if (!changed) {
      for (let i = 0; i < wordCount; i++) {
        if (u32[i] !== prev[i]) {
          changed = true;
          break;
        }
      }
    }
    if (changed) {
      prev.set(u32.subarray(0, wordCount));
      this.#digCutoutUploadedCount = workCount;
      this.#hasUploadedDigCutout = true;
      device.queue.writeBuffer(buf, 0, this.#digCutoutBufData, 0, wordCount * 4);
    }
  }

  /**
   * Derives conservative per-tile height bounds from resident tile / ancestor metadata.
   * Clamps rendered heights up to WATER_LEVEL_M so flattened open-water tiles are never
   * frustum-culled using raw negative seabed bounds.
   * Returns null when neither the tile nor any ancestor is resident so select.ts skips
   * height-based frustum rejection until true bounds are known.
   */
  #lookupTileHeightBounds(level: number, ts: number, tu: number): readonly [number, number] | null {
    const cache = this.#cache;
    if (!cache) return null;
    const pool = cache.pool;
    const ringKey = this.#ringKey;
    let curLevel = level;
    let curTs = ts;
    let curTu = tu;
    const rootLevel = this.#rootLevel;
    while (curLevel <= rootLevel) {
      if (pool.getKnownHeightBoundsByCoords(curLevel, curTs, curTu, ringKey, this.#boundsScratch)) {
        // Exact tile pads for skirts/morph variance so steep coastal/ridge tiles near frustum
        // edges are never falsely culled (#1055); coarser ancestor adds a margin for omitted octaves.
        const exactMargin = Math.max(32, Math.min(500, tileEdgeM(level) * 0.05));
        const margin =
          curLevel === level ? exactMargin : Math.min(2500, tileEdgeM(curLevel) * 0.05) + 128;
        this.#boundsScratch[0] =
          this.#suppressFlatWaterBeforeM > 0
            ? this.#boundsScratch[0] - margin
            : Math.max(WATER_LEVEL_M, this.#boundsScratch[0] - margin);
        const wM = this.#ring?.widthM ?? 0;
        const eM = tileEdgeM(level);
        if (wM > 0 && (tu * eM <= -0.5 * wM || (tu + 1) * eM >= 0.5 * wM)) {
          this.#boundsScratch[0] = Math.min(this.#boundsScratch[0], -computeRimSlabDepthM(wM));
        }
        this.#boundsScratch[1] = Math.max(WATER_LEVEL_M, this.#boundsScratch[1] + margin);
        return this.#boundsScratch;
      }
      curLevel++;
      curTs = Math.floor(curTs / 2);
      curTu = Math.floor(curTu / 2);
    }
    return null;
  }

  #ensureBindGroup(device: GPUDevice, frameUniforms: GPUBuffer, cache: GpuTileCache): void {
    if (
      this.#bindGroup &&
      this.#boundUniforms === frameUniforms &&
      this.#boundCacheGen === cache.generation
    ) {
      return;
    }
    if (
      !this.#bindGroupLayout ||
      !this.#paramsBuffer ||
      !this.#digCutoutBuffer ||
      !this.#instanceBuffer ||
      !this.#sampler
    ) {
      return;
    }
    this.#bindGroup = device.createBindGroup({
      label: 'terrain',
      layout: this.#bindGroupLayout,
      entries: [
        { binding: 0, resource: { buffer: frameUniforms } },
        { binding: 1, resource: { buffer: this.#paramsBuffer } },
        { binding: 2, resource: { buffer: this.#instanceBuffer } },
        { binding: 3, resource: cache.heightView },
        { binding: 4, resource: cache.slopeView },
        { binding: 5, resource: cache.materialView },
        { binding: 6, resource: this.#sampler },
        { binding: 7, resource: { buffer: this.#digCutoutBuffer } },
      ],
    });
    this.#boundUniforms = frameUniforms;
    this.#boundCacheGen = cache.generation;
  }

  #resetVelocity(): void {
    this.#hasPrevCam = false;
    this.#prevCamTimeS = 0;
    this.#velS = 0;
    this.#velU = 0;
    this.#velH = 0;
    this.#velSpeedMps = 0;
    this.#coherentVelFrames = 0;
  }

  #emitCraftLookahead(
    ctx: FrameContext,
    cam: RingPos,
    cache: GpuTileCache,
    selectedCount: number,
    outCount: number,
  ): number {
    if (!this.#craftLookahead.active || cache.capacity <= selectedCount) {
      return outCount;
    }
    const out = this.#lookAheadScratch.tiles;
    const room = Math.min(
      CRAFT_LOOKAHEAD_MAX_TILES,
      out.length - outCount,
      cache.capacity - selectedCount - outCount,
    );
    if (room <= 0) return outCount;
    const planned = planCraftPrefetchTilesInto(
      cam,
      this.#craftLookahead,
      ctx.ring,
      this.#craftPrefetchSlots,
      room,
      this.#craftPrefetchSeen,
    );
    for (let i = 0; i < planned; i++) {
      const pSlot = this.#craftPrefetchSlots[i] as CraftPrefetchSlot;
      const slot = out[outCount] as SelectedTile;
      slot.key.level = pSlot.level;
      slot.key.ts = pSlot.ts;
      slot.key.tu = pSlot.tu;
      slot.distanceM = Math.max(10, pSlot.forwardM);
      slot.screenPx = 400;
      slot.viewDot = 1;
      outCount++;
    }
    return outCount;
  }

  /**
   * Tracks floating-origin camera velocity in float64 across frames (rejecting teleports)
   * and populates zero-alloc look-ahead prefetch tiles when `speed > 50 m/s`:
   * 1) surrounding MAX_TILE_LEVEL horizon roots so rapid camera whips never uncover missing roots,
   * 2) children (`level - 1`) of the closest forward-corridor tiles expected to split within 2-4 s.
   * When `?flags=craft` is active and flying >= 25 m/s (#1101), also appends bounded craft
   * corridor prefetch tiles along the craft velocity vector.
   */
  #updateLookAhead(
    ctx: FrameContext,
    cam: RingPos,
    cache: GpuTileCache,
    selectedCount: number,
  ): number {
    computeCraftLookaheadInto(
      this.#craftTelemetry,
      ctx.ring,
      this.#craftLookaheadEnabled,
      this.#craftLookahead,
    );
    if (
      !Number.isFinite(cam.ts0) ||
      !Number.isFinite(cam.s) ||
      !Number.isFinite(cam.u) ||
      !Number.isFinite(cam.h)
    ) {
      this.#resetVelocity();
      return 0;
    }
    const timeS = Number.isFinite(ctx.timeS) ? ctx.timeS : this.#prevCamTimeS;
    const prev = this.#prevCamPos;
    if (!this.#hasPrevCam) {
      prev.ts0 = cam.ts0;
      prev.s = cam.s;
      prev.u = cam.u;
      prev.h = cam.h;
      this.#prevCamTimeS = Number.isFinite(ctx.timeS) ? ctx.timeS : 0;
      this.#hasPrevCam = true;
      return this.#emitCraftLookahead(ctx, cam, cache, selectedCount, 0);
    }

    const simDt = timeS - this.#prevCamTimeS;
    const hifiDt = (ctx as HifiFrameContext).dtS;
    const dt =
      simDt > 1e-4 && simDt <= 1.0
        ? simDt
        : Math.abs(simDt) < 1e-9 &&
            hifiDt !== undefined &&
            Number.isFinite(hifiDt) &&
            hifiDt > 1e-4 &&
            hifiDt <= 1.0
          ? hifiDt
          : 0;
    const ds = deltaAlong(prev.ts0, prev.s, cam.ts0, cam.s, ctx.ring.circumferenceM);
    const du = cam.u - prev.u;
    const dh = cam.h - prev.h;
    prev.ts0 = cam.ts0;
    prev.s = cam.s;
    prev.u = cam.u;
    prev.h = cam.h;
    this.#prevCamTimeS = timeS;

    const stepDist = Math.hypot(ds, du, dh);
    if (
      dt <= 0 ||
      !Number.isFinite(stepDist) ||
      stepDist > TELEPORT_JUMP_M ||
      stepDist / dt > TELEPORT_SPEED_MPS
    ) {
      this.#velS = 0;
      this.#velU = 0;
      this.#velH = 0;
      this.#velSpeedMps = 0;
      this.#coherentVelFrames = 0;
      return 0;
    }

    if (stepDist < 1e-4) {
      this.#velS = 0;
      this.#velU = 0;
      this.#velH = 0;
      this.#velSpeedMps = 0;
      this.#coherentVelFrames = 0;
      return 0;
    }

    const instVs = ds / dt;
    const instVu = du / dt;
    const instVh = dh / dt;
    if (this.#coherentVelFrames === 0) {
      this.#velS = instVs;
      this.#velU = instVu;
      this.#velH = instVh;
      this.#coherentVelFrames = 1;
    } else {
      const prevSpeed = Math.max(1e-6, this.#velSpeedMps);
      const instSpeed = Math.max(1e-6, stepDist / dt);
      const cosDir =
        (this.#velS * instVs + this.#velU * instVu + this.#velH * instVh) / (prevSpeed * instSpeed);
      if (cosDir < 0.2) {
        this.#velS = instVs;
        this.#velU = instVu;
        this.#velH = instVh;
        this.#coherentVelFrames = 1;
      } else {
        const alpha = 0.5;
        this.#velS += (instVs - this.#velS) * alpha;
        this.#velU += (instVu - this.#velU) * alpha;
        this.#velH += (instVh - this.#velH) * alpha;
        this.#coherentVelFrames++;
      }
    }

    const speed = Math.hypot(this.#velS, this.#velU, this.#velH);
    this.#velSpeedMps = speed;
    if (speed <= LOOKAHEAD_MIN_SPEED_MPS || this.#coherentVelFrames < 2) {
      return this.#emitCraftLookahead(ctx, cam, cache, selectedCount, 0);
    }
    if (cache.capacity <= selectedCount) {
      return 0;
    }

    const out = this.#lookAheadScratch.tiles;
    let outCount = 0;
    const emit = (
      level: number,
      ts: number,
      tu: number,
      distanceM: number,
      screenPx: number,
      viewDot: number,
    ): void => {
      if (outCount >= out.length) return;
      const slot = out[outCount] as SelectedTile;
      slot.key.level = level;
      slot.key.ts = ts;
      slot.key.tu = tu;
      slot.distanceM = distanceM;
      slot.screenPx = screenPx;
      slot.viewDot = viewDot;
      outCount++;
    };

    // 1. Pre-seed surrounding root-level tiles so rapid 90/180-deg whips never show holes.
    const C = ctx.ring.circumferenceM;
    const halfW = ctx.ring.widthM * 0.5;
    const rootLevel = maxTerrainLevelForCircumference(C);
    const rootEdge = tileEdgeM(rootLevel);
    const nRootAround = tilesAround(rootLevel, C);
    const camRootTs = wrapTs(
      Math.floor((cam.ts0 + Math.floor(cam.s / TILE_BASE_M)) / (1 << rootLevel)),
      rootLevel,
      C,
    );
    const camRootTu = Math.floor(cam.u / rootEdge);
    const minRimTu = Math.floor(-halfW / rootEdge);
    const maxRimTu = Math.ceil(halfW / rootEdge) - 1;
    const spanTuStart = Math.max(minRimTu, camRootTu - 2);
    const spanTuEnd = Math.min(maxRimTu, camRootTu + 2);
    const spanTs = Math.min(2, Math.floor((nRootAround - 1) * 0.5));
    for (let dts = -spanTs; dts <= spanTs; dts++) {
      const rts = wrapTs(camRootTs + dts, rootLevel, C);
      for (let rtu = spanTuStart; rtu <= spanTuEnd; rtu++) {
        emit(rootLevel, rts, rtu, 1 + Math.abs(dts) * 100, 1_000, 1);
      }
    }

    // 2. Pick the closest forward-corridor parent tiles expected to split within 2-4 s.
    const horizSpeed = Math.hypot(this.#velS, this.#velU);
    if (horizSpeed <= 1e-3) {
      return this.#emitCraftLookahead(ctx, cam, cache, selectedCount, outCount);
    }
    const hDirS = this.#velS / horizSpeed;
    const hDirU = this.#velU / horizSpeed;
    const aheadHorizonM = speed * LOOKAHEAD_HORIZON_S;
    const parents = this.#imminentParents;
    const parentDists = this.#imminentDists;
    let pCount = 0;
    for (let i = 0; i < LOOKAHEAD_MAX_PARENTS; i++) {
      parents[i] = null;
      parentDists[i] = Number.POSITIVE_INFINITY;
    }

    const selTiles = this.#scratch.tiles;
    for (let i = 0; i < selectedCount; i++) {
      const sel = selTiles[i] as SelectedTile;
      const lvl = sel.key.level;
      if (lvl <= 0 || sel.distanceM > aheadHorizonM + tileEdgeM(lvl)) continue;
      if (Math.max(1, sel.distanceM - aheadHorizonM) > sel.morphEnd * 0.5) continue;

      const edgeM = tileEdgeM(lvl);
      const scale0 = 1 << lvl;
      const centerTs0 = sel.key.ts * scale0 + (scale0 >> 1);
      const dsCenter = deltaAlong(cam.ts0, cam.s, centerTs0, 0, C);
      const duCenter = (sel.key.tu + 0.5) * edgeM - cam.u;
      const fwdDist = dsCenter * hDirS + duCenter * hDirU;
      if (fwdDist <= -edgeM * 0.5 || fwdDist > aheadHorizonM + edgeM) continue;
      const latDist = Math.abs(-dsCenter * hDirU + duCenter * hDirS);
      if (latDist > Math.max(edgeM, speed * 1.5)) continue;

      const scoreDist = Math.max(1, sel.distanceM);
      if (pCount < LOOKAHEAD_MAX_PARENTS || scoreDist < (parentDists[pCount - 1] ?? 0)) {
        let pos = pCount < LOOKAHEAD_MAX_PARENTS ? pCount++ : LOOKAHEAD_MAX_PARENTS - 1;
        while (pos > 0 && scoreDist < (parentDists[pos - 1] as number)) {
          parents[pos] = parents[pos - 1] ?? null;
          parentDists[pos] = parentDists[pos - 1] as number;
          pos--;
        }
        parents[pos] = sel;
        parentDists[pos] = scoreDist;
      }
    }

    const childCountLimit = Math.max(0, cache.capacity - selectedCount - outCount);
    let childrenEmitted = 0;
    for (let i = 0; i < pCount && childrenEmitted + 4 <= childCountLimit; i++) {
      const p = parents[i];
      if (!p) continue;
      const childLevel = p.key.level - 1;
      const childEdge = tileEdgeM(childLevel);
      const nAroundChild = tilesAround(childLevel, C);
      const ctsBase = p.key.ts * 2;
      const ctuBase = p.key.tu * 2;
      const childDist = Math.max(10, p.distanceM - speed * 2.5);
      for (let dts = 0; dts <= 1; dts++) {
        const cts = floorMod(ctsBase + dts, nAroundChild);
        for (let dtu = 0; dtu <= 1; dtu++) {
          const ctu = ctuBase + dtu;
          const cu0 = ctu * childEdge;
          if (cu0 + childEdge <= -halfW || cu0 >= halfW) continue;
          emit(childLevel, cts, ctu, childDist, p.screenPx, p.viewDot ?? 1);
          childrenEmitted++;
        }
      }
    }

    return this.#emitCraftLookahead(ctx, cam, cache, selectedCount, outCount);
  }

  #sampleReferenceHeight(cam: RingPos, circumferenceM: number, cache: GpuTileCache): number {
    const carry = Math.floor(cam.s / TILE_BASE_M);
    const baseTs0 = cam.ts0 + carry;
    const probe = this.#probeKey;
    const rootLevel = maxTerrainLevelForCircumference(circumferenceM);
    for (let level = 0; level <= rootLevel; level++) {
      const edge = tileEdgeM(level);
      probe.level = level;
      probe.ts = wrapTs(Math.floor(baseTs0 / (1 << level)), level, circumferenceM);
      probe.tu = Math.floor(cam.u / edge);
      const slot = cache.pool.get(probe, this.#ringKey);
      if (slot) {
        return Math.min(cam.h, Math.max(WATER_LEVEL_M, slot.centerH));
      }
    }
    return 0;
  }
}

const factory: RenderPassFactory = () => new TerrainPass();
export default factory;
