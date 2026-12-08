import { FRAME_BUDGET_MS } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { userEvent } from 'vitest/browser';
import { discoverPanels, mountUi, UI_UPDATE_MS } from './mount.ts';
import { mountFake } from './test-mount.ts';
import { fakeApi } from './testing.ts';
import type { Panel, UiState } from './types.ts';

const ids = () => discoverPanels().map((p) => p.id);

describe('mountUi', () => {
  it('finds every panel folder', () => {
    expect(ids().sort()).toEqual(
      ['errors', 'mode', 'perf-hud', 'ring-picker', 'share', 'survey-readout', 'time'].sort(),
    );
  });

  it('leaves dev-only panels out of release builds', () => {
    const { root } = mountFake({ dev: false });
    expect(root.querySelector('[data-panel="errors"]')).toBeNull();
    expect(root.querySelector('[data-panel="ring-picker"]')).not.toBeNull();
  });

  it('toggles the HUD with the backquote key', async () => {
    const { panel } = mountFake();
    const hud = panel('perf-hud');
    expect(hud.hidden).toBe(true);
    await userEvent.keyboard('`');
    expect(hud.hidden).toBe(false);
    await userEvent.keyboard('`');
    expect(hud.hidden).toBe(true);
  });

  it('opens the HUD at start in dev builds', () => {
    const { panel } = mountFake({ dev: true });
    expect(panel('perf-hud').hidden).toBe(false);
  });

  it('updates the DOM at most 4 times a second, and only after a change', async () => {
    let renders = 0;
    const counter: Panel = {
      id: 'counter',
      area: 'top-left',
      order: 0,
      mount: () => ({ render: () => void renders++ }),
    };
    const root = document.createElement('div');
    document.body.append(root);
    const ui = mountUi(root, fakeApi(), { panels: [counter] });
    expect(renders).toBe(1); // first render
    const start = performance.now();
    while (performance.now() - start < 600) {
      ui.update({ dayFraction: Math.random() });
      await new Promise((r) => setTimeout(r, 5));
    }
    ui.update({ dayFraction: 0.5 });
    await new Promise((r) => setTimeout(r, UI_UPDATE_MS + 50));
    const after = renders;
    // 600 ms of changes plus the trailing one: at most 4 passes.
    expect(after - 1).toBeLessThanOrEqual(4);
    expect(after - 1).toBeGreaterThanOrEqual(1);
    await new Promise((r) => setTimeout(r, UI_UPDATE_MS + 50));
    expect(renders).toBe(after); // no change, no pass
    ui.destroy();
    root.remove();
  });

  it('every control is reachable by keyboard and has a name', async () => {
    const { root, ui } = mountFake({ dev: true });
    ui.flush();
    const controls = [...root.querySelectorAll<HTMLElement>('button, select, input')].filter(
      (c) => !c.closest('[hidden]'),
    );
    expect(controls.length).toBeGreaterThan(6);
    for (const c of controls) {
      const name =
        c.getAttribute('aria-label') ??
        (c.id ? root.querySelector(`label[for="${c.id}"]`)?.textContent : null) ??
        c.textContent;
      expect(name?.trim(), c.outerHTML).toBeTruthy();
      expect(c.tabIndex).toBeGreaterThanOrEqual(0);
    }
    (document.activeElement as HTMLElement | null)?.blur();
    const reached = new Set<Element>();
    for (let i = 0; i < controls.length + 2; i++) {
      await userEvent.tab();
      if (document.activeElement) reached.add(document.activeElement);
    }
    for (const c of controls) expect(reached.has(c), c.outerHTML).toBe(true);
  });

  it('costs well under the 1 ms UI budget per update pass', () => {
    const { ui } = mountFake({ dev: true });
    const n = 200;
    // Warm up, then change everything every pass: the worst case.
    for (let i = 0; i < 20; i++) ui.flush();
    const t0 = performance.now();
    for (let i = 0; i < n; i++) {
      const change: Partial<UiState> = {
        dayFraction: i / n,
        timeScale: i % 2 === 0 ? 1 : 1000,
        mode: i % 2 === 0 ? 'walk' : 'fly',
      };
      ui.update(change);
      ui.flush();
      // Include the style and layout work the change causes, not only the script.
      void document.body.offsetHeight;
    }
    const perPass = (performance.now() - t0) / n;
    // A pass runs at most 4 times a second, so per 60 fps frame the cost is perPass / 15.
    const perFrame = perPass / 15;
    console.info(
      `ui: ${perPass.toFixed(3)} ms per update pass, ${perFrame.toFixed(4)} ms per frame`,
    );
    // Budget: FRAME_BUDGET_MS.ui per frame (1 ms). Fails only at 10x (AGENTS.md rule 9).
    expect(perFrame).toBeLessThan(FRAME_BUDGET_MS.ui * 10);
  });

  it('each panel costs well under 0.2 ms per frame', async () => {
    for (const panel of discoverPanels()) {
      const root = document.createElement('div');
      document.body.append(root);
      const ui = mountUi(root, fakeApi({ dev: true }), { panels: [panel] });
      if (panel.toggled) ui.toggleHud(true);
      ui.sink.write([
        {
          k: 'hist',
          n: 'gpu.sky',
          th: 'render',
          t: Date.now(),
          count: 1,
          p50: 1,
          p95: 2,
          p99: 2,
          max: 2,
        },
        { k: 'error', th: 'sim', t: 1, msg: 'boom' },
      ]);
      await new Promise((r) => setTimeout(r, 50));
      const n = 100;
      const t0 = performance.now();
      for (let i = 0; i < n; i++) {
        ui.update({ dayFraction: i / n, timeScale: i + 1 });
        ui.flush();
        void document.body.offsetHeight;
      }
      const perFrame = (performance.now() - t0) / n / 15;
      console.info(`ui panel ${panel.id}: ${perFrame.toFixed(4)} ms per frame`);
      // Budget 0.2 ms per panel per frame (task ui-overlay); fails only at 10x.
      expect(perFrame).toBeLessThan(2);
      ui.destroy();
      root.remove();
    }
  });

  it('keeps keys and clicks on its controls away from game input on the window', async () => {
    const { panel, ui } = mountFake();
    const seen: string[] = [];
    const listen = (e: Event) => seen.push(`${e.type}:${(e as KeyboardEvent).code ?? ''}`);
    for (const t of ['keydown', 'mousedown', 'pointerdown', 'wheel'])
      window.addEventListener(t, listen);
    try {
      const [walk, fly] = [...panel('mode').querySelectorAll('button')];
      fly?.focus();
      await userEvent.keyboard(' ');
      ui.flush();
      expect(fly?.getAttribute('aria-pressed')).toBe('true'); // Space pressed the button
      await userEvent.click(walk as HTMLElement);
      walk?.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 100 }));
      expect(seen).toEqual([]);
      // The HUD key still works with a control focused.
      await userEvent.keyboard('`');
      expect(panel('perf-hud').hidden).toBe(false);
      // Keys outside the overlay still reach the game.
      (document.activeElement as HTMLElement | null)?.blur();
      await userEvent.keyboard(' ');
      expect(seen).toContain('keydown:Space');
    } finally {
      for (const t of ['keydown', 'mousedown', 'pointerdown', 'wheel'])
        window.removeEventListener(t, listen);
    }
  });
});
