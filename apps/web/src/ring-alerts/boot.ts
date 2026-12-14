// Notifications for the Upcoming list (task web-ring-alerts, #4907, design 46, idea W6): the
// player presses "Notify me" on an event; only then does the browser ask for permission. On
// each visit the next few events are scheduled on the server and stale ones are cancelled.
// One press turns it all off and deletes the subscription on the server.
import { obs } from '@arcward/obs';
import type { UpcomingKind } from '@arcward/sim';
import type { UpcomingAlerts, UpcomingAlertsRing } from '../upcoming/boot.ts';
import type { UpcomingLine } from '../upcoming/model.ts';
import { createPushApi, type PushApi, type SubscriptionJson } from './client.ts';
import {
  ALERT_KINDS,
  KIND_WORDS,
  type LocalClock,
  MAX_PENDING_ALERTS,
  planAlerts,
  reconcile,
  type ScheduledAlert,
} from './model.ts';
import { browserPushPlatform, type PushPlatform } from './platform.ts';
import { type AlertsState, loadAlertsState, type StorageLike, saveAlertsState } from './store.ts';

export const NEEDS_REAL_TIME =
  'Notifications need the ring to keep real time: turn on "ring-real-time" in Flags.';
export const NOT_SUPPORTED = 'This browser cannot show notifications for the game.';
export const BLOCKED =
  "Notifications are blocked for this site. Allow them in the browser's site settings.";
export const DECLINED = 'No notifications, then. Press "Notify me" again any time.';
export const NOT_SET_UP = 'Notifications are not set up on the server yet.';
export const NO_WORKER =
  'Notifications need the installed or deployed game: this page has no background worker.';
export const SERVER_REFUSED = 'The server would not take the notification just now.';
export const ALL_OFF = 'All notifications are off and this browser is forgotten by the server.';

export interface RingAlertsOptions {
  readonly platform?: PushPlatform;
  readonly api?: PushApi;
  /** Default localStorage. `null`: remember nothing. */
  readonly storage?: StorageLike | null;
  readonly now?: () => number;
  readonly clock?: LocalClock;
}

export interface RingAlertsController extends UpcomingAlerts {
  readonly state: AlertsState;
  /** True when there is something to turn off. */
  readonly active: boolean;
  setKind(kind: UpcomingKind, on: boolean): Promise<string>;
  setQuiet(startMin: number, endMin: number): void;
  turnAllOff(): Promise<string>;
  /** True when the install button should show: offered once, after a place is watched. */
  readonly installOffer: boolean;
  install(): Promise<boolean>;
  /** Resolves when scheduling that is under way has finished. */
  settled(): Promise<void>;
}

