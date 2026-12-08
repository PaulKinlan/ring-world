// Instanced impostor billboard quad shader for Band 2 (8 azimuth x 2 elevation 128 px atlas).
// Prepended with FRAME_UNIFORMS_WGSL, CYLINDER_MATH_WGSL, and TREE_LIGHTING_WGSL.

const BASE_OFFSET: u32 = 640u;
const IMPOSTOR_AZIMUTHS: f32 = 8.0;
const IMPOSTOR_INV_AZIMUTHS: f32 = 1.0 / 8.0;
const IMPOSTOR_INV_ELEVATIONS: f32 = 0.5;
const TILE_UV_MIN: f32 = 0.5 / 128.0;
const TILE_UV_MAX: f32 = 127.5 / 128.0;
const ELEV_LOW_RAD: f32 = 0.17453292519943295;  // 10 deg
const ELEV_HIGH_RAD: f32 = 0.9075712110370514;  // 52 deg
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
  // x: clip.z, y: clip.w, z: dClipZ per metre along worldViewDir, w: dClipW per metre
  @location(0) clipRay: vec4<f32>,
  @location(1) quadUv: vec2<f32>,
  @location(2) @interpolate(flat) worldViewDir: vec3<f32>,
  // x: azimuthIndex f32 (0..7), y: elevationBlend (0..1), z: yaw (rad), w: ds (m)
  @location(3) @interpolate(flat) viewParams: vec4<f32>,
  // x: tint, y: signed fadeCode, z: distM, w: scaledHalfExtentM
  @location(4) @interpolate(flat) instParams: vec4<f32>,
};

struct FOut {
  @location(0) color: vec4<f32>,
  @builtin(frag_depth) depth: f32,
};

@vertex
fn vs(@builtin(vertex_index) vertIdx: u32, @builtin(instance_index) instIdx: u32) -> VOut {
  // Two triangles spanning [-1, 1]^2.
  var corners = array<vec2<f32>, 6>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>(1.0, -1.0),
    vec2<f32>(1.0, 1.0),
    vec2<f32>(-1.0, -1.0),
    vec2<f32>(1.0, 1.0),
    vec2<f32>(-1.0, 1.0),
  );
  let q = corners[vertIdx];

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
  let centerCamRel = cylinderCamRelPos(ds, du, baseH + 0.5 * heightM, frame.cameraRing.z, R);
  let distM = length(centerCamRel);
  let worldViewDir = -centerCamRel / max(distM, 1e-4);

  // Rotate tree-to-camera ray back from camera local frame into the tree's ring tangent frame.
  let theta = ds / R;
  let halfTheta = 0.5 * theta;
  let sinTheta = theta * sincSafe(theta);
  let sinHalf = halfTheta * sincSafe(halfTheta);
  let cosTheta = 1.0 - 2.0 * sinHalf * sinHalf;
  let tanViewDir = normalize(vec3<f32>(
    worldViewDir.x * cosTheta + worldViewDir.z * sinTheta,
    worldViewDir.y,
    -worldViewDir.x * sinTheta + worldViewDir.z * cosTheta,
  ));

  // Un-rotate tree yaw to select the matching baked (azimuth, elevation) tile.
  let cy = cos(yaw);
  let sy = sin(yaw);
  let localViewDir = vec3<f32>(
    tanViewDir.x * cy + tanViewDir.y * sy,
    -tanViewDir.x * sy + tanViewDir.y * cy,
    tanViewDir.z,
  );
  var az = atan2(localViewDir.y, localViewDir.x);
  if (az < 0.0) {
    az += TAU;
  }
  let azIdx = floor(az * (IMPOSTOR_AZIMUTHS / TAU) + 0.5) % IMPOSTOR_AZIMUTHS;
  let elev = asin(clamp(localViewDir.z, -1.0, 1.0));
  let elevBlend = clamp((elev - ELEV_LOW_RAD) / (ELEV_HIGH_RAD - ELEV_LOW_RAD), 0.0, 1.0);

  // Tangent-frame billboard axes matching impostorOrthoBasis (right x up = +viewDir).
  let hLen = length(tanViewDir.xy);
  let tanRight = select(
    vec3<f32>(0.0, 1.0, 0.0),
    vec3<f32>(-tanViewDir.y / hLen, tanViewDir.x / hLen, 0.0),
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
  let swayOffset = sin(treeParams.wind.x * 1.15 + phase) * (0.16 * treeParams.wind.y * effScale * topMask * topMask);
  let camRelPos = centerCamRel + worldRight * (q.x * halfExtent + swayOffset) + worldUp * (q.y * halfExtent);

  let clip = frame.viewProj * vec4<f32>(camRelPos, 1.0);
  let dClip = frame.viewProj * vec4<f32>(worldViewDir, 0.0);

  var out: VOut;
  out.clipPos = clip;
  out.clipRay = vec4<f32>(clip.z, clip.w, dClip.z, dClip.w);
  // NDC +y maps to texture v = 0 when baked.
  out.quadUv = vec2<f32>(q.x * 0.5 + 0.5, 0.5 - q.y * 0.5);
  out.worldViewDir = worldViewDir;
  out.viewParams = vec4<f32>(azIdx, elevBlend, yaw, ds);
  out.instParams = vec4<f32>(inst.yawTintFadePhase.y, inst.yawTintFadePhase.z, distM, halfExtent);
  return out;
}

