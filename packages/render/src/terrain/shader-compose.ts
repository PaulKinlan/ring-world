// WGSL shader composition for TerrainPass: injects invariant clip position,
// ambientAt/shadowAt/surfaceMat hooks, M1 fsM1 and far surfaces specializations,
// and optional shader-f16 precision aliases.
import { FRAME_UNIFORMS_WGSL } from '@arcward/core';
import { AMBIENT_BIND_GROUP, ambientSampleWgsl } from '../ambient/resources.ts';
import { SEASON_LOOK_WGSL } from '../season-look/index.ts';
import { shadowAtWgsl } from '../shadows/shadow-at.ts';
import { composeWgsl, OCTAHEDRAL_WGSL } from '../wgsl/index.ts';
import { DEFAULT_SURFACE_BIND_GROUP, terrainMaterialWgsl } from './materials/index.ts';
import TERRAIN_PREPASS_WGSL from './prepass.wgsl?raw';
import TERRAIN_SURFACE_HELPERS_WGSL from './surface-helpers.wgsl?raw';
import terrainWgsl from './terrain.wgsl?raw';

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
const TERRAIN_SURFACE_GRAD_PREFIX = [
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
].join('\n');
const TERRAIN_NORMAL_HOOKED = [
  '  var localN = normalize(vec3<f32>(-slope.x, -slope.y, 1.0));',
  '  let cosTheta = in.cylAndMorph.x;',
  '  let sinTheta = in.cylAndMorph.y;',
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
  '      cavityAo = tf(surfRes.cavityAo);',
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
  '      cavityAo = tf(surfRes.cavityAo);',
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
const TERRAIN_AO_SHADOW_LINES = [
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
];
const TERRAIN_LIT_COLOR_HOOKED = [
  ...TERRAIN_AO_SHADOW_LINES,
  '  let occ = ao * cavityAo;',
  '  let specOcc = mix(tf(1.0), occ, tf(0.75));',
  '  let diffOcc = mix(tf(1.0), cavityAo, tf(0.25));',
  '  let color = ambBase * occ + (diffuse * diffOcc + spec * specOcc) * shadow;',
].join('\n');
const TERRAIN_LIT_COLOR_FAR_HOOKED = [
  '  var shadow: tf = tf(1.0);',
  '  if (ndotl > 0.0 && sunVis > 1e-5) {',
  '    shadow = tf(shadowAtFar(in.camRelPos, N));',
  '  }',
  '  let color = ambBase + (diffuse + spec) * shadow;',
].join('\n');

const TERRAIN_LAND_SPEC_ANCHOR = [
  '        let r2Spec = f32(roughness * roughness);',
  '        let a = clamp(mix(0.10, 0.28, r2Spec) + 0.04 * smoothstep(90.0, 1200.0, distM), 0.10, 0.55);',
  '        let a2 = a * a;',
  '        let ndh = f32(ndoth);',
  '        let denom = ndh * ndh * (a2 - 1.0) + 1.0;',
  '        let ndotvL = clamp(dot(Nh, Vh), tf(0.001), tf(1.0));',
  '        let vdoth = clamp(dot(Vh, Hh), tf(0.0), tf(1.0));',
  '        let omvh = tf(1.0) - vdoth;',
  '        let omvh2 = omvh * omvh;',
  '        // Roughness-attenuated grazing F90 avoids glossy sheen on matte dry turf/soil while preserving',
  '        // full F0=0.04..1.0 Schlick Fresnel on smooth/wet terrain (roughness < 0.45).',
  '        let f90L = mix(tf(1.0), tf(0.14), roughness * roughness);',
  '        let fresnelL = tf(0.04) + (f90L - tf(0.04)) * (omvh2 * omvh2 * omvh);',
  '        let roughSpecScale = mix(tf(1.0), tf(0.45), smoothstep(tf(0.45), tf(0.90), roughness));',
  '        let kG = clamp(f32(roughness) * 0.35 + 0.12, 0.15, 0.48);',
  '        let visDenom = max(mix(f32(ndotlH), 1.0, kG) * mix(f32(ndotvL), 1.0, kG), 0.08);',
  '        // Single f32 reciprocal avoids denom^2 underflow in f16 and trims Metal 3 VGPR pressure.',
  '        let ctTerm = min((a2 * 0.318309886) / (denom * denom * 4.0 * visDenom) * f32(fresnelL) * f32(ndotlH) * 0.95, 6.0);',
  '        let farSpecCalm = tf(1.0 - smoothstep(180.0, 1200.0, distM) * 0.55);',
  '        let lowSpecFade = select(tf(1.0), tf(1.0 - smoothstep(1600.0, 2500.0, distM)), TER_LOW_QUALITY);',
  '        landSpec = sunCol * (tf(ctTerm) * roughSpecScale * farSpecCalm * lowSpecFade * sunVisH);',
].join('\n');

const TERRAIN_LAND_SPEC_M1 = [
  '        let r2 = roughness * roughness;',
  '        let shininess = mix(tf(96.0), tf(4.0), r2);',
  '        let farSpecCalm = tf(1.0 - smoothstep(180.0, 1200.0, distM) * 0.55);',
  '        let lowSpecFade = select(tf(1.0), tf(1.0 - smoothstep(1600.0, 2500.0, distM)), TER_LOW_QUALITY);',
  '        let specWeight = mix(tf(0.32), tf(0.02), roughness) * farSpecCalm * lowSpecFade;',
  '        landSpec = sunCol * (exp2(log2(ndoth) * shininess) * specWeight * sunVisH);',
].join('\n');

const TERRAIN_LIT_COLOR_M1_HOOKED = [
  ...TERRAIN_AO_SHADOW_LINES,
  '  let color = shadedAlbedo * hemi * ao + (diffuse + spec) * shadow;',
].join('\n');

const TERRAIN_CANOPY_BUMP_ANCHOR = '  let bumpFade = sm_f(1.0 - smoothstep(1800.0, 6000.0, d));';
const TERRAIN_CANOPY_BUMP_HOOKED = [
  '  var bumpFade = sm_f(1.0 - smoothstep(1800.0, 6000.0, d));',
  '  if (TER_LOW_QUALITY) {',
  '    bumpFade = sm_f(1.0 - smoothstep(700.0, 1200.0, d));',
  '  }',
].join('\n');

const TERRAIN_FS_ENTRY_ANCHOR = '@fragment\nfn fs(in: VOut) -> @location(0) vec4<f32> {';
const TERRAIN_FS_M1_ANCHOR = '@fragment\nfn fsM1(in: VOut) -> @location(0) vec4<f32> {';
const TERRAIN_FS_SURFACES_FAR_ANCHOR =
  '@fragment\nfn fsSurfacesFar(in: VOut) -> @location(0) vec4<f32> {';
const TERRAIN_WINDOW_CUTOUT_BLOCK = [
  '  if (TER_HAS_WINDOW_CUTOUT && terrain.detail.z > 0.0) {',
  '    let wPhase = fract(in.waterState.w);',
  '    if (wPhase > 0.5125 && wPhase < 0.9875) {',
  '      discard;',
  '    }',
  '  }',
].join('\n');
const TERRAIN_LAYER_ANCHOR = '  let layer = in.layerInfo.x;';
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
  if (!terrainWgsl.includes(TERRAIN_LAND_SPEC_ANCHOR)) {
    throw new Error('terrain.wgsl land spec anchor not found');
  }
  const fsIdx = terrainWgsl.indexOf(TERRAIN_FS_ENTRY_ANCHOR);
  if (fsIdx < 0) {
    throw new Error('terrain.wgsl fs entry anchor not found');
  }
  const farFsRaw = terrainWgsl.slice(fsIdx);
  if (!farFsRaw.includes(TERRAIN_WINDOW_CUTOUT_BLOCK) || !farFsRaw.includes(TERRAIN_LAYER_ANCHOR)) {
    throw new Error('terrain.wgsl cutout/layer anchors not found');
  }
  const hoistCutout = (src: string, prefix = ''): string =>
    src
      .replace(TERRAIN_WINDOW_CUTOUT_BLOCK, '')
      .replace(
        TERRAIN_LAYER_ANCHOR,
        `${prefix ? `${prefix}\n` : ''}${TERRAIN_WINDOW_CUTOUT_BLOCK}\n${TERRAIN_LAYER_ANCHOR}`,
      );
  const hooked = hoistCutout(terrainWgsl, TERRAIN_SURFACE_GRAD_PREFIX)
    .replace(TERRAIN_POS_ANCHOR, TERRAIN_POS_INVARIANT)
    .replace(TERRAIN_DETAIL_ANCHOR, TERRAIN_DETAIL_ZERO)
    .replace(TERRAIN_NORMAL_ANCHOR, TERRAIN_NORMAL_HOOKED)
    .replace(TERRAIN_LIT_COLOR_ANCHOR, TERRAIN_LIT_COLOR_HOOKED);
  // Dedicated M1 entry point avoids compiling evaluateTerrainSurfaceGrad when surfaces are off (#794).
  const hookedM1Fs = hoistCutout(farFsRaw)
    .replace(TERRAIN_FS_ENTRY_ANCHOR, TERRAIN_FS_M1_ANCHOR)
    .replace(TERRAIN_NORMAL_ANCHOR, TERRAIN_NORMAL_M1_ROTATED)
    .replace(TERRAIN_LAND_SPEC_ANCHOR, TERRAIN_LAND_SPEC_M1)
    .replace(TERRAIN_LIT_COLOR_ANCHOR, TERRAIN_LIT_COLOR_M1_HOOKED);
  // Far surfaces entry point (>= 374 m) omits @group(3) texture fetches, triplanar loops, and ambientAt.
  // Option B window discard runs cleanly right after rawSignedFw fwidth() in fs, fsM1, and
  // fsSurfacesFar so discarded fragments skip material/slope fetches, surface eval, and lighting (#6263).
  const hookedSurfacesFarFs = hoistCutout(farFsRaw)
    .replace(TERRAIN_FS_ENTRY_ANCHOR, TERRAIN_FS_SURFACES_FAR_ANCHOR)
    .replace(TERRAIN_DETAIL_ANCHOR, TERRAIN_DETAIL_ZERO)
    .replace(TERRAIN_NORMAL_ANCHOR, TERRAIN_NORMAL_SURFACES_FAR_HOOKED)
    .replace(TERRAIN_LIT_COLOR_ANCHOR, TERRAIN_LIT_COLOR_FAR_HOOKED);
  const baseMaterialWgsl = terrainMaterialWgsl(DEFAULT_SURFACE_BIND_GROUP);
  if (!baseMaterialWgsl.includes(TERRAIN_CANOPY_BUMP_ANCHOR)) {
    throw new Error('terrain-material.wgsl canopy bump anchor not found');
  }
  const hookedMaterialWgsl = baseMaterialWgsl.replace(
    TERRAIN_CANOPY_BUMP_ANCHOR,
    TERRAIN_CANOPY_BUMP_HOOKED,
  );
  let composed = composeWgsl(
    FRAME_UNIFORMS_WGSL,
    SEASON_LOOK_WGSL,
    OCTAHEDRAL_WGSL,
    ambientSampleWgsl(AMBIENT_BIND_GROUP),
    shadowAtWgsl(1, useShaderF16),
    hookedMaterialWgsl,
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
