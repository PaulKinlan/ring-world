// Screens in the world (W4, design 44, `?flags=world-screens`, #4898). Prepended in pass.ts with
// FRAME_UNIFORMS_WGSL and OCTAHEDRAL_WGSL. Each screen is one 4-vertex strip; `instance_index`
// (the draw's firstInstance) picks its slot in `screens.items`. No `override`s: variants are
// separate entry points (pipeline-constants guard, #5074).

const WS_MAX_SCREENS: u32 = 8u;
// Display-referred white of a lit screen: divided by exposure so text keeps its contrast at
// noon and at night alike (as signal-fires does).
const WS_SCREEN_WHITE: f32 = 0.9;
const WS_HDR_CAP: f32 = 64.0;
const WS_BEZEL_ALBEDO: f32 = 0.035;

struct ScreenItem {
  // xyz: camera-relative centre (m); w: emissive fade 1 -> far.
  centre: vec4<f32>,
  // xyz: right edge direction * halfWidth (m); w: bezel expansion factor along right (>= 1).
  right: vec4<f32>,
  // xyz: up edge direction * halfHeight (m); w: bezel expansion factor along up (>= 1).
  up: vec4<f32>,
  // xyz: unit facing direction; w: distance (m).
  normal: vec4<f32>,
};

struct ScreensUniforms {
  // x: count, y: far emissive, zw: reserved.
  header: vec4<f32>,
  items: array<ScreenItem, 8>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> screens: ScreensUniforms;
@group(0) @binding(2) var screenSampler: sampler;
@group(0) @binding(3) var screenTex: texture_2d<f32>;

struct ScreenVOut {
  @builtin(position) pos: vec4<f32>,
  // Picture uv: (0, 0) top-left, (1, 1) bottom-right; outside [0, 1] is the bezel.
  @location(0) uv: vec2<f32>,
  @location(1) camRel: vec3<f32>,
  @location(2) @interpolate(flat, either) slot: u32,
};

struct ScreenPrepassVOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) camRel: vec3<f32>,
  @location(1) prevUvW: vec3<f32>,
  @location(2) @interpolate(flat, either) slot: u32,
};

struct ScreenPrepassOut {
  @location(0) normalRoughness: vec4<f32>,
  @location(1) motion: vec2<f32>,
};

fn wsCorner(vid: u32) -> vec2<f32> {
  // Strip order (-1,-1), (1,-1), (-1,1), (1,1).
  return vec2<f32>(select(-1.0, 1.0, (vid & 1u) != 0u), select(-1.0, 1.0, (vid & 2u) != 0u));
}

fn wsVertex(vid: u32, iid: u32) -> ScreenVOut {
  var out: ScreenVOut;
  let slot = min(iid, WS_MAX_SCREENS - 1u);
  let item = screens.items[slot];
  // Bezel: the quad grows by the expansion factors; uv keeps [0, 1] on the picture itself.
  let c = wsCorner(vid) * vec2<f32>(item.right.w, item.up.w);
  let p = item.centre.xyz + item.right.xyz * c.x + item.up.xyz * c.y;
  out.pos = frame.viewProj * vec4<f32>(p, 1.0);
  out.uv = vec2<f32>(c.x * 0.5 + 0.5, 0.5 - c.y * 0.5);
  out.camRel = p;
  out.slot = slot;
  // Nothing to draw in an empty slot: collapse it behind the camera.
  if (f32(iid) >= screens.header.x) {
    out.pos = vec4<f32>(0.0, 0.0, -1.0, 1.0);
  }
  return out;
}

fn wsInBezel(uv: vec2<f32>) -> bool {
  return any(uv < vec2<f32>(0.0)) || any(uv > vec2<f32>(1.0));
}

// Normal toward the viewer, and whether the viewer is on the picture side.
fn wsFacing(n: vec3<f32>, camRel: vec3<f32>) -> vec4<f32> {
  let front = dot(n, camRel) <= 0.0;
  return vec4<f32>(select(-n, n, front), select(0.0, 1.0, front));
}

