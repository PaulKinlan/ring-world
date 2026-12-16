import { PASS_ORDER, type RenderPass } from '@arcward/core';
import { expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { surveyRidge } from './ridge.ts';
import { ridgePass } from './ridge-pass.ts';

it('renders both fins at 1 km with open sky and respects opaque depth', async (t) => {
  if (!navigator.gpu) return t.skip();
  const ring = debugRing();
  const site = surveyRidge(ring, 35, 0, () => 30);
  if (!site) throw new Error('missing flat site');
  const tower = ridgePass(ring, site);
  let depth = 0;
  const backdrop: RenderPass = {
    name: 'backdrop',
    order: PASS_ORDER.terrain,
    async init() {},
    setRing() {},
    destroy() {},
    encode(ctx) {
      ctx.encoder
        .beginRenderPass({
          colorAttachments: [
            {
              view: ctx.colorView,
              loadOp: 'clear',
              storeOp: 'store',
              clearValue: { r: 0.5, g: 0.7, b: 1, a: 1 },
            },
          ],
          depthStencilAttachment: {
            view: ctx.depthView,
            depthLoadOp: 'clear',
            depthStoreOp: 'store',
            depthClearValue: depth,
          },
        })
        .end();
    },
  };
  const view = new FakeView();
  const width = 320,
    height = 180;
  view.set(
    { ts0: 0, s: site.s + 1000, u: site.u, h: 60, yaw: Math.PI, pitch: 0, fovRad: 0.1, timeS: 1 },
    true,
  );
  const errors: string[] = [];
  const renderer = new Renderer({
    size: { width, height },
    view,
    flags: new Set(),
    quality: 'low',
    passes: [
      { id: 'backdrop', module: { default: () => backdrop } },
      { id: 'ridge', module: { default: () => tower } },
    ],
    onFatal: (m) => errors.push(m),
  });
  try {
    renderer.setRing(ring);
    await renderer.start();
    await vi.waitFor(() => expect(renderer.stats.passes).toContain('ridge'), { timeout: 15000 });
    const visible = (await captureFrame(renderer)).rgba.slice();
    depth = 1;
    const hidden = (await captureFrame(renderer)).rgba;
    const counts: [number, number, number] = [0, 0, 0];
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        const k = (y * width + x) * 4;
        if (Math.abs((visible[k] as number) - (hidden[k] as number)) < 8) continue;
        if (x < width / 2 - 2) counts[0]++;
        else if (x > width / 2 + 2) counts[1]++;
        else if (y < height / 2 - 8) counts[2]++;
      }
    expect(counts[0]).toBeGreaterThan(50);
    expect(counts[1]).toBeGreaterThan(50);
    expect(counts[2]).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    renderer.destroy();
  }
});
