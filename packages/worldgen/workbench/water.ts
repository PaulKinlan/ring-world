// Pure sampler and hydrology finder backing `packages/worldgen/workbench/water.html`
// (Watershed, River Channels, Inland Lakes, Flow Velocities & Coastal Depth Explorer).
import {
  floorMod,
  type RingSpec,
  TILE_BASE_M,
  WATER_KIND_IDS,
  type WaterKind,
} from '@arcward/core';
import { dhypot } from '@arcward/detmath';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import {
  baseHeightAt,
  createWater,
  heightAt,
  type RingContext,
  ringContext,
} from '../src/index.ts';

export { WATER_KIND_IDS };

export const WATER_WORKBENCH_CLASSES = ['small', 'tuned', 'orbital', 'bishop', 'great'] as const;
export type WaterWorkbenchClass = (typeof WATER_WORKBENCH_CLASSES)[number];

export const WATER_WORKBENCH_KINDS = [
  'none',
  'sea',
  'lake',
  'river',
  'stream',
  'groundwater',
] as const satisfies readonly WaterKind[];

export interface WaterRegionSample {
  readonly spec: RingSpec;
  readonly ctx: RingContext;
  readonly sMinM: number;
  readonly sMaxM: number;
  readonly uMinM: number;
  readonly uMaxM: number;
  readonly gridSize: number;
  readonly kindIds: Uint8Array;
  readonly heightsM: Float32Array;
  readonly surfacesM: Float32Array;
  readonly depthsM: Float32Array;
  readonly flowS: Float32Array;
  readonly flowU: Float32Array;
  readonly countsByKind: Readonly<Record<WaterKind, number>>;
  readonly minHeightM: number;
  readonly maxHeightM: number;
  readonly maxDepthM: number;
  readonly maxFlowSpeedMps: number;
}

export interface WaterOverviewStrip {
  readonly cols: number;
  readonly rows: number;
  readonly seaLevelM: number;
  readonly heightsM: Float32Array;
  readonly wetRatio: number;
}

const DEFAULT_CLASS: WaterWorkbenchClass = 'small';

export function resolveWaterRingSpec(
  ringName: string,
  ringClass: WaterWorkbenchClass,
): { readonly spec: RingSpec; readonly ctx: RingContext } {
  const safeName = ringName.trim() || 'pale-span';
  const preset = presets[ringClass] ?? presets[DEFAULT_CLASS];
  const spec = ringSpecFromName(safeName, preset).spec;
  return { spec, ctx: ringContext(spec) };
}

/** Evaluates a coarse elevation + sea strip across the full ring for click-to-jump navigation. */
export function sampleWaterOverviewStrip(
  ctx: RingContext,
  cols = 180,
  rows = 24,
): WaterOverviewStrip {
  const safeCols = Math.max(16, Math.min(360, Math.round(cols)));
  const safeRows = Math.max(6, Math.min(48, Math.round(rows)));
  const spec = ctx.spec;
  const heightsM = new Float32Array(safeCols * safeRows);
  const sea = ctx.waterLevelM;
  let seaCount = 0;

  for (let r = 0; r < safeRows; r++) {
    const u = ((r + 0.5) / safeRows - 0.5) * 2 * ctx.halfWidthM;
    for (let c = 0; c < safeCols; c++) {
      const sAbs = ((c + 0.5) / safeCols) * spec.circumferenceM;
      const ts0 = Math.floor(sAbs / TILE_BASE_M);
      const h = baseHeightAt(ctx, ts0, sAbs - ts0 * TILE_BASE_M, u);
      heightsM[r * safeCols + c] = h;
      if (h <= sea) seaCount++;
    }
  }
  return {
    cols: safeCols,
    rows: safeRows,
    seaLevelM: sea,
    heightsM,
    wetRatio: seaCount / (safeCols * safeRows),
  };
}

/**
 * Evaluates exact carved ground height (`heightAt`) and `createWater(ctx).waterAt` across a
 * local window, recording depths, water kinds, and `(flowS, flowU)` stream velocities.
 */
