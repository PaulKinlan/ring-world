// Real-DOM tests for the seed carrying panel (`web-seed-carrying`, #4942): the gather and
// plant prompts appear only with a valid target.
import type { MainToRender, MainToSim, RingPos } from '@arcward/core';
import { ringTimeS } from '@arcward/sim';
import { afterEach, describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import { attachSeedCarrying, SEED_CARRYING_STYLE_ID } from './boot.ts';
import { along, memoryStorage, seedFixtures } from './test-fixtures.ts';

const NOW_MS = Date.UTC(2026, 11, 11, 12);
const DAY_MS = 86_400_000;
const cleanups: (() => void)[] = [];

afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
  document.getElementById(SEED_CARRYING_STYLE_ID)?.remove();
  document.documentElement.classList.remove('aw-clean');
});

function harness() {
  const f = seedFixtures();
  const sent: MainToSim[] = [];
  const storage = memoryStorage();
  const state = { pos: f.tree as RingPos, nowMs: NOW_MS };
  const app = {
    spec: f.spec,
    sim: { send: (m: MainToSim) => void sent.push(m) },
    readLiveView: () => ({ tick: 1, pos: state.pos, look: [0, 0] as const }),
  } as unknown as App;
  const attach = () => {
    const c = attachSeedCarrying(app, {
      storage,
      nowMs: () => state.nowMs,
      contextFor: () => f.ctx,
    });
    cleanups.push(() => c.stop());
    return c;
  };
  const q = <T extends HTMLElement>(sel: string) =>
    document.querySelector<T>(`.aw-seed-carrying ${sel}`);
  const all = (sel: string) => [
    ...document.querySelectorAll<HTMLElement>(`.aw-seed-carrying ${sel}`),
  ];
  const status = () => q('[role=status]')?.textContent ?? '';
  return { f, app, attach, state, sent, storage, q, all, status };
}

describe('seed carrying panel', () => {
  it('shows the gather prompt only by a full-grown tree', () => {
    const h = harness();
    const c = h.attach();
    const gather = h.q<HTMLButtonElement>('button[data-action=gather]');
    expect(gather?.hidden).toBe(false);
    expect(gather?.textContent).toMatch(/^Gather seeds from this [A-Z]/);
    h.state.pos = h.f.water;
    c.refresh();
    expect(gather?.hidden).toBe(true);
    expect(gather && getComputedStyle(gather).display).toBe('none');
    expect(h.all('button[data-action=plant]')).toEqual([]);
    // With no groves there is nothing to look ahead at.
    const ahead = h.q('select[data-action=look-ahead]')?.parentElement;
    expect(ahead && getComputedStyle(ahead).display).toBe('none');
  });

  it('gathers into the pouch, then offers to plant only on ground that takes it', () => {
    const h = harness();
    const c = h.attach();
    expect(h.all('button[data-action=plant]')).toEqual([]);
    h.q<HTMLButtonElement>('button[data-action=gather]')?.click();
    expect(h.status()).toMatch(/^Gathered 3 .+ seeds\.$/);
    expect(h.q('summary')?.textContent).toBe('Seeds (3 carried)');
    expect(h.q('[data-list=pouch]')?.textContent).toMatch(/× 3/);

    h.state.pos = h.f.water;
    c.refresh();
    expect(h.all('button[data-action=plant]')).toEqual([]);
    expect(h.q('[data-note=plant]')?.textContent).toMatch(/under water/);

    h.state.pos = h.f.soil;
    c.refresh();
    const plant = h.all('button[data-action=plant]');
    expect(plant.length).toBe(1);
    expect(h.q('[data-note=plant]')?.hidden).toBe(true);
    plant[0]?.click();
    expect(h.status()).toMatch(/^Planted .+\. Come back in a week for saplings\.$/);
    expect(h.q('summary')?.textContent).toBe('Seeds (2 carried, 1 grove)');
    // Standing on the new planting: no plant prompt (too close), and the grove is listed.
    expect(h.all('button[data-action=plant]')).toEqual([]);
    expect(h.q('[data-note=plant]')?.textContent).toMatch(/within 32 m/);
    expect(h.all('[data-list=groves] li').length).toBe(1);
    expect(h.q('[data-list=groves] li')?.textContent).toMatch(/Just planted, planted just now/);
  });

  it('a grove ages with real time, can be looked ahead, found and removed', () => {
    const h = harness();
    const c = h.attach();
    h.q<HTMLButtonElement>('button[data-action=gather]')?.click();
    h.state.pos = h.f.soil;
    c.refresh();
    h.all('button[data-action=plant]')[0]?.click();

    h.state.nowMs = NOW_MS + 9 * DAY_MS;
    h.state.pos = along(h.f.soil, 300);
    c.refresh();
    const row = () => h.q('[data-list=groves] li')?.textContent ?? '';
    expect(row()).toMatch(/· 300 m/);
    expect(row()).toMatch(/9 days old/);

    const ahead = h.q<HTMLSelectElement>('select[data-action=look-ahead]');
    expect(ahead).not.toBeNull();
    if (ahead) {
      ahead.value = '30';
      ahead.dispatchEvent(new Event('change', { bubbles: true }));
    }
    expect(row()).toMatch(/39 days old/);

    h.q<HTMLButtonElement>('button[data-action=way]')?.click();
    expect(h.sent.at(-1)).toMatchObject({
      type: 'setWaypoint',
      label: expect.stringMatching(/ grove$/),
    });
    h.q<HTMLButtonElement>('button[data-action=remove]')?.click();
    expect(h.status()).toBe('Planting removed.');
    expect(h.all('[data-list=groves] li')).toEqual([]);
  });

  it('keeps the pouch and groves across a reload, and uses ring time', () => {
    const h = harness();
    const first = h.attach();
    h.q<HTMLButtonElement>('button[data-action=gather]')?.click();
    h.state.pos = h.f.soil;
    first.refresh();
    h.all('button[data-action=plant]')[0]?.click();
    first.stop();
    expect(document.querySelector('.aw-seed-carrying')).toBeNull();

    h.attach();
    expect(h.q('summary')?.textContent).toBe('Seeds (2 carried, 1 grove)');
    const saved = JSON.parse([...h.storage.map.values()][0] as string);
    expect(saved.plantings[0].plantedAtS).toBe(ringTimeS(h.f.spec, NOW_MS));
  });

  it('is hidden in clean view and removes itself on stop', () => {
    const h = harness();
    const c = h.attach();
    const root = document.querySelector<HTMLElement>('.aw-seed-carrying');
    expect(root).not.toBeNull();
    document.documentElement.classList.add('aw-clean');
    expect(root && getComputedStyle(root).display).toBe('none');
    c.stop();
    expect(document.querySelector('.aw-seed-carrying')).toBeNull();
  });
});

