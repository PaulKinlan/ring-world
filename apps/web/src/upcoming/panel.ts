// The "Upcoming" panel & optional Living Ring Calendar (#4905, #5990): plain DOM, text only.
import type { UpcomingKind } from '@arcward/sim';
import type { CalendarState } from './calendar.ts';
import { handleCalendarAgendaKeydown, renderCalendarDays } from './calendar-view.ts';
import type { ClockExplanation, UpcomingLine, WatchSource } from './model.ts';
import { MAX_WATCHED_PLACES, type UpcomingViewMode } from './store.ts';

export const UPCOMING_STYLE_ID = 'aw-upcoming-style';

const CSS = `
.aw-upcoming{pointer-events:auto;box-sizing:border-box;width:min(320px,100%);padding:6px 10px;
  font:13px/1.4 system-ui,sans-serif;color:#e2e8f0;background:rgb(11 15 22 / .90);
  border:1px solid rgb(148 163 184 / .32);border-radius:10px;
  max-height:min(38dvh,340px);overflow-y:auto;overscroll-behavior:contain}
.aw-upcoming[data-view=calendar]{width:min(420px,100%);max-height:min(58dvh,500px)}
.aw-upcoming.aw-upcoming-floating{position:fixed;top:12px;right:12px;z-index:var(--aw-z-hud-pill, 15);
  width:min(320px,calc(100dvw - 24px));max-height:calc(100dvh - 24px);overflow-y:auto}
.aw-upcoming.aw-upcoming-floating[open],.aw-upcoming.aw-upcoming-floating:has(> details[open]){z-index:var(--aw-z-hud-popover, 50)}
.aw-upcoming.aw-upcoming-floating[data-view=calendar]{width:min(420px,calc(100dvw - 24px))}
@media (max-width:640px),(pointer:coarse){
  .aw-upcoming.aw-upcoming button,.aw-upcoming.aw-upcoming summary{min-height:44px;padding:6px 12px}
}
.aw-upcoming summary{cursor:pointer;min-height:28px;display:flex;align-items:center;font-weight:600}
.aw-upcoming button{min-height:30px;padding:4px 10px;font:inherit;color:inherit;cursor:pointer;
  background:rgb(30 41 59 / .88);border:1px solid rgb(148 163 184 / .42);border-radius:7px}
.aw-upcoming button:hover{border-color:#fbbf24}
.aw-upcoming button[aria-pressed=true]{border-color:rgb(251 191 36 / .75);background:rgb(251 191 36 / .18);color:#fef3c7}
.aw-upcoming button:disabled{opacity:.45;cursor:default}
.aw-upcoming button:focus-visible,.aw-upcoming summary:focus-visible,.aw-upcoming .aw-upcoming-entry:focus-visible{
  outline:2px solid #fbbf24;outline-offset:2px}
.aw-upcoming-toolbar,.aw-upcoming-filters{display:flex;flex-wrap:wrap;gap:6px;margin:6px 0}
.aw-upcoming-clock,.aw-upcoming-sources{margin:6px 0;padding:6px 8px;border-radius:8px;
  background:rgb(15 23 42 / .85);border:1px solid rgb(148 163 184 / .22);font-size:12px}
.aw-upcoming-clock[data-status=paused]{border-color:rgb(251 191 36 / .55);color:#fef3c7}
.aw-upcoming-clock-head{font-weight:600;margin:0}
.aw-upcoming-clock-detail{margin:2px 0 0;color:#cbd5e1}
.aw-upcoming-source-list{display:flex;flex-wrap:wrap;gap:4px 8px;list-style:none;margin:0;padding:0}
.aw-upcoming-source[data-status=unavailable],.aw-upcoming-source[data-status=timeout]{color:#fde68a}
.aw-upcoming-source[data-status=disabled]{color:#94a3b8}
.aw-upcoming ol,.aw-upcoming ul{list-style:none;margin:6px 0 2px;padding:0;display:grid;gap:6px}
.aw-upcoming-line{display:grid;grid-template-columns:1fr auto;gap:2px 8px;align-items:center}
.aw-upcoming .aw-upcoming-text{font-weight:550;color:#f8fafc;overflow-wrap:anywhere}
.aw-upcoming .aw-upcoming-when{grid-column:1;color:#cbd5e1;font-variant-numeric:tabular-nums}
.aw-upcoming li[data-now] .aw-upcoming-when{color:#fde68a}
.aw-upcoming-line button{grid-column:2;grid-row:1 / span 2}
.aw-upcoming-line button.aw-upcoming-notify{grid-column:1 / -1;grid-row:auto;justify-self:start}
.aw-upcoming-days{display:grid;gap:10px;margin:6px 0}
.aw-upcoming-day{border-top:1px solid rgb(148 163 184 / .22);padding-top:6px}
.aw-upcoming-day-heading{margin:0 0 4px;font-size:12px;text-transform:uppercase;letter-spacing:.04em;color:#fde68a}
.aw-upcoming-day-places{display:grid;gap:8px}
.aw-upcoming-place-heading{margin:0 0 4px;font-size:12px;font-weight:600;color:#cbd5e1}
.aw-upcoming-entry{display:grid;gap:4px;padding:7px 8px;border-radius:8px;background:rgb(15 23 42 / .82);
  border:1px solid rgb(148 163 184 / .24)}
.aw-upcoming-entry[data-now]{border-color:rgb(251 191 36 / .65)}
.aw-upcoming-entry-head{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
.aw-upcoming-meta{display:flex;flex-wrap:wrap;gap:4px}
.aw-upcoming-chip,.aw-upcoming-badge{font-size:11px;padding:1px 6px;border-radius:999px;
  background:rgb(30 41 59 / .9);border:1px solid rgb(148 163 184 / .28);color:#e2e8f0}
.aw-upcoming-badge-now{border-color:#fbbf24;color:#fef3c7}
.aw-upcoming-badge-overlap{border-color:#38bdf8;color:#e0f2fe}
.aw-upcoming-chip-est{border-style:dashed;color:#fde68a}
.aw-upcoming-directions{font-size:12px;color:#cbd5e1}
.aw-upcoming-actions{display:flex;flex-wrap:wrap;gap:6px;margin-top:2px}
.aw-upcoming .aw-upcoming-hint{margin:6px 0 2px;color:#cbd5e1}
.aw-upcoming [role=status]{margin:6px 0 0;min-height:1.4em;color:#fde68a}
.aw-upcoming .aw-upcoming-places{margin-top:6px;padding-top:4px;border-top:1px solid rgb(148 163 184 / .2)}
.aw-upcoming .aw-upcoming-places summary{font-weight:500}
.aw-upcoming .aw-upcoming-kind{color:#94a3b8}
.aw-upcoming [hidden]{display:none}
html.aw-clean .aw-upcoming,body.aw-clean .aw-upcoming,body:has(.aw-ui.aw-clean) .aw-upcoming{display:none}
@media (max-width:640px){
  .aw-upcoming.aw-upcoming-floating,.aw-upcoming.aw-upcoming-floating[data-view=calendar]{
    left:8px;right:8px;top:8px;width:calc(100dvw - 16px);max-height:min(76dvh,560px)}
  .aw-upcoming button{min-height:44px;padding:6px 12px}
}
@media (forced-colors: active){
  .aw-upcoming button:focus-visible,.aw-upcoming summary:focus-visible,.aw-upcoming .aw-upcoming-entry:focus-visible{
    outline:2px solid Highlight;outline-offset:2px}
}
`;

