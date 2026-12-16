// Synchronous WAT/WASM runtime bridge & pure-TS fallback for `@arcward/sim` water physics
// (`packages/sim/src/water`).
//
// `water-kernel.wasm` is <= 4,096 B with zero external imports so `new WebAssembly.Module`
// compiles synchronously on main threads, Web Workers, and Node, while degrading cleanly to
// pure TS under environments lacking WebAssembly compilation (e.g. Cloudflare `workerd`).
import { CIRC_QUANTUM_M, floorMod, TILE_BASE_M } from '@arcward/core';
import {
  type CapsuleState,
  isFiniteRingPos,
  isValidCircumference,
  REBASE_DISTANCE_M,
  RUN_SPEED_MPS,
  rebaseOrigin,
  WALK_SPEED_MPS,
} from '../../player/capsule.ts';
import { WATER_KERNEL_WASM_B64 } from './bytes.ts';

export const WATER_WASM_MAX_BATCH = 512;

const WADE_DEPTH_M = 0.4;
const SWIM_DEPTH_M = 1.4;
const WADE_SLOWEST_FACTOR = 0.4;
const SWIM_SPEED_MPS = 1.0;
const SWIM_RUN_SPEED_MPS = 1.8;
const SWIM_VERTICAL_MPS = 1.2;
const FLOAT_FEET_DEPTH_M = 1.35;
const RISE_MIN_FEET_DEPTH_M = 1.1;
const BUOYANCY_GAIN_PER_S = 2;
const WATER_DRAG_PER_S = 8;
const SKIN_M = 1e-4;

export interface WaterKernelExports {
  mem: WebAssembly.Memory;
  expNeg(x: number): number;
  beginSwimStep(
    surfaceM: number,
    flowS: number,
    flowU: number,
    moveS: number,
    moveU: number,
    swimScale: number,
    actionFlag: number,
    dtS: number,
  ): void;
  resolveSwimHit(
    hitS: number,
    hitU: number,
    hitH: number,
    rawNs: number,
    rawNu: number,
    rawNh: number,
    hasNormal: number,
  ): number;
  stepFlatSwimBatch(
    ticks: number,
    surfaceM: number,
    bedH: number,
    flowS: number,
    flowU: number,
    circumferenceM: number,
    moveS: number,
    moveU: number,
    swimScale: number,
    actionFlag: number,
    dtS: number,
  ): number;
  evalWaterWadeBatch(count: number): void;
}

export interface WaterWasmRuntime {
  readonly byteLength: number;
  readonly exports: WaterKernelExports;
  /** `stF64[0..16]`: origin(0..3), local(4..6), vel(7..9), rem(10..12), hitN(13..15), feetDepth(16). */
  readonly stF64: Float64Array;
  /** `stI32[0..3]` at byte 256: mode, grounded, onSteepSlope, rebaseCount. */
  readonly stI32: Int32Array;
  readonly depthM: Float64Array;
  readonly moveS: Float64Array;
  readonly moveU: Float64Array;
  readonly flowS: Float64Array;
  readonly flowU: Float64Array;
  readonly outMoveS: Float64Array;
  readonly outMoveU: Float64Array;
  readonly outFactor: Float64Array;
  readonly outMode: Uint8Array;
}

const B64_LUT = /* @__PURE__ */ (() => {
  const lut = new Int16Array(128).fill(-1);
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < chars.length; i++) {
    lut[chars.charCodeAt(i)] = i;
  }
  return lut;
})();

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  const clean = b64.replace(/=+$/u, '');
  const bytes = new Uint8Array(new ArrayBuffer((clean.length * 3) >> 2));
  let p = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const a = B64_LUT[clean.charCodeAt(i)] ?? 0;
    const b = B64_LUT[clean.charCodeAt(i + 1)] ?? 0;
    const c = i + 2 < clean.length ? (B64_LUT[clean.charCodeAt(i + 2)] ?? 0) : 0;
    const d = i + 3 < clean.length ? (B64_LUT[clean.charCodeAt(i + 3)] ?? 0) : 0;
    const v = (a << 18) | (b << 12) | (c << 6) | d;
    bytes[p++] = (v >>> 16) & 0xff;
    if (i + 2 < clean.length) bytes[p++] = (v >>> 8) & 0xff;
    if (i + 3 < clean.length) bytes[p++] = v & 0xff;
  }
  return bytes;
}

export const WATER_WASM_IDLE_MS = 1000;

let cachedModule: WebAssembly.Module | null = null;
let cachedRuntime: WaterWasmRuntime | null | undefined;
let forceTsFallback = false;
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
    disposeWaterWasmInstance();
  }, WATER_WASM_IDLE_MS);
  if (typeof next === 'object' && next !== null && 'unref' in next) {
    (next as { unref?: () => void }).unref?.();
  }
  idleTimer = next;
}

