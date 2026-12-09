// Lazy synchronous WebAssembly runtime for @arcward/render `starship-docks`
// candidate scanning, Option B window exclusion, relief filter, and GPU packing (#736).
//
// `docks-kernel.wasm` is <= 4,096 bytes with static 1-page (65,536 B, zero `memory.grow`)
// linear memory and zero WASM imports so `new WebAssembly.Module` and `new WebAssembly.Instance`
// run synchronously on main threads, Web Workers, and Node without async APIs.
import { floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import type {
  StarshipDockGroundSampler,
  StarshipDocksPackResult,
  StarshipDocksPackScratch,
} from '../placement.ts';
import { STARSHIP_DOCKS_KERNEL_WASM_B64 } from './bytes.ts';

export const STARSHIP_DOCKS_WASM_MAX_DOCKS = 256;
export const STARSHIP_DOCKS_WASM_MAX_PAGES = 1;
const INSTANCE_FLOATS = 16;

// Memory offsets matching docks-kernel.wat (1 static page = 65,536 bytes).
const OFF_CAND_CENTER_S = 0;
const OFF_CAND_CENTER_U = 2560;
const OFF_CAND_RADIUS = 5120;
const OFF_DOCK_THEMES = 18432;
const OFF_OUT_APPROACHING = 18688;
const OFF_OUT_INSTANCES = 20480;

// Mirrors DOCK_THEMES in ../placement.ts bit-for-bit.
const DOCK_THEME_ROWS = [
  [0.34, 0.37, 0.42, 0.22, 0.96, 1.38, 0.0, 0],
  [0.42, 0.37, 0.31, 1.38, 0.84, 0.2, 0.35, 0],
  [0.26, 0.31, 0.34, 0.22, 1.32, 0.86, 0.7, 0],
  [0.3, 0.33, 0.4, 0.48, 0.72, 1.42, 1.0, 0],
] as const;

const B64_LUT = (() => {
  const lut = new Uint8Array(128).fill(255);
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < chars.length; i++) lut[chars.charCodeAt(i)] = i;
  return lut;
})();

