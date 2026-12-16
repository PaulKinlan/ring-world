// Lazy synchronous WebAssembly runtime for plant placement (`#1087`, `Refs #1039`).
// Both modules (`placement-pass1.wasm` and `placement-noise.wasm`) are strictly <= 4,096 bytes
// so `new WebAssembly.Module` compiles synchronously on browser main threads, Web Workers, and Node;
// gracefully returns `null` (falling back to TS) in environments such as Cloudflare `workerd`.
import { dcos, dsin } from '@arcward/detmath';
import { createWasmIdleController } from '../../../context/wasm-idle.ts';
import { PLACEMENT_NOISE_WASM_B64, PLACEMENT_PASS1_WASM_B64 } from './bytes.ts';

export const PLACEMENT_PASS1_WASM_MAX_PAGES = 4;
export const PLACEMENT_NOISE_WASM_MAX_PAGES = 1;

interface Pass1Exports {
  readonly mem: WebAssembly.Memory;
  set_cover_seed(coverSeed: number): void;
  set_clump_seed(clumpSeed: number): void;
  prepare_tile_rank(placeSeedEff: number, baseCellLo: number): void;
  scan_species_pass1(
    spIndex: number,
    acceptSeed: number,
    posSeed: number,
    baseCellLo: number,
    baseCellU: number,
    cyStart: number,
    cyEnd: number,
    maxAcceptU32: number,
    baseTs0: number,
    uTileMin: number,
    invHalfW: number,
    invTilesAround0: number,
    provPeriodS: number,
    coverPx: number,
    clumpPx: number,
    maxCellProb: number,
    densityPerM2: number,
    maxMatCover: number,
    clump: number,
    singleProvCover: number,
    activeCount: number,
  ): number;
}

interface NoiseExports {
  readonly mem: WebAssembly.Memory;
  set_ring_seeds(builder: number, fbm: number, ridged: number): void;
  eval_center(
    xL: number,
    yL: number,
    xB: number,
    yB: number,
    localPx: number,
    builderPx: number,
    doRidged: number,
    terrace: number,
  ): void;
  eval_dx_pair(
    xLP: number,
    xLM: number,
    xBP: number,
    xBM: number,
    localPx: number,
    builderPx: number,
    doRidged: number,
    terrace: number,
  ): void;
  eval_dy_pair(
    yLP: number,
    yLM: number,
    yBP: number,
    yBM: number,
    doRidged: number,
    terrace: number,
  ): void;
}

export interface PlacementNoiseKernel {
  /** Pass-2 noise outputs `OUT[0..15]`. */
  readonly out: Float64Array;
  /** Pass-1 active Voronoi site geometry view (`stride 4 f64`: sx, sy, provCover, _). */
  readonly siteF64: Float64Array;
  /** Pass-1 active Voronoi site `allowed` view (`stride 8 i32`: index `i * 8 + 6`). */
  readonly siteI32: Int32Array;
  /** Pass-1 survivor float view (`stride 6 f64`: ds, du, uAccept, preWeight, preCover, _). */
  readonly survF64: Float64Array;
  /** Pass-1 survivor int view (`stride 12 u32`: cellIdx at `+10`, rank at `+11`). */
  readonly survU32: Uint32Array;

  ensureRingSeeds(
    builder: number,
    fbm: number,
    ridged: number,
    localPeriodS: number,
    builderPeriodS: number,
  ): void;
  ensureCoverSeed(coverSeed: number, coverPeriodS: number): void;
  ensureClumpSeed(clumpSeed: number, clumpPeriodS: number): void;
  prepareTileRank(placeSeedEff: number, baseCellLo: number): void;
  scanSpeciesPass1(
    spIndex: number,
    acceptSeed: number,
    posSeed: number,
    baseCellLo: number,
    baseCellU: number,
    cyStart: number,
    cyEnd: number,
    maxAcceptU32: number,
    baseTs0: number,
    uTileMin: number,
    invHalfW: number,
    invTilesAround0: number,
    provPeriodS: number,
    coverPx: number,
    clumpPx: number,
    maxCellProb: number,
    densityPerM2: number,
    maxMatCover: number,
    clump: number,
    singleProvCover: number,
    activeCount: number,
  ): number;
  evalCenter(
    xL: number,
    yL: number,
    xB: number,
    yB: number,
    localPx: number,
    builderPx: number,
    doRidged: number,
    terrace: number,
  ): void;
  evalDxPair(
    xLP: number,
    xLM: number,
    xBP: number,
    xBM: number,
    localPx: number,
    builderPx: number,
    doRidged: number,
    terrace: number,
  ): void;
  evalDyPair(
    yLP: number,
    yLM: number,
    yBP: number,
    yBM: number,
    doRidged: number,
    terrace: number,
  ): void;
}

