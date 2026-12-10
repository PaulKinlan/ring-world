// WGSL for the model pass (render-model-pass, #1102): instance placement, the placeholder
// surface `modelSurface()`, the shared light model, and the entry points of the prepass,
// lit and shadow pipelines. Raw WebGPU, no engine.
//
// Spaces. A model file is in metres, right-handed, +y up, origin at the centre of its base
// (core models.ts). The frame is the camera's local frame: x = +s, y = +u, z = up, camera
// at the origin. The model is placed with
//   model (x, y, z) -> local (s, u, h) = (z, x, y)
// which is a proper rotation (a cyclic swap), so the file's counter-clockwise front faces
// become the clockwise front faces the render conventions use, with no index flip. At yaw 0
// the model's nose (+z, glTF's forward) points along +s and its +x to +u, the camera's right
// when it faces +s; yaw turns +s toward +u, as the camera's yaw does. Then the
// instance is scaled, tilted by the ring's curvature at its position (arc x / R, as
// `cylinderRotateNormal` turns terrain normals) and moved to its camera-relative position.
//
// Normals in the file are octahedral (`snorm16x2`, -1..1) over the model's own axes, with
// +z as the encoding's pole: the same `octDecode` as the G-buffer after mapping to 0..1.
import { FRAME_UNIFORMS_WGSL } from '@arcward/core';
import { ambientSampleWgsl } from '../ambient/resources.ts';
import { SHADOW_CASTER_WGSL } from '../shadows/casters.ts';
import { shadowAtWgsl } from '../shadows/shadow-at.ts';
import { CYLINDER_MATH_WGSL, composeWgsl, OCTAHEDRAL_WGSL } from '../wgsl/index.ts';
import { modelMaterialWgsl } from './material/index.ts';

/** Bind groups of the lit and prepass pipelines. */
export const MODEL_GROUP = 0;
export const MODEL_SHADOW_GROUP = 1;
export const MODEL_AMBIENT_GROUP = 2;
export const MODEL_MATERIAL_GROUP = 3;
/** Group of the model bindings in the shadow caster pipelines (group 0 is the cascade). */
export const MODEL_CASTER_GROUP = 1;

/** Material flag byte written to `normalRoughness.a`: 1 is an opaque hard surface, as land. */
export const MODEL_MATERIAL_FLAG = 1;

/** Hue-preserving HDR ceiling for hero 3D models (prevents bloom blowout while preserving tint). */
export const MODEL_HDR_CAP = 3.2;

/**
 * The instance record on the GPU: the contract's 8 floats (MODEL_INSTANCE_FIELD), except
 * that slot 5 (`modelIndex`, not needed: every draw is one model) holds the low end of the
 * dither keep range and slot 7 (`fade`) its high end. See `ditherKeepRange` in lod.ts.
 */
function bindingsWgsl(group: number): string {
  return /* wgsl */ `
struct ModelInstance {
  pos: vec3<f32>,
  yaw: f32,
  scale: f32,
  keepLo: f32,
  tintSeed: f32,
  keepHi: f32,
};
@group(${group}) @binding(0) var<uniform> frame: FrameUniforms;
@group(${group}) @binding(1) var<storage, read> modelInstances: array<ModelInstance>;
// Material role words (material/names.ts), slot 0 the identity, slot m + 1 model m's. An
// instance's tint seed carries its slot in the integer part (pass.ts #tagRoles).
@group(${group}) @binding(2) var<storage, read> modelRoles: array<u32>;
`;
}

