// Zero-import synchronous WASM kernel wrapper for `render/waterfalls` mist packers
// (`packages/render/src/waterfalls/mist.ts`). Falls back cleanly to pure TS on runtimes
// without synchronous `WebAssembly.Module` compilation (`workerd`).
import type { VisibleWaterfall } from './cull.ts';
import { MIST_KERNEL_WASM_B64 } from './wasm/bytes.ts';

const MIST_BILLBOARD_FLOATS = 12;

const OFF_VIS_IN = 0x00000;
const OFF_STATE = 0x03000;
const OFF_OUT = 0x04000;
const VIS_F64_STRIDE = 12; // 96 bytes
const VIS_I32_STRIDE = 24; // 96 bytes
const MAX_BATCH_VIS = 128;
const MAX_BATCH_BILLBOARDS = 4096;

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  if (typeof atob === 'function') {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  const tbl = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const clean = b64.replace(/=+$/, '');
  const out = new Uint8Array((clean.length * 3) >> 2);
  let p = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const a = tbl.indexOf(clean[i] ?? 'A');
    const b = tbl.indexOf(clean[i + 1] ?? 'A');
    const c = i + 2 < clean.length ? tbl.indexOf(clean[i + 2] ?? 'A') : 0;
    const d = i + 3 < clean.length ? tbl.indexOf(clean[i + 3] ?? 'A') : 0;
    out[p++] = (a << 2) | (b >> 4);
    if (i + 2 < clean.length) out[p++] = ((b & 15) << 4) | (c >> 2);
    if (i + 3 < clean.length) out[p++] = ((c & 3) << 6) | d;
  }
  return out;
}

/** Decoded bytes of the zero-import waterfalls mist WASM kernel. */
export function getWaterfallsMistWasmBytes(): Uint8Array<ArrayBuffer> {
  return decodeBase64(MIST_KERNEL_WASM_B64);
}

interface MistWasmExports {
  mem: WebAssembly.Memory;
  bakeMistBillboards(
    visCount: number,
    startVis: number,
    startPuff: number,
    camH: number,
    radiusM: number,
    timeS: number,
    windS: number,
    windU: number,
    batchCap: number,
  ): number;
}

interface MistWasmKernel {
  readonly exports: MistWasmExports;
  readonly visF64: Float64Array;
  readonly visI32: Int32Array;
  readonly stateI32: Int32Array;
  readonly outF32: Float32Array;
}

function initMistWasmKernel(): MistWasmKernel | null {
  try {
    const wasmBytes = getWaterfallsMistWasmBytes();
    const mod = new WebAssembly.Module(wasmBytes);
    const inst = new WebAssembly.Instance(mod);
    const exports = inst.exports as Partial<MistWasmExports>;
    if (!exports.mem || typeof exports.bakeMistBillboards !== 'function') {
      return null;
    }

    const buf = exports.mem.buffer;
    return {
      exports: exports as MistWasmExports,
      visF64: new Float64Array(buf, OFF_VIS_IN, MAX_BATCH_VIS * VIS_F64_STRIDE),
      visI32: new Int32Array(buf, OFF_VIS_IN, MAX_BATCH_VIS * VIS_I32_STRIDE),
      stateI32: new Int32Array(buf, OFF_STATE, 3),
      outF32: new Float32Array(buf, OFF_OUT),
    };
  } catch {
    return null;
  }
}

let cachedKernel: MistWasmKernel | null | undefined;

function getMistWasmKernel(): MistWasmKernel | null {
  if (cachedKernel === undefined) {
    cachedKernel = initMistWasmKernel();
  }
  return cachedKernel;
}

/** Clears the cached synchronous WASM instance so runtime fallback can be exercised in tests. */
export function resetWaterfallsMistWasmCacheForTests(): void {
  cachedKernel = undefined;
}

