// Runtime wrapper for the 5 zero-import <= 4,096 B Pass-2 batch WAT/WASM kernels:
//   1. `pass2-prep-prov.wasm`    : Morton Z-order spatial sort + coords + active Voronoi blends
//   2. `pass2-noise-single.wasm` : 2-point packed f64x2 SIMD builder / fbm / sparse ridged
//   3. `pass2-noise-dual.wasm`   : 2-point packed f64x2 SIMD co-evaluated fbm + ridged
//   4. `pass2-gully.wasm`        : multi-cell gullies (modes 1..4) + single-province rivers (mode 5)
//   5. `pass2-filter-emit.wasm`  : habitat/slope filter + exact rank sort + collision + instance pack
//
// Delivers 0-ULP bit-exact parity with the scalar Pass-2 loop in `place.ts` / `density.ts` while
// reducing JS<->WASM crossings from ~6,000/tile to ~12/tile.
import { PLANT_INSTANCE_FLOATS, TILE_BASE_M } from '@arcward/core';
import { dcos, dsin } from '@arcward/detmath';
import {
  type ProvinceStyleEntry,
  type RingContext,
  TERRACE_STRENGTH,
} from '../../../../context/ring-context.ts';
import type { ProvinceCarve } from '../../../../water/carve/prepare.ts';
import { type CarveSet, carveInSet, emptyWaterInfo } from '../../../../water/carve/valley.ts';
import {
  type CompiledPlantSpecies,
  PLANT_TILE_CAP,
  PLANT_TILE_EDGE_M,
  type PlantContext,
  type TileCarveFast,
  type TileProvinceBounds,
} from '../../density.ts';
import { isOptionBPhaseInWindow } from '../../profiles.ts';
import {
  PASS2_FILTER_EMIT_WASM_B64,
  PASS2_GULLY_WASM_B64,
  PASS2_NOISE_DUAL_WASM_B64,
  PASS2_NOISE_SINGLE_WASM_B64,
  PASS2_PREP_PROV_WASM_B64,
} from './bytes.ts';

export const PASS2_BATCH_CHUNK_CAP = 2048;
export const PASS2_BATCH_MAX_SPECIES = 32;
export const PASS2_BATCH_MAX_SITES = 16;
const PASS2_BATCH_MAX_GULLY_CELLS = 8;
const PASS2_BATCH_MAX_RIVER_SEGS = 16;
const PASS2_BATCH_MAX_CELL_SEGS = 32;

const TWO_PI = 2 * Math.PI;
const INV_TWO_PI = 1 / TWO_PI;
const SQRT2 = Math.SQRT2;
const INV_SQRT2 = Math.SQRT1_2;
const GULLY_DI = [1, 1, 0, -1, -1, -1, 0, 1] as const;
const GULLY_DJ = [0, 1, 1, 1, 0, -1, -1, -1] as const;

const MATERIAL_COVER_SNOW = 0.15;
const MATERIAL_COVER_ROCK = 0.25;
const MATERIAL_COVER_SAND = 0.45;
const MATERIAL_COVER_GRASS = 1.0;

const mode0Water = emptyWaterInfo();
// Reusable scratch for mode-5 segment deduplication (zero per-tile allocations)
const mode5SegIds = new Int32Array(PASS2_BATCH_MAX_RIVER_SEGS);

export interface Pass2BatchKernel {
  readonly prepF64: Float64Array;
  readonly prepF32: Float32Array;
  readonly prepI32: Int32Array;
  readonly prepU16: Uint16Array;
  readonly prepU8: Uint8Array;
  readonly prepCandDs: Float32Array;
  readonly prepCandDu: Float32Array;
  readonly prepCandCell: Uint16Array;
  readonly prepSpatialOrd: Int32Array;
  readonly prepSurvIn: Int32Array;
  readonly prepSRowBands: Float64Array;
  readonly prepSUAbs: Float64Array;
  readonly prepPtXL: Float64Array;
  readonly prepPtYL: Float64Array;
  readonly prepPtXB: Float64Array;
  readonly prepPtYB: Float64Array;
  readonly prepPtPhase: Float64Array;
  readonly prepPtBands: Float64Array;
  readonly prepPtRim: Float64Array;
  readonly prepPtAmp: Float64Array;
  readonly prepPtRidgeW: Float64Array;
  readonly prepPtSAbs: Float64Array;
  readonly prepPtU: Float64Array;
  readonly prepPtTerFlag: Uint8Array;
  readonly prepPtTerCount: Uint8Array;
  readonly prepPtRidgedIdx: Int32Array;
  readonly prepPtTerW: Float64Array;
  readonly prepPtTerStep: Float64Array;
  readonly prepareCenter: (n: number) => void;
  readonly prepareDx: (s1: number) => void;
  readonly prepareDy: (s2: number) => void;

  readonly singleF64: Float64Array;
  readonly singleInX: Float64Array;
  readonly singleInY: Float64Array;
  readonly singleInXB: Float64Array;
  readonly singleInYB: Float64Array;
  readonly singleOutBuilder: Float64Array;
  readonly singlePtTer: Uint8Array;
  readonly singleRidgedIdx: Int32Array;
  readonly singleInBands: Float64Array;
  readonly singleInRim: Float64Array;
  readonly singleInAmp: Float64Array;
  readonly singleInRidgeW: Float64Array;
  readonly singleOutBaseH: Float64Array;
  readonly singleInTerDelta: Float64Array;
  readonly singleSetSeeds: (sBuilder: number, sFbm: number, sRidged: number) => void;
  readonly singleBeginTile: (x0: number, y0: number) => void;
  readonly evalBuilder: (n: number, pxBuilder: number, noWrap: number) => void;
  readonly singleEvalAndCombine: (
    n: number,
    pxLocal: number,
    pxBuilder: number,
    builderSeaOffset: number,
    nRidged: number,
    anyTerrace: number,
    noWrap: number,
  ) => void;
  readonly singleFinishTerrace: (n: number) => void;

  readonly dualF64: Float64Array;
  readonly dualInX: Float64Array;
  readonly dualInY: Float64Array;
  readonly dualInBuilder: Float64Array;
  readonly dualPtTer: Uint8Array;
  readonly dualInBands: Float64Array;
  readonly dualInRim: Float64Array;
  readonly dualInAmp: Float64Array;
  readonly dualInRidgeW: Float64Array;
  readonly dualOutBaseH: Float64Array;
  readonly dualInTerDelta: Float64Array;
  readonly dualSetSeeds: (sFbm: number, sRidged: number) => void;
  readonly dualBeginTile: (x0: number, y0: number) => void;
  readonly dualEvalAndCombine: (
    n: number,
    pxLocal: number,
    builderSeaOffset: number,
    anyTerrace: number,
    noWrap: number,
  ) => void;
  readonly dualFinishTerrace: (n: number) => void;

