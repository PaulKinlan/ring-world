// Fault-aware lighting evaluation and uniform packing (task `light-ring-repairs`, #4935).
// Strictly acyclic with `../light.ts`: dispatches directly to scheme evaluators (`squares`,
// `orbital`, `artificial`) and guarantees bit-identity whenever no faults are active.

import {
  LIGHT_BLOCK_FLOATS,
  type LightEvalInput,
  type LightFaultOptions,
  type LightSample,
  type LightUniformsInput,
  type RingSpec,
} from '@arcward/core';
import { clamp, smoothstep } from '@arcward/detmath';
import {
  ARTIFICIAL_SEGMENTS,
  artificialLightInto,
  artificialPackUniforms,
  TRACK_DEAD_RAIL_EMBER,
} from '../artificial/index.ts';
import { specSeedHash32 } from '../artificial/state.ts';
import { NIGHT_SKY_FLOOR, TWO_PI } from '../constants.ts';
import { orbitalLightInto, orbitalPackUniforms } from '../orbital.ts';
import {
  isPlainRecord,
  safeAlphaRad,
  safeDayFrac,
  safeFinite,
  safeFract,
  safeRadiusM,
  writeLocalSunDir,
} from '../sanitize.ts';
import { squaresLightInto, squaresPackUniforms } from '../squares.ts';
import { lightAtBatchInto } from '../wasm/batch.ts';
import {
  type ArtificialBatchParams,
  getLightWasmRuntime,
  LIGHT_WASM_MAX_BATCH,
  resolveArtificialParamsCached,
  type SquaresBatchParams,
  squaresParamsFast,
} from '../wasm/runtime.ts';
import {
  BUCKET_CLEAN,
  BUCKET_DEEP_DEAD,
  BUCKET_OVERFLOW,
  BUCKET_PERM_DAY,
  BUCKET_PERM_NIGHT,
  BUCKET_UNIFORM_AXIS,
  type CompiledRingFaults,
  DEAD_CORE_FULL,
  DEAD_CORE_NONE,
  DEAD_CORE_OVERFLOW,
  FAULT_BUCKET_COUNT,
  FAULT_MODE_PERM_DAY,
  FAULT_MODE_PERM_NIGHT,
  resolveCompiledRingFaults,
} from './compile.ts';

const INV_ARTIFICIAL_SEG = 1 / ARTIFICIAL_SEGMENTS;
const EPS = 1e-12;

// Module-level scratch buffer for fused batch fault post-passes (zero heap allocation per call).
// Packs `(st << 24) | (b << 12) | j` (`j < 2048`, `b < 1024`, `st < 16`) into a single Uint32 slot.
const _faultPack = new Uint32Array(LIGHT_WASM_MAX_BATCH);
const _scratchSample: LightSample = { sunDirLocal: [0, 0, 1], sunVisible: 1, skyLight: 1 };
const _faultSquaresParams: SquaresBatchParams = {
  alpha: 0,
  radiusM: 1,
  pOverR: 0,
  halfLen: 0,
  count: 1,
  slotAngle: TWO_PI,
  slotPhase0: 0,
};
const _faultArtParams: ArtificialBatchParams = {
  deadMask: 0,
  dimMask: 0,
  globalFlicker: 1,
  dimGain: 1,
};

/**
 * Bit-identical to `floorMod(absS, circ) / circ` clamped to `[0, 1)`, assuming `circ > 0` finite.
 */
function normSPositiveCirc(absS: number, circ: number): number {
  if (absS > 0 && absS < circ) {
    const f = absS / circ;
    return f >= 1 ? 0 : f;
  }
  if (!Number.isFinite(absS)) return 0;
  let r = absS % circ;
  if (r < 0) {
    r += circ;
    if (r === circ) return 0;
  }
  const f = (r + 0) / circ;
  return f >= 1 || f < 0 ? 0 : f;
}

/**
 * Bit-identical to `floorMod(absS, circumferenceM) / circumferenceM` clamped to `[0, 1)`,
 * fast-pathing the common `0 < absS < circumferenceM` range without floating-point `%`.
 */
function normS(absS: number, circumferenceM: number): number {
  if (!(circumferenceM > 0) || !Number.isFinite(circumferenceM)) return 0;
  return normSPositiveCirc(absS, circumferenceM);
}

function writeDefaultSample(out: LightSample): LightSample {
  out.sunDirLocal[0] = 0;
  out.sunDirLocal[1] = 0;
  out.sunDirLocal[2] = 1;
  out.sunVisible = 1;
  out.skyLight = 1;
  return out;
}

/**
 * Interior-feathered coverage in `[0, 1]` of a single wrapped span `[start, start + len)`.
 * Strictly `0` outside `[start, start + len)`, exact `1` across `[start + feather, start + len - feather]`,
 * and C1-continuous across `[start, start + feather]` and `[start + len - feather, start + len]`.
 */
function spanCoverage(sNorm: number, start: number, len: number, feather: number): number {
  if (len >= 1 - EPS) return 1;
  let d = sNorm - start;
  if (d < 0) d += 1;
  else if (d >= 1) d -= 1;
  if (d >= len || d < 0) return 0;
  if (feather <= 0) return 1;
  if (d < feather) return smoothstep(0, feather, d);
  const tail = len - d;
  if (tail < feather) return smoothstep(0, feather, tail);
  return 1;
}

