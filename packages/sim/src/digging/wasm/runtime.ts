// Lazy synchronous WebAssembly runtime for @arcward/sim digging raycast preparation,
// band clipping, ring-wrap normalisation, and anchor projection (issue #736).
//
// `digging-kernel.wasm` is strictly <= 4,096 bytes with zero external imports and fixed
// 1-page (65,536 B) static linear memory (0 memory.grow). Decoded via pure-JS B64_LUT
// (atob-free) so `new WebAssembly.Module` compiles synchronously everywhere, with automatic
// pure-TypeScript fallback when WebAssembly is unavailable or for |angle| >= 1e9.
import { normalisePos, type RingPos } from '@arcward/core';
import { viewDirection } from '../../survey/arch.ts';
import { DIGGING_KERNEL_WASM_B64 } from './bytes.ts';

export const DIG_WASM_MAX_REACH_M = 16;
export const DIG_WASM_BATCH_MAX = 512;

const OFF_DIR = 0; // 0..23
const OFF_SPAN = 24; // 24..39
const OFF_NORM_POS = 40; // 40..71 (normalisePos / startPos)
const OFF_HIT_POS = 72; // 72..103
const OFF_DIG_ANCHOR = 104; // 104..135
const OFF_PLACE_ANCHOR = 136; // 136..167
const OFF_MISS_POS = 168; // 168..199
const OFF_REACH_M = 200;
const OFF_SEG_LEN = 208;

const OFF_BATCH_IN = 1024;
const OFF_BATCH_OUT = 25600;
const OFF_BATCH_STATUS = 62464;

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_LUT = new Int16Array(128).fill(-1);
for (let i = 0; i < B64_ALPHABET.length; i++) {
  B64_LUT[B64_ALPHABET.charCodeAt(i)] = i;
}

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  let validLen = b64.length;
  while (validLen > 0 && b64.charCodeAt(validLen - 1) === 61) validLen--;
  const out = new Uint8Array(new ArrayBuffer((validLen * 3) >> 2));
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

interface DiggingKernelExports {
  readonly mem: WebAssembly.Memory;
  viewDirection(yaw: number, pitch: number): number;
  bandRaySpan(u0: number, du: number, halfW: number, maxDistM: number): number;
  normalisePos(ts0: number, s: number, u: number, h: number, C: number): void;
  prepareDigRay(
    ts0: number,
    s: number,
    u: number,
    h: number,
    yaw: number,
    pitch: number,
    maxReachM: number,
    C: number,
    halfW: number,
  ): number;
  resolveDigAnchors(
    ts0: number,
    s: number,
    u: number,
    h: number,
    dx: number,
    dy: number,
    dz: number,
    totalDistM: number,
    rawTs0: number,
    rawS: number,
    rawU: number,
    rawH: number,
    C: number,
    halfW: number,
    anchorOffsetM: number,
  ): void;
  resolveDigMiss(
    ts0: number,
    s: number,
    u: number,
    h: number,
    dx: number,
    dy: number,
    dz: number,
    distM: number,
    C: number,
    halfW: number,
  ): void;
  prepareDigRayBatch(count: number, maxReachM: number, C: number, halfW: number): void;
  normalisePosBatch(count: number, C: number): void;
}

interface DiggingKernelRuntime {
  readonly exports: DiggingKernelExports;
  readonly f64: Float64Array;
  readonly i32: Int32Array;
}

let cachedBytes: Uint8Array<ArrayBuffer> | null = null;
let cachedModule: WebAssembly.Module | null = null;
let runtime: DiggingKernelRuntime | null = null;
let wasmUnavailable = false;
let forceFallback = false;

/** Returns the raw compiled `digging-kernel.wasm` bytes (<= 4,096 B). */
export function getDiggingKernelWasmBytes(): Uint8Array<ArrayBuffer> {
  if (cachedBytes === null) cachedBytes = decodeBase64(DIGGING_KERNEL_WASM_B64);
  return cachedBytes;
}

