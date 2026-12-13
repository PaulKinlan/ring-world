// Browser integration tests for lazy dormant panel splitting under default `mountUi` (#4765).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { discoverPanels } from './discover.ts';
import { mountUi } from './mount.ts';
import { PHYSICAL_ARTIFACTS_EVENT } from './panels/artifacts/types.ts';
import { ECHO_STONES_DATASET_KEY } from './panels/echo-stones/types.ts';
import { FLAG_HUB_EVENT } from './panels/flag-hub/types.ts';
import { SURVEY_CALLOUTS_EVENT } from './panels/survey-callouts/types.ts';
import { WORLD_LAB_EVENT, WORLD_LAB_READY_EVENT } from './panels/world-lab/types.ts';
import { fakeApi } from './testing.ts';

describe('mountUi lazy dormant panels (Chromium, #4765)', () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()?.();
    delete document.documentElement.dataset[ECHO_STONES_DATASET_KEY];
  });

  function mountDefault(dev = false) {
    const root = document.createElement('div');
    root.style.cssText = 'position:relative;width:1280px;height:720px';
    document.body.append(root);
    const ui = mountUi(root, fakeApi({ dev }));
    cleanups.push(() => {
      ui.destroy();
      root.remove();
    });
    return { root, ui };
  }

  it('places synchronous section placeholders in canonical order and ignores inactive triggers while dormant', () => {
    const { root, ui } = mountDefault(false);
    const expected = discoverPanels().filter((p) => !p.devOnly);

    for (const area of ['top-left', 'top-right', 'bottom-left', 'bottom-right'] as const) {
      const container = root.querySelector(`.aw-${area}`);
      const renderedIds = [...(container?.children ?? [])].map(
        (el) => (el as HTMLElement).dataset.panel,
      );
      const expectedIds = expected.filter((p) => p.area === area).map((p) => p.id);
      expect(renderedIds).toEqual(expectedIds);
    }

    for (const id of ['artifacts', 'echo-stones', 'flag-hub', 'survey-callouts', 'world-lab']) {
      const el = root.querySelector<HTMLElement>(`[data-panel="${id}"]`);
      expect(el?.hidden).toBe(true);
      expect(el?.childElementCount).toBe(0);
    }

    // Deactivation and invalid payloads must keep dormant panels unloaded.
    document.dispatchEvent(new CustomEvent(PHYSICAL_ARTIFACTS_EVENT, { detail: null }));
    document.dispatchEvent(
      new CustomEvent(PHYSICAL_ARTIFACTS_EVENT, { detail: { active: false } }),
    );
    document.dispatchEvent(
      new CustomEvent(SURVEY_CALLOUTS_EVENT, { detail: { enabled: false, visible: false } }),
    );
    document.dispatchEvent(new CustomEvent(FLAG_HUB_EVENT, { detail: { visible: false } }));
    ui.update({ dayFraction: 0.42 });
    ui.flush();

    for (const id of ['artifacts', 'flag-hub', 'survey-callouts']) {
      const el = root.querySelector<HTMLElement>(`[data-panel="${id}"]`);
      expect(el?.hidden).toBe(true);
      expect(el?.childElementCount).toBe(0);
    }
  });

  it('lazy loads on first activation, replays buffered event without duplicate global dispatch, and respects destroy()', async () => {
    const { root } = mountDefault(false);

    // Sibling document listener (e.g. render-sync) must receive PHYSICAL_ARTIFACTS_EVENT only once.
    const siblingSpy = vi.fn();
    document.addEventListener(PHYSICAL_ARTIFACTS_EVENT, siblingSpy);
    cleanups.push(() => document.removeEventListener(PHYSICAL_ARTIFACTS_EVENT, siblingSpy));

    document.dispatchEvent(
      new CustomEvent(PHYSICAL_ARTIFACTS_EVENT, {
        detail: {
          active: true,
          counts: { bottle: 1, maxBottle: 32, chime: 0, maxChime: 32 },
          artifacts: [],
        },
      }),
    );

    await vi.waitFor(
      () => {
        const host = root.querySelector<HTMLElement>('[data-panel="artifacts"]');
        expect(host?.hidden).toBe(false);
        expect(host?.childElementCount).toBeGreaterThan(0);
      },
      { timeout: 5_000, interval: 10 },
    );
    expect(siblingSpy).toHaveBeenCalledTimes(1);

    // Activate Flag Hub with open: true so dialog renders cleanly via direct replay.
    document.dispatchEvent(
      new CustomEvent(FLAG_HUB_EVENT, {
        detail: { visible: true, open: true, activeFlags: ['flag-hub'] },
      }),
    );
    await vi.waitFor(
      () => {
        const dialog = root.querySelector<HTMLDialogElement>('dialog.aw-flaghub-dialog');
        expect(dialog?.open).toBe(true);
      },
      { timeout: 5_000, interval: 10 },
    );
  });

  it('supports pre-mount #959 dataset flags and READY_EVENT replay, and cancels cleanly on destroy()', async () => {
    // 1. Pre-booted dataset flag + pre-booted controller READY listener before mountUi().
    document.documentElement.dataset[ECHO_STONES_DATASET_KEY] = '1';
    const onWorldLabReady = () => {
      document.dispatchEvent(
        new CustomEvent(WORLD_LAB_EVENT, { detail: { active: true, open: true } }),
      );
    };
    document.addEventListener(WORLD_LAB_READY_EVENT, onWorldLabReady);
    cleanups.push(() => document.removeEventListener(WORLD_LAB_READY_EVENT, onWorldLabReady));

    const { root } = mountDefault(false);
    await vi.waitFor(
      () => {
        const echoHost = root.querySelector<HTMLElement>('[data-panel="echo-stones"]');
        expect(echoHost?.hidden).toBe(false);
        const wlabDialog = root.querySelector<HTMLDialogElement>('dialog.aw-worldlab-dialog');
        expect(wlabDialog?.open).toBe(true);
      },
      { timeout: 5_000, interval: 10 },
    );

    // 2. Destroying right after dispatching an activation trigger leaves no leaked DOM.
    const root2 = document.createElement('div');
    document.body.append(root2);
    const ui2 = mountUi(root2, fakeApi({ dev: false }));
    document.dispatchEvent(
      new CustomEvent(FLAG_HUB_EVENT, {
        detail: { visible: true, open: true, activeFlags: ['flag-hub'] },
      }),
    );
    ui2.destroy();
    await new Promise((r) => setTimeout(r, 30));
    expect(root2.querySelector('.aw-ui')).toBeNull();
    root2.remove();
  });

  it('keeps conditional perf-hud & touch-controls empty on boot, relays first touch/records, and upgrades dialog CSS lazily (#5374)', async () => {
    const { root, ui } = mountDefault(false);

    // Conditional panels start unloaded (0 child nodes) in default desktop release mode.
    const perfEl = root.querySelector<HTMLElement>('[data-panel="perf-hud"]') as HTMLElement;
    expect(perfEl.hidden).toBe(true);
    expect(perfEl.childElementCount).toBe(0);

    // Push a perf metric before HUD opens, then toggleHud(true) -> lazy load mounts & replays it.
    ui.sink.write([{ k: 'count', t: Date.now(), th: 'main', n: 'frames', v: 1 }]);
    ui.toggleHud(true);
    await vi.waitFor(
      () => {
        expect(perfEl.hidden).toBe(false);
        expect(perfEl.childElementCount).toBeGreaterThan(0);
      },
      { timeout: 5_000, interval: 10 },
    );
    ui.toggleHud(false);
    expect(perfEl.hidden).toBe(true);

    // First touch pointerdown when setVirtualAction is wired loads touch-controls and replays awTouchSeen.
    const touchRoot = document.createElement('div');
    touchRoot.style.cssText = 'position:relative;width:1280px;height:720px';
    document.body.append(touchRoot);
    const touchUi = mountUi(touchRoot, fakeApi({ dev: false, setVirtualAction: () => {} }));
    cleanups.push(() => {
      touchUi.destroy();
      touchRoot.remove();
    });
    const touchEl = touchRoot.querySelector<HTMLElement>(
      '[data-panel="touch-controls"]',
    ) as HTMLElement;
    expect(touchEl.hidden).toBe(true);
    expect(touchEl.childElementCount).toBe(0);
    document.dispatchEvent(
      new PointerEvent('pointerdown', { pointerType: 'touch', bubbles: true }),
    );
    await vi.waitFor(
      () => {
        expect(touchEl.childElementCount).toBeGreaterThan(0);
        expect(touchEl.hidden).toBe(false);
      },
      { timeout: 5_000, interval: 10 },
    );

    // Opening Help lazily upgrades #aw-help-style from compact trigger CSS to full modal rules.
    const helpStyle = document.getElementById('aw-help-style') as HTMLStyleElement;
    const initialHelpCssLen = helpStyle.textContent?.length ?? 0;
    root.querySelector<HTMLButtonElement>('[data-panel="help"] .aw-help-trigger')?.click();
    await vi.waitFor(
      () => {
        const dialog = root.querySelector<HTMLDialogElement>('dialog.aw-help-dialog');
        expect(dialog?.open).toBe(true);
        expect((helpStyle.textContent?.length ?? 0) > initialHelpCssLen).toBe(true);
      },
      { timeout: 5_000, interval: 10 },
    );
  });

  it('renders newly-mounted lazy mobile-menu immediately without waiting for the 250ms UI_UPDATE_MS timer (#5620)', async () => {
    const { page } = await import('vitest/browser');
    const origMatchMedia = window.matchMedia;
    await page.viewport(390, 844);
    window.matchMedia = ((query: string) => {
      if (query.replace(/\s/g, '') === '(pointer:coarse)') {
        const fake = new EventTarget() as MediaQueryList;
        Object.defineProperties(fake, {
          matches: { get: () => true },
          media: { value: query },
        });
        return fake;
      }
      return origMatchMedia.call(window, query);
    }) as typeof window.matchMedia;

    // Warm the module import outside fake timers, then freeze only setTimeout/clearTimeout so
    // the 250 ms UI_UPDATE_MS flush timer cannot fire while real dynamic import tasks complete.
    await import('./panels/mobile-menu/panel.ts');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const root = document.createElement('div');
      root.style.cssText = 'position:fixed;inset:0;pointer-events:none';
      document.body.append(root);
      const ui = mountUi(root, fakeApi({ dev: false, mobileLayout: true }));
      cleanups.push(() => {
        ui.destroy();
        root.remove();
      });

      const yieldTask = () =>
        new Promise<void>((resolve) => {
          const ch = new MessageChannel();
          ch.port1.onmessage = () => {
            ch.port1.close();
            resolve();
          };
          ch.port2.postMessage(0);
        });
      for (let i = 0; i < 50; i++) {
        if (root.querySelector('.aw-ui.aw-phone .aw-menu-btn')) break;
        await yieldTask();
      }
      expect(root.querySelector('.aw-ui.aw-phone .aw-menu-btn')).not.toBeNull();
    } finally {
      vi.useRealTimers();
      window.matchMedia = origMatchMedia;
      await page.viewport(1280, 720);
    }
  });
});
