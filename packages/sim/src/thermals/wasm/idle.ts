import { floorMod, type RingPos, TILE_BASE_M } from '@arcward/core';

/** Idle duration (ms) before dropping live thermals WASM linear memory while retaining the Module. */
export const THERMALS_WASM_IDLE_MS = 1000;

export const THERMALS_WASM_MAX_COLS = 512;

export function wrapPosForWasm(
  pos: Readonly<RingPos>,
  circumferenceM: number,
  out: RingPos,
): RingPos {
  const tilesPerRing = circumferenceM / TILE_BASE_M;
  let ts0 = pos.ts0;
  let s = pos.s;
  if (Number.isFinite(tilesPerRing) && tilesPerRing > 0) {
    if (ts0 < 0 || ts0 >= tilesPerRing) ts0 = floorMod(ts0, tilesPerRing);
    if (s < 0 || s >= TILE_BASE_M) {
      const carry = Math.floor(s / TILE_BASE_M);
      s = floorMod(s, TILE_BASE_M);
      if (Number.isFinite(carry)) ts0 = floorMod(ts0 + carry, tilesPerRing);
    }
  }
  out.ts0 = Number.isFinite(ts0) ? ts0 : 0;
  out.s = Number.isFinite(s) ? s : 0;
  out.u = pos.u;
  out.h = pos.h;
  return out;
}

export function decodeThermalsBase64(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export interface ThermalsKernelExports {
  mem: WebAssembly.Memory;
  evalThermalColumnsBatch(
    count: number,
    posTs0: number,
    posS: number,
    posU: number,
    posH: number,
    circumferenceM: number,
    rhoFactor: number,
    spireEmAssistFloor: number,
  ): void;
  scanRimCascadeSide(
    startCount: number,
    sideSign: number,
    baseSeed: number,
    centerCell: number,
    spanCells: number,
    cellCount: number,
    cellM: number,
    circumferenceM: number,
    halfW: number,
    rimBandM: number,
    posTs0: number,
    posS: number,
    posU: number,
    queryRadiusM: number,
    cascadeRadiusM: number,
    cascadeMaxHeightM: number,
    topM: number,
  ): number;
}

export interface ThermalsWasmRuntime {
  readonly exports: ThermalsKernelExports;
  buffer: ArrayBufferLike;
  colTs0: Float64Array;
  colS: Float64Array;
  colU: Float64Array;
  colH: Float64Array;
  colRadius: Float64Array;
  colHeight: Float64Array;
  colPeakLift: Float64Array;
  colCondScale: Float64Array;
  colKind: Uint8Array;
  outLifts: Float64Array;
  cascTs0: Float64Array;
  cascS: Float64Array;
  cascU: Float64Array;
  cascRadius: Float64Array;
  cascHeight: Float64Array;
  cascCell: Int32Array;
  cascSide: Int32Array;
}

export function bindThermalsViews(exports: ThermalsKernelExports): ThermalsWasmRuntime {
  const buf = exports.mem.buffer;
  return {
    exports,
    buffer: buf,
    colTs0: new Float64Array(buf, 0, THERMALS_WASM_MAX_COLS),
    colS: new Float64Array(buf, 4096, THERMALS_WASM_MAX_COLS),
    colU: new Float64Array(buf, 8192, THERMALS_WASM_MAX_COLS),
    colH: new Float64Array(buf, 12288, THERMALS_WASM_MAX_COLS),
    colRadius: new Float64Array(buf, 16384, THERMALS_WASM_MAX_COLS),
    colHeight: new Float64Array(buf, 20480, THERMALS_WASM_MAX_COLS),
    colPeakLift: new Float64Array(buf, 24576, THERMALS_WASM_MAX_COLS),
    colCondScale: new Float64Array(buf, 28672, THERMALS_WASM_MAX_COLS),
    colKind: new Uint8Array(buf, 32768, THERMALS_WASM_MAX_COLS),
    outLifts: new Float64Array(buf, 33280, 4),
    cascTs0: new Float64Array(buf, 36864, THERMALS_WASM_MAX_COLS),
    cascS: new Float64Array(buf, 40960, THERMALS_WASM_MAX_COLS),
    cascU: new Float64Array(buf, 45056, THERMALS_WASM_MAX_COLS),
    cascRadius: new Float64Array(buf, 49152, THERMALS_WASM_MAX_COLS),
    cascHeight: new Float64Array(buf, 53248, THERMALS_WASM_MAX_COLS),
    cascCell: new Int32Array(buf, 57344, THERMALS_WASM_MAX_COLS),
    cascSide: new Int32Array(buf, 59392, THERMALS_WASM_MAX_COLS),
  };
}

interface ThermalsWasmIdleController {
  arm(): void;
  touch(): void;
  clear(): void;
}

/** Lightweight dirty-flag idle timer controller (`0 Date.now()`, `.unref?.()`, Node & browser safe). */
export function createThermalsWasmIdleController(
  onIdle: () => void,
  idleMs: number,
): ThermalsWasmIdleController {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let touched = false;

  const clear = (): void => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    touched = false;
  };

  const arm = (): void => {
    if (typeof setTimeout !== 'function') return;
    touched = false;
    const next = setTimeout(() => {
      timer = null;
      if (touched) {
        arm();
        return;
      }
      onIdle();
    }, idleMs);
    if (typeof next === 'object' && next !== null && 'unref' in next) {
      (next as { unref?: () => void }).unref?.();
    }
    timer = next;
  };

  const touch = (): void => {
    if (timer !== null) {
      touched = true;
      return;
    }
    arm();
  };

  return { arm, touch, clear };
}
