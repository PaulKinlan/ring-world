// lighter-graphics-offer in a real document: the remembered start, the card, both answers
// and the cases where nothing may be offered. The app is a stand-in with the four members
// the wiring uses; the detector's own rules are covered in detector.test.ts.
import { FRAME_INTERVAL_METRIC, type ObsRecord, type Quality } from '@arcward/core';
import type { Sink } from '@arcward/obs';
import { setTelemetry } from '@arcward/obs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { App, AppOptions } from '../app.ts';
import type { BackingResolution } from '../quality.ts';
import { OFFER_CARD_ID, OFFER_TEXT } from './card.ts';
import { KEEP_FOR_MS, OFFER_STORAGE_KEY } from './memory.ts';
import { applyOffer, configureOffer, type OfferEnv } from './offer.ts';

function memStore(initial?: string) {
  const data = new Map<string, string>();
  if (initial !== undefined) data.set(OFFER_STORAGE_KEY, initial);
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  };
}

function env(over: Partial<OfferEnv> = {}): OfferEnv {
  return {
    search: '',
    doc: document,
    storage: memStore(),
    now: () => 1_000_000,
    later: (fn) => fn(),
    ...over,
  };
}

function bootOpts(): AppOptions {
  return { canvas: document.createElement('canvas'), message: document.createElement('div') };
}

