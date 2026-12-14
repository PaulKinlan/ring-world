import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import type { App } from '../app.ts';
import { drawVistaStamp } from '../vista-hunts/stamp.ts';
import { timeForT } from '../world.ts';
import {
  attachPhotoMode,
  PHOTO_BEFORE_COMPOSE_EVENT,
  PHOTO_SAVED_EVENT,
  type PhotoBeforeComposeDetail,
  type PhotoSavedDetail,
} from './boot.ts';
import { PHOTO_MODE_STYLE_ID } from './ui.ts';
import { canonicalViewpointRingKey, viewpointsStorageKey } from './viewpoints-store.ts';

function rectsOverlap(a: DOMRect, b: DOMRect, tol = 0.5): boolean {
  return (
    a.left < b.right - tol &&
    a.right > b.left + tol &&
    a.top < b.bottom - tol &&
    a.bottom > b.top + tol
  );
}

function makeFakeApp(generator: string, ends: 'rim' | 'caps', posS = 5_500): App {
  const { spec } = ringSpecFromName('amber-reach', {
    ringClass: 'small',
    generator,
    ends,
  });
  const pos = { ts0: 0, s: posS, u: 0, h: 12 };
  return {
    spec,
    address: { ring: 'amber-reach', overrides: {}, flags: ['photo-mode'], t: 0.42 },
    flags: ['photo-mode'],
    sim: { send: () => {}, on: () => () => {} },
    readLiveView: () => ({ tick: 1, pos, look: [0, 0] as const }),
    readCurrentView: () => ({
      pos,
      look: [0, 0] as const,
      timeS: timeForT(spec, pos, 0.42),
      mode: 'fly' as const,
    }),
    onRingChange: () => () => {},
  } as unknown as App;
}

