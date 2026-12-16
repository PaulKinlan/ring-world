// Pass-2 batch WASM instantiation (51-page typed-array views) & per-ring config setup.
import { PLANT_INSTANCE_FLOATS } from '@arcward/core';
import { dcos, dsin } from '@arcward/detmath';
import type { RingContext } from '../../../../context/ring-context.ts';
import { type CompiledPlantSpecies, PLANT_TILE_CAP, type PlantContext } from '../../density.ts';
import type { Pass2BatchKernel, Pass2BatchModules } from './kernel-types.ts';

const TWO_PI = 2 * Math.PI;
const SQRT2 = Math.SQRT2;

const MATERIAL_COVER_SNOW = 0.15;
const MATERIAL_COVER_ROCK = 0.25;
const MATERIAL_COVER_SAND = 0.45;
const MATERIAL_COVER_GRASS = 1.0;

/** Instantiates the 4 core Pass-2 batch WASM modules and binds all static linear-memory views. */
export function instantiatePass2BatchKernel(
  mods: Pass2BatchModules,
  chunkCap: number,
): Pass2BatchKernel {
  const prepInst = new WebAssembly.Instance(mods.prep, {});
  const singleInst = new WebAssembly.Instance(mods.single, {});
  const gullyInst = new WebAssembly.Instance(mods.gully, {});
  const filtInst = new WebAssembly.Instance(mods.filt, {});

  const prepBuf = (prepInst.exports.mem as WebAssembly.Memory).buffer;
  const singleBuf = (singleInst.exports.mem as WebAssembly.Memory).buffer;
  const gullyBuf = (gullyInst.exports.mem as WebAssembly.Memory).buffer;
  const filtBuf = (filtInst.exports.mem as WebAssembly.Memory).buffer;

  const singleF64 = new Float64Array(singleBuf);
  for (let i = 0; i < 256; i++) {
    const a = (i * TWO_PI) / 256;
    singleF64[i] = dcos(a) * SQRT2;
    singleF64[256 + i] = dsin(a) * SQRT2;
  }

  return {
    prepF64: new Float64Array(prepBuf),
    prepF32: new Float32Array(prepBuf),
    prepI32: new Int32Array(prepBuf),
    prepU16: new Uint16Array(prepBuf),
    prepU8: new Uint8Array(prepBuf),
    prepCandDs: new Float32Array(prepBuf, 4096, chunkCap),
    prepCandDu: new Float32Array(prepBuf, 12288, chunkCap),
    prepCandCell: new Uint16Array(prepBuf, 20480, chunkCap),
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

    dual: null,
    v2: null,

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
}

/** Uploads ring constants and compiled species table into WASM linear memory when ringKey/seeds change. */
export function ensureRingConfig(k: Pass2BatchKernel, ctx: RingContext, pctx: PlantContext): void {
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
