// Chromium browser tests for Track D Slice 2A (`apps/web/src/glass-hud/**`, `#5378`, Design 66):
// real DOM layout rects, computed CSS backdrop suppression, keyboard/ARIA preservation under DOM
// fallback, real `MessageChannel` -> `attachGlassHudRenderBridge`, Clean View & runtime fallback.
import {
  FRAME_UNIFORMS_BYTES,
  type FrameContext,
  type RenderPass,
  type WorkerScope,
} from '@arcward/core';
import { createGlassHudRenderPass } from '@arcward/render';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { attachGlassHud } from './boot.ts';
import {
  attachGlassHudRenderBridge,
  createGlassHudController,
  GLASS_HUD_HTML_ACTIVE_ATTR,
  GLASS_HUD_PANEL_COMPOSITED_ATTR,
  type GlassHudPassLike,
  type GlassHudPassPanelInput,
} from './index.ts';
import { attachGlassHudOptionsToggle } from './options-toggle.ts';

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

  it('boots attachGlassHud end-to-end with real WebGPU GlassHudRenderPass, Options toggle, zero validation errors, and clean Clean-View teardown', async () => {
    const adapter = await navigator.gpu?.requestAdapter();
    if (!adapter) return;
    const device = await adapter.requestDevice();

    const { ui, telemetry } = mountTestHud();
    const surfaceCanvas = document.createElement('canvas');
    surfaceCanvas.width = 256;
    surfaceCanvas.height = 128;
    surfaceCanvas.setAttribute('content', 'drawable');
    cleanupEls.push(surfaceCanvas);

    // Paint real ImageBitmaps onto an offscreen canvas so render-bridge uploads into real WebGPU textures.
    const paintSrc = document.createElement('canvas');
    paintSrc.width = 180;
    paintSrc.height = 70;
    const ctx2d = paintSrc.getContext('2d');
    if (ctx2d) {
      ctx2d.fillStyle = 'rgba(240, 248, 255, 0.92)';
      ctx2d.fillRect(8, 8, 160, 48);
    }
    const bitmapPool: ImageBitmap[] = [];
    for (let i = 0; i < 6; i++) {
      bitmapPool.push(await createImageBitmap(paintSrc));
    }

    const requestPaint = vi.fn(() => {
      queueMicrotask(() => surfaceCanvas.dispatchEvent(new Event('paint')));
    });
    const expSurface = surfaceCanvas as HTMLCanvasElement & {
      requestPaint?: () => void;
      captureElementImage?: (el: Element) => ImageBitmap;
    };
    expSurface.requestPaint = requestPaint;
    expSurface.captureElementImage = () => {
      const next = bitmapPool.pop();
      if (!next) throw new Error('bitmap pool exhausted');
      return next;
    };

    const queueProto = GPUQueue.prototype as GPUQueue & {
      drawElementImageToTexture?: (
        src: { readonly source: unknown },
        dst: {
          readonly texture: GPUTexture;
          readonly size?: { readonly width: number; readonly height: number };
        },
      ) => void;
    };
    const prevProtoDraw = Object.getOwnPropertyDescriptor(queueProto, 'drawElementImageToTexture');
    queueProto.drawElementImageToTexture = function drawIntoGpuTexture(src, dst) {
      const bmp = src.source as ImageBitmap;
      this.copyExternalImageToTexture({ source: bmp }, { texture: dst.texture }, [
        Math.min(bmp.width, Math.max(1, dst.size?.width ?? bmp.width)),
        Math.min(bmp.height, Math.max(1, dst.size?.height ?? bmp.height)),
      ]);
    };

    const pass = createGlassHudRenderPass();
    await pass.init(device, SPEC);

    const scopeBus = new EventTarget();
    const bridgeHooks = attachGlassHudRenderBridge(
      scopeBus as unknown as Pick<WorkerScope, 'addEventListener'>,
      { onInit() {}, onRing() {}, onPasses() {} },
    );
    bridgeHooks.onInit?.({} as Parameters<NonNullable<typeof bridgeHooks.onInit>>[0]);
    bridgeHooks.onRing?.(SPEC);
    bridgeHooks.onPasses?.([pass as unknown as RenderPass], SPEC);

    const channel = new MessageChannel();
    cleanupPorts.push(channel.port1, channel.port2);

    const optDialog = document.createElement('dialog');
    optDialog.className = 'aw-opt-dialog';
    const optGrid = document.createElement('div');
    optGrid.className = 'aw-opt-grid';
    const optGfx = document.createElement('section');
    optGfx.setAttribute('data-opt-section', 'graphics');
    optGrid.appendChild(optGfx);
    optDialog.appendChild(optGrid);
    document.body.appendChild(optDialog);
    cleanupEls.push(optDialog);

    const navigated: string[] = [];
    const detachOpt = attachGlassHudOptionsToggle({
      doc: document,
      activeFlags: ['glass-hud'],
      getHref: () => 'https://arcward.app/r/amber?flags=glass-hud',
      navigate: (u) => navigated.push(u),
      forcedSupported: true,
    });

    const handle = attachGlassHud(
      { spec: SPEC, onRingChange: () => () => {} },
      {
        doc: document,
        root: ui,
        canvas: surfaceCanvas,
        surfaceCanvas,
        renderPort: channel.port1,
      },
    );
    cleanupCtrls.push({
      dispose() {
        handle.stop();
        detachOpt();
        pass.destroy();
        device.destroy();
        for (const bmp of bitmapPool) bmp.close();
        if (prevProtoDraw) {
          Object.defineProperty(queueProto, 'drawElementImageToTexture', prevProtoDraw);
        } else {
          delete queueProto.drawElementImageToTexture;
        }
      },
    });

    const toggleBtn = optDialog.querySelector('[data-opt-toggle="glass-hud"]') as HTMLButtonElement;
    expect(toggleBtn.textContent).toBe('On');
    expect(toggleBtn.getAttribute('aria-pressed')).toBe('true');

    await waitUntil(
      () =>
        handle.controller.getState().compositingActive &&
        telemetry.getAttribute(GLASS_HUD_PANEL_COMPOSITED_ATTR) === 'true' &&
        pass.device !== null,
      10_000,
      () => handle.controller.tick(),
    );

    // Exercise controller activation before the render bridge drains the queued uploads.
    const setPanels = vi.spyOn(pass, 'setPanels');
    scopeBus.dispatchEvent(
      new MessageEvent('message', {
        data: { __arcwardGlassHudPort: true, port: channel.port2 },
      }),
    );

    await waitUntil(() => setPanels.mock.lastCall?.[0].length === 2);
    setPanels.mockRestore();

    const colorTex = device.createTexture({
      size: [256, 128, 1],
      format: 'bgra8unorm',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    const backdropTex = device.createTexture({
      size: [256, 128, 1],
      format: 'rgba16float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    const frameBuf = device.createBuffer({
      size: FRAME_UNIFORMS_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    device.pushErrorScope('validation');
    const encoder = device.createCommandEncoder();
    const frameCtx = {
      device,
      encoder,
      colorView: colorTex.createView(),
      depthView: backdropTex.createView(),
      frameUniforms: frameBuf,
      ring: SPEC,
      width: 256,
      height: 128,
      dpr: 1,
      timeS: 1,
      quality: 'high',
      view: { ts0: 0, s: 0, u: 0, h: 10, yaw: 0, pitch: 0 },
      outputView: colorTex.createView(),
      outputTexture: colorTex,
      sceneBackdropView: backdropTex.createView(),
      sceneBackdropIsHdr: true,
    } as unknown as FrameContext;
    pass.encode(frameCtx);
    device.queue.submit([encoder.finish()]);
    const gpuErr = await device.popErrorScope();
    expect(gpuErr?.message ?? null).toBeNull();
    expect(pass.stats.skipReason).toBe('ok');
    expect(pass.stats.drawn).toBe(2);
    expect(pass.stats.drawCalls).toBe(2);

    // Clean View suppresses compositing & drops GPU draws to 0 cleanly.
    document.documentElement.classList.add('aw-clean');
    await waitUntil(
      () =>
        handle.controller.getState().mode === 'clean-suppressed' &&
        pass.stats.skipReason === 'inactive',
      10_000,
      () => {
        document.dispatchEvent(new Event('arcward:clean-view'));
        const enc = device.createCommandEncoder();
        pass.encode({ ...frameCtx, encoder: enc });
        enc.finish();
      },
    );
    expect(pass.stats.drawn).toBe(0);

    // Clicking Options toggle navigates back to bare `/` URL without glass-hud.
    toggleBtn.click();
    expect(navigated).toEqual(['/r/amber']);

    colorTex.destroy();
    backdropTex.destroy();
    frameBuf.destroy();
  });
});