@fragment
fn fs(in: VOut) -> FOut {
  if (!treeDitherKeep(in.clipPos.xy, in.instParams.y)) {
    discard;
  }

  // Smooth dithered switch between the eye-level (row 0) and elevated (row 1) rings on climb.
  let elevT = smoothstep(0.35, 0.65, in.viewParams.y);
  let elevNoise = treeDitherNoise(in.clipPos.xy + vec2<f32>(17.0, 31.0));
  let elevRow = select(0.0, 1.0, elevNoise < elevT);

  let inset = clamp(in.quadUv, vec2<f32>(TILE_UV_MIN), vec2<f32>(TILE_UV_MAX));
  let atlasUv = vec2<f32>(
    (in.viewParams.x + inset.x) * IMPOSTOR_INV_AZIMUTHS,
    (elevRow + inset.y) * IMPOSTOR_INV_ELEVATIONS,
  );
  let layer = i32(bucket.ids.z);

  let albedoSample = textureSampleLevel(albedoAtlas, linearSampler, atlasUv, layer, 0.0);
  let ndSample = textureSampleLevel(normalDepthAtlas, linearSampler, atlasUv, layer, 0.0);
  if (albedoSample.a < 0.45 || ndSample.a <= 0.001) {
    discard;
  }

  // Undo linear filtering premultiplication against cleared transparent atlas border.
  let tintMod = mix(0.86, 1.14, clamp(in.instParams.x, 0.0, 1.0));
  let albedo = clamp(albedoSample.rgb / albedoSample.a, vec3<f32>(0.0), vec3<f32>(1.0)) * tintMod;

  let nLocal = ndSample.rgb * 2.0 - 1.0;
  let yaw = in.viewParams.z;
  let cy = cos(yaw);
  let sy = sin(yaw);
  let nTan = vec3<f32>(nLocal.x * cy - nLocal.y * sy, nLocal.x * sy + nLocal.y * cy, nLocal.z);
  let worldN = cylinderRotateNormal(nTan, in.viewParams.w, frame.ring.x);

  let color = shadeTreeSurface(albedo, worldN, in.worldViewDir, in.instParams.z, 0.72);

  // Linear clip-space step along worldViewDir using depth-in-alpha (avoids per-fragment mat4 mul).
  let depthOffsetM = (ndSample.a - 0.5) * 2.0 * in.instParams.w;
  let hitClipZ = in.clipRay.x + in.clipRay.z * depthOffsetM;
  let hitClipW = in.clipRay.y + in.clipRay.w * depthOffsetM;

  var out: FOut;
  out.color = vec4<f32>(color, 1.0);
  out.depth = clamp(hitClipZ / max(hitClipW, 1e-4), 0.0, 1.0);
  return out;
}
