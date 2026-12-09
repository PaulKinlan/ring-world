// WGSL for the model pass (render-model-pass, #1102): instance placement, the placeholder
// surface `modelSurface()`, the shared light model, and the entry points of the prepass,
// lit and shadow pipelines. Raw WebGPU, no engine.
//
// Spaces. A model file is in metres, right-handed, +y up, origin at the centre of its base
// (core models.ts). The frame is the camera's local frame: x = +s, y = +u, z = up, camera
// at the origin. The model is placed with
//   model (x, y, z) -> local (s, u, h) = (x, -z, y)
// which is a proper rotation, so the file's counter-clockwise front faces become the
// clockwise front faces the render conventions use, with no index flip. At yaw 0 the
// model's +x points along +s; yaw turns +s toward +u, as the camera's yaw does. Then the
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

/** Bind groups of the lit and prepass pipelines. */
export const MODEL_GROUP = 0;
export const MODEL_SHADOW_GROUP = 1;
export const MODEL_AMBIENT_GROUP = 2;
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
  let s = v.x;
  let u = -v.z;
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
  out.normal = normalize(cylinderRotateNormal(localN, inst.pos.x, frame.ring.x));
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
struct ModelSurfaceIn {
  materialId: u32,
  ambientOcclusion: f32, // baked, 0..1, 1 is open
  edgeWear: f32,         // 0..1
  uv: vec2<f32>,
  tintSeed: f32,         // 0..1 per instance
  normal: vec3<f32>,     // unit, local frame
  camRelPos: vec3<f32>,
  modelPos: vec3<f32>,   // metres, model space, unscaled
};

struct ModelSurface {
  albedo: vec3<f32>,
  roughness: f32,
  normal: vec3<f32>,
  ambientOcclusion: f32,
};

fn modelHash11(x: f32) -> f32 {
  return fract(sin(x * 127.1 + 311.7) * 43758.5453);
}

// Neutral stone: a mid grey that each material id and instance nudges a little, lighter on
// worn edges, rough, darkened by the baked occlusion. No colour lives in a model.
fn modelSurface(s: ModelSurfaceIn) -> ModelSurface {
  let matShift = (modelHash11(f32(s.materialId)) - 0.5) * 0.08;
  let seedShift = (s.tintSeed - 0.5) * 0.06;
  let grey = 0.30 + matShift + seedShift + 0.10 * s.edgeWear;
  var out: ModelSurface;
  out.albedo = vec3<f32>(grey * 1.03, grey, grey * 0.95);
  out.roughness = clamp(0.84 - 0.18 * s.edgeWear, 0.0, 1.0);
  out.normal = s.normal;
  out.ambientOcclusion = mix(0.35, 1.0, s.ambientOcclusion);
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
  return out;
}

fn modelSurfaceOf(in: ModelVOut, frontFacing: bool) -> ModelSurface {
  var n = normalize(in.normal);
  if (!frontFacing) {
    n = -n;
  }
  var s: ModelSurfaceIn;
  s.materialId = u32(round(in.masks.x * 255.0));
  s.ambientOcclusion = in.masks.y;
  s.edgeWear = in.masks.z;
  s.uv = in.uv;
  s.tintSeed = in.inst.z;
  s.normal = n;
  s.camRelPos = in.camRelPos;
  s.modelPos = in.modelPos;
  return modelSurface(s);
}
`;

const PREPASS_WGSL = /* wgsl */ `
struct ModelPrepassOut {
  @location(0) normalRoughness: vec4<f32>,
  @location(1) motion: vec2<f32>,
};

fn modelPrepassOut(in: ModelVOut, frontFacing: bool) -> ModelPrepassOut {
  let surf = modelSurfaceOf(in, frontFacing);
  // Unjittered screen uv now and last frame (as terrain): models do not move yet, so the
  // motion is the camera's.
  let curUv =
    in.pos.xy * frame.internalSize.zw - vec2<f32>(frame.jitter.x * 0.5, -frame.jitter.y * 0.5);
  let prevClip = frame.prevViewProj * vec4<f32>(in.camRelPos, 1.0);
  var motionUv = vec2<f32>(2.0, 2.0);
  if (prevClip.w > 1e-6) {
    let prevNdc = prevClip.xy / prevClip.w;
    let prevUv = vec2<f32>(prevNdc.x * 0.5 + 0.5, 0.5 - prevNdc.y * 0.5);
    motionUv = curUv - prevUv;
  }
  var out: ModelPrepassOut;
  out.normalRoughness =
    vec4<f32>(octEncode(surf.normal), surf.roughness, ${MODEL_MATERIAL_FLAG}.0 / 255.0);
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
  let surf = modelSurfaceOf(in, frontFacing);
  let N = surf.normal;
  let dist2 = dot(in.camRelPos, in.camRelPos);
  let invDist = inverseSqrt(max(dist2, 1e-8));
  let distM = dist2 * invDist;

  let L = normalize(frame.sunDir.xyz);
  let sunVis = clamp(frame.sunDir.w, 0.0, 1.0);
  let sunCol = frame.sunColor.rgb;
  let ndotl = max(dot(N, L), 0.0);

  var spec = vec3<f32>(0.0);
  if (ndotl > 1e-4 && sunVis > 1e-4) {
    let V = -in.camRelPos * invDist;
    let H = normalize(L + V);
    let ndoth = max(dot(N, H), 0.0);
    let shininess = mix(96.0, 4.0, surf.roughness * surf.roughness);
    let specWeight = mix(0.32, 0.02, surf.roughness);
    spec = sunCol * (pow(ndoth, shininess) * specWeight * sunVis);
  }

  var shadow = 1.0;
  if (sunVis > 1e-5 && ndotl > 0.0) {
    shadow = shadowAt(in.camRelPos, N);
  }
  let screenUv = in.pos.xy * frame.internalSize.zw;
  let ao = ambientAt(screenUv, surf.ambientOcclusion, distM);

  let skyOcc = 0.50 + 0.50 * ndotl;
  let skyFill = vec3<f32>(0.15, 0.22, 0.34) * (0.12 + 0.88 * sunVis) * skyOcc;
  let groundFill = vec3<f32>(0.04, 0.035, 0.03) * (0.15 + 0.85 * sunVis);
  let hemi = mix(groundFill, skyFill, 0.5 + 0.5 * N.z);
  let diffuse = surf.albedo * sunCol * (ndotl * sunVis * 2.2);
  let color = surf.albedo * hemi * ao + (diffuse + spec) * shadow;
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
export function buildModelShaderWgsl(surface: string = MODEL_SURFACE_WGSL): string {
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
