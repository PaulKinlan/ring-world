// Real Chromium browser tests for `ui-world-screen-surface` (#4897, design 44).
// Verifies unsupported plain-panel fallback, live DOM pointer hit-testing by UV across real CSS
// layout boxes, focus/blur keyboard handoff, `.aw-clean` hiding, and clean DOM removal on dispose.
import { afterEach, describe, expect, it } from 'vitest';
import { createWorldScreen } from './index.ts';

const disposers: Array<() => void> = [];

afterEach(() => {
  for (const fn of disposers.splice(0)) fn();
});

describe('world-screens browser behavior (#4897)', () => {
  it('opens fallback panel on unsupported/forcedUnsupported hosts with exact element and cleans up on dispose', () => {
    const card = document.createElement('div');
    card.style.cssText =
      'display:flex;flex-direction:column;gap:12px;width:320px;height:240px;padding:12px;box-sizing:border-box';
    const btnA = document.createElement('button');
    btnA.id = 'ws-btn-a';
    btnA.type = 'button';
    btnA.style.cssText = 'height:48px;width:100%';
    btnA.textContent = 'First Action';
    const btnB = document.createElement('button');
    btnB.id = 'ws-btn-b';
    btnB.type = 'button';
    btnB.style.cssText = 'height:48px;width:100%;margin-top:auto';
    btnB.textContent = 'Second Action';
    card.append(btnA, btnB);

    let aClicks = 0;
    let bClicks = 0;
    btnA.addEventListener('click', () => {
      aClicks++;
    });
    btnB.addEventListener('click', () => {
      bClicks++;
    });

    const screen = createWorldScreen({
      element: card,
      widthPx: 320,
      heightPx: 240,
      title: 'Test Surface',
      forcedUnsupported: true,
    });
    disposers.push(() => screen.dispose());

    expect(screen.supported).toBe(false);
    expect(screen.panelOpen).toBe(true);
    expect(screen.textureSource).toBeNull();
    expect(card.isConnected).toBe(true);

    const panel = document.querySelector<HTMLElement>(`[data-world-screen-panel="${screen.id}"]`);
    expect(panel).not.toBeNull();
    expect(panel?.contains(card)).toBe(true);

    // Hit top button (around y = 36 / 240 = 0.15) vs bottom button (around y = 204 / 240 = 0.85).
    const hitA = screen.pointerAt(0.5, 0.15, 'click');
    expect(hitA).toBe(btnA);
    expect(aClicks).toBe(1);
    expect(bClicks).toBe(0);

    const hitB = screen.pointerAt(0.5, 0.85, 'click');
    expect(hitB).toBe(btnB);
    expect(bClicks).toBe(1);

    // Focus/blur moves real Chromium activeElement into and out of card.
    expect(screen.focus()).toBe(true);
    expect(card.contains(document.activeElement)).toBe(true);
    expect(screen.blur()).toBe(true);
    expect(card.contains(document.activeElement)).toBe(false);

    screen.dispose();
    expect(card.isConnected).toBe(false);
    expect(document.querySelector(`[data-world-screen-panel="${screen.id}"]`)).toBeNull();
  });

  it('forwards pointer input to inputs and hides fallback panel during .aw-clean', () => {
    const cleanRoot = document.createElement('div');
    cleanRoot.className = 'aw-ui';
    document.body.append(cleanRoot);
    disposers.push(() => cleanRoot.remove());

    const card = document.createElement('div');
    card.style.cssText =
      'display:grid;place-items:center;width:280px;height:160px;padding:12px;box-sizing:border-box';
    const input = document.createElement('input');
    input.type = 'text';
    input.placeholder = 'Notes';
    input.style.cssText = 'width:220px;height:40px';
    card.append(input);

    const screen = createWorldScreen({
      element: card,
      widthPx: 280,
      heightPx: 160,
      forcedUnsupported: true,
    });
    disposers.push(() => screen.dispose());

    const panel = document.querySelector<HTMLElement>(`[data-world-screen-panel="${screen.id}"]`);
    expect(panel).not.toBeNull();
    expect(getComputedStyle(panel as HTMLElement).display).not.toBe('none');

    cleanRoot.classList.add('aw-clean');
    expect(getComputedStyle(panel as HTMLElement).display).toBe('none');
    cleanRoot.classList.remove('aw-clean');
    expect(getComputedStyle(panel as HTMLElement).display).not.toBe('none');

    const hitInput = screen.pointerAt(0.5, 0.5, 'click');
    expect(hitInput).toBe(input);
    expect(document.activeElement).toBe(input);
  });

  it('draws a live 512x384 element into a WebGPU texture on HTML-in-canvas Chromium builds', async () => {
    const adapter = await navigator.gpu?.requestAdapter();
    const device = await adapter?.requestDevice();
    if (!adapter || !device) return;

    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 384;
    const gpuCtx = canvas.getContext('webgpu');
    gpuCtx?.configure({
      device,
      format: navigator.gpu.getPreferredCanvasFormat(),
      alphaMode: 'premultiplied',
    });
    document.body.append(canvas);
    disposers.push(() => canvas.remove());

    const card = document.createElement('div');
    card.style.cssText = 'width:512px;height:384px;background:#204060;color:#fff;padding:16px;';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.style.cssText = 'width:200px;height:48px;';
    btn.textContent = 'Activate';
    card.append(btn);

    const screen = createWorldScreen({
      element: card,
      widthPx: 512,
      heightPx: 384,
      canvas,
      title: 'GPU Texture Card',
    });
    disposers.push(() => screen.dispose());

    if (!screen.supported || !screen.textureSource) {
      expect(screen.route).toBe('panel-fallback');
      return;
    }

    const tex = device.createTexture({
      size: [512, 384, 1],
      format: 'rgba8unorm',
      usage:
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.COPY_DST |
        GPUTextureUsage.RENDER_ATTACHMENT,
    });
    disposers.push(() => tex.destroy());

    let drewOk = false;
    await new Promise<void>((resolve) => {
      const stop = screen.textureSource?.onUpdate(() => {
        drewOk = screen.textureSource?.drawToTexture(device.queue, tex) ?? false;
        stop?.();
        resolve();
      });
      screen.paintNow();
      setTimeout(resolve, 150);
    });

    expect(drewOk).toBe(true);
    expect(screen.panelOpen).toBe(false);

    let clicks = 0;
    btn.addEventListener('click', () => {
      clicks++;
    });
    expect(screen.pointerAt(0.15, 0.08, 'click')).toBe(btn);
    expect(clicks).toBe(1);
  });
});
