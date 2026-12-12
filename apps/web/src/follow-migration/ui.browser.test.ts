// The journey card, the herd marker and the page wiring in a real browser (#4948).
import type { RingKey, RingSpec } from '@arcward/core';
import { cylinderPresets, ringKey, ringSpecFromName } from '@arcward/ringspec';
import { FIELD_JOURNAL_ACTION_EVENT } from '@arcward/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import { attachFollowMigration, type FollowMigrationController } from './boot.ts';
import { createFollowMigrationModel, type FollowMigrationState } from './model.ts';
import { at, HOUR, TEST_C, testJourney } from './test-journey.ts';
import { type FollowMigrationUi, mountFollowMigrationUi } from './ui.ts';

const { spec: SPEC } = ringSpecFromName('amber-hollow', cylinderPresets.islandThree as never) as {
  spec: RingSpec;
};
const KEY = ringKey(SPEC) as RingKey;
const R = TEST_C / (2 * Math.PI);

function stateAfter(steps: (m: ReturnType<typeof createFollowMigrationModel>) => void) {
  const model = createFollowMigrationModel({});
  model.setRing(SPEC);
  steps(model);
  return model.state;
}

function buttons(root: ParentNode): HTMLButtonElement[] {
  return [...root.querySelectorAll<HTMLButtonElement>('button')];
}

let ui: FollowMigrationUi | null = null;
let ctrl: FollowMigrationController | null = null;
afterEach(() => {
  ui?.remove();
  ui = null;
  ctrl?.stop();
  ctrl = null;
});

