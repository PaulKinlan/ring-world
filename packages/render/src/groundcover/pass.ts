// Procedural ground cover render pass (order 240, behind `?flags=render-ground-cover`).
// Runs a fast compute scatter/cull pass (`scatter.wgsl`) over world-anchored 0.5 m cells
// sampling terrain height, slope, and material 2D texture arrays, followed by one indirect
// draw (`groundcover.wgsl`) of fanned curved blade clumps.
import type { GroundcoverSpecies } from '@arcward/content';
import {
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
  SIM_TICK_MS,
  TILE_BASE_M,
  type TileData,
} from '@arcward/core';
import { ringKey as computeRingKey } from '@arcward/ringspec';
import { AMBIENT_BIND_GROUP, AmbientResources, ambientSampleWgsl } from '../ambient/resources.ts';
import { deviceHasSubgroups } from '../device/subgroups.ts';
import {
  applySharedColorViewport,
  type FrameHookPass,
  type HifiFrameContext,
} from '../frame/hifi-hooks.ts';
import { deltaAlong, ringFraction } from '../frame/view.ts';
import { ShadowResources } from '../shadows/resources.ts';
import { shadowAtWgsl } from '../shadows/shadow-at.ts';
import { DEFAULT_TERRAIN_MATERIALS, type TerrainMaterialColor } from '../terrain/materials.ts';
import type { TileJobClient } from '../terrain/stream.ts';
import foliageWgsl from '../vegetation-look/foliage.wgsl?raw';
import { type Vec2Tuple, wrapWindOriginSU } from '../vegetation-look/wind.ts';
import windWgsl from '../vegetation-look/wind.wgsl?raw';
import { composeWgsl, OCTAHEDRAL_WGSL } from '../wgsl/index.ts';
import {
  CELLS_PER_HA,
  clumpAmplitude,
  computeGridFrameInto,
  computeWindPhasesInto,
  createGridFrame,
  groundCoverOneillBandPairCount,
  isGroundCoverPosInOneillWindow,
  isGroundCoverSpanStrictlyInOneillWindow,
  MAX_GROUNDCOVER_SPEED_MPS,
} from './cell.ts';
import groundcoverWgsl from './groundcover.wgsl?raw';
import {
  BLADE_VERTEX_STRIDE_BYTES,
  buildClumpMesh,
  buildRockMesh,
  type ClumpMeshData,
  clumpSliceForQuality,
  ROCK_VERTEX_STRIDE_BYTES,
  type RockMeshData,
  rockSliceForQuality,
} from './mesh.ts';
import rockWgsl from './rock.wgsl?raw';
import scatterWgsl from './scatter.wgsl?raw';
import { GROUNDCOVER_SEASON_LOOK_MIRROR_WGSL } from './season.ts';
import {
  packMaterialClassifiers,
  packSpeciesUniforms,
  resolveGroundCoverSpecies,
  SPECIES_BLOCK_FLOATS,
} from './species.ts';
import {
  FallbackTerrainSource,
  fillTileWindowUniforms,
  type GroundCoverTerrainSource,
} from './terrain-source.ts';

export { groundCoverOneillBandPairCount, isGroundCoverPosInOneillWindow };

export const flag = 'render-ground-cover';

const GPU_STAGE_VERTEX = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.VERTEX : 1;
const GPU_STAGE_FRAGMENT = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.FRAGMENT : 2;
const GPU_STAGE_COMPUTE = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.COMPUTE : 4;
const GPU_BUF_MAP_READ = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.MAP_READ : 0x0001;
const GPU_BUF_COPY_SRC = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.COPY_SRC : 0x0004;
const GPU_BUF_COPY_DST = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.COPY_DST : 0x0008;
const GPU_BUF_INDEX = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.INDEX : 0x0010;
const GPU_BUF_VERTEX = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.VERTEX : 0x0020;
const GPU_BUF_UNIFORM = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.UNIFORM : 0x0040;
const GPU_BUF_STORAGE = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.STORAGE : 0x0080;
const GPU_BUF_INDIRECT = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.INDIRECT : 0x0100;
const GPU_MAP_READ = typeof GPUMapMode !== 'undefined' ? GPUMapMode.READ : 1;

/** Hue-preserving HDR radiance cap enforced on groundcover blades, blooms, pollen, and rocks. */
export const GROUNDCOVER_HDR_CAP = 3.2;

export const GROUNDCOVER_F32_ALIASES_WGSL = [
  'alias gcf16 = f32;',
  'alias gcvec2 = vec2<f32>;',
  'alias gcvec3 = vec3<f32>;',
  'alias gcvec4 = vec4<f32>;',
].join('\n');

export const GROUNDCOVER_F16_ALIASES_WGSL = [
  'enable f16;',
  'alias gcf16 = f16;',
  'alias gcvec2 = vec2<f16>;',
  'alias gcvec3 = vec3<f16>;',
  'alias gcvec4 = vec4<f16>;',
].join('\n');

/** Max surviving clump instances compacted per frame (`65,536 * 48 B = 3.0 MB`). */
const MAX_CLUMP_INSTANCES = 65_536;
const CLUMP_INSTANCE_BYTES = 48;
/** Max surviving rock/boulder instances compacted per frame (`8,192 * 48 B = 384 KB`). */
const MAX_ROCK_INSTANCES = 8_192;
const ROCK_INSTANCE_BYTES = 48;
const INDIRECT_ARGS_BYTES = 20;

const PARAMS_OFF_GRID_INFO = 0;
const PARAMS_OFF_GRID_CELL_INFO = 4;
const PARAMS_OFF_GRID_DIMS = 8;
const PARAMS_OFF_WORLD = 12;
const PARAMS_OFF_CAM_FWD = 16;
const PARAMS_OFF_TILES = 20;
const PARAMS_OFF_MATERIALS = PARAMS_OFF_TILES + 25 * 4; // 120 (5x5 tile window)
const PARAMS_OFF_MAT_META = PARAMS_OFF_MATERIALS + 32; // 152
const PARAMS_OFF_SPECIES = PARAMS_OFF_MAT_META + 4; // 156
const PARAMS_OFF_WIND = PARAMS_OFF_SPECIES + SPECIES_BLOCK_FLOATS; // 316
const PARAMS_OFF_PREV_WIND = PARAMS_OFF_WIND + 4; // 320 (xyz: prev origin wind phases, w: prev windStrength)
const PARAMS_OFF_WIND_ORIGIN = PARAMS_OFF_PREV_WIND + 4; // 324 (xy: wrapped world wind origin mod 1024 m)
const PARAMS_OFF_ONEILL_WINDOW = PARAMS_OFF_WIND_ORIGIN + 4; // 328 (O'Neill Option B window-strip params)
const PARAMS_FLOATS = PARAMS_OFF_ONEILL_WINDOW + 4; // 332
const PARAMS_BYTES = PARAMS_FLOATS * 4; // 1328

const WATER_LEVEL_M = 0;

const GC_POS_ANCHOR = '  @builtin(position) pos: vec4<f32>,';
const GC_POS_INVARIANT = '  @invariant @builtin(position) pos: vec4<f32>,';
const GC_WIND_ANCHOR = [
  '  let dsCam = select(bladeCamS + localS, pollenDsCam, isPollen);',
  '  let duCam = select(bladeCamU + localU, pollenDuCam, isPollen);',
  '  let wpH = select(groundH + slopeLift + localH, pollenWpH, isPollen);',
].join('\n');
const GC_WIND_HOOKED = [
  '  let windDist2 = rootCamS * rootCamS + rootCamU * rootCamU;',
  '  var sharedWind = vec3<f32>(0.0);',
  '  if (!isPollen && motionScale > 0.0 && lv > 0.0 && bladeHeight > 0.0 && windDist2 <= 2304.0) {',
  '    let windWorldSU = (params.windOrigin.xy + frame.originToCamera.xy) + vec2<f32>(bladeCamS, bladeCamU);',
  '    sharedWind = windBladeDisplacement(windWorldSU, bladeHeight, lv, 1.0, angleU, frame.wind) * (motionScale * select(1.0, 0.08, isLitter));',
  '  }',
  '  let dsCam = select(bladeCamS + localS + sharedWind.x, pollenDsCam, isPollen);',
  '  let duCam = select(bladeCamU + localU + sharedWind.y, pollenDuCam, isPollen);',
  '  let wpH = select(groundH + slopeLift + localH + sharedWind.z, pollenWpH, isPollen);',
].join('\n');
const GC_LIT_BEGIN_MARKER = '  // @gc-lit-begin';
const GC_LIT_END_MARKER = '  // @gc-lit-end';
const GC_FOLIAGE_BEGIN_MARKER = '// @gc-foliage-begin';
const GC_FOLIAGE_END_MARKER = '// @gc-foliage-end';
const GC_LIT_BLOCK_HOOKED = [
  '  let sunPeak = max(sunCol.r, max(sunCol.g, sunCol.b));',
  '  // Hue-preserving f16 cap (<= 2048) guarantees grass/pollen f16 radiance stays <= 28000 < 65504 even under 1e6 star radiance.',
  '  let sunDirectH = gcvec3(sunCol * select(1.0, 2048.0 / max(sunPeak, 2048.0), sunPeak > 2048.0));',
  '  if (ao < 0.0) {',
  '    let shimmerH = gcf16(min(-ao, 2.0));',
  '    let backDotH = max(gcf16(-dot(V, L)), gcf16(0.0));',
  '    let forwardMieH = backDotH * backDotH;',
  '    let shH = gcf16(clamp(shadowAt(in.camRelPos, vec3<f32>(0.0, 0.0, 1.0)), 0.0, 1.0));',
  '    let pollenWeightH = sunVisH * (gcf16(0.45) + gcf16(0.95) * shH) * (gcf16(0.95) + gcf16(1.45) * forwardMieH) * shimmerH;',
  '    let pollenLit = vec3<f32>((colH * pollenWeightH) * sunDirectH);',
  '    return vec4<f32>(gcHdrClamp(pollenLit), 1.0);',
  '  }',
  '  let invScreen = select(frame.viewport.zw, frame.internalSize.zw, frame.internalSize.x > 0.5 && frame.internalSize.y > 0.5);',
  '  let screenUv = in.pos.xy * invScreen;',
  '  let occH = gcf16(clamp(ambientAt(screenUv, 1.0, distM), 0.0, 2.0));',
  '  let aoH = gcf16(clamp(ao, 0.0, 2.0));',
  '  var color = vec3<f32>(albH * gcvec3(hemi) * (occH * aoH));',
  '  if (sunVis > 1e-4) {',
  '    let sh = shadowAt(in.camRelPos, N);',
  '    if (sh > 0.0) {',
  '      let wrapDiffuseH = max(gcf16(0.0), (gcf16(rawNdotL) + gcf16(0.65)) * gcf16(1.0 / 1.65));',
  '      let vDotL = dot(V, L);',
  '      // |V + L|^2 for unit V and L, shared by the blade highlight and the foliage sheen.',
  '      let hvLen2 = 2.0 + 2.0 * vDotL;',
  '      let invHv = inverseSqrt(max(hvLen2, 1e-10));',
  '      var specWeightH = gcf16(0.0);',
  '      var translucentH = gcvec3(gcf16(0.0));',
  '      var tipRimH = gcvec3(gcf16(0.0));',
  '      if (lv > 1e-4) {',
  '        let lvH = gcf16(clamp(lv, 0.0, 1.0));',
  '        if (vLen2 < 1225.0) {',
  '          let nDotHVec = rawNdotL + curNdotV;',
  '          if (hvLen2 > 1e-8 && nDotHVec > 0.0) {',
  '            let ndothH = min(gcf16(nDotHVec * invHv), gcf16(1.0));',
  '            if (ndothH > gcf16(0.35)) {',
  '              let h2 = ndothH * ndothH;',
  '              let h4 = h2 * h2;',
  '              let h8 = h4 * h4;',
  '              specWeightH = h8 * h8 * gcf16(0.06) * sunVisH * lvH;',
  '            }',
  '          }',
  '        }',
  '        let backDot = max(-vDotL, 0.0);',
  '        if (backDot > 1e-4) {',
  '          let backCube = gcf16(backDot * backDot * backDot);',
  '          translucentH =',
  '            colH * gcvec3(gcf16(1.1), gcf16(1.25), gcf16(0.55)) * sunColH * (backCube * sunVisH * gcf16(0.55) * lvH);',
  '        }',
  '        let tipMask = smoothstep(gcf16(0.45), gcf16(0.98), lvH);',
  '        let omv = clamp(gcf16(1.0) - gcf16(curNdotV), gcf16(0.0), gcf16(1.0));',
  '        let tipFresnel = omv * omv * omv;',
  '        tipRimH =',
  '          mix(albH, sunColH, gcf16(0.45)) * sunColH * (tipMask * tipFresnel * sunVisH * gcf16(0.22));',
  '      }',
  '      let directBladeH = (albH * (wrapDiffuseH * sunVisH * gcf16(2.15)) + gcvec3(specWeightH)) * sunDirectH;',
  '      let shAoH = gcf16(min(sh, 1.0)) * aoH;',
  '      let baseLit = color + vec3<f32>((directBladeH + translucentH + tipRimH) * shAoH);',
  `      ${GC_FOLIAGE_BEGIN_MARKER}`,
  '      // shadeFoliage(baseLit, alb, N, V, L, sunCol * sunVis, 0.35, sh) specialised for blades:',
  '      // N, V and L are already unit and dot(N, V), dot(N, L), dot(V, L) and |V + L| are known,',
  '      // so the three re-normalisations and the half and back vectors reduce to scalars.',
  '      color = max(baseLit, vec3<f32>(0.0));',
  '      let fSun = max(sunCol * sunVis, vec3<f32>(0.0));',
  '      if (dot(fSun, fSun) > 1e-12) {',
  '        const F_TRANS: f32 = 1.0 - 0.35;',
  '        var fN = N;',
  '        var fNdotV = curNdotV;',
  '        var fNdotL = rawNdotL;',
  '        if (curNdotV < 0.0) {',
  '          fN = foliageSafeNormalize(N - 1.4 * curNdotV * V, -N);',
  '          fNdotV = dot(fN, V);',
  '          fNdotL = dot(fN, L);',
  '        }',
  '        let fAlb = max(alb, vec3<f32>(0.0));',
  '        let fWrap = max(fNdotL + 0.48, 0.0) * (1.0 / 1.48);',
  '        let wrapLift = max(fWrap - max(fNdotL, 0.0), 0.0) * (0.58 * F_TRANS);',
  '        // dot(V, -normalize(L + 0.35 N)); |L + 0.35 N|^2 = 1.1225 + 0.7 dot(N, L) >= 0.4225.',
  '        let vNegDotB = -(vDotL + 0.35 * fNdotV);',
  '        var backTerm = 0.0;',
  '        if (vNegDotB > 0.0) {',
  '          let vDotBack = min(vNegDotB * inverseSqrt(1.1225 + 0.7 * fNdotL), 1.0);',
  '          backTerm = vDotBack * (vDotBack * vDotBack * 1.45 + sqrt(vDotBack) * 0.22);',
  '        }',
  '        let revWrap = max(0.40 - fNdotL, 0.0) * (1.0 / 1.40);',
  '        let transAmount = F_TRANS * (0.45 + 0.55 * F_TRANS);',
  '        let fScatter = foliageTransmissionTint(fAlb) * ((backTerm + revWrap * 0.34) * transAmount);',
  '        var sheen = 0.0;',
  '        if (fNdotL > -0.08) {',
  '          let fNdoth = select(1.0, clamp((fNdotL + fNdotV) * invHv, 0.0, 1.0), hvLen2 > 1e-10);',
  '          let fh2 = fNdoth * fNdoth;',
  '          let fh4 = fh2 * fh2;',
  '          let fh16 = fh4 * fh4 * fh4 * fh4;',
  '          let omv = 1.0 - clamp(fNdotV, 0.0, 1.0);',
  '          let sheenMask = smoothstep(-0.08, 0.28, fNdotL) * (0.35 + 0.65 * (omv * omv * omv));',
  '          sheen = fh16 * 0.08 * F_TRANS * sheenMask;',
  '        }',
  '        let fVis = clamp(sh, 0.0, 1.0);',
  '        color = color + (fAlb * wrapLift + fScatter + vec3<f32>(sheen)) * (fSun * fVis * (2.2 * FOLIAGE_INV_PI));',
  '      }',
  `      ${GC_FOLIAGE_END_MARKER}`,
  '    }',
  '  }',
  '  color = gcHdrClamp(color);',
].join('\n');