describe('photo-mode real Chromium layout, Clean View, Option B & mobile clamp', () => {
  it('clears wide desktop Share/Help/Options/Compass/Captions with 0 px overlap, clamps on 390x844 mobile, respects Clean View, and tears down cleanly', async () => {
    await page.viewport(1440, 900);

    // Mount realistic desktop chrome fixtures (wide 340px Share, Help, Options, Compass, Audio Captions).
    const fixture = document.createElement('div');
    fixture.className = 'aw-ui';
    const shareEl = document.createElement('div');
    shareEl.className = 'aw-panel aw-p-share';
    shareEl.style.cssText = 'position:fixed;top:12px;right:12px;width:340px;height:38px;';
    const helpEl = document.createElement('div');
    helpEl.className = 'aw-panel aw-p-help';
    helpEl.style.cssText = 'position:fixed;top:58px;right:12px;width:82px;height:36px;';
    const optEl = document.createElement('div');
    optEl.className = 'aw-panel aw-p-options';
    optEl.style.cssText = 'position:fixed;top:102px;right:12px;width:96px;height:36px;';
    const compassEl = document.createElement('div');
    compassEl.className = 'aw-panel aw-p-compass';
    compassEl.style.cssText =
      'position:fixed;top:12px;left:50%;transform:translateX(-50%);width:260px;height:40px;';
    const captionsEl = document.createElement('div');
    captionsEl.className = 'aw-panel aw-p-audio-captions';
    captionsEl.style.cssText =
      'position:fixed;bottom:16px;left:50%;transform:translateX(-50%);width:280px;height:44px;';
    const capPill = document.createElement('div');
    capPill.className = 'aw-cap-pill';
    capPill.textContent = 'Wind across grass';
    captionsEl.append(capPill);
    fixture.append(shareEl, helpEl, optEl, compassEl, captionsEl);
    document.body.append(fixture);

    // Defaulted oneill-banded-v1 (omitted bands -> 3L+3W Option B) positioned inside a skylight bay.
    const app = makeFakeApp('oneill-banded-v1', 'caps', 5_500);
    const ctrl = attachPhotoMode(app, { doc: document, win: window, mountUi: true });

    try {
      expect(document.getElementById(PHOTO_MODE_STYLE_ID)).toBeTruthy();

      // Open with hideHud=false so all HUD fixtures remain visible for overlap verification.
      ctrl.setHideHud(false);
      ctrl.setActive(true);

      const overlay = document.querySelector<HTMLElement>('.aw-photo-overlay');
      const drawer = document.querySelector<HTMLElement>('.aw-photo-drawer');
      const biomeBox = document.querySelector<HTMLElement>('[data-photo-biome="1"]');
      const bestLightBtn = document.querySelector<HTMLButtonElement>('[data-photo-best-light="1"]');
      expect(overlay).toBeTruthy();
      expect(drawer).toBeTruthy();
      expect(biomeBox).toBeTruthy();
      expect(bestLightBtn).toBeTruthy();
      if (!overlay || !drawer || !biomeBox || !bestLightBtn) return;

      expect(drawer.hidden).toBe(false);
      expect(biomeBox.hidden).toBe(false);
      expect(biomeBox.textContent).toContain('O’Neill Banded 3L+3W');
      expect(biomeBox.textContent).toContain('skylight bay');

      // Best Light click snaps to curated solar fraction & cinema-239 guide.
      bestLightBtn.click();
      expect(ctrl.state.dayFraction).toBeCloseTo(0.32, 4);
      expect(ctrl.state.guide).toBe('cinema-239');

      // 0 px overlap against wide Share, Help, Options, Compass, and active Audio Captions at 1440x900.
      const dr = drawer.getBoundingClientRect();
      expect(dr.left).toBeGreaterThanOrEqual(8);
      expect(dr.right).toBeLessThanOrEqual(1432);
      expect(dr.top).toBeGreaterThanOrEqual(8);
      expect(dr.bottom).toBeLessThanOrEqual(892);
      for (const other of [shareEl, helpEl, optEl, compassEl, captionsEl]) {
        expect(rectsOverlap(dr, other.getBoundingClientRect())).toBe(false);
      }

      // Clean View hides Photo Mode overlay when user enables html.aw-clean, body.aw-clean, or .aw-ui.aw-clean
      // (while hideHud=false), yet stays visible when Photo Mode itself sets hideHud=true.
      document.documentElement.classList.add('aw-clean');
      expect(getComputedStyle(overlay).display).toBe('none');
      document.documentElement.classList.remove('aw-clean');

      document.body.classList.add('aw-clean');
      expect(getComputedStyle(overlay).display).toBe('none');
      document.body.classList.remove('aw-clean');

      fixture.classList.add('aw-clean');
      expect(getComputedStyle(overlay).display).toBe('none');
      fixture.classList.remove('aw-clean');

      ctrl.setHideHud(true);
      expect(document.documentElement.classList.contains('aw-photo-hide-hud')).toBe(true);
      expect(getComputedStyle(overlay).display).not.toBe('none');

      // Mobile 390x844 portrait clamp: even with active bare-/ audio-captions + toast, drawer yields upward
      // with 0 px overlap, >= 36 px tap targets, and 0 px horizontal overflow.
      await page.viewport(390, 844);
      ctrl.setHideHud(false);
      captionsEl.hidden = false;
      const toastEl = document.createElement('div');
      toastEl.className = 'aw-toast aw-show';
      toastEl.style.cssText =
        'position:fixed;bottom:68px;left:50%;transform:translateX(-50%);width:220px;height:36px;';
      document.body.append(toastEl);
      const mobileYieldDr = drawer.getBoundingClientRect();
      expect(mobileYieldDr.left).toBeGreaterThanOrEqual(8);
      expect(mobileYieldDr.right).toBeLessThanOrEqual(382);
      expect(mobileYieldDr.top).toBeGreaterThanOrEqual(8);
      expect(mobileYieldDr.bottom).toBeLessThanOrEqual(844 - 150);
      expect(rectsOverlap(mobileYieldDr, captionsEl.getBoundingClientRect())).toBe(false);
      expect(rectsOverlap(mobileYieldDr, toastEl.getBoundingClientRect())).toBe(false);
      expect(drawer.scrollWidth).toBeLessThanOrEqual(drawer.clientWidth + 1);
      expect(bestLightBtn.getBoundingClientRect().height).toBeGreaterThanOrEqual(36);
      toastEl.remove();

      captionsEl.hidden = true;
      const mobileDr = drawer.getBoundingClientRect();
      expect(mobileDr.left).toBeGreaterThanOrEqual(8);
      expect(mobileDr.right).toBeLessThanOrEqual(382);
      expect(mobileDr.top).toBeGreaterThanOrEqual(8);
      expect(mobileDr.bottom).toBeLessThanOrEqual(840);

      // Escape closes Photo Mode cleanly; Shift+P ignored when IME keyCode 229.
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', bubbles: true }));
      expect(ctrl.state.active).toBe(false);
      expect(drawer.hidden).toBe(true);
      const imeEv = new KeyboardEvent('keydown', {
        code: 'KeyP',
        shiftKey: true,
        bubbles: true,
      });
      Object.defineProperty(imeEv, 'keyCode', { value: 229 });
      window.dispatchEvent(imeEv);
      expect(ctrl.state.active).toBe(false);
    } finally {
      ctrl.stop();
      fixture.remove();
      document.documentElement.classList.remove('aw-clean', 'aw-photo-hide-hud');
      document.body.classList.remove('aw-clean');
    }

    expect(document.getElementById(PHOTO_MODE_STYLE_ID)).toBeNull();
  });

  it('paints before-compose decorators (vista stamp) onto the composed PNG before the caption band and fires photo-saved (#5019)', async () => {
    const srcCanvas = document.createElement('canvas');
    srcCanvas.width = 640;
    srcCanvas.height = 360;
    const srcCtx = srcCanvas.getContext('2d') as CanvasRenderingContext2D;
    srcCtx.fillStyle = '#204060';
    srcCtx.fillRect(0, 0, 640, 360);

    const app = makeFakeApp('ring-v1', 'rim', 500);
    let capturedBlob: Blob | null = null;
    const origCreateObjectUrl = URL.createObjectURL.bind(URL);
    const createUrlSpy = (obj: Blob | MediaSource): string => {
      if (obj instanceof Blob) capturedBlob = obj;
      return origCreateObjectUrl(obj);
    };
    URL.createObjectURL = createUrlSpy;

    const savedEvents: PhotoSavedDetail[] = [];
    const onBefore = (ev: Event) => {
      const detail = (ev as CustomEvent<PhotoBeforeComposeDetail>).detail;
      detail.decorators.push((ctx2d, width, height) => {
        drawVistaStamp(ctx2d, width, height, {
          date: '2026-12-11',
          province: 'Blue shelf',
        });
      });
      detail.filename = 'arcward-vista-amber-reach-2026-12-11.png';
    };
    const onSaved = (ev: Event) => {
      savedEvents.push((ev as CustomEvent<PhotoSavedDetail>).detail);
    };
    document.addEventListener(PHOTO_BEFORE_COMPOSE_EVENT, onBefore);
    document.addEventListener(PHOTO_SAVED_EVENT, onSaved);

    const ctrl = attachPhotoMode(app, {
      doc: document,
      win: window,
      mountUi: false,
      capture: {
        requestRaw: async () => {
          throw new Error('unused');
        },
        provider: async () => ({
          source: srcCanvas,
          width: 640,
          height: 360,
          via: 'provider',
          nativeScale: 1,
          release() {},
        }),
        dispose() {},
      },
    });

    try {
      expect(await ctrl.exportPostcard()).toBe(true);
      expect(savedEvents).toHaveLength(1);
      expect(savedEvents[0]?.filename).toBe('arcward-vista-amber-reach-2026-12-11.png');
      expect(savedEvents[0]?.bytes).toBeGreaterThan(500);
      expect(capturedBlob).toBeInstanceOf(Blob);
      if (!capturedBlob) return;

      const bitmap = await createImageBitmap(capturedBlob);
      const outCanvas = document.createElement('canvas');
      outCanvas.width = bitmap.width;
      outCanvas.height = bitmap.height;
      try {
        const outCtx = outCanvas.getContext('2d') as CanvasRenderingContext2D;
        outCtx.drawImage(bitmap, 0, 0);
        const changed = (x: number, y: number, w: number, h: number): number => {
          const px = outCtx.getImageData(x, y, w, h).data;
          let n = 0;
          for (let i = 0; i < px.length; i += 4) {
            if (px[i] !== 0x20 || px[i + 1] !== 0x40 || px[i + 2] !== 0x60) n++;
          }
          return n;
        };
        // Top-right corner carries the vista stamp decorator; bottom carries the address caption;
        // top-left remains untouched base sky color.
        expect(changed(520, 0, 120, 110)).toBeGreaterThan(1500);
        expect(changed(0, 300, 640, 60)).toBeGreaterThan(2000);
        expect(changed(0, 0, 200, 140)).toBe(0);
      } finally {
        bitmap.close();
        outCanvas.width = 0;
        outCanvas.height = 0;
      }
    } finally {
      ctrl.stop();
      document.removeEventListener(PHOTO_BEFORE_COMPOSE_EVENT, onBefore);
      document.removeEventListener(PHOTO_SAVED_EVENT, onSaved);
      URL.createObjectURL = origCreateObjectUrl;
      srcCanvas.width = 0;
      srcCanvas.height = 0;
    }
  });

  it('saves real canvas viewpoint, aligns landscape/portrait wipe comparator via pointer/arrow/toggle, and restores camera cleanly on exit (#5984)', async () => {
    await page.viewport(1280, 720);
    const { spec } = ringSpecFromName('amber-reach', { ringClass: 'small', generator: 'ring-v1' });
    const vpKey = viewpointsStorageKey(canonicalViewpointRingKey(spec));
    let pos = { ts0: 1, s: 412.5, u: -15.25, h: 36.5 };
    let look: [number, number] = [0.65, -0.12];
    let mode: 'walk' | 'fly' = 'fly';
    let fovDeg = 78;
    const savedTimeS = timeForT(spec, pos, 0.42);
    let drawGrove = false;

    const srcCanvas = document.createElement('canvas');
    srcCanvas.width = 640;
    srcCanvas.height = 360;
    const renderFrame = () => {
      const ctx = srcCanvas.getContext('2d') as CanvasRenderingContext2D;
      ctx.fillStyle = '#1b3554';
      ctx.fillRect(0, 0, srcCanvas.width, srcCanvas.height);
      // Fixed ridge silhouette
      ctx.fillStyle = '#5a4e42';
      ctx.fillRect(0, 180, srcCanvas.width, 180);
      if (drawGrove) {
        // Planted grove appearing on "Now" side
        ctx.fillStyle = '#2d7a47';
        ctx.fillRect(240, 120, 160, 120);
      }
    };
    renderFrame();

    const app = {
      spec,
      address: { ring: 'amber-reach', overrides: {}, flags: ['photo-mode'], t: 0.42 },
      flags: ['photo-mode'],
      get fovDeg() {
        return fovDeg;
      },
      setFov(next: number) {
        fovDeg = next;
      },
      sim: {
        send: (msg: {
          type: string;
          pos?: typeof pos;
          look?: [number, number];
          mode?: 'walk' | 'fly';
        }) => {
          if (msg.type === 'teleport' && msg.pos && msg.look) {
            pos = { ...msg.pos };
            look = [msg.look[0], msg.look[1]];
          } else if (msg.type === 'setMode' && msg.mode) {
            mode = msg.mode;
          }
        },
        on: () => () => {},
      },
      readLiveView: () => ({ tick: 1, pos, look }),
      readCurrentView: () => ({ pos, look, timeS: savedTimeS + 3600, mode }),
      onRingChange: () => () => {},
    } as unknown as App;

    const storage = window.localStorage;
    storage.removeItem(vpKey);
    const ctrl = attachPhotoMode(app, {
      doc: document,
      win: window,
      mountUi: true,
      storage,
      settleComparison: async () => undefined,
      capture: {
        requestRaw: async () => {
          throw new Error('unused');
        },
        provider: async () => ({
          source: srcCanvas,
          width: srcCanvas.width,
          height: srcCanvas.height,
          via: 'provider',
          nativeScale: 1,
          release() {},
        }),
        dispose() {},
      },
    });

    try {
      ctrl.setActive(true);
      const saveRes = await ctrl.saveViewpoint?.('Valley Overlook');
      expect(saveRes?.ok).toBe(true);
      const vpId = saveRes?.record?.id;
      if (!vpId) throw new Error('expected saved id');

      // Move away, switch to portrait viewport & grow the grove.
      await page.viewport(390, 844);
      srcCanvas.width = 390;
      srcCanvas.height = 844;
      drawGrove = true;
      renderFrame();
      pos = { ts0: 4, s: 12, u: 45, h: 6 };
      look = [0.1, 0.2];
      mode = 'walk';
      fovDeg = 84;

      const cmp = await ctrl.compareViewpoint?.(vpId);
      expect(cmp?.status).toBe('compared');
      expect(ctrl.comparing).toBe(true);

      const backdrop = document.querySelector<HTMLElement>('[data-photo-compare="backdrop"]');
      const divider = document.querySelector<HTMLElement>('[data-compare-divider="1"]');
      const handle = document.querySelector<HTMLElement>('.aw-tan-handle');
      const toggleBtn = document.querySelector<HTMLButtonElement>('[data-compare-toggle="1"]');
      expect(backdrop?.hidden).toBe(false);
      expect(divider?.getAttribute('aria-valuenow')).toBe('50');
      expect(handle?.getBoundingClientRect().height).toBeGreaterThanOrEqual(43.5);
      expect(handle?.getBoundingClientRect().width).toBeGreaterThanOrEqual(43.5);
      expect(toggleBtn?.getBoundingClientRect().height).toBeGreaterThanOrEqual(43.5);

      divider?.dispatchEvent(new KeyboardEvent('keydown', { code: 'ArrowRight', bubbles: true }));
      expect(divider?.getAttribute('aria-valuenow')).toBe('55');
      toggleBtn?.click();
      expect(divider?.getAttribute('aria-valuenow')).toBe('0');

      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', bubbles: true }));
      expect(ctrl.comparing).toBe(false);
      expect(backdrop?.hidden).toBe(true);
      expect(pos).toEqual({ ts0: 4, s: 12, u: 45, h: 6 });
      expect(mode).toBe('walk');
      expect(fovDeg).toBe(84);

      const overlay = document.querySelector<HTMLElement>('.aw-photo-overlay');
      const drawer = document.querySelector<HTMLElement>('.aw-photo-drawer');
      const hudBtn = drawer?.querySelector<HTMLButtonElement>('.aw-photo-btn');
      expect(overlay).not.toBeNull();
      expect(drawer?.hidden).toBe(false);
      expect(overlay ? getComputedStyle(overlay).zIndex : '').toBe('50');
      expect(hudBtn?.getBoundingClientRect().height).toBeGreaterThanOrEqual(43.5);
      ctrl.setActive(false);
      expect(overlay ? getComputedStyle(overlay).zIndex : '').toBe('15');

      expect(ctrl.deleteViewpoint?.(vpId)).toBe(true);
      expect(ctrl.viewpoints?.length).toBe(0);
    } finally {
      await page.viewport(1280, 720);
      ctrl.stop();
      srcCanvas.width = 0;
      srcCanvas.height = 0;
    }
  });
});
