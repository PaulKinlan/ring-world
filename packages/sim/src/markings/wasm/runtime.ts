// Synchronous WAT/WASM runtime bridge & pure-TS fallback for `@arcward/sim` world markings
// surface frame solver & ring-seam normalization (`packages/sim/src/markings`).
//
// `markings-kernel.wasm` is <= 4,096 B with zero external imports and static 1-page (64 KiB)
// linear memory so `new WebAssembly.Module(bytes)` compiles synchronously in browsers, workers,
// and Node, while degrading cleanly to pure TS when WebAssembly is unavailable.
import { normalisePos } from '@arcward/core';
import { MARKINGS_KERNEL_WASM_B64 } from './bytes.ts';

export const MARKINGS_WASM_MAX_BATCH = 512;
export const MARKINGS_WASM_MAX_TRIG_ARG = 1e9;

export interface MarkingsKernelExports {
  readonly mem: WebAssembly.Memory;
  prepareSurfaceHit(ts0: number, s: number, u: number, h: number, C: number): number;
  solveSurfaceFrame(
    gx: number,
    gy: number,
    gz: number,
    yaw: number,
    pitch: number,
    rollRad: number,
  ): number;
  solveSurfaceFrameBatch(count: number): number;
  normalisePosBatch(count: number, C: number): number;
}

export interface MarkingsWasmRuntime {
  readonly byteLength: number;
  readonly exports: MarkingsKernelExports;
  /** `stF64[0..12]`: pos(0..3), normal(4..6), tangent(7..9), probe(10..12). */
  readonly stF64: Float64Array;
  readonly bGx: Float64Array;
  readonly bGy: Float64Array;
  readonly bGz: Float64Array;
  readonly bYaw: Float64Array;
  readonly bPitch: Float64Array;
  readonly bRoll: Float64Array;
  readonly bNx: Float64Array;
  readonly bNy: Float64Array;
  readonly bNz: Float64Array;
  readonly bTx: Float64Array;
  readonly bTy: Float64Array;
  readonly bTz: Float64Array;
  readonly bTs0: Float64Array;
  readonly bS: Float64Array;
  readonly bCeiling: Uint8Array;
}

export interface SurfaceFrameBatchInput {
  readonly count: number;
  readonly gx: Float64Array;
  readonly gy: Float64Array;
  readonly gz: Float64Array;
  readonly yaw: Float64Array;
  readonly pitch: Float64Array;
  readonly roll: Float64Array;
}

export interface SurfaceFrameBatchOutput {
  readonly nx: Float64Array;
  readonly ny: Float64Array;
  readonly nz: Float64Array;
  readonly tx: Float64Array;
  readonly ty: Float64Array;
  readonly tz: Float64Array;
  readonly ceiling: Uint8Array;
}

const B64_LUT = /* @__PURE__ */ (() => {
  const lut = new Int16Array(128).fill(-1);
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < chars.length; i++) {
    lut[chars.charCodeAt(i)] = i;
  }
  return lut;
})();

/** Pure-JS `atob`-free base64 decoder safe in workers, Node, and DOM-less runtimes. */
export function decodeMarkingsWasmB64(b64: string): Uint8Array<ArrayBuffer> {
  const clean = b64.replace(/=+$/u, '');
  const bytes = new Uint8Array(new ArrayBuffer((clean.length * 3) >> 2));
  let p = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const a = B64_LUT[clean.charCodeAt(i)] ?? 0;
    const b = B64_LUT[clean.charCodeAt(i + 1)] ?? 0;
    const c = i + 2 < clean.length ? (B64_LUT[clean.charCodeAt(i + 2)] ?? 0) : 0;
    const d = i + 3 < clean.length ? (B64_LUT[clean.charCodeAt(i + 3)] ?? 0) : 0;
    const v = (a << 18) | (b << 12) | (c << 6) | d;
    bytes[p++] = (v >>> 16) & 0xff;
    if (i + 2 < clean.length) bytes[p++] = (v >>> 8) & 0xff;
    if (i + 3 < clean.length) bytes[p++] = v & 0xff;
  }
  return bytes;
}

let cachedRuntime: MarkingsWasmRuntime | null | undefined;
let forceTsFallback = false;

