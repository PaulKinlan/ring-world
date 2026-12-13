// Zero-import WebAssembly runtime & bit-exact pure-TS fallback for `packages/sim/src/atlas`.
// Accelerates 60 Hz cached arrival detection (`stepAtlas`) and batched angular ray-cone snapping
// (`snapFeaturesOnRayBatch`) with static 1-page (65,536 B) linear memory, zero `memory.grow`,
// pure-JS `B64_LUT`, and transparent pure-TS fallback.
import { deltaPosS, type Feature, type RingPos } from '@arcward/core';
import { SIM_ATLAS_KERNEL_WASM_B64 } from './bytes.ts';

/** Maximum features processed per single WASM kernel chunk (fits in 1 static 64 KiB page). */
export const ATLAS_KERNEL_MAX_BATCH = 512;

const OFF_TS0 = 0;
const OFF_S = 4096;
const OFF_U = 8192;
const OFF_H = 12288;
const OFF_SIZE_M = 16384;
const OFF_SCORE = 20480;
const OFF_ID = 24576;
const OFF_OUT_INDEX = 28672;
const OFF_SNAP_OUT = 32768;

let b64Lut: Int16Array | null = null;

function getB64Lut(): Int16Array {
  if (b64Lut) return b64Lut;
  const lut = new Int16Array(128).fill(-1);
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < alphabet.length; i++) {
    lut[alphabet.charCodeAt(i)] = i;
  }
  b64Lut = lut;
  return lut;
}

/** Pure-JS base64 decoder matching RFC 4648 without `atob` or `Buffer`. */
export function decodeBase64Pure(b64: string): Uint8Array {
  const lut = getB64Lut();
  let len = b64.length;
  while (len > 0 && b64.charCodeAt(len - 1) === 61) len--;
  const outLen = (len * 3) >> 2;
  const out = new Uint8Array(outLen);
  let outPos = 0;
  let bits = 0;
  let bitCount = 0;
  for (let i = 0; i < len; i++) {
    const code = b64.charCodeAt(i);
    const val = code < 128 ? (lut[code] ?? -1) : -1;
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

let decodedWasmBytes: Uint8Array | null = null;

function getDecodedWasmBytes(): Uint8Array {
  if (!decodedWasmBytes) {
    decodedWasmBytes = decodeBase64Pure(SIM_ATLAS_KERNEL_WASM_B64);
  }
  return decodedWasmBytes;
}

/** Exact compiled byte length of `atlas-kernel.wasm` (strictly `<= 4,096 B`). */
export const ATLAS_KERNEL_WASM_BYTE_LENGTH = (() => {
  let end = SIM_ATLAS_KERNEL_WASM_B64.length;
  while (end > 0 && SIM_ATLAS_KERNEL_WASM_B64.charCodeAt(end - 1) === 61) end--;
  return (end * 3) >> 2;
})();

interface AtlasKernelExports {
  readonly memory: WebAssembly.Memory;
  scan_arrivals(
    count: number,
    posTs0: number,
    posS: number,
    posU: number,
    footH: number,
    circumferenceM: number,
    maxArrivalAltM: number,
  ): number;
  snap_ray(
    count: number,
    origTs0: number,
    origS: number,
    origU: number,
    origH: number,
    dx: number,
    dy: number,
    dz: number,
    circumferenceM: number,
    hasHitLimit: number,
    hitDistM: number,
    cosLimit: number,
  ): number;
}

interface AtlasWasmInstance {
  readonly exports: AtlasKernelExports;
  readonly ts0: Float64Array;
  readonly s: Float64Array;
  readonly u: Float64Array;
  readonly h: Float64Array;
  readonly sizeM: Float64Array;
  readonly score: Float64Array;
  readonly id: Float64Array;
  readonly outIndex: Int32Array;
  readonly snapOut: Float64Array;
}

/** Dense SoA spatial buffer owned by `AtlasRuntime` for zero-copy 60 Hz cached arrival checks. */
export interface AtlasFeatureBuffer {
  count: number;
  version: number;
  readonly ts0: Float64Array;
  readonly s: Float64Array;
  readonly u: Float64Array;
  readonly h: Float64Array;
  readonly sizeM: Float64Array;
}

export interface AtlasArrivalScanResult {
  readonly count: number;
  readonly indices: Int32Array;
}

let wasmEnabled = true;
let wasmInitAttempted = false;
let wasmInstance: AtlasWasmInstance | null = null;
let cachedOwner: AtlasFeatureBuffer | null = null;
let cachedVersion = -1;

let fallbackOutIndex = new Int32Array(ATLAS_KERNEL_MAX_BATCH);

const scratchOrigin: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
const scratchTarget: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };

function ensureFallbackCapacity(cap: number): Int32Array {
  if (fallbackOutIndex.length < cap) {
    fallbackOutIndex = new Int32Array(cap);
  }
  return fallbackOutIndex;
}

function ensureWasmInstance(): AtlasWasmInstance | null {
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
    const mod = new WebAssembly.Module(getDecodedWasmBytes() as unknown as BufferSource);
    const inst = new WebAssembly.Instance(mod);
    const exp = inst.exports as unknown as AtlasKernelExports;
    if (
      !(exp.memory instanceof WebAssembly.Memory) ||
      typeof exp.scan_arrivals !== 'function' ||
      typeof exp.snap_ray !== 'function'
    ) {
      wasmInstance = null;
      return null;
    }
    const buf = exp.memory.buffer;
    wasmInstance = {
      exports: exp,
      ts0: new Float64Array(buf, OFF_TS0, ATLAS_KERNEL_MAX_BATCH),
      s: new Float64Array(buf, OFF_S, ATLAS_KERNEL_MAX_BATCH),
      u: new Float64Array(buf, OFF_U, ATLAS_KERNEL_MAX_BATCH),
      h: new Float64Array(buf, OFF_H, ATLAS_KERNEL_MAX_BATCH),
      sizeM: new Float64Array(buf, OFF_SIZE_M, ATLAS_KERNEL_MAX_BATCH),
      score: new Float64Array(buf, OFF_SCORE, ATLAS_KERNEL_MAX_BATCH),
      id: new Float64Array(buf, OFF_ID, ATLAS_KERNEL_MAX_BATCH),
      outIndex: new Int32Array(buf, OFF_OUT_INDEX, ATLAS_KERNEL_MAX_BATCH),
      snapOut: new Float64Array(buf, OFF_SNAP_OUT, 4),
    };
  } catch {
    wasmInstance = null;
  }
  return wasmInstance;
}

