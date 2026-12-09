// Instanced impostor billboard quad shader for Band 2 (8 azimuth x 2 elevation 128 px atlas).
// Prepended with FRAME_UNIFORMS_WGSL, CYLINDER_MATH_WGSL, and TREE_LIGHTING_WGSL.
//
// Performance design (Apple Metal 3 TBDR / integrated GPUs, #409):
// - Writes no `@builtin(frag_depth)` so hardware Early-Z / Hi-Z rejects impostor fragments
//   occluded by terrain, Band 0/1 meshes, or closer impostors before fragment execution.
// - Fits each quad tightly to the tree's projected bounding cylinder (`fitX`, `fitY`) so tall
//   narrow spires and broad parasols skip 40-70% of empty transparent billboard pixels.
// - Hoists all per-instance trig (`cos/sin(yaw)`, `sin/cos(theta)`), elevation row blend,
//   backscatter, tint, and distance calming to the vertex shader as `@interpolate(flat)`.
// - Alpha-rejects on `albedoAtlas` BEFORE sampling `normalDepthAtlas`.
// - Draws each billboard as an indexed 4-corner quad so the heavy per-instance vertex work runs
//   4 times per impostor instead of 6 (`TreePass` binds a 6-entry uint16 index buffer).

const BASE_OFFSET: u32 = 640u;
const IMPOSTOR_AZIMUTHS: f32 = 8.0;
const IMPOSTOR_INV_AZIMUTHS: f32 = 1.0 / 8.0;
const IMPOSTOR_INV_ELEVATIONS: f32 = 0.5;
const TILE_UV_MIN: f32 = 0.5 / 128.0;
const TILE_UV_MAX: f32 = 127.5 / 128.0;
const ELEV_LOW_RAD: f32 = 0.17453292519943295;  // 10 deg
const ELEV_HIGH_RAD: f32 = 0.9075712110370514;  // 52 deg
const COS_ELEV_LOW: f32 = 0.984807753012208;
const SIN_ELEV_LOW: f32 = 0.17364817766693033;
const COS_ELEV_HIGH: f32 = 0.6156614753256583;
const SIN_ELEV_HIGH: f32 = 0.788010753606722;
const QUAD_UV_MARGIN: f32 = 2.0 / 128.0;
const TAU: f32 = 6.283185307179586;

struct TreeParams {
  wind: vec4<f32>,
};

struct VisibleTree {
  posScale: vec4<f32>,
  yawTintFadePhase: vec4<f32>,
};

struct DrawBucket {
  ids: vec4<u32>,
  dims: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> treeParams: TreeParams;
@group(0) @binding(2) var<storage, read> counters: array<u32>;
@group(0) @binding(3) var<storage, read> visibleInstances: array<VisibleTree>;
@group(0) @binding(4) var albedoAtlas: texture_2d_array<f32>;
@group(0) @binding(5) var normalDepthAtlas: texture_2d_array<f32>;
@group(0) @binding(6) var linearSampler: sampler;

@group(1) @binding(0) var<uniform> bucket: DrawBucket;

struct VOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) quadUv: vec2<f32>,
  // x: cos(yaw), y: sin(yaw), z: sin(theta), w: cos(theta)
  @location(1) @interpolate(flat) rotTrig: vec4<f32>,
  // x: azimuthIndex (0..7), y: elevT (0..1), z: signed fadeCode, w: tintMod
  @location(2) @interpolate(flat) atlasParams: vec4<f32>,
  // x: distCalm (0..0.22), y: backScatter
  @location(3) @interpolate(flat) lightParams: vec2<f32>,
};

struct TreeImpGeom {
  camRelPos: vec3<f32>,
  quadUv: vec2<f32>,
  rotTrig: vec4<f32>,
  // x: azimuthIndex (0..7), y: elevT (0..1), z: signed fadeCode, w: tint (0..1)
  atlasMeta: vec4<f32>,
  worldViewDir: vec3<f32>,
  distM: f32,
  worldRight: vec3<f32>,
  posScale: vec4<f32>,
  // x: phase, y: topMask, z: swayOffset, w: reserved
  windMeta: vec4<f32>,
  worldSharedWind: vec3<f32>,
};

