// Which notifications to ask for (task web-ring-alerts, #4907, design 46). Pure: no DOM, no
// storage, no network. The page computes the next few events and asks the server to send one
// fixed sentence at each time; the server never accepts a sentence (apps/collector/src/push).
import type { LightKind } from '@arcward/core';
import type { UpcomingKind } from '@arcward/sim';
import type { UpcomingLine } from '../upcoming/model.ts';

/** Design 46 choice RT3. The server enforces the first two as well. */
export const MAX_PENDING_ALERTS = 6;
export const MAX_ALERTS_PER_DAY = 3;
/** Quiet hours, minutes after local midnight: 22:00 to 08:00. */
export const DEFAULT_QUIET: readonly [number, number] = [22 * 60, 8 * 60];
/** A notification arrives this long before the event ("soon"). */
export const ALERT_LEAD_MS = 10 * 60_000;
/** Too close to be worth a round trip (the server wants 30 s at least). */
export const MIN_AHEAD_MS = 2 * 60_000;
/** The server takes alerts up to a week ahead. */
export const MAX_AHEAD_MS = 7 * 86_400_000 - 60_000;
/** Two times this close are the same alert: the search is steady to well under a minute. */
export const SAME_ALERT_MS = 90_000;

export const ALERT_KINDS: readonly UpcomingKind[] = [
  'eclipse',
  'first-light',
  'season-turn',
  'storm',
  'migration',
];

export const KIND_WORDS: Readonly<Record<UpcomingKind, string>> = {
  eclipse: 'eclipses and nightfall',
  'first-light': 'first light',
  'shadow-edge': 'shadow-edge crossings',
  'season-turn': 'season turns',
  storm: 'storms',
  migration: 'migrations',
  flowering: 'flowering peaks',
};

export interface AlertSettings {
  readonly kinds: readonly UpcomingKind[];
  /** Start and end of quiet hours, minutes after local midnight. Equal: no quiet hours. */
  readonly quiet: readonly [number, number];
}

/** The place in the sentence: a kind of place, or a generated name. */
export type AlertPlace =
  | { readonly kind: 'cairn' | 'pin' | 'spot' | 'ring' }
  | { readonly kind: 'named'; readonly name: string };

export interface PlannedAlert {
  /** Stable for one event: `<ring>|<line key>|<template>`. */
  readonly key: string;
  readonly atMs: number;
  readonly template: string;
  readonly ring: string;
  readonly place: AlertPlace;
}

/** An alert the server holds for this browser. */
export interface ScheduledAlert {
  readonly id: string;
  readonly key: string;
  readonly ring: string;
  readonly atMs: number;
}

const SEASON_TEMPLATES = new Set(['spring-bloom', 'summer-peak', 'autumn-drift', 'winter-refuge']);
const STORM_TEMPLATES = new Set(['rain', 'snow', 'dust']);

/** The server's template id for a line, or null when it has no sentence for it. */
export function templateFor(line: UpcomingLine, lightKind: LightKind): string | null {
  switch (line.kind) {
    case 'eclipse':
      // Only shadow squares make an eclipse; elsewhere the same event is the night.
      return lightKind === 'squares' ? 'eclipse' : 'night';
    case 'first-light':
      return 'first-light';
    case 'season-turn':
      return SEASON_TEMPLATES.has(line.detail) ? `season-${line.detail}` : 'season-turn';
    case 'storm':
      return STORM_TEMPLATES.has(line.detail) ? `storm-${line.detail}` : null;
    case 'migration':
      return 'migration';
    default:
      return null;
  }
}

// The same shape the server checks: one to four words of plain letters, 28 characters.
const GENERATED_NAME_RE = /^[A-Za-z][a-z]{1,15}(?: [A-Za-z][a-z]{1,15}){0,3}$/;

/**
 * The place as the sentence may name it. Only a landmark's generated name is sent; a cairn, a
 * pin or a spot carries a label the player may have typed, so it goes as its kind alone
 * ("your cairn") and the label never leaves this browser.
 */
export function placeFor(line: UpcomingLine): AlertPlace {
  if (line.ringWide) return { kind: 'ring' };
  if (line.source === 'landmark') {
    return line.placeName.length <= 28 && GENERATED_NAME_RE.test(line.placeName)
      ? { kind: 'named', name: line.placeName }
      : { kind: 'spot' };
  }
  return { kind: line.source };
}

export interface LocalClock {
  /** IANA zone; default the browser's own. */
  readonly timeZone?: string | undefined;
}

/** Minutes after midnight on the player's own clock. */
export function localMinutes(ms: number, clock: LocalClock = {}): number {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: clock.timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(ms);
  const get = (type: string): number => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return (get('hour') % 24) * 60 + get('minute');
}