  readonly gullyF64: Float64Array;
  readonly gullyI32: Int32Array;
  readonly gullyInBaseH: Float64Array;
  readonly gullyInSAbs: Float64Array;
  readonly gullyInU: Float64Array;
  readonly gullyOutSurfM: Float64Array;
  readonly gullySurvIn: Int32Array;
  readonly applyCarveCenter: (n: number) => void;
  readonly applyCarvePairs: (sCount: number) => void;

  readonly filtF64: Float64Array;
  readonly filtF32: Float32Array;
  readonly filtI32: Int32Array;
  readonly filtU32: Uint32Array;
  readonly filtU16: Uint16Array;
  readonly filtCandDs: Float32Array;
  readonly filtCandDu: Float32Array;
  readonly filtCandUAccept: Float64Array;
  readonly filtCandPreW: Float64Array;
  readonly filtCandPreCov: Float64Array;
  readonly filtCandSp: Int32Array;
  readonly filtCandRank: Uint32Array;
  readonly filtCandCell: Uint16Array;
  readonly filtCandCellLo: Int32Array;
  readonly filtSpatialOrd: Int32Array;
  readonly filtSUAbs: Float64Array;
  readonly filtSSurfM: Float64Array;
  readonly filtSurv1: Int32Array;
  readonly filtSurv2: Int32Array;
  readonly filtPtH: Float64Array;
  readonly filtCellHead: Int32Array;
  readonly filtOutInstances: Float32Array;
  readonly filterCenter: (n: number) => number;
  readonly filterDx: (s1: number) => number;
  readonly filterDyAndEmit: (s2: number, cap: number) => number;

  ringKey: string;
  builderSeed: number;
  fbmSeed: number;
  ridgedSeed: number;
}

interface Pass2BatchModules {
  readonly prep: WebAssembly.Module;
  readonly single: WebAssembly.Module;
  readonly dual: WebAssembly.Module;
  readonly gully: WebAssembly.Module;
  readonly filt: WebAssembly.Module;
}

const PASS2_BATCH_IDLE_RELEASE_MS = 1000;

let cachedModules: Pass2BatchModules | null | undefined;
let cachedKernel: Pass2BatchKernel | null = null;
let idleReleaseTimer: ReturnType<typeof setTimeout> | null = null;
let disabledForTest = false;

function clearPass2BatchIdleTimer(): void {
  if (idleReleaseTimer !== null) {
    clearTimeout(idleReleaseTimer);
    idleReleaseTimer = null;
  }
}

/** Releases the 51-page linear WASM instances while keeping compiled Modules cached. */
export function disposePass2BatchWasmInstances(): void {
  clearPass2BatchIdleTimer();
  cachedKernel = null;
}

function schedulePass2BatchIdleRelease(): void {
  clearPass2BatchIdleTimer();
  if (typeof setTimeout !== 'function') return;
  const timer = setTimeout(() => {
    idleReleaseTimer = null;
    cachedKernel = null;
  }, PASS2_BATCH_IDLE_RELEASE_MS);
  if (typeof timer === 'object' && timer !== null && 'unref' in timer) {
    (timer as { unref?: () => void }).unref?.();
  }
  idleReleaseTimer = timer;
}

const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
let b64Lut: Int16Array | null = null;

function getB64Lut(): Int16Array {
  if (b64Lut) return b64Lut;
  const lut = new Int16Array(128).fill(-1);
  for (let i = 0; i < B64_CHARS.length; i++) lut[B64_CHARS.charCodeAt(i)] = i;
  b64Lut = lut;
  return lut;
}

/** Pure-TS base64 decoder (`atob`/`Buffer`-free for browser, worker, and Node portability). */
function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  const lut = getB64Lut();
  const len = b64.length;
  let pad = 0;
  if (len > 0 && b64.charCodeAt(len - 1) === 61) pad++;
  if (len > 1 && b64.charCodeAt(len - 2) === 61) pad++;
  const out = new Uint8Array(new ArrayBuffer(((len * 3) >> 2) - pad));
  let o = 0;
  for (let i = 0; i < len; i += 4) {
    const a = lut[b64.charCodeAt(i)] as number;
    const b = lut[b64.charCodeAt(i + 1)] as number;
    const c =
      i + 2 < len && b64.charCodeAt(i + 2) !== 61 ? (lut[b64.charCodeAt(i + 2)] as number) : 0;
    const d =
      i + 3 < len && b64.charCodeAt(i + 3) !== 61 ? (lut[b64.charCodeAt(i + 3)] as number) : 0;
    const bits = (a << 18) | (b << 12) | (c << 6) | d;
    if (o < out.length) out[o++] = (bits >> 16) & 0xff;
    if (o < out.length) out[o++] = (bits >> 8) & 0xff;
    if (o < out.length) out[o++] = bits & 0xff;
  }
  return out;
}

function getPass2BatchModules(): Pass2BatchModules | null {
  if (cachedModules !== undefined) return cachedModules;
  if (typeof WebAssembly === 'undefined') {
    cachedModules = null;
    return null;
  }
  try {
    cachedModules = {
      prep: new WebAssembly.Module(decodeBase64(PASS2_PREP_PROV_WASM_B64)),
      single: new WebAssembly.Module(decodeBase64(PASS2_NOISE_SINGLE_WASM_B64)),
      dual: new WebAssembly.Module(decodeBase64(PASS2_NOISE_DUAL_WASM_B64)),
      gully: new WebAssembly.Module(decodeBase64(PASS2_GULLY_WASM_B64)),
      filt: new WebAssembly.Module(decodeBase64(PASS2_FILTER_EMIT_WASM_B64)),
    };
    return cachedModules;
  } catch {
    cachedModules = null;
    return null;
  }
}

/** Enable or disable the Pass-2 batch WASM path (testing / bit-exact fallback verification). */
export function setPass2BatchWasmDisabledForTest(disabled: boolean): void {
  disabledForTest = disabled;
}

