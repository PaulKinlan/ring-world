// Composes compute baker & clipmap-sampling fragment WGSL modules for TerrainPass (#5376, #4722).
// Kept 100% separate from default TERRAIN_SHADER_WGSL so bare `/` carries zero clipmap overhead.
import { FRAME_UNIFORMS_WGSL } from '@arcward/core';
import { AMBIENT_BIND_GROUP, ambientSampleWgsl } from '../ambient/resources.ts';
import { SEASON_LOOK_WGSL } from '../season-look/index.ts';
import { shadowAtWgsl } from '../shadows/shadow-at.ts';
import terrainWgsl from '../terrain/terrain.wgsl?raw';
import terrainMaterialRaw from '../terrain/terrain-material.wgsl?raw';
import { OCEAN_SURFACE_WGSL } from '../water/ocean-surface.ts';
import { composeWgsl, OCTAHEDRAL_WGSL } from '../wgsl/index.ts';
import terrainBakerBodyWgsl from './terrain-baker.wgsl?raw';
import terrainClipmapFsHelpersWgsl from './terrain-clipmap-fs.wgsl?raw';
import terrainSampleWgsl from './terrain-sample.wgsl?raw';

const SURFACE_BINDING_0 = '@group(3) @binding(0) var<uniform> surfaceMat: SurfaceMaterialUniforms;';
const SURFACE_BINDING_1 = '@group(3) @binding(1) var surfaceNormalTex:';
const STRUCT_SURF_RESULT = 'struct SurfaceMaterialResult {';
const FN_SURF_SAMPLE_PLANAR = 'fn surfaceSamplePlanar(';
const FN_SURF_HASH4 = 'fn surfaceHash4(';
const FN_SURF_SAMPLE_LAYER = 'fn surfaceSampleLayer(';

const TERRAIN_POS_ANCHOR = '  @builtin(position) pos: vec4<f32>,';
const TERRAIN_POS_INVARIANT = '  @invariant @builtin(position) pos: vec4<f32>,';
const TERRAIN_FS_ANCHOR = '@fragment\nfn fs(in: VOut) -> @location(0) vec4<f32> {';
const TERRAIN_TAIL_ANCHOR = '  // @terrain-tail-begin';
const TERRAIN_LIT_ANCHOR = '  let color = shadedAlbedo * hemi + diffuse + spec;';

const F16_MATERIAL_ALIASES =
  'alias sm_f = f32;\nalias sm_v2 = vec2<f32>;\nalias sm_v3 = vec3<f32>;\nalias sm_v4 = vec4<f32>;';
const F16_MATERIAL_ALIASES_ENABLED =
  'alias sm_f = f16;\nalias sm_v2 = vec2<f16>;\nalias sm_v3 = vec3<f16>;\nalias sm_v4 = vec4<f16>;';
const F16_TERRAIN_ALIASES =
  'alias tf = f32;\nalias tv2 = vec2<f32>;\nalias tv3 = vec3<f32>;\nalias tv4 = vec4<f32>;';
const F16_TERRAIN_ALIASES_ENABLED =
  'alias tf = f16;\nalias tv2 = vec2<f16>;\nalias tv3 = vec3<f16>;\nalias tv4 = vec4<f16>;';

const TERRAIN_LIT_CLIPMAP_NEAR = /* wgsl */ `  var ao: tf = tf(1.0);
  if (TER_HAS_AO) {
    if (distM < 240.0) {
      let screenUv = in.pos.xy * frame.internalSize.zw;
      ao = tf(ambientAt(screenUv, 1.0, distM));
    }
  }
  var shadow: tf = tf(1.0);
  if (ndotl > 0.0 && sunVis > 1e-5) {
    if (TER_HAS_NEAR_SHADOW) {
      shadow = tf(shadowAt(in.camRelPos, N));
    } else {
      shadow = tf(shadowAtFar(in.camRelPos, N));
    }
  }
  let color = shadedAlbedo * hemi * ao + (diffuse + spec) * shadow;`;

