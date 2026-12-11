// Real-DOM tests for the signal fires panel (`web-signal-fires`, #4926).
import type { MainToSim, RingPos } from '@arcward/core';
import { afterEach, describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import { ringSpecFromName } from '../world.ts';
import { attachSignalFires, SIGNAL_FIRES_STYLE_ID } from './boot.ts';
import type { RenderFire } from './model.ts';

const T0 = 1_797_000_000;
const cleanups: (() => void)[] = [];

afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
  document.getElementById(SIGNAL_FIRES_STYLE_ID)?.remove();
  document.documentElement.classList.remove('aw-clean');
  for (const k of Object.keys(localStorage)) {
    if (k.startsWith('arcward.signal-fires')) localStorage.removeItem(k);
  }
});

function harness() {
  const { spec } = ringSpecFromName('amber-hollow', { ringClass: 'small' });
  const sent: MainToSim[] = [];
  const drawn: { near: readonly RenderFire[]; far: readonly RenderFire[] }[] = [];
  const state = { pos: { ts0: 10, s: 5, u: 0, h: 101.65 } as RingPos, now: T0 };
  const app = {
    spec,
    sim: { send: (m: MainToSim) => void sent.push(m) },
    readLiveView: () => ({ tick: 1, pos: state.pos, look: [0, 0] as const }),
    exitPointerLock() {},
  } as unknown as App;
  const attach = () => {
    const c = attachSignalFires(app, {
      now: () => state.now,
      getGroundHeightM: () => 100,
      renderSender: {
        send: (_k, near, far) => void drawn.push({ near, far }),
        clear() {},
        close() {},
      },
    });
    cleanups.push(() => c.stop());
    return c;
  };
  const q = <T extends HTMLElement>(sel: string) =>
    document.querySelector<T>(`.aw-signal-fires ${sel}`);
  const walk = (metres: number) => {
    state.pos = { ...state.pos, ts0: state.pos.ts0 + Math.round(metres / 64) };
  };
  return { app, attach, state, sent, drawn, q, walk };
}