const PLACE_WGSL = /* wgsl */ `
struct ModelVertexIn {
  @builtin(instance_index) instance: u32,
  @location(0) position: vec3<f32>,
  @location(1) normalOct: vec2<f32>,
  @location(2) uv: vec2<f32>,
  @location(3) masks: vec4<f32>,
};

struct ModelPlaced {
  camRelPos: vec3<f32>,
  normal: vec3<f32>,
  up: vec3<f32>,
};

// Model space (right-handed, +y up) to the local frame using precomputed (cos(yaw), sin(yaw)).
fn modelToLocalBasis(v: vec3<f32>, c: f32, sn: f32) -> vec3<f32> {
  return vec3<f32>(v.z * c - v.x * sn, v.z * sn + v.x * c, v.y);
}

fn modelToLocal(v: vec3<f32>, yaw: f32) -> vec3<f32> {
  return modelToLocalBasis(v, cos(yaw), sin(yaw));
}

// Evaluates (cos(theta), sin(theta)) once per vertex for arc ds / R (matching cylinderRotateNormal).
fn modelRingBasis(ds: f32, radiusM: f32) -> vec2<f32> {
  let R = max(1000.0, radiusM);
  let theta = ds / R;
  let halfTheta = 0.5 * theta;
  let sinTheta = theta * sincSafe(theta);
  let sinHalf = halfTheta * sincSafe(halfTheta);
  let cosTheta = 1.0 - 2.0 * sinHalf * sinHalf;
  return vec2<f32>(cosTheta, sinTheta);
}

fn modelRotateRing(localV: vec3<f32>, cs: vec2<f32>) -> vec3<f32> {
  return vec3<f32>(
    localV.x * cs.x - localV.z * cs.y,
    localV.y,
    localV.x * cs.y + localV.z * cs.x,
  );
}

fn modelDecodeNormal(e: vec2<f32>) -> vec3<f32> {
  return octDecode(e * 0.5 + 0.5);
}

fn modelPlacePos(inst: ModelInstance, position: vec3<f32>) -> vec3<f32> {
  let local = modelToLocal(position, inst.yaw) * inst.scale;
  let ringCs = modelRingBasis(inst.pos.x, frame.ring.x);
  return modelRotateRing(local, ringCs) + inst.pos;
}

fn modelPlace(inst: ModelInstance, position: vec3<f32>, normalOct: vec2<f32>) -> ModelPlaced {
  let cy = cos(inst.yaw);
  let sy = sin(inst.yaw);
  let local = modelToLocalBasis(position, cy, sy) * inst.scale;
  let localN = modelToLocalBasis(modelDecodeNormal(normalOct), cy, sy);
  let ringCs = modelRingBasis(inst.pos.x, frame.ring.x);
  var out: ModelPlaced;
  out.camRelPos = modelRotateRing(local, ringCs) + inst.pos;
  let rotN = modelRotateRing(localN, ringCs);
  let rotLen2 = dot(rotN, rotN);
  out.normal = select(
    vec3<f32>(0.0, 0.0, 1.0),
    rotN * inverseSqrt(max(rotLen2, 1e-8)),
    rotLen2 > 1e-8,
  );
  // Exact equivalent of cylinderRotateNormal(vec3(0, 0, 1), inst.pos.x, frame.ring.x).
  out.up = vec3<f32>(-ringCs.y, 0.0, ringCs.x);
  return out;
}

// Interleaved gradient noise (Jimenez 2014) in [0, 1): the same pattern as the trees' dither.
fn modelDitherNoise(fragXY: vec2<f32>) -> f32 {
  let magic = vec3<f32>(0.06711056, 0.00583715, 52.9829189);
  return fract(magic.z * fract(dot(floor(fragXY), magic.xy)));
}

fn modelDitherKeep(fragXY: vec2<f32>, keepLo: f32, keepHi: f32) -> bool {
  let n = modelDitherNoise(fragXY);
  return n >= keepLo && n < keepHi;
}
`;

/**
 * The placeholder surface. `render-model-weathering` replaces this one function (and its
 * structs may grow fields); everything else reads only `ModelSurface`.
 */
export const MODEL_SURFACE_WGSL = /* wgsl */ `
// The same structs as render-model-weathering's material (PR #1128), so its modelSurface()
// drops in for this one with no change to the pass's shaders.
struct ModelSurfaceInput {
  // Model-space position in metres (+y up).
  objPos: vec3<f32>,
  // Unit normal and the ring's local up (+h), both in the camera's local frame.
  normal: vec3<f32>,
  up: vec3<f32>,
  // The vertex masks as unorm8x4 reads them: (materialId / 255, ambient occlusion, edge wear, spare).
  masks: vec4<f32>,
  // 0..1 per instance (MODEL_INSTANCE_FIELD.tintSeed).
  tintSeed: f32,
  // The model's material role word; 0 keeps local ids as base materials (unused here).
  roles: u32,
}

struct ModelSurface {
  albedo: vec3<f32>, // linear RGB
  roughness: f32,
  metallic: f32,
  occlusion: f32, // scales the ambient (sky and bounce) term only
}

fn modelHash11(x: f32) -> f32 {
  return fract(sin(x * 127.1 + 311.7) * 43758.5453);
}

// Placeholder: neutral stone, a mid grey that each material id and instance nudges a little,
// lighter on worn edges, rough, with the baked occlusion. No colour lives in a model.
fn modelSurface(i: ModelSurfaceInput) -> ModelSurface {
  let materialId = round(i.masks.x * 255.0);
  let edgeWear = i.masks.z;
  let grey = 0.30 + (modelHash11(materialId) - 0.5) * 0.08 + (i.tintSeed - 0.5) * 0.06 + 0.10 * edgeWear;
  var out: ModelSurface;
  out.albedo = vec3<f32>(grey * 1.03, grey, grey * 0.95);
  out.roughness = clamp(0.84 - 0.18 * edgeWear, 0.0, 1.0);
  out.metallic = 0.0;
  out.occlusion = mix(0.35, 1.0, i.masks.y);
  return out;
}
`;