function evalDeadCoverageAt(compiled: CompiledRingFaults, sNorm: number): number {
  const b = (sNorm * FAULT_BUCKET_COUNT) | 0;
  const st = compiled.bucketDeadCore[b] as number;
  if (st === DEAD_CORE_NONE) return 0;
  if (st === DEAD_CORE_FULL) return 1;
  const starts = compiled.starts;
  const lengths = compiled.lengths;
  const feathers = compiled.feathers;
  let maxCov = 0;
  if (st === DEAD_CORE_OVERFLOW) {
    const n = compiled.activeCount;
    for (let i = 0; i < n; i++) {
      const c = spanCoverage(
        sNorm,
        starts[i] as number,
        lengths[i] as number,
        feathers[i] as number,
      );
      if (c > maxCov) {
        maxCov = c;
        if (maxCov >= 1) return 1;
      }
    }
    return maxCov;
  }
  let mask = compiled.bucketMask[b] as number;
  while (mask !== 0) {
    const lsb = mask & -mask;
    const idx = 31 - Math.clz32(lsb);
    mask ^= lsb;
    const c = spanCoverage(
      sNorm,
      starts[idx] as number,
      lengths[idx] as number,
      feathers[idx] as number,
    );
    if (c > maxCov) {
      maxCov = c;
      if (maxCov >= 1) return 1;
    }
  }
  return maxCov;
}

function applySquaresBucketToSample(
  compiled: CompiledRingFaults,
  sNorm: number,
  b: number,
  st: number,
  out: LightSample,
): LightSample {
  const starts = compiled.starts;
  const lengths = compiled.lengths;
  const feathers = compiled.feathers;
  const modes = compiled.modes;
  let maxDayCov = 0;
  let maxNightCov = 0;

  if (st === BUCKET_OVERFLOW) {
    const n = compiled.activeCount;
    for (let i = 0; i < n; i++) {
      const c = spanCoverage(
        sNorm,
        starts[i] as number,
        lengths[i] as number,
        feathers[i] as number,
      );
      if (c <= 0) continue;
      if (modes[i] === FAULT_MODE_PERM_NIGHT) {
        if (c > maxNightCov) maxNightCov = c;
      } else if (modes[i] === FAULT_MODE_PERM_DAY) {
        if (c > maxDayCov) maxDayCov = c;
      }
    }
  } else {
    let mask = compiled.bucketMask[b] as number;
    while (mask !== 0) {
      const lsb = mask & -mask;
      const idx = 31 - Math.clz32(lsb);
      mask ^= lsb;
      const c = spanCoverage(
        sNorm,
        starts[idx] as number,
        lengths[idx] as number,
        feathers[idx] as number,
      );
      if (c <= 0) continue;
      if (modes[idx] === FAULT_MODE_PERM_NIGHT) {
        if (c > maxNightCov) maxNightCov = c;
      } else if (modes[idx] === FAULT_MODE_PERM_DAY) {
        if (c > maxDayCov) maxDayCov = c;
      }
    }
  }

  if (maxDayCov > 0) {
    out.sunVisible = out.sunVisible + (1 - out.sunVisible) * maxDayCov;
    out.skyLight = out.skyLight + (1 - out.skyLight) * maxDayCov;
  }
  if (maxNightCov > 0) {
    out.sunVisible = out.sunVisible * (1 - maxNightCov);
    out.skyLight = out.skyLight + (NIGHT_SKY_FLOOR - out.skyLight) * maxNightCov;
  }
  return out;
}

function applyAxisMixedToSample(
  compiled: CompiledRingFaults,
  sNorm: number,
  b: number,
  out: LightSample,
): void {
  const deadCore = compiled.bucketDeadCore;
  const cSelf = deadCore[b] as number;
  const darkCov =
    cSelf === DEAD_CORE_NONE
      ? 0
      : cSelf === DEAD_CORE_FULL
        ? 1
        : evalDeadCoverageAt(compiled, sNorm);
  let sL = sNorm - INV_ARTIFICIAL_SEG;
  if (sL < 0) sL += 1;
  const cL = deadCore[(sL * FAULT_BUCKET_COUNT) | 0] as number;
  const leftDarkCov =
    cL === DEAD_CORE_NONE ? 0 : cL === DEAD_CORE_FULL ? 1 : evalDeadCoverageAt(compiled, sL);
  let sR = sNorm + INV_ARTIFICIAL_SEG;
  if (sR >= 1) sR -= 1;
  const cR = deadCore[(sR * FAULT_BUCKET_COUNT) | 0] as number;
  const rightDarkCov =
    cR === DEAD_CORE_NONE ? 0 : cR === DEAD_CORE_FULL ? 1 : evalDeadCoverageAt(compiled, sR);
  if (darkCov > 0 || leftDarkCov > 0 || rightDarkCov > 0) {
    const localLive = 1 - darkCov;
    const spillLive = 0.5 * (2 - leftDarkCov - rightDarkCov);
    const baseSkyAbove = out.skyLight - NIGHT_SKY_FLOOR;
    out.sunVisible = out.sunVisible * localLive;
    out.skyLight =
      baseSkyAbove > 0
        ? NIGHT_SKY_FLOOR + baseSkyAbove * (0.85 * localLive + 0.15 * spillLive)
        : NIGHT_SKY_FLOOR;
  }
}

