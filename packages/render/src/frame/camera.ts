// Camera matrices for the render worker. Everything is camera-relative: the camera sits at
// the origin of the local frame (x = +s along the spin, y = +u across, z = up toward the
// axis), so the view matrix is a pure rotation and the GPU only ever sees small numbers
// (docs/design/21, precision rule 4).
//
// Depth is reversed Z with an infinite far plane (docs/design/04): the near plane maps to
// depth 1, infinity to 0. Clear depth to 0 and compare with 'greater'.
//
// All functions write into arrays the caller owns and allocate nothing.
// Hot scalar and chunked batch paths execute in the zero-import WebAssembly kernel
// (`./wasm/camera-kernel.wat`) with transparent pure-TS fallback.
import {
  getCameraKernel,
  isWithinTrigFastRange,
  MAX_BATCH_MAT4,
  MAX_BATCH_VEC4,
  readMat4From,
  writeMat4To,
} from './wasm/runtime.ts';

/** Near plane, metres. With reversed Z in float32 this can be small without z-fighting far away. */
export const NEAR_M = 0.05;

/** Column-major 4x4, index = col * 4 + row (WGSL mat4x4 layout). */
export type Mat4 = Float64Array;

export function mat4(): Mat4 {
  return new Float64Array(16);
}

/** Pure-TS implementation of {@link viewProjection} used as fallback and differential reference. */
export function viewProjectionTs(
  yaw: number,
  pitch: number,
  fovY: number,
  aspect: number,
  out: Mat4,
): Mat4 {
  const safeYaw = Number.isFinite(yaw) ? yaw : 0;
  const safePitch = Number.isFinite(pitch) ? pitch : 0;
  const safeFov =
    Number.isFinite(fovY) && fovY > 0 && fovY < Math.PI
      ? Math.min(Math.PI - 0.01, Math.max(0.01, fovY))
      : 1.2;
  const safeAspect = Number.isFinite(aspect) && aspect > 0 ? aspect : 1;
  const cy = Math.cos(safeYaw);
  const sy = Math.sin(safeYaw);
  const cp = Math.cos(safePitch);
  const sp = Math.sin(safePitch);
  // Forward, right and up in the local frame. Core's look convention (view-snapshot.ts:
  // pointer right turns toward +u) puts +u on the right when facing +s, so the frame as
  // seen is left-handed: right = (-sin yaw, cos yaw, 0), up = forward x right. The view
  // matrix therefore mirrors, and front faces wind clockwise on screen (decision
  // 2026-12-08-render-pass-conventions).
  const fx = cp * cy;
  const fy = cp * sy;
  const fz = sp;
  const rx = -sy;
  const ry = cy;
  // rz = 0
  const ux = -sp * cy;
  const uy = -sp * sy;
  const uz = cp;
  const f = 1 / Math.tan(safeFov / 2);
  const fa = f / safeAspect;
  // Rows of P * V, where V has rows (right, up, -forward) and P is the reversed infinite
  // perspective [[f/a,0,0,0],[0,f,0,0],[0,0,0,n],[0,0,-1,0]]:
  //   row0 = f/a * right, row1 = f * up, row2 = (0, 0, 0, n), row3 = forward.
  out[0] = fa * rx;
  out[1] = f * ux;
  out[2] = 0;
  out[3] = fx;
  out[4] = fa * ry;
  out[5] = f * uy;
  out[6] = 0;
  out[7] = fy;
  out[8] = 0;
  out[9] = f * uz;
  out[10] = 0;
  out[11] = fz;
  out[12] = 0;
  out[13] = 0;
  out[14] = NEAR_M;
  out[15] = 0;
  return out;
}

/**
 * View-projection for a camera at the origin looking along yaw and pitch.
 * yaw 0 looks along +s and turns toward +u (to the right) as it grows; pitch up is positive.
 */
export function viewProjection(
  yaw: number,
  pitch: number,
  fovY: number,
  aspect: number,
  out: Mat4,
): Mat4 {
  const kernel = getCameraKernel();
  if (kernel !== null && isWithinTrigFastRange(yaw) && isWithinTrigFastRange(pitch)) {
    kernel.exports.view_projection(yaw, pitch, fovY, aspect, NEAR_M);
    readMat4From(kernel.scalarOutF64, out);
    return out;
  }
  return viewProjectionTs(yaw, pitch, fovY, aspect, out);
}

