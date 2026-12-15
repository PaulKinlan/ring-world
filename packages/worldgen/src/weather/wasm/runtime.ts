// Synchronous <= 4,096 B Fixed-Width SIMD WebAssembly band kernel runtime for @arcward/worldgen
// weather bands (#1388, #6694; decision 2026-12-09-wat-wasm-for-hot-algorithms).
// Compiles synchronously on main thread, Web Workers, and Node; gracefully falls back to
// optimized pure-TS (`sampleWeatherBandTsFast`) when dynamic WebAssembly compilation is disallowed.
import { createWasmIdleController } from '../../context/wasm-idle.ts';
import { WEATHER_GX, WEATHER_GY } from '../band-ts.ts';
import { WEATHER_BAND_KERNEL_WASM_B64 } from './bytes.ts';

interface WeatherBandKernelExports {
  readonly mem: WebAssembly.Memory;
  initHx(synOct0: number, synOct1: number, px0: number): void;
  buildBaseWet(
    width: number,
    height: number,
    ns: number,
    nu: number,
    invWidth: number,
    baseRainMm: number,
    demandBase: number,
    rainF32Ptr: number,
    colAPtr: number,
    colBPtr: number,
    colFxPtr: number,
    baseWetPtr: number,
  ): void;
  evalWeatherBand(
    width: number,
    height: number,
    px0: number,
    halfWidthM: number,
    rimEffectM: number,
    seasonWetDelta: number,
    x0: number,
    y0: number,
    dx: number,
    dy: number,
    colFx0Ptr: number,
    colFx1Ptr: number,
    colTx0Ptr: number,
    colU0Ptr: number,
    colTx1Ptr: number,
    colU1Ptr: number,
    baseWetPtr: number,
    cloudPtr: number,
    precipPtr: number,
  ): void;
}

interface WeatherWasmState {
  readonly exports: WeatherBandKernelExports;
  lastBuf: ArrayBufferLike | null;
  f64View: Float64Array;
  f32View: Float32Array;
  u8View: Uint8Array;
  hxSynOct0: number;
  hxSynOct1: number;
  hxPx0: number;
  rainGridRef: Float32Array | null;
  rainNs: number;
  rainNu: number;
  wetWidth: number;
  wetHeight: number;
  wetBaseRainMm: number;
  wetDemandBase: number;
  wetBasePtr: number;
  outCloudPtr: number;
  outPrecipPtr: number;
  outTotal: number;
  cloudView: Uint8Array;
  precipView: Uint8Array;
}

const DYN_BASE_BYTES = 56_640;
const MAX_PX0 = 256;
const MAX_WASM_BYTES = 128 * 65_536; // Matches `(memory (export "mem") 3 128)` = 8 MiB max.

let cachedModule: WebAssembly.Module | null = null;
let cachedState: WeatherWasmState | null | undefined;
let disabledForTest = false;
let usedSinceIdleTick = false;
const idleController = createWasmIdleController(() => {
  if (usedSinceIdleTick) {
    usedSinceIdleTick = false;
    idleController.touch();
    return;
  }
  if (cachedState) cachedState = undefined;
});

/** Releases the growable weather-band WASM instance while keeping the compiled Module cached. */
export function disposeWeatherBandWasmInstance(): void {
  usedSinceIdleTick = false;
  idleController.dispose();
}

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function align16(n: number): number {
  return (n + 15) & ~15;
}

function getWeatherWasmState(): WeatherWasmState | null {
  if (disabledForTest) return null;
  if (cachedState !== undefined) {
    if (cachedState !== null) usedSinceIdleTick = true;
    return cachedState;
  }
  try {
    if (cachedModule === null) {
      cachedModule = new WebAssembly.Module(decodeBase64(WEATHER_BAND_KERNEL_WASM_B64));
    }
    const inst = new WebAssembly.Instance(cachedModule);
    const exports = inst.exports as unknown as WeatherBandKernelExports;
    const f64View = new Float64Array(exports.mem.buffer);
    // Upload interleaved 16B GXY[256] pairs at bytes 0..4095.
    for (let i = 0; i < 256; i++) {
      f64View[i * 2] = WEATHER_GX[i] as number;
      f64View[i * 2 + 1] = WEATHER_GY[i] as number;
    }
    cachedState = {
      exports,
      lastBuf: exports.mem.buffer,
      f64View,
      f32View: new Float32Array(exports.mem.buffer),
      u8View: new Uint8Array(exports.mem.buffer),
      hxSynOct0: 0,
      hxSynOct1: 0,
      hxPx0: -1,
      rainGridRef: null,
      rainNs: 0,
      rainNu: 0,
      wetWidth: -1,
      wetHeight: -1,
      wetBaseRainMm: 0,
      wetDemandBase: Number.NaN,
      wetBasePtr: -1,
      outCloudPtr: -1,
      outPrecipPtr: -1,
      outTotal: -1,
      cloudView: new Uint8Array(0),
      precipView: new Uint8Array(0),
    };
    usedSinceIdleTick = false;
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
    st.f32View = new Float32Array(st.lastBuf);
    st.u8View = new Uint8Array(st.lastBuf);
    st.outTotal = -1;
  }
}

/**
 * Evaluates the full weather cloud + precipitation byte band inside the fused Fixed-Width SIMD
 * Wasm kernel (2-octave synoptic fbm2 + ring-invariant `baseWet` cache + cloud/precip quantize).
 * Returns `false` when Wasm is unavailable, disabled, or bounds fail so callers fall back
 * transparently to `sampleWeatherBandTsFast`.
 */