const TERRAIN_LIT_CLIPMAP_FAR = /* wgsl */ `  var shadow: tf = tf(1.0);
  if (ndotl > 0.0 && sunVis > 1e-5) {
    shadow = tf(shadowAtFar(in.camRelPos, N));
  }
  let color = shadedAlbedo * hemi + (diffuse + spec) * shadow;`;

/**
 * Extracts pure analytical functions + `SurfaceMaterialUniforms` from `terrain-material.wgsl`
 * bound at `@group(group) @binding(binding)` with zero `@group(3)` surface texture declarations.
 */
export function buildAnalyticalSurfaceMaterialWgsl(group = 3, binding = 4): string {
  const b1 = terrainMaterialRaw.indexOf(SURFACE_BINDING_1);
  const resIdx = terrainMaterialRaw.indexOf(STRUCT_SURF_RESULT);
  const planarIdx = terrainMaterialRaw.indexOf(FN_SURF_SAMPLE_PLANAR);
  const hashIdx = terrainMaterialRaw.indexOf(FN_SURF_HASH4);
  const layerIdx = terrainMaterialRaw.indexOf(FN_SURF_SAMPLE_LAYER);
  if (b1 < 0 || resIdx < 0 || planarIdx < 0 || hashIdx < 0 || layerIdx < 0) {
    throw new Error('terrain-material.wgsl analytical slice anchors not found');
  }
  const head = terrainMaterialRaw
    .slice(0, b1)
    .replace(
      SURFACE_BINDING_0,
      `@group(${group}) @binding(${binding}) var<uniform> surfaceMat: SurfaceMaterialUniforms;`,
    );
  return `${head}\n${terrainMaterialRaw.slice(resIdx, planarIdx)}\n${terrainMaterialRaw.slice(hashIdx, layerIdx)}`;
}