/** Pure-JS `atob`-free base64 decoder safe across Node, browsers, and Cloudflare Workers. */
export function decodeStarshipDocksWasmBase64(b64: string): Uint8Array<ArrayBuffer> {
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

export interface StarshipDocksKernelExports {
  readonly mem: WebAssembly.Memory;
  prepareCandidates(
    camCellS: number,
    camCellU: number,
    cellsAround: number,
    radiusS: number,
    radiusU: number,
    actualCellS: number,
    C: number,
    halfSafeW: number,
    seedU32: number,
    pairs: number,
    camTs0: number,
    camS: number,
    camU: number,
    maxDistSq: number,
    fwdS: number,
    fwdU: number,
    coneCos: number,
  ): number;
  tryPackDock(
    candIdx: number,
    count: number,
    hC: number,
    hE: number,
    hW: number,
    hN: number,
    hS: number,
    camH: number,
    fadeStart: number,
    maxDist: number,
    maxDistSq: number,
    seedU32: number,
    isCylinder: number,
    ringRadiusM: number,
  ): number;
}

export interface StarshipDocksWasmRuntime {
  readonly exports: StarshipDocksKernelExports;
  readonly candCenterS: Float64Array;
  readonly candCenterU: Float64Array;
  readonly candRadius: Float64Array;
  readonly outApproaching: Int32Array;
  readonly outInstances: Float32Array;
}

let cachedBytes: Uint8Array<ArrayBuffer> | null = null;
let cachedModule: WebAssembly.Module | null = null;
let cachedRuntime: StarshipDocksWasmRuntime | null = null;
let wasmUnavailable = false;
let forceTsFallback = false;

/** Returns the raw compiled `docks-kernel.wasm` bytes (<= 4,096 bytes). */
export function getStarshipDocksWasmBytes(): Uint8Array<ArrayBuffer> {
  if (cachedBytes === null) {
    cachedBytes = decodeStarshipDocksWasmBase64(STARSHIP_DOCKS_KERNEL_WASM_B64);
  }
  return cachedBytes;
}

/** Compiles and caches the synchronous WebAssembly module, or returns null if unavailable. */
export function getStarshipDocksWasmModule(): WebAssembly.Module | null {
  if (forceTsFallback || wasmUnavailable || typeof WebAssembly === 'undefined') return null;
  if (cachedModule !== null) return cachedModule;
  try {
    cachedModule = new WebAssembly.Module(getStarshipDocksWasmBytes());
    return cachedModule;
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

/** Forces pure-TypeScript fallback (`true`) or restores default WASM dispatch (`false`). */
export function setStarshipDocksWasmDisabledForTest(disabled: boolean): void {
  forceTsFallback = disabled;
}

/** Resets cached WASM module and instance state (for tests verifying fallback & lazy init). */
export function resetStarshipDocksWasmForTest(): void {
  cachedBytes = null;
  cachedModule = null;
  cachedRuntime = null;
  wasmUnavailable = false;
}

/** Lazily constructs and caches the 1-page `StarshipDocksWasmRuntime`, or returns null. */
export function getStarshipDocksWasmRuntime(): StarshipDocksWasmRuntime | null {
  if (forceTsFallback || wasmUnavailable || typeof WebAssembly === 'undefined') return null;
  if (cachedRuntime !== null) return cachedRuntime;
  const mod = getStarshipDocksWasmModule();
  if (mod === null) return null;
  try {
    const inst = new WebAssembly.Instance(mod, {});
    const exports = inst.exports as unknown as StarshipDocksKernelExports;
    const buf = exports.mem.buffer;
    if (buf.byteLength > STARSHIP_DOCKS_WASM_MAX_PAGES * 65_536) {
      wasmUnavailable = true;
      return null;
    }
    const themes = new Float64Array(buf, OFF_DOCK_THEMES, 32);
    for (let i = 0; i < DOCK_THEME_ROWS.length; i++) {
      const row = DOCK_THEME_ROWS[i];
      if (!row) continue;
      themes.set(row, i * 8);
    }
    cachedRuntime = {
      exports,
      candCenterS: new Float64Array(buf, OFF_CAND_CENTER_S, 320),
      candCenterU: new Float64Array(buf, OFF_CAND_CENTER_U, 320),
      candRadius: new Float64Array(buf, OFF_CAND_RADIUS, 320),
      outApproaching: new Int32Array(buf, OFF_OUT_APPROACHING, 1),
      outInstances: new Float32Array(
        buf,
        OFF_OUT_INSTANCES,
        STARSHIP_DOCKS_WASM_MAX_DOCKS * INSTANCE_FLOATS,
      ),
    };
    return cachedRuntime;
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

function sampleRawWasm(
  ring: RingSpec,
  absS: number,
  u: number,
  C: number,
  sampler: StarshipDockGroundSampler,
): number {
  const wrappedS = floorMod(absS, C);
  const ts0 = Math.floor(wrappedS / TILE_BASE_M);
  const s = wrappedS - ts0 * TILE_BASE_M;
  return sampler(ring, ts0, s, u);
}

/**
 * Evaluates Starship Docks candidates & GPU instance packing via WASM, or returns `null` so
 * `packStarshipDocksInto` falls back cleanly to pure TypeScript.
 */
export function packStarshipDocksWasm(
  ring: RingSpec,
  cam: RingPos,
  camCellS: number,
  camCellU: number,
  cellsAround: number,
  radiusS: number,
  radiusU: number,
  actualCellS: number,
  halfSafeW: number,
  seedU32: number,
  pairs: number,
  isCylinder: boolean,
  maxDeckAltM: number,
  maxDist: number,
  fadeStart: number,
  maxDistSq: number,
  fwdS: number,
  fwdU: number,
  coneCos: number,
  maxDocks: number,
  scratch: StarshipDocksPackScratch,
  groundSampler: StarshipDockGroundSampler,
  outResult?: StarshipDocksPackResult,
): number | null {
  const C = ring.circumferenceM;
  if (
    maxDocks > STARSHIP_DOCKS_WASM_MAX_DOCKS ||
    radiusU > 8 ||
    radiusS > 8 ||
    C <= 64 ||
    !Number.isInteger(C / TILE_BASE_M) ||
    !Number.isSafeInteger(cellsAround) ||
    !Number.isSafeInteger(camCellS) ||
    !Number.isSafeInteger(camCellU) ||
    Math.abs(camCellU) > 1e14 ||
    Math.abs(cam.s) > C * 0.25 ||
    (isCylinder && !Number.isFinite(ring.radiusM))
  ) {
    return null;
  }

  const rt = getStarshipDocksWasmRuntime();
  if (rt === null) return null;

  const candCount = rt.exports.prepareCandidates(
    camCellS,
    camCellU,
    cellsAround,
    radiusS,
    radiusU,
    actualCellS,
    C,
    halfSafeW,
    seedU32 | 0,
    pairs,
    cam.ts0,
    cam.s,
    cam.u,
    maxDistSq,
    fwdS,
    fwdU,
    coneCos,
  );

  let count = 0;
  for (let i = 0; i < candCount && count < maxDocks; i++) {
    const centerS = rt.candCenterS[i] ?? 0;
    const centerU = rt.candCenterU[i] ?? 0;
    const cTs0 = Math.floor(centerS / TILE_BASE_M);
    const cS = centerS - cTs0 * TILE_BASE_M;
    const hC = groundSampler(ring, cTs0, cS, centerU);
    if (!Number.isFinite(hC) || hC < 1.2 || hC > maxDeckAltM) continue;

    const radiusM = rt.candRadius[i] ?? 14;
    const hE = sampleRawWasm(ring, centerS + radiusM, centerU, C, groundSampler);
    const hW = sampleRawWasm(ring, centerS - radiusM, centerU, C, groundSampler);
    const hN = sampleRawWasm(ring, centerS, centerU + radiusM, C, groundSampler);
    const hS = sampleRawWasm(ring, centerS, centerU - radiusM, C, groundSampler);

    count = rt.exports.tryPackDock(
      i,
      count,
      hC,
      hE,
      hW,
      hN,
      hS,
      cam.h,
      fadeStart,
      maxDist,
      maxDistSq,
      seedU32 | 0,
      isCylinder ? 1 : 0,
      ring.radiusM,
    );
  }

  if (count > 0) {
    scratch.instances.set(rt.outInstances.subarray(0, count * INSTANCE_FLOATS));
  }
  if (outResult) {
    outResult.dockCount = count;
    outResult.approachingCount = rt.outApproaching[0] ?? 0;
  }
  return count;
}
