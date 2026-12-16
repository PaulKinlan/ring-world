// Zero-import WAT/WASM runtime and typed-memory hooks for `sim/transit` station scanning
// and compressed-ride kinematics (`transit-kernel.wat`, <= 4,096 B, zero steady-state allocs).
import { LOOK_PITCH_LIMIT_RAD, type RingPos, type RingSpec } from '@arcward/core';
import { transitSpinOmegaRadS as computeSpinOmega } from '../physics.ts';
import { TRANSIT_DEFAULT_EYE_HEIGHT_M, type TransitStation } from '../types.ts';
import { TRANSIT_KERNEL_WASM_B64 } from './bytes.ts';

export const TRANSIT_WASM_MAX_ITEMS = 1024;
const MAX_SAFE_RING_COORD = 1e12;

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_LUT = new Int16Array(128).fill(-1);
for (let i = 0; i < B64_ALPHABET.length; i++) {
  B64_LUT[B64_ALPHABET.charCodeAt(i)] = i;
}

function decodeBase64(b64: string): Uint8Array {
  let validLen = b64.length;
  while (validLen > 0 && b64.charCodeAt(validLen - 1) === 61) validLen--;
  const out = new Uint8Array((validLen * 3) >> 2);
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

export interface TransitKernelExports {
  readonly mem: WebAssembly.Memory;
  deltaPosS(aTs0: number, aS: number, bTs0: number, bS: number, C: number): number;
  scanStations(
    count: number,
    vTs0: number,
    vS: number,
    vU: number,
    vH: number,
    C: number,
    surfR: number,
    rimR: number,
    underR: number,
  ): number;
  evalRideSamples(
    count: number,
    fromTs0: number,
    fromS: number,
    fromU: number,
    fromSurfH: number,
    fromVaultH: number,
    toTs0: number,
    toS: number,
    toU: number,
    toSurfH: number,
    toVaultH: number,
    C: number,
    halfW: number,
    isRimHop: number,
    eyeHeightM: number,
    radiusM: number,
    spinOmega: number,
    pitchLimit: number,
    hopDur: number,
    singleFrac: number,
  ): void;
}

export interface TransitWasmRuntime {
  readonly byteLength: number;
  readonly exports: TransitKernelExports;
  readonly inA: Float64Array;
  readonly surfS: Float64Array;
  readonly surfU: Float64Array;
  readonly surfH: Float64Array;
  readonly vaultTs0: Float64Array;
  readonly vaultS: Float64Array;
  readonly vaultU: Float64Array;
  readonly vaultH: Float64Array;
  readonly inFlags: Int32Array;
  readonly outFlags: Int32Array;
  readonly outTs0: Float64Array;
  readonly outS: Float64Array;
  readonly outU: Float64Array;
  readonly outH: Float64Array;
  readonly outYaw: Float64Array;
  readonly outPitch: Float64Array;
  readonly outPhysSpeed: Float64Array;
  readonly outEffG: Float64Array;
  readonly outScalars: Float64Array;
}

export interface TransitScanResult {
  bestIdx: number;
  bestDist: number;
  unlockFlags: Int32Array | null;
}

export interface TransitStepTelemetry {
  dsDerivScale: number;
  duDerivScale: number;
  physSpeedS: number;
  effectiveG: number;
  visualSpeed: number;
  dsHop: number;
  duHop: number;
}

export interface TransitTrajectoryBuffers {
  readonly ts0: Float64Array;
  readonly s: Float64Array;
  readonly u: Float64Array;
  readonly h: Float64Array;
  readonly yaw: Float64Array;
  readonly pitch: Float64Array;
  readonly physSpeedMps: Float64Array;
  readonly effectiveG: Float64Array;
}

const IDLE_DISPOSE_MS = 1000;

let cachedModule: WebAssembly.Module | null = null;
let cachedModuleByteLength = 0;
let cachedRuntime: TransitWasmRuntime | null | undefined;
let forceTsFallback = false;
let idleTimer: ReturnType<typeof setTimeout> | null = null;

function clearIdleTimer(): void {
  if (idleTimer !== null) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
}

export function disposeTransitWasmInstance(): void {
  clearIdleTimer();
  cachedRuntime = undefined;
}

function touchIdleTimer(): void {
  clearIdleTimer();
  const timer = setTimeout(disposeTransitWasmInstance, IDLE_DISPOSE_MS);
  (timer as { unref?: () => void }).unref?.();
  idleTimer = timer;
}

function initRuntime(): TransitWasmRuntime | null {
  if (typeof WebAssembly === 'undefined' || typeof WebAssembly.Module !== 'function') {
    return null;
  }
  try {
    if (cachedModule === null) {
      const bytes = decodeBase64(TRANSIT_KERNEL_WASM_B64);
      if (bytes.byteLength === 0) return null;
      cachedModule = new WebAssembly.Module(bytes as BufferSource);
      cachedModuleByteLength = bytes.byteLength;
    }
    const inst = new WebAssembly.Instance(cachedModule, {});
    const exports = inst.exports as unknown as TransitKernelExports;
    const buf = exports.mem.buffer;
    return {
      byteLength: cachedModuleByteLength,
      exports,
      inA: new Float64Array(buf, 0, TRANSIT_WASM_MAX_ITEMS),
      surfS: new Float64Array(buf, 8192, TRANSIT_WASM_MAX_ITEMS),
      surfU: new Float64Array(buf, 16384, TRANSIT_WASM_MAX_ITEMS),
      surfH: new Float64Array(buf, 24576, TRANSIT_WASM_MAX_ITEMS),
      vaultTs0: new Float64Array(buf, 32768, TRANSIT_WASM_MAX_ITEMS),
      vaultS: new Float64Array(buf, 40960, TRANSIT_WASM_MAX_ITEMS),
      vaultU: new Float64Array(buf, 49152, TRANSIT_WASM_MAX_ITEMS),
      vaultH: new Float64Array(buf, 57344, TRANSIT_WASM_MAX_ITEMS),
      inFlags: new Int32Array(buf, 65536, TRANSIT_WASM_MAX_ITEMS),
      outFlags: new Int32Array(buf, 73728, TRANSIT_WASM_MAX_ITEMS),
      outTs0: new Float64Array(buf, 77824, TRANSIT_WASM_MAX_ITEMS),
      outS: new Float64Array(buf, 86016, TRANSIT_WASM_MAX_ITEMS),
      outU: new Float64Array(buf, 94208, TRANSIT_WASM_MAX_ITEMS),
      outH: new Float64Array(buf, 102400, TRANSIT_WASM_MAX_ITEMS),
      outYaw: new Float64Array(buf, 110592, TRANSIT_WASM_MAX_ITEMS),
      outPitch: new Float64Array(buf, 118784, TRANSIT_WASM_MAX_ITEMS),
      outPhysSpeed: new Float64Array(buf, 126976, TRANSIT_WASM_MAX_ITEMS),
      outEffG: new Float64Array(buf, 135168, TRANSIT_WASM_MAX_ITEMS),
      outScalars: new Float64Array(buf, 143360, 16),
    };
  } catch {
    return null;
  }
}

export function resetTransitWasmForTests(): void {
  clearIdleTimer();
  forceTsFallback = false;
  cachedRuntime = undefined;
  cachedModule = null;
  cachedModuleByteLength = 0;
}

export function getTransitWasmMemoryBytesForTest(): number {
  return cachedRuntime ? cachedRuntime.exports.mem.buffer.byteLength : 0;
}

export function hasTransitWasmCompiledModuleForTest(): boolean {
  return cachedModule !== null;
}

export function setForceTransitTsFallback(disabled: boolean): void {
  forceTsFallback = disabled;
}

export function isTransitWasmActive(): boolean {
  return getTransitWasmRuntime() !== null;
}

export function getTransitWasmRuntime(): TransitWasmRuntime | null {
  if (forceTsFallback) return null;
  if (cachedRuntime === undefined) {
    cachedRuntime = initRuntime();
  }
  if (cachedRuntime) {
    touchIdleTimer();
  }
  return cachedRuntime;
}

function isPosWasmSafe(pos: RingPos | null | undefined): pos is RingPos {
  if (!pos || typeof pos !== 'object') return false;
  const ts0 = pos.ts0;
  const s = pos.s;
  const u = pos.u;
  const h = pos.h;
  return (
    ts0 >= -MAX_SAFE_RING_COORD &&
    ts0 <= MAX_SAFE_RING_COORD &&
    s >= -MAX_SAFE_RING_COORD &&
    s <= MAX_SAFE_RING_COORD &&
    u >= -MAX_SAFE_RING_COORD &&
    u <= MAX_SAFE_RING_COORD &&
    h >= -MAX_SAFE_RING_COORD &&
    h <= MAX_SAFE_RING_COORD
  );
}

/**
 * Evaluates spatial distances (`surfacePos`, `vaultPos`) and discovery eligibility for up to
 * `1024` transit stations inside WAT/WASM. Returns `false` if TS fallback should handle it.
 */
export function scanStationsWasmInto(
  stations: readonly TransitStation[],
  discovered: ReadonlySet<string>,
  viewPos: RingPos,
  circumferenceM: number,
  surfRadiusM: number,
  rimRadiusM: number,
  underRadiusM: number,
  outResult: TransitScanResult,
): boolean {
  const count = stations.length;
  if (
    count <= 0 ||
    count > TRANSIT_WASM_MAX_ITEMS ||
    !Number.isFinite(circumferenceM) ||
    circumferenceM <= 0 ||
    !isPosWasmSafe(viewPos)
  ) {
    return false;
  }
  const rt = getTransitWasmRuntime();
  if (!rt) return false;

  const inTs0 = rt.inA;
  const surfS = rt.surfS;
  const surfU = rt.surfU;
  const surfH = rt.surfH;
  const vTs0 = rt.vaultTs0;
  const vS = rt.vaultS;
  const vU = rt.vaultU;
  const vH = rt.vaultH;
  const inFlags = rt.inFlags;

  for (let i = 0; i < count; i++) {
    const st = stations[i];
    if (!st || typeof st !== 'object' || typeof st.id !== 'string' || st.id.length === 0) {
      inFlags[i] = -1;
      continue;
    }
    const id = st.id;
    if (id.charCodeAt(0) <= 32 && id.trim().length === 0) {
      inFlags[i] = -1;
      continue;
    }
    const sp = st.surfacePos;
    const vp = st.vaultPos;
    if (!isPosWasmSafe(sp) || !isPosWasmSafe(vp)) {
      if (
        (sp &&
          ((Number.isFinite(sp.ts0) && Math.abs(sp.ts0) > MAX_SAFE_RING_COORD) ||
            (Number.isFinite(sp.s) && Math.abs(sp.s) > MAX_SAFE_RING_COORD))) ||
        (vp &&
          ((Number.isFinite(vp.ts0) && Math.abs(vp.ts0) > MAX_SAFE_RING_COORD) ||
            (Number.isFinite(vp.s) && Math.abs(vp.s) > MAX_SAFE_RING_COORD)))
      ) {
        return false;
      }
      inFlags[i] = -1;
      continue;
    }

    inTs0[i] = sp.ts0;
    surfS[i] = sp.s;
    surfU[i] = sp.u;
    surfH[i] = sp.h;
    vTs0[i] = vp.ts0;
    vS[i] = vp.s;
    vU[i] = vp.u;
    vH[i] = vp.h;

    let kindCode = 0;
    if (st.kind === 'surface-hub' && st.accessibleFromSurface) kindCode = 1;
    else if (st.kind === 'rim-terminal') kindCode = 2;
    else if (st.kind === 'buried-undercroft') kindCode = 3;
    if (kindCode !== 0 && discovered.has(id)) kindCode |= 4;
    inFlags[i] = kindCode;
  }

  const bestIdx = rt.exports.scanStations(
    count,
    viewPos.ts0,
    viewPos.s,
    viewPos.u,
    viewPos.h,
    circumferenceM,
    surfRadiusM,
    rimRadiusM,
    underRadiusM,
  );
  outResult.bestIdx = bestIdx;
  outResult.bestDist = rt.outScalars[0] ?? Number.POSITIVE_INFINITY;
  outResult.unlockFlags = rt.outFlags;
  return true;
}

/**
 * Evaluates compressed ride pose, yaw/pitch, physical carriage speed, and effective G in one
 * zero-allocation WASM call. Returns `false` for non-finite or extreme (`> 1e12`) coordinates.
 */
export function evalRideStepWasmInto(
  ring: Pick<RingSpec, 'circumferenceM' | 'widthM' | 'radiusM' | 'gravityG' | 'spinMps'>,
  fromPos: RingPos,
  toPos: RingPos,
  hopFrac: number,
  fromSurfaceH: number,
  toSurfaceH: number,
  fromVaultH: number,
  toVaultH: number,
  isRimHop: boolean,
  eyeHeightM: number,
  hopDurS: number,
  outPos: RingPos,
  outLook: { yaw: number; pitch: number },
  outTelemetry?: TransitStepTelemetry,
): boolean {
  if (
    !ring ||
    typeof ring !== 'object' ||
    !Number.isFinite(ring.circumferenceM) ||
    ring.circumferenceM <= 0 ||
    !isPosWasmSafe(fromPos) ||
    !isPosWasmSafe(toPos)
  ) {
    return false;
  }
  const rt = getTransitWasmRuntime();
  if (!rt) return false;

  const C = ring.circumferenceM;
  const halfW = Number.isFinite(ring.widthM) && ring.widthM > 0 ? ring.widthM * 0.5 : 1e9;
  const safeEye = Number.isFinite(eyeHeightM) ? eyeHeightM : TRANSIT_DEFAULT_EYE_HEIGHT_M;
  const sFromH = Number.isFinite(fromSurfaceH) ? fromSurfaceH : 0;
  const sToH = Number.isFinite(toSurfaceH) ? toSurfaceH : 0;
  const vFromH = Number.isFinite(fromVaultH) ? fromVaultH : sFromH + safeEye - 20;
  const vToH = Number.isFinite(toVaultH) ? toVaultH : sToH + safeEye - 20;
  const radiusM = Number.isFinite(ring.radiusM) && ring.radiusM > 0 ? ring.radiusM : 0;
  const spinOmega = computeSpinOmega(ring);
  const safeDur = Number.isFinite(hopDurS) && hopDurS > 0 ? hopDurS : 1;

  rt.exports.evalRideSamples(
    0,
    fromPos.ts0,
    fromPos.s,
    fromPos.u,
    sFromH,
    vFromH,
    toPos.ts0,
    toPos.s,
    toPos.u,
    sToH,
    vToH,
    C,
    halfW,
    isRimHop ? 1 : 0,
    safeEye,
    radiusM,
    spinOmega,
    LOOK_PITCH_LIMIT_RAD,
    safeDur,
    Number.isFinite(hopFrac) ? hopFrac : 0,
  );

  const sc = rt.outScalars;
  if (outPos && typeof outPos === 'object') {
    outPos.ts0 = sc[1] ?? 0;
    outPos.s = sc[2] ?? 0;
    outPos.u = sc[3] ?? 0;
    outPos.h = sc[4] ?? 0;
  }
  if (outLook && typeof outLook === 'object') {
    outLook.yaw = sc[5] ?? 0;
    outLook.pitch = sc[6] ?? 0;
  }
  if (outTelemetry) {
    outTelemetry.dsDerivScale = sc[7] ?? 0;
    outTelemetry.duDerivScale = sc[7] ?? 0;
    outTelemetry.physSpeedS = sc[8] ?? 0;
    outTelemetry.effectiveG = sc[9] ?? 0;
    outTelemetry.visualSpeed = sc[10] ?? 0;
    outTelemetry.dsHop = sc[11] ?? 0;
    outTelemetry.duHop = sc[12] ?? 0;
  }
  return true;
}

/**
 * Evaluates a batch of `count <= 1024` hop-fraction samples along a transit leg into caller SoA buffers.
 * Returns `false` if inputs exceed WASM limits or fallback is active.
 */
export function evalRideTrajectoryBatchWasmInto(
  ring: Pick<RingSpec, 'circumferenceM' | 'widthM' | 'radiusM' | 'gravityG' | 'spinMps'>,
  fromPos: RingPos,
  toPos: RingPos,
  hopFracs: Float64Array,
  count: number,
  fromSurfaceH: number,
  toSurfaceH: number,
  fromVaultH: number,
  toVaultH: number,
  isRimHop: boolean,
  eyeHeightM: number,
  hopDurS: number,
  out: TransitTrajectoryBuffers,
): boolean {
  if (
    count <= 0 ||
    count > TRANSIT_WASM_MAX_ITEMS ||
    !ring ||
    typeof ring !== 'object' ||
    !Number.isFinite(ring.circumferenceM) ||
    ring.circumferenceM <= 0 ||
    !isPosWasmSafe(fromPos) ||
    !isPosWasmSafe(toPos)
  ) {
    return false;
  }
  const rt = getTransitWasmRuntime();
  if (!rt) return false;

  for (let i = 0; i < count; i++) {
    const f = hopFracs[i] ?? 0;
    rt.inA[i] = Number.isFinite(f) ? f : 0;
  }

  const C = ring.circumferenceM;
  const halfW = Number.isFinite(ring.widthM) && ring.widthM > 0 ? ring.widthM * 0.5 : 1e9;
  const safeEye = Number.isFinite(eyeHeightM) ? eyeHeightM : TRANSIT_DEFAULT_EYE_HEIGHT_M;
  const sFromH = Number.isFinite(fromSurfaceH) ? fromSurfaceH : 0;
  const sToH = Number.isFinite(toSurfaceH) ? toSurfaceH : 0;
  const vFromH = Number.isFinite(fromVaultH) ? fromVaultH : sFromH + safeEye - 20;
  const vToH = Number.isFinite(toVaultH) ? toVaultH : sToH + safeEye - 20;
  const radiusM = Number.isFinite(ring.radiusM) && ring.radiusM > 0 ? ring.radiusM : 0;
  const spinOmega = computeSpinOmega(ring);
  const safeDur = Number.isFinite(hopDurS) && hopDurS > 0 ? hopDurS : 1;

  rt.exports.evalRideSamples(
    count,
    fromPos.ts0,
    fromPos.s,
    fromPos.u,
    sFromH,
    vFromH,
    toPos.ts0,
    toPos.s,
    toPos.u,
    sToH,
    vToH,
    C,
    halfW,
    isRimHop ? 1 : 0,
    safeEye,
    radiusM,
    spinOmega,
    LOOK_PITCH_LIMIT_RAD,
    safeDur,
    0,
  );

  out.ts0.set(rt.outTs0.subarray(0, count));
  out.s.set(rt.outS.subarray(0, count));
  out.u.set(rt.outU.subarray(0, count));
  out.h.set(rt.outH.subarray(0, count));
  out.yaw.set(rt.outYaw.subarray(0, count));
  out.pitch.set(rt.outPitch.subarray(0, count));
  out.physSpeedMps.set(rt.outPhysSpeed.subarray(0, count));
  out.effectiveG.set(rt.outEffG.subarray(0, count));
  return true;
}