/** Releases the live 64 KiB linear memory instance on idle while retaining the compiled Module. */
export function disposeWaterWasmInstance(): void {
  clearIdleTimer();
  cachedRuntime = undefined;
}

/** Clears cached Module and instance state cleanly for unit tests. */
export function resetWaterWasmCacheForTests(): void {
  clearIdleTimer();
  forceTsFallback = false;
  cachedModule = null;
  cachedRuntime = undefined;
}

export function setForceWaterTsFallback(fallback: boolean): void {
  forceTsFallback = Boolean(fallback);
}

export function isWaterWasmActive(): boolean {
  return getWaterWasmRuntime() !== null;
}

export function getWaterWasmRuntime(): WaterWasmRuntime | null {
  if (forceTsFallback) return null;
  if (cachedRuntime !== undefined) {
    if (cachedRuntime !== null) touchIdleTimer();
    return cachedRuntime;
  }
  if (
    typeof WebAssembly !== 'object' ||
    WebAssembly === null ||
    typeof WebAssembly.Module !== 'function'
  ) {
    cachedRuntime = null;
    return null;
  }
  try {
    const bytes = decodeBase64(WATER_KERNEL_WASM_B64);
    if (!cachedModule) {
      cachedModule = new WebAssembly.Module(bytes);
    }
    const inst = new WebAssembly.Instance(cachedModule);
    const exports = inst.exports as unknown as Partial<WaterKernelExports>;
    if (
      !exports.mem ||
      typeof exports.expNeg !== 'function' ||
      typeof exports.beginSwimStep !== 'function' ||
      typeof exports.resolveSwimHit !== 'function' ||
      typeof exports.stepFlatSwimBatch !== 'function' ||
      typeof exports.evalWaterWadeBatch !== 'function'
    ) {
      cachedRuntime = null;
      return null;
    }
    const buf = exports.mem.buffer;
    if (buf.byteLength < 33792) {
      cachedRuntime = null;
      return null;
    }
    cachedRuntime = {
      byteLength: bytes.byteLength,
      exports: exports as WaterKernelExports,
      stF64: new Float64Array(buf, 0, 17),
      stI32: new Int32Array(buf, 256, 4),
      depthM: new Float64Array(buf, 512, WATER_WASM_MAX_BATCH),
      moveS: new Float64Array(buf, 4608, WATER_WASM_MAX_BATCH),
      moveU: new Float64Array(buf, 8704, WATER_WASM_MAX_BATCH),
      flowS: new Float64Array(buf, 12800, WATER_WASM_MAX_BATCH),
      flowU: new Float64Array(buf, 16896, WATER_WASM_MAX_BATCH),
      outMoveS: new Float64Array(buf, 20992, WATER_WASM_MAX_BATCH),
      outMoveU: new Float64Array(buf, 25088, WATER_WASM_MAX_BATCH),
      outFactor: new Float64Array(buf, 29184, WATER_WASM_MAX_BATCH),
      outMode: new Uint8Array(buf, 33280, WATER_WASM_MAX_BATCH),
    };
    touchIdleTimer();
    return cachedRuntime;
  } catch {
    cachedRuntime = null;
    return null;
  }
}

export interface WadeBatchOutputs {
  outMoveS: Float64Array;
  outMoveU: Float64Array;
  outFactor?: Float64Array;
  outMode?: Uint8Array;
}

/**
 * Evaluates a batch of wading speed multipliers, mixed `(moveS, moveU)` velocities, and
 * depth-band classifications (`0=walk`, `1=wade`, `2=swim`) in WASM with bit-exact TS fallback.
 */
