// Synchronous WAT/WASM runtime bridge & pure-TS fallback for `@arcward/sim` river bottle
// advection (`packages/sim/src/artifacts`).
//
// `advect-kernel.wasm` is <= 4,096 B with zero external imports and static 2-page (128 KiB)
// linear memory so `new WebAssembly.Module(bytes)` compiles synchronously in browsers, workers,
// and Node, while degrading cleanly to pure TS when WebAssembly is unavailable.
import {
  deltaPosS,
  normalisePos,
  type RingPos,
  type RingSpec,
  type WaterSample,
} from '@arcward/core';
import {
  BOTTLE_DRIFT_FACTOR,
  BOTTLE_MAX_STEP_SPEED_MPS,
  BOTTLE_MIN_FLOW_SPEED_MPS,
  type BottleRecord,
} from '../types.ts';
import { ADVECT_KERNEL_WASM_B64 } from './bytes.ts';

export const ADVECT_WASM_MAX_BATCH = 512;

export const WATER_KIND_MISSING = 0;
export const WATER_KIND_FLOWING = 1;
export const WATER_KIND_SEA = 2;
export const WATER_KIND_DRY = 3;

export interface AdvectKernelExports {
  readonly mem: WebAssembly.Memory;
  initBottleStep(
    ts0: number,
    s: number,
    u: number,
    h: number,
    traveledM: number,
    lastSimS: number,
    C: number,
    W: number,
    dtS: number,
    stallCount: number,
  ): number;
  beginSubstep(
    kind0: number,
    surf0: number,
    depth0: number,
    flowS0: number,
    flowU0: number,
  ): number;
  midSubstep(kindM: number, depthM: number, flowSM: number, flowUM: number): number;
  endSubstep(kind1: number, surf1: number, depth1: number, flowS1: number, flowU1: number): number;
  advectUniformBatch(
    count: number,
    steps: number,
    C: number,
    W: number,
    hDt: number,
    flowS: number,
    flowU: number,
    surfM: number,
  ): number;
}

export interface AdvectWasmRuntime {
  readonly byteLength: number;
  readonly exports: AdvectKernelExports;
  /** `stF64[0..19]`: p0(0..3), C(4), halfW(5), traveledM(6), lastSimS(7), hDt(8), mid(9..11), next(12..14), v1(15..16), s0Surf(17), tiles(18). */
  readonly stF64: Float64Array;
  /** `stI32[0..1]` at byte 256: stallCount(0), substeps(1). */
  readonly stI32: Int32Array;
  readonly bTs0: Float64Array;
  readonly bS: Float64Array;
  readonly bU: Float64Array;
  readonly bH: Float64Array;
  readonly bTraveled: Float64Array;
  readonly bLastSim: Float64Array;
  readonly bState: Uint8Array;
}

const B64_LUT = /* @__PURE__ */ (() => {
  const lut = new Int16Array(128).fill(-1);
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < chars.length; i++) {
    lut[chars.charCodeAt(i)] = i;
  }
  return lut;
})();

