// Zero-import WebAssembly runtime & bit-exact pure-TS fallback for `packages/sim/src/artifacts`.
// Accelerates batch RK2 bottle advection (`advectUniformBatch`), artifact visibility queries
// (`scanCachedVisible`), and stereo wind-chime audio scans (`scanCachedAudibleChimes`) with
// static 1-page (65,536 B) linear memory, zero `memory.grow`, pure-JS `B64_LUT`, and clean
// pure-TS fallback when WebAssembly is absent or blocked.
import { SIM_ARTIFACTS_KERNEL_WASM_B64 } from './bytes.ts';
import { base64DecodedByteLength, decodeBase64Pure } from './decode.ts';
import {
  advectUniformPureTs,
  hypot2,
  hypot3,
  scanAudiblePureTs,
  scanVisiblePureTs,
} from './fallback-ts.ts';
import {
  ARTIFACT_KERNEL_MAX_BATCH,
  type ArtifactSpatialBuffer,
  type ArtifactsKernelExports,
  type ArtifactsWasmInstance,
  type ArtifactVisibleScanResult,
  type AudibleChimeScanResult,
  createArtifactSpatialBuffer,
} from './types.ts';

export {
  ARTIFACT_KERNEL_MAX_BATCH,
  type ArtifactSpatialBuffer,
  type ArtifactVisibleScanResult,
  type AudibleChimeScanResult,
  createArtifactSpatialBuffer,
  decodeBase64Pure,
  hypot2,
  hypot3,
};

const OFF_TS0 = 0;
const OFF_S = 2048;
const OFF_U = 4096;
const OFF_H = 6144;
const OFF_AUX_A = 8192;
const OFF_LAST_SIM = 10240;
const OFF_AUX_I = 12288;
const OFF_STATE = 13312;
const OFF_OUT_INDEX = 14336;
const OFF_OUT_DIST = 15360;
const OFF_OUT_PATINA = 17408;
const OFF_OUT_GAIN = 19456;
const OFF_OUT_PAN = 21504;

let decodedWasmBytes: Uint8Array | null = null;

function getDecodedWasmBytes(): Uint8Array {
  if (!decodedWasmBytes) {
    decodedWasmBytes = decodeBase64Pure(SIM_ARTIFACTS_KERNEL_WASM_B64);
  }
  return decodedWasmBytes;
}

/** Exact compiled byte length of `artifacts-kernel.wasm` (strictly `<= 4,096 B`). */
export const ARTIFACT_KERNEL_WASM_BYTE_LENGTH = base64DecodedByteLength(
  SIM_ARTIFACTS_KERNEL_WASM_B64,
);

export const ARTIFACTS_WASM_IDLE_MS = 1000;

let wasmEnabled = true;
let wasmInitAttempted = false;
let cachedModule: WebAssembly.Module | null = null;
let wasmInstance: ArtifactsWasmInstance | null = null;
let cachedOwner: ArtifactSpatialBuffer | null = null;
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
    disposeArtifactsWasmInstance();
  }, ARTIFACTS_WASM_IDLE_MS);
  if (typeof next === 'object' && next !== null && 'unref' in next) {
    (next as { unref?: () => void }).unref?.();
  }
  idleTimer = next;
}

/** Releases the live 64 KiB linear memory instance on idle while retaining the compiled Module. */
export function disposeArtifactsWasmInstance(): void {
  clearIdleTimer();
  if (wasmInstance) {
    wasmInitAttempted = false;
    wasmInstance = null;
    cachedOwner = null;
    cachedVersion = -1;
  }
}

const fallbackOutIndex = new Int32Array(ARTIFACT_KERNEL_MAX_BATCH);
const fallbackOutDistM = new Float64Array(ARTIFACT_KERNEL_MAX_BATCH);
const fallbackOutPatina = new Float64Array(ARTIFACT_KERNEL_MAX_BATCH);
const fallbackOutGain = new Float64Array(ARTIFACT_KERNEL_MAX_BATCH);
const fallbackOutPan = new Float64Array(ARTIFACT_KERNEL_MAX_BATCH);

