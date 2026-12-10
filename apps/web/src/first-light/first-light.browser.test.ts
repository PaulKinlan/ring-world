// Real Chromium bounding-box test for `?flags=first-light` top-center HUD clearance (#3088):
// Verifies `.aw-first-light` stays at `top: 64px` standalone, yields cleanly to `top: 108px`
// with 0 px overlap below visible `.aw-oneill-pill`, restores to `top: 64px` when hidden/removed,
// respects Clean View, and tears down cleanly on `stop()`.
import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import type { App } from '../app.ts';
import { attachFirstLight, FIRST_LIGHT_STYLE_ID } from './boot.ts';

function makeBrowserApp(): App {
  const spec = ringSpecFromName('amber-reach').spec;
  return {
    spec,
    address: { ring: 'amber-reach', overrides: {}, flags: ['first-light'] },
    flags: ['first-light'],
    sim: {
      send: () => {},
      on: () => () => {},
    },
    readLiveView: () => ({
      tick: 1,
      pos: { ts0: 0, s: 120, u: 40, h: 18 },
      look: [0, 0.05] as const,
    }),
    readCurrentView: () => ({
      pos: { ts0: 0, s: 120, u: 40, h: 18 },
      look: [0, 0.05] as const,
      timeS: 0,
      mode: 'walk' as const,
    }),
    onRingChange: () => () => {},
  } as unknown as App;
}

describe('first-light top-center HUD clearance (Chromium, #3088)', () => {
  it('yields below visible .aw-oneill-pill with 0 px bounding-box overlap at 1440x900', async () => {
    await page.viewport(1440, 900);
    const ctrl = attachFirstLight(makeBrowserApp(), {
      getRingContext: () => null,
    });

    const oneillPill = document.createElement('div');
    oneillPill.className = 'aw-oneill-pill';
    oneillPill.style.position = 'fixed';
    oneillPill.style.top = '64px';
    oneillPill.style.left = '50%';
    oneillPill.style.transform = 'translateX(-50%)';
    oneillPill.style.width = '484px';
    oneillPill.style.height = '36px';
    oneillPill.textContent = 'Cylinder · Island Three (Banded)';

    try {
      const fl = document.querySelector<HTMLElement>('.aw-first-light');
      expect(fl).not.toBeNull();
      expect(getComputedStyle(fl as HTMLElement).top).toBe('64px');

      // Mount visible .aw-oneill-pill (64px..100px) -> .aw-first-light yields to 108px with 0 px overlap.
      document.body.appendChild(oneillPill);
      expect(getComputedStyle(fl as HTMLElement).top).toBe('108px');

      const pillRect = oneillPill.getBoundingClientRect();
      const flRect = (fl as HTMLElement).getBoundingClientRect();
      expect(pillRect.height).toBeGreaterThan(0);
      expect(flRect.height).toBeGreaterThan(0);
      expect(flRect.top).toBeGreaterThanOrEqual(pillRect.bottom);

      // Hiding .aw-oneill-pill restores standalone top: 64px.
      oneillPill.hidden = true;
      expect(getComputedStyle(fl as HTMLElement).top).toBe('64px');

      // Clean View hides .aw-first-light cleanly across html.aw-clean and body.aw-clean (zero !important).
      document.documentElement.classList.add('aw-clean');
      expect(getComputedStyle(fl as HTMLElement).display).toBe('none');
      document.documentElement.classList.remove('aw-clean');
      document.body.classList.add('aw-clean');
      expect(getComputedStyle(fl as HTMLElement).display).toBe('none');
      document.body.classList.remove('aw-clean');

      // Forced Colors Mode CSSOM covers (0,2,0) :hover/:focus-visible, ButtonFace/ButtonText, and Highlight outline.
      const styleEl = document.getElementById(FIRST_LIGHT_STYLE_ID) as HTMLStyleElement | null;
      expect(styleEl?.sheet).not.toBeNull();
      const fcRule = Array.from(styleEl?.sheet?.cssRules ?? []).find(
        (r): r is CSSMediaRule =>
          r instanceof CSSMediaRule && r.conditionText.includes('forced-colors: active'),
      );
      expect(fcRule).toBeDefined();
      const fcCss = (fcRule?.cssText ?? '').toLowerCase();
      expect(fcCss).toContain('.aw-fl-dismiss:hover');
      expect(fcCss).toContain('.aw-fl-dismiss:focus-visible');
      expect(fcCss).toContain('buttonface');
      expect(fcCss).toContain('buttontext');
      expect(fcCss).toContain('highlight');
    } finally {
      oneillPill.remove();
      ctrl.stop();
    }

    expect(document.querySelector('.aw-first-light')).toBeNull();
    expect(document.getElementById(FIRST_LIGHT_STYLE_ID)).toBeNull();
  });

  it('fits within 390x844 mobile viewport with >= 36px dismiss tap target and yields below .aw-oneill-pill', async () => {
    await page.viewport(390, 844);
    const ctrl = attachFirstLight(makeBrowserApp(), {
      getRingContext: () => null,
    });
    const oneillPill = document.createElement('div');
    oneillPill.className = 'aw-oneill-pill';
    oneillPill.style.position = 'fixed';
    oneillPill.style.top = '64px';
    oneillPill.style.left = '50%';
    oneillPill.style.transform = 'translateX(-50%)';
    oneillPill.style.width = '320px';
    oneillPill.style.height = '68px';
    oneillPill.textContent = 'Cylinder · Island Three';

    try {
      const fl = document.querySelector<HTMLElement>('.aw-first-light');
      const dismissBtn = fl?.querySelector<HTMLButtonElement>('.aw-fl-dismiss');
      expect(fl).not.toBeNull();
      expect(dismissBtn).not.toBeNull();

      const flRect = (fl as HTMLElement).getBoundingClientRect();
      expect(flRect.left).toBeGreaterThanOrEqual(0);
      expect(flRect.right).toBeLessThanOrEqual(390.5);
      expect(flRect.top).toBeGreaterThanOrEqual(63);

      const btnRect = (dismissBtn as HTMLButtonElement).getBoundingClientRect();
      expect(btnRect.width).toBeGreaterThanOrEqual(35.5);
      expect(btnRect.height).toBeGreaterThanOrEqual(35.5);
      expect(btnRect.right).toBeLessThanOrEqual(390.5);

      document.body.appendChild(oneillPill);
      const yieldedRect = (fl as HTMLElement).getBoundingClientRect();
      expect(yieldedRect.top).toBeGreaterThanOrEqual(143);
    } finally {
      oneillPill.remove();
      ctrl.stop();
      await page.viewport(1440, 900);
    }

    expect(document.querySelector('.aw-first-light')).toBeNull();
    expect(document.getElementById(FIRST_LIGHT_STYLE_ID)).toBeNull();
  });
});