/** Compiles and caches the synchronous WebAssembly module, or returns null if unavailable. */
export function getDiggingKernelWasmModule(): WebAssembly.Module | null {
  if (forceFallback || wasmUnavailable) return null;
  if (cachedModule !== null) return cachedModule;
  try {
    if (typeof WebAssembly !== 'object' || typeof WebAssembly.Module !== 'function') {
      wasmUnavailable = true;
      return null;
    }
    cachedModule = new WebAssembly.Module(getDiggingKernelWasmBytes());
    return cachedModule;
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

/** Installs a pre-compiled digging kernel module transferred across workers. */
export function seedDiggingKernelWasmModule(mod: WebAssembly.Module): void {
  if (cachedModule === null && mod instanceof WebAssembly.Module) {
    cachedModule = mod;
    wasmUnavailable = false;
  }
}

/** Forces pure-TS fallback in unit tests without mutating `globalThis.WebAssembly`. */
export function setDiggingWasmForceFallbackForTest(force: boolean): void {
  forceFallback = force;
}

/** Resets cached WASM state so unit tests can exercise fresh `WebAssembly === undefined` fallback. */
export function resetDiggingWasmRuntimeForTest(): void {
  cachedBytes = null;
  cachedModule = null;
  runtime = null;
  wasmUnavailable = false;
  forceFallback = false;
}

function getRuntime(): DiggingKernelRuntime | null {
  if (forceFallback || wasmUnavailable) return null;
  if (runtime !== null) return runtime;
  const mod = getDiggingKernelWasmModule();
  if (mod === null) return null;
  try {
    const instance = new WebAssembly.Instance(mod, {});
    const exports = instance.exports as unknown as DiggingKernelExports;
    const { buffer } = exports.mem;
    runtime = {
      exports,
      f64: new Float64Array(buffer),
      i32: new Int32Array(buffer),
    };
    return runtime;
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

/** Returns true when the synchronous WAT digging kernel is active in this runtime. */
export function isDiggingWasmAvailable(): boolean {
  return getRuntime() !== null;
}

function readPos(f64: Float64Array, byteOffset: number): RingPos {
  const w = byteOffset >>> 3;
  return {
    ts0: f64[w] as number,
    s: f64[w + 1] as number,
    u: f64[w + 2] as number,
    h: f64[w + 3] as number,
  };
}

function readPosInto(f64: Float64Array, byteOffset: number, out: RingPos): void {
  const w = byteOffset >>> 3;
  out.ts0 = f64[w] as number;
  out.s = f64[w + 1] as number;
  out.u = f64[w + 2] as number;
  out.h = f64[w + 3] as number;
}

export interface DigRayPrepResult {
  /** `-2` = WASM unavailable or `|angle| >= 1e9`, `0` = invalid input, `1` = band miss, `2` = valid span. */
  status: number;
  dx: number;
  dy: number;
  dz: number;
  tStart: number;
  segLen: number;
  reachM: number;
  readonly startPos: RingPos;
  readonly missPos: RingPos;
}

export function createDigRayPrepResult(): DigRayPrepResult {
  return {
    status: -2,
    dx: 1,
    dy: 0,
    dz: 0,
    tStart: 0,
    segLen: 0,
    reachM: 0,
    startPos: { ts0: 0, s: 0, u: 0, h: 0 },
    missPos: { ts0: 0, s: 0, u: 0, h: 0 },
  };
}

/** Prepares direction, band span, and normalised start/miss position zero-allocation via WASM. */
export function prepareDigRayWasm(
  ts0: number,
  s: number,
  u: number,
  h: number,
  yaw: number,
  pitch: number,
  maxReachM: number,
  C: number,
  halfW: number,
  out: DigRayPrepResult,
): boolean {
  const rt = getRuntime();
  if (rt === null) return false;
  let status: number;
  try {
    status = rt.exports.prepareDigRay(ts0, s, u, h, yaw, pitch, maxReachM, C, halfW);
  } catch {
    return false;
  }
  if (status < 0) return false;
  const { f64 } = rt;
  out.status = status;
  if (status === 0) {
    readPosInto(f64, OFF_MISS_POS, out.missPos);
    return true;
  }
  out.dx = f64[OFF_DIR >>> 3] as number;
  out.dy = f64[(OFF_DIR + 8) >>> 3] as number;
  out.dz = f64[(OFF_DIR + 16) >>> 3] as number;
  out.reachM = f64[OFF_REACH_M >>> 3] as number;
  if (status === 1) {
    readPosInto(f64, OFF_MISS_POS, out.missPos);
    return true;
  }
  out.tStart = f64[OFF_SPAN >>> 3] as number;
  out.segLen = f64[OFF_SEG_LEN >>> 3] as number;
  readPosInto(f64, OFF_NORM_POS, out.startPos);
  return true;
}

export function resolveDigMissWasm(
  ts0: number,
  s: number,
  u: number,
  h: number,
  dx: number,
  dy: number,
  dz: number,
  distM: number,
  C: number,
  halfW: number,
): RingPos | null {
  const rt = getRuntime();
  if (rt === null) return null;
  try {
    rt.exports.resolveDigMiss(ts0, s, u, h, dx, dy, dz, distM, C, halfW);
  } catch {
    return null;
  }
  return readPos(rt.f64, OFF_MISS_POS);
}

export interface DigAnchorsOut {
  hitPos: RingPos;
  digAnchor: RingPos;
  placeAnchor: RingPos;
}

export function resolveDigAnchorsWasm(
  ts0: number,
  s: number,
  u: number,
  h: number,
  dx: number,
  dy: number,
  dz: number,
  totalDistM: number,
  rawTs0: number,
  rawS: number,
  rawU: number,
  rawH: number,
  C: number,
  halfW: number,
  anchorOffsetM: number,
): DigAnchorsOut | null {
  const rt = getRuntime();
  if (rt === null) return null;
  try {
    rt.exports.resolveDigAnchors(
      ts0,
      s,
      u,
      h,
      dx,
      dy,
      dz,
      totalDistM,
      rawTs0,
      rawS,
      rawU,
      rawH,
      C,
      halfW,
      anchorOffsetM,
    );
  } catch {
    return null;
  }
  const { f64 } = rt;
  return {
    hitPos: readPos(f64, OFF_HIT_POS),
    digAnchor: readPos(f64, OFF_DIG_ANCHOR),
    placeAnchor: readPos(f64, OFF_PLACE_ANCHOR),
  };
}

export function viewDirectionWasm(yaw: number, pitch: number): [number, number, number] | null {
  const rt = getRuntime();
  if (rt === null) return null;
  try {
    if (rt.exports.viewDirection(yaw, pitch) === 0) return null;
  } catch {
    return null;
  }
  const { f64 } = rt;
  return [f64[0] as number, f64[1] as number, f64[2] as number];
}

export function bandRaySpanWasm(
  u0: number,
  du: number,
  halfW: number,
  maxDistM: number,
): readonly [number, number] | null | undefined {
  const rt = getRuntime();
  if (rt === null) return undefined;
  let hit: number;
  try {
    hit = rt.exports.bandRaySpan(u0, du, halfW, maxDistM);
  } catch {
    return undefined;
  }
  if (hit === 0) return null;
  const w = OFF_SPAN >>> 3;
  return [rt.f64[w] as number, rt.f64[w + 1] as number];
}

export function normalisePosWasm(pos: RingPos, circumferenceM: number): RingPos | null {
  const rt = getRuntime();
  if (rt === null || !Number.isFinite(circumferenceM) || circumferenceM <= 0) return null;
  try {
    rt.exports.normalisePos(pos.ts0, pos.s, pos.u, pos.h, circumferenceM);
  } catch {
    return null;
  }
  return readPos(rt.f64, OFF_NORM_POS);
}

/** Pure-TS reference batch normaliser matching `@arcward/core` `normalisePos`. */
export function normalisePosBatchTs(
  ts0In: Float64Array,
  sIn: Float64Array,
  uIn: Float64Array,
  hIn: Float64Array,
  C: number,
  count: number,
  ts0Out: Float64Array,
  sOut: Float64Array,
  uOut: Float64Array,
  hOut: Float64Array,
): void {
  const tmpPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  for (let i = 0; i < count; i++) {
    tmpPos.ts0 = ts0In[i] as number;
    tmpPos.s = sIn[i] as number;
    tmpPos.u = uIn[i] as number;
    tmpPos.h = hIn[i] as number;
    const n = normalisePos(tmpPos, C);
    ts0Out[i] = n.ts0;
    sOut[i] = n.s;
    uOut[i] = n.u;
    hOut[i] = n.h;
  }
}

/** Chunked zero-allocation WASM batch position normalisation (`<= 512` per call, TS fallback). */
export function normalisePosBatch(
  ts0In: Float64Array,
  sIn: Float64Array,
  uIn: Float64Array,
  hIn: Float64Array,
  C: number,
  count: number,
  ts0Out: Float64Array,
  sOut: Float64Array,
  uOut: Float64Array,
  hOut: Float64Array,
): boolean {
  if (!Number.isFinite(C) || C <= 0 || !Number.isSafeInteger(count) || count <= 0) return false;
  const rt = getRuntime();
  if (rt === null) {
    normalisePosBatchTs(ts0In, sIn, uIn, hIn, C, count, ts0Out, sOut, uOut, hOut);
    return false;
  }
  const { exports, f64 } = rt;
  const inWordBase = OFF_BATCH_IN >>> 3;
  const outWordBase = OFF_BATCH_OUT >>> 3;
  for (let start = 0; start < count; start += DIG_WASM_BATCH_MAX) {
    const chunk = Math.min(DIG_WASM_BATCH_MAX, count - start);
    for (let i = 0; i < chunk; i++) {
      const idx = start + i;
      const iw = inWordBase + i * 4;
      f64[iw] = ts0In[idx] as number;
      f64[iw + 1] = sIn[idx] as number;
      f64[iw + 2] = uIn[idx] as number;
      f64[iw + 3] = hIn[idx] as number;
    }
    exports.normalisePosBatch(chunk, C);
    for (let i = 0; i < chunk; i++) {
      const idx = start + i;
      const ow = outWordBase + i * 4;
      ts0Out[idx] = f64[ow] as number;
      sOut[idx] = f64[ow + 1] as number;
      uOut[idx] = f64[ow + 2] as number;
      hOut[idx] = f64[ow + 3] as number;
    }
  }
  return true;
}

function prepareSingleDigRayTs(
  ts0: number,
  s: number,
  u: number,
  h: number,
  yaw: number,
  pitch: number,
  maxReachM: number,
  C: number,
  halfW: number,
  idx: number,
  tmpPos: RingPos,
  outDir: Float64Array,
  outTStart: Float64Array,
  outSegLen: Float64Array,
  outStartPos: Float64Array,
  outStatus: Int32Array,
): void {
  if (
    !Number.isFinite(C) ||
    C <= 0 ||
    !Number.isFinite(halfW) ||
    halfW <= 0 ||
    !Number.isFinite(maxReachM) ||
    maxReachM <= 0 ||
    !Number.isFinite(ts0) ||
    !Number.isFinite(s) ||
    !Number.isFinite(u) ||
    !Number.isFinite(h) ||
    !Number.isFinite(yaw) ||
    !Number.isFinite(pitch)
  ) {
    outStatus[idx] = 0;
    return;
  }
  const reachM = Math.min(maxReachM, DIG_WASM_MAX_REACH_M);
  const dir = viewDirection(yaw, pitch);
  const dOff = idx * 3;
  outDir[dOff] = dir[0];
  outDir[dOff + 1] = dir[1];
  outDir[dOff + 2] = dir[2];

  const du = dir[1];
  let hitSpan = false;
  let tStart = 0;
  let tEnd = reachM;
  if (Math.abs(du) <= 1e-12) {
    hitSpan = Math.abs(u) <= halfW;
  } else {
    const tLo = (-halfW - u) / du;
    const tHi = (halfW - u) / du;
    tStart = Math.max(0, Math.min(tLo, tHi));
    tEnd = Math.min(reachM, Math.max(tLo, tHi));
    hitSpan = tEnd > tStart;
  }

  const pOff = idx * 4;
  const t = hitSpan ? tStart : reachM;
  outStatus[idx] = hitSpan ? 2 : 1;
  outTStart[idx] = hitSpan ? tStart : 0;
  outSegLen[idx] = hitSpan ? tEnd - tStart : reachM;
  if (t > 0) {
    tmpPos.ts0 = ts0;
    tmpPos.s = s + dir[0] * t;
    tmpPos.u = Math.min(halfW, Math.max(-halfW, u + dir[1] * t));
    tmpPos.h = h + dir[2] * t;
    const n = normalisePos(tmpPos, C);
    outStartPos[pOff] = n.ts0;
    outStartPos[pOff + 1] = n.s;
    outStartPos[pOff + 2] = n.u;
    outStartPos[pOff + 3] = n.h;
  } else {
    outStartPos[pOff] = ts0;
    outStartPos[pOff + 1] = s;
    outStartPos[pOff + 2] = u;
    outStartPos[pOff + 3] = h;
  }
}

/** Pure-TS reference batch dig ray preparer matching `raycast.ts`. */
export function prepareDigRayBatchTs(
  ts0In: Float64Array,
  sIn: Float64Array,
  uIn: Float64Array,
  hIn: Float64Array,
  yawIn: Float64Array,
  pitchIn: Float64Array,
  maxReachM: number,
  C: number,
  halfW: number,
  count: number,
  outDir: Float64Array,
  outTStart: Float64Array,
  outSegLen: Float64Array,
  outStartPos: Float64Array,
  outStatus: Int32Array,
): void {
  const tmpPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  for (let i = 0; i < count; i++) {
    prepareSingleDigRayTs(
      ts0In[i] as number,
      sIn[i] as number,
      uIn[i] as number,
      hIn[i] as number,
      yawIn[i] as number,
      pitchIn[i] as number,
      maxReachM,
      C,
      halfW,
      i,
      tmpPos,
      outDir,
      outTStart,
      outSegLen,
      outStartPos,
      outStatus,
    );
  }
}

/** Chunked WASM batch dig ray preparer (`<= 512` per call) with automatic TS fallback. */
export function prepareDigRayBatch(
  ts0In: Float64Array,
  sIn: Float64Array,
  uIn: Float64Array,
  hIn: Float64Array,
  yawIn: Float64Array,
  pitchIn: Float64Array,
  maxReachM: number,
  C: number,
  halfW: number,
  count: number,
  outDir: Float64Array,
  outTStart: Float64Array,
  outSegLen: Float64Array,
  outStartPos: Float64Array,
  outStatus: Int32Array,
): boolean {
  if (!Number.isSafeInteger(count) || count <= 0) return false;
  const rt = getRuntime();
  if (rt === null) {
    prepareDigRayBatchTs(
      ts0In,
      sIn,
      uIn,
      hIn,
      yawIn,
      pitchIn,
      maxReachM,
      C,
      halfW,
      count,
      outDir,
      outTStart,
      outSegLen,
      outStartPos,
      outStatus,
    );
    return false;
  }
  const { exports, f64, i32 } = rt;
  const inWordBase = OFF_BATCH_IN >>> 3;
  const outWordBase = OFF_BATCH_OUT >>> 3;
  const statusWordBase = OFF_BATCH_STATUS >>> 2;
  const tmpPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };

  for (let start = 0; start < count; start += DIG_WASM_BATCH_MAX) {
    const chunk = Math.min(DIG_WASM_BATCH_MAX, count - start);
    for (let i = 0; i < chunk; i++) {
      const idx = start + i;
      const iw = inWordBase + i * 6;
      f64[iw] = ts0In[idx] as number;
      f64[iw + 1] = sIn[idx] as number;
      f64[iw + 2] = uIn[idx] as number;
      f64[iw + 3] = hIn[idx] as number;
      f64[iw + 4] = yawIn[idx] as number;
      f64[iw + 5] = pitchIn[idx] as number;
    }
    exports.prepareDigRayBatch(chunk, maxReachM, C, halfW);
    for (let i = 0; i < chunk; i++) {
      const idx = start + i;
      const st = i32[statusWordBase + i] as number;
      if (st < 0) {
        // Large |angle| >= 1e9 per-element TS fallback.
        prepareSingleDigRayTs(
          ts0In[idx] as number,
          sIn[idx] as number,
          uIn[idx] as number,
          hIn[idx] as number,
          yawIn[idx] as number,
          pitchIn[idx] as number,
          maxReachM,
          C,
          halfW,
          idx,
          tmpPos,
          outDir,
          outTStart,
          outSegLen,
          outStartPos,
          outStatus,
        );
        continue;
      }

      outStatus[idx] = st;
      if (st === 0) continue;
      const ow = outWordBase + i * 9;
      const dOff = idx * 3;
      outDir[dOff] = f64[ow] as number;
      outDir[dOff + 1] = f64[ow + 1] as number;
      outDir[dOff + 2] = f64[ow + 2] as number;
      outTStart[idx] = f64[ow + 3] as number;
      outSegLen[idx] = f64[ow + 4] as number;
      const pOff = idx * 4;
      outStartPos[pOff] = f64[ow + 5] as number;
      outStartPos[pOff + 1] = f64[ow + 6] as number;
      outStartPos[pOff + 2] = f64[ow + 7] as number;
      outStartPos[pOff + 3] = f64[ow + 8] as number;
    }
  }
  return true;
}