/** Pure-TS implementation of {@link invert} used as fallback and differential reference. */
export function invertTs(m: Mat4, out: Mat4): boolean {
  const a00 = m[0] ?? 0;
  const a01 = m[1] ?? 0;
  const a02 = m[2] ?? 0;
  const a03 = m[3] ?? 0;
  const a10 = m[4] ?? 0;
  const a11 = m[5] ?? 0;
  const a12 = m[6] ?? 0;
  const a13 = m[7] ?? 0;
  const a20 = m[8] ?? 0;
  const a21 = m[9] ?? 0;
  const a22 = m[10] ?? 0;
  const a23 = m[11] ?? 0;
  const a30 = m[12] ?? 0;
  const a31 = m[13] ?? 0;
  const a32 = m[14] ?? 0;
  const a33 = m[15] ?? 0;
  const b00 = a00 * a11 - a01 * a10;
  const b01 = a00 * a12 - a02 * a10;
  const b02 = a00 * a13 - a03 * a10;
  const b03 = a01 * a12 - a02 * a11;
  const b04 = a01 * a13 - a03 * a11;
  const b05 = a02 * a13 - a03 * a12;
  const b06 = a20 * a31 - a21 * a30;
  const b07 = a20 * a32 - a22 * a30;
  const b08 = a20 * a33 - a23 * a30;
  const b09 = a21 * a32 - a22 * a31;
  const b10 = a21 * a33 - a23 * a31;
  const b11 = a22 * a33 - a23 * a32;
  const det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (det === 0 || !Number.isFinite(det)) return false;
  const d = 1 / det;
  if (!Number.isFinite(d)) return false;
  const o0 = (a11 * b11 - a12 * b10 + a13 * b09) * d;
  const o1 = (a02 * b10 - a01 * b11 - a03 * b09) * d;
  const o2 = (a31 * b05 - a32 * b04 + a33 * b03) * d;
  const o3 = (a22 * b04 - a21 * b05 - a23 * b03) * d;
  const o4 = (a12 * b08 - a10 * b11 - a13 * b07) * d;
  const o5 = (a00 * b11 - a02 * b08 + a03 * b07) * d;
  const o6 = (a32 * b02 - a30 * b05 - a33 * b01) * d;
  const o7 = (a20 * b05 - a22 * b02 + a23 * b01) * d;
  const o8 = (a10 * b10 - a11 * b08 + a13 * b06) * d;
  const o9 = (a01 * b08 - a00 * b10 - a03 * b06) * d;
  const o10 = (a30 * b04 - a31 * b02 + a33 * b00) * d;
  const o11 = (a21 * b02 - a20 * b04 - a23 * b00) * d;
  const o12 = (a11 * b07 - a10 * b09 - a12 * b06) * d;
  const o13 = (a00 * b09 - a01 * b07 + a02 * b06) * d;
  const o14 = (a31 * b01 - a30 * b03 - a32 * b00) * d;
  const o15 = (a20 * b03 - a21 * b01 + a22 * b00) * d;
  if (
    !Number.isFinite(o0) ||
    !Number.isFinite(o1) ||
    !Number.isFinite(o2) ||
    !Number.isFinite(o3) ||
    !Number.isFinite(o4) ||
    !Number.isFinite(o5) ||
    !Number.isFinite(o6) ||
    !Number.isFinite(o7) ||
    !Number.isFinite(o8) ||
    !Number.isFinite(o9) ||
    !Number.isFinite(o10) ||
    !Number.isFinite(o11) ||
    !Number.isFinite(o12) ||
    !Number.isFinite(o13) ||
    !Number.isFinite(o14) ||
    !Number.isFinite(o15)
  ) {
    return false;
  }
  out[0] = o0;
  out[1] = o1;
  out[2] = o2;
  out[3] = o3;
  out[4] = o4;
  out[5] = o5;
  out[6] = o6;
  out[7] = o7;
  out[8] = o8;
  out[9] = o9;
  out[10] = o10;
  out[11] = o11;
  out[12] = o12;
  out[13] = o13;
  out[14] = o14;
  out[15] = o15;
  return true;
}

/** General 4x4 inverse. Returns false (leaving `out` as it was) if `m` is singular. */
export function invert(m: Mat4, out: Mat4): boolean {
  const kernel = getCameraKernel();
  if (kernel !== null) {
    writeMat4To(kernel.scalarInF64, m);
    if (kernel.exports.invert_mat4() === 0) return false;
    readMat4From(kernel.scalarOutF64, out);
    return true;
  }
  return invertTs(m, out);
}

