// Pure pass-wiring and GPU-budget helpers shared by `startRenderWorker` (`packages/render/src/worker.ts`).
import {
  FRAME_BUDGET_MS,
  type Quality,
  type QualityPreset,
  type RenderPass,
  type RingSpec,
} from '@arcward/core';
import type { FramePacingController } from './pacing.ts';

/**
 * Connects `HeroLandmarksPass` to `TerrainPass.sampleResidentHeight` when both are mounted in
 * the same renderer pass list, preserving `syntheticHeightAt` for isolated unit/workbench runs
 * that lack a `TerrainPass` (#3153).
 */
export function wireTerrainGroundSamplers(passes: readonly RenderPass[]): boolean {
  if (!Array.isArray(passes)) return false;
  type TerrainSource = {
    sampleResidentHeight(ts0: number, sOffsetM: number, uM: number): number | null;
  };
  type LandmarkTarget = {
    setGroundSampler(
      sampler:
        | ((ring: RingSpec, ts0: number, sOffsetM: number, uM: number) => number | null)
        | null,
    ): void;
  };
  let terrain: TerrainSource | null = null;
  let heroLandmarks: LandmarkTarget | null = null;

  for (let i = 0; i < passes.length; i++) {
    const pass = passes[i];
    if (!pass) continue;
    if (
      pass.name === 'terrain' &&
      typeof (pass as { sampleResidentHeight?: unknown }).sampleResidentHeight === 'function'
    ) {
      terrain = pass as TerrainSource;
    } else if (
      pass.name === 'hero-landmarks' &&
      typeof (pass as { setGroundSampler?: unknown }).setGroundSampler === 'function'
    ) {
      heroLandmarks = pass as LandmarkTarget;
    }
  }

  if (terrain && heroLandmarks) {
    const source = terrain;
    try {
      heroLandmarks.setGroundSampler((_ring, ts0, sOffsetM, uM) => {
        const height = source.sampleResidentHeight(ts0, sOffsetM, uM);
        return Number.isFinite(height) ? height : null;
      });
      return true;
    } catch {
      // Ignore faulty pass hooks during pass wiring.
    }
  }
  return false;
}

/**
 * Connects `ResolvePass.setOnTierHeavy` so persistent floor overload (`render.tier-heavy`)
 * flushes telemetry over the worker's `obs` port immediately instead of waiting up to 1 s (#4573).
 */
export function wireResolveTierTelemetry(passes: readonly RenderPass[], onHeavy: () => void): void {
  if (!Array.isArray(passes) || typeof onHeavy !== 'function') return;
  for (let i = 0; i < passes.length; i++) {
    const pass = passes[i];
    if (pass?.name !== 'resolve') continue;
    const target = pass as { setOnTierHeavy?: unknown };
    if (typeof target.setOnTierHeavy !== 'function') continue;
    try {
      (target as { setOnTierHeavy(cb: (() => void) | null): void }).setOnTierHeavy(() => {
        try {
          onHeavy();
        } catch {
          // Isolate telemetry flush failures from the frame loop.
        }
      });
    } catch {
      // Ignore faulty pass hooks during pass wiring.
    }
  }
}

/** Base 60 fps GPU budget for the given quality setting (`12 ms` hero/high/ultra, `10 ms` medium, `8 ms` low). */
export function baseGpuBudgetForQuality(quality: Quality, preset?: QualityPreset): number {
  if (preset === 'low') return FRAME_BUDGET_MS.gpu;
  if (preset === 'medium') return (FRAME_BUDGET_MS.gpu + FRAME_BUDGET_MS.gpuHero) * 0.5;
  if (preset === 'high' || preset === 'ultra') return FRAME_BUDGET_MS.gpuHero;
  return quality === 'high' ? FRAME_BUDGET_MS.gpuHero : FRAME_BUDGET_MS.gpu;
}

export interface ResolvePacingTarget {
  setGpuBudgetMs(budgetMs: number | null, targetFps?: number): void;
  setOnGpuSample(cb: ((gpuMs: number) => void) | null): void;
}

/**
 * Connects `ResolvePass` GPU timestamp samples and dynamic-resolution budget updates to the
 * worker's `FramePacingController` (#4574).
 */
export function wireResolvePacing(
  passes: readonly RenderPass[],
  pacing: FramePacingController,
): ResolvePacingTarget | null {
  if (!Array.isArray(passes) || !pacing) return null;
  let wired: ResolvePacingTarget | null = null;
  for (let i = 0; i < passes.length; i++) {
    const pass = passes[i];
    if (pass?.name !== 'resolve') continue;
    const candidate = pass as Partial<ResolvePacingTarget>;
    if (
      typeof candidate.setOnGpuSample !== 'function' ||
      typeof candidate.setGpuBudgetMs !== 'function'
    ) {
      continue;
    }
    try {
      candidate.setOnGpuSample((gpuMs) => {
        pacing.recordGpuSample(gpuMs);
      });
      candidate.setGpuBudgetMs(pacing.gpuBudgetMs(), pacing.targetFps());
      wired = candidate as ResolvePacingTarget;
    } catch {
      // Ignore faulty pass hooks during pass wiring.
    }
  }
  return wired;
}
