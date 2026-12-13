// Zero-import WebAssembly runtime & bit-exact pure-TS fallback for `packages/sim/src/echo-stones`.
// Accelerates nearby stone queries (`RingEchoStoneLog.queryNearby`) and batched acoustic
// resonance proximity scans with static 1-page (65,536 B) linear memory, zero `memory.grow`,
// pure-JS `B64_LUT`, and clean pure-TS fallback.
import { deltaPosS, type RingPos } from '@arcward/core';
import { SIM_ECHO_STONES_KERNEL_WASM_B64 } from './bytes.ts';

/** Maximum echo stones processed per single WASM kernel invocation (fits in static 1-page memory). */
export const ECHO_STONE_KERNEL_MAX_BATCH = 512;

const OFF_TS0 = 0;
const OFF_S = 4096;
const OFF_U = 8192;
const OFF_H = 12288;
const OFF_CREATED_SIM_S = 16384;
const OFF_OUT_INDEX = 20480;
const OFF_OUT_DIST = 22528;
const OFF_OUT_PATINA = 26624;
const OFF_OUT_GAIN = 30720;
const OFF_OUT_PAN = 34816;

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
    decodedWasmBytes = decodeBase64Pure(SIM_ECHO_STONES_KERNEL_WASM_B64);
  }
  return decodedWasmBytes;
}

/** Exact compiled byte length of `echo-stones-kernel.wasm` (strictly `<= 4,096 B`). */
export const ECHO_STONE_KERNEL_WASM_BYTE_LENGTH = (() => {
  let end = SIM_ECHO_STONES_KERNEL_WASM_B64.length;
  while (end > 0 && SIM_ECHO_STONES_KERNEL_WASM_B64.charCodeAt(end - 1) === 61) end--;
  return (end * 3) >> 2;
})();

interface EchoStonesKernelExports {
  readonly memory: WebAssembly.Memory;
  scan_nearby(
    count: number,
    origTs0: number,
    origS: number,
    origU: number,
    origH: number,
    circumferenceM: number,
    simTimeS: number,
    maxDistM: number,
    weatheringWindowS: number,
  ): number;
  scan_resonance(
    count: number,
    origTs0: number,
    origS: number,
    origU: number,
    origH: number,
    circumferenceM: number,
    simTimeS: number,
    rx: number,
    ry: number,
    audibleRangeM: number,
    humRangeM: number,
    weatheringWindowS: number,
  ): number;
}

interface EchoStonesWasmInstance {
  readonly exports: EchoStonesKernelExports;
  readonly ts0: Float64Array;
  readonly s: Float64Array;
  readonly u: Float64Array;
  readonly h: Float64Array;
  readonly createdSimS: Float64Array;
  readonly outIndex: Int32Array;
  readonly outDistM: Float64Array;
  readonly outPatina: Float64Array;
  readonly outGain: Float64Array;
  readonly outPan: Float64Array;
}

/** Dense SoA spatial buffer owned by `RingEchoStoneLog` for zero-copy cached scans. */
export interface EchoStoneSpatialBuffer {
  count: number;
  version: number;
  readonly ts0: Float64Array;
  readonly s: Float64Array;
  readonly u: Float64Array;
  readonly h: Float64Array;
  readonly createdSimS: Float64Array;
}

export interface EchoStoneNearbyScanResult {
  readonly count: number;
  readonly indices: Int32Array;
  readonly distancesM: Float64Array;
  readonly patinas: Float64Array;
}

let wasmEnabled = true;
let wasmInitAttempted = false;
let wasmInstance: EchoStonesWasmInstance | null = null;
let cachedOwner: EchoStoneSpatialBuffer | null = null;
let cachedVersion = -1;

const fallbackOutIndex = new Int32Array(ECHO_STONE_KERNEL_MAX_BATCH);
const fallbackOutDistM = new Float64Array(ECHO_STONE_KERNEL_MAX_BATCH);
const fallbackOutPatina = new Float64Array(ECHO_STONE_KERNEL_MAX_BATCH);

const scratchOrigin: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
const scratchTarget: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };

