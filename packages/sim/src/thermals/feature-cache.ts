// Ring-scoped bounded sliding-window cache for worldgen thermal feature lookups (#6090).
import type { Feature, RingPos, RingSpec } from '@arcward/core';
import { featuresNear, type RingContext } from '@arcward/worldgen';
import { isFiniteRingPos } from '../player/capsule.ts';
import { isWithinDist2D, wrapThermalAbsS } from './field.ts';

/**
 * Prefetch window radius (metres) for a single `featuresNear` call.
 * Minimizes walk-cell area (`pi * (860 / 256)^2 ~= 35` walking cells) while covering
 * `featureRadiusM = 490 m` across `860 - 490 = 370 m` of travel (`6` consecutive 64 m steps)
 * so both mean `thermals` cost and per-refresh spikes stay bounded.
 */
const THERMAL_FEATURE_WINDOW_RADIUS_M = 1024;
const MAX_THERMAL_FEATURE_WINDOWS = 16;

interface CachedFeatureWindow {
  origin: RingPos;
  absS: number;
  radiusM: number;
  features: readonly Feature[];
  featureAbsS: Float64Array;
}

/**
 * Bounded per-world ring-scoped window cache storing only thermal-relevant notable features
 * (`peak`, `ridge`, `waterfall`). Cleared automatically on ring changes or explicit resets.
 */
export interface ThermalFeatureCache {
  ring: RingSpec | null;
  circumferenceM: number;
  widthM: number;
  seed: RingSpec['seed'];
  windows: CachedFeatureWindow[];
  scratchOut: Feature[];
}

export function createThermalFeatureCache(): ThermalFeatureCache {
  return {
    ring: null,
    circumferenceM: 0,
    widthM: 0,
    seed: 0n,
    windows: [],
    scratchOut: [],
  };
}

export function clearThermalFeatureCache(cache: ThermalFeatureCache): void {
  cache.ring = null;
  cache.circumferenceM = 0;
  cache.widthM = 0;
  cache.seed = 0n;
  cache.windows.length = 0;
  cache.scratchOut.length = 0;
}

function shortestDeltaAbsS(fromAbsS: number, toAbsS: number, circumferenceM: number): number {
  let d = toAbsS - fromAbsS;
  const halfC = circumferenceM * 0.5;
  if (d > halfC) d -= circumferenceM;
  else if (d < -halfC) d += circumferenceM;
  return d;
}

function normalizedAbsS(pos: Readonly<RingPos>, circumferenceM: number): number {
  const absS = wrapThermalAbsS(pos, circumferenceM);
  if (!Number.isFinite(absS)) return 0;
  return absS >= circumferenceM ? 0 : absS;
}

function isThermalFeatureKind(kind: Feature['kind']): boolean {
  return kind === 'peak' || kind === 'ridge' || kind === 'waterfall';
}

function findCoveringWindow(
  cache: ThermalFeatureCache,
  absPos: number,
  u: number,
  needRadiusM: number,
  circumferenceM: number,
): CachedFeatureWindow | null {
  const wins = cache.windows;
  for (let i = wins.length - 1; i >= 0; i--) {
    const w = wins[i];
    if (!w) continue;
    const slack = w.radiusM - needRadiusM;
    if (slack < 0) continue;
    const ds = shortestDeltaAbsS(w.absS, absPos, circumferenceM);
    const du = u - w.origin.u;
    if (isWithinDist2D(ds, du, slack)) {
      // Promote hit to MRU end.
      if (i !== wins.length - 1) {
        wins.splice(i, 1);
        wins.push(w);
      }
      return w;
    }
  }
  return null;
}

/**
 * Queries thermal-eligible notable features within `featureRadiusM` of `pos` using `cache`,
 * returning a reusable internal array valid until the next query or cache clear.
 */
export function queryCachedThermalFeatures(
  cache: ThermalFeatureCache,
  ring: RingSpec,
  ctx: RingContext,
  pos: Readonly<RingPos>,
  featureRadiusM: number,
): readonly Feature[] | null {
  if (
    !ring ||
    !Number.isFinite(ring.circumferenceM) ||
    ring.circumferenceM <= 0 ||
    !Number.isFinite(ring.widthM) ||
    ring.widthM <= 0 ||
    !isFiniteRingPos(pos) ||
    !Number.isFinite(featureRadiusM) ||
    featureRadiusM <= 0
  ) {
    cache.scratchOut.length = 0;
    return cache.scratchOut;
  }

  if (
    cache.ring !== ring ||
    cache.circumferenceM !== ring.circumferenceM ||
    cache.widthM !== ring.widthM ||
    cache.seed !== ring.seed
  ) {
    cache.windows.length = 0;
    cache.ring = ring;
    cache.circumferenceM = ring.circumferenceM;
    cache.widthM = ring.widthM;
    cache.seed = ring.seed;
  }

  const C = ring.circumferenceM;
  const halfW = ring.widthM * 0.5;
  const out = cache.scratchOut;
  out.length = 0;
  if (pos.u - featureRadiusM > halfW || pos.u + featureRadiusM < -halfW) {
    return out;
  }

  const absPos = normalizedAbsS(pos, C);
  const windowRadiusM = Math.max(
    featureRadiusM,
    Math.min(THERMAL_FEATURE_WINDOW_RADIUS_M, C * 0.45),
  );
  let win = findCoveringWindow(cache, absPos, pos.u, featureRadiusM, C);

  if (!win) {
    let queried: Feature[];
    try {
      const res = featuresNear(ctx, pos, windowRadiusM);
      if (!Array.isArray(res)) return null;
      queried = res;
    } catch {
      return null;
    }

    const thermalFeatures: Feature[] = [];
    for (let i = 0; i < queried.length; i++) {
      const f = queried[i];
      if (!f || !isThermalFeatureKind(f.kind) || !isFiniteRingPos(f.pos)) continue;
      thermalFeatures.push(f);
    }
    const featureAbsS = new Float64Array(thermalFeatures.length);
    for (let i = 0; i < thermalFeatures.length; i++) {
      featureAbsS[i] = normalizedAbsS((thermalFeatures[i] as Feature).pos, C);
    }

    win = {
      origin: { ts0: pos.ts0, s: pos.s, u: pos.u, h: pos.h },
      absS: absPos,
      radiusM: windowRadiusM,
      features: thermalFeatures,
      featureAbsS,
    };
    if (cache.windows.length >= MAX_THERMAL_FEATURE_WINDOWS) {
      cache.windows.shift();
    }
    cache.windows.push(win);
  }

  const rSq = featureRadiusM * featureRadiusM;
  const wf = win.features;
  const wAbs = win.featureAbsS;
  for (let i = 0; i < wf.length; i++) {
    const f = wf[i];
    if (!f) continue;
    const fAbsS = wAbs[i] ?? 0;
    const ds = shortestDeltaAbsS(absPos, fAbsS, C);
    const du = f.pos.u - pos.u;
    if (ds * ds + du * du <= rSq + 1e-6) {
      out.push(f);
    }
  }
  return out;
}
