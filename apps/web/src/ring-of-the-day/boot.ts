// The "Today's ring" card (task web-ring-of-the-day, design 51), loaded on demand by
// `?flags=ring-of-the-day`. Says which ring is today's, what kind it is and how long until
// the next one in the player's own time; offers the way there and the calendar of past
// days. No streaks and nothing lost by missing a day (design 51).

import { dayOf, msUntilNextDay, ringOfTheDay } from '@arcward/address';
import type { RingKey } from '@arcward/core';
import { CLASS_ATMOSPHERE_FLAG, ringKey } from '@arcward/ringspec';
import type { App } from '../app.ts';
import type { AtlasRingSummary } from '../atlas-store/validate.ts';
import { POSTCARD_CAPTURED_EVENT } from '../postcard/overlay.ts';
import { type CalendarHandle, openCalendar } from './calendar.ts';
import {
  formatCountdown,
  formatDayLong,
  kindLabel,
  localTurnTime,
  progressText,
  ringTitle,
} from './model.ts';
import {
  createDayPostcardsStore,
  type DayPostcardsSource,
  type DayPostcardsStore,
  type DayPostcardThumbnail,
  resolvePostcardCaptureDay,
} from './postcards.ts';
import { dayRingKey, type ProgressSource, readProgress } from './progress.ts';
import { dayHref, lastDayArrival, markedDay } from './route.ts';
import { acquireRingOfTheDayStyle } from './style.ts';

export interface RingOfTheDayController {
  readonly element: HTMLElement;
  /** Redraws from the clock and the page's address (the timer calls this too). */
  refresh(): void;
  setCollapsed(nextCollapsed: boolean): void;
  openCalendar(): CalendarHandle | undefined;
  stop(): void;
}

export interface AttachRingOfTheDayOptions {
  readonly doc?: Document;
  readonly win?: Window;
  /** The clock, ms since the epoch. Default `Date.now`. */
  readonly now?: () => number;
  /** How often the countdown is redrawn, ms. 0 turns the timer off (tests). Default 20 s. */
  readonly tickMs?: number;
  /** Where saved atlases are read from. Default: the atlas store's database. `null`: none. */
  readonly progressSource?: ProgressSource | null;
  /** Where day postcard thumbnails are read/saved. Default: IndexedDB store. `null`: none. */
  readonly postcardSource?: DayPostcardsSource | DayPostcardsStore | null;
  readonly locale?: string;
  readonly timeZone?: string;
}

const DEFAULT_TICK_MS = 20_000;

function el<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = doc.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

async function defaultProgress(): Promise<ReadonlyMap<RingKey, AtlasRingSummary>> {
  try {
    const { createAtlasStore } = await import('../atlas-store/store.ts');
    const store = createAtlasStore({ eventTarget: null });
    try {
      return await readProgress(store);
    } finally {
      store.dispose();
    }
  } catch {
    return new Map();
  }
}

