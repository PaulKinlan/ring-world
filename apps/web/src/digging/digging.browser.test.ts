// Real Chromium 1440x900 DOM, 0-overlap, Clean View, IME/Escape & M5 excavation v3 test (#1329, #2219).
import type { RingPos, RingSpec } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { heightAt, ringContext } from '@arcward/worldgen';
import { afterEach, describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import type { App, AppRingUpdate } from '../app.ts';
import {
  attachDiggingBridge,
  DIG_HOW_TO_HINT,
  DIG_SALVAGE_YIELD_EVENT,
  DIGGING_HUD_STYLE_ID,
  type DiggingController,
  type DigSalvageYieldDetail,
} from './boot.ts';

function rectsOverlap(a: DOMRect, b: DOMRect): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

let activeCtrl: DiggingController | null = null;

afterEach(() => {
  activeCtrl?.stop();
  activeCtrl = null;
  document.documentElement.classList.remove('aw-clean');
  document.body.classList.remove('aw-clean');
  document.body.replaceChildren();
  document.getElementById(DIGGING_HUD_STYLE_ID)?.remove();
});

describe('M5 digging HUD 24-generator strata, Option B glass-bay guard, 0-overlap & a11y (Chromium 1440x900)', () => {
  it('toggles via Shift+Q, keeps 0 px overlap at 1440x900, protects Option B window bays, emits salvage yields & cleans up', async () => {
    await page.viewport(1440, 900);

    const base = ringSpecFromName('amber-hollow', { ringClass: 'bishop' }).spec;
    const obsidianSpec: RingSpec = {
      ...base,
      name: 'obsidian-reach',
      generator: 'obsidian-steppes-v1',
    };
    const oneillSpec: RingSpec = {
      ...base,
      name: 'island-three-banded',
      ends: 'caps',
      bands: undefined,
      circumferenceM: 20_480,
      radiusM: 3_259,
      widthM: 32_000,
      generator: 'oneill-banded-v1',
    };

    const obsCtx = ringContext(obsidianSpec);
    const surfH = heightAt(obsCtx, 2, 10, 0);
    let currentSpec: RingSpec = obsidianSpec;
    let currentPos: RingPos = { ts0: 2, s: 10, u: 0, h: surfH - 3.5 };
    let currentLook: [number, number] = [0, -0.4];
    const ringListeners = new Set<(next: AppRingUpdate) => void>();

    const app = {
      get spec() {
        return currentSpec;
      },
      sim: {
        on: () => () => {},
        send: () => {},
      } as unknown as App['sim'],
      readLiveView: () => ({ pos: currentPos, look: currentLook, tick: 0 }),
      readCurrentView: () => ({
        pos: currentPos,
        look: currentLook,
        mode: 'walk' as const,
        timeS: 0,
        fov: 1,
        groundH: surfH,
        underwater: false,
        inCave: false,
      }),
      onRingChange: (fn: (next: AppRingUpdate) => void) => {
        ringListeners.add(fn);
        return () => ringListeners.delete(fn);
      },
    } as unknown as App;

    const salvageEvents: DigSalvageYieldDetail[] = [];
    const onSalvage = (ev: Event) => {
      salvageEvents.push((ev as CustomEvent<DigSalvageYieldDetail>).detail);
    };
    document.addEventListener(DIG_SALVAGE_YIELD_EVENT, onSalvage);
    try {
      activeCtrl = attachDiggingBridge(app, { mountHud: true });

      const hud = document.querySelector<HTMLElement>('.aw-digging-hud');
      const reticle = document.querySelector<HTMLElement>('.aw-digging-reticle');
      expect(hud).not.toBeNull();
      expect(reticle).not.toBeNull();
      expect(hud?.hidden).toBe(true);
      expect(reticle?.hidden).toBe(true);
      expect(document.getElementById(DIGGING_HUD_STYLE_ID)).not.toBeNull();

      // Aiming down at ground from standing height shows live hit reticle when Shift+Q opens panel
      const prevPos = currentPos;
      currentPos = { ts0: 2, s: 10, u: 0, h: surfH + 1.7 };
      currentLook = [0, -0.55];

      // Shift+Q opens panel & center-screen dig aim reticle cleanly
      window.dispatchEvent(
        new KeyboardEvent('keydown', { code: 'KeyQ', shiftKey: true, bubbles: true }),
      );
      expect(activeCtrl.panelOpen).toBe(true);
      expect(hud?.hidden).toBe(false);
      expect(reticle?.hidden).toBe(false);
      expect(reticle?.getAttribute('data-state')).toBe('hit');
      expect(getComputedStyle(reticle as HTMLElement).pointerEvents).toBe('none');
      const reticleLabel = reticle?.querySelector<HTMLElement>('[data-dig-reticle-label="true"]');
      expect(reticleLabel?.textContent).toMatch(/^Ground \d+\.\d m · Q to Dig \(2\.5 m\)$/);

      // Looking up at the sky updates reticle cleanly to out-of-reach guidance
      currentLook = [0, 0.8];
      const skyAim = activeCtrl.getAimStatus();
      expect(skyAim.hit).toBe(false);
      expect(skyAim.label).toBe('Too far · aim at ground within 16 m');

      // The three states differ by shape and size, not only colour (#4830).
      const ring = reticle?.querySelector<HTMLElement>('.aw-digging-reticle-ring') as HTMLElement;
      const dot = reticle?.querySelector<HTMLElement>('.aw-digging-reticle-dot') as HTMLElement;
      const shape = (state: string) => {
        reticle?.setAttribute('data-state', state);
        const cs = getComputedStyle(ring);
        return {
          width: Number.parseFloat(cs.width),
          style: cs.borderTopStyle,
          radius: cs.borderTopLeftRadius,
          dot: getComputedStyle(dot).display,
          bar: Number.parseFloat(getComputedStyle(ring, '::after').width),
        };
      };
      const before = reticle?.getAttribute('data-state') ?? 'hit';
      const hitShape = shape('hit');
      const missShape = shape('miss');
      const rockShape = shape('foundation');
      reticle?.setAttribute('data-state', before);
      expect(hitShape.width).toBeGreaterThan(missShape.width + 6);
      expect(hitShape.style).toBe('solid');
      expect(hitShape.dot).not.toBe('none');
      expect(hitShape.bar).toBe(0);
      expect(missShape.style).toBe('dashed');
      expect(missShape.dot).toBe('none');
      expect(missShape.bar).toBeGreaterThan(20);
      expect(rockShape.style).toBe('solid');
      expect(rockShape.radius).not.toBe(hitShape.radius);
      expect(rockShape.bar).toBeGreaterThan(8);
      currentPos = prevPos;
      currentLook = [0, -0.4];

      const hintEl = hud?.querySelector<HTMLElement>('[data-dig-hint="true"]');
      expect(hintEl?.textContent).toBe(DIG_HOW_TO_HINT);
      const strataEl = hud?.querySelector<HTMLElement>('[data-dig-strata="true"]');
      expect(strataEl?.textContent).toContain('Obsidian Glass & Basalt');

      // 0 px overlap at 1440x900 against top-left, compass, top-right, bottom-right, captions & toast
      const fixtures: HTMLElement[] = [];
      const mountFixed = (className: string, css: Partial<CSSStyleDeclaration>): HTMLElement => {
        const el = document.createElement('div');
        el.className = className;
        el.style.position = 'fixed';
        Object.assign(el.style, css);
        document.body.appendChild(el);
        fixtures.push(el);
        return el;
      };
      try {
        const topLeft = mountFixed('aw-top-left', {
          top: '12px',
          left: '12px',
          width: '228px',
          height: '270px',
        });
        const compass = mountFixed('aw-p-compass', {
          top: '12px',
          left: '50%',
          transform: 'translateX(-50%)',
          width: '320px',
          height: '42px',
        });
        const bottomRight = mountFixed('aw-bottom-right', {
          bottom: '12px',
          right: '12px',
          width: '170px',
          height: '84px',
        });
        const captions = mountFixed('aw-p-audio-captions', {
          bottom: '14px',
          left: '50%',
          transform: 'translateX(-50%)',
          width: '320px',
          height: '76px',
        });
        const toast = mountFixed('aw-toast aw-show', {
          bottom: '110px',
          left: '50%',
          transform: 'translateX(-50%)',
          width: '260px',
          height: '36px',
        });

        const hudRect = (hud as HTMLElement).getBoundingClientRect();
        const reticleRect = (reticle as HTMLElement).getBoundingClientRect();
        for (const other of [topLeft, compass, bottomRight, captions, toast]) {
          expect(rectsOverlap(hudRect, other.getBoundingClientRect())).toBe(false);
          expect(rectsOverlap(reticleRect, other.getBoundingClientRect())).toBe(false);
        }
        expect(rectsOverlap(hudRect, reticleRect)).toBe(false);
      } finally {
        for (const el of fixtures) el.remove();
      }

      // Solid-land dig emits exact DigSalvageYieldDetail on arcward:dig-salvage-yield
      const dug = activeCtrl.applyOp(
        { kind: 'dig', centre: currentPos, radiusM: 2.5, strength: 0.8 },
        { ignoreCadence: true },
      );
      expect(dug.applied).toBe(true);
      expect(salvageEvents).toHaveLength(1);
      expect(salvageEvents[0]?.stratum).toBe('basalt');
      expect(salvageEvents[0]?.basalt).toBeGreaterThan(0);

      // Clean View (html.aw-clean & body.aw-clean) hides panel & reticle cleanly
      document.documentElement.classList.add('aw-clean');
      expect(getComputedStyle(hud as HTMLElement).display).toBe('none');
      expect(getComputedStyle(reticle as HTMLElement).display).toBe('none');
      document.documentElement.classList.remove('aw-clean');
      document.body.classList.add('aw-clean');
      expect(getComputedStyle(hud as HTMLElement).display).toBe('none');
      expect(getComputedStyle(reticle as HTMLElement).display).toBe('none');
      document.body.classList.remove('aw-clean');
      expect(getComputedStyle(hud as HTMLElement).display).not.toBe('none');
      expect(getComputedStyle(reticle as HTMLElement).display).not.toBe('none');

      // Ring swap to defaulted O'Neill Option B cylinder updates strata & refuses window bay dig
      const glassS = oneillSpec.circumferenceM * (0.72 / 3);
      currentSpec = oneillSpec;
      currentPos = { ts0: Math.floor(glassS / 64), s: glassS % 64, u: 0, h: 12 };
      for (const fn of ringListeners) {
        fn({
          spec: oneillSpec,
          address: { ring: oneillSpec.name, overrides: {}, flags: ['digging'] },
          spawn: currentPos,
          look: [0, 0],
          timeS: 0,
          mode: 'walk',
          fromClass: 'bishop',
          toClass: 'oneill',
          keepView: false,
        } as unknown as AppRingUpdate);
      }
      expect(strataEl?.textContent).toContain('Option B 3L+3W Glass Guard');

      const refused = activeCtrl.applyOp(
        { kind: 'dig', centre: currentPos, radiusM: 2, strength: 0.75 },
        { ignoreCadence: true },
      );
      expect(refused.applied).toBe(false);
      expect(activeCtrl.getStats().lastMessage).toContain(
        'Hull Glass Protected — Cannot Excavate Window Bay',
      );

      // Mobile viewport (390×844) keeps digging HUD fully on-screen
      await page.viewport(390, 844);
      const mobileRect = (hud as HTMLElement).getBoundingClientRect();
      expect(mobileRect.left).toBeGreaterThanOrEqual(0);
      expect(mobileRect.right).toBeLessThanOrEqual(390);
      expect(mobileRect.top).toBeGreaterThanOrEqual(0);
      expect(mobileRect.bottom).toBeLessThanOrEqual(844);
      await page.viewport(1440, 900);

      // Stacked modal <dialog open> prevents Escape close; plain Escape closes panel cleanly
      const modal = document.createElement('dialog');
      modal.setAttribute('open', '');
      document.body.appendChild(modal);
      try {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
        expect(activeCtrl.panelOpen).toBe(true);
      } finally {
        modal.remove();
      }
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
      expect(activeCtrl.panelOpen).toBe(false);

      // Clean stop removes HUD, reticle, aria-live node, stylesheet & ring listeners
      activeCtrl.stop();
      expect(document.querySelector('.aw-digging-hud')).toBeNull();
      expect(document.querySelector('.aw-digging-reticle')).toBeNull();
      expect(document.querySelector('.aw-digging-live')).toBeNull();
      expect(document.getElementById(DIGGING_HUD_STYLE_ID)).toBeNull();
      expect(ringListeners.size).toBe(0);
      activeCtrl = null;

      // Live bare-/ .aw-area.aw-bottom-left stacking check: .aw-digging-hud uses position: static
      // inside .aw-area and stacks cleanly with 0 px overlap against [data-panel="time"] & [data-panel="mode"]
      // at both 1440×900 desktop and 390×844 mobile (#5503).
      const uiHost = document.createElement('div');
      uiHost.className = 'aw-ui';
      uiHost.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:10';
      const bottomLeft = document.createElement('div');
      bottomLeft.className = 'aw-area aw-bottom-left';
      bottomLeft.style.cssText =
        'position:absolute;bottom:12px;left:12px;display:flex;flex-direction:column;gap:8px;max-width:min(27.5em,calc(100vw - 24px))';
      const timePanel = document.createElement('section');
      timePanel.className = 'aw-panel aw-p-time';
      timePanel.dataset.panel = 'time';
      timePanel.style.cssText = 'pointer-events:auto;width:260px;height:76px;box-sizing:border-box';
      timePanel.textContent = 'TIME';
      const modePanel = document.createElement('section');
      modePanel.className = 'aw-panel aw-p-mode';
      modePanel.dataset.panel = 'mode';
      modePanel.style.cssText = 'pointer-events:auto;width:280px;height:44px;box-sizing:border-box';
      modePanel.textContent = 'Walk | Fly | Craft';
      bottomLeft.append(timePanel, modePanel);
      uiHost.append(bottomLeft);
      document.body.append(uiHost);

      activeCtrl = attachDiggingBridge(app, { mountHud: true });
      activeCtrl.setPanelOpen(true);
      const dockedHud = bottomLeft.querySelector<HTMLElement>('.aw-digging-hud');
      expect(dockedHud).not.toBeNull();
      expect(getComputedStyle(dockedHud as HTMLElement).position).toBe('static');
      expect(getComputedStyle(dockedHud as HTMLElement).pointerEvents).toBe('auto');

      for (const [w, h] of [
        [1440, 900],
        [390, 844],
      ] as const) {
        await page.viewport(w, h);
        const digRect = (dockedHud as HTMLElement).getBoundingClientRect();
        const timeRect = timePanel.getBoundingClientRect();
        const modeRect = modePanel.getBoundingClientRect();
        expect(rectsOverlap(digRect, timeRect)).toBe(false);
        expect(rectsOverlap(digRect, modeRect)).toBe(false);
        expect(digRect.left).toBeGreaterThanOrEqual(0);
        expect(digRect.right).toBeLessThanOrEqual(w);
        expect(digRect.top).toBeGreaterThanOrEqual(0);
        expect(digRect.bottom).toBeLessThanOrEqual(h);
      }

      activeCtrl.stop();

      // Play controls together on the right (#4827): with a right column present the brush
      // opens there, directly under Walk / Fly / Craft and above anything that follows.
      await page.viewport(1440, 900);
      const topRight = document.createElement('div');
      topRight.className = 'aw-area aw-top-right';
      topRight.style.cssText =
        'position:absolute;top:12px;right:12px;display:flex;flex-direction:column;gap:8px;align-items:flex-end';
      const rightMode = document.createElement('section');
      rightMode.className = 'aw-panel aw-p-mode';
      rightMode.dataset.panel = 'mode';
      rightMode.style.cssText = 'width:280px;height:44px;box-sizing:border-box';
      const rightPerf = document.createElement('section');
      rightPerf.className = 'aw-panel aw-p-perf-hud';
      rightPerf.style.cssText = 'width:280px;height:60px;box-sizing:border-box';
      topRight.append(rightMode, rightPerf);
      uiHost.append(topRight);
      activeCtrl = attachDiggingBridge(app, { mountHud: true });
      activeCtrl.setPanelOpen(true);
      const rightHud = document.querySelector<HTMLElement>('.aw-digging-hud');
      expect(rightHud?.parentElement).toBe(topRight);
      expect(rightHud?.previousElementSibling).toBe(rightMode);
      const rightHudRect = (rightHud as HTMLElement).getBoundingClientRect();
      expect(rightHudRect.top).toBeGreaterThanOrEqual(rightMode.getBoundingClientRect().bottom);
      expect(rightHudRect.right).toBeLessThanOrEqual(1440);
      expect(rectsOverlap(rightHudRect, rightPerf.getBoundingClientRect())).toBe(false);

      // Right-edge clamping & wrapping across desktop, tablet, and narrow right-column viewports (#5781):
      // .aw-digging-hud must stay 100% inside the viewport with zero horizontal clipping of
      // `Q carve · Shift+Q panel` or `Seam Grid: Off`.
      for (const [vw, vh, colMaxW] of [
        [1440, 900, 'min(27.5em, calc(100dvw - 24px))'],
        [768, 900, 'min(22em, calc(50dvw - 12px))'],
        [620, 800, '48dvw'],
        [480, 800, '48dvw'],
        [390, 844, '48dvw'],
      ] as const) {
        await page.viewport(vw, vh);
        topRight.style.maxWidth = colMaxW;
        const hEl = rightHud as HTMLElement;
        const r = hEl.getBoundingClientRect();
        expect(r.left, `left at ${vw}x${vh}`).toBeGreaterThanOrEqual(0);
        expect(r.right, `right at ${vw}x${vh}`).toBeLessThanOrEqual(vw + 0.5);
        expect(hEl.scrollWidth, `no horizontal clipping at ${vw}x${vh}`).toBeLessThanOrEqual(
          hEl.clientWidth + 1,
        );
        for (const child of hEl.querySelectorAll<HTMLElement>(
          '.aw-digging-btn, .aw-digging-shortcut',
        )) {
          const cr = child.getBoundingClientRect();
          expect(cr.right, `child ${child.textContent} at ${vw}x${vh}`).toBeLessThanOrEqual(
            Math.min(vw, r.right) + 0.5,
          );
        }
      }
      await page.viewport(1440, 900);

      activeCtrl.stop();
      uiHost.remove();

      // Standalone digging HUD yields cleanly upward for bare-/ audio-captions & toast on 390x844 mobile
      await page.viewport(390, 844);
      const capBox = document.createElement('section');
      capBox.className = 'aw-panel aw-p-audio-captions';
      capBox.style.cssText =
        'position:fixed;bottom:18px;left:50%;transform:translateX(-50%);height:64px;width:260px';
      const cap1 = document.createElement('div');
      cap1.className = 'aw-cap-pill';
      cap1.textContent = 'Wind';
      const cap2 = document.createElement('div');
      cap2.className = 'aw-cap-pill';
      cap2.textContent = 'Digging';
      capBox.append(cap1, cap2);
      const toast = document.createElement('div');
      toast.className = 'aw-toast aw-show';
      toast.style.cssText =
        'position:fixed;bottom:152px;left:50%;transform:translateX(-50%);height:32px;width:220px';
      document.body.append(capBox, toast);
      try {
        activeCtrl = attachDiggingBridge(app, { mountHud: true });
        activeCtrl.setPanelOpen(true);
        const standaloneHud = document.querySelector<HTMLElement>('.aw-digging-hud');
        expect(standaloneHud).not.toBeNull();
        expect(getComputedStyle(standaloneHud as HTMLElement).bottom).toBe('196px');
        const btn = standaloneHud?.querySelector<HTMLButtonElement>('.aw-digging-btn');
        expect((btn as HTMLButtonElement).getBoundingClientRect().height).toBeGreaterThanOrEqual(
          32,
        );
        const sRect = (standaloneHud as HTMLElement).getBoundingClientRect();
        expect(sRect.left).toBeGreaterThanOrEqual(0);
        expect(sRect.right).toBeLessThanOrEqual(390.5);
        expect(rectsOverlap(sRect, toast.getBoundingClientRect())).toBe(false);
        activeCtrl.stop();
        activeCtrl = null;
      } finally {
        capBox.remove();
        toast.remove();
      }
    } finally {
      document.removeEventListener(DIG_SALVAGE_YIELD_EVENT, onSalvage);
    }
  });
});
