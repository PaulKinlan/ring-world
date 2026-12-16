// Lazy on-demand compilation & instantiation for the mutually exclusive V1 `pass2-noise-dual`
// and V2 `pass2-noise-v2` 13-page SIMD kernels so V1 rings never allocate V2 and V2 rings never
// allocate V1 dual (`#6666`, `Refs #5376`).
import { dcos, dsin } from '@arcward/detmath';
import { LOCAL_GAIN, type RingContext, TERRAIN_OCTAVES } from '../../../../context/ring-context.ts';
import { PASS2_NOISE_DUAL_WASM_B64, PASS2_NOISE_V2_WASM_B64 } from './bytes.ts';
import {
  decodeBase64,
  type Pass2BatchKernel,
  type Pass2NoiseDualKernel,
  type Pass2NoiseV2Kernel,
} from './kernel-types.ts';

const TWO_PI = 2 * Math.PI;
const SQRT2 = Math.SQRT2;

let cachedDualMod: WebAssembly.Module | null | undefined;
let cachedV2Mod: WebAssembly.Module | null | undefined;

function populateGradTable(buf: ArrayBuffer): void {
  const f64 = new Float64Array(buf);
  for (let i = 0; i < 256; i++) {
    const a = (i * TWO_PI) / 256;
    f64[i] = dcos(a) * SQRT2;
    f64[256 + i] = dsin(a) * SQRT2;
  }
}

/**
 * Matches `terrain/v2.ts:evalBaseHeightV2Normalised`'s `canWarpDirect` guard across the entire
 * padded plant tile (`uMin..uMax` includes `+-1 m` dy slope stencil bounds).
 */
export function canUsePass2BatchV2(ctx: RingContext, uMin: number, uMax: number): boolean {
  return (
    Math.abs(uMin) < 1e9 &&
    Math.abs(uMax) < 1e9 &&
    Number.isInteger(ctx.localPeriodS) &&
    ctx.localPeriodS > 0 &&
    ctx.localOctaves.octaves === TERRAIN_OCTAVES &&
    ctx.localOctaves.gain === LOCAL_GAIN &&
    ctx.localOctaves.firstPeriodY === 0
  );
}

export function ensurePass2DualKernel(
  k: Pass2BatchKernel,
  fbmSeed: number,
  ridgedSeed: number,
): Pass2NoiseDualKernel | null {
  let d = k.dual;
  if (!d) {
    if (cachedDualMod === undefined) {
      try {
        cachedDualMod =
          typeof WebAssembly === 'undefined'
            ? null
            : new WebAssembly.Module(decodeBase64(PASS2_NOISE_DUAL_WASM_B64));
      } catch {
        cachedDualMod = null;
      }
    }
    if (!cachedDualMod) return null;
    try {
      const inst = new WebAssembly.Instance(cachedDualMod, {});
      const buf = (inst.exports.mem as WebAssembly.Memory).buffer;
      populateGradTable(buf);
      d = {
        inX: new Float64Array(buf, 8192, 4096),
        inY: new Float64Array(buf, 40960, 4096),
        inBuilder: new Float64Array(buf, 204800, 4096),
        ptTer: new Uint8Array(buf, 368640, 4096),
        inBands: new Float64Array(buf, 524288, 4096),
        inRim: new Float64Array(buf, 557056, 4096),
        inAmp: new Float64Array(buf, 589824, 4096),
        inRidgeW: new Float64Array(buf, 622592, 4096),
        outBaseH: new Float64Array(buf, 655360, 4096),
        inTerDelta: new Float64Array(buf, 688128, 4096),
        setSeeds: inst.exports.set_seeds as (b: number, c: number) => void,
        beginTile: inst.exports.begin_tile as (x0: number, y0: number) => void,
        evalAndCombine: inst.exports.eval_and_combine as Pass2NoiseDualKernel['evalAndCombine'],
        finishTerrace: inst.exports.finish_terrace as (n: number) => void,
        seedsReady: false,
        fbmSeed: 0,
        ridgedSeed: 0,
      };
      k.dual = d;
    } catch {
      return null;
    }
  }
  if (!d.seedsReady || d.fbmSeed !== fbmSeed || d.ridgedSeed !== ridgedSeed) {
    d.setSeeds(fbmSeed, ridgedSeed);
    d.fbmSeed = fbmSeed;
    d.ridgedSeed = ridgedSeed;
    d.seedsReady = true;
  }
  return d;
}

export function ensurePass2V2Kernel(
  k: Pass2BatchKernel,
  fbmSeed: number,
  ridgedSeed: number,
): Pass2NoiseV2Kernel | null {
  let v2 = k.v2;
  if (!v2) {
    if (cachedV2Mod === undefined) {
      try {
        cachedV2Mod =
          typeof WebAssembly === 'undefined'
            ? null
            : new WebAssembly.Module(decodeBase64(PASS2_NOISE_V2_WASM_B64));
      } catch {
        cachedV2Mod = null;
      }
    }
    if (!cachedV2Mod) return null;
    try {
      const inst = new WebAssembly.Instance(cachedV2Mod, {});
      const buf = (inst.exports.mem as WebAssembly.Memory).buffer;
      populateGradTable(buf);
      v2 = {
        inX: new Float64Array(buf, 8192, 4096),
        inY: new Float64Array(buf, 40960, 4096),
        inBuilder: new Float64Array(buf, 204800, 4096),
        inBands: new Float64Array(buf, 524288, 4096),
        inRim: new Float64Array(buf, 557056, 4096),
        inAmp: new Float64Array(buf, 589824, 4096),
        inRidgeW: new Float64Array(buf, 622592, 4096),
        outBaseH: new Float64Array(buf, 655360, 4096),
        setSeeds: inst.exports.set_seeds as (b: number, c: number) => void,
        beginTile: inst.exports.begin_tile as (x0: number, y0: number) => void,
        evalPreTerrace: inst.exports.eval_v2_pre_terrace as Pass2NoiseV2Kernel['evalPreTerrace'],
        evalFineAndFinish: inst.exports
          .eval_v2_fine_and_finish as Pass2NoiseV2Kernel['evalFineAndFinish'],
        seedsReady: false,
        fbmSeed: 0,
        ridgedSeed: 0,
      };
      k.v2 = v2;
    } catch {
      return null;
    }
  }
  if (!v2.seedsReady || v2.fbmSeed !== fbmSeed || v2.ridgedSeed !== ridgedSeed) {
    v2.setSeeds(fbmSeed, ridgedSeed);
    v2.fbmSeed = fbmSeed;
    v2.ridgedSeed = ridgedSeed;
    v2.seedsReady = true;
  }
  return v2;
}