/** Compile or return the cached 5-module Pass-2 batch WASM kernel (`null` if unsupported). */
export function getPass2BatchKernel(): Pass2BatchKernel | null {
  if (disabledForTest) return null;
  if (cachedKernel) {
    schedulePass2BatchIdleRelease();
    return cachedKernel;
  }
  const mods = getPass2BatchModules();
  if (!mods) return null;

  try {
    const prepInst = new WebAssembly.Instance(mods.prep, {});
    const singleInst = new WebAssembly.Instance(mods.single, {});
    const dualInst = new WebAssembly.Instance(mods.dual, {});
    const gullyInst = new WebAssembly.Instance(mods.gully, {});
    const filtInst = new WebAssembly.Instance(mods.filt, {});

    const prepBuf = (prepInst.exports.mem as WebAssembly.Memory).buffer;
    const singleBuf = (singleInst.exports.mem as WebAssembly.Memory).buffer;
    const dualBuf = (dualInst.exports.mem as WebAssembly.Memory).buffer;
    const gullyBuf = (gullyInst.exports.mem as WebAssembly.Memory).buffer;
    const filtBuf = (filtInst.exports.mem as WebAssembly.Memory).buffer;

    const singleF64 = new Float64Array(singleBuf);
    const dualF64 = new Float64Array(dualBuf);
    for (let i = 0; i < 256; i++) {
      const a = (i * TWO_PI) / 256;
      const gx = dcos(a) * SQRT2;
      const gy = dsin(a) * SQRT2;
      singleF64[i] = gx;
      singleF64[256 + i] = gy;
      dualF64[i] = gx;
      dualF64[256 + i] = gy;
    }

    cachedKernel = {
      prepF64: new Float64Array(prepBuf),
      prepF32: new Float32Array(prepBuf),
      prepI32: new Int32Array(prepBuf),
      prepU16: new Uint16Array(prepBuf),
      prepU8: new Uint8Array(prepBuf),
      prepCandDs: new Float32Array(prepBuf, 4096, PASS2_BATCH_CHUNK_CAP),
      prepCandDu: new Float32Array(prepBuf, 12288, PASS2_BATCH_CHUNK_CAP),
      prepCandCell: new Uint16Array(prepBuf, 20480, PASS2_BATCH_CHUNK_CAP),
      prepSpatialOrd: new Int32Array(prepBuf, 24576, 2048),
      prepSurvIn: new Int32Array(prepBuf, 49152, 2048),
      prepSRowBands: new Float64Array(prepBuf, 204800, 2048),
      prepSUAbs: new Float64Array(prepBuf, 876544, 2048),
      prepPtXL: new Float64Array(prepBuf, 229376, 4096),
      prepPtYL: new Float64Array(prepBuf, 262144, 4096),
      prepPtXB: new Float64Array(prepBuf, 294912, 4096),
      prepPtYB: new Float64Array(prepBuf, 327680, 4096),
      prepPtPhase: new Float64Array(prepBuf, 360448, 4096),
      prepPtBands: new Float64Array(prepBuf, 393216, 4096),
      prepPtRim: new Float64Array(prepBuf, 425984, 4096),
      prepPtAmp: new Float64Array(prepBuf, 458752, 4096),
      prepPtRidgeW: new Float64Array(prepBuf, 491520, 4096),
      prepPtSAbs: new Float64Array(prepBuf, 524288, 4096),
      prepPtU: new Float64Array(prepBuf, 557056, 4096),
      prepPtTerFlag: new Uint8Array(prepBuf, 589824, 4096),
      prepPtTerCount: new Uint8Array(prepBuf, 593920, 4096),
      prepPtRidgedIdx: new Int32Array(prepBuf, 598016, 4096),
      prepPtTerW: new Float64Array(prepBuf, 614400, 4096 * 4),
      prepPtTerStep: new Float64Array(prepBuf, 745472, 4096 * 4),
      prepareCenter: prepInst.exports.prepare_center as (n: number) => void,
      prepareDx: prepInst.exports.prepare_dx as (s1: number) => void,
      prepareDy: prepInst.exports.prepare_dy as (s2: number) => void,

      singleF64,
      singleInX: new Float64Array(singleBuf, 8192, 4096),
      singleInY: new Float64Array(singleBuf, 40960, 4096),
      singleInXB: new Float64Array(singleBuf, 73728, 4096),
      singleInYB: new Float64Array(singleBuf, 106496, 4096),
      singleOutBuilder: new Float64Array(singleBuf, 204800, 4096),
      singlePtTer: new Uint8Array(singleBuf, 368640, 4096),
      singleRidgedIdx: new Int32Array(singleBuf, 376832, 4096),
      singleInBands: new Float64Array(singleBuf, 524288, 4096),
      singleInRim: new Float64Array(singleBuf, 557056, 4096),
      singleInAmp: new Float64Array(singleBuf, 589824, 4096),
      singleInRidgeW: new Float64Array(singleBuf, 622592, 4096),
      singleOutBaseH: new Float64Array(singleBuf, 655360, 4096),
      singleInTerDelta: new Float64Array(singleBuf, 688128, 4096),
      singleSetSeeds: singleInst.exports.set_seeds as (a: number, b: number, c: number) => void,
      singleBeginTile: singleInst.exports.begin_tile as (x0: number, y0: number) => void,
      evalBuilder: singleInst.exports.eval_builder as (
        n: number,
        pxBuilder: number,
        noWrap: number,
      ) => void,
      singleEvalAndCombine: singleInst.exports.eval_and_combine as (
        n: number,
        pxLocal: number,
        pxBuilder: number,
        builderSeaOffset: number,
        nRidged: number,
        anyTerrace: number,
        noWrap: number,
      ) => void,
      singleFinishTerrace: singleInst.exports.finish_terrace as (n: number) => void,

      dualF64,
      dualInX: new Float64Array(dualBuf, 8192, 4096),
      dualInY: new Float64Array(dualBuf, 40960, 4096),
      dualInBuilder: new Float64Array(dualBuf, 204800, 4096),
      dualPtTer: new Uint8Array(dualBuf, 368640, 4096),
      dualInBands: new Float64Array(dualBuf, 524288, 4096),
      dualInRim: new Float64Array(dualBuf, 557056, 4096),
      dualInAmp: new Float64Array(dualBuf, 589824, 4096),
      dualInRidgeW: new Float64Array(dualBuf, 622592, 4096),
      dualOutBaseH: new Float64Array(dualBuf, 655360, 4096),
      dualInTerDelta: new Float64Array(dualBuf, 688128, 4096),
      dualSetSeeds: dualInst.exports.set_seeds as (b: number, c: number) => void,
      dualBeginTile: dualInst.exports.begin_tile as (x0: number, y0: number) => void,
      dualEvalAndCombine: dualInst.exports.eval_and_combine as (
        n: number,
        pxLocal: number,
        builderSeaOffset: number,
        anyTerrace: number,
        noWrap: number,
      ) => void,
      dualFinishTerrace: dualInst.exports.finish_terrace as (n: number) => void,

      gullyF64: new Float64Array(gullyBuf),
      gullyI32: new Int32Array(gullyBuf),
      gullyInBaseH: new Float64Array(gullyBuf, 0, 4096),
      gullyInSAbs: new Float64Array(gullyBuf, 32768, 4096),
      gullyInU: new Float64Array(gullyBuf, 65536, 4096),
      gullyOutSurfM: new Float64Array(gullyBuf, 98304, 4096),
      gullySurvIn: new Int32Array(gullyBuf, 133120, 2048),
      applyCarveCenter: gullyInst.exports.apply_carve_center as (n: number) => void,
      applyCarvePairs: gullyInst.exports.apply_carve_pairs as (sCount: number) => void,

      filtF64: new Float64Array(filtBuf),
      filtF32: new Float32Array(filtBuf),
      filtI32: new Int32Array(filtBuf),
      filtU32: new Uint32Array(filtBuf),
      filtU16: new Uint16Array(filtBuf),
      filtCandDs: new Float32Array(filtBuf, 4096, 2048),
      filtCandDu: new Float32Array(filtBuf, 12288, 2048),
      filtCandUAccept: new Float64Array(filtBuf, 20480, 2048),
      filtCandPreW: new Float64Array(filtBuf, 36864, 2048),
      filtCandPreCov: new Float64Array(filtBuf, 53248, 2048),
      filtCandSp: new Int32Array(filtBuf, 69632, 2048),
      filtCandRank: new Uint32Array(filtBuf, 77824, 2048),
      filtCandCell: new Uint16Array(filtBuf, 86016, 2048),
      filtCandCellLo: new Int32Array(filtBuf, 90112, 2048),
      filtSpatialOrd: new Int32Array(filtBuf, 98304, 2048),
      filtSUAbs: new Float64Array(filtBuf, 106496, 2048),
      filtSSurfM: new Float64Array(filtBuf, 139264, 2048),
      filtSurv1: new Int32Array(filtBuf, 237568, 2048),
      filtSurv2: new Int32Array(filtBuf, 245760, 2048),
      filtPtH: new Float64Array(filtBuf, 262144, 4096),
      filtCellHead: new Int32Array(filtBuf, 294912, 4096),
      filtOutInstances: new Float32Array(filtBuf, 360448, PLANT_TILE_CAP * PLANT_INSTANCE_FLOATS),
      filterCenter: filtInst.exports.filter_center as (n: number) => number,
      filterDx: filtInst.exports.filter_dx as (s1: number) => number,
      filterDyAndEmit: filtInst.exports.filter_dy_and_emit as (s2: number, cap: number) => number,

      ringKey: '',
      builderSeed: 0,
      fbmSeed: 0,
      ridgedSeed: 0,
    };
    schedulePass2BatchIdleRelease();
    return cachedKernel;
  } catch {
    cachedKernel = null;
    return null;
  }
}

