// Zero-import WebAssembly runtime & bit-exact pure-TS fallback for `packages/sim/src/cairns`.
// Accelerates 60 Hz proximity auto-recharge scans (`stepCairns`) and visibility/patina queries
// (`RingCairnLog.queryVisible`) with static 1-page (65,536 B) linear memory, zero `memory.grow`,
// pure-JS base64 decoding (zero `atob` / `Buffer`), and transparent pure-TS fallback.
import { deltaPosS, type RingPos } from '@arcward/core';
import { SIM_CAIRNS_KERNEL_WASM_B64 } from './bytes.ts';

/** Maximum cairns processed per single WASM kernel invocation (fits in static 1-page memory). */
export const CAIRN_KERNEL_MAX_BATCH = 512;

const OFF_TS0 = 0;
const OFF_S = 4096;
const OFF_U = 8192;
const OFF_H = 12288;
const OFF_LAST_VISITED = 16384;
const OFF_KIND = 20480;
const OFF_OUT_INDEX = 22528;
const OFF_OUT_DIST = 24576;
const OFF_OUT_PATINA = 28672;

// Pure-JS base64 lookup table (zero `atob` or Node `Buffer` dependency).
const B64_LUT = new Int16Array(128).fill(-1);
{
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < alphabet.length; i++) {
    B64_LUT[alphabet.charCodeAt(i)] = i;
  }
}

/** Pure-JS base64 decoder matching RFC 4648 without `atob` or `Buffer`. */
export function decodeBase64Pure(b64: string): Uint8Array {
  let len = b64.length;
  while (len > 0 && b64.charCodeAt(len - 1) === 61) len--;
  const outLen = (len * 3) >> 2;
  const out = new Uint8Array(outLen);
  let outPos = 0;
  let bits = 0;
  let bitCount = 0;
  for (let i = 0; i < len; i++) {
    const code = b64.charCodeAt(i);
    const val = code < 128 ? (B64_LUT[code] ?? -1) : -1;
    if (val < 0) continue;
    bits = (bits << 6) | val;
    bitCount += 6;
    if (bitCount >= 8) {
      bitCount -= 8;
      out[outPos++] = (bits >>> bitCount) & 0xff;
    }
  }
  return outPos === outLen ? out : out.subarray(0, outPos);
}

const DECODED_WASM_BYTES = decodeBase64Pure(SIM_CAIRNS_KERNEL_WASM_B64);

/** Exact compiled byte length of `cairns-kernel.wasm` (strictly `<= 4,096 B`). */
export const CAIRN_KERNEL_WASM_BYTE_LENGTH = DECODED_WASM_BYTES.byteLength;

interface CairnsKernelExports {
  readonly memory: WebAssembly.Memory;
  scan_recharge(
    count: number,
    origTs0: number,
    origS: number,
    origU: number,
    origH: number,
    circumferenceM: number,
    simTimeS: number,
    minAgeS: number,
    radiusSq: number,
  ): number;
  scan_visible(
    count: number,
    origTs0: number,
    origS: number,
    origU: number,
    origH: number,
    circumferenceM: number,
    simTimeS: number,
    trailRangeM: number,
    beaconRangeM: number,
    weatheringWindowS: number,
  ): number;
}

interface CairnsWasmInstance {
  readonly exports: CairnsKernelExports;
  readonly ts0: Float64Array;
  readonly s: Float64Array;
  readonly u: Float64Array;
  readonly h: Float64Array;
  readonly lastVisitedSimS: Float64Array;
  readonly kind: Int32Array;
  readonly outIndex: Int32Array;
  readonly outDistM: Float64Array;
  readonly outPatina: Float64Array;
}

/** Dense SoA spatial buffer owned by a `RingCairnLog` for zero-copy cached ticks. */
export interface CairnSpatialBuffer {
  count: number;
  version: number;
  readonly ts0: Float64Array;
  readonly s: Float64Array;
  readonly u: Float64Array;
  readonly h: Float64Array;
  readonly lastVisitedSimS: Float64Array;
  readonly kind: Int32Array;
}

/** Result slice returned by `scanCachedRecharge` (valid until the next kernel call). */
export interface CairnRechargeScanResult {
  readonly count: number;
  readonly indices: Int32Array;
}

/** Result slice returned by `scanCachedVisible` (valid until the next kernel call). */
export interface CairnVisibleScanResult {
  readonly count: number;
  readonly indices: Int32Array;
  readonly distancesM: Float64Array;
  readonly patinas: Float64Array;
}