/**
 * Evaluates lighting at `(absS, u, timeS)` directly into `out` while honouring any active
 * (unrepaired) faults on the ring. Zero allocations on the hot path; bit-identical to unfaulted
 * evaluation when `faultState` has no active faults.
 */
export function lightAtWithFaultsInto(
  spec: RingSpec,
  absS: number,
  u: number,
  timeS: number,
  out: LightSample,
  faultState?: CompiledRingFaults | LightFaultOptions | null,
  repairedMask = 0,
): LightSample {
  if (!isPlainRecord(out) || !Array.isArray(out.sunDirLocal) || out.sunDirLocal.length < 3) {
    throw new RangeError('lightAtWithFaultsInto: out must be a valid LightSample');
  }
  if (!isPlainRecord(spec) || !isPlainRecord(spec.light)) {
    return writeDefaultSample(out);
  }
  const light = spec.light;
  const sNorm = normS(absS, spec.circumferenceM);
  const compiled = resolveCompiledRingFaults(spec, faultState);

  switch (light.kind) {
    case 'squares': {
      if (!isPlainRecord(light.plates)) return writeDefaultSample(out);
      if (!compiled) {
        return squaresLightInto(spec, light.plates, sNorm, u, timeS, out);
      }
      const b = (sNorm * FAULT_BUCKET_COUNT) | 0;
      const st = compiled.bucketState[b] as number;
      if (st === BUCKET_CLEAN) {
        return squaresLightInto(spec, light.plates, sNorm, u, timeS, out);
      }
      if (st === BUCKET_PERM_DAY) {
        writeLocalSunDir(0, u, safeRadiusM(spec.radiusM), 1, out.sunDirLocal);
        out.sunVisible = 1;
        out.skyLight = 1;
        return out;
      }
      if (st === BUCKET_PERM_NIGHT) {
        writeLocalSunDir(0, u, safeRadiusM(spec.radiusM), 1, out.sunDirLocal);
        out.sunVisible = 0;
        out.skyLight = NIGHT_SKY_FLOOR;
        return out;
      }
      squaresLightInto(spec, light.plates, sNorm, u, timeS, out);
      return applySquaresBucketToSample(compiled, sNorm, b, st, out);
    }

    case 'orbital': {
      if (!isPlainRecord(light.orbit)) return writeDefaultSample(out);
      if (!compiled) {
        return orbitalLightInto(spec, light.orbit, sNorm, timeS, out);
      }
      // Axial-lit closed cylinders (`light.kind === 'orbital'` with `lightSources: ['axial-line']`)
      // honour `light-segment` faults emitted by `worldgen-ring-faults` (#4934).
      const b = (sNorm * FAULT_BUCKET_COUNT) | 0;
      const st = compiled.bucketState[b] as number;
      if (st === BUCKET_CLEAN) {
        return orbitalLightInto(spec, light.orbit, sNorm, timeS, out);
      }
      orbitalLightInto(spec, light.orbit, sNorm, timeS, out);
      if (st === BUCKET_DEEP_DEAD) {
        out.sunVisible = 0;
        out.skyLight = NIGHT_SKY_FLOOR;
        return out;
      }
      if (st === BUCKET_UNIFORM_AXIS) {
        out.sunVisible *= compiled.bucketSunScale[b] as number;
        const baseSkyAbove = out.skyLight - NIGHT_SKY_FLOOR;
        if (baseSkyAbove > 0) {
          out.skyLight = NIGHT_SKY_FLOOR + baseSkyAbove * (compiled.bucketSkyScale[b] as number);
        }
        return out;
      }
      applyAxisMixedToSample(compiled, sNorm, b, out);
      return out;
    }

    case 'artificial': {
      if (!isPlainRecord(light.artificial)) return writeDefaultSample(out);
      const art = light.artificial;
      if (!compiled) {
        return artificialLightInto(spec, art, sNorm, u, timeS, out, repairedMask);
      }
      if (art.kind === 'axis-line') {
        const b = (sNorm * FAULT_BUCKET_COUNT) | 0;
        const st = compiled.bucketState[b] as number;
        if (st === BUCKET_CLEAN) {
          return artificialLightInto(spec, art, sNorm, u, timeS, out, repairedMask);
        }
        if (st === BUCKET_DEEP_DEAD) {
          out.sunDirLocal[0] = 0;
          out.sunDirLocal[1] = 0;
          out.sunDirLocal[2] = 1;
          out.sunVisible = 0;
          out.skyLight = NIGHT_SKY_FLOOR;
          return out;
        }
        artificialLightInto(spec, art, sNorm, u, timeS, out, repairedMask);
        if (st === BUCKET_UNIFORM_AXIS) {
          out.sunVisible *= compiled.bucketSunScale[b] as number;
          const baseSkyAbove = out.skyLight - NIGHT_SKY_FLOOR;
          if (baseSkyAbove > 0) {
            out.skyLight = NIGHT_SKY_FLOOR + baseSkyAbove * (compiled.bucketSkyScale[b] as number);
          }
          return out;
        }
        applyAxisMixedToSample(compiled, sNorm, b, out);
        return out;
      }

      // `track-sun`: dead power-rail stretches dim the moving sun as it crosses the faulted arc.
      const dayPhase = safeDayFrac(timeS, art.dayLengthS, art.phase);
      const sunSNorm = safeFract(dayPhase + 0.5);
      const rb = (sunSNorm * FAULT_BUCKET_COUNT) | 0;
      const rst = compiled.bucketDeadCore[rb] as number;
      artificialLightInto(spec, art, sNorm, u, timeS, out, repairedMask);
      if (rst === DEAD_CORE_NONE) return out;
      const railDarkCov = rst === DEAD_CORE_FULL ? 1 : evalDeadCoverageAt(compiled, sunSNorm);
      if (railDarkCov > 0) {
        const railScale = 1 - (1 - TRACK_DEAD_RAIL_EMBER) * railDarkCov;
        out.sunVisible = out.sunVisible * railScale;
        const baseSkyAbove = out.skyLight - NIGHT_SKY_FLOOR;
        out.skyLight =
          baseSkyAbove > 0 ? NIGHT_SKY_FLOOR + baseSkyAbove * railScale : NIGHT_SKY_FLOOR;
      }
      return out;
    }

    default:
      return writeDefaultSample(out);
  }
}