const GC_PREPASS_WGSL = /* wgsl */ `
// Evaluates windAt once and folds invariant wind terms (dir, perp, wsu, spatialWave, leanAmp,
// oscAmp, scaleH) across current and previous frames for vsPrepass motion vectors (#736).
fn gcWindDispDual(
  worldPos: vec2<f32>,
  bladeHeight: f32,
  lv: f32,
  phase: f32,
  wind: vec4<f32>,
  dtS: f32,
  evalPrev: bool,
) -> mat2x3<f32> {
  let samp = windAt(worldPos, wind);
  let flex = lv * lv;
  let vel = samp.xy;
  let gust = samp.z;
  let velMag2 = dot(vel, vel);
  if (velMag2 < 1e-8 && gust <= 0.0) {
    return mat2x3<f32>(vec3<f32>(0.0), vec3<f32>(0.0));
  }
  let invSpeed = inverseSqrt(max(velMag2, 1e-8));
  let speed = velMag2 * invSpeed;
  let dir = select(vec2<f32>(0.8574929, 0.51449576), vel * invSpeed, speed >= 1e-4);
  let perp = vec2<f32>(-dir.y, dir.x);
  let wsu = windWrapPeriod2(worldPos, WIND_PERIOD_M, INV_WIND_PERIOD_M);
  let spatialWave = wsu.x * 0.24543693 + wsu.y * 0.14726216;
  let meanSpeed = min(length(wind.xy), 18.0);
  let freqs = vec2<f32>(1.35 + 0.14 * meanSpeed, 2.15 + 0.11 * meanSpeed);
  let zM = lv * bladeHeight;
  let leanAmp = min(speed * 0.055, 1.15);
  let oscAmp = (0.045 + 0.028 * min(speed, 14.0)) * (0.35 + 0.65 * gust);
  let scaleH = min(bladeHeight * 0.85, 1.4);
  let zClamp = lv * bladeHeight * 0.38;

  let wtCur = windWrapPeriod2(wind.w * freqs, WIND_TAU, 1.0 / WIND_TAU);
  let swayC = wtCur.x + spatialWave + phase + gust * 1.6 + zM * 0.18;
  let crossC = wtCur.y - spatialWave * 0.75 + phase * 1.37 + gust * 2.2;
  let hC = dir * ((leanAmp + sin(swayC) * oscAmp) * flex) + perp * (cos(crossC) * (oscAmp * 0.45) * flex);
  let r2C = dot(hC, hC);
  let dCur = select(
    vec3<f32>(0.0),
    vec3<f32>(hC.x * scaleH, hC.y * scaleH, -min(r2C * scaleH * 0.32, zClamp)),
    r2C > 0.0,
  );

  var dPrev = vec3<f32>(0.0);
  if (evalPrev) {
    let wtPrev = windWrapPeriod2((wind.w - dtS) * freqs, WIND_TAU, 1.0 / WIND_TAU);
    let swayP = wtPrev.x + spatialWave + phase + gust * 1.6 + zM * 0.18;
    let crossP = wtPrev.y - spatialWave * 0.75 + phase * 1.37 + gust * 2.2;
    let hP = dir * ((leanAmp + sin(swayP) * oscAmp) * flex) + perp * (cos(crossP) * (oscAmp * 0.45) * flex);
    let r2P = dot(hP, hP);
    dPrev = select(
      vec3<f32>(0.0),
      vec3<f32>(hP.x * scaleH, hP.y * scaleH, -min(r2P * scaleH * 0.32, zClamp)),
      r2P > 0.0,
    );
  }
  return mat2x3<f32>(dCur, dPrev);
}

struct PrepassVOut {
  @invariant @builtin(position) pos: vec4<f32>,
  @location(0) camRelPos: vec3<f32>,
  @location(1) nrm: vec3<f32>,
  // Previous frame UV*w with jitter bias pre-folded so fsPrepass only does 1 divide + sub.
  @location(2) prevUvW: vec3<f32>,
};

// Prepass vertex shader sharing invariant clip position with \`vs\`, skipping albedo/AO/bloom
// interpolators, reusing one \`windAt\` lookup across current/previous wind, and projecting
// \`prevClip\` once per vertex.
@vertex
fn vsPrepass(in: VIn, @builtin(instance_index) instIdx: u32) -> PrepassVOut {
  let inst = clumps[instIdx];
  let rootCamS = inst.rootAndHeight.x;
  let rootCamU = inst.rootAndHeight.y;
  let groundH = inst.rootAndHeight.z;
  let cellHeightM = inst.rootAndHeight.w;

  let slope = inst.slopeFadeWidth.xy;
  let baseWidthM = inst.slopeFadeWidth.w;

  let cellSeed = inst.packed.z;
  let angleU = f32(inst.packed.w & 0xffffu) * (1.0 / 65535.0);
  let microKind = (inst.packed.w >> 24u) & 0xffu;
  let isReed = microKind == 1u;
  let isLitter = microKind == 2u;
  let isPollen = microKind == 3u;
  let motionScale = params.windOrigin.z;
  let driftT = params.windOrigin.w * motionScale;

  let bladeIdx = in.bladeVert.x;
  let lv = in.bladeVert.y;
  let side = in.bladeVert.z;
  let radialScale = in.bladeVert.w;

  let bHash = hashU32(cellSeed ^ (u32(bladeIdx) * 0x9e3779b1u + 0x85ebca77u));
  let br0 = hashToUnit(bHash);
  let br1 = hashToUnit(hashU32(bHash ^ 0xc2b2ae3du));

  let bAngle = angleU * TAU + bladeIdx * 2.3999632 + (br0 - 0.5) * 0.65;
  let facing = vec2<f32>(cos(bAngle), sin(bAngle));
  let across = vec2<f32>(-facing.y, facing.x);

  let spreadMul = select(select(1.0, 0.62, isReed), 2.05, isLitter);
  let spreadR = radialScale * (0.04 + 0.09 * br1) * spreadMul;
  const COS_09: f32 = 0.62160997;
  const SIN_09: f32 = 0.78332691;
  let rootOffset = vec2<f32>(
    facing.x * COS_09 - facing.y * SIN_09,
    facing.y * COS_09 + facing.x * SIN_09,
  ) * spreadR;
  let bladeCamS = rootCamS + rootOffset.x;
  let bladeCamU = rootCamU + rootOffset.y;
  let bladeS = bladeCamS + frame.originToCamera.x;
  let bladeU = bladeCamU + frame.originToCamera.y;

  let bladeHeight = cellHeightM * mix(0.68, 1.16, br1);
  var w = baseWidthM * (1.0 - lv * 0.88);
  if (isReed) {
    w = baseWidthM * (1.0 - lv * 0.78 + 0.25 * smoothstep(0.74, 0.96, lv));
  } else if (isLitter) {
    w = baseWidthM * (0.45 + 0.85 * sin(lv * 3.14159265));
  }
  let baseLocalS = across.x * side * w;
  let baseLocalU = across.y * side * w;
  let lv2 = lv * lv;
  var localH = -0.02 + lv * bladeHeight * (1.0 - 0.24 * lv2 * (0.55 + 0.55 * br0));
  if (isReed) {
    localH = -0.02 + lv * bladeHeight * (1.0 - 0.16 * lv2 * (0.45 + 0.45 * br0));
  } else if (isLitter) {
    localH = -0.006 + lv * bladeHeight * (0.48 - 0.34 * lv2) + (1.0 - abs(side)) * 0.008;
  }
  let slopeLift = dot(slope, rootOffset);

  var windDisp: f32 = 0.0;
  var sharedWind = vec3<f32>(0.0);
  var pWindDisp: f32 = 0.0;
  var pSharedWind = vec3<f32>(0.0);
  let windDist2 = rootCamS * rootCamS + rootCamU * rootCamU;
  let evalPrevWind = motionScale > 0.0 && abs(params.worldParams.w) > 1e-6 && windDist2 <= 784.0;
  if (lv > 0.0 && !isPollen) {
    let windStr = params.worldParams.y * motionScale;
    var swayOsc = 0.0;
    if (windStr > 1e-5) {
      let windArg = params.wind.xyz + bladeS * WIND_KS + bladeU * WIND_KU;
      let gust = sin(windArg.x);
      let wave = sin(windArg.y + gust * 1.35);
      let flutter = cos(windArg.z) * 0.2;
      swayOsc = (wave * 0.22 + flutter * 0.08) * windStr;
    }
    if (isLitter) {
      windDisp = (1.65 + 0.95 * br0 + swayOsc * 0.08) * lv * bladeHeight;
    } else if (isReed) {
      windDisp = (0.08 + 0.14 * br0) * lv2 * bladeHeight + (0.20 + swayOsc * 0.92) * lv2 * lv * bladeHeight;
    } else {
      windDisp = (0.24 + 0.22 * br0 + swayOsc) * lv2 * bladeHeight;
    }

    if (evalPrevWind) {
      let pWindStr = params.prevWind.w * motionScale;
      var pSwayOsc = 0.0;
      if (pWindStr > 1e-5) {
        let pWindArg = params.prevWind.xyz + bladeS * WIND_KS + bladeU * WIND_KU;
        let pGust = sin(pWindArg.x);
        let pWave = sin(pWindArg.y + pGust * 1.35);
        let pFlutter = cos(pWindArg.z) * 0.2;
        pSwayOsc = (pWave * 0.22 + pFlutter * 0.08) * pWindStr;
      }
      if (isLitter) {
        pWindDisp = (1.65 + 0.95 * br0 + pSwayOsc * 0.08) * lv * bladeHeight;
      } else if (isReed) {
        pWindDisp = (0.08 + 0.14 * br0) * lv2 * bladeHeight + (0.20 + pSwayOsc * 0.92) * lv2 * lv * bladeHeight;
      } else {
        pWindDisp = (0.24 + 0.22 * br0 + pSwayOsc) * lv2 * bladeHeight;
      }
    }

    if (motionScale > 0.0 && bladeHeight > 0.0 && windDist2 <= 2304.0) {
      let windWorldSU = (params.windOrigin.xy + frame.originToCamera.xy) + vec2<f32>(bladeCamS, bladeCamU);
      let swMul = motionScale * select(1.0, 0.08, isLitter);
      let dual = gcWindDispDual(
        windWorldSU,
        bladeHeight,
        lv,
        angleU,
        frame.wind,
        params.worldParams.w,
        evalPrevWind,
      );
      sharedWind = dual[0] * swMul;
      pSharedWind = dual[1] * swMul;
    }
  }

  var pollenDsCam: f32 = 0.0;
  var pollenDuCam: f32 = 0.0;
  var pollenWpH: f32 = 0.0;
  var pollenPhase: f32 = 0.0;
  var driftS: f32 = 0.0;
  var driftU: f32 = 0.0;
  var driftH: f32 = 0.0;
  if (isPollen) {
    let mHash = hashU32(bHash ^ 0x27d4eb2fu);
    pollenPhase = hashToUnit(mHash) * TAU;
    let mOffS = (br0 - 0.5) * 0.90;
    let mOffU = (br1 - 0.5) * 0.90;
    let mBaseH = cellHeightM * mix(0.45, 1.15, hashToUnit(hashU32(mHash ^ 0x517cc1b7u)));
    driftS = sin(driftT * 0.55 + pollenPhase) * 0.22 * motionScale;
    driftU = cos(driftT * 0.43 + pollenPhase * 1.31) * 0.22 * motionScale;
    driftH = sin(driftT * 0.38 + pollenPhase * 0.73) * 0.14 * motionScale;
    let fleckR = baseWidthM * mix(0.75, 1.25, br1);
    let fy = lv * 2.0 - 1.0;
    let fx = side * (1.0 - abs(fy) * 0.75);
    pollenDsCam = rootCamS + mOffS + driftS + across.x * fx * fleckR;
    pollenDuCam = rootCamU + mOffU + driftU + across.y * fx * fleckR;
    pollenWpH = groundH + mBaseH + driftH + fy * fleckR;
  }

  let localS = baseLocalS + facing.x * windDisp;
  let localU = baseLocalU + facing.y * windDisp;
  let dsCam = select(bladeCamS + localS + sharedWind.x, pollenDsCam, isPollen);
  let duCam = select(bladeCamU + localU + sharedWind.y, pollenDuCam, isPollen);
  let wpH = select(groundH + slopeLift + localH + sharedWind.z, pollenWpH, isPollen);

  let camH = frame.cameraRing.z;
  let invR = 1.0 / max(1000.0, frame.ring.x);
  let theta = dsCam * invR;
  let halfTheta = 0.5 * theta;
  let s1 = sincSafe(theta);
  let s2 = sincSafe(halfTheta);
  let sinTheta = theta * s1;
  let sinHalf = halfTheta * s2;
  let cosTheta = 1.0 - 2.0 * sinHalf * sinHalf;

  let camRelPos = vec3<f32>(
    dsCam * s1 - wpH * sinTheta,
    duCam,
    (wpH - camH) + dsCam * (s2 * sinHalf) - 2.0 * wpH * (sinHalf * sinHalf),
  );

  var prevCamRelPos = camRelPos;
  if (evalPrevWind) {
    if (isPollen) {
      let prevDriftT = (params.windOrigin.w - params.worldParams.w) * motionScale;
      let pDriftS = sin(prevDriftT * 0.55 + pollenPhase) * 0.22 * motionScale;
      let pDriftU = cos(prevDriftT * 0.43 + pollenPhase * 1.31) * 0.22 * motionScale;
      let pDriftH = sin(prevDriftT * 0.38 + pollenPhase * 0.73) * 0.14 * motionScale;
      let dDsR = (pDriftS - driftS) * (1.0 - wpH * invR);
      let dDu = pDriftU - driftU;
      let dH = pDriftH - driftH;
      prevCamRelPos = camRelPos + vec3<f32>(
        dDsR * cosTheta - dH * sinTheta,
        dDu,
        dDsR * sinTheta + dH * cosTheta,
      );
    } else if (lv > 0.0) {
      let dDsR = ((facing.x * pWindDisp + pSharedWind.x) - (facing.x * windDisp + sharedWind.x)) * (1.0 - wpH * invR);
      let dDu = (facing.y * pWindDisp + pSharedWind.y) - (facing.y * windDisp + sharedWind.y);
      let dH = pSharedWind.z - sharedWind.z;
      prevCamRelPos = camRelPos + vec3<f32>(
        dDsR * cosTheta - dH * sinTheta,
        dDu,
        dDsR * sinTheta + dH * cosTheta,
      );
    }
  }

  let bladeLocalN = vec3<f32>(
    -facing.x * 0.35 + across.x * side * 0.25,
    -facing.y * 0.35 + across.y * side * 0.25,
    0.88,
  ) * select(1.0558643, 1.0209383, abs(side) > 0.5);
  let tLen2 = 1.0 + dot(slope, slope);
  let terrainLocalN = vec3<f32>(-slope.x, -slope.y, 1.0) * inverseSqrt(tLen2);
  let nBlend = select(0.55, 0.80, isLitter);
  let rawBlendedN = mix(bladeLocalN, terrainLocalN, nBlend);
  let blendedLocalN = rawBlendedN * inverseSqrt(max(dot(rawBlendedN, rawBlendedN), 1e-8));
  let worldN = vec3<f32>(
    blendedLocalN.x * cosTheta - blendedLocalN.z * sinTheta,
    blendedLocalN.y,
    blendedLocalN.x * sinTheta + blendedLocalN.z * cosTheta,
  );

  let pClip = frame.prevViewProj * vec4<f32>(prevCamRelPos, 1.0);
  let pBias = vec2<f32>(0.5 + frame.jitter.x * 0.5, 0.5 - frame.jitter.y * 0.5);

  var out: PrepassVOut;
  out.pos = frame.viewProj * vec4<f32>(camRelPos, 1.0);
  out.camRelPos = camRelPos;
  out.nrm = worldN;
  out.prevUvW = vec3<f32>(
    pClip.x * 0.5 + pClip.w * pBias.x,
    -pClip.y * 0.5 + pClip.w * pBias.y,
    pClip.w,
  );
  return out;
}

struct PrepassOut {
  @location(0) normalRoughness: vec4<f32>,
  @location(1) motion: vec2<f32>,
};

@fragment
fn fsPrepass(in: PrepassVOut) -> PrepassOut {
  // octEncode is scale-invariant and worldN is unit at all 3 vertices; defer inverseSqrt to
  // back-facing flips only (N.z >= 0.28 guarantees the n.z < 0 fold branch never triggers).
  var N = gcvec3(in.nrm);
  let v = gcvec3(-in.camRelPos);
  let nDotV = dot(N, v);
  if (nDotV < gcf16(0.0)) {
    let nLen2 = dot(N, N);
    if (nLen2 > gcf16(1e-4)) {
      N = N * inverseSqrt(nLen2);
      let nDotVNorm = dot(N, v);
      let invVLen2 = gcf16(1.0) / max(dot(v, v), gcf16(1e-4));
      N = N - (gcf16(1.4) * nDotVNorm * invVLen2) * v;
      N = N * inverseSqrt(max(dot(N, N), gcf16(1e-4)));
    }
  }
  if (N.z < gcf16(0.28)) {
    N.z = gcf16(0.28);
  }
  let octP = N.xy * (gcf16(0.5) / max(abs(N.x) + abs(N.y) + N.z, gcf16(1e-4))) + gcf16(0.5);

  var motionUv = vec2<f32>(2.0, 2.0);
  if (in.prevUvW.z > 1e-6) {
    motionUv = in.pos.xy * frame.internalSize.zw - in.prevUvW.xy / in.prevUvW.z;
  }

  // Flag byte 3 = opaque procedural groundcover foliage.
  var out: PrepassOut;
  out.normalRoughness = vec4<f32>(vec2<f32>(octP), 0.62, 3.0 / 255.0);
  out.motion = motionUv;
  return out;
}
`;