let wasmEnabled = true;
let wasmInitAttempted = false;
let wasmInstance: CairnsWasmInstance | null = null;
let cachedOwner: CairnSpatialBuffer | null = null;
let cachedVersion = -1;

// Reusable scratch buffers for pure-TS fallback (zero per-tick allocations).
const fallbackOutIndex = new Int32Array(CAIRN_KERNEL_MAX_BATCH);
const fallbackOutDistM = new Float64Array(CAIRN_KERNEL_MAX_BATCH);
const fallbackOutPatina = new Float64Array(CAIRN_KERNEL_MAX_BATCH);

const scratchOrigin: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
const scratchTarget: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };

function ensureWasmInstance(): CairnsWasmInstance | null {
  if (!wasmEnabled) return null;
  if (wasmInitAttempted) return wasmInstance;
  wasmInitAttempted = true;
  if (
    typeof WebAssembly === 'undefined' ||
    typeof WebAssembly.Module !== 'function' ||
    typeof WebAssembly.Instance !== 'function'
  ) {
    wasmInstance = null;
    return null;
  }
  try {
    const mod = new WebAssembly.Module(DECODED_WASM_BYTES as unknown as BufferSource);
    const inst = new WebAssembly.Instance(mod);
    const exp = inst.exports as unknown as CairnsKernelExports;
    if (
      !(exp.memory instanceof WebAssembly.Memory) ||
      typeof exp.scan_recharge !== 'function' ||
      typeof exp.scan_visible !== 'function'
    ) {
      wasmInstance = null;
      return null;
    }
    const buf = exp.memory.buffer;
    wasmInstance = {
      exports: exp,
      ts0: new Float64Array(buf, OFF_TS0, CAIRN_KERNEL_MAX_BATCH),
      s: new Float64Array(buf, OFF_S, CAIRN_KERNEL_MAX_BATCH),
      u: new Float64Array(buf, OFF_U, CAIRN_KERNEL_MAX_BATCH),
      h: new Float64Array(buf, OFF_H, CAIRN_KERNEL_MAX_BATCH),
      lastVisitedSimS: new Float64Array(buf, OFF_LAST_VISITED, CAIRN_KERNEL_MAX_BATCH),
      kind: new Int32Array(buf, OFF_KIND, CAIRN_KERNEL_MAX_BATCH),
      outIndex: new Int32Array(buf, OFF_OUT_INDEX, CAIRN_KERNEL_MAX_BATCH),
      outDistM: new Float64Array(buf, OFF_OUT_DIST, CAIRN_KERNEL_MAX_BATCH),
      outPatina: new Float64Array(buf, OFF_OUT_PATINA, CAIRN_KERNEL_MAX_BATCH),
    };
  } catch {
    wasmInstance = null;
  }
  return wasmInstance;
}

/** True when WebAssembly compiled and instantiated successfully on this runtime. */
export function isCairnsWasmAvailable(): boolean {
  const prev = wasmEnabled;
  wasmEnabled = true;
  const inst = ensureWasmInstance();
  wasmEnabled = prev;
  return inst !== null;
}

/** True when the WASM kernel is both enabled and actively compiled. */
export function isCairnsWasmActive(): boolean {
  return ensureWasmInstance() !== null;
}

/** Enables or disables the WASM fast path (used by parity/fallback tests). */
export function setCairnsWasmEnabled(enabled: boolean): void {
  wasmEnabled = Boolean(enabled);
  cachedOwner = null;
  cachedVersion = -1;
}

/** Resets lazy initialization and cached buffer ownership for deterministic unit tests. */
export function resetCairnsWasmRuntimeForTest(): void {
  wasmEnabled = true;
  wasmInitAttempted = false;
  wasmInstance = null;
  cachedOwner = null;
  cachedVersion = -1;
}

/** Overflow-safe 3D Euclidean norm bit-identical to the WASM kernel's `hypot3`. */
export function hypot3(a: number, b: number, c: number): number {
  const ax = Math.abs(a);
  const ay = Math.abs(b);
  const az = Math.abs(c);
  const m = Math.max(ax, ay, az);
  if (m === 0) return 0;
  if (!Number.isFinite(m)) return m;
  const sx = ax / m;
  const sy = ay / m;
  const sz = az / m;
  return m * Math.sqrt(sx * sx + sy * sy + sz * sz);
}

/** Allocates a dense SoA spatial buffer with capacity `cap` (defaults to `CAIRN_KERNEL_MAX_BATCH`). */
export function createCairnSpatialBuffer(cap = CAIRN_KERNEL_MAX_BATCH): CairnSpatialBuffer {
  const n = Math.max(1, Math.min(CAIRN_KERNEL_MAX_BATCH, Math.floor(cap)));
  return {
    count: 0,
    version: 0,
    ts0: new Float64Array(n),
    s: new Float64Array(n),
    u: new Float64Array(n),
    h: new Float64Array(n),
    lastVisitedSimS: new Float64Array(n),
    kind: new Int32Array(n),
  };
}