/** Pure-TS implementation of {@link transform} used as fallback and differential reference. */
export function transformTs(
  m: Mat4,
  x: number,
  y: number,
  z: number,
  w: number,
  out: Float64Array,
): Float64Array {
  for (let r = 0; r < 4; r++) {
    out[r] = (m[r] ?? 0) * x + (m[4 + r] ?? 0) * y + (m[8 + r] ?? 0) * z + (m[12 + r] ?? 0) * w;
  }
  return out;
}

/** out = m * (x, y, z, w). For tests and CPU-side picking. */
export function transform(
  m: Mat4,
  x: number,
  y: number,
  z: number,
  w: number,
  out: Float64Array,
): Float64Array {
  const kernel = getCameraKernel();
  if (kernel !== null) {
    writeMat4To(kernel.scalarInF64, m);
    kernel.exports.transform_vec4(x, y, z, w);
    const v = kernel.scalarVecOutF64;
    out[0] = v[0] ?? 0;
    out[1] = v[1] ?? 0;
    out[2] = v[2] ?? 0;
    out[3] = v[3] ?? 0;
    return out;
  }
  return transformTs(m, x, y, z, w, out);
}

/** Pure-TS implementation of {@link applyJitter} used as fallback and differential reference. */
export function applyJitterTs(src: Mat4, jx: number, jy: number, out: Mat4): Mat4 {
  const safeJx = Number.isFinite(jx) ? jx : 0;
  const safeJy = Number.isFinite(jy) ? jy : 0;
  for (let c = 0; c < 16; c += 4) {
    const w = src[c + 3] ?? 0;
    out[c] = (src[c] ?? 0) + safeJx * w;
    out[c + 1] = (src[c + 1] ?? 0) + safeJy * w;
    out[c + 2] = src[c + 2] ?? 0;
    out[c + 3] = w;
  }
  return out;
}

/**
 * Applies sub-pixel NDC jitter `(jx, jy)` to a column-major projection matrix so
 * `clip.xy += jitter.xy * clip.w`. Safe when `out === src`. Allocates nothing.
 */
export function applyJitter(src: Mat4, jx: number, jy: number, out: Mat4): Mat4 {
  const kernel = getCameraKernel();
  if (kernel !== null) {
    writeMat4To(kernel.scalarInF64, src);
    kernel.exports.apply_jitter(jx, jy);
    readMat4From(kernel.scalarOutF64, out);
    return out;
  }
  return applyJitterTs(src, jx, jy, out);
}

function sincSafe64(x: number): number {
  if (!Number.isFinite(x)) return 0;
  const ax = Math.abs(x);
  if (ax < 1e-4) {
    const x2 = x * x;
    return 1 - x2 * (1 / 6 - x2 / 120);
  }
  return Math.sin(x) / x;
}

/** Pure-TS implementation of {@link buildPrevViewProj} used as fallback and differential reference. */
export function buildPrevViewProjTs(
  prevUnjitteredVP: Mat4,
  dx: number,
  dy: number,
  dz: number,
  out: Mat4,
  ringRadiusM: number = Number.POSITIVE_INFINITY,
  curH = 0,
): Mat4 {
  const safeDx = Number.isFinite(dx) ? dx : 0;
  const safeDy = Number.isFinite(dy) ? dy : 0;
  const safeDz = Number.isFinite(dz) ? dz : 0;
  const safeCurH = Number.isFinite(curH) ? curH : 0;
  let cosTheta = 1;
  let sinTheta = 0;
  let tx = safeDx;
  let tz = safeDz;
  if (Number.isFinite(ringRadiusM) && ringRadiusM > 0 && safeDx !== 0) {
    const dTheta = safeDx / ringRadiusM;
    if (Number.isFinite(dTheta)) {
      const halfTheta = 0.5 * dTheta;
      const s1 = sincSafe64(dTheta);
      const s2 = sincSafe64(halfTheta);
      sinTheta = dTheta * s1;
      const sinHalf = halfTheta * s2;
      cosTheta = 1 - 2 * sinHalf * sinHalf;
      const nextTx = safeDx * s1 - safeCurH * sinTheta;
      const nextTz = safeDz + safeDx * (s2 * sinHalf) - 2 * safeCurH * (sinHalf * sinHalf);
      if (Number.isFinite(nextTx) && Number.isFinite(nextTz)) {
        tx = nextTx;
        tz = nextTz;
      }
    }
  }
  for (let r = 0; r < 4; r++) {
    const m0 = prevUnjitteredVP[r] ?? 0;
    const m1 = prevUnjitteredVP[4 + r] ?? 0;
    const m2 = prevUnjitteredVP[8 + r] ?? 0;
    const m3 = prevUnjitteredVP[12 + r] ?? 0;
    out[r] = m0 * cosTheta + m2 * sinTheta;
    out[4 + r] = m1;
    out[8 + r] = -m0 * sinTheta + m2 * cosTheta;
    out[12 + r] = m0 * tx + m1 * safeDy + m2 * tz + m3;
  }
  return out;
}