/** Evaluates a structured `@arcward/core` `LightEvalInput` (with optional `faults` & `repairs`) into `out`. */
export function evaluateLightWithFaultsInto(input: LightEvalInput, out: LightSample): LightSample {
  return lightAtWithFaultsInto(input.spec, input.absS, input.u, input.timeS, out, input);
}

/** Convenience wrapper around `evaluateLightWithFaultsInto` that allocates `out` if omitted. */
export function evaluateLightWithFaults(input: LightEvalInput, out?: LightSample): LightSample {
  return evaluateLightWithFaultsInto(
    input,
    out ?? { sunDirLocal: [0, 0, 1], sunVisible: 1, skyLight: 1 },
  );
}

function overlapsForward(src: Float64Array, dst: Float64Array, n: number): boolean {
  if (src.buffer !== dst.buffer || n <= 1) return false;
  const srcStart = src.byteOffset;
  const srcEnd = srcStart + n * 8;
  const dstStart = dst.byteOffset;
  return dstStart > srcStart && dstStart < srcEnd;
}

function overlapsAnyOut(
  src: Float64Array,
  n: number,
  outDirX: Float64Array,
  outDirY: Float64Array,
  outDirZ: Float64Array,
  outSunVis: Float64Array,
  outSkyLight: Float64Array,
): boolean {
  return (
    overlapsForward(src, outDirX, n) ||
    overlapsForward(src, outDirY, n) ||
    overlapsForward(src, outDirZ, n) ||
    overlapsForward(src, outSunVis, n) ||
    overlapsForward(src, outSkyLight, n)
  );
}

function applySquaresChunkFaults(
  compiled: CompiledRingFaults,
  sNormIn: Float64Array,
  outSunVis: Float64Array,
  outSkyLight: Float64Array,
  faultCount: number,
): void {
  for (let k = 0; k < faultCount; k++) {
    const packed = _faultPack[k] as number;
    const j = packed & 0xfff;
    const st = packed >>> 24;
    if (st === BUCKET_PERM_DAY) {
      outSunVis[j] = 1;
      outSkyLight[j] = 1;
    } else if (st === BUCKET_PERM_NIGHT) {
      outSunVis[j] = 0;
      outSkyLight[j] = NIGHT_SKY_FLOOR;
    } else {
      _scratchSample.sunVisible = outSunVis[j] as number;
      _scratchSample.skyLight = outSkyLight[j] as number;
      applySquaresBucketToSample(
        compiled,
        sNormIn[j] as number,
        (packed >>> 12) & 0xfff,
        st,
        _scratchSample,
      );
      outSunVis[j] = _scratchSample.sunVisible;
      outSkyLight[j] = _scratchSample.skyLight;
    }
  }
}

