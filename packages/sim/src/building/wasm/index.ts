// Zero-import WAT/WASM runtime and pure-TS helper hooks for sim/building shelter evaluation.
import { BUILDING_PART_SPECS, isValidBuildingPartKind } from '../catalog.ts';
import {
  BUILDING_SHELTER_RADIUS_M,
  type BuildingPartInstanceBuffer,
  type BuildingPartRecord,
  type BuildingShelterEvaluation,
} from '../types.ts';
import { BUILDING_KERNEL_WASM_B64 } from './bytes.ts';

export const BUILDING_WASM_MAX_PARTS = 1024;
const MAX_SAFE_RING_COORD = 1e15;

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_LUT = new Int16Array(128).fill(-1);
for (let i = 0; i < B64_ALPHABET.length; i++) {
  B64_LUT[B64_ALPHABET.charCodeAt(i)] = i;
}

function decodeBase64(b64: string): Uint8Array {
  let validLen = b64.length;
  while (validLen > 0 && b64.charCodeAt(validLen - 1) === 61) validLen--;
  const out = new Uint8Array((validLen * 3) >> 2);
  let outIdx = 0;
  let acc = 0;
  let bits = 0;
  for (let i = 0; i < validLen; i++) {
    const code = b64.charCodeAt(i);
    if (code >= 128) continue;
    const val = B64_LUT[code] ?? -1;
    if (val < 0) continue;
    acc = (acc << 6) | val;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[outIdx++] = (acc >> bits) & 0xff;
    }
  }
  return outIdx === out.length ? out : out.subarray(0, outIdx);
}

export interface BuildingKernelExports {
  readonly mem: WebAssembly.Memory;
  deltaPosS(aTs0: number, aS: number, bTs0: number, bS: number, C: number): number;
  evaluateShelter(count: number, C: number, rMaxSq: number): number;
}

export interface BuildingWasmRuntime {
  readonly byteLength: number;
  readonly exports: BuildingKernelExports;
  readonly ts0: Float64Array;
  readonly s: Float64Array;
  readonly u: Float64Array;
  readonly h: Float64Array;
  readonly kindFlags: Int32Array;
  readonly outEnclosed: Uint8Array;
  readonly outResult: Int32Array;
}

let cachedRuntime: BuildingWasmRuntime | null | undefined;
let forceTsFallback = false;

function initRuntime(): BuildingWasmRuntime | null {
  if (typeof WebAssembly === 'undefined' || typeof WebAssembly.Module !== 'function') {
    return null;
  }
  try {
    const bytes = decodeBase64(BUILDING_KERNEL_WASM_B64);
    if (bytes.byteLength === 0) return null;
    const mod = new WebAssembly.Module(bytes as BufferSource);
    const inst = new WebAssembly.Instance(mod, {});
    const exports = inst.exports as unknown as BuildingKernelExports;
    const buf = exports.mem.buffer;
    return {
      byteLength: bytes.byteLength,
      exports,
      ts0: new Float64Array(buf, 0, BUILDING_WASM_MAX_PARTS),
      s: new Float64Array(buf, 8192, BUILDING_WASM_MAX_PARTS),
      u: new Float64Array(buf, 16384, BUILDING_WASM_MAX_PARTS),
      h: new Float64Array(buf, 24576, BUILDING_WASM_MAX_PARTS),
      kindFlags: new Int32Array(buf, 32768, BUILDING_WASM_MAX_PARTS),
      outEnclosed: new Uint8Array(buf, 36864, BUILDING_WASM_MAX_PARTS),
      outResult: new Int32Array(buf, 37888, 8),
    };
  } catch {
    return null;
  }
}

export function setForceBuildingTsFallback(disabled: boolean): void {
  forceTsFallback = disabled;
}

export function isBuildingWasmActive(): boolean {
  return getBuildingWasmRuntime() !== null;
}

export function getBuildingWasmRuntime(): BuildingWasmRuntime | null {
  if (forceTsFallback) return null;
  if (cachedRuntime === undefined) {
    cachedRuntime = initRuntime();
  }
  return cachedRuntime;
}

function isPosFinite(
  pos: { ts0: number; s: number; u: number; h: number } | null | undefined,
): boolean {
  return (
    !!pos &&
    typeof pos === 'object' &&
    typeof pos.ts0 === 'number' &&
    Number.isFinite(pos.ts0) &&
    Math.abs(pos.ts0) <= MAX_SAFE_RING_COORD &&
    typeof pos.s === 'number' &&
    Number.isFinite(pos.s) &&
    Math.abs(pos.s) <= MAX_SAFE_RING_COORD &&
    typeof pos.u === 'number' &&
    Number.isFinite(pos.u) &&
    Math.abs(pos.u) <= MAX_SAFE_RING_COORD &&
    typeof pos.h === 'number' &&
    Number.isFinite(pos.h) &&
    Math.abs(pos.h) <= MAX_SAFE_RING_COORD
  );
}

/**
 * Evaluates enclosed-shelter state inside WAT/WASM when active and `parts.length <= 1024`.
 * Returns `false` if TS fallback should handle it (e.g. WASM disabled or `count > 1024`).
 */
export function evaluateEnclosedShelterWasm(
  parts: readonly BuildingPartRecord[],
  circumferenceM: number,
  buf: BuildingPartInstanceBuffer | null,
  out: BuildingShelterEvaluation,
): boolean {
  const count = parts.length;
  if (
    count <= 0 ||
    count > BUILDING_WASM_MAX_PARTS ||
    !Number.isFinite(circumferenceM) ||
    circumferenceM <= 0
  ) {
    return false;
  }
  const rt = getBuildingWasmRuntime();
  if (!rt) return false;

  const rMaxSq = BUILDING_SHELTER_RADIUS_M * BUILDING_SHELTER_RADIUS_M;
  for (let i = 0; i < count; i++) {
    const p = parts[i];
    if (buf && i < buf.capacity) buf.enclosed[i] = 0;
    if (!p) {
      rt.kindFlags[i] = -1;
      continue;
    }
    p.enclosed = false;
    if (!isPosFinite(p.pos)) {
      rt.kindFlags[i] = -1;
      continue;
    }
    rt.ts0[i] = p.pos.ts0;
    rt.s[i] = p.pos.s;
    rt.u[i] = p.pos.u;
    rt.h[i] = p.pos.h;
    rt.kindFlags[i] = isValidBuildingPartKind(p.kind) ? BUILDING_PART_SPECS[p.kind].kindId : 5;
  }

  const sheltered = rt.exports.evaluateShelter(count, circumferenceM, rMaxSq) !== 0;
  out.sheltered = sheltered;
  out.radiusM = BUILDING_SHELTER_RADIUS_M;
  out.wallCount = rt.outResult[2] ?? 0;
  out.roofCount = rt.outResult[3] ?? 0;

  if (!sheltered) {
    out.shelterCenter = null;
    return true;
  }

  const winIdx = rt.outResult[1] ?? -1;
  const anchor = winIdx >= 0 ? parts[winIdx] : undefined;
  out.shelterCenter = anchor
    ? {
        ts0: anchor.pos.ts0,
        s: anchor.pos.s,
        u: anchor.pos.u,
        h: anchor.pos.h,
      }
    : null;

  for (let i = 0; i < count; i++) {
    const p = parts[i];
    if (!p) continue;
    const inside = (rt.outEnclosed[i] ?? 0) !== 0;
    p.enclosed = inside;
    if (buf && i < buf.capacity) buf.enclosed[i] = inside ? 1 : 0;
  }
  return true;
}
