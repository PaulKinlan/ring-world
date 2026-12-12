// The "Upcoming" panel: a short list of what is about to happen at the places you watch, and
// the places you can watch. Plain DOM, text only (every name is set with textContent).
import type { UpcomingKind } from '@arcward/sim';
import type { UpcomingLine, WatchSource } from './model.ts';
import { MAX_WATCHED_PLACES } from './store.ts';

export const UPCOMING_STYLE_ID = 'aw-upcoming-style';

const CSS = `
.aw-upcoming{pointer-events:auto;box-sizing:border-box;width:min(320px,100%);padding:6px 10px;
  font:13px/1.4 system-ui,sans-serif;color:#e2e8f0;background:rgb(11 15 22 / .86);
  border:1px solid rgb(148 163 184 / .3);border-radius:10px;
  max-height:min(38dvh,340px);overflow-y:auto;overscroll-behavior:contain}
.aw-upcoming.aw-upcoming-floating{position:fixed;top:12px;right:12px;z-index:var(--aw-z-hud-pill, 15);
  width:min(320px,calc(100dvw - 24px));max-height:calc(100dvh - 24px);overflow-y:auto}
.aw-upcoming summary{cursor:pointer;min-height:28px;display:flex;align-items:center;font-weight:600}
.aw-upcoming button{min-height:30px;padding:4px 10px;font:inherit;color:inherit;cursor:pointer;
  background:rgb(30 41 59 / .85);border:1px solid rgb(148 163 184 / .4);border-radius:7px}
.aw-upcoming button:hover{border-color:#fbbf24}
.aw-upcoming button[aria-pressed=true]{border-color:rgb(251 191 36 / .7);background:rgb(251 191 36 / .16);color:#fef3c7}
.aw-upcoming button:disabled{opacity:.45;cursor:default}
.aw-upcoming button:focus-visible,.aw-upcoming summary:focus-visible{outline:2px solid #fbbf24;outline-offset:2px}
.aw-upcoming ol,.aw-upcoming ul{list-style:none;margin:6px 0 2px;padding:0;display:grid;gap:6px}
.aw-upcoming li{display:grid;grid-template-columns:1fr auto;gap:2px 8px;align-items:center}
.aw-upcoming .aw-upcoming-text{font-weight:550;color:#f8fafc;overflow-wrap:anywhere}
.aw-upcoming .aw-upcoming-when{grid-column:1;color:#cbd5e1;font-variant-numeric:tabular-nums}
.aw-upcoming li[data-now] .aw-upcoming-when{color:#fde68a}
.aw-upcoming .aw-upcoming-line button{grid-column:2;grid-row:1 / span 2}
.aw-upcoming .aw-upcoming-line button.aw-upcoming-notify{grid-column:1 / -1;grid-row:auto;justify-self:start}
.aw-upcoming .aw-upcoming-hint{margin:6px 0 2px;color:#cbd5e1}
.aw-upcoming [role=status]{margin:6px 0 0;min-height:1.4em;color:#fde68a}
.aw-upcoming .aw-upcoming-places{margin-top:6px;padding-top:4px;border-top:1px solid rgb(148 163 184 / .2)}
.aw-upcoming .aw-upcoming-places summary{font-weight:500}
.aw-upcoming .aw-upcoming-kind{color:#94a3b8}
.aw-upcoming [hidden]{display:none}
html.aw-clean .aw-upcoming,body.aw-clean .aw-upcoming,body:has(.aw-ui.aw-clean) .aw-upcoming{display:none}
@media (forced-colors: active){
  .aw-upcoming button:focus-visible,.aw-upcoming summary:focus-visible{outline:2px solid Highlight;outline-offset:2px}
}
`;

export const NO_PLACES_HINT = 'Watch a place to see what is about to happen there.';
export const NOTHING_SOON_HINT = 'Nothing notable at your watched places in the next few days.';
export const WAITING_HINT = "Waiting for the ring's clock.";

/** A place the player could watch, or already does. */
export interface PlaceRow {
  readonly id: string;
  readonly name: string;
  readonly source: WatchSource;
  readonly watched: boolean;
}

export interface UpcomingPanelState {
  readonly lines: readonly UpcomingLine[];
  readonly places: readonly PlaceRow[];
  readonly watchedCount: number;
  /** False until the game clock has been read once. */
  readonly ready: boolean;
  /**
   * Notifications (task web-ring-alerts, #4907). Absent: no "Notify me" buttons at all.
   * `kinds` are the kinds of event the player has asked to be told about.
   */
  readonly notify?: { readonly kinds: ReadonlySet<UpcomingKind> } | undefined;
}

export interface UpcomingPanelHandlers {
  onWaypoint(lineKey: string): void;
  onToggleWatch(placeId: string): void;
  onWatchHere(): void;
  onOpen?(open: boolean): void;
  /** "Notify me" pressed on a line. */
  onNotify?(lineKey: string): void;
}

export interface UpcomingPanel {
  readonly root: HTMLElement;
  /** Puts one more section (the notification settings) under the watched places. */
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
  const hint = doc.createElement('p');
  hint.className = 'aw-upcoming-hint';
  const list = doc.createElement('ol');
  list.className = 'aw-upcoming-lines';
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

  details.append(summary, hint, list, status, places);
  root.append(details);

  details.addEventListener('toggle', () => handlers.onOpen?.(details.open));
  here.addEventListener('click', () => handlers.onWatchHere());
  list.addEventListener('click', (e) => {
    const target = e.target as HTMLElement | null;
    const notifyKey = target?.closest?.('button[data-notify]')?.getAttribute('data-notify');
    if (notifyKey) {
      handlers.onNotify?.(notifyKey);
      return;
    }
    const key = target?.closest?.('button[data-line]')?.getAttribute('data-line');
    if (key) handlers.onWaypoint(key);
  });
  placeList.addEventListener('click', (e) => {
    const id = (e.target as HTMLElement | null)
      ?.closest?.('button[data-place]')
      ?.getAttribute('data-place');
    if (id) handlers.onToggleWatch(id);
  });

  // With the play controls on the right when the game's layout is there; floating otherwise.
  // (The top left corner is taken on phones by the ring of the day and the magic window.)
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
      const key = JSON.stringify([
        state.notify ? [...state.notify.kinds].sort() : null,
        state.ready,
        state.watchedCount,
        state.lines.map((l) => [l.key, l.text, l.when]),
        state.places.map((p) => [p.id, p.name, p.watched]),
      ]);
      if (key === lastKey) return;
      lastKey = key;

      const n = state.lines.length;
      summary.textContent = n === 0 ? 'Upcoming' : `Upcoming (${n})`;
      hint.textContent = !state.ready
        ? WAITING_HINT
        : state.watchedCount === 0
          ? NO_PLACES_HINT
          : NOTHING_SOON_HINT;
      hint.hidden = n > 0;
      list.hidden = n === 0;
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
          if (state.notify) {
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