function ensureWasmInstance(): ArtifactsWasmInstance | null {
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
    const exp = inst.exports as unknown as ArtifactsKernelExports;
    if (
      !(exp.memory instanceof WebAssembly.Memory) ||
      typeof exp.advect_uniform_batch !== 'function' ||
      typeof exp.scan_visible !== 'function' ||
      typeof exp.scan_audible_chimes !== 'function'
    ) {
      wasmInstance = null;
      return null;
    }
    const buf = exp.memory.buffer;
    wasmInstance = {
      exports: exp,
      ts0: new Float64Array(buf, OFF_TS0, ARTIFACT_KERNEL_MAX_BATCH),
      s: new Float64Array(buf, OFF_S, ARTIFACT_KERNEL_MAX_BATCH),
      u: new Float64Array(buf, OFF_U, ARTIFACT_KERNEL_MAX_BATCH),
      h: new Float64Array(buf, OFF_H, ARTIFACT_KERNEL_MAX_BATCH),
      auxA: new Float64Array(buf, OFF_AUX_A, ARTIFACT_KERNEL_MAX_BATCH),
      lastSimS: new Float64Array(buf, OFF_LAST_SIM, ARTIFACT_KERNEL_MAX_BATCH),
      auxI: new Int32Array(buf, OFF_AUX_I, ARTIFACT_KERNEL_MAX_BATCH),
      state: new Int32Array(buf, OFF_STATE, ARTIFACT_KERNEL_MAX_BATCH),
      outIndex: new Int32Array(buf, OFF_OUT_INDEX, ARTIFACT_KERNEL_MAX_BATCH),
      outDistM: new Float64Array(buf, OFF_OUT_DIST, ARTIFACT_KERNEL_MAX_BATCH),
      outPatina: new Float64Array(buf, OFF_OUT_PATINA, ARTIFACT_KERNEL_MAX_BATCH),
      outGain: new Float64Array(buf, OFF_OUT_GAIN, ARTIFACT_KERNEL_MAX_BATCH),
      outPan: new Float64Array(buf, OFF_OUT_PAN, ARTIFACT_KERNEL_MAX_BATCH),
    };
    touchIdleTimer();
  } catch {
    wasmInstance = null;
  }
  return wasmInstance;
}

/** True when WebAssembly compiled and instantiated successfully on this runtime. */
export function isArtifactsWasmAvailable(): boolean {
  const prev = wasmEnabled;
  wasmEnabled = true;
  const inst = ensureWasmInstance();
  wasmEnabled = prev;
  return inst !== null;
}

/** True when the WASM kernel is enabled and actively compiled. */
export function isArtifactsWasmActive(): boolean {
  return ensureWasmInstance() !== null;
}

/** Enables or disables the WASM fast path (used by parity and fallback tests). */
export function setArtifactsWasmEnabled(enabled: boolean): void {
  wasmEnabled = Boolean(enabled);
  cachedOwner = null;
  cachedVersion = -1;
}

/** Resets lazy init and cached SoA ownership for deterministic unit tests. */
export function resetArtifactsWasmRuntimeForTest(): void {
  clearIdleTimer();
  wasmEnabled = true;
  wasmInitAttempted = false;
  cachedModule = null;
  wasmInstance = null;
  cachedOwner = null;
  cachedVersion = -1;
}

function syncBufferToWasm(inst: ArtifactsWasmInstance, buf: ArtifactSpatialBuffer): void {
  if (cachedOwner === buf && cachedVersion === buf.version) return;
  const n = Math.min(buf.count, ARTIFACT_KERNEL_MAX_BATCH);
  if (n > 0) {
    inst.ts0.set(buf.ts0.subarray(0, n));
    inst.s.set(buf.s.subarray(0, n));
    inst.u.set(buf.u.subarray(0, n));
    inst.h.set(buf.h.subarray(0, n));
    inst.auxA.set(buf.createdSimS.subarray(0, n));
    inst.auxI.set(buf.kind.subarray(0, n));
  }
  cachedOwner = buf;
  cachedVersion = buf.version;
}

/**
 * Vectorized RK2 bottle advection batch in uniform water flow across arbitrary-length SoA arrays
 * (chunks transparently at `ARTIFACT_KERNEL_MAX_BATCH = 256`).
 */