function ensureRingConfig(k: Pass2BatchKernel, ctx: RingContext, pctx: PlantContext): void {
  if (
    k.ringKey === ctx.ringKey &&
    k.builderSeed === ctx.builderSeed &&
    k.fbmSeed === ctx.fbmSeed &&
    k.ridgedSeed === ctx.ridgedSeed
  ) {
    return;
  }
  k.ringKey = ctx.ringKey;
  k.builderSeed = ctx.builderSeed;
  k.fbmSeed = ctx.fbmSeed;
  k.ridgedSeed = ctx.ridgedSeed;

  k.singleSetSeeds(ctx.builderSeed, ctx.fbmSeed, ctx.ridgedSeed);
  k.dualSetSeeds(ctx.fbmSeed, ctx.ridgedSeed);

  // Prep-prov ring config (0..63)
  const pf = k.prepF64;
  pf[0] = ctx.invHalfWidthM;
  pf[1] = ctx.invTilesAround0;
  pf[2] = ctx.tilesAround0;
  pf[3] = ctx.localPeriodS;
  pf[4] = ctx.builderPeriodS;
  pf[5] = ctx.provincePeriodS;
  pf[6] = ctx.builderSkew;
  pf[7] = ctx.builderBandPhase;

  // Gully waterLevelM
  k.gullyF64[141320 >> 3] = ctx.waterLevelM;

  // Filter-emit ring config (0..47)
  const ff = k.filtF64;
  ff[0] = ctx.waterLevelM;
  ff[1] = ctx.foundationBandM;
  ff[2] = MATERIAL_COVER_SNOW;
  ff[3] = MATERIAL_COVER_ROCK;
  ff[4] = MATERIAL_COVER_SAND;
  ff[5] = MATERIAL_COVER_GRASS;

  // Filter-emit species table (64..2111, 64 B per species)
  const fi = k.filtI32;
  const nSp = pctx.species.length;
  for (let i = 0; i < nSp; i++) {
    const sp = pctx.species[i] as CompiledPlantSpecies;
    const base8 = (64 + i * 64) >> 3;
    const base4 = (64 + i * 64) >> 2;
    ff[base8] = sp.altMinM;
    ff[base8 + 1] = sp.altMaxM;
    ff[base8 + 2] = sp.altEdgeM;
    ff[base8 + 3] = sp.data.waterAffinity;
    ff[base8 + 4] = sp.slopeMaxRise;
    ff[base8 + 5] = sp.slopeMaxRise * 0.85;
    fi[base4 + 12] = sp.allowedMatMask;
    fi[base4 + 13] = sp.attrSeed;
  }
}

function writeGullyBlock(
  k: Pass2BatchKernel,
  blkIdx: number,
  p: ProvinceCarve | null,
  sShift: number,
): void {
  const baseByte = 141376 + blkIdx * 64;
  const gf = k.gullyF64;
  const gi = k.gullyI32;
  const b8 = baseByte >> 3;
  const b4 = baseByte >> 2;
  if (!p) {
    gi[b4 + 12] = 0;
    return;
  }
  gf[b8] = p.originS;
  gf[b8 + 1] = p.originU;
  gf[b8 + 2] = sShift;
  gf[b8 + 3] = 1 / p.cellM;
  gf[b8 + 4] = p.cellM;
  gi[b4 + 10] = p.nx;
  gi[b4 + 11] = p.ny;
  gi[b4 + 12] = 1;
}

