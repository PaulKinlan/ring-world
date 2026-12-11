// Runtime for `?flags=ring-alerts` (task web-upcoming-panel, #4905, design 46): the "Upcoming"
// panel. Once a minute it asks the sim's search what happens next at each watched place and
// shows the answer on the player's own clock. Nothing is sent anywhere; watched places are
// kept in this browser.
import type { MainToSim, RingPos, RingSpec } from '@arcward/core';
import { dayLengthS } from '@arcward/light';
import { obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import { ringTimeS, type UpcomingKind, upcomingEvents } from '@arcward/sim';
import { SIGNAL_CAIRNS_EVENT, type SignalCairnsPanelDetail } from '@arcward/ui';
import { ECOLOGY_FLAG, WEATHER_FLAG } from '@arcward/worldgen';
import type { App } from '../app.ts';
import { sharedMainRingContext } from '../shared-ring-context.ts';
import { resolveCuratedLandmarks } from '../waypoints/model.ts';
import { loadCustomWaypoints } from '../waypoints/storage.ts';
import {
  buildLines,
  type GameClock,
  measureRate,
  type PlaceEvents,
  type UpcomingLine,
  type WatchedPlace,
} from './model.ts';
import { mountUpcomingPanel, type PlaceRow, type UpcomingPanel } from './panel.ts';
import {
  loadWatched,
  MAX_WATCHED_PLACES,
  type StorageLike,
  sanitizePlaceName,
  saveWatched,
} from './store.ts';

export { UPCOMING_STYLE_ID } from './panel.ts';

/** The list is refreshed each minute (task file). */
export const UPCOMING_TICK_MS = 60_000;
/** Until the game clock can be read (before the first frame) it looks again this often. */
const WAITING_TICK_MS = 2_000;
/** Two readings this far apart measure how fast the game clock runs. */
const RATE_SAMPLE_MS = 1_000;
const THREE_DAYS_S = 3 * 86_400;

export interface AttachUpcomingOptions {
  readonly doc?: Document;
  /** The clock on the wall, ms since 1970. Default `Date.now`. */
  readonly now?: () => number;
  /** Where watched places and pins are read from. Default localStorage. `null`: none. */
  readonly storage?: StorageLike | null;
  /** Refresh period, ms. 0 turns the timer off (tests call `refresh()`). Default one minute. */
  readonly tickMs?: number;
  /** Gap between the two clock readings, ms. 0 skips the second reading (tests). */
  readonly rateSampleMs?: number;
  readonly locale?: string;
  readonly timeZone?: string;
}

export interface UpcomingController {
  readonly element: HTMLElement;
  /** Reads the clock, searches every watched place and redraws. Resolves when drawn. */
  refresh(): Promise<void>;
  readonly lines: readonly UpcomingLine[];
  readonly watched: readonly WatchedPlace[];
  stop(): void;
}

function posOf(app: App): { pos: RingPos; timeS: number | null } | null {
  const view = app.readCurrentView?.();
  if (view?.pos) return { pos: view.pos, timeS: Number.isFinite(view.timeS) ? view.timeS : null };
  const live = app.readLiveView?.();
  return live?.pos ? { pos: live.pos, timeS: null } : null;
}

function defaultStorage(): StorageLike | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export function attachUpcoming(app: App, options: AttachUpcomingOptions = {}): UpcomingController {
  const doc = options.doc ?? document;
  const now = options.now ?? Date.now;
  const storage = options.storage === undefined ? defaultStorage() : options.storage;
  const tickMs = options.tickMs ?? UPCOMING_TICK_MS;
  const rateSampleMs = options.rateSampleMs ?? RATE_SAMPLE_MS;
  const fmt = { locale: options.locale, timeZone: options.timeZone };

  let stopped = false;
  let spec: RingSpec | undefined = app.spec;
  let key = spec ? ringKey(spec) : '';
  let watched: WatchedPlace[] = key ? loadWatched(key, storage) : [];
  let cairns: WatchedPlace[] = [];
  let lines: UpcomingLine[] = [];
  let ready = false;
  let rate = 1;
  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const candidates = (): PlaceRow[] => {
    const rows = new Map<string, PlaceRow>();
    const add = (p: WatchedPlace, isWatched: boolean): void => {
      if (!rows.has(p.id)) {
        rows.set(p.id, { id: p.id, name: p.name, source: p.source, watched: isWatched });
      }
    };
    for (const p of watched) add(p, true);
    for (const p of offered()) add(p, false);
    return [...rows.values()];
  };

  /** Places on this ring the player could watch: cairns, their pins, the ring's landmarks. */
  const offered = (): WatchedPlace[] => {
    if (!spec) return [];
    const out: WatchedPlace[] = [...cairns];
    for (const pin of loadCustomWaypoints(spec.name, spec.ringClass, storage as never)) {
      out.push({
        id: `pin:${pin.id}`,
        name: sanitizePlaceName(pin.name),
        source: 'pin',
        pos: pin.pos,
      });
    }
    for (const lm of resolveCuratedLandmarks(spec)) {
      out.push({ id: lm.id, name: sanitizePlaceName(lm.name), source: 'landmark', pos: lm.pos });
    }
    return out;
  };

  const draw = (): void => {
    if (stopped) return;
    panel.update({ lines, places: candidates(), watchedCount: watched.length, ready });
  };

  const kindsFor = (): UpcomingKind[] => {
    // Design 46 choice RT2: eclipses and season turns first; storms where the weather is on.
    // Migrations need the sim's ecology grid, which this thread cannot see yet (#4905 log).
    const flags = Array.isArray(app.flags) ? app.flags : [];
    const kinds: UpcomingKind[] = ['eclipse', 'first-light'];
    if (flags.includes(WEATHER_FLAG) || flags.includes(ECOLOGY_FLAG)) kinds.push('season-turn');
    if (flags.includes(WEATHER_FLAG)) kinds.push('storm');
    return kinds;
  };

  const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

  const refresh = async (): Promise<void> => {
    const mine = ++generation;
    const ringSpec = spec;
    // Ring time (design 61): events are searched from the ring's real time, which is a fixed
    // function of the clock on the wall. A preview on screen, a pause or a reload changes
    // nothing here, so a listed time holds.
    const realTime = app.ringRealTime === true;
    const first = realTime ? null : posOf(app);
    if (stopped || !ringSpec || (!realTime && (!first || first.timeS === null))) {
      ready = false;
      lines = [];
      draw();
      return;
    }
    const startMs = now();
    let clock: GameClock = realTime
      ? { nowMs: startMs, nowGameS: ringTimeS(ringSpec, startMs), rate: 1 }
      : { nowMs: startMs, nowGameS: first?.timeS ?? 0, rate };
    if (!realTime && rateSampleMs > 0) {
      await pause(rateSampleMs);
      if (stopped || mine !== generation) return;
      const second = posOf(app);
      if (second && second.timeS !== null) {
        rate = measureRate(
          { ms: clock.nowMs, gameS: clock.nowGameS },
          { ms: now(), gameS: second.timeS },
          rate,
        );
        clock = { nowMs: now(), nowGameS: second.timeS, rate };
      }
    }
    const ctx = { ring: sharedMainRingContext(ringSpec) };
    const dayS = dayLengthS(ringSpec);
    // Far enough ahead to always hold the next eclipse, even where a day lasts five of ours.
    const windowS = Math.max(THREE_DAYS_S, Number.isFinite(dayS) ? dayS * 1.25 : 0);
    const kinds = kindsFor();
    const found: PlaceEvents[] = [];
    for (const place of watched.slice()) {
      const events = upcomingEvents(
        ctx,
        place.pos,
        clock.nowGameS,
        clock.nowGameS + windowS,
        kinds,
        { maxPerKind: 2 },
      );
      found.push({ place, events });
      // One place per task: a search is 1 to 3 ms and eight in a row would be a long frame.
      await pause(0);
      if (stopped || mine !== generation) return;
    }
    ready = true;
    lines = buildLines(found, ringSpec.light.kind, { ...clock, nowMs: now() }, fmt);
    draw();
  };

  const schedule = (): void => {
    if (stopped || tickMs <= 0) return;
    timer = setTimeout(
      () => {
        void refresh().then(schedule, schedule);
      },
      ready ? tickMs : Math.min(tickMs, WAITING_TICK_MS),
    );
  };

  const persist = (): void => {
    if (key && !saveWatched(key, watched, storage)) {
      panel.say('This browser would not save your watched places.');
    }
  };

  const watch = (place: WatchedPlace): void => {
    if (watched.some((p) => p.id === place.id)) return;
    if (watched.length >= MAX_WATCHED_PLACES) {
      panel.say(`You can watch ${MAX_WATCHED_PLACES} places. Stop watching one first.`);
      return;
    }
    watched = [...watched, place];
    panel.say(`Watching ${place.name}.`);
    persist();
    obs.event('ring-alerts.watch', { source: place.source, count: watched.length });
    draw();
    void refresh();
  };

  const panel: UpcomingPanel = mountUpcomingPanel(doc, {
    onWaypoint(lineKey) {
      const line = lines.find((l) => l.key === lineKey);
      if (!line) return;
      const message: MainToSim = {
        v: 1,
        type: 'setWaypoint',
        pos: line.pos,
        label: line.placeName,
      };
      app.sim?.send(message);
      panel.say(`Waypoint set on ${line.placeName}.`);
    },
    onToggleWatch(placeId) {
      const current = watched.find((p) => p.id === placeId);
      if (current) {
        watched = watched.filter((p) => p.id !== placeId);
        lines = lines.filter((l) => l.placeId !== placeId);
        panel.say(`No longer watching ${current.name}.`);
        persist();
        draw();
        // A ring-wide line may have hung on the place just dropped: search again.
        void refresh();
        return;
      }
      const place = offered().find((p) => p.id === placeId);
      if (place) watch(place);
    },
    onWatchHere() {
      const at = posOf(app);
      if (!at) {
        panel.say('Not on the ring yet.');
        return;
      }
      let n = 1;
      while (watched.some((p) => p.name === `Spot ${n}`)) n++;
      const pos = { ts0: at.pos.ts0, s: at.pos.s, u: at.pos.u, h: at.pos.h };
      watch({ id: `spot:${now().toString(36)}-${n}`, name: `Spot ${n}`, source: 'spot', pos });
    },
    onOpen(open) {
      if (open) void refresh();
    },
  });

  // Cairns are announced on the document by the signal cairns feature when it is on.
  const onCairns = (e: Event): void => {
    const detail = (e as CustomEvent<SignalCairnsPanelDetail>).detail;
    const items = detail?.active && Array.isArray(detail.cairns) ? detail.cairns : [];
    cairns = items.slice(0, 16).map((c) => ({
      id: `cairn:${c.id}`,
      name: sanitizePlaceName(c.label, 'Cairn'),
      source: 'cairn' as const,
      pos: { ts0: c.pos.ts0, s: c.pos.s, u: c.pos.u, h: c.pos.h },
    }));
    draw();
  };
  doc.addEventListener(SIGNAL_CAIRNS_EVENT, onCairns);

  const offRing = app.onRingChange?.((next) => {
    spec = next.spec;
    key = spec ? ringKey(spec) : '';
    watched = key ? loadWatched(key, storage) : [];
    cairns = [];
    lines = [];
    ready = false;
    draw();
    void refresh();
  });

  draw();
  void refresh().then(schedule, schedule);

  return {
    element: panel.root,
    refresh,
    get lines() {
      return lines;
    },
    get watched() {
      return watched;
    },
    stop() {
      if (stopped) return;
      stopped = true;
      generation++;
      if (timer !== undefined) clearTimeout(timer);
      doc.removeEventListener(SIGNAL_CAIRNS_EVENT, onCairns);
      offRing?.();
      panel.remove();
    },
  };
}
