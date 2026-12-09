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
};

// Model space (right-handed, +y up) to the local frame, by the instance's yaw.
fn modelToLocal(v: vec3<f32>, yaw: f32) -> vec3<f32> {
  let s = v.z;
  let u = v.x;
  let c = cos(yaw);
  let sn = sin(yaw);
  return vec3<f32>(s * c - u * sn, s * sn + u * c, v.y);
}

fn modelDecodeNormal(e: vec2<f32>) -> vec3<f32> {
  return octDecode(e * 0.5 + 0.5);
}

fn modelPlace(inst: ModelInstance, position: vec3<f32>, normalOct: vec2<f32>) -> ModelPlaced {
  let local = modelToLocal(position, inst.yaw) * inst.scale;
  let localN = modelToLocal(modelDecodeNormal(normalOct), inst.yaw);
  var out: ModelPlaced;
  out.camRelPos = cylinderRotateNormal(local, inst.pos.x, frame.ring.x) + inst.pos;
  let rotN = cylinderRotateNormal(localN, inst.pos.x, frame.ring.x);
  let rotLen2 = dot(rotN, rotN);
  out.normal = select(
    vec3<f32>(0.0, 0.0, 1.0),
    rotN * inverseSqrt(max(rotLen2, 1e-8)),
    rotLen2 > 1e-8,
  );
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

const VARYINGS_WGSL = /* wgsl */ `
struct ModelVOut {
  @invariant @builtin(position) pos: vec4<f32>,
  @location(0) camRelPos: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) uv: vec2<f32>,
  @location(3) masks: vec4<f32>,
  @location(4) modelPos: vec3<f32>,
  @location(5) @interpolate(flat) inst: vec3<f32>, // keepLo, keepHi, tintSeed
  @location(6) @interpolate(flat) up: vec3<f32>, // the ring's local up at the instance
};

@vertex
fn vs(v: ModelVertexIn) -> ModelVOut {
  let inst = modelInstances[v.instance];
  let placed = modelPlace(inst, v.position, v.normalOct);
  var out: ModelVOut;
  out.pos = frame.viewProj * vec4<f32>(placed.camRelPos, 1.0);
  out.camRelPos = placed.camRelPos;
  out.normal = placed.normal;
  out.uv = v.uv;
  out.masks = v.masks;
  out.modelPos = v.position;
  out.inst = vec3<f32>(inst.keepLo, inst.keepHi, inst.tintSeed);
  out.up = cylinderRotateNormal(vec3<f32>(0.0, 0.0, 1.0), inst.pos.x, frame.ring.x);
  return out;
}

struct ModelShading {
  surf: ModelSurface,
  normal: vec3<f32>,
};

fn modelShadingOf(in: ModelVOut, frontFacing: bool) -> ModelShading {
  let nLen2 = dot(in.normal, in.normal);
  var n = select(
    vec3<f32>(0.0, 0.0, 1.0),
    in.normal * inverseSqrt(max(nLen2, 1e-8)),
    nLen2 > 1e-8,
  );
  if (!frontFacing) {
    n = -n;
  }
  var s: ModelSurfaceInput;
  s.objPos = in.modelPos;
  s.normal = n;
  s.up = in.up;
  s.masks = in.masks;
  s.tintSeed = in.inst.z;
  var out: ModelShading;
  out.surf = modelSurface(s);
  out.normal = n;
  return out;
}
`;

const PREPASS_WGSL = /* wgsl */ `
struct ModelPrepassOut {
  @location(0) normalRoughness: vec4<f32>,
  @location(1) motion: vec2<f32>,
};

fn modelPrepassOut(in: ModelVOut, frontFacing: bool) -> ModelPrepassOut {
  let sh = modelShadingOf(in, frontFacing);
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
    vec4<f32>(octEncode(sh.normal), sh.surf.roughness, ${MODEL_MATERIAL_FLAG}.0 / 255.0);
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
// The same light as terrain.wgsl: the star (with cascaded, height-field, cloud and contact
// shadows through shadowAt), a sky and ground hemisphere fill scaled by star visibility,
// and screen-space ambient occlusion through ambientAt. Aerial perspective is added later
// by the atmosphere pass from depth, as for every opaque surface.
fn modelLit(in: ModelVOut, frontFacing: bool) -> vec4<f32> {
  let sh = modelShadingOf(in, frontFacing);
  let surf = sh.surf;
  let N = sh.normal;
  let dist2 = dot(in.camRelPos, in.camRelPos);
  let invDist = inverseSqrt(max(dist2, 1e-8));
  let distM = dist2 * invDist;

  let sunLen2 = dot(frame.sunDir.xyz, frame.sunDir.xyz);
  let L = select(
    vec3<f32>(0.0, 0.0, 1.0),
    frame.sunDir.xyz * inverseSqrt(max(sunLen2, 1e-8)),
    sunLen2 > 1e-8,
  );
  let sunVis = clamp(frame.sunDir.w, 0.0, 1.0);
  let sunCol = frame.sunColor.rgb;
  let ndotl = max(dot(N, L), 0.0);

  var spec = vec3<f32>(0.0);
  if (ndotl > 1e-4 && sunVis > 1e-4) {
    let V = -in.camRelPos * invDist;
    let hv = L + V;
    let hvLen2 = dot(hv, hv);
    if (hvLen2 > 1e-8) {
      let H = hv * inverseSqrt(hvLen2);
      let ndoth = max(dot(N, H), 0.0);
      let shininess = mix(96.0, 4.0, surf.roughness * surf.roughness);
      // Metals reflect in their own colour and have no diffuse.
      let specWeight = mix(mix(0.32, 0.02, surf.roughness), 1.0, surf.metallic * (1.0 - surf.roughness));
      let specTint = mix(vec3<f32>(1.0), surf.albedo, surf.metallic);
      spec = sunCol * specTint * (pow(ndoth, shininess) * specWeight * sunVis);
    }
  }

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

  let skyOcc = 0.50 + 0.50 * ndotl;
  let skyFill = vec3<f32>(0.15, 0.22, 0.34) * (0.12 + 0.88 * sunVis) * skyOcc;
  let groundFill = vec3<f32>(0.04, 0.035, 0.03) * (0.15 + 0.85 * sunVis);
  let hemi = mix(groundFill, skyFill, 0.5 + 0.5 * N.z);
  let diffuseAlbedo = surf.albedo * (1.0 - surf.metallic);
  let diffuse = diffuseAlbedo * sunCol * (ndotl * sunVis * 2.2);
  let color = diffuseAlbedo * hemi * ao + (diffuse + spec) * shadow;
  return vec4<f32>(color, 1.0);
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
  let placed = modelPlace(inst, v.position, v.normalOct);
  var out: ModelCasterOut;
  out.pos = shadowCasterClip(placed.camRelPos);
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
): string {
  return composeWgsl(
    FRAME_UNIFORMS_WGSL,
    bindingsWgsl(MODEL_GROUP),
    CYLINDER_MATH_WGSL,
    OCTAHEDRAL_WGSL,
    shadowAtWgsl(MODEL_SHADOW_GROUP),
    ambientSampleWgsl(MODEL_AMBIENT_GROUP),
    PLACE_WGSL,
    surface,
    VARYINGS_WGSL,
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
export const MODEL_CASTER_WGSL = buildModelCasterWgsl();