function syncBufferToWasm(inst: CairnsWasmInstance, buf: CairnSpatialBuffer): void {
  if (cachedOwner === buf && cachedVersion === buf.version) return;
  const n = Math.min(buf.count, CAIRN_KERNEL_MAX_BATCH);
  if (n > 0) {
    inst.ts0.set(buf.ts0.subarray(0, n));
    inst.s.set(buf.s.subarray(0, n));
    inst.u.set(buf.u.subarray(0, n));
    inst.h.set(buf.h.subarray(0, n));
    inst.lastVisitedSimS.set(buf.lastVisitedSimS.subarray(0, n));
    inst.kind.set(buf.kind.subarray(0, n));
  }
  cachedOwner = buf;
  cachedVersion = buf.version;
}

function scanRechargePureTs(
  ts0: Float64Array,
  s: Float64Array,
  u: Float64Array,
  h: Float64Array,
  lastVisitedSimS: Float64Array,
  offset: number,
  count: number,
  origTs0: number,
  origS: number,
  origU: number,
  origH: number,
  circumferenceM: number,
  simTimeS: number,
  minAgeS: number,
  radiusSq: number,
  outIndices: Int32Array,
  outOffset: number,
): number {
  scratchOrigin.ts0 = origTs0;
  scratchOrigin.s = origS;
  scratchOrigin.u = origU;
  scratchOrigin.h = origH;

  let hits = 0;
  for (let i = 0; i < count; i++) {
    const idx = offset + i;
    if (simTimeS - (lastVisitedSimS[idx] as number) < minAgeS) continue;
    const du = (u[idx] as number) - origU;
    const duSq = du * du;
    if (duSq > radiusSq) continue;
    const dh = (h[idx] as number) - origH;
    if (duSq + dh * dh > radiusSq) continue;
    scratchTarget.ts0 = ts0[idx] as number;
    scratchTarget.s = s[idx] as number;
    scratchTarget.u = u[idx] as number;
    scratchTarget.h = h[idx] as number;
    const ds = deltaPosS(scratchOrigin, scratchTarget, circumferenceM);
    if (ds * ds + duSq + dh * dh <= radiusSq) {
      outIndices[outOffset + hits] = idx;
      hits++;
    }
  }
  return hits;
}

function scanVisiblePureTs(
  ts0: Float64Array,
  s: Float64Array,
  u: Float64Array,
  h: Float64Array,
  lastVisitedSimS: Float64Array,
  kind: Int32Array,
  offset: number,
  count: number,
  origTs0: number,
  origS: number,
  origU: number,
  origH: number,
  circumferenceM: number,
  simTimeS: number,
  trailRangeM: number,
  beaconRangeM: number,
  weatheringWindowS: number,
  outIndices: Int32Array,
  outDistM: Float64Array,
  outPatina: Float64Array,
  outOffset: number,
): number {
  scratchOrigin.ts0 = origTs0;
  scratchOrigin.s = origS;
  scratchOrigin.u = origU;
  scratchOrigin.h = origH;

  const validWindow =
    Number.isFinite(simTimeS) && Number.isFinite(weatheringWindowS) && weatheringWindowS > 0;

  let hits = 0;
  for (let i = 0; i < count; i++) {
    const idx = offset + i;
    const range = (kind[idx] as number) !== 0 ? beaconRangeM : trailRangeM;
    const du = (u[idx] as number) - origU;
    const ay = Math.abs(du);
    if (!(ay <= range)) continue;
    const dh = (h[idx] as number) - origH;
    const az = Math.abs(dh);
    if (!(az <= range)) continue;
    scratchTarget.ts0 = ts0[idx] as number;
    scratchTarget.s = s[idx] as number;
    scratchTarget.u = u[idx] as number;
    scratchTarget.h = h[idx] as number;
    const ds = deltaPosS(scratchOrigin, scratchTarget, circumferenceM);
    const ax = Math.abs(ds);
    const m = Math.max(ax, ay, az);
    if (!(m <= range)) continue;
    let distM: number;
    if (m === 0) {
      distM = 0;
    } else {
      const sx = ax / m;
      const sy = ay / m;
      const sz = az / m;
      distM = m * Math.sqrt(sx * sx + sy * sy + sz * sz);
    }
    if (!(distM <= range)) continue;

    let patina = 0;
    if (validWindow) {
      const lastVis = lastVisitedSimS[idx] as number;
      if (Number.isFinite(lastVis)) {
        const ageS = simTimeS - lastVis;
        if (ageS > 0) {
          patina = ageS / weatheringWindowS;
          if (patina > 1) patina = 1;
        }
      }
    }

    const outIdx = outOffset + hits;
    outIndices[outIdx] = idx;
    outDistM[outIdx] = distM;
    outPatina[outIdx] = patina;
    hits++;
  }
  return hits;
}

