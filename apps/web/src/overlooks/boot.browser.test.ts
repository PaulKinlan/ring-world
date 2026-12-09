import type { MainToSim } from '@arcward/core';
import { afterEach, describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import { ringSpecFromName } from '../world.ts';
import { attachNextOverlook } from './boot.ts';

const cleanups: (() => void)[] = [];

afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
});

function mockApp(): App {
  const { spec } = ringSpecFromName('amber-hollow', { ringClass: 'small' });
  const sent: MainToSim[] = [];
  return {
    spec,
    started: Promise.resolve(true),
    sim: {
      send(msg: MainToSim) {
        sent.push(msg);
      },
      on() {
        return () => {};
      },
    },
    readLiveView() {
      return {
        tick: 1,
        pos: { ts0: 10, s: 0, u: 0, h: 100 },
        look: [0, 0] as const,
      };
    },
  } as unknown as App;
}

describe('next-overlook HUD placement (#1337)', () => {
  it('mounts inside .aw-area.aw-bottom-right above telemetry-notice with zero overlap and respects Clean View', async () => {
    const ui = document.createElement('div');
    ui.className = 'aw-ui';
    ui.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:10';
    const area = document.createElement('div');
    area.className = 'aw-area aw-bottom-right';
    area.style.cssText =
      'position:absolute;bottom:12px;right:12px;display:flex;flex-direction:column;gap:8px;align-items:flex-end';
    const privacy = document.createElement('section');
    privacy.className = 'aw-panel';
    privacy.dataset.panel = 'telemetry-notice';
    privacy.style.cssText = 'width:260px;height:140px;pointer-events:auto';
    area.append(privacy);
    ui.append(area);
    document.body.append(ui);
    cleanups.push(() => ui.remove());

    const app = mockApp();
    const detach = attachNextOverlook(app, {
      collect: async () => [
        { pos: { ts0: 10, s: 200, u: 0, h: 40 }, look: [0.2, 0], horizonRad: 0.3 },
      ],
    });
    cleanups.push(detach);
    await app.started;
    await Promise.resolve();

    const btn = document.querySelector<HTMLButtonElement>('button[data-flag="next-overlook"]');
    expect(btn).not.toBeNull();
    if (!btn) throw new Error('expected next-overlook button');
    expect(btn.parentElement).toBe(area);
    expect(btn.nextElementSibling).toBe(privacy);
    expect(btn.style.position).not.toBe('fixed');

    const btnRect = btn.getBoundingClientRect();
    const privacyRect = privacy.getBoundingClientRect();
    expect(btnRect.bottom).toBeLessThanOrEqual(privacyRect.top + 0.5);

    // Clean View (H) hides .aw-ui -> button hides automatically with the HUD.
    ui.hidden = true;
    expect(btn.getBoundingClientRect().height).toBe(0);
  });

  it('re-parents into .aw-area.aw-bottom-right via MutationObserver when UI shell mounts after app.started resolves (#1337)', async () => {
    const app = mockApp();
    const detach = attachNextOverlook(app, {
      collect: async () => [
        { pos: { ts0: 10, s: 200, u: 0, h: 40 }, look: [0.2, 0], horizonRad: 0.3 },
      ],
    });
    cleanups.push(detach);
    await app.started;
    await Promise.resolve();

    const btn = document.querySelector<HTMLButtonElement>('button[data-flag="next-overlook"]');
    expect(btn?.parentElement).toBe(document.body);

    const ui = document.createElement('div');
    ui.className = 'aw-ui';
    const area = document.createElement('div');
    area.className = 'aw-area aw-bottom-right';
    const privacy = document.createElement('section');
    privacy.dataset.panel = 'telemetry-notice';
    area.append(privacy);
    ui.append(area);
    document.body.append(ui);
    cleanups.push(() => ui.remove());

    await new Promise((r) => setTimeout(r, 20));
    expect(btn?.parentElement).toBe(area);
    expect(btn?.nextElementSibling).toBe(privacy);
    expect(btn?.style.position).not.toBe('fixed');
  });
});