function buildClipmapFsPreamble(isFar: boolean): string {
  const fnName = isFar ? 'fsClipmapFar' : 'fsClipmap';
  const clipCoordDecl = isFar
    ? ''
    : `  let clipWorldSU = cmInfo.originAndGrid.xy + in.digSU;
  let clipGradX = dpdx(clipWorldSU);
  let clipGradY = dpdy(clipWorldSU);`;
  const surfaceLookup = isFar
    ? `    let base = tcSampleTileBase(in.atlasUv, in.layerInfo.x, in.layerInfo.y, in.cylAndMorph.z, shoreWater, suppressFrac, waterClearanceM);
    albedo = tv3(base.albedo);
    roughness = tf(base.roughness);
    localN = base.localN;
    if (TER_SURFACES_ACTIVE && surfaceMat.flags.x > 0.0 && shoreWater <= 0.5) {
      let surfMatId = tcPassClassifySurfaceId(shoreWater, base.albedo, base.roughness, localN.z);
      let surfMoisture = tcPassSurfaceMoisture(waterClearanceM, localN.z);
      let surfRes = tcEvaluateFarFallback(vec3<f32>(in.detailCoord, waterClearanceM), localN, base.albedo, base.roughness, surfMoisture, surfMatId, distM, vec2<f32>(cosTheta, sinTheta));
      albedo = tv3(surfRes.albedo);
      roughness = tf(surfRes.roughness);
      localN = surfRes.localNormal;
    }`
    : `    let cmRes = sampleTerrainClipmapPass(clipWorldSU, clipGradX, clipGradY);
    if (cmRes.hit > 0.5) {
      albedo = tv3(cmRes.albedo);
      roughness = tf(cmRes.roughness);
      localN = cmRes.localNormal;
      if (TER_HAS_WATER && shoreWater > 0.0) {
        albedo = mix(albedo, tv3(terrain.waterMaterial.rgb), tf(shoreWater));
        roughness = mix(roughness, tf(terrain.waterMaterial.a), tf(shoreWater));
        localN = normalize(mix(localN, vec3<f32>(0.0, 0.0, 1.0), shoreWater));
      }
    } else {
      let base = tcSampleTileBase(in.atlasUv, in.layerInfo.x, in.layerInfo.y, in.cylAndMorph.z, shoreWater, suppressFrac, waterClearanceM);
      albedo = tv3(base.albedo);
      roughness = tf(base.roughness);
      localN = base.localN;
      if (TER_SURFACES_ACTIVE && surfaceMat.flags.x > 0.0 && shoreWater <= 0.5) {
        let surfMatId = tcPassClassifySurfaceId(shoreWater, base.albedo, base.roughness, localN.z);
        let surfMoisture = tcPassSurfaceMoisture(waterClearanceM, localN.z);
        let tintRes = tcEvaluateNearTintFallback(waterClearanceM, localN, base.albedo, base.roughness, surfMoisture, surfMatId);
        albedo = tv3(tintRes.albedo);
        roughness = tf(tintRes.roughness);
        localN = tintRes.localN;
      }
    }`;

  return /* wgsl */ `
@fragment
fn ${fnName}(in: VOut) -> @location(0) vec4<f32> {
  // Derivatives must execute in uniform control flow before water early-outs or clipmap branches.
${clipCoordDecl}
  var rimFwS: f32 = 0.12;
  var rimFwH: f32 = 0.12;
  if (TER_HAS_RIM_FACE) {
    rimFwS = max(fwidth(in.detailCoord.x), 0.12);
    rimFwH = max(fwidth(in.rimState.y), 0.12);
  }
  var rawSignedFw: f32 = 0.04;
  if (TER_HAS_WATER) {
    rawSignedFw = max(fwidth(in.waterState.z), 0.04);
  }
  let waterClearanceM = in.waterState.x;
  let rawSignedH = select(waterClearanceM, in.waterState.z, TER_HAS_WATER);
  let dist2 = dot(in.camRelPos, in.camRelPos);
  let invDist = inverseSqrt(max(dist2, 1e-8));
  let distM = dist2 * invDist;
  var suppressFrac: f32 = 0.0;
  var farContourBlend: f32 = 0.0;
  var shoreWater: f32 = 0.0;
  if (TER_HAS_WATER) {
    let waterMask = clamp(in.waterState.y, 0.0, 1.0);
    let farOceanBlend = max(smoothstep(1600.0, 3600.0, distM), terrain.ocean.y);
    suppressFrac = clamp(in.cylAndMorph.w, 0.0, 1.0) * (1.0 - farOceanBlend);
    let closeShoreWater = waterMask * (1.0 - smoothstep(0.01, 0.15, waterClearanceM));
    let contourWater = select(1.0 - smoothstep(-rawSignedFw, 0.0, rawSignedH), 1.0, waterMask >= 0.999) * (1.0 - suppressFrac);
    farContourBlend = max(smoothstep(1800.0, 3500.0, distM), terrain.ocean.y);
    shoreWater = mix(closeShoreWater, contourWater, farContourBlend);
  }
  let cosTheta = in.cylAndMorph.x;
  let sinTheta = in.cylAndMorph.y;
  var albedo: tv3 = tv3(0.0);
  var roughness: tf = tf(0.85);
  var localN = vec3<f32>(0.0, 0.0, 1.0);
  if (TER_HAS_WATER && shoreWater >= 0.9999 && suppressFrac <= 0.0) {
    albedo = tv3(terrain.waterMaterial.rgb);
    roughness = tf(terrain.waterMaterial.a);
  } else {
${surfaceLookup}
  }
  let landClearanceM = mix(waterClearanceM, rawSignedH, farContourBlend * (1.0 - suppressFrac));
  if (TER_SURFACES_ACTIVE) {
    if (TER_HAS_WET && shoreWater < 0.999 && landClearanceM > -0.08 && landClearanceM < 2.25) {
      let wetRamp = 1.0 - smoothstep(0.0, 1.925, max(landClearanceM, 0.0));
      let safeWetRamp = max(wetRamp, 0.0);
      let surfWetShore = tf((1.0 - shoreWater) * sqrt(safeWetRamp * sqrt(safeWetRamp)) * smoothstep(-0.08, 0.0, landClearanceM) * (1.0 - smoothstep(0.18, 0.48, 1.0 - localN.z)) * clamp(surfaceMat.flags.x, 0.0, 1.0));
      albedo *= mix(tf(1.0), tf(0.46), surfWetShore);
      roughness = mix(roughness, tf(0.16), surfWetShore * tf(0.90));
    }
  } else if (shoreWater < 0.999 && landClearanceM > -0.08 && landClearanceM < 1.5) {
    let sxy2 = max(0.0, 1.0 - localN.z * localN.z) / max(localN.z * localN.z, 0.05);
    let wetShoreBand = tf(1.0 - shoreWater) * (tf(1.0) - smoothstep(tf(0.0), tf(1.5), tf(max(landClearanceM, 0.0)))) * smoothstep(tf(-0.08), tf(0.0), tf(landClearanceM)) * (tf(1.0) - smoothstep(tf(0.22), tf(0.48), tf(sxy2)));
    albedo *= mix(tf(1.0), tf(0.72), wetShoreBand);
    roughness = mix(roughness, tf(0.22), wetShoreBand * tf(0.85));
  }
  var N = normalize(vec3<f32>(localN.x * cosTheta - localN.z * sinTheta, localN.y, localN.x * sinTheta + localN.z * cosTheta));
`;
}

