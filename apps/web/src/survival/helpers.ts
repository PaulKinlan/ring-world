// Pure math, coordinate, formatting, danger-rating, and cue-mapping helpers for M5 Survival (#5967).
import { deltaPosS, floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { sectorOf } from '@arcward/ringspec';
import {
  type DroppedPack,
  EYE_HEIGHT_M,
  isSurvivalPosOnOptionBWindow,
  type SurvivalState,
} from '@arcward/sim';
import {
  type DangerCause,
  type SectorDanger,
  type SurvivalProfile,
  sectorDangerAt,
  survivalProfileOf,
} from '@arcward/worldgen';
import type { SurvivalCuesPayload } from './render-bridge.ts';
import type {
  SurvivalHintId,
  SurvivalPackMarkerReadout,
  SurvivalStopSuggestion,
  SurvivalSurveyDangerReadout,
} from './types.ts';

const RAD_TO_DEG = 180 / Math.PI;
export const DROPPED_PACK_PICKUP_RANGE_M = 8;

export function toSurvivalFootPos(pos: Readonly<RingPos>): RingPos {
  const h = Number.isFinite(pos.h) ? pos.h - EYE_HEIGHT_M : 0;
  return { ts0: pos.ts0, s: pos.s, u: pos.u, h };
}

export function toSurvivalEyePos(pos: Readonly<RingPos>): RingPos {
  const h = Number.isFinite(pos.h) ? pos.h + EYE_HEIGHT_M : EYE_HEIGHT_M;
  return { ts0: pos.ts0, s: pos.s, u: pos.u, h };
}

export function droppedPackDistanceM(
  spec: RingSpec,
  a: Readonly<RingPos>,
  b: Readonly<RingPos>,
): number {
  const ds = safeDeltaS(a, b, spec.circumferenceM);
  const du = b.u - a.u;
  return Math.hypot(ds, du);
}
const CAUSE_LABELS: Readonly<Record<DangerCause, string>> = {
  none: 'clear',
  dry: 'dry',
  cold: 'cold',
  'thin-air': 'thin air',
  breach: 'breach',
  dark: 'dark',
};
const RATING_NAMES = ['Calm', 'Watch', 'Rough', 'Deadly'] as const;

export function isFinitePos(pos: RingPos | null | undefined): pos is RingPos {
  return (
    pos != null &&
    typeof pos === 'object' &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

export function safeRingKey(
  ringKeyFn: (spec: RingSpec) => string,
  spec: RingSpec | undefined,
): string {
  if (!spec) return '';
  try {
    return ringKeyFn(spec);
  } catch {
    return typeof spec.name === 'string' ? spec.name : '';
  }
}

export function wrapAbsS(pos: Readonly<RingPos>, circumferenceM: number): number {
  const safeS = Number.isFinite(pos.s) ? pos.s : 0;
  const safeTs0 = Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) {
    return safeTs0 * TILE_BASE_M + safeS;
  }
  const tsMod = floorMod(safeTs0, circumferenceM / TILE_BASE_M);
  return floorMod(tsMod * TILE_BASE_M + safeS, circumferenceM);
}

export function safeDeltaS(
  a: Readonly<RingPos>,
  b: Readonly<RingPos>,
  circumferenceM: number,
): number {
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) return 0;
  try {
    const direct = deltaPosS(a, b, circumferenceM);
    if (Number.isFinite(direct)) return direct;
  } catch {
    // Fallback to modular difference across non-quantized test ring circumferences.
  }
  const sa = wrapAbsS(a, circumferenceM);
  const sb = wrapAbsS(b, circumferenceM);
  const half = circumferenceM * 0.5;
  let d = sb - sa;
  if (d > half) d -= circumferenceM;
  else if (d < -half) d += circumferenceM;
  return Number.isFinite(d) ? d : 0;
}

export function airDensityApprox(spec: RingSpec, hM: number): number {
  const rawDensity = spec?.atmosphere?.density;
  const base =
    typeof rawDensity === 'number' && Number.isFinite(rawDensity)
      ? Math.max(0, Math.min(1.5, rawDensity))
      : 1;
  if (base <= 0) return 0;
  const g = typeof spec.gravityG === 'number' && Number.isFinite(spec.gravityG) ? spec.gravityG : 1;
  const scaleH = 8_500 / Math.max(0.25, g);
  const alt = Number.isFinite(hM) ? Math.max(0, hM) : 0;
  const density = base * Math.exp(-alt / scaleH);
  return Number.isFinite(density) ? Math.max(0, Math.min(1, density)) : 0;
}

export function safeSurvivalProfileOf(spec: RingSpec | undefined): SurvivalProfile | null {
  if (!spec) return null;
  try {
    return survivalProfileOf(spec);
  } catch {
    return null;
  }
}

export function buildSurveyDangerReadout(
  spec: RingSpec,
  pos: Readonly<RingPos>,
  sectorLabel?: string,
  lensDetail: string | null = null,
): SurvivalSurveyDangerReadout {
  const out: SectorDanger = { rating: 0, cause: 'none' };
  const sAbs = wrapAbsS(pos, spec.circumferenceM);
  try {
    sectorDangerAt(spec, sAbs, pos.u, out);
  } catch {
    out.rating = 0;
    out.cause = 'none';
  }
  let sector = sectorLabel ?? '';
  if (!sector) {
    try {
      sector = sectorOf(spec, pos, (s, u) => `${s}:${u}`).sector;
    } catch {
      sector = 'local';
    }
  }
  const tier = RATING_NAMES[out.rating] ?? 'Calm';
  const causeText = out.cause === 'none' ? '' : ` · ${CAUSE_LABELS[out.cause] ?? out.cause}`;
  return {
    sector,
    rating: out.rating,
    cause: out.cause,
    label: `${tier} (${out.rating}${causeText})`,
    lensDetail,
  };
}

function formatDawnDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return 'now';
  const mins = Math.round(seconds / 60);
  if (mins < 1) return 'under 1 min';
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hours <= 0) return `about ${remMins} min`;
  if (remMins === 0) return `about ${hours} h`;
  return `about ${hours} h ${remMins} min`;
}