function isWithinPrevViewProjFastRange(dx: number, ringRadiusM: number): boolean {
  if (!Number.isFinite(dx) || dx === 0 || !Number.isFinite(ringRadiusM) || ringRadiusM <= 0) {
    return true;
  }
  const dTheta = dx / ringRadiusM;
  return isWithinTrigFastRange(dTheta);
}

/**
 * Maps a point relative to this frame's cylindrical tangent camera frame into last frame's
 * unjittered clip space in float64 without catastrophic cancellation across small to great rings:
 *   x_prev = x_cur * cos(dT) - z_cur * sin(dT) + (dx * sinc(dT) - curH * sin(dT))
 *   y_prev = y_cur + dy
 *   z_prev = x_cur * sin(dT) + z_cur * cos(dT) + dz + dx * sinc(dT/2) * sin(dT/2) - 2 * curH * sin^2(dT/2)
 * where `dT = dx / ringRadiusM` (reduces to pure Cartesian translation when `ringRadiusM` is
 * non-finite). Safe when `out === prevUnjitteredVP`. Allocates nothing.
 */
export function buildPrevViewProj(
  prevUnjitteredVP: Mat4,
  dx: number,
  dy: number,
  dz: number,
  out: Mat4,
  ringRadiusM: number = Number.POSITIVE_INFINITY,
  curH = 0,
): Mat4 {
  const kernel = getCameraKernel();
  if (kernel !== null && isWithinPrevViewProjFastRange(dx, ringRadiusM)) {
    writeMat4To(kernel.scalarInF64, prevUnjitteredVP);
    kernel.exports.build_prev_view_proj(dx, dy, dz, ringRadiusM, curH);
    readMat4From(kernel.scalarOutF64, out);
    return out;
  }
  return buildPrevViewProjTs(prevUnjitteredVP, dx, dy, dz, out, ringRadiusM, curH);
}

/**
 * Batch {@link viewProjection}: builds `count` matrices into tightly packed `outMatrices` (`16 * count` f64s).
 * Runs chunked in WASM (`MAX_BATCH_MAT4 = 256` per call) with automatic pure-TS fallback.
 */
export function viewProjectionBatch(
  yaws: Float64Array,
  pitches: Float64Array,
  fovYs: Float64Array,
  aspects: Float64Array,
  outMatrices: Float64Array,
  count = Math.min(
    yaws.length,
    pitches.length,
    fovYs.length,
    aspects.length,
    (outMatrices.length / 16) | 0,
  ),
): Float64Array {
  const n = Math.max(0, count | 0);
  const kernel = getCameraKernel();
  if (kernel !== null && n > 0) {
    const args = kernel.batchArgsF64;
    const dst = kernel.batchDstF64;
    for (let base = 0; base < n; base += MAX_BATCH_MAT4) {
      const chunk = Math.min(MAX_BATCH_MAT4, n - base);
      for (let i = 0; i < chunk; i++) {
        const idx = base + i;
        const aOff = i * 4;
        args[aOff] = yaws[idx] ?? 0;
        args[aOff + 1] = pitches[idx] ?? 0;
        args[aOff + 2] = fovYs[idx] ?? 0;
        args[aOff + 3] = aspects[idx] ?? 0;
      }
      kernel.exports.view_projection_batch(chunk, NEAR_M);
      outMatrices.set(dst.subarray(0, chunk * 16), base * 16);
      for (let i = 0; i < chunk; i++) {
        const idx = base + i;
        const y = yaws[idx] ?? 0;
        const p = pitches[idx] ?? 0;
        if (!isWithinTrigFastRange(y) || !isWithinTrigFastRange(p)) {
          viewProjectionTs(
            y,
            p,
            fovYs[idx] ?? 0,
            aspects[idx] ?? 0,
            outMatrices.subarray(idx * 16, (idx + 1) * 16),
          );
        }
      }
    }
    return outMatrices;
  }
  for (let i = 0; i < n; i++) {
    viewProjectionTs(
      yaws[i] ?? 0,
      pitches[i] ?? 0,
      fovYs[i] ?? 0,
      aspects[i] ?? 0,
      outMatrices.subarray(i * 16, (i + 1) * 16),
    );
  }
  return outMatrices;
}

