import type { RingPos } from '@arcward/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import { createSurvivalSurfaceSampler } from '../survival/surface-sampler.ts';
import { buildRing } from '../world.ts';
import { attachDayThread, type DayThreadController } from './boot.ts';
import { DAY_THREAD_STORAGE_KEY } from './home.ts';
import { announceFire, announceMark } from './marks.ts';
import { loadRecord } from './record.ts';

const HOUR = 3_600_000;
const address = { ring: 'amber-hollow', overrides: { ringClass: 'small' as const }, flags: [] };
const { spec } = buildRing(address.ring, address.overrides);

const surfaceAt = createSurvivalSurfaceSampler();
/** A spot with dry land around it. */
const dry: RingPos = (() => {
  for (let ts0 = 0; ts0 < 4000; ts0 += 40) {
    const at = { ts0, s: 10, u: 0, h: 0 };
    const kinds = [0, 5].map((ds) => surfaceAt(spec, { ...at, s: 10 + ds })?.waterKind);
    if (kinds.every((k) => k === 'none')) return at;
  }
  throw new Error('no dry land');
})();

let ctrl: DayThreadController | undefined;
// Every test file shares one browser profile, and any that starts the game saves a visit.
beforeEach(() => localStorage.clear());
afterEach(() => {
  ctrl?.stop();
  ctrl = undefined;
  localStorage.clear();
  document.body.replaceChildren();
});

function setUp(over: { openFiresPort?: () => MessagePort | null } = {}) {
  const pos = { ...dry };
  const sent: { type: string }[] = [];
  let clock = Date.UTC(2026, 11, 22, 20);
  const app = {
    spec,
    address,
    flags: [],
    sim: { send: (m: { type: string }) => sent.push(m) },
    render: { send: () => {} },
    readLiveView: () => ({ tick: 1, pos: { ...pos }, look: [0, 0] }),
    readCurrentView: () => ({ pos: { ...pos }, look: [0, 0], timeS: 1000, mode: 'walk' }),
  } as unknown as App;
  const start = () => {
    ctrl = attachDayThread(app, { now: () => clock, openFiresPort: () => null, ...over });
    return ctrl;
  };
  return { app, pos, sent, start, pass: (ms: number) => (clock += ms), at: () => clock };
}
const card = () => document.querySelector<HTMLElement>('.aw-day-thread');
const press = (label: string) =>
  [...(card()?.querySelectorAll('button') ?? [])].find((b) => b.textContent === label)?.click();
const play = (w: ReturnType<typeof setUp>, c: DayThreadController, seconds: number) => {
  for (let i = 0; i < seconds && !card(); i++) {
    w.pass(1000);
    c.tick();
  }
};

describe('the day thread', () => {
  it('stays silent and loads neither feature for a new player', () => {
    const c = setUp().start();
    c.tick();
    expect(card()).toBeNull();
    expect(document.querySelector('.aw-signal-fires, .aw-seed-carrying')).toBeNull();
  });

  it('keeps the last fire and grove, and forgets a grove that was removed', () => {
    const w = setUp();
    w.start();
    announceFire('k', { id: 'f', pos: w.pos, burnsOutAtS: w.at() / 1000 + 60 });
    announceMark({
      kind: 'grove',
      ringKey: 'k',
      id: 'g',
      pos: w.pos,
      plant: 'Frost larch',
      plantedMs: w.at(),
      trouble: '',
    });
    expect(loadRecord()).toMatchObject({ fire: { id: 'f' }, grove: { id: 'g' } });
    expect(loadRecord().fire?.path).toMatch(/^\/r\/amber-hollow\//);
    announceMark({ kind: 'grove-removed', ringKey: 'other', id: 'g' });
    expect(loadRecord().grove).toBeDefined();
    announceMark({ kind: 'grove-removed', ringKey: 'k', id: 'g' });
    expect(loadRecord().grove).toBeUndefined();
  });

  it('greets a returning player once, and leaves when they walk on', () => {
    const w = setUp();
    localStorage.setItem(
      DAY_THREAD_STORAGE_KEY,
      JSON.stringify({ v: 1, lastSeenMs: w.at() - 24 * HOUR }),
    );
    const c = w.start();
    c.tick();
    expect(card()?.textContent).toContain("Today's ring, the same for everyone, is");
    expect(loadRecord().lastSeenMs).toBe(w.at());
    w.pos.u += 150;
    c.tick();
    expect(card()).toBeNull();
    c.tick();
    expect(card()).toBeNull();
  });

  it('offers no fire when the link switches signal fires off', async () => {
    const w = setUp();
    Object.assign(w.app, { address: { ...address, flags: ['no-signal-fires'] } });
    const c = w.start();
    play(w, c, 1000);
    expect(card()).toBeNull();
    await c.openFires();
    expect(document.querySelector('.aw-signal-fires')).toBeNull();
  });

  it('offers a fire, lights it ahead, feeds it to a full day, and opens one render port', async () => {
    const { port1 } = new MessageChannel();
    const openFiresPort = vi.fn(() => port1);
    const w = setUp({ openFiresPort });
    // The fires feature reads the real clock.
    w.pass(Date.now() - w.at());
    const c = w.start();
    c.tick();
    play(w, c, 3000);
    expect(card()?.textContent).toContain('Light a fire here?');
    press('Light it');
    await vi.waitFor(() => expect(card()?.textContent).toContain('It will burn until'));
    expect(loadRecord().fire?.pos.s).not.toBe(w.pos.s);
    expect(openFiresPort).toHaveBeenCalledTimes(1);
    const lit = loadRecord().fire?.endsMs ?? 0;
    press('Add wood');
    await vi.waitFor(() => expect(loadRecord().fire?.endsMs).toBeGreaterThan(lit + 11 * HOUR));
    expect(document.querySelector<HTMLElement>('.aw-signal-fires')?.hidden).toBe(true);
    await c.openFires();
    expect(document.querySelector<HTMLElement>('.aw-signal-fires')?.hidden).toBe(false);
  });
});
