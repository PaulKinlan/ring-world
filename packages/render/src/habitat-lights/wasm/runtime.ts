// Lazy synchronous WebAssembly bridge and `atob`-free decoder for habitat-lights placement
// (`packages/render/src/habitat-lights/wasm/lights-kernel.wat`, Refs #736).
//
// `lights-kernel.wasm` is <= 4,096 bytes with zero external imports and a fixed 1-page (64 KiB)
// static linear memory (zero `memory.grow`), so `new WebAssembly.Module` compiles synchronously
// on browser main threads, Web Workers, and Node. Restricted runtimes (`workerd`, missing
// `WebAssembly`, or forced test fallback) fall back cleanly to pure TypeScript.
import { floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { windowBandPairCount } from '../../sky/oneill.ts';
import type { HabitatLightGroundSampler, HabitatLightsPackScratch } from '../placement.ts';
import { HABITAT_LIGHTS_KERNEL_WASM_B64 } from './bytes.ts';

interface HabitatLightsKernelExports {
  readonly mem: WebAssembly.Memory;
  hashU32(x: number): number;
  hashLightCell(seed: number, cs: number, cu: number, salt: number): number;
  computeNightLightGain(sunVis: number): number;
  isExcludedWindowStrip(bandPairs: number, C: number, worldS: number, marginM: number): number;
  scanCandidateClusters(startDu: number, startDs: number, maxClusters: number): number;
  expandClusterLamps(
    clusterIdx: number,
    centerH: number,
    hN: number,
    hS: number,
    hE: number,
    hW: number,
  ): number;
  packClusterLamps(startIdx: number, endIdx: number, outCount: number, maxOut: number): number;
  packUniformHeight(uniformH: number, maxOut: number): number;
}

interface HabitatLightsWasmRuntime {
  readonly exports: HabitatLightsKernelExports;
  readonly i32: Int32Array;
  readonly f32: Float32Array;
  readonly f64: Float64Array;
}

// Static 64 KiB linear memory layout (must match lights-kernel.wat).
const STATE_PTR = 96; // resumeDu (+0), resumeDs (+4), hasMore (+8)
const CFG_F64_PTR = 128; // 16 x f64 = 128 B
const CFG_I32_PTR = 256; // 4 x i32 = 16 B
const OUT_INSTANCES_PTR = 512; // 512 x 8 x f32 = 16,384 B
const CLUSTERS_PTR = 16_896; // 256 x 6 x f64 = 12,288 B
const LAMPS_PTR = 33_792; // 16 x 64 B = 1,024 B
const LAMP_HEIGHTS_PTR = 34_816; // 16 x f64 = 128 B
const MIN_MEM_BYTES = 65_536;

const STATE_I32 = STATE_PTR >>> 2;
const CFG_F64 = CFG_F64_PTR >>> 3;
const CFG_I32 = CFG_I32_PTR >>> 2;
const OUT_INSTANCES_F32 = OUT_INSTANCES_PTR >>> 2;
const CLUSTERS_F64 = CLUSTERS_PTR >>> 3;
const LAMPS_F64 = LAMPS_PTR >>> 3;
const LAMP_HEIGHTS_F64 = LAMP_HEIGHTS_PTR >>> 3;

const CELL_M = 896;
const DEFAULT_DRAW_DIST_M = 8_000;
const FADE_START_FRAC = 0.8125;
const INSTANCE_FLOATS = 8;
const MAX_LOCAL_INSTANCES = 512;
const MAX_CLUSTERS_PER_SCAN = 256;
const CLUSTER_STRIDE_F64 = 6;
const LAMP_STRIDE_F64 = 8;

// Pure-JS Base64 lookup table (`atob`-free, safe in Workers, Node, and restricted runtimes).
// Zero-initialized so '=' padding characters decode cleanly to 0.
const B64_LUT = /* @__PURE__ */ (() => {
  const lut = new Uint8Array(128);
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < chars.length; i++) {
    lut[chars.charCodeAt(i)] = i;
  }
  return lut;
})();

/** Pure-JS `atob`-free Base64 decoder for embedded WASM kernel bytes. */
export function decodeHabitatLightsWasmBase64(b64: string): Uint8Array<ArrayBuffer> {
  const len = b64.length;
  let pad = 0;
  if (len > 0 && b64.charCodeAt(len - 1) === 61) pad++;
  if (len > 1 && b64.charCodeAt(len - 2) === 61) pad++;
  const outLen = ((len * 3) >> 2) - pad;
  const out = new Uint8Array(new ArrayBuffer(outLen));
  let o = 0;
  for (let i = 0; i < len; i += 4) {
    const c0 = B64_LUT[b64.charCodeAt(i)] ?? 0;
    const c1 = B64_LUT[b64.charCodeAt(i + 1)] ?? 0;
    const c2 = B64_LUT[b64.charCodeAt(i + 2)] ?? 0;
    const c3 = B64_LUT[b64.charCodeAt(i + 3)] ?? 0;
    const triple = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
    if (o < outLen) out[o++] = (triple >>> 16) & 0xff;
    if (o < outLen) out[o++] = (triple >>> 8) & 0xff;
    if (o < outLen) out[o++] = triple & 0xff;
  }
  return out;
}

