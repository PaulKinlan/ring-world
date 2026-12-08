// Live ?flags=shader-debug buffer inspector pass (order 910, writes HDR scene colour,
// reads reversed-Z depth32float without attaching depthStencil).
// Prepended with FRAME_UNIFORMS_WGSL from @arcward/core.
//
// Modes (params.config.x):
//   0 = split    (left: log linear depth heatmap, right: reconstructed world normals)
//   1 = depth    (log10 linear depth heatmap from 0.05 m to 100 km; sky = deep indigo)
//   2 = normals  (world-space geometric normal reconstructed from reversed-Z depth, 0.5*N + 0.5)
//   3 = distance (logarithmic distance contour rings at 10 m, 100 m, 1 km, 10 km, 100 km)

struct ShaderDebugParams {
  // x: mode (0..3), y: splitX fraction (0..1), z: nearM (0.05), w: maxLogRange (5.0 -> 100 km)
  config: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> dbg: ShaderDebugParams;
@group(0) @binding(2) var depthTex: texture_depth_2d;

@vertex
fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> {
  let p = vec2<f32>(f32((i << 1u) & 2u), f32(i & 2u));
  return vec4<f32>(p * 2.0 - 1.0, 0.0, 1.0);
}

fn loadDepthClamped(coord: vec2<i32>, dims: vec2<i32>) -> f32 {
  let c = clamp(coord, vec2<i32>(0), dims - vec2<i32>(1));
  return textureLoad(depthTex, c, 0);
}

fn unprojectPixel(coord: vec2<i32>, depth: f32) -> vec3<f32> {
  let ndcX = ((f32(coord.x) + 0.5) * frame.viewport.z) * 2.0 - 1.0;
  let ndcY = 1.0 - ((f32(coord.y) + 0.5) * frame.viewport.w) * 2.0;
  let u = frame.invViewProj * vec4<f32>(ndcX, ndcY, depth, 1.0);
  return u.xyz / u.w;
}

// Perceptually smooth turbo-like depth ramp for t in [0, 1] (near = warm gold, far = cool blue).
fn depthHeatmap(t: f32) -> vec3<f32> {
  let x = clamp(t, 0.0, 1.0);
  let c0 = vec3<f32>(0.98, 0.85, 0.25); // near (sub-metre)
  let c1 = vec3<f32>(0.18, 0.80, 0.44); // ~10 m
  let c2 = vec3<f32>(0.10, 0.55, 0.88); // ~1 km
  let c3 = vec3<f32>(0.16, 0.14, 0.45); // ~100 km
  if (x < 0.3333) {
    return mix(c0, c1, x * 3.0);
  }
  if (x < 0.6667) {
    return mix(c1, c2, (x - 0.3333) * 3.0);
  }
  return mix(c2, c3, (x - 0.6667) * 3.0);
}

fn evalDepthColor(depth: f32, nearM: f32, maxLogRange: f32) -> vec3<f32> {
  if (depth <= 0.0) {
    return vec3<f32>(0.02, 0.025, 0.06);
  }
  let linearM = nearM / depth;
  // Map log10(linearM) from -1 (0.1 m) .. maxLogRange (100 km) into [0, 1].
  let logD = log2(max(linearM, 0.1)) * 0.30103;
  let t = clamp((logD + 1.0) / max(1.0, maxLogRange + 1.0), 0.0, 1.0);
  return depthHeatmap(t);
}

fn evalNormalColor(px: vec2<i32>, dims: vec2<i32>, depthC: f32) -> vec3<f32> {
  if (depthC <= 0.0) {
    return vec3<f32>(0.02, 0.025, 0.06);
  }
  let pC = unprojectPixel(px, depthC);
  // Pick the neighbouring pixel on each axis with smaller depth discontinuity to avoid edge spikes.
  let dR = loadDepthClamped(px + vec2<i32>(1, 0), dims);
  let dL = loadDepthClamped(px + vec2<i32>(-1, 0), dims);
  let dD = loadDepthClamped(px + vec2<i32>(0, 1), dims);
  let dU = loadDepthClamped(px + vec2<i32>(0, -1), dims);

  let useR = dR > 0.0 && (dL <= 0.0 || abs(dR - depthC) <= abs(dL - depthC));
  let useU = dU > 0.0 && (dD <= 0.0 || abs(dU - depthC) <= abs(dD - depthC));

  let dX = select(dL, dR, useR);
  let dY = select(dD, dU, useU);
  if (dX <= 0.0 || dY <= 0.0) {
    return vec3<f32>(0.5, 0.5, 1.0);
  }

  let pX = unprojectPixel(px + vec2<i32>(select(-1, 1, useR), 0), dX);
  let pY = unprojectPixel(px + vec2<i32>(0, select(1, -1, useU)), dY);
  let vX = select(pC - pX, pX - pC, useR); // points toward screen-right (+right)
  let vY = select(pC - pY, pY - pC, useU); // points toward screen-up (+up)

  // In Arcward's left-handed camera frame (right = forward x -up, up = forward x right),
  // screen-right x screen-up points TOWARD the camera (-forward), giving outward surface normal.
  let nRaw = cross(vX, vY);
  let nLen = length(nRaw);
  if (nLen < 1e-8) {
    return vec3<f32>(0.5, 0.5, 1.0);
  }
  var n = nRaw / nLen;
  // Orient consistently toward the camera (dot(n, -pC) >= 0) so back-lit silhouettes never invert.
  if (dot(n, -pC) < 0.0) {
    n = -n;
  }
  return n * 0.5 + 0.5;
}

fn evalDistanceContours(px: vec2<i32>, depthC: f32, nearM: f32, maxLogRange: f32) -> vec3<f32> {
  if (depthC <= 0.0) {
    return vec3<f32>(0.02, 0.025, 0.06);
  }
  let pC = unprojectPixel(px, depthC);
  let distM = length(pC);
  let log10D = log2(max(distM, 0.1)) * 0.30103;
  let decade = abs(fract(log10D - 0.5) - 0.5);
  let sub = abs(fract(log10D * 5.0 - 0.5) - 0.5);
  let majorLine = 1.0 - smoothstep(0.0, 0.025, decade);
  let minorLine = (1.0 - smoothstep(0.0, 0.04, sub)) * 0.35;
  let base = evalDepthColor(depthC, nearM, maxLogRange) * 0.55;
  return base + vec3<f32>(0.95, 0.98, 1.0) * max(majorLine, minorLine);
}

@fragment
fn fs(@builtin(position) fragPos: vec4<f32>) -> @location(0) vec4<f32> {
  let dims = vec2<i32>(max(1, i32(frame.viewport.x)), max(1, i32(frame.viewport.y)));
  let px = vec2<i32>(fragPos.xy);
  let depthC = loadDepthClamped(px, dims);
  let mode = i32(dbg.config.x + 0.5);
  let splitX = dbg.config.y;
  let nearM = dbg.config.z;
  let maxLogRange = dbg.config.w;

  var col = vec3<f32>(0.0);
  if (mode == 1) {
    col = evalDepthColor(depthC, nearM, maxLogRange);
  } else if (mode == 2) {
    col = evalNormalColor(px, dims, depthC);
  } else if (mode == 3) {
    col = evalDistanceContours(px, depthC, nearM, maxLogRange);
  } else {
    // Mode 0: split-screen depth (left) vs world normals (right) with 2 px white divider.
    let u = fragPos.x * frame.viewport.z;
    let dividerPx = abs(fragPos.x - splitX * frame.viewport.x);
    if (dividerPx < 1.0) {
      col = vec3<f32>(1.2, 1.2, 1.2);
    } else if (u < splitX) {
      col = evalDepthColor(depthC, nearM, maxLogRange);
    } else {
      col = evalNormalColor(px, dims, depthC);
    }
  }
  return vec4<f32>(col, 1.0);
}