function buildVaryingsWgsl(hasModelMaterial: boolean): string {
  const jitInit = hasModelMaterial
    ? /* wgsl */ `
  let seedFrac = fract(out.inst.z);
  let seedI = i32(seedFrac * 65536.0);
  let jit = vec3<f32>(
    mmHash3(vec3<i32>(seedI, 1, 7)),
    mmHash3(vec3<i32>(seedI, 2, 7)),
    mmHash3(vec3<i32>(seedI, 3, 7)),
  ) * 2.0 - 1.0;
  out.jitMul = (1.0 + 0.08 * jit.x) * (vec3<f32>(1.0) + 0.04 * jit.yzx);`
    : '  out.jitMul = vec3<f32>(1.0);';
  return /* wgsl */ `
struct ModelVOut {
  @invariant @builtin(position) pos: vec4<f32>,
  @location(0) camRelPos: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(3) masks: vec4<f32>,
  @location(4) modelPos: vec3<f32>,
  @location(5) @interpolate(flat) inst: vec3<f32>, // keepLo, keepHi, tintSeed
  @location(6) @interpolate(flat) up: vec3<f32>, // the ring's local up at the instance
  @location(7) @interpolate(flat) roles: u32, // the model's material role word
  @location(8) @interpolate(flat) jitMul: vec3<f32>, // hoisted per-instance tint multiplier
};

@vertex
fn vs(v: ModelVertexIn) -> ModelVOut {
  let inst = modelInstances[v.instance];
  let placed = modelPlace(inst, v.position, v.normalOct);
  var out: ModelVOut;
  out.pos = frame.viewProj * vec4<f32>(placed.camRelPos, 1.0);
  out.camRelPos = placed.camRelPos;
  out.normal = placed.normal;
  out.masks = v.masks;
  out.modelPos = v.position;
  let roleSlot = u32(max(floor(inst.tintSeed), 0.0));
  out.inst = vec3<f32>(inst.keepLo, inst.keepHi, inst.tintSeed - f32(roleSlot));
  out.roles = modelRoles[min(roleSlot, arrayLength(&modelRoles) - 1u)];
  out.up = placed.up;
${jitInit}
  return out;
}

struct ModelShading {
  surf: ModelSurface,
  normal: vec3<f32>,
};

const MODEL_DISTANT_MAT_DIST2: f32 = 10000.0; // 100 m: 3D surface noise is sub-pixel past 100 m
const MODEL_PREPASS_MAT_DIST2: f32 = 3600.0; // 60 m: prepass only outputs normal + macro roughness
const MODEL_SPEC_MAX_DIST2: f32 = 40000.0; // 200 m: micro-specular glints drop below threshold

fn modelNormalizedN(in: ModelVOut, frontFacing: bool) -> vec3<f32> {
  let nLen2 = dot(in.normal, in.normal);
  var n = select(
    vec3<f32>(0.0, 0.0, 1.0),
    in.normal * inverseSqrt(max(nLen2, 1e-8)),
    nLen2 > 1e-8,
  );
  if (!frontFacing) {
    n = -n;
  }
  return n;
}
`;
}