/**
 * Zero-copy cached 60 Hz proximity auto-recharge scan over `buffer`.
 * Syncs `buffer` into WASM linear memory only when `buffer.version` changes.
 */
export function scanCachedRecharge(
  buffer: CairnSpatialBuffer,
  origTs0: number,
  origS: number,
  origU: number,
  origH: number,
  circumferenceM: number,
  simTimeS: number,
  minAgeS: number,
  radiusSq: number,
): CairnRechargeScanResult {
  const n = Math.min(buffer.count, CAIRN_KERNEL_MAX_BATCH);
  if (n <= 0 || !Number.isFinite(circumferenceM) || circumferenceM <= 0) {
    return { count: 0, indices: fallbackOutIndex };
  }
  const inst = ensureWasmInstance();
  if (inst) {
    syncBufferToWasm(inst, buffer);
    const hits = inst.exports.scan_recharge(
      n,
      origTs0,
      origS,
      origU,
      origH,
      circumferenceM,
      simTimeS,
      minAgeS,
      radiusSq,
    );
    return { count: hits, indices: inst.outIndex };
  }
  const hits = scanRechargePureTs(
    buffer.ts0,
    buffer.s,
    buffer.u,
    buffer.h,
    buffer.lastVisitedSimS,
    0,
    n,
    origTs0,
    origS,
    origU,
    origH,
    circumferenceM,
    simTimeS,
    minAgeS,
    radiusSq,
    fallbackOutIndex,
    0,
  );
  return { count: hits, indices: fallbackOutIndex };
}

/**
 * Zero-copy cached visibility + distance + weathering-patina scan over `buffer`.
 * Syncs `buffer` into WASM linear memory only when `buffer.version` changes.
 */
export function scanCachedVisible(
  buffer: CairnSpatialBuffer,
  origTs0: number,
  origS: number,
  origU: number,
  origH: number,
  circumferenceM: number,
  simTimeS: number,
  trailRangeM: number,
  beaconRangeM: number,
  weatheringWindowS: number,
): CairnVisibleScanResult {
  const n = Math.min(buffer.count, CAIRN_KERNEL_MAX_BATCH);
  if (n <= 0 || !Number.isFinite(circumferenceM) || circumferenceM <= 0) {
    return {
      count: 0,
      indices: fallbackOutIndex,
      distancesM: fallbackOutDistM,
      patinas: fallbackOutPatina,
    };
  }
  const inst = ensureWasmInstance();
  if (inst) {
    syncBufferToWasm(inst, buffer);
    const hits = inst.exports.scan_visible(
      n,
      origTs0,
      origS,
      origU,
      origH,
      circumferenceM,
      simTimeS,
      trailRangeM,
      beaconRangeM,
      weatheringWindowS,
    );
    return {
      count: hits,
      indices: inst.outIndex,
      distancesM: inst.outDistM,
      patinas: inst.outPatina,
    };
  }
  const hits = scanVisiblePureTs(
    buffer.ts0,
    buffer.s,
    buffer.u,
    buffer.h,
    buffer.lastVisitedSimS,
    buffer.kind,
    0,
    n,
    origTs0,
    origS,
    origU,
    origH,
    circumferenceM,
    simTimeS,
    trailRangeM,
    beaconRangeM,
    weatheringWindowS,
    fallbackOutIndex,
    fallbackOutDistM,
    fallbackOutPatina,
    0,
  );
  return {
    count: hits,
    indices: fallbackOutIndex,
    distancesM: fallbackOutDistM,
    patinas: fallbackOutPatina,
  };
}

/**
 * Stateless batch proximity auto-recharge scan over arbitrary-length packed SoA arrays
 * (chunks transparently in slices of `CAIRN_KERNEL_MAX_BATCH = 512`).
 */
