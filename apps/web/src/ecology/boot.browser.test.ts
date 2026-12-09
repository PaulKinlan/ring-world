import { ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import { attachEcologyHud } from './boot.ts';

const cleanups: (() => void)[] = [];

afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
  document.getElementById('aw-ecology-hud-style')?.remove();
});

function makeBrowserApp(started: Promise<boolean> = Promise.resolve(true)): App {
  const { spec } = ringSpecFromName('amber-arc');
  return {
    spec,
    started,
    flags: ['ecology'],
    readLiveView: () => ({
      tick: 1,
      pos: { ts0: 0, s: 12, u: 0, h: 10 },
      look: [0, 0] as const,
    }),
    readCurrentView: () => ({
      pos: { ts0: 0, s: 12, u: 0, h: 10 },
      look: [0, 0] as const,
      timeS: 0,
      mode: 'walk' as const,
    }),
  } as unknown as App;
}

describe('ecology/boot HUD placement (#1399)', () => {
  it('mounts inside .aw-area.aw-bottom-left below time panel with zero overlap and respects Clean View', () => {
    const ui = document.createElement('div');
    ui.className = 'aw-ui';
    ui.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:10';
    const area = document.createElement('div');
    area.className = 'aw-area aw-bottom-left';
    area.style.cssText =
      'position:absolute;bottom:12px;left:12px;display:flex;flex-direction:column;gap:8px;width:312px';
    const timePanel = document.createElement('section');
    timePanel.className = 'aw-panel';
    timePanel.dataset.panel = 'time';
    timePanel.style.cssText = 'width:100%;height:140px;pointer-events:auto';
    area.append(timePanel);
    ui.append(area);
    document.body.append(ui);
    cleanups.push(() => ui.remove());

    const ctrl = attachEcologyHud(makeBrowserApp(), {
      intervalMs: 0,
      maxCells: 64,
      warmupSteps: 1,
    });
    cleanups.push(() => ctrl.stop());

    const pill = document.querySelector<HTMLElement>('.aw-eco-pill');
    expect(pill).not.toBeNull();
    if (!pill) throw new Error('expected ecology pill');
    expect(pill.parentElement).toBe(area);
    expect(getComputedStyle(pill).position).toBe('static');

    const timeRect = timePanel.getBoundingClientRect();
    const pillRect = pill.getBoundingClientRect();
    expect(pillRect.top).toBeGreaterThanOrEqual(timeRect.bottom - 0.5);

    // Clean View (H) hides .aw-ui -> ecology pill hides with the HUD.
    ui.hidden = true;
    expect(pill.getBoundingClientRect().height).toBe(0);
  });

  it('re-parents into .aw-area.aw-bottom-left once app.started resolves if mounted before UI shell', async () => {
    let resolveStarted!: (ok: boolean) => void;
    const started = new Promise<boolean>((r) => {
      resolveStarted = r;
    });
    const ctrl = attachEcologyHud(makeBrowserApp(started), {
      intervalMs: 0,
      maxCells: 64,
      warmupSteps: 1,
    });
    cleanups.push(() => ctrl.stop());

    const pill = document.querySelector<HTMLElement>('.aw-eco-pill');
    expect(pill?.parentElement).toBe(document.body);

    const ui = document.createElement('div');
    ui.className = 'aw-ui';
    const area = document.createElement('div');
    area.className = 'aw-area aw-bottom-left';
    ui.append(area);
    document.body.append(ui);
    cleanups.push(() => ui.remove());

    resolveStarted(true);
    await started;
    await Promise.resolve();

    expect(pill?.parentElement).toBe(area);
  });

  it('re-parents into .aw-area.aw-bottom-left via MutationObserver when UI shell mounts AFTER app.started resolves (#1399)', async () => {
    const ctrl = attachEcologyHud(makeBrowserApp(Promise.resolve(true)), {
      intervalMs: 0,
      maxCells: 64,
      warmupSteps: 1,
    });
    cleanups.push(() => ctrl.stop());
    await Promise.resolve();

    const pill = document.querySelector<HTMLElement>('.aw-eco-pill');
    expect(pill?.parentElement).toBe(document.body);

    const ui = document.createElement('div');
    ui.className = 'aw-ui';
    const area = document.createElement('div');
    area.className = 'aw-area aw-bottom-left';
    ui.append(area);
    document.body.append(ui);
    cleanups.push(() => ui.remove());

    await new Promise((r) => setTimeout(r, 20));
    expect(pill?.parentElement).toBe(area);
  });
});
