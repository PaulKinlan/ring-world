// Living Ring Calendar pure grouping, overlap resolution, directions, and source status (#5990).
// Pure: no DOM, no storage, no timers.
import type { RingPos, RingSpec, WorldAddress } from '@arcward/core';
import {
  describeForecastKind,
  occurrenceIdFor,
  UPCOMING_KINDS,
  type UpcomingConfidence,
  type UpcomingContext,
  type UpcomingEvent,
  type UpcomingKind,
} from '@arcward/sim';
import { computeWaypointBearing, formatDistanceM } from '../waypoints/model.ts';
import {
  eventTitle,
  formatDurationS,
  formatErrorBoundS,
  formatHorizonS,
  formatLocalClock,
  formatWhen,
  type GameClock,
  localDayKey,
  localDayLabel,
  type PlaceEvents,
  type WatchedPlace,
  type WatchSource,
  type WhenFormat,
  wallMsFor,
} from './model.ts';

/** Collector push templates currently accept these five kinds. */
const PUSH_SUPPORTED_KINDS = new Set<UpcomingKind>([
  'eclipse',
  'first-light',
  'season-turn',
  'storm',
  'migration',
]);

const KIND_ORDER = new Map(UPCOMING_KINDS.map((k, i) => [k, i]));

export type SourceStatus = 'ready' | 'disabled' | 'unavailable' | 'timeout' | 'loading';

interface ForecastSourceSummary {
  readonly id: 'light' | 'weather' | 'phenology' | 'ecology';
  readonly label: string;
  readonly status: SourceStatus;
  readonly reason: string;
  readonly eventCount: number;
}

export interface CalendarOccurrence {
  readonly occurrenceId: string;
  readonly compactKey: string;
  readonly placeId: string;
  readonly placeName: string;
  readonly source: WatchSource;
  readonly pos: RingPos;
  readonly ringWide: boolean;
  readonly kind: UpcomingKind;
  readonly detail: string;
  readonly title: string;
  readonly startS: number;
  readonly endS: number;
  readonly durationS: number;
  readonly durationText: string;
  readonly inProgress: boolean;
  readonly startMs: number | null;
  readonly endMs: number | null;
  readonly when: string;
  readonly windowText: string;
  readonly dayKey: string;
  readonly dayLabel: string;
  readonly horizonS: number;
  readonly horizonText: string;
  readonly strength: number | null;
  readonly strengthText: string | null;
  readonly confidence: UpcomingConfidence;
  readonly estimate: boolean;
  readonly errorBoundS: number;
  readonly confidenceText: string;
  readonly overlapCount: number;
  /** Place-specific bearing & distance, strictly null for ring-wide events. */
  readonly directionText: string | null;
  readonly pushSupported: boolean;
}

interface CalendarPlaceGroup {
  readonly key: string;
  readonly placeName: string;
  readonly ringWide: boolean;
  readonly items: readonly CalendarOccurrence[];
}

interface CalendarDayGroup {
  readonly dayKey: string;
  readonly dayLabel: string;
  readonly eventCount: number;
  readonly places: readonly CalendarPlaceGroup[];
}

export interface CalendarState {
  readonly days: readonly CalendarDayGroup[];
  readonly occurrences: readonly CalendarOccurrence[];
  readonly sources: readonly ForecastSourceSummary[];
  readonly horizonText: string;
  readonly totalOccurrences: number;
  readonly overlapCount: number;
}

interface BuildCalendarContext {
  readonly spec: RingSpec;
  readonly simCtx?: UpcomingContext | null;
  readonly horizonS: number;
  readonly viewerPos?: RingPos | null;
  readonly viewerLook?: readonly [number, number] | null;
  readonly address?: WorldAddress | null;
  readonly kinds?: readonly UpcomingKind[];
  readonly ecologyState?: SourceStatus;
  readonly placeFilter?: string;
  readonly maxOccurrences?: number;
}

