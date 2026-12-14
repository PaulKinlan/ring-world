// Forecast metadata: published timing error bounds, estimate labels, stable occurrence IDs,
// and documented evaluation of candidate ring phenomena (#5990).
import type { RingPos } from '@arcward/core';
import { dayLengthS } from '@arcward/light';
import type { UpcomingConfidence, UpcomingContext, UpcomingEvent, UpcomingKind } from './types.ts';
import { upcomingEvents } from './upcoming.ts';

export interface UpcomingForecastMeta {
  readonly kind: UpcomingKind;
  readonly ringWide: boolean;
  readonly meaningfulStrength: boolean;
  readonly confidence: UpcomingConfidence;
  /** Published half-width timing uncertainty against advancing live simulation, seconds. */
  readonly errorBoundS: number;
  /** True when live world evolution, weather squalls, or brownout flicker can shift edges. */
  readonly estimate: boolean;
  /** Short basis string for tooltips / logs / details. */
  readonly basis: string;
}

export interface EvaluatedPhenomenon {
  readonly id: string;
  readonly supported: boolean;
  readonly kind?: UpcomingKind;
  readonly provider: string;
  readonly reason: string;
}

/**
 * Inventory of Step-2 candidate phenomena audited against the actual simulation (#5990).
 * Only signals backed by repeatable deterministic world functions are surfaced; meteors,
 * tides, and separate planetary conjunctions have no sim event driver and are never faked.
 */
export const EVALUATED_PHENOMENA: readonly EvaluatedPhenomenon[] = [
  {
    id: 'shadow-edge',
    supported: true,
    kind: 'shadow-edge',
    provider: 'weather-terminator/field.ts (evaluateTerminatorMicroclimateInto)',
    reason:
      'Deterministic penumbra dusk/dawn gusts, mist, and dew fronts validated against stepTerminatorWeather.',
  },
  {
    id: 'flowering',
    supported: true,
    kind: 'flowering',
    provider: 'worldgen/ecology/season-look.ts (seasonLookInto bloom)',
    reason:
      'Deterministic elevation-adjusted seasonal bloom pulse with natural freeze/snow/weak-season gating.',
  },
  {
    id: 'meteors',
    supported: false,
    provider: 'apps/web/src/meteor-shower/radiant.ts (render-only daylight < 0.65 streaks)',
    reason:
      'No timed shower or influx simulation schedule exists; umbra streaks follow nightfall already.',
  },
  {
    id: 'tides',
    supported: false,
    provider: 'none (static shoreline/terrain metadata only)',
    reason: 'Ringworld gravity & artificial seas have no oscillating tidal water-level simulation.',
  },
  {
    id: 'planetary-spectacles',
    supported: false,
    provider: 'packages/light (squares/orbital/artificial solar visibility)',
    reason:
      'Orbital/plate dark spells and first light are already modeled by eclipse and first-light.',
  },
];

const MINUTE_BUCKET_S = 60;

/**
 * Computes confidence, estimate classification, and empirical timing error bounds for an
 * event kind on a given context and forecast horizon (`#5990`).
 */
export function describeForecastKind(
  kind: UpcomingKind,
  ctx?: Partial<UpcomingContext> | null,
  horizonS = 0,
): UpcomingForecastMeta {
  const spec = ctx?.ring?.spec;
  const lightKind = spec?.light?.kind;
  const artificialDegraded =
    lightKind === 'artificial' &&
    typeof spec?.light?.artificial?.condition === 'number' &&
    spec.light.artificial.condition < 0.999;

  switch (kind) {
    case 'eclipse':
    case 'first-light':
      return {
        kind,
        ringWide: false,
        meaningfulStrength: kind === 'eclipse',
        confidence: artificialDegraded ? 'medium' : 'high',
        errorBoundS: artificialDegraded ? 30 : 1,
        estimate: artificialDegraded,
        basis: artificialDegraded
          ? 'Degraded rail lighting (flicker joins)'
          : 'Exact ring light optics',
      };
    case 'shadow-edge':
      return {
        kind,
        ringWide: false,
        meaningfulStrength: true,
        confidence: artificialDegraded ? 'medium' : 'high',
        errorBoundS: artificialDegraded ? 30 : 5,
        estimate: artificialDegraded,
        basis: 'Terminator penumbra microclimate front',
      };
    case 'season-turn':
      return {
        kind,
        ringWide: true,
        meaningfulStrength: false,
        confidence: 'high',
        errorBoundS: 1,
        estimate: false,
        basis: 'Deterministic seasonal phase boundary',
      };
    case 'storm':
      return {
        kind,
        ringWide: false,
        meaningfulStrength: true,
        confidence: 'medium',
        errorBoundS: 15,
        estimate: true,
        basis: '15-min precipitation front bracket (sub-15m squalls omitted)',
      };
    case 'migration': {
      const periodS = ctx?.ecology?.grid?.season?.periodGameS ?? 86_400;
      const horizonRatio = Number.isFinite(horizonS) && periodS > 0 ? horizonS / periodS : 0;
      return {
        kind,
        ringWide: false,
        meaningfulStrength: true,
        confidence: horizonRatio > 0.75 ? 'low' : 'medium',
        errorBoundS: Math.round(Math.max(120, Math.min(1800, horizonS * 0.015))),
        estimate: true,
        basis: 'Snapshot herd populations projected over seasonal flow',
      };
    }
    case 'flowering': {
      const periodS = ctx?.ring?.spec ? dayLengthS(ctx.ring.spec) : 0;
      return {
        kind,
        ringWide: false,
        meaningfulStrength: true,
        confidence: 'high',
        errorBoundS: periodS > 100_000 ? 15 : 5,
        estimate: false,
        basis: 'Elevation-corrected climate & seasonal bloom wave',
      };
    }
  }
}

/**
 * Stable canonical occurrence identity across sliding windows, refreshes, and ring-wide dedup.
 * Ring-wide events share a single `ring` scope regardless of which watched place anchored them.
 */
export function occurrenceIdFor(
  placeId: string,
  event: Pick<UpcomingEvent, 'kind' | 'detail' | 'startS'>,
): string {
  const scope = event.kind === 'season-turn' ? 'ring' : placeId;
  const detail = event.detail || 'none';
  const bucket = Math.round(event.startS / MINUTE_BUCKET_S);
  return `${scope}|${event.kind}|${detail}|${bucket}`;
}

/**
 * Queries reliable seasonal/ecology return windows (`migration`, `flowering`, `season-turn`) at a
 * place for naturalist field-guide coordination (`#5987` / `#5990`).
 */
export function nextReturnWindows(
  ctx: UpcomingContext,
  place: RingPos,
  fromS: number,
  horizonS = 3 * 86_400,
): UpcomingEvent[] {
  const toS = fromS + Math.max(60, horizonS);
  return upcomingEvents(ctx, place, fromS, toS, ['migration', 'flowering', 'season-turn'], {
    maxPerKind: 4,
  });
}
