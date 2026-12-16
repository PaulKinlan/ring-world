// Synchronous <= 4,096 B zero-import WAT/WASM point kernel runtime for @arcward/worldgen
// `weatherInto()` (decision 2026-12-09-wat-wasm-for-hot-algorithms).
// Compiles synchronously on main thread, Web Workers, and Node; gracefully falls back to
// scalar TS (`evaluateCoreTs`) when dynamic WebAssembly compilation is disallowed (`workerd`).
import { dcos, dsin } from '@arcward/detmath';
import { createWasmIdleController } from '../../context/wasm-idle.ts';
import type { PrecipKind, WeatherSample } from '../types.ts';
import { WEATHER_POINT_KERNEL_WASM_B64 } from './point-bytes.ts';

const GRADIENTS = 256;
const MAX_SAFE_CELLS = 0x3fff_ffff;

// xxHash32 constants matching @arcward/noise bit-for-bit.
const P2 = 0x85eb_ca77;
const P3 = 0xc2b2_ae3d;
const P4 = 0x27d4_eb2f;
const P5 = 0x1656_67b1;
const OCTAVE_TAG = 0x6f63_7476;

function hashSeed(seed32: number): number {
  return (seed32 + P5 + 8) | 0;
}

function hashLane(h: number, v: number): number {
  const next = (h + Math.imul(v, P3)) | 0;
  return Math.imul((next << 17) | (next >>> 15), P4);
}

function hashY(h: number, y: number): number {
  let acc = hashLane(h, y);
  acc ^= acc >>> 15;
  acc = Math.imul(acc, P2);
  acc ^= acc >>> 13;
  acc = Math.imul(acc, P3);
  acc ^= acc >>> 16;
  return acc >>> 0;
}

function octaveStartH0(seed32: number, octaveIndex: number): number {
  const octSeed = hashY(hashLane(hashSeed(seed32 | 0), octaveIndex), OCTAVE_TAG) | 0;
  return hashSeed(octSeed);
}

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export interface WeatherPointWasmRingConfig {
  readonly stateId: number;
  readonly halfWidthM: number;
  readonly invScaleHeightM: number;
  readonly thinAirHeightM: number;
  readonly rimFadeStartM: number;
  readonly rimEffectM: number;
  readonly circM: number;
  readonly halfCircM: number;
  readonly hazeNorm: number;
  readonly seasonTempAmpC: number;
  readonly seasonWetAmp: number;
  readonly windSign: number;
  readonly aspectU: number;
  readonly stormCellSizeS: number;
  readonly stormCellSizeU: number;
  readonly stormRangeM: number;
  readonly stormCoreM: number;
  readonly synPeriodS: number;
  readonly gustPeriodS: number;
  readonly stormCellsS: number;
  readonly stormCellsU: number;
  readonly stormSeed: number;
  readonly synOct0: number;
  readonly synOct1: number;
  readonly gustOct0: number;
}

export function computeWeatherPointOctaveStarts(
  synopticSeed: number,
  gustSeed: number,
): { synOct0: number; synOct1: number; gustOct0: number } {
  return {
    synOct0: octaveStartH0(synopticSeed, 0),
    synOct1: octaveStartH0(synopticSeed, 1),
    gustOct0: octaveStartH0(gustSeed, 0),
  };
}

interface WeatherPointKernelExports {
  readonly mem: WebAssembly.Memory;
  evalWeatherPoint(
    sNorm: number,
    uNorm: number,
    h: number,
    lit: number,
    litGradS: number,
    climateWetness: number,
    climateTempC: number,
    seasonSin: number,
    synShiftNorm: number,
    gustShiftNorm: number,
    stormAdvectNorm: number,
    uDrift: number,
    rimProx: number,
  ): void;
}

interface WeatherPointWasmRuntime {
  readonly exports: WeatherPointKernelExports;
  readonly octStart: Int32Array; // byte 4096, 4 i32
  readonly ringF64: Float64Array; // byte 4112, 16 f64
  readonly ringI32: Int32Array; // byte 4256, 5 i32
  readonly out: Float64Array; // byte 4288, 9 f64
  activeStateId: number;
}

