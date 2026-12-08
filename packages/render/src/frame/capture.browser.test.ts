import type { RenderPass } from '@arcward/core';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { PassEntry } from './passes.ts';
import { Renderer } from './renderer.ts';

function solidColorPass(r: number, g: number, b: number): PassEntry {
  const pass: RenderPass = {
    name: 'test-capture-fill',
    order: 100,
    async init() {},
    setRing() {},
    encode(ctx) {
      const rp = ctx.encoder.beginRenderPass({
        colorAttachments: [
          {
            view: ctx.colorView,
            clearValue: { r, g, b, a: 1 },
            loadOp: 'clear',
            storeOp: 'store',
          },
        ],
      });
      rp.end();
    },
    destroy() {},
  };
  return {
    id: 'test-capture-fill',
    module: {
      default: () => pass,
    },
  };
}

describe('Renderer.captureOneShot (#251)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders native 1x, supersampled 2x, and maxDim-clamped RGBA8 frames and restores live output size', async () => {
    const r = new Renderer({
      size: { width: 160, height: 90 },
      passes: [solidColorPass(0.6, 0.25, 0.1)],
      flags: new Set(),
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(debugRing());
    await r.start();

    const oneX = await r.captureOneShot({ scale: 1 });
    expect(oneX.width).toBe(160);
    expect(oneX.height).toBe(90);
    expect(oneX.rgba.byteLength).toBe(160 * 90 * 4);
    // Warm tint passes tone mapping with R > G > B and opaque alpha.
    expect(oneX.rgba[0]).toBeGreaterThan(oneX.rgba[1] ?? 255);
    expect(oneX.rgba[1]).toBeGreaterThan(oneX.rgba[2] ?? 255);
    expect(oneX.rgba[3]).toBe(255);

    const twoX = await r.captureOneShot({ scale: 2 });
    expect(twoX.width).toBe(320);
    expect(twoX.height).toBe(180);
    expect(twoX.rgba.byteLength).toBe(320 * 180 * 4);
    expect(twoX.rgba[0]).toBeGreaterThan(twoX.rgba[2] ?? 255);

    const clamped = await r.captureOneShot({ scale: 2, maxDim: 200 });
    expect(clamped.width).toBe(200);
    expect(clamped.height).toBe(113);

    // Subsequent live frame immediately uses the original 160x90 output dimensions.
    let liveW = 0;
    let liveH = 0;
    const remove = r.addPostToneMapHook((_enc, _view, tex) => {
      liveW = tex.width;
      liveH = tex.height;
    });
    r.frame();
    remove();
    expect(liveW).toBe(160);
    expect(liveH).toBe(90);
  });

  it('rejects concurrent captureOneShot requests cleanly', async () => {
    const r = new Renderer({
      size: { width: 64, height: 64 },
      passes: [solidColorPass(0.2, 0.4, 0.8)],
      flags: new Set(),
      quality: 'high',
    });
    renderers.push(r);
    await r.start();

    const first = r.captureOneShot({ scale: 1 });
    await expect(r.captureOneShot({ scale: 1 })).rejects.toThrow(/already in progress/i);
    const result = await first;
    expect(result.width).toBe(64);
    expect(result.height).toBe(64);
  });
});
