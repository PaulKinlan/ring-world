import { PASS_ORDER, type RenderPass } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import createSkyTrailsPass, { flag, SKY_TRAILS_PASS_ORDER, type SkyTrailsPass } from './pass.ts';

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

describe('SkyTrailsPass (WebGPU, ?flags=sky-trails)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders curved orbital cargo contrails & glider arcs on Metal 3, honors dormant/reducedMotion/occlusion, and coalesces cleanly', async () => {
    const all = discoverPasses();
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'sky-trails')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'sky-trails')).toBe(true);
    expect(SKY_TRAILS_PASS_ORDER).toBe(PASS_ORDER.clouds + 38);

    const ring = { ...debugRing(), seed: 736888n };
    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 40,
        yaw: 0,
        pitch: 0.14,
        fovRad: 1.15,
        timeS: 8.5,
      },
      true,
    );

    const sampleNodes = [
      {
        pos: { ts0: 0, s: 18_000, u: -800, h: 4_800 },
        tanS: 0.94,
        tanU: 0.34,
        tanH: 0.02,
        lengthM: 28_000,
        widthM: 150,
        curveU: 1_200,
        intensity: 1.35,
        kind: 'cargo' as const,
        phaseSeed: 0.3,
      },
      {
        pos: { ts0: 0, s: 7_500, u: 600, h: 1_850 },
        tanS: 0.88,
        tanU: -0.46,
        tanH: 0.05,
        lengthM: 11_000,
        widthM: 80,
        curveU: -650,
        intensity: 1.25,
        kind: 'glider' as const,
        phaseSeed: 1.1,
      },
    ];

    const pass = createSkyTrailsPass() as SkyTrailsPass;
    pass.setNodes(sampleNodes);
    pass.setActive(false);

    const r = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'sky-trails', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();

    // 1. Dormant pass skips with zero draws and zero pixels.
    const dormantFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(0);
    expect(pass.lastSkipReason).toBe('inactive');
    expect(sumRgb(dormantFrame.rgba)).toBe(0);

    // 2. Active sky trails render visibly.
    pass.setActive(true);
    const activeFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(2);
    expect(pass.lastSkipReason).toBe('ok');
    expect(sumRgb(activeFrame.rgba)).toBeGreaterThan(200);

    // 3. Reduced motion freezes shimmer cleanly without dropping visible trails.
    pass.setReducedMotion(true);
    const calmFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(2);
    expect(sumRgb(calmFrame.rgba)).toBeGreaterThan(200);
    pass.setReducedMotion(false);

    // 4. Out-of-range trails (> 220 km) are skipped cleanly with zero GPU draws.
    pass.setNodes([
      {
        pos: { ts0: 0, s: 320_000, u: 0, h: 8_000 },
        tanS: 1,
        tanU: 0,
        tanH: 0,
        lengthM: 20_000,
        widthM: 80,
        curveU: 0,
        intensity: 1.2,
        kind: 'cargo',
      },
    ]);
    const farFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(0);
    expect(pass.lastSkipReason).toBe('out-of-range');
    expect(sumRgb(farFrame.rgba)).toBe(0);

    // 5. Reversed-Z near depth occluder masks sky trails cleanly.
    const occludedPass = createSkyTrailsPass() as SkyTrailsPass;
    occludedPass.setNodes(sampleNodes);
    const occluded = new Renderer({
      size: { width: 96, height: 54 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-near-occluder', module: { default: () => nearDepthOccluderPass() } },
        { id: 'sky-trails', module: { default: () => occludedPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(occluded);
    occluded.setRing(ring);
    await occluded.start();

    const occFrame = await captureFrame(occluded);
    expect(occludedPass.lastInstanceCount).toBe(2);
    expect(sumRgb(occFrame.rgba)).toBe(0);

    // 6. Coalescing into preceding depthless pass (Clouds order) + real GPU budget check.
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
    const coalPass = createSkyTrailsPass() as SkyTrailsPass;
    coalPass.setNodes(sampleNodes);
    const rCoal = new Renderer({
      size: { width: 128, height: 72 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-depthless-clouds-host', module: { default: () => depthlessHost() } },
        { id: 'sky-trails', module: { default: () => coalPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rCoal);
    rCoal.setRing(ring);
    await rCoal.start();

    const coalFrame = await captureFrame(rCoal);
    expect(coalPass.lastCoalesced).toBe(true);
    expect(sumRgb(coalFrame.rgba)).toBeGreaterThan(100);

    const m = await measureBudget(() => rCoal.frame(), { rounds: 5, warmups: 1, pauseMs: 10 });
    expect(m.normalisedMs).toBeLessThan(50);

    pass.destroy();
    pass.destroy();
    occludedPass.destroy();
    coalPass.destroy();
  });
});
