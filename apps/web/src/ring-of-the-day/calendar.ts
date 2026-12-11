// The calendar of past days (design 51): a month of rings, each with the player's own
// progress on it, and a way to open any of them. A modal <dialog>, built with DOM calls
// only (no innerHTML), made when asked for and removed when closed.

import { ringOfTheDay } from '@arcward/address';
import type { RingKey } from '@arcward/core';
import type { AtlasRingSummary } from '../atlas-store/validate.ts';
import {
  compareMonth,
  type DayCell,
  FIRST_CALENDAR_DATE,
  formatDayLong,
  formatMonth,
  kindLabel,
  monthGrid,
  monthOf,
  progressText,
  ringTitle,
  shiftMonth,
  type YearMonth,
} from './model.ts';
import type { DayPostcardThumbnail } from './postcards.ts';
import { dayHref } from './route.ts';

export interface CalendarOptions {
  readonly doc: Document;
  /** Today's UTC date. */
  readonly today: string;
  /** The day to show selected first (the day the page is on, or today). */
  readonly selected?: string;
  /** The day whose ring the page is on now, if it is on one: no link is offered to it. */
  readonly here?: string;
  /** The open page's query string, for the links (`dayHref`). */
  readonly search: string;
  /** Progress by ring key; may resolve after the calendar is on screen. */
  readonly progress: Promise<ReadonlyMap<RingKey, AtlasRingSummary>>;
  /** Saved postcard thumbnails by UTC date; may resolve after the calendar is on screen. */
  readonly postcards?: Promise<ReadonlyMap<string, readonly DayPostcardThumbnail[]>>;
  readonly keyForDay: (date: string) => RingKey;
  readonly locale?: string;
  readonly onClose?: () => void;
}

export interface CalendarHandle {
  readonly element: HTMLDialogElement;
  updatePostcards(next: ReadonlyMap<string, readonly DayPostcardThumbnail[]>): void;
  close(): void;
}

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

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

