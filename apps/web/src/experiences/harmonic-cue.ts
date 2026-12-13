// Pure spatial harmonic resonance evaluator for Resonant Builder Monolith Sanctuaries and
// Geothermal Updraft Spires within `1,200 m` (#5678). Non-blocking, zero steady-state DOM work,
// emits `arcward:experience-harmonic` only on meaningful gain/target shifts.
import { absS, type RingPos, TILE_BASE_M } from '@arcward/core';
import { shortestArcDeltaS } from '@arcward/render';
import {
  type BuilderStyleFamily,
  type EventTargetLike,
  EXPERIENCE_HARMONIC_EVENT,
  HARMONIC_CUE_RANGE_M,
  type HarmonicCueDetail,
  type WorldExperienceSite,
} from './types.ts';

const BUILDER_FUNDAMENTAL_HZ: Readonly<Record<BuilderStyleFamily, number>> = {
  monolith: 65.41, // C2 deep architectural hum
  lattice: 73.42, // D2 crystalline fifth
  terraced: 82.41, // E2 stepped resonance
  radial: 98.0, // G2 luminous ring chord
};

const BUILDER_OVERTONE_RATIO: Readonly<Record<BuilderStyleFamily, number>> = {
  monolith: 1.5, // perfect fifth
  lattice: 1.3333, // perfect fourth
  terraced: 1.25, // major third
  radial: 1.4983, // tempered fifth
};

const MIN_GAIN_DELTA_TO_EMIT = 0.04;

function safeAbsS(pos: RingPos): number {
  const raw = absS(pos);
  if (Number.isFinite(raw)) return raw;
  return (
    (Number.isFinite(pos.ts0) ? pos.ts0 : 0) * TILE_BASE_M + (Number.isFinite(pos.s) ? pos.s : 0)
  );
}

function clamp01(x: number): number {
  return Math.max(0, Math.min(1, x));
}

/** Inactive neutral harmonic payload emitted when leaving all resonance ranges. */
export const SILENT_HARMONIC_CUE: HarmonicCueDetail = Object.freeze({
  active: false,
  siteId: null,
  kind: null,
  gain: 0,
  bearingRad: 0,
  distanceM: Number.POSITIVE_INFINITY,
  fundamentalHz: 0,
  overtoneRatio: 1,
});

/**
 * Evaluates spatial harmonic resonance from the nearest resonant `monolith-sanctuary` or
 * `geothermal-updraft-spire` within `HARMONIC_CUE_RANGE_M` (`1,200 m`).
 */
export function evaluateHarmonicResonance(
  playerPos: RingPos,
  circumferenceM: number,
  sites: readonly WorldExperienceSite[],
  maxRangeM: number = HARMONIC_CUE_RANGE_M,
): HarmonicCueDetail {
  if (!sites || sites.length === 0 || !Number.isFinite(maxRangeM) || maxRangeM <= 0) {
    return SILENT_HARMONIC_CUE;
  }

  const camS = safeAbsS(playerPos);
  const camU = Number.isFinite(playerPos.u) ? playerPos.u : 0;

  let bestSite: WorldExperienceSite | null = null;
  let bestDist = maxRangeM;
  let bestDs = 0;
  let bestDu = 0;

  for (let i = 0; i < sites.length; i++) {
    const site = sites[i];
    if (!site || (site.kind !== 'monolith-sanctuary' && site.kind !== 'geothermal-updraft-spire')) {
      continue;
    }
    const ds = shortestArcDeltaS(safeAbsS(site.pos), camS, circumferenceM);
    const du = (Number.isFinite(site.pos.u) ? site.pos.u : 0) - camU;
    const dist = Math.hypot(ds, du);
    if (dist < bestDist) {
      bestDist = dist;
      bestSite = site;
      bestDs = ds;
      bestDu = du;
    }
  }

  if (!bestSite) {
    return SILENT_HARMONIC_CUE;
  }

  // Smooth inverse-distance falloff peaking at <= 120 m and dissolving cleanly to 0 at maxRangeM.
  const norm = clamp01(1 - (bestDist - 120) / Math.max(1, maxRangeM - 120));
  const gain = Number((norm * norm).toFixed(4));
  const bearingRad = Number(Math.atan2(bestDu, bestDs).toFixed(4));

  const worldgenHz =
    typeof bestSite.harmonicHz === 'number' &&
    Number.isFinite(bestSite.harmonicHz) &&
    bestSite.harmonicHz > 0
      ? Number(bestSite.harmonicHz.toFixed(2))
      : null;

  if (bestSite.kind === 'monolith-sanctuary') {
    const style: BuilderStyleFamily = bestSite.builderStyleFamily ?? 'monolith';
    const baseHz = BUILDER_FUNDAMENTAL_HZ[style] ?? 65.41;
    const seedDetune = 1 + (((bestSite.nameSeed >>> 0) % 13) - 6) * 0.008;
    return {
      active: gain > 0.005,
      siteId: bestSite.id,
      kind: 'monolith-sanctuary',
      gain,
      bearingRad,
      distanceM: Math.round(bestDist),
      fundamentalHz: worldgenHz ?? Number((baseHz * seedDetune).toFixed(2)),
      overtoneRatio: BUILDER_OVERTONE_RATIO[style] ?? 1.5,
    };
  }

  const rawUpdraft =
    typeof bestSite.updraftMps === 'number' && Number.isFinite(bestSite.updraftMps)
      ? bestSite.updraftMps
      : 9;
  const updraft = Math.max(6, Math.min(14, rawUpdraft));
  return {
    active: gain > 0.005,
    siteId: bestSite.id,
    kind: 'geothermal-updraft-spire',
    gain,
    bearingRad,
    distanceM: Math.round(bestDist),
    fundamentalHz: worldgenHz ?? Number((54 + updraft * 3.2).toFixed(2)),
    overtoneRatio: 1.2,
  };
}

/** True when `next` differs enough from `prev` to warrant dispatching a fresh harmonic event. */
export function shouldEmitHarmonicUpdate(
  prev: HarmonicCueDetail | null,
  next: HarmonicCueDetail,
): boolean {
  if (!prev) return next.active;
  if (prev.active !== next.active) return true;
  if (!next.active) return false;
  if (prev.siteId !== next.siteId) return true;
  return Math.abs(prev.gain - next.gain) >= MIN_GAIN_DELTA_TO_EMIT;
}

/** Dispatches a non-blocking `arcward:experience-harmonic` CustomEvent when a DOM target exists. */
export function dispatchHarmonicCue(
  target: EventTargetLike | null | undefined,
  detail: HarmonicCueDetail,
): boolean {
  if (!target || typeof CustomEvent !== 'function') return false;
  try {
    return target.dispatchEvent(new CustomEvent(EXPERIENCE_HARMONIC_EVENT, { detail }));
  } catch {
    return false;
  }
}