function directionSummaryFor(
  place: WatchedPlace,
  ctx: BuildCalendarContext,
  ringWide: boolean,
): string | null {
  if (ringWide || !ctx.viewerPos) return null;
  const bearing = computeWaypointBearing(
    ctx.spec,
    ctx.address ?? { ring: ctx.spec.name, overrides: {}, flags: [] },
    ctx.viewerPos,
    ctx.viewerLook ?? [0, 0],
    {
      id: place.id,
      kind: place.source === 'landmark' ? 'landmark' : 'pin',
      name: place.name,
      category: place.source,
      summary: '',
      pos: place.pos,
      createdAtMs: 0,
    },
  );
  if (bearing.distance3dM < 25) return 'Here now';
  return `${formatDistanceM(bearing.distance3dM)} ${bearing.cardinal} · ${bearing.etaText}`;
}

function strengthLabel(
  event: UpcomingEvent,
  meaningful: boolean,
): { value: number | null; text: string | null } {
  if (!meaningful || !Number.isFinite(event.strength)) return { value: null, text: null };
  const clamped = Math.min(1, Math.max(0, event.strength));
  const pct = Math.round(clamped * 100);
  if (event.kind === 'eclipse') return { value: clamped, text: `${pct}% dark` };
  if (event.kind === 'shadow-edge') return { value: clamped, text: `${pct}% front` };
  if (event.kind === 'storm') return { value: clamped, text: `${pct}% intensity` };
  if (event.kind === 'migration') return { value: clamped, text: `${pct}% herd` };
  if (event.kind === 'flowering') return { value: clamped, text: `${pct}% bloom` };
  return { value: clamped, text: `${pct}%` };
}

function summarizeSources(
  occurrences: readonly CalendarOccurrence[],
  ctx: BuildCalendarContext,
): ForecastSourceSummary[] {
  const active = new Set(ctx.kinds ?? UPCOMING_KINDS);
  const count = (kinds: readonly UpcomingKind[]) =>
    occurrences.filter((o) => kinds.includes(o.kind)).length;

  const lightCount = count(['eclipse', 'first-light']);
  const weatherEnabled =
    active.has('storm') || active.has('season-turn') || active.has('shadow-edge');
  const weatherCount = count(['storm', 'season-turn', 'shadow-edge']);
  const phenoEnabled = active.has('flowering');
  const phenoCount = count(['flowering']);
  const ecologyStatus = ctx.ecologyState ?? 'disabled';
  const ecoCount = count(['migration']);

  return [
    {
      id: 'light',
      label: 'Light & eclipses',
      status: 'ready',
      reason: lightCount > 0 ? `${lightCount} scheduled` : 'No events in horizon',
      eventCount: lightCount,
    },
    {
      id: 'weather',
      label: 'Weather & shadow edge',
      status: weatherEnabled ? 'ready' : 'disabled',
      reason: !weatherEnabled
        ? 'No forecast data (weather off)'
        : weatherCount > 0
          ? `${weatherCount} scheduled`
          : 'Clear across horizon (no events)',
      eventCount: weatherCount,
    },
    {
      id: 'phenology',
      label: 'Flowering',
      status: phenoEnabled ? 'ready' : 'disabled',
      reason: !phenoEnabled
        ? 'No forecast data (season/ecology off)'
        : phenoCount > 0
          ? `${phenoCount} bloom peak${phenoCount === 1 ? '' : 's'}`
          : 'No bloom peak above threshold at watched places',
      eventCount: phenoCount,
    },
    {
      id: 'ecology',
      label: 'Migrations',
      status: ecologyStatus,
      reason:
        ecologyStatus === 'disabled'
          ? 'No forecast data (ecology off)'
          : ecologyStatus === 'loading'
            ? 'No forecast data yet (querying ecology)'
            : ecologyStatus === 'timeout'
              ? 'No forecast data (ecology worker timed out)'
              : ecologyStatus === 'unavailable'
                ? 'No forecast data yet (ecology warming up)'
                : ecoCount > 0
                  ? `${ecoCount} passing${ecoCount === 1 ? '' : 's'}`
                  : 'No migration peaks at watched places',
      eventCount: ecoCount,
    },
  ];
}

