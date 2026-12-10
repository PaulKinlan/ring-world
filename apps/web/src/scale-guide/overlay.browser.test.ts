import { presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import type { App, AppRingUpdate } from '../app.ts';
import { attachScaleGuide } from './boot.ts';
import { ringScaleSummary } from './math.ts';
import { createScaleGuideOverlay, type ScaleGuideOverlayHandle } from './overlay.ts';

const handles: ScaleGuideOverlayHandle[] = [];
afterEach(() => {
  for (const h of handles.splice(0)) h.destroy();
  for (const n of document.querySelectorAll('.aw-ui.aw-clean')) n.remove();
});

describe('Scale Comparator overlay (?flags=scale-guide, #167)', () => {
  it('renders true-angular Moon/Earth calipers, projects visible arch ticks, toggles cleanly, and hides in clean mode', async () => {
    await page.viewport(1440, 900);
    const great = ringSpecFromName('amber-hollow', presets.great ?? {}).spec;
    const toggleLog: boolean[] = [];
    const handle = createScaleGuideOverlay(document, great, (on) => toggleLog.push(on));
    handles.push(handle);

    // Look along +s pitched +45 deg so p15/p30/p45/p60 ticks project into view.
    handle.update({ yawRad: 0, pitchRad: Math.PI / 4, uM: 0 }, 1280, 720);
    expect(handle.svg.style.display).not.toBe('none');
    expect(handle.summaryBar.hidden).toBe(false);
    expect(handle.toggleButton.getAttribute('aria-pressed')).toBe('true');

    const visibleTicks = [...handle.svg.querySelectorAll('g[data-tick]')].filter(
      (g) => g.getAttribute('visibility') === 'visible',
    );
    expect(visibleTicks.length).toBeGreaterThanOrEqual(2);

    const moonCircle = handle.svg.querySelector<SVGCircleElement>(
      'g[data-scale-ref="moon-earth"] circle:nth-of-type(1)',
    );
    const earthCircle = handle.svg.querySelector<SVGCircleElement>(
      'g[data-scale-ref="moon-earth"] circle:nth-of-type(2)',
    );
    const refCard = handle.svg.querySelector<SVGRectElement>('g[data-scale-ref="moon-earth"] rect');
    expect(Number(moonCircle?.getAttribute('r'))).toBeGreaterThan(2);
    expect(Number(earthCircle?.getAttribute('r'))).toBeGreaterThanOrEqual(2);
    const cardX = Number(refCard?.getAttribute('x'));
    const cardY = Number(refCard?.getAttribute('y'));
    const cardW = Number(refCard?.getAttribute('width'));
    const cardH = Number(refCard?.getAttribute('height'));
    expect(cardX).toBeGreaterThan(700);
    for (const g of visibleTicks) {
      const pill = g.querySelector('rect');
      const px = Number(pill?.getAttribute('x'));
      const py = Number(pill?.getAttribute('y'));
      const pw = Number(pill?.getAttribute('width'));
      const ph = Number(pill?.getAttribute('height'));
      const overlaps =
        px < cardX + cardW && px + pw > cardX && py < cardY + cardH && py + ph > cardY;
      expect(overlaps).toBe(false);
    }

    // Button click meets WCAG 2.5.8 target size (>= 24x24) and toggles overlay off/on.
    const rect = handle.toggleButton.getBoundingClientRect();
    expect(rect.width).toBeGreaterThanOrEqual(24);
    expect(rect.height).toBeGreaterThanOrEqual(24);

    handle.toggleButton.click();
    expect(handle.isVisible()).toBe(false);
    expect(handle.svg.style.display).toBe('none');
    expect(handle.toggleButton.getAttribute('aria-pressed')).toBe('false');
    expect(toggleLog).toEqual([false]);

    handle.toggleButton.click();
    expect(handle.isVisible()).toBe(true);
    expect(handle.svg.style.display).not.toBe('none');
    expect(toggleLog).toEqual([false, true]);

    // Clean view (H) suppresses both the SVG overlay and summary pill.
    const clean = document.createElement('div');
    clean.className = 'aw-ui aw-clean';
    document.body.append(clean);
    handle.update({ yawRad: 0.1, pitchRad: Math.PI / 4, uM: 0 }, 1280, 720);
    expect(handle.svg.style.display).toBe('none');
    expect(handle.summaryBar.hidden).toBe(true);
    clean.remove();
    handle.update({ yawRad: 0.2, pitchRad: Math.PI / 4, uM: 0 }, 1280, 720);
    expect(handle.svg.style.display).not.toBe('none');
    expect(handle.summaryBar.hidden).toBe(false);

    // Idempotent teardown removes all DOM nodes.
    handle.destroy();
    handle.destroy();
    expect(document.querySelector('[data-scale-guide="overlay"]')).toBeNull();
    expect(document.querySelector('[data-scale-guide="bar"]')).toBeNull();
  });

  it('rebinds summary and ticks on app.onRingChange while preserving visibility (#917)', async () => {
    const great = ringSpecFromName('amber-hollow', presets.great ?? {}).spec;
    const bishop = ringSpecFromName('amber-hollow', presets.bishop ?? {}).spec;
    const ringListeners = new Set<(u: AppRingUpdate) => void>();
    const app = {
      spec: great,
      address: { ring: 'amber-hollow', overrides: {}, flags: ['scale-guide'] },
      started: Promise.resolve(true),
      readLiveView: () => ({
        tick: 1,
        pos: { ts0: 0, s: 0, u: 0, h: 10 },
        look: [0, 0] as const,
      }),
      onRingChange(fn: (u: AppRingUpdate) => void) {
        ringListeners.add(fn);
        return () => ringListeners.delete(fn);
      },
    } as unknown as App & { spec: typeof great };

    const detach = attachScaleGuide(app);
    await app.started;
    await Promise.resolve();

    const summaryBefore =
      document.querySelector<HTMLElement>('.aw-scale-guide-summary')?.textContent;
    expect(summaryBefore).toBe(ringScaleSummary(great).headline);

    // Toggle off before swapping rings, then verify swapped summary reflects Bishop & stays hidden.
    document.querySelector<HTMLButtonElement>('.aw-scale-guide-btn')?.click();
    expect(
      document.querySelector<SVGSVGElement>('[data-scale-guide="overlay"]')?.style.display,
    ).toBe('none');

    app.spec = bishop;
    for (const fn of ringListeners) {
      fn({
        spec: bishop,
        address: {
          ring: 'amber-hollow',
          overrides: { ringClass: 'bishop' },
          flags: ['scale-guide'],
        },
        spawn: { ts0: 0, s: 0, u: 0, h: 10 },
        look: [0, 0],
        timeS: 0,
        mode: 'walk',
        fromClass: 'great',
        toClass: 'bishop',
        keepView: true,
      });
    }

    const summaryAfter =
      document.querySelector<HTMLElement>('.aw-scale-guide-summary')?.textContent;
    expect(summaryAfter).toBe(ringScaleSummary(bishop).headline);
    expect(summaryAfter).not.toBe(summaryBefore);
    expect(
      document.querySelector<SVGSVGElement>('[data-scale-guide="overlay"]')?.style.display,
    ).toBe('none');

    detach();
    expect(ringListeners.size).toBe(0);
    expect(document.querySelector('[data-scale-guide="bar"]')).toBeNull();
  });

  it('v2: clears bare-/ Compass & 4-panel top-right, yields across 3 top-center tiers (64 -> 108 -> 152 -> 196px), clamps on 390x844 mobile & hides immediately in body.aw-clean', async () => {
    await page.viewport(1440, 900);
    const banded = {
      ...ringSpecFromName('island-three', presets.bishop ?? {}).spec,
      ends: 'caps' as const,
      bands: undefined,
      generator: 'oneill-banded-v1',
      radiusM: 3_200,
      widthM: 32_000,
      circumferenceM: 20_480,
    };
    const handle = createScaleGuideOverlay(document, banded);
    handles.push(handle);
    handle.update({ yawRad: 0, pitchRad: Math.PI / 4, uM: 0 }, 1440, 900);
    expect(handle.summaryBar.textContent).toContain("O'Neill 3L+3W");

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
    const assertNoOverlap = (a: DOMRect, b: DOMRect): void => {
      const overlap = a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
      expect(overlap).toBe(false);
    };

    try {
      const compass = mountFixed('aw-panel aw-p-compass', {
        top: '12px',
        left: '50%',
        transform: 'translateX(-50%)',
        width: '280px',
        height: '44px',
      });
      const share = mountFixed('aw-panel aw-p-share', {
        top: '12px',
        right: '12px',
        width: '340px',
        height: '44px',
      });
      const help = mountFixed('aw-panel aw-p-help', {
        top: '12px',
        right: '360px',
        width: '68px',
        height: '40px',
      });
      const options = mountFixed('aw-panel aw-p-options', {
        top: '12px',
        right: '436px',
        width: '88px',
        height: '40px',
      });

      // Tier 0: standalone 64px clears Compass (56px) and 4-panel top-right cluster by >= 8px
      expect(getComputedStyle(handle.summaryBar).top).toBe('64px');
      const r0 = handle.summaryBar.getBoundingClientRect();
      for (const f of [compass, share, help, options]) {
        assertNoOverlap(r0, f.getBoundingClientRect());
      }

      // Tier 1: .aw-live-presence -> 108px
      const presence = mountFixed('aw-live-presence', {
        top: '64px',
        left: '50%',
        transform: 'translateX(-50%)',
        width: '200px',
        height: '36px',
      });
      expect(getComputedStyle(handle.summaryBar).top).toBe('108px');
      assertNoOverlap(handle.summaryBar.getBoundingClientRect(), presence.getBoundingClientRect());

      // Tier 2: + .aw-oneill-pill -> 152px
      const oneill = mountFixed('aw-oneill-pill', {
        top: '108px',
        left: '50%',
        transform: 'translateX(-50%)',
        width: '220px',
        height: '36px',
      });
      expect(getComputedStyle(handle.summaryBar).top).toBe('152px');
      assertNoOverlap(handle.summaryBar.getBoundingClientRect(), oneill.getBoundingClientRect());

      // Tier 3: + .aw-mcpc-trigger -> 196px
      const mcpc = mountFixed('aw-mcpc-trigger', {
        top: '152px',
        left: '50%',
        transform: 'translateX(-50%)',
        width: '180px',
        height: '36px',
      });
      expect(getComputedStyle(handle.summaryBar).top).toBe('196px');
      assertNoOverlap(handle.summaryBar.getBoundingClientRect(), mcpc.getBoundingClientRect());

      presence.remove();
      oneill.remove();
      mcpc.remove();

      // Habitat Telemetry (.aw-ht-pill) and Ring Atlas (.aw-ra-pill) yield cleanly (64 -> 108 -> 152px)
      const htPill = mountFixed('aw-ht-pill', {
        top: '64px',
        left: '50%',
        transform: 'translateX(-50%)',
        width: '350px',
        height: '30px',
      });
      expect(getComputedStyle(handle.summaryBar).top).toBe('108px');
      assertNoOverlap(handle.summaryBar.getBoundingClientRect(), htPill.getBoundingClientRect());

      const raPill = mountFixed('aw-ra-pill', {
        top: '108px',
        left: '50%',
        transform: 'translateX(-50%)',
        width: '210px',
        height: '30px',
      });
      expect(getComputedStyle(handle.summaryBar).top).toBe('152px');
      assertNoOverlap(handle.summaryBar.getBoundingClientRect(), raPill.getBoundingClientRect());

      htPill.remove();
      raPill.remove();
      expect(getComputedStyle(handle.summaryBar).top).toBe('64px');

      // 390x844 mobile viewport: 0 px overflow & >= 36px touch target height
      await page.viewport(390, 844);
      handle.update({ yawRad: 0, pitchRad: Math.PI / 4, uM: 0 }, 390, 844);
      const barRect = handle.summaryBar.getBoundingClientRect();
      const btnRect = handle.toggleButton.getBoundingClientRect();
      expect(barRect.left).toBeGreaterThanOrEqual(0);
      expect(barRect.right).toBeLessThanOrEqual(390);
      expect(btnRect.height).toBeGreaterThanOrEqual(35.5);

      // body.aw-clean hides BOTH bar & SVG immediately via CSS (without waiting for rAF)
      document.body.classList.add('aw-clean');
      expect(getComputedStyle(handle.summaryBar).display).toBe('none');
      expect(getComputedStyle(handle.svg).display).toBe('none');
    } finally {
      document.body.classList.remove('aw-clean');
      for (const f of fixtures) f.remove();
      await page.viewport(1440, 900);
    }
  });
});