export function setForceMarkingsTsFallback(fallback: boolean): void {
  forceTsFallback = Boolean(fallback);
}

export function isMarkingsWasmActive(): boolean {
  return getMarkingsWasmRuntime() !== null;
}

export function getMarkingsWasmRuntime(): MarkingsWasmRuntime | null {
  if (forceTsFallback) return null;
  if (cachedRuntime !== undefined) return cachedRuntime;
  if (
    typeof WebAssembly !== 'object' ||
    WebAssembly === null ||
    typeof WebAssembly.Module !== 'function'
  ) {
    cachedRuntime = null;
    return null;
  }
  try {
    const bytes = decodeMarkingsWasmB64(MARKINGS_KERNEL_WASM_B64);
    const mod = new WebAssembly.Module(bytes);
    const inst = new WebAssembly.Instance(mod);
    const exports = inst.exports as unknown as MarkingsKernelExports;
    const buf = exports.mem.buffer;
    cachedRuntime = {
      byteLength: bytes.byteLength,
      exports,
      stF64: new Float64Array(buf, 0, 13),
      bGx: new Float64Array(buf, 512, MARKINGS_WASM_MAX_BATCH),
      bGy: new Float64Array(buf, 4608, MARKINGS_WASM_MAX_BATCH),
      bGz: new Float64Array(buf, 8704, MARKINGS_WASM_MAX_BATCH),
      bYaw: new Float64Array(buf, 12800, MARKINGS_WASM_MAX_BATCH),
      bPitch: new Float64Array(buf, 16896, MARKINGS_WASM_MAX_BATCH),
      bRoll: new Float64Array(buf, 20992, MARKINGS_WASM_MAX_BATCH),
      bNx: new Float64Array(buf, 25088, MARKINGS_WASM_MAX_BATCH),
      bNy: new Float64Array(buf, 29184, MARKINGS_WASM_MAX_BATCH),
      bNz: new Float64Array(buf, 33280, MARKINGS_WASM_MAX_BATCH),
      bTx: new Float64Array(buf, 37376, MARKINGS_WASM_MAX_BATCH),
      bTy: new Float64Array(buf, 41472, MARKINGS_WASM_MAX_BATCH),
      bTz: new Float64Array(buf, 45568, MARKINGS_WASM_MAX_BATCH),
      bTs0: new Float64Array(buf, 49664, MARKINGS_WASM_MAX_BATCH),
      bS: new Float64Array(buf, 53760, MARKINGS_WASM_MAX_BATCH),
      bCeiling: new Uint8Array(buf, 57856, MARKINGS_WASM_MAX_BATCH),
    };
    return cachedRuntime;
  } catch {
    cachedRuntime = null;
    return null;
  }
}

function norm3Scalar(
  x: number,
  y: number,
  z: number,
  fx: number,
  fy: number,
  fz: number,
  out: Float64Array,
  off: number,
): void {
  const maxAbs = Math.max(Math.abs(x), Math.abs(y), Math.abs(z));
  if (!Number.isFinite(maxAbs) || maxAbs <= 1e-12) {
    out[off] = fx;
    out[off + 1] = fy;
    out[off + 2] = fz;
    return;
  }
  const nx = x / maxAbs;
  const ny = y / maxAbs;
  const nz = z / maxAbs;
  const len = Math.sqrt(nx * nx + ny * ny + nz * nz);
  if (!Number.isFinite(len) || len <= 1e-12) {
    out[off] = fx;
    out[off + 1] = fy;
    out[off + 2] = fz;
    return;
  }
  out[off] = nx / len;
  out[off + 1] = ny / len;
  out[off + 2] = nz / len;
}

const tmpV3 = new Float64Array(6);

