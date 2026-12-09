import { PASS_ORDER, type RenderPass } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { AURORA_SEGMENTS_PER_CURTAIN } from './aurora.ts';
import createRimAuroraPass, { flag, RIM_AURORA_PASS_ORDER, type RimAuroraPass } from './pass.ts';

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

describe('RimAuroraPass (WebGPU, ?flags=rim-aurora)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders high-altitude rimworld aurora curtains on Metal 3, honors dormant/bright-noon/vacuum/reducedMotion/occlusion, and coalesces cleanly', async () => {
    const all = discoverPasses();
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'rim-aurora')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'rim-aurora')).toBe(true);
    expect(RIM_AURORA_PASS_ORDER).toBe(PASS_ORDER.clouds + 30);

    const ring = { ...debugRing(), seed: 736888n };
    const vacuumRing = { ...ring, atmosphere: { ...ring.atmosphere, density: 0 } };
    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 50,
        yaw: 0,
        pitch: 0.14,
        fovRad: 1.15,
        timeS: 9.2,
      },
      true,
    );

    const sampleCurtains = [
      {
        pos: { ts0: 0, s: 2400, u: 0, h: 0 },
        spanS: 2600,
        ribbonHeightM: 1200,
        baseAltitudeM: 120,
        intensity: 1.1,
        palette: 'violet-magenta' as const,
      },
      {
        pos: { ts0: 0, s: 3200, u: 160, h: 0 },
        spanS: 3000,
        ribbonHeightM: 1400,
        baseAltitudeM: 180,
        intensity: 0.95,
        palette: 'emerald-teal' as const,
      },
    ];

    const pass = createRimAuroraPass() as RimAuroraPass;
    pass.setCurtains(sampleCurtains);
    pass.setActivity({ skyLight: 0.18, eclipseBoost: 0.5, activityLevel: 1.0 });

    const r = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'rim-aurora', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(vacuumRing);
    await r.start();

    // 1. Vacuum ring skips cleanly.
    const vacFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(0);
    expect(pass.lastSkipReason).toBe('vacuum');
    expect(sumRgb(vacFrame.rgba)).toBe(0);

    // 2. Dormant setActive(false) emits zero draws on atmospheric ring.
    r.setRing(ring);
    pass.setActive(false);
    const mutedFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(0);
    expect(pass.lastSkipReason).toBe('inactive');
    expect(sumRgb(mutedFrame.rgba)).toBe(0);

    // 3. Bright midday skips with zero GPU draws.
    pass.setActive(true);
    pass.setActivity({ skyLight: 0.99, eclipseBoost: 0, activityLevel: 0.6 });
    const noonFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(0);
    expect(pass.lastSkipReason).toBe('bright-noon');
    expect(sumRgb(noonFrame.rgba)).toBe(0);

    // 4. Twilight / eclipse aurora draws glowing curtains cleanly.
    pass.setActivity({ skyLight: 0.18, eclipseBoost: 0.65, activityLevel: 1.1 });
    const activeFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(2 * AURORA_SEGMENTS_PER_CURTAIN);
    expect(pass.lastSkipReason).toBe('ok');
    expect(sumRgb(activeFrame.rgba)).toBeGreaterThan(80);

    // 5. Reduced motion freezes shimmer while preserving glowing aurora curtains.
    pass.setReducedMotion(true);
    const reducedFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(2 * AURORA_SEGMENTS_PER_CURTAIN);
    expect(sumRgb(reducedFrame.rgba)).toBeGreaterThan(80);

    // 6. Reversed-Z near occluder (depth = 0.99) occludes aurora cleanly.
    const occPass = createRimAuroraPass() as RimAuroraPass;
    occPass.setCurtains(sampleCurtains);
    occPass.setActivity({ skyLight: 0.18, eclipseBoost: 0.65, activityLevel: 1.1 });
    const rOcc = new Renderer({
      size: { width: 96, height: 54 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-near-occluder', module: { default: () => nearDepthOccluderPass() } },
        { id: 'rim-aurora', module: { default: () => occPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rOcc);
    rOcc.setRing(ring);
    await rOcc.start();
    const occFrame = await captureFrame(rOcc);
    expect(sumRgb(occFrame.rgba)).toBe(0);

    // 7. Coalescing into preceding depthless pass (Clouds order) succeeds without extra render pass.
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
    const coalPass = createRimAuroraPass() as RimAuroraPass;
    coalPass.setCurtains(sampleCurtains);
    coalPass.setActivity({ skyLight: 0.18, eclipseBoost: 0.65, activityLevel: 1.1 });
    const rCoal = new Renderer({
      size: { width: 128, height: 72 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-depthless-clouds-host', module: { default: depthlessHost } },
        { id: 'rim-aurora', module: { default: () => coalPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rCoal);
    rCoal.setRing(ring);
    await rCoal.start();
    const coalFrame = await captureFrame(rCoal);
    expect(coalPass.lastCoalesced).toBe(true);
    expect(sumRgb(coalFrame.rgba)).toBeGreaterThan(60);

    const m = await measureBudget(() => rCoal.frame(), { rounds: 5, warmups: 1, pauseMs: 10 });
    expect(m.normalisedMs).toBeLessThan(50);
  });
});