export function advectUniformBottleBatch(
  ts0: Float64Array,
  s: Float64Array,
  u: Float64Array,
  h: Float64Array,
  traveledM: Float64Array,
  lastSimS: Float64Array,
  stallCount: Int32Array,
  state: Int32Array,
  count: number,
  circumferenceM: number,
  halfW: number,
  hDt: number,
  substeps: number,
  flowS: number,
  flowU: number,
  surfaceM: number,
  isSurface: boolean,
  isSea: boolean,
  depthM: number,
): number {
  const total = Math.min(
    count,
    ts0.length,
    s.length,
    u.length,
    h.length,
    traveledM.length,
    lastSimS.length,
    stallCount.length,
    state.length,
  );
  if (
    total <= 0 ||
    !Number.isFinite(circumferenceM) ||
    circumferenceM <= 0 ||
    !Number.isFinite(halfW) ||
    halfW <= 0 ||
    !Number.isFinite(hDt) ||
    hDt <= 0 ||
    substeps <= 0
  ) {
    return 0;
  }

  const inst = ensureWasmInstance();
  if (!inst) {
    return advectUniformPureTs(
      ts0,
      s,
      u,
      h,
      traveledM,
      lastSimS,
      stallCount,
      state,
      0,
      total,
      circumferenceM,
      halfW,
      hDt,
      substeps,
      flowS,
      flowU,
      surfaceM,
      isSurface,
      isSea,
      depthM,
    );
  }

  cachedOwner = null;
  cachedVersion = -1;
  let totalSettled = 0;
  for (let off = 0; off < total; off += ARTIFACT_KERNEL_MAX_BATCH) {
    const chunk = Math.min(ARTIFACT_KERNEL_MAX_BATCH, total - off);
    inst.ts0.set(ts0.subarray(off, off + chunk));
    inst.s.set(s.subarray(off, off + chunk));
    inst.u.set(u.subarray(off, off + chunk));
    inst.h.set(h.subarray(off, off + chunk));
    inst.auxA.set(traveledM.subarray(off, off + chunk));
    inst.lastSimS.set(lastSimS.subarray(off, off + chunk));
    inst.auxI.set(stallCount.subarray(off, off + chunk));
    inst.state.set(state.subarray(off, off + chunk));

    totalSettled += inst.exports.advect_uniform_batch(
      chunk,
      circumferenceM,
      halfW,
      hDt,
      substeps,
      flowS,
      flowU,
      surfaceM,
      isSurface ? 1 : 0,
      isSea ? 1 : 0,
      depthM,
    );

    ts0.set(inst.ts0.subarray(0, chunk), off);
    s.set(inst.s.subarray(0, chunk), off);
    u.set(inst.u.subarray(0, chunk), off);
    h.set(inst.h.subarray(0, chunk), off);
    traveledM.set(inst.auxA.subarray(0, chunk), off);
    lastSimS.set(inst.lastSimS.subarray(0, chunk), off);
    stallCount.set(inst.auxI.subarray(0, chunk), off);
    state.set(inst.state.subarray(0, chunk), off);
  }
  return totalSettled;
}