function appendGullyCell(
  k: Pass2BatchKernel,
  slot: number,
  blkIdx: number,
  p: ProvinceCarve,
  ci: number,
  cj: number,
  dir: number,
  segStart: number,
  segEnd: number,
): void {
  const baseByte = 141504 + slot * 64;
  const gf = k.gullyF64;
  const gi = k.gullyI32;
  const b8 = baseByte >> 3;
  const b4 = baseByte >> 2;
  const cell = cj * p.nx + ci;
  const hasGully = dir >= 0 && dir < 8 ? 1 : 0;
  let ex = 0;
  let ey = 0;
  if (hasGully) {
    const diag = (dir & 1) === 1;
    ex = diag ? (GULLY_DI[dir] as number) * INV_SQRT2 : (GULLY_DI[dir] as number);
    ey = diag ? (GULLY_DJ[dir] as number) * INV_SQRT2 : (GULLY_DJ[dir] as number);
  }
  gf[b8] = ex;
  gf[b8 + 1] = ey;
  gf[b8 + 2] = ci * p.cellM;
  gf[b8 + 3] = cj * p.cellM;
  gi[b4 + 8] = blkIdx;
  gi[b4 + 9] = ci;
  gi[b4 + 10] = cj;
  gi[b4 + 11] = (p.provinceId * 0x9e37_79b1 + cell) | 0;
  gi[b4 + 12] = hasGully;
  gi[b4 + 13] = segStart;
  gi[b4 + 14] = segEnd;
}

function writeRiverSeg(k: Pass2BatchKernel, slot: number, p: ProvinceCarve, segIdx: number): void {
  const baseByte = 142144 + slot * 160;
  const gf = k.gullyF64;
  const gi = k.gullyI32;
  const b8 = baseByte >> 3;
  const ax = p.ax[segIdx] as number;
  const ay = p.ay[segIdx] as number;
  const dx = (p.bx[segIdx] as number) - ax;
  const dy = (p.by[segIdx] as number) - ay;
  const reach = p.reach[segIdx] as number;
  const len2 = dx * dx + dy * dy;
  gf[b8] = ax;
  gf[b8 + 1] = ay;
  gf[b8 + 2] = dx;
  gf[b8 + 3] = dy;
  gf[b8 + 4] = Math.min(dx, 0) - reach;
  gf[b8 + 5] = Math.max(dx, 0) + reach;
  gf[b8 + 6] = Math.min(dy, 0) - reach;
  gf[b8 + 7] = Math.max(dy, 0) + reach;
  gf[b8 + 8] = len2;
  gf[b8 + 9] = Math.sqrt(len2);
  gf[b8 + 10] = p.m1[segIdx] as number;
  gf[b8 + 11] = p.m2[segIdx] as number;
  gf[b8 + 12] = p.valley[segIdx] as number;
  gf[b8 + 13] = p.ha[segIdx] as number;
  gf[b8 + 14] = p.hb[segIdx] as number;
  gf[b8 + 15] = p.sa[segIdx] as number;
  gf[b8 + 16] = p.sb[segIdx] as number;
  gf[b8 + 17] = p.da[segIdx] as number;
  gf[b8 + 18] = p.db[segIdx] as number;
  gi[(baseByte + 152) >> 2] = p.flags[segIdx] as number;
}

function relSShift(p: ProvinceCarve, sAbs: number, C: number): number {
  const r = sAbs - p.originS;
  if (r > (p.spanS + C) * 0.5) return -C;
  if (r < (p.spanS - C) * 0.5) return C;
  return 0;
}

function tileHasAnyLakeNear(
  p: ProvinceCarve,
  rsMin: number,
  rsMax: number,
  ruMin: number,
  ruMax: number,
): boolean {
  const invCM = 1 / p.cellM;
  const liMin = Math.floor(rsMin * invCM - 0.5);
  const liMax = Math.floor(rsMax * invCM - 0.5);
  const ljMin = Math.floor(ruMin * invCM - 0.5);
  const ljMax = Math.floor(ruMax * invCM - 0.5);
  for (let j = ljMin; j <= ljMax; j++) {
    if (j < -1 || j >= p.ny) continue;
    for (let i = liMin; i <= liMax; i++) {
      if (i < -1 || i >= p.nx) continue;
      if (i >= 0 && j >= 0) {
        if ((p.lakeNear[j * p.nx + i] as number) !== 0) return true;
      } else {
        for (let c = 0; c < 4; c++) {
          const ii = i + (c & 1);
          const jj = j + (c >> 1);
          if (
            ii >= 0 &&
            jj >= 0 &&
            ii < p.nx &&
            jj < p.ny &&
            p.lakeIndex[jj * p.nx + ii] !== 0xffff
          ) {
            return true;
          }
        }
      }
    }
  }
  return false;
}

function trySetupMode5River(
  k: Pass2BatchKernel,
  ctx: RingContext,
  carveSet: CarveSet,
  tileSMin: number,
  tileSMax: number,
  uMin: number,
  uMax: number,
): number {
  if (carveSet.fineGrid !== null || carveSet.provinces.length !== 1) return 0;
  const p = carveSet.provinces[0] as ProvinceCarve;
  if ((p.bucketPad ?? 0) !== 0) return 0;
  const C = ctx.spec.circumferenceM;
  const sShift = relSShift(p, tileSMin, C);
  if (sShift !== relSShift(p, tileSMax, C)) return 0;

  const rsMin = tileSMin - p.originS + sShift;
  const rsMax = tileSMax - p.originS + sShift;
  const ruMin = uMin - p.originU;
  const ruMax = uMax - p.originU;
  if (tileHasAnyLakeNear(p, rsMin, rsMax, ruMin, ruMax)) return 0;

  const invCM = 1 / p.cellM;
  const iMin = Math.max(0, Math.floor(rsMin * invCM));
  const iMax = Math.min(p.nx - 1, Math.floor(rsMax * invCM));
  const jMin = Math.max(0, Math.floor(ruMin * invCM));
  const jMax = Math.min(p.ny - 1, Math.floor(ruMax * invCM));

  writeGullyBlock(k, 0, p, sShift);
  writeGullyBlock(k, 1, null, 0);

  let cellCount = 0;
  let segCount = 0;
  let cellSegCount = 0;
  const gi = k.gullyI32;

  for (let j = jMin; j <= jMax; j++) {
    const row = j * p.nx;
    for (let i = iMin; i <= iMax; i++) {
      if (cellCount >= PASS2_BATCH_MAX_GULLY_CELLS) return 0;
      const cell = row + i;
      const b0 = p.count > 0 ? (p.bucketStart[cell] as number) : 0;
      const b1 = p.count > 0 ? (p.bucketStart[cell + 1] as number) : 0;
      const segStart = cellSegCount;
      for (let q = b0; q < b1; q++) {
        if (cellSegCount >= PASS2_BATCH_MAX_CELL_SEGS) return 0;
        const segId = p.bucketItems[q] as number;
        let slot = -1;
        for (let s = 0; s < segCount; s++) {
          if (mode5SegIds[s] === segId) {
            slot = s;
            break;
          }
        }
        if (slot < 0) {
          if (segCount >= PASS2_BATCH_MAX_RIVER_SEGS) return 0;
          slot = segCount++;
          mode5SegIds[slot] = segId;
          writeRiverSeg(k, slot, p, segId);
        }
        gi[(142016 + cellSegCount * 4) >> 2] = slot;
        cellSegCount++;
      }
      appendGullyCell(
        k,
        cellCount++,
        0,
        p,
        i,
        j,
        p.gullyDir[cell] as number,
        segStart,
        cellSegCount,
      );
    }
  }
  return cellCount;
}