let cachedRuntime: HabitatLightsWasmRuntime | null | undefined;
let forceFallback = false;

/** Forces pure-TypeScript fallback (differential parity testing). */
export function setHabitatLightsWasmFallbackForTest(fallback: boolean): void {
  forceFallback = fallback;
}

/** Clears cached WASM instance (for `WebAssembly = undefined` / restricted-runtime tests). */
export function resetHabitatLightsWasmForTest(): void {
  cachedRuntime = undefined;
}

/** Reports whether the synchronous habitat-lights WASM kernel compiled cleanly. */
export function isHabitatLightsWasmActive(): boolean {
  return getRuntime() !== null;
}

function getRuntime(): HabitatLightsWasmRuntime | null {
  if (forceFallback) return null;
  if (cachedRuntime !== undefined) return cachedRuntime;
  if (typeof WebAssembly !== 'object' || typeof WebAssembly?.Module !== 'function') {
    cachedRuntime = null;
    return null;
  }
  try {
    const bytes = decodeHabitatLightsWasmBase64(HABITAT_LIGHTS_KERNEL_WASM_B64);
    const mod = new WebAssembly.Module(bytes);
    const inst = new WebAssembly.Instance(mod);
    const exports = inst.exports as unknown as HabitatLightsKernelExports;
    if (
      !exports?.mem ||
      exports.mem.buffer.byteLength < MIN_MEM_BYTES ||
      typeof exports.hashU32 !== 'function' ||
      typeof exports.hashLightCell !== 'function' ||
      typeof exports.computeNightLightGain !== 'function' ||
      typeof exports.isExcludedWindowStrip !== 'function' ||
      typeof exports.scanCandidateClusters !== 'function' ||
      typeof exports.expandClusterLamps !== 'function' ||
      typeof exports.packClusterLamps !== 'function' ||
      typeof exports.packUniformHeight !== 'function'
    ) {
      cachedRuntime = null;
      return null;
    }
    const buf = exports.mem.buffer;
    cachedRuntime = {
      exports,
      i32: new Int32Array(buf),
      f32: new Float32Array(buf),
      f64: new Float64Array(buf),
    };
    return cachedRuntime;
  } catch {
    cachedRuntime = null;
    return null;
  }
}

/** Scalar `hashLightCell` WASM wrapper for differential parity tests. */
export function hashLightCellWasm(
  seedU32: number,
  cs: number,
  cu: number,
  salt: number,
): number | null {
  const rt = getRuntime();
  if (!rt) return null;
  return rt.exports.hashLightCell(seedU32, cs, cu, salt) >>> 0;
}

/** Scalar `computeNightLightGain` WASM wrapper for differential parity tests. */
export function computeNightLightGainWasm(sunVis: number): number | null {
  const rt = getRuntime();
  if (!rt) return null;
  return rt.exports.computeNightLightGain(sunVis);
}

/** Scalar `isExcludedWindowStrip` WASM wrapper for differential parity tests. */
export function isExcludedWindowStripWasm(
  ring: RingSpec,
  worldS: number,
  marginM = 28,
): boolean | null {
  const rt = getRuntime();
  if (!rt) return null;
  const pairs = windowBandPairCount(ring);
  return rt.exports.isExcludedWindowStrip(pairs, ring.circumferenceM, worldS, marginM) !== 0;
}

function ringSeedToU32Local(seed: bigint | number, rt: HabitatLightsWasmRuntime): number {
  if (typeof seed === 'bigint') {
    const lo = Number(seed & 0xffffffffn) >>> 0;
    const hi = Number((seed >> 32n) & 0xffffffffn) >>> 0;
    return rt.exports.hashU32((lo ^ Math.imul(hi, 0x9e3779b1)) >>> 0) >>> 0;
  }
  const n = Number.isFinite(seed) ? Math.trunc(seed) : 0;
  return rt.exports.hashU32(n >>> 0) >>> 0;
}

