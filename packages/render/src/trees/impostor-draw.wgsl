// Instanced impostor billboard quad shader for Band 2 (8 azimuth x 2 elevation 128 px atlas).
// Prepended with FRAME_UNIFORMS_WGSL, CYLINDER_MATH_WGSL, and TREE_LIGHTING_WGSL.
//
// Performance design (Apple Metal 3 TBDR / integrated GPUs, #409):
// - Writes no `@builtin(frag_depth)` so hardware Early-Z / Hi-Z rejects impostor fragments
//   occluded by terrain, Band 0/1 meshes, or closer impostors before fragment execution.
// - Fits each quad tightly to the tree's projected bounding cylinder (`fitX`, `fitY`) so tall
//   narrow spires and broad parasols skip 40-70% of empty transparent billboard pixels.
// - Hoists all per-instance trig (`cos/sin(yaw)`, `sin/cos(theta)`), elevation row blend,
//   backscatter, tint, and distance calming to the vertex shader as `@interpolate(flat, either)`.
// - Alpha-rejects on `albedoAtlas` BEFORE sampling `normalDepthAtlas`.
// - Draws each billboard as an indexed 4-corner quad so the heavy per-instance vertex work runs
//   4 times per impostor instead of 6 (`TreePass` binds a 6-entry uint16 index buffer).

const BASE_OFFSET: u32 = 640u;
const MAX_VISIBLE_MESH_SLOTS: u32 = 32768u;
const IMP_AUX_OFFSET: u32 = 65536u;
const IMPOSTOR_AZIMUTHS: f32 = 8.0;
const IMPOSTOR_INV_AZIMUTHS: f32 = 1.0 / 8.0;
const IMPOSTOR_INV_ELEVATIONS: f32 = 0.5;
const ELEV_LOW_RAD: f32 = 0.17453292519943295;  // 10 deg
const ELEV_HIGH_RAD: f32 = 0.9075712110370514;  // 52 deg
const COS_ELEV_LOW: f32 = 0.984807753012208;
const SIN_ELEV_LOW: f32 = 0.17364817766693033;
const COS_ELEV_HIGH: f32 = 0.6156614753256583;
const SIN_ELEV_HIGH: f32 = 0.788010753606722;
const QUAD_UV_MARGIN: f32 = 2.0 / 128.0;
const TILE_UV_MIN: f32 = 0.5 / 128.0;
const TILE_UV_MAX: f32 = 127.5 / 128.0;

struct TreeParams {
  wind: vec4<f32>,
};

struct SpeciesColor {
  bark: vec4<f32>,
  leafA: vec4<f32>,
  leafB: vec4<f32>,
  // rgb: autumn colour (linear RGB), a: 1.0 deciduous / 0.0 evergreen
  autumn: vec4<f32>,
};

struct SpeciesPalette {
  entries: array<SpeciesColor, 64>,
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
@group(0) @binding(7) var<storage, read> visibleAux: array<vec4<f32>>;
@group(0) @binding(8) var<uniform> palette: SpeciesPalette;

@group(1) @binding(0) var<uniform> bucket: DrawBucket;

struct VOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) quadUv: vec2<f32>,
  // x: cos(yaw), y: sin(yaw), z: sin(theta), w: cos(theta)
  @location(1) @interpolate(flat, either) rotTrig: vec4<f32>,
  // x: azimuthIndex * invAzimuths, y: elevT (0..1), z: signed fadeCode, w: tintMod
  @location(2) @interpolate(flat, either) atlasParams: vec4<f32>,
  // x: distCalm (0..0.22), y: backScatter
  @location(3) @interpolate(flat, either) lightParams: vec2<f32>,
  @location(6) @interpolate(flat, either) instPhase: f32,
};

struct TreeImpGeom {
  camRelPos: vec3<f32>,
  quadUv: vec2<f32>,
  rotTrig: vec4<f32>,
  // x: continuous azimuth in [0, 1), y: elevT (0..1), z: signed fadeCode, w: tint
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
  let absIdx = base + instIdx;
  let inst = visibleInstances[absIdx];
  let aux = visibleAux[IMP_AUX_OFFSET + (absIdx - MAX_VISIBLE_MESH_SLOTS)];
  let ds = inst.posScale.x;
  let du = inst.posScale.y;
  let baseH = inst.posScale.z;
  let effScale = inst.posScale.w;
  let phase = inst.yawTintFadePhase.w;

  let heightM = bucket.dims.x * effScale;
  let halfExtent = bucket.dims.z * effScale;
  let R = max(1000.0, frame.ring.x);

  // Evaluate inner-cylinder trig once and share across position and tangent-basis rotation.
  let theta = ds / R;
  let halfTheta = 0.5 * theta;
  let s1 = treeSincSafe(theta);
  let s2 = treeSincSafe(halfTheta);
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

