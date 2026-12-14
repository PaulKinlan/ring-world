// SoA batch lighting evaluation across @arcward/light with zero per-point WASM transitions (#1599).
import type { LightSample, RingSpec } from '@arcward/core';
import { clamp, floorMod } from '@arcward/detmath';
import { artificialLightIntoTs } from '../artificial/artificial.ts';
import { specSeedHash32 } from '../artificial/state.ts';
import { TWO_PI } from '../constants.ts';
import { orbitalLightIntoTs } from '../orbital.ts';
import { isPlainRecord, safeAlphaRad, safeDayFrac, safeFinite, safeRadiusM } from '../sanitize.ts';
import { squaresLightIntoTs } from '../squares.ts';
import {
  type ArtificialBatchParams,
  getLightWasmRuntime,
  LIGHT_WASM_MAX_BATCH,
  resolveArtificialParamsCached,
  type SquaresBatchParams,
  squaresParamsFast,
} from './runtime.ts';

const _batchSquaresParams: SquaresBatchParams = {
  alpha: 0,
  radiusM: 1,
  pOverR: 0,
  halfLen: 0,
  count: 1,
  slotAngle: TWO_PI,
  slotPhase0: 0,
};

const _batchArtParams: ArtificialBatchParams = {
  deadMask: 0,
  dimMask: 0,
  globalFlicker: 1,
  dimGain: 1,
};

function normS(absS: number, circumferenceM: number): number {
  if (!Number.isFinite(absS) || !Number.isFinite(circumferenceM) || !(circumferenceM > 0)) {
    return 0;
  }
  const f = floorMod(absS, circumferenceM) / circumferenceM;
  return f >= 1 || f < 0 ? 0 : f;
}

const _fallbackSample: LightSample = { sunDirLocal: [0, 0, 1], sunVisible: 1, skyLight: 1 };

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

/**
 * Evaluates a SoA batch of `count` ring surface positions `(absS[i], u[i])` at `timeS` across all
 * three lighting schemes, hoisting ring/time invariants outside the WASM loop and falling back
 * transparently to pure TypeScript when Wasm compilation is unavailable.
 */