/** Composes groundcover.wgsl with invariant clip position, optional shader-f16, and the 4 M1.5 hooks (`vs` + `fs`). */
export function buildGroundCoverShaderWgsl(useF16 = false): string {
  for (const [label, anchor] of [
    ['position output', GC_POS_ANCHOR],
    ['wind hook', GC_WIND_ANCHOR],
    ['lighting hook start', GC_LIT_BEGIN_MARKER],
    ['lighting hook end', GC_LIT_END_MARKER],
  ] as const) {
    if (!groundcoverWgsl.includes(anchor)) {
      throw new Error(`groundcover.wgsl ${label} anchor not found`);
    }
  }
  const litStart = groundcoverWgsl.indexOf(GC_LIT_BEGIN_MARKER);
  const litEnd = groundcoverWgsl.indexOf(GC_LIT_END_MARKER);
  if (litEnd < litStart) {
    throw new Error('groundcover.wgsl lighting block markers inverted');
  }
  const withLit =
    groundcoverWgsl.slice(0, litStart) +
    GC_LIT_BLOCK_HOOKED +
    groundcoverWgsl.slice(litEnd + GC_LIT_END_MARKER.length);
  const hooked = withLit
    .replace(GC_POS_ANCHOR, GC_POS_INVARIANT)
    .replace(GC_WIND_ANCHOR, GC_WIND_HOOKED);
  return composeWgsl(
    useF16 ? GROUNDCOVER_F16_ALIASES_WGSL : GROUNDCOVER_F32_ALIASES_WGSL,
    FRAME_UNIFORMS_WGSL,
    GROUNDCOVER_SEASON_LOOK_MIRROR_WGSL,
    OCTAHEDRAL_WGSL,
    ambientSampleWgsl(AMBIENT_BIND_GROUP),
    shadowAtWgsl(1, useF16),
    foliageWgsl,
    windWgsl,
    hooked,
  );
}

/** Slim prepass-only WGSL for grass (`vsPrepass` + `fsPrepass`), omitting shadowAt/ambientAt/foliageWgsl. */
export function buildGroundCoverPrepassShaderWgsl(useF16 = false): string {
  const vsIdx = groundcoverWgsl.indexOf('@vertex');
  if (vsIdx < 0) {
    throw new Error('groundcover.wgsl @vertex anchor not found');
  }
  const prepassPrelude = groundcoverWgsl.slice(0, vsIdx);
  return composeWgsl(
    useF16 ? GROUNDCOVER_F16_ALIASES_WGSL : GROUNDCOVER_F32_ALIASES_WGSL,
    FRAME_UNIFORMS_WGSL,
    OCTAHEDRAL_WGSL,
    windWgsl,
    prepassPrelude,
    GC_PREPASS_WGSL,
  );
}