export function attachRingOfTheDay(
  app: App,
  options: AttachRingOfTheDayOptions = {},
): RingOfTheDayController {
  const doc = options.doc ?? document;
  const win = options.win ?? window;
  const now = options.now ?? Date.now;
  const { locale, timeZone } = options;
  const releaseStyle = acquireRingOfTheDayStyle(doc);
  const classAtmosphere = Array.isArray(app.flags) && app.flags.includes(CLASS_ATMOSPHERE_FLAG);
  const keyForDay = (date: string): RingKey => dayRingKey(date, classAtmosphere);
  const loadProgress = (): Promise<ReadonlyMap<RingKey, AtlasRingSummary>> =>
    options.progressSource === undefined ? defaultProgress() : readProgress(options.progressSource);

  let ownedPostcardStore: DayPostcardsStore | undefined;
  const getPostcardStore = (): DayPostcardsSource | DayPostcardsStore | null => {
    if (options.postcardSource !== undefined) return options.postcardSource;
    ownedPostcardStore ??= createDayPostcardsStore({ now });
    return ownedPostcardStore;
  };
  const loadPostcards = async (): Promise<ReadonlyMap<string, readonly DayPostcardThumbnail[]>> => {
    const source = getPostcardStore();
    if (!source) return new Map();
    try {
      return await source.loadAll();
    } catch {
      return new Map();
    }
  };

  let stopped = false;
  let collapsed = false;
  let calendar: CalendarHandle | undefined;
  /** Finds in the atlas of the ring the page is on: the saved count, then live updates. */
  let liveEntries: number | undefined;
  let liveKey: RingKey | undefined;

  const card = el(doc, 'aside', 'aw-rotd');
  card.setAttribute('aria-label', 'Ring of the day');
  const head = el(doc, 'div', 'aw-rotd-head');
  const eyebrow = el(doc, 'span', 'aw-rotd-eyebrow');
  const count = el(doc, 'span', 'aw-rotd-count');
  const toggle = el(doc, 'button', 'aw-rotd-btn aw-rotd-x');
  toggle.type = 'button';
  head.append(eyebrow, count, toggle);
  const body = el(doc, 'div', 'aw-rotd-body');
  const note = el(doc, 'p', 'aw-rotd-note');
  note.setAttribute('role', 'status');
  const name = el(doc, 'p', 'aw-rotd-name');
  const meta = el(doc, 'div', 'aw-rotd-meta');
  const dot = el(doc, 'span', 'aw-rotd-dot');
  dot.setAttribute('aria-hidden', 'true');
  const kind = el(doc, 'span', 'aw-rotd-kind');
  meta.append(dot, kind);
  const progress = el(doc, 'span', 'aw-rotd-progress');
  const actions = el(doc, 'div', 'aw-rotd-actions');
  const visit = el(doc, 'a', 'aw-rotd-btn');
  visit.setAttribute('data-primary', '');
  const past = el(doc, 'button', 'aw-rotd-btn', 'Past days');
  past.type = 'button';
  actions.append(visit, past);
  // Three short rows, so the card fits between the ring panel and the time panel.
  const main = el(doc, 'div', 'aw-rotd-main');
  main.append(name, actions);
  meta.append(progress);
  body.append(note, main, meta);
  card.append(head, body);

  const currentRing = (): string => (typeof app.address?.ring === 'string' ? app.address.ring : '');
  const currentKey = (): RingKey | undefined => {
    try {
      return app.spec ? ringKey(app.spec) : undefined;
    } catch {
      return undefined;
    }
  };

  const refresh = (): void => {
    if (stopped) return;
    const t = now();
    const today = dayOf(t);
    const todays = ringOfTheDay(today);
    const ring = currentRing();
    const onToday = ring === todays.ring;
    // A past day opened by its link: the card is about that day, with the way to today's.
    const marked = onToday ? undefined : markedDay(win.location.hash, ring);
    const shown = marked ? ringOfTheDay(marked) : todays;
    const here = onToday || marked !== undefined;

    eyebrow.textContent = marked ? `Ring of ${formatDayLong(marked, locale)}` : "Today's ring";
    count.textContent = collapsed
      ? ''
      : `Next in ${formatCountdown(msUntilNextDay(t))} · at ${localTurnTime(t, locale, timeZone)}`;
    count.title =
      'The next ring arrives at this time on your clock (00:00 UTC, the same moment for everyone)';
    toggle.textContent = collapsed ? '▸' : '×';
    toggle.setAttribute('aria-label', collapsed ? "Show today's ring" : "Hide today's ring");
    toggle.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
    if (collapsed) card.setAttribute('data-collapsed', '');
    else card.removeAttribute('data-collapsed');

    const arrival = lastDayArrival();
    if (arrival?.refused === 'future' && arrival.date === today) {
      note.textContent = `${formatDayLong(arrival.asked ?? '', locale) || 'That day'} is not here yet. This is today's ring.`;
      note.hidden = false;
    } else if (arrival?.refused === 'not-a-date' && arrival.date === today) {
      note.textContent = "That link was not for a day we know. This is today's ring.";
      note.hidden = false;
    } else {
      note.hidden = true;
    }

    name.textContent = ringTitle(shown.ring);
    dot.dataset.kind = shown.kind;
    kind.textContent = here ? `${kindLabel(shown.kind)} · you are here` : kindLabel(shown.kind);
    card.dataset.here = here ? 'true' : 'false';
    card.dataset.date = shown.date;

    if (here) {
      const key = currentKey();
      if (key !== liveKey) {
        liveKey = key;
        liveEntries = undefined;
      }
      progress.textContent = `· ${progressText(liveEntries)}`;
      progress.hidden = false;
    } else {
      progress.hidden = true;
    }

    if (onToday) {
      visit.hidden = true;
    } else {
      visit.hidden = false;
      visit.textContent = marked ? "Today's ring" : 'Go there';
      visit.href = dayHref(today, win.location.search);
      visit.setAttribute('aria-label', `Go to today's ring, ${ringTitle(todays.ring)}`);
    }
  };

  const showCalendar = (): CalendarHandle | undefined => {
    if (stopped) return undefined;
    if (calendar) return calendar;
    try {
      app.exitPointerLock?.();
    } catch {
      // The cursor is already free.
    }
    const today = dayOf(now());
    const ring = currentRing();
    const selected = ring === ringOfTheDay(today).ring ? today : markedDay(win.location.hash, ring);
    calendar = openCalendar({
      doc,
      today,
      ...(selected ? { selected, here: selected } : {}),
      search: win.location.search,
      progress: loadProgress(),
      postcards: loadPostcards(),
      keyForDay,
      ...(locale ? { locale } : {}),
      onClose: () => {
        calendar = undefined;
        if (!stopped) past.focus?.();
      },
    });
    return calendar;
  };

  toggle.addEventListener('click', () => {
    collapsed = !collapsed;
    refresh();
  });
  past.addEventListener('click', () => {
    showCalendar();
  });

  // Finds on the ring the page is on: the saved count first, then the sim's live atlas.
  void loadProgress().then((saved) => {
    if (stopped || liveEntries !== undefined) return;
    const key = currentKey();
    const entries = key ? saved.get(key)?.entries : undefined;
    if (entries !== undefined) {
      liveKey = key;
      liveEntries = entries;
      refresh();
    }
  });
  const offAtlas = app.sim?.on?.('atlas', (msg) => {
    const snap = msg?.snapshot;
    if (stopped || !snap || snap.ringKey !== currentKey() || !Array.isArray(snap.entries)) return;
    liveKey = snap.ringKey;
    liveEntries = snap.entries.length;
    refresh();
  });
  const offRing = app.onRingChange?.(() => {
    liveEntries = undefined;
    liveKey = undefined;
    // The page's address is updated just after listeners run.
    win.setTimeout(refresh, 0);
  });
  const onHash = (): void => refresh();
  win.addEventListener('hashchange', onHash);
  const onPostcardCaptured = (ev: Event): void => {
    if (stopped) return;
    const source = getPostcardStore();
    if (!source || !('save' in source) || typeof source.save !== 'function') return;
    const detail = (ev as CustomEvent<unknown>).detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    const { blob, width, height, url } = detail as {
      blob?: unknown;
      width?: unknown;
      height?: unknown;
      url?: unknown;
    };
    if (
      !blob ||
      typeof (blob as { arrayBuffer?: unknown }).arrayBuffer !== 'function' ||
      typeof width !== 'number' ||
      !Number.isFinite(width) ||
      width <= 0 ||
      typeof height !== 'number' ||
      !Number.isFinite(height) ||
      height <= 0 ||
      typeof url !== 'string'
    ) {
      return;
    }
    const date = resolvePostcardCaptureDay({
      nowMs: now(),
      hash: win.location.hash,
      ringName: currentRing(),
      captureUrl: url,
    });
    if (!date) return;
    void source
      .save(date, { blob: blob as Blob, width, height, url })
      .then((saved) => {
        if (!saved || stopped || !calendar) return;
        return loadPostcards().then((all) => {
          if (!stopped) calendar?.updatePostcards(all);
        });
      })
      .catch(() => {});
  };
  win.addEventListener(POSTCARD_CAPTURED_EVENT, onPostcardCaptured);

  // Sit in the HUD's top-left column when the HUD is there.
  let observer: MutationObserver | undefined;
  const mountInHud = (): boolean => {
    const area = doc.querySelector<HTMLElement>('.aw-area.aw-top-left');
    if (!area) return false;
    if (card.parentElement !== area) {
      // Straight under the ring panel, above the controls hint: on a short window the
      // bottom of this column is covered by the time panel, the top is not.
      const ringPanel = area.querySelector(':scope > .aw-p-ring-picker');
      if (ringPanel) ringPanel.after(card);
      else area.append(card);
    }
    observer?.disconnect();
    observer = undefined;
    return true;
  };
  if (!mountInHud()) {
    doc.body.append(card);
    if (typeof MutationObserver !== 'undefined') {
      observer = new MutationObserver(() => {
        if (stopped) observer?.disconnect();
        else mountInHud();
      });
      observer.observe(doc.body, { childList: true, subtree: true });
    }
  }

  refresh();
  const setCollapsed = (nextCollapsed: boolean): void => {
    if (stopped) return;
    collapsed = Boolean(nextCollapsed);
    refresh();
  };
  const onOpenTool = (ev: Event): void => {
    if (stopped) return;
    ev.preventDefault();
    setCollapsed(false);
    const detail = (ev as CustomEvent<{ readonly openCalendar?: boolean } | undefined>).detail;
    if (detail?.openCalendar === true) showCalendar();
    else past.focus?.();
  };
  doc.addEventListener?.('arcward:open-ring-of-the-day', onOpenTool);
  const tickMs = options.tickMs ?? DEFAULT_TICK_MS;
  const timer = tickMs > 0 ? win.setInterval(refresh, tickMs) : undefined;

  return {
    element: card,
    refresh,
    setCollapsed,
    openCalendar: showCalendar,
    stop() {
      if (stopped) return;
      stopped = true;
      if (timer !== undefined) win.clearInterval(timer);
      observer?.disconnect();
      observer = undefined;
      doc.removeEventListener?.('arcward:open-ring-of-the-day', onOpenTool);
      win.removeEventListener('hashchange', onHash);
      win.removeEventListener(POSTCARD_CAPTURED_EVENT, onPostcardCaptured);
      offAtlas?.();
      offRing?.();
      calendar?.close();
      ownedPostcardStore?.dispose();
      ownedPostcardStore = undefined;
      card.remove();
      releaseStyle();
    },
  };
}