let cachedModule: WebAssembly.Module | null | undefined;
let cachedRuntime: WeatherPointWasmRuntime | null = null;
let disabledForTest = false;
let usedSinceIdleTick = false;
const idleController = createWasmIdleController(() => {
  if (usedSinceIdleTick) {
    usedSinceIdleTick = false;
    idleController.touch();
    return;
  }
  cachedRuntime = null;
});

/** Releases the 1-page weather-point WASM instance while keeping the compiled Module cached. */
export function disposeWeatherPointWasmInstance(): void {
  usedSinceIdleTick = false;
  idleController.dispose();
}

/** Returns the cached compiled `point-kernel.wasm` Module, or `null` if unavailable. */
export function getWeatherPointWasmModule(): WebAssembly.Module | null {
  if (disabledForTest) return null;
  if (cachedModule !== undefined) return cachedModule;
  try {
    if (typeof WebAssembly !== 'object' || typeof WebAssembly.Module !== 'function') {
      cachedModule = null;
      return null;
    }
    cachedModule = new WebAssembly.Module(decodeBase64(WEATHER_POINT_KERNEL_WASM_B64));
    return cachedModule;
  } catch {
    cachedModule = null;
    return null;
  }
}

function getWeatherPointRuntime(): WeatherPointWasmRuntime | null {
  if (disabledForTest) return null;
  if (cachedRuntime !== null) {
    usedSinceIdleTick = true;
    return cachedRuntime;
  }
  const mod = getWeatherPointWasmModule();
  if (mod === null) return null;
  try {
    const inst = new WebAssembly.Instance(mod);
    const exports = inst.exports as unknown as WeatherPointKernelExports;
    const buf = exports.mem.buffer;
    const gx = new Float64Array(buf, 0, GRADIENTS);
    const gy = new Float64Array(buf, 2048, GRADIENTS);
    for (let i = 0; i < GRADIENTS; i++) {
      const a = (i * 2 * Math.PI) / GRADIENTS;
      gx[i] = dcos(a) * Math.SQRT2;
      gy[i] = dsin(a) * Math.SQRT2;
    }
    cachedRuntime = {
      exports,
      octStart: new Int32Array(buf, 4096, 4),
      ringF64: new Float64Array(buf, 4112, 16),
      ringI32: new Int32Array(buf, 4256, 5),
      out: new Float64Array(buf, 4288, 9),
      activeStateId: -1,
    };
    usedSinceIdleTick = false;
    idleController.touch();
    return cachedRuntime;
  } catch {
    cachedModule = null;
    cachedRuntime = null;
    return null;
  }
}

function isValidConfig(cfg: WeatherPointWasmRingConfig): boolean {
  return (
    Number.isInteger(cfg.synPeriodS) &&
    cfg.synPeriodS >= 1 &&
    cfg.synPeriodS <= MAX_SAFE_CELLS &&
    Number.isInteger(cfg.gustPeriodS) &&
    cfg.gustPeriodS >= 1 &&
    cfg.gustPeriodS <= MAX_SAFE_CELLS &&
    Number.isInteger(cfg.stormCellsS) &&
    cfg.stormCellsS >= 1 &&
    cfg.stormCellsS <= MAX_SAFE_CELLS &&
    Number.isInteger(cfg.stormCellsU) &&
    cfg.stormCellsU >= 1 &&
    cfg.stormCellsU <= MAX_SAFE_CELLS &&
    Number.isFinite(cfg.halfWidthM) &&
    cfg.halfWidthM > 0 &&
    Number.isFinite(cfg.invScaleHeightM) &&
    cfg.invScaleHeightM > 0 &&
    Number.isFinite(cfg.thinAirHeightM) &&
    Number.isFinite(cfg.rimFadeStartM) &&
    Number.isFinite(cfg.rimEffectM) &&
    Number.isFinite(cfg.circM) &&
    cfg.circM > 0 &&
    Number.isFinite(cfg.halfCircM) &&
    Number.isFinite(cfg.aspectU) &&
    Number.isFinite(cfg.stormCellSizeS) &&
    Number.isFinite(cfg.stormCellSizeU) &&
    Number.isFinite(cfg.stormRangeM) &&
    Number.isFinite(cfg.stormCoreM)
  );
}

