// Zero-import WebAssembly runtime & bit-exact pure-TS fallback for `packages/sim/src/artifacts`.
// Accelerates batch RK2 bottle advection (`advectUniformBatch`), artifact visibility queries
// (`scanCachedVisible`), and stereo wind-chime audio scans (`scanCachedAudibleChimes`) with
// static 1-page (65,536 B) linear memory, zero `memory.grow`, pure-JS `B64_LUT`, and clean
// pure-TS fallback when WebAssembly is absent or blocked.
import { deltaPosS, floorMod, type RingPos, TILE_BASE_M } from '@arcward/core';
import { SIM_ARTIFACTS_KERNEL_WASM_B64 } from './bytes.ts';

/** Maximum artifacts processed per single WASM kernel invocation (fits in static 1-page memory). */
export const ARTIFACT_KERNEL_MAX_BATCH = 256;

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

const MAX_SAFE_RING_COORD = 1e15;
const BOTTLE_BEACH_DEPTH_M = 0.05;
const BOTTLE_MIN_FLOW_SPEED_MPS = 0.05;
const BOTTLE_MAX_STEP_SPEED_MPS = 6.0;
const BOTTLE_DRIFT_FACTOR = 0.85;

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
    decodedWasmBytes = decodeBase64Pure(SIM_ARTIFACTS_KERNEL_WASM_B64);
  }
  return decodedWasmBytes;
}

/** Exact compiled byte length of `artifacts-kernel.wasm` (strictly `<= 4,096 B`). */
export const ARTIFACT_KERNEL_WASM_BYTE_LENGTH = (() => {
  let end = SIM_ARTIFACTS_KERNEL_WASM_B64.length;
  while (end > 0 && SIM_ARTIFACTS_KERNEL_WASM_B64.charCodeAt(end - 1) === 61) end--;
  return (end * 3) >> 2;
})();

interface ArtifactsKernelExports {
  readonly memory: WebAssembly.Memory;
  advect_uniform_batch(
    count: number,
    circumferenceM: number,
    halfW: number,
    hDt: number,
    substeps: number,
    flowS: number,
    flowU: number,
    surfaceM: number,
    isSurface: number,
    isSea: number,
    depthM: number,
  ): number;
  scan_visible(
    count: number,
    origTs0: number,
    origS: number,
    origU: number,
    origH: number,
    circumferenceM: number,
    simTimeS: number,
    bottleRangeM: number,
    chimeRangeM: number,
    weatheringWindowS: number,
  ): number;
  scan_audible_chimes(
    count: number,
    origTs0: number,
    origS: number,
    origU: number,
    origH: number,
    circumferenceM: number,
    rx: number,
    ry: number,
    audibleRangeM: number,
  ): number;
}

interface ArtifactsWasmInstance {
  readonly exports: ArtifactsKernelExports;
  readonly ts0: Float64Array;
  readonly s: Float64Array;
  readonly u: Float64Array;
  readonly h: Float64Array;
  readonly auxA: Float64Array;
  readonly lastSimS: Float64Array;
  readonly auxI: Int32Array;
  readonly state: Int32Array;
  readonly outIndex: Int32Array;
  readonly outDistM: Float64Array;
  readonly outPatina: Float64Array;
  readonly outGain: Float64Array;
  readonly outPan: Float64Array;
}

/** Dense SoA spatial buffer owned by `RingArtifactLog` for zero-copy cached scans. */
export interface ArtifactSpatialBuffer {
  count: number;
  version: number;
  readonly ts0: Float64Array;
  readonly s: Float64Array;
  readonly u: Float64Array;
  readonly h: Float64Array;
  readonly createdSimS: Float64Array;
  readonly kind: Int32Array;
}

export interface ArtifactVisibleScanResult {
  readonly count: number;
  readonly indices: Int32Array;
  readonly distancesM: Float64Array;
  readonly patinas: Float64Array;
}

export interface AudibleChimeScanResult {
  readonly count: number;
  readonly indices: Int32Array;
  readonly distancesM: Float64Array;
  readonly gains: Float64Array;
  readonly pans: Float64Array;
}

let wasmEnabled = true;
let wasmInitAttempted = false;
let wasmInstance: ArtifactsWasmInstance | null = null;
let cachedOwner: ArtifactSpatialBuffer | null = null;
let cachedVersion = -1;

