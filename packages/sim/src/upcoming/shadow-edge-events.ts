// Shadow-edge (terminator penumbra front) crossings (#5990).
// Backed by the deterministic terminator microclimate solver in `../weather-terminator/`
// (`evaluateTerminatorMicroclimateInto` + `stepTerminatorWeather`), never invented schedules.
import { absS, floorMod, TILE_BASE_M } from '@arcward/core';
import { duskDurationS } from '@arcward/light';
import { climateInto, createClimateSample } from '@arcward/worldgen';
import {
  createTerminatorMicroclimateSample,
  evaluateTerminatorMicroclimateInto,
  isTerminatorRingVacuumOrWrecked,
  type TerminatorMicroclimateOptions,
} from '../weather-terminator/public.ts';
import { scanLight } from './light-events.ts';
import { bisectTime, type Crossing } from './search.ts';
import type { UpcomingEvent, UpcomingProvider, UpcomingQuery } from './types.ts';

/** Minimum terminator penumbra `4s(1-s)` counted as inside the shadow-edge belt. */
export const SHADOW_EDGE_PENUMBRA_MIN = 0.2;
/** Fine edge refinement tolerance for shadow-edge onset and exit, game seconds. */
export const SHADOW_EDGE_TOL_S = 2;

const MAX_WALK_STEPS = 32;
const climateScratch = createClimateSample();
const microScratch = createTerminatorMicroclimateSample();

function safeDuskS(dayS: number, query: UpcomingQuery): number {
  try {
    const d = duskDurationS(query.ctx.ring.spec);
    if (Number.isFinite(d) && d > 0) return Math.min(Math.max(20, d), dayS * 0.25);
  } catch {
    // Fall back to a conservative fraction of day length when duskDurationS throws.
  }
  return Math.min(Math.max(20, dayS * 0.05), dayS * 0.25);
}

function buildTerminatorOpts(query: UpcomingQuery): TerminatorMicroclimateOptions {
  const cached = query.shared.get('terminator-opts') as TerminatorMicroclimateOptions | undefined;
  if (cached) return cached;
  const ring = query.ctx.ring;
  const spec = ring.spec;
  const rawAbsS = absS(query.place);
  const circM = spec.circumferenceM > 0 ? spec.circumferenceM : 1;
  const wrappedAbsS = floorMod(rawAbsS, circM);
  const sNorm = wrappedAbsS / circM;
  const halfW = spec.widthM > 0 ? spec.widthM * 0.5 : 1;
  const uNorm = Math.min(1, Math.max(-1, query.place.u / halfW));
  const groundM = Number.isFinite(query.place.h) ? query.place.h : 0;
  try {
    climateInto(ring, sNorm, uNorm, climateScratch, groundM);
  } catch {
    climateScratch.wetness = 0.45;
    climateScratch.tempC = 14;
  }
  const opts: TerminatorMicroclimateOptions = {
    wetness: Number.isFinite(climateScratch.wetness) ? climateScratch.wetness : 0.45,
    tempC: Number.isFinite(climateScratch.tempC) ? climateScratch.tempC : 14,
    repairedMask: query.ctx.repairedMask ?? 0,
  };
  query.shared.set('terminator-opts', opts);
  return opts;
}

/**
 * Finds dusk cooling-front and dawn clearing shadow-edge crossings at `query.place`.
 * Returns `[]` cleanly when the ring cannot sustain terminator weather (vacuum, wrecked,
 * high altitude above the atmospheric ceiling, or unlit regions).
 */
export const shadowEdgeProvider: UpcomingProvider = (query) => {
  const spec = query.ctx.ring.spec;
  if (isTerminatorRingVacuumOrWrecked(spec)) return [];
  const scan = scanLight(query);
  if (!scan) return [];
  const crossings = scan.byLevel[0] ?? [];
  if (crossings.length === 0) return [];

  const place = query.place;
  const circM = spec.circumferenceM > 0 ? spec.circumferenceM : 1;
  const rawS =
    Number.isFinite(place.ts0) && Number.isFinite(place.s)
      ? place.ts0 * TILE_BASE_M + place.s
      : absS(place);
  const wrappedS = floorMod(rawS, circM);
  const heightM = Number.isFinite(place.h) ? place.h : 0;
  const opts = buildTerminatorOpts(query);
  const duskS = safeDuskS(scan.dayS, query);
  const probeStepS = Math.max(2, duskS * 0.12);

  const activeAt = (t: number, phase: 'dawn' | 'dusk'): boolean => {
    const sample = evaluateTerminatorMicroclimateInto(
      spec,
      wrappedS,
      place.u,
      heightM,
      0,
      t,
      opts,
      microScratch,
    );
    return sample.phase === phase && sample.penumbra >= SHADOW_EDGE_PENUMBRA_MIN;
  };

  const events: UpcomingEvent[] = [];
  for (const c of crossings as readonly Crossing[]) {
    if (events.length >= query.maxPerKind) break;
    const edgePhase: 'dawn' | 'dusk' = c.rising ? 'dawn' : 'dusk';

    // Probe center and close offsets so minor flicker never causes a false miss or phantom edge.
    let anchorT = Number.NaN;
    for (const delta of [0, -0.15 * duskS, 0.15 * duskS]) {
      const candidateT = c.t + delta;
      if (activeAt(candidateT, edgePhase)) {
        anchorT = candidateT;
        break;
      }
    }
    if (!Number.isFinite(anchorT)) continue;

    let innerLo = anchorT;
    let outerLo = anchorT - probeStepS;
    let foundLo = false;
    for (let step = 0; step < MAX_WALK_STEPS; step++) {
      if (!activeAt(outerLo, edgePhase)) {
        foundLo = true;
        break;
      }
      innerLo = outerLo;
      outerLo -= probeStepS;
    }
    const startS = foundLo
      ? bisectTime((t) => activeAt(t, edgePhase), outerLo, innerLo, SHADOW_EDGE_TOL_S)
      : outerLo;

    let innerHi = anchorT;
    let outerHi = anchorT + probeStepS;
    let foundHi = false;
    for (let step = 0; step < MAX_WALK_STEPS; step++) {
      if (!activeAt(outerHi, edgePhase)) {
        foundHi = true;
        break;
      }
      innerHi = outerHi;
      outerHi += probeStepS;
    }
    const endS = foundHi
      ? bisectTime((t) => !activeAt(t, edgePhase), innerHi, outerHi, SHADOW_EDGE_TOL_S)
      : outerHi;

    if (!(endS > startS)) continue;
    if (endS <= query.fromS || startS >= query.toS) continue;
    const prev = events[events.length - 1];
    if (prev && prev.detail === edgePhase && startS <= prev.endS + 1) continue;

    let strength = 0;
    for (let i = 1; i <= 5; i++) {
      const sample = evaluateTerminatorMicroclimateInto(
        spec,
        wrappedS,
        place.u,
        heightM,
        0,
        startS + ((endS - startS) * i) / 6,
        opts,
        microScratch,
      );
      if (sample.phase !== edgePhase) continue;
      const intensity = Math.max(
        sample.penumbra * 0.65,
        sample.mistDensity,
        sample.dewGlint,
        sample.gustMps / 15,
      );
      if (intensity > strength) strength = intensity;
    }

    events.push({
      kind: 'shadow-edge',
      startS,
      endS,
      strength: Math.min(1, Math.max(0, strength)),
      where: { ts0: place.ts0, s: place.s, u: place.u, h: place.h },
      detail: edgePhase,
    });
  }

  return events;
};
