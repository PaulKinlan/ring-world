// Real Chromium: `arcward:postcard` capture event, real IndexedDB downscaled thumbnail storage,
// and Past days calendar detail display (#4978). Separate from ring-of-the-day.browser.test.ts.

import { ringOfTheDay } from '@arcward/address';
import type { RingOverrides, WorldAddress } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import type { App } from '../app.ts';
import { mountPostcardOverlay, type PostcardOverlayHandle } from '../postcard/overlay.ts';
import { attachRingOfTheDay, type RingOfTheDayController } from './boot.ts';
import {
  createDayPostcardsStore,
  type DayPostcardsStore,
  MAX_POSTCARDS_PER_DAY,
  MAX_THUMB_HEIGHT,
  MAX_THUMB_WIDTH,
} from './postcards.ts';

const DEC_14 = Date.parse('2026-12-14T12:00:00Z');
const ORIGINAL_URL = location.href;
const ORIGINAL_STATE: unknown = history.state;

function makePaintedCanvas(width: number, height: number, fill: string): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('missing 2d context');
  ctx.fillStyle = fill;
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = '#fef3c7';
  ctx.fillRect(Math.floor(width * 0.25), Math.floor(height * 0.25), 60, 30);
  return canvas;
}

function makeFakeApp(
  ring: string,
  overrides: RingOverrides = {},
): {
  app: App;
  setRing(name: string, overrides?: RingOverrides): void;
} {
  const state = {
    spec: ringSpecFromName(ring, overrides).spec,
    address: { ring, overrides, flags: ['ring-of-the-day', 'postcard'] } as WorldAddress,
  };
  const app = {
    get spec() {
      return state.spec;
    },
    get address() {
      return state.address;
    },
    flags: ['ring-of-the-day', 'postcard'],
    sim: { on: () => () => {} },
    onRingChange: () => () => {},
    exitPointerLock: () => {},
  } as unknown as App;
  return {
    app,
    setRing: (name, o = {}) => {
      state.spec = ringSpecFromName(name, o).spec;
      state.address = { ring: name, overrides: o, flags: ['ring-of-the-day', 'postcard'] };
    },
  };
}

function deleteIdb(name: string): Promise<void> {
  return new Promise((resolve) => {
    try {
      const req = indexedDB.deleteDatabase(name);
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
      req.onblocked = () => resolve();
    } catch {
      resolve();
    }
  });
}

function bitmapProvider(source: HTMLCanvasElement) {
  return async () => {
    const bitmap = await createImageBitmap(source);
    return {
      source: bitmap,
      width: bitmap.width,
      height: bitmap.height,
      via: 'provider' as const,
      release: () => bitmap.close(),
    };
  };
}