describe('signal fires panel (?flags=signal-fires)', () => {
  it('lights a fire where you stand and lists it with its time left', () => {
    const h = harness();
    const c = h.attach();
    const action = h.q<HTMLButtonElement>('[data-action="light"]');
    expect(action?.textContent).toBe('Light a fire');
    action?.click();
    expect(h.q('[role="status"]')?.textContent).toBe('Fire lit. It burns for 12 hours.');
    const rows = document.querySelectorAll('.aw-signal-fires li');
    expect(rows).toHaveLength(1);
    expect(rows[0]?.textContent).toContain('12 h 0 min left');
    expect(rows[0]?.textContent).toContain('here');
    // The fire sits on the ground, not at eye height.
    expect(h.drawn.at(-1)?.near[0]?.pos.h).toBe(100);
    expect(h.q('summary')?.textContent).toBe('Fires (1 burning)');
    c.stop();
    expect(document.querySelector('.aw-signal-fires')).toBeNull();
  });

  it('offers to feed the fire you stand at, and lighting again there is not offered', () => {
    const h = harness();
    h.attach();
    h.q<HTMLButtonElement>('[data-action="light"]')?.click();
    h.state.now += 3600;
    const feed = h.q<HTMLButtonElement>('[data-action="feed"]');
    expect(feed?.textContent).toBe('Feed the fire');
    expect(h.q('[data-action="light"]')).toBeNull();
    feed?.click();
    expect(h.q('[role="status"]')?.textContent).toBe('Fed. 23 h 0 min left.');
  });

  it('refuses the fourth fire with the reason', () => {
    const h = harness();
    const c = h.attach();
    for (let i = 0; i < 4; i++) {
      h.q<HTMLButtonElement>('[data-action="light"]')?.click();
      h.walk(640);
      c.refresh();
    }
    expect(document.querySelectorAll('.aw-signal-fires li')).toHaveLength(3);
    expect(h.q('[role="status"]')?.textContent).toBe(
      'You already have three fires burning. Wait for one to burn out before lighting another.',
    );
  });

  it('fires survive a reload', () => {
    const h = harness();
    const first = h.attach();
    h.q<HTMLButtonElement>('[data-action="light"]')?.click();
    h.walk(6400);
    first.refresh();
    h.q<HTMLButtonElement>('[data-action="light"]')?.click();
    first.stop();

    h.state.now += 600;
    h.attach();
    const rows = document.querySelectorAll('.aw-signal-fires li');
    expect(rows).toHaveLength(2);
    expect(rows[1]?.textContent).toContain('6.4 km');
    expect(rows[1]?.textContent).toContain('11 h 50 min left');
    // Both are sent to the renderer straight away: one close by, one on the arch.
    expect(h.drawn.at(-1)?.near).toHaveLength(1);
    expect(h.drawn.at(-1)?.far).toHaveLength(1);
  });

  it('"Show the way" sets a waypoint at the fire', () => {
    const h = harness();
    const c = h.attach();
    h.q<HTMLButtonElement>('[data-action="light"]')?.click();
    h.walk(6400);
    c.refresh();
    h.q<HTMLButtonElement>('li [data-action="way"]')?.click();
    const msg = h.sent.at(-1) as Extract<MainToSim, { type: 'setWaypoint' }>;
    expect(msg.type).toBe('setWaypoint');
    expect(msg.pos).toMatchObject({ ts0: 10, s: 5, u: 0 });
    expect(msg.label).toBe('Signal fire');
  });

  it('is hidden in the clean view and its buttons are big enough to press', () => {
    const h = harness();
    h.attach();
    const root = document.querySelector<HTMLElement>('.aw-signal-fires');
    const details = h.q<HTMLDetailsElement>('details');
    if (details) details.open = true;
    const btn = h.q<HTMLButtonElement>('[data-action="light"]');
    expect(btn?.getBoundingClientRect().height).toBeGreaterThanOrEqual(28);
    document.documentElement.classList.add('aw-clean');
    expect(root && getComputedStyle(root).display).toBe('none');
  });

  it('merges shared fires across two browser sessions and feeds remote fires without leaking local fetches', async () => {
    const { spec } = ringSpecFromName('amber-hollow', { ringClass: 'small' });
    let timeS = T0;
    const fires: Array<{
      id: string;
      pos: RingPos;
      litAtS: number;
      burnsOutAtS: number;
    }> = [];
    const fetchStub = async (input: string, init?: RequestInit): Promise<Response> => {
      const url = new URL(input, 'https://arcward.test');
      if (url.pathname.endsWith('/feed') && init?.method === 'POST') {
        const fire = fires[0];
        if (!fire)
          return new Response(JSON.stringify({ ok: false, code: 'unknown-fire' }), { status: 404 });
        fire.burnsOutAtS = Math.min(timeS + 24 * 3600, fire.burnsOutAtS + 12 * 3600);
        return new Response(JSON.stringify({ ok: true, fire }), { status: 200 });
      }
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body ?? '{}')) as { pos: RingPos };
        const created = {
          id: `remote-${fires.length + 1}`,
          pos: body.pos,
          litAtS: timeS,
          burnsOutAtS: timeS + 12 * 3600,
        };
        fires.push(created);
        return new Response(JSON.stringify({ ok: true, fire: created }), { status: 201 });
      }
      return new Response(
        JSON.stringify({ ok: true, ringKey: 'amber-hollow', serverTimeS: timeS, fires }),
        { status: 200 },
      );
    };

    const drawnA: { near: readonly RenderFire[]; far: readonly RenderFire[] }[] = [];
    const drawnB: { near: readonly RenderFire[]; far: readonly RenderFire[] }[] = [];
    const posA: RingPos = { ts0: 10, s: 5, u: 0, h: 101.65 };
    const appA = {
      spec,
      route: { kind: 'shared' },
      sim: { send() {} },
      readLiveView: () => ({ tick: 1, pos: posA, look: [0, 0] as const }),
      exitPointerLock() {},
    } as unknown as App;

    const first = attachSignalFires(appA, {
      now: () => timeS,
      getGroundHeightM: () => 100,
      fetchImpl: fetchStub,
      pollIntervalMs: 0,
      renderSender: {
        send: (_k, near, far) => void drawnA.push({ near, far }),
        clear() {},
        close() {},
      },
    });
    cleanups.push(() => first.stop());
    document.querySelector<HTMLButtonElement>('.aw-signal-fires [data-action="light"]')?.click();
    await new Promise((r) => setTimeout(r, 15));
    first.stop();

    timeS += 3600;
    const posB: RingPos = { ts0: 10, s: 7, u: 0, h: 101.65 };
    const appB = {
      spec,
      route: { kind: 'shared' },
      sim: { send() {} },
      readLiveView: () => ({ tick: 1, pos: posB, look: [0, 0] as const }),
      exitPointerLock() {},
    } as unknown as App;

    const second = attachSignalFires(appB, {
      now: () => timeS,
      getGroundHeightM: () => 100,
      fetchImpl: fetchStub,
      pollIntervalMs: 0,
      renderSender: {
        send: (_k, near, far) => void drawnB.push({ near, far }),
        clear() {},
        close() {},
      },
    });
    cleanups.push(() => second.stop());
    await second.pollShared();
    await new Promise((r) => setTimeout(r, 15));

    expect(drawnB.at(-1)?.near).toHaveLength(1);
    const feedBtn = document.querySelector<HTMLButtonElement>(
      '.aw-signal-fires [data-action="feed"]',
    );
    expect(feedBtn?.hidden).toBe(false);
    feedBtn?.click();
    await new Promise((r) => setTimeout(r, 15));
    expect(fires[0]?.burnsOutAtS).toBe(timeS + 23 * 3600);
  });
});