/** True when WebAssembly compiled and instantiated successfully on this runtime. */
export function isAtlasWasmAvailable(): boolean {
  const prev = wasmEnabled;
  wasmEnabled = true;
  const inst = ensureWasmInstance();
  wasmEnabled = prev;
  return inst !== null;
}

/** True when the WASM kernel is enabled and actively compiled. */
export function isAtlasWasmActive(): boolean {
  return ensureWasmInstance() !== null;
}

/** Enables or disables the WASM fast path (used by parity and fallback tests). */
export function setAtlasWasmEnabled(enabled: boolean): void {
  wasmEnabled = Boolean(enabled);
  cachedOwner = null;
  cachedVersion = -1;
}

/** Resets lazy initialization and cached buffer ownership for deterministic unit tests. */
export function resetAtlasWasmRuntimeForTest(): void {
  wasmEnabled = true;
  wasmInitAttempted = false;
  wasmInstance = null;
  cachedOwner = null;
  cachedVersion = -1;
}

/** Overflow-safe 2D Euclidean norm matching `atlas-kernel.wat` (`0`-ULP). */
export function hypot2(a: number, b: number): number {
  const ax = Math.abs(a);
  const ay = Math.abs(b);
  const m = Math.max(ax, ay);
  if (m === 0) return 0;
  if (!Number.isFinite(m)) return m;
  const sx = ax / m;
  const sy = ay / m;
  return m * Math.sqrt(sx * sx + sy * sy);
}

/** Overflow-safe 3D Euclidean norm matching `atlas-kernel.wat` (`0`-ULP). */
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