describe('daily ring postcards (Chromium)', () => {
  const handles: PostcardOverlayHandle[] = [];
  const controllers: RingOfTheDayController[] = [];
  const stores: DayPostcardsStore[] = [];
  const elements: HTMLElement[] = [];
  const dbs: string[] = [];

  afterEach(async () => {
    while (handles.length > 0) handles.pop()?.dispose();
    while (controllers.length > 0) controllers.pop()?.stop();
    while (stores.length > 0) stores.pop()?.dispose();
    while (elements.length > 0) elements.pop()?.remove();
    history.replaceState(ORIGINAL_STATE, '', ORIGINAL_URL);
    await page.viewport(1440, 900);
    while (dbs.length > 0) {
      const db = dbs.pop();
      if (db) await deleteIdb(db);
    }
  });

  it('announces successful captures on window as arcward:postcard without changing output', async () => {
    const source = makePaintedCanvas(320, 180, '#4f83c4');
    document.body.append(source);
    elements.push(source);

    const events: Array<{ blob: Blob; width: number; height: number; url: string }> = [];
    const onPostcard = (ev: Event) => {
      events.push(
        (ev as CustomEvent<{ blob: Blob; width: number; height: number; url: string }>).detail,
      );
    };
    window.addEventListener('arcward:postcard', onPostcard);

    const downloads: string[] = [];
    const copied: string[] = [];
    try {
      const today = ringOfTheDay('2026-12-14');
      const handle = mountPostcardOverlay({
        canvas: source,
        provider: bitmapProvider(source),
        readCaptionInput: () => ({
          address: {
            ring: today.ring,
            overrides: today.address.overrides,
            flags: ['ring-of-the-day', 'postcard'],
          },
          ringClass: today.kind,
          dayFraction: 0.5,
          origin: 'https://arcward.app',
        }),
        copyText: async (text) => {
          copied.push(text);
        },
        downloadBlob: (_blob, filename) => {
          downloads.push(filename);
        },
      });
      handles.push(handle);

      const res = await handle.capture();
      expect(res).not.toBeNull();
      expect(downloads).toHaveLength(1);
      expect(copied).toHaveLength(1);
      expect(events).toHaveLength(1);
      expect(events[0]?.blob).toBe(res?.blob);
      expect(events[0]?.width).toBe(320);
      expect(events[0]?.height).toBe(180);
      expect(events[0]?.url).toBe(res?.url);
    } finally {
      window.removeEventListener('arcward:postcard', onPostcard);
    }
  });

  it('keeps bounded downscaled thumbnails in IndexedDB per day and shows them in Past days', async () => {
    await page.viewport(1440, 900);
    const dbName = `arcward-day-postcards-test-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    dbs.push(dbName);

    const dec14 = ringOfTheDay('2026-12-14');
    const dec11 = ringOfTheDay('2026-12-11');
    const source = makePaintedCanvas(640, 360, '#b86e3b');
    document.body.append(source);
    elements.push(source);

    const store1 = createDayPostcardsStore({ dbName, now: () => DEC_14 });
    stores.push(store1);
    const fake = makeFakeApp(dec14.ring, dec14.address.overrides);
    const ctrl1 = attachRingOfTheDay(fake.app, {
      now: () => DEC_14,
      tickMs: 0,
      progressSource: null,
      postcardSource: store1,
      locale: 'en-GB',
      timeZone: 'UTC',
    });
    controllers.push(ctrl1);

    let activeDaily = dec14;
    const overlay = mountPostcardOverlay({
      canvas: source,
      provider: bitmapProvider(source),
      readCaptionInput: () => ({
        address: {
          ring: activeDaily.ring,
          overrides: activeDaily.address.overrides,
          flags: ['ring-of-the-day', 'postcard'],
        },
        ringClass: activeDaily.kind,
        dayFraction: 0.5,
        origin: 'https://arcward.app',
      }),
      copyText: async () => {},
      downloadBlob: () => {},
    });
    handles.push(overlay);

    // 1. Capture on today's ring (2026-12-14).
    await overlay.capture();
    await store1.flush();

    // 2. Capture 5 postcards on a past day link (2026-12-11) -> capped to 4 thumbnails.
    activeDaily = dec11;
    fake.setRing(dec11.ring, dec11.address.overrides);
    history.replaceState(null, '', `${location.pathname}?flags=ring-of-the-day#day=2026-12-11`);
    ctrl1.refresh();
    for (let i = 0; i < MAX_POSTCARDS_PER_DAY + 1; i++) {
      await overlay.capture();
    }
    await store1.flush();

    ctrl1.stop();
    store1.dispose();

    // 3. Reopen from a fresh controller + store instance to verify persistence across reloads.
    const store2 = createDayPostcardsStore({ dbName, now: () => DEC_14 });
    stores.push(store2);
    const fake2 = makeFakeApp(dec14.ring, dec14.address.overrides);
    history.replaceState(null, '', `${location.pathname}?flags=ring-of-the-day`);
    const ctrl2 = attachRingOfTheDay(fake2.app, {
      now: () => DEC_14,
      tickMs: 0,
      progressSource: null,
      postcardSource: store2,
      locale: 'en-GB',
      timeZone: 'UTC',
    });
    controllers.push(ctrl2);

    const dialog = ctrl2.openCalendar()?.element;
    expect(dialog).toBeDefined();
    if (!dialog) throw new Error('no calendar');

    await expect
      .poll(() => dialog.querySelectorAll('.aw-rotd-thumbs img').length, {
        timeout: 10_000,
        interval: 25,
      })
      .toBe(1);
    const todayImgs = Array.from(dialog.querySelectorAll<HTMLImageElement>('.aw-rotd-thumbs img'));
    expect(todayImgs[0]?.width).toBeLessThanOrEqual(MAX_THUMB_WIDTH);
    expect(todayImgs[0]?.height).toBeLessThanOrEqual(MAX_THUMB_HEIGHT);
    await expect
      .poll(() => todayImgs[0]?.complete && (todayImgs[0]?.naturalWidth ?? 0) > 0, {
        timeout: 10_000,
        interval: 25,
      })
      .toBe(true);
    // Still no link inside today's detail when already on today's ring.
    expect(dialog.querySelector('.aw-rotd-detail a')).toBeNull();

    // Selecting 2026-12-11 shows the 4 capped thumbnails alongside Go to this ring.
    const dec11Cell = dialog.querySelector<HTMLButtonElement>(
      '.aw-rotd-cell[data-date="2026-12-11"]',
    );
    dec11Cell?.click();
    expect(dialog.querySelectorAll('.aw-rotd-thumbs img')).toHaveLength(MAX_POSTCARDS_PER_DAY);
    expect(dialog.querySelector('.aw-rotd-detail a')?.textContent).toBe('Go to this ring');

    // Also verifies phone viewport has zero horizontal overflow with 4 thumbnails.
    await page.viewport(390, 844);
    expect(dialog.scrollWidth).toBeLessThanOrEqual(dialog.clientWidth);

    // Capture a second postcard while today's detail is open and verify live update.
    // Wait for thumbnail downscaling + IndexedDB write persistence to flush before polling the
    // follow-up `loadPostcards()` -> `calendar.updatePostcards()` refresh so heavy parallel runs
    // never race Vitest's default 1 s poll timeout (#5044).
    activeDaily = dec14;
    dialog.querySelector<HTMLButtonElement>('.aw-rotd-cell[data-date="2026-12-14"]')?.click();
    await overlay.capture();
    await store2.flush();
    await expect
      .poll(() => dialog.querySelectorAll('.aw-rotd-thumbs img').length, {
        timeout: 10_000,
        interval: 25,
      })
      .toBe(2);

    ctrl2.stop();
    store2.dispose();
  });
});