const MODEL_MACRO_SURFACE_HELPERS_WGSL = /* wgsl */ `
// Distant macro mirror of modelSurface() replacing high-frequency 3D mmFbm/mmNoise (88 hashes)
// with analytical mean 0.5 while preserving palette, instance tint drift, edge wear, grime, dust and cover.
override MODEL_MACRO_ONLY: bool = false;

fn modelSurfaceMacro(i: ModelSurfaceInput, jitMul: vec3<f32>) -> ModelSurface {
  let id = modelMaterialRole(u32(round(i.masks.x * 255.0)), i.roles);
  let ao = clamp(i.masks.y, 0.0, 1.0);
  let edge = clamp(i.masks.z, 0.0, 1.0);
  let seed = fract(i.tintSeed);
  let isGlass = id == 7u;

  var albedo = modelMaterial.palette[id].rgb * jitMul;
  var rough = modelMaterial.palette[id].w;
  var metal = modelMaterial.metallic[id / 4u][id % 4u];
  let undercoat = modelMaterial.palette[3].rgb;

  let amount = clamp(modelMaterial.weather.x + (seed - 0.5) * 0.16 * step(0.001, modelMaterial.weather.x), 0.0, 1.0);
  let st = modelWeatherStages(amount);
  let upFacing = dot(i.normal, i.up);

  if (id == 4u) {
    rough = clamp(mix(rough, 0.36, edge * 0.65), 0.20, 0.92);
    albedo = albedo * (1.0 + 0.08 * edge);
  } else if (id == 5u) {
    let stonePatina = smoothstep(0.35, 0.88, upFacing) * (0.14 + 0.28 * amount) * (0.65 + 0.35 * (1.0 - ao));
    if (stonePatina > 0.0) {
      let patinaCol = select(
        mix(modelMaterial.dust.rgb * 0.85, vec3<f32>(0.14, 0.21, 0.09), 0.45),
        modelMaterial.cover.rgb,
        modelMaterial.coverRamp.z > 0.0,
      );
      albedo = mix(albedo, patinaCol, stonePatina);
      rough = mix(rough, 0.94, stonePatina);
    }
  }

  let edgeStrength = modelMaterial.weather.y + (1.0 - modelMaterial.weather.y) * amount;
  let wear = select(smoothstep(0.35, 0.85, edge) * edgeStrength, 0.0, isGlass);
  albedo = mix(albedo, undercoat * 1.15, wear);
  metal = mix(metal, 1.0, wear * 0.9);
  rough = mix(rough, 0.32, wear);

  if (MM_HAS_STAIN && st.x > 0.0) {
    let streak = 0.02563477 * st.x;
    let crevice = (1.0 - ao) * st.x;
    let grime = modelMaterial.dust.rgb * 0.35;
    albedo = mix(albedo, albedo * grime * 2.2, clamp(streak * 0.7 + crevice * 0.5, 0.0, 1.0));
    rough = min(rough + 0.18 * streak + 0.1 * crevice, 1.0);
  }

  let heavyMask = select(0.0, 0.5 * st.z, MM_HAS_HEAVY);
  if ((MM_HAS_RUST && st.y > 0.0) || heavyMask > 0.0) {
    let warmMetal = undercoat.r > undercoat.b * 1.35;
    let rustCol = select(vec3<f32>(0.26, 0.085, 0.03), vec3<f32>(0.1, 0.32, 0.24), warmMetal);
    if (MM_HAS_RUST && st.y > 0.0) {
      let rustN = 0.5 + 0.3 * (1.0 - ao) + 0.15 * edge;
      let rustMask = smoothstep(0.82 - 0.42 * st.y, 0.95 - 0.3 * st.y, rustN) * st.y;
      if (rustMask > 0.0) {
        let metalW = clamp(metal, 0.0, 1.0);
        let chalk = vec3<f32>(mmLuma(albedo)) * 0.95 + 0.02;
        let paintFade = mix(albedo, mix(chalk, albedo, 0.4), rustMask * 0.6);
        albedo = select(mix(paintFade, rustCol, rustMask * metalW), albedo, isGlass);
        metal = mix(metal, 0.0, rustMask * metalW);
        rough = mix(rough, 0.88, rustMask);
      }
    }
    if (heavyMask > 0.0) {
      let caked = mix(rustCol * 0.7, modelMaterial.dust.rgb * 0.3, 0.55);
      albedo = mix(albedo, caked, heavyMask * 0.8);
      metal = mix(metal, 0.0, heavyMask);
      rough = mix(rough, 0.95, heavyMask);
    }
  }

  if (MM_HAS_DUST && modelMaterial.dust.w != 0.0) {
    let dustW = modelMaterial.dust.w * (0.2 + 0.8 * amount)
      * clamp(0.45 * (1.0 - ao) + 0.55 * max(upFacing, 0.0), 0.0, 1.0) * 0.775;
    if (dustW > 0.0) {
      albedo = mix(albedo, modelMaterial.dust.rgb, dustW);
      rough = mix(rough, 0.92, dustW);
      metal = mix(metal, 0.0, dustW);
    }
  }

  if (MM_HAS_COVER && modelMaterial.coverRamp.z > 0.0) {
    let kind = u32(round(modelMaterial.coverRamp.w));
    var c = modelAccumulation(modelMaterial.coverRamp, upFacing);
    if (kind == 2u) {
      c *= (0.15 + 0.85 * amount) * (0.55 + 0.45 * (1.0 - ao));
    }
    c = clamp(c, 0.0, 1.0);
    if (c > 0.0) {
      albedo = mix(albedo, modelMaterial.cover.rgb, c);
      rough = mix(rough, modelMaterial.cover.w, c);
      metal = mix(metal, 0.0, c);
    }
  }

  let cavity = 1.0 - ao;
  albedo = albedo * mix(1.0, 0.80, cavity * cavity);

  var s: ModelSurface;
  s.albedo = clamp(albedo, vec3<f32>(0.0), vec3<f32>(1.0));
  s.roughness = clamp(rough, 0.04, 1.0);
  s.metallic = clamp(metal, 0.0, 1.0);
  s.occlusion = mmCavityAo(ao, edge) * (1.0 - 0.3 * heavyMask);
  return s;
}

fn modelRoughnessMacro(i: ModelSurfaceInput) -> f32 {
  let id = modelMaterialRole(u32(round(i.masks.x * 255.0)), i.roles);
  let ao = clamp(i.masks.y, 0.0, 1.0);
  let edge = clamp(i.masks.z, 0.0, 1.0);
  let seed = fract(i.tintSeed);
  let isGlass = id == 7u;

  var rough = modelMaterial.palette[id].w;
  let amount = clamp(modelMaterial.weather.x + (seed - 0.5) * 0.16 * step(0.001, modelMaterial.weather.x), 0.0, 1.0);
  let st = modelWeatherStages(amount);
  let upFacing = dot(i.normal, i.up);

  if (id == 4u) {
    rough = clamp(mix(rough, 0.36, edge * 0.65), 0.20, 0.92);
  } else if (id == 5u) {
    let stonePatina = smoothstep(0.35, 0.88, upFacing) * (0.14 + 0.28 * amount) * (0.65 + 0.35 * (1.0 - ao));
    rough = mix(rough, 0.94, stonePatina);
  }

  let edgeStrength = modelMaterial.weather.y + (1.0 - modelMaterial.weather.y) * amount;
  let wear = select(smoothstep(0.35, 0.85, edge) * edgeStrength, 0.0, isGlass);
  rough = mix(rough, 0.32, wear);
  if (MM_HAS_STAIN && st.x > 0.0) {
    rough = min(rough + 0.18 * (0.02563477 * st.x) + 0.1 * ((1.0 - ao) * st.x), 1.0);
  }

  if (MM_HAS_RUST && st.y > 0.0) {
    let rustN = 0.5 + 0.3 * (1.0 - ao) + 0.15 * edge;
    let rustMask = smoothstep(0.82 - 0.42 * st.y, 0.95 - 0.3 * st.y, rustN) * st.y;
    rough = mix(rough, 0.88, rustMask);
  }
  if (MM_HAS_HEAVY && st.z > 0.0) {
    rough = mix(rough, 0.95, 0.5 * st.z);
  }

  if (MM_HAS_DUST && modelMaterial.dust.w != 0.0) {
    let dustW = modelMaterial.dust.w * (0.2 + 0.8 * amount)
      * clamp(0.45 * (1.0 - ao) + 0.55 * max(upFacing, 0.0), 0.0, 1.0) * 0.775;
    rough = mix(rough, 0.92, dustW);
  }

  if (MM_HAS_COVER && modelMaterial.coverRamp.z > 0.0) {
    let kind = u32(round(modelMaterial.coverRamp.w));
    var c = modelAccumulation(modelMaterial.coverRamp, upFacing);
    if (kind == 2u) {
      c *= (0.15 + 0.85 * amount) * (0.55 + 0.45 * (1.0 - ao));
    }
    c = clamp(c, 0.0, 1.0);
    rough = mix(rough, modelMaterial.cover.w, c);
  }
  return clamp(rough, 0.04, 1.0);
}
`;

