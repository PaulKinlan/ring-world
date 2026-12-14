// Real-DOM tests for the Upcoming panel (`web-upcoming-panel`, #4905).
import type { MainToSim, MigrationForecastResult, RingPos, SimToMain } from '@arcward/core';
import { SIGNAL_CAIRNS_EVENT } from '@arcward/ui';
import { afterEach, describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import type { App } from '../app.ts';
import { ringSpecFromName } from '../world.ts';
import { attachUpcoming, UPCOMING_STYLE_ID } from './boot.ts';
import { NO_PLACES_HINT, WAITING_HINT } from './panel.ts';
import type { StorageLike } from './store.ts';

// Friday 11 December 2026, 19:30:00 UTC.
const T0 = Date.UTC(2026, 11, 11, 19, 30, 0);
const cleanups: (() => void)[] = [];

afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
  document.getElementById(UPCOMING_STYLE_ID)?.remove();
  document.documentElement.classList.remove('aw-clean');
});

function memory(): StorageLike & { data: Map<string, string>; removeItem(k: string): void } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
  };
}

function harness(ringClass = 'small', flags: readonly string[] = ['weather', 'ecology']) {
  const { spec } = ringSpecFromName('amber-hollow', { ringClass: ringClass as never });
  const sent: MainToSim[] = [];
  const storage = memory();
  const state = {
    pos: { ts0: 10, s: 5, u: 0, h: 101.65 } as RingPos,
    timeS: 1_000 as number | null,
    now: T0,
  };
  const app = {
    spec,
    flags,
    sim: { send: (m: MainToSim) => void sent.push(m) },
    readCurrentView: () =>
      state.timeS === null
        ? null
        : { pos: state.pos, look: [0, 0] as const, timeS: state.timeS, mode: 'walk' as const },
    readLiveView: () => ({ tick: 1, pos: state.pos, look: [0, 0] as const }),
    exitPointerLock() {},
  } as unknown as App;
  const attach = () => {
    const c = attachUpcoming(app, {
      now: () => state.now,
      storage,
      tickMs: 0,
      rateSampleMs: 0,
      locale: 'en-GB',
      timeZone: 'UTC',
    });
    cleanups.push(() => c.stop());
    return c;
  };
  const q = <T extends HTMLElement>(sel: string) =>
    document.querySelector<T>(`.aw-upcoming ${sel}`);
  const all = (sel: string) => [...document.querySelectorAll<HTMLElement>(`.aw-upcoming ${sel}`)];
  return { app, attach, state, sent, storage, q, all };
}

type ForecastReply = 'passing' | 'unavailable' | 'silent';

/** A sim channel that answers `forecastMigrations` the way the worker does (#5053). */
function fakeSim(reply: () => ForecastReply, sent: MainToSim[]) {
  const listeners = new Set<(m: Extract<SimToMain, { type: 'migrationForecast' }>) => void>();
  return {
    listeners,
    send(m: MainToSim) {
      sent.push(m);
      if (m.type !== 'forecastMigrations') return;
      const mode = reply();
      if (mode === 'silent') return;
      const answer: MigrationForecastResult =
        mode === 'unavailable'
          ? { id: m.id, available: false, places: [] }
          : {
              id: m.id,
              available: true,
              places: m.places.map((p) => ({
                id: p.id,
                // Twenty game minutes from the harness clock (timeS 1000), for 15 minutes.
                passings: [{ startS: 2_200, endS: 3_100, strength: 0.7, speciesId: 'l2-v0' }],
              })),
            };
      // Answered later, on another task, like a real worker.
      setTimeout(() => {
        for (const fn of listeners) fn({ v: 1, type: 'migrationForecast', ...answer });
      }, 5);
    },
    on(type: string, fn: (m: Extract<SimToMain, { type: 'migrationForecast' }>) => void) {
      if (type === 'migrationForecast') listeners.add(fn);
      return () => void listeners.delete(fn);
    },
  };
}