/** Pure-JS `atob`-free base64 decoder safe in workers, Node, and DOM-less runtimes. */
export function decodeAdvectWasmB64(b64: string): Uint8Array<ArrayBuffer> {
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

let cachedRuntime: AdvectWasmRuntime | null | undefined;
let forceTsFallback = false;

export function setForceAdvectTsFallback(fallback: boolean): void {
  forceTsFallback = Boolean(fallback);
}

export function isAdvectWasmActive(): boolean {
  return getAdvectWasmRuntime() !== null;
}

export function getAdvectWasmRuntime(): AdvectWasmRuntime | null {
  if (forceTsFallback) return null;
  if (cachedRuntime !== undefined) return cachedRuntime;
  if (
    typeof WebAssembly !== 'object' ||
    WebAssembly === null ||
    typeof WebAssembly.Module !== 'function'
  ) {
    cachedRuntime = null;
    return null;
  }
  try {
    const bytes = decodeAdvectWasmB64(ADVECT_KERNEL_WASM_B64);
    const mod = new WebAssembly.Module(bytes);
    const inst = new WebAssembly.Instance(mod);
    const exports = inst.exports as unknown as AdvectKernelExports;
    const buf = exports.mem.buffer;
    cachedRuntime = {
      byteLength: bytes.byteLength,
      exports,
      stF64: new Float64Array(buf, 0, 20),
      stI32: new Int32Array(buf, 256, 2),
      bTs0: new Float64Array(buf, 512, ADVECT_WASM_MAX_BATCH),
      bS: new Float64Array(buf, 4608, ADVECT_WASM_MAX_BATCH),
      bU: new Float64Array(buf, 8704, ADVECT_WASM_MAX_BATCH),
      bH: new Float64Array(buf, 12800, ADVECT_WASM_MAX_BATCH),
      bTraveled: new Float64Array(buf, 16896, ADVECT_WASM_MAX_BATCH),
      bLastSim: new Float64Array(buf, 20992, ADVECT_WASM_MAX_BATCH),
      bState: new Uint8Array(buf, 104960, ADVECT_WASM_MAX_BATCH),
    };
    return cachedRuntime;
  } catch {
    cachedRuntime = null;
    return null;
  }
}

export function encodeWaterKind(sample: WaterSample | undefined): number {
  if (!sample) return WATER_KIND_MISSING;
  const k = sample.kind;
  if (k === 'river' || k === 'stream' || k === 'lake') return WATER_KIND_FLOWING;
  if (k === 'sea') return WATER_KIND_SEA;
  return WATER_KIND_DRY;
}

function clampU(u: number, halfW: number): number {
  if (u < -halfW) return -halfW;
  if (u > halfW) return halfW;
  return u;
}

const MAX_SAFE_RING_COORD = 1e15;

function isFinitePos(pos: RingPos): boolean {
  return (
    Number.isFinite(pos.ts0) &&
    Math.abs(pos.ts0) <= MAX_SAFE_RING_COORD &&
    Number.isFinite(pos.s) &&
    Math.abs(pos.s) <= MAX_SAFE_RING_COORD &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

/** Pure-TS reference for uniform-flow RK2 batch advection (used when WASM is unavailable). */
export function advectUniformBatchTs(
  bottles: readonly BottleRecord[],
  steps: number,
  spec: Pick<RingSpec, 'circumferenceM' | 'widthM'>,
  hDt: number,
  flowS: number,
  flowU: number,
  surfM: number,
): number {
  const count = Math.min(bottles.length, ADVECT_WASM_MAX_BATCH);
  if (count <= 0 || steps <= 0) return 0;
  if (!Number.isFinite(flowS) || !Number.isFinite(flowU)) return 0;
  const flowSpeed = Math.hypot(flowS, flowU);
  if (!Number.isFinite(flowSpeed) || flowSpeed < BOTTLE_MIN_FLOW_SPEED_MPS) return 0;
  let vx = flowS * BOTTLE_DRIFT_FACTOR;
  let vy = flowU * BOTTLE_DRIFT_FACTOR;
  const vMag = Math.hypot(vx, vy);
  if (vMag > BOTTLE_MAX_STEP_SPEED_MPS && vMag > 0) {
    const scale = BOTTLE_MAX_STEP_SPEED_MPS / vMag;
    vx *= scale;
    vy *= scale;
  }
  const C = spec.circumferenceM;
  const halfW = spec.widthM * 0.5;
  for (let i = 0; i < count; i++) {
    const b = bottles[i];
    if (b?.state !== 'drifting') continue;
    for (let k = 0; k < steps; k++) {
      const prevTs0 = b.pos.ts0;
      const prevS = b.pos.s;
      const prevU = b.pos.u;
      const next = normalisePos(
        {
          ts0: prevTs0,
          s: prevS + vx * hDt,
          u: clampU(prevU + vy * hDt, halfW),
          h: surfM,
        },
        C,
      );
      if (!isFinitePos(next)) break;
      const ds = deltaPosS({ ts0: prevTs0, s: prevS, u: prevU, h: b.pos.h }, next, C);
      const dist = Math.hypot(ds, next.u - prevU);
      b.pos.ts0 = next.ts0;
      b.pos.s = next.s;
      b.pos.u = next.u;
      if (Number.isFinite(surfM)) b.pos.h = surfM;
      if (Number.isFinite(dist) && dist > 0) {
        b.traveledM = Number.isFinite(b.traveledM) && b.traveledM >= 0 ? b.traveledM + dist : dist;
      }
      b.lastSimS = Number.isFinite(b.lastSimS) ? b.lastSimS + hDt : hDt;
    }
  }
  return count;
}

/**
 * Advances up to `ADVECT_WASM_MAX_BATCH` (`512`) drifting bottles across `steps` uniform-flow
 * substeps inside linear memory (`advectUniformBatch`), falling back cleanly to pure TS.
 */
export function advectUniformBatch(
  bottles: readonly BottleRecord[],
  steps: number,
  spec: Pick<RingSpec, 'circumferenceM' | 'widthM'>,
  hDt: number,
  flowS: number,
  flowU: number,
  surfM: number,
): number {
  const rt = getAdvectWasmRuntime();
  if (!rt) {
    return advectUniformBatchTs(bottles, steps, spec, hDt, flowS, flowU, surfM);
  }
  const count = Math.min(bottles.length, ADVECT_WASM_MAX_BATCH);
  if (count <= 0 || steps <= 0) return 0;
  const { bTs0, bS, bU, bH, bTraveled, bLastSim, bState, exports } = rt;
  for (let i = 0; i < count; i++) {
    const b = bottles[i];
    if (b?.state !== 'drifting') {
      bState[i] = 1;
      continue;
    }
    bState[i] = 0;
    bTs0[i] = b.pos.ts0;
    bS[i] = b.pos.s;
    bU[i] = b.pos.u;
    bH[i] = b.pos.h;
    bTraveled[i] = b.traveledM;
    bLastSim[i] = b.lastSimS;
  }
  const processed = exports.advectUniformBatch(
    count,
    steps,
    spec.circumferenceM,
    spec.widthM,
    hDt,
    flowS,
    flowU,
    surfM,
  );
  if (processed <= 0) return 0;
  for (let i = 0; i < count; i++) {
    if (bState[i] !== 0) continue;
    const b = bottles[i];
    if (!b) continue;
    b.pos.ts0 = bTs0[i] ?? b.pos.ts0;
    b.pos.s = bS[i] ?? b.pos.s;
    b.pos.u = bU[i] ?? b.pos.u;
    b.pos.h = bH[i] ?? b.pos.h;
    b.traveledM = bTraveled[i] ?? b.traveledM;
    b.lastSimS = bLastSim[i] ?? b.lastSimS;
  }
  return processed;
}
