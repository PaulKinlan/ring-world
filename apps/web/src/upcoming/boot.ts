// Runtime for `?flags=ring-alerts` (#4905, #5990): Living Ring Calendar + Compact Upcoming
// list + push notifications + Field Guide naturalist coordination.
import type { LightKind, MainToSim, RingPos, RingSpec } from '@arcward/core';
import { dayLengthS } from '@arcward/light';
import { obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import { ringTimeS, type UpcomingKind, upcomingEvents } from '@arcward/sim';
import { SIGNAL_CAIRNS_EVENT, type SignalCairnsPanelDetail } from '@arcward/ui';
import type { App } from '../app.ts';
import { sharedMainRingContext } from '../shared-ring-context.ts';
import { buildCalendar, type CalendarState, type SourceStatus } from './calendar.ts';
import {
  createMigrationForecastClient,
  kindsForFlags,
  offeredPlacesFor,
  placeCandidateRows,
} from './forecast-client.ts';
import {
  buildLines,
  type ClockExplanation,
  explainClockState,
  type GameClock,
  measureRate,
  migrationEvents,
  type PlaceEvents,
  type UpcomingLine,
  type WatchedPlace,
  type WatchSource,
} from './model.ts';
import { mountUpcomingPanel, type UpcomingPanel } from './panel.ts';
import {
  DEFAULT_UPCOMING_PREFS,
  loadUpcomingPrefs,
  loadWatched,
  MAX_WATCHED_PLACES,
  type StorageLike,
  sanitizePlaceName,
  saveUpcomingPrefs,
  saveWatched,
  type UpcomingViewMode,
  type UpcomingViewPrefs,
} from './store.ts';

export { UPCOMING_STYLE_ID } from './panel.ts';

/** Naturalist & field-guide coordination event fired when inspecting/saving a return window (#5987/#5990). */
export const UPCOMING_VISIT_EVENT = 'arcward:upcoming-visit';
/** Event listeners allow Field Guide / Expedition Journal to request watching a habitat spot. */
export const UPCOMING_WATCH_REQUEST_EVENT = 'arcward:upcoming-watch-request';

export const UPCOMING_TICK_MS = 60_000;
const WAITING_TICK_MS = 2_000;
const RATE_SAMPLE_MS = 1_000;
const THREE_DAYS_S = 3 * 86_400;
export const MIGRATION_FORECAST_TIMEOUT_MS = 2_000;
const CALENDAR_MAX_PER_KIND = 16;

export interface AttachUpcomingOptions {
  readonly doc?: Document;
  readonly now?: () => number;
  readonly storage?: StorageLike | null;
  readonly tickMs?: number;
  readonly rateSampleMs?: number;
  readonly forecastTimeoutMs?: number;
  readonly locale?: string;
  readonly timeZone?: string;
  readonly alerts?: UpcomingAlerts;
}

export interface UpcomingAlertsRing {
  readonly name: string;
  readonly lightKind: LightKind;
  readonly realTime: boolean;
}

export interface UpcomingAlerts {
  readonly element?: HTMLElement;
  kinds(): ReadonlySet<UpcomingKind>;
  press(line: UpcomingLine): Promise<string>;
  lines(lines: readonly UpcomingLine[], ring: UpcomingAlertsRing): void;
  watched(place: WatchedPlace): void;
  onChange(redraw: () => void): void;
  stop(): void;
}

export interface UpcomingController {
  readonly element: HTMLElement;
  refresh(): Promise<void>;
  readonly lines: readonly UpcomingLine[];
  readonly calendar: CalendarState | null;
  readonly clockInfo: ClockExplanation;
  readonly watched: readonly WatchedPlace[];
  setViewMode(mode: UpcomingViewMode): void;
  stop(): void;
}

function posOf(
  app: App,
): { pos: RingPos; timeS: number | null; look?: readonly [number, number] } | null {
  const view = app.readCurrentView?.();
  if (view?.pos) {
    return {
      pos: view.pos,
      timeS: Number.isFinite(view.timeS) ? view.timeS : null,
      look: view.look,
    };
  }
  const live = app.readLiveView?.();
  return live?.pos ? { pos: live.pos, timeS: null, look: live.look } : null;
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
  const now = options.now ?? app.ringNowMs ?? Date.now;
  const storage = options.storage === undefined ? defaultStorage() : options.storage;
  const tickMs = options.tickMs ?? UPCOMING_TICK_MS;
  const rateSampleMs = options.rateSampleMs ?? RATE_SAMPLE_MS;
  const forecastTimeoutMs = options.forecastTimeoutMs ?? MIGRATION_FORECAST_TIMEOUT_MS;
  const fmt = { locale: options.locale, timeZone: options.timeZone };

  let stopped = false;
  let spec: RingSpec | undefined = app.spec;
  let key = spec ? ringKey(spec) : '';
  let watched: WatchedPlace[] = key ? loadWatched(key, storage) : [];
  let prefs: UpcomingViewPrefs = loadUpcomingPrefs(storage);
  let cairns: WatchedPlace[] = [];
  let foundCache: PlaceEvents[] = [];
  let lastClock: GameClock | null = null;
  let lastHorizonS = THREE_DAYS_S;
  let lastEcologyStatus: SourceStatus = 'disabled';
  let lastPreviewing = false;
  let clockInfo: ClockExplanation = explainClockState(null, app.ringRealTime === true);
  let lines: UpcomingLine[] = [];
  let calendar: CalendarState | null = null;
  let ready = false;
  let rate = 1;
  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const forecastClient = createMigrationForecastClient(forecastTimeoutMs);
  const alerts = options.alerts;

  const offered = (): WatchedPlace[] => offeredPlacesFor(spec, cairns, storage);
  const candidates = () => placeCandidateRows(watched, offered());
  const kindsFor = (): UpcomingKind[] => kindsForFlags(app.flags);

  const rebuildCalendar = (): void => {
    if (!spec || !lastClock || !ready) {
      calendar = null;
      return;
    }
    const cur = posOf(app);
    calendar = buildCalendar(
      foundCache,
      {
        spec,
        simCtx: { ring: sharedMainRingContext(spec) },
        horizonS: lastHorizonS,
        viewerPos: cur?.pos ?? null,
        viewerLook: cur?.look ?? null,
        address: app.address,
        kinds: kindsFor(),
        ecologyState: lastEcologyStatus,
        placeFilter: watched.some((p) => p.id === prefs.placeFilter) ? prefs.placeFilter : 'all',
      },
      lastClock,
      fmt,
    );
  };

  const draw = (): void => {
    if (stopped) return;
    panel.update({
      notify: alerts ? { kinds: alerts.kinds() } : undefined,
      lines,
      calendar: calendar ?? undefined,
      clockInfo,
      viewMode: prefs.view,
      calendarEnabled: prefs.calendarEnabled,
      placeFilter: prefs.placeFilter,
      places: candidates(),
      watchedCount: watched.length,
      ready,
    });
  };

  const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

  const refresh = async (): Promise<void> => {
    const mine = ++generation;
    const ringSpec = spec;
    const realTime = app.ringRealTime === true;
    const first = posOf(app);
    if (stopped || !ringSpec || (!realTime && (!first || first.timeS === null))) {
      ready = false;
      foundCache = [];
      lines = [];
      calendar = null;
      lastClock = null;
      clockInfo = explainClockState(null, realTime);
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

    const viewAfter = posOf(app);
    lastPreviewing =
      realTime &&
      viewAfter?.timeS !== null &&
      viewAfter?.timeS !== undefined &&
      Math.abs(viewAfter.timeS - clock.nowGameS) > 5;

    const ctx = { ring: sharedMainRingContext(ringSpec) };
    const dayS = dayLengthS(ringSpec);
    const windowS = Math.max(THREE_DAYS_S, Number.isFinite(dayS) ? dayS * 1.25 : 0);
    const kinds = kindsFor();
    const places = watched.slice();
    const flags = Array.isArray(app.flags) ? app.flags : [];
    const migrations = forecastClient.ask(
      app.sim,
      flags,
      places,
      clock.nowGameS,
      clock.nowGameS + windowS,
    );

    let found: PlaceEvents[] = [];
    for (const place of places) {
      const events = upcomingEvents(
        ctx,
        place.pos,
        clock.nowGameS,
        clock.nowGameS + windowS,
        kinds,
        { maxPerKind: CALENDAR_MAX_PER_KIND },
      );
      found.push({ place, events });
      await pause(0);
      if (stopped || mine !== generation) return;
    }

    const { result: forecast, status: ecoStatus } = await migrations;
    if (stopped || mine !== generation) return;
    if (forecast?.available && Array.isArray(forecast.places)) {
      const byId = new Map(forecast.places.map((p) => [p?.id, p?.passings]));
      found = found.map(({ place, events }) => ({
        place,
        events: [...events, ...migrationEvents(place, byId.get(place.id))],
      }));
    }

    ready = true;
    const finalClock: GameClock = { ...clock, nowMs: now() };
    foundCache = found;
    lastClock = finalClock;
    lastHorizonS = windowS;
    lastEcologyStatus = ecoStatus;
    clockInfo = explainClockState(finalClock, realTime, lastPreviewing);
    lines = buildLines(found, ringSpec.light.kind, finalClock, fmt);
    rebuildCalendar();
    draw();

    if (alerts) {
      const ahead = found.map(({ place, events }) => ({
        place,
        events: events.filter((e) => e.startS > finalClock.nowGameS),
      }));
      alerts.lines(buildLines(ahead, ringSpec.light.kind, finalClock, fmt), {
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

  const findPlaceAndPos = (lineOrOccKey: string) => {
    const occ = calendar?.occurrences.find(
      (o) => o.occurrenceId === lineOrOccKey || o.compactKey === lineOrOccKey,
    );
    if (occ && !occ.ringWide) return { pos: occ.pos, label: occ.placeName, occ };
    const line = lines.find((l) => l.key === lineOrOccKey || l.occurrenceId === lineOrOccKey);
    if (line && !line.ringWide) return { pos: line.pos, label: line.placeName, occ: occ ?? null };
    return null;
  };

  const setViewMode = (mode: UpcomingViewMode): void => {
    const nextMode: UpcomingViewMode = prefs.calendarEnabled ? mode : 'compact';
    prefs = { ...prefs, view: nextMode };
    saveUpcomingPrefs(prefs, storage);
    draw();
  };

  const panel: UpcomingPanel = mountUpcomingPanel(doc, {
    onWaypoint(lineKey) {
      const hit = findPlaceAndPos(lineKey);
      if (!hit) return;
      const message: MainToSim = {
        v: 1,
        type: 'setWaypoint',
        pos: hit.pos,
        label: hit.label,
      };
      app.sim?.send(message);
      panel.say(
        hit.occ?.directionText && hit.occ.directionText !== 'Here now'
          ? `Waypoint set on ${hit.label} (${hit.occ.directionText}).`
          : `Waypoint set on ${hit.label}.`,
      );
    },
    onInspectVisit(occurrenceId) {
      const occ = calendar?.occurrences.find((o) => o.occurrenceId === occurrenceId);
      if (!occ) return;
      doc.dispatchEvent(
        new CustomEvent(UPCOMING_VISIT_EVENT, {
          detail: {
            occurrenceId: occ.occurrenceId,
            kind: occ.kind,
            placeId: occ.placeId,
            placeName: occ.placeName,
            pos: occ.pos,
            startS: occ.startS,
            endS: occ.endS,
            detail: occ.detail,
            confidence: occ.confidence,
            estimate: occ.estimate,
          },
        }),
      );
      panel.say(`Return window sent to field notes: ${occ.title}.`);
    },
    onToggleWatch(placeId) {
      const current = watched.find((p) => p.id === placeId);
      if (current) {
        watched = watched.filter((p) => p.id !== placeId);
        lines = lines.filter((l) => l.placeId !== placeId);
        foundCache = foundCache.filter((f) => f.place.id !== placeId);
        if (prefs.placeFilter === placeId) prefs = { ...prefs, placeFilter: 'all' };
        rebuildCalendar();
        panel.say(`No longer watching ${current.name}.`);
        persist();
        draw();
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
    onViewMode: setViewMode,
    onToggleCalendarEnabled() {
      const nextEnabled = !prefs.calendarEnabled;
      prefs = {
        ...prefs,
        calendarEnabled: nextEnabled,
        view: nextEnabled ? 'calendar' : 'compact',
      };
      saveUpcomingPrefs(prefs, storage);
      panel.say(nextEnabled ? 'Living ring calendar enabled.' : 'Using compact Upcoming list.');
      draw();
    },
    onPlaceFilter(placeId) {
      prefs = { ...prefs, placeFilter: placeId };
      saveUpcomingPrefs(prefs, storage);
      rebuildCalendar();
      draw();
    },
    onNotify(lineKey) {
      const line =
        lines.find((l) => l.key === lineKey || l.occurrenceId === lineKey) ??
        (() => {
          const occ = calendar?.occurrences.find(
            (o) => o.occurrenceId === lineKey || o.compactKey === lineKey,
          );
          if (!occ) return undefined;
          return {
            key: occ.compactKey,
            occurrenceId: occ.occurrenceId,
            placeId: occ.placeId,
            placeName: occ.placeName,
            kind: occ.kind,
            detail: occ.detail,
            source: occ.source,
            text: occ.title,
            when: occ.when,
            inProgress: occ.inProgress,
            startMs: occ.startMs,
            pos: occ.pos,
            ringWide: occ.ringWide,
          } satisfies UpcomingLine;
        })();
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

  const onWatchRequest = (e: Event): void => {
    const d = (e as CustomEvent<{ id?: unknown; name?: unknown; source?: unknown; pos?: unknown }>)
      .detail;
    if (!d || typeof d.id !== 'string' || !d.pos || typeof d.pos !== 'object') return;
    const id = d.id.trim().slice(0, 96);
    if (!id) return;
    const pos = d.pos as Record<string, unknown>;
    if (
      typeof pos.ts0 !== 'number' ||
      !Number.isFinite(pos.ts0) ||
      typeof pos.s !== 'number' ||
      !Number.isFinite(pos.s) ||
      typeof pos.u !== 'number' ||
      !Number.isFinite(pos.u) ||
      typeof pos.h !== 'number' ||
      !Number.isFinite(pos.h)
    ) {
      return;
    }
    const source: WatchSource =
      d.source === 'cairn' || d.source === 'pin' || d.source === 'landmark' ? d.source : 'spot';
    watch({
      id,
      name: sanitizePlaceName(d.name, 'Field site'),
      source,
      pos: { ts0: pos.ts0, s: pos.s, u: pos.u, h: pos.h },
    });
  };
  doc.addEventListener(UPCOMING_WATCH_REQUEST_EVENT, onWatchRequest);

  const offRing = app.onRingChange?.((next) => {
    generation++;
    forecastClient.cancelPending();
    spec = next.spec;
    key = spec ? ringKey(spec) : '';
    watched = key ? loadWatched(key, storage) : [];
    prefs = { ...DEFAULT_UPCOMING_PREFS, ...loadUpcomingPrefs(storage), placeFilter: 'all' };
    cairns = [];
    foundCache = [];
    lines = [];
    calendar = null;
    lastClock = null;
    rate = 1;
    ready = false;
    clockInfo = explainClockState(null, app.ringRealTime === true);
    draw();
    void refresh();
  });

  draw();
  void refresh().then(schedule, schedule);

  return {
    element: panel.root,
    refresh,
    setViewMode,
    get lines() {
      return lines;
    },
    get calendar() {
      return calendar;
    },
    get clockInfo() {
      return clockInfo;
    },
    get watched() {
      return watched;
    },
    stop() {
      if (stopped) return;
      stopped = true;
      generation++;
      if (timer !== undefined) clearTimeout(timer);
      forecastClient.dispose();
      doc.removeEventListener(SIGNAL_CAIRNS_EVENT, onCairns);
      doc.removeEventListener(UPCOMING_WATCH_REQUEST_EVENT, onWatchRequest);
      offRing?.();
      alerts?.stop();
      panel.remove();
    },
  };
}