const fallbackOutIndex = new Int32Array(ARTIFACT_KERNEL_MAX_BATCH);
const fallbackOutDistM = new Float64Array(ARTIFACT_KERNEL_MAX_BATCH);
const fallbackOutPatina = new Float64Array(ARTIFACT_KERNEL_MAX_BATCH);
const fallbackOutGain = new Float64Array(ARTIFACT_KERNEL_MAX_BATCH);
const fallbackOutPan = new Float64Array(ARTIFACT_KERNEL_MAX_BATCH);

const scratchOrigin: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
const scratchTarget: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };

function ensureWasmInstance(): ArtifactsWasmInstance | null {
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
  wasmEnabled = true;
  wasmInitAttempted = false;
  wasmInstance = null;
  cachedOwner = null;
  cachedVersion = -1;
}

/** Overflow-safe 2D Euclidean norm matching `artifacts-kernel.wat` (`0`-ULP). */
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

/** Overflow-safe 3D Euclidean norm matching `artifacts-kernel.wat` (`0`-ULP). */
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

/** Allocates a dense SoA spatial buffer with capacity `cap` (clamped to `ARTIFACT_KERNEL_MAX_BATCH`). */
export function createArtifactSpatialBuffer(
  cap = ARTIFACT_KERNEL_MAX_BATCH,
): ArtifactSpatialBuffer {
  const n = Math.max(1, Math.min(ARTIFACT_KERNEL_MAX_BATCH, Math.floor(cap)));
  return {
    count: 0,
    version: 0,
    ts0: new Float64Array(n),
    s: new Float64Array(n),
    u: new Float64Array(n),
    h: new Float64Array(n),
    createdSimS: new Float64Array(n),
    kind: new Int32Array(n),
  };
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

function normaliseScalars(
  ts0: number,
  s: number,
  tiles: number,
): { readonly ok: boolean; readonly ts0: number; readonly s: number } {
  let nts0: number;
  let ns: number;
  if (s >= 0 && s < TILE_BASE_M && Number.isInteger(ts0) && ts0 >= 0 && ts0 < tiles) {
    nts0 = ts0;
    ns = s;
  } else {
    const ts0Floor = Math.floor(ts0);
    const sTotal = s + (ts0 - ts0Floor) * TILE_BASE_M;
    let carry = Math.floor(sTotal / TILE_BASE_M);
    ns = sTotal - carry * TILE_BASE_M;
    if (ns >= TILE_BASE_M) {
      ns = 0;
      carry += 1;
    } else if (ns < 0) {
      ns = 0;
    }
    nts0 = floorMod(ts0Floor + carry, tiles);
    if (ns === 0) ns = 0;
  }
  const ok =
    Number.isFinite(nts0) &&
    Math.abs(nts0) <= MAX_SAFE_RING_COORD &&
    Number.isFinite(ns) &&
    Math.abs(ns) <= MAX_SAFE_RING_COORD;
  return { ok, ts0: nts0, s: ns };
}

function advectUniformPureTs(
  ts0: Float64Array,
  s: Float64Array,
  u: Float64Array,
  h: Float64Array,
  traveledM: Float64Array,
  lastSimS: Float64Array,
  stallCount: Int32Array,
  state: Int32Array,
  offset: number,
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
  const tiles = circumferenceM / TILE_BASE_M;
  const dry = !isSurface || isSea || !(depthM >= BOTTLE_BEACH_DEPTH_M);
  const finSurf = Number.isFinite(surfaceM);
  let flowMag = dry ? -1 : hypot2(flowS, flowU);
  let vx = 0;
  let vy = 0;
  if (!dry) {
    if (!Number.isFinite(flowMag) || flowMag < BOTTLE_MIN_FLOW_SPEED_MPS) {
      flowMag = -1;
    } else {
      vx = flowS * BOTTLE_DRIFT_FACTOR;
      vy = flowU * BOTTLE_DRIFT_FACTOR;
      const vMag = hypot2(vx, vy);
      if (vMag > BOTTLE_MAX_STEP_SPEED_MPS && vMag > 0) {
        const scale = BOTTLE_MAX_STEP_SPEED_MPS / vMag;
        vx *= scale;
        vy *= scale;
      }
    }
  }

  let settled = 0;
  for (let i = 0; i < count; i++) {
    const idx = offset + i;
    let st = state[idx] as number;
    if (st === 0) continue;

    let bTs0 = ts0[idx] as number;
    let bS = s[idx] as number;
    let bU = u[idx] as number;
    let bH = h[idx] as number;
    let trav = traveledM[idx] as number;
    let lastT = lastSimS[idx] as number;
    let stall = stallCount[idx] as number;

    if (!Number.isFinite(trav) || trav < 0) trav = 0;
    if (!Number.isFinite(lastT)) lastT = 0;

    if (bU < -halfW) bU = -halfW;
    else if (bU > halfW) bU = halfW;

    const initNorm = normaliseScalars(bTs0, bS, tiles);
    if (!Number.isFinite(bU) || !Number.isFinite(bH) || !initNorm.ok) continue;
    bTs0 = initNorm.ts0;
    bS = initNorm.s;

    for (let step = 0; step < substeps; step++) {
      if (dry) {
        if (isSurface && finSurf) bH = surfaceM;
        st = 0;
        stall = 0;
        lastT += hDt;
        settled++;
        break;
      }
      if (flowMag < 0) {
        if (finSurf) bH = surfaceM;
        lastT += hDt;
        stall++;
        if (stall >= 2) {
          st = 0;
          stall = 0;
          settled++;
          break;
        }
        continue;
      }
      stall = 0;
      let nU = bU + vy * hDt;
      if (nU < -halfW) nU = -halfW;
      else if (nU > halfW) nU = halfW;
      const nextNorm = normaliseScalars(bTs0, bS + vx * hDt, tiles);
      if (!nextNorm.ok) break;
      scratchOrigin.ts0 = bTs0;
      scratchOrigin.s = bS;
      scratchTarget.ts0 = nextNorm.ts0;
      scratchTarget.s = nextNorm.s;
      const ds = deltaPosS(scratchOrigin, scratchTarget, circumferenceM);
      const du = nU - bU;
      const dist = hypot2(ds, du);
      if (Number.isFinite(dist) && dist > 0) trav += dist;
      bTs0 = nextNorm.ts0;
      bS = nextNorm.s;
      bU = nU;
      if (finSurf) bH = surfaceM;
      lastT += hDt;
    }

    ts0[idx] = bTs0;
    s[idx] = bS;
    u[idx] = bU;
    h[idx] = bH;
    traveledM[idx] = trav;
    lastSimS[idx] = lastT;
    stallCount[idx] = stall;
    state[idx] = st;
  }
  return settled;
}

function scanVisiblePureTs(
  ts0: Float64Array,
  s: Float64Array,
  u: Float64Array,
  h: Float64Array,
  createdSimS: Float64Array,
  kind: Int32Array,
  count: number,
  origTs0: number,
  origS: number,
  origU: number,
  origH: number,
  circumferenceM: number,
  simTimeS: number,
  bottleRangeM: number,
  chimeRangeM: number,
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
    const range = (kind[i] as number) !== 0 ? chimeRangeM : bottleRangeM;
    const du = (u[i] as number) - origU;
    if (!(Math.abs(du) <= range)) continue;
    const dh = (h[i] as number) - origH;
    if (!(Math.abs(dh) <= range)) continue;
    scratchTarget.ts0 = ts0[i] as number;
    scratchTarget.s = s[i] as number;
    scratchTarget.u = u[i] as number;
    scratchTarget.h = h[i] as number;
    const ds = deltaPosS(scratchOrigin, scratchTarget, circumferenceM);
    if (!(Math.abs(ds) <= range)) continue;
    const distM = hypot3(ds, du, dh);
    if (!(distM <= range)) continue;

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

function scanAudiblePureTs(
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
  outOffset: number,
): number {
  scratchOrigin.ts0 = origTs0;
  scratchOrigin.s = origS;
  scratchOrigin.u = origU;
  scratchOrigin.h = origH;

  let hits = 0;
  for (let i = 0; i < count; i++) {
    const du = (u[i] as number) - origU;
    if (!(Math.abs(du) < audibleRangeM)) continue;
    const dh = (h[i] as number) - origH;
    if (!(Math.abs(dh) < audibleRangeM)) continue;
    scratchTarget.ts0 = ts0[i] as number;
    scratchTarget.s = s[i] as number;
    scratchTarget.u = u[i] as number;
    scratchTarget.h = h[i] as number;
    const ds = deltaPosS(scratchOrigin, scratchTarget, circumferenceM);
    if (!(Math.abs(ds) < audibleRangeM)) continue;
    const distM = hypot3(ds, du, dh);
    if (!(distM < audibleRangeM)) continue;

    const t = Math.max(0, 1 - distM / audibleRangeM);
    const gain = t * t;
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
    outGain[outIdx] = gain;
    outPan[outIdx] = pan;
    hits++;
  }
  return hits;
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
