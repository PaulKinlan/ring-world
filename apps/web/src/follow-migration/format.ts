// Words, times and distances for following a migration (#4948, design 58). Stage windows are
// shown in the reader's own time zone: a journey is a real-time thing.
import { featureName } from '@arcward/address';
import type { Journey, JourneyStage, JourneyStageKind } from '@arcward/worldgen';

export interface LocalWindowOptions {
  /** IANA zone; the browser's own when absent. */
  readonly timeZone?: string;
  readonly locale?: string;
  /** "Today" is judged from this moment; `Date.now()` when absent. */
  readonly nowMs?: number;
}

interface LocalParts {
  readonly day: string;
  readonly weekday: string;
  readonly time: string;
}

function localParts(ms: number, opts: LocalWindowOptions): LocalParts | null {
  try {
    const fmt = new Intl.DateTimeFormat(opts.locale ?? 'en-GB', {
      ...(opts.timeZone ? { timeZone: opts.timeZone } : {}),
      weekday: 'short',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    const got: Record<string, string> = {};
    for (const part of fmt.formatToParts(new Date(ms))) got[part.type] = part.value;
    return {
      day: `${got.year}-${got.month}-${got.day}`,
      weekday: got.weekday ?? '',
      time: `${got.hour}:${got.minute}`,
    };
  } catch {
    return null;
  }
}

/**
 * A window as local clock times: "18:40 to 20:10". The day is named when the window does not
 * start today ("Sun 03:40 to 05:10") and again when it ends on another day
 * ("23:30 to Sun 01:00"). Empty for times that are not numbers.
 */
export function formatLocalWindow(
  startMs: number,
  endMs: number,
  opts: LocalWindowOptions = {},
): string {
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return '';
  const start = localParts(startMs, opts);
  const end = localParts(endMs, opts);
  const today = localParts(opts.nowMs ?? Date.now(), opts);
  if (!start || !end || !today) return '';
  const from = start.day === today.day ? start.time : `${start.weekday} ${start.time}`;
  const to = end.day === start.day ? end.time : `${end.weekday} ${end.time}`;
  return `${from} to ${to}`;
}

/** How long until something `seconds` away: "in 45 min", "in 2 h 5 min", "in 2 days", "now". */
export function formatIn(seconds: number): string {
  if (!Number.isFinite(seconds)) return '';
  if (seconds <= 0) return 'now';
  if (seconds < 60) return 'in under a minute';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `in ${minutes} min`;
  if (minutes < 48 * 60) {
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    return m === 0 ? `in ${h} h` : `in ${h} h ${m} min`;
  }
  return `in ${Math.round(seconds / 86_400)} days`;
}

export function formatHerdDistance(m: number): string {
  if (!Number.isFinite(m) || m < 0) return '';
  if (m < 1000) return `${Math.round(m)} m`;
  if (m < 100_000) return `${(m / 1000).toFixed(1)} km`;
  return `${Math.round(m / 1000).toLocaleString('en')} km`;
}

const STAGE_WORDS: Record<JourneyStageKind, string> = {
  wintering: 'The wintering grounds',
  crossing: 'The crossing',
  pass: 'The pass',
  gathering: 'The gathering',
  'summer-grounds': 'The summer grounds',
  'winter-refuge': 'The winter refuge',
};

/** "The crossing at <named place>" when the stage has one, else "... in <province>". */
export function stageLabel(stage: JourneyStage): string {
  const what = STAGE_WORDS[stage.kind] ?? 'The herd';
  if (typeof stage.featureKind === 'string' && typeof stage.nameSeed === 'number') {
    return `${what} at ${featureName(stage.featureKind, stage.nameSeed)}`;
  }
  return stage.province ? `${what} in ${stage.province}` : what;
}

/** A journey is named by where the herd winters and where it summers. */
export function journeyTitle(journey: Journey): string {
  const stages = journey.stages;
  const from = stages[0]?.province ?? '';
  const summer = stages.find((s) => s.kind === 'summer-grounds') ?? stages[stages.length - 1];
  const to = summer?.province ?? '';
  if (!from && !to) return 'A migration';
  if (!to || from === to) return `Around ${from || to}`;
  if (!from) return `To ${to}`;
  return `${from} to ${to}`;
}

/**
 * Which way a place lies from where the player is looking. `ds`, `du` are metres along the
 * ring and across it; yaw 0 looks along +s and grows towards +u, which is on the right.
 */
export function bearingWords(ds: number, du: number, yawRad: number): string {
  if (!Number.isFinite(ds) || !Number.isFinite(du) || !Number.isFinite(yawRad)) return '';
  if (Math.hypot(ds, du) < 1) return 'here';
  let a = Math.atan2(du, ds) - yawRad;
  a = Math.atan2(Math.sin(a), Math.cos(a));
  const quarter = Math.PI / 4;
  if (Math.abs(a) <= quarter) return 'ahead';
  if (Math.abs(a) >= 3 * quarter) return 'behind you';
  return a > 0 ? 'to your right' : 'to your left';
}
