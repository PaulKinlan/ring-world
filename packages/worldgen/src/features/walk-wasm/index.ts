// Lazy synchronous zero-import WebAssembly runtime for 5-point standable base-terrain
// evaluation (`packages/worldgen/src/features/walk-wasm/walk-base5-kernel.wasm`, <= 4,096 B).
// Evaluates centre + 4 slope offsets `(±0.5 m)` with a 27-slot per-octave gradient cache
// in one boundary crossing, matching `evalBaseHeightNormalised` 0-ULP bit-for-bit.
import { dcos, dsin } from '@arcward/detmath';
import {
  evalBuilderRowTerms,
  LOCAL_GAIN,
  type RingContext,
  TERRACE_STRENGTH,
  TERRAIN_OCTAVES,
} from '../../context/ring-context.ts';
import { WALK_BASE5_KERNEL_WASM_B64 } from './bytes.ts';

const TWO_PI = 2 * Math.PI;
const INV_TWO_PI = 1 / TWO_PI;

const MAX_PROVINCE_STYLES = 64;
const BUILDER_OCTAVE_COUNT = 3;
const BUILDER_GAIN = 0.5;

// xxHash32 constants matching @arcward/rng & @arcward/noise bit-for-bit.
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

const LOCAL_OCTAVE_NORM = (() => {
  let norm = 0;
  let amp = 1;
  for (let i = 0; i < TERRAIN_OCTAVES; i++) {
    norm += amp;
    amp *= LOCAL_GAIN;
  }
  return norm;
})();

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function fillGradTables(buffer: ArrayBuffer): void {
  const gx = new Float64Array(buffer, 0, 256);
  const gy = new Float64Array(buffer, 2048, 256);
  const gradLen = Math.SQRT2;
  for (let i = 0; i < 256; i++) {
    const a = (i * 2 * Math.PI) / 256;
    gx[i] = dcos(a) * gradLen;
    gy[i] = dsin(a) * gradLen;
  }
}

interface WalkBase5Exports {
  mem: WebAssembly.Memory;
  resetCache(): void;
  evalBase5(
    ts0: number,
    s: number,
    u: number,
    waterThresh: number,
    canEarlyExit: number,
    bandC: number,
    bandPU: number,
    bandMU: number,
  ): number;
  evalBase5Finish(): void;
}

interface WalkBase5Runtime {
  readonly exports: WalkBase5Exports;
  readonly octH0Builder: Int32Array;
  readonly octH0Fbm: Int32Array;
  readonly octH0Ridged: Int32Array;
  readonly provCdf: Float64Array;
  readonly styleAmp: Float64Array;
  readonly styleRidge: Float64Array;
  readonly styleTerrace: Float64Array;
  readonly scalarF64: Float64Array;
  readonly scalarI32: Int32Array;
  readonly outF64: Float64Array;
  readonly terraceDelta: Float64Array;
  readonly tCounts: Int32Array;
  readonly tPairs: Float64Array;
  lastRingKey: string | null;
  lastSpecKey: string;
}

let cachedBytes: Uint8Array<ArrayBuffer> | null = null;
let cachedRuntime: WalkBase5Runtime | null | undefined;
let forceTsFallback = false;
const bandScratch = { yB: 0, bands: 0 };

/** Toggle pure-TS/scalar fallback (used by parity tests). */
export function setForceWalkBase5TsFallback(fallback: boolean): void {
  forceTsFallback = fallback;
}

/** Returns raw compiled `walk-base5-kernel.wasm` bytes (<= 4,096 B, 0 imports). */
export function getWalkBase5KernelWasmBytes(): Uint8Array<ArrayBuffer> {
  if (cachedBytes === null) cachedBytes = decodeBase64(WALK_BASE5_KERNEL_WASM_B64);
  return cachedBytes;
}