export function openCalendar(opts: CalendarOptions): CalendarHandle {
  const { doc, today, locale } = opts;
  const first = monthOf(FIRST_CALENDAR_DATE);
  const last = monthOf(today);
  let selected = opts.selected ?? today;
  let month: YearMonth = monthOf(selected);
  if (compareMonth(month, first) < 0 || compareMonth(month, last) > 0) {
    month = last;
    selected = today;
  }
  let progress: ReadonlyMap<RingKey, AtlasRingSummary> = new Map();
  let postcards: ReadonlyMap<string, readonly DayPostcardThumbnail[]> = new Map();
  let thumbUrls: string[] = [];
  let closed = false;

  const revokeThumbs = (): void => {
    for (const url of thumbUrls) {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // Ignore object URL revocation failures during teardown.
      }
    }
    thumbUrls = [];
  };
  const keys = new Map<string, RingKey>();
  const entriesFor = (date: string): number | undefined => {
    let key = keys.get(date);
    if (key === undefined) {
      try {
        key = opts.keyForDay(date);
      } catch {
        return undefined;
      }
      keys.set(date, key);
    }
    return progress.get(key)?.entries;
  };

  const dialog = el(doc, 'dialog', 'aw-rotd-cal');
  dialog.setAttribute('aria-labelledby', 'aw-rotd-cal-title');

  const head = el(doc, 'div', 'aw-rotd-cal-head');
  const title = el(doc, 'h2', 'aw-rotd-cal-title', 'Ring of the day');
  title.id = 'aw-rotd-cal-title';
  const prev = el(doc, 'button', 'aw-rotd-btn', '‹');
  prev.type = 'button';
  prev.setAttribute('aria-label', 'Earlier month');
  const monthLabel = el(doc, 'span', 'aw-rotd-cal-month');
  monthLabel.setAttribute('aria-live', 'polite');
  const next = el(doc, 'button', 'aw-rotd-btn', '›');
  next.type = 'button';
  next.setAttribute('aria-label', 'Later month');
  const closeBtn = el(doc, 'button', 'aw-rotd-btn', 'Close');
  closeBtn.type = 'button';
  head.append(title, prev, monthLabel, next, closeBtn);

  const grid = el(doc, 'div', 'aw-rotd-cal-grid');
  const detail = el(doc, 'div', 'aw-rotd-detail');
  const foot = el(
    doc,
    'p',
    'aw-rotd-foot',
    'One ring a day, the same for everyone, turning at 00:00 UTC. Progress is your own atlas, kept in this browser.',
  );
  dialog.append(head, grid, detail, foot);

  const renderDetail = (): void => {
    revokeThumbs();
    const daily = ringOfTheDay(selected);
    const actions = el(doc, 'div', 'aw-rotd-actions');
    if (selected === opts.here) {
      actions.append(el(doc, 'span', 'aw-rotd-here', 'You are on this ring now.'));
    } else {
      const go = el(
        doc,
        'a',
        'aw-rotd-btn',
        selected === today ? "Go to today's ring" : 'Go to this ring',
      );
      go.href = dayHref(selected, opts.search);
      go.setAttribute('data-primary', '');
      actions.append(go);
    }
    const meta = el(doc, 'div', 'aw-rotd-meta');
    const dot = el(doc, 'span', 'aw-rotd-dot');
    dot.dataset.kind = daily.kind;
    dot.setAttribute('aria-hidden', 'true');
    meta.append(dot, el(doc, 'span', '', kindLabel(daily.kind)));
    const detailNodes: HTMLElement[] = [
      el(
        doc,
        'div',
        'aw-rotd-detail-date',
        selected === today
          ? `Today · ${formatDayLong(selected, locale)}`
          : formatDayLong(selected, locale),
      ),
      el(doc, 'p', 'aw-rotd-name', ringTitle(daily.ring)),
      meta,
      el(doc, 'div', 'aw-rotd-detail-progress', progressText(entriesFor(selected))),
    ];
    const dayShots = postcards.get(selected) ?? [];
    if (dayShots.length > 0 && typeof URL.createObjectURL === 'function') {
      const strip = el(doc, 'div', 'aw-rotd-thumbs');
      strip.setAttribute(
        'aria-label',
        `Postcards from ${formatDayLong(selected, locale) || selected}`,
      );
      dayShots.forEach((shot, index) => {
        const blobUrl = URL.createObjectURL(
          new Blob([new Uint8Array(shot.bytes)], { type: shot.mime }),
        );
        thumbUrls.push(blobUrl);
        const img = doc.createElement('img');
        img.className = 'aw-rotd-thumb';
        img.src = blobUrl;
        img.width = shot.width;
        img.height = shot.height;
        img.alt = `${ringTitle(daily.ring)} postcard ${index + 1}`;
        strip.append(img);
      });
      detailNodes.push(strip);
    }
    detailNodes.push(actions);
    detail.replaceChildren(...detailNodes);
  };

  const cellButton = (cell: DayCell): HTMLButtonElement => {
    const b = el(doc, 'button', 'aw-rotd-cell');
    b.type = 'button';
    b.dataset.date = cell.date;
    const top = el(doc, 'span', 'aw-rotd-cell-top');
    top.append(el(doc, 'span', 'aw-rotd-cell-num', String(cell.dayOfMonth)));
    b.append(top);
    if (cell.state === 'future' || cell.state === 'before') {
      b.disabled = true;
      b.setAttribute(
        'aria-label',
        `${formatDayLong(cell.date, locale)}, ${cell.state === 'future' ? 'not here yet' : 'before the first ring of the day'}`,
      );
      return b;
    }
    const daily = ringOfTheDay(cell.date);
    const dot = el(doc, 'span', 'aw-rotd-dot');
    dot.dataset.kind = daily.kind;
    dot.setAttribute('aria-hidden', 'true');
    top.append(dot);
    const entries = entriesFor(cell.date);
    if (entries !== undefined && entries > 0) {
      top.append(el(doc, 'span', 'aw-rotd-cell-seen', `✓ ${entries}`));
    }
    b.append(el(doc, 'span', 'aw-rotd-cell-name', ringTitle(daily.ring)));
    if (cell.state === 'today') b.setAttribute('aria-current', 'date');
    b.setAttribute('aria-pressed', cell.date === selected ? 'true' : 'false');
    b.setAttribute(
      'aria-label',
      `${formatDayLong(cell.date, locale)}${cell.state === 'today' ? ', today' : ''}, ${ringTitle(daily.ring)}, ${kindLabel(daily.kind)}, ${progressText(entries)}`,
    );
    b.addEventListener('click', () => {
      selected = cell.date;
      for (const other of grid.querySelectorAll<HTMLElement>('.aw-rotd-cell[aria-pressed]')) {
        other.setAttribute('aria-pressed', other.dataset.date === selected ? 'true' : 'false');
      }
      renderDetail();
    });
    return b;
  };

  const render = (): void => {
    if (closed) return;
    monthLabel.textContent = formatMonth(month, locale);
    prev.disabled = compareMonth(month, first) <= 0;
    next.disabled = compareMonth(month, last) >= 0;
    const g = monthGrid(month, today);
    const nodes: HTMLElement[] = WEEKDAYS.map((d) => el(doc, 'div', 'aw-rotd-cal-dow', d));
    for (let i = 0; i < g.leading; i++) nodes.push(el(doc, 'div', 'aw-rotd-cal-pad'));
    for (const cell of g.cells) nodes.push(cellButton(cell));
    grid.replaceChildren(...nodes);
    renderDetail();
  };

  const step = (delta: number): void => {
    const to = shiftMonth(month, delta);
    if (compareMonth(to, first) < 0 || compareMonth(to, last) > 0) return;
    month = to;
    // Keep a day of the shown month selected: the latest one with a ring.
    const open = monthGrid(month, today).cells.filter(
      (c) => c.state === 'past' || c.state === 'today',
    );
    selected = open.at(-1)?.date ?? selected;
    render();
  };
  prev.addEventListener('click', () => step(-1));
  next.addEventListener('click', () => step(1));

  const close = (): void => {
    if (closed) return;
    closed = true;
    revokeThumbs();
    try {
      if (dialog.open) dialog.close();
    } catch {
      // Already closed or detached.
    }
    dialog.remove();
    opts.onClose?.();
  };
  closeBtn.addEventListener('click', close);
  dialog.addEventListener('close', close);
  // A click on the backdrop lands on the dialog itself.
  dialog.addEventListener('click', (e) => {
    if (e.target === dialog) close();
  });
  // The game listens for keys on the window; typing in the calendar must not steer it.
  dialog.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') e.stopPropagation();
  });

  render();
  doc.body.append(dialog);
  try {
    dialog.showModal();
  } catch {
    dialog.setAttribute('open', '');
  }
  void opts.progress.then((p) => {
    if (closed) return;
    progress = p;
    render();
  });
  const updatePostcards = (next: ReadonlyMap<string, readonly DayPostcardThumbnail[]>): void => {
    if (closed) return;
    postcards = next;
    renderDetail();
  };
  void opts.postcards?.then(updatePostcards);

  return { element: dialog, updatePostcards, close };
}
