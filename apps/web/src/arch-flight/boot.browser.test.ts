import { type AtlasEntry, fromAbsS, type MainToSim, type RingPos } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import { type ArchFlightController, attachArchFlight, HOLD_MS, QUIET_MS, TELL_MS } from './boot.ts';
import { LANDMARKS_TO_EARN } from './earn.ts';
import { serveLandmarks } from './landmark-service.ts';
import { angleBetween, directionTo, lookAlong } from './path.ts';

const { spec } = ringSpecFromName('amber-hollow');
const C = spec.circumferenceM;
const EYE: RingPos = fromAbsS(0.1 * C, C, 0, 900);
/** Dry land on this ring, so a flight ends on foot. */
const TARGET: RingPos = fromAbsS(0.42 * C, C, 0.1 * spec.widthM, 0);

let controller: ArchFlightController | undefined;
afterEach(() => {
  controller?.stop();
  controller = undefined;
  vi.useRealTimers();
});

function start(reducedMotion = false, reached = LANDMARKS_TO_EARN) {
  vi.useFakeTimers({
    toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'performance'],
  });
  const matches = (q: string) => reducedMotion && q.includes('reduced-motion');
  vi.spyOn(window, 'matchMedia').mockImplementation(
    (q) => ({ matches: matches(q) }) as MediaQueryList,
  );
  const sent: MainToSim[] = [];
  const view = { tick: 100, pos: { ...EYE }, look: [0, 0] as [number, number] };
  const app = {
    spec,
    readLiveView: () => view,
    readCurrentView: () => ({ ...view, timeS: 0 }),
    sim: { send: (m: MainToSim) => sent.push(m), on: () => () => undefined },
    onRingChange: () => () => undefined,
  } as unknown as App;
  const log = { ready: true, reached, has: () => false, stop: () => undefined };
  let onReached: (entry: AtlasEntry) => void = () => undefined;
  const channel = new MessageChannel();
  serveLandmarks(channel.port2);
  controller = attachArchFlight(app, channel.port1, (on) => {
    onReached = on;
    return log;
  });
  const reach = () => {
    log.reached++;
    onReached({ kind: 'peak', nameSeed: 7 } as AtlasEntry);
  };
  const $ = (cls: string) => document.querySelector<HTMLElement>(`.aw-af-${cls}`) as HTMLElement;
  return {
    sent,
    view,
    $,
    reach,
    lookUp: () => (view.look = lookAlong(directionTo(spec, EYE, TARGET))),
  };
}

/** Waits in real time, since the searches answer over a real port while the timers are faked. */
const realTimeout = window.setTimeout.bind(window);
const until = async (done: () => boolean | undefined): Promise<void> => {
  for (let i = 0; i < 500 && !done(); i++) await new Promise((r) => realTimeout(r, 10));
  expect(done()).toBe(true);
};
const tookOff = () => until(() => controller?.flying);

const key = (type: 'keydown' | 'keyup', code: string) =>
  window.dispatchEvent(new KeyboardEvent(type, { code, bubbles: true }));
const path = (sent: MainToSim[]) => sent.find((m) => m.type === 'followPath');
const clean = () => document.documentElement.classList.contains('aw-clean');