const GRADIENTS = 256;
const GRAD_LENGTH = Math.SQRT2;
const NOISE_OUT_OFFSET_BYTES = 4352;
const PASS1_SITES_OFFSET_BYTES = 6912;
const PASS1_SURV_OFFSET_BYTES = 8192;
const MAX_SURV_RECORDS = 4096;

const B64_LUT = new Int8Array(128).fill(-1);
{
  const alpha = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < alpha.length; i++) {
    B64_LUT[alpha.charCodeAt(i)] = i;
  }
}

export function decodePlacementWasmBase64(b64: string): Uint8Array<ArrayBuffer> {
  const n = b64.length;
  let pad = 0;
  if (n > 0 && b64.charCodeAt(n - 1) === 61) pad++;
  if (n > 1 && b64.charCodeAt(n - 2) === 61) pad++;
  const outLen = ((n * 3) >> 2) - pad;
  const out = new Uint8Array(new ArrayBuffer(outLen));
  let p = 0;
  for (let i = 0; i < n; i += 4) {
    const c0 = Math.max(B64_LUT[b64.charCodeAt(i)] ?? -1, 0);
    const c1 = Math.max(B64_LUT[b64.charCodeAt(i + 1)] ?? -1, 0);
    const c2 = Math.max(B64_LUT[b64.charCodeAt(i + 2)] ?? -1, 0);
    const c3 = Math.max(B64_LUT[b64.charCodeAt(i + 3)] ?? -1, 0);
    const trip = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
    if (p < outLen) out[p++] = (trip >> 16) & 0xff;
    if (p < outLen) out[p++] = (trip >> 8) & 0xff;
    if (p < outLen) out[p++] = trip & 0xff;
  }
  return out;
}

function populateGradients(buf: ArrayBuffer): void {
  const gx = new Float64Array(buf, 0, GRADIENTS);
  const gy = new Float64Array(buf, 2048, GRADIENTS);
  for (let i = 0; i < GRADIENTS; i++) {
    const a = (i * 2 * Math.PI) / GRADIENTS;
    gx[i] = dcos(a) * GRAD_LENGTH;
    gy[i] = dsin(a) * GRAD_LENGTH;
  }
}

let cachedPass1Mod: WebAssembly.Module | null = null;
let cachedNoiseMod: WebAssembly.Module | null = null;
let cachedPass1Mem: WebAssembly.Memory | null = null;
let cachedNoiseMem: WebAssembly.Memory | null = null;
let cached: PlacementNoiseKernel | null | undefined;
let disabledForTest = false;

const idleController = createWasmIdleController(() => {
  cached = undefined;
  cachedPass1Mem = null;
  cachedNoiseMem = null;
});

/** Disposes cached Pass-1 and noise WASM instances immediately (retaining compiled modules). */
export function disposePlacementWasmInstances(): void {
  idleController.dispose();
}

/** Returns total linear memory bytes currently pinned by active placement WASM instances. */
export function getPlacementWasmMemoryBytesForTest(): number {
  return (cachedPass1Mem?.buffer.byteLength ?? 0) + (cachedNoiseMem?.buffer.byteLength ?? 0);
}

/** Resets compiled modules, instances, idle timers, and test flags for unit tests. */
export function resetPlacementWasmForTest(): void {
  idleController.clear();
  cached = undefined;
  cachedPass1Mem = null;
  cachedNoiseMem = null;
  cachedPass1Mod = null;
  cachedNoiseMod = null;
  disabledForTest = false;
}

/**
 * Internal test helper to exercise the retained TypeScript fallback path (`workerd` parity
 * and WASM-vs-TS benchmark verification). Always restore to `false` in `finally`.
 */
export function setPlacementWasmDisabledForTest(disabled: boolean): void {
  disabledForTest = disabled;
}