function fakeApp(quality: Quality = 'high') {
  const sinks: Sink[] = [];
  const listeners = new Set<(info: BackingResolution) => void>();
  const app = {
    quality,
    backingSize: { quality, width: 2880, height: 1800, dpr: 2 } as BackingResolution,
    hub: {
      addSink: (s: Sink) => void sinks.push(s),
      removeSink: (s: Sink) => void sinks.splice(sinks.indexOf(s), 1),
    },
    setQuality(q: Quality) {
      if (q === app.quality) return;
      app.quality = q;
      app.backingSize = { ...app.backingSize, quality: q };
      for (const l of listeners) l(app.backingSize);
    },
    /** A resize: the listeners hear the same quality again. */
    resize() {
      app.backingSize = { ...app.backingSize, width: app.backingSize.width + 2 };
      for (const l of listeners) l(app.backingSize);
    },
    onQualityChange(l: (info: BackingResolution) => void) {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
  };
  let t = 0;
  /** One 5 s `render.interval` window at a steady frame interval. */
  const window = (intervalMs: number): void => {
    t += 5000;
    const rec: ObsRecord = {
      k: 'hist',
      n: FRAME_INTERVAL_METRIC,
      th: 'render',
      t,
      count: Math.round(5000 / intervalMs),
      p50: intervalMs,
      p95: intervalMs,
      p99: intervalMs,
      max: intervalMs,
    };
    for (const s of sinks.slice()) s.write([rec], {} as Parameters<Sink['write']>[1]);
  };
  /** Enough slow windows to trigger: the clock start, two warm-up, three slow. */
  const runSlow = (): void => {
    for (let i = 0; i < 6; i++) window(33.4);
  };
  return { app: app as unknown as App, raw: app, sinks, window, runSlow };
}

const card = (): HTMLElement | null => document.getElementById(OFFER_CARD_ID);
const button = (action: string): HTMLButtonElement => {
  const el = card()?.querySelector<HTMLButtonElement>(`[data-action="${action}"]`);
  if (!el) throw new Error(`no ${action} button: the card is not showing`);
  return el;
};
const click = (action: string): void => button(action).click();

let stop: (() => void) | undefined;
beforeEach(() => setTelemetry(false));
afterEach(() => {
  stop?.();
  stop = undefined;
  document.body.replaceChildren();
});

describe('configureOffer', () => {
  it('changes nothing with no remembered answer', () => {
    const boot = bootOpts();
    const state = configureOffer(boot, env());
    expect(boot.quality).toBeUndefined();
    expect(state.mayOffer).toBe(true);
    expect(state.startedLow).toBe(false);
  });

  it('starts at low after "use lighter graphics", unless the link says ?q= or boot chose', () => {
    const saved = JSON.stringify({ choice: 'low', at: 5 });
    const a = bootOpts();
    expect(configureOffer(a, env({ storage: memStore(saved) })).startedLow).toBe(true);
    expect(a.quality).toBe('low');
    const b = bootOpts();
    configureOffer(b, env({ storage: memStore(saved), search: '?q=high' }));
    expect(b.quality).toBeUndefined();
    const c = { ...bootOpts(), quality: 'high' as Quality };
    configureOffer(c, env({ storage: memStore(saved) }));
    expect(c.quality).toBe('high');
  });

  it('rules the offer out for ?q=, ?scale=fixed and ?bench=', () => {
    for (const search of ['?q=high', '?scale=fixed', '?bench=great-noon-walk']) {
      expect(configureOffer(bootOpts(), env({ search })).mayOffer).toBe(false);
    }
  });
});

describe('applyOffer', () => {
  it('shows the card after a sustained low frame rate and not before', () => {
    const f = fakeApp();
    stop = applyOffer(f.app, configureOffer(bootOpts(), env()));
    for (let i = 0; i < 5; i++) f.window(33.4);
    expect(card()).toBeNull();
    f.window(33.4);
    expect(card()?.textContent).toContain(OFFER_TEXT.title);
    expect(card()?.querySelector('[data-role="pointer-hint"]')).toHaveProperty('hidden', true);
  });

  it('never shows it at a good frame rate', () => {
    const f = fakeApp();
    stop = applyOffer(f.app, configureOffer(bootOpts(), env()));
    for (let i = 0; i < 30; i++) f.window(16.7);
    expect(card()).toBeNull();
  });

  it('"Use lighter graphics" switches to low, remembers it and removes the card', () => {
    const f = fakeApp();
    const storage = memStore();
    stop = applyOffer(f.app, configureOffer(bootOpts(), env({ storage })));
    f.runSlow();
    click('accept');
    expect(f.raw.quality).toBe('low');
    expect(card()).toBeNull();
    expect(JSON.parse(storage.data.get(OFFER_STORAGE_KEY) ?? '{}')).toEqual({
      choice: 'low',
      at: 1_000_000,
    });
    // The next visit starts at low.
    const next = bootOpts();
    configureOffer(next, env({ storage }));
    expect(next.quality).toBe('low');
  });

  it('"Keep current graphics" stays on high and does not ask again for 30 days', () => {
    const f = fakeApp();
    const storage = memStore();
    stop = applyOffer(f.app, configureOffer(bootOpts(), env({ storage })));
    f.runSlow();
    click('keep');
    expect(f.raw.quality).toBe('high');
    expect(card()).toBeNull();
    f.runSlow();
    expect(card()).toBeNull();
    stop();
    // A later visit inside 30 days: still quiet. After it: asked again.
    const g = fakeApp();
    stop = applyOffer(g.app, configureOffer(bootOpts(), env({ storage, now: () => 2_000_000 })));
    g.runSlow();
    expect(card()).toBeNull();
    stop();
    const h = fakeApp();
    stop = applyOffer(
      h.app,
      configureOffer(bootOpts(), env({ storage, now: () => 1_000_000 + KEEP_FOR_MS + 1 })),
    );
    h.runSlow();
    expect(card()).not.toBeNull();
  });

  it('choosing High again later counts as "keep"', () => {
    const f = fakeApp();
    const storage = memStore();
    stop = applyOffer(f.app, configureOffer(bootOpts(), env({ storage })));
    f.runSlow();
    click('accept');
    f.raw.setQuality('high');
    expect(JSON.parse(storage.data.get(OFFER_STORAGE_KEY) ?? '{}').choice).toBe('keep');
    f.runSlow();
    expect(card()).toBeNull();
  });

  it('offers nothing on low, with ?q= in the link, or after stop', () => {
    const low = fakeApp('low');
    stop = applyOffer(low.app, configureOffer(bootOpts(), env()));
    low.runSlow();
    expect(card()).toBeNull();
    stop();
    const linked = fakeApp();
    stop = applyOffer(linked.app, configureOffer(bootOpts(), env({ search: '?q=high' })));
    linked.runSlow();
    expect(card()).toBeNull();
    stop();
    const stopped = fakeApp();
    const off = applyOffer(stopped.app, configureOffer(bootOpts(), env()));
    off();
    expect(stopped.sinks).toHaveLength(0);
  });

  it('treats Low picked in Options as an answer: card gone, remembered for the next visit', () => {
    const f = fakeApp();
    const storage = memStore();
    stop = applyOffer(f.app, configureOffer(bootOpts(), env({ storage })));
    f.runSlow();
    expect(card()).not.toBeNull();
    f.raw.setQuality('low');
    expect(card()).toBeNull();
    expect(JSON.parse(storage.data.get(OFFER_STORAGE_KEY) ?? '{}').choice).toBe('low');
  });

  it('remembers nothing when only the size changes', () => {
    const f = fakeApp('low');
    const storage = memStore();
    stop = applyOffer(f.app, configureOffer(bootOpts(), env({ storage })));
    f.raw.resize();
    expect(storage.data.has(OFFER_STORAGE_KEY)).toBe(false);
  });

  it('keeps clicks and keys on the card away from the game', () => {
    const f = fakeApp();
    stop = applyOffer(f.app, configureOffer(bootOpts(), env()));
    f.runSlow();
    let leaked = 0;
    const count = (): void => void leaked++;
    window.addEventListener('keydown', count);
    window.addEventListener('pointerdown', count);
    const keep = button('keep');
    keep.dispatchEvent(new KeyboardEvent('keydown', { key: 'w', bubbles: true }));
    keep.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    window.removeEventListener('keydown', count);
    window.removeEventListener('pointerdown', count);
    expect(leaked).toBe(0);
  });

  it('triggers immediately on render.tier-heavy hero signal (~3s dynres floor), ignoring stale low-tier events and opted-out links (#4573)', () => {
    const f = fakeApp('high');
    const storage = memStore();
    stop = applyOffer(f.app, configureOffer(bootOpts(), env({ storage })));
    const sink = f.sinks[0] as Sink;

    // Stale low-tier heavy event while on high must NOT trigger the offer.
    sink.write(
      [
        {
          k: 'event',
          n: 'render.tier-heavy',
          th: 'render',
          t: 500,
          d: {
            tier: 'low',
            scale: 0.6,
            gpuMs: 11,
            statMs: 11,
            budgetMs: 8,
            usesGpuTime: true,
            streak: 2,
          },
        },
      ],
      {} as Parameters<Sink['write']>[1],
    );
    expect(card()).toBeNull();

    // Real hero dynres-floor heavy signal triggers immediately without waiting for 3 slow 5s windows.
    sink.write(
      [
        {
          k: 'event',
          n: 'render.tier-heavy',
          th: 'render',
          t: 3200,
          d: {
            tier: 'hero',
            scale: 0.75,
            gpuMs: 18.5,
            statMs: 18.5,
            budgetMs: 12,
            usesGpuTime: true,
            streak: 2,
          },
        },
      ],
      {} as Parameters<Sink['write']>[1],
    );
    expect(card()?.textContent).toContain(OFFER_TEXT.title);
    click('accept');
    expect(f.raw.quality).toBe('low');
    expect(card()).toBeNull();
    stop();

    // Respects ?q=high opt-out even on render.tier-heavy.
    const optedOut = fakeApp('high');
    stop = applyOffer(optedOut.app, configureOffer(bootOpts(), env({ search: '?q=high' })));
    expect(optedOut.sinks).toHaveLength(1);
    (optedOut.sinks[0] as Sink).write(
      [
        {
          k: 'event',
          n: 'render.tier-heavy',
          th: 'render',
          t: 3200,
          d: {
            tier: 'hero',
            scale: 0.75,
            gpuMs: 22,
            statMs: 22,
            budgetMs: 12,
            usesGpuTime: true,
            streak: 2,
          },
        },
      ],
      {} as Parameters<Sink['write']>[1],
    );
    expect(card()).toBeNull();
  });
});