describe('arch flight on the page', () => {
  it('offers a flight only while the player looks up at the arch', () => {
    const t = start();
    vi.advanceTimersByTime(1000);
    expect(t.$('offer').hidden).toBe(true);
    t.lookUp();
    vi.advanceTimersByTime(600);
    expect(t.$('offer').hidden).toBe(false);
    expect(t.$('offer').textContent).toMatch(/Hold · Fly to .+ away · \d\d:\d\d there/);
    t.view.look = [0, 0];
    vi.advanceTimersByTime(200);
    expect(t.$('offer').hidden).toBe(true);
  });

  it('says what is left to do until three landmarks are reached, then offers the flight', async () => {
    const t = start(false, 1);
    t.lookUp();
    document.documentElement.classList.add('aw-arriving');
    vi.advanceTimersByTime(600);
    expect(t.$('line').textContent).toBe('');
    document.documentElement.classList.remove('aw-arriving');
    vi.advanceTimersByTime(600);
    expect(t.$('offer').hidden).toBe(true);
    await until(() => t.$('line').textContent !== '');
    expect(t.$('line').textContent).toMatch(/^Walk to 2 landmarks and you can fly up there\./);
    key('keydown', 'KeyE');
    vi.advanceTimersByTime(HOLD_MS * 2);
    key('keyup', 'KeyE');
    expect(t.sent).toEqual([]);
    vi.advanceTimersByTime(TELL_MS);
    expect(t.$('line').dataset.shown).toBe('false');

    t.reach();
    await until(() => t.$('line').dataset.shown === 'true');
    expect(t.$('line').textContent).toMatch(/^You found .+\. 1 more and you can fly to the arch\./);
    t.reach();
    expect(t.$('line').textContent).toMatch(
      /Now you can fly anywhere on the arch: look up and hold E\.$/,
    );
    vi.advanceTimersByTime(600);
    expect(t.$('offer').hidden).toBe(false);

    vi.advanceTimersByTime(TELL_MS);
    t.reach();
    expect(t.$('line').dataset.shown).toBe('false');
  });

  it('keeps a tap for the survey and flies on a hold', async () => {
    const t = start();
    t.lookUp();
    vi.advanceTimersByTime(600);
    key('keydown', 'KeyE');
    vi.advanceTimersByTime(HOLD_MS / 3);
    key('keyup', 'KeyE');
    vi.advanceTimersByTime(HOLD_MS * 2);
    expect(t.sent).toEqual([]);

    key('keydown', 'KeyE');
    vi.advanceTimersByTime(HOLD_MS + 200);
    await tookOff();
    const flight = path(t.sent);
    if (flight?.type !== 'followPath') throw new Error('no flight');
    expect(flight.keyframes[0]?.pos).toEqual(EYE);
    const end = flight.keyframes.at(-1)?.pos as RingPos;
    expect(Math.abs(angleBetween(end, TARGET, C))).toBeLessThan(0.001);
    expect(clean()).toBe(true);
    expect(t.$('line').checkVisibility()).toBe(true);
  });

  it('gives the page back at the end, marks the start and offers the way home', async () => {
    const t = start();
    t.lookUp();
    vi.advanceTimersByTime(600);
    t.$('offer').click();
    await tookOff();
    const flight = path(t.sent);
    if (flight?.type !== 'followPath') throw new Error('no flight');
    const last = flight.keyframes.at(-1);
    if (!last) throw new Error('empty flight');
    t.view.tick += Math.ceil(last.atS * 60) + 1;
    t.view.pos = { ...last.pos };
    t.view.look = [...last.look];
    vi.advanceTimersByTime(200);
    expect(controller?.flying).toBe(false);
    expect(clean()).toBe(true);
    expect(t.$('line').textContent).toMatch(/^You started there, .+ away$/);
    expect(t.sent.filter((m) => m.type === 'setMode').map((m) => m.mode)).toEqual(['fly', 'walk']);
    vi.advanceTimersByTime(QUIET_MS + 600);
    expect(clean()).toBe(false);
    document.documentElement.classList.add('aw-clean');
    expect(t.$('line').checkVisibility()).toBe(false);
    document.documentElement.classList.remove('aw-clean');
    expect(t.$('offer').textContent).toContain('Fly back');
  });

  it('lands at once when skipped', async () => {
    const t = start();
    t.lookUp();
    vi.advanceTimersByTime(600);
    t.$('offer').click();
    await tookOff();
    key('keydown', 'Escape');
    vi.advanceTimersByTime(1000);
    expect(t.sent.at(-1)).toMatchObject({ type: 'setMode', mode: 'walk' });
    expect(t.sent.some((m) => m.type === 'teleport')).toBe(true);
    expect(controller?.flying).toBe(false);
    vi.advanceTimersByTime(QUIET_MS);
    expect(clean()).toBe(false);
  });

  it('lets go when something else moves the player in mid flight', async () => {
    const t = start();
    t.lookUp();
    vi.advanceTimersByTime(600);
    t.$('offer').click();
    await tookOff();
    const flight = path(t.sent);
    if (flight?.type !== 'followPath') throw new Error('no flight');
    const mid = flight.keyframes.find((k) => k.atS >= 10);
    if (!mid) throw new Error('short flight');
    t.view.tick += 600;
    t.view.pos = { ...mid.pos };
    vi.advanceTimersByTime(200);
    expect(controller?.flying).toBe(true);

    t.view.pos = fromAbsS(0.8 * C, C, 0, 50);
    vi.advanceTimersByTime(200);
    expect(controller?.flying).toBe(false);
    expect(clean()).toBe(false);
    key('keydown', 'Escape');
    vi.advanceTimersByTime(QUIET_MS);
    expect(t.sent.some((m) => m.type === 'teleport')).toBe(false);
  });

  it('never moves the camera for a player who asked for less motion', async () => {
    const t = start(true);
    t.lookUp();
    vi.advanceTimersByTime(600);
    t.$('offer').click();
    await tookOff();
    vi.advanceTimersByTime(1000);
    expect(path(t.sent)).toBeUndefined();
    expect(t.sent.some((m) => m.type === 'teleport')).toBe(true);
    expect(controller?.flying).toBe(false);
  });

  it('leaves nothing behind when switched off in mid flight', async () => {
    const t = start();
    t.lookUp();
    vi.advanceTimersByTime(600);
    t.$('offer').click();
    await tookOff();
    controller?.stop();
    expect(clean()).toBe(false);
    expect(document.querySelector('.aw-af')).toBeNull();
  });
});