function setupGullyTile(
  k: Pass2BatchKernel,
  ctx: RingContext,
  carveSet: CarveSet,
  carveFast: TileCarveFast,
  tileSMin: number,
  tileSMax: number,
  uMin: number,
  uMax: number,
): number {
  let effMode: number = carveFast.mode;
  let cellCount = 0;

  if (effMode === 0) {
    const m5Cells = trySetupMode5River(k, ctx, carveSet, tileSMin, tileSMax, uMin, uMax);
    if (m5Cells > 0) {
      effMode = 5;
      cellCount = m5Cells;
    }
  } else if (effMode === 2) {
    const p = carveFast.block;
    if (!p) {
      effMode = 0;
    } else {
      writeGullyBlock(k, 0, p, carveFast.sShift);
      writeGullyBlock(k, 1, null, 0);
      const ci = carveFast.cell % p.nx;
      const cj = (carveFast.cell - ci) / p.nx;
      appendGullyCell(k, 0, 0, p, ci, cj, carveFast.dir, 0, 0);
      cellCount = 1;
    }
  } else if (effMode === 3 || effMode === 4) {
    writeGullyBlock(k, 0, carveFast.block, carveFast.sShift);
    writeGullyBlock(k, 1, effMode === 4 ? carveFast.blockB : null, carveFast.sShiftB);

    const collectBlock = (
      blkIdx: number,
      p: ProvinceCarve | null,
      sShift: number,
      buMin: number,
      buMax: number,
    ): boolean => {
      if (!p) return true;
      const invCM = 1 / p.cellM;
      const iMin = Math.max(0, Math.floor((tileSMin - p.originS + sShift) * invCM));
      const iMax = Math.min(p.nx - 1, Math.floor((tileSMax - p.originS + sShift) * invCM));
      const jMin = Math.max(0, Math.floor((buMin - p.originU) * invCM));
      const jMax = Math.min(p.ny - 1, Math.floor((buMax - p.originU) * invCM));
      for (let j = jMin; j <= jMax; j++) {
        const row = j * p.nx;
        for (let i = iMin; i <= iMax; i++) {
          if (cellCount >= PASS2_BATCH_MAX_GULLY_CELLS) return false;
          appendGullyCell(k, cellCount++, blkIdx, p, i, j, p.gullyDir[row + i] as number, 0, 0);
        }
      }
      return true;
    };

    if (effMode === 3) {
      if (!collectBlock(0, carveFast.block, carveFast.sShift, uMin, uMax)) effMode = 0;
    } else {
      const sp = carveFast.splitU;
      const okA = collectBlock(0, carveFast.block, carveFast.sShift, uMin, Math.min(uMax, sp));
      const okB =
        okA && collectBlock(1, carveFast.blockB, carveFast.sShiftB, Math.max(uMin, sp), uMax);
      if (!okB) effMode = 0;
    }
  }

  k.gullyF64[141312 >> 3] = carveFast.splitU;
  k.gullyI32[141328 >> 2] = effMode;
  k.gullyI32[141332 >> 2] = cellCount;
  // Pass 0 to filter-emit for both mode 0 and mode 5 so filter_center checks h < surfM.
  k.filtI32[2112 >> 2] = effMode === 0 || effMode === 5 ? 0 : effMode;
  return effMode;
}