function windowClockText(
  startMs: number | null,
  endMs: number | null,
  nowMs: number,
  fmt: WhenFormat,
): string {
  if (startMs === null) return 'Clock paused';
  const start = formatLocalClock(startMs, nowMs, fmt);
  if (endMs === null || endMs <= startMs) return start;
  const end = new Intl.DateTimeFormat(fmt.locale, {
    timeZone: fmt.timeZone,
    hour: '2-digit',
    minute: '2-digit',
  }).format(endMs);
  return `${start}–${end}`;
}

/**
 * Builds the complete day-grouped and place-grouped Living Ring Calendar model (#5990).
 * Deduplicates ring-wide events across watched places, tracks overlapping simultaneous
 * windows, omits directions on ring-wide events, and keeps unscheduled paused events visible.
 */
export function buildCalendar(
  found: readonly PlaceEvents[],
  ctx: BuildCalendarContext,
  clock: GameClock,
  fmt: WhenFormat = {},
): CalendarState {
  const lightKind = ctx.spec.light.kind;
  const horizonText = formatHorizonS(ctx.horizonS);
  const placeFilter = ctx.placeFilter && ctx.placeFilter !== 'all' ? ctx.placeFilter : null;
  const maxOccurrences = Math.max(1, ctx.maxOccurrences ?? 64);

  // 1. Collect & deduplicate across watched places using canonical occurrenceId.
  const deduped = new Map<string, { place: WatchedPlace; event: UpcomingEvent }>();
  for (const { place, events } of found) {
    for (const event of events) {
      if (event.endS <= clock.nowGameS) continue;
      const meta = describeForecastKind(
        event.kind,
        ctx.simCtx,
        Math.max(0, event.startS - clock.nowGameS),
      );
      if (!meta.ringWide && placeFilter && place.id !== placeFilter) continue;
      const occId = occurrenceIdFor(place.id, event);
      if (!deduped.has(occId)) deduped.set(occId, { place, event });
    }
  }

  const rawList = [...deduped.entries()].map(([occurrenceId, pair]) => ({
    occurrenceId,
    ...pair,
  }));

  rawList.sort(
    (a, b) =>
      Math.max(a.event.startS, clock.nowGameS) - Math.max(b.event.startS, clock.nowGameS) ||
      a.event.endS - b.event.endS ||
      (KIND_ORDER.get(a.event.kind) ?? 0) - (KIND_ORDER.get(b.event.kind) ?? 0) ||
      a.place.name.localeCompare(b.place.name),
  );

  const bounded = rawList.slice(0, maxOccurrences);

  // 2. Count temporal overlaps across listed occurrences (for simultaneous comparison awareness).
  const overlapCounts = new Array<number>(bounded.length).fill(0);
  for (let i = 0; i < bounded.length; i++) {
    const a = bounded[i]?.event;
    if (!a) continue;
    const aEnd = a.endS > a.startS ? a.endS : a.startS + 60;
    for (let j = i + 1; j < bounded.length; j++) {
      const b = bounded[j]?.event;
      if (!b) continue;
      const bEnd = b.endS > b.startS ? b.endS : b.startS + 60;
      if (a.startS < bEnd && b.startS < aEnd) {
        overlapCounts[i] = (overlapCounts[i] ?? 0) + 1;
        overlapCounts[j] = (overlapCounts[j] ?? 0) + 1;
      }
    }
  }

  // 3. Map to rich CalendarOccurrence objects.
  let overlapTotal = 0;
  const occurrences: CalendarOccurrence[] = bounded.map(({ occurrenceId, place, event }, i) => {
    const horizonAhead = Math.max(0, event.startS - clock.nowGameS);
    const meta = describeForecastKind(event.kind, ctx.simCtx, horizonAhead);
    const inProgress = event.startS <= clock.nowGameS;
    const finiteStartMs = wallMsFor(event.startS, clock);
    const rawEndMs = event.endS > event.startS ? wallMsFor(event.endS, clock) : finiteStartMs;
    const finiteEndMs = rawEndMs !== null && Number.isFinite(rawEndMs) ? rawEndMs : null;
    const groupMs = inProgress && Number.isFinite(clock.nowMs) ? clock.nowMs : finiteStartMs;
    const dayKey = groupMs !== null ? localDayKey(groupMs, fmt) : 'paused';
    const dayLabel =
      groupMs !== null
        ? localDayLabel(groupMs, clock.nowMs, fmt)
        : 'Queued on ring clock (simulation paused)';
    const durationS = Math.max(0, event.endS - event.startS);
    const sLabel = strengthLabel(event, meta.meaningfulStrength);
    const overlapCount = overlapCounts[i] ?? 0;
    if (overlapCount > 0) overlapTotal++;

    const title =
      event.kind === 'season-turn'
        ? `${eventTitle(event, lightKind).replace(/ at$/, '')} across the ring`
        : `${eventTitle(event, lightKind)} ${place.name}`;

    return {
      occurrenceId,
      compactKey: `${place.id}|${event.kind}`,
      placeId: meta.ringWide ? 'ring' : place.id,
      placeName: meta.ringWide ? 'Across the ring' : place.name,
      source: place.source,
      pos: place.pos,
      ringWide: meta.ringWide,
      kind: event.kind,
      detail: typeof event.detail === 'string' ? event.detail : '',
      title,
      startS: event.startS,
      endS: event.endS,
      durationS,
      durationText: formatDurationS(durationS),
      inProgress,
      startMs: finiteStartMs,
      endMs: finiteEndMs,
      when: formatWhen(event, clock, fmt),
      windowText: inProgress
        ? formatWhen(event, clock, fmt)
        : windowClockText(finiteStartMs, finiteEndMs, clock.nowMs, fmt),
      dayKey,
      dayLabel,
      horizonS: ctx.horizonS,
      horizonText,
      strength: sLabel.value,
      strengthText: sLabel.text,
      confidence: meta.confidence,
      estimate: meta.estimate,
      errorBoundS: meta.errorBoundS,
      confidenceText: `${meta.estimate ? 'Estimate' : 'Forecast'} · ${formatErrorBoundS(meta.errorBoundS)}`,
      overlapCount,
      directionText: directionSummaryFor(place, ctx, meta.ringWide),
      pushSupported: PUSH_SUPPORTED_KINDS.has(event.kind),
    };
  });

  // 4. Group by local calendar day -> watched location.
  const dayMap = new Map<
    string,
    {
      dayLabel: string;
      placeMap: Map<string, { placeName: string; ringWide: boolean; items: CalendarOccurrence[] }>;
      count: number;
    }
  >();
  for (const occ of occurrences) {
    let dayEntry = dayMap.get(occ.dayKey);
    if (!dayEntry) {
      dayEntry = { dayLabel: occ.dayLabel, placeMap: new Map(), count: 0 };
      dayMap.set(occ.dayKey, dayEntry);
    }
    dayEntry.count++;
    const pKey = occ.ringWide ? 'ring' : occ.placeId;
    let placeEntry = dayEntry.placeMap.get(pKey);
    if (!placeEntry) {
      placeEntry = { placeName: occ.placeName, ringWide: occ.ringWide, items: [] };
      dayEntry.placeMap.set(pKey, placeEntry);
    }
    placeEntry.items.push(occ);
  }

  const days: CalendarDayGroup[] = [...dayMap.entries()].map(([dayKey, entry]) => ({
    dayKey,
    dayLabel: entry.dayLabel,
    eventCount: entry.count,
    places: [...entry.placeMap.entries()].map(([key, p]) => ({
      key,
      placeName: p.placeName,
      ringWide: p.ringWide,
      items: p.items,
    })),
  }));

  return {
    days,
    occurrences,
    sources: summarizeSources(occurrences, ctx),
    horizonText,
    totalOccurrences: occurrences.length,
    overlapCount: overlapTotal,
  };
}