/** Zero-copy cached artifact visibility + patina scan for `RingArtifactLog.queryVisible`. */
export function scanCachedVisibleArtifacts(
  buffer: ArtifactSpatialBuffer,
  origTs0: number,
  origS: number,
  origU: number,
  origH: number,
  circumferenceM: number,
  simTimeS: number,
  bottleRangeM: number,
  chimeRangeM: number,
  weatheringWindowS: number,
): ArtifactVisibleScanResult {
  const n = Math.min(buffer.count, ARTIFACT_KERNEL_MAX_BATCH);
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
      bottleRangeM,
      chimeRangeM,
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
    buffer.createdSimS,
    buffer.kind,
    n,
    origTs0,
    origS,
    origU,
    origH,
    circumferenceM,
    simTimeS,
    bottleRangeM,
    chimeRangeM,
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

/** Zero-copy cached stereo chime audibility scan for `RingArtifactLog.queryAudibleChimes`. */
export function scanCachedAudibleChimes(
  buffer: ArtifactSpatialBuffer,
  origTs0: number,
  origS: number,
  origU: number,
  origH: number,
  circumferenceM: number,
  rx: number,
  ry: number,
  audibleRangeM: number,
): AudibleChimeScanResult {
  const n = Math.min(buffer.count, ARTIFACT_KERNEL_MAX_BATCH);
  if (n <= 0 || !Number.isFinite(circumferenceM) || circumferenceM <= 0) {
    return {
      count: 0,
      indices: fallbackOutIndex,
      distancesM: fallbackOutDistM,
      gains: fallbackOutGain,
      pans: fallbackOutPan,
    };
  }
  const inst = ensureWasmInstance();
  if (inst) {
    syncBufferToWasm(inst, buffer);
    const hits = inst.exports.scan_audible_chimes(
      n,
      origTs0,
      origS,
      origU,
      origH,
      circumferenceM,
      rx,
      ry,
      audibleRangeM,
    );
    return {
      count: hits,
      indices: inst.outIndex,
      distancesM: inst.outDistM,
      gains: inst.outGain,
      pans: inst.outPan,
    };
  }
  const hits = scanAudiblePureTs(
    buffer.ts0,
    buffer.s,
    buffer.u,
    buffer.h,
    n,
    origTs0,
    origS,
    origU,
    origH,
    circumferenceM,
    rx,
    ry,
    audibleRangeM,
    fallbackOutIndex,
    fallbackOutDistM,
    fallbackOutGain,
    fallbackOutPan,
    0,
  );
  return {
    count: hits,
    indices: fallbackOutIndex,
    distancesM: fallbackOutDistM,
    gains: fallbackOutGain,
    pans: fallbackOutPan,
  };
}

/** Stateless batched stereo chime scan across arbitrary-length SoA arrays (chunks of `256`). */
export function scanAudibleChimesBatch(
  ts0: Float64Array,
  s: Float64Array,
  u: Float64Array,
  h: Float64Array,
  count: number,
  origTs0: number,
  origS: number,
  origU: number,
  origH: number,
  circumferenceM: number,
  rx: number,
  ry: number,
  audibleRangeM: number,
  outIndices: Int32Array,
  outDistM: Float64Array,
  outGain: Float64Array,
  outPan: Float64Array,
): number {
  const total = Math.min(
    count,
    ts0.length,
    s.length,
    u.length,
    h.length,
    outIndices.length,
    outDistM.length,
    outGain.length,
    outPan.length,
  );
  if (total <= 0 || !Number.isFinite(circumferenceM) || circumferenceM <= 0) return 0;

  const inst = ensureWasmInstance();
  if (!inst) {
    return scanAudiblePureTs(
      ts0,
      s,
      u,
      h,
      total,
      origTs0,
      origS,
      origU,
      origH,
      circumferenceM,
      rx,
      ry,
      audibleRangeM,
      outIndices,
      outDistM,
      outGain,
      outPan,
      0,
    );
  }

  cachedOwner = null;
  cachedVersion = -1;
  let totalHits = 0;
  for (let off = 0; off < total; off += ARTIFACT_KERNEL_MAX_BATCH) {
    const chunk = Math.min(ARTIFACT_KERNEL_MAX_BATCH, total - off);
    inst.ts0.set(ts0.subarray(off, off + chunk));
    inst.s.set(s.subarray(off, off + chunk));
    inst.u.set(u.subarray(off, off + chunk));
    inst.h.set(h.subarray(off, off + chunk));
    const hits = inst.exports.scan_audible_chimes(
      chunk,
      origTs0,
      origS,
      origU,
      origH,
      circumferenceM,
      rx,
      ry,
      audibleRangeM,
    );
    for (let k = 0; k < hits; k++) {
      outIndices[totalHits] = off + (inst.outIndex[k] as number);
      outDistM[totalHits] = inst.outDistM[k] as number;
      outGain[totalHits] = inst.outGain[k] as number;
      outPan[totalHits] = inst.outPan[k] as number;
      totalHits++;
    }
  }
  return totalHits;
}