export function evalWaterWadeBatch(
  depthM: ArrayLike<number>,
  moveS: ArrayLike<number>,
  moveU: ArrayLike<number>,
  flowS: ArrayLike<number>,
  flowU: ArrayLike<number>,
  count: number,
  out: WadeBatchOutputs,
): number {
  if (
    !depthM ||
    !moveS ||
    !moveU ||
    !flowS ||
    !flowU ||
    !out ||
    !(out.outMoveS instanceof Float64Array) ||
    !(out.outMoveU instanceof Float64Array) ||
    !Number.isFinite(count)
  ) {
    return 0;
  }
  const maxOut = Math.min(
    out.outMoveS.length,
    out.outMoveU.length,
    out.outFactor instanceof Float64Array ? out.outFactor.length : Number.POSITIVE_INFINITY,
    out.outMode instanceof Uint8Array ? out.outMode.length : Number.POSITIVE_INFINITY,
  );
  const n = Math.max(
    0,
    Math.min(
      Math.floor(count),
      depthM.length | 0,
      moveS.length | 0,
      moveU.length | 0,
      flowS.length | 0,
      flowU.length | 0,
      maxOut,
    ),
  );
  if (n === 0) return 0;

  const rt = getWaterWasmRuntime();
  if (rt) {
    for (let off = 0; off < n; off += WATER_WASM_MAX_BATCH) {
      const chunk = Math.min(WATER_WASM_MAX_BATCH, n - off);
      if (
        depthM instanceof Float64Array &&
        moveS instanceof Float64Array &&
        moveU instanceof Float64Array &&
        flowS instanceof Float64Array &&
        flowU instanceof Float64Array
      ) {
        rt.depthM.set(depthM.subarray(off, off + chunk));
        rt.moveS.set(moveS.subarray(off, off + chunk));
        rt.moveU.set(moveU.subarray(off, off + chunk));
        rt.flowS.set(flowS.subarray(off, off + chunk));
        rt.flowU.set(flowU.subarray(off, off + chunk));
      } else {
        for (let i = 0; i < chunk; i++) {
          rt.depthM[i] = depthM[off + i] ?? Number.NaN;
          rt.moveS[i] = moveS[off + i] ?? 0;
          rt.moveU[i] = moveU[off + i] ?? 0;
          rt.flowS[i] = flowS[off + i] ?? 0;
          rt.flowU[i] = flowU[off + i] ?? 0;
        }
      }
      rt.exports.evalWaterWadeBatch(chunk);
      out.outMoveS.set(rt.outMoveS.subarray(0, chunk), off);
      out.outMoveU.set(rt.outMoveU.subarray(0, chunk), off);
      if (out.outFactor instanceof Float64Array) {
        out.outFactor.set(rt.outFactor.subarray(0, chunk), off);
      }
      if (out.outMode instanceof Uint8Array) {
        out.outMode.set(rt.outMode.subarray(0, chunk), off);
      }
    }
    return n;
  }

  for (let i = 0; i < n; i++) {
    const d = depthM[i] ?? Number.NaN;
    const ms = moveS[i] ?? 0;
    const mu = moveU[i] ?? 0;
    const fs = flowS[i] ?? 0;
    const fu = flowU[i] ?? 0;
    const safeMs = Number.isFinite(ms) ? ms : 0;
    const safeMu = Number.isFinite(mu) ? mu : 0;
    const safeFs = Number.isFinite(fs) ? fs : 0;
    const safeFu = Number.isFinite(fu) ? fu : 0;
    let f = 0;
    let k = 1;
    let mode = 0;
    if (Number.isFinite(d)) {
      const rawF = (d - WADE_DEPTH_M) / (SWIM_DEPTH_M - WADE_DEPTH_M);
      f = Math.min(1, Math.max(0, rawF));
      k = 1 - (1 - WADE_SLOWEST_FACTOR) * f;
      mode = d > SWIM_DEPTH_M ? 2 : d < WADE_DEPTH_M ? 0 : 1;
    }
    out.outMoveS[i] = safeMs * k + safeFs * f;
    out.outMoveU[i] = safeMu * k + safeFu * f;
    if (out.outFactor instanceof Float64Array) out.outFactor[i] = k;
    if (out.outMode instanceof Uint8Array) out.outMode[i] = mode;
  }
  return n;
}

/**
 * Runs `ticks` consecutive open-water / flat-bed swimming ticks over a flat bed at `bedHeightM`
 * inside a single WASM call (with pure-TS fallback). Returns `false` and leaves `capsule`
 * untouched when arguments are invalid.
 */