describe('the follow-the-migration card', () => {
  it('offers to look, says when it is looking, and lists the herds to join', () => {
    const onAsk = vi.fn();
    const onJoin = vi.fn();
    ui = mountFollowMigrationUi(document, { onAsk, onJoin, onLeave: vi.fn() });
    const a = testJourney(KEY);
    ui.render(stateAfter(() => {}));
    buttons(ui.host)
      .find((b) => b.textContent === 'Follow a migration')
      ?.click();
    expect(onAsk).toHaveBeenCalledTimes(1);

    ui.render(stateAfter((m) => void m.requestOffer()));
    expect(ui.host.textContent).toContain('Looking for herds');

    ui.render(
      stateAfter((m) => {
        m.onView(at(0), a.startS + 60);
        m.setOffer([a]);
      }),
    );
    expect(ui.host.textContent).toContain('Blue shelf to Amber erg');
    buttons(ui.host)
      .find((b) => b.textContent === 'Join')
      ?.click();
    expect(onJoin).toHaveBeenCalledWith(a.id);

    ui.render(stateAfter((m) => m.setOffer([])));
    expect(ui.host.textContent).toContain('No herds are travelling near here');
  });

  it('shows each stage with its window in local time, and which were witnessed', () => {
    const onLeave = vi.fn();
    const a = testJourney(KEY);
    // Ring second 0 is 2026-12-12 00:00 UTC in this test.
    const zero = Date.UTC(2026, 11, 12) - a.startS * 1000;
    ui = mountFollowMigrationUi(document, {
      onAsk: vi.fn(),
      onJoin: vi.fn(),
      onLeave,
      ringTimeToMs: (s) => zero + s * 1000,
      timeZone: 'UTC',
      nowMs: () => Date.UTC(2026, 11, 12, 0, 2),
      readView: () => ({ pos: at(0), look: [0, 0] }),
    });
    const first = a.stages[0] as (typeof a.stages)[number];
    const state = stateAfter((m) => {
      m.onView(at(0), a.startS + 60, a.startS + 60);
      m.setOffer([a]);
      m.join(a.id);
      m.onView(first.pos, a.startS + 120, a.startS + 120);
    });
    ui.render(state);
    const rows = [...ui.host.querySelectorAll<HTMLElement>('.aw-fm-stage')];
    expect(rows.length).toBe(4);
    expect(rows[0]?.textContent).toContain('The wintering grounds in Blue shelf');
    expect(rows[0]?.textContent).toContain('00:00 to 01:00');
    expect(rows[0]?.dataset.witnessed).toBe('true');
    expect(rows[1]?.textContent).toContain('03:00 to 04:00');
    expect(rows[1]?.dataset.witnessed).toBe('false');
    expect(rows[1]?.dataset.when).toBe('next');
    expect(ui.host.textContent).toContain('You are with the herd');
    buttons(ui.host)
      .find((b) => b.textContent === 'Leave the herd')
      ?.click();
    expect(onLeave).toHaveBeenCalledTimes(1);
  });

  it('says how far and which way the herd is, without clock times on a free clock', () => {
    const a = testJourney(KEY);
    ui = mountFollowMigrationUi(document, {
      onAsk: vi.fn(),
      onJoin: vi.fn(),
      onLeave: vi.fn(),
      readView: () => ({ pos: at(8000), look: [0, 0] }),
    });
    ui.render(
      stateAfter((m) => {
        m.onView(at(8000), a.startS + 60);
        m.setOffer([a]);
        m.join(a.id);
        m.onView(at(8000), a.startS + 2 * HOUR);
      }),
    );
    expect(ui.host.querySelector('.aw-fm-herd')?.textContent).toBe(
      'The herd is 4.5 km behind you.',
    );
    // The card stays small: the next stage is on it, the full list is folded away.
    expect(ui.host.querySelector('.aw-fm-next')?.textContent).toMatch(
      /^Next: The crossing at .+, in 1 h\.$/,
    );
    expect(ui.host.querySelector<HTMLDetailsElement>('details.aw-fm-all')?.open).toBe(false);
    expect(ui.host.querySelector('details.aw-fm-all summary')?.textContent).toBe(
      'All 4 stages, 0 seen',
    );
    const next = ui.host.querySelector<HTMLElement>('.aw-fm-stage[data-when="next"]');
    expect(next?.textContent).toContain('in 1 h');
    expect(next?.textContent).not.toContain(' to ');
  });

  it('ends on a last page with a postcard offer when the page has postcards', () => {
    const onLeave = vi.fn();
    const onPostcard = vi.fn();
    const a = testJourney(KEY);
    const finished: FollowMigrationState = stateAfter((m) => {
      const first = a.stages[0] as (typeof a.stages)[number];
      m.onView(at(0), a.startS + 60);
      m.setOffer([a]);
      m.join(a.id);
      m.onView(first.pos, first.startS + 120);
      m.onView(at(0), a.endS + 10);
    });
    ui = mountFollowMigrationUi(document, { onAsk: vi.fn(), onJoin: vi.fn(), onLeave, onPostcard });
    ui.render(finished);
    expect(ui.host.textContent).toContain('You were there for 1 of 4 stages');
    const names = buttons(ui.host).map((b) => b.textContent);
    expect(names).toEqual(['Save a postcard', 'Done']);
    buttons(ui.host)[0]?.click();
    expect(onPostcard).toHaveBeenCalledTimes(1);
    buttons(ui.host)[1]?.click();
    expect(onLeave).toHaveBeenCalledTimes(1);
    ui.remove();
    ui = mountFollowMigrationUi(document, { onAsk: vi.fn(), onJoin: vi.fn(), onLeave });
    ui.render(finished);
    expect(buttons(ui.host).map((b) => b.textContent)).toEqual(['Done']);
  });

  it('puts the herd marker where the herd is on screen and hides it behind the camera', () => {
    const a = testJourney(KEY);
    ui = mountFollowMigrationUi(document, { onAsk: vi.fn(), onJoin: vi.fn(), onLeave: vi.fn() });
    ui.render(
      stateAfter((m) => {
        m.onView(at(3000, 50, 2), a.startS + 60);
        m.setOffer([a]);
        m.join(a.id);
        // The herd is at 3500 m, 50 m across; the next stage is at 6000 m.
        m.onView(at(3000, 50, 2), a.startS + 2 * HOUR);
      }),
    );
    ui.placeMarkers({ pos: at(3000, 50, 2), look: [0, 0] }, R, 1280, 720);
    expect(ui.herdMarker.hidden).toBe(false);
    expect(ui.herdMarker.textContent).toContain('Herd');
    expect(ui.herdMarker.textContent).toContain('500 m');
    expect(ui.herdMarker.style.transform).toContain('translate(640px');
    expect(ui.stageMarker.hidden).toBe(false);
    expect(ui.stageMarker.textContent).toContain('3.0 km');
    // All but at the stage, the herd's marker stands for both.
    ui.render(
      stateAfter((m) => {
        m.onView(at(5000, 100, 2), a.startS + 60);
        m.setOffer([a]);
        m.join(a.id);
        m.onView(at(5000, 100, 2), a.startS + 3 * HOUR - 60);
      }),
    );
    ui.placeMarkers({ pos: at(5000, 100, 2), look: [0, 0] }, R, 1280, 720);
    expect(ui.herdMarker.hidden).toBe(false);
    expect(ui.stageMarker.hidden).toBe(true);
    ui.render(
      stateAfter((m) => {
        m.onView(at(3000, 50, 2), a.startS + 60);
        m.setOffer([a]);
        m.join(a.id);
        m.onView(at(3000, 50, 2), a.startS + 2 * HOUR);
      }),
    );
    ui.placeMarkers({ pos: at(3000, 50, 2), look: [Math.PI, 0] }, R, 1280, 720);
    expect(ui.herdMarker.hidden).toBe(true);
    expect(ui.stageMarker.hidden).toBe(true);
    ui.placeMarkers(null, R, 1280, 720);
    expect(ui.herdMarker.hidden).toBe(true);
  });
});

