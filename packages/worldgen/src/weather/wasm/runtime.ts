// Synchronous <= 4,096 B WebAssembly band kernel runtime for @arcward/worldgen weather bands
// (#1388; decision 2026-12-09-wat-wasm-for-hot-algorithms).
// Compiles synchronously on main thread, Web Workers, and Node; gracefully falls back to
// scalar TS (`sampleWeatherBandTs`) when dynamic WebAssembly compilation is disallowed.
import { createWasmIdleController } from '../../context/wasm-idle.ts';
import { WEATHER_BAND_KERNEL_WASM_B64 } from './bytes.ts';

interface WeatherBandKernelExports {
  readonly mem: WebAssembly.Memory;
  fillColLut(
    width: number,
    ns: number,
    invWidth: number,
    colAPtr: number,
    colBPtr: number,
    colFxPtr: number,
  ): void;
  evalWeatherBand(
    width: number,
    height: number,
    ns: number,
    nu: number,
    halfWidthM: number,
    rimEffectM: number,
    baseRainMm: number,
    demandBase: number,
    seasonWetDelta: number,
    rainPtr: number,
    colAPtr: number,
    colBPtr: number,
    colFxPtr: number,
    synPtr: number,
    cloudPtr: number,
    precipPtr: number,
  ): void;
}

interface WeatherWasmState {
  readonly exports: WeatherBandKernelExports;
  lastBuf: ArrayBufferLike | null;
  f64View: Float64Array;
  u8View: Uint8Array;
  rainGridRef: Float32Array | null;
  rainNs: number;
  rainNu: number;
  colWidth: number;
  colNs: number;
  colAPtr: number;
  colBPtr: number;
  colFxPtr: number;
  synPtr: number;
  cloudPtr: number;
  precipPtr: number;
}

let cachedModule: WebAssembly.Module | null = null;
let cachedState: WeatherWasmState | null | undefined;
let disabledForTest = false;
const idleController = createWasmIdleController(() => {
  if (cachedState) cachedState = undefined;
});

/** Releases the growable weather-band WASM instance while keeping the compiled Module cached. */
export function disposeWeatherBandWasmInstance(): void {
  idleController.dispose();
}

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const MAX_WASM_BYTES = 0x4000_0000;

function align8(n: number): number {
  return (n + 7) & ~7;
}

function getWeatherWasmState(): WeatherWasmState | null {
  if (disabledForTest) return null;
  if (cachedState !== undefined) {
    if (cachedState !== null) idleController.touch();
    return cachedState;
  }
  try {
    if (cachedModule === null) {
      cachedModule = new WebAssembly.Module(decodeBase64(WEATHER_BAND_KERNEL_WASM_B64));
    }
    const inst = new WebAssembly.Instance(cachedModule);
    const exports = inst.exports as unknown as WeatherBandKernelExports;
    cachedState = {
      exports,
      lastBuf: exports.mem.buffer,
      f64View: new Float64Array(exports.mem.buffer),
      u8View: new Uint8Array(exports.mem.buffer),
      rainGridRef: null,
      rainNs: 0,
      rainNu: 0,
      colWidth: -1,
      colNs: -1,
      colAPtr: 0,
      colBPtr: 0,
      colFxPtr: 0,
      synPtr: 0,
      cloudPtr: 0,
      precipPtr: 0,
    };
    idleController.touch();
  } catch {
    cachedState = null;
  }
  return cachedState;
}

function refreshViewsIfGrown(st: WeatherWasmState, neededBytes: number): void {
  const curBytes = st.exports.mem.buffer.byteLength;
  if (neededBytes > curBytes) {
    const addPages = Math.ceil((neededBytes - curBytes) / 65_536);
    st.exports.mem.grow(addPages);
  }
  if (st.lastBuf !== st.exports.mem.buffer) {
    st.lastBuf = st.exports.mem.buffer;
    st.f64View = new Float64Array(st.lastBuf);
    st.u8View = new Uint8Array(st.lastBuf);
  }
}

/**
 * Ensures Wasm linear memory has capacity for `(ns * nu)` rain values, column LUT, `width*height`
 * f64 synoptic noise, and cloud/precip byte planes; uploads `rainGrid` & builds column LUT only
 * when needed; and returns a `Float64Array` view backed directly by Wasm memory for `fbm2Tile`.
 * Returns `null` when Wasm is unavailable/disabled so callers fall back to `sampleWeatherBandTs`.
 */
