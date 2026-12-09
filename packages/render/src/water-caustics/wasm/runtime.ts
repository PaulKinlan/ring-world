// Lazy synchronous WebAssembly runtime for @arcward/render `water-caustics`
// shallow-seabed scan, Option B window exclusion, insertion sort, and instance packing (#736).
//
// `caustics-kernel.wasm` is <= 4,096 bytes with static 1-page (65,536 B, zero `memory.grow`)
// linear memory and zero WASM imports so `new WebAssembly.Module` and `new WebAssembly.Instance`
// run synchronously on main threads, Web Workers, and Node without async APIs.
import { type RingSpec, TILE_BASE_M } from '@arcward/core';
import type { WaterCausticsHeightSampler, WaterCausticsScratch } from '../placement.ts';
import { WATER_CAUSTICS_KERNEL_WASM_B64 } from './bytes.ts';

export const WATER_CAUSTICS_WASM_MAX_PATCHES = 128;
export const WATER_CAUSTICS_WASM_MAX_PAGES = 1;
const INSTANCE_FLOATS = 8;
const PATCH_RADIUS_M = 16.5;

// Memory offsets matching caustics-kernel.wat (1 static page = 65,536 bytes).
const OFF_CELL_S = 0;
const OFF_CELL_U = 2560;
const OFF_CELL_H = 5120;
const OFF_PATCH_DIST2 = 8192;
const OFF_PATCH_WORLD_S = 9216;
const OFF_PATCH_WORLD_U = 10240;
const OFF_PATCH_BED_H = 11264;
const OFF_PATCH_H = 12288;
const OFF_PATCH_RADIUS = 13312;
const OFF_PATCH_PHASE_S = 14336;
const OFF_PATCH_PHASE_U = 15360;
const OFF_PATCH_CLARITY = 16384;
const OFF_OUT_INSTANCES = 18432;

const B64_LUT = (() => {
  const lut = new Uint8Array(128).fill(255);
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < chars.length; i++) lut[chars.charCodeAt(i)] = i;
  return lut;
})();

/** Pure-JS `atob`-free base64 decoder safe across Node, browsers, and Cloudflare Workers. */
export function decodeWaterCausticsWasmBase64(b64: string): Uint8Array<ArrayBuffer> {
  let pad = 0;
  if (b64.endsWith('==')) pad = 2;
  else if (b64.endsWith('=')) pad = 1;
  const len = (b64.length >> 2) * 3 - pad;
  const out = new Uint8Array(new ArrayBuffer(Math.max(0, len)));
  let o = 0;
  for (let i = 0; i + 3 < b64.length; i += 4) {
    const a = B64_LUT[b64.charCodeAt(i) & 127] ?? 0;
    const b = B64_LUT[b64.charCodeAt(i + 1) & 127] ?? 0;
    const c = B64_LUT[b64.charCodeAt(i + 2) & 127] ?? 0;
    const d = B64_LUT[b64.charCodeAt(i + 3) & 127] ?? 0;
    const n = (a << 18) | (b << 12) | (c << 6) | d;
    if (o < len) out[o++] = (n >>> 16) & 0xff;
    if (o < len) out[o++] = (n >>> 8) & 0xff;
    if (o < len) out[o++] = n & 0xff;
  }
  return out;
}

export interface WaterCausticsKernelExports {
  readonly mem: WebAssembly.Memory;
  prepareCells(
    cellS: number,
    cellU: number,
    totalCellsS: number,
    circ: number,
    maxU: number,
    seedLo: number,
    pairs: number,
    marginNorm: number,
  ): number;
  buildPatches(candCount: number, camS: number, camU: number, circ: number): number;
  packInstances(patchCount: number, wrappedCamS: number, camU: number, circ: number): number;
}

export interface WaterCausticsWasmRuntime {
  readonly exports: WaterCausticsKernelExports;
  readonly cellS: Float64Array;
  readonly cellU: Float64Array;
  readonly cellH: Float64Array;
  readonly patchDist2: Float64Array;
  readonly patchWorldS: Float64Array;
  readonly patchWorldU: Float64Array;
  readonly patchBedH: Float64Array;
  readonly patchH: Float64Array;
  readonly patchRadius: Float64Array;
  readonly patchPhaseS: Float64Array;
  readonly patchPhaseU: Float64Array;
  readonly patchClarity: Float64Array;
  readonly outInstances: Float32Array;
  ownerScratch: WaterCausticsScratch | null;
}

let cachedBytes: Uint8Array<ArrayBuffer> | null = null;
let cachedModule: WebAssembly.Module | null = null;
let cachedRuntime: WaterCausticsWasmRuntime | null = null;
let wasmUnavailable = false;
let forceTsFallback = false;

