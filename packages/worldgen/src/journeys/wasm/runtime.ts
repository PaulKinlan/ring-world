// Lazy synchronous WebAssembly runtime for @arcward/worldgen/journeys probes (#6170).
// Compiles <= 4,096 B WAT kernels (`probe-kernel.wasm` + Fixed-Width v128 SIMD `pair-kernel.wasm`)
// synchronously on browser main threads, Web Workers, and Node, with transparent fallback to
// `evalBaseHeightNormalisedTs` when WASM compilation is unavailable.
import { dcos, dsin } from '@arcward/detmath';
import { type RingContext, TERRACE_STRENGTH } from '../../context/ring-context.ts';
import { createWasmIdleController } from '../../context/wasm-idle.ts';
import { resolveTerrainVersion } from '../../terrain/v2.ts';
import {
  decodeWasmBase64,
  hashSeed32,
  LOCAL_OCTAVE_NORM,
  MAX_PROVINCE_STYLES,
  populateInterleavedGradTables,
  validateAndWriteRingTables,
} from '../../terrain/wasm/shared.ts';
import { PAIR_KERNEL_WASM_B64, PROBE_KERNEL_WASM_B64 } from './bytes.ts';

const MAX_COORD_S = 1e14;
const MAX_COORD_U = 1e9;
const TWO_PI = 2 * Math.PI;
const INV_TWO_PI = 1 / TWO_PI;
export const EARLY_WATER_SENTINEL = -1e29;

interface KernelTables {
  readonly octH0Builder: Int32Array;
  readonly octH0Fbm: Int32Array;
  readonly octH0Ridged: Int32Array;
  readonly provCdf: Float64Array;
  readonly styleAmp: Float64Array;
  readonly styleRidge: Float64Array;
  readonly styleTerrace: Float64Array;
  readonly params: Float64Array;
  readonly iparams: Int32Array;
  lastCtx: RingContext | null;
  resetCache(): void;
}

interface ProbeRuntime extends KernelTables {
  readonly statusView: Int32Array;
  readonly pCountView: Int32Array;
  readonly provNw: Float64Array;
  readonly provSi: Int32Array;
  evalBaseMaybeWater(
    ts0: number,
    s: number,
    u: number,
    bandVal: number,
    waterThresh: number,
    b4: number,
    b6: number,
  ): number;
  evalTerraceFinish(basePlusDelta: number, waterThresh: number, b4: number, b6: number): number;
}

interface PairRuntime extends KernelTables {
  readonly pairOut: Float64Array;
  evalBasePair(
    ts0A: number,
    sA: number,
    uA: number,
    bandA: number,
    ts0B: number,
    sB: number,
    uB: number,
    bandB: number,
  ): number;
}

let probeBytes: Uint8Array<ArrayBuffer> | null = null;
let pairBytes: Uint8Array<ArrayBuffer> | null = null;
let probeModule: WebAssembly.Module | null = null;
let pairModule: WebAssembly.Module | null = null;
let probeRt: ProbeRuntime | null = null;
let pairRt: PairRuntime | null = null;
let wasmUnavailable = false;
let forceTsFallback = false;

const probeIdle = createWasmIdleController(() => {
  probeRt = null;
});
const pairIdle = createWasmIdleController(() => {
  pairRt = null;
});

/** Releases cached journeys probe & pair WASM instances while keeping compiled Modules cached. */
export function disposeJourneysWasmInstances(): void {
  probeIdle.dispose();
  pairIdle.dispose();
}

export function hasJourneysWasmInstancesForTests(): { probe: boolean; pair: boolean } {
  return { probe: probeRt !== null, pair: pairRt !== null };
}

export function getJourneyProbeWasmBytes(): Uint8Array<ArrayBuffer> {
  if (probeBytes === null) probeBytes = decodeWasmBase64(PROBE_KERNEL_WASM_B64);
  return probeBytes;
}

export function getJourneyPairWasmBytes(): Uint8Array<ArrayBuffer> {
  if (pairBytes === null) pairBytes = decodeWasmBase64(PAIR_KERNEL_WASM_B64);
  return pairBytes;
}

export function setForceJourneyWasmFallback(force: boolean): void {
  forceTsFallback = force;
}