export function tryAcquireWeatherBandSynBuffer(
  rainGrid: Float32Array,
  ns: number,
  nu: number,
  width: number,
  height: number,
): Float64Array | null {
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    !Number.isSafeInteger(ns) ||
    !Number.isSafeInteger(nu) ||
    width <= 0 ||
    height <= 0 ||
    ns < 1 ||
    nu < 2 ||
    rainGrid.length < ns * nu
  ) {
    return null;
  }
  const st = getWeatherWasmState();
  if (!st) return null;

  const rainLen = ns * nu;
  const total = width * height;
  const rawEstimate = rainLen * 8 + width * 16 + total * 10 + 64;
  if (!Number.isFinite(rawEstimate) || rawEstimate <= 0 || rawEstimate > MAX_WASM_BYTES) {
    return null;
  }
  const colAPtr = align8(rainLen * 8);
  const colBPtr = align8(colAPtr + width * 4);
  const colFxPtr = align8(colBPtr + width * 4);
  const synPtr = align8(colFxPtr + width * 8);
  const cloudPtr = align8(synPtr + total * 8);
  const precipPtr = cloudPtr + total;
  const endBytes = align8(precipPtr + total);
  if (endBytes <= 0 || endBytes > MAX_WASM_BYTES) return null;

  try {
    refreshViewsIfGrown(st, endBytes);
  } catch {
    return null;
  }

  if (st.rainGridRef !== rainGrid || st.rainNs !== ns || st.rainNu !== nu) {
    st.f64View.set(rainGrid.subarray(0, rainLen), 0);
    st.rainGridRef = rainGrid;
    st.rainNs = ns;
    st.rainNu = nu;
  }

  if (
    st.colWidth !== width ||
    st.colNs !== ns ||
    st.colAPtr !== colAPtr ||
    st.colBPtr !== colBPtr ||
    st.colFxPtr !== colFxPtr
  ) {
    st.exports.fillColLut(width, ns, 1 / width, colAPtr, colBPtr, colFxPtr);
    st.colWidth = width;
    st.colNs = ns;
    st.colAPtr = colAPtr;
    st.colBPtr = colBPtr;
    st.colFxPtr = colFxPtr;
  }

  st.synPtr = synPtr;
  st.cloudPtr = cloudPtr;
  st.precipPtr = precipPtr;
  return st.f64View.subarray(synPtr >>> 3, (synPtr >>> 3) + total);
}

/** Runs the Wasm weather band pixel pass after `fbm2Tile` fills the acquired buffer. */
export function tryEvalWeatherBandWasm(
  width: number,
  height: number,
  ns: number,
  nu: number,
  halfWidthM: number,
  rimEffectM: number,
  baseRainMm: number,
  demandBase: number,
  seasonWetDelta: number,
  outCloud: Uint8Array,
  outPrecip: Uint8Array,
): boolean {
  const st = getWeatherWasmState();
  if (!st || st.rainGridRef === null || st.colWidth !== width || st.colNs !== ns) return false;
  const total = width * height;
  if (
    !Number.isSafeInteger(total) ||
    total <= 0 ||
    outCloud.length < total ||
    outPrecip.length < total
  ) {
    return false;
  }
  if (st.lastBuf !== st.exports.mem.buffer) {
    st.lastBuf = st.exports.mem.buffer;
    st.f64View = new Float64Array(st.lastBuf);
    st.u8View = new Uint8Array(st.lastBuf);
  }
  st.exports.evalWeatherBand(
    width,
    height,
    ns,
    nu,
    halfWidthM,
    rimEffectM,
    baseRainMm,
    demandBase,
    seasonWetDelta,
    0,
    st.colAPtr,
    st.colBPtr,
    st.colFxPtr,
    st.synPtr,
    st.cloudPtr,
    st.precipPtr,
  );
  outCloud.set(st.u8View.subarray(st.cloudPtr, st.cloudPtr + total));
  outPrecip.set(st.u8View.subarray(st.precipPtr, st.precipPtr + total));
  return true;
}

/** Test helper forcing scalar TS fallback path to verify parity and `workerd`-style fallback. */
export function setWeatherBandWasmDisabled(disabled: boolean): void {
  disabledForTest = disabled;
}

/** Returns true when the synchronous Wasm band kernel compiled and is active. */
export function isWeatherBandWasmActive(): boolean {
  return getWeatherWasmState() !== null;
}