/** Composes rock.wgsl with optional shader-f16, FrameUniforms, octahedral normals, ambientAt, and shadowAt hooks (`vsRock` + `fsRock`). */
export function buildGroundCoverRockShaderWgsl(useF16 = false): string {
  const prepassIdx = rockWgsl.indexOf('fn vsRockPrepass');
  const litRock =
    prepassIdx >= 0
      ? rockWgsl.slice(0, rockWgsl.lastIndexOf('@vertex', prepassIdx)).trimEnd()
      : rockWgsl;
  return composeWgsl(
    useF16 ? GROUNDCOVER_F16_ALIASES_WGSL : GROUNDCOVER_F32_ALIASES_WGSL,
    FRAME_UNIFORMS_WGSL,
    OCTAHEDRAL_WGSL,
    ambientSampleWgsl(AMBIENT_BIND_GROUP),
    shadowAtWgsl(1, useF16),
    litRock,
  );
}

const SCATTER_WG_DECLS = [
  'var<workgroup> wgClumpCount: atomic<u32>;',
  'var<workgroup> wgClumpBase: u32;',
].join('\n');

const SCATTER_BARRIER_COMPACT = [
  '  if (lid == 0u) {',
  '    atomicStore(&wgClumpCount, 0u);',
  '  }',
  '  workgroupBarrier();',
  '',
  '  var localClump = 0u;',
  '  if (hasClump) {',
  '    localClump = atomicAdd(&wgClumpCount, 1u);',
  '  }',
  '  workgroupBarrier();',
  '',
  '  if (lid == 0u) {',
  '    let cc = atomicLoad(&wgClumpCount);',
  '    if (cc > 0u) {',
  '      wgClumpBase = atomicAdd(&indirect.instanceCount, cc);',
  '    }',
  '  }',
  '  workgroupBarrier();',
  '',
  '  if (hasClump) {',
  '    let outIdx = wgClumpBase + localClump;',
  '    if (outIdx < maxClumps) {',
  '      outClumps[outIdx] = clumpInst;',
  '    }',
  '  }',
].join('\n');

const SCATTER_SUBGROUP_COMPACT = [
  '  let hasVal = select(0u, 1u, hasClump);',
  '  let sgCount = subgroupAdd(hasVal);',
  '  let sgRank = subgroupExclusiveAdd(hasVal);',
  '  var sgBase: u32 = 0u;',
  '  if (subgroupElect() && sgCount > 0u) {',
  '    sgBase = atomicAdd(&indirect.instanceCount, sgCount);',
  '  }',
  '  let outIdx = subgroupBroadcastFirst(sgBase) + sgRank;',
  '  if (hasClump && outIdx < maxClumps) {',
  '    outClumps[outIdx] = clumpInst;',
  '  }',
].join('\n');

/**
 * Composes scatter.wgsl with optional `shader-f16` aliases, optional zero-barrier WebGPU
 * `subgroups` clump compaction (`#4798`), and FrameUniforms (`cs`).
 */
export function buildGroundCoverScatterShaderWgsl(useF16 = false, useSubgroups = false): string {
  let body = scatterWgsl;
  if (useSubgroups) {
    if (!body.includes(SCATTER_WG_DECLS) || !body.includes(SCATTER_BARRIER_COMPACT)) {
      throw new Error('scatter.wgsl subgroup compaction anchor not found');
    }
    body = body
      .replace(`${SCATTER_WG_DECLS}\n`, '')
      .replace(SCATTER_BARRIER_COMPACT, SCATTER_SUBGROUP_COMPACT);
  }
  const aliases = useF16 ? GROUNDCOVER_F16_ALIASES_WGSL : GROUNDCOVER_F32_ALIASES_WGSL;
  const header = useSubgroups ? `enable subgroups;\n${aliases}` : aliases;
  return composeWgsl(header, FRAME_UNIFORMS_WGSL, GROUNDCOVER_SEASON_LOOK_MIRROR_WGSL, body);
}

export const GROUNDCOVER_SCATTER_SHADER_WGSL = buildGroundCoverScatterShaderWgsl(false, false);
export const GROUNDCOVER_SCATTER_SHADER_F16_WGSL = buildGroundCoverScatterShaderWgsl(true, false);
export const GROUNDCOVER_SCATTER_SHADER_SUBGROUP_WGSL = buildGroundCoverScatterShaderWgsl(
  false,
  true,
);
export const GROUNDCOVER_SCATTER_SHADER_F16_SUBGROUP_WGSL = buildGroundCoverScatterShaderWgsl(
  true,
  true,
);
export const GROUNDCOVER_SHADER_WGSL = buildGroundCoverShaderWgsl(false);
export const GROUNDCOVER_SHADER_F16_WGSL = buildGroundCoverShaderWgsl(true);
export const GROUNDCOVER_PREPASS_SHADER_WGSL = buildGroundCoverPrepassShaderWgsl(false);
export const GROUNDCOVER_PREPASS_SHADER_F16_WGSL = buildGroundCoverPrepassShaderWgsl(true);
export const GROUNDCOVER_ROCK_SHADER_WGSL = buildGroundCoverRockShaderWgsl(false);
export const GROUNDCOVER_ROCK_SHADER_F16_WGSL = buildGroundCoverRockShaderWgsl(true);

/** Slim prepass-only WGSL for procedural rocks (`vsRockPrepass` + `fsRockPrepass`). */
export function buildGroundCoverRockPrepassShaderWgsl(useF16 = false): string {
  const litStart = rockWgsl.indexOf('// @rock-lit-begin');
  const litEnd = rockWgsl.indexOf('// @rock-lit-end');
  if (litStart < 0 || litEnd < litStart) {
    throw new Error('rock.wgsl @rock-lit markers not found');
  }
  const rockPrepassOnly =
    rockWgsl.slice(0, litStart) + rockWgsl.slice(litEnd + '// @rock-lit-end'.length);
  return composeWgsl(
    useF16 ? GROUNDCOVER_F16_ALIASES_WGSL : GROUNDCOVER_F32_ALIASES_WGSL,
    FRAME_UNIFORMS_WGSL,
    OCTAHEDRAL_WGSL,
    rockPrepassOnly,
  );
}

export const GROUNDCOVER_ROCK_PREPASS_SHADER_WGSL = buildGroundCoverRockPrepassShaderWgsl(false);
export const GROUNDCOVER_ROCK_PREPASS_SHADER_F16_WGSL = buildGroundCoverRockPrepassShaderWgsl(true);

export interface GroundCoverPassOptions {
  /** Shared terrain texture/lookup source (from TerrainPass via #309 once wired). */
  terrainSource?: GroundCoverTerrainSource | null;
  /** Worldgen pool for compact local tile fallback when `terrainSource` is not provided. */
  pool?: TileJobClient | null;
  /** Explicit ringKey override matching TerrainPass when needed. */
  ringKey?: RingKey;
  /** Optional province style id to scope content groundcover species. */
  provinceStyleId?: string;
  /** Optional custom groundcover species list. */
  species?: readonly GroundcoverSpecies[];
  /** Terrain material palette override (must match terrain textures). */
  materials?: readonly TerrainMaterialColor[];
  /** Initial quality (default 'low'). */
  initialQuality?: Quality;
  /** Toggle rendering on/off cleanly (design 34 off switch). Default true. */
  enabled?: boolean;
  /** Wind sway multiplier (default 1.0). */
  windStrength?: number;
  /** Freeze blade sway & floating sunlit pollen drift for `prefers-reduced-motion` (default false). */
  reducedMotion?: boolean;
}

export interface GroundCoverPassStats {
  enabled: boolean;
  speedMps: number;
  maxRangeM: number;
  drawnCells: number;
  residentWindowTiles: number;
  usingSharedTerrainSource: boolean;
  quality: Quality;
  lastEncodeCpuMs: number;
}

export class GroundCoverPass implements RenderPass, FrameHookPass {
  readonly name = 'groundcover';
  readonly order = PASS_ORDER.groundcover;
  readonly prepassKind: PrepassKind = 'opaque';