export const NO_PLACES_HINT = 'Watch a place to see what is about to happen there.';
export const NOTHING_SOON_HINT = 'Nothing notable at your watched places in the forecast window.';
export const WAITING_HINT = "Waiting for the ring's clock.";

const PUSH_ELIGIBLE = new Set<UpcomingKind>([
  'eclipse',
  'first-light',
  'season-turn',
  'storm',
  'migration',
]);

/** A place the player could watch, or already does. */
export interface PlaceRow {
  readonly id: string;
  readonly name: string;
  readonly source: WatchSource;
  readonly watched: boolean;
}

export interface UpcomingPanelState {
  readonly lines: readonly UpcomingLine[];
  readonly calendar?: CalendarState | undefined;
  readonly clockInfo?: ClockExplanation | undefined;
  readonly viewMode?: UpcomingViewMode | undefined;
  readonly calendarEnabled?: boolean | undefined;
  readonly placeFilter?: string | undefined;
  readonly places: readonly PlaceRow[];
  readonly watchedCount: number;
  /** False until the game clock has been read once. */
  readonly ready: boolean;
  /** Notifications (task web-ring-alerts, #4907). Absent: no "Notify me" buttons. */
  readonly notify?: { readonly kinds: ReadonlySet<UpcomingKind> } | undefined;
}