function applyAxisChunkFaults(
  compiled: CompiledRingFaults,
  sNormIn: Float64Array,
  outSunVis: Float64Array,
  outSkyLight: Float64Array,
  faultCount: number,
): void {
  const sunScale = compiled.bucketSunScale;
  const skyScale = compiled.bucketSkyScale;
  const deadCore = compiled.bucketDeadCore;
  for (let k = 0; k < faultCount; k++) {
    const packed = _faultPack[k] as number;
    const j = packed & 0xfff;
    const st = packed >>> 24;
    if (st === BUCKET_DEEP_DEAD) {
      outSunVis[j] = 0;
      outSkyLight[j] = NIGHT_SKY_FLOOR;
    } else if (st === BUCKET_UNIFORM_AXIS) {
      const b = (packed >>> 12) & 0xfff;
      outSunVis[j] = (outSunVis[j] as number) * (sunScale[b] as number);
      const baseSkyAbove = (outSkyLight[j] as number) - NIGHT_SKY_FLOOR;
      if (baseSkyAbove > 0) {
        outSkyLight[j] = NIGHT_SKY_FLOOR + baseSkyAbove * (skyScale[b] as number);
      }
    } else {
      const b = (packed >>> 12) & 0xfff;
      const sNorm = sNormIn[j] as number;
      const cSelf = deadCore[b] as number;
      const darkCov =
        cSelf === DEAD_CORE_NONE
          ? 0
          : cSelf === DEAD_CORE_FULL
            ? 1
            : evalDeadCoverageAt(compiled, sNorm);
      let sL = sNorm - INV_ARTIFICIAL_SEG;
      if (sL < 0) sL += 1;
      const cL = deadCore[(sL * FAULT_BUCKET_COUNT) | 0] as number;
      const leftDarkCov =
        cL === DEAD_CORE_NONE ? 0 : cL === DEAD_CORE_FULL ? 1 : evalDeadCoverageAt(compiled, sL);
      let sR = sNorm + INV_ARTIFICIAL_SEG;
      if (sR >= 1) sR -= 1;
      const cR = deadCore[(sR * FAULT_BUCKET_COUNT) | 0] as number;
      const rightDarkCov =
        cR === DEAD_CORE_NONE ? 0 : cR === DEAD_CORE_FULL ? 1 : evalDeadCoverageAt(compiled, sR);
      if (darkCov > 0 || leftDarkCov > 0 || rightDarkCov > 0) {
        const localLive = 1 - darkCov;
        const spillLive = 0.5 * (2 - leftDarkCov - rightDarkCov);
        const baseSkyAbove = (outSkyLight[j] as number) - NIGHT_SKY_FLOOR;
        outSunVis[j] = (outSunVis[j] as number) * localLive;
        outSkyLight[j] =
          baseSkyAbove > 0
            ? NIGHT_SKY_FLOOR + baseSkyAbove * (0.85 * localLive + 0.15 * spillLive)
            : NIGHT_SKY_FLOOR;
      }
    }
  }
}

/**
 * SoA batch light evaluation with optional active faults & repairs.
 * Fuses fault lookup into the single WASM chunk loop (computing `sNorm` once and applying
 * adjustments only to non-clean buckets in L1-hot buffers), falling back cleanly to pure TS
 * when WASM is unavailable.
 */