export function stepFlatSwimBatch(
  capsule: CapsuleState,
  ticks: number,
  surfaceM: number,
  bedHeightM: number,
  flowS: number,
  flowU: number,
  circumferenceM: number,
  moveS: number,
  moveU: number,
  run: boolean,
  rise: boolean,
  dive: boolean,
  dtS: number,
): boolean {
  if (
    !capsule ||
    typeof capsule !== 'object' ||
    !Number.isInteger(ticks) ||
    ticks <= 0 ||
    !Number.isFinite(surfaceM) ||
    !Number.isFinite(bedHeightM) ||
    !isValidCircumference(circumferenceM) ||
    !Number.isFinite(dtS) ||
    dtS <= 0 ||
    !isFiniteRingPos(capsule.origin) ||
    !Number.isFinite(capsule.localS) ||
    !Number.isFinite(capsule.localU) ||
    !Number.isFinite(capsule.localH)
  ) {
    return false;
  }
  if (circumferenceM % CIRC_QUANTUM_M !== 0 || circumferenceM % TILE_BASE_M !== 0) {
    // Require exact tile-aligned circumference matching rebaseOrigin wrap checks.
    const tiles = circumferenceM / TILE_BASE_M;
    if (!Number.isFinite(tiles) || Math.floor(tiles) !== tiles) return false;
  }

  const safeFlowS = Number.isFinite(flowS) ? flowS : 0;
  const safeFlowU = Number.isFinite(flowU) ? flowU : 0;
  const safeMoveS = Number.isFinite(moveS) ? moveS : 0;
  const safeMoveU = Number.isFinite(moveU) ? moveU : 0;
  const landSpeed = run ? RUN_SPEED_MPS : WALK_SPEED_MPS;
  const swimSpeed = run ? SWIM_RUN_SPEED_MPS : SWIM_SPEED_MPS;
  const swimScale = swimSpeed / landSpeed;
  const actionFlag = dive && !rise ? 2 : rise && !dive ? 1 : 0;

  const rt = getWaterWasmRuntime();
  if (rt) {
    const f = rt.stF64;
    const i32 = rt.stI32;
    f[0] = capsule.origin.ts0;
    f[1] = capsule.origin.s;
    f[2] = capsule.origin.u;
    f[3] = capsule.origin.h;
    f[4] = capsule.localS;
    f[5] = capsule.localU;
    f[6] = capsule.localH;
    f[7] = Number.isFinite(capsule.velS) ? capsule.velS : 0;
    f[8] = Number.isFinite(capsule.velU) ? capsule.velU : 0;
    f[9] = Number.isFinite(capsule.velH) ? capsule.velH : 0;
    i32[0] = 0;
    i32[1] = capsule.grounded ? 1 : 0;
    i32[2] = capsule.onSteepSlope ? 1 : 0;
    i32[3] = capsule.rebaseCount;
    const ok = rt.exports.stepFlatSwimBatch(
      ticks,
      surfaceM,
      bedHeightM,
      safeFlowS,
      safeFlowU,
      circumferenceM,
      safeMoveS,
      safeMoveU,
      swimScale,
      actionFlag,
      dtS,
    );
    if (ok !== 0) {
      capsule.origin.ts0 = f[0] ?? capsule.origin.ts0;
      capsule.origin.s = f[1] ?? capsule.origin.s;
      capsule.origin.u = f[2] ?? capsule.origin.u;
      capsule.origin.h = f[3] ?? capsule.origin.h;
      capsule.localS = f[4] ?? capsule.localS;
      capsule.localU = f[5] ?? capsule.localU;
      capsule.localH = f[6] ?? capsule.localH;
      capsule.velS = f[7] ?? 0;
      capsule.velU = f[8] ?? 0;
      capsule.velH = f[9] ?? 0;
      capsule.grounded = false;
      capsule.onSteepSlope = false;
      capsule.rebaseCount = i32[3] ?? capsule.rebaseCount;
      return true;
    }
  }

  capsule.grounded = false;
  capsule.onSteepSlope = false;
  capsule.velS = safeMoveS * swimScale + safeFlowS;
  capsule.velU = safeMoveU * swimScale + safeFlowU;
  if (!Number.isFinite(capsule.velH)) capsule.velH = 0;

  const drag = 1 - Math.exp(-WATER_DRAG_PER_S * dtS);
  const bedFloor = bedHeightM + SKIN_M;
  for (let i = 0; i < ticks; i++) {
    const footH = capsule.origin.h + capsule.localH;
    const buoyant = Math.max(
      -SWIM_VERTICAL_MPS,
      Math.min(SWIM_VERTICAL_MPS, BUOYANCY_GAIN_PER_S * (surfaceM - FLOAT_FEET_DEPTH_M - footH)),
    );
    let target = buoyant;
    if (actionFlag === 2) target = -SWIM_VERTICAL_MPS;
    else if (actionFlag === 1 && footH < surfaceM - RISE_MIN_FEET_DEPTH_M) {
      target = SWIM_VERTICAL_MPS;
    }
    capsule.velH += (target - capsule.velH) * drag;
    capsule.localS += capsule.velS * dtS;
    capsule.localU += capsule.velU * dtS;
    capsule.localH += capsule.velH * dtS;

    const nextFootH = capsule.origin.h + capsule.localH;
    if (nextFootH < bedFloor) {
      capsule.localH = bedFloor - capsule.origin.h;
      if (capsule.velH < 0) capsule.velH = 0;
    }

    if (
      Math.abs(capsule.localS) > REBASE_DISTANCE_M ||
      Math.abs(capsule.localU) > REBASE_DISTANCE_M ||
      Math.abs(capsule.localH) > REBASE_DISTANCE_M
    ) {
      rebaseOrigin(capsule, circumferenceM);
      // Match core `rebaseOrigin` wrapping across seam if `ts0` was non-integer/wrapped.
      capsule.origin.ts0 = floorMod(capsule.origin.ts0, circumferenceM / TILE_BASE_M);
    }
  }
  return true;
}
