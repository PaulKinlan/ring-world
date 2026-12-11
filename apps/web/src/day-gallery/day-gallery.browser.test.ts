// Real Chromium tests for the Ring of the Day shared atlas view & gallery (`web-day-gallery`, #4923):
//   1. Unreachable server hides the "found so far" arch overlay & atlas strip cleanly.
//   2. Live day shows lit sectors on the atlas strip & arch canvas, gallery counts & postcards,
//      zero player names, zero voting controls, and "Offer this postcard to today's gallery" flow.
//   3. Frozen past day shows archive badge, generator-shift note, postcards, counts, and link to walk the ring.
//   4. Clean View hides overlays and `stop()` leaves zero DOM nodes or stylesheets behind.
import { encodeSector, ringOfTheDay } from '@arcward/address';
import type { AtlasSnapshot, RingOverrides } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import type { App } from '../app.ts';
import { POSTCARD_CAPTURED_EVENT } from '../postcard/overlay.ts';
import { attachDayGallery, type DayGalleryController } from './boot.ts';
import { DAY_GALLERY_STYLE_ID } from './style.ts';

const LIVE_DATE = '2026-12-14';
const FROZEN_DATE = '2026-12-11';
const LIVE_NOW = Date.parse('2026-12-14T15:00:00Z');
const ORIGINAL_URL = location.href;
const ORIGINAL_STATE: unknown = history.state;

function makeSamplePngDataBlob(): Promise<Blob> {
  const c = document.createElement('canvas');
  c.width = 240;
  c.height = 135;
  const ctx = c.getContext('2d');
  if (ctx) {
    const grad = ctx.createLinearGradient(0, 0, 240, 135);
    grad.addColorStop(0, '#0f172a');
    grad.addColorStop(0.5, '#1e3a5f');
    grad.addColorStop(1, '#d97706');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 240, 135);
  }
  return new Promise((resolve, reject) => {
    c.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('toBlob failed'))), 'image/png');
  });
}

