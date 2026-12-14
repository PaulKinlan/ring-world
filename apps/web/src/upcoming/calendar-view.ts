// Living Ring Calendar DOM renderer & keyboard-accessible small-screen agenda (#5990).
// Pure DOM construction via `textContent` only (zero `innerHTML`).
import type { UpcomingKind } from '@arcward/sim';
import type { CalendarOccurrence, CalendarState } from './calendar.ts';

interface CalendarRenderCallbacks {
  readonly doc: Document;
  readonly notifyKinds?: ReadonlySet<UpcomingKind>;
}

const NATURALIST_KINDS = new Set<UpcomingKind>(['migration', 'flowering', 'season-turn']);

function makeChip(doc: Document, cls: string, text: string): HTMLSpanElement {
  const el = doc.createElement('span');
  el.className = cls;
  el.textContent = text;
  return el;
}

function buildEntryElement(occ: CalendarOccurrence, opts: CalendarRenderCallbacks): HTMLLIElement {
  const { doc, notifyKinds } = opts;
  const li = doc.createElement('li');
  li.className = 'aw-upcoming-entry';
  li.dataset.kind = occ.kind;
  li.dataset.occurrenceId = occ.occurrenceId;
  li.tabIndex = -1;
  if (occ.inProgress) li.dataset.now = '';
  if (occ.overlapCount > 0) li.dataset.overlap = '';

  const head = doc.createElement('div');
  head.className = 'aw-upcoming-entry-head';
  const title = doc.createElement('span');
  title.className = 'aw-upcoming-text';
  title.textContent = occ.title;
  head.append(title);

  if (occ.inProgress)
    head.append(makeChip(doc, 'aw-upcoming-badge aw-upcoming-badge-now', 'In progress'));
  if (occ.overlapCount > 0) {
    head.append(makeChip(doc, 'aw-upcoming-badge aw-upcoming-badge-overlap', 'Overlaps'));
  }

  const when = doc.createElement('div');
  when.className = 'aw-upcoming-when';
  when.textContent = occ.when;

  const meta = doc.createElement('div');
  meta.className = 'aw-upcoming-meta';
  meta.append(makeChip(doc, 'aw-upcoming-chip', `Duration: ${occ.durationText}`));
  if (occ.strengthText) meta.append(makeChip(doc, 'aw-upcoming-chip', occ.strengthText));
  meta.append(
    makeChip(
      doc,
      occ.estimate ? 'aw-upcoming-chip aw-upcoming-chip-est' : 'aw-upcoming-chip',
      `${occ.confidence} · ${occ.confidenceText}`,
    ),
  );
  meta.append(makeChip(doc, 'aw-upcoming-chip', `Horizon: ${occ.horizonText}`));

  li.append(head, when, meta);

  if (occ.directionText) {
    const dir = doc.createElement('div');
    dir.className = 'aw-upcoming-directions';
    dir.textContent = `Directions: ${occ.directionText}`;
    li.append(dir);
  }

  const actions = doc.createElement('div');
  actions.className = 'aw-upcoming-actions';
  if (!occ.ringWide) {
    const way = doc.createElement('button');
    way.type = 'button';
    way.dataset.line = occ.occurrenceId;
    way.textContent = 'Set waypoint';
    way.setAttribute('aria-label', `Set a waypoint on ${occ.placeName}`);
    actions.append(way);
  }
  if (NATURALIST_KINDS.has(occ.kind)) {
    const visit = doc.createElement('button');
    visit.type = 'button';
    visit.className = 'aw-upcoming-visit';
    visit.dataset.visit = occ.occurrenceId;
    visit.textContent = 'Field note';
    visit.setAttribute('aria-label', `Log naturalist return window for ${occ.title}`);
    actions.append(visit);
  }
  if (notifyKinds && occ.pushSupported) {
    const on = notifyKinds.has(occ.kind);
    const bell = doc.createElement('button');
    bell.type = 'button';
    bell.className = 'aw-upcoming-notify';
    bell.dataset.notify = occ.compactKey;
    bell.setAttribute('aria-pressed', String(on));
    bell.textContent = on ? 'Notifying' : 'Notify me';
    bell.setAttribute(
      'aria-label',
      on ? `Stop notifications like: ${occ.title}` : `Notify me: ${occ.title}`,
    );
    actions.append(bell);
  }
  if (actions.childElementCount > 0) li.append(actions);

  return li;
}

/** Renders the day-grouped & location-grouped calendar agenda into `container`. */
export function renderCalendarDays(
  container: HTMLElement,
  calendar: CalendarState,
  opts: CalendarRenderCallbacks,
): void {
  const { doc } = opts;
  const sections: HTMLElement[] = [];

  for (const day of calendar.days) {
    const daySec = doc.createElement('section');
    daySec.className = 'aw-upcoming-day';
    daySec.dataset.dayKey = day.dayKey;

    const dayHeading = doc.createElement('h3');
    dayHeading.className = 'aw-upcoming-day-heading';
    dayHeading.textContent = `${day.dayLabel} (${day.eventCount})`;
    daySec.append(dayHeading);

    const placeContainer = doc.createElement('div');
    placeContainer.className = 'aw-upcoming-day-places';

    for (const placeGroup of day.places) {
      const pSec = doc.createElement('section');
      pSec.className = 'aw-upcoming-place-group';
      pSec.dataset.placeGroup = placeGroup.key;

      const pHeading = doc.createElement('h4');
      pHeading.className = 'aw-upcoming-place-heading';
      pHeading.textContent = placeGroup.placeName;

      const ol = doc.createElement('ol');
      ol.className = 'aw-upcoming-agenda';
      for (const occ of placeGroup.items) ol.append(buildEntryElement(occ, opts));

      pSec.append(pHeading, ol);
      placeContainer.append(pSec);
    }

    daySec.append(placeContainer);
    sections.push(daySec);
  }

  container.replaceChildren(...sections);

  const firstEntry = container.querySelector<HTMLLIElement>('.aw-upcoming-entry');
  if (firstEntry) firstEntry.tabIndex = 0;
}

/** Handles ArrowUp / ArrowDown / Home / End keyboard navigation across agenda cards. */
export function handleCalendarAgendaKeydown(container: HTMLElement, e: KeyboardEvent): void {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') return;
  const target = e.target as HTMLElement | null;
  if (!target?.classList.contains('aw-upcoming-entry')) return;
  const entries = [...container.querySelectorAll<HTMLLIElement>('.aw-upcoming-entry')];
  if (entries.length === 0) return;
  const cur = entries.indexOf(target as HTMLLIElement);
  if (cur < 0) return;

  let nextIdx = cur;
  if (e.key === 'ArrowDown') nextIdx = Math.min(entries.length - 1, cur + 1);
  else if (e.key === 'ArrowUp') nextIdx = Math.max(0, cur - 1);
  else if (e.key === 'Home') nextIdx = 0;
  else if (e.key === 'End') nextIdx = entries.length - 1;

  if (nextIdx === cur) return;
  e.preventDefault();
  target.tabIndex = -1;
  const next = entries[nextIdx];
  if (next) {
    next.tabIndex = 0;
    next.focus();
  }
}