function buildShadingLookupWgsl(hasModelMaterial: boolean): string {
  const macroHelpers = hasModelMaterial ? MODEL_MACRO_SURFACE_HELPERS_WGSL : '';
  const evalSurf = hasModelMaterial
    ? /* wgsl */ `
  var surf: ModelSurface;
  if (MODEL_MACRO_ONLY || dist2 >= MODEL_DISTANT_MAT_DIST2) {
    surf = modelSurfaceMacro(s, in.jitMul);
  } else {
    surf = modelSurfaceCore(s, in.jitMul);
  }`
    : '  let surf = modelSurface(s);';
  const evalPrepassRough = hasModelMaterial
    ? /* wgsl */ `
  if (dist2 >= MODEL_PREPASS_MAT_DIST2) {
    return modelRoughnessMacro(s);
  }
  return modelRoughness(s);`
    : '  return modelSurface(s).roughness;';
  const roleLookup = hasModelMaterial
    ? 'fn modelRoleId(masks: vec4<f32>, roles: u32) -> u32 { return modelMaterialRole(u32(round(masks.x * 255.0)), roles); }'
    : 'fn modelRoleId(masks: vec4<f32>, _roles: u32) -> u32 { return min(u32(round(masks.x * 255.0)), 7u); }';
  return /* wgsl */ `
${macroHelpers}
${roleLookup}
fn modelShadingOfDist(in: ModelVOut, frontFacing: bool, dist2: f32) -> ModelShading {
  let n = modelNormalizedN(in, frontFacing);
  var s: ModelSurfaceInput;
  s.objPos = in.modelPos;
  s.normal = n;
  s.up = in.up;
  s.masks = in.masks;
  s.tintSeed = in.inst.z;
  s.roles = in.roles;
${evalSurf}
  var out: ModelShading;
  out.surf = surf;
  out.normal = n;
  return out;
}

fn modelShadingOf(in: ModelVOut, frontFacing: bool) -> ModelShading {
  return modelShadingOfDist(in, frontFacing, dot(in.camRelPos, in.camRelPos));
}

fn modelPrepassRoughness(in: ModelVOut, n: vec3<f32>, dist2: f32) -> f32 {
  var s: ModelSurfaceInput;
  s.objPos = in.modelPos;
  s.normal = n;
  s.up = in.up;
  s.masks = in.masks;
  s.tintSeed = in.inst.z;
  s.roles = in.roles;
${evalPrepassRough}
}
`;
}

