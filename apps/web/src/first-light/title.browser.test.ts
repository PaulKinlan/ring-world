// The quiet arrival in real Chromium: what it holds back, what it never hides, and how it ends.
import { ringSpecFromName } from '@arcward/ringspec';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import { ARRIVAL_HOLD_MS, arrivalFacts, attachArrivalTitle } from './title.ts';

const START = 'test:first-light';
const spec = ringSpecFromName('amber-reach').spec;

const add = (html: string): HTMLElement => {
  const host = document.createElement('div');
  host.dataset.test = '';
  host.setHTMLUnsafe(html);
  document.body.append(host);
  return host;
};
const opacity = (selector: string): string => {
  const el = document.querySelector(selector);
  if (!el) throw new Error(`no ${selector}`);
  for (const a of el.getAnimations()) a.finish();
  return getComputedStyle(el).opacity;
};
const title = () => document.querySelector<HTMLElement>('.aw-arrival');

describe('arrival title', () => {
  let stop = (): void => {};
  let ringChanged = (): void => {};
  const attach = (address: object = { ring: 'amber-reach' }, acted = false): void => {
    const app = {
      spec,
      address,
      onRingChange: (fn: () => void) => {
        ringChanged = fn;
        return () => {};
      },
    } as unknown as App;
    stop = attachArrivalTitle(app, START, () => acted).stop;
    window.dispatchEvent(new Event(START));
  };
  beforeEach(() => {
    vi.useFakeTimers();
    const ui = add(
      '<div class="aw-ui"><section class="aw-panel aw-p-tools">Tools</section><section class="aw-panel aw-p-telemetry-notice">Notice</section></div>',
    );
    ui.id = 'arcward-ui';
    const pill = add('');
    pill.className = 'aw-first-light';
  });
  afterEach(() => {
    stop();
    vi.useRealTimers();
    for (const el of document.querySelectorAll('[data-test]')) el.remove();
    document.documentElement.classList.remove('aw-clean');
  });

  it('says the name and the size of the ring, with the panels held back', () => {
    attach();
    expect(title()?.querySelector('strong')?.textContent).toBe('Amber Reach');
    expect(title()?.querySelector('span')?.textContent).toBe(arrivalFacts(spec));
    expect(opacity('.aw-p-tools')).toBe('0');
    expect(opacity('.aw-first-light')).toBe('0');
  });

  it('never hides the telemetry notice', () => {
    attach();
    expect(opacity('.aw-p-telemetry-notice')).toBe('1');
  });

  it('leaves by itself and gives the panels back', () => {
    attach();
    vi.advanceTimersByTime(ARRIVAL_HOLD_MS + 2000);
    expect(title()).toBeNull();
    expect(opacity('.aw-p-tools')).toBe('1');
    expect(document.documentElement.className).not.toContain('aw-arriving');
  });

  it.each(['keydown', 'pointerdown', 'wheel'])('leaves at once on %s', (type) => {
    attach();
    window.dispatchEvent(new Event(type));
    expect(opacity('.aw-p-tools')).toBe('1');
    expect(title()?.hasAttribute('data-leaving')).toBe(true);
  });

  it('leaves when the ring changes', () => {
    attach();
    ringChanged();
    expect(title()).toBeNull();
  });

  it('does not appear on a link to a place, after input, or in clean view', () => {
    attach({ ring: 'amber-reach', sector: 'ba-bil' });
    expect(title()).toBeNull();
    stop();
    attach({ ring: 'amber-reach' }, true);
    expect(title()).toBeNull();
    stop();
    document.documentElement.classList.add('aw-clean');
    attach();
    expect(title()).toBeNull();
  });

  it.each([
    [31_460_000, 4320, '31,500 km round. A day lasts 72 minutes.'],
    [11_690_000_000, 86_400, '11.7 million km round. A day lasts 24 hours.'],
    [961e9, 453_600, '961 million km round. A day lasts 5 Earth days.'],
    [25_000, 5400, '25 km round. A day lasts 1.5 hours.'],
  ])('puts %d m and a %d s day into words', (circumferenceM, day, words) => {
    const light = { kind: 'orbital', orbit: { dayLengthS: day } };
    expect(arrivalFacts({ ...spec, circumferenceM, light } as unknown as typeof spec)).toBe(words);
  });
});