@vertex
fn vs(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> ScreenVOut {
  return wsVertex(vid, iid);
}

@vertex
fn vsPrepass(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> ScreenPrepassVOut {
  let base = wsVertex(vid, iid);
  var out: ScreenPrepassVOut;
  out.pos = base.pos;
  out.camRel = base.camRel;
  out.slot = base.slot;
  // Last frame's unjittered uv * w (screens are static in the world: motion is the camera's).
  let pc = frame.prevViewProj * vec4<f32>(base.camRel, 1.0);
  let pBias = vec2<f32>(0.5 + frame.jitter.x * 0.5, 0.5 - frame.jitter.y * 0.5);
  out.prevUvW = vec3<f32>(pc.x * 0.5 + pc.w * pBias.x, pc.w * pBias.y - pc.y * 0.5, pc.w);
  return out;
}

@fragment
fn fsPrepass(in: ScreenPrepassVOut) -> ScreenPrepassOut {
  let item = screens.items[in.slot];
  let facing = wsFacing(item.normal.xyz, in.camRel);
  var motionUv = vec2<f32>(2.0, 2.0);
  if (in.prevUvW.z > 1e-6) {
    motionUv = in.pos.xy * frame.internalSize.zw - in.prevUvW.xy * (1.0 / in.prevUvW.z);
  }
  var out: ScreenPrepassOut;
  // Glass is smooth on the picture side, the casing is satin.
  out.normalRoughness = vec4<f32>(octEncode(facing.xyz), mix(0.55, 0.06, facing.w), 0.0);
  out.motion = motionUv;
  return out;
}

fn wsExposure() -> f32 {
  let e = frame.exposure.x;
  return select(1.0, e, e > 1e-6 && e <= 1e20);
}

@fragment
fn fs(in: ScreenVOut) -> @location(0) vec4<f32> {
  // Sample first, in uniform control flow (derivatives pick the mip, so no shimmer far away).
  let tex = textureSample(screenTex, screenSampler, clamp(in.uv, vec2<f32>(0.0), vec2<f32>(1.0)));

  let item = screens.items[in.slot];
  let facing = wsFacing(item.normal.xyz, in.camRel);
  let n = facing.xyz;
  let l2 = dot(in.camRel, in.camRel);
  let v = select(n, -in.camRel * inverseSqrt(max(l2, 1e-12)), l2 > 1e-12);

  let sunVis = clamp(frame.sunDir.w, 0.0, 1.0);
  let sunCol = max(frame.sunColor.rgb, vec3<f32>(0.0));
  let sunL = frame.sunDir.xyz;
  // Soft sky fill from the star's colour: enough to read the casing shape, never the picture.
  let skyFill = sunCol * (0.03 + 0.02 * clamp(n.z, 0.0, 1.0)) * mix(0.15, 1.0, sunVis);
  let casing = WS_BEZEL_ALBEDO * (sunCol * sunVis * max(dot(n, sunL), 0.0) + skyFill);

  var col = casing;
  if (facing.w > 0.5 && !wsInBezel(in.uv)) {
    // Emissive picture, fixed on-screen brightness whatever the exposure.
    let emissive = tex.rgb * (WS_SCREEN_WHITE * item.centre.w / wsExposure());
    // A little glass: Schlick fresnel (F0 0.04) over a sky tint and a tight sun glint.
    let cosT = clamp(dot(n, v), 0.0, 1.0);
    let f = 0.04 + 0.96 * pow(1.0 - cosT, 5.0);
    let r = reflect(-v, n);
    let glint = sunCol * (sunVis * pow(max(dot(r, sunL), 0.0), 600.0) * 0.25);
    col = emissive + f * (skyFill * 6.0 + glint);
  }
  let finite = select(vec3<f32>(0.0), col, (col >= vec3<f32>(0.0)) & (col <= vec3<f32>(1e20)));
  return vec4<f32>(min(finite, vec3<f32>(WS_HDR_CAP)), 1.0);
}