fn computeTreeImpGeom(vertIdx: u32, instIdx: u32) -> TreeImpGeom {
  // Four quad corners spanning [-1, 1]^2, drawn as indexed triangles (0, 1, 2) and (0, 2, 3):
  // the same two triangles as a 6-vertex list, with 4 vertex invocations per billboard.
  var corners = array<vec2<f32>, 4>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>(1.0, -1.0),
    vec2<f32>(1.0, 1.0),
    vec2<f32>(-1.0, 1.0),
  );
  let q = corners[min(vertIdx, 3u)];

  let base = counters[BASE_OFFSET + bucket.ids.x];
  let inst = visibleInstances[base + instIdx];
  let ds = inst.posScale.x;
  let du = inst.posScale.y;
  let baseH = inst.posScale.z;
  let effScale = inst.posScale.w;
  let yaw = inst.yawTintFadePhase.x;
  let phase = inst.yawTintFadePhase.w;

  let heightM = bucket.dims.x * effScale;
  let halfExtent = bucket.dims.z * effScale;
  let R = max(1000.0, frame.ring.x);

  // Evaluate inner-cylinder trig once and share across position and tangent-basis rotation.
  let theta = ds / R;
  let halfTheta = 0.5 * theta;
  let s1 = sincSafe(theta);
  let s2 = sincSafe(halfTheta);
  let sinTheta = theta * s1;
  let sinHalf = halfTheta * s2;
  let twoSinHalfSq = 2.0 * sinHalf * sinHalf;
  let cosTheta = 1.0 - twoSinHalfSq;
  let centerH = baseH + 0.5 * heightM;
  let centerCamRel = vec3<f32>(
    ds * s1 - centerH * sinTheta,
    du,
    (centerH - frame.cameraRing.z) + ds * (s2 * sinHalf) - centerH * twoSinHalfSq,
  );
  let distM = length(centerCamRel);
  let worldViewDir = -centerCamRel / max(distM, 1e-4);

  // Rotate tree-to-camera ray back from camera local frame into the tree's ring tangent frame.
  let rawTanView = vec3<f32>(
    worldViewDir.x * cosTheta + worldViewDir.z * sinTheta,
    worldViewDir.y,
    -worldViewDir.x * sinTheta + worldViewDir.z * cosTheta,
  );
  let tanViewLen = length(rawTanView);
  let tanViewDir = select(vec3<f32>(1.0, 0.0, 0.0), rawTanView / max(tanViewLen, 1e-6), tanViewLen > 1e-6);

  // Un-rotate tree yaw to select the matching baked (azimuth, elevation) tile.
  let cy = cos(yaw);
  let sy = sin(yaw);
  let localViewDir = vec3<f32>(
    tanViewDir.x * cy + tanViewDir.y * sy,
    -tanViewDir.x * sy + tanViewDir.y * cy,
    tanViewDir.z,
  );
  let hasAz = localViewDir.x * localViewDir.x + localViewDir.y * localViewDir.y > 1e-12;
  var az = select(0.0, atan2(localViewDir.y, select(1.0, localViewDir.x, hasAz)), hasAz);
  if (az < 0.0) {
    az += TAU;
  }
  let azIdx = floor(az * (IMPOSTOR_AZIMUTHS / TAU) + 0.5) % IMPOSTOR_AZIMUTHS;
  let elev = asin(clamp(localViewDir.z, -1.0, 1.0));
  let elevBlend = clamp((elev - ELEV_LOW_RAD) / (ELEV_HIGH_RAD - ELEV_LOW_RAD), 0.0, 1.0);
  let elevT = smoothstep(0.35, 0.65, elevBlend);

  // Conservative aspect-fitted quad extent matching the baked orthographic cylinder projection.
  // Row 0 is baked at 10 deg, row 1 at 52 deg; add a 2-texel margin so crowns never clip.
  let invHalf0 = 1.0 / max(1e-4, bucket.dims.z);
  let fitX = min(1.0, bucket.dims.y * invHalf0 + QUAD_UV_MARGIN);
  let projLow = 0.5 * bucket.dims.x * COS_ELEV_LOW + bucket.dims.y * SIN_ELEV_LOW;
  let projHigh = 0.5 * bucket.dims.x * COS_ELEV_HIGH + bucket.dims.y * SIN_ELEV_HIGH;
  var projY = max(projLow, projHigh);
  if (elevT <= 0.0) {
    projY = projLow;
  } else if (elevT >= 1.0) {
    projY = projHigh;
  }
  let fitY = min(1.0, projY * invHalf0 + QUAD_UV_MARGIN);
  let qFit = vec2<f32>(q.x * fitX, q.y * fitY);

  // Tangent-frame billboard axes matching impostorOrthoBasis (right x up = +viewDir).
  let hLen = length(tanViewDir.xy);
  let safeHLen = max(hLen, 1e-4);
  let tanRight = select(
    vec3<f32>(0.0, 1.0, 0.0),
    vec3<f32>(-tanViewDir.y / safeHLen, tanViewDir.x / safeHLen, 0.0),
    hLen > 1e-4,
  );
  let tanUp = cross(tanViewDir, tanRight);
  let worldRight = vec3<f32>(
    tanRight.x * cosTheta - tanRight.z * sinTheta,
    tanRight.y,
    tanRight.x * sinTheta + tanRight.z * cosTheta,
  );
  let worldUp = vec3<f32>(
    tanUp.x * cosTheta - tanUp.z * sinTheta,
    tanUp.y,
    tanUp.x * sinTheta + tanUp.z * cosTheta,
  );

  // Subtle top sway anchored at the bottom edge so far forests still feel gently alive.
  let topMask = max(0.0, q.y * 0.5 + 0.5);
  var swayOffset = 0.0;
  var worldSharedWind = vec3<f32>(0.0);
  if (topMask > 0.0 && treeParams.wind.y > 0.0) {
    swayOffset = sin(treeParams.wind.x * 1.15 + phase) * (0.16 * treeParams.wind.y * effScale * topMask * topMask);
  }
  let camRelPos = centerCamRel + worldRight * (qFit.x * halfExtent + swayOffset) + worldUp * (qFit.y * halfExtent) + worldSharedWind;

  var geom: TreeImpGeom;
  geom.camRelPos = camRelPos;
  // NDC +y maps to texture v = 0 when baked.
  geom.quadUv = vec2<f32>(qFit.x * 0.5 + 0.5, 0.5 - qFit.y * 0.5);
  geom.rotTrig = vec4<f32>(cy, sy, sinTheta, cosTheta);
  geom.atlasMeta = vec4<f32>(azIdx, elevT, inst.yawTintFadePhase.z, inst.yawTintFadePhase.y);
  geom.worldViewDir = worldViewDir;
  geom.distM = distM;
  geom.worldRight = worldRight;
  geom.posScale = inst.posScale;
  geom.windMeta = vec4<f32>(phase, topMask, swayOffset, 0.0);
  geom.worldSharedWind = worldSharedWind;
  return geom;
}