export function lightAtBatchWithFaultsInto(
  spec: RingSpec,
  absSArr: Float64Array,
  uArr: Float64Array,
  timeS: number,
  outDirX: Float64Array,
  outDirY: Float64Array,
  outDirZ: Float64Array,
  outSunVis: Float64Array,
  outSkyLight: Float64Array,
  count: number,
  faultState?: CompiledRingFaults | LightFaultOptions | null,
  repairedMask = 0,
): void {
  const compiled = resolveCompiledRingFaults(spec, faultState);
  if (!compiled) {
    lightAtBatchInto(
      spec,
      absSArr,
      uArr,
      timeS,
      outDirX,
      outDirY,
      outDirZ,
      outSunVis,
      outSkyLight,
      count,
      repairedMask,
    );
    return;
  }

  if (!Number.isFinite(count) || count <= 0) return;
  if (!Number.isInteger(count) || !Number.isSafeInteger(count)) {
    throw new RangeError(
      `lightAtBatchWithFaultsInto: count must be a safe non-negative integer, got ${count}`,
    );
  }
  const n = count;
  if (
    !(absSArr instanceof Float64Array) ||
    !(uArr instanceof Float64Array) ||
    !(outDirX instanceof Float64Array) ||
    !(outDirY instanceof Float64Array) ||
    !(outDirZ instanceof Float64Array) ||
    !(outSunVis instanceof Float64Array) ||
    !(outSkyLight instanceof Float64Array) ||
    absSArr.length < n ||
    uArr.length < n ||
    outDirX.length < n ||
    outDirY.length < n ||
    outDirZ.length < n ||
    outSunVis.length < n ||
    outSkyLight.length < n
  ) {
    throw new RangeError(
      `lightAtBatchWithFaultsInto: all input/output buffers must be Float64Arrays with length >= ${n}`,
    );
  }

  const light = isPlainRecord(spec) && isPlainRecord(spec.light) ? spec.light : null;
  const circ = spec.circumferenceM;
  if (!light || !Number.isFinite(circ) || !(circ > 0)) {
    lightAtBatchInto(
      spec,
      absSArr,
      uArr,
      timeS,
      outDirX,
      outDirY,
      outDirZ,
      outSunVis,
      outSkyLight,
      n,
      repairedMask,
    );
    return;
  }

  const usesU =
    light.kind === 'squares' ||
    (light.kind === 'artificial' &&
      isPlainRecord(light.artificial) &&
      light.artificial.kind === 'track-sun');
  const safeAbsS = overlapsAnyOut(absSArr, n, outDirX, outDirY, outDirZ, outSunVis, outSkyLight)
    ? absSArr.slice(0, n)
    : absSArr;
  const safeUArr =
    usesU && overlapsAnyOut(uArr, n, outDirX, outDirY, outDirZ, outSunVis, outSkyLight)
      ? uArr.slice(0, n)
      : uArr;

  const rt = getLightWasmRuntime();
  const radiusM = safeRadiusM(spec.radiusM);
  const safeTimeS = Number.isFinite(timeS) ? timeS : 0;

  let canWasm = rt !== null && (light.kind !== 'artificial' || Math.abs(safeTimeS) <= 1e9);
  if (canWasm && usesU) {
    const uLimit = 1e100 * radiusM;
    for (let i = 0; i < n; i++) {
      const ui = safeUArr[i] as number;
      if (Number.isFinite(ui) && (ui > uLimit || ui < -uLimit)) {
        canWasm = false;
        break;
      }
    }
  }

  // Fused single-pass WASM chunk path (computes `sNorm` once, touches only non-clean buckets).
  if (canWasm && rt) {
    try {
      if (light.kind === 'squares' && isPlainRecord(light.plates)) {
        const params = squaresParamsFast(spec, safeTimeS, _faultSquaresParams);
        if (params) {
          const bucketState = compiled.bucketState;
          const sNormIn = rt.sNormIn;
          const uIn = rt.uIn;
          for (let start = 0; start < n; start += LIGHT_WASM_MAX_BATCH) {
            const chunk = Math.min(LIGHT_WASM_MAX_BATCH, n - start);
            let faultCount = 0;
            for (let j = 0; j < chunk; j++) {
              const idx = start + j;
              const sNorm = normSPositiveCirc(safeAbsS[idx] as number, circ);
              sNormIn[j] = sNorm;
              const ui = safeUArr[idx] as number;
              uIn[j] = Number.isFinite(ui) ? ui : 0;
              const b = (sNorm * FAULT_BUCKET_COUNT) | 0;
              const st = bucketState[b] as number;
              if (st !== BUCKET_CLEAN) {
                _faultPack[faultCount++] = (st << 24) | (b << 12) | j;
              }
            }
            rt.exports.evalSquaresBatch(
              chunk,
              params.alpha,
              params.radiusM,
              params.pOverR,
              params.halfLen,
              params.count,
              params.slotAngle,
              params.slotPhase0,
            );
            if (faultCount > 0) {
              applySquaresChunkFaults(compiled, sNormIn, rt.outSunVis, rt.outSkyLight, faultCount);
            }
            outDirX.set(rt.outDirX.subarray(0, chunk), start);
            outDirY.set(rt.outDirY.subarray(0, chunk), start);
            outDirZ.set(rt.outDirZ.subarray(0, chunk), start);
            outSunVis.set(rt.outSunVis.subarray(0, chunk), start);
            outSkyLight.set(rt.outSkyLight.subarray(0, chunk), start);
          }
          return;
        }
      } else if (light.kind === 'artificial' && isPlainRecord(light.artificial)) {
        const art = light.artificial;
        const cond = Number.isFinite(art.condition) ? clamp(art.condition, 0, 1) : 0;
        const dayPhase = safeDayFrac(safeTimeS, art.dayLengthS, art.phase);
        const isTrackSun = art.kind === 'track-sun' ? 1 : 0;
        const s32 = specSeedHash32(spec) | 0;
        resolveArtificialParamsCached(
          s32,
          safeTimeS,
          cond,
          repairedMask,
          _faultArtParams,
          _faultArtParams,
        );
        const deadMask = _faultArtParams.deadMask | 0;
        const dimMask = _faultArtParams.dimMask | 0;
        const globalFlicker = _faultArtParams.globalFlicker;
        const dimGain = _faultArtParams.dimGain;
        const sNormIn = rt.sNormIn;
        const uIn = rt.uIn;

        if (isTrackSun === 0) {
          const bucketState = compiled.bucketState;
          for (let start = 0; start < n; start += LIGHT_WASM_MAX_BATCH) {
            const chunk = Math.min(LIGHT_WASM_MAX_BATCH, n - start);
            let faultCount = 0;
            for (let j = 0; j < chunk; j++) {
              const sNorm = normSPositiveCirc(safeAbsS[start + j] as number, circ);
              sNormIn[j] = sNorm;
              const b = (sNorm * FAULT_BUCKET_COUNT) | 0;
              const st = bucketState[b] as number;
              if (st !== BUCKET_CLEAN) {
                _faultPack[faultCount++] = (st << 24) | (b << 12) | j;
              }
            }
            rt.exports.evalArtificialBatch(
              chunk,
              deadMask,
              dimMask,
              globalFlicker,
              dimGain,
              0,
              dayPhase,
              radiusM,
            );
            if (faultCount > 0) {
              applyAxisChunkFaults(compiled, sNormIn, rt.outSunVis, rt.outSkyLight, faultCount);
            }
            outSunVis.set(rt.outSunVis.subarray(0, chunk), start);
            outSkyLight.set(rt.outSkyLight.subarray(0, chunk), start);
          }
          outDirX.fill(0, 0, n);
          outDirY.fill(0, 0, n);
          outDirZ.fill(1, 0, n);
          return;
        }

        const sunSNorm = safeFract(dayPhase + 0.5);
        const railDarkCov = evalDeadCoverageAt(compiled, sunSNorm);
        const railScale = railDarkCov > 0 ? 1 - (1 - TRACK_DEAD_RAIL_EMBER) * railDarkCov : 1;
        for (let start = 0; start < n; start += LIGHT_WASM_MAX_BATCH) {
          const chunk = Math.min(LIGHT_WASM_MAX_BATCH, n - start);
          for (let j = 0; j < chunk; j++) {
            const idx = start + j;
            sNormIn[j] = normSPositiveCirc(safeAbsS[idx] as number, circ);
            const ui = safeUArr[idx] as number;
            uIn[j] = Number.isFinite(ui) ? ui : 0;
          }
          rt.exports.evalArtificialBatch(
            chunk,
            deadMask,
            dimMask,
            globalFlicker,
            dimGain,
            1,
            dayPhase,
            radiusM,
          );
          if (railDarkCov > 0) {
            const outVis = rt.outSunVis;
            const outSky = rt.outSkyLight;
            for (let j = 0; j < chunk; j++) {
              outVis[j] = (outVis[j] as number) * railScale;
              const baseSkyAbove = (outSky[j] as number) - NIGHT_SKY_FLOOR;
              outSky[j] =
                baseSkyAbove > 0 ? NIGHT_SKY_FLOOR + baseSkyAbove * railScale : NIGHT_SKY_FLOOR;
            }
          }
          outDirX.set(rt.outDirX.subarray(0, chunk), start);
          outDirY.set(rt.outDirY.subarray(0, chunk), start);
          outDirZ.set(rt.outDirZ.subarray(0, chunk), start);
          outSunVis.set(rt.outSunVis.subarray(0, chunk), start);
          outSkyLight.set(rt.outSkyLight.subarray(0, chunk), start);
        }
        return;
      } else if (light.kind === 'orbital' && isPlainRecord(light.orbit)) {
        const orbit = light.orbit;
        const tiltRad = safeFinite(orbit.tiltRad, 0);
        if (Math.abs(tiltRad) < 1e6) {
          const alpha = safeAlphaRad(spec.star?.angularRadiusRad ?? 0);
          const spinPhaseRad = safeDayFrac(safeTimeS, orbit.dayLengthS, orbit.phase) * TWO_PI;
          const bucketState = compiled.bucketState;
          const sNormIn = rt.sNormIn;
          for (let start = 0; start < n; start += LIGHT_WASM_MAX_BATCH) {
            const chunk = Math.min(LIGHT_WASM_MAX_BATCH, n - start);
            let faultCount = 0;
            for (let j = 0; j < chunk; j++) {
              const sNorm = normSPositiveCirc(safeAbsS[start + j] as number, circ);
              sNormIn[j] = sNorm;
              const b = (sNorm * FAULT_BUCKET_COUNT) | 0;
              const st = bucketState[b] as number;
              if (st !== BUCKET_CLEAN) {
                _faultPack[faultCount++] = (st << 24) | (b << 12) | j;
              }
            }
            rt.exports.evalOrbitalBatch(chunk, alpha, tiltRad, spinPhaseRad);
            if (faultCount > 0) {
              applyAxisChunkFaults(compiled, sNormIn, rt.outSunVis, rt.outSkyLight, faultCount);
            }
            outDirX.set(rt.outDirX.subarray(0, chunk), start);
            outDirY.set(rt.outDirY.subarray(0, chunk), start);
            outDirZ.set(rt.outDirZ.subarray(0, chunk), start);
            outSunVis.set(rt.outSunVis.subarray(0, chunk), start);
            outSkyLight.set(rt.outSkyLight.subarray(0, chunk), start);
          }
          return;
        }
      }
    } catch {
      // Fall through cleanly to pure TypeScript fallback below.
    }
  }

  // Pure TypeScript fallback (covers workerd, test fallback mode, and extreme numeric edge inputs).
  lightAtBatchInto(
    spec,
    safeAbsS,
    safeUArr,
    timeS,
    outDirX,
    outDirY,
    outDirZ,
    outSunVis,
    outSkyLight,
    n,
    repairedMask,
  );

  if (light.kind === 'squares') {
    const bucketState = compiled.bucketState;
    for (let i = 0; i < n; i++) {
      const sNorm = normS(safeAbsS[i] as number, circ);
      const b = (sNorm * FAULT_BUCKET_COUNT) | 0;
      const st = bucketState[b] as number;
      if (st === BUCKET_CLEAN) continue;
      if (st === BUCKET_PERM_DAY) {
        outSunVis[i] = 1;
        outSkyLight[i] = 1;
      } else if (st === BUCKET_PERM_NIGHT) {
        outSunVis[i] = 0;
        outSkyLight[i] = NIGHT_SKY_FLOOR;
      } else {
        _scratchSample.sunVisible = outSunVis[i] as number;
        _scratchSample.skyLight = outSkyLight[i] as number;
        applySquaresBucketToSample(compiled, sNorm, b, st, _scratchSample);
        outSunVis[i] = _scratchSample.sunVisible;
        outSkyLight[i] = _scratchSample.skyLight;
      }
    }
    return;
  }

  if (
    light.kind === 'orbital' ||
    (light.kind === 'artificial' && isPlainRecord(light.artificial))
  ) {
    const isAxisLike = light.kind === 'orbital' || light.artificial.kind === 'axis-line';
    if (isAxisLike) {
      const bucketState = compiled.bucketState;
      const sunScale = compiled.bucketSunScale;
      const skyScale = compiled.bucketSkyScale;
      for (let i = 0; i < n; i++) {
        const sNorm = normS(safeAbsS[i] as number, circ);
        const b = (sNorm * FAULT_BUCKET_COUNT) | 0;
        const st = bucketState[b] as number;
        if (st === BUCKET_CLEAN) continue;
        if (st === BUCKET_DEEP_DEAD) {
          outSunVis[i] = 0;
          outSkyLight[i] = NIGHT_SKY_FLOOR;
        } else if (st === BUCKET_UNIFORM_AXIS) {
          outSunVis[i] = (outSunVis[i] as number) * (sunScale[b] as number);
          const baseSkyAbove = (outSkyLight[i] as number) - NIGHT_SKY_FLOOR;
          if (baseSkyAbove > 0) {
            outSkyLight[i] = NIGHT_SKY_FLOOR + baseSkyAbove * (skyScale[b] as number);
          }
        } else {
          _scratchSample.sunVisible = outSunVis[i] as number;
          _scratchSample.skyLight = outSkyLight[i] as number;
          applyAxisMixedToSample(compiled, sNorm, b, _scratchSample);
          outSunVis[i] = _scratchSample.sunVisible;
          outSkyLight[i] = _scratchSample.skyLight;
        }
      }
      return;
    }

    const art = light.artificial;
    const dayPhase = safeDayFrac(timeS, art.dayLengthS, art.phase);
    const sunSNorm = safeFract(dayPhase + 0.5);
    const railDarkCov = evalDeadCoverageAt(compiled, sunSNorm);
    if (railDarkCov > 0) {
      const railScale = 1 - (1 - TRACK_DEAD_RAIL_EMBER) * railDarkCov;
      for (let i = 0; i < n; i++) {
        outSunVis[i] = (outSunVis[i] as number) * railScale;
        const baseSkyAbove = (outSkyLight[i] as number) - NIGHT_SKY_FLOOR;
        outSkyLight[i] =
          baseSkyAbove > 0 ? NIGHT_SKY_FLOOR + baseSkyAbove * railScale : NIGHT_SKY_FLOOR;
      }
    }
  }
}

