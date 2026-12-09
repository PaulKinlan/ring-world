import { presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it } from 'vitest';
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
  it('renders true-angular Moon/Earth calipers, projects visible arch ticks, toggles cleanly, and hides in clean mode', () => {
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
});
