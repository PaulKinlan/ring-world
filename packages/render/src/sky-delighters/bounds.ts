// Frustum culling & tight screen-space NDC bounding-quad projection for localized
// `SkyDelightersPass` spheres/cones (`packages/render/src/sky-delighters/`).
// Matches `viewProjection()` in `../frame/camera.ts` cleanly and allocates zero per-frame heap objects.

export interface CameraFrustumBasis {
  fx: number;
  fy: number;
  fz: number;
  rx: number;
  ry: number;
  ux: number;
  uy: number;
  uz: number;
  f: number;
  fa: number;
  diagHalfRad: number;
  padX: number;
  padY: number;
  valid: boolean;
}

export function createCameraFrustumBasis(): CameraFrustumBasis {
  return {
    fx: 1,
    fy: 0,
    fz: 0,
    rx: 0,
    ry: 1,
    ux: 0,
    uy: 0,
    uz: 1,
    f: 1,
    fa: 1,
    diagHalfRad: 1,
    padX: 0.02,
    padY: 0.02,
    valid: false,
  };
}

/**
 * Populates camera basis vectors and perspective slopes matching `frame/camera.ts` `viewProjection`.
 * Sets `out.valid = false` when inputs are non-finite or non-positive so callers fall back safely.
 */
export function fillCameraFrustumBasis(
  yaw: number,
  pitch: number,
  fovRad: number,
  width: number,
  height: number,
  out: CameraFrustumBasis,
): boolean {
  if (
    !Number.isFinite(yaw) ||
    !Number.isFinite(pitch) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  ) {
    out.valid = false;
    return false;
  }
  const safeFov =
    Number.isFinite(fovRad) && fovRad > 0 && fovRad < Math.PI
      ? Math.min(Math.PI - 0.01, Math.max(0.01, fovRad))
      : 1.2;
  const aspect = width / height;
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);

  out.fx = cp * cy;
  out.fy = cp * sy;
  out.fz = sp;
  out.rx = -sy;
  out.ry = cy;
  out.ux = -sp * cy;
  out.uy = -sp * sy;
  out.uz = cp;

  const f = 1 / Math.tan(safeFov * 0.5);
  const fa = f / aspect;
  out.f = f;
  out.fa = fa;
  out.diagHalfRad = Math.atan(Math.hypot(1 / fa, 1 / f));
  // 4-pixel + 0.01 NDC guard covers max TAA subpixel jitter, 2x2 derivative quads, and f32 error.
  out.padX = Math.max(0.01, 4 / width);
  out.padY = Math.max(0.01, 4 / height);
  out.valid = true;
  return true;
}

/**
 * Projects a spherical cap `(dirX, dirY, dirZ, halfAngleRad)` into clipped NDC bounds
 * `[minX, minY, maxX, maxY]` in `[-1, 1]^2`. Returns `false` when strictly outside the frustum.
 */
export function projectConeNdcBounds(
  basis: CameraFrustumBasis,
  dirX: number,
  dirY: number,
  dirZ: number,
  halfAngleRad: number,
  out: Float32Array,
  outOffset: number,
): boolean {
  if (
    !Number.isFinite(dirX) ||
    !Number.isFinite(dirY) ||
    !Number.isFinite(dirZ) ||
    !Number.isFinite(halfAngleRad) ||
    halfAngleRad <= 0
  ) {
    return false;
  }
  const len = Math.hypot(dirX, dirY, dirZ);
  if (!Number.isFinite(len) || len <= 1e-6) return false;

  if (!basis.valid) {
    out[outOffset] = -1;
    out[outOffset + 1] = -1;
    out[outOffset + 2] = 1;
    out[outOffset + 3] = 1;
    return true;
  }

  const invLen = 1 / len;
  const dx = dirX * invLen;
  const dy = dirY * invLen;
  const dz = dirZ * invLen;

  const vx = dx * basis.rx + dy * basis.ry;
  const vy = dx * basis.ux + dy * basis.uy + dz * basis.uz;
  const vz = dx * basis.fx + dy * basis.fy + dz * basis.fz;

  const alpha = Math.min(Math.PI, halfAngleRad + 0.005);
  if (alpha >= Math.PI * 0.5) {
    out[outOffset] = -1;
    out[outOffset + 1] = -1;
    out[outOffset + 2] = 1;
    out[outOffset + 3] = 1;
    return true;
  }

  // Spherical triangle inequality cull against the frustum's circumscribing cone.
  const minCosInFrustum = Math.cos(Math.min(Math.PI, alpha + basis.diagHalfRad + 0.02));
  if (vz < minCosInFrustum) {
    return false;
  }

  const sinA = Math.sin(alpha);
  // If any ray inside the cone crosses or touches camera z <= 0, fall back to full NDC bounds.
  if (vz <= sinA + 1e-3) {
    out[outOffset] = -1;
    out[outOffset + 1] = -1;
    out[outOffset + 2] = 1;
    out[outOffset + 3] = 1;
    return true;
  }

  const sinA2 = sinA * sinA;
  const denom = vz * vz - sinA2;

  let minNdcX = -1;
  let maxNdcX = 1;
  const xzSq = vx * vx + vz * vz;
  if (xzSq > sinA2 + 1e-6) {
    const discX = sinA * Math.sqrt(xzSq - sinA2);
    const midX = vx * vz;
    minNdcX = basis.fa * ((midX - discX) / denom);
    maxNdcX = basis.fa * ((midX + discX) / denom);
  }

  let minNdcY = -1;
  let maxNdcY = 1;
  const yzSq = vy * vy + vz * vz;
  if (yzSq > sinA2 + 1e-6) {
    const discY = sinA * Math.sqrt(yzSq - sinA2);
    const midY = vy * vz;
    minNdcY = basis.f * ((midY - discY) / denom);
    maxNdcY = basis.f * ((midY + discY) / denom);
  }

  const cMinX = Math.max(-1, minNdcX - basis.padX);
  const cMaxX = Math.min(1, maxNdcX + basis.padX);
  const cMinY = Math.max(-1, minNdcY - basis.padY);
  const cMaxY = Math.min(1, maxNdcY + basis.padY);
  if (cMinX >= cMaxX || cMinY >= cMaxY) return false;

  out[outOffset] = cMinX;
  out[outOffset + 1] = cMinY;
  out[outOffset + 2] = cMaxX;
  out[outOffset + 3] = cMaxY;
  return true;
}