  readonly #materials: readonly TerrainMaterialColor[];
  readonly #overrideSpecies: readonly GroundcoverSpecies[] | undefined;
  #speciesList: readonly GroundcoverSpecies[];
  readonly #meshData: ClumpMeshData;
  readonly #rockMeshData: RockMeshData;
  readonly #paramsBuf = new ArrayBuffer(PARAMS_BYTES);
  readonly #paramsF32 = new Float32Array(this.#paramsBuf);
  readonly #paramsI32 = new Int32Array(this.#paramsBuf);
  readonly #paramsU32 = new Uint32Array(this.#paramsBuf);
  readonly #lastUploadedParamsU32 = new Uint32Array(PARAMS_BYTES / 4);
  #hasUploadedParams = false;
  #lastParamsUploadedBytes = 0;
  readonly #resetLowArgs = new Uint32Array(5);
  readonly #resetHighArgs = new Uint32Array(5);
  readonly #resetRockLowArgs = new Uint32Array(5);
  readonly #resetRockHighArgs = new Uint32Array(5);
  readonly #grid = createGridFrame();
  readonly #windowHeightBounds = new Float32Array(2);
  readonly #camPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  readonly #windOrigin: Vec2Tuple = [0, 0];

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
    label: 'groundcover',
    colorAttachments: [this.#color],
    depthStencilAttachment: this.#depth,
  };
  readonly #passDescEqual: GPURenderPassDescriptor = {
    label: 'groundcover.equal',
    colorAttachments: [this.#color],
    depthStencilAttachment: this.#depthReadOnly,
  };
  readonly #computePassDesc: GPUComputePassDescriptor = {
    label: 'groundcover cull',
  };

  #device: GPUDevice | null = null;
  #computePipeline: GPUComputePipeline | null = null;
  #computeLayout: GPUBindGroupLayout | null = null;
  #computeBindGroup: GPUBindGroup | null = null;

  #renderPipeline: GPURenderPipeline | null = null;
  #renderPipelineEqual: GPURenderPipeline | null = null;
  #prepassPipeline: GPURenderPipeline | null = null;
  #rockRenderPipeline: GPURenderPipeline | null = null;
  #rockRenderPipelineEqual: GPURenderPipeline | null = null;
  #rockPrepassPipeline: GPURenderPipeline | null = null;
  #preparedFrameSeq = -1;
  #preparedHasDraw = false;
  #preparedCells = 0;
  #prevWindTimeS = 0;
  #prevWindStrength = 0;
  #hasPrevWind = false;
  #renderLayout: GPUBindGroupLayout | null = null;
  #renderBindGroup: GPUBindGroup | null = null;
  #rockRenderLayout: GPUBindGroupLayout | null = null;
  #rockRenderBindGroup: GPUBindGroup | null = null;
  #shadows: ShadowResources | null = null;
  #ambient: AmbientResources | null = null;

  #boundUniforms: GPUBuffer | null = null;
  #boundSource: GroundCoverTerrainSource | null = null;
  #boundGen = -1;

  #vertexBuffer: GPUBuffer | null = null;
  #indexBuffer: GPUBuffer | null = null;
  #rockVertexBuffer: GPUBuffer | null = null;
  #rockIndexBuffer: GPUBuffer | null = null;
  #paramsBuffer: GPUBuffer | null = null;
  #clumpBuffer: GPUBuffer | null = null;
  #indirectBuffer: GPUBuffer | null = null;
  #rockBuffer: GPUBuffer | null = null;
  #rockIndirectBuffer: GPUBuffer | null = null;
  #sampler: GPUSampler | null = null;

  #externalSource: GroundCoverTerrainSource | null;
  #fallbackSource: FallbackTerrainSource | null = null;
  #pool: TileJobClient | null;
  #ring: RingSpec | null = null;
  #ringKey: RingKey = '';
  #explicitRingKey: RingKey | undefined;
  #quality: Quality;
  #enabled: boolean;
  #windStrength: number;
  #reducedMotion: boolean;
  #usingF16 = false;
  #usingSubgroupScatter = false;
  #pendingPipelines = 0;
  #initPromise: Promise<void> | null = null;
  #speciesCount = 0;
  #maxDensityProb = 0;

  // Exact sim-tick velocity tracking + frame-delta fallback (teleports with prev===curr reset to 0).
  #hasPrevSample = false;
  #prevViewTick = -1;
  #prevTickPrevTs0 = 0;
  #prevTickPrevS = 0;
  #prevTickPrevU = 0;
  #prevTickPrevH = 0;
  #prevFrameTs0 = 0;
  #prevFrameS = 0;
  #prevFrameU = 0;
  #prevFrameH = 0;
  #prevFrameNowMs = 0;
  #smoothedSpeedMps = 0;

  #lastDrawnCells = 0;
  #lastResidentTiles = 0;
  #lastEncodeCpuMs = 0;
  #initGen = 0;

  constructor(opts: GroundCoverPassOptions = {}) {
    this.#externalSource = opts.terrainSource ?? null;
    this.#pool = opts.pool ?? null;
    this.#explicitRingKey = opts.ringKey;
    this.#quality = opts.initialQuality ?? 'low';
    this.#enabled = opts.enabled ?? true;
    this.#windStrength =
      opts.windStrength !== undefined && Number.isFinite(opts.windStrength)
        ? Math.max(0, Math.min(3, opts.windStrength))
        : 1.0;
    this.#reducedMotion = Boolean(opts.reducedMotion);
    this.#materials = opts.materials ?? DEFAULT_TERRAIN_MATERIALS;
    this.#overrideSpecies = opts.species;
    this.#speciesList = resolveGroundCoverSpecies(opts.provinceStyleId, opts.species);
    this.#meshData = buildClumpMesh();
    this.#rockMeshData = buildRockMesh();

    const lowSlice = clumpSliceForQuality(this.#meshData, 'low');
    this.#resetLowArgs[0] = lowSlice.indexCount;
    this.#resetLowArgs[2] = lowSlice.indexOffset;

    const highSlice = clumpSliceForQuality(this.#meshData, 'high');
    this.#resetHighArgs[0] = highSlice.indexCount;
    this.#resetHighArgs[2] = highSlice.indexOffset;

    const rockLowSlice = rockSliceForQuality(this.#rockMeshData, 'low');
    this.#resetRockLowArgs[0] = rockLowSlice.indexCount;
    this.#resetRockLowArgs[2] = rockLowSlice.indexOffset;

    const rockHighSlice = rockSliceForQuality(this.#rockMeshData, 'high');
    this.#resetRockHighArgs[0] = rockHighSlice.indexCount;
    this.#resetRockHighArgs[2] = rockHighSlice.indexOffset;

    this.#packStaticUniforms();
  }

  setEnabled(enabled: boolean): void {
    this.#enabled = enabled;
  }

  setProvinceStyle(provinceStyleId?: string): void {
    this.#speciesList = resolveGroundCoverSpecies(provinceStyleId, this.#overrideSpecies);
    this.#packStaticUniforms();
  }

  setWindStrength(windStrength: number): void {
    if (Number.isFinite(windStrength)) {
      this.#windStrength = Math.max(0, Math.min(3, windStrength));
    }
  }

  /** True when active grass and rock lit pipelines compiled with hardware `shader-f16`. */
  get usingF16(): boolean {
    return this.#usingF16;
  }

  /** True when the compute scatter pass uses zero-barrier WebGPU subgroup compaction (#4798). */
  get usingSubgroupScatter(): boolean {
    return this.#usingSubgroupScatter;
  }

  /** Mirror of `usingF16` matching other core render passes' diagnostic interface. */
  get lastUsedF16(): boolean {
    return this.#usingF16;
  }

  /** Byte count uploaded to the groundcover params uniform buffer on the most recent scatter dispatch (`0` when deduplicated). */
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

  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  /** Attaches or detaches an external terrain tile source (e.g. TerrainPass once #309 lands). */
  setTerrainSource(source: GroundCoverTerrainSource | null): void {
    this.#externalSource = source;
    this.#computeBindGroup = null;
    if (source && this.#fallbackSource) {
      this.#fallbackSource.destroy();
      this.#fallbackSource = null;
    }
  }

  /** Attaches the worldgen JobPool for fallback near-tile lookup when no terrainSource is set. */
  setJobPool(pool: TileJobClient | null, ringKey?: RingKey): void {
    this.#pool = pool;
    if (ringKey !== undefined) {
      this.#explicitRingKey = ringKey;
      this.#ringKey = ringKey;
    }
    this.#fallbackSource?.setPool(pool);
  }

  /** Synchronously preloads a tile into the fallback source (for deterministic browser tests). */
  preloadTile(data: TileData): boolean {
    const src = this.#ensureFallbackSource();
    return src ? src.preloadTile(data) : false;
  }

  /**
   * Reads back how many clumps the compute pass kept in the last submitted frame. `drawnCells`
   * in `stats` only counts candidate cells. Allocates and waits on the GPU: for tests and the
   * workbench, never the frame loop.
   */
  async readClumpCount(): Promise<number> {
    return this.#readIndirectInstanceCount(
      this.#indirectBuffer,
      'groundcover clump count readback',
    );
  }

  /**
   * Reads back how many procedural rocks/boulders the compute pass kept in the last submitted frame.
   * Allocates and waits on the GPU: for tests and the workbench, never the frame loop.
   */
  async readRockCount(): Promise<number> {
    return this.#readIndirectInstanceCount(
      this.#rockIndirectBuffer,
      'groundcover rock count readback',
    );
  }

  async #readIndirectInstanceCount(indirect: GPUBuffer | null, label: string): Promise<number> {
    const device = this.#device;
    if (!device || !indirect) return 0;
    const staging = device.createBuffer({
      label,
      size: 4,
      usage: GPU_BUF_MAP_READ | GPU_BUF_COPY_DST,
    });
    let mapped = false;
    try {
      const encoder = device.createCommandEncoder();
      encoder.copyBufferToBuffer(indirect, 4, staging, 0, 4);
      device.queue.submit([encoder.finish()]);
      await staging.mapAsync(GPU_MAP_READ);
      mapped = true;
      return new Uint32Array(staging.getMappedRange())[0] ?? 0;
    } finally {
      if (mapped) {
        try {
          staging.unmap();
        } catch {
          // Device may already be lost.
        }
      }
      staging.destroy();
    }
  }

  get stats(): GroundCoverPassStats {
    return {
      enabled: this.#enabled && this.#smoothedSpeedMps <= MAX_GROUNDCOVER_SPEED_MPS,
      speedMps: this.#smoothedSpeedMps,
      maxRangeM: this.#grid.maxRangeM,
      drawnCells: this.#lastDrawnCells,
      residentWindowTiles: this.#lastResidentTiles,
      usingSharedTerrainSource: this.#externalSource !== null,
      quality: this.#quality,
      lastEncodeCpuMs: this.#lastEncodeCpuMs,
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
    if (this.#device) this.#destroyGpuResources();
    const gen = ++this.#initGen;
    this.#pendingPipelines = 1;
    this.#hasUploadedParams = false;
    this.#lastParamsUploadedBytes = 0;
    try {
      this.#device = device;
      this.#ring = ring;
      this.#ringKey = this.#explicitRingKey ?? computeRingKey(ring);
      this.#resetVelocity();

      this.#sampler = device.createSampler({
        label: 'groundcover terrain linear',
        addressModeU: 'clamp-to-edge',
        addressModeV: 'clamp-to-edge',
        magFilter: 'linear',
        minFilter: 'linear',
      });

      this.#vertexBuffer = device.createBuffer({
        label: 'groundcover clump vertices',
        size: this.#meshData.vertices.byteLength,
        usage: GPU_BUF_VERTEX | GPU_BUF_COPY_DST,
      });
      device.queue.writeBuffer(this.#vertexBuffer, 0, this.#meshData.vertices);

      const paddedIdx = new Uint16Array(Math.ceil(this.#meshData.indices.length / 2) * 2);
      paddedIdx.set(this.#meshData.indices);
      this.#indexBuffer = device.createBuffer({
        label: 'groundcover clump indices',
        size: paddedIdx.byteLength,
        usage: GPU_BUF_INDEX | GPU_BUF_COPY_DST,
      });
      device.queue.writeBuffer(this.#indexBuffer, 0, paddedIdx);

      this.#rockVertexBuffer = device.createBuffer({
        label: 'groundcover rock vertices',
        size: this.#rockMeshData.vertices.byteLength,
        usage: GPU_BUF_VERTEX | GPU_BUF_COPY_DST,
      });
      device.queue.writeBuffer(this.#rockVertexBuffer, 0, this.#rockMeshData.vertices);

      const paddedRockIdx = new Uint16Array(Math.ceil(this.#rockMeshData.indices.length / 2) * 2);
      paddedRockIdx.set(this.#rockMeshData.indices);
      this.#rockIndexBuffer = device.createBuffer({
        label: 'groundcover rock indices',
        size: paddedRockIdx.byteLength,
        usage: GPU_BUF_INDEX | GPU_BUF_COPY_DST,
      });
      device.queue.writeBuffer(this.#rockIndexBuffer, 0, paddedRockIdx);

      this.#paramsBuffer = device.createBuffer({
        label: 'groundcover params',
        size: PARAMS_BYTES,
        usage: GPU_BUF_UNIFORM | GPU_BUF_COPY_DST,
      });

      this.#clumpBuffer = device.createBuffer({
        label: 'groundcover surviving clumps',
        size: MAX_CLUMP_INSTANCES * CLUMP_INSTANCE_BYTES,
        usage: GPU_BUF_STORAGE | GPU_BUF_COPY_DST,
      });

      this.#indirectBuffer = device.createBuffer({
        label: 'groundcover indirect args',
        size: INDIRECT_ARGS_BYTES,
        usage: GPU_BUF_INDIRECT | GPU_BUF_STORAGE | GPU_BUF_COPY_DST | GPU_BUF_COPY_SRC,
      });

      this.#rockBuffer = device.createBuffer({
        label: 'groundcover surviving rocks',
        size: MAX_ROCK_INSTANCES * ROCK_INSTANCE_BYTES,
        usage: GPU_BUF_STORAGE | GPU_BUF_COPY_DST,
      });

      this.#rockIndirectBuffer = device.createBuffer({
        label: 'groundcover rock indirect args',
        size: INDIRECT_ARGS_BYTES,
        usage: GPU_BUF_INDIRECT | GPU_BUF_STORAGE | GPU_BUF_COPY_DST | GPU_BUF_COPY_SRC,
      });

      this.#computeLayout = device.createBindGroupLayout({
        label: 'groundcover cull',
        entries: [
          { binding: 0, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'uniform' } },
          { binding: 1, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'uniform' } },
          {
            binding: 2,
            visibility: GPU_STAGE_COMPUTE,
            texture: { sampleType: 'unfilterable-float', viewDimension: '2d-array' },
          },
          {
            binding: 3,
            visibility: GPU_STAGE_COMPUTE,
            texture: { sampleType: 'float', viewDimension: '2d-array' },
          },
          {
            binding: 4,
            visibility: GPU_STAGE_COMPUTE,
            texture: { sampleType: 'float', viewDimension: '2d-array' },
          },
          { binding: 5, visibility: GPU_STAGE_COMPUTE, sampler: { type: 'filtering' } },
          { binding: 6, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'storage' } },
          { binding: 7, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'storage' } },
          { binding: 8, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'storage' } },
          { binding: 9, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'storage' } },
        ],
      });

      this.#renderLayout = device.createBindGroupLayout({
        label: 'groundcover render',
        entries: [
          {
            binding: 0,
            visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
            buffer: { type: 'uniform' },
          },
          {
            binding: 1,
            visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
            buffer: { type: 'uniform' },
          },
          {
            binding: 2,
            visibility: GPU_STAGE_VERTEX,
            buffer: { type: 'read-only-storage' },
          },
        ],
      });

      this.#rockRenderLayout = device.createBindGroupLayout({
        label: 'groundcover rock render',
        entries: [
          {
            binding: 0,
            visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
            buffer: { type: 'uniform' },
          },
          {
            binding: 1,
            visibility: GPU_STAGE_VERTEX,
            buffer: { type: 'read-only-storage' },
          },
        ],
      });

      const hasF16 =
        typeof device.features?.has === 'function' && device.features.has('shader-f16');
      const wantsSubgroups = deviceHasSubgroups(device);
      const computePipelineLayout = device.createPipelineLayout({
        bindGroupLayouts: [this.#computeLayout],
      });
      const buildComputePipeline = (useF16: boolean, useSubgroups: boolean) => {
        const label = `groundcover cull${useF16 ? '.f16' : ''}${useSubgroups ? '.subgroups' : ''}`;
        const code = useSubgroups
          ? useF16
            ? GROUNDCOVER_SCATTER_SHADER_F16_SUBGROUP_WGSL
            : GROUNDCOVER_SCATTER_SHADER_SUBGROUP_WGSL
          : useF16
            ? GROUNDCOVER_SCATTER_SHADER_F16_WGSL
            : GROUNDCOVER_SCATTER_SHADER_WGSL;
        const computeModule = device.createShaderModule({ label, code });
        return device.createComputePipelineAsync({
          label,
          layout: computePipelineLayout,
          compute: { module: computeModule, entryPoint: 'cs' },
        });
      };
      const compileComputePipeline = async (): Promise<{
        usedF16: boolean;
        usedSubgroups: boolean;
        pipeline: GPUComputePipeline;
      }> => {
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
        for (let i = 0; i < attempts.length; i++) {
          const [tryF16, trySubgroups] = attempts[i] as [boolean, boolean];
          try {
            const pipeline = await buildComputePipeline(tryF16, trySubgroups);
            return { usedF16: tryF16, usedSubgroups: trySubgroups, pipeline };
          } catch (err) {
            if (gen !== this.#initGen) throw err;
            lastErr = err;
          }
        }
        throw lastErr;
      };
      this.#shadows?.release();
      const shadows = ShadowResources.acquire(device);
      this.#shadows = shadows;
      const prevAmbient = this.#ambient;
      const ambient = AmbientResources.acquire(device);
      this.#ambient = ambient;
      prevAmbient?.release();
      const renderLayout = device.createPipelineLayout({
        bindGroupLayouts: [this.#renderLayout, shadows.layout, ambient.layout],
      });
      const prepassLayout = device.createPipelineLayout({
        bindGroupLayouts: [this.#renderLayout],
      });
      const rockRenderLayout = device.createPipelineLayout({
        bindGroupLayouts: [this.#rockRenderLayout, shadows.layout, ambient.layout],
      });
      const rockPrepassLayout = device.createPipelineLayout({
        bindGroupLayouts: [this.#rockRenderLayout],
      });
      const bladeVertexBuffers: GPUVertexBufferLayout[] = [
        {
          arrayStride: BLADE_VERTEX_STRIDE_BYTES,
          attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x4' }],
        },
      ];
      const rockVertexBuffers: GPUVertexBufferLayout[] = [
        {
          arrayStride: ROCK_VERTEX_STRIDE_BYTES,
          attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x4' }],
        },
      ];
      const primitiveState: GPUPrimitiveState = {
        topology: 'triangle-list',
        cullMode: 'none',
        frontFace: 'cw',
      };
      const rockPrimitiveState: GPUPrimitiveState = {
        topology: 'triangle-list',
        cullMode: 'back',
        frontFace: 'cw',
      };

      const buildDrawPipelines = (useF16: boolean) => {
        const renderModule = device.createShaderModule({
          label: useF16 ? 'groundcover render.f16' : 'groundcover render',
          code: useF16 ? GROUNDCOVER_SHADER_F16_WGSL : GROUNDCOVER_SHADER_WGSL,
        });
        const rockRenderModule = device.createShaderModule({
          label: useF16 ? 'groundcover rock render.f16' : 'groundcover rock render',
          code: useF16 ? GROUNDCOVER_ROCK_SHADER_F16_WGSL : GROUNDCOVER_ROCK_SHADER_WGSL,
        });
        const prepassModule = device.createShaderModule({
          label: useF16 ? 'groundcover prepass.f16' : 'groundcover prepass',
          code: useF16 ? GROUNDCOVER_PREPASS_SHADER_F16_WGSL : GROUNDCOVER_PREPASS_SHADER_WGSL,
        });
        const rockPrepassModule = device.createShaderModule({
          label: useF16 ? 'groundcover rock prepass.f16' : 'groundcover rock prepass',
          code: useF16
            ? GROUNDCOVER_ROCK_PREPASS_SHADER_F16_WGSL
            : GROUNDCOVER_ROCK_PREPASS_SHADER_WGSL,
        });
        const vertexState: GPUVertexState = {
          module: renderModule,
          entryPoint: 'vs',
          buffers: bladeVertexBuffers,
        };
        const rockVertexState: GPUVertexState = {
          module: rockRenderModule,
          entryPoint: 'vsRock',
          buffers: rockVertexBuffers,
        };
        return Promise.all([
          device.createRenderPipelineAsync({
            label: 'groundcover render',
            layout: renderLayout,
            vertex: vertexState,
            fragment: {
              module: renderModule,
              entryPoint: 'fs',
              targets: [{ format: 'rgba16float' }],
            },
            primitive: primitiveState,
            depthStencil: {
              format: 'depth32float',
              depthWriteEnabled: true,
              depthCompare: 'greater',
            },
          }),
          device.createRenderPipelineAsync({
            label: 'groundcover.equal',
            layout: renderLayout,
            vertex: vertexState,
            fragment: {
              module: renderModule,
              entryPoint: 'fs',
              targets: [{ format: 'rgba16float' }],
            },
            primitive: primitiveState,
            depthStencil: {
              format: 'depth32float',
              depthWriteEnabled: false,
              depthCompare: 'equal',
            },
          }),
          device.createRenderPipelineAsync({
            label: 'groundcover rock render',
            layout: rockRenderLayout,
            vertex: rockVertexState,
            fragment: {
              module: rockRenderModule,
              entryPoint: 'fsRock',
              targets: [{ format: 'rgba16float' }],
            },
            primitive: rockPrimitiveState,
            depthStencil: {
              format: 'depth32float',
              depthWriteEnabled: true,
              depthCompare: 'greater',
            },
          }),
          device.createRenderPipelineAsync({
            label: 'groundcover rock.equal',
            layout: rockRenderLayout,
            vertex: rockVertexState,
            fragment: {
              module: rockRenderModule,
              entryPoint: 'fsRock',
              targets: [{ format: 'rgba16float' }],
            },
            primitive: rockPrimitiveState,
            depthStencil: {
              format: 'depth32float',
              depthWriteEnabled: false,
              depthCompare: 'equal',
            },
          }),
          device.createRenderPipelineAsync({
            label: 'groundcover.prepass',
            layout: prepassLayout,
            vertex: { module: prepassModule, entryPoint: 'vsPrepass', buffers: bladeVertexBuffers },
            fragment: {
              module: prepassModule,
              entryPoint: 'fsPrepass',
              targets: [
                { format: RENDER_TARGETS.normalRoughness.format },
                { format: RENDER_TARGETS.motion.format },
              ],
            },
            primitive: primitiveState,
            depthStencil: {
              format: 'depth32float',
              depthWriteEnabled: true,
              depthCompare: 'greater',
            },
          }),
          device.createRenderPipelineAsync({
            label: 'groundcover rock.prepass',
            layout: rockPrepassLayout,
            vertex: {
              module: rockPrepassModule,
              entryPoint: 'vsRockPrepass',
              buffers: rockVertexBuffers,
            },
            fragment: {
              module: rockPrepassModule,
              entryPoint: 'fsRockPrepass',
              targets: [
                { format: RENDER_TARGETS.normalRoughness.format },
                { format: RENDER_TARGETS.motion.format },
              ],
            },
            primitive: rockPrimitiveState,
            depthStencil: {
              format: 'depth32float',
              depthWriteEnabled: true,
              depthCompare: 'greater',
            },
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

      const [computeRes, drawRes] = await Promise.all([
        compileComputePipeline(),
        compileDrawPipelines(),
      ]);

      if (gen !== this.#initGen) return;
      const [
        renderPipeline,
        renderPipelineEqual,
        rockRenderPipeline,
        rockRenderPipelineEqual,
        prepassPipeline,
        rockPrepassPipeline,
      ] = drawRes.pipelines;
      this.#computePipeline = computeRes.pipeline;
      this.#renderPipeline = renderPipeline;
      this.#renderPipelineEqual = renderPipelineEqual;
      this.#prepassPipeline = prepassPipeline;
      this.#rockRenderPipeline = rockRenderPipeline;
      this.#rockRenderPipelineEqual = rockRenderPipelineEqual;
      this.#rockPrepassPipeline = rockPrepassPipeline;
      this.#usingF16 = computeRes.usedF16 && drawRes.usedF16;
      this.#usingSubgroupScatter = computeRes.usedSubgroups;
    } catch (err) {
      if (gen === this.#initGen) this.#destroyGpuResources();
      throw err;
    } finally {
      if (gen === this.#initGen) {
        this.#pendingPipelines = 0;
      }
    }
  }

  resetHistory(): void {
    this.#hasPrevWind = false;
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
    const nextKey = this.#explicitRingKey ?? computeRingKey(ring);
    if (nextKey !== this.#ringKey) {
      this.#ringKey = nextKey;
      this.#fallbackSource?.setRingKey(nextKey);
      this.#resetVelocity();
      this.#hasPrevWind = false;
    }
  }

  get hasPrepassWork(): boolean {
    return this.#preparedHasDraw;
  }

  /** Runs compute scatter/cull once before `PrepassPass` opens the opaque render pass. */
  preparePrepass(ctx: FrameContext): void {
    const t0 = performance.now();
    const ok = this.#dispatchScatter(ctx, t0);
    const seq = (ctx as HifiFrameContext).frameSeq;
    this.#preparedFrameSeq = seq !== undefined ? seq : -2;
    this.#preparedHasDraw = ok;
    this.#lastEncodeCpuMs = performance.now() - t0;
  }

  prepass(ctx: FrameContext, pass: GPURenderPassEncoder): void {
    const prepassPipeline = this.#prepassPipeline;
    const vertexBuffer = this.#vertexBuffer;
    const indexBuffer = this.#indexBuffer;
    const indirectBuffer = this.#indirectBuffer;
    const seq = (ctx as HifiFrameContext).frameSeq;
    const prepared =
      (seq !== undefined && this.#preparedFrameSeq === seq) ||
      (seq === undefined && this.#preparedFrameSeq === -2);
    if (
      !prepared ||
      !this.#preparedHasDraw ||
      !prepassPipeline ||
      !this.#renderBindGroup ||
      !vertexBuffer ||
      !indexBuffer ||
      !indirectBuffer
    ) {
      return;
    }
    pass.setPipeline(prepassPipeline);
    pass.setBindGroup(0, this.#renderBindGroup);
    pass.setVertexBuffer(0, vertexBuffer);
    pass.setIndexBuffer(indexBuffer, 'uint16');
    pass.drawIndexedIndirect(indirectBuffer, 0);

    if (
      this.#rockPrepassPipeline &&
      this.#rockRenderBindGroup &&
      this.#rockVertexBuffer &&
      this.#rockIndexBuffer &&
      this.#rockIndirectBuffer
    ) {
      pass.setPipeline(this.#rockPrepassPipeline);
      pass.setBindGroup(0, this.#rockRenderBindGroup);
      pass.setVertexBuffer(0, this.#rockVertexBuffer);
      pass.setIndexBuffer(this.#rockIndexBuffer, 'uint16');
      pass.drawIndexedIndirect(this.#rockIndirectBuffer, 0);
    }
  }

  encode(ctx: FrameContext): void {
    const renderPipeline = this.#renderPipeline;
    const vertexBuffer = this.#vertexBuffer;
    const indexBuffer = this.#indexBuffer;
    const indirectBuffer = this.#indirectBuffer;
    if (!renderPipeline || !vertexBuffer || !indexBuffer || !indirectBuffer) return;

    const hifiCtx = ctx as HifiFrameContext;
    const seq = hifiCtx.frameSeq;
    const reused =
      (seq !== undefined && this.#preparedFrameSeq === seq) ||
      (seq === undefined && this.#preparedFrameSeq === -2);
    this.#preparedFrameSeq = -1;

    const t0 = performance.now();
    const hasDraw = reused ? this.#preparedHasDraw : this.#dispatchScatter(ctx, t0);
    if (!hasDraw || !this.#renderBindGroup) {
      if (!reused) this.#lastEncodeCpuMs = performance.now() - t0;
      return;
    }

    const useEqual = !!hifiCtx.prepassRan && this.#renderPipelineEqual !== null;
    const shadows = this.#shadows;
    const ambient = this.#ambient;
    if (!shadows || !ambient) return;
    shadows.flush();
    const grassPipe = useEqual ? (this.#renderPipelineEqual as GPURenderPipeline) : renderPipeline;
    const rockPipe = useEqual ? this.#rockRenderPipelineEqual : this.#rockRenderPipeline;

    // When prepass already ran `#dispatchScatter` (`reused === true`, so no compute pass flushed
    // `ctx.encoder` during `encode`), coalesce directly into `ctx.sharedColorPass` (#1202).
    const shared = hifiCtx.sharedColorPass;
    if (reused && useEqual && shared?.hasDepth) {
      applySharedColorViewport(
        shared.encoder,
        ctx.targets?.internalWidth,
        ctx.targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      this.#recordDraws(
        shared.encoder,
        grassPipe,
        rockPipe,
        shadows.bindGroup,
        ambient.bindGroup,
        vertexBuffer,
        indexBuffer,
        indirectBuffer,
      );
    } else {
      const desc = useEqual ? this.#passDescEqual : this.#passDesc;
      let rpass: GPURenderPassEncoder | null = null;
      try {
        this.#color.view = ctx.colorView;
        if (useEqual) {
          this.#depthReadOnly.view = ctx.depthView;
        } else {
          this.#depth.view = ctx.depthView;
        }
        rpass = ctx.encoder.beginRenderPass(desc);
        applySharedColorViewport(
          rpass,
          ctx.targets?.internalWidth,
          ctx.targets?.internalHeight,
          ctx.width,
          ctx.height,
        );
        this.#recordDraws(
          rpass,
          grassPipe,
          rockPipe,
          shadows.bindGroup,
          ambient.bindGroup,
          vertexBuffer,
          indexBuffer,
          indirectBuffer,
        );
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

    this.#lastDrawnCells = this.#preparedCells;
    const elapsed = performance.now() - t0;
    this.#lastEncodeCpuMs = reused ? this.#lastEncodeCpuMs + elapsed : elapsed;
  }

  #recordDraws(
    rpass: GPURenderPassEncoder,
    grassPipe: GPURenderPipeline,
    rockPipe: GPURenderPipeline | null,
    shadowBg: GPUBindGroup,
    ambientBg: GPUBindGroup,
    vertexBuffer: GPUBuffer,
    indexBuffer: GPUBuffer,
    indirectBuffer: GPUBuffer,
  ): void {
    if (!this.#renderBindGroup) return;
    rpass.setPipeline(grassPipe);
    rpass.setBindGroup(0, this.#renderBindGroup);
    rpass.setBindGroup(1, shadowBg);
    rpass.setBindGroup(AMBIENT_BIND_GROUP, ambientBg);
    rpass.setVertexBuffer(0, vertexBuffer);
    rpass.setIndexBuffer(indexBuffer, 'uint16');
    rpass.drawIndexedIndirect(indirectBuffer, 0);

    if (
      rockPipe &&
      this.#rockRenderBindGroup &&
      this.#rockVertexBuffer &&
      this.#rockIndexBuffer &&
      this.#rockIndirectBuffer
    ) {
      rpass.setPipeline(rockPipe);
      rpass.setBindGroup(0, this.#rockRenderBindGroup);
      rpass.setBindGroup(1, shadowBg);
      rpass.setBindGroup(AMBIENT_BIND_GROUP, ambientBg);
      rpass.setVertexBuffer(0, this.#rockVertexBuffer);
      rpass.setIndexBuffer(this.#rockIndexBuffer, 'uint16');
      rpass.drawIndexedIndirect(this.#rockIndirectBuffer, 0);
    }
  }

  #dispatchScatter(ctx: FrameContext, t0: number): boolean {
    const device = this.#device;
    const computePipeline = this.#computePipeline;
    const paramsBuffer = this.#paramsBuffer;
    const indirectBuffer = this.#indirectBuffer;
    if (!device || !computePipeline || !paramsBuffer || !indirectBuffer) {
      return false;
    }

    this.#quality = ctx.quality;
    if (this.#ring !== ctx.ring) {
      this.setRing(ctx.ring);
    }

    const source = this.#externalSource ?? this.#ensureFallbackSource();
    if (!source) {
      this.#lastDrawnCells = 0;
      this.#preparedCells = 0;
      return false;
    }

    const cam = this.#camPos;
    cam.ts0 = ctx.view.ts0;
    cam.s = ctx.view.s;
    cam.u = ctx.view.u;
    cam.h = ctx.view.h;
    if (!Number.isFinite(cam.h)) {
      this.#lastDrawnCells = 0;
      this.#lastResidentTiles = 0;
      this.#preparedCells = 0;
      return false;
    }

    const speedMps = this.#measureSpeedMps(ctx, t0);
    const safeW = Number.isFinite(ctx.width) && ctx.width >= 1 ? ctx.width : 1;
    const safeH = Number.isFinite(ctx.height) && ctx.height >= 1 ? ctx.height : 1;
    const aspect = Math.max(0.25, safeW / safeH);
    const safeYaw = Number.isFinite(ctx.view.yaw) ? ctx.view.yaw : 0;
    const safePitch = Number.isFinite(ctx.view.pitch) ? ctx.view.pitch : 0;
    const safeFov = Number.isFinite(ctx.view.fovRad) && ctx.view.fovRad > 0 ? ctx.view.fovRad : 1.0;
    const grid = computeGridFrameInto(
      cam,
      ctx.origin,
      ctx.ring.circumferenceM,
      safeYaw,
      safePitch,
      safeFov,
      aspect,
      ctx.quality,
      speedMps,
      this.#enabled,
      this.#grid,
    );

    if (!grid.enabled || grid.instanceCount <= 0) {
      this.#lastDrawnCells = 0;
      this.#lastResidentTiles = 0;
      this.#preparedCells = 0;
      return false;
    }

    const oneillBandPairs = groundCoverOneillBandPairCount(ctx.ring);
    const circM = ctx.ring.circumferenceM;
    if (oneillBandPairs > 0 && Number.isFinite(circM) && circM > 0) {
      const camAbsS = cam.ts0 * TILE_BASE_M + cam.s;
      if (
        isGroundCoverSpanStrictlyInOneillWindow(
          camAbsS - grid.maxRangeM,
          camAbsS + grid.maxRangeM,
          circM,
          oneillBandPairs,
        )
      ) {
        this.#lastDrawnCells = 0;
        this.#lastResidentTiles = 0;
        this.#preparedCells = 0;
        return false;
      }
    }

    if (!this.#externalSource && this.#fallbackSource) {
      this.#fallbackSource.updateForWindow(
        ctx.ring,
        grid.tableTileTs0,
        grid.tableTileTu,
        ctx.quality,
        t0,
      );
    }

    const residentTiles = fillTileWindowUniforms(
      source,
      grid.tableTileTs0,
      grid.tableTileTu,
      ctx.ring.circumferenceM,
      this.#paramsF32,
      PARAMS_OFF_TILES,
      this.#windowHeightBounds,
    );
    this.#lastResidentTiles = residentTiles;
    if (residentTiles === 0) {
      this.#lastDrawnCells = 0;
      this.#preparedCells = 0;
      return false;
    }

    // Altitude cull: if every resident tile in the 3x3 window is vertically farther than
    // maxRangeM (+1 m margin), scatter.wgsl's 3D distance check rejects 100% of cells.
    const minTileH = this.#windowHeightBounds[0] as number;
    const maxTileH = this.#windowHeightBounds[1] as number;
    const altRangeLimit = grid.maxRangeM + 1;
    if (
      (Number.isFinite(maxTileH) && cam.h - maxTileH > altRangeLimit) ||
      (Number.isFinite(minTileH) && minTileH - cam.h > altRangeLimit)
    ) {
      this.#lastDrawnCells = 0;
      this.#preparedCells = 0;
      return false;
    }

    const f32 = this.#paramsF32;
    const i32 = this.#paramsI32;
    const u32 = this.#paramsU32;

    f32[PARAMS_OFF_GRID_INFO] = grid.tableOriginDs;
    f32[PARAMS_OFF_GRID_INFO + 1] = grid.tableOriginDu;
    f32[PARAMS_OFF_GRID_INFO + 2] = grid.maxRangeM;
    f32[PARAMS_OFF_GRID_INFO + 3] = grid.fadeStartM;

    i32[PARAMS_OFF_GRID_CELL_INFO] = grid.tableWrapCellS;
    i32[PARAMS_OFF_GRID_CELL_INFO + 1] = grid.tableWrapCellU;
    i32[PARAMS_OFF_GRID_CELL_INFO + 2] = grid.minRelCellS;
    i32[PARAMS_OFF_GRID_CELL_INFO + 3] = grid.minRelCellU;

    u32[PARAMS_OFF_GRID_DIMS] = grid.cols >>> 0;
    u32[PARAMS_OFF_GRID_DIMS + 1] = grid.rows >>> 0;

    const timeS = Number.isFinite(ctx.timeS)
      ? ctx.timeS
      : this.#hasPrevWind
        ? this.#prevWindTimeS
        : 0;
    const prevTimeS = this.#hasPrevWind ? this.#prevWindTimeS : timeS;
    const effectiveWindStr = this.#reducedMotion ? 0 : this.#windStrength;
    const prevWindStr = this.#hasPrevWind ? this.#prevWindStrength : effectiveWindStr;
    const motionScale = this.#reducedMotion ? 0 : 1;
    const microTimeS = this.#reducedMotion ? 0 : ((timeS % 628.31853) + 628.31853) % 628.31853;
    f32[PARAMS_OFF_WORLD] = WATER_LEVEL_M;
    f32[PARAMS_OFF_WORLD + 1] = effectiveWindStr;
    f32[PARAMS_OFF_WORLD + 2] = this.#maxDensityProb;
    f32[PARAMS_OFF_WORLD + 3] = this.#reducedMotion ? 0 : timeS - prevTimeS;
    // Wind phases carry time and the floating origin's world position, so a rebase does not
    // shift either current or previous blade sway; freeze phases at 0 under reducedMotion.
    const phaseTimeS = this.#reducedMotion ? 0 : timeS;
    const prevPhaseTimeS = this.#reducedMotion ? 0 : prevTimeS;
    computeWindPhasesInto(phaseTimeS, ctx.origin.absS, ctx.origin.u, f32, PARAMS_OFF_WIND);
    computeWindPhasesInto(prevPhaseTimeS, ctx.origin.absS, ctx.origin.u, f32, PARAMS_OFF_PREV_WIND);
    f32[PARAMS_OFF_PREV_WIND + 3] = prevWindStr;
    const windOrigin = wrapWindOriginSU(ctx.origin.absS, ctx.origin.u, this.#windOrigin);
    f32[PARAMS_OFF_WIND_ORIGIN] = windOrigin[0];
    f32[PARAMS_OFF_WIND_ORIGIN + 1] = windOrigin[1];
    f32[PARAMS_OFF_WIND_ORIGIN + 2] = motionScale;
    f32[PARAMS_OFF_WIND_ORIGIN + 3] = microTimeS;
    const validOneillWindow = oneillBandPairs > 0 && Number.isFinite(circM) && circM > 0;
    f32[PARAMS_OFF_ONEILL_WINDOW] = validOneillWindow ? oneillBandPairs : 0;
    f32[PARAMS_OFF_ONEILL_WINDOW + 1] = validOneillWindow ? oneillBandPairs / circM : 0;
    f32[PARAMS_OFF_ONEILL_WINDOW + 2] = validOneillWindow
      ? floorMod(ringFraction(cam.ts0, cam.s, circM) * oneillBandPairs, 1)
      : 0;
    f32[PARAMS_OFF_ONEILL_WINDOW + 3] = 0;
    this.#prevWindTimeS = timeS;
    this.#prevWindStrength = effectiveWindStr;
    this.#hasPrevWind = true;

    f32[PARAMS_OFF_CAM_FWD] = Math.cos(safeYaw);
    f32[PARAMS_OFF_CAM_FWD + 1] = Math.sin(safeYaw);
    f32[PARAMS_OFF_CAM_FWD + 2] = MAX_CLUMP_INSTANCES;
    f32[PARAMS_OFF_CAM_FWD + 3] = grid.coneCos;

    let paramsUnchanged = this.#hasUploadedParams;
    if (paramsUnchanged) {
      for (let i = 0; i < this.#paramsU32.length; i++) {
        if (this.#paramsU32[i] !== this.#lastUploadedParamsU32[i]) {
          paramsUnchanged = false;
          break;
        }
      }
    }
    if (paramsUnchanged) {
      this.#lastParamsUploadedBytes = 0;
    } else {
      this.#lastUploadedParamsU32.set(this.#paramsU32);
      this.#hasUploadedParams = true;
      this.#lastParamsUploadedBytes = PARAMS_BYTES;
      device.queue.writeBuffer(paramsBuffer, 0, this.#paramsBuf, 0, PARAMS_BYTES);
    }
    // Queue writes execute before command buffer submission, resetting instanceCount = 0 with zero blit pass.
    device.queue.writeBuffer(
      indirectBuffer,
      0,
      ctx.quality === 'high' ? this.#resetHighArgs : this.#resetLowArgs,
    );
    if (this.#rockIndirectBuffer) {
      device.queue.writeBuffer(
        this.#rockIndirectBuffer,
        0,
        ctx.quality === 'high' ? this.#resetRockHighArgs : this.#resetRockLowArgs,
      );
    }

    this.#ensureBindGroups(device, ctx.frameUniforms, source);
    if (!this.#computeBindGroup || !this.#renderBindGroup) {
      this.#lastDrawnCells = 0;
      this.#preparedCells = 0;
      return false;
    }

    const cpass = ctx.encoder.beginComputePass(this.#computePassDesc);
    try {
      cpass.setPipeline(computePipeline);
      cpass.setBindGroup(0, this.#computeBindGroup);
      cpass.dispatchWorkgroups(Math.ceil(grid.cols / 8), Math.ceil(grid.rows / 8), 1);
    } finally {
      cpass.end();
    }
    this.#preparedCells = grid.instanceCount;
    return true;
  }

  destroy(): void {
    this.#initGen++;
    this.#pendingPipelines = 0;
    this.#initPromise = null;
    this.#destroyGpuResources();
    this.#externalSource = null;
  }

  #destroyGpuResources(): void {
    this.#fallbackSource?.destroy();
    this.#fallbackSource = null;
    this.#vertexBuffer?.destroy();
    this.#vertexBuffer = null;
    this.#indexBuffer?.destroy();
    this.#indexBuffer = null;
    this.#rockVertexBuffer?.destroy();
    this.#rockVertexBuffer = null;
    this.#rockIndexBuffer?.destroy();
    this.#rockIndexBuffer = null;
    this.#paramsBuffer?.destroy();
    this.#paramsBuffer = null;
    this.#clumpBuffer?.destroy();
    this.#clumpBuffer = null;
    this.#indirectBuffer?.destroy();
    this.#indirectBuffer = null;
    this.#rockBuffer?.destroy();
    this.#rockBuffer = null;
    this.#rockIndirectBuffer?.destroy();
    this.#rockIndirectBuffer = null;
    this.#computePipeline = null;
    this.#renderPipeline = null;
    this.#renderPipelineEqual = null;
    this.#prepassPipeline = null;
    this.#rockRenderPipeline = null;
    this.#rockRenderPipelineEqual = null;
    this.#rockPrepassPipeline = null;
    this.#usingF16 = false;
    this.#usingSubgroupScatter = false;
    this.#hasUploadedParams = false;
    this.#lastParamsUploadedBytes = 0;
    this.#hasPrevWind = false;
    this.#preparedFrameSeq = -1;
    this.#preparedHasDraw = false;
    this.#preparedCells = 0;
    this.#computeLayout = null;
    this.#renderLayout = null;
    this.#rockRenderLayout = null;
    this.#computeBindGroup = null;
    this.#renderBindGroup = null;
    this.#rockRenderBindGroup = null;
    this.#shadows?.release();
    this.#shadows = null;
    this.#ambient?.release();
    this.#ambient = null;
    this.#sampler = null;
    this.#boundUniforms = null;
    this.#boundSource = null;
    this.#boundGen = -1;
    const none = undefined as unknown as GPUTextureView;
    this.#color.view = none;
    this.#depth.view = none;
    this.#depthReadOnly.view = none;
    this.#device = null;
  }

  #ensureFallbackSource(): FallbackTerrainSource | null {
    if (!this.#device) return null;
    if (!this.#fallbackSource) {
      this.#fallbackSource = new FallbackTerrainSource(
        this.#device,
        this.#ringKey,
        this.#pool,
        this.#materials,
      );
      this.#computeBindGroup = null;
    }
    return this.#fallbackSource;
  }

  #ensureBindGroups(
    device: GPUDevice,
    frameUniforms: GPUBuffer,
    source: GroundCoverTerrainSource,
  ): void {
    if (
      !this.#computeLayout ||
      !this.#renderLayout ||
      !this.#rockRenderLayout ||
      !this.#paramsBuffer ||
      !this.#clumpBuffer ||
      !this.#rockBuffer
    ) {
      return;
    }
    if (
      !this.#renderBindGroup ||
      !this.#rockRenderBindGroup ||
      this.#boundUniforms !== frameUniforms
    ) {
      this.#renderBindGroup = device.createBindGroup({
        label: 'groundcover render',
        layout: this.#renderLayout,
        entries: [
          { binding: 0, resource: { buffer: frameUniforms } },
          { binding: 1, resource: { buffer: this.#paramsBuffer } },
          { binding: 2, resource: { buffer: this.#clumpBuffer } },
        ],
      });
      this.#rockRenderBindGroup = device.createBindGroup({
        label: 'groundcover rock render',
        layout: this.#rockRenderLayout,
        entries: [
          { binding: 0, resource: { buffer: frameUniforms } },
          { binding: 1, resource: { buffer: this.#rockBuffer } },
        ],
      });
    }
    if (
      this.#computeBindGroup &&
      this.#boundUniforms === frameUniforms &&
      this.#boundSource === source &&
      this.#boundGen === source.generation
    ) {
      return;
    }
    if (!this.#indirectBuffer || !this.#rockIndirectBuffer || !this.#sampler) return;
    this.#computeBindGroup = device.createBindGroup({
      label: 'groundcover cull',
      layout: this.#computeLayout,
      entries: [
        { binding: 0, resource: { buffer: frameUniforms } },
        { binding: 1, resource: { buffer: this.#paramsBuffer } },
        { binding: 2, resource: source.heightView },
        { binding: 3, resource: source.slopeView },
        { binding: 4, resource: source.materialView },
        { binding: 5, resource: this.#sampler },
        { binding: 6, resource: { buffer: this.#clumpBuffer } },
        { binding: 7, resource: { buffer: this.#indirectBuffer } },
        { binding: 8, resource: { buffer: this.#rockBuffer } },
        { binding: 9, resource: { buffer: this.#rockIndirectBuffer } },
      ],
    });
    this.#boundUniforms = frameUniforms;
    this.#boundSource = source;
    this.#boundGen = source.generation;
  }

  #packStaticUniforms(): void {
    const matSpec = packMaterialClassifiers(this.#materials, this.#paramsF32, PARAMS_OFF_MATERIALS);
    this.#speciesCount = packSpeciesUniforms(
      this.#speciesList,
      this.#materials,
      this.#paramsF32,
      this.#paramsU32,
      PARAMS_OFF_SPECIES,
    );
    this.#paramsU32[PARAMS_OFF_GRID_DIMS + 2] = this.#speciesCount >>> 0;
    this.#paramsU32[PARAMS_OFF_GRID_DIMS + 3] = Math.min(8, matSpec.materialCount) >>> 0;
    this.#paramsU32[PARAMS_OFF_MAT_META] = matSpec.waterId >>> 0;
    this.#paramsU32[PARAMS_OFF_MAT_META + 3] =
      ((matSpec.rockId & 0xff) |
        ((matSpec.sandId & 0xff) << 8) |
        ((matSpec.snowId & 0xff) << 16) |
        ((matSpec.grassId & 0xff) << 24)) >>>
      0;

    let maxP = 0;
    let maxAmp = 0;
    let minAmp = Number.POSITIVE_INFINITY;
    for (const sp of this.#speciesList) {
      const p = Math.max(0, Math.min(1, sp.densityPerHa / CELLS_PER_HA));
      if (p > maxP) maxP = p;
      const amp = clumpAmplitude(sp.densityPerHa, sp.clumping);
      if (amp > maxAmp) maxAmp = amp;
      if (amp < minAmp) minAmp = amp;
    }
    this.#maxDensityProb = maxP;
    this.#paramsF32[PARAMS_OFF_MAT_META + 1] = maxAmp;
    this.#paramsF32[PARAMS_OFF_MAT_META + 2] = Number.isFinite(minAmp) ? minAmp : 0;
  }

  #resetVelocity(): void {
    this.#hasPrevSample = false;
    this.#prevViewTick = -1;
    this.#smoothedSpeedMps = 0;
  }

  #measureSpeedMps(ctx: FrameContext, nowMs: number): number {
    const v = ctx.view;
    const C = ctx.ring.circumferenceM;
    if (
      !Number.isFinite(C) ||
      !(C > 0) ||
      !Number.isFinite(v.ts0) ||
      !Number.isFinite(v.s) ||
      !Number.isFinite(v.u) ||
      !Number.isFinite(v.h) ||
      !Number.isFinite(nowMs)
    ) {
      this.#resetVelocity();
      return 0;
    }
    const tickDtS = SIM_TICK_MS / 1000;

    const prevFinite =
      Number.isFinite(v.prevTs0) &&
      Number.isFinite(v.prevS) &&
      Number.isFinite(v.prevU) &&
      Number.isFinite(v.prevH);
    const interpDs = prevFinite ? deltaAlong(v.prevTs0, v.prevS, v.ts0, v.s, C) : Number.NaN;
    const interpDist = prevFinite ? Math.hypot(interpDs, v.u - v.prevU, v.h - v.prevH) : Number.NaN;
    if (interpDist === 0) {
      this.#prevViewTick = v.tick;
      this.#prevTickPrevTs0 = v.prevTs0;
      this.#prevTickPrevS = v.prevS;
      this.#prevTickPrevU = v.prevU;
      this.#prevTickPrevH = v.prevH;
      this.#prevFrameTs0 = v.ts0;
      this.#prevFrameS = v.s;
      this.#prevFrameU = v.u;
      this.#prevFrameH = v.h;
      this.#prevFrameNowMs = nowMs;
      this.#hasPrevSample = true;
      this.#smoothedSpeedMps = 0;
      return 0;
    }

    let measuredSpeed = 0;

    if (prevFinite && this.#hasPrevSample && v.tick > this.#prevViewTick) {
      const dTicks = v.tick - this.#prevViewTick;
      const tickDs = deltaAlong(this.#prevTickPrevTs0, this.#prevTickPrevS, v.prevTs0, v.prevS, C);
      const tickDist = Math.hypot(
        tickDs,
        v.prevU - this.#prevTickPrevU,
        v.prevH - this.#prevTickPrevH,
      );
      if (Number.isFinite(tickDist) && tickDist > 0 && tickDist < 500 * dTicks) {
        measuredSpeed = tickDist / (dTicks * tickDtS);
      }
      this.#prevViewTick = v.tick;
      this.#prevTickPrevTs0 = v.prevTs0;
      this.#prevTickPrevS = v.prevS;
      this.#prevTickPrevU = v.prevU;
      this.#prevTickPrevH = v.prevH;
    } else if (prevFinite && !this.#hasPrevSample) {
      this.#prevViewTick = v.tick;
      this.#prevTickPrevTs0 = v.prevTs0;
      this.#prevTickPrevS = v.prevS;
      this.#prevTickPrevU = v.prevU;
      this.#prevTickPrevH = v.prevH;
    }

    if (measuredSpeed === 0 && this.#hasPrevSample) {
      const dtS = (nowMs - this.#prevFrameNowMs) / 1000;
      if (dtS > 0.002 && dtS < 0.5) {
        const frameDs = deltaAlong(this.#prevFrameTs0, this.#prevFrameS, v.ts0, v.s, C);
        const frameDist = Math.hypot(frameDs, v.u - this.#prevFrameU, v.h - this.#prevFrameH);
        if (Number.isFinite(frameDist) && frameDist < 500) {
          measuredSpeed = frameDist / dtS;
        }
      }
    }

    this.#hasPrevSample = true;
    this.#prevFrameTs0 = v.ts0;
    this.#prevFrameS = v.s;
    this.#prevFrameU = v.u;
    this.#prevFrameH = v.h;
    this.#prevFrameNowMs = nowMs;

    if (Number.isFinite(measuredSpeed) && measuredSpeed > 0) {
      this.#smoothedSpeedMps =
        this.#smoothedSpeedMps === 0
          ? measuredSpeed
          : this.#smoothedSpeedMps * 0.35 + measuredSpeed * 0.65;
    }
    return this.#smoothedSpeedMps;
  }
}

const factory: RenderPassFactory = () => new GroundCoverPass();
export default factory;