describe('Upcoming panel (?flags=ring-alerts)', () => {
  it('shows a one-line hint when no places are watched', async () => {
    const h = harness();
    const c = h.attach();
    await c.refresh();
    expect(h.q('summary')?.textContent).toBe('Upcoming');
    expect(h.q('.aw-upcoming-hint')?.textContent).toBe(NO_PLACES_HINT);
    expect(h.q('.aw-upcoming-hint')?.hidden).toBe(false);
    expect(h.all('.aw-upcoming-line')).toHaveLength(0);
    expect(h.q('.aw-upcoming-places summary')?.textContent).toBe('Watched places (0 of 8)');
  });

  it('lists what happens next where you stand, in local time, and says "now" in compact view', async () => {
    const h = harness();
    const c = h.attach();
    h.q<HTMLButtonElement>('[data-view="compact"]')?.click();
    h.q<HTMLButtonElement>('[data-action="watch-here"]')?.click();
    await c.refresh();
    expect(h.q('[role="status"]')?.textContent).toBe('Watching Spot 1.');
    const lines = h.all('.aw-upcoming-line');
    expect(lines.length).toBeGreaterThanOrEqual(3);
    expect(lines.length).toBeLessThanOrEqual(10);
    expect(h.q('summary')?.textContent).toBe(`Upcoming (${lines.length})`);
    const texts = lines.map((li) => li.querySelector('.aw-upcoming-text')?.textContent ?? '');
    // One line per kind for the one place, each naming it.
    expect(new Set(texts).size).toBe(texts.length);
    for (const t of texts) expect(/ (Spot 1|across the ring)$/.test(t)).toBe(true);
    expect(texts).toContain('Archlight at Spot 1');
    expect(texts).toContain('First light at Spot 1');
    expect(texts.some((t) => / begins across the ring$/.test(t))).toBe(true);
    const whens = lines.map((li) => li.querySelector('.aw-upcoming-when')?.textContent ?? '');
    for (const w of whens) {
      expect(w).toMatch(
        /^(now(, until (tomorrow |\w{3} )?\d\d:\d\d)?|in \d+ (min|h)( \d+ min)? · (tomorrow )?\d\d:\d\d|(tomorrow|\w{3}) \d\d:\d\d)$/,
      );
    }
    // The small ring's day is 75 minutes, so the next nightfall or dawn is within the hour:
    // 19:30 UTC plus less than 75 minutes.
    const soon = whens.find((w) => w.startsWith('in '));
    expect(soon).toMatch(/· (19:[3-5]\d|20:[0-4]\d)$/);

    // Walk the game clock into the dark spell: that line now says "now".
    const eclipse = c.lines.find((l) => l.kind === 'eclipse');
    expect(eclipse).toBeDefined();
    if (eclipse && !eclipse.inProgress && eclipse.startMs !== null) {
      const ahead = (eclipse.startMs - T0) / 1000 + 30;
      h.state.timeS = 1_000 + ahead;
      h.state.now = T0 + ahead * 1000;
      await c.refresh();
    }
    const nowLine = h
      .all('.aw-upcoming-line[data-now]')
      .find((li) => li.querySelector('.aw-upcoming-text')?.textContent === 'Archlight at Spot 1');
    expect(nowLine?.querySelector('.aw-upcoming-when')?.textContent).toMatch(/^now, until /);
  });

  it('sets a waypoint on the place of a line', async () => {
    const h = harness();
    const c = h.attach();
    h.q<HTMLButtonElement>('[data-view="compact"]')?.click();
    h.q<HTMLButtonElement>('[data-action="watch-here"]')?.click();
    await c.refresh();
    const button = h.q<HTMLButtonElement>('.aw-upcoming-line button[data-line]');
    expect(button?.textContent).toBe('Set waypoint');
    expect(button?.getAttribute('aria-label')).toBe('Set a waypoint on Spot 1');
    button?.click();
    expect(h.sent).toEqual([
      { v: 1, type: 'setWaypoint', pos: { ts0: 10, s: 5, u: 0, h: 101.65 }, label: 'Spot 1' },
    ]);
    expect(h.q('[role="status"]')?.textContent).toBe('Waypoint set on Spot 1.');
  });

  it('watches and unwatches landmarks, pins and cairns, and remembers them per ring', async () => {
    const h = harness();
    h.storage.setItem(
      `arcward.waypoints.v1:${h.app.spec?.name}:${h.app.spec?.ringClass}`,
      JSON.stringify([]),
    );
    const c = h.attach();
    await c.refresh();
    const landmark = h.q<HTMLButtonElement>('button[data-place^="landmark:"]');
    expect(landmark?.textContent).toBe('Watch');
    expect(landmark?.getAttribute('aria-pressed')).toBe('false');
    const landmarkId = landmark?.dataset.place ?? '';
    landmark?.click();
    await c.refresh();
    expect(c.watched.map((p) => p.id)).toEqual([landmarkId]);
    const pressed = h.q<HTMLButtonElement>(`button[data-place="${landmarkId}"]`);
    expect(pressed?.getAttribute('aria-pressed')).toBe('true');
    expect(pressed?.textContent).toBe('Stop watching');
    expect(h.all('.aw-upcoming-text').length).toBeGreaterThan(0);
    const saved = [...h.storage.data.keys()].filter((k) =>
      k.startsWith('arcward.upcoming.watch.v1:'),
    );
    expect(saved).toHaveLength(1);

    // A cairn announced by the signal cairns feature can be watched too.
    document.dispatchEvent(
      new CustomEvent(SIGNAL_CAIRNS_EVENT, {
        detail: {
          active: true,
          readView: null,
          cairns: [{ id: 'c1', label: 'Water <b>north</b>', pos: { ts0: 40, s: 1, u: 2, h: 3 } }],
        },
      }),
    );
    const cairn = h.q<HTMLButtonElement>('button[data-place="cairn:c1"]');
    expect(cairn?.getAttribute('aria-label')).toBe('Watch Water <b>north</b>');
    expect(h.q('.aw-upcoming-places b')).toBeNull();
    cairn?.click();
    await c.refresh();
    expect(c.watched.map((p) => p.id)).toEqual([landmarkId, 'cairn:c1']);

    // A second panel on the same ring starts with the same places.
    c.stop();
    const again = h.attach();
    await again.refresh();
    expect(again.watched.map((p) => p.id)).toEqual([landmarkId, 'cairn:c1']);
    expect(h.q('.aw-upcoming-places summary')?.textContent).toBe('Watched places (2 of 8)');

    h.q<HTMLButtonElement>('button[data-place="cairn:c1"]')?.click();
    h.q<HTMLButtonElement>(`button[data-place="${landmarkId}"]`)?.click();
    expect(again.watched).toEqual([]);
    expect(h.all('.aw-upcoming-text')).toHaveLength(0);
    expect(h.q('.aw-upcoming-hint')?.textContent).toBe(NO_PLACES_HINT);
    expect(h.q('[role="status"]')?.textContent).toMatch(/^No longer watching /);
  });

  it('waits for the ring clock, leaves out weather kinds when the weather is off, and hides in clean view', async () => {
    const h = harness('great', []);
    h.state.timeS = null;
    const c = h.attach();
    h.q<HTMLButtonElement>('[data-action="watch-here"]')?.click();
    await c.refresh();
    expect(h.q('.aw-upcoming-hint')?.textContent).toBe(WAITING_HINT);
    h.state.timeS = 500;
    await c.refresh();
    const texts = h.all('.aw-upcoming-text').map((n) => n.textContent);
    // A great ring's day is more than five of ours; the window still reaches its next eclipse.
    expect(texts).toContain('Eclipse over Spot 1');
    expect(texts.every((t) => !/begins|rain|snow|storm/i.test(t ?? ''))).toBe(true);
    document.documentElement.classList.add('aw-clean');
    expect(getComputedStyle(c.element).display).toBe('none');
    c.stop();
    expect(document.querySelector('.aw-upcoming')).toBeNull();
  });

  it('asks the sim worker for migrations and lists them with the rest (#5053)', async () => {
    const h = harness();
    let mode: ForecastReply = 'passing';
    const sim = fakeSim(() => mode, h.sent);
    (h.app as { sim: unknown }).sim = sim;
    const c = attachUpcoming(h.app, {
      now: () => h.state.now,
      storage: h.storage,
      tickMs: 0,
      rateSampleMs: 0,
      forecastTimeoutMs: 50,
      locale: 'en-GB',
      timeZone: 'UTC',
    });
    cleanups.push(() => c.stop());
    // No watched places: nothing to ask.
    await c.refresh();
    expect(h.sent.filter((m) => m.type === 'forecastMigrations')).toHaveLength(0);

    h.q<HTMLButtonElement>('[data-action="watch-here"]')?.click();
    await c.refresh();
    const asks = h.sent.filter((m) => m.type === 'forecastMigrations');
    expect(asks.length).toBeGreaterThan(0);
    const ask = asks.at(-1);
    if (ask?.type !== 'forecastMigrations') throw new Error('no request');
    expect(ask.places.map((p) => p.id)).toEqual([c.watched[0]?.id]);
    expect(ask.places[0]?.pos).toEqual({ ts0: 10, s: 5, u: 0, h: 101.65 });
    expect(ask.fromS).toBe(1_000);
    expect(ask.toS).toBeGreaterThan(ask.fromS);
    expect(ask.maxPerPlace).toBe(4);
    const texts = () => h.all('.aw-upcoming-text').map((el) => el.textContent ?? '');
    expect(texts()).toContain('The migration reaches Spot 1');
    const line = c.lines.find((l) => l.kind === 'migration');
    expect(line?.when).toBe('in 20 min · 19:50');
    expect(line?.ringWide).toBe(false);

    // Ecology still warming up, or a worker that does not answer: the other lines stay.
    mode = 'unavailable';
    await c.refresh();
    expect(texts()).not.toContain('The migration reaches Spot 1');
    expect(texts()).toContain('First light at Spot 1');
    mode = 'silent';
    await c.refresh();
    expect(texts()).not.toContain('The migration reaches Spot 1');
    expect(texts()).toContain('First light at Spot 1');

    // Stopping lets go of the worker channel.
    c.stop();
    expect(sim.listeners.size).toBe(0);
  });

  it('does not ask for migrations while ecology is off', async () => {
    const h = harness('small', ['weather']);
    const sim = fakeSim(() => 'passing', h.sent);
    (h.app as { sim: unknown }).sim = sim;
    const c = h.attach();
    h.q<HTMLButtonElement>('[data-action="watch-here"]')?.click();
    await c.refresh();
    expect(h.sent.filter((m) => m.type === 'forecastMigrations')).toHaveLength(0);
    expect(c.lines.some((l) => l.kind === 'migration')).toBe(false);
    expect(sim.listeners.size).toBe(0);
  });

  it('renders living ring calendar grouped by day & place, directions only for places, keyboard agenda, optional toggle, paused reason, and #5987 visit events (#5990)', async () => {
    const h = harness('small', ['weather', 'ecology', 'terminator-weather']);
    const visits: unknown[] = [];
    const onVisit = (e: Event) => visits.push((e as CustomEvent).detail);
    document.addEventListener('arcward:upcoming-visit', onVisit);

    const c = attachUpcoming(h.app, {
      now: () => h.state.now,
      storage: h.storage,
      tickMs: 0,
      rateSampleMs: 0,
      locale: 'en-GB',
      timeZone: 'UTC',
    });
    cleanups.push(() => {
      document.removeEventListener('arcward:upcoming-visit', onVisit);
      c.stop();
    });

    // Request watching a ridge landmark + field spot via #5987 CustomEvent contract.
    h.q<HTMLButtonElement>('button[data-place^="landmark:"]')?.click();
    // Invalid coordinates on arcward:upcoming-watch-request must be ignored cleanly.
    document.dispatchEvent(
      new CustomEvent('arcward:upcoming-watch-request', {
        detail: {
          id: 'fg:bad',
          name: 'Invalid',
          source: 'spot',
          pos: { ts0: Number.NaN, s: 0, u: 0, h: 0 },
        },
      }),
    );
    document.dispatchEvent(
      new CustomEvent('arcward:upcoming-watch-request', {
        detail: {
          id: 'fg:wetland',
          name: 'Wetland reeds',
          source: 'spot',
          pos: { ts0: 12, s: 40, u: -10, h: 5 },
        },
      }),
    );
    expect(c.watched.some((p) => p.id === 'fg:bad')).toBe(false);
    await c.refresh();

    // Living Calendar shows day groups, place groups, metadata chips, and shadow-edge crossings.
    expect(h.all('.aw-upcoming-day').length).toBeGreaterThanOrEqual(2);
    expect(h.all('.aw-upcoming-place-group').length).toBeGreaterThanOrEqual(2);
    expect(h.all('.aw-upcoming-entry[data-kind="shadow-edge"]').length).toBeGreaterThanOrEqual(1);

    // Place-specific occurrences carry Directions + Set waypoint; ring-wide season-turn NEVER does.
    const seasonEntry = h.q<HTMLElement>('.aw-upcoming-entry[data-kind="season-turn"]');
    expect(seasonEntry).not.toBeNull();
    expect(seasonEntry?.querySelector('.aw-upcoming-directions')).toBeNull();
    expect(seasonEntry?.querySelector('button[data-line]')).toBeNull();

    const ridgeEclipse = h.q<HTMLElement>('.aw-upcoming-entry[data-kind="eclipse"]');
    expect(ridgeEclipse?.querySelector('.aw-upcoming-directions')?.textContent).toMatch(
      /^Directions: /,
    );
    expect(ridgeEclipse?.querySelector('button[data-line]')).not.toBeNull();

    // Naturalist visit coordination dispatches arcward:upcoming-visit cleanly.
    const fieldNoteBtn = seasonEntry?.querySelector<HTMLButtonElement>('button[data-visit]');
    fieldNoteBtn?.click();
    expect(visits.length).toBe(1);

    // Open details panel so entries are visible & focusable, then test ArrowDown / Home navigation.
    h.q<HTMLElement>('details > summary')?.click();
    const floatingHost = document.querySelector<HTMLElement>('.aw-upcoming.aw-upcoming-floating');
    expect(floatingHost ? getComputedStyle(floatingHost).zIndex : '').toBe('50');
    try {
      await page.viewport(390, 844);
      expect(
        h.q<HTMLElement>('details > summary')?.getBoundingClientRect().height,
      ).toBeGreaterThanOrEqual(43.5);
      expect(
        h.q<HTMLButtonElement>('button[data-visit]')?.getBoundingClientRect().height,
      ).toBeGreaterThanOrEqual(43.5);
    } finally {
      await page.viewport(1280, 720);
    }
    const entries = h.all('.aw-upcoming-entry');
    expect(entries.length).toBeGreaterThanOrEqual(2);
    entries[0]?.focus();
    entries[0]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(document.activeElement).toBe(entries[1]);
    entries[1]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
    expect(document.activeElement).toBe(entries[0]);

    // Paused clock updates clock banner explanation clearly & removes wall arrival times.
    let simMs = T0;
    const pausedNow = () => {
      simMs += 300;
      return simMs;
    };
    const pausedCtrl = attachUpcoming(
      {
        ...h.app,
        readCurrentView: () => ({
          pos: h.state.pos,
          look: [0, 0] as const,
          timeS: 1_000,
          mode: 'walk' as const,
        }),
      } as unknown as App,
      {
        now: pausedNow,
        storage: null,
        tickMs: 0,
        rateSampleMs: 10,
      },
    );
    cleanups.push(() => pausedCtrl.stop());
    await pausedCtrl.refresh();
    expect(pausedCtrl.clockInfo.status).toBe('paused');
    expect(pausedCtrl.clockInfo.wallTimesValid).toBe(false);
    expect(
      pausedCtrl.element.querySelector('.aw-upcoming-clock[data-status="paused"]'),
    ).not.toBeNull();

    // Keep the calendar optional: hiding calendar collapses straight to compact list.
    h.q<HTMLButtonElement>('[data-action="toggle-calendar"]')?.click();
    expect(h.q<HTMLElement>('.aw-upcoming-calendar')?.hidden).toBe(true);
    expect(h.q<HTMLElement>('.aw-upcoming-lines')?.hidden).toBe(false);
    expect(h.q<HTMLButtonElement>('[data-action="toggle-calendar"]')?.textContent).toBe(
      'Enable calendar',
    );
  });
});