/** The player's calendar day as a number, to count alerts per day. */
export function localDay(ms: number, clock: LocalClock = {}): number {
  const text = new Intl.DateTimeFormat('en-CA', {
    timeZone: clock.timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(ms);
  return Math.round(Date.parse(`${text}T00:00:00Z`) / 86_400_000);
}

/** Minutes from `ms` until quiet hours end; 0 when `ms` is not in quiet hours. */
export function quietMinutesLeft(
  ms: number,
  quiet: readonly [number, number],
  clock: LocalClock = {},
): number {
  const [start, end] = quiet;
  if (start === end) return 0;
  const m = localMinutes(ms, clock);
  const inQuiet = start < end ? m >= start && m < end : m >= start || m < end;
  if (!inQuiet) return 0;
  return (end - m + 1440) % 1440 || 1440;
}

/** Advances `atMs` out of quiet hours safely across DST spring-forward/fall-back jumps. */
function advancePastQuiet(
  atMs: number,
  quiet: readonly [number, number],
  clock: LocalClock,
): number | null {
  let candidate = atMs;
  for (let i = 0; i < 28; i++) {
    const left = quietMinutesLeft(candidate, quiet, clock);
    if (left <= 0) return candidate;
    // Step in <= 60m increments across multi-hour spans so DST clock shifts settle cleanly
    // onto the exact quiet-end wall clock minute without landing an hour early or late.
    candidate += Math.min(left, 60) * 60_000;
  }
  return quietMinutesLeft(candidate, quiet, clock) > 0 ? null : candidate;
}

/**
 * The alerts to hold on the server for this ring: soonest first, at most six, at most three on
 * one day of the player's calendar. Never schedules from an invalid or non-real-time clock
 * mapping, resolves DST quiet transitions cleanly, and deduplicates ring-wide and repeated events.
 */
export function planAlerts(
  lines: readonly UpcomingLine[],
  ring: { readonly name: string; readonly lightKind: LightKind; readonly realTime?: boolean },
  settings: AlertSettings,
  nowMs: number,
  clock: LocalClock = {},
  room = MAX_PENDING_ALERTS,
): PlannedAlert[] {
  if (ring.realTime === false || !Number.isFinite(nowMs) || nowMs < 0) return [];
  const out: PlannedAlert[] = [];
  const seenKeys = new Set<string>();
  const seenRingWide = new Set<string>();
  const seenPlaceWindows = new Set<string>();

  for (const line of lines) {
    if (
      !settings.kinds.includes(line.kind) ||
      line.inProgress ||
      line.startMs === null ||
      !Number.isFinite(line.startMs) ||
      line.startMs < 0
    ) {
      continue;
    }
    const template = templateFor(line, ring.lightKind);
    if (template === null) continue;
    // A season turn is a moment that starts something lasting: say so when it happens.
    let atMs = line.ringWide ? line.startMs : line.startMs - ALERT_LEAD_MS;
    if (!Number.isFinite(atMs)) continue;
    const quietLeft = quietMinutesLeft(atMs, settings.quiet, clock);
    if (quietLeft > 0) {
      if (!line.ringWide) continue;
      const moved = advancePastQuiet(atMs, settings.quiet, clock);
      if (moved === null) continue;
      atMs = moved;
    }
    atMs = Math.floor(atMs / 60_000) * 60_000;
    if (atMs < nowMs + MIN_AHEAD_MS || atMs > nowMs + MAX_AHEAD_MS) continue;

    const key = `${ring.name}|${line.key}|${template}`;
    const timeBucket = Math.round(atMs / SAME_ALERT_MS);
    const ringWideSig = `${ring.name}|${template}|${timeBucket}`;
    const placeSig = `${ring.name}|${line.placeId}|${template}|${timeBucket}`;
    if (seenKeys.has(key) || seenPlaceWindows.has(placeSig)) continue;
    if (line.ringWide && seenRingWide.has(ringWideSig)) continue;

    seenKeys.add(key);
    seenPlaceWindows.add(placeSig);
    if (line.ringWide) seenRingWide.add(ringWideSig);

    out.push({
      key,
      atMs,
      template,
      ring: ring.name,
      place: placeFor(line),
    });
  }
  out.sort((a, b) => a.atMs - b.atMs || a.key.localeCompare(b.key));
  const perDay = new Map<number, number>();
  const kept: PlannedAlert[] = [];
  for (const alert of out) {
    if (kept.length >= Math.max(0, room)) break;
    const day = localDay(alert.atMs, clock);
    const n = perDay.get(day) ?? 0;
    if (n >= MAX_ALERTS_PER_DAY) continue;
    perDay.set(day, n + 1);
    kept.push(alert);
  }
  return kept;
}

export interface Reconciled {
  /** Already on the server and still right. */
  readonly keep: readonly ScheduledAlert[];
  /** On the server but no longer true (moved, unwanted, or duplicate). */
  readonly cancel: readonly ScheduledAlert[];
  /** Not on the server yet. */
  readonly add: readonly PlannedAlert[];
  /** Other rings' alerts still to come: left alone. */
  readonly elsewhere: readonly ScheduledAlert[];
}

/** Compares what this ring should have with what the server holds for this browser. */
export function reconcile(
  planned: readonly PlannedAlert[],
  scheduled: readonly ScheduledAlert[],
  ringName: string,
  nowMs: number,
): Reconciled {
  const keep: ScheduledAlert[] = [];
  const cancel: ScheduledAlert[] = [];
  const elsewhere: ScheduledAlert[] = [];
  const wanted = new Map(planned.map((p) => [p.key, p]));
  const keptKeys = new Set<string>();
  for (const s of scheduled) {
    // Its time has come: the server sent it (or dropped it) and deleted it.
    if (!Number.isFinite(s.atMs) || s.atMs <= nowMs) continue;
    if (s.ring !== ringName) {
      elsewhere.push(s);
      continue;
    }
    const plan = wanted.get(s.key);
    if (plan && !keptKeys.has(s.key) && Math.abs(plan.atMs - s.atMs) <= SAME_ALERT_MS) {
      keep.push(s);
      keptKeys.add(s.key);
      wanted.delete(s.key);
    } else {
      cancel.push(s);
    }
  }
  const room = Math.max(0, MAX_PENDING_ALERTS - keep.length - elsewhere.length);
  return { keep, cancel, add: [...wanted.values()].slice(0, room), elsewhere };
}
