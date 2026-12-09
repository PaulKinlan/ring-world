// SoA batch lighting evaluation across @arcward/light with zero per-point WASM transitions (#1599).
import type { LightSample, RingSpec } from '@arcward/core';
import { clamp, floorMod } from '@arcward/detmath';
import { artificialLightIntoTs, seedHash32 } from '../artificial/artificial.ts';
import { TWO_PI } from '../constants.ts';
import { orbitalLightIntoTs } from '../orbital.ts';
import { safeAlphaRad, safeDayFrac, safeFinite, safeRadiusM } from '../sanitize.ts';
import { squaresLightIntoTs } from '../squares.ts';
import { getLightWasmRuntime, LIGHT_WASM_MAX_BATCH, squaresParams } from './runtime.ts';

function normS(absS: number, circumferenceM: number): number {
  if (!Number.isFinite(absS) || !Number.isFinite(circumferenceM) || !(circumferenceM > 0)) {
    return 0;
  }
  const f = floorMod(absS, circumferenceM) / circumferenceM;
  return f >= 1 || f < 0 ? 0 : f;
}

const _fallbackSample: LightSample = { sunDirLocal: [0, 0, 1], sunVisible: 1, skyLight: 1 };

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
  const n = Math.max(0, count | 0);
  if (n === 0) return;

  const rt = getLightWasmRuntime();
  const radiusM = safeRadiusM(spec.radiusM);
  const safeTimeS = Number.isFinite(timeS) ? timeS : 0;
  const circ = spec.circumferenceM;

  let canWasm = rt !== null && Math.abs(safeTimeS) <= 1e9;
  if (canWasm) {
    for (let i = 0; i < n; i++) {
      const ui = safeFinite(uArr[i] as number, 0);
      if (Math.abs(ui / radiusM) > 1e100) {
        canWasm = false;
        break;
      }
    }
  }

  if (canWasm && rt) {
    if (spec.light.kind === 'squares') {
      const params = squaresParams(spec, safeTimeS);
      if (params) {
        for (let start = 0; start < n; start += LIGHT_WASM_MAX_BATCH) {
          const chunk = Math.min(LIGHT_WASM_MAX_BATCH, n - start);
          for (let j = 0; j < chunk; j++) {
            const idx = start + j;
            rt.sNormIn[j] = normS(absSArr[idx] as number, circ);
            rt.uIn[j] = safeFinite(uArr[idx] as number, 0);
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
    } else if (spec.light.kind === 'orbital') {
      const orbit = spec.light.orbit;
      const tiltRad = safeFinite(orbit.tiltRad, 0);
      if (Math.abs(tiltRad) < 1e6) {
        const alpha = safeAlphaRad(spec.star.angularRadiusRad);
        const spinPhaseRad = safeDayFrac(safeTimeS, orbit.dayLengthS, orbit.phase) * TWO_PI;
        for (let start = 0; start < n; start += LIGHT_WASM_MAX_BATCH) {
          const chunk = Math.min(LIGHT_WASM_MAX_BATCH, n - start);
          for (let j = 0; j < chunk; j++) {
            rt.sNormIn[j] = normS(absSArr[start + j] as number, circ);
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
    } else {
      const art = spec.light.artificial;
      const cond = Number.isFinite(art.condition) ? clamp(art.condition, 0, 1) : 0;
      const dayPhase = safeDayFrac(safeTimeS, art.dayLengthS, art.phase);
      const isTrackSun = art.kind === 'track-sun' ? 1 : 0;
      const s32 = seedHash32(spec.seed) | 0;
      for (let start = 0; start < n; start += LIGHT_WASM_MAX_BATCH) {
        const chunk = Math.min(LIGHT_WASM_MAX_BATCH, n - start);
        for (let j = 0; j < chunk; j++) {
          const idx = start + j;
          rt.sNormIn[j] = normS(absSArr[idx] as number, circ);
          rt.uIn[j] = safeFinite(uArr[idx] as number, 0);
        }
        rt.exports.evalArtificialBatch(
          chunk,
          s32,
          cond,
          repairedMask | 0,
          isTrackSun,
          dayPhase,
          safeTimeS,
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
  }

  // Pure TypeScript fallback (covers workerd + any extreme numerical edge inputs).
  for (let i = 0; i < n; i++) {
    const sn = normS(absSArr[i] as number, circ);
    const ui = uArr[i] as number;
    if (spec.light.kind === 'squares') {
      squaresLightIntoTs(spec, spec.light.plates, sn, ui, timeS, _fallbackSample);
    } else if (spec.light.kind === 'orbital') {
      orbitalLightIntoTs(spec, spec.light.orbit, sn, timeS, _fallbackSample);
    } else {
      artificialLightIntoTs(
        spec,
        spec.light.artificial,
        sn,
        ui,
        timeS,
        _fallbackSample,
        repairedMask,
      );
    }
    outDirX[i] = _fallbackSample.sunDirLocal[0];
    outDirY[i] = _fallbackSample.sunDirLocal[1];
    outDirZ[i] = _fallbackSample.sunDirLocal[2];
    outSunVis[i] = _fallbackSample.sunVisible;
    outSkyLight[i] = _fallbackSample.skyLight;
  }
}
