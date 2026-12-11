// Real Chromium: the "Today's ring" card and the calendar, with a fixed clock and a
// stand-in for the running page (no GPU needed).
import { dayOf, formatAddress, ringOfTheDay } from '@arcward/address';
import type { AtlasSnapshot, RingOverrides } from '@arcward/core';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import type { App } from '../app.ts';
import type { AtlasRingSummary } from '../atlas-store/validate.ts';
import { attachRingOfTheDay, type RingOfTheDayController } from './boot.ts';
import { dayRingKey } from './progress.ts';
import { rememberDayArrival, resolveDayRoute } from './route.ts';
import { RING_OF_THE_DAY_STYLE_ID } from './style.ts';

const NOON = Date.parse('2026-12-14T12:00:00Z');
const ORIGINAL_URL = location.href;
const ORIGINAL_STATE: unknown = history.state;

interface FakeApp {
  app: App;
  emitAtlas(snapshot: AtlasSnapshot): void;
  setRing(name: string, overrides?: RingOverrides): void;
}

function fakeApp(ring: string, overrides: RingOverrides = {}): FakeApp {
  const listeners = new Set<(m: { snapshot: AtlasSnapshot }) => void>();
  const state = {
    spec: ringSpecFromName(ring, overrides).spec,
    address: { ring, overrides, flags: ['ring-of-the-day'] },
  };
  const app = {
    get spec() {
      return state.spec;
    },
    get address() {
      return state.address;
    },
    flags: ['ring-of-the-day'],
    sim: {
      on: (_type: string, fn: (m: { snapshot: AtlasSnapshot }) => void) => {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
    },
    onRingChange: () => () => {},
    exitPointerLock: () => {},
  } as unknown as App;
  return {
    app,
    emitAtlas: (snapshot) => {
      for (const fn of listeners) fn({ snapshot });
    },
    setRing: (name, o = {}) => {
      state.spec = ringSpecFromName(name, o).spec;
      state.address = { ring: name, overrides: o, flags: ['ring-of-the-day'] };
    },
  };
}

function progressOf(days: Record<string, number>): { rings(): Promise<AtlasRingSummary[]> } {
  return {
    rings: async () =>
      Object.entries(days).map(([date, entries]) => ({
        ringKey: dayRingKey(date),
        entries,
        savedAtMs: NOON,
      })),
  };
}

const text = (sel: string, root: ParentNode = document) =>
  root.querySelector<HTMLElement>(sel)?.textContent ?? '';

let ctrl: RingOfTheDayController | undefined;

afterEach(() => {
  ctrl?.stop();
  ctrl = undefined;
  rememberDayArrival(undefined);
  // Exactly as it was: other test files share this page and its address.
  history.replaceState(ORIGINAL_STATE, '', ORIGINAL_URL);
  document.documentElement.classList.remove('aw-clean');
});

describe("today's ring card (Chromium)", () => {
  it('on another ring: names today ring, its class, the countdown in local time, and links to it', async () => {
    await page.viewport(1440, 900);
    history.replaceState(null, '', `${location.pathname}?flags=ring-of-the-day,flag-hub&q=low`);
    const today = ringOfTheDay('2026-12-14');
    let now = NOON;
    ctrl = attachRingOfTheDay(fakeApp('amber-hollow').app, {
      now: () => now,
      tickMs: 0,
      progressSource: null,
      locale: 'en-GB',
      timeZone: 'America/Los_Angeles',
    });
    const card = ctrl.element;
    expect(card.isConnected).toBe(true);
    expect(text('.aw-rotd-eyebrow', card)).toBe("Today's ring");
    expect(text('.aw-rotd-name', card)).toBe('Hehu Lustus');
    expect(text('.aw-rotd-kind', card)).toBe('Tuned ring');
    expect(text('.aw-rotd-count', card)).toBe('Next in 12 h · at 16:00');
    expect(card.querySelector<HTMLElement>('.aw-rotd-progress')?.hidden).toBe(true);
    const visit = card.querySelector<HTMLAnchorElement>('a.aw-rotd-btn');
    expect(visit?.hidden).toBe(false);
    expect(visit?.getAttribute('href')).toBe(
      '/day/2026-12-14?flags=ring-of-the-day,flag-hub&q=low',
    );
    // That link leads to the ring itself.
    const route = resolveDayRoute(
      { pathname: '/day/2026-12-14', search: '?flags=ring-of-the-day', hash: '' },
      now,
    );
    expect(route?.pathname).toBe(`/r/${today.ring}`);

    // The countdown moves with the clock, and at 00:00 UTC the card turns to the next ring.
    now = Date.parse('2026-12-14T23:59:30Z');
    ctrl.refresh();
    expect(text('.aw-rotd-count', card)).toBe('Next in under a minute · at 16:00');
    now = Date.parse('2026-12-15T00:00:00Z');
    ctrl.refresh();
    expect(text('.aw-rotd-name', card)).toBe('Vihil Bosbil');
    expect(text('.aw-rotd-count', card)).toBe('Next in 24 h · at 16:00');
    expect(visit?.getAttribute('href')).toContain('/day/2026-12-15');

    // It has a size, sits on screen, and stays short enough for the HUD column.
    const r = card.getBoundingClientRect();
    expect(r.width).toBeGreaterThan(200);
    expect(r.height).toBeGreaterThan(40);
    expect(r.height).toBeLessThanOrEqual(96);
    expect(r.left).toBeGreaterThanOrEqual(0);
  });

  it('on today ring: says so, shows atlas progress (saved, then live), and offers no link to itself', async () => {
    const today = ringOfTheDay(dayOf(NOON));
    const fake = fakeApp(today.ring, today.address.overrides);
    ctrl = attachRingOfTheDay(fake.app, {
      now: () => NOON,
      tickMs: 0,
      progressSource: progressOf({ '2026-12-14': 3 }),
      locale: 'en-GB',
      timeZone: 'UTC',
    });
    const card = ctrl.element;
    expect(text('.aw-rotd-kind', card)).toBe('Tuned ring · you are here');
    expect(card.querySelector<HTMLAnchorElement>('a.aw-rotd-btn')?.hidden).toBe(true);
    expect(getComputedStyle(card.querySelector('a.aw-rotd-btn') as Element).display).toBe('none');
    await expect.poll(() => text('.aw-rotd-progress', card)).toBe('· 3 finds in your atlas');

    const key = ringKey(fake.app.spec as NonNullable<App['spec']>);
    const entry = {} as AtlasSnapshot['entries'][number];
    fake.emitAtlas({
      ringKey: key,
      entries: [entry, entry, entry, entry],
      waypoints: [],
      sectorsVisited: 2,
    });
    expect(text('.aw-rotd-progress', card)).toBe('· 4 finds in your atlas');
    // Another ring's atlas is not this ring's progress.
    fake.emitAtlas({ ringKey: 'other', entries: [entry], waypoints: [], sectorsVisited: 1 });
    expect(text('.aw-rotd-progress', card)).toBe('· 4 finds in your atlas');
  });

  it('a past day opened by its link is labelled with its date and links to today', async () => {
    const past = ringOfTheDay('2026-12-11');
    history.replaceState(null, '', `${location.pathname}?flags=ring-of-the-day#day=2026-12-11`);
    const fake = fakeApp(past.ring, past.address.overrides);
    ctrl = attachRingOfTheDay(fake.app, {
      now: () => NOON,
      tickMs: 0,
      progressSource: null,
      locale: 'en-GB',
      timeZone: 'UTC',
    });
    const card = ctrl.element;
    expect(text('.aw-rotd-eyebrow', card)).toBe('Ring of 11 December 2026');
    expect(text('.aw-rotd-name', card)).toBe('Lokon Fintis');
    expect(text('.aw-rotd-kind', card)).toBe('Orbital · you are here');
    const visit = card.querySelector<HTMLAnchorElement>('a.aw-rotd-btn');
    expect(visit?.textContent).toBe("Today's ring");
    expect(visit?.getAttribute('href')).toBe('/day/2026-12-14?flags=ring-of-the-day');

    // Moving to another ring leaves the marker behind but the card stops believing it.
    fake.setRing('amber-hollow');
    ctrl.refresh();
    expect(text('.aw-rotd-eyebrow', card)).toBe("Today's ring");
    expect(text('.aw-rotd-name', card)).toBe('Hehu Lustus');
  });

  it('says politely when a link asked for a day that is not here yet', async () => {
    const arrival = resolveDayRoute({ pathname: '/day/2026-12-25', search: '', hash: '' }, NOON);
    rememberDayArrival(arrival);
    const today = ringOfTheDay('2026-12-14');
    ctrl = attachRingOfTheDay(fakeApp(today.ring, today.address.overrides).app, {
      now: () => NOON,
      tickMs: 0,
      progressSource: null,
      locale: 'en-GB',
      timeZone: 'UTC',
    });
    const note = ctrl.element.querySelector<HTMLElement>('.aw-rotd-note');
    expect(note?.hidden).toBe(false);
    expect(note?.textContent).toBe("25 December 2026 is not here yet. This is today's ring.");
    expect(ctrl.element.textContent).not.toContain(
      ringOfTheDay('2026-12-25').ring.split('-')[0]?.slice(1) ?? '###',
    );

    rememberDayArrival(resolveDayRoute({ pathname: '/day/soon', search: '', hash: '' }, NOON));
    ctrl.refresh();
    expect(note?.textContent).toBe("That link was not for a day we know. This is today's ring.");
    rememberDayArrival(undefined);
    ctrl.refresh();
    expect(note?.hidden).toBe(true);
  });

  it('collapses to one line, hides in clean view, has forced-colours focus rules, and cleans up', async () => {
    ctrl = attachRingOfTheDay(fakeApp('amber-hollow').app, {
      now: () => NOON,
      tickMs: 0,
      progressSource: null,
    });
    const card = ctrl.element;
    const full = card.getBoundingClientRect().height;
    const toggle = card.querySelector<HTMLButtonElement>('.aw-rotd-x');
    expect(toggle?.getAttribute('aria-expanded')).toBe('true');
    toggle?.click();
    expect(toggle?.getAttribute('aria-expanded')).toBe('false');
    expect(toggle?.getAttribute('aria-label')).toBe("Show today's ring");
    expect(card.getBoundingClientRect().height).toBeLessThan(full);
    expect(card.getBoundingClientRect().height).toBeLessThanOrEqual(36);
    toggle?.click();
    expect(card.getBoundingClientRect().height).toBe(full);

    document.documentElement.classList.add('aw-clean');
    expect(getComputedStyle(card).display).toBe('none');
    document.documentElement.classList.remove('aw-clean');

    const sheet = (document.getElementById(RING_OF_THE_DAY_STYLE_ID) as HTMLStyleElement).sheet;
    const forced = Array.from(sheet?.cssRules ?? []).find(
      (r): r is CSSMediaRule =>
        r instanceof CSSMediaRule && r.conditionText.includes('forced-colors: active'),
    );
    expect(forced?.cssText).toContain('.aw-rotd-btn:focus-visible');
    expect(forced?.cssText.toLowerCase()).toMatch(/outline:\s*[^;]*highlight/);

    ctrl.stop();
    ctrl.stop();
    expect(card.isConnected).toBe(false);
    expect(document.getElementById(RING_OF_THE_DAY_STYLE_ID)).toBeNull();
    ctrl = undefined;
  });

  it('moves into the HUD top-left column when the HUD mounts later', async () => {
    ctrl = attachRingOfTheDay(fakeApp('amber-hollow').app, {
      now: () => NOON,
      tickMs: 0,
      progressSource: null,
    });
    expect(ctrl.element.parentElement).toBe(document.body);
    const area = document.createElement('div');
    area.className = 'aw-area aw-top-left';
    document.body.append(area);
    try {
      await expect.poll(() => ctrl?.element.parentElement).toBe(area);
      expect(getComputedStyle(ctrl.element).position).toBe('static');
    } finally {
      ctrl.stop();
      ctrl = undefined;
      area.remove();
    }
  });
});

describe('the calendar of past days (Chromium)', () => {
  it('shows the month with each past day ring and progress, hides the future, and opens any day', async () => {
    await page.viewport(1440, 900);
    history.replaceState(null, '', `${location.pathname}?flags=ring-of-the-day`);
    const today = ringOfTheDay('2026-12-14');
    ctrl = attachRingOfTheDay(fakeApp(today.ring, today.address.overrides).app, {
      now: () => NOON,
      tickMs: 0,
      progressSource: progressOf({ '2026-12-12': 7, '2026-12-14': 2 }),
      locale: 'en-GB',
      timeZone: 'UTC',
    });
    (ctrl.element.querySelector('button.aw-rotd-btn:not(.aw-rotd-x)') as HTMLButtonElement).click();
    const dialog = document.querySelector<HTMLDialogElement>('dialog.aw-rotd-cal');
    expect(dialog?.open).toBe(true);
    if (!dialog) throw new Error('no calendar');
    expect(text('.aw-rotd-cal-month', dialog)).toBe('December 2026');
    const cell = (date: string) =>
      dialog.querySelector<HTMLButtonElement>(`.aw-rotd-cell[data-date="${date}"]`);
    expect(dialog.querySelectorAll('.aw-rotd-cell')).toHaveLength(31);

    // Before the first day and after today: no ring named, not clickable.
    expect(cell('2026-12-10')?.disabled).toBe(true);
    expect(cell('2026-12-15')?.disabled).toBe(true);
    expect(cell('2026-12-15')?.textContent).toBe('15');
    expect(cell('2026-12-15')?.getAttribute('aria-label')).toBe('15 December 2026, not here yet');
    expect(dialog.textContent).not.toContain('Vihil Bosbil');

    // Past days and today carry their ring; today is marked and selected.
    expect(cell('2026-12-11')?.textContent).toContain('Lokon Fintis');
    expect(cell('2026-12-14')?.getAttribute('aria-current')).toBe('date');
    expect(cell('2026-12-14')?.getAttribute('aria-pressed')).toBe('true');
    expect(text('.aw-rotd-detail .aw-rotd-name', dialog)).toBe('Hehu Lustus');
    expect(text('.aw-rotd-detail-date', dialog)).toBe('Today · 14 December 2026');
    // The page is on today's ring: no link back to itself.
    expect(dialog.querySelector('.aw-rotd-detail a')).toBeNull();
    expect(text('.aw-rotd-here', dialog)).toBe('You are on this ring now.');

    // Progress arrives from the atlas.
    await expect.poll(() => text('.aw-rotd-cell-seen', cell('2026-12-12') as Element)).toBe('✓ 7');
    expect(cell('2026-12-13')?.querySelector('.aw-rotd-cell-seen')).toBeNull();
    expect(text('.aw-rotd-detail-progress', dialog)).toBe('2 finds in your atlas');
    expect(cell('2026-12-12')?.getAttribute('aria-label')).toBe(
      '12 December 2026, Bukes Kulpo, Small ring, 7 finds in your atlas',
    );

    // Choosing a past day shows it and links to /day/<date>.
    cell('2026-12-12')?.click();
    expect(cell('2026-12-12')?.getAttribute('aria-pressed')).toBe('true');
    expect(cell('2026-12-14')?.getAttribute('aria-pressed')).toBe('false');
    expect(text('.aw-rotd-detail .aw-rotd-name', dialog)).toBe('Bukes Kulpo');
    expect(text('.aw-rotd-detail-progress', dialog)).toBe('7 finds in your atlas');
    const go = dialog.querySelector<HTMLAnchorElement>('.aw-rotd-detail a');
    expect(go?.textContent).toBe('Go to this ring');
    expect(go?.getAttribute('href')).toBe('/day/2026-12-12?flags=ring-of-the-day');
    const target = resolveDayRoute(
      { pathname: '/day/2026-12-12', search: '?flags=ring-of-the-day', hash: '' },
      NOON,
    );
    expect(`${target?.pathname}${target?.search}`).toBe(
      `${formatAddress(ringOfTheDay('2026-12-12').address)}&flags=ring-of-the-day`,
    );

    // December 2026 is the first month and the latest: both arrows are at their ends.
    const [prev, next] = Array.from(
      dialog.querySelectorAll<HTMLButtonElement>('.aw-rotd-cal-head button'),
    );
    expect(prev?.disabled).toBe(true);
    expect(next?.disabled).toBe(true);

    // It fits the window, and closing removes it and gives the calendar back for next time.
    const r = dialog.getBoundingClientRect();
    expect(r.top).toBeGreaterThanOrEqual(0);
    expect(r.bottom).toBeLessThanOrEqual(900);
    (dialog.querySelector('.aw-rotd-cal-head button:last-of-type') as HTMLButtonElement).click();
    expect(document.querySelector('dialog.aw-rotd-cal')).toBeNull();
    expect(ctrl.openCalendar()?.element.open).toBe(true);
    ctrl.stop();
    ctrl = undefined;
    expect(document.querySelector('dialog.aw-rotd-cal')).toBeNull();
  });

  it('pages back through earlier months and fits a phone', async () => {
    await page.viewport(390, 844);
    const later = Date.parse('2027-02-03T08:00:00Z');
    ctrl = attachRingOfTheDay(fakeApp('amber-hollow').app, {
      now: () => later,
      tickMs: 0,
      progressSource: null,
      locale: 'en-GB',
      timeZone: 'UTC',
    });
    const dialog = ctrl.openCalendar()?.element;
    if (!dialog) throw new Error('no calendar');
    const month = () => text('.aw-rotd-cal-month', dialog);
    const [prev, next] = Array.from(
      dialog.querySelectorAll<HTMLButtonElement>('.aw-rotd-cal-head button'),
    );
    expect(month()).toBe('February 2027');
    expect(next?.disabled).toBe(true);
    // Not on a day's ring: today is selected, with the way there.
    expect(text('.aw-rotd-detail a', dialog)).toBe("Go to today's ring");
    prev?.click();
    expect(month()).toBe('January 2027');
    expect(dialog.querySelectorAll('.aw-rotd-cell:not(:disabled)')).toHaveLength(31);
    expect(text('.aw-rotd-detail-date', dialog)).toBe('31 January 2027');
    prev?.click();
    expect(month()).toBe('December 2026');
    expect(prev?.disabled).toBe(true);
    expect(dialog.querySelectorAll('.aw-rotd-cell:not(:disabled)')).toHaveLength(21);
    next?.click();
    next?.click();
    expect(month()).toBe('February 2027');

    const r = dialog.getBoundingClientRect();
    expect(r.left).toBeGreaterThanOrEqual(0);
    expect(r.right).toBeLessThanOrEqual(390);
    expect(dialog.scrollWidth).toBeLessThanOrEqual(dialog.clientWidth);
    await page.viewport(1440, 900);
  });
});
