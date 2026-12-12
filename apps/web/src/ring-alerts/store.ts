// What this browser remembers about notifications (task web-ring-alerts, #4907): which kinds
// are on, quiet hours, and the ids of the alerts the server holds. One localStorage item.
import type { UpcomingKind } from '@arcward/sim';
import { ALERT_KINDS, type AlertSettings, DEFAULT_QUIET, type ScheduledAlert } from './model.ts';

export const RING_ALERTS_STORAGE_KEY = 'arcward.ring-alerts.v1';

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export interface AlertsState extends AlertSettings {
  readonly scheduled: readonly ScheduledAlert[];
  /** The install prompt has been offered: it is offered once. */
  readonly installOffered: boolean;
}

export const EMPTY_STATE: AlertsState = {
  kinds: [],
  quiet: DEFAULT_QUIET,
  scheduled: [],
  installOffered: false,
};

function minutes(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < 1440
    ? value
    : fallback;
}

export function loadAlertsState(storage: StorageLike | null): AlertsState {
  if (!storage) return EMPTY_STATE;
  let raw: unknown;
  try {
    const text = storage.getItem(RING_ALERTS_STORAGE_KEY);
    if (!text || text.length > 8192) return EMPTY_STATE;
    raw = JSON.parse(text);
  } catch {
    return EMPTY_STATE;
  }
  if (typeof raw !== 'object' || raw === null) return EMPTY_STATE;
  const rec = raw as Record<string, unknown>;
  const kinds = Array.isArray(rec.kinds)
    ? ALERT_KINDS.filter((k) => (rec.kinds as unknown[]).includes(k))
    : [];
  const q = Array.isArray(rec.quiet) ? rec.quiet : [];
  const scheduled: ScheduledAlert[] = [];
  for (const item of Array.isArray(rec.scheduled) ? rec.scheduled.slice(0, 12) : []) {
    if (typeof item !== 'object' || item === null) continue;
    const s = item as Record<string, unknown>;
    if (
      typeof s.id === 'string' &&
      s.id.length <= 64 &&
      typeof s.key === 'string' &&
      s.key.length <= 256 &&
      typeof s.ring === 'string' &&
      s.ring.length <= 64 &&
      typeof s.atMs === 'number' &&
      Number.isFinite(s.atMs)
    ) {
      scheduled.push({ id: s.id, key: s.key, ring: s.ring, atMs: s.atMs });
    }
  }
  return {
    kinds: kinds as UpcomingKind[],
    quiet: [minutes(q[0], DEFAULT_QUIET[0]), minutes(q[1], DEFAULT_QUIET[1])],
    scheduled,
    installOffered: rec.installOffered === true,
  };
}

/** False when the browser would not save. */
export function saveAlertsState(storage: StorageLike | null, state: AlertsState): boolean {
  if (!storage) return false;
  try {
    storage.setItem(
      RING_ALERTS_STORAGE_KEY,
      JSON.stringify({
        v: 1,
        kinds: state.kinds,
        quiet: state.quiet,
        scheduled: state.scheduled,
        installOffered: state.installOffered,
      }),
    );
    return true;
  } catch {
    return false;
  }
}
