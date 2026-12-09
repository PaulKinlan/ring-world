// Frustum culling & tight screen-space NDC bounding-quad projection for localized
// `SkyDelightersPass` spheres/cones (`packages/render/src/sky-delighters/`).
// Matches `viewProjection()` in `../frame/camera.ts` cleanly and allocates zero per-frame heap objects.
import {
  BASIS_F64_OFFSET,
  BATCH_CONES_IN_F64_OFFSET,
  BATCH_CONES_MASK_U8_OFFSET,
  BATCH_CONES_OUT_F32_OFFSET,
  getDelightersWasmKernel,
  MAX_BATCH_CONES,
} from './wasm/runtime.ts';

const MAX_WASM_TRIG_RAD = 1e6;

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

function writeBasisToWasm(basis: CameraFrustumBasis, f64: Float64Array): void {
  const b = BASIS_F64_OFFSET;
  f64[b] = basis.fx;
  f64[b + 1] = basis.fy;
  f64[b + 2] = basis.fz;
  f64[b + 3] = basis.rx;
  f64[b + 4] = basis.ry;
  f64[b + 5] = basis.ux;
  f64[b + 6] = basis.uy;
  f64[b + 7] = basis.uz;
  f64[b + 8] = basis.fa;
  f64[b + 9] = basis.f;
  f64[b + 10] = basis.diagHalfRad;
  f64[b + 11] = basis.padX;
  f64[b + 12] = basis.padY;
}

/** Pure-TS reference implementation of `fillCameraFrustumBasis`. */
export function fillCameraFrustumBasisTs(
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
  const kernel = getDelightersWasmKernel();
  if (
    kernel !== null &&
    (!Number.isFinite(yaw) || Math.abs(yaw) <= MAX_WASM_TRIG_RAD) &&
    (!Number.isFinite(pitch) || Math.abs(pitch) <= MAX_WASM_TRIG_RAD)
  ) {
    const ok = kernel.exports.fb(yaw, pitch, fovRad, width, height);
    if (ok === 0) {
      out.valid = false;
      return false;
    }
    const f64 = kernel.f64;
    const b = BASIS_F64_OFFSET;
    out.fx = f64[b] ?? 0;
    out.fy = f64[b + 1] ?? 0;
    out.fz = f64[b + 2] ?? 0;
    out.rx = f64[b + 3] ?? 0;
    out.ry = f64[b + 4] ?? 0;
    out.ux = f64[b + 5] ?? 0;
    out.uy = f64[b + 6] ?? 0;
    out.uz = f64[b + 7] ?? 0;
    out.fa = f64[b + 8] ?? 0;
    out.f = f64[b + 9] ?? 0;
    out.diagHalfRad = f64[b + 10] ?? 0;
    out.padX = f64[b + 11] ?? 0;
    out.padY = f64[b + 12] ?? 0;
    out.valid = true;
    return true;
  }
  return fillCameraFrustumBasisTs(yaw, pitch, fovRad, width, height, out);
}

/** Pure-TS reference implementation of `projectConeNdcBounds`. */
export function projectConeNdcBoundsTs(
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
  const kernel = getDelightersWasmKernel();
  if (
    kernel !== null &&
    (!basis.valid ||
      !Number.isFinite(basis.diagHalfRad) ||
      Math.abs(basis.diagHalfRad) <= MAX_WASM_TRIG_RAD)
  ) {
    const f64 = kernel.f64;
    if (basis.valid) writeBasisToWasm(basis, f64);
    f64[BATCH_CONES_IN_F64_OFFSET] = dirX;
    f64[BATCH_CONES_IN_F64_OFFSET + 1] = dirY;
    f64[BATCH_CONES_IN_F64_OFFSET + 2] = dirZ;
    f64[BATCH_CONES_IN_F64_OFFSET + 3] = halfAngleRad;
    if (kernel.exports.pcb(1, basis.valid ? 1 : 0) === 0) return false;
    const f32 = kernel.f32;
    out[outOffset] = f32[BATCH_CONES_OUT_F32_OFFSET] ?? -1;
    out[outOffset + 1] = f32[BATCH_CONES_OUT_F32_OFFSET + 1] ?? -1;
    out[outOffset + 2] = f32[BATCH_CONES_OUT_F32_OFFSET + 2] ?? 1;
    out[outOffset + 3] = f32[BATCH_CONES_OUT_F32_OFFSET + 3] ?? 1;
    return true;
  }
  return projectConeNdcBoundsTs(basis, dirX, dirY, dirZ, halfAngleRad, out, outOffset);
}

/** Pure-TS reference implementation of `projectConeNdcBoundsBatch`. */
export function projectConeNdcBoundsBatchTs(
  basis: CameraFrustumBasis,
  cones: Float64Array,
  count: number,
  outBounds: Float32Array,
  outVisible: Uint8Array,
): number {
  let visibleCount = 0;
  for (let i = 0; i < count; i++) {
    const base = i * 4;
    const vis = projectConeNdcBoundsTs(
      basis,
      cones[base] ?? 0,
      cones[base + 1] ?? 0,
      cones[base + 2] ?? 0,
      cones[base + 3] ?? 0,
      outBounds,
      base,
    );
    outVisible[i] = vis ? 1 : 0;
    if (vis) visibleCount++;
  }
  return visibleCount;
}

/**
 * Batch-projects `count` spherical caps packed in `cones` (`[dirX, dirY, dirZ, halfAngleRad]` x `count`)
 * into `outBounds` (`4` f32s per cone) and `outVisible` (`0 | 1` per cone). Returns the visible count.
 * `outBounds[i * 4 .. i * 4 + 3]` holds the clipped NDC quad whenever `outVisible[i] === 1`.
 */
export function projectConeNdcBoundsBatch(
  basis: CameraFrustumBasis,
  cones: Float64Array,
  count: number,
  outBounds: Float32Array,
  outVisible: Uint8Array,
): number {
  if (count <= 0) return 0;
  const kernel = getDelightersWasmKernel();
  if (
    kernel === null ||
    (basis.valid &&
      Number.isFinite(basis.diagHalfRad) &&
      Math.abs(basis.diagHalfRad) > MAX_WASM_TRIG_RAD)
  ) {
    return projectConeNdcBoundsBatchTs(basis, cones, count, outBounds, outVisible);
  }
  const f64 = kernel.f64;
  const f32 = kernel.f32;
  const u8 = kernel.u8;
  const validFlag = basis.valid ? 1 : 0;
  if (basis.valid) writeBasisToWasm(basis, f64);

  let visibleCount = 0;
  for (let offset = 0; offset < count; offset += MAX_BATCH_CONES) {
    const chunk = Math.min(MAX_BATCH_CONES, count - offset);
    const f4Start = offset * 4;
    const f4End = f4Start + chunk * 4;
    f64.set(cones.subarray(f4Start, f4End), BATCH_CONES_IN_F64_OFFSET);
    visibleCount += kernel.exports.pcb(chunk, validFlag);
    outBounds.set(
      f32.subarray(BATCH_CONES_OUT_F32_OFFSET, BATCH_CONES_OUT_F32_OFFSET + chunk * 4),
      f4Start,
    );
    outVisible.set(
      u8.subarray(BATCH_CONES_MASK_U8_OFFSET, BATCH_CONES_MASK_U8_OFFSET + chunk),
      offset,
    );
  }
  return visibleCount;
}