function solveFrameOneTs(
  gx: number,
  gy: number,
  gz: number,
  yaw: number,
  pitch: number,
  roll: number,
  out: SurfaceFrameBatchOutput,
  idx: number,
): void {
  const validAng = Number.isFinite(yaw) && Number.isFinite(pitch);
  const sinY = Math.sin(yaw);
  const cosY = Math.cos(yaw);
  const cp = validAng ? Math.cos(pitch) : 1;
  const rx = validAng ? cp * cosY : 1;
  const ry = validAng ? cp * sinY : 0;
  const rz = validAng ? Math.sin(pitch) : 0;
  norm3Scalar(-rx, -ry, -rz, 0, 0, 1, tmpV3, 0);
  norm3Scalar(-gx, -gy, -gz, tmpV3[0] as number, tmpV3[1] as number, tmpV3[2] as number, tmpV3, 3);
  let nx = tmpV3[3] as number;
  let ny = tmpV3[4] as number;
  let nz = tmpV3[5] as number;
  if (nx * rx + ny * ry + nz * rz > 0) {
    nx = -nx;
    ny = -ny;
    nz = -nz;
  }
  const refX = -sinY;
  const refY = cosY;
  const dot = refX * nx + refY * ny;
  let tx = refX - dot * nx;
  let ty = refY - dot * ny;
  let tz = -dot * nz;
  if (tx * tx + ty * ty + tz * tz <= 1e-8) {
    if (Math.abs(nx) < 0.9) {
      tx = 1 - nx * nx;
      ty = -nx * ny;
      tz = -nx * nz;
    } else {
      tx = -ny * nx;
      ty = 1 - ny * ny;
      tz = -ny * nz;
    }
  }
  norm3Scalar(tx, ty, tz, 1, 0, 0, tmpV3, 0);
  let btx = tmpV3[0] as number;
  let bty = tmpV3[1] as number;
  let btz = tmpV3[2] as number;
  const safeRoll = Number.isFinite(roll) ? roll : 0;
  if (Math.abs(safeRoll) > 1e-9) {
    const bx = ny * btz - nz * bty;
    const by = nz * btx - nx * btz;
    const bz = nx * bty - ny * btx;
    const c = Math.cos(safeRoll);
    const s = Math.sin(safeRoll);
    norm3Scalar(btx * c + bx * s, bty * c + by * s, btz * c + bz * s, btx, bty, btz, tmpV3, 3);
    btx = tmpV3[3] as number;
    bty = tmpV3[4] as number;
    btz = tmpV3[5] as number;
  }
  out.nx[idx] = nx;
  out.ny[idx] = ny;
  out.nz[idx] = nz;
  out.tx[idx] = btx;
  out.ty[idx] = bty;
  out.tz[idx] = btz;
  out.ceiling[idx] = nz < -0.35 ? 1 : 0;
}

/** Pure-TS reference for batched surface frame solving. */
export function solveSurfaceFrameBatchTs(
  input: SurfaceFrameBatchInput,
  out: SurfaceFrameBatchOutput,
): number {
  const count = Math.max(0, input.count | 0);
  for (let i = 0; i < count; i++) {
    solveFrameOneTs(
      input.gx[i] ?? 0,
      input.gy[i] ?? 0,
      input.gz[i] ?? 0,
      input.yaw[i] ?? 0,
      input.pitch[i] ?? 0,
      input.roll[i] ?? 0,
      out,
      i,
    );
  }
  return count;
}

/**
 * Chunked (`<= 512`) WAT/WASM surface normal & orthonormal tangent batch solver,
 * automatically falling back to pure TS when WASM is unavailable or any angle exceeds `1e9`.
 */
