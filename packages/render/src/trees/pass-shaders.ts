// WGSL shader composition for `TreePass`: mesh, impostor, prepass, and compute cull shaders.
import { FRAME_UNIFORMS_WGSL } from '@arcward/core';
import { ambientSampleWgsl } from '../ambient/resources.ts';
import { HIZ_OCCLUSION_WGSL } from '../hiz/index.ts';
import { SEASON_LOOK_WGSL } from '../season-look/index.ts';
import { shadowAtWgsl } from '../shadows/shadow-at.ts';
import foliageWgsl from '../vegetation-look/foliage.wgsl?raw';
import windWgsl from '../vegetation-look/wind.wgsl?raw';
import { CYLINDER_MATH_WGSL, composeWgsl, OCTAHEDRAL_WGSL } from '../wgsl/index.ts';
import { buildTreeLightingWgsl } from './canopy-archetypes.ts';
import cullWgsl from './cull.wgsl?raw';
import { FROND_CARD_LOD0_WGSL } from './frond-cards.ts';
import impostorDrawWgsl from './impostor-draw.wgsl?raw';
import { TREE_F16_ALIASES_WGSL, TREE_F32_ALIASES_WGSL } from './lighting.ts';
import treesWgsl from './trees.wgsl?raw';

const TREE_PARAMS_WIND_ANCHOR = '  wind: vec4<f32>,';
const TREE_PARAMS_WIND_HOOKED = '  wind: vec4<f32>,\n  windOrigin: vec4<f32>,';
const TREE_POS_ANCHOR = '  @builtin(position) clipPos: vec4<f32>,';
const TREE_POS_INVARIANT = '  @invariant @builtin(position) clipPos: vec4<f32>,';
const TREE_MESH_VOUT_ANCHOR = '  @location(4) @interpolate(flat, either) fadeCode: f32,';
const TREE_MESH_VOUT_HOOKED = [
  '  @location(3) camRelPos: vec3<f32>,',
  '  @location(4) @interpolate(flat, either) fadeCode: f32,',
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
  '  return vec4<f32>(shadeTreeLit(in.shadedAlbedo, frondN, in.shadeData.x, frondBack) + duskBoost, 1.0);';
const TREE_MESH_CALL_HOOKED = [
  '  let distSq = dot(in.camRelPos, in.camRelPos);',
  '  let invDist = inverseSqrt(max(distSq, 1e-8));',
  '  let distM = select(240.0, distSq * invDist, in.clipPos.w > (1.0 / 240.0));',
  '  let viewDir = -in.camRelPos * invDist;',
  '  return vec4<f32>(shadeTreeLit(in.shadedAlbedo, frondN, in.shadeData.x, frondBack, viewDir, distM, in.camRelPos, in.clipPos.xy * frame.internalSize.zw, in.clipPos.w) + duskBoost, 1.0);',
].join('\n');
const TREE_IMP_VOUT_ANCHOR = '  @location(3) @interpolate(flat, either) lightParams: vec2<f32>,';
const TREE_IMP_VOUT_HOOKED = [
  '  @location(3) @interpolate(flat, either) lightParams: vec2<f32>,',
  '  @location(4) @interpolate(flat, either) hookViewDirDist: vec4<f32>,',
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
  let spIdx = min(bucket.ids.y, 63u);
  let isLeaf = clamp(in.attrs.x, 0.0, 1.0);
  let isDeciduous = palette.entries[spIdx].autumn.a;
  let leafKeepThresh = select(1.0, seasonLeaf(), isDeciduous > 0.5 && isLeaf > 0.5);
  var out: TreeMeshPrepassVOut;
  if (leafKeepThresh <= 0.01) {
    out.clipPos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    return out;
  }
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
  out.clipPos = frame.viewProj * vec4<f32>(g.camRelPos, 1.0);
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
  // Flag byte 4 = opaque solid bark/trunk (bit 1 clear -> full 1.0x contact shadow caster),
  // flag byte 3 = translucent foliage leaves (bit 1 set -> softened foliage contact umbra).
  let flagByte = select(4.0 / 255.0, 3.0 / 255.0, in.prepassMeta.y >= 0.5);
  var out: TreePrepassOut;
  out.normalRoughness = vec4<f32>(vec2<f32>(octEncodeTreeMeshH(N)), f32(roughness), flagByte);
  out.motion = motionUv;
  return out;
}

@fragment
fn fsPrepassOpaque(in: TreeMeshPrepassVOut) -> TreePrepassOut {
  return buildTreeMeshPrepass(in);
}

@fragment
fn fsPrepassFade(in: TreeMeshPrepassVOut) -> TreePrepassOut {
  var frondKeep = true;
  if ((bucket.ids.x & 64u) == 0u) {
    let fm = frondMeta.entries[min(bucket.ids.y, 63u)];
    let fr = sampleFrondCardLod0(in.leafCellAndKeep.xy * 0.45, u32(clamp(fm.x + 0.5, 0.0, 3.0)), in.worldNormal, fm.y, fm.z, in.prepassMeta.y);
    frondKeep = fr.keep;
  }
  if (!frondKeep || !treeDitherKeep(in.clipPos.xy, in.prepassMeta.x)) {
    discard;
  }
  if (!treeLeafThinKeep(in.leafCellAndKeep.xyz, in.leafCellAndKeep.w)) {
    discard;
  }
  return buildTreeMeshPrepass(in);
}
`;

// Matches impostor-draw.wgsl (#409): omits `@builtin(frag_depth)` so Early-Z stays active
// and `#impostorEqualPipeline` matches the invariant quad clip depth written here.
const TREE_IMP_PREPASS_WGSL = /* wgsl */ `
struct TreeImpPrepassVOut {
  @invariant @builtin(position) clipPos: vec4<f32>,
  @location(0) quadUv: vec2<f32>,
  @location(1) prevUvNum: vec3<f32>,
  // x: cos(yaw), y: sin(yaw), z: sin(theta), w: cos(theta)
  @location(2) @interpolate(flat, either) rotTrig: vec4<f32>,
  // x: continuous azimuth in [0, 1), y: elevT (0..1), z: signed fadeCode, w: distM
  @location(3) @interpolate(flat, either) impMeta: vec4<f32>,
  @location(4) @interpolate(flat, either) farOct: vec2<f32>,
  @location(5) @interpolate(flat, either) instPhase: f32,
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
  let atlasUv = computeImpostorAtlasUvFromParams(
    in.clipPos.xy,
    in.quadUv,
    in.impMeta.x,
    in.impMeta.y,
  );
  let layer = i32(bucket.ids.z);
  let albedoSample = textureSampleLevel(albedoAtlas, linearSampler, atlasUv, layer, 0.0);
  if (albedoSample.a < 0.45) {
    discard;
  }
  if (!impostorSeasonKeep(albedoSample, in.quadUv, in.instPhase)) {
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

/** Trees bind @group(0)=pass, @group(1)=bucket, @group(2)=shadows, leaving @group(3) for ambient within maxBindGroups=4. */
export const TREE_AMBIENT_BIND_GROUP = 3;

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
    SEASON_LOOK_WGSL,
    CYLINDER_MATH_WGSL,
    OCTAHEDRAL_WGSL,
    ambientSampleWgsl(TREE_AMBIENT_BIND_GROUP),
    shadowAtWgsl(2, useF16),
    foliageWgsl,
    windWgsl,
    buildTreeLightingWgsl(),
    FROND_CARD_LOD0_WGSL,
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
    SEASON_LOOK_WGSL,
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
    HIZ_OCCLUSION_WGSL,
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
