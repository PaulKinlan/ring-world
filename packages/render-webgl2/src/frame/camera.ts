// Standard-Z WebGL2 camera matrices matching `@arcward/render`'s local frame and handedness
// (x = +s along spin, y = +u across, z = +h up; clockwise front faces; NDC Z in [-1, 1]).
// All functions write into caller-owned arrays and allocate nothing.
import { WebGl2Budgets } from '../context/contract-mirror.ts';

/** Column-major 4x4 matrix (`index = col * 4 + row`), matching GLSL `mat4` layout. */
export type WebGl2Mat4 = Float64Array;

export function webgl2Mat4(): WebGl2Mat4 {
  return new Float64Array(16);
}

/**
 * Standard-Z WebGL2 view-projection for a camera at the local origin looking along
 * `(yaw, pitch)`. Maps `d = nearM` to NDC Z `-1` and `d = farM` to NDC Z `+1`, matching
 * `packages/render/src/frame/camera.ts` handedness (`yaw = 0` looks along `+s`, growing
 * `yaw` turns right toward `+u`, `pitch > 0` looks up toward `+h`, front faces wind CW).
 */
export function webgl2ViewProjection(
  yaw: number,
  pitch: number,
  fovY: number,
  aspect: number,
  nearM: number = WebGl2Budgets.nearM,
  farM: number = WebGl2Budgets.farM,
  out: WebGl2Mat4 = webgl2Mat4(),
): WebGl2Mat4 {
  const safeYaw = Number.isFinite(yaw) ? yaw : 0;
  const safePitch = Number.isFinite(pitch) ? pitch : 0;
  const safeFov =
    Number.isFinite(fovY) && fovY > 0 && fovY < Math.PI
      ? Math.min(Math.PI - 0.01, Math.max(0.01, fovY))
      : 1.2;
  const safeAspect = Number.isFinite(aspect) && aspect > 0 ? aspect : 1;
  const safeNear = Number.isFinite(nearM) && nearM > 0 ? nearM : WebGl2Budgets.nearM;
  const safeFar =
    Number.isFinite(farM) && farM > safeNear ? farM : Math.max(safeNear + 1, WebGl2Budgets.farM);

  const cy = Math.cos(safeYaw);
  const sy = Math.sin(safeYaw);
  const cp = Math.cos(safePitch);
  const sp = Math.sin(safePitch);

  const fx = cp * cy;
  const fy = cp * sy;
  const fz = sp;
  const rx = -sy;
  const ry = cy;
  const ux = -sp * cy;
  const uy = -sp * sy;
  const uz = cp;

  const f = 1 / Math.tan(safeFov / 2);
  const fa = f / safeAspect;
  const invRange = 1 / (safeFar - safeNear);
  const a = (safeFar + safeNear) * invRange;
  const b = -2 * safeFar * safeNear * invRange;

  // Column 0 (x = +s)
  out[0] = fa * rx;
  out[1] = f * ux;
  out[2] = a * fx;
  out[3] = fx;
  // Column 1 (y = +u)
  out[4] = fa * ry;
  out[5] = f * uy;
  out[6] = a * fy;
  out[7] = fy;
  // Column 2 (z = +h)
  out[8] = 0;
  out[9] = f * uz;
  out[10] = a * fz;
  out[11] = fz;
  // Column 3 (w)
  out[12] = 0;
  out[13] = 0;
  out[14] = b;
  out[15] = 0;
  return out;
}

/** General 4x4 matrix inverse. Returns false (leaving `out` unchanged) if `m` is singular. */
export function webgl2Invert(m: WebGl2Mat4, out: WebGl2Mat4): boolean {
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

/** Computes `out = m * (x, y, z, w)` in float64 without allocating. */
export function webgl2Transform(
  m: WebGl2Mat4,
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
