import { type RingSpec, TILE_BASE_M } from '@arcward/core';
import { cylinderPresets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import type { App } from '../app.ts';
import { attachEcologyHud } from './boot.ts';

const cleanups: (() => void)[] = [];

afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
  document.documentElement.classList.remove('aw-clean');
  document.body.classList.remove('aw-clean');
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
  it('mounts inside .aw-area.aw-bottom-left below time panel with zero overlap and respects Clean View', async () => {
    await page.viewport(1440, 900);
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

    await vi.waitFor(
      () => {
        expect(pill?.parentElement).toBe(area);
      },
      { timeout: 3000 },
    );
  });

  it('v3: surfaces Option B Land Strip vs Glass Window Bay + 26-gen flavor, hides on body.aw-clean & capture-phase Escape, and removes style on stop()', async () => {
    await page.viewport(1440, 900);
    const banded = ringSpecFromName('island-three-banded', cylinderPresets.islandThreeBanded).spec;
    const omittedSpec: RingSpec = {
      ...banded,
      bands: undefined,
      generator: 'oneill-banded-v1',
    };
    const landS = (1 / 12) * omittedSpec.circumferenceM;
    const glassS = 0.25 * omittedSpec.circumferenceM;
    let curS = landS;
    const makePos = () => {
      const ts0 = Math.floor(curS / TILE_BASE_M);
      return { ts0, s: curS - ts0 * TILE_BASE_M, u: 0, h: 10 };
    };
    const app = {
      spec: omittedSpec,
      started: Promise.resolve(true),
      flags: ['ecology'],
      readLiveView: () => ({ tick: 1, pos: makePos(), look: [0, 0] as const }),
      readCurrentView: () => ({
        pos: makePos(),
        look: [0, 0] as const,
        timeS: 0,
        mode: 'walk' as const,
      }),
    } as unknown as App;

    const ctrl = attachEcologyHud(app, { intervalMs: 0, maxCells: 64, warmupSteps: 1 });
    cleanups.push(() => ctrl.stop());

    const pill = document.querySelector<HTMLElement>('.aw-eco-pill');
    const habitatEl = pill?.querySelector<HTMLElement>('[data-eco-habitat="true"]');
    expect(pill).not.toBeNull();
    expect(habitatEl?.textContent).toContain('Land Strip 1/3');
    expect(document.getElementById('aw-ecology-hud-style')).not.toBeNull();

    // Moving onto Glass Window Bay updates existing HUD row cleanly with zero new pills.
    curS = glassS;
    const glassSnap = ctrl.sampleNow();
    expect(glassSnap?.stripLabel).toBe('Glass Window Bay 1/3');
    expect(habitatEl?.textContent).toContain('Glass Window Bay 1/3');
    expect(document.querySelectorAll('.aw-eco-pill').length).toBe(1);

    // body.aw-clean and html.aw-clean hide pill cleanly without !important.
    document.body.classList.add('aw-clean');
    expect(getComputedStyle(pill as HTMLElement).display).toBe('none');
    document.body.classList.remove('aw-clean');
    document.documentElement.classList.add('aw-clean');
    expect(getComputedStyle(pill as HTMLElement).display).toBe('none');
    document.documentElement.classList.remove('aw-clean');

    // Capture-phase Escape ignores focused input & foreign open dialog, then hides pill when unfocused.
    const input = document.createElement('input');
    document.body.append(input);
    cleanups.push(() => input.remove());
    input.focus();
    window.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'Escape', key: 'Escape', bubbles: true }),
    );
    expect(ctrl.visible).toBe(true);
    input.blur();

    const foreignDlg = document.createElement('dialog');
    document.body.append(foreignDlg);
    cleanups.push(() => foreignDlg.remove());
    foreignDlg.showModal();
    window.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'Escape', key: 'Escape', bubbles: true }),
    );
    expect(ctrl.visible).toBe(true);
    foreignDlg.close();

    window.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'Escape', key: 'Escape', bubbles: true }),
    );
    expect(ctrl.visible).toBe(false);
    expect(pill?.hidden).toBe(true);

    // Ref-counted style is removed cleanly when the last Ecology HUD stops.
    ctrl.stop();
    expect(document.querySelector('.aw-eco-pill')).toBeNull();
    expect(document.getElementById('aw-ecology-hud-style')).toBeNull();
  });

  it('v4: yields standalone pill upward clear of bare-/ audio-captions & toast (64 -> 116 -> 168 -> 196px) and clamps cleanly on 390x844 mobile', async () => {
    await page.viewport(1440, 900);
    const ctrl = attachEcologyHud(makeBrowserApp(), {
      intervalMs: 0,
      maxCells: 64,
      warmupSteps: 1,
    });
    cleanups.push(() => ctrl.stop());

    const pill = document.querySelector<HTMLElement>('.aw-eco-pill');
    expect(pill).not.toBeNull();
    if (!pill) throw new Error('expected standalone ecology pill');

    const fixtures: HTMLElement[] = [];
    const mountFixed = (cls: string, css: Partial<CSSStyleDeclaration>): HTMLElement => {
      const el = document.createElement('div');
      el.className = cls;
      el.style.position = 'fixed';
      Object.assign(el.style, css);
      document.body.appendChild(el);
      fixtures.push(el);
      return el;
    };

    try {
      // Standalone baseline: bottom 64px
      expect(getComputedStyle(pill).bottom).toBe('64px');

      // Bare-/ audio-captions pill present -> yields upward to 116px (0 px overlap)
      const captions = mountFixed('aw-panel aw-p-audio-captions', {
        left: '12px',
        bottom: '12px',
        width: '320px',
        height: '44px',
      });
      const cap1 = document.createElement('div');
      cap1.className = 'aw-cap-pill';
      cap1.textContent = 'Wind across highland rim';
      captions.append(cap1);
      expect(getComputedStyle(pill).bottom).toBe('116px');
      expect(pill.getBoundingClientRect().bottom).toBeLessThanOrEqual(
        captions.getBoundingClientRect().top + 0.5,
      );

      // Stacked with live toast -> yields upward to 196px (0 px overlap)
      const toast = mountFixed('aw-toast aw-show', {
        left: '12px',
        bottom: '110px',
        width: '260px',
        height: '36px',
      });
      expect(getComputedStyle(pill).bottom).toBe('196px');
      expect(pill.getBoundingClientRect().bottom).toBeLessThanOrEqual(
        toast.getBoundingClientRect().top + 0.5,
      );

      captions.remove();
      toast.remove();

      // 390x844 mobile clamp: 0 px horizontal overflow & >= 32px action button height
      await page.viewport(390, 844);
      const mobRect = pill.getBoundingClientRect();
      expect(mobRect.left).toBeGreaterThanOrEqual(0);
      expect(mobRect.right).toBeLessThanOrEqual(390);
      const actionBtn = pill.querySelector<HTMLButtonElement>('.aw-eco-btn');
      expect(actionBtn).not.toBeNull();
      if (actionBtn) {
        expect(actionBtn.getBoundingClientRect().height).toBeGreaterThanOrEqual(32);
      }
    } finally {
      for (const f of fixtures) f.remove();
      await page.viewport(1440, 900);
    }
  });
});
