// Real-DOM tests for the arch telescope's controls (`web-arch-telescope`, #4932).
import type { MainToSim, RingPos } from '@arcward/core';
import { afterEach, describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import { WAYPOINTS_STORAGE_PREFIX } from '../waypoints/storage.ts';
import { ringSpecFromName } from '../world.ts';
import { attachArchTelescope, TELESCOPE_START_ZOOM } from './boot.ts';
import { ARCH_TELESCOPE_STYLE_ID } from './ui.ts';

const cleanups: (() => void)[] = [];

afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
  document.getElementById(ARCH_TELESCOPE_STYLE_ID)?.remove();
  for (const k of Object.keys(localStorage)) {
    if (k.startsWith(WAYPOINTS_STORAGE_PREFIX)) localStorage.removeItem(k);
  }
});

type Sent =
  | { type: 'view'; dir: readonly number[]; zoom: number }
  | { type: 'patch'; stepM: number }
  | { type: 'lower' };

function harness(flags: string[] = ['arch-telescope']) {
  const { spec } = ringSpecFromName('amber-hollow', { ringClass: 'small' });
  const sim: MainToSim[] = [];
  const drawn: Sent[] = [];
  const state = {
    pos: { ts0: 10, s: 5, u: 0, h: 40 } as RingPos,
    look: [0, 0.9] as [number, number],
  };
  const app = {
    spec,
    flags,
    fovDeg: 80,
    sim: { send: (m: MainToSim) => void sim.push(m) },
    readLiveView: () => ({ tick: 1, pos: state.pos, look: state.look }),
    exitPointerLock() {},
  } as unknown as App;
  const c = attachArchTelescope(app, {
    now: () => 1_797_000_000_000,
    raf: () => 1,
    cancelRaf() {},
    renderSender: {
      view: (_k, dir, zoom) => void drawn.push({ type: 'view', dir, zoom }),
      patch: (_k, p) => void drawn.push({ type: 'patch', stepM: p.stepM }),
      lower: () => void drawn.push({ type: 'lower' }),
      close() {},
    },
  });
  cleanups.push(() => c.stop());
  const q = <T extends HTMLElement>(sel: string) =>
    document.querySelector<T>(`.aw-arch-telescope ${sel}`);
  const key = (code: string) =>
    window.dispatchEvent(new KeyboardEvent('keydown', { code, bubbles: true, cancelable: true }));
  return { spec, c, state, sim, drawn, q, key };
}