/**
 * Packs the 16-float (`LIGHT_BLOCK_FLOATS`) uniform block with optional ring faults/repairs.
 * For Scheme C (`artificial`), active `light-segment` faults are ORed directly into `deadMask`
 * (`out[10]`) and cleared from `dimMask` (`out[11]`), keeping GPU arch rendering in lockstep.
 */
export function lightUniformsWithFaults(
  spec: RingSpec,
  timeS: number,
  out: Float32Array,
  faultState?: CompiledRingFaults | LightFaultOptions | null,
  repairedMask = 0,
): void {
  if (
    !out ||
    typeof out.length !== 'number' ||
    out.length < LIGHT_BLOCK_FLOATS ||
    typeof out.fill !== 'function'
  ) {
    throw new RangeError(
      `out must have length >= ${LIGHT_BLOCK_FLOATS}, got ${out ? out.length : String(out)}`,
    );
  }
  if (!isPlainRecord(spec) || !isPlainRecord(spec.light)) {
    out.fill(0, 0, LIGHT_BLOCK_FLOATS);
    return;
  }
  const light = spec.light;
  switch (light.kind) {
    case 'squares':
      if (!isPlainRecord(light.plates)) {
        out.fill(0, 0, LIGHT_BLOCK_FLOATS);
        return;
      }
      squaresPackUniforms(spec, light.plates, timeS, out);
      return;
    case 'orbital':
      if (!isPlainRecord(light.orbit)) {
        out.fill(0, 0, LIGHT_BLOCK_FLOATS);
        return;
      }
      orbitalPackUniforms(spec, light.orbit, timeS, out);
      return;
    case 'artificial': {
      if (!isPlainRecord(light.artificial)) {
        out.fill(0, 0, LIGHT_BLOCK_FLOATS);
        return;
      }
      artificialPackUniforms(spec, light.artificial, timeS, out, repairedMask);
      const compiled = resolveCompiledRingFaults(spec, faultState);
      if (compiled && compiled.artificialDeadMask !== 0) {
        const extraDead = compiled.artificialDeadMask >>> 0;
        const baseDead = (out[10] ?? 0) >>> 0;
        const baseDim = (out[11] ?? 0) >>> 0;
        out[10] = (baseDead | extraDead) >>> 0;
        out[11] = (baseDim & ~extraDead) >>> 0;
      }
      return;
    }
    default:
      out.fill(0, 0, LIGHT_BLOCK_FLOATS);
      return;
  }
}

/** Structured `@arcward/core` `LightUniformsInput` entry point for fault-aware uniform packing. */
export function packLightUniformsWithFaults(
  input: LightUniformsInput,
  out: Float32Array,
  repairedMask = 0,
): void {
  lightUniformsWithFaults(input.spec, input.timeS, out, input, repairedMask);
}
