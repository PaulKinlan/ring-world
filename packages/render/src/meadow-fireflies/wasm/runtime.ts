// Lazy synchronous WebAssembly runtime for @arcward/render `meadow-fireflies`
// placement, Option B window-strip exclusion, and instance packing (Paul Request #13, Refs #736).
//
// `fireflies-kernel.wasm` is <= 4,096 bytes with static 1-page (65,536 B, zero `memory.grow`)
// linear memory and zero WASM imports so `new WebAssembly.Module` and `new WebAssembly.Instance`
// run synchronously on main threads, Web Workers, and Node without async APIs.
import type { RingSpec } from '@arcward/core';
import type { MeadowFirefliesScratch, MeadowHeightSampler } from '../placement.ts';
import { MEADOW_FIREFLIES_KERNEL_WASM_B64 } from './bytes.ts';

export const MEADOW_FIREFLIES_WASM_MAX_CAP = 256;
export const MEADOW_FIREFLIES_WASM_MAX_PAGES = 1;
const INSTANCE_FLOATS = 12;

// Memory offsets matching fireflies-kernel.wat (1 static page = 65,536 bytes).
const OFF_CELL_S = 0;
const OFF_CELL_U = 1024;
const OFF_ANCHOR_ABS_S = 4096;
const OFF_ANCHOR_U = 6144;
const OFF_ANCHOR_GROUND_H = 7168;
const OFF_ANCHOR_AGL = 8192;
const OFF_ANCHOR_DRIFT_R = 9216;
const OFF_ANCHOR_FREQ_HZ = 10240;
const OFF_ANCHOR_PHASE_RAD = 11264;
const OFF_ANCHOR_SIZE_M = 12288;
const OFF_ANCHOR_HUE_SEED = 13312;
const OFF_ANCHOR_KIND = 14336;
const OFF_OUT_INSTANCES = 16384;

const B64_LUT = (() => {
  const lut = new Uint8Array(128).fill(255);
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < chars.length; i++) lut[chars.charCodeAt(i)] = i;
  return lut;
})();