function initRuntime(): WalkBase5Runtime | null {
  if (typeof WebAssembly !== 'object' || typeof WebAssembly.Module !== 'function') {
    return null;
  }
  try {
    const mod = new WebAssembly.Module(getWalkBase5KernelWasmBytes());
    const inst = new WebAssembly.Instance(mod);
    const exports = inst.exports as unknown as WalkBase5Exports;
    const { buffer } = exports.mem;
    fillGradTables(buffer);
    return {
      exports,
      octH0Builder: new Int32Array(buffer, 4096, 4),
      octH0Fbm: new Int32Array(buffer, 4112, 16),
      octH0Ridged: new Int32Array(buffer, 4176, 16),
      provCdf: new Float64Array(buffer, 4240, MAX_PROVINCE_STYLES),
      styleAmp: new Float64Array(buffer, 4752, MAX_PROVINCE_STYLES),
      styleRidge: new Float64Array(buffer, 5264, MAX_PROVINCE_STYLES),
      styleTerrace: new Float64Array(buffer, 5776, MAX_PROVINCE_STYLES),
      scalarF64: new Float64Array(buffer, 6288, 16),
      scalarI32: new Int32Array(buffer, 6400, 8),
      outF64: new Float64Array(buffer, 7168, 8),
      terraceDelta: new Float64Array(buffer, 7232, 5),
      tCounts: new Int32Array(buffer, 8352, 5),
      tPairs: new Float64Array(buffer, 8400, 90),
      lastRingKey: null,
      lastSpecKey: '',
    };
  } catch {
    return null;
  }
}

export function isWalkBase5WasmAvailable(): boolean {
  if (forceTsFallback) return false;
  if (cachedRuntime === undefined) cachedRuntime = initRuntime();
  return cachedRuntime !== null;
}

function ensureScalars(rt: WalkBase5Runtime, ctx: RingContext): boolean {
  const styleCount = ctx.provinceStyles.length;
  if (
    styleCount === 0 ||
    styleCount > MAX_PROVINCE_STYLES ||
    ctx.builderOctaves.octaves !== BUILDER_OCTAVE_COUNT ||
    ctx.builderOctaves.gain !== BUILDER_GAIN ||
    ctx.builderOctaves.firstPeriodY !== 0 ||
    ctx.localOctaves.octaves !== TERRAIN_OCTAVES ||
    ctx.localOctaves.gain !== LOCAL_GAIN ||
    ctx.localOctaves.firstPeriodY !== 0 ||
    !Number.isFinite(ctx.halfWidthM) ||
    !(ctx.halfWidthM > 0) ||
    !Number.isFinite(ctx.tilesAround0) ||
    !(ctx.tilesAround0 > 0) ||
    !Number.isFinite(ctx.invHalfWidthM) ||
    !(ctx.invHalfWidthM > 0) ||
    !Number.isFinite(ctx.invTilesAround0) ||
    !(ctx.invTilesAround0 > 0)
  ) {
    return false;
  }

  const tablesFresh = rt.lastRingKey !== ctx.ringKey;
  if (tablesFresh) {
    rt.lastRingKey = null;
    for (let i = 0; i < BUILDER_OCTAVE_COUNT; i++) {
      rt.octH0Builder[i] = octaveStartH0(ctx.builderSeed, i);
    }
    for (let i = 0; i < TERRAIN_OCTAVES; i++) {
      rt.octH0Fbm[i] = octaveStartH0(ctx.fbmSeed, i);
      rt.octH0Ridged[i] = octaveStartH0(ctx.ridgedSeed, i);
    }
    const styles = ctx.provinceStyles;
    const cdf = ctx.provinceCdf;
    for (let i = 0; i < styleCount; i++) {
      const s = styles[i];
      if (!s) return false;
      rt.provCdf[i] = cdf[i] as number;
      rt.styleAmp[i] = s.heightAmplitudeM;
      rt.styleRidge[i] = s.ridgeWeight;
      rt.styleTerrace[i] = s.terraceStepM;
    }
    rt.lastRingKey = ctx.ringKey;
  }

  const spec = ctx.spec;
  const specKey = `${ctx.ringKey}|${spec.circumferenceM}|${spec.widthM}|${ctx.tilesAround0}`;
  if (tablesFresh || rt.lastSpecKey !== specKey) {
    rt.lastSpecKey = specKey;
    const sf = rt.scalarF64;
    sf[1] = ctx.invTilesAround0; // offset 6296
    sf[2] = ctx.halfWidthM; // offset 6304
    sf[3] = ctx.invHalfWidthM; // offset 6312
    sf[4] = ctx.builderPeriodS; // offset 6320
    sf[5] = ctx.builderSkew; // offset 6328
    sf[8] = ctx.builderSeaOffset; // offset 6352
    sf[9] = ctx.localPeriodS; // offset 6360
    sf[10] = LOCAL_OCTAVE_NORM; // offset 6368
    sf[13] = ctx.tilesAround0; // offset 6392
    const si = rt.scalarI32;
    si[0] = ctx.provincePeriodS | 0; // offset 6400
    si[1] = hashSeed(ctx.provinceSeed | 0); // offset 6404
    si[2] = styleCount | 0; // offset 6408
    rt.exports.resetCache();
  }
  return true;
}

