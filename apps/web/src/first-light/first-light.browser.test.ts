// Real Chromium bounding-box test for `?flags=first-light` top-center HUD clearance (#3088):
// Verifies `.aw-first-light` stays at `top: 64px` standalone, yields cleanly to `top: 108px`
// with 0 px overlap below visible `.aw-oneill-pill`, restores to `top: 64px` when hidden/removed,
// respects Clean View, and tears down cleanly on `stop()`.
import { ringSpecFromName } from '@arcward/ringspec';
import { discoverPanels, mountUi } from '@arcward/ui';
import { assert, describe, expect, it } from 'vitest';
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

  it('clears Share and Help when the drawer hides the base Options panel (#6828)', async () => {
    await page.viewport(390, 844);
    const root = document.createElement('div');
    root.id = 'arcward-ui';
    root.style.cssText = 'position:fixed;inset:0;pointer-events:none';
    document.body.append(root);
    const app = makeBrowserApp();
    assert(app.spec);
    const ui = mountUi(
      root,
      {
        presets: [{ id: 'great', name: 'Great' }],
        dev: false,
        initial: {
          ring: { ...app.spec, dayLengthS: 1440 },
          address: app.address,
          dayFraction: 0.38,
          timeScale: 1,
          mode: 'walk',
          survey: null,
        },
        setTimeScale: () => {},
        setTimeOfDay: () => {},
        setMode: () => {},
      },
      { panels: discoverPanels() },
    );
    const ctrl = attachFirstLight(app, { getRingContext: () => null });
    try {
      const options = root.querySelector<HTMLElement>('.aw-p-options');
      assert(options);
      options.hidden = true;
      const hint = document.querySelector<HTMLElement>('.aw-first-light');
      assert(hint);
      const rect = hint.getBoundingClientRect();
      expect(rect.width).toBeGreaterThan(0);
      for (const selector of ['.aw-p-share', '.aw-p-help']) {
        const panel = root.querySelector(selector);
        assert(panel);
        const box = panel.getBoundingClientRect();
        expect(box.width).toBeGreaterThan(0);
        expect(rect.right, selector).toBeLessThan(box.left);
      }
      expect(rect.bottom).toBeLessThan(108);
      const text = hint.querySelector<HTMLElement>('.aw-fl-text');
      assert(text);
      expect(text.textContent).toContain('Look up at the ring arch overhead');
      expect(text.scrollHeight).toBeLessThanOrEqual(text.clientHeight);
      expect(text.scrollWidth).toBeLessThanOrEqual(text.clientWidth);
    } finally {
      ctrl.stop();
      ui.destroy();
      root.remove();
      await page.viewport(1440, 900);
    }
  });

  it('keeps the narrow desktop hint and dismissal clear of the launcher stack (#6783)', async () => {
    await page.viewport(390, 844);
    const stack = document.createElement('div');
    stack.className = 'aw-top-right';
    stack.style.cssText = 'position:fixed;right:8px;top:80px';
    const options = document.createElement('button');
    options.className = 'aw-panel aw-p-options';
    options.style.cssText = 'width:92px;height:34px';
    options.textContent = 'Options';
    stack.append(options);
    document.body.append(stack);
    const ctrl = attachFirstLight(makeBrowserApp(), { getRingContext: () => null });
    try {
      const hint = document.querySelector<HTMLElement>('.aw-first-light');
      assert(hint);
      const rect = hint.getBoundingClientRect();
      expect(rect.width).toBeGreaterThan(0);
      expect(rect.left).toBeGreaterThanOrEqual(0);
      expect(rect.right).toBeLessThan(options.getBoundingClientRect().left);
      // Between the ring picker and the shared-world entry on the reported route.
      expect(rect.top).toBeGreaterThan(46);
      expect(rect.bottom).toBeLessThan(108);
      const dismiss = hint.querySelector<HTMLButtonElement>('.aw-fl-dismiss');
      assert(dismiss);
      const button = dismiss.getBoundingClientRect();
      expect(button.width).toBeGreaterThanOrEqual(44);
      expect(document.elementFromPoint(button.x + 22, button.y + 22)).toBe(dismiss);
      options.hidden = true;
      expect(hint.getBoundingClientRect().top).toBe(64);
    } finally {
      ctrl.stop();
      stack.remove();
      await page.viewport(1440, 900);
    }
  });

  it('fits within 390x844 mobile viewport with >= 44px dismiss tap target, defers behind .aw-mobile-start, and yields below .aw-mobile-hint and .aw-oneill-pill', async () => {
    await page.viewport(390, 844);
    const mobileStart = document.createElement('button');
    mobileStart.className = 'aw-mobile-start';
    mobileStart.textContent = 'Tap to start';
    document.body.appendChild(mobileStart);

    const ctrl = attachFirstLight(makeBrowserApp(), {
      getRingContext: () => null,
    });
    const mobileHint = document.createElement('div');
    mobileHint.className = 'aw-mobile-hint';
    mobileHint.style.position = 'fixed';
    mobileHint.style.top = '8px';
    mobileHint.style.left = '60px';
    mobileHint.style.right = '106px';
    mobileHint.style.height = '60px';
    mobileHint.textContent = 'Turn your phone sideways for the full view';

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
      // Stays hidden while .aw-mobile-start is visible.
      expect(fl?.hidden).toBe(true);

      // Removing .aw-mobile-start triggers visibility via MutationObserver.
      mobileStart.remove();
      await new Promise((r) => setTimeout(r, 0));
      expect(fl?.hidden).toBe(false);

      const flRect = (fl as HTMLElement).getBoundingClientRect();
      expect(flRect.left).toBeGreaterThanOrEqual(0);
      expect(flRect.right).toBeLessThanOrEqual(390.5);
      expect(flRect.top).toBeGreaterThanOrEqual(63);

      const btnRect = (dismissBtn as HTMLButtonElement).getBoundingClientRect();
      expect(btnRect.width).toBeGreaterThanOrEqual(43.5);
      expect(btnRect.height).toBeGreaterThanOrEqual(43.5);
      expect(btnRect.right).toBeLessThanOrEqual(390.5);

      // Visible .aw-mobile-hint (8..68px) -> .aw-first-light yields to >= 76px with 0 px overlap.
      document.body.appendChild(mobileHint);
      const hintRect = mobileHint.getBoundingClientRect();
      const belowHintRect = (fl as HTMLElement).getBoundingClientRect();
      expect(belowHintRect.top).toBeGreaterThanOrEqual(hintRect.bottom);
      expect(belowHintRect.top).toBeGreaterThanOrEqual(75.5);

      // .aw-oneill-pill still takes precedence (144px) even with .aw-mobile-hint visible.
      document.body.appendChild(oneillPill);
      const yieldedRect = (fl as HTMLElement).getBoundingClientRect();
      expect(yieldedRect.top).toBeGreaterThanOrEqual(143);
    } finally {
      mobileStart.remove();
      mobileHint.remove();
      oneillPill.remove();
      ctrl.stop();
      await page.viewport(1440, 900);
    }

    expect(document.querySelector('.aw-first-light')).toBeNull();
    expect(document.getElementById(FIRST_LIGHT_STYLE_ID)).toBeNull();
  });
});