const PREPASS_WGSL = /* wgsl */ `
struct ModelPrepassOut {
  @location(0) normalRoughness: vec4<f32>,
  @location(1) motion: vec2<f32>,
};

fn modelPrepassOut(in: ModelVOut, frontFacing: bool) -> ModelPrepassOut {
  let n = modelNormalizedN(in, frontFacing);
  let dist2 = dot(in.camRelPos, in.camRelPos);
  let roughness = modelPrepassRoughness(in, n, dist2);
  // Unjittered screen uv now and last frame (as terrain): models do not move yet, so the
  // motion is the camera's.
  let invSize = select(
    frame.viewport.zw,
    frame.internalSize.zw,
    frame.internalSize.x > 0.5 && frame.internalSize.y > 0.5,
  );
  let curUv =
    in.pos.xy * invSize - vec2<f32>(frame.jitter.x * 0.5, -frame.jitter.y * 0.5);
  let prevClip = frame.prevViewProj * vec4<f32>(in.camRelPos, 1.0);
  var motionUv = vec2<f32>(2.0, 2.0);
  if (prevClip.w > 1e-6) {
    let prevNdc = prevClip.xy / prevClip.w;
    let prevUv = vec2<f32>(prevNdc.x * 0.5 + 0.5, 0.5 - prevNdc.y * 0.5);
    motionUv = curUv - prevUv;
  }
  var out: ModelPrepassOut;
  out.normalRoughness =
    vec4<f32>(octEncode(n), roughness, ${MODEL_MATERIAL_FLAG}.0 / 255.0);
  out.motion = motionUv;
  return out;
}

@fragment
fn fsPrepass(in: ModelVOut, @builtin(front_facing) ff: bool) -> ModelPrepassOut {
  return modelPrepassOut(in, ff);
}

@fragment
fn fsPrepassFade(in: ModelVOut, @builtin(front_facing) ff: bool) -> ModelPrepassOut {
  if (!modelDitherKeep(in.pos.xy, in.inst.x, in.inst.y)) {
    discard;
  }
  return modelPrepassOut(in, ff);
}
`;

