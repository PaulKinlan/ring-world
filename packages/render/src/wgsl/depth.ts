// Reversed-Z infinite-far depth reconstruction helpers matching packages/render/src/frame/camera.ts
// (NEAR_M = 0.05, clear depth = 0.0, near plane = 1.0, compare = 'greater').
import { NEAR_M } from '../frame/camera.ts';

export const DEPTH_RECONSTRUCT_WGSL = /* wgsl */ `
const REVERSED_Z_NEAR_M: f32 = ${NEAR_M};

// Converts framebuffer pixel coordinate (e.g. @builtin(position).xy) and inverse viewport
// (frame.viewport.zw) to clip-space NDC (top-left = (-1, +1), bottom-right = (+1, -1)).
fn pixelToNdc(fragXY: vec2<f32>, invViewport: vec2<f32>) -> vec2<f32> {
  return vec2<f32>(
    fragXY.x * invViewport.x * 2.0 - 1.0,
    1.0 - fragXY.y * invViewport.y * 2.0,
  );
}

// Forward view-space distance along camera forward axis (metres) from infinite reversed-Z depth.
// Returns 1e30 when depth <= 0 (sky / infinity) or subnormal positive depth would exceed 1e30.
fn linearDepthFromReversedZ(depth: f32) -> f32 {
  if (depth <= 1e-30) {
    return 1e30;
  }
  return REVERSED_Z_NEAR_M / depth;
}

// Unprojects clip-space NDC + reversed-Z depth (0 < d <= 1) into camera-relative metres.
fn unprojectReversedZ(ndc: vec2<f32>, depth: f32, invViewProj: mat4x4<f32>) -> vec3<f32> {
  let clip = invViewProj * vec4<f32>(ndc, depth, 1.0);
  let validW = abs(clip.w) > 1e-12;
  let safeW = select(1.0, clip.w, validW);
  return select(vec3<f32>(0.0), clip.xyz / safeW, validW);
}

// Unit camera-relative view ray for framebuffer pixel coordinate fragXY (reversed Z: near = 1.0).
fn viewRayFromFragPos(
  fragXY: vec2<f32>,
  invViewport: vec2<f32>,
  invViewProj: mat4x4<f32>,
) -> vec3<f32> {
  let ndc = pixelToNdc(fragXY, invViewport);
  let raw = unprojectReversedZ(ndc, 1.0, invViewProj);
  let len2 = dot(raw, raw);
  return select(vec3<f32>(0.0, 0.0, 1.0), raw * inverseSqrt(max(len2, 1e-12)), len2 > 1e-12);
}
`;

/** Pure TypeScript mirror of `pixelToNdc` in `DEPTH_RECONSTRUCT_WGSL`. */
export function pixelToNdc(
  fragX: number,
  fragY: number,
  invWidth: number,
  invHeight: number,
): [number, number] {
  return [fragX * invWidth * 2 - 1, 1 - fragY * invHeight * 2];
}

/** Pure TypeScript mirror of `linearDepthFromReversedZ` in `DEPTH_RECONSTRUCT_WGSL`. */
export function linearDepthFromReversedZ(depth: number): number {
  if (!(depth > 1e-30)) return 1e30;
  return NEAR_M / depth;
}

/** Pure TypeScript mirror of `unprojectReversedZ` using a column-major 4x4 `invViewProj`. */
export function unprojectReversedZ(
  ndcX: number,
  ndcY: number,
  depth: number,
  invViewProj: ArrayLike<number>,
): [number, number, number] {
  if (
    !invViewProj ||
    typeof invViewProj !== 'object' ||
    !Number.isFinite(ndcX) ||
    !Number.isFinite(ndcY) ||
    !Number.isFinite(depth)
  ) {
    return [0, 0, 0];
  }
  const m = invViewProj;
  const x = (m[0] ?? 0) * ndcX + (m[4] ?? 0) * ndcY + (m[8] ?? 0) * depth + (m[12] ?? 0);
  const y = (m[1] ?? 0) * ndcX + (m[5] ?? 0) * ndcY + (m[9] ?? 0) * depth + (m[13] ?? 0);
  const z = (m[2] ?? 0) * ndcX + (m[6] ?? 0) * ndcY + (m[10] ?? 0) * depth + (m[14] ?? 0);
  const w = (m[3] ?? 0) * ndcX + (m[7] ?? 0) * ndcY + (m[11] ?? 0) * depth + (m[15] ?? 0);
  if (!(Math.abs(w) > 1e-12)) return [0, 0, 0];
  return [x / w, y / w, z / w];
}
