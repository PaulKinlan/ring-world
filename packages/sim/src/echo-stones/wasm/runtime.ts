// Zero-import WebAssembly runtime & bit-exact pure-TS fallback for `packages/sim/src/echo-stones`.
// Accelerates nearby stone queries (`RingEchoStoneLog.queryNearby`) and batched acoustic
// resonance proximity scans with static 1-page (65,536 B) linear memory, zero `memory.grow`,
// pure-JS `B64_LUT`, and clean pure-TS fallback.
import { SIM_ECHO_STONES_KERNEL_WASM_B64 } from './bytes.ts';
import { base64DecodedByteLength, decodeBase64Pure } from './decode.ts';
import { hypot2, hypot3, scanNearbyPureTs, scanResonancePureTs } from './fallback-ts.ts';

export { decodeBase64Pure, hypot2, hypot3 };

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

let decodedWasmBytes: Uint8Array | null = null;

function getDecodedWasmBytes(): Uint8Array {
  if (!decodedWasmBytes) {
    decodedWasmBytes = decodeBase64Pure(SIM_ECHO_STONES_KERNEL_WASM_B64);
  }
  return decodedWasmBytes;
}

/** Exact compiled byte length of `echo-stones-kernel.wasm` (strictly `<= 4,096 B`). */
export const ECHO_STONE_KERNEL_WASM_BYTE_LENGTH = base64DecodedByteLength(
  SIM_ECHO_STONES_KERNEL_WASM_B64,
);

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

export const ECHO_STONES_WASM_IDLE_MS = 1000;

let wasmEnabled = true;
let wasmInitAttempted = false;
let cachedModule: WebAssembly.Module | null = null;
let wasmInstance: EchoStonesWasmInstance | null = null;
let cachedOwner: EchoStoneSpatialBuffer | null = null;
let cachedVersion = -1;
let idleTimer: ReturnType<typeof setTimeout> | null = null;

function clearIdleTimer(): void {
  if (idleTimer !== null) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
}

function touchIdleTimer(): void {
  clearIdleTimer();
  if (typeof setTimeout !== 'function') return;
  const next = setTimeout(() => {
    idleTimer = null;
    disposeEchoStonesWasmInstance();
  }, ECHO_STONES_WASM_IDLE_MS);
  if (typeof next === 'object' && next !== null && 'unref' in next) {
    (next as { unref?: () => void }).unref?.();
  }
  idleTimer = next;
}

/** Releases the live 64 KiB linear memory instance on idle while retaining the compiled Module. */
export function disposeEchoStonesWasmInstance(): void {
  clearIdleTimer();
  if (wasmInstance) {
    wasmInitAttempted = false;
    wasmInstance = null;
    cachedOwner = null;
    cachedVersion = -1;
  }
}

const fallbackOutIndex = new Int32Array(ECHO_STONE_KERNEL_MAX_BATCH);
const fallbackOutDistM = new Float64Array(ECHO_STONE_KERNEL_MAX_BATCH);
const fallbackOutPatina = new Float64Array(ECHO_STONE_KERNEL_MAX_BATCH);

function ensureWasmInstance(): EchoStonesWasmInstance | null {
  if (!wasmEnabled) return null;
  if (wasmInitAttempted) {
    if (wasmInstance) touchIdleTimer();
    return wasmInstance;
  }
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
    if (!cachedModule) {
      cachedModule = new WebAssembly.Module(getDecodedWasmBytes() as unknown as BufferSource);
    }
    const inst = new WebAssembly.Instance(cachedModule);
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
    touchIdleTimer();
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
  clearIdleTimer();
  wasmEnabled = true;
  wasmInitAttempted = false;
  cachedModule = null;
  wasmInstance = null;
  cachedOwner = null;
  cachedVersion = -1;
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