  // Precomputed per-instance yaw trig and atlas selection from csScatter (zero vertex cos/sin/atan2/asin).
  let cy = aux.x;
  let sy = aux.y;
  let azScaled = aux.z;
  let elevT = aux.w;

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
  geom.atlasMeta = vec4<f32>(azScaled, elevT, inst.yawTintFadePhase.z, inst.yawTintFadePhase.y);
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
  out.instPhase = g.windMeta.x;
  return out;
}

// Separates canopy foliage from baked trunk/bark pixels without re-baking the impostor atlas (#5208).
fn impostorLeafWeight(albedo: vec3<f32>, bark: vec3<f32>, leafMid: vec3<f32>, quadUv: vec2<f32>) -> f32 {
  let aLen = max(length(albedo), 1e-4);
  let bLen = max(length(bark), 1e-4);
  let lLen = max(length(leafMid), 1e-4);
  let dBark = length(albedo / aLen - bark / bLen);
  let dLeaf = length(albedo / aLen - leafMid / lLen);
  let colMask = smoothstep(-0.08, 0.10, dBark - dLeaf);
  let trunkCore =
    smoothstep(0.66, 0.78, quadUv.y) * (1.0 - smoothstep(0.06, 0.14, abs(quadUv.x - 0.5)));
  return clamp(colMask * (1.0 - trunkCore), 0.0, 1.0);
}

// Stable billboard-UV-locked deciduous leaf thinning matching near-tree bare branches (zero TAA flicker).
fn impostorSeasonKeep(
  albedoSample: vec4<f32>,
  quadUv: vec2<f32>,
  instPhase: f32,
) -> bool {
  // Full canopies need only the atlas alpha test. Keep the palette read and
  // RGB unpremultiply behind uniform guards in both depth and standalone draws.
  let leaf = seasonLeaf();
  if (leaf >= 0.999) {
    return true;
  }
  let colors = palette.entries[min(bucket.ids.y, 63u)];
  if (colors.autumn.a <= 0.5) {
    return true;
  }
  let albedoRgb = albedoSample.rgb / max(albedoSample.a, 0.45);
  let leafMid = 0.5 * (colors.leafA.rgb + colors.leafB.rgb);
  let leafW = impostorLeafWeight(albedoRgb, colors.bark.rgb, leafMid, quadUv);
  if (leafW <= 0.45) {
    return true;
  }
  let keepFrac = mix(0.18, 1.0, leaf);
  let cell = quadUv * 20.0 + vec2<f32>(instPhase * 5.3, instPhase * 3.7);
  return treeLeafHash2(cell) < keepFrac;
}