function evalNoiseAndCombineStage(
  k: Pass2BatchKernel,
  ctx: RingContext,
  pts: number,
  isDx: boolean,
  isCenter: boolean,
  survCount: number,
  effMode: number,
  carveSet: CarveSet,
  useDual: boolean,
  noWrap: number,
): void {
  const nRidged = k.prepI32[964 >> 2] as number;
  const anyTerrace = k.prepI32[968 >> 2] as number;

  const bandsOut = useDual ? k.dualInBands : k.singleInBands;
  if (isDx) {
    bandsOut.set(k.prepPtBands.subarray(0, pts));
  } else {
    const bandAmp = ctx.builderBandAmp;
    const phaseArr = k.prepPtPhase;
    if (bandAmp === 0) {
      bandsOut.fill(0, 0, pts);
      if (isCenter) k.prepSRowBands.fill(0, 0, pts);
    } else if (isCenter) {
      const rowBands = k.prepSRowBands;
      for (let i = 0; i < pts; i++) {
        const b = dcos(phaseArr[i] as number) * bandAmp;
        bandsOut[i] = b;
        rowBands[i] = b;
      }
    } else {
      for (let i = 0; i < pts; i++) {
        bandsOut[i] = dcos(phaseArr[i] as number) * bandAmp;
      }
    }
  }

  let baseHArr: Float64Array;
  let deltaOut: Float64Array;
  if (useDual) {
    k.singleInXB.set(k.prepPtXB.subarray(0, pts));
    k.singleInYB.set(k.prepPtYB.subarray(0, pts));
    k.evalBuilder(pts, ctx.builderPeriodS, noWrap);

    k.dualInX.set(k.prepPtXL.subarray(0, pts));
    k.dualInY.set(k.prepPtYL.subarray(0, pts));
    k.dualInBuilder.set(k.singleOutBuilder.subarray(0, pts));
    k.dualInRim.set(k.prepPtRim.subarray(0, pts));
    k.dualInAmp.set(k.prepPtAmp.subarray(0, pts));
    k.dualInRidgeW.set(k.prepPtRidgeW.subarray(0, pts));
    if (anyTerrace !== 0) {
      k.dualPtTer.set(k.prepPtTerFlag.subarray(0, pts));
    }
    k.dualEvalAndCombine(pts, ctx.localPeriodS, ctx.builderSeaOffset, anyTerrace, noWrap);
    baseHArr = k.dualOutBaseH;
    deltaOut = k.dualInTerDelta;
  } else {
    k.singleInX.set(k.prepPtXL.subarray(0, pts));
    k.singleInY.set(k.prepPtYL.subarray(0, pts));
    k.singleInXB.set(k.prepPtXB.subarray(0, pts));
    k.singleInYB.set(k.prepPtYB.subarray(0, pts));
    k.singleInRim.set(k.prepPtRim.subarray(0, pts));
    k.singleInAmp.set(k.prepPtAmp.subarray(0, pts));
    k.singleInRidgeW.set(k.prepPtRidgeW.subarray(0, pts));
    if (anyTerrace !== 0) {
      k.singlePtTer.set(k.prepPtTerFlag.subarray(0, pts));
    }
    if (nRidged > 0) {
      k.singleRidgedIdx.set(k.prepPtRidgedIdx.subarray(0, nRidged));
    }
    k.singleEvalAndCombine(
      pts,
      ctx.localPeriodS,
      ctx.builderPeriodS,
      ctx.builderSeaOffset,
      nRidged,
      anyTerrace,
      noWrap,
    );
    baseHArr = k.singleOutBaseH;
    deltaOut = k.singleInTerDelta;
  }

  if (anyTerrace !== 0) {
    const terFlag = k.prepPtTerFlag;
    const terCntArr = k.prepPtTerCount;
    const terW = k.prepPtTerW;
    const terStep = k.prepPtTerStep;
    for (let i = 0; i < pts; i++) {
      if (terFlag[i] === 0) continue;
      const baseH = baseHArr[i] as number;
      const cnt = terCntArr[i] as number;
      const base4 = i << 2;
      if (cnt === 1 && terW[base4] === 1) {
        const step = terStep[base4] as number;
        deltaOut[i] = -TERRACE_STRENGTH * (step * INV_TWO_PI) * dsin((TWO_PI * baseH) / step);
      } else {
        let td = 0;
        for (let t = 0; t < cnt; t++) {
          const step = terStep[base4 + t] as number;
          td +=
            (terW[base4 + t] as number) *
            (-TERRACE_STRENGTH * (step * INV_TWO_PI) * dsin((TWO_PI * baseH) / step));
        }
        deltaOut[i] = td;
      }
    }
    if (useDual) k.dualFinishTerrace(pts);
    else k.singleFinishTerrace(pts);
  }

  if (effMode === 0) {
    const sArr = k.prepPtSAbs;
    const uArr = k.prepPtU;
    const outH = k.filtPtH;
    if (isCenter) {
      const surfOut = k.filtSSurfM;
      for (let i = 0; i < pts; i++) {
        outH[i] = carveInSet(
          carveSet,
          sArr[i] as number,
          uArr[i] as number,
          baseHArr[i] as number,
          true,
          mode0Water,
        );
        surfOut[i] = mode0Water.surfaceM;
      }
    } else {
      for (let i = 0; i < pts; i++) {
        outH[i] = carveInSet(
          carveSet,
          sArr[i] as number,
          uArr[i] as number,
          baseHArr[i] as number,
          true,
          null,
        );
      }
    }
  } else if (effMode === 1) {
    k.filtPtH.set(baseHArr.subarray(0, pts));
  } else {
    k.gullyInBaseH.set(baseHArr.subarray(0, pts));
    k.gullyInSAbs.set(k.prepPtSAbs.subarray(0, pts));
    k.gullyInU.set(k.prepPtU.subarray(0, pts));
    if (isCenter) {
      k.applyCarveCenter(pts);
      if (effMode === 5) {
        k.filtSSurfM.set(k.gullyOutSurfM.subarray(0, pts));
      }
    } else {
      k.applyCarvePairs(survCount);
    }
    k.filtPtH.set(k.gullyInBaseH.subarray(0, pts));
  }
}

export interface Pass2BatchInput {
  readonly ctx: RingContext;
  readonly pctx: PlantContext;
  readonly bounds: TileProvinceBounds;
  readonly carveSet: CarveSet;
  readonly carveFast: TileCarveFast;
  readonly baseTs0: number;
  readonly uTileMin: number;
  readonly uTileMax: number;
  readonly baseCellHi: number;
  readonly baseCellU: number;
  readonly optionBBandPairs: number;
  readonly preCount: number;
  /** Optional rank-sorted index array when `preCount > PASS2_BATCH_CHUNK_CAP`. */
  readonly rankOrder: Int32Array | null;
  readonly candDs: Float32Array;
  readonly candDu: Float32Array;
  readonly candSpecies: Int32Array;
  readonly candRank: Uint32Array;
  readonly candCell: Uint16Array;
  readonly preUAccept: Float64Array;
  readonly preWeight: Float64Array;
  readonly preCover: Float64Array;
  readonly preCellLo: Int32Array;
}

/**
 * Executes Pass 2 for all pre-terrain candidates in 1..N spatially ordered chunks using the
 * 4-module zero-import WASM batch pipeline (`0`-ULP bit-exact with scalar `evalCellTerrainProb`).
 * Returns `{ count, instances }` packed with 8 floats per instance, or `null` if the batch kernel
 * is disabled/unsupported or tile bounds exceed static capacity.
 */