/** Pure-JS `atob`-free base64 decoder safe across Node, browsers, and Cloudflare Workers. */
export function decodeMeadowFirefliesWasmBase64(b64: string): Uint8Array<ArrayBuffer> {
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

export interface MeadowFirefliesKernelExports {
  readonly mem: WebAssembly.Memory;
  prepareCells(
    centerCellS: number,
    centerCellU: number,
    totalCellsS: number,
    cellStepS: number,
    halfW: number,
    C: number,
    bandPairs: number,
    margin: number,
  ): number;
  evalCellAnchors(
    cellIdx: number,
    count: number,
    cap: number,
    groundH: number,
    seedLo: number,
    seedHi: number,
    C: number,
    cellStepS: number,
    bandPairs: number,
    margin: number,
  ): number;
  packVisible(
    anchorCount: number,
    wrappedCamS: number,
    camU: number,
    C: number,
    halfC: number,
    fireflyGain: number,
    dayFloraGain: number,
    maxR2: number,
  ): number;
}

export interface MeadowFirefliesWasmRuntime {
  readonly exports: MeadowFirefliesKernelExports;
  readonly cellS: Float64Array;
  readonly cellU: Float64Array;
  readonly anchorAbsS: Float64Array;
  readonly anchorU: Float32Array;
  readonly anchorGroundH: Float32Array;
  readonly anchorAgl: Float32Array;
  readonly anchorDriftR: Float32Array;
  readonly anchorFreqHz: Float32Array;
  readonly anchorPhaseRad: Float32Array;
  readonly anchorSizeM: Float32Array;
  readonly anchorHueSeed: Float32Array;
  readonly anchorKind: Uint8Array;
  readonly outInstances: Float32Array;
  ownerScratch: MeadowFirefliesScratch | null;
}

let cachedBytes: Uint8Array<ArrayBuffer> | null = null;
let cachedModule: WebAssembly.Module | null = null;
let cachedRuntime: MeadowFirefliesWasmRuntime | null = null;
let wasmUnavailable = false;
let forceTsFallback = false;

/** Returns the raw compiled `fireflies-kernel.wasm` bytes (<= 4,096 bytes). */
export function getMeadowFirefliesWasmBytes(): Uint8Array<ArrayBuffer> {
  if (cachedBytes === null) {
    cachedBytes = decodeMeadowFirefliesWasmBase64(MEADOW_FIREFLIES_KERNEL_WASM_B64);
  }
  return cachedBytes;
}

/** Compiles and caches the synchronous WebAssembly module, or returns null if unavailable. */
export function getMeadowFirefliesWasmModule(): WebAssembly.Module | null {
  if (forceTsFallback || wasmUnavailable || typeof WebAssembly === 'undefined') return null;
  if (cachedModule !== null) return cachedModule;
  try {
    cachedModule = new WebAssembly.Module(getMeadowFirefliesWasmBytes());
    return cachedModule;
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

/** Forces pure-TypeScript fallback (`true`) or restores default WASM dispatch (`false`). */
export function setMeadowFirefliesWasmDisabledForTest(disabled: boolean): void {
  forceTsFallback = disabled;
}

/** Resets cached WASM module and instance state (for tests verifying fallback & lazy init). */
export function resetMeadowFirefliesWasmForTest(): void {
  cachedBytes = null;
  cachedModule = null;
  cachedRuntime = null;
  wasmUnavailable = false;
}

/** Lazily constructs and caches the 1-page `MeadowFirefliesWasmRuntime`, or returns null. */
export function getMeadowFirefliesWasmRuntime(): MeadowFirefliesWasmRuntime | null {
  if (forceTsFallback || wasmUnavailable || typeof WebAssembly === 'undefined') return null;
  if (cachedRuntime !== null) return cachedRuntime;
  const mod = getMeadowFirefliesWasmModule();
  if (mod === null) return null;
  try {
    const inst = new WebAssembly.Instance(mod, {});
    const exports = inst.exports as unknown as MeadowFirefliesKernelExports;
    const buf = exports.mem.buffer;
    if (buf.byteLength > MEADOW_FIREFLIES_WASM_MAX_PAGES * 65_536) {
      wasmUnavailable = true;
      return null;
    }
    cachedRuntime = {
      exports,
      cellS: new Float64Array(buf, OFF_CELL_S, 128),
      cellU: new Float64Array(buf, OFF_CELL_U, 128),
      anchorAbsS: new Float64Array(buf, OFF_ANCHOR_ABS_S, MEADOW_FIREFLIES_WASM_MAX_CAP),
      anchorU: new Float32Array(buf, OFF_ANCHOR_U, MEADOW_FIREFLIES_WASM_MAX_CAP),
      anchorGroundH: new Float32Array(buf, OFF_ANCHOR_GROUND_H, MEADOW_FIREFLIES_WASM_MAX_CAP),
      anchorAgl: new Float32Array(buf, OFF_ANCHOR_AGL, MEADOW_FIREFLIES_WASM_MAX_CAP),
      anchorDriftR: new Float32Array(buf, OFF_ANCHOR_DRIFT_R, MEADOW_FIREFLIES_WASM_MAX_CAP),
      anchorFreqHz: new Float32Array(buf, OFF_ANCHOR_FREQ_HZ, MEADOW_FIREFLIES_WASM_MAX_CAP),
      anchorPhaseRad: new Float32Array(buf, OFF_ANCHOR_PHASE_RAD, MEADOW_FIREFLIES_WASM_MAX_CAP),
      anchorSizeM: new Float32Array(buf, OFF_ANCHOR_SIZE_M, MEADOW_FIREFLIES_WASM_MAX_CAP),
      anchorHueSeed: new Float32Array(buf, OFF_ANCHOR_HUE_SEED, MEADOW_FIREFLIES_WASM_MAX_CAP),
      anchorKind: new Uint8Array(buf, OFF_ANCHOR_KIND, MEADOW_FIREFLIES_WASM_MAX_CAP),
      outInstances: new Float32Array(
        buf,
        OFF_OUT_INSTANCES,
        MEADOW_FIREFLIES_WASM_MAX_CAP * INSTANCE_FLOATS,
      ),
      ownerScratch: null,
    };
    return cachedRuntime;
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

function copyAnchorsFromScratch(
  rt: MeadowFirefliesWasmRuntime,
  scratch: MeadowFirefliesScratch,
): void {
  const n = Math.min(scratch.anchorCount, MEADOW_FIREFLIES_WASM_MAX_CAP);
  rt.anchorAbsS.set(scratch.anchorAbsS.subarray(0, n));
  rt.anchorU.set(scratch.anchorU.subarray(0, n));
  rt.anchorGroundH.set(scratch.anchorGroundH.subarray(0, n));
  rt.anchorAgl.set(scratch.anchorAgl.subarray(0, n));
  rt.anchorDriftR.set(scratch.anchorDriftR.subarray(0, n));
  rt.anchorFreqHz.set(scratch.anchorFreqHz.subarray(0, n));
  rt.anchorPhaseRad.set(scratch.anchorPhaseRad.subarray(0, n));
  rt.anchorSizeM.set(scratch.anchorSizeM.subarray(0, n));
  rt.anchorHueSeed.set(scratch.anchorHueSeed.subarray(0, n));
  rt.anchorKind.set(scratch.anchorKind.subarray(0, n));
  rt.ownerScratch = scratch;
}

function copyAnchorsToScratch(
  rt: MeadowFirefliesWasmRuntime,
  scratch: MeadowFirefliesScratch,
  count: number,
): void {
  scratch.anchorAbsS.set(rt.anchorAbsS.subarray(0, count));
  scratch.anchorU.set(rt.anchorU.subarray(0, count));
  scratch.anchorGroundH.set(rt.anchorGroundH.subarray(0, count));
  scratch.anchorAgl.set(rt.anchorAgl.subarray(0, count));
  scratch.anchorDriftR.set(rt.anchorDriftR.subarray(0, count));
  scratch.anchorFreqHz.set(rt.anchorFreqHz.subarray(0, count));
  scratch.anchorPhaseRad.set(rt.anchorPhaseRad.subarray(0, count));
  scratch.anchorSizeM.set(rt.anchorSizeM.subarray(0, count));
  scratch.anchorHueSeed.set(rt.anchorHueSeed.subarray(0, count));
  scratch.anchorKind.set(rt.anchorKind.subarray(0, count));
  rt.ownerScratch = scratch;
}

/**
 * Evaluates cache-miss anchor generation + warm/cold visible instance packing in WASM,
 * or returns `null` so `packMeadowFirefliesInto` falls back cleanly to pure TypeScript.
 */
export function packMeadowFirefliesWasm(
  ring: RingSpec,
  wrappedCamS: number,
  camU: number,
  C: number,
  totalCellsS: number,
  cellStepS: number,
  centerCellS: number,
  centerCellU: number,
  bandPairs: number,
  margin: number,
  snowlineM: number,
  fireflyGain: number,
  dayFloraGain: number,
  maxR2: number,
  cacheHit: boolean,
  sampler: MeadowHeightSampler,
  scratch: MeadowFirefliesScratch,
): number | null {
  if (
    scratch.capacity > MEADOW_FIREFLIES_WASM_MAX_CAP ||
    !Number.isFinite(wrappedCamS) ||
    !Number.isFinite(camU) ||
    !Number.isFinite(snowlineM) ||
    !Number.isSafeInteger(totalCellsS) ||
    totalCellsS < 1 ||
    !Number.isSafeInteger(centerCellS) ||
    !Number.isSafeInteger(centerCellU) ||
    Math.abs(centerCellU) > 1e14
  ) {
    return null;
  }

  const rt = getMeadowFirefliesWasmRuntime();
  if (rt === null) return null;

  if (!cacheHit) {
    const halfW = Number.isFinite(ring.widthM) && ring.widthM > 0 ? ring.widthM * 0.5 : 0;
    const candCount = rt.exports.prepareCells(
      centerCellS,
      centerCellU,
      totalCellsS,
      cellStepS,
      halfW,
      C,
      bandPairs,
      margin,
    );

    const seed = ring.seed;
    const seedLo = Number(seed & 0xffff_ffffn) | 0;
    const seedHi = Number((seed >> 32n) & 0xffff_ffffn) | 0;
    const cap = scratch.capacity;
    let count = 0;
    let probes = 0;

    for (let i = 0; i < candCount && count < cap; i++) {
      probes++;
      const groundH = sampler(ring, rt.cellS[i] ?? 0, rt.cellU[i] ?? 0);
      if (Number.isFinite(groundH) && groundH > 1.5 && groundH < snowlineM) {
        count = rt.exports.evalCellAnchors(
          i,
          count,
          cap,
          groundH,
          seedLo,
          seedHi,
          C,
          cellStepS,
          bandPairs,
          margin,
        );
      }
    }

    copyAnchorsToScratch(rt, scratch, count);
    scratch.anchorCount = count;
    scratch.lastProbeCount = probes;
  } else {
    scratch.lastProbeCount = 0;
    if (rt.ownerScratch !== scratch) {
      copyAnchorsFromScratch(rt, scratch);
    }
  }

  const visible = rt.exports.packVisible(
    scratch.anchorCount,
    wrappedCamS,
    camU,
    C,
    0.5 * C,
    fireflyGain,
    dayFloraGain,
    maxR2,
  );
  if (visible > 0) {
    scratch.instances.set(rt.outInstances.subarray(0, visible * INSTANCE_FLOATS));
  }
  return visible;
}