function ensureWasmInstance(): EchoStonesWasmInstance | null {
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
    const exp = inst.exports as unknown as EchoStonesKernelExports;
    if (
      !(exp.memory instanceof WebAssembly.Memory) ||
      typeof exp.scan_nearby !== 'function' ||
      typeof exp.scan_resonance !== 'function'
    ) {
      wasmInstance = null;
      return null;
    }
    const buf = exp.memory.buffer;
    wasmInstance = {
      exports: exp,
      ts0: new Float64Array(buf, OFF_TS0, ECHO_STONE_KERNEL_MAX_BATCH),
      s: new Float64Array(buf, OFF_S, ECHO_STONE_KERNEL_MAX_BATCH),
      u: new Float64Array(buf, OFF_U, ECHO_STONE_KERNEL_MAX_BATCH),
      h: new Float64Array(buf, OFF_H, ECHO_STONE_KERNEL_MAX_BATCH),
      createdSimS: new Float64Array(buf, OFF_CREATED_SIM_S, ECHO_STONE_KERNEL_MAX_BATCH),
      outIndex: new Int32Array(buf, OFF_OUT_INDEX, ECHO_STONE_KERNEL_MAX_BATCH),
      outDistM: new Float64Array(buf, OFF_OUT_DIST, ECHO_STONE_KERNEL_MAX_BATCH),
      outPatina: new Float64Array(buf, OFF_OUT_PATINA, ECHO_STONE_KERNEL_MAX_BATCH),
      outGain: new Float64Array(buf, OFF_OUT_GAIN, ECHO_STONE_KERNEL_MAX_BATCH),
      outPan: new Float64Array(buf, OFF_OUT_PAN, ECHO_STONE_KERNEL_MAX_BATCH),
    };
  } catch {
    wasmInstance = null;
  }
  return wasmInstance;
}

/** True when WebAssembly compiled and instantiated successfully on this runtime. */
export function isEchoStonesWasmAvailable(): boolean {
  const prev = wasmEnabled;
  wasmEnabled = true;
  const inst = ensureWasmInstance();
  wasmEnabled = prev;
  return inst !== null;
}

/** True when the WASM kernel is enabled and actively compiled. */
export function isEchoStonesWasmActive(): boolean {
  return ensureWasmInstance() !== null;
}

/** Enables or disables the WASM fast path (used by parity and fallback tests). */
export function setEchoStonesWasmEnabled(enabled: boolean): void {
  wasmEnabled = Boolean(enabled);
  cachedOwner = null;
  cachedVersion = -1;
}

/** Resets lazy initialization and cached buffer ownership for deterministic unit tests. */
export function resetEchoStonesWasmRuntimeForTest(): void {
  wasmEnabled = true;
  wasmInitAttempted = false;
  wasmInstance = null;
  cachedOwner = null;
  cachedVersion = -1;
}

/** Overflow-safe 2D Euclidean norm matching `echo-stones-kernel.wat` (`0`-ULP). */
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

/** Overflow-safe 3D Euclidean norm matching `echo-stones-kernel.wat` (`0`-ULP). */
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

/** Allocates a dense SoA spatial buffer with capacity `cap` (clamped to `512`). */
export function createEchoStoneSpatialBuffer(
  cap = ECHO_STONE_KERNEL_MAX_BATCH,
): EchoStoneSpatialBuffer {
  const n = Math.max(1, Math.min(ECHO_STONE_KERNEL_MAX_BATCH, Math.floor(cap)));
  return {
    count: 0,
    version: 0,
    ts0: new Float64Array(n),
    s: new Float64Array(n),
    u: new Float64Array(n),
    h: new Float64Array(n),
    createdSimS: new Float64Array(n),
  };
}

function syncBufferToWasm(inst: EchoStonesWasmInstance, buf: EchoStoneSpatialBuffer): void {
  if (cachedOwner === buf && cachedVersion === buf.version) return;
  const n = Math.min(buf.count, ECHO_STONE_KERNEL_MAX_BATCH);
  if (n > 0) {
    inst.ts0.set(buf.ts0.subarray(0, n));
    inst.s.set(buf.s.subarray(0, n));
    inst.u.set(buf.u.subarray(0, n));
    inst.h.set(buf.h.subarray(0, n));
    inst.createdSimS.set(buf.createdSimS.subarray(0, n));
  }
  cachedOwner = buf;
  cachedVersion = buf.version;
}