/** Allocates a dense SoA feature buffer for cached 60 Hz arrival scans. */
export function createAtlasFeatureBuffer(cap = 64): AtlasFeatureBuffer {
  const n = Math.max(16, Math.floor(cap));
  return {
    count: 0,
    version: 0,
    ts0: new Float64Array(n),
    s: new Float64Array(n),
    u: new Float64Array(n),
    h: new Float64Array(n),
    sizeM: new Float64Array(n),
  };
}

function syncSmallBufferToWasm(inst: AtlasWasmInstance, buf: AtlasFeatureBuffer, n: number): void {
  if (cachedOwner === buf && cachedVersion === buf.version) return;
  if (n > 0) {
    inst.ts0.set(buf.ts0.subarray(0, n));
    inst.s.set(buf.s.subarray(0, n));
    inst.u.set(buf.u.subarray(0, n));
    inst.h.set(buf.h.subarray(0, n));
    inst.sizeM.set(buf.sizeM.subarray(0, n));
  }
  cachedOwner = buf;
  cachedVersion = buf.version;
}

function scanArrivalsPureTs(
  ts0: Float64Array,
  s: Float64Array,
  u: Float64Array,
  h: Float64Array,
  sizeM: Float64Array,
  count: number,
  posTs0: number,
  posS: number,
  posU: number,
  footH: number,
  circumferenceM: number,
  maxArrivalAltM: number,
  outIndices: Int32Array,
): number {
  if (count <= 0 || !Number.isFinite(footH)) return 0;
  scratchOrigin.ts0 = posTs0;
  scratchOrigin.s = posS;
  scratchOrigin.u = posU;
  scratchOrigin.h = footH;

  let hits = 0;
  for (let i = 0; i < count; i++) {
    const rawSize = sizeM[i] as number;
    const safeSize = Number.isFinite(rawSize) && rawSize > 0 ? rawSize : 0;
    const fh = h[i] as number;
    if (!Number.isFinite(fh)) continue;
    const maxVertM = Math.min(maxArrivalAltM, Math.max(8, safeSize));
    if (!(Math.abs(footH - fh) <= maxVertM)) continue;

    const du = (u[i] as number) - posU;
    if (!(Math.abs(du) <= safeSize)) continue;
    scratchTarget.ts0 = ts0[i] as number;
    scratchTarget.s = s[i] as number;
    const ds = deltaPosS(scratchOrigin, scratchTarget, circumferenceM);
    if (!(Math.abs(ds) <= safeSize)) continue;
    if (!(hypot2(ds, du) <= rawSize)) continue;

    outIndices[hits++] = i;
  }
  return hits;
}

/** Zero-copy cached 60 Hz player arrival scan over `buffer` (supports arbitrary counts cleanly). */
export function scanCachedAtlasArrivals(
  buffer: AtlasFeatureBuffer,
  posTs0: number,
  posS: number,
  posU: number,
  footH: number,
  circumferenceM: number,
  maxArrivalAltM: number,
): AtlasArrivalScanResult {
  const n = buffer.count;
  if (n <= 0 || !Number.isFinite(circumferenceM) || !(circumferenceM > 0)) {
    return { count: 0, indices: fallbackOutIndex };
  }
  const inst = ensureWasmInstance();
  if (inst && n <= ATLAS_KERNEL_MAX_BATCH) {
    syncSmallBufferToWasm(inst, buffer, n);
    const hits = inst.exports.scan_arrivals(
      n,
      posTs0,
      posS,
      posU,
      footH,
      circumferenceM,
      maxArrivalAltM,
    );
    return { count: hits, indices: inst.outIndex };
  }

  const out = ensureFallbackCapacity(n);
  if (inst) {
    cachedOwner = null;
    cachedVersion = -1;
    let totalHits = 0;
    for (let off = 0; off < n; off += ATLAS_KERNEL_MAX_BATCH) {
      const chunk = Math.min(ATLAS_KERNEL_MAX_BATCH, n - off);
      inst.ts0.set(buffer.ts0.subarray(off, off + chunk));
      inst.s.set(buffer.s.subarray(off, off + chunk));
      inst.u.set(buffer.u.subarray(off, off + chunk));
      inst.h.set(buffer.h.subarray(off, off + chunk));
      inst.sizeM.set(buffer.sizeM.subarray(off, off + chunk));
      const hits = inst.exports.scan_arrivals(
        chunk,
        posTs0,
        posS,
        posU,
        footH,
        circumferenceM,
        maxArrivalAltM,
      );
      for (let k = 0; k < hits; k++) {
        out[totalHits++] = off + (inst.outIndex[k] as number);
      }
    }
    return { count: totalHits, indices: out };
  }

  const hits = scanArrivalsPureTs(
    buffer.ts0,
    buffer.s,
    buffer.u,
    buffer.h,
    buffer.sizeM,
    n,
    posTs0,
    posS,
    posU,
    footH,
    circumferenceM,
    maxArrivalAltM,
    out,
  );
  return { count: hits, indices: out };
}