/**
 * Batch {@link invert}: inverts `count` packed matrices (`srcMatrices` -> `outMatrices`),
 * recording `[0|1]` per-matrix status into optional `outOk` and returning total invertible count.
 * Leaves `outMatrices` slice untouched for any singular matrix. Safe when `outMatrices === srcMatrices`.
 */
export function invertBatch(
  srcMatrices: Float64Array,
  outMatrices: Float64Array,
  outOk?: Uint8Array,
  count = Math.min((srcMatrices.length / 16) | 0, (outMatrices.length / 16) | 0),
): number {
  const n = Math.max(0, count | 0);
  let invertible = 0;
  const kernel = getCameraKernel();
  if (kernel !== null && n > 0) {
    const src = kernel.batchSrcF64;
    const dst = kernel.batchDstF64;
    const flags = kernel.batchFlagsI32;
    for (let base = 0; base < n; base += MAX_BATCH_MAT4) {
      const chunk = Math.min(MAX_BATCH_MAT4, n - base);
      const floats = chunk * 16;
      src.set(srcMatrices.subarray(base * 16, base * 16 + floats));
      const chunkInv = kernel.exports.invert_mat4_batch(chunk);
      invertible += chunkInv;
      if (chunkInv === chunk) {
        outMatrices.set(dst.subarray(0, floats), base * 16);
        if (outOk) outOk.fill(1, base, base + chunk);
        continue;
      }
      for (let i = 0; i < chunk; i++) {
        const ok = flags[i] ?? 0;
        if (outOk) outOk[base + i] = ok;
        if (ok !== 0) {
          outMatrices.set(dst.subarray(i * 16, i * 16 + 16), (base + i) * 16);
        }
      }
    }
    return invertible;
  }
  for (let i = 0; i < n; i++) {
    const mOff = i * 16;
    const ok = invertTs(
      srcMatrices.subarray(mOff, mOff + 16),
      outMatrices.subarray(mOff, mOff + 16),
    );
    if (outOk) outOk[i] = ok ? 1 : 0;
    if (ok) invertible++;
  }
  return invertible;
}

/**
 * Batch {@link transform}: transforms `count` packed `vec4` entries (`xyzw`) by `m` into `outXyzw`.
 * Safe when `outXyzw === xyzw`. Allocates nothing in WASM fast path beyond chunk slices.
 */
export function transformBatch(
  m: Mat4,
  xyzw: Float64Array,
  outXyzw: Float64Array,
  count = Math.min((xyzw.length / 4) | 0, (outXyzw.length / 4) | 0),
): Float64Array {
  const n = Math.max(0, count | 0);
  const kernel = getCameraKernel();
  if (kernel !== null && n > 0) {
    writeMat4To(kernel.scalarInF64, m);
    const src = kernel.batchSrcF64;
    const dst = kernel.batchDstF64;
    for (let base = 0; base < n; base += MAX_BATCH_VEC4) {
      const chunk = Math.min(MAX_BATCH_VEC4, n - base);
      const floats = chunk * 4;
      src.set(xyzw.subarray(base * 4, base * 4 + floats));
      kernel.exports.transform_batch(chunk);
      outXyzw.set(dst.subarray(0, floats), base * 4);
    }
    return outXyzw;
  }
  const m0 = m[0] ?? 0;
  const m1 = m[1] ?? 0;
  const m2 = m[2] ?? 0;
  const m3 = m[3] ?? 0;
  const m4 = m[4] ?? 0;
  const m5 = m[5] ?? 0;
  const m6 = m[6] ?? 0;
  const m7 = m[7] ?? 0;
  const m8 = m[8] ?? 0;
  const m9 = m[9] ?? 0;
  const m10 = m[10] ?? 0;
  const m11 = m[11] ?? 0;
  const m12 = m[12] ?? 0;
  const m13 = m[13] ?? 0;
  const m14 = m[14] ?? 0;
  const m15 = m[15] ?? 0;
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    const x = xyzw[o] ?? 0;
    const y = xyzw[o + 1] ?? 0;
    const z = xyzw[o + 2] ?? 0;
    const w = xyzw[o + 3] ?? 0;
    outXyzw[o] = m0 * x + m4 * y + m8 * z + m12 * w;
    outXyzw[o + 1] = m1 * x + m5 * y + m9 * z + m13 * w;
    outXyzw[o + 2] = m2 * x + m6 * y + m10 * z + m14 * w;
    outXyzw[o + 3] = m3 * x + m7 * y + m11 * z + m15 * w;
  }
  return outXyzw;
}