export function solveSurfaceFrameBatch(
  input: SurfaceFrameBatchInput,
  out: SurfaceFrameBatchOutput,
): number {
  const count = Math.max(0, input.count | 0);
  if (count === 0) return 0;
  const rt = getMarkingsWasmRuntime();
  if (!rt) return solveSurfaceFrameBatchTs(input, out);

  for (let offset = 0; offset < count; offset += MARKINGS_WASM_MAX_BATCH) {
    const len = Math.min(MARKINGS_WASM_MAX_BATCH, count - offset);
    let needsFallback = false;
    for (let i = 0; i < len; i++) {
      const idx = offset + i;
      const yaw = input.yaw[idx] ?? 0;
      const pitch = input.pitch[idx] ?? 0;
      const roll = input.roll[idx] ?? 0;
      if (
        (Number.isFinite(yaw) && Math.abs(yaw) >= MARKINGS_WASM_MAX_TRIG_ARG) ||
        (Number.isFinite(pitch) && Math.abs(pitch) >= MARKINGS_WASM_MAX_TRIG_ARG) ||
        (Number.isFinite(roll) && Math.abs(roll) >= MARKINGS_WASM_MAX_TRIG_ARG)
      ) {
        needsFallback = true;
        break;
      }
    }
    if (needsFallback) {
      for (let i = 0; i < len; i++) {
        const idx = offset + i;
        solveFrameOneTs(
          input.gx[idx] ?? 0,
          input.gy[idx] ?? 0,
          input.gz[idx] ?? 0,
          input.yaw[idx] ?? 0,
          input.pitch[idx] ?? 0,
          input.roll[idx] ?? 0,
          out,
          idx,
        );
      }
      continue;
    }
    const end = offset + len;
    if (offset === 0 && len === input.gx.length) {
      rt.bGx.set(input.gx);
      rt.bGy.set(input.gy);
      rt.bGz.set(input.gz);
      rt.bYaw.set(input.yaw);
      rt.bPitch.set(input.pitch);
      rt.bRoll.set(input.roll);
    } else {
      rt.bGx.set(input.gx.subarray(offset, end));
      rt.bGy.set(input.gy.subarray(offset, end));
      rt.bGz.set(input.gz.subarray(offset, end));
      rt.bYaw.set(input.yaw.subarray(offset, end));
      rt.bPitch.set(input.pitch.subarray(offset, end));
      rt.bRoll.set(input.roll.subarray(offset, end));
    }
    rt.exports.solveSurfaceFrameBatch(len);
    if (offset === 0 && len === out.nx.length && len === MARKINGS_WASM_MAX_BATCH) {
      out.nx.set(rt.bNx);
      out.ny.set(rt.bNy);
      out.nz.set(rt.bNz);
      out.tx.set(rt.bTx);
      out.ty.set(rt.bTy);
      out.tz.set(rt.bTz);
      out.ceiling.set(rt.bCeiling);
    } else {
      out.nx.set(rt.bNx.subarray(0, len), offset);
      out.ny.set(rt.bNy.subarray(0, len), offset);
      out.nz.set(rt.bNz.subarray(0, len), offset);
      out.tx.set(rt.bTx.subarray(0, len), offset);
      out.ty.set(rt.bTy.subarray(0, len), offset);
      out.tz.set(rt.bTz.subarray(0, len), offset);
      out.ceiling.set(rt.bCeiling.subarray(0, len), offset);
    }
  }
  return count;
}

/** Pure-TS reference for batched ring-seam position normalization. */
export function normalisePosBatchTs(
  ts0: Float64Array,
  s: Float64Array,
  count: number,
  circumferenceM: number,
): number {
  const n = Math.max(0, count | 0);
  if (n === 0 || !Number.isFinite(circumferenceM) || circumferenceM <= 0) return 0;
  for (let i = 0; i < n; i++) {
    const p = normalisePos({ ts0: ts0[i] ?? 0, s: s[i] ?? 0, u: 0, h: 0 }, circumferenceM);
    ts0[i] = p.ts0;
    s[i] = p.s;
  }
  return n;
}

/** Chunked (`<= 512`) WAT/WASM ring-seam position normalizer with pure-TS fallback. */
export function normalisePosBatch(
  ts0: Float64Array,
  s: Float64Array,
  count: number,
  circumferenceM: number,
): number {
  const n = Math.max(0, count | 0);
  if (n === 0 || !Number.isFinite(circumferenceM) || circumferenceM <= 0) return 0;
  const rt = getMarkingsWasmRuntime();
  if (!rt) return normalisePosBatchTs(ts0, s, n, circumferenceM);

  for (let offset = 0; offset < n; offset += MARKINGS_WASM_MAX_BATCH) {
    const len = Math.min(MARKINGS_WASM_MAX_BATCH, n - offset);
    const end = offset + len;
    if (offset === 0 && len === ts0.length) {
      rt.bTs0.set(ts0);
      rt.bS.set(s);
    } else {
      rt.bTs0.set(ts0.subarray(offset, end));
      rt.bS.set(s.subarray(offset, end));
    }
    rt.exports.normalisePosBatch(len, circumferenceM);
    if (offset === 0 && len === ts0.length && len === MARKINGS_WASM_MAX_BATCH) {
      ts0.set(rt.bTs0);
      s.set(rt.bS);
    } else {
      ts0.set(rt.bTs0.subarray(0, len), offset);
      s.set(rt.bS.subarray(0, len), offset);
    }
  }
  return n;
}