function writeFrameConfig(
  rt: HabitatLightsWasmRuntime,
  ring: RingSpec,
  cam: RingPos,
  camYaw: number,
  fovRad: number,
  drawDistanceM: number,
): boolean {
  const C = ring.circumferenceM;
  const W = ring.widthM;
  const maxDist = Number.isFinite(drawDistanceM)
    ? Math.max(400, Math.min(12_000, drawDistanceM))
    : DEFAULT_DRAW_DIST_M;
  const fadeStart = maxDist * FADE_START_FRAC;
  const cellsAround = Math.max(1, Math.round(C / CELL_M));
  const actualCellS = C / cellsAround;
  const seedU32 = ringSeedToU32Local(ring.seed, rt);
  const bandPairs = windowBandPairCount(ring);
  const isCylinder = ring.ends === 'caps';
  const maxAllowedH = isCylinder ? Math.max(40, ring.radiusM * 0.36) : 520;
  const halfSafeW = W * 0.44;

  const camAbsS = floorMod(cam.ts0 * TILE_BASE_M + cam.s, C);
  const camCellS = Math.floor(camAbsS / actualCellS);
  const camCellU = Math.floor(cam.u / CELL_M);
  if (!Number.isFinite(camCellS) || !Number.isFinite(camCellU)) {
    return false;
  }

  const radiusS = Math.min(Math.floor(cellsAround / 2), Math.ceil(maxDist / actualCellS) + 1);
  const radiusU = Math.ceil(maxDist / CELL_M) + 1;
  const safeYaw = Number.isFinite(camYaw) ? camYaw : 0;
  const fwdS = Math.cos(safeYaw);
  const fwdU = Math.sin(safeYaw);
  const safeFov = Number.isFinite(fovRad) && fovRad > 0.1 && fovRad < Math.PI ? fovRad : 1.2;
  const coneCos = Math.cos(Math.min(Math.PI * 0.85, safeFov * 0.85 + 0.35));

  const f64 = rt.f64;
  f64[CFG_F64] = C;
  f64[CFG_F64 + 1] = halfSafeW;
  f64[CFG_F64 + 2] = maxAllowedH;
  f64[CFG_F64 + 3] = maxDist;
  f64[CFG_F64 + 4] = fadeStart;
  f64[CFG_F64 + 5] = cellsAround;
  f64[CFG_F64 + 6] = actualCellS;
  f64[CFG_F64 + 7] = cam.ts0;
  f64[CFG_F64 + 8] = cam.s;
  f64[CFG_F64 + 9] = cam.u;
  f64[CFG_F64 + 10] = cam.h;
  f64[CFG_F64 + 11] = camCellS;
  f64[CFG_F64 + 12] = camCellU;
  f64[CFG_F64 + 13] = fwdS;
  f64[CFG_F64 + 14] = fwdU;
  f64[CFG_F64 + 15] = coneCos;

  const i32 = rt.i32;
  i32[CFG_I32] = seedU32 | 0;
  i32[CFG_I32 + 1] = bandPairs | 0;
  i32[CFG_I32 + 2] = radiusS | 0;
  i32[CFG_I32 + 3] = radiusU | 0;

  return true;
}

function flushInstances(
  rt: HabitatLightsWasmRuntime,
  out: Float32Array,
  dstInstanceOffset: number,
  localCount: number,
): void {
  if (localCount <= 0) return;
  const f32 = rt.f32;
  const dstBase = dstInstanceOffset * INSTANCE_FLOATS;
  const floatCount = localCount * INSTANCE_FLOATS;
  for (let i = 0; i < floatCount; i++) {
    out[dstBase + i] = f32[OUT_INSTANCES_F32 + i] ?? 0;
  }
}

/**
 * Zero-allocation WASM path for `packHabitatLightsInto` with arbitrary JS `groundSampler`.
 * Returns `-1` when WASM is unavailable or fallback is forced; otherwise returns packed instance
 * count (`0..maxVisible`), writing 32-byte f32 GPU instances into `scratch.instances`.
 */