@vertex
fn vs(@builtin(vertex_index) vertIdx: u32, @builtin(instance_index) instIdx: u32) -> VOut {
  let g = computeTreeImpGeom(vertIdx, instIdx);
  let sunLen = length(frame.sunDir.xyz);
  let L = select(vec3<f32>(0.0, 0.0, 1.0), frame.sunDir.xyz / max(sunLen, 1e-6), sunLen > 1e-6);
  let bs = clamp(dot(g.worldViewDir, -L), 0.0, 1.0);
  let backScatter = (bs * bs * bs) * (0.72 * 0.28);
  let distCalm = clamp((g.distM - 500.0) * (1.0 / 4500.0), 0.0, 0.28);
  let tintMod = mix(0.86, 1.14, clamp(g.atlasMeta.w, 0.0, 1.0));

  var out: VOut;
  out.clipPos = frame.viewProj * vec4<f32>(g.camRelPos, 1.0);
  out.quadUv = g.quadUv;
  out.rotTrig = g.rotTrig;
  out.atlasParams = vec4<f32>(g.atlasMeta.x, g.atlasMeta.y, g.atlasMeta.z, tintMod);
  out.lightParams = vec2<f32>(distCalm, backScatter);
  return out;
}

fn shadeImpostorSample(
  in: VOut,
  albedoSample: vec4<f32>,
  atlasUv: vec2<f32>,
  layer: i32,
) -> vec4<f32> {
  let ndSample = textureSampleLevel(normalDepthAtlas, linearSampler, atlasUv, layer, 0.0);

  // Undo linear filtering premultiplication against cleared transparent atlas border.
  let safeA = max(albedoSample.a, 0.45);
  let albedo = clamp(albedoSample.rgb / safeA, vec3<f32>(0.0), vec3<f32>(1.0)) * in.atlasParams.w;
  let rawLuma = dot(albedo, vec3<f32>(0.2126, 0.7152, 0.0722));
  let calmedAlbedo = mix(albedo, vec3<f32>(rawLuma), in.lightParams.x);
  let brightTrim = mix(1.0, 0.72, smoothstep(0.28, 0.52, rawLuma));
  let shadedAlbedo = calmedAlbedo * brightTrim;

  // Apply yaw and ring-cylinder rotation using precomputed vertex trig (zero fragment trig).
  let nLocal = ndSample.rgb * 2.0 - 1.0;
  let cy = in.rotTrig.x;
  let sy = in.rotTrig.y;
  let sinTheta = in.rotTrig.z;
  let cosTheta = in.rotTrig.w;
  let nTanX = nLocal.x * cy - nLocal.y * sy;
  let nTanY = nLocal.x * sy + nLocal.y * cy;
  let worldN = vec3<f32>(
    nTanX * cosTheta - nLocal.z * sinTheta,
    nTanY,
    nTanX * sinTheta + nLocal.z * cosTheta,
  );

  let color = shadeTreeLit(shadedAlbedo, worldN, 0.72, in.lightParams.y);
  return vec4<f32>(color, 1.0);
}