/** Returns the raw compiled `caustics-kernel.wasm` bytes (<= 4,096 bytes). */
export function getWaterCausticsWasmBytes(): Uint8Array<ArrayBuffer> {
  if (cachedBytes === null) {
    cachedBytes = decodeWaterCausticsWasmBase64(WATER_CAUSTICS_KERNEL_WASM_B64);
  }
  return cachedBytes;
}

/** Compiles and caches the synchronous WebAssembly module, or returns null if unavailable. */
export function getWaterCausticsWasmModule(): WebAssembly.Module | null {
  if (forceTsFallback || wasmUnavailable || typeof WebAssembly === 'undefined') return null;
  if (cachedModule !== null) return cachedModule;
  try {
    cachedModule = new WebAssembly.Module(getWaterCausticsWasmBytes());
    return cachedModule;
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

/** Forces pure-TypeScript fallback (`true`) or restores default WASM dispatch (`false`). */
export function setWaterCausticsWasmDisabledForTest(disabled: boolean): void {
  forceTsFallback = disabled;
}

/** Resets cached WASM module and instance state (for tests verifying fallback & lazy init). */
export function resetWaterCausticsWasmForTest(): void {
  cachedBytes = null;
  cachedModule = null;
  cachedRuntime = null;
  wasmUnavailable = false;
}

/** Lazily constructs and caches the 1-page `WaterCausticsWasmRuntime`, or returns null. */
export function getWaterCausticsWasmRuntime(): WaterCausticsWasmRuntime | null {
  if (forceTsFallback || wasmUnavailable || typeof WebAssembly === 'undefined') return null;
  if (cachedRuntime !== null) return cachedRuntime;
  const mod = getWaterCausticsWasmModule();
  if (mod === null) return null;
  try {
    const inst = new WebAssembly.Instance(mod, {});
    const exports = inst.exports as unknown as WaterCausticsKernelExports;
    const buf = exports.mem.buffer;
    if (buf.byteLength > WATER_CAUSTICS_WASM_MAX_PAGES * 65_536) {
      wasmUnavailable = true;
      return null;
    }
    cachedRuntime = {
      exports,
      cellS: new Float64Array(buf, OFF_CELL_S, 320),
      cellU: new Float64Array(buf, OFF_CELL_U, 320),
      cellH: new Float64Array(buf, OFF_CELL_H, 320),
      patchDist2: new Float64Array(buf, OFF_PATCH_DIST2, WATER_CAUSTICS_WASM_MAX_PATCHES),
      patchWorldS: new Float64Array(buf, OFF_PATCH_WORLD_S, WATER_CAUSTICS_WASM_MAX_PATCHES),
      patchWorldU: new Float64Array(buf, OFF_PATCH_WORLD_U, WATER_CAUSTICS_WASM_MAX_PATCHES),
      patchBedH: new Float64Array(buf, OFF_PATCH_BED_H, WATER_CAUSTICS_WASM_MAX_PATCHES),
      patchH: new Float64Array(buf, OFF_PATCH_H, WATER_CAUSTICS_WASM_MAX_PATCHES),
      patchRadius: new Float64Array(buf, OFF_PATCH_RADIUS, WATER_CAUSTICS_WASM_MAX_PATCHES),
      patchPhaseS: new Float64Array(buf, OFF_PATCH_PHASE_S, WATER_CAUSTICS_WASM_MAX_PATCHES),
      patchPhaseU: new Float64Array(buf, OFF_PATCH_PHASE_U, WATER_CAUSTICS_WASM_MAX_PATCHES),
      patchClarity: new Float64Array(buf, OFF_PATCH_CLARITY, WATER_CAUSTICS_WASM_MAX_PATCHES),
      outInstances: new Float32Array(
        buf,
        OFF_OUT_INSTANCES,
        WATER_CAUSTICS_WASM_MAX_PATCHES * INSTANCE_FLOATS,
      ),
      ownerScratch: null,
    };
    return cachedRuntime;
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

function copyPatchesFromScratch(rt: WaterCausticsWasmRuntime, scratch: WaterCausticsScratch): void {
  const n = Math.min(scratch.patchCount, WATER_CAUSTICS_WASM_MAX_PATCHES);
  rt.patchDist2.set(scratch.patchDist2.subarray(0, n));
  for (let i = 0; i < n; i++) {
    const p = scratch.patches[i];
    if (!p) continue;
    rt.patchWorldS[i] = p.worldS;
    rt.patchWorldU[i] = p.worldU;
    rt.patchBedH[i] = p.bedH;
    rt.patchH[i] = p.patchH;
    rt.patchRadius[i] = p.radiusM;
    rt.patchPhaseS[i] = p.phaseS;
    rt.patchPhaseU[i] = p.phaseU;
    rt.patchClarity[i] = p.clarity;
  }
  rt.ownerScratch = scratch;
}

function copyPatchesToScratch(
  rt: WaterCausticsWasmRuntime,
  scratch: WaterCausticsScratch,
  count: number,
): void {
  scratch.patchDist2.set(rt.patchDist2.subarray(0, count));
  for (let i = 0; i < count; i++) {
    const slot = scratch.patches[i];
    if (!slot) continue;
    slot.worldS = rt.patchWorldS[i] ?? 0;
    slot.worldU = rt.patchWorldU[i] ?? 0;
    slot.bedH = rt.patchBedH[i] ?? -2;
    slot.patchH = rt.patchH[i] ?? -1.9;
    slot.radiusM = rt.patchRadius[i] ?? PATCH_RADIUS_M;
    slot.phaseS = rt.patchPhaseS[i] ?? 0;
    slot.phaseU = rt.patchPhaseU[i] ?? 0;
    slot.clarity = rt.patchClarity[i] ?? 1;
  }
  rt.ownerScratch = scratch;
}

/**
 * Runs cache-miss shallow seabed probing + insertion sort AND warm/cold instance packing in
 * WASM, returning `{ probes, visible }` or `null` so `packWaterCausticsInto` falls back cleanly.
 */
export function packWaterCausticsWasm(
  scratch: WaterCausticsScratch,
  ring: RingSpec,
  wrappedCamS: number,
  camU: number,
  cellS: number,
  cellU: number,
  bands: number,
  cacheHit: boolean,
  sampler: WaterCausticsHeightSampler,
): { readonly probes: number; readonly visible: number } | null {
  const circ = ring.circumferenceM;
  if (
    !Number.isFinite(circ) ||
    circ <= 0 ||
    !Number.isFinite(wrappedCamS) ||
    !Number.isFinite(camU) ||
    !Number.isFinite(ring.widthM) ||
    !Number.isSafeInteger(cellS) ||
    !Number.isSafeInteger(cellU) ||
    Math.abs(cellU) > 1e14
  ) {
    return null;
  }

  const totalCellsS = Math.max(1, Math.round(circ / 24));
  const marginNorm = bands > 0 ? PATCH_RADIUS_M / circ + 0.015 / (2 * bands) : 0;
  if (!Number.isSafeInteger(totalCellsS) || marginNorm >= 0.9) {
    return null;
  }

  const rt = getWaterCausticsWasmRuntime();
  if (rt === null) return null;

  let probes = 0;
  if (!cacheHit) {
    const halfW = ring.widthM * 0.5;
    const maxU = Math.max(0, halfW - PATCH_RADIUS_M);
    const seedLo = Number(BigInt.asUintN(32, ring.seed ?? 0n)) | 0;

    const candCount = rt.exports.prepareCells(
      cellS,
      cellU,
      totalCellsS,
      circ,
      maxU,
      seedLo,
      bands,
      marginNorm,
    );
    probes = candCount;

    for (let i = 0; i < candCount; i++) {
      const worldS = rt.cellS[i] ?? 0;
      const worldU = rt.cellU[i] ?? 0;
      const ts0 = Math.floor(worldS / TILE_BASE_M);
      const sOffset = worldS - ts0 * TILE_BASE_M;
      rt.cellH[i] = sampler(ring, ts0, sOffset, worldU);
    }

    const patchCount = rt.exports.buildPatches(candCount, wrappedCamS, camU, circ);
    copyPatchesToScratch(rt, scratch, patchCount);
    scratch.patchCount = patchCount;
    scratch.cachedRing = ring;
    scratch.cachedRingSeed = ring.seed ?? 0n;
    scratch.cachedRingCirc = circ;
    scratch.cachedRingBands = bands;
    scratch.cachedSampler = sampler;
    scratch.cachedCellS = cellS;
    scratch.cachedCellU = cellU;
    scratch.hasCache = true;
  } else if (rt.ownerScratch !== scratch) {
    copyPatchesFromScratch(rt, scratch);
  }

  const patchCount = scratch.patchCount;
  if (patchCount <= 0) {
    return { probes, visible: 0 };
  }

  const visible = rt.exports.packInstances(patchCount, wrappedCamS, camU, circ);
  if (visible > 0) {
    scratch.instances.set(rt.outInstances.subarray(0, visible * INSTANCE_FLOATS));
  }
  return { probes, visible };
}
