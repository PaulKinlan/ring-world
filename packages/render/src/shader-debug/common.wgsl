// Shared depth unprojection and normal reconstruction helpers for shader-debug shaders.
// Prepended with FRAME_UNIFORMS_WGSL from @arcward/core.

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(2) var depthTex: texture_depth_2d;

fn loadDepthChecked(coord: vec2<i32>, dims: vec2<i32>) -> f32 {
  if (coord.x < 0 || coord.x >= dims.x || coord.y < 0 || coord.y >= dims.y) {
    return 0.0;
  }
  let d = textureLoad(depthTex, coord, 0);
  // Metal-3 fast-math ordered range check maps NaN, negative, or >1 depth cleanly to 0.0 (sky).
  return select(0.0, d, (d > 0.0) && (d <= 1.0));
}

fn unprojectPixel(coord: vec2<i32>, dims: vec2<i32>, depth: f32) -> vec3<f32> {
  // Always derive inverse dimensions from `depthTex` (`internalSize`) rather than `frame.viewport`
  // so M1.5 TAA dynamic resolution (`internalSize < viewport`) stays locked to exact NDC (#1256).
  let invDims = 1.0 / vec2<f32>(max(dims, vec2<i32>(1, 1)));
  let ndcX = ((f32(coord.x) + 0.5) * invDims.x) * 2.0 - 1.0;
  let ndcY = 1.0 - ((f32(coord.y) + 0.5) * invDims.y) * 2.0;
  let u = frame.invViewProj * vec4<f32>(ndcX, ndcY, depth, 1.0);
  let validW = abs(u.w) > 1e-12;
  let safeW = select(1.0, u.w, validW);
  let pos = select(vec3<f32>(0.0), u.xyz / safeW, validW);
  return select(vec3<f32>(0.0), pos, (pos >= vec3<f32>(-1e12)) & (pos <= vec3<f32>(1e12)));
}

fn reconstructSurfaceNormal(px: vec2<i32>, dims: vec2<i32>, depthC: f32) -> vec4<f32> {
  if (!(depthC > 0.0) || !(depthC <= 1.0)) {
    return vec4<f32>(0.0, 0.0, 0.0, 0.0);
  }
  let pC = unprojectPixel(px, dims, depthC);
  // Pick the in-bounds neighbouring pixel on each axis with smaller depth discontinuity
  // (out-of-bounds pixels return 0.0 so viewport borders always use the inward sample).
  let dR = loadDepthChecked(px + vec2<i32>(1, 0), dims);
  let dL = loadDepthChecked(px + vec2<i32>(-1, 0), dims);
  let dD = loadDepthChecked(px + vec2<i32>(0, 1), dims);
  let dU = loadDepthChecked(px + vec2<i32>(0, -1), dims);

  let useR = dR > 0.0 && (!(dL > 0.0) || abs(dR - depthC) <= abs(dL - depthC));
  let useU = dU > 0.0 && (!(dD > 0.0) || abs(dU - depthC) <= abs(dD - depthC));

  let dX = select(dL, dR, useR);
  let dY = select(dD, dU, useU);
  if (!(dX > 0.0) || !(dY > 0.0)) {
    return vec4<f32>(0.0, 0.0, 1.0, 0.0);
  }

  let pX = unprojectPixel(px + vec2<i32>(select(-1, 1, useR), 0), dims, dX);
  let pY = unprojectPixel(px + vec2<i32>(0, select(1, -1, useU)), dims, dY);
  let vX = select(pC - pX, pX - pC, useR);
  let vY = select(pC - pY, pY - pC, useU);

  // Normalize pixel tangents before crossing so degeneracy detection is purely angular
  // (independent of camera distance and viewport resolution, even 0.1 m away at 4K).
  let lenX2 = dot(vX, vX);
  let lenY2 = dot(vY, vY);
  if (!(lenX2 > 0.0) || !(lenX2 <= 1e30) || !(lenY2 > 0.0) || !(lenY2 <= 1e30)) {
    return vec4<f32>(0.0, 0.0, 1.0, 0.0);
  }
  let tX = vX * inverseSqrt(lenX2);
  let tY = vY * inverseSqrt(lenY2);

  // In Arcward's left-handed camera frame (right = forward x -up, up = forward x right),
  // screen-right x screen-up points TOWARD the camera (-forward), giving outward surface normal.
  let nRaw = cross(tX, tY);
  let nLen2 = dot(nRaw, nRaw);
  if (!(nLen2 >= 1e-6) || !(nLen2 <= 1e30)) {
    return vec4<f32>(0.0, 0.0, 1.0, 0.0);
  }
  var n = nRaw * inverseSqrt(nLen2);
  // Orient consistently toward the camera (dot(n, -pC) >= 0) so back-lit silhouettes never invert.
  if (dot(n, -pC) < 0.0) {
    n = -n;
  }
  let nFinite = all((n >= vec3<f32>(-1.5)) & (n <= vec3<f32>(1.5)));
  if (!nFinite) {
    return vec4<f32>(0.0, 0.0, 1.0, 0.0);
  }
  return vec4<f32>(n, 1.0);
}