describe('arch telescope controls (?flags=arch-telescope)', () => {
  it('a key raises it, and Escape lowers it', () => {
    const h = harness();
    expect(h.c.raised).toBe(false);
    expect(h.q('[data-action="toggle"]')?.textContent).toBe('Telescope (.)');
    h.key('Period');
    expect(h.c.raised).toBe(true);
    expect(h.c.zoom).toBe(TELESCOPE_START_ZOOM);
    expect(h.drawn[0]?.type).toBe('view');
    h.key('Escape');
    expect(h.c.raised).toBe(false);
    expect(h.drawn.at(-1)?.type).toBe('lower');
  });

  it('is not raised by the key while typing in a field', () => {
    const h = harness();
    const input = document.createElement('input');
    document.body.append(input);
    cleanups.push(() => input.remove());
    input.focus();
    input.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'Period', bubbles: true, cancelable: true }),
    );
    expect(h.c.raised).toBe(false);
  });

  it('pointing at open sky gives no place and nothing to pin', () => {
    const h = harness();
    h.state.look = [Math.PI / 2, 0.6];
    h.c.raise(true);
    h.c.refresh(true);
    expect(h.c.sighting).toBeNull();
    expect(h.q('li')?.textContent).toBe('Open sky. Point at the arch.');
    expect(h.q<HTMLButtonElement>('[data-action="pin"]')?.disabled).toBe(true);
    expect(h.c.pin()).toBe(false);
    expect(h.drawn.some((d) => d.type === 'patch')).toBe(false);
  });

  it('reads the place under the centre and sends its picture once the aim rests (off-thread worker)', async () => {
    const h = harness();
    h.c.raise(true);
    expect(h.drawn.some((d) => d.type === 'patch')).toBe(false);
    h.c.refresh(true);
    const lines = [...document.querySelectorAll('.aw-arch-telescope li')].map(
      (li) => li.textContent ?? '',
    );
    expect(lines).toHaveLength(4);
    expect(lines[0]).toContain('province');
    expect(lines[2]).toContain('round the ring, spinward');
    expect(lines[3]).toMatch(/^\d\d:\d\d there/);
    await expect
      .poll(() => h.drawn.filter((d) => d.type === 'patch').length, { timeout: 10_000 })
      .toBe(1);
    // The same block of ground is not sent twice.
    h.c.refresh(true);
    await new Promise((r) => setTimeout(r, 30));
    expect(h.drawn.filter((d) => d.type === 'patch')).toHaveLength(1);
  });

  it('the wheel zooms the telescope and is kept from the rest of the page', () => {
    const h = harness();
    h.c.raise(true);
    let leaked = 0;
    const spy = () => void leaked++;
    document.body.addEventListener('wheel', spy);
    cleanups.push(() => document.body.removeEventListener('wheel', spy));
    document.body.dispatchEvent(
      new WheelEvent('wheel', { deltaY: -100, bubbles: true, cancelable: true }),
    );
    expect(h.c.zoom).toBeCloseTo(TELESCOPE_START_ZOOM * 1.5);
    expect(leaked).toBe(0);
    h.q<HTMLButtonElement>('[data-action="zoom-out"]')?.click();
    expect(h.c.zoom).toBeCloseTo(TELESCOPE_START_ZOOM);
    // The deepest zoom is set by how far away the sighted ground is: far past the old 200×.
    for (let i = 0; i < 60; i++) h.c.zoomBy(1);
    const deepest = h.c.zoom;
    expect(deepest).toBeGreaterThan(200);
    h.c.zoomBy(1);
    expect(h.c.zoom).toBe(deepest);
    expect(h.q('.aw-arch-telescope-row span')?.textContent).toBe(
      `${Math.round(deepest).toLocaleString('en-GB')}×`,
    );
    // Lowered, the wheel is the page's again.
    h.c.raise(false);
    document.body.dispatchEvent(
      new WheelEvent('wheel', { deltaY: -100, bubbles: true, cancelable: true }),
    );
    expect(leaked).toBe(1);
  });

  it('one press pins the place as a saved waypoint', () => {
    const h = harness();
    h.c.raise(true);
    h.c.refresh(true);
    h.q<HTMLButtonElement>('[data-action="pin"]')?.click();
    const way = h.sim.find((m) => m.type === 'setWaypoint');
    expect(way).toBeDefined();
    const saved = Object.keys(localStorage).filter((k) => k.startsWith(WAYPOINTS_STORAGE_PREFIX));
    expect(saved).toHaveLength(1);
    const pins = JSON.parse(localStorage.getItem(saved[0] as string) ?? '[]');
    expect(pins).toHaveLength(1);
    expect(pins[0].summary).toBe('Pinned through the telescope');
    expect(h.q('[role="status"]')?.textContent).toContain('Pinned:');
  });

  it('does not offer travel unless quick jump is switched on', () => {
    const h = harness(['arch-telescope']);
    h.c.raise(true);
    h.c.refresh(true);
    expect(h.q<HTMLButtonElement>('[data-action="go"]')?.hidden).toBe(true);
    expect(h.q('.aw-arch-telescope-travel')?.textContent).toBe(
      'Travel is not unlocked here. Pin it and walk.',
    );
    expect(h.c.go()).toBe(false);
    expect(h.sim.some((m) => m.type === 'teleport')).toBe(false);
  });

  it('with quick jump on, Go there travels to the place and lowers the telescope', () => {
    const h = harness(['arch-telescope', 'quick-jump']);
    h.c.raise(true);
    h.c.refresh(true);
    const go = h.q<HTMLButtonElement>('[data-action="go"]');
    expect(go?.hidden).toBe(false);
    const aimed = h.c.sighting;
    go?.click();
    const jump = h.sim.find((m) => m.type === 'teleport');
    expect(jump).toBeDefined();
    if (jump?.type === 'teleport' && aimed) {
      expect(Math.abs(jump.pos.u - aimed.pos.u)).toBeLessThan(2_000);
    }
    expect(h.c.raised).toBe(false);
  });
});