/**
 * Vectorized angular ray-cone feature snap across SoA arrays (`512` per chunk).
 * Matches `snapFeatureOnRay` at 0-ULP `Object.is` parity; returns winning slot index or `-1`.
 */
export function snapFeaturesOnRayBatch(
  ts0: Float64Array,
  s: Float64Array,
  u: Float64Array,
  h: Float64Array,
  sizeM: Float64Array,
  score: Float64Array,
  id: Float64Array,
  count: number,
  origTs0: number,
  origS: number,
  origU: number,
  origH: number,
  dx: number,
  dy: number,
  dz: number,
  circumferenceM: number,
  hasHitLimit: boolean,
  hitDistM: number,
  cosLimit: number,
): number {
  const total = Math.min(
    count,
    ts0.length,
    s.length,
    u.length,
    h.length,
    sizeM.length,
    score.length,
    id.length,
  );
  if (total <= 0 || !Number.isFinite(circumferenceM) || !(circumferenceM > 0)) return -1;

  const inst = ensureWasmInstance();
  if (!inst) {
    scratchOrigin.ts0 = origTs0;
    scratchOrigin.s = origS;
    scratchOrigin.u = origU;
    scratchOrigin.h = origH;

    let bestIdx = -1;
    let bestScore = Number.NEGATIVE_INFINITY;
    let bestCos = Number.NEGATIVE_INFINITY;
    let bestDist = Number.POSITIVE_INFINITY;
    let bestId = Number.POSITIVE_INFINITY;

    for (let i = 0; i < total; i++) {
      const fScore = score[i] as number;
      if (!Number.isFinite(fScore)) continue;
      if (bestIdx >= 0 && fScore < bestScore) continue;
      const fTs0 = ts0[i] as number;
      const fS = s[i] as number;
      const fU = u[i] as number;
      const fH = h[i] as number;
      if (
        !Number.isFinite(fTs0) ||
        !Number.isFinite(fS) ||
        !Number.isFinite(fU) ||
        !Number.isFinite(fH)
      ) {
        continue;
      }
      scratchTarget.ts0 = fTs0;
      scratchTarget.s = fS;
      const ds = deltaPosS(scratchOrigin, scratchTarget, circumferenceM);
      const du = fU - origU;
      const dh = fH - origH;
      const dist = hypot3(ds, du, dh);
      if (!Number.isFinite(dist) || !(dist > 1e-3)) continue;
      if (hasHitLimit) {
        const rawSize = sizeM[i] as number;
        const safeSize = Number.isFinite(rawSize) && rawSize > 0 ? rawSize : 0;
        if (dist > hitDistM + Math.max(safeSize, 25)) continue;
      }
      const cosAngle = (ds / dist) * dx + (du / dist) * dy + (dh / dist) * dz;
      if (!(cosAngle >= cosLimit)) continue;

      const fId = id[i] as number;
      if (
        bestIdx < 0 ||
        fScore > bestScore ||
        (fScore === bestScore &&
          (cosAngle > bestCos ||
            (cosAngle === bestCos && (dist < bestDist || (dist === bestDist && fId < bestId)))))
      ) {
        bestIdx = i;
        bestScore = fScore;
        bestCos = cosAngle;
        bestDist = dist;
        bestId = fId;
      }
    }
    return bestIdx;
  }

  cachedOwner = null;
  cachedVersion = -1;
  let bestIdx = -1;
  let bestScore = Number.NEGATIVE_INFINITY;
  let bestCos = Number.NEGATIVE_INFINITY;
  let bestDist = Number.POSITIVE_INFINITY;
  let bestId = Number.POSITIVE_INFINITY;
  const hitLimitFlag = hasHitLimit ? 1 : 0;

  for (let off = 0; off < total; off += ATLAS_KERNEL_MAX_BATCH) {
    const chunk = Math.min(ATLAS_KERNEL_MAX_BATCH, total - off);
    inst.ts0.set(ts0.subarray(off, off + chunk));
    inst.s.set(s.subarray(off, off + chunk));
    inst.u.set(u.subarray(off, off + chunk));
    inst.h.set(h.subarray(off, off + chunk));
    inst.sizeM.set(sizeM.subarray(off, off + chunk));
    inst.score.set(score.subarray(off, off + chunk));
    inst.id.set(id.subarray(off, off + chunk));

    const localIdx = inst.exports.snap_ray(
      chunk,
      origTs0,
      origS,
      origU,
      origH,
      dx,
      dy,
      dz,
      circumferenceM,
      hitLimitFlag,
      hitDistM,
      cosLimit,
    );
    if (localIdx < 0) continue;

    const cScore = inst.snapOut[0] as number;
    const cCos = inst.snapOut[1] as number;
    const cDist = inst.snapOut[2] as number;
    const cId = inst.snapOut[3] as number;
    if (
      bestIdx < 0 ||
      cScore > bestScore ||
      (cScore === bestScore &&
        (cCos > bestCos ||
          (cCos === bestCos && (cDist < bestDist || (cDist === bestDist && cId < bestId)))))
    ) {
      bestIdx = off + localIdx;
      bestScore = cScore;
      bestCos = cCos;
      bestDist = cDist;
      bestId = cId;
    }
  }
  return bestIdx;
}