describe('follow the migration on the page', () => {
  it('finds the herds when asked, joins one, and writes a pinned journal chapter at a stage', () => {
    const a = testJourney(KEY);
    const viewListeners: ((m: unknown) => void)[] = [];
    const app = {
      spec: SPEC,
      readCurrentView: () => ({ pos: at(0), look: [0, 0], timeS: 5, mode: 'walk' }),
      readLiveView: () => null,
      onRingChange: () => () => {},
      sim: {
        on: (type: string, fn: (m: unknown) => void) => {
          if (type === 'view') viewListeners.push(fn);
          return () => {};
        },
      },
    } as unknown as App;
    const entries: unknown[] = [];
    const onEntry = (ev: Event): void => void entries.push((ev as CustomEvent).detail);
    document.addEventListener(FIELD_JOURNAL_ACTION_EVENT, onEntry);
    const findJourneys = vi.fn(() => [a]);
    ctrl = attachFollowMigration(app, {
      storage: null,
      findJourneys,
      whenIdle: (work) => {
        work();
        return () => {};
      },
    });
    const send = (pos: ReturnType<typeof at>, ringNowS: number): void => {
      for (const fn of viewListeners) fn({ pos, look: [0, 0], timeS: 5, mode: 'walk', ringNowS });
    };
    send(at(0), a.startS + 60);
    const host = ctrl.ui.host;
    expect(findJourneys).not.toHaveBeenCalled();
    buttons(host)
      .find((b) => b.textContent === 'Follow a migration')
      ?.click();
    expect(findJourneys).toHaveBeenCalledTimes(1);
    expect(findJourneys.mock.calls[0]?.slice(1)).toEqual([a.startS + 60, at(0)]);
    buttons(host)
      .find((b) => b.textContent === 'Join')
      ?.click();
    expect(ctrl.model.state.phase).toBe('following');

    const stage = a.stages[1] as (typeof a.stages)[number];
    send(stage.pos, stage.startS + 30);
    send(stage.pos, stage.startS + 60);
    document.removeEventListener(FIELD_JOURNAL_ACTION_EVENT, onEntry);
    expect(entries).toEqual([
      {
        action: 'record-journey',
        pos: stage.pos,
        simTimeS: stage.startS + 30,
      },
    ]);
    expect(host.querySelector('[role="status"]')?.textContent).toContain(
      'You were there for the crossing',
    );
    ctrl.stop();
    expect(document.querySelector('.aw-fm-host')).toBeNull();
    expect(document.querySelector('.aw-fm-marker')).toBeNull();
  });
});