fn computeImpostorAtlasUv(in: VOut) -> vec2<f32> {
  // Fast-path eye-level (elevT == 0) and overhead (elevT == 1) without running dither noise.
  let elevT = in.atlasParams.y;
  var elevRow = 0.0;
  if (elevT >= 1.0) {
    elevRow = 1.0;
  } else if (elevT > 0.0) {
    let elevNoise = treeDitherNoise(in.clipPos.xy + vec2<f32>(17.0, 31.0));
    elevRow = select(0.0, 1.0, elevNoise < elevT);
  }

  let inset = clamp(in.quadUv, vec2<f32>(TILE_UV_MIN), vec2<f32>(TILE_UV_MAX));
  return vec2<f32>(
    (in.atlasParams.x + inset.x) * IMPOSTOR_INV_AZIMUTHS,
    (elevRow + inset.y) * IMPOSTOR_INV_ELEVATIONS,
  );
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  if (!treeDitherKeep(in.clipPos.xy, in.atlasParams.z)) {
    discard;
  }
  let atlasUv = computeImpostorAtlasUv(in);
  let layer = i32(bucket.ids.z);

  // Alpha-reject BEFORE fetching normalDepthAtlas to avoid wasted texture reads on empty margins.
  let albedoSample = textureSampleLevel(albedoAtlas, linearSampler, atlasUv, layer, 0.0);
  if (albedoSample.a < 0.45) {
    discard;
  }
  return shadeImpostorSample(in, albedoSample, atlasUv, layer);
}

// Discard-free lit entry point paired with `depthCompare: 'equal'` after PrepassPass already
// executed dither and alpha-test rejection, keeping Metal 3 TBDR Early-Z / HSR active.
@fragment
fn fsEqual(in: VOut) -> @location(0) vec4<f32> {
  let atlasUv = computeImpostorAtlasUv(in);
  let layer = i32(bucket.ids.z);
  let albedoSample = textureSampleLevel(albedoAtlas, linearSampler, atlasUv, layer, 0.0);
  return shadeImpostorSample(in, albedoSample, atlasUv, layer);
}
