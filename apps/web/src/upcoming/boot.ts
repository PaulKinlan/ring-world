// Runtime for `?flags=ring-alerts` (task web-upcoming-panel, #4905, design 46): the "Upcoming"
// panel. Once a minute it asks the sim's search what happens next at each watched place and
// shows the answer on the player's own clock. Nothing is sent anywhere; watched places are
// kept in this browser. Migrations need the ecology grid, which lives in the sim worker, so
// those are asked of the worker (`forecastMigrations`, #5053) while this thread searches the rest.
import {
  type LightKind,
  MAX_FORECAST_PLACES,
  type MainToSim,
  type MigrationForecastResult,
  type RingPos,
  type RingSpec,
} from '@arcward/core';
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
  migrationEvents,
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
/** How long a refresh waits for the sim worker's migration forecast before drawing without it. */
export const MIGRATION_FORECAST_TIMEOUT_MS = 2_000;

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
  /** How long to wait for the sim worker's migration forecast, ms. Default 2 s. */
  readonly forecastTimeoutMs?: number;
  readonly locale?: string;
  readonly timeZone?: string;
  /** Notifications for the lines (task web-ring-alerts, #4907). Absent: the list only. */
  readonly alerts?: UpcomingAlerts;
}

export interface UpcomingAlertsRing {
  /** The ring's name as its address carries it. */
  readonly name: string;
  readonly lightKind: LightKind;
  /** Does the ring keep real time (design 61)? Without it a real time means nothing. */
  readonly realTime: boolean;
}

/** What the notifications feature plugs into the list. Lives in `../ring-alerts`. */
export interface UpcomingAlerts {
  /** The settings section shown under the watched places, if any. */
  readonly element?: HTMLElement;
  /** Kinds of event the player has asked to be told about. */
  kinds(): ReadonlySet<UpcomingKind>;
  /** "Notify me" pressed on a line. Resolves to a sentence for the status line. */
  press(line: UpcomingLine): Promise<string>;
  /** The list was searched again: schedule the next alerts, cancel stale ones. */
  lines(lines: readonly UpcomingLine[], ring: UpcomingAlertsRing): void;
  /** The player started watching a place. */
  watched(place: WatchedPlace): void;
  /** Calls `redraw` whenever `kinds()` changes. */
  onChange(redraw: () => void): void;
  stop(): void;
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
  const forecastTimeoutMs = options.forecastTimeoutMs ?? MIGRATION_FORECAST_TIMEOUT_MS;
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
  // Migration forecasts asked of the sim worker and not yet answered, by request id.
  let forecastId = 0;
  const waiting = new Map<
    number,
    {
      resolve: (r: MigrationForecastResult | null) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  let forecastSim: App['sim'];
  let offForecast: (() => void) | undefined;
  const alerts = options.alerts;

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
    panel.update({
      notify: alerts ? { kinds: alerts.kinds() } : undefined,
      lines,
      places: candidates(),
      watchedCount: watched.length,
      ready,
    });
  };

  const kindsFor = (): UpcomingKind[] => {
    // Design 46 choice RT2: eclipses and season turns first; storms where the weather is on.
    // Migrations are not searched here: they need the ecology grid in the sim worker, so
    // `askMigrations` asks the worker for them (#5053).
    const flags = Array.isArray(app.flags) ? app.flags : [];
    const kinds: UpcomingKind[] = ['eclipse', 'first-light'];
    if (flags.includes(WEATHER_FLAG) || flags.includes(ECOLOGY_FLAG)) kinds.push('season-turn');
    if (flags.includes(WEATHER_FLAG)) kinds.push('storm');
    return kinds;
  };

  const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

  const settle = (id: number, result: MigrationForecastResult | null): void => {
    const w = waiting.get(id);
    if (!w) return;
    waiting.delete(id);
    clearTimeout(w.timer);
    w.resolve(result);
  };

  /**
   * Asks the sim worker when migrations pass `places` (#5053). Resolves with its answer, or null
   * when ecology is off, there is no worker to ask, or it has not answered in time.
   */
  const askMigrations = (
    places: readonly WatchedPlace[],
    fromS: number,
    toS: number,
  ): Promise<MigrationForecastResult | null> => {
    const sim = app.sim;
    const flags = Array.isArray(app.flags) ? app.flags : [];
    if (
      places.length === 0 ||
      !flags.includes(ECOLOGY_FLAG) ||
      typeof sim?.send !== 'function' ||
      typeof sim.on !== 'function'
    ) {
      return Promise.resolve(null);
    }
    if (forecastSim !== sim) {
      // One listener per worker channel for the panel's lifetime; a new worker gets a new one.
      offForecast?.();
      forecastSim = sim;
      offForecast = sim.on('migrationForecast', (m) => {
        if (typeof m?.id === 'number') settle(m.id, m);
      });
    }
    const id = ++forecastId;
    return new Promise((resolve) => {
      const timeout = setTimeout(() => settle(id, null), forecastTimeoutMs);
      waiting.set(id, { resolve, timer: timeout });
      const message: MainToSim = {
        v: 1,
        type: 'forecastMigrations',
        id,
        places: places.slice(0, MAX_FORECAST_PLACES).map((p) => ({ id: p.id, pos: p.pos })),
        fromS,
        toS,
        maxPerPlace: 2,
      };
      try {
        sim.send(message);
      } catch {
        settle(id, null);
      }
    });
  };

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
    const places = watched.slice();
    // The worker searches for migrations while this thread searches for everything else.
    const migrations = askMigrations(places, clock.nowGameS, clock.nowGameS + windowS);
    let found: PlaceEvents[] = [];
    for (const place of places) {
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
    const forecast = await migrations;
    if (stopped || mine !== generation) return;
    if (forecast?.available && Array.isArray(forecast.places)) {
      const byId = new Map(forecast.places.map((p) => [p?.id, p?.passings]));
      found = found.map(({ place, events }) => ({
        place,
        events: [...events, ...migrationEvents(place, byId.get(place.id))],
      }));
    }
    ready = true;
    lines = buildLines(found, ringSpec.light.kind, { ...clock, nowMs: now() }, fmt);
    draw();
    if (alerts) {
      // The list shows an event under way instead of the next one of its kind; a notification
      // is about the next one, so notifications get the list with those left out.
      const ahead = found.map(({ place, events }) => ({
        place,
        events: events.filter((e) => e.startS > clock.nowGameS),
      }));
      alerts.lines(buildLines(ahead, ringSpec.light.kind, { ...clock, nowMs: now() }, fmt), {
        name: ringSpec.name,
        lightKind: ringSpec.light.kind,
        realTime,
      });
    }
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
    alerts?.watched(place);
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
    onNotify(lineKey) {
      const line = lines.find((l) => l.key === lineKey);
      if (!line || !alerts) return;
      void alerts.press(line).then(
        (text) => {
          if (!stopped && text) panel.say(text);
        },
        () => {
          if (!stopped) panel.say('Notifications could not be changed just now.');
        },
      );
    },
  });
  if (alerts?.element) panel.addSection(alerts.element);
  alerts?.onChange(() => draw());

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
      for (const id of [...waiting.keys()]) settle(id, null);
      offForecast?.();
      offForecast = undefined;
      doc.removeEventListener(SIGNAL_CAIRNS_EVENT, onCairns);
      offRing?.();
      alerts?.stop();
      panel.remove();
    },
  };
}
