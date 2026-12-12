// Browser DOM & focus tests for `web-world-screen-atlas` (#4899, design 44).
// Verifies: unsupported platform opens real `ring-atlas` panel as today & restores focus on lowering;
// supported HTML-in-canvas path reuses the exact live element without copying, animates pose, streams
// captures over renderPort, forwards `@arcward/render` ray hits, and restores DOM on `stop()`.
import type { WorldScreenRay } from '@arcward/render';
import { ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../../app.ts';
import { attachRingAtlas, type RingAtlasController } from '../../ring-atlas/boot.ts';
import { attachWorldScreens, type WorldScreensBootHandle } from '../boot.ts';
import type { WorldScreensPortPayload } from '../render-bridge.ts';
import { createWorldScreenAtlasController, type WorldScreenAtlasController } from './model.ts';
import { ATLAS_RAISE_DURATION_MS } from './pose.ts';

const spec = ringSpecFromName('amber-reach', { ringClass: 'ringlet' }).spec;

let host: HTMLElement | undefined;
let ringAtlasCtrl: RingAtlasController | undefined;
let bootHandle: WorldScreensBootHandle | undefined;
let directCtrl: WorldScreenAtlasController | undefined;

afterEach(() => {
  directCtrl?.stop();
  directCtrl = undefined;
  bootHandle?.stop();
  bootHandle = undefined;
  ringAtlasCtrl?.stop();
  ringAtlasCtrl = undefined;
  host?.remove();
  host = undefined;
  document.documentElement.classList.remove('aw-clean');
  document.body.classList.remove('aw-clean');
});

function createTestApp(specArg = spec): App {
  return {
    spec: specArg,
    fovDeg: 80,
    sim: { send() {} },
    readLiveView: () => ({
      tick: 1,
      pos: { ts0: 0, s: 120, u: 0, h: 12 },
      look: [0, 0] as const,
    }),
    readCurrentView: () => ({
      pos: { ts0: 0, s: 120, u: 0, h: 12 },
      look: [0, 0] as const,
      timeS: 0,
      mode: 'walk' as const,
    }),
    onRingChange: () => () => {},
    exitPointerLock: vi.fn(),
  } as unknown as App;
}

function mountCanvas(): HTMLCanvasElement {
  host = document.createElement('div');
  const canvas = document.createElement('canvas');
  canvas.width = 800;
  canvas.height = 600;
  canvas.getBoundingClientRect = () =>
    ({
      left: 0,
      top: 0,
      width: 800,
      height: 600,
      right: 800,
      bottom: 600,
      x: 0,
      y: 0,
      toJSON() {},
    }) as DOMRect;
  host.append(canvas);
  document.body.append(host);
  return canvas;
}

function makeMockSupportedCanvas(canvas: HTMLCanvasElement) {
  let onPaintCb: ((ev: Event) => void) | null = null;
  const paintListeners = new Set<() => void>();
  const origAdd = canvas.addEventListener.bind(canvas);

  Object.defineProperty(canvas, 'content', {
    value: 'drawable',
    writable: true,
    configurable: true,
  });
  Object.defineProperty(canvas, 'onpaint', {
    get: () => onPaintCb,
    set: (fn) => {
      onPaintCb = fn;
    },
    configurable: true,
  });
  canvas.addEventListener = ((type: string, fn: EventListenerOrEventListenerObject) => {
    if (type === 'paint' && typeof fn === 'function') {
      paintListeners.add(() => fn(new Event('paint')));
    }
    return origAdd(type, fn);
  }) as HTMLCanvasElement['addEventListener'];

  Object.assign(canvas, {
    requestPaint() {
      onPaintCb?.(new Event('paint'));
      for (const cb of paintListeners) cb();
    },
    captureElementImage() {
      return { width: 512, height: 384, close() {} };
    },
    updateElementGeometry() {},
  });

  const gpuObj = (globalThis as unknown as { GPUQueue?: { prototype: Record<string, unknown> } })
    .GPUQueue?.prototype;
  const hadDraw = Boolean(gpuObj && 'drawElementImageToTexture' in gpuObj);
  if (gpuObj && !hadDraw) {
    Object.defineProperty(gpuObj, 'drawElementImageToTexture', {
      value: () => {},
      configurable: true,
      writable: true,
    });
  }
  return () => {
    if (gpuObj && !hadDraw) {
      delete gpuObj.drawElementImageToTexture;
    }
  };
}

describe('web-world-screen-atlas browser integration (#4899)', () => {
  it('without platform support opens the real ring-atlas panel via Alt+Shift+Z and returns focus to the game on lowering', () => {
    const canvas = mountCanvas();
    canvas.tabIndex = 0;
    const app = createTestApp();
    ringAtlasCtrl = attachRingAtlas(app);
    bootHandle = attachWorldScreens(app, {
      doc: document,
      canvas,
      forcedUnsupported: true,
      prefersReducedMotion: true,
    });

    const controller = bootHandle.getController();
    expect(controller).not.toBeNull();
    expect(controller?.getRoute()).toBe('panel-fallback');
    expect(document.querySelectorAll('dialog.aw-atlas-dialog')).toHaveLength(1);

    canvas.focus();
    expect(document.activeElement).toBe(canvas);

    window.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'KeyZ', altKey: true, shiftKey: true, bubbles: true }),
    );
    const dialog = document.querySelector<HTMLDialogElement>('dialog.aw-atlas-dialog');
    expect(dialog?.open || dialog?.hasAttribute('open')).toBe(true);
    expect(document.querySelectorAll('dialog.aw-atlas-dialog')).toHaveLength(1);

    const closeBtn = dialog?.querySelector<HTMLButtonElement>('.aw-atlas-btn');
    closeBtn?.focus();
    expect(document.activeElement).toBe(closeBtn);

    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', bubbles: true }));
    expect(dialog?.open || dialog?.hasAttribute('open')).toBe(false);
    expect(document.activeElement).toBe(canvas);
  });

  it('with HTML-in-canvas support reuses the exact live atlas element, streams frames over renderPort, forwards ray clicks, and restores DOM on stop()', () => {
    const canvas = mountCanvas();
    const restoreGpu = makeMockSupportedCanvas(canvas);
    const app = createTestApp();
    ringAtlasCtrl = attachRingAtlas(app);
    const liveDialog = document.querySelector<HTMLDialogElement>('dialog.aw-atlas-dialog');
    expect(liveDialog).not.toBeNull();
    if (!liveDialog) throw new Error('missing dialog');
    const originalParent = liveDialog.parentNode;

    let nowMs = 100;
    const portMessages: WorldScreensPortPayload[] = [];
    const fakePort = {
      postMessage: (msg: WorldScreensPortPayload) => {
        portMessages.push(msg);
      },
    } as unknown as MessagePort;

    try {
      directCtrl = createWorldScreenAtlasController({
        doc: document,
        canvas,
        renderPort: fakePort,
        atlasElement: liveDialog,
        getView: () => ({
          spec,
          pos: { ts0: 0, s: 120, u: 0, h: 12 },
          look: [0, 0],
          fovDeg: 80,
        }),
        now: () => nowMs,
        prefersReducedMotion: false,
      });

      expect(directCtrl.screen.supported).toBe(true);
      expect(document.querySelectorAll('dialog.aw-atlas-dialog')).toHaveLength(1);
      expect(liveDialog.parentElement?.parentElement).toBe(canvas);

      directCtrl.raise();
      expect(directCtrl.isRaised()).toBe(true);
      expect(liveDialog.hasAttribute('open')).toBe(true);
      expect(liveDialog.hasAttribute('data-aw-world-screen-inline')).toBe(true);
      expect(portMessages.some((m) => m.type === 'uploadFrame')).toBe(true);

      nowMs += ATLAS_RAISE_DURATION_MS + 5;
      directCtrl.tick(nowMs);
      expect(directCtrl.getRaiseProgress()).toBe(1);
      expect(portMessages.some((m) => m.type === 'setScreens' && m.screens.length === 1)).toBe(
        true,
      );

      const hit = directCtrl.handleCanvasPointer(400, 355, 'click');
      expect(hit?.id).toBe('atlas');

      // Forward ray-miss safely without throwing.
      const miss = directCtrl.handleCanvasPointer(10, 10, 'move');
      expect(miss).toBeNull();

      // Synthetic stale async 'close' event while `[open]` stays present must not lower the tablet.
      liveDialog.dispatchEvent(new Event('close'));
      expect(directCtrl.isRaised()).toBe(true);

      canvas.tabIndex = 0;
      canvas.focus();
      expect(directCtrl.screen.focus()).toBe(true);
      expect(liveDialog.contains(document.activeElement)).toBe(true);

      directCtrl.lower();
      nowMs += ATLAS_RAISE_DURATION_MS + 5;
      directCtrl.tick(nowMs);
      expect(directCtrl.isRaised()).toBe(false);
      expect(portMessages.some((m) => m.type === 'setScreens' && m.screens.length === 0)).toBe(
        true,
      );
      expect(document.activeElement).toBe(canvas);

      directCtrl.stop();
      directCtrl = undefined;
      expect(liveDialog.parentNode).toBe(originalParent);
      expect(portMessages.some((m) => m.type === 'clear')).toBe(true);
    } finally {
      restoreGpu();
    }
  });
});

// Keep type import used for signature parity checks cleanly.
export type _RayCheck = WorldScreenRay;