/** Returns the compiled WASM placement kernels, or `null` if unavailable (TS fallback). */
export function getPlacementNoiseKernel(): PlacementNoiseKernel | null {
  if (disabledForTest) return null;
  if (cached !== undefined) {
    if (cached !== null) idleController.touch();
    return cached;
  }
  try {
    if (!cachedPass1Mod) {
      cachedPass1Mod = new WebAssembly.Module(decodePlacementWasmBase64(PLACEMENT_PASS1_WASM_B64));
    }
    const pass1Inst = new WebAssembly.Instance(cachedPass1Mod);
    const p1 = pass1Inst.exports as unknown as Pass1Exports;
    if (p1.mem.buffer.byteLength > PLACEMENT_PASS1_WASM_MAX_PAGES * 65_536) return null;
    populateGradients(p1.mem.buffer);

    if (!cachedNoiseMod) {
      cachedNoiseMod = new WebAssembly.Module(decodePlacementWasmBase64(PLACEMENT_NOISE_WASM_B64));
    }
    const noiseInst = new WebAssembly.Instance(cachedNoiseMod);
    const nz = noiseInst.exports as unknown as NoiseExports;
    if (nz.mem.buffer.byteLength > PLACEMENT_NOISE_WASM_MAX_PAGES * 65_536) return null;
    populateGradients(nz.mem.buffer);

    cachedPass1Mem = p1.mem;
    cachedNoiseMem = nz.mem;

    const out = new Float64Array(nz.mem.buffer, NOISE_OUT_OFFSET_BYTES, 16);
    const siteF64 = new Float64Array(p1.mem.buffer, PASS1_SITES_OFFSET_BYTES, 16 * 4);
    const siteI32 = new Int32Array(p1.mem.buffer, PASS1_SITES_OFFSET_BYTES, 16 * 8);
    const survF64 = new Float64Array(p1.mem.buffer, PASS1_SURV_OFFSET_BYTES, MAX_SURV_RECORDS * 6);
    const survU32 = new Uint32Array(p1.mem.buffer, PASS1_SURV_OFFSET_BYTES, MAX_SURV_RECORDS * 12);

    let ringReady = false;
    let lastBuilder = 0;
    let lastFbm = 0;
    let lastRidged = 0;
    let lastLocalPeriod = 0;
    let lastBuilderPeriod = 0;

    let coverReady = false;
    let lastCoverSeed = 0;
    let lastCoverPeriod = 0;

    let clumpReady = false;
    let lastClumpSeed = 0;
    let lastClumpPeriod = 0;

    cached = {
      out,
      siteF64,
      siteI32,
      survF64,
      survU32,
      ensureRingSeeds(builder, fbm, ridged, localPeriodS, builderPeriodS) {
        const b = builder | 0;
        const f = fbm | 0;
        const r = ridged | 0;
        const lp = Number.isFinite(localPeriodS) ? localPeriodS : 0;
        const bp = Number.isFinite(builderPeriodS) ? builderPeriodS : 0;
        if (
          ringReady &&
          b === lastBuilder &&
          f === lastFbm &&
          r === lastRidged &&
          lp === lastLocalPeriod &&
          bp === lastBuilderPeriod
        ) {
          return;
        }
        nz.set_ring_seeds(b, f, r);
        lastBuilder = b;
        lastFbm = f;
        lastRidged = r;
        lastLocalPeriod = lp;
        lastBuilderPeriod = bp;
        ringReady = true;
      },
      ensureCoverSeed(coverSeed, coverPeriodS) {
        const c = coverSeed | 0;
        const cp = Number.isFinite(coverPeriodS) ? coverPeriodS : 0;
        if (coverReady && c === lastCoverSeed && cp === lastCoverPeriod) return;
        p1.set_cover_seed(c);
        lastCoverSeed = c;
        lastCoverPeriod = cp;
        coverReady = true;
      },
      ensureClumpSeed(clumpSeed, clumpPeriodS) {
        const c = clumpSeed | 0;
        const cp = Number.isFinite(clumpPeriodS) ? clumpPeriodS : 0;
        if (clumpReady && c === lastClumpSeed && cp === lastClumpPeriod) return;
        p1.set_clump_seed(c);
        lastClumpSeed = c;
        lastClumpPeriod = cp;
        clumpReady = true;
      },
      prepareTileRank(placeSeedEff, baseCellLo) {
        idleController.touch();
        p1.prepare_tile_rank(placeSeedEff, baseCellLo);
      },
      scanSpeciesPass1(
        spIndex,
        acceptSeed,
        posSeed,
        baseCellLo,
        baseCellU,
        cyStart,
        cyEnd,
        maxAcceptU32,
        baseTs0,
        uTileMin,
        invHalfW,
        invTilesAround0,
        provPeriodS,
        coverPx,
        clumpPx,
        maxCellProb,
        densityPerM2,
        maxMatCover,
        clump,
        singleProvCover,
        activeCount,
      ) {
        if (
          !Number.isInteger(cyStart) ||
          !Number.isInteger(cyEnd) ||
          cyStart < 0 ||
          cyEnd > 64 ||
          cyStart >= cyEnd ||
          !Number.isInteger(activeCount) ||
          activeCount < 0 ||
          activeCount > 16 ||
          !Number.isFinite(coverPx) ||
          coverPx <= 0 ||
          !Number.isFinite(clumpPx) ||
          clumpPx <= 0 ||
          !Number.isFinite(provPeriodS) ||
          provPeriodS <= 0 ||
          !Number.isFinite(baseTs0) ||
          !Number.isFinite(uTileMin) ||
          !Number.isFinite(invHalfW) ||
          !Number.isFinite(invTilesAround0) ||
          !Number.isFinite(maxCellProb) ||
          !Number.isFinite(densityPerM2) ||
          !Number.isFinite(maxMatCover) ||
          !Number.isFinite(clump) ||
          !Number.isFinite(singleProvCover)
        ) {
          return 0;
        }
        idleController.touch();
        try {
          const count = p1.scan_species_pass1(
            spIndex,
            acceptSeed,
            posSeed,
            baseCellLo,
            baseCellU,
            cyStart,
            cyEnd,
            maxAcceptU32,
            baseTs0,
            uTileMin,
            invHalfW,
            invTilesAround0,
            provPeriodS,
            coverPx,
            clumpPx,
            maxCellProb,
            densityPerM2,
            maxMatCover,
            clump,
            singleProvCover,
            activeCount,
          );
          return count > 0 && count <= MAX_SURV_RECORDS ? count : 0;
        } catch {
          return 0;
        }
      },
      evalCenter(xL, yL, xB, yB, localPx, builderPx, doRidged, terrace) {
        if (
          !Number.isFinite(xL) ||
          !Number.isFinite(yL) ||
          !Number.isFinite(xB) ||
          !Number.isFinite(yB) ||
          !Number.isFinite(localPx) ||
          localPx <= 0 ||
          !Number.isFinite(builderPx) ||
          builderPx <= 0
        ) {
          out.fill(0);
          return;
        }
        try {
          nz.eval_center(xL, yL, xB, yB, localPx, builderPx, doRidged, terrace);
        } catch {
          out.fill(0);
        }
      },
      evalDxPair(xLP, xLM, xBP, xBM, localPx, builderPx, doRidged, terrace) {
        if (
          !Number.isFinite(xLP) ||
          !Number.isFinite(xLM) ||
          !Number.isFinite(xBP) ||
          !Number.isFinite(xBM) ||
          !Number.isFinite(localPx) ||
          localPx <= 0 ||
          !Number.isFinite(builderPx) ||
          builderPx <= 0
        ) {
          out.fill(0);
          return;
        }
        try {
          nz.eval_dx_pair(xLP, xLM, xBP, xBM, localPx, builderPx, doRidged, terrace);
        } catch {
          out.fill(0);
        }
      },
      evalDyPair(yLP, yLM, yBP, yBM, doRidged, terrace) {
        if (
          !Number.isFinite(yLP) ||
          !Number.isFinite(yLM) ||
          !Number.isFinite(yBP) ||
          !Number.isFinite(yBM)
        ) {
          out.fill(0);
          return;
        }
        try {
          nz.eval_dy_pair(yLP, yLM, yBP, yBM, doRidged, terrace);
        } catch {
          out.fill(0);
        }
      },
    };
    idleController.touch();
  } catch {
    cachedPass1Mem = null;
    cachedNoiseMem = null;
    cached = null;
  }
  return cached;
}