/**
 * Batch {@link applyJitter}: applies NDC jitter `(jx, jy)` across `count` packed matrices.
 * Safe when `outMatrices === srcMatrices`.
 */
export function applyJitterBatch(
  srcMatrices: Float64Array,
  jx: number,
  jy: number,
  outMatrices: Float64Array,
  count = Math.min((srcMatrices.length / 16) | 0, (outMatrices.length / 16) | 0),
): Float64Array {
  const n = Math.max(0, count | 0);
  const kernel = getCameraKernel();
  if (kernel !== null && n > 0) {
    const src = kernel.batchSrcF64;
    const dst = kernel.batchDstF64;
    for (let base = 0; base < n; base += MAX_BATCH_MAT4) {
      const chunk = Math.min(MAX_BATCH_MAT4, n - base);
      const floats = chunk * 16;
      src.set(srcMatrices.subarray(base * 16, base * 16 + floats));
      kernel.exports.apply_jitter_batch(chunk, jx, jy);
      outMatrices.set(dst.subarray(0, floats), base * 16);
    }
    return outMatrices;
  }
  for (let i = 0; i < n; i++) {
    const mOff = i * 16;
    applyJitterTs(
      srcMatrices.subarray(mOff, mOff + 16),
      jx,
      jy,
      outMatrices.subarray(mOff, mOff + 16),
    );
  }
  return outMatrices;
}

/**
 * Batch {@link buildPrevViewProj}: reprojects `count` packed previous matrices using `5`-float64
 * arg tuples `[dx, dy, dz, ringRadiusM, curH]` in `deltasAndRings`. Safe when `outMatrices === srcMatrices`.
 */
export function buildPrevViewProjBatch(
  srcMatrices: Float64Array,
  deltasAndRings: Float64Array,
  outMatrices: Float64Array,
  count = Math.min(
    (srcMatrices.length / 16) | 0,
    (deltasAndRings.length / 5) | 0,
    (outMatrices.length / 16) | 0,
  ),
): Float64Array {
  const n = Math.max(0, count | 0);
  const kernel = getCameraKernel();
  if (kernel !== null && n > 0) {
    const src = kernel.batchSrcF64;
    const args = kernel.batchArgsF64;
    const dst = kernel.batchDstF64;
    for (let base = 0; base < n; base += MAX_BATCH_MAT4) {
      const chunk = Math.min(MAX_BATCH_MAT4, n - base);
      const mFloats = chunk * 16;
      const aFloats = chunk * 5;
      src.set(srcMatrices.subarray(base * 16, base * 16 + mFloats));
      args.set(deltasAndRings.subarray(base * 5, base * 5 + aFloats));
      kernel.exports.build_prev_view_proj_batch(chunk);
      outMatrices.set(dst.subarray(0, mFloats), base * 16);
      for (let i = 0; i < chunk; i++) {
        const idx = base + i;
        const aOff = idx * 5;
        const dx = deltasAndRings[aOff] ?? 0;
        const ringRadiusM = deltasAndRings[aOff + 3] ?? Number.POSITIVE_INFINITY;
        if (!isWithinPrevViewProjFastRange(dx, ringRadiusM)) {
          const mOff = idx * 16;
          buildPrevViewProjTs(
            srcMatrices.subarray(mOff, mOff + 16),
            dx,
            deltasAndRings[aOff + 1] ?? 0,
            deltasAndRings[aOff + 2] ?? 0,
            outMatrices.subarray(mOff, mOff + 16),
            ringRadiusM,
            deltasAndRings[aOff + 4] ?? 0,
          );
        }
      }
    }
    return outMatrices;
  }
  for (let i = 0; i < n; i++) {
    const mOff = i * 16;
    const aOff = i * 5;
    buildPrevViewProjTs(
      srcMatrices.subarray(mOff, mOff + 16),
      deltasAndRings[aOff] ?? 0,
      deltasAndRings[aOff + 1] ?? 0,
      deltasAndRings[aOff + 2] ?? 0,
      outMatrices.subarray(mOff, mOff + 16),
      deltasAndRings[aOff + 3] ?? Number.POSITIVE_INFINITY,
      deltasAndRings[aOff + 4] ?? 0,
    );
  }
  return outMatrices;
}