export interface UpcomingPanelHandlers {
  onWaypoint(lineKey: string): void;
  onToggleWatch(placeId: string): void;
  onWatchHere(): void;
  onOpen?(open: boolean): void;
  onNotify?(lineKey: string): void;
  onViewMode?(mode: UpcomingViewMode): void;
  onToggleCalendarEnabled?(): void;
  onPlaceFilter?(placeId: string): void;
  onInspectVisit?(occurrenceId: string): void;
}

export interface UpcomingPanel {
  readonly root: HTMLElement;
  addSection(element: HTMLElement): void;
  update(state: UpcomingPanelState): void;
  say(text: string): void;
  remove(): void;
}

const SOURCE_WORDS: Readonly<Record<WatchSource, string>> = {
  cairn: 'cairn',
  pin: 'pin',
  landmark: 'landmark',
  spot: 'spot',
};

export function mountUpcomingPanel(doc: Document, handlers: UpcomingPanelHandlers): UpcomingPanel {
  if (!doc.getElementById(UPCOMING_STYLE_ID)) {
    const style = doc.createElement('style');
    style.id = UPCOMING_STYLE_ID;
    style.textContent = CSS;
    doc.head.append(style);
  }

  const root = doc.createElement('section');
  root.className = 'aw-upcoming';
  root.setAttribute('aria-label', 'Upcoming');
  const details = doc.createElement('details');
  const summary = doc.createElement('summary');

  const toolbar = doc.createElement('div');
  toolbar.className = 'aw-upcoming-toolbar';
  const calendarBtn = doc.createElement('button');
  calendarBtn.type = 'button';
  calendarBtn.dataset.view = 'calendar';
  calendarBtn.textContent = 'Calendar';
  const compactBtn = doc.createElement('button');
  compactBtn.type = 'button';
  compactBtn.dataset.view = 'compact';
  compactBtn.textContent = 'Compact list';
  const optionalBtn = doc.createElement('button');
  optionalBtn.type = 'button';
  optionalBtn.dataset.action = 'toggle-calendar';
  toolbar.append(calendarBtn, compactBtn, optionalBtn);

  const clockBox = doc.createElement('div');
  clockBox.className = 'aw-upcoming-clock';
  const clockHead = doc.createElement('p');
  clockHead.className = 'aw-upcoming-clock-head';
  const clockDetail = doc.createElement('p');
  clockDetail.className = 'aw-upcoming-clock-detail';
  clockBox.append(clockHead, clockDetail);

  const sourcesBox = doc.createElement('div');
  sourcesBox.className = 'aw-upcoming-sources';
  const sourceList = doc.createElement('ul');
  sourceList.className = 'aw-upcoming-source-list';
  sourcesBox.append(sourceList);

  const filtersBar = doc.createElement('div');
  filtersBar.className = 'aw-upcoming-filters';
  filtersBar.setAttribute('aria-label', 'Filter by watched place');

  const hint = doc.createElement('p');
  hint.className = 'aw-upcoming-hint';
  const list = doc.createElement('ol');
  list.className = 'aw-upcoming-lines';
  const calendarWrap = doc.createElement('div');
  calendarWrap.className = 'aw-upcoming-calendar';
  calendarWrap.setAttribute('role', 'region');
  calendarWrap.setAttribute('aria-label', 'Ring calendar agenda');
  const status = doc.createElement('p');
  status.setAttribute('role', 'status');

  const places = doc.createElement('details');
  places.className = 'aw-upcoming-places';
  const placesSummary = doc.createElement('summary');
  const here = doc.createElement('button');
  here.type = 'button';
  here.dataset.action = 'watch-here';
  here.textContent = 'Watch where I stand';
  const placeList = doc.createElement('ul');
  places.append(placesSummary, here, placeList);

  details.append(
    summary,
    toolbar,
    clockBox,
    sourcesBox,
    filtersBar,
    hint,
    list,
    calendarWrap,
    status,
    places,
  );
  root.append(details);

  details.addEventListener('toggle', () => handlers.onOpen?.(details.open));
  here.addEventListener('click', () => handlers.onWatchHere());
  calendarBtn.addEventListener('click', () => handlers.onViewMode?.('calendar'));
  compactBtn.addEventListener('click', () => handlers.onViewMode?.('compact'));
  optionalBtn.addEventListener('click', () => handlers.onToggleCalendarEnabled?.());
  filtersBar.addEventListener('click', (e) => {
    const filter = (e.target as HTMLElement | null)
      ?.closest?.('button[data-place-filter]')
      ?.getAttribute('data-place-filter');
    if (filter) handlers.onPlaceFilter?.(filter);
  });

  const handleActionClick = (e: Event): void => {
    const target = e.target as HTMLElement | null;
    const notifyKey = target?.closest?.('button[data-notify]')?.getAttribute('data-notify');
    if (notifyKey) {
      handlers.onNotify?.(notifyKey);
      return;
    }
    const visitId = target?.closest?.('button[data-visit]')?.getAttribute('data-visit');
    if (visitId) {
      handlers.onInspectVisit?.(visitId);
      return;
    }
    const key = target?.closest?.('button[data-line]')?.getAttribute('data-line');
    if (key) handlers.onWaypoint(key);
  };
  list.addEventListener('click', handleActionClick);
  calendarWrap.addEventListener('click', handleActionClick);
  calendarWrap.addEventListener('keydown', (e) => handleCalendarAgendaKeydown(calendarWrap, e));

  placeList.addEventListener('click', (e) => {
    const id = (e.target as HTMLElement | null)
      ?.closest?.('button[data-place]')
      ?.getAttribute('data-place');
    if (id) handlers.onToggleWatch(id);
  });

  const area = doc.querySelector<HTMLElement>('.aw-area.aw-top-right');
  if (area) {
    area.append(root);
  } else {
    root.classList.add('aw-upcoming-floating');
    doc.body.append(root);
  }

  let lastKey = '';
  return {
    root,
    addSection(element) {
      details.append(element);
    },
    update(state) {
      const calendarEnabled = state.calendarEnabled !== false;
      const viewMode: UpcomingViewMode =
        calendarEnabled && state.viewMode !== 'compact' && state.calendar ? 'calendar' : 'compact';
      const placeFilter = state.placeFilter ?? 'all';
      const key = JSON.stringify([
        viewMode,
        calendarEnabled,
        placeFilter,
        state.notify ? [...state.notify.kinds].sort() : null,
        state.ready,
        state.watchedCount,
        state.clockInfo?.status,
        state.clockInfo?.headline,
        state.lines.map((l) => [l.key, l.text, l.when]),
        state.calendar?.occurrences.map((o) => [
          o.occurrenceId,
          o.when,
          o.overlapCount,
          o.directionText,
        ]),
        state.calendar?.sources.map((s) => [s.id, s.status, s.eventCount]),
        state.places.map((p) => [p.id, p.name, p.watched]),
      ]);
      if (key === lastKey) return;
      lastKey = key;

      root.dataset.view = viewMode;
      calendarBtn.hidden = !calendarEnabled;
      calendarBtn.setAttribute('aria-pressed', String(viewMode === 'calendar'));
      compactBtn.setAttribute('aria-pressed', String(viewMode === 'compact'));
      optionalBtn.textContent = calendarEnabled ? 'Hide calendar' : 'Enable calendar';
      optionalBtn.setAttribute('aria-pressed', String(calendarEnabled));

      if (state.clockInfo) {
        clockBox.hidden = false;
        clockBox.dataset.status = state.clockInfo.status;
        clockHead.textContent = state.clockInfo.headline;
        clockDetail.textContent = state.clockInfo.detail;
      } else {
        clockBox.hidden = true;
      }

      const cal = state.calendar;
      if (cal && state.ready && state.watchedCount > 0) {
        sourcesBox.hidden = false;
        sourceList.replaceChildren(
          ...cal.sources.map((src) => {
            const li = doc.createElement('li');
            li.className = 'aw-upcoming-source';
            li.dataset.source = src.id;
            li.dataset.status = src.status;
            li.textContent = `${src.label}: ${src.reason}`;
            return li;
          }),
        );
      } else {
        sourcesBox.hidden = true;
      }

      const watchedPlaces = state.places.filter((p) => p.watched);
      if (viewMode === 'calendar' && watchedPlaces.length > 1) {
        filtersBar.hidden = false;
        const chips: HTMLButtonElement[] = [];
        const allBtn = doc.createElement('button');
        allBtn.type = 'button';
        allBtn.dataset.placeFilter = 'all';
        allBtn.setAttribute('aria-pressed', String(placeFilter === 'all'));
        allBtn.textContent = 'All places';
        chips.push(allBtn);
        for (const p of watchedPlaces) {
          const btn = doc.createElement('button');
          btn.type = 'button';
          btn.dataset.placeFilter = p.id;
          btn.setAttribute('aria-pressed', String(placeFilter === p.id));
          btn.textContent = p.name;
          chips.push(btn);
        }
        filtersBar.replaceChildren(...chips);
      } else {
        filtersBar.hidden = true;
      }

      const activeCount =
        viewMode === 'calendar' && cal ? cal.totalOccurrences : state.lines.length;
      summary.textContent = activeCount === 0 ? 'Upcoming' : `Upcoming (${activeCount})`;
      hint.textContent = !state.ready
        ? WAITING_HINT
        : state.watchedCount === 0
          ? NO_PLACES_HINT
          : NOTHING_SOON_HINT;
      hint.hidden = activeCount > 0;

      if (viewMode === 'calendar' && cal) {
        list.hidden = true;
        calendarWrap.hidden = activeCount === 0;
        renderCalendarDays(calendarWrap, cal, { doc, notifyKinds: state.notify?.kinds });
      } else {
        calendarWrap.hidden = true;
        list.hidden = state.lines.length === 0;
        list.replaceChildren(
          ...state.lines.map((line) => {
            const li = doc.createElement('li');
            li.className = 'aw-upcoming-line';
            li.dataset.kind = line.kind;
            if (line.inProgress) li.dataset.now = '';
            const text = doc.createElement('span');
            text.className = 'aw-upcoming-text';
            text.textContent = line.text;
            const when = doc.createElement('span');
            when.className = 'aw-upcoming-when';
            when.textContent = line.when;
            const way = doc.createElement('button');
            way.type = 'button';
            way.dataset.line = line.key;
            way.textContent = 'Set waypoint';
            way.setAttribute('aria-label', `Set a waypoint on ${line.placeName}`);
            if (line.ringWide) li.append(text, when);
            else li.append(text, way, when);
            if (state.notify && PUSH_ELIGIBLE.has(line.kind)) {
              const on = state.notify.kinds.has(line.kind);
              const bell = doc.createElement('button');
              bell.type = 'button';
              bell.className = 'aw-upcoming-notify';
              bell.dataset.notify = line.key;
              bell.setAttribute('aria-pressed', String(on));
              bell.textContent = on ? 'Notifying' : 'Notify me';
              bell.setAttribute(
                'aria-label',
                on ? `Stop notifications like: ${line.text}` : `Notify me: ${line.text}`,
              );
              li.append(bell);
            }
            return li;
          }),
        );
      }

      const full = state.watchedCount >= MAX_WATCHED_PLACES;
      placesSummary.textContent = `Watched places (${state.watchedCount} of ${MAX_WATCHED_PLACES})`;
      here.disabled = full;
      placeList.replaceChildren(
        ...state.places.map((place) => {
          const li = doc.createElement('li');
          const name = doc.createElement('span');
          name.textContent = `${place.name} `;
          const kind = doc.createElement('span');
          kind.className = 'aw-upcoming-kind';
          kind.textContent = `· ${SOURCE_WORDS[place.source]}`;
          name.append(kind);
          const toggle = doc.createElement('button');
          toggle.type = 'button';
          toggle.dataset.place = place.id;
          toggle.setAttribute('aria-pressed', String(place.watched));
          toggle.textContent = place.watched ? 'Stop watching' : 'Watch';
          toggle.setAttribute(
            'aria-label',
            place.watched ? `Stop watching ${place.name}` : `Watch ${place.name}`,
          );
          toggle.disabled = !place.watched && full;
          li.append(name, toggle);
          return li;
        }),
      );
    },
    say(text) {
      status.textContent = text;
    },
    remove() {
      root.remove();
    },
  };
}