function makeFakeApp(ring: string, overrides: RingOverrides = {}) {
  const listeners = new Set<(m: { snapshot: AtlasSnapshot }) => void>();
  const state = {
    spec: ringSpecFromName(ring, overrides).spec,
    address: { ring, overrides, flags: ['ring-of-the-day'] },
  };
  const app = {
    get spec() {
      return state.spec;
    },
    get address() {
      return state.address;
    },
    flags: ['ring-of-the-day'],
    sim: {
      on: (_type: string, fn: (m: { snapshot: AtlasSnapshot }) => void) => {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
    },
    readLiveView: () => ({
      tick: 10,
      pos: { ts0: 0, s: 0, u: 0, h: 12 },
      look: [0, Math.PI / 2 - 0.12] as const,
    }),
    onRingChange: () => () => {},
    exitPointerLock: () => {},
  } as unknown as App;
  return {
    app,
    emitAtlas: (snapshot: AtlasSnapshot) => {
      for (const fn of listeners) fn({ snapshot });
    },
  };
}

let ctrl: DayGalleryController | undefined;
let hostCanvas: HTMLCanvasElement | undefined;
let fakeAtlasPanel: HTMLElement | undefined;

afterEach(() => {
  ctrl?.stop();
  ctrl = undefined;
  hostCanvas?.remove();
  hostCanvas = undefined;
  fakeAtlasPanel?.remove();
  fakeAtlasPanel = undefined;
  document.documentElement.classList.remove('aw-clean');
  history.replaceState(ORIGINAL_STATE, '', ORIGINAL_URL);
});

function mountStage() {
  hostCanvas = document.createElement('canvas');
  hostCanvas.id = 'game';
  hostCanvas.width = 1280;
  hostCanvas.height = 720;
  hostCanvas.style.cssText = 'position:fixed;inset:0;width:1280px;height:720px;';
  document.body.append(hostCanvas);

  fakeAtlasPanel = document.createElement('section');
  fakeAtlasPanel.className = 'aw-panel aw-p-atlas aw-atlas-open';
  const sheet = document.createElement('div');
  sheet.className = 'aw-atlas-sheet';
  fakeAtlasPanel.append(sheet);
  document.body.append(fakeAtlasPanel);
}

describe('web-day-gallery (Chromium, #4923)', () => {
  it('hides both the arch overlay and atlas found-so-far strip when the server is unreachable', async () => {
    await page.viewport(1280, 720);
    mountStage();
    const today = ringOfTheDay(LIVE_DATE);
    history.replaceState(
      null,
      '',
      `/r/${today.ring}?class=tuned&flags=ring-of-the-day#day=${LIVE_DATE}`,
    );

    const offlineFetch = (async () => {
      throw new TypeError('NetworkError');
    }) as unknown as typeof fetch;

    ctrl = attachDayGallery(makeFakeApp(today.ring, today.address.overrides).app, {
      now: () => LIVE_NOW,
      pollMs: 0,
      fetchFn: offlineFetch,
      hostCanvas,
    });

    await ctrl.refresh();

    const archCanvas = document.querySelector<HTMLCanvasElement>('canvas.aw-dg-arch');
    expect(archCanvas?.hidden).toBe(true);
    const atlasStrip = document.querySelector<HTMLElement>('.aw-dg-atlas-strip');
    expect(atlasStrip?.hidden).toBe(true);

    // Gallery modal still opens cleanly with ring name and no broken error crash
    const gal = await ctrl.openGallery(LIVE_DATE);
    expect(gal?.element.isConnected).toBe(true);
    expect(gal?.element.querySelector('.aw-dg-found-section')?.hasAttribute('hidden')).toBe(true);
    gal?.close();
  });

  it('shows live found-so-far layer without player names and lets players offer a captured postcard', async () => {
    await page.viewport(1280, 720);
    mountStage();
    const today = ringOfTheDay(LIVE_DATE);
    history.replaceState(
      null,
      '',
      `/r/${today.ring}?class=tuned&flags=ring-of-the-day#day=${LIVE_DATE}`,
    );

    const card1 = '1'.repeat(64);
    const card2 = '2'.repeat(64);
    const pngBlob = await makeSamplePngDataBlob();
    const offeredCards: Array<{
      id: string;
      url: string;
      width: number;
      height: number;
      offeredAt: number;
    }> = [
      {
        id: card1,
        url: `/day/${LIVE_DATE}/postcard/${card1}`,
        width: 240,
        height: 135,
        offeredAt: LIVE_NOW - 600_000,
      },
    ];
    let offerPosts = 0;

    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === `/day/${LIVE_DATE}/atlas`) {
        return new Response(
          JSON.stringify({
            version: 1,
            date: LIVE_DATE,
            ring: {
              name: today.ring,
              kind: today.kind,
              ringKey: 'v1:tuned:live',
              address: `/r/${today.ring}?class=tuned`,
            },
            frozen: false,
            frozenAt: null,
            surveyors: 37,
            sectorsFound: 3,
            featuresFound: 11,
            playerName: 'SECRET_ROOT_PLAYER',
            sectors: [
              {
                sectorId: '0/0',
                sectorWord: encodeSector(0, 0),
                surveyors: 22,
                featuresFound: 5,
                author: 'SECRET_A',
              },
              { sectorId: '3/0', sectorWord: encodeSector(3, 0), surveyors: 11, featuresFound: 4 },
              { sectorId: '8/0', sectorWord: encodeSector(8, 0), surveyors: 4, featuresFound: 2 },
            ],
            features: [{ featureKey: '0/0/1', sectorId: '0/0', featureId: 1, surveyors: 19 }],
            postcards: offeredCards.map((c) => ({
              ...c,
              contentType: 'image/png',
              byteLength: pngBlob.size,
              sectorId: '0/0',
              playerName: 'SECRET_PHOTOGRAPHER',
            })),
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.startsWith(`/day/${LIVE_DATE}/postcard`) && init?.method === 'POST') {
        offerPosts += 1;
        const added = {
          id: card2,
          url: `/day/${LIVE_DATE}/postcard/${card2}`,
          contentType: 'image/png',
          byteLength: pngBlob.size,
          width: 240,
          height: 135,
          sectorId: '0/0',
          offeredAt: LIVE_NOW,
        };
        offeredCards.push(added);
        return new Response(JSON.stringify({ ok: true, duplicate: false, postcard: added }), {
          status: 201,
        });
      }
      return new Response(pngBlob, { status: 200, headers: { 'Content-Type': 'image/png' } });
    }) as unknown as typeof fetch;

    ctrl = attachDayGallery(makeFakeApp(today.ring, today.address.overrides).app, {
      now: () => LIVE_NOW,
      pollMs: 0,
      fetchFn: mockFetch,
      hostCanvas,
    });

    await ctrl.refresh();

    // Arch layer & atlas found-so-far strip are visible with lit sectors
    const archCanvas = document.querySelector<HTMLCanvasElement>('canvas.aw-dg-arch');
    expect(archCanvas?.hidden).toBe(false);
    const atlasStrip = document.querySelector<HTMLElement>('.aw-dg-atlas-strip');
    expect(atlasStrip?.hidden).toBe(false);
    expect(atlasStrip?.textContent).toContain('37 explorers');
    expect(atlasStrip?.textContent).not.toContain('SECRET_');

    // Capture a postcard -> "Offer this postcard to today's gallery" button appears
    window.dispatchEvent(
      new CustomEvent(POSTCARD_CAPTURED_EVENT, {
        detail: {
          blob: pngBlob,
          width: 240,
          height: 135,
          url: `https://arcward.app/r/${today.ring}?class=tuned#day=${LIVE_DATE}`,
        },
      }),
    );

    const offerBtn = document.querySelector<HTMLButtonElement>('.aw-dg-offer-btn');
    expect(offerBtn).not.toBeNull();
    expect(offerBtn?.hidden).toBe(false);
    expect(offerBtn?.textContent).toContain("Offer this postcard to today's gallery");

    offerBtn?.click();
    await vi.waitFor(() => {
      expect(offerPosts).toBe(1);
    });
    await vi.waitFor(() => {
      expect(document.querySelector('.aw-dg-offer-status')?.textContent).toContain('Added');
    });

    // Open gallery dialog -> shows live badge, counts, 2 postcards, zero player names, zero voting controls
    const gal = await ctrl.openGallery(LIVE_DATE);
    expect(gal).toBeDefined();
    const dlgText = gal?.element.textContent ?? '';
    expect(dlgText).toContain('Live today');
    expect(dlgText).toContain('37 explorers');
    expect(dlgText).not.toContain('SECRET_');
    expect(gal?.element.querySelectorAll('.aw-dg-card-img')).toHaveLength(2);
    // Out of scope: zero voting/ranking controls
    expect(gal?.element.querySelectorAll('[data-vote], .aw-dg-vote')).toHaveLength(0);
    gal?.close();

    // Clean View hides arch overlay
    document.documentElement.classList.add('aw-clean');
    expect(getComputedStyle(archCanvas as Element).display).toBe('none');
  });

  it('renders a frozen past day gallery with archive badge, counts, postcards, walk link, and zero offer button', async () => {
    await page.viewport(1280, 720);
    mountStage();
    const past = ringOfTheDay(FROZEN_DATE);
    const today = ringOfTheDay(LIVE_DATE);
    history.replaceState(
      null,
      '',
      `/r/${today.ring}?class=tuned&flags=ring-of-the-day#day=${LIVE_DATE}`,
    );

    const cardA = 'a'.repeat(64);
    const pngBlob = await makeSamplePngDataBlob();
    const mockFetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === `/day/${FROZEN_DATE}/atlas`) {
        return new Response(
          JSON.stringify({
            version: 1,
            date: FROZEN_DATE,
            ring: {
              name: past.ring,
              kind: past.kind,
              ringKey: 'v1:small:frozen',
              address: `/r/${past.ring}?class=small`,
            },
            frozen: true,
            frozenAt: Date.parse('2026-12-12T00:00:01Z'),
            surveyors: 128,
            sectorsFound: 14,
            featuresFound: 41,
            sectors: [
              { sectorId: '0/0', sectorWord: encodeSector(0, 0), surveyors: 64, featuresFound: 9 },
              { sectorId: '1/0', sectorWord: encodeSector(1, 0), surveyors: 32, featuresFound: 7 },
            ],
            features: [{ featureKey: '0/0/1', sectorId: '0/0', featureId: 1, surveyors: 50 }],
            postcards: [
              {
                id: cardA,
                url: `/day/${FROZEN_DATE}/postcard/${cardA}`,
                contentType: 'image/png',
                byteLength: pngBlob.size,
                width: 240,
                height: 135,
                sectorId: '0/0',
                offeredAt: Date.parse('2026-12-11T19:00:00Z'),
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ ok: false }), { status: 503 });
    }) as unknown as typeof fetch;

    ctrl = attachDayGallery(makeFakeApp(today.ring, today.address.overrides).app, {
      now: () => LIVE_NOW,
      pollMs: 0,
      fetchFn: mockFetch,
      hostCanvas,
    });

    const gal = await ctrl.openGallery(FROZEN_DATE);
    expect(gal).toBeDefined();
    const dlg = gal?.element;
    expect(dlg?.textContent).toContain('Frozen archive');
    expect(dlg?.textContent).toContain('128 explorers');
    expect(dlg?.textContent).toContain('14 sectors');
    expect(dlg?.textContent).toContain('41 finds');
    expect(dlg?.querySelectorAll('.aw-dg-card-img')).toHaveLength(1);
    const walkLink = dlg?.querySelector<HTMLAnchorElement>('a.aw-dg-walk-link');
    expect(walkLink?.getAttribute('href')).toBe(`/day/${FROZEN_DATE}?flags=ring-of-the-day`);
    // Past frozen day never offers a postcard-offer button
    expect(dlg?.querySelector('.aw-dg-offer-btn')).toBeNull();

    gal?.close();
    ctrl.stop();
    ctrl = undefined;
    expect(document.getElementById(DAY_GALLERY_STYLE_ID)).toBeNull();
    expect(document.querySelector('canvas.aw-dg-arch')).toBeNull();
  });
});