export function buildStopSuggestion(opts: {
  readonly isNight: boolean;
  readonly insideCamp: boolean;
  readonly campLabel: string | null;
  readonly timeToDawnS: number;
}): SurvivalStopSuggestion {
  const formattedDawn = formatDawnDuration(opts.timeToDawnS);
  let message: string;
  if (opts.insideCamp) {
    const label = opts.campLabel ?? 'Camp';
    message = opts.isNight
      ? `Safe at ${label}. Come back at dawn: ${formattedDawn}. Needs pause when you close this tab.`
      : `Resting at ${label}. Dawn in ${formattedDawn}. Leaving is safe anytime.`;
  } else if (opts.isNight) {
    message = `Make camp and come back at dawn: ${formattedDawn}. Leaving in the open is allowed too.`;
  } else {
    message = `Daylight outside camp (next dawn in ${formattedDawn}). Needs pause when you close this tab.`;
  }
  return {
    isNight: opts.isNight,
    insideCamp: opts.insideCamp,
    campLabel: opts.campLabel,
    timeToDawnS: Math.max(0, opts.timeToDawnS),
    formattedDawn,
    message,
  };
}

function normaliseDeg(deg: number): number {
  return (((deg % 360) + 540) % 360) - 180;
}

export function computeDroppedPackMarker(
  spec: RingSpec | undefined,
  viewerPos: Readonly<RingPos>,
  yawRad: number,
  pack: DroppedPack | null,
): SurvivalPackMarkerReadout | null {
  if (!spec || !pack || !isFinitePos(viewerPos) || !isFinitePos(pack.pos)) return null;
  const ds = safeDeltaS(viewerPos, pack.pos, spec.circumferenceM);
  const du = pack.pos.u - viewerPos.u;
  const dist = Math.hypot(ds, du);
  if (!Number.isFinite(dist)) return null;
  // Ring azimuth: 0° = +s (Spinward), +90° = +u (Rimward).
  const bearingDeg = (((Math.atan2(du, ds) * RAD_TO_DEG) % 360) + 360) % 360;
  const headingDeg = (((yawRad * RAD_TO_DEG) % 360) + 360) % 360;
  const relativeAzimuthDeg = normaliseDeg(bearingDeg - headingDeg);
  const distText = dist >= 1000 ? `${(dist / 1000).toFixed(1)} km` : `${Math.round(dist)} m`;
  return {
    packId: pack.id,
    pos: { ...pack.pos },
    distanceM: dist,
    bearingDeg: Math.round(bearingDeg),
    relativeAzimuthDeg,
    label: `Dropped pack · ${Math.round(bearingDeg)}° · ${distText}`,
  };
}

export function formatSurvivalHintCopy(id: SurvivalHintId): { title: string; text: string } {
  switch (id) {
    case 'check-yourself':
      return {
        title: 'Check yourself',
        text: 'Check yourself (Alt+Shift+V or the pill) opens your water, food, warmth, air, and pack.',
      };
    case 'make-camp':
      return {
        title: 'Make camp',
        text: 'Gather wood, fibre, and rock to craft a fire kit & lean-to: a camp is a warm wake point and store.',
      };
    case 'danger-rating':
      return {
        title: 'Danger rating',
        text: 'Point the survey ahead to read a sector’s danger rating (dry, cold, thin air) before you cross.',
      };
  }
}

export function evaluateScreenCues(
  state: Readonly<SurvivalState>,
  enabled: boolean,
  reducedMotion: boolean,
): SurvivalCuesPayload {
  if (!enabled || !state.active) {
    return { cold: 0, thirst: 0, air: 0, enabled: false, reducedMotion };
  }
  const mapLevel = (value: number): number => {
    if (!Number.isFinite(value) || value > 50) return 0;
    if (value <= 10) return 0.95;
    if (value <= 25) return 0.62;
    return 0.28;
  };
  const coldBase = state.hazards.chilled
    ? Math.max(0.35, mapLevel(state.warmth))
    : mapLevel(state.warmth);
  const airBase = state.hazards.hypoxia ? Math.max(0.4, mapLevel(state.air)) : mapLevel(state.air);
  return {
    cold: coldBase,
    thirst: mapLevel(state.hydration),
    air: airBase,
    enabled: true,
    reducedMotion,
  };
}

export function checkOnOptionBWindow(spec: RingSpec, pos: Readonly<RingPos>): boolean {
  try {
    return isSurvivalPosOnOptionBWindow(spec, pos);
  } catch {
    return false;
  }
}