export function scanCairnRechargeBatch(
  ts0: Float64Array,
  s: Float64Array,
  u: Float64Array,
  h: Float64Array,
  lastVisitedSimS: Float64Array,
  count: number,
  origTs0: number,
  origS: number,
  origU: number,
  origH: number,
  circumferenceM: number,
  simTimeS: number,
  minAgeS: number,
  radiusSq: number,
  outIndices: Int32Array,
): number {
  const total = Math.min(
    count,
    ts0.length,
    s.length,
    u.length,
    h.length,
    lastVisitedSimS.length,
    outIndices.length,
  );
  if (total <= 0 || !Number.isFinite(circumferenceM) || circumferenceM <= 0) return 0;

  const inst = ensureWasmInstance();
  if (!inst) {
    return scanRechargePureTs(
      ts0,
      s,
      u,
      h,
      lastVisitedSimS,
      0,
      total,
      origTs0,
      origS,
      origU,
      origH,
      circumferenceM,
      simTimeS,
      minAgeS,
      radiusSq,
      outIndices,
      0,
    );
  }

  cachedOwner = null;
  cachedVersion = -1;
  let totalHits = 0;
  for (let off = 0; off < total; off += CAIRN_KERNEL_MAX_BATCH) {
    const chunk = Math.min(CAIRN_KERNEL_MAX_BATCH, total - off);
    inst.ts0.set(ts0.subarray(off, off + chunk));
    inst.s.set(s.subarray(off, off + chunk));
    inst.u.set(u.subarray(off, off + chunk));
    inst.h.set(h.subarray(off, off + chunk));
    inst.lastVisitedSimS.set(lastVisitedSimS.subarray(off, off + chunk));
    const hits = inst.exports.scan_recharge(
      chunk,
      origTs0,
      origS,
      origU,
      origH,
      circumferenceM,
      simTimeS,
      minAgeS,
      radiusSq,
    );
    for (let k = 0; k < hits; k++) {
      outIndices[totalHits++] = off + (inst.outIndex[k] as number);
    }
  }
  return totalHits;
}

/**
 * Stateless batch visibility + distance + patina scan over arbitrary-length packed SoA arrays
 * (chunks transparently in slices of `CAIRN_KERNEL_MAX_BATCH = 512`).
 */
export function scanCairnVisibleBatch(
  ts0: Float64Array,
  s: Float64Array,
  u: Float64Array,
  h: Float64Array,
  lastVisitedSimS: Float64Array,
  kind: Int32Array,
  count: number,
  origTs0: number,
  origS: number,
  origU: number,
  origH: number,
  circumferenceM: number,
  simTimeS: number,
  trailRangeM: number,
  beaconRangeM: number,
  weatheringWindowS: number,
  outIndices: Int32Array,
  outDistM: Float64Array,
  outPatina: Float64Array,
): number {
  const total = Math.min(
    count,
    ts0.length,
    s.length,
    u.length,
    h.length,
    lastVisitedSimS.length,
    kind.length,
    outIndices.length,
    outDistM.length,
    outPatina.length,
  );
  if (total <= 0 || !Number.isFinite(circumferenceM) || circumferenceM <= 0) return 0;

  const inst = ensureWasmInstance();
  if (!inst) {
    return scanVisiblePureTs(
      ts0,
      s,
      u,
      h,
      lastVisitedSimS,
      kind,
      0,
      total,
      origTs0,
      origS,
      origU,
      origH,
      circumferenceM,
      simTimeS,
      trailRangeM,
      beaconRangeM,
      weatheringWindowS,
      outIndices,
      outDistM,
      outPatina,
      0,
    );
  }

  cachedOwner = null;
  cachedVersion = -1;
  let totalHits = 0;
  for (let off = 0; off < total; off += CAIRN_KERNEL_MAX_BATCH) {
    const chunk = Math.min(CAIRN_KERNEL_MAX_BATCH, total - off);
    inst.ts0.set(ts0.subarray(off, off + chunk));
    inst.s.set(s.subarray(off, off + chunk));
    inst.u.set(u.subarray(off, off + chunk));
    inst.h.set(h.subarray(off, off + chunk));
    inst.lastVisitedSimS.set(lastVisitedSimS.subarray(off, off + chunk));
    inst.kind.set(kind.subarray(off, off + chunk));
    const hits = inst.exports.scan_visible(
      chunk,
      origTs0,
      origS,
      origU,
      origH,
      circumferenceM,
      simTimeS,
      trailRangeM,
      beaconRangeM,
      weatheringWindowS,
    );
    for (let k = 0; k < hits; k++) {
      outIndices[totalHits] = off + (inst.outIndex[k] as number);
      outDistM[totalHits] = inst.outDistM[k] as number;
      outPatina[totalHits] = inst.outPatina[k] as number;
      totalHits++;
    }
  }
  return totalHits;
}
