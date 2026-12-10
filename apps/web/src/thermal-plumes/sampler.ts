// Queries @arcward/sim's deterministic thermal field columns around the player view
// (`?flags=thermal-plumes`, Refs #331, #736). Zero GPU or DOM dependencies.
import { type Feature, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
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
    typeof pos === 'object' &&
    !Array.isArray(pos) &&
    Object.hasOwn(pos, 'ts0') &&
    Object.hasOwn(pos, 's') &&
    Object.hasOwn(pos, 'u') &&
    Object.hasOwn(pos, 'h') &&
    typeof pos.ts0 === 'number' &&
    typeof pos.s === 'number' &&
    typeof pos.u === 'number' &&
    typeof pos.h === 'number' &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

function mulModFinite(a: number, b: number, mod: number): number {
  const m = Math.abs(mod);
  if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(m) || m <= 0) return 0;
  const sign = a < 0 !== b < 0 ? -1 : 1;
  const x = Math.abs(a) % m;
  const y = Math.abs(b) % m;
  if (x === 0 || y === 0) return 0;
  if (x * y < 9e15) {
    const r = (x * y) % m;
    return r === 0 ? 0 : sign * r;
  }
  let intPart = Math.floor(x);
  const fracPart = x - intPart;
  let acc = (fracPart * y) % m;
  let add = y;
  while (intPart > 0) {
    if (intPart % 2 === 1) {
      acc = (acc + add) % m;
    }
    add = (add + add) % m;
    intPart = Math.floor(intPart / 2);
  }
  return acc === 0 ? 0 : sign * acc;
}

/**
 * Overflow-safe shortest signed displacement along the ring circumference `(-circM/2, circM/2]`.
 * Remains finite even at extreme tile indices (`ts0 = 1e305`) where raw `ts0 * TILE_BASE_M`
 * overflows to `Infinity`/`NaN`.
 */
export function safeThermalPlumeDeltaS(from: RingPos, to: RingPos, circM: number): number {
  if (!Number.isFinite(circM) || circM <= 0) return 0;
  if (!isFinitePos(from) || !isFinitePos(to)) return 0;
  const dTs = to.ts0 - from.ts0;
  const dS = to.s - from.s;
  let rem: number;
  if (
    Number.isFinite(dTs) &&
    Number.isFinite(dS) &&
    Math.abs(dTs) <= 1e10 &&
    Math.abs(dS) <= 1e12
  ) {
    rem = (dTs * TILE_BASE_M + dS) % circM;
  } else {
    const tileMod = ((TILE_BASE_M % circM) + circM) % circM;
    const fromTs = mulModFinite(from.ts0 % circM, tileMod, circM);
    const toTs = mulModFinite(to.ts0 % circM, tileMod, circM);
    const fromS = from.s % circM;
    const toS = to.s % circM;
    rem = (toTs - fromTs + (toS - fromS)) % circM;
  }
  const half = circM * 0.5;
  if (rem > half) rem -= circM;
  if (rem <= -half) rem += circM;
  return rem === 0 ? 0 : rem;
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
  if (!spec || typeof spec !== 'object' || Array.isArray(spec) || !isFinitePos(viewPos)) {
    return EMPTY_SAMPLE;
  }
  const airDensity = Number.isFinite(spec.atmosphere?.density) ? spec.atmosphere.density : 0;
  if (airDensity <= 0.005) return EMPTY_SAMPLE;
  const C = spec.circumferenceM;
  if (!Number.isFinite(C) || C <= 0) return EMPTY_SAMPLE;

  const radius =
    Number.isFinite(queryRadiusM) && queryRadiusM > 0
      ? queryRadiusM
      : THERMAL_PLUMES_QUERY_RADIUS_M;

  const scratch = Array.isArray(colScratch) ? colScratch : [];
  try {
    collectThermalColumns(
      spec,
      featuresOverride !== undefined ? null : ctx,
      viewPos,
      radius,
      scratch,
      DEFAULT_THERMAL_TUNING,
      featuresOverride,
    );
  } catch {
    return EMPTY_SAMPLE;
  }

  if (scratch.length === 0) return EMPTY_SAMPLE;

  const ranked: Array<{
    readonly col: ThermalColumn;
    readonly distM: number;
    readonly liftMps: number;
  }> = [];

  for (let i = 0; i < scratch.length; i++) {
    const col = scratch[i];
    if (!col || !isFinitePos(col.pos)) continue;
    const ds = safeThermalPlumeDeltaS(viewPos, col.pos, C);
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
