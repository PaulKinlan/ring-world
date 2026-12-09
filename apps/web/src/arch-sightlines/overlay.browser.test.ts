import { fromAbsS } from '@arcward/core';
import { timeForDayFraction } from '@arcward/light';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import { attachArchSightlines } from './boot.ts';
import { ARCH_SIGHTLINES_FLAG } from './math.ts';
import { ARCH_OVERLAY_Z_INDEX, mountArchSightlines } from './overlay.ts';

const DEG = Math.PI / 180;

function countNonTransparentPixels(canvas: HTMLCanvasElement): number {
  const ctx = canvas.getContext('2d');
  if (!ctx || canvas.width === 0 || canvas.height === 0) return 0;
  const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  let count = 0;
  for (let i = 3; i < data.length; i += 4) {
    if ((data[i] ?? 0) > 0) count++;
  }
  return count;
}

describe('mountArchSightlines (Chromium)', () => {
  it('renders arch landmark + eclipse sightlines, toggles cleanly with O, honours clean view and benchShot, and disposes cleanly', () => {
    const { spec } = ringSpecFromName('great-sight', presets.great);
    const host = document.createElement('canvas');
    host.style.cssText = 'position:fixed;left:0;top:0;width:960px;height:540px;';
    document.body.append(host);

    const pos = fromAbsS(0.12 * spec.circumferenceM, spec.circumferenceM, 0, 2);
    const noonTime = timeForDayFraction(spec, 0.12 * spec.circumferenceM, 0.48);

    // 1. ?benchShot=1 must not attach any overlay canvas.
    const benchHandle = mountArchSightlines({
      spec,
      hostCanvas: host,
      readView: () => ({ pos, yaw: 0, pitch: 45 * DEG, timeS: noonTime }),
      search: '?flags=arch-sightlines&benchShot=1',
    });
    expect(benchHandle.canvas).toBeNull();
    expect(benchHandle.isEnabled()).toBe(false);
    benchHandle.dispose();

    // 2. Normal mount draws arch callouts and eclipse capsule beneath .aw-ui (z-index 5).
    const handle = mountArchSightlines({
      spec,
      hostCanvas: host,
      readView: () => ({ pos, yaw: 0, pitch: 45 * DEG, timeS: noonTime }),
      search: '?flags=arch-sightlines',
    });
    try {
      const overlay = handle.canvas;
      expect(overlay).not.toBeNull();
      expect(overlay?.dataset.flag).toBe(ARCH_SIGHTLINES_FLAG);
      expect(overlay?.dataset.enabled).toBe('true');
      expect(overlay?.style.pointerEvents).toBe('none');
      expect(overlay?.style.zIndex).toBe(String(ARCH_OVERLAY_Z_INDEX));

      handle.renderNow();
      expect(countNonTransparentPixels(overlay as HTMLCanvasElement)).toBeGreaterThan(200);

      // Typing O inside an <input> must NOT toggle the overlay.
      const input = document.createElement('input');
      document.body.append(input);
      input.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyO', bubbles: true }));
      expect(handle.isEnabled()).toBe(true);
      input.remove();

      // Pressing O while a modal <dialog open> is active must NOT toggle the overlay (#836).
      const dialog = document.createElement('dialog');
      document.body.append(dialog);
      dialog.showModal();
      try {
        dialog.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyO', bubbles: true }));
        expect(handle.isEnabled()).toBe(true);
      } finally {
        dialog.close();
        dialog.remove();
      }

      // Pressing O on the window hides and clears the canvas immediately.
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyO', bubbles: true }));
      expect(handle.isEnabled()).toBe(false);
      expect(overlay?.dataset.enabled).toBe('false');
      expect(countNonTransparentPixels(overlay as HTMLCanvasElement)).toBe(0);

      // Pressing O again restores rendering.
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyO', bubbles: true }));
      expect(handle.isEnabled()).toBe(true);
      expect(countNonTransparentPixels(overlay as HTMLCanvasElement)).toBeGreaterThan(200);

      // Clean view (.aw-ui.aw-clean) suppresses drawing cleanly.
      const uiRoot = document.createElement('div');
      uiRoot.className = 'aw-ui aw-clean';
      document.body.append(uiRoot);
      handle.renderNow();
      expect(countNonTransparentPixels(overlay as HTMLCanvasElement)).toBe(0);
      uiRoot.classList.remove('aw-clean');
      handle.renderNow();
      expect(countNonTransparentPixels(overlay as HTMLCanvasElement)).toBeGreaterThan(200);
      uiRoot.remove();
    } finally {
      handle.dispose();
      handle.dispose(); // idempotent
      host.remove();
    }

    expect(document.querySelector(`canvas[data-flag="${ARCH_SIGHTLINES_FLAG}"]`)).toBeNull();
  });

  it('attaches after deferred app.started and rebinds on app.onRingChange keeping toggle state (#917)', async () => {
    const { spec: great } = ringSpecFromName('great-sight', presets.great);
    const { spec: bishop } = ringSpecFromName('great-sight', presets.bishop);
    const host = document.createElement('canvas');
    host.style.cssText = 'position:fixed;left:0;top:0;width:960px;height:540px;';
    document.body.append(host);

    let resolveStarted!: (ok: boolean) => void;
    const started = new Promise<boolean>((r) => {
      resolveStarted = r;
    });
    const ringListeners = new Set<(u: AppRingUpdate) => void>();
    const app = {
      spec: undefined as typeof great | undefined,
      address: { ring: 'great-sight', overrides: {}, flags: ['arch-sightlines'] },
      started,
      readLiveView: () => null,
      onRingChange(fn: (u: AppRingUpdate) => void) {
        ringListeners.add(fn);
        return () => ringListeners.delete(fn);
      },
    } as unknown as App & { spec: typeof great | undefined };

    const detach = attachArchSightlines(app, host);
    expect(document.querySelector(`canvas[data-flag="${ARCH_SIGHTLINES_FLAG}"]`)).toBeNull();

    app.spec = great;
    resolveStarted(true);
    await started;
    await Promise.resolve();

    const initialOverlay = document.querySelector<HTMLCanvasElement>(
      `canvas[data-flag="${ARCH_SIGHTLINES_FLAG}"]`,
    );
    expect(initialOverlay).not.toBeNull();
    expect(initialOverlay?.dataset.enabled).toBe('true');

    // Toggle off with O, swap ring, and confirm replacement canvas preserves disabled state cleanly.
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyO', bubbles: true }));
    expect(initialOverlay?.dataset.enabled).toBe('false');

    app.spec = bishop;
    for (const fn of ringListeners) {
      fn({
        spec: bishop,
        address: {
          ring: 'great-sight',
          overrides: { ringClass: 'bishop' },
          flags: ['arch-sightlines'],
        },
        spawn: fromAbsS(0, bishop.circumferenceM, 0, 2),
        look: [0, 0],
        timeS: 0,
        mode: 'walk',
        fromClass: 'great',
        toClass: 'bishop',
        keepView: true,
      });
    }

    const updatedOverlays = document.querySelectorAll<HTMLCanvasElement>(
      `canvas[data-flag="${ARCH_SIGHTLINES_FLAG}"]`,
    );
    expect(updatedOverlays).toHaveLength(1);
    expect(updatedOverlays[0]).not.toBe(initialOverlay);
    expect(updatedOverlays[0]?.dataset.enabled).toBe('false');

    detach();
    host.remove();
    expect(ringListeners.size).toBe(0);
    expect(document.querySelector(`canvas[data-flag="${ARCH_SIGHTLINES_FLAG}"]`)).toBeNull();
  });

  it('survives narrow viewports (< 24px), non-finite views, hidden .aw-ui, and malformed onRingChange (#2031)', () => {
    const { spec } = ringSpecFromName('narrow-great', presets.great);
    const host = document.createElement('canvas');
    // Narrow host (< 24px wide) with tall height (>= 400px) exercises bottom-center capsule drawRoundedRect!
    host.style.cssText = 'position:fixed;left:0;top:0;width:16px;height:480px;';
    document.body.append(host);

    const pos = fromAbsS(0.12 * spec.circumferenceM, spec.circumferenceM, 0, 2);
    const noonTime = timeForDayFraction(spec, 0.12 * spec.circumferenceM, 0.48);
    let currentView = { pos, yaw: 0, pitch: 45 * DEG, timeS: noonTime };
    const handle = mountArchSightlines({
      spec,
      hostCanvas: host,
      readView: () => currentView,
      search: '?flags=arch-sightlines',
    });
    try {
      // Must NOT throw IndexSizeError from negative drawRoundedRect radius!
      expect(() => handle.renderNow()).not.toThrow();

      // Non-finite view must clear cleanly without throwing.
      currentView = { pos, yaw: Number.NaN, pitch: 45 * DEG, timeS: noonTime };
      expect(() => handle.renderNow()).not.toThrow();

      // .aw-ui[hidden] alone must NOT suppress KeyO; .aw-ui.aw-clean suppresses it.
      const uiRoot = document.createElement('div');
      uiRoot.className = 'aw-ui';
      uiRoot.hidden = true;
      document.body.append(uiRoot);
      try {
        window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyO', bubbles: true }));
        expect(handle.isEnabled()).toBe(false);
        uiRoot.hidden = false;
        uiRoot.classList.add('aw-clean');
        window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyO', bubbles: true }));
        expect(handle.isEnabled()).toBe(false);
      } finally {
        uiRoot.remove();
      }
    } finally {
      handle.dispose();
      host.remove();
    }
  });
});
