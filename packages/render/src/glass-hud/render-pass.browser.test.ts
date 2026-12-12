// Chromium WebGPU integration tests for `GlassHudRenderPass` mounted inside real `Renderer`
// (Slice 2B-Render, `#5378`, Design 66): verifies post-tonemap frosted backdrop refraction,
// zero-panel fast-skip, zero GPU validation errors, and clean resize/destroy lifecycle.
import type { FrameContext, RenderPass } from '@arcward/core';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { createGlassHudRenderPass, type GlassHudRenderPass } from './render-pass.ts';

const W = 256;
const H = 128;

async function hasWebGpu(): Promise<boolean> {
  return Boolean(await navigator.gpu?.requestAdapter());
}

async function waitFor(pred: () => boolean, ms = 15_000): Promise<void> {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) throw new Error('timed out waiting for Renderer');
    await new Promise((res) => setTimeout(res, 2));
  }
}

function makeBrightSkyStubPass(r: number, g: number, b: number): RenderPass {
  return {
    name: 'sky-backdrop-stub',
    order: 100,
    async init() {},
    setRing() {},
    encode(ctx: FrameContext) {
      const pass = ctx.encoder.beginRenderPass({
        label: 'sky-backdrop-stub',
        colorAttachments: [
          {
            view: ctx.colorView,
            loadOp: 'clear',
            clearValue: { r, g, b, a: 1 },
            storeOp: 'store',
          },
        ],
      });
      pass.end();
    },
    destroy() {},
  };
}

function createWhiteTextPanelTexture(device: GPUDevice, w: number, h: number): GPUTexture {
  const bytes = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const inGlyph = x >= w * 0.2 && x < w * 0.8 && y >= h * 0.3 && y < h * 0.7;
      if (inGlyph) {
        bytes[i] = 242;
        bytes[i + 1] = 246;
        bytes[i + 2] = 252;
        bytes[i + 3] = 255;
      }
    }
  }
  const tex = device.createTexture({
    label: 'glass-hud-test-panel',
    size: [w, h, 1],
    format: 'rgba8unorm',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  device.queue.writeTexture({ texture: tex }, bytes, { bytesPerRow: w * 4 }, [w, h, 1]);
  return tex;
}

describe('GlassHudRenderPass in real Renderer (WebGPU, Design 66, #5378)', () => {
  const cleanup: Array<() => void> = [];
  afterEach(() => {
    while (cleanup.length > 0) cleanup.pop()?.();
  });

  it('composites frosted glass HUD post-tonemap over live HDR scene, skips clean idle frames, and survives resize/destroy with zero validation errors', async (t) => {
    if (!(await hasWebGpu())) return t.skip();

    const gpuErrors: string[] = [];
    const glassPass: GlassHudRenderPass = createGlassHudRenderPass();
    const skyPass = makeBrightSkyStubPass(2.4, 2.2, 1.9);
    const view = new FakeView();
    view.set({ ts0: 0, s: 0, u: 0, h: 12, yaw: 0, pitch: 0, fovRad: 1.2 }, true);

    const renderer = new Renderer({
      size: { width: W, height: H },
      readable: true,
      flags: new Set(),
      quality: 'low',
      view,
      input: null,
      passes: [
        { id: 'sky-backdrop-stub', module: { default: () => skyPass } },
        { id: 'glass-hud', module: { default: () => glassPass } },
      ],
      onFatal: (reason) => gpuErrors.push(reason),
    });
    cleanup.push(() => renderer.destroy());

    await renderer.start();
    const device = renderer.device;
    expect(device).not.toBeNull();
    if (!device) return;
    device.pushErrorScope('validation');

    renderer.setRing(debugRing());
    await waitFor(() => renderer.stats.passes.includes('glass-hud'));

    // 1. Idle (0 panels): draws 0 GPU calls while background tonemap still brightens sky.
    const idleShot = await captureFrame(renderer);
    expect(glassPass.stats.skipReason).toBe('empty');
    expect(glassPass.stats.drawCalls).toBe(0);
    const skyCornerIdx = (4 * W + 4) * 4;
    expect(idleShot.rgba[skyCornerIdx] ?? 0).toBeGreaterThan(200);

    // 2. Active panel composited post-tonemap with frosted glass backing & crisp foreground glyphs.
    const panelTex = createWhiteTextPanelTexture(device, 120, 48);
    cleanup.push(() => panelTex.destroy());
    glassPass.setPanels([
      {
        id: 'telemetry',
        rectPx: { x: 24, y: 20, width: 120, height: 48 },
        texture: panelTex,
      },
    ]);

    const activeShot = await captureFrame(renderer);
    expect(glassPass.stats.skipReason).toBe('ok');
    expect(glassPass.stats.drawn).toBe(1);
    expect(glassPass.stats.drawCalls).toBe(1);

    // Panel dark glass backing darkens blinding HDR sky to preserve readable contrast.
    const glassEdgeIdx = (24 * W + 30) * 4;
    expect(activeShot.rgba[glassEdgeIdx] ?? 255).toBeLessThan(idleShot.rgba[skyCornerIdx] ?? 0);
    // Foreground text inside panel remains bright and clearly above dark glass scrim.
    const glyphIdx = (44 * W + 84) * 4;
    expect(activeShot.rgba[glyphIdx] ?? 0).toBeGreaterThan(activeShot.rgba[glassEdgeIdx] ?? 255);

    // 3. Resize + re-render + clear back to empty 0-draw idle state.
    renderer.resize(320, 160, 1);
    await captureFrame(renderer);
    expect(glassPass.stats.drawn).toBe(1);

    glassPass.setPanels([]);
    renderer.frame(200);
    expect(glassPass.stats.skipReason).toBe('empty');
    expect(glassPass.stats.drawCalls).toBe(0);

    const validationErr = await device.popErrorScope();
    expect(validationErr).toBeNull();
    expect(gpuErrors).toEqual([]);
  });
});