export function sampleWaterRegion(
  ctx: RingContext,
  opts: {
    readonly centerS_m: number;
    readonly centerU_m?: number;
    readonly spanM?: number;
    readonly gridSize?: number;
  },
): WaterRegionSample {
  const spec = ctx.spec;
  const water = createWater(ctx);
  const spanM = Math.max(256, Math.min(ctx.halfWidthM * 2, Math.round(opts.spanM ?? 8192)));
  const gridSize = Math.max(16, Math.min(120, Math.round(opts.gridSize ?? 64)));
  const safeCenterS = Number.isFinite(opts.centerS_m)
    ? floorMod(opts.centerS_m, spec.circumferenceM)
    : 0;
  const maxU = Math.max(spanM * 0.5, ctx.halfWidthM);
  const clampedCenterU = Number.isFinite(opts.centerU_m)
    ? Math.max(-maxU + spanM * 0.5, Math.min(maxU - spanM * 0.5, opts.centerU_m as number))
    : 0;

  const sMinM = safeCenterS - spanM * 0.5;
  const sMaxM = safeCenterS + spanM * 0.5;
  const uMinM = clampedCenterU - spanM * 0.5;
  const uMaxM = clampedCenterU + spanM * 0.5;
  const total = gridSize * gridSize;

  const kindIds = new Uint8Array(total);
  const heightsM = new Float32Array(total);
  const surfacesM = new Float32Array(total);
  const depthsM = new Float32Array(total);
  const flowS = new Float32Array(total);
  const flowU = new Float32Array(total);
  const countsByKind: Record<WaterKind, number> = {
    none: 0,
    sea: 0,
    lake: 0,
    river: 0,
    stream: 0,
    groundwater: 0,
  };

  let minHeightM = Number.POSITIVE_INFINITY;
  let maxHeightM = Number.NEGATIVE_INFINITY;
  let maxDepthM = 0;
  let maxFlowSpeedMps = 0;
  const step = spanM / gridSize;

  for (let gy = 0; gy < gridSize; gy++) {
    const u = uMinM + (gy + 0.5) * step;
    const row = gy * gridSize;
    for (let gx = 0; gx < gridSize; gx++) {
      const idx = row + gx;
      const sAbs = floorMod(sMinM + (gx + 0.5) * step, spec.circumferenceM);
      const ts0 = Math.floor(sAbs / TILE_BASE_M);
      const locS = sAbs - ts0 * TILE_BASE_M;
      const h = heightAt(ctx, ts0, locS, u);
      const w = water.waterAt(ts0, locS, u);

      heightsM[idx] = h;
      if (h < minHeightM) minHeightM = h;
      if (h > maxHeightM) maxHeightM = h;

      kindIds[idx] = WATER_KIND_IDS[w.kind];
      countsByKind[w.kind] += 1;
      surfacesM[idx] = w.surfaceM;
      depthsM[idx] = w.depthM;
      flowS[idx] = w.flowS;
      flowU[idx] = w.flowU;
      if (w.depthM > maxDepthM) maxDepthM = w.depthM;
      const spd = dhypot(w.flowS, w.flowU);
      if (spd > maxFlowSpeedMps) maxFlowSpeedMps = spd;
    }
  }

  return {
    spec,
    ctx,
    sMinM,
    sMaxM,
    uMinM,
    uMaxM,
    gridSize,
    kindIds,
    heightsM,
    surfacesM,
    depthsM,
    flowS,
    flowU,
    countsByKind,
    minHeightM: Number.isFinite(minHeightM) ? minHeightM : 0,
    maxHeightM: Number.isFinite(maxHeightM) ? maxHeightM : 0,
    maxDepthM,
    maxFlowSpeedMps,
  };
}

/** Finds a deterministic ring coordinate showcasing rivers, lakes, or coastal water. */
export function findWetHydrologySpot(
  ctx: RingContext,
  target: 'river-lake' | 'coast' = 'river-lake',
): { readonly centerS_m: number; readonly centerU_m: number; readonly kind: WaterKind } {
  const spec = ctx.spec;
  const water = createWater(ctx);
  const slicesS = 48;
  const slicesU = 9;
  const stepS = spec.circumferenceM / slicesS;

  let seaFallback: { centerS_m: number; centerU_m: number; kind: WaterKind } | null = null;
  for (let i = 0; i < slicesS; i++) {
    const sAbs = (i + 0.5) * stepS;
    const ts0 = Math.floor(sAbs / TILE_BASE_M);
    const locS = sAbs - ts0 * TILE_BASE_M;
    for (let j = 0; j < slicesU; j++) {
      const u = ((j + 0.5) / slicesU - 0.5) * 1.6 * ctx.halfWidthM;
      const sample = water.waterAt(ts0, locS, u);
      if (sample.kind === 'river' || sample.kind === 'stream' || sample.kind === 'lake') {
        if (target === 'river-lake') {
          return { centerS_m: sAbs, centerU_m: u, kind: sample.kind };
        }
      }
      if (sample.kind === 'sea' && !seaFallback) {
        seaFallback = { centerS_m: sAbs, centerU_m: u, kind: 'sea' };
        if (target === 'coast') {
          return seaFallback;
        }
      }
    }
  }
  return seaFallback ?? { centerS_m: 0, centerU_m: 0, kind: 'none' };
}