const PRECIP_CODES: readonly PrecipKind[] = ['none', 'rain', 'snow', 'dust'];

/**
 * Evaluates a single weather point in synchronous WASM when active and bounds-safe,
 * writing all fields into `out`. Returns `false` so callers cleanly fall back to TS when disabled
 * or if ring geometry exceeds safe i32 lattice range.
 */
export function tryEvalWeatherPointWasm(
  cfg: WeatherPointWasmRingConfig,
  sNorm: number,
  uNorm: number,
  h: number,
  lit: number,
  litGradS: number,
  climateWetness: number,
  climateTempC: number,
  seasonPhase: number,
  seasonSin: number,
  synShiftNorm: number,
  gustShiftNorm: number,
  stormAdvectNorm: number,
  uDrift: number,
  rimProx: number,
  out: WeatherSample,
): boolean {
  const rt = getWeatherPointRuntime();
  if (!rt) return false;
  if (!Number.isFinite(sNorm) || !Number.isFinite(uNorm) || !Number.isFinite(h)) return false;

  if (rt.activeStateId !== cfg.stateId) {
    if (!isValidConfig(cfg)) return false;
    const f = rt.ringF64;
    f[0] = cfg.halfWidthM;
    f[1] = cfg.invScaleHeightM;
    f[2] = cfg.thinAirHeightM;
    f[3] = cfg.rimFadeStartM;
    f[4] = cfg.rimEffectM;
    f[5] = cfg.circM;
    f[6] = cfg.halfCircM;
    f[7] = cfg.hazeNorm;
    f[8] = cfg.seasonTempAmpC;
    f[9] = cfg.seasonWetAmp;
    f[10] = cfg.windSign;
    f[11] = cfg.aspectU;
    f[12] = cfg.stormCellSizeS;
    f[13] = cfg.stormCellSizeU;
    f[14] = cfg.stormRangeM;
    f[15] = cfg.stormCoreM;

    const i = rt.ringI32;
    i[0] = cfg.synPeriodS;
    i[1] = cfg.gustPeriodS;
    i[2] = cfg.stormCellsS;
    i[3] = cfg.stormCellsU;
    i[4] = cfg.stormSeed | 0;

    rt.octStart[0] = cfg.synOct0;
    rt.octStart[1] = cfg.synOct1;
    rt.octStart[2] = cfg.gustOct0;
    rt.activeStateId = cfg.stateId;
  }

  try {
    rt.exports.evalWeatherPoint(
      sNorm,
      uNorm,
      h,
      lit,
      litGradS,
      climateWetness,
      climateTempC,
      seasonSin,
      synShiftNorm,
      gustShiftNorm,
      stormAdvectNorm,
      uDrift,
      rimProx,
    );
  } catch {
    return false;
  }

  const o = rt.out;
  out.precipKind = PRECIP_CODES[o[0] as number] ?? 'none';
  out.precipRate = o[1] as number;
  out.windS_mps = o[2] as number;
  out.windU_mps = o[3] as number;
  out.cloudCover = o[4] as number;
  out.visibilityM = o[5] as number;
  out.stormCellDistM = o[6] as number;
  out.seasonPhase = seasonPhase;
  out.tempC = o[7] as number;
  out.airDensity = o[8] as number;
  return true;
}

export function isWeatherPointWasmActive(): boolean {
  return getWeatherPointRuntime() !== null;
}

/** Test helper forcing scalar TS fallback path to verify parity and `workerd`-style fallback. */
export function setWeatherPointWasmDisabled(disabled: boolean): void {
  disabledForTest = disabled;
}