export function runPass2BatchWasm(input: Pass2BatchInput): {
  readonly count: number;
  readonly instances: Float32Array;
} | null {
  const k = getPass2BatchKernel();
  if (!k) return null;

  const { ctx, pctx, bounds, carveSet, carveFast, preCount } = input;
  if (pctx.species.length > PASS2_BATCH_MAX_SPECIES) return null;
  if (
    bounds.singleStyle < 0 &&
    (!bounds.activeExact || bounds.activeCount > PASS2_BATCH_MAX_SITES)
  ) {
    return null;
  }

  ensureRingConfig(k, ctx, pctx);

  // Decide once per tile whether to use the dedicated dual (fbm+ridged) SIMD module or the
  // single/sparse module, and initialize its generation-tagged fine-octave vertex cache (o=7..11).
  const useDual =
    bounds.singleStyle >= 0
      ? (ctx.provinceStyles[bounds.singleStyle] as ProvinceStyleEntry).ridgeWeight > 0
      : bounds.activeAnyRidge;
  const tileX0 = input.baseTs0 * 0.015625;
  const tileY0 = input.uTileMin * 0.000244140625;
  if (useDual) k.dualBeginTile(tileX0, tileY0);
  else k.singleBeginTile(tileX0, tileY0);

  // Per-tile config on prep-prov
  const pf = k.prepF64;
  const pi = k.prepI32;
  pf[896 >> 3] = input.baseTs0;
  pf[904 >> 3] = input.uTileMin;
  pf[912 >> 3] = bounds.activeCenterX;
  pf[920 >> 3] = bounds.stencilMargin;
  if (bounds.singleStyle >= 0) {
    const entry = ctx.provinceStyles[bounds.singleStyle] as ProvinceStyleEntry;
    pf[928 >> 3] = entry.heightAmplitudeM;
    pf[936 >> 3] = entry.ridgeWeight;
    pf[944 >> 3] = entry.terraceStepM;
    pi[952 >> 2] = bounds.singleStyle;
    pi[956 >> 2] = 0;
    pi[960 >> 2] = 0;
  } else {
    pi[952 >> 2] = -1;
    pi[956 >> 2] = bounds.activeCount;
    pi[960 >> 2] = bounds.activeWrap ? 1 : 0;
    for (let i = 0; i < bounds.activeCount; i++) {
      const bByte = 128 + i * 48;
      const b8 = bByte >> 3;
      pf[b8] = bounds.activeSx[i] as number;
      pf[b8 + 1] = bounds.activeSy[i] as number;
      pf[b8 + 2] = bounds.activeAmp[i] as number;
      pf[b8 + 3] = bounds.activeRidgeW[i] as number;
      pf[b8 + 4] = bounds.activeTerrace[i] as number;
      pi[(bByte + 40) >> 2] = bounds.activeStyle[i] as number;
    }
  }

  const tileSMin = input.baseTs0 * TILE_BASE_M - 1;
  const tileSMax = input.baseTs0 * TILE_BASE_M + PLANT_TILE_EDGE_M + 1;
  const effMode = setupGullyTile(
    k,
    ctx,
    carveSet,
    carveFast,
    tileSMin,
    tileSMax,
    input.uTileMin - 1,
    input.uTileMax + 1,
  );

  // Per-tile emission state on filter-emit
  k.filtCellHead.fill(-1);
  k.filtI32[2116 >> 2] = input.baseCellHi;
  k.filtI32[2120 >> 2] = input.baseCellU;
  k.filtI32[2124 >> 2] = 0;

  const optionBBands = input.optionBBandPairs;
  const invTiles0 = ctx.invTilesAround0;
  const rankOrder = input.rankOrder;

  let acceptedTotal = 0;
  let cursor = 0;

  const prepDs = k.prepCandDs;
  const prepDu = k.prepCandDu;
  const prepCell = k.prepCandCell;

  const tileNoWrap = input.baseTs0 >= 1 && input.baseTs0 + 4 < ctx.tilesAround0 ? 1 : 0;

  while (cursor < preCount && acceptedTotal < PLANT_TILE_CAP) {
    let chunkN = 0;

    if (rankOrder === null && optionBBands === 0 && preCount - cursor <= PASS2_BATCH_CHUNK_CAP) {
      chunkN = preCount - cursor;
      const end = cursor + chunkN;
      prepDs.set(input.candDs.subarray(cursor, end));
      prepDu.set(input.candDu.subarray(cursor, end));
      prepCell.set(input.candCell.subarray(cursor, end));

      k.filtCandDs.set(input.candDs.subarray(cursor, end));
      k.filtCandDu.set(input.candDu.subarray(cursor, end));
      k.filtCandUAccept.set(input.preUAccept.subarray(cursor, end));
      k.filtCandPreW.set(input.preWeight.subarray(cursor, end));
      k.filtCandPreCov.set(input.preCover.subarray(cursor, end));
      k.filtCandSp.set(input.candSpecies.subarray(cursor, end));
      k.filtCandRank.set(input.candRank.subarray(cursor, end));
      k.filtCandCell.set(input.candCell.subarray(cursor, end));
      k.filtCandCellLo.set(input.preCellLo.subarray(cursor, end));
      cursor = end;
    } else {
      while (cursor < preCount && chunkN < PASS2_BATCH_CHUNK_CAP) {
        const src = rankOrder !== null ? (rankOrder[cursor] as number) : cursor;
        cursor++;
        const ds = input.candDs[src] as number;
        if (optionBBands > 0) {
          let sNormCand = (input.baseTs0 + ds / TILE_BASE_M) * invTiles0;
          if (sNormCand >= 1) sNormCand = 0;
          if (isOptionBPhaseInWindow(sNormCand, optionBBands)) continue;
        }
        const du = input.candDu[src] as number;
        const cell = input.candCell[src] as number;
        prepDs[chunkN] = ds;
        prepDu[chunkN] = du;
        prepCell[chunkN] = cell;

        k.filtCandDs[chunkN] = ds;
        k.filtCandDu[chunkN] = du;
        k.filtCandUAccept[chunkN] = input.preUAccept[src] as number;
        k.filtCandPreW[chunkN] = input.preWeight[src] as number;
        k.filtCandPreCov[chunkN] = input.preCover[src] as number;
        k.filtCandSp[chunkN] = input.candSpecies[src] as number;
        k.filtCandRank[chunkN] = input.candRank[src] as number;
        k.filtCandCell[chunkN] = cell;
        k.filtCandCellLo[chunkN] = input.preCellLo[src] as number;
        chunkN++;
      }
    }

    if (chunkN === 0) break;

    // Stage 1: Morton Z-order spatial sort + center coords & provinces
    k.prepareCenter(chunkN);
    k.filtSpatialOrd.set(k.prepSpatialOrd.subarray(0, chunkN));
    k.filtSUAbs.set(k.prepSUAbs.subarray(0, chunkN));

    // Stage 2: 2-wide SIMD noise + combine + center carve + post-H filter
    evalNoiseAndCombineStage(
      k,
      ctx,
      chunkN,
      false,
      true,
      chunkN,
      effMode,
      carveSet,
      useDual,
      tileNoWrap,
    );
    const s1 = k.filterCenter(chunkN);
    if (s1 === 0) continue;

    // Stage 3: dx coords & provinces + 2-wide SIMD noise + dx carve + dhds upper filter
    const surv1Slice = k.filtSurv1.subarray(0, s1);
    k.prepSurvIn.set(surv1Slice);
    if (effMode > 1) k.gullySurvIn.set(surv1Slice);
    k.prepareDx(s1);
    evalNoiseAndCombineStage(
      k,
      ctx,
      s1 * 2,
      true,
      false,
      s1,
      effMode,
      carveSet,
      useDual,
      tileNoWrap,
    );
    const s2 = k.filterDx(s1);
    if (s2 === 0) continue;

    // Stage 4: dy coords & provinces + 2-wide SIMD noise + dy carve + final accept + rank sort + emit
    const surv2Slice = k.filtSurv2.subarray(0, s2);
    k.prepSurvIn.set(surv2Slice);
    if (effMode > 1) k.gullySurvIn.set(surv2Slice);
    k.prepareDy(s2);
    evalNoiseAndCombineStage(
      k,
      ctx,
      s2 * 2,
      false,
      false,
      s2,
      effMode,
      carveSet,
      useDual,
      tileNoWrap,
    );
    acceptedTotal = k.filterDyAndEmit(s2, PLANT_TILE_CAP);
  }

  return {
    count: acceptedTotal,
    instances: k.filtOutInstances.slice(0, acceptedTotal * PLANT_INSTANCE_FLOATS),
  };
}
