import type { RenderPass } from '@arcward/core';
import { PASS_ORDER } from '@arcward/core';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { MICRO_LIFE_HIGH_COUNT } from './config.ts';
import createMicroLife, { flag, MICRO_LIFE_PASS_ORDER, type MicroLifePass } from './pass.ts';

function sumRgb(rgba: Uint8Array): number {
  let total = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    total += (rgba[i] ?? 0) + (rgba[i + 1] ?? 0) + (rgba[i + 2] ?? 0);
  }
  return total;
}

function nearDepthOccluderPass(): RenderPass {
  return {
    name: 'test-near-occluder',
    order: 200,
    async init() {},
    setRing() {},
    encode(ctx) {
      // Reversed-Z depth 0.99 represents an opaque wall right in front of the camera (~0.05 m),
      // occluding every airborne micro-life particle behind it.
      const rp = ctx.encoder.beginRenderPass({
        colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
        depthStencilAttachment: {
          view: ctx.depthView,
          depthClearValue: 0.99,
          depthLoadOp: 'clear',
          depthStoreOp: 'store',
        },
      });
      rp.end();
    },
    destroy() {},
  };
}

describe('MicroLifePass (WebGPU, #192 PR 2)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('is auto-discovered strictly behind ?flags=micro-life at order between clouds and resolve', () => {
    const all = discoverPasses();
    const entry = all.find((p) => p.id === 'micro-life');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(flag);
    expect(MICRO_LIFE_PASS_ORDER).toBeGreaterThan(PASS_ORDER.clouds);
    expect(MICRO_LIFE_PASS_ORDER).toBeLessThan(PASS_ORDER.resolve);
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'micro-life')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'micro-life')).toBe(true);
  });

  it('renders dusk fireflies and sunlit pollen on atmospheric rings, skips vacuum rings, and honours reversed-Z occlusion', async () => {
    const ring = { ...debugRing(), seed: 424242n };
    const vacuumRing = { ...ring, atmosphere: { ...ring.atmosphere, density: 0 } };

    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 120,
        u: 40,
        h: 4,
        yaw: 0.25,
        pitch: 0.05,
        fovRad: 1.15,
        timeS: 14.2,
      },
      true,
    );

    const pass = createMicroLife() as MicroLifePass;
    const r = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'micro-life', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(vacuumRing);
    await r.start();

    // 1. Vacuum ring fast-path: zero instances drawn and zero added energy.
    const vacFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(0);
    expect(sumRgb(vacFrame.rgba)).toBe(0);

    // 2. Atmospheric night fireflies draw cleanly in a single instanced call.
    r.setRing(ring);
    pass.setDebugOverride({ skyLight: 0.02, sunVisible: 0, gustStrength: 0.25 });
    const nightFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(MICRO_LIFE_HIGH_COUNT);
    expect(sumRgb(nightFrame.rgba)).toBeGreaterThan(150);

    // 3. Atmospheric daylight pollen + wind debris draw cleanly too.
    pass.setDebugOverride({ skyLight: 0.95, sunVisible: 1, gustStrength: 0.8 });
    const dayFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(MICRO_LIFE_HIGH_COUNT);
    expect(sumRgb(dayFrame.rgba)).toBeGreaterThan(40);

    // 4. Warm CPU encode stays well under 0.5 ms (10x rule-9 guard < 50 ms).
    const samples: number[] = [];
    for (let i = 0; i < 12; i++) {
      const t0 = performance.now();
      r.frame();
      samples.push(performance.now() - t0);
    }
    samples.sort((a, b) => a - b);
    const medianMs = samples[Math.floor(samples.length / 2)] ?? 0;
    console.log(`[micro-life] warm frame CPU median ${medianMs.toFixed(3)} ms`);
    expect(medianMs).toBeLessThan(50);

    // 5. Reversed-Z near occluder (depth = 0.99) occludes every particle cleanly.
    const occPass = createMicroLife() as MicroLifePass;
    const rOcc = new Renderer({
      size: { width: 96, height: 54 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-near-occluder', module: { default: () => nearDepthOccluderPass() } },
        { id: 'micro-life', module: { default: () => occPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rOcc);
    rOcc.setRing(ring);
    await rOcc.start();
    occPass.setDebugOverride({ skyLight: 0.02, sunVisible: 0, gustStrength: 0.5 });
    const occFrame = await captureFrame(rOcc);
    expect(sumRgb(occFrame.rgba)).toBe(0);
  });

  it('coalesces into preceding depthless Clouds-order pass, preserves reversed-Z occlusion, and skips coalescing when hasDepth=true (#736 PR 2/2)', async () => {
    const ring = { ...debugRing(), seed: 424242n };
    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 120,
        u: 40,
        h: 4,
        yaw: 0.25,
        pitch: 0.05,
        fovRad: 1.15,
        timeS: 14.2,
      },
      true,
    );

    const depthlessHost = (): RenderPass => ({
      name: 'test-depthless-clouds-host',
      order: PASS_ORDER.clouds,
      async init() {},
      setRing() {},
      encode(ctx) {
        const rp = ctx.encoder.beginRenderPass({
          label: 'depthless-host',
          colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
        });
        rp.end();
      },
      destroy() {},
    });

    const depthHost = (): RenderPass => ({
      name: 'test-depth-atmo-host',
      order: PASS_ORDER.atmosphere,
      async init() {},
      setRing() {},
      encode(ctx) {
        const rp = ctx.encoder.beginRenderPass({
          label: 'depth-host',
          colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
          depthStencilAttachment: { view: ctx.depthView, depthReadOnly: true },
        });
        rp.end();
      },
      destroy() {},
    });

    // 1. Depthless host (matches CloudsPass composite) + unoccluded MicroLifePass.
    const passNoDepth = createMicroLife() as MicroLifePass;
    const rNoDepth = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-depthless-clouds-host', module: { default: depthlessHost } },
        { id: 'micro-life', module: { default: () => passNoDepth, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rNoDepth);
    rNoDepth.setRing(ring);
    await rNoDepth.start();
    passNoDepth.setDebugOverride({ skyLight: 0.02, sunVisible: 0, gustStrength: 0.25 });
    const noDepthFrame = await captureFrame(rNoDepth);
    expect(passNoDepth.lastCoalesced).toBe(true);
    expect(passNoDepth.lastInstanceCount).toBe(MICRO_LIFE_HIGH_COUNT);
    expect(sumRgb(noDepthFrame.rgba)).toBeGreaterThan(150);

    // 2. Depthless host + near occluder (0.99): texture_depth_2d read still occludes all particles.
    const passNoDepthOcc = createMicroLife() as MicroLifePass;
    const rNoDepthOcc = new Renderer({
      size: { width: 96, height: 54 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-near-occluder', module: { default: () => nearDepthOccluderPass() } },
        { id: 'test-depthless-clouds-host', module: { default: depthlessHost } },
        { id: 'micro-life', module: { default: () => passNoDepthOcc, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rNoDepthOcc);
    rNoDepthOcc.setRing(ring);
    await rNoDepthOcc.start();
    passNoDepthOcc.setDebugOverride({ skyLight: 0.02, sunVisible: 0, gustStrength: 0.5 });
    const noDepthOccFrame = await captureFrame(rNoDepthOcc);
    expect(passNoDepthOcc.lastCoalesced).toBe(true);
    expect(sumRgb(noDepthOccFrame.rgba)).toBe(0);

    // 3. Depth-attached host (hasDepth=true): falls back safely without validation errors.
    const passDepth = createMicroLife() as MicroLifePass;
    const rDepth = new Renderer({
      size: { width: 96, height: 54 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-near-occluder', module: { default: () => nearDepthOccluderPass() } },
        { id: 'test-depth-atmo-host', module: { default: depthHost } },
        { id: 'micro-life', module: { default: () => passDepth, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rDepth);
    rDepth.setRing(ring);
    await rDepth.start();
    passDepth.setDebugOverride({ skyLight: 0.02, sunVisible: 0, gustStrength: 0.5 });
    const depthOccFrame = await captureFrame(rDepth);
    expect(passDepth.lastCoalesced).toBe(false);
    expect(sumRgb(depthOccFrame.rgba)).toBe(0);
  });
});