const LIT_WGSL = /* wgsl */ `
const MODEL_HDR_CAP: f32 = 3.2;

fn clampModelHdr(rgb: vec3<f32>) -> vec3<f32> {
  let safe = vec3<f32>(
    select(0.0, rgb.x, rgb.x == rgb.x),
    select(0.0, rgb.y, rgb.y == rgb.y),
    select(0.0, rgb.z, rgb.z == rgb.z),
  );
  let clamped = clamp(safe, vec3<f32>(0.0), vec3<f32>(1e20));
  let peak = max(clamped.x, max(clamped.y, clamped.z));
  if (peak > MODEL_HDR_CAP) {
    return clamped * (MODEL_HDR_CAP / peak);
  }
  return clamped;
}

// The same light as terrain.wgsl: the star (with cascaded, height-field, cloud and contact
// shadows through shadowAt), a sky and ground hemisphere fill scaled by star visibility,
// and screen-space ambient occlusion through ambientAt. Aerial perspective is added later
// by the atmosphere pass from depth, as for every opaque surface.
fn modelLit(in: ModelVOut, frontFacing: bool) -> vec4<f32> {
  let dist2 = dot(in.camRelPos, in.camRelPos);
  let sh = modelShadingOfDist(in, frontFacing, dist2);
  let surf = sh.surf;
  let N = sh.normal;
  let invDist = inverseSqrt(max(dist2, 1e-8));
  let distM = dist2 * invDist;

  let sunLen2 = dot(frame.sunDir.xyz, frame.sunDir.xyz);
  let L = select(
    vec3<f32>(0.0, 0.0, 1.0),
    frame.sunDir.xyz * inverseSqrt(max(sunLen2, 1e-8)),
    sunLen2 > 1e-8,
  );
  let sunVisRaw = select(0.0, frame.sunDir.w, frame.sunDir.w == frame.sunDir.w);
  let sunVis = clamp(sunVisRaw, 0.0, 1.0);
  let sunColRaw = vec3<f32>(
    select(0.0, frame.sunColor.r, frame.sunColor.r == frame.sunColor.r),
    select(0.0, frame.sunColor.g, frame.sunColor.g == frame.sunColor.g),
    select(0.0, frame.sunColor.b, frame.sunColor.b == frame.sunColor.b),
  );
  let sunCol = clamp(sunColRaw, vec3<f32>(0.0), vec3<f32>(1e20));
  let ndotl = max(dot(N, L), 0.0);

  var shadow = 1.0;
  if (sunVis > 1e-5 && ndotl > 0.0) {
    shadow = shadowAt(in.camRelPos, N);
  }
  let invSize = select(
    frame.viewport.zw,
    frame.internalSize.zw,
    frame.internalSize.x > 0.5 && frame.internalSize.y > 0.5,
  );
  let screenUv = in.pos.xy * invSize;
  let ao = ambientAt(screenUv, surf.occlusion, distM);

  let sunVisH = mf16(sunVis);
  let sunColH = mvec3(clamp(sunCol, vec3<f32>(0.0), vec3<f32>(64.0)));
  let ndotlH = mf16(ndotl);
  let aoH = mf16(clamp(select(1.0, ao, ao == ao), 0.0, 1.0));
  let albH = mvec3(clamp(surf.albedo, vec3<f32>(0.0), vec3<f32>(4.0)));
  let roughH = mf16(clamp(surf.roughness, 0.0, 1.0));
  let metalH = mf16(clamp(surf.metallic, 0.0, 1.0));
  let skyOcc = mf16(0.50) + mf16(0.50) * ndotlH;
  let skyFill = mvec3(mf16(0.15), mf16(0.22), mf16(0.34)) * (mf16(0.12) + mf16(0.88) * sunVisH) * skyOcc;
  let groundFill = mvec3(mf16(0.04), mf16(0.035), mf16(0.03)) * (mf16(0.15) + mf16(0.85) * sunVisH);
  let hemi = mix(groundFill, skyFill, mf16(0.5) + mf16(0.5) * mf16(N.z));
  let diffuseAlbedoH = albH * (mf16(1.0) - metalH);
  var color = vec3<f32>(diffuseAlbedoH * hemi * aoH);

  let roleId = modelRoleId(in.masks, in.roles);
  let isGlass = roleId == 7u;
  let isTrim = roleId == 4u;
  let V = -in.camRelPos * invDist;
  let ndotv = mf16(clamp(dot(N, V), 0.0, 1.0));
  let omv = mf16(1.0) - ndotv;
  let omv2 = omv * omv;
  let fresnel5 = omv2 * omv2 * omv;

  // Analytic horizon sky-bounce IBL for metals, anodized trim, and luminous Fresnel glass.
  if (surf.metallic > 0.04 || isGlass || isTrim || surf.roughness < 0.65) {
    let R = reflect(-V, N);
    let RzH = mf16(R.z);
    let horizonGlow = mf16(exp2(abs(R.z) * -7.934823)) * (mf16(0.28) + mf16(0.72) * sunVisH);
    let zenithSky = mvec3(mf16(0.14), mf16(0.24), mf16(0.42)) * (mf16(0.12) + mf16(0.88) * sunVisH);
    let horizonBand = mix(
      mvec3(mf16(0.34), mf16(0.42), mf16(0.52)),
      sunColH * mf16(0.42) + mvec3(mf16(0.20), mf16(0.22), mf16(0.26)),
      mf16(0.45),
    ) * (mf16(0.14) + mf16(0.86) * sunVisH);
    let envGround = mvec3(mf16(0.06), mf16(0.055), mf16(0.048)) * (mf16(0.15) + mf16(0.85) * sunVisH);
    let envSky = mix(horizonBand, zenithSky, smoothstep(mf16(0.0), mf16(0.55), RzH));
    let envCol = mix(envGround, envSky, smoothstep(mf16(-0.12), mf16(0.08), RzH)) + horizonBand * (horizonGlow * mf16(0.35));

    if (isGlass) {
      color *= mix(0.62, 1.0, f32(omv2));
      let glassRefl = vec3<f32>(envCol) * ((0.10 + 1.35 * f32(fresnel5)) * (1.0 - surf.roughness * 0.70) * ao);
      let twilight = clamp(1.0 - sunVis * smoothstep(-0.02, 0.24, L.z), 0.0, 1.0);
      let glassTint = max(surf.albedo * 2.4 + vec3<f32>(0.05, 0.15, 0.21), vec3<f32>(0.06, 0.16, 0.22));
      let dayScatter = glassTint * ((0.14 + 0.34 * f32(omv2)) * sunVis * (0.35 + 0.65 * shadow));
      let nightBeacon = glassTint * ((0.06 + 0.14 * f32(omv2)) * (0.25 + 0.75 * twilight));
      color += glassRefl + (dayScatter + nightBeacon) * mix(0.55, 1.0, ao);
    } else {
      let baseF0 = mix(mvec3(mf16(0.04)), albH, metalH);
      let envF = baseF0 + (mvec3(mf16(1.0)) - baseF0) * (fresnel5 * (mf16(1.0) - mf16(0.65) * roughH));
      let envWeight = (mf16(1.0) - roughH * mf16(0.78)) * aoH * mix(select(mf16(0.32), mf16(0.58), isTrim), mf16(1.25), metalH);
      color += vec3<f32>(envCol * envF * envWeight);
    }
  }

  if (shadow > 0.0 && ndotl > 0.0 && sunVis > 0.0) {
    let diffuseAlbedo = surf.albedo * (1.0 - surf.metallic);
    var direct = diffuseAlbedo * sunCol * (ndotl * sunVis * 2.2);
    if (ndotl > 1e-4 && sunVis > 1e-4 && dist2 < MODEL_SPEC_MAX_DIST2) {
      let hv = L + V;
      let hvLen2 = dot(hv, hv);
      if (hvLen2 > 1e-8) {
        let H = hv * inverseSqrt(hvLen2);
        let ndoth = max(dot(N, H), 0.0);
        let shininess = select(mix(96.0, 4.0, surf.roughness * surf.roughness), 192.0, isGlass);
        if (ndoth > 1e-3 && (ndoth > 0.30 || shininess < 20.0)) {
          // Dual-lobe specular: crisp primary highlight + broad metallic/anodized sheen tail,
          // attenuated in recessed micro-cavities so bolt holes stay deep and bevels stay sharp.
          let specWeight = mix(mix(0.32, 0.02, surf.roughness), 1.0, surf.metallic * (1.0 - surf.roughness));
          let specTint = mix(vec3<f32>(1.0), surf.albedo, surf.metallic);
          let logNdoth = log2(ndoth);
          let primaryLobe = exp2(logNdoth * shininess);
          let broadWeight = (0.16 + 0.28 * surf.metallic + select(0.0, 0.14, isTrim)) * (1.0 - surf.roughness * 0.6);
          let broadLobe = exp2(logNdoth * max(4.0, shininess * 0.22)) * broadWeight;
          let glassBoost = select(1.0, 1.55, isGlass);
          let specCavity = mix(0.28, 1.0, surf.occlusion);
          direct += sunCol * specTint * ((primaryLobe + broadLobe) * specWeight * glassBoost * specCavity * sunVis);
        }
      }
    }
    // Star-tinted grazing Fresnel silhouette rim across sunlit metallic, trim, stone & glass edges
    // (strictly 0 at night and in shadow; power-free mf16 math, zero pow()).
    let rimMask = mix(
      select(mf16(0.14), mf16(0.30), isTrim || isGlass),
      mf16(0.36),
      metalH,
    ) * (mf16(1.0) - roughH * mf16(0.55));
    let modelSilhouetteRim =
      mix(sunColH, sunColH * albH + sunColH * mf16(0.35), metalH) *
      (fresnel5 * aoH * rimMask * mf16(sunVis * shadow));
    color += direct * shadow + vec3<f32>(modelSilhouetteRim);
  }
  return vec4<f32>(clampModelHdr(color), 1.0);
}

@fragment
fn fs(in: ModelVOut, @builtin(front_facing) ff: bool) -> @location(0) vec4<f32> {
  return modelLit(in, ff);
}

@fragment
fn fsFade(in: ModelVOut, @builtin(front_facing) ff: bool) -> @location(0) vec4<f32> {
  if (!modelDitherKeep(in.pos.xy, in.inst.x, in.inst.y)) {
    discard;
  }
  return modelLit(in, ff);
}
`;