export function lightAtBatchInto(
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
  repairedMask = 0,
): void {
  if (!Number.isFinite(count) || count <= 0) return;
  if (!Number.isInteger(count) || !Number.isSafeInteger(count)) {
    throw new RangeError(
      `lightAtBatchInto: count must be a safe non-negative integer, got ${count}`,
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
      `lightAtBatchInto: all input/output buffers must be Float64Arrays with length >= ${n}`,
    );
  }

  const light = isPlainRecord(spec) && isPlainRecord(spec.light) ? spec.light : null;
  if (!light) {
    outDirX.fill(0, 0, n);
    outDirY.fill(0, 0, n);
    outDirZ.fill(1, 0, n);
    outSunVis.fill(1, 0, n);
    outSkyLight.fill(1, 0, n);
    return;
  }

  const usesU = light.kind !== 'orbital';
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
  const circ = spec.circumferenceM;

  let canWasm = rt !== null && (light.kind !== 'artificial' || Math.abs(safeTimeS) <= 1e9);
  if (canWasm && usesU) {
    for (let i = 0; i < n; i++) {
      const ui = safeFinite(safeUArr[i] as number, 0);
      if (Math.abs(ui / radiusM) > 1e100) {
        canWasm = false;
        break;
      }
    }
  }

  if (canWasm && rt) {
    try {
      if (light.kind === 'squares' && isPlainRecord(light.plates)) {
        const params = squaresParamsFast(spec, safeTimeS, _batchSquaresParams);
        if (params) {
          for (let start = 0; start < n; start += LIGHT_WASM_MAX_BATCH) {
            const chunk = Math.min(LIGHT_WASM_MAX_BATCH, n - start);
            for (let j = 0; j < chunk; j++) {
              const idx = start + j;
              rt.sNormIn[j] = normS(safeAbsS[idx] as number, circ);
              rt.uIn[j] = safeFinite(safeUArr[idx] as number, 0);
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
            outDirX.set(rt.outDirX.subarray(0, chunk), start);
            outDirY.set(rt.outDirY.subarray(0, chunk), start);
            outDirZ.set(rt.outDirZ.subarray(0, chunk), start);
            outSunVis.set(rt.outSunVis.subarray(0, chunk), start);
            outSkyLight.set(rt.outSkyLight.subarray(0, chunk), start);
          }
          return;
        }
      } else if (light.kind === 'orbital' && isPlainRecord(light.orbit)) {
        const orbit = light.orbit;
        const tiltRad = safeFinite(orbit.tiltRad, 0);
        if (Math.abs(tiltRad) < 1e6) {
          const alpha = safeAlphaRad(spec.star?.angularRadiusRad ?? 0);
          const spinPhaseRad = safeDayFrac(safeTimeS, orbit.dayLengthS, orbit.phase) * TWO_PI;
          for (let start = 0; start < n; start += LIGHT_WASM_MAX_BATCH) {
            const chunk = Math.min(LIGHT_WASM_MAX_BATCH, n - start);
            for (let j = 0; j < chunk; j++) {
              rt.sNormIn[j] = normS(safeAbsS[start + j] as number, circ);
            }
            rt.exports.evalOrbitalBatch(chunk, alpha, tiltRad, spinPhaseRad);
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
          _batchArtParams,
          _batchArtParams,
        );
        const deadMask = _batchArtParams.deadMask | 0;
        const dimMask = _batchArtParams.dimMask | 0;
        const globalFlicker = _batchArtParams.globalFlicker;
        const dimGain = _batchArtParams.dimGain;
        for (let start = 0; start < n; start += LIGHT_WASM_MAX_BATCH) {
          const chunk = Math.min(LIGHT_WASM_MAX_BATCH, n - start);
          for (let j = 0; j < chunk; j++) {
            const idx = start + j;
            rt.sNormIn[j] = normS(safeAbsS[idx] as number, circ);
            rt.uIn[j] = safeFinite(safeUArr[idx] as number, 0);
          }
          rt.exports.evalArtificialBatch(
            chunk,
            deadMask,
            dimMask,
            globalFlicker,
            dimGain,
            isTrackSun,
            dayPhase,
            radiusM,
          );
          outDirX.set(rt.outDirX.subarray(0, chunk), start);
          outDirY.set(rt.outDirY.subarray(0, chunk), start);
          outDirZ.set(rt.outDirZ.subarray(0, chunk), start);
          outSunVis.set(rt.outSunVis.subarray(0, chunk), start);
          outSkyLight.set(rt.outSkyLight.subarray(0, chunk), start);
        }
        return;
      }
    } catch {
      // Fall through cleanly to pure TypeScript evaluation on any WASM trap.
    }
  }

  // Pure TypeScript fallback (covers workerd + any extreme numerical edge inputs).
  for (let i = 0; i < n; i++) {
    const sn = normS(safeAbsS[i] as number, circ);
    const ui = safeUArr[i] as number;
    if (light.kind === 'squares' && isPlainRecord(light.plates)) {
      squaresLightIntoTs(spec, light.plates, sn, ui, timeS, _fallbackSample);
    } else if (light.kind === 'orbital' && isPlainRecord(light.orbit)) {
      orbitalLightIntoTs(spec, light.orbit, sn, timeS, _fallbackSample);
    } else if (light.kind === 'artificial' && isPlainRecord(light.artificial)) {
      artificialLightIntoTs(spec, light.artificial, sn, ui, timeS, _fallbackSample, repairedMask);
    } else {
      _fallbackSample.sunDirLocal[0] = 0;
      _fallbackSample.sunDirLocal[1] = 0;
      _fallbackSample.sunDirLocal[2] = 1;
      _fallbackSample.sunVisible = 1;
      _fallbackSample.skyLight = 1;
    }
    outDirX[i] = _fallbackSample.sunDirLocal[0];
    outDirY[i] = _fallbackSample.sunDirLocal[1];
    outDirZ[i] = _fallbackSample.sunDirLocal[2];
    outSunVis[i] = _fallbackSample.sunVisible;
    outSkyLight[i] = _fallbackSample.skyLight;
  }
}