/**
 * Evaluates `(ts0, s, u)` and 4 slope offsets `(±0.5 m)` via zero-import `walk-base5-kernel.wasm`.
 * Returns:
 * - `0` if unavailable or a terraced province was hit (caller falls back to `evalBaseHeightNormalised`)
 * - `2` if `canEarlyExit` is true and centre height `<= waterThresh` (`out[0]` populated)
 * - `1` if all 5 base heights + `[maxAmp, ridgeW]` are written to `out[0..6]`.
 */
export function evalWalkBase5Wasm(
  ctx: RingContext,
  ts0: number,
  s: number,
  u: number,
  waterThresh: number,
  canEarlyExit: boolean,
  out: Float64Array,
): number {
  if (forceTsFallback || out.length < 7) return 0;
  if (cachedRuntime === undefined) cachedRuntime = initRuntime();
  const rt = cachedRuntime;
  if (rt === null || !ensureScalars(rt, ctx)) return 0;

  const invHalfW = ctx.invHalfWidthM;
  const skew = ctx.builderSkew;
  const phase = ctx.builderBandPhase;
  const amp = ctx.builderBandAmp;

  let bandC = 0;
  let bandPU = 0;
  let bandMU = 0;
  if (amp !== 0) {
    evalBuilderRowTerms(skew, phase, amp, u * invHalfW, bandScratch);
    bandC = bandScratch.bands;
    evalBuilderRowTerms(skew, phase, amp, (u + 0.5) * invHalfW, bandScratch);
    bandPU = bandScratch.bands;
    evalBuilderRowTerms(skew, phase, amp, (u - 0.5) * invHalfW, bandScratch);
    bandMU = bandScratch.bands;
  }

  let status: number;
  try {
    status = rt.exports.evalBase5(
      ts0,
      s,
      u,
      waterThresh,
      canEarlyExit ? 1 : 0,
      bandC,
      bandPU,
      bandMU,
    );
  } catch {
    return 0;
  }
  if (status === -1) {
    const outF64 = rt.outF64;
    const tCounts = rt.tCounts;
    const tPairs = rt.tPairs;
    const terraceDelta = rt.terraceDelta;
    for (let k = 0; k < 5; k++) {
      const tc = tCounts[k] as number;
      if (tc <= 0) continue;
      const baseH = outF64[k] as number;
      let delta = 0;
      const pBase = k * 18;
      for (let j = 0; j < tc; j++) {
        const w = tPairs[pBase + j * 2] as number;
        const step = tPairs[pBase + j * 2 + 1] as number;
        delta += w * (-TERRACE_STRENGTH * (step * INV_TWO_PI) * dsin((TWO_PI * baseH) / step));
      }
      terraceDelta[k] = delta;
    }
    try {
      rt.exports.evalBase5Finish();
    } catch {
      return 0;
    }
    out.set(outF64.subarray(0, 7));
    return 1;
  }
  if (status === 1) {
    out.set(rt.outF64.subarray(0, 7));
  } else if (status === 2 || status === 3) {
    out[0] = rt.outF64[0] as number;
  }
  return status;
}