fn shadeImpostorSample(
  in: VOut,
  albedoSample: vec4<f32>,
  atlasUv: vec2<f32>,
  layer: i32,
) -> vec4<f32> {
  let ndSample = textureSampleLevel(normalDepthAtlas, linearSampler, atlasUv, layer, 0.0);
  let nLocal = tvec3(ndSample.rgb) * tf16(2.0) - tf16(1.0);

  // Undo linear filtering premultiplication against cleared transparent atlas border in tf16/tvec3 (#736).
  let safeA = max(tf16(albedoSample.a), tf16(0.45));
  let invSafeA = tf16(1.0) / safeA;
  var albedo = clamp(tvec3(albedoSample.rgb) * invSafeA, tvec3(tf16(0.0)), tvec3(tf16(1.0))) * tf16(in.atlasParams.w);

  // Seasonal foliage turn, evergreen winter darkening, bare twig tint, and up-facing canopy snow (#5208).
  // Skipped uniformly at neutral (leaf=1, turn=0, snow=0) for bit-exact neutral invariance.
  if (frame.season.x < 0.999 || frame.season.y > 0.001 || frame.season.z > 0.001) {
    let colors = palette.entries[min(bucket.ids.y, 63u)];
    let isDeciduous = colors.autumn.a;
    let leafMid = 0.5 * (colors.leafA.rgb + colors.leafB.rgb);
    var albF = vec3<f32>(albedo);
    let leafW = impostorLeafWeight(albF, colors.bark.rgb, leafMid, in.quadUv);
    if (isDeciduous > 0.5) {
      if (frame.season.y > 0.0 && leafW > 0.01) {
        let lumaW = vec3<f32>(0.2126, 0.7152, 0.0722);
        let lumaRatio = clamp(dot(albF, lumaW) / max(dot(leafMid, lumaW), 1e-3), 0.4, 1.35);
        let turned = seasonTurnTint(albF, colors.autumn.rgb * lumaRatio);
        albF = mix(albF, turned, leafW);
      }
      let leaf = seasonLeaf();
      if (leaf < 0.25 && leafW > 0.01) {
        // Sparse remaining crown pixels on bare deciduous impostors read as dark winter twigs.
        let bareT = (1.0 - smoothstep(0.0, 0.25, leaf)) * leafW;
        albF = mix(albF, colors.bark.rgb * 0.9, bareT);
      }
    } else if (frame.season.x < 1.0 && leafW > 0.01) {
      let winterDark = mix(1.0, 0.82, (1.0 - seasonLeaf()) * leafW);
      albF *= winterDark;
    }
    if (frame.season.z > 0.0) {
      let normalUp = clamp(f32(nLocal.z), 0.0, 1.0);
      let snowCover = seasonSnowOnFlat(normalUp, 1.0 - normalUp);
      if (snowCover > 0.0) {
        let canopySnowW = snowCover * (0.85 * leafW + 0.35 * (1.0 - leafW));
        albF = mix(albF, vec3<f32>(0.88, 0.91, 0.96), canopySnowW);
      }
    }
    albedo = tvec3(albF);
  }

  let rawLuma = dot(albedo, tvec3(tf16(0.2126), tf16(0.7152), tf16(0.0722)));
  let calmedAlbedo = mix(albedo, tvec3(rawLuma), tf16(in.lightParams.x));
  let brightTrim = mix(tf16(1.0), tf16(0.72), smoothstep(tf16(0.28), tf16(0.52), rawLuma));
  let shadedAlbedo = vec3<f32>(calmedAlbedo * brightTrim);

  // Apply yaw and ring-cylinder rotation in tf16/tvec3 using precomputed vertex trig (zero fragment trig).
  let cy = tf16(in.rotTrig.x);
  let sy = tf16(in.rotTrig.y);
  let sinTheta = tf16(in.rotTrig.z);
  let cosTheta = tf16(in.rotTrig.w);
  let nTanX = nLocal.x * cy - nLocal.y * sy;
  let nTanY = nLocal.x * sy + nLocal.y * cy;
  let worldN = vec3<f32>(tvec3(
    nTanX * cosTheta - nLocal.z * sinTheta,
    nTanY,
    nTanX * sinTheta + nLocal.z * cosTheta,
  ));

  let color = shadeTreeLit(shadedAlbedo, worldN, 0.72, in.lightParams.y);
  return vec4<f32>(color, 1.0);
}

fn computeImpostorAtlasUvFromParams(
  clipXY: vec2<f32>,
  quadUv: vec2<f32>,
  azNorm: f32,
  elevT: f32,
) -> vec2<f32> {
  // Smooth IGN dither across adjacent 45-deg azimuth slices in [0.42, 0.58] around the midpoint
  // seam while keeping [0..0.42] and [0.58..1.0] solid with zero distant crown stippling.
  let azScaled = fract(azNorm) * IMPOSTOR_AZIMUTHS;
  let azBase = floor(azScaled);
  let azFrac = azScaled - azBase;
  var azSlot = azBase;
  if (azFrac >= 0.58) {
    azSlot = azBase + 1.0;
  } else if (azFrac > 0.42) {
    let azT = smoothstep(0.42, 0.58, azFrac);
    let azNoise = treeDitherNoise(clipXY + vec2<f32>(43.0, 11.0));
    azSlot = azBase + select(0.0, 1.0, azNoise < azT);
  }
  if (azSlot >= IMPOSTOR_AZIMUTHS) {
    azSlot -= IMPOSTOR_AZIMUTHS;
  }
  let azU0 = azSlot * IMPOSTOR_INV_AZIMUTHS;

  // Fast-path eye-level (elevT == 0) and overhead (elevT == 1) without running dither noise.
  var elevRow = 0.0;
  if (elevT >= 1.0) {
    elevRow = IMPOSTOR_INV_ELEVATIONS;
  } else if (elevT > 0.0) {
    let elevNoise = treeDitherNoise(clipXY + vec2<f32>(17.0, 31.0));
    elevRow = select(0.0, IMPOSTOR_INV_ELEVATIONS, elevNoise < elevT);
  }

  let inset = clamp(quadUv, vec2<f32>(TILE_UV_MIN), vec2<f32>(TILE_UV_MAX));
  return vec2<f32>(
    fma(inset.x, IMPOSTOR_INV_AZIMUTHS, azU0),
    fma(inset.y, IMPOSTOR_INV_ELEVATIONS, elevRow),
  );
}

fn computeImpostorAtlasUv(in: VOut) -> vec2<f32> {
  return computeImpostorAtlasUvFromParams(
    in.clipPos.xy,
    in.quadUv,
    in.atlasParams.x,
    in.atlasParams.y,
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
  if (!impostorSeasonKeep(albedoSample, in.quadUv, in.instPhase)) {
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
