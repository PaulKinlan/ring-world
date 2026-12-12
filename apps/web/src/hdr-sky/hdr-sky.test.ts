import type { MainToRender, Quality, QualityPreset } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { attachHdrSky, hdrSkyOf } from './boot.ts';
import { DYNAMIC_RANGE_QUERY, watchDynamicRange } from './detect.ts';
import { hdrSkyStatusText } from './options-row.ts';
import {
  clampStrength,
  DEFAULT_HDR_SKY_SETTINGS,
  HDR_SKY_STORAGE_KEY,
  hdrRequestFor,
  loadHdrSkySettings,
  normalizeHdrSkySettings,
  saveHdrSkySettings,
} from './settings.ts';

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => {
      data.set(k, v);
    },
  };
}

function fakeScreen(matches: boolean) {
  const listeners = new Set<() => void>();
  const query = {
    matches,
    addEventListener: (_: string, fn: () => void) => listeners.add(fn),
    removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
  };
  return {
    asked: [] as string[],
    listeners,
    matchMedia(q: string) {
      this.asked.push(q);
      return query as unknown as MediaQueryList;
    },
    change(next: boolean) {
      query.matches = next;
      for (const fn of [...listeners]) fn();
    },
  };
}

function fakeApp(quality: Quality = 'high', preset: QualityPreset | undefined = 'high') {
  const sent: MainToRender[] = [];
  const listeners = new Set<() => void>();
  const app = {
    quality,
    qualityPreset: preset,
    render: { send: (m: MainToRender) => sent.push(m) },
    onQualityChange(fn: () => void) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
  return {
    app: app as unknown as Parameters<typeof attachHdrSky>[0],
    sent,
    listeners,
    setQuality(q: Quality, p: QualityPreset) {
      app.quality = q;
      app.qualityPreset = p;
      for (const fn of [...listeners]) fn();
    },
  };
}

const last = (sent: MainToRender[]) => sent.at(-1) as Extract<MainToRender, { type: 'setQuality' }>;

describe('HDR sky settings', () => {
  it('round-trips through storage', () => {
    const storage = memoryStorage();
    expect(loadHdrSkySettings(storage)).toEqual(DEFAULT_HDR_SKY_SETTINGS);
    expect(saveHdrSkySettings(storage, { mode: 'off', strength: 3.2 })).toBe(true);
    expect(loadHdrSkySettings(storage)).toEqual({ mode: 'off', strength: 3.2 });
    expect(storage.data.has(HDR_SKY_STORAGE_KEY)).toBe(true);
  });

  it('turns anything damaged into a valid setting', () => {
    expect(normalizeHdrSkySettings(null)).toEqual(DEFAULT_HDR_SKY_SETTINGS);
    expect(normalizeHdrSkySettings({ mode: 'on', strength: 99 })).toEqual({
      mode: 'auto',
      strength: 4,
    });
    expect(normalizeHdrSkySettings({ strength: -3 }).strength).toBe(1);
    expect(normalizeHdrSkySettings({ strength: 'bright' }).strength).toBe(2.5);
    expect(clampStrength(2.44)).toBe(2.4);
    expect(loadHdrSkySettings(memoryStorage({ [HDR_SKY_STORAGE_KEY]: '{not json' }))).toEqual(
      DEFAULT_HDR_SKY_SETTINGS,
    );
    expect(loadHdrSkySettings(null)).toEqual(DEFAULT_HDR_SKY_SETTINGS);
    expect(saveHdrSkySettings(null, DEFAULT_HDR_SKY_SETTINGS)).toBe(false);
  });
});

describe('what the page asks the renderer for', () => {
  const auto = DEFAULT_HDR_SKY_SETTINGS;
  const standard = { outputRange: 'standard', hdrHeadroom: 1 };

  it('asks for extended at the chosen strength on an HDR screen', () => {
    expect(hdrRequestFor({ settings: auto, screenIsHdr: true, quality: 'high' })).toEqual({
      outputRange: 'extended',
      hdrHeadroom: 2.5,
    });
    expect(
      hdrRequestFor({
        settings: { mode: 'auto', strength: 4 },
        screenIsHdr: true,
        quality: 'high',
        preset: 'medium',
      }),
    ).toEqual({ outputRange: 'extended', hdrHeadroom: 4 });
  });

  it('Off wins over Auto and an HDR screen', () => {
    expect(
      hdrRequestFor({ settings: { mode: 'off', strength: 4 }, screenIsHdr: true, quality: 'high' }),
    ).toEqual(standard);
  });

  it('is standard on a standard screen', () => {
    expect(hdrRequestFor({ settings: auto, screenIsHdr: false, quality: 'high' })).toEqual(
      standard,
    );
  });

  it('Low quality is always standard', () => {
    expect(hdrRequestFor({ settings: auto, screenIsHdr: true, quality: 'low' })).toEqual(standard);
    expect(
      hdrRequestFor({ settings: auto, screenIsHdr: true, quality: 'low', preset: 'low' }),
    ).toEqual(standard);
  });

  it('is standard at strength 1 and while something holds the canvas', () => {
    expect(
      hdrRequestFor({
        settings: { mode: 'auto', strength: 1 },
        screenIsHdr: true,
        quality: 'high',
      }),
    ).toEqual(standard);
    expect(
      hdrRequestFor({ settings: auto, screenIsHdr: true, quality: 'high', held: true }),
    ).toEqual(standard);
  });
});

describe('watchDynamicRange', () => {
  it('reports now, reports changes, and stops', () => {
    const screen = fakeScreen(false);
    const seen: boolean[] = [];
    const stop = watchDynamicRange((v) => seen.push(v), screen);
    expect(screen.asked).toEqual([DYNAMIC_RANGE_QUERY]);
    screen.change(true);
    screen.change(false);
    stop();
    screen.change(true);
    expect(seen).toEqual([false, true, false]);
    expect(screen.listeners.size).toBe(0);
  });

  it('treats a browser without the query as a standard screen', () => {
    const seen: boolean[] = [];
    watchDynamicRange((v) => seen.push(v), null);
    watchDynamicRange((v) => seen.push(v), {
      matchMedia: () => {
        throw new Error('no');
      },
    });
    expect(seen).toEqual([false, false]);
  });
});

describe('attachHdrSky', () => {
  it('sends the range on start, on a screen change and after every quality change', () => {
    const { app, sent, setQuality } = fakeApp();
    const screen = fakeScreen(true);
    const h = attachHdrSky(app, { win: screen, doc: null, storage: memoryStorage() });
    expect(hdrSkyOf(app)).toBe(h);
    expect(last(sent)).toMatchObject({
      v: 1,
      type: 'setQuality',
      quality: 'high',
      preset: 'high',
      outputRange: 'extended',
      hdrHeadroom: 2.5,
    });

    setQuality('low', 'low');
    expect(last(sent)).toMatchObject({ quality: 'low', outputRange: 'standard', hdrHeadroom: 1 });
    setQuality('high', 'ultra');
    expect(last(sent)).toMatchObject({ preset: 'ultra', outputRange: 'extended' });

    screen.change(false);
    expect(last(sent).outputRange).toBe('standard');
    expect(h.screenIsHdr).toBe(false);
  });

  it('stores what the player chooses and applies it at once', () => {
    const { app, sent } = fakeApp();
    const storage = memoryStorage();
    const h = attachHdrSky(app, { win: fakeScreen(true), doc: null, storage });
    h.set({ strength: 3.5 });
    expect(last(sent).hdrHeadroom).toBe(3.5);
    h.set({ mode: 'off' });
    expect(last(sent).outputRange).toBe('standard');
    expect(loadHdrSkySettings(storage)).toEqual({ mode: 'off', strength: 3.5 });

    // The next visit starts from the stored choice.
    const again = fakeApp();
    attachHdrSky(again.app, { win: fakeScreen(true), doc: null, storage });
    expect(last(again.sent).outputRange).toBe('standard');
  });

  it('holds the standard picture for canvas recorders, and counts holds', () => {
    const { app, sent } = fakeApp();
    const h = attachHdrSky(app, { win: fakeScreen(true), doc: null, storage: memoryStorage() });
    const a = h.holdStandard();
    const b = h.holdStandard();
    expect(last(sent).outputRange).toBe('standard');
    a();
    a();
    expect(last(sent).outputRange).toBe('standard');
    b();
    expect(last(sent).outputRange).toBe('extended');
  });

  it('goes back to standard and lets go of everything on stop', () => {
    const { app, sent, listeners } = fakeApp();
    const screen = fakeScreen(true);
    const storage = memoryStorage();
    const h = attachHdrSky(app, { win: screen, doc: null, storage });
    h.stop();
    expect(last(sent)).toMatchObject({ outputRange: 'standard', hdrHeadroom: 1 });
    expect(listeners.size).toBe(0);
    expect(screen.listeners.size).toBe(0);
    expect(hdrSkyOf(app)).toBeUndefined();
    const count = sent.length;
    screen.change(false);
    h.set({ strength: 4 });
    expect(sent.length).toBe(count);
    // Stopping is not the player choosing Off.
    expect(loadHdrSkySettings(storage).mode).toBe('auto');
  });
});

describe('the status line in Options', () => {
  const base = {
    settings: DEFAULT_HDR_SKY_SETTINGS,
    screenIsHdr: true,
    active: true,
    qualityAllows: true,
  };
  it('says why in each case', () => {
    expect(hdrSkyStatusText(base)).toMatch(/^On\./);
    expect(hdrSkyStatusText({ ...base, settings: { mode: 'off', strength: 2.5 } })).toMatch(/^Off/);
    expect(hdrSkyStatusText({ ...base, screenIsHdr: false, active: false })).toMatch(
      /not showing HDR/,
    );
    expect(hdrSkyStatusText({ ...base, qualityAllows: false, active: false })).toMatch(
      /Low quality/,
    );
  });
});