function scanNearbyPureTs(
  ts0: Float64Array,
  s: Float64Array,
  u: Float64Array,
  h: Float64Array,
  createdSimS: Float64Array,
  count: number,
  origTs0: number,
  origS: number,
  origU: number,
  origH: number,
  circumferenceM: number,
  simTimeS: number,
  maxDistM: number,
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
    const du = (u[i] as number) - origU;
    if (!(Math.abs(du) <= maxDistM)) continue;
    const dh = (h[i] as number) - origH;
    if (!(Math.abs(dh) <= maxDistM)) continue;
    scratchTarget.ts0 = ts0[i] as number;
    scratchTarget.s = s[i] as number;
    scratchTarget.u = u[i] as number;
    scratchTarget.h = h[i] as number;
    const ds = deltaPosS(scratchOrigin, scratchTarget, circumferenceM);
    if (!(Math.abs(ds) <= maxDistM)) continue;
    const distM = hypot3(ds, du, dh);
    if (!(distM <= maxDistM)) continue;

    let patina = 0;
    if (validWindow) {
      const created = createdSimS[i] as number;
      if (Number.isFinite(created)) {
        const ageS = simTimeS - created;
        if (ageS > 0) patina = Math.min(1, ageS / weatheringWindowS);
      }
    }

    const outIdx = outOffset + hits;
    outIndices[outIdx] = i;
    outDistM[outIdx] = distM;
    outPatina[outIdx] = patina;
    hits++;
  }
  return hits;
}

function scanResonancePureTs(
  ts0: Float64Array,
  s: Float64Array,
  u: Float64Array,
  h: Float64Array,
  createdSimS: Float64Array,
  count: number,
  origTs0: number,
  origS: number,
  origU: number,
  origH: number,
  circumferenceM: number,
  simTimeS: number,
  rx: number,
  ry: number,
  audibleRangeM: number,
  humRangeM: number,
  weatheringWindowS: number,
  outIndices: Int32Array,
  outDistM: Float64Array,
  outPatina: Float64Array,
  outGain: Float64Array,
  outPan: Float64Array,
  outOffset: number,
): number {
  if (audibleRangeM <= 0) return 0;
  scratchOrigin.ts0 = origTs0;
  scratchOrigin.s = origS;
  scratchOrigin.u = origU;
  scratchOrigin.h = origH;

  const validWindow =
    Number.isFinite(simTimeS) && Number.isFinite(weatheringWindowS) && weatheringWindowS > 0;
  let hits = 0;

  for (let i = 0; i < count; i++) {
    const du = (u[i] as number) - origU;
    if (!(Math.abs(du) <= audibleRangeM)) continue;
    const dh = (h[i] as number) - origH;
    if (!(Math.abs(dh) <= audibleRangeM)) continue;
    scratchTarget.ts0 = ts0[i] as number;
    scratchTarget.s = s[i] as number;
    scratchTarget.u = u[i] as number;
    scratchTarget.h = h[i] as number;
    const ds = deltaPosS(scratchOrigin, scratchTarget, circumferenceM);
    if (!(Math.abs(ds) <= audibleRangeM)) continue;
    const distM = hypot3(ds, du, dh);
    if (!(distM <= audibleRangeM)) continue;

    let patina = 0;
    if (validWindow) {
      const created = createdSimS[i] as number;
      if (Number.isFinite(created)) {
        const ageS = simTimeS - created;
        if (ageS > 0) patina = Math.min(1, ageS / weatheringWindowS);
      }
    }

    const tBase = Math.max(0, 1 - distM / audibleRangeM);
    let gain = tBase * tBase;
    if (humRangeM > 0 && distM <= humRangeM) {
      const tHum = 1 - distM / humRangeM;
      gain = Math.min(1, gain + 0.25 * (tHum * tHum));
    }
    gain *= 1 - 0.15 * patina;

    const horiz = hypot2(ds, du);
    let pan = 0;
    if (horiz > 1e-6) {
      const raw = (ds * rx + du * ry) / horiz;
      if (Number.isFinite(raw)) {
        pan = Math.max(-1, Math.min(1, raw));
        if (pan === 0) pan = 0;
      }
    }

    const outIdx = outOffset + hits;
    outIndices[outIdx] = i;
    outDistM[outIdx] = distM;
    outPatina[outIdx] = patina;
    outGain[outIdx] = gain;
    outPan[outIdx] = pan;
    hits++;
  }
  return hits;
}

