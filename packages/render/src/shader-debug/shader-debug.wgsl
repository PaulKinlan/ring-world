// Live ?flags=shader-debug buffer inspector pass (orders 795..798 before resolve 800 /
// post 850, writes HDR scene colour, reads reversed-Z depth32float without depthStencil).
// Prepended with FRAME_UNIFORMS_WGSL and common.wgsl.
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

@group(0) @binding(1) var<uniform> dbg: ShaderDebugParams;

@vertex
fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> {
  let p = vec2<f32>(f32((i << 1u) & 2u), f32(i & 2u));
  return vec4<f32>(p * 2.0 - 1.0, 0.0, 1.0);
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
  if (!(depth > 0.0) || !(depth <= 1.0)) {
    return vec3<f32>(0.02, 0.025, 0.06);
  }
  let linearM = nearM / max(depth, 1e-30);
  // Map log10(linearM) from -1 (0.1 m) .. maxLogRange (100 km) into [0, 1].
  let logD = log2(max(linearM, 0.1)) * 0.30103;
  let t = clamp((logD + 1.0) / max(1.0, maxLogRange + 1.0), 0.0, 1.0);
  return depthHeatmap(t);
}

fn evalNormalColor(px: vec2<i32>, dims: vec2<i32>, depthC: f32) -> vec3<f32> {
  if (!(depthC > 0.0) || !(depthC <= 1.0)) {
    return vec3<f32>(0.02, 0.025, 0.06);
  }
  let nInfo = reconstructSurfaceNormal(px, dims, depthC);
  return nInfo.xyz * 0.5 + 0.5;
}

fn evalDistanceContours(px: vec2<i32>, dims: vec2<i32>, depthC: f32, nearM: f32, maxLogRange: f32) -> vec3<f32> {
  if (!(depthC > 0.0) || !(depthC <= 1.0)) {
    return vec3<f32>(0.02, 0.025, 0.06);
  }
  let pC = unprojectPixel(px, dims, depthC);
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
  // Query actual `depthTex` internal dimensions so TAA dynamic resolution (`internalSize < viewport`)
  // keeps depth bounds, normal unprojection, distance contours, and split divider exact (#1256).
  let dims = vec2<i32>(textureDimensions(depthTex, 0));
  if (dims.x <= 0 || dims.y <= 0) {
    return vec4<f32>(0.02, 0.025, 0.06, 1.0);
  }
  let px = vec2<i32>(fragPos.xy);
  let depthC = loadDepthChecked(px, dims);
  let mode = i32(dbg.config.x + 0.5);
  let splitX = dbg.config.y;
  let nearM = max(dbg.config.z, 1e-4);
  let maxLogRange = dbg.config.w;

  var col = vec3<f32>(0.0);
  if (mode == 1) {
    col = evalDepthColor(depthC, nearM, maxLogRange);
  } else if (mode == 2) {
    col = evalNormalColor(px, dims, depthC);
  } else if (mode == 3) {
    col = evalDistanceContours(px, dims, depthC, nearM, maxLogRange);
  } else {
    // Mode 0: split-screen depth (left) vs world normals (right) with 2 px white divider.
    let fDimsX = f32(dims.x);
    let u = fragPos.x / fDimsX;
    let dividerPx = abs(fragPos.x - splitX * fDimsX);
    if (dividerPx < 1.0) {
      col = vec3<f32>(1.2, 1.2, 1.2);
    } else if (u < splitX) {
      col = evalDepthColor(depthC, nearM, maxLogRange);
    } else {
      col = evalNormalColor(px, dims, depthC);
    }
  }
  let safeCol = select(
    vec3<f32>(0.02, 0.025, 0.06),
    col,
    (col >= vec3<f32>(0.0)) & (col <= vec3<f32>(4.0)),
  );
  return vec4<f32>(safeCol, 1.0);
}