function writeVisibleSlot(
  kernel: MistWasmKernel,
  slot: number,
  v: VisibleWaterfall,
  effWeight: number,
  lipHashBase: number,
): void {
  const f = v.feature;
  const fBase = slot * VIS_F64_STRIDE;
  const iBase = slot * VIS_I32_STRIDE;
  kernel.visF64[fBase] = v.lipMinusCamS;
  kernel.visF64[fBase + 1] = v.lipMinusCamU;
  kernel.visF64[fBase + 2] = f.lipH;
  kernel.visF64[fBase + 3] = f.dropM;
  kernel.visF64[fBase + 4] = f.widthM;
  kernel.visF64[fBase + 5] = f.chuteRunM;
  kernel.visF64[fBase + 6] = f.flowDirS;
  kernel.visF64[fBase + 7] = f.flowDirU;
  kernel.visF64[fBase + 8] = v.distanceM;
  kernel.visF64[fBase + 9] = effWeight;
  kernel.visI32[iBase + 20] = lipHashBase;
  kernel.visI32[iBase + 21] = f.kind === 'rimCascade' ? 1 : 0;
}

/**
 * Packs instanced soft mist billboards into `out` via the synchronous zero-import WASM kernel.
 * Returns `null` when synchronous WASM instantiation is unavailable (`workerd` fallback).
 */
export function tryFillMistBillboardsWasm(
  visible: readonly VisibleWaterfall[],
  camH: number,
  radiusM: number,
  timeS: number,
  windS: number,
  windU: number,
  maxBillboards: number,
  out: Float32Array,
): number | null {
  if (!Array.isArray(visible) || !(out instanceof Float32Array)) return 0;
  const kernel = getMistWasmKernel();
  if (!kernel) return null;

  const cap = Number.isFinite(maxBillboards)
    ? Math.min(Math.floor(maxBillboards), Math.floor(out.length / MIST_BILLBOARD_FLOATS))
    : 0;
  if (
    cap <= 0 ||
    !Number.isFinite(camH) ||
    !Number.isFinite(radiusM) ||
    !(radiusM > 0) ||
    !Number.isFinite(timeS)
  ) {
    return 0;
  }

  const safeWindS = Number.isFinite(windS) ? windS : 0;
  const safeWindU = Number.isFinite(windU) ? windU : 0;
  let totalWritten = 0;
  let idx = 0;

  while (idx < visible.length && totalWritten < cap) {
    let slotCount = 0;
    while (idx < visible.length && slotCount < MAX_BATCH_VIS) {
      const v = visible[idx++];
      if (!v || typeof v !== 'object' || !v.feature || typeof v.feature !== 'object') continue;
      const f = v.feature;
      if (f.kind === 'dryCascade' || !(f.dischargeM3s > 0)) continue;
      if (
        !Number.isFinite(v.lipMinusCamS) ||
        !Number.isFinite(v.lipMinusCamU) ||
        !Number.isFinite(f.lipH) ||
        !Number.isFinite(f.dropM) ||
        !Number.isFinite(f.widthM) ||
        !Number.isFinite(f.chuteRunM) ||
        !Number.isFinite(f.flowDirS) ||
        !Number.isFinite(f.flowDirU)
      ) {
        continue;
      }
      const billboardWeight = v.mistMode === 'volume' ? 1 - v.volumeWeight : 1;
      const effWeight = v.opacityScale * billboardWeight;
      if (!Number.isFinite(effWeight) || effWeight <= 0.005) continue;
      const lipHashBase = Math.abs(Math.round(f.ts0 * 31 + f.s * 7 + f.u * 3)) & 0xffff;
      writeVisibleSlot(kernel, slotCount++, v, effWeight, lipHashBase);
    }

    if (slotCount === 0) break;

    let startVis = 0;
    let startPuff = 0;
    while (startVis < slotCount && totalWritten < cap) {
      const batchCap = Math.min(MAX_BATCH_BILLBOARDS, cap - totalWritten);
      let produced: number;
      try {
        produced = kernel.exports.bakeMistBillboards(
          slotCount,
          startVis,
          startPuff,
          camH,
          radiusM,
          timeS,
          safeWindS,
          safeWindU,
          batchCap,
        );
      } catch {
        return null;
      }
      if (produced > 0 && produced <= batchCap) {
        out.set(
          kernel.outF32.subarray(0, produced * MIST_BILLBOARD_FLOATS),
          totalWritten * MIST_BILLBOARD_FLOATS,
        );
        totalWritten += produced;
      }
      startVis = kernel.stateI32[1] ?? slotCount;
      startPuff = kernel.stateI32[2] ?? 0;
    }
  }

  return totalWritten;
}
