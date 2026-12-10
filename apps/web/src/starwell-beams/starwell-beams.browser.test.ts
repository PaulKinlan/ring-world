import type { RingSpec } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import type { App } from '../app.ts';
import { attachStarwellBeams, STARWELL_BEAMS_CSS } from './boot.ts';

function makeFakeApp(): App {
  const spec: RingSpec = ringSpecFromName('amber-hollow', {}).spec;
  return {
    spec,
    onRingChange: () => () => {},
    readCurrentView: () => ({
      pos: { ts0: 0, s: 120, u: 15, h: 45 },
      yaw: 0,
      pitch: 0,
      timeS: 12_000,
    }),
  } as unknown as App;
}

describe('starwell-beams HUD (browser)', () => {
  it('docks cleanly at top-center (60px, never mid-screen 280px), yields below top-center pills with 0 px overlap, and cleans up on stop()', async () => {
    await page.viewport(1440, 900);
    expect(STARWELL_BEAMS_CSS).toContain('top: 60px;');
    expect(STARWELL_BEAMS_CSS).not.toContain('top: 280px;');

    const ctrl = attachStarwellBeams(makeFakeApp());
    const hud = document.querySelector<HTMLElement>('.aw-sw-hud');
    expect(hud).toBeTruthy();

    // Standalone: docked neatly beneath COMPASS at top: 60px (not floating across mid-viewport).
    expect(getComputedStyle(hud as HTMLElement).top).toBe('60px');

    const makePill = (cls: string, topPx: number, heightPx = 36) => {
      const el = document.createElement('div');
      el.className = cls;
      el.style.position = 'fixed';
      el.style.top = `${topPx}px`;
      el.style.left = '50%';
      el.style.transform = 'translateX(-50%)';
      el.style.width = '280px';
      el.style.height = `${heightPx}px`;
      document.body.appendChild(el);
      return el;
    };

    // 1 pill above (.aw-oneill-pill) -> yields to 108px, 0 px overlap.
    const oneill = makePill('aw-oneill-pill', 64, 36);
    expect(getComputedStyle(hud as HTMLElement).top).toBe('108px');
    expect((hud as HTMLElement).getBoundingClientRect().top).toBeGreaterThanOrEqual(
      oneill.getBoundingClientRect().bottom,
    );

    // 2 pills above (.aw-oneill-pill + .aw-first-light) -> yields to 152px, 0 px overlap.
    const firstLight = makePill('aw-first-light', 108, 36);
    expect(getComputedStyle(hud as HTMLElement).top).toBe('152px');
    expect((hud as HTMLElement).getBoundingClientRect().top).toBeGreaterThanOrEqual(
      firstLight.getBoundingClientRect().bottom,
    );

    // 3 pills above (+ .aw-sd-host) -> yields to 196px, 0 px overlap.
    const sdHost = makePill('aw-sd-host', 152, 36);
    expect(getComputedStyle(hud as HTMLElement).top).toBe('196px');
    expect((hud as HTMLElement).getBoundingClientRect().top).toBeGreaterThanOrEqual(
      sdHost.getBoundingClientRect().bottom,
    );

    // 4 pills above (+ .aw-se-root) -> yields to 240px, 0 px overlap.
    const seRoot = makePill('aw-se-root', 196, 36);
    expect(getComputedStyle(hud as HTMLElement).top).toBe('240px');
    expect((hud as HTMLElement).getBoundingClientRect().top).toBeGreaterThanOrEqual(
      seRoot.getBoundingClientRect().bottom,
    );

    // Removing pills restores cleanly to 60px.
    seRoot.remove();
    sdHost.remove();
    firstLight.remove();
    oneill.remove();
    expect(getComputedStyle(hud as HTMLElement).top).toBe('60px');

    // Clean View hides cleanly.
    document.documentElement.classList.add('aw-clean');
    expect(getComputedStyle(hud as HTMLElement).display).toBe('none');
    document.documentElement.classList.remove('aw-clean');
    expect(getComputedStyle(hud as HTMLElement).display).toBe('flex');

    // Alt+Shift+W toggles cleanly; stop() removes DOM.
    window.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'KeyW', altKey: true, shiftKey: true, bubbles: true }),
    );
    expect(ctrl.visible).toBe(false);
    ctrl.stop();
    expect(document.querySelector('.aw-sw-hud')).toBeNull();
  });
});