function defaultStorage(): StorageLike | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export function createRingAlerts(options: RingAlertsOptions = {}): RingAlertsController {
  const platform = options.platform ?? browserPushPlatform();
  const api = options.api ?? createPushApi();
  const storage = options.storage === undefined ? defaultStorage() : options.storage;
  const now = options.now ?? Date.now;
  const clock = options.clock ?? {};

  let state = loadAlertsState(storage);
  let stopped = false;
  let lastLines: readonly UpcomingLine[] = [];
  let ring: UpcomingAlertsRing | undefined;
  let installOffer = false;
  let queue: Promise<void> = Promise.resolve();
  const listeners: (() => void)[] = [];

  const commit = (next: AlertsState): void => {
    state = next;
    saveAlertsState(storage, state);
    for (const fn of listeners) fn();
  };

  /** Kinds count only while the browser would actually show a notification. */
  const live = (): boolean => platform.supported() && platform.permission() === 'granted';

  // Opening the game is reading the news: the badge goes.
  platform.clearBadge();

  /** One at a time, so two refreshes never schedule the same alert twice. */
  const enqueue = (work: () => Promise<void>): Promise<void> => {
    queue = queue.then(work, work).catch((err: unknown) => {
      obs.error(err, { kind: 'ring-alerts.sync' });
    });
    return queue;
  };

  const sync = async (): Promise<void> => {
    if (stopped || !ring || !ring.realTime || !live()) return;
    if (state.kinds.length === 0 && state.scheduled.length === 0) return;
    const sub = await platform.subscription();
    if (stopped || !sub) return;
    const nowMs = now();
    const planned = planAlerts(lastLines, ring, state, nowMs, clock);
    const diff = reconcile(planned, state.scheduled, ring.name, nowMs);
    if (
      diff.cancel.length === 0 &&
      diff.add.length === 0 &&
      diff.keep.length + diff.elsewhere.length === state.scheduled.length
    ) {
      return;
    }
    const scheduled: ScheduledAlert[] = [...diff.elsewhere, ...diff.keep];
    for (const old of diff.cancel) {
      // If the cancel does not arrive, keep the id and try again on the next refresh.
      if (!(await api.cancel(sub, old.id))) scheduled.push(old);
    }
    for (const alert of diff.add) {
      if (scheduled.length >= MAX_PENDING_ALERTS) break;
      const result = await api.schedule(sub, alert);
      if (result.ok) {
        scheduled.push({ id: result.id, key: alert.key, ring: alert.ring, atMs: alert.atMs });
        continue;
      }
      if (result.reason === 'gone') {
        // The server forgot this browser (an idle sweep, a new signing key): tell it again.
        if (!(await api.subscribe(sub))) break;
        const again = await api.schedule(sub, alert);
        if (again.ok) {
          scheduled.push({ id: again.id, key: alert.key, ring: alert.ring, atMs: alert.atMs });
        }
        continue;
      }
      if (result.reason === 'full' || result.reason === 'offline') break;
    }
    if (stopped) return;
    scheduled.sort((a, b) => a.atMs - b.atMs);
    commit({ ...state, scheduled });
  };

  const ensureSubscribed = async (): Promise<SubscriptionJson | string> => {
    let sub = await platform.subscription();
    if (!sub) {
      const key = await api.publicKey();
      if (key === null) return NOT_SET_UP;
      sub = await platform.subscribe(key);
      if (!sub) return NO_WORKER;
    }
    return (await api.subscribe(sub)) ? sub : SERVER_REFUSED;
  };

  const setKind = async (kind: UpcomingKind, on: boolean): Promise<string> => {
    if (!ALERT_KINDS.includes(kind)) {
      return `Push notifications are not enabled for ${KIND_WORDS[kind] ?? kind} yet; watch them in the calendar.`;
    }
    if (!on) {
      commit({ ...state, kinds: state.kinds.filter((k) => k !== kind) });
      obs.event('ring-alerts.kind', { kind, on: false });
      await enqueue(sync);
      return `No more notifications about ${KIND_WORDS[kind]}.`;
    }
    if (ring && !ring.realTime) return NEEDS_REAL_TIME;
    if (!platform.supported()) return NOT_SUPPORTED;
    let permission = platform.permission();
    if (permission === 'denied') return BLOCKED;
    // The only place the browser's prompt is ever asked for: inside a press.
    if (permission === 'default') permission = await platform.requestPermission();
    if (permission !== 'granted') {
      obs.event('ring-alerts.permission', { result: permission });
      return permission === 'denied' ? BLOCKED : DECLINED;
    }
    const sub = await ensureSubscribed();
    if (typeof sub === 'string') return sub;
    if (!state.kinds.includes(kind)) commit({ ...state, kinds: [...state.kinds, kind] });
    else for (const fn of listeners) fn();
    obs.event('ring-alerts.kind', { kind, on: true });
    await enqueue(sync);
    return `You will be told about ${KIND_WORDS[kind]} at your watched places, about ten minutes ahead.`;
  };

  return {
    get state() {
      return state;
    },
    get active() {
      return state.kinds.length > 0 || state.scheduled.length > 0;
    },
    get installOffer() {
      return installOffer;
    },
    kinds() {
      return new Set(live() ? state.kinds : []);
    },
    press(line) {
      return setKind(line.kind, !(live() && state.kinds.includes(line.kind)));
    },
    setKind,
    setQuiet(startMin, endMin) {
      const ok = (m: number): boolean => Number.isInteger(m) && m >= 0 && m < 1440;
      if (!ok(startMin) || !ok(endMin)) return;
      commit({ ...state, quiet: [startMin, endMin] });
      void enqueue(sync);
    },
    async turnAllOff() {
      const sub = await platform.subscription();
      // Local first: whatever the network does, this browser stops asking for alerts.
      commit({ ...state, kinds: [], scheduled: [] });
      obs.event('ring-alerts.off', {});
      if (sub) {
        const deleted = await api.unsubscribe(sub);
        await platform.unsubscribe();
        if (!deleted) {
          // The browser's subscription is gone, so nothing can arrive; the server will
          // find that out on its first try and delete its row.
          return 'All notifications are off.';
        }
      }
      return ALL_OFF;
    },
    lines(lines, nextRing) {
      lastLines = lines;
      ring = nextRing;
      void enqueue(sync);
    },
    watched() {
      if (state.installOffered || !platform.canInstall()) return;
      installOffer = true;
      commit({ ...state, installOffered: true });
    },
    async install() {
      installOffer = false;
      const accepted = await platform.promptInstall();
      obs.event('ring-alerts.install', { accepted });
      for (const fn of listeners) fn();
      return accepted;
    },
    onChange(redraw) {
      listeners.push(redraw);
    },
    settled() {
      return queue;
    },
    stop() {
      stopped = true;
      listeners.length = 0;
      platform.stop();
    },
  };
}