/** Zero-copy cached nearby Echo-Stone scan for `RingEchoStoneLog.queryNearby`. */
export function scanCachedEchoStonesNearby(
  buffer: EchoStoneSpatialBuffer,
  origTs0: number,
  origS: number,
  origU: number,
  origH: number,
  circumferenceM: number,
  simTimeS: number,
  maxDistM: number,
  weatheringWindowS: number,
): EchoStoneNearbyScanResult {
  const n = Math.min(buffer.count, ECHO_STONE_KERNEL_MAX_BATCH);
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
    const hits = inst.exports.scan_nearby(
      n,
      origTs0,
      origS,
      origU,
      origH,
      circumferenceM,
      simTimeS,
      maxDistM,
      weatheringWindowS,
    );
    return {
      count: hits,
      indices: inst.outIndex,
      distancesM: inst.outDistM,
      patinas: inst.outPatina,
    };
  }
  const hits = scanNearbyPureTs(
    buffer.ts0,
    buffer.s,
    buffer.u,
    buffer.h,
    buffer.createdSimS,
    n,
    origTs0,
    origS,
    origU,
    origH,
    circumferenceM,
    simTimeS,
    maxDistM,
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

/** Stateless batched acoustic resonance + hum + stereo pan scan (chunks of `512`). */
export function scanEchoStonesResonanceBatch(
  ts0: Float64Array,
  s: Float64Array,
  u: Float64Array,
  h: Float64Array,
  createdSimS: Float64Array,
  count: number,
  origTs0: number,
  origS: number,
  origU: number,
  origH: number,
  circumferenceM: number,
  simTimeS: number,
  rx: number,
  ry: number,
  audibleRangeM: number,
  humRangeM: number,
  weatheringWindowS: number,
  outIndices: Int32Array,
  outDistM: Float64Array,
  outPatina: Float64Array,
  outGain: Float64Array,
  outPan: Float64Array,
): number {
  const total = Math.min(
    count,
    ts0.length,
    s.length,
    u.length,
    h.length,
    createdSimS.length,
    outIndices.length,
    outDistM.length,
    outPatina.length,
    outGain.length,
    outPan.length,
  );
  if (total <= 0 || !Number.isFinite(circumferenceM) || circumferenceM <= 0 || audibleRangeM <= 0) {
    return 0;
  }

  const inst = ensureWasmInstance();
  if (!inst) {
    return scanResonancePureTs(
      ts0,
      s,
      u,
      h,
      createdSimS,
      total,
      origTs0,
      origS,
      origU,
      origH,
      circumferenceM,
      simTimeS,
      rx,
      ry,
      audibleRangeM,
      humRangeM,
      weatheringWindowS,
      outIndices,
      outDistM,
      outPatina,
      outGain,
      outPan,
      0,
    );
  }

  cachedOwner = null;
  cachedVersion = -1;
  let totalHits = 0;
  for (let off = 0; off < total; off += ECHO_STONE_KERNEL_MAX_BATCH) {
    const chunk = Math.min(ECHO_STONE_KERNEL_MAX_BATCH, total - off);
    inst.ts0.set(ts0.subarray(off, off + chunk));
    inst.s.set(s.subarray(off, off + chunk));
    inst.u.set(u.subarray(off, off + chunk));
    inst.h.set(h.subarray(off, off + chunk));
    inst.createdSimS.set(createdSimS.subarray(off, off + chunk));
    const hits = inst.exports.scan_resonance(
      chunk,
      origTs0,
      origS,
      origU,
      origH,
      circumferenceM,
      simTimeS,
      rx,
      ry,
      audibleRangeM,
      humRangeM,
      weatheringWindowS,
    );
    for (let k = 0; k < hits; k++) {
      outIndices[totalHits] = off + (inst.outIndex[k] as number);
      outDistM[totalHits] = inst.outDistM[k] as number;
      outPatina[totalHits] = inst.outPatina[k] as number;
      outGain[totalHits] = inst.outGain[k] as number;
      outPan[totalHits] = inst.outPan[k] as number;
      totalHits++;
    }
  }
  return totalHits;
}