export function trySampleWeatherBandWasm(
  rainGrid: Float32Array,
  ns: number,
  nu: number,
  synOct0: number,
  synOct1: number,
  px0: number,
  halfWidthM: number,
  rimEffectM: number,
  baseRainMm: number,
  demandBase: number,
  seasonWetDelta: number,
  width: number,
  height: number,
  x0: number,
  y0: number,
  dx: number,
  dy: number,
  invWidth: number,
  outCloud: Uint8Array,
  outPrecip: Uint8Array,
): boolean {
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    !Number.isSafeInteger(ns) ||
    !Number.isSafeInteger(nu) ||
    !Number.isSafeInteger(px0) ||
    width <= 0 ||
    height <= 0 ||
    ns < 1 ||
    nu < 2 ||
    px0 < 1 ||
    px0 > MAX_PX0 ||
    !(rainGrid instanceof Float32Array) ||
    rainGrid.length < ns * nu ||
    !Number.isFinite(halfWidthM) ||
    !Number.isFinite(rimEffectM) ||
    !Number.isFinite(baseRainMm) ||
    !Number.isFinite(demandBase) ||
    !Number.isFinite(seasonWetDelta) ||
    !Number.isFinite(x0) ||
    !Number.isFinite(y0) ||
    !Number.isFinite(dx) ||
    !Number.isFinite(dy) ||
    !Number.isFinite(invWidth)
  ) {
    return false;
  }

  const total = width * height;
  if (
    !Number.isSafeInteger(total) ||
    total <= 0 ||
    outCloud.length < total ||
    outPrecip.length < total
  ) {
    return false;
  }
  const yMaxAbs = Math.max(Math.abs(y0), Math.abs(y0 + (height - 1) * dy));
  const xMaxAbs = Math.max(Math.abs(x0), Math.abs(x0 + (width - 1) * dx));
  if (!(yMaxAbs < 1e8) || !(xMaxAbs < 1e9)) {
    return false;
  }

  const wPad = (width + 1) & ~1;
  const rainLen = ns * nu;
  const colFx0Ptr = DYN_BASE_BYTES;
  const colFx1Ptr = align16(colFx0Ptr + wPad * 4);
  const colTx0Ptr = align16(colFx1Ptr + wPad * 4);
  const colU0Ptr = align16(colTx0Ptr + wPad * 8);
  const colTx1Ptr = align16(colU0Ptr + wPad * 8);
  const colU1Ptr = align16(colTx1Ptr + wPad * 8);
  const baseWetPtr = align16(colU1Ptr + wPad * 8);
  const outBase = align16(baseWetPtr + total * 8 + 8);
  const cloudPtr = outBase;
  const precipPtr = align16(cloudPtr + total + 8);
  const outEnd = align16(precipPtr + total + 8);

  const rainF32Ptr = outBase;
  const rainColAPtr = align16(rainF32Ptr + rainLen * 4);
  const rainColBPtr = align16(rainColAPtr + wPad * 4);
  const rainColFxPtr = align16(rainColBPtr + wPad * 4);
  const wetScratchEnd = align16(rainColFxPtr + wPad * 8);

  const endBytes = Math.max(outEnd, wetScratchEnd);
  if (!Number.isSafeInteger(endBytes) || endBytes <= 0 || endBytes > MAX_WASM_BYTES) {
    return false;
  }

  const st = getWeatherWasmState();
  if (!st) return false;
  try {
    refreshViewsIfGrown(st, endBytes);
  } catch {
    return false;
  }

  if (st.hxSynOct0 !== synOct0 || st.hxSynOct1 !== synOct1 || st.hxPx0 !== px0) {
    st.exports.initHx(synOct0, synOct1, px0);
    st.hxSynOct0 = synOct0;
    st.hxSynOct1 = synOct1;
    st.hxPx0 = px0;
  }

  if (
    st.rainGridRef !== rainGrid ||
    st.rainNs !== ns ||
    st.rainNu !== nu ||
    st.wetWidth !== width ||
    st.wetHeight !== height ||
    st.wetBaseRainMm !== baseRainMm ||
    st.wetDemandBase !== demandBase ||
    st.wetBasePtr !== baseWetPtr
  ) {
    st.f32View.set(rainGrid.subarray(0, rainLen), rainF32Ptr >>> 2);
    st.exports.buildBaseWet(
      width,
      height,
      ns,
      nu,
      invWidth,
      baseRainMm,
      demandBase,
      rainF32Ptr,
      rainColAPtr,
      rainColBPtr,
      rainColFxPtr,
      baseWetPtr,
    );
    st.rainGridRef = rainGrid;
    st.rainNs = ns;
    st.rainNu = nu;
    st.wetWidth = width;
    st.wetHeight = height;
    st.wetBaseRainMm = baseRainMm;
    st.wetDemandBase = demandBase;
    st.wetBasePtr = baseWetPtr;
  }

  st.exports.evalWeatherBand(
    width,
    height,
    px0,
    halfWidthM,
    rimEffectM,
    seasonWetDelta,
    x0,
    y0,
    dx,
    dy,
    colFx0Ptr,
    colFx1Ptr,
    colTx0Ptr,
    colU0Ptr,
    colTx1Ptr,
    colU1Ptr,
    baseWetPtr,
    cloudPtr,
    precipPtr,
  );
  if (st.outCloudPtr !== cloudPtr || st.outPrecipPtr !== precipPtr || st.outTotal !== total) {
    st.cloudView = st.u8View.subarray(cloudPtr, cloudPtr + total);
    st.precipView = st.u8View.subarray(precipPtr, precipPtr + total);
    st.outCloudPtr = cloudPtr;
    st.outPrecipPtr = precipPtr;
    st.outTotal = total;
  }
  outCloud.set(st.cloudView);
  outPrecip.set(st.precipView);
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
