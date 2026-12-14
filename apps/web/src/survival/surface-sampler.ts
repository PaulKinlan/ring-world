// Lazy `@arcward/worldgen` terrain & water sampler for live `?flags=survival` sessions (#6087).
import type { RingPos, RingSpec, Water, WaterKind } from '@arcward/core';
import { createWater, heightAt, type RingContext } from '@arcward/worldgen';
import { sharedMainRingContext } from '../shared-ring-context.ts';
import { isFinitePos, safeDeltaS } from './helpers.ts';

const SAMPLE_HYSTERESIS_M = 1.0;

export interface SurvivalSurfaceSample {
  readonly groundH: number;
  readonly waterKind: WaterKind;
  readonly waterSurfaceM: number;
  readonly waterLevelM: number;
}

export type SurvivalSurfaceSampler = (
  spec: RingSpec,
  pos: Readonly<RingPos>,
) => SurvivalSurfaceSample | null;

/**
 * Samples terrain elevation and carved water surface/kind per `(spec, pos)` using the
 * shared main-thread `RingContext` cache, with 1 m spatial hysteresis so 2 Hz polling adds
 * negligible CPU cost and clears cleanly on ring swap.
 */
export function createSurvivalSurfaceSampler(): SurvivalSurfaceSampler {
  let lastSpec: RingSpec | null = null;
  let lastCtx: RingContext | null = null;
  let lastWater: Water | null = null;
  let lastPos: RingPos | null = null;
  let lastSample: SurvivalSurfaceSample | null = null;

  return (spec, pos) => {
    if (!spec || !isFinitePos(pos)) return null;
    if (lastSpec !== spec) {
      lastSpec = spec;
      lastCtx = null;
      lastWater = null;
      lastPos = null;
      lastSample = null;
    }

    const circ = spec.circumferenceM;
    if (
      lastSample &&
      lastPos &&
      Number.isFinite(circ) &&
      circ > 0 &&
      Math.abs(safeDeltaS(lastPos, pos, circ)) < SAMPLE_HYSTERESIS_M &&
      Math.abs(lastPos.u - pos.u) < SAMPLE_HYSTERESIS_M
    ) {
      return lastSample;
    }

    try {
      if (!lastCtx) {
        lastCtx = sharedMainRingContext(spec);
        lastWater = createWater(lastCtx);
      }
      const w = lastWater?.waterAt(pos.ts0, pos.s, pos.u);
      const rawGround = heightAt(lastCtx, pos.ts0, pos.s, pos.u);
      const waterLevelM = Number.isFinite(lastCtx.waterLevelM) ? lastCtx.waterLevelM : 0;
      const groundH = Number.isFinite(rawGround) ? rawGround : waterLevelM;
      const sample: SurvivalSurfaceSample = {
        groundH,
        waterKind: w?.kind ?? 'none',
        waterSurfaceM:
          w && w.kind !== 'none' && Number.isFinite(w.surfaceM) ? w.surfaceM : Number.NaN,
        waterLevelM,
      };
      lastPos = { ...pos };
      lastSample = sample;
      return sample;
    } catch {
      lastPos = null;
      lastSample = null;
      return null;
    }
  };
}
