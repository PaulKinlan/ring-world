// 1x1 on-demand compute pixel depth/world-pos/normal probe (#265).
// Prepended with FRAME_UNIFORMS_WGSL and common.wgsl.

struct ProbeReq {
  // xy: normalized viewport coordinates in [0, 1], zw: unused
  uv: vec4<f32>,
};

struct ProbeOut {
  // posDepth: xyz = camera-relative world offset (m), w = raw reversed-Z depth (0 on sky)
  posDepth: vec4<f32>,
  // normalValid: xyz = reconstructed outward normal, w = 1.0 if valid else 0.0
  normalValid: vec4<f32>,
};

@group(0) @binding(1) var<uniform> req: ProbeReq;
@group(0) @binding(3) var<storage, read_write> probeOut: ProbeOut;

@compute @workgroup_size(1)
fn probe() {
  // Query actual `depthTex` internal dimensions so TAA dynamic resolution (`internalSize < viewport`)
  // samples the exact internal pixel and never reads out-of-bounds (#1256).
  let dims = vec2<i32>(textureDimensions(depthTex, 0));
  if (dims.x <= 0 || dims.y <= 0) {
    probeOut.posDepth = vec4<f32>(0.0, 0.0, 0.0, 0.0);
    probeOut.normalValid = vec4<f32>(0.0, 0.0, 0.0, 0.0);
    return;
  }
  let nx = select(0.5, clamp(req.uv.x, 0.0, 0.999999), (req.uv.x >= -1e6) && (req.uv.x <= 1e6));
  let ny = select(0.5, clamp(req.uv.y, 0.0, 0.999999), (req.uv.y >= -1e6) && (req.uv.y <= 1e6));
  let px = vec2<i32>(
    clamp(i32(nx * f32(dims.x)), 0, dims.x - 1),
    clamp(i32(ny * f32(dims.y)), 0, dims.y - 1),
  );
  let depthC = loadDepthChecked(px, dims);
  if (!(depthC > 0.0) || !(depthC <= 1.0)) {
    probeOut.posDepth = vec4<f32>(0.0, 0.0, 0.0, 0.0);
    probeOut.normalValid = vec4<f32>(0.0, 0.0, 0.0, 0.0);
    return;
  }
  let pC = unprojectPixel(px, dims, depthC);
  let nInfo = reconstructSurfaceNormal(px, dims, depthC);
  probeOut.posDepth = vec4<f32>(pC, depthC);
  probeOut.normalValid = nInfo;
}