/** Composes the compute shader WGSL for TerrainClipmapBaker (`@group(0)` tile cache, `@group(1)` surfaces). */
export function buildTerrainClipmapBakerWgsl(): string {
  const mat1 = terrainMaterialRaw
    .replace(/@group\(3\)\s+@binding\(/g, '@group(1) @binding(')
    .replace('override TER_MAX_2_LAYERS: bool = false;', 'override TER_MAX_2_LAYERS: bool = true;')
    .replace(
      'override TER_HAS_NORMAL_ROUGHNESS: bool = true;',
      'override TER_HAS_NORMAL_ROUGHNESS: bool = false;',
    );
  return composeWgsl(
    FRAME_UNIFORMS_WGSL,
    SEASON_LOOK_WGSL,
    OCTAHEDRAL_WGSL,
    mat1,
    terrainBakerBodyWgsl,
  );
}

/** Composes the TerrainPass fragment+vertex WGSL module for `materialClipmap: true`. */
export function buildTerrainClipmapShaderWgsl(useShaderF16 = false): string {
  const fsIdx = terrainWgsl.indexOf(TERRAIN_FS_ANCHOR);
  const tailIdx = terrainWgsl.indexOf(TERRAIN_TAIL_ANCHOR);
  if (fsIdx < 0 || tailIdx < 0) {
    throw new Error('terrain.wgsl clipmap slice anchors not found');
  }
  const vertAndBase = terrainWgsl
    .slice(0, fsIdx)
    .replace(TERRAIN_POS_ANCHOR, TERRAIN_POS_INVARIANT);
  const commonTail = terrainWgsl.slice(tailIdx);
  if (!commonTail.includes(TERRAIN_LIT_ANCHOR)) {
    throw new Error('terrain.wgsl lighting hook anchor not found');
  }
  const nearFs = `${buildClipmapFsPreamble(false)}\n${commonTail.replace(TERRAIN_LIT_ANCHOR, TERRAIN_LIT_CLIPMAP_NEAR)}`;
  const farFs = `${buildClipmapFsPreamble(true)}\n${commonTail.replace(TERRAIN_LIT_ANCHOR, TERRAIN_LIT_CLIPMAP_FAR)}`;
  let composed = composeWgsl(
    FRAME_UNIFORMS_WGSL,
    SEASON_LOOK_WGSL,
    OCTAHEDRAL_WGSL,
    OCEAN_SURFACE_WGSL,
    ambientSampleWgsl(AMBIENT_BIND_GROUP),
    shadowAtWgsl(1, useShaderF16),
    buildAnalyticalSurfaceMaterialWgsl(3, 4),
    terrainClipmapFsHelpersWgsl,
    terrainSampleWgsl,
    vertAndBase,
    nearFs,
    farFs,
  );
  if (useShaderF16) {
    if (!composed.includes(F16_MATERIAL_ALIASES) || !composed.includes(F16_TERRAIN_ALIASES)) {
      throw new Error('terrain clipmap shader f16 aliases not found');
    }
    composed = `enable f16;\n${composed
      .replace(F16_MATERIAL_ALIASES, F16_MATERIAL_ALIASES_ENABLED)
      .replace(F16_TERRAIN_ALIASES, F16_TERRAIN_ALIASES_ENABLED)}`;
  }
  return composed;
}