describe('seed carrying sends the groves to the render worker (#5133)', () => {
  function withRender() {
    const h = harness();
    const toRender: MainToRender[] = [];
    (h.app as unknown as { render: unknown }).render = {
      send: (m: MainToRender) => void toRender.push(m),
    };
    return { ...h, toRender };
  }

  it('sends nothing with no plantings, then the list after planting, look-ahead and an hour', () => {
    const h = withRender();
    const c = h.attach();
    expect(h.toRender).toEqual([]);
    h.q<HTMLButtonElement>('button[data-action=gather]')?.click();
    expect(h.toRender).toEqual([]);
    h.state.pos = h.f.soil;
    c.refresh();
    h.all('button[data-action=plant]')[0]?.click();
    const first = h.toRender.at(-1);
    expect(first?.type).toBe('setPlantings');
    if (first?.type !== 'setPlantings') throw new Error('no setPlantings');
    expect(first.plantings).toHaveLength(1);
    expect(Object.keys(first.plantings[0] ?? {}).sort()).toEqual([
      'id',
      'plantedAtS',
      'pos',
      'speciesIndex',
    ]);
    expect(first.ringTimeS).toBeCloseTo(ringTimeS(h.f.spec, NOW_MS), 3);

    // Same state, same second: nothing new.
    const n = h.toRender.length;
    c.refresh();
    expect(h.toRender.length).toBe(n);

    // An hour of ring time later it is sent again, grown.
    h.state.nowMs += 3_600_000;
    c.refresh();
    expect(h.toRender.length).toBe(n + 1);

    // Looking ahead a week sends the list grown a week further.
    const sel = h.q<HTMLSelectElement>('select[data-action=look-ahead]');
    if (!sel) throw new Error('no look-ahead');
    sel.value = '7';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    const ahead = h.toRender.at(-1);
    if (ahead?.type !== 'setPlantings') throw new Error('no setPlantings');
    expect(ahead.ringTimeS).toBeCloseTo(ringTimeS(h.f.spec, h.state.nowMs) + 7 * 86_400, 3);

    // Switching seed carrying off takes the groves out of the world.
    c.stop();
    const last = h.toRender.at(-1);
    if (last?.type !== 'setPlantings') throw new Error('no setPlantings');
    expect(last.plantings).toEqual([]);
  });
});