export function packHabitatLightsIntoWasm(
  ring: RingSpec,
  cam: RingPos,
  camYaw: number,
  fovRad: number,
  drawDistanceM: number,
  scratch: HabitatLightsPackScratch,
  groundSampler: HabitatLightGroundSampler,
): number {
  const rt = getRuntime();
  if (!rt) return -1;

  if (!writeFrameConfig(rt, ring, cam, camYaw, fovRad, drawDistanceM)) return -1;

  const out = scratch.instances;
  const maxVisible = Math.floor(out.length / INSTANCE_FLOATS);
  if (maxVisible <= 0) return 0;

  const f64 = rt.f64;
  const i32 = rt.i32;
  const maxAllowedH = f64[CFG_F64 + 2] ?? 520;
  const radiusS = i32[CFG_I32 + 2] ?? 0;
  const radiusU = i32[CFG_I32 + 3] ?? 0;

  let totalFlushed = 0;
  let localCount = 0;
  let localCap = Math.min(MAX_LOCAL_INSTANCES, maxVisible);
  let startDu = -radiusU;
  let startDs = -radiusS;

  for (;;) {
    const clusterCount = rt.exports.scanCandidateClusters(startDu, startDs, MAX_CLUSTERS_PER_SCAN);

    for (let k = 0; k < clusterCount && totalFlushed + localCount < maxVisible; k++) {
      const cBase = CLUSTERS_F64 + k * CLUSTER_STRIDE_F64;
      const centerU = f64[cBase + 3] ?? 0;
      const cTs0 = f64[cBase + 4] ?? 0;
      const cS = f64[cBase + 5] ?? 0;

      const centerH = groundSampler(ring, cTs0, cS, centerU);
      if (!Number.isFinite(centerH) || centerH <= 1.2 || centerH > maxAllowedH) continue;

      const hN = groundSampler(ring, cTs0, cS + 28, centerU);
      const hS = groundSampler(ring, cTs0, cS - 28, centerU);
      const hE = groundSampler(ring, cTs0, cS, centerU + 28);
      const hW = groundSampler(ring, cTs0, cS, centerU - 28);

      const candCount = rt.exports.expandClusterLamps(k, centerH, hN, hS, hE, hW);
      if (candCount <= 0) continue;

      // Sample lamp heights in batches bounded by remaining visible capacity so groundSampler
      // is never invoked past maxVisible saturation.
      let lampCursor = 0;
      while (lampCursor < candCount && totalFlushed + localCount < maxVisible) {
        const remainingGlobal = maxVisible - (totalFlushed + localCount);
        const remainingLocal = localCap - localCount;
        const batchMax = Math.min(candCount - lampCursor, remainingGlobal, remainingLocal);
        const batchEnd = lampCursor + batchMax;

        for (let j = lampCursor; j < batchEnd; j++) {
          const lBase = LAMPS_F64 + j * LAMP_STRIDE_F64;
          f64[LAMP_HEIGHTS_F64 + j] = groundSampler(
            ring,
            f64[lBase] ?? 0,
            f64[lBase + 1] ?? 0,
            f64[lBase + 2] ?? 0,
          );
        }

        localCount = rt.exports.packClusterLamps(lampCursor, batchEnd, localCount, localCap);
        lampCursor = batchEnd;

        if (localCount >= localCap && totalFlushed + localCount < maxVisible) {
          flushInstances(rt, out, totalFlushed, localCount);
          totalFlushed += localCount;
          localCount = 0;
          localCap = Math.min(MAX_LOCAL_INSTANCES, maxVisible - totalFlushed);
        }
      }
    }

    const hasMore = (i32[STATE_I32 + 2] ?? 0) !== 0;
    if (!hasMore || totalFlushed + localCount >= maxVisible) {
      break;
    }
    startDu = i32[STATE_I32] ?? 0;
    startDs = i32[STATE_I32 + 1] ?? 0;
  }

  flushInstances(rt, out, totalFlushed, localCount);
  return totalFlushed + localCount;
}

/**
 * Single-call zero-callback WASM entrypoint for constant-elevation planes (e.g. flat coastal
 * benches & pure-kernel benchmarks). Returns `-1` when WASM is unavailable or `maxVisible > 512`.
 */
export function packHabitatLightsUniformHeightWasm(
  ring: RingSpec,
  cam: RingPos,
  camYaw: number,
  fovRad: number,
  drawDistanceM: number,
  scratch: HabitatLightsPackScratch,
  uniformHeightM: number,
): number {
  const rt = getRuntime();
  if (!rt) return -1;

  const C = ring.circumferenceM;
  const W = ring.widthM;
  if (
    !Number.isFinite(C) ||
    C <= 0 ||
    !Number.isFinite(W) ||
    W <= 0 ||
    !Number.isFinite(cam.ts0) ||
    !Number.isFinite(cam.s) ||
    !Number.isFinite(cam.u) ||
    !Number.isFinite(cam.h)
  ) {
    return 0;
  }

  const out = scratch.instances;
  const maxVisible = Math.floor(out.length / INSTANCE_FLOATS);
  if (maxVisible <= 0) return 0;
  if (maxVisible > MAX_LOCAL_INSTANCES) return -1;

  if (!writeFrameConfig(rt, ring, cam, camYaw, fovRad, drawDistanceM)) return -1;

  const count = rt.exports.packUniformHeight(uniformHeightM, maxVisible);
  flushInstances(rt, out, 0, count);
  return count;
}
