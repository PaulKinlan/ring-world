// Chromium browser tests for Track D Slice 2A (`apps/web/src/glass-hud/**`, `#5378`, Design 66):
// real DOM layout rects, computed CSS backdrop suppression, keyboard/ARIA preservation under DOM
// fallback, real `MessageChannel` -> `attachGlassHudRenderBridge`, Clean View & runtime fallback.
import type { WorkerScope } from '@arcward/core';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  attachGlassHudRenderBridge,
  createGlassHudController,
  GLASS_HUD_HTML_ACTIVE_ATTR,
  GLASS_HUD_PANEL_COMPOSITED_ATTR,
  type GlassHudPassLike,
  type GlassHudPassPanelInput,
} from './index.ts';

const SPEC = ringSpecFromName('amber-reach', { ringClass: 'ringlet' }).spec;
const RK = ringKey(SPEC);

async function waitUntil(
  pred: () => boolean,
  timeoutMs = 10_000,
  onPoll?: () => void,
): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error(`waitUntil timed out after ${timeoutMs}ms`);
    }
    await new Promise((r) => setTimeout(r, 16));
    onPoll?.();
  }
}

describe('glass-hud browser integration (Design 66, #5378)', () => {
  const prevGpuQueueDesc = Object.getOwnPropertyDescriptor(globalThis, 'GPUQueue');
  const cleanupEls: Element[] = [];
  const cleanupCtrls: Array<{ dispose(): void }> = [];
  const cleanupPorts: MessagePort[] = [];

  afterEach(() => {
    for (const c of cleanupCtrls) c.dispose();
    cleanupCtrls.length = 0;
    for (const p of cleanupPorts) p.close();
    cleanupPorts.length = 0;
    for (const el of cleanupEls) el.remove();
    cleanupEls.length = 0;
    document.documentElement.classList.remove('aw-clean', 'aw-hud-hidden');
    document.documentElement.removeAttribute(GLASS_HUD_HTML_ACTIVE_ATTR);
    if (prevGpuQueueDesc) {
      Object.defineProperty(globalThis, 'GPUQueue', prevGpuQueueDesc);
    } else {
      delete (globalThis as { GPUQueue?: unknown }).GPUQueue;
    }
  });

  function mountTestHud() {
    const style = document.createElement('style');
    style.textContent = `
      .test-aw-ui .aw-panel,
      .test-aw-ui .aw-pill {
        position: fixed;
        background: rgba(10, 13, 20, 0.78);
        backdrop-filter: blur(14px);
        border-radius: 14px;
        color: rgb(243, 246, 251);
      }
    `;
    document.head.appendChild(style);
    cleanupEls.push(style);

    const ui = document.createElement('div');
    ui.className = 'aw-ui test-aw-ui';

    const telemetry = document.createElement('div');
    telemetry.className = 'aw-panel';
    telemetry.setAttribute('data-panel', 'telemetry');
    telemetry.style.cssText = 'left: 16px; top: 16px; width: 220px; height: 52px;';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = 'Ring Status';
    telemetry.appendChild(btn);

    const sharePill = document.createElement('button');
    sharePill.type = 'button';
    sharePill.className = 'aw-pill';
    sharePill.setAttribute('data-panel', 'share');
    sharePill.style.cssText =
      'left: 16px; top: 88px; width: 120px; height: 34px; border-radius: 999px;';
    sharePill.textContent = 'Share';

    const hiddenPanel = document.createElement('div');
    hiddenPanel.className = 'aw-panel';
    hiddenPanel.setAttribute('data-panel', 'hidden-drawer');
    hiddenPanel.hidden = true;

    ui.append(telemetry, sharePill, hiddenPanel);
    document.body.appendChild(ui);
    cleanupEls.push(ui);

    return { ui, telemetry, btn, sharePill, hiddenPanel };
  }

  it('preserves accessible DOM backdrop and keyboard focus in fallback mode on standard Chromium', () => {
    const { ui, telemetry, btn } = mountTestHud();
    const bareCanvas = document.createElement('canvas');
    document.body.appendChild(bareCanvas);
    cleanupEls.push(bareCanvas);

    const ctrl = createGlassHudController({
      doc: document,
      root: ui,
      canvas: bareCanvas,
      spec: SPEC,
      forcedUnsupported: true,
    });
    cleanupCtrls.push(ctrl);

    const state = ctrl.getState();
    expect(state.mode).toBe('dom-fallback');
    expect(state.compositingActive).toBe(false);
    expect(state.trackedPanelCount).toBe(2);

    const cs = getComputedStyle(telemetry);
    expect(cs.backdropFilter).toContain('blur');
    btn.focus();
    expect(document.activeElement).toBe(btn);
  });

  it('bridges ElementImage frames over real MessageChannel, toggles CSS backdrop suppression cleanly, and falls back on runtime throw', async () => {
    const { ui, telemetry, sharePill } = mountTestHud();

    // Stub Chrome HTML-in-Canvas capabilities on a dedicated <canvas> for live Chromium test coverage.
    Object.defineProperty(globalThis, 'GPUQueue', {
      configurable: true,
      writable: true,
      value: { prototype: { drawElementImageToTexture: vi.fn() } },
    });

    // Pre-create real Transferable ImageBitmaps so Chromium's real MessageChannel structured clone
    // genuinely transfers ownership across ports without DataCloneError.
    const transferablePool: ImageBitmap[] = [];
    for (let i = 0; i < 8; i++) {
      transferablePool.push(await createImageBitmap(new ImageData(2, 2)));
    }
    const nextTransferable = (): ImageBitmap => {
      const bmp = transferablePool.pop();
      if (!bmp) throw new Error('transferable pool exhausted');
      return bmp;
    };

    const canvas = document.createElement('canvas') as HTMLCanvasElement & {
      content?: string;
      requestPaint?: () => void;
      captureElementImage?: (el: Element) => ImageBitmap;
    };
    canvas.setAttribute('content', 'drawable');
    canvas.content = 'drawable';
    let failCapture = false;
    canvas.requestPaint = vi.fn(() => {
      canvas.dispatchEvent(new Event('paint'));
    });
    canvas.captureElementImage = vi.fn(() => {
      if (failCapture) throw new Error('element capture failed');
      return nextTransferable();
    });
    document.body.appendChild(canvas);
    cleanupEls.push(canvas);

    const channel = new MessageChannel();
    cleanupPorts.push(channel.port1, channel.port2);
    const scopeListeners = new Set<(ev: MessageEvent) => void>();
    const scope: Pick<WorkerScope, 'addEventListener'> = {
      addEventListener(_type, fn) {
        scopeListeners.add(fn as (ev: MessageEvent) => void);
      },
    };
    const drawTex = vi.fn();
    const mockDevice = {
      createTexture: vi.fn((d: { size: { width: number; height: number } }) => ({
        width: d.size.width,
        height: d.size.height,
        destroy: vi.fn(),
        createView: vi.fn(() => ({})),
      })),
      queue: { drawElementImageToTexture: drawTex },
    } as unknown as GPUDevice;

    let bridgePanels: readonly GlassHudPassPanelInput[] = [];
    const mockPass: GlassHudPassLike & {
      order: number;
      init: () => Promise<void>;
      setRing: (spec: typeof SPEC) => void;
      encode: () => void;
      destroy: () => void;
    } = {
      name: 'glass-hud',
      order: 870,
      device: mockDevice,
      async init() {},
      setRing() {},
      encode() {},
      destroy() {},
      setPanels: (panels) => {
        bridgePanels = panels;
      },
    };

    const hooks = attachGlassHudRenderBridge(scope);
    for (const fn of scopeListeners) {
      fn({ data: { __arcwardGlassHudPort: true, port: channel.port2 } } as unknown as MessageEvent);
    }
    hooks.onRing?.(SPEC);
    hooks.onPasses?.([mockPass], SPEC);

    const ctrl = createGlassHudController({
      doc: document,
      root: ui,
      surfaceCanvas: canvas,
      renderPort: channel.port1,
      spec: SPEC,
      minPaintIntervalMs: 0,
    });
    cleanupCtrls.push(ctrl);

    // Allow real MessageChannel turn to deliver `uploadPanel` & `setPanels`.
    await waitUntil(
      () => bridgePanels.length === 2 && ctrl.getState().compositingActive,
      10_000,
      () => ctrl.tick(),
    );

    const activeState = ctrl.getState();
    expect(activeState.mode).toBe('active');
    expect(activeState.compositingActive).toBe(true);
    expect(activeState.uploadedPanelCount).toBe(2);
    expect(telemetry.getAttribute(GLASS_HUD_PANEL_COMPOSITED_ATTR)).toBe('true');
    expect(sharePill.getAttribute(GLASS_HUD_PANEL_COMPOSITED_ATTR)).toBe('true');
    expect(getComputedStyle(telemetry).backgroundColor).toBe('rgba(0, 0, 0, 0)');
    expect(getComputedStyle(telemetry).backdropFilter).toBe('none');
    expect(bridgePanels).toHaveLength(2);
    expect(drawTex).toHaveBeenCalledTimes(2);

    // Clean View suppresses compositing + restores idle 0-panel GPU pass state.
    // Flush microtasks so MutationObserver marks PanelTracker dirty deterministically before
    // ticking (avoids racing ResizeObserver delivery), and keep ticking across polls under load.
    document.documentElement.classList.add('aw-clean');
    await Promise.resolve();
    ctrl.getSnapshot();
    ctrl.tick();
    await waitUntil(
      () => ctrl.getState().mode === 'clean-suppressed' && bridgePanels.length === 0,
      10_000,
      () => ctrl.tick(),
    );
    expect(ctrl.getState().mode).toBe('clean-suppressed');
    expect(telemetry.hasAttribute(GLASS_HUD_PANEL_COMPOSITED_ATTR)).toBe(false);
    expect(bridgePanels).toHaveLength(0);

    document.documentElement.classList.remove('aw-clean');
    await Promise.resolve();
    ctrl.tick();
    await waitUntil(
      () => ctrl.getState().mode === 'active' && bridgePanels.length === 2,
      10_000,
      () => ctrl.tick(),
    );
    expect(ctrl.getState().mode).toBe('active');

    // Runtime throw inside captureElementImage must drop instantaneously to DOM fallback.
    failCapture = true;
    ctrl.markPanelDirty('telemetry');
    await waitUntil(() => ctrl.getState().mode === 'dom-fallback');
    expect(ctrl.getState().mode).toBe('dom-fallback');
    expect(ctrl.getState().compositingActive).toBe(false);
    expect(telemetry.hasAttribute(GLASS_HUD_PANEL_COMPOSITED_ATTR)).toBe(false);
    expect(getComputedStyle(telemetry).backdropFilter).toContain('blur');

    channel.port1.close();
    channel.port2.close();
    expect(RK.length).toBeGreaterThan(0);
  });
});