const CASTER_WGSL = /* wgsl */ `
struct ModelCasterOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) @interpolate(flat) fade: f32,
};

@vertex
fn vsShadow(v: ModelVertexIn) -> ModelCasterOut {
  let inst = modelInstances[v.instance];
  let camRelPos = modelPlacePos(inst, v.position);
  var out: ModelCasterOut;
  out.pos = shadowCasterClip(camRelPos);
  // Only the dominant copy of an instance casts; its draw-distance fade is the share of
  // its keep range above keepLo (lod.ts ditherKeepRange).
  out.fade = (inst.keepHi - inst.keepLo) / max(1.0 - inst.keepLo, 1e-6);
  return out;
}

@fragment
fn fsShadowFade(in: ModelCasterOut) {
  if (modelDitherNoise(in.pos.xy) >= in.fade) {
    discard;
  }
}
`;

/** The lit and prepass module: entry points vs, fs, fsFade, fsPrepass, fsPrepassFade. */
export function buildModelShaderWgsl(
  surface: string = modelMaterialWgsl(MODEL_MATERIAL_GROUP),
  useF16 = false,
): string {
  const hasModelMaterial = surface.includes('var<uniform> modelMaterial: ModelMaterial');
  const f16Header = useF16
    ? 'enable f16;\nalias mf16 = f16;\nalias mvec3 = vec3<f16>;'
    : 'alias mf16 = f32;\nalias mvec3 = vec3<f32>;';
  return composeWgsl(
    f16Header,
    FRAME_UNIFORMS_WGSL,
    bindingsWgsl(MODEL_GROUP),
    CYLINDER_MATH_WGSL,
    OCTAHEDRAL_WGSL,
    shadowAtWgsl(MODEL_SHADOW_GROUP),
    ambientSampleWgsl(MODEL_AMBIENT_GROUP),
    PLACE_WGSL,
    surface,
    buildVaryingsWgsl(hasModelMaterial),
    buildShadingLookupWgsl(hasModelMaterial),
    PREPASS_WGSL,
    LIT_WGSL,
  );
}

/** The shadow caster module: entry points vsShadow and fsShadowFade. */
export function buildModelCasterWgsl(): string {
  return composeWgsl(
    FRAME_UNIFORMS_WGSL,
    SHADOW_CASTER_WGSL,
    bindingsWgsl(MODEL_CASTER_GROUP),
    CYLINDER_MATH_WGSL,
    OCTAHEDRAL_WGSL,
    PLACE_WGSL,
    CASTER_WGSL,
  );
}

export const MODEL_SHADER_WGSL = buildModelShaderWgsl();
export const MODEL_SHADER_F16_WGSL = buildModelShaderWgsl(undefined, true);
export const MODEL_CASTER_WGSL = buildModelCasterWgsl();