let tmpTs0 = new Float64Array(64);
let tmpS = new Float64Array(64);
let tmpU = new Float64Array(64);
let tmpH = new Float64Array(64);
let tmpSize = new Float64Array(64);
let tmpScore = new Float64Array(64);
let tmpId = new Float64Array(64);

/** Packs `candidates` into reusable scratch SoA arrays and snaps via WASM (`candidates.length >= 24`). */
export function snapObjectCandidatesWasm(
  candidates: readonly Feature[],
  origTs0: number,
  origS: number,
  origU: number,
  origH: number,
  dx: number,
  dy: number,
  dz: number,
  circumferenceM: number,
  hasHitLimit: boolean,
  hitDistM: number,
  cosLimit: number,
): Feature | null {
  const len = candidates.length;
  if (tmpTs0.length < len) {
    tmpTs0 = new Float64Array(len);
    tmpS = new Float64Array(len);
    tmpU = new Float64Array(len);
    tmpH = new Float64Array(len);
    tmpSize = new Float64Array(len);
    tmpScore = new Float64Array(len);
    tmpId = new Float64Array(len);
  }
  for (let i = 0; i < len; i++) {
    const f = candidates[i] as Feature | null | undefined;
    if (!f?.pos) {
      tmpScore[i] = Number.NaN;
      continue;
    }
    tmpTs0[i] = f.pos.ts0;
    tmpS[i] = f.pos.s;
    tmpU[i] = f.pos.u;
    tmpH[i] = f.pos.h;
    tmpSize[i] = f.sizeM;
    tmpScore[i] = f.score;
    tmpId[i] = f.id;
  }
  const win = snapFeaturesOnRayBatch(
    tmpTs0,
    tmpS,
    tmpU,
    tmpH,
    tmpSize,
    tmpScore,
    tmpId,
    len,
    origTs0,
    origS,
    origU,
    origH,
    dx,
    dy,
    dz,
    circumferenceM,
    hasHitLimit,
    hitDistM,
    cosLimit,
  );
  return win >= 0 ? (candidates[win] as Feature) : null;
}