function initKernelTables(exports: Record<string, unknown>, mem: WebAssembly.Memory): KernelTables {
  const { buffer } = mem;
  populateInterleavedGradTables(new Float64Array(buffer, 0, 512));
  return {
    octH0Builder: new Int32Array(buffer, 4096, 4),
    octH0Fbm: new Int32Array(buffer, 4112, 16),
    octH0Ridged: new Int32Array(buffer, 4176, 16),
    provCdf: new Float64Array(buffer, 4240, MAX_PROVINCE_STYLES),
    styleAmp: new Float64Array(buffer, 4752, MAX_PROVINCE_STYLES),
    styleRidge: new Float64Array(buffer, 5264, MAX_PROVINCE_STYLES),
    styleTerrace: new Float64Array(buffer, 5776, MAX_PROVINCE_STYLES),
    params: new Float64Array(buffer, 6784, 9),
    iparams: new Int32Array(buffer, 6912, 3),
    lastCtx: null,
    resetCache: exports.resetCache as () => void,
  };
}

function compileAndInstantiate(
  bytes: Uint8Array<ArrayBuffer>,
  cachedMod: WebAssembly.Module | null,
): { mod: WebAssembly.Module; instance: WebAssembly.Instance } | null {
  if (wasmUnavailable) return null;
  try {
    if (typeof WebAssembly !== 'object' || typeof WebAssembly.Module !== 'function') {
      wasmUnavailable = true;
      return null;
    }
    const mod = cachedMod ?? new WebAssembly.Module(bytes);
    const instance = new WebAssembly.Instance(mod);
    return { mod, instance };
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

function getProbeRuntime(): ProbeRuntime | null {
  if (forceTsFallback || wasmUnavailable) return null;
  if (probeRt !== null) {
    probeIdle.touch();
    return probeRt;
  }
  const built = compileAndInstantiate(getJourneyProbeWasmBytes(), probeModule);
  if (built === null) return null;
  probeModule = built.mod;
  const exp = built.instance.exports as Record<string, unknown>;
  const mem = exp.mem as WebAssembly.Memory;
  const base = initKernelTables(exp, mem);
  const { buffer } = mem;
  probeRt = {
    ...base,
    statusView: new Int32Array(buffer, 6924, 1),
    pCountView: new Int32Array(buffer, 6928, 1),
    provNw: new Float64Array(buffer, 6656, 9),
    provSi: new Int32Array(buffer, 6728, 9),
    evalBaseMaybeWater: exp.evalBaseMaybeWater as ProbeRuntime['evalBaseMaybeWater'],
    evalTerraceFinish: exp.evalTerraceFinish as ProbeRuntime['evalTerraceFinish'],
  };
  probeIdle.touch();
  return probeRt;
}

function computeBuilderBand(ctx: RingContext, u: number): number {
  const uNorm = u * ctx.invHalfWidthM;
  const uAbsSmooth = Math.sqrt(uNorm * uNorm + 0.0025);
  return dcos(uAbsSmooth * TWO_PI + ctx.builderBandPhase) * ctx.builderBandAmp;
}

function getPairRuntime(): PairRuntime | null {
  if (forceTsFallback || wasmUnavailable) return null;
  if (pairRt !== null) {
    pairIdle.touch();
    return pairRt;
  }
  const built = compileAndInstantiate(getJourneyPairWasmBytes(), pairModule);
  if (built === null) return null;
  pairModule = built.mod;
  const exp = built.instance.exports as Record<string, unknown>;
  const mem = exp.mem as WebAssembly.Memory;
  const { buffer } = mem;
  const base = initKernelTables(exp, mem);
  pairRt = {
    ...base,
    pairOut: new Float64Array(buffer, 6928, 2),
    evalBasePair: exp.evalBasePair as PairRuntime['evalBasePair'],
  };
  pairIdle.touch();
  return pairRt;
}

function ensureTables(rt: KernelTables, ctx: RingContext): boolean {
  if (rt.lastCtx === ctx) return true;
  rt.lastCtx = null;
  if (resolveTerrainVersion(ctx) === 2) return false;
  const styleCount = validateAndWriteRingTables(
    ctx,
    rt.octH0Builder,
    rt.octH0Fbm,
    rt.octH0Ridged,
    rt.provCdf,
    rt.styleAmp,
    rt.styleRidge,
    rt.styleTerrace,
  );
  if (styleCount === 0) return false;

  rt.params[0] = ctx.builderPeriodS;
  rt.params[1] = ctx.builderSkew;
  rt.params[2] = ctx.builderBandPhase;
  rt.params[3] = ctx.builderBandAmp;
  rt.params[4] = ctx.builderSeaOffset;
  rt.params[5] = ctx.invTilesAround0;
  rt.params[6] = ctx.invHalfWidthM;
  rt.params[7] = ctx.localPeriodS;
  rt.params[8] = LOCAL_OCTAVE_NORM;

  rt.iparams[0] = ctx.provincePeriodS | 0;
  rt.iparams[1] = hashSeed32(ctx.provinceSeed | 0);
  rt.iparams[2] = styleCount | 0;

  rt.resetCache();
  rt.lastCtx = ctx;
  return true;
}

export function isJourneyWasmAvailable(): boolean {
  return getProbeRuntime() !== null && getPairRuntime() !== null;
}

/**
 * Evaluate uncarved `ring-v1` base height at `(ts0, s, u)` with optional early ocean termination
 * after octave 4 (`<= waterThresh - b4`) and octave 6 (`<= waterThresh - b6`). Returns
 * `EARLY_WATER_SENTINEL` (<= -1e29) on early water rejection, 0-ULP full-detail height otherwise,
 * or `null` when unavailable/out-of-range/`terrainVersion === 2`.
 */
export function evalBaseMaybeWaterWasm(
  ctx: RingContext,
  ts0: number,
  s: number,
  u: number,
  waterThresh: number,
  b4: number,
  b6: number,
): number | null {
  if (
    forceTsFallback ||
    !(Math.abs(ts0) < MAX_COORD_S && Math.abs(s) < MAX_COORD_S && Math.abs(u) < MAX_COORD_U)
  ) {
    return null;
  }
  const rt = getProbeRuntime();
  if (rt === null || !ensureTables(rt, ctx)) return null;
  try {
    let h = rt.evalBaseMaybeWater(ts0, s, u, computeBuilderBand(ctx, u), waterThresh, b4, b6);
    let status = rt.statusView[0] as number;
    if (status === 2) {
      const pCount = rt.pCountView[0] as number;
      let terraceDelta = 0;
      for (let i = 0; i < pCount; i++) {
        const step = rt.styleTerrace[rt.provSi[i] as number] as number;
        if (step > 0) {
          const w = rt.provNw[i] as number;
          terraceDelta += w * (-TERRACE_STRENGTH * (step * INV_TWO_PI) * dsin((TWO_PI * h) / step));
        }
      }
      h = rt.evalTerraceFinish(h + terraceDelta, waterThresh, b4, b6);
      status = rt.statusView[0] as number;
    }
    if (status === 1) return EARLY_WATER_SENTINEL - 1;
    return h;
  } catch {
    rt.lastCtx = null;
    return null;
  }
}

/**
 * Evaluate two `(ts0, s, u)` points concurrently in `f64x2` SIMD (`outPair[0..1]`), returning false
 * if WASM is unavailable, coordinates exceed i32 bounds, or either point hits a terraced province.
 */
export function evalBasePairWasm(
  ctx: RingContext,
  ts0A: number,
  sA: number,
  uA: number,
  ts0B: number,
  sB: number,
  uB: number,
  outPair: Float64Array,
): boolean {
  if (
    forceTsFallback ||
    !(
      Math.abs(ts0A) < MAX_COORD_S &&
      Math.abs(sA) < MAX_COORD_S &&
      Math.abs(uA) < MAX_COORD_U &&
      Math.abs(ts0B) < MAX_COORD_S &&
      Math.abs(sB) < MAX_COORD_S &&
      Math.abs(uB) < MAX_COORD_U
    )
  ) {
    return false;
  }
  const rt = getPairRuntime();
  if (rt === null || !ensureTables(rt, ctx)) return false;
  try {
    const bandA = computeBuilderBand(ctx, uA);
    const bandB = uA === uB ? bandA : computeBuilderBand(ctx, uB);
    if (rt.evalBasePair(ts0A, sA, uA, bandA, ts0B, sB, uB, bandB) !== 1) return false;
    outPair[0] = rt.pairOut[0] as number;
    outPair[1] = rt.pairOut[1] as number;
    return true;
  } catch {
    rt.lastCtx = null;
    return false;
  }
}
