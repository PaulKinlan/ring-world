// Queries @arcward/sim's deterministic thermal field columns around the player view
// (`?flags=thermal-plumes`, Refs #331, #736). Zero GPU or DOM dependencies.
import { deltaPosS, type Feature, type RingPos, type RingSpec } from '@arcward/core';
import {
  collectThermalColumns,
  DEFAULT_THERMAL_TUNING,
  type ThermalColumn,
  type ThermalColumnKind,
} from '@arcward/sim';
import type { RingContext } from '@arcward/worldgen';
import type { ThermalPlumeRenderInput } from './render-bridge.ts';

export const THERMAL_PLUMES_QUERY_RADIUS_M = 3500;
export const THERMAL_PLUMES_MAX_STREAM_COUNT = 12;

export interface SampledThermalPlumes {
  readonly plumes: readonly ThermalPlumeRenderInput[];
  readonly nearestDistM: number | null;
  readonly nearestKind: ThermalColumnKind | null;
  readonly nearestLiftMps: number;
  readonly insideLiftMps: number;
  readonly insideId: string | null;
}

const EMPTY_SAMPLE: SampledThermalPlumes = {
  plumes: [],
  nearestDistM: null,
  nearestKind: null,
  nearestLiftMps: 0,
  insideLiftMps: 0,
  insideId: null,
};

function isFinitePos(pos: RingPos | null | undefined): pos is RingPos {
  return (
    !!pos &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

/**
 * Collects active thermal updraft columns around `viewPos` using `@arcward/sim`
 * `collectThermalColumns`, sorts nearest first, caps at `THERMAL_PLUMES_MAX_STREAM_COUNT`,
 * and reports whether the view is inside a column's updraft core.
 */
export function sampleNearbyThermalPlumes(
  spec: RingSpec | null | undefined,
  ctx: RingContext | null,
  viewPos: RingPos | null | undefined,
  queryRadiusM = THERMAL_PLUMES_QUERY_RADIUS_M,
  featuresOverride?: readonly Feature[] | null,
  colScratch: ThermalColumn[] = [],
): SampledThermalPlumes {
  if (!spec || !isFinitePos(viewPos)) return EMPTY_SAMPLE;
  const airDensity = Number.isFinite(spec.atmosphere?.density) ? spec.atmosphere.density : 0;
  if (airDensity <= 0.005) return EMPTY_SAMPLE;
  const C = spec.circumferenceM;
  if (!Number.isFinite(C) || C <= 0) return EMPTY_SAMPLE;

  const radius =
    Number.isFinite(queryRadiusM) && queryRadiusM > 0
      ? queryRadiusM
      : THERMAL_PLUMES_QUERY_RADIUS_M;

  collectThermalColumns(
    spec,
    featuresOverride !== undefined ? null : ctx,
    viewPos,
    radius,
    colScratch,
    DEFAULT_THERMAL_TUNING,
    featuresOverride,
  );

  if (colScratch.length === 0) return EMPTY_SAMPLE;

  const ranked: Array<{
    readonly col: ThermalColumn;
    readonly distM: number;
    readonly liftMps: number;
  }> = [];

  for (let i = 0; i < colScratch.length; i++) {
    const col = colScratch[i];
    if (!col || !isFinitePos(col.pos)) continue;
    const ds = deltaPosS(viewPos, col.pos, C);
    const du = col.pos.u - viewPos.u;
    if (!Number.isFinite(ds) || !Number.isFinite(du)) continue;
    const distM = Math.hypot(ds, du);
    if (!Number.isFinite(distM) || distM > radius) continue;
    const effectiveLift =
      (Number.isFinite(col.peakLiftMps) ? Math.max(0, col.peakLiftMps) : 0) *
      (Number.isFinite(col.conditionScale) ? Math.max(0, col.conditionScale) : 1);
    if (effectiveLift <= 0.05) continue;
    ranked.push({ col, distM, liftMps: effectiveLift });
  }

  if (ranked.length === 0) return EMPTY_SAMPLE;

  ranked.sort((a, b) => a.distM - b.distM);

  const count = Math.min(ranked.length, THERMAL_PLUMES_MAX_STREAM_COUNT);
  const plumes: ThermalPlumeRenderInput[] = [];
  let insideId: string | null = null;
  let insideLiftMps = 0;

  for (let i = 0; i < count; i++) {
    const item = ranked[i];
    if (!item) continue;
    const c = item.col;
    plumes.push({
      pos: c.pos,
      radiusM: c.radiusM,
      heightM: c.heightM,
      peakLiftMps: item.liftMps,
      kind: c.kind,
    });
    const relH = viewPos.h - c.pos.h;
    if (
      item.distM <= c.radiusM &&
      relH >= -4 &&
      relH <= c.heightM &&
      item.liftMps > insideLiftMps
    ) {
      insideLiftMps = item.liftMps;
      insideId = c.id;
    }
  }

  const nearest = ranked[0];
  return {
    plumes,
    nearestDistM: nearest ? Math.round(nearest.distM) : null,
    nearestKind: nearest ? nearest.col.kind : null,
    nearestLiftMps: nearest ? Math.round(nearest.liftMps * 10) / 10 : 0,
    insideLiftMps: Math.round(insideLiftMps * 10) / 10,
    insideId,
  };
}
