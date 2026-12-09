import { PASS_ORDER, type RenderPass } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { DUST_RIBBONS_PER_DEVIL } from './devils.ts';
import createDustDevilsPass, { DUST_DEVILS_PASS_ORDER, type DustDevilsPass, flag } from './pass.ts';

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

describe('DustDevilsPass (WebGPU, ?flags=dust-devils)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders helical dust-devil vortices on Metal 3 WebGPU, honors dormant/vacuum/umbra/reducedMotion/occlusion, and coalesces cleanly', async () => {
    const all = discoverPasses();
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'dust-devils')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'dust-devils')).toBe(true);
    expect(DUST_DEVILS_PASS_ORDER).toBe(PASS_ORDER.clouds + 44);

    const ring = { ...debugRing(), seed: 736354n };
    const vacuumRing = { ...ring, atmosphere: { ...ring.atmosphere, density: 0 } };
    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 40,
        yaw: 0,
        pitch: 0.04,
        fovRad: 1.15,
        timeS: 6.0,
      },
      true,
    );

    const sampleDevils = [
      {
        pos: { ts0: 0, s: 85, u: 0, h: 0 },
        radiusM: 22,
        heightM: 140,
        strength: 1.35,
        tone: 'ochre' as const,
      },
      {
        pos: { ts0: 0, s: 120, u: 18, h: 2 },
        radiusM: 18,
        heightM: 110,
        strength: 1.1,
        tone: 'terracotta' as const,
      },
    ];

    const pass = createDustDevilsPass() as DustDevilsPass;
    pass.setDevils(sampleDevils);
    pass.setSunVisible(0.95);
    const r = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'dust-devils', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(vacuumRing);
    await r.start();

    // 1. Vacuum ring emits zero instances and zero RGB.
    const vacFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(0);
    expect(pass.lastSkipReason).toBe('vacuum');
    expect(sumRgb(vacFrame.rgba)).toBe(0);

    // 2. Full umbra skips dust devils completely.
    r.setRing(ring);
    pass.setSunVisible(0);
    const umbraFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(0);
    expect(pass.lastSkipReason).toBe('umbra');
    expect(sumRgb(umbraFrame.rgba)).toBe(0);

    // 3. Dormant setActive(false) skips cleanly.
    pass.setSunVisible(0.95);
    pass.setActive(false);
    const mutedFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(0);
    expect(pass.lastSkipReason).toBe('inactive');
    expect(sumRgb(mutedFrame.rgba)).toBe(0);

    // 4. Sunlit active atmospheric plains emit helical ochre funnels.
    pass.setActive(true);
    const activeFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(2 * DUST_RIBBONS_PER_DEVIL);
    expect(pass.lastSkipReason).toBe('ok');
    expect(sumRgb(activeFrame.rgba)).toBeGreaterThan(80);

    // 5. Reduced motion freezes swirl while preserving calm visual dust wisps.
    pass.setReducedMotion(true);
    const reducedFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(2 * DUST_RIBBONS_PER_DEVIL);
    expect(sumRgb(reducedFrame.rgba)).toBeGreaterThan(80);

    // 6. Reversed-Z near occluder (depth = 0.99) occludes every ribbon cleanly.
    const occPass = createDustDevilsPass() as DustDevilsPass;
    occPass.setDevils(sampleDevils);
    occPass.setSunVisible(0.95);
    const rOcc = new Renderer({
      size: { width: 96, height: 54 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-near-occluder', module: { default: () => nearDepthOccluderPass() } },
        { id: 'dust-devils', module: { default: () => occPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rOcc);
    rOcc.setRing(ring);
    await rOcc.start();
    const occFrame = await captureFrame(rOcc);
    expect(occPass.lastInstanceCount).toBe(2 * DUST_RIBBONS_PER_DEVIL);
    expect(sumRgb(occFrame.rgba)).toBe(0);

    // 7. Coalescing into preceding depthless pass (Clouds order) succeeds cleanly.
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
    const coalPass = createDustDevilsPass() as DustDevilsPass;
    coalPass.setDevils(sampleDevils);
    coalPass.setSunVisible(0.95);
    const rCoal = new Renderer({
      size: { width: 128, height: 72 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-depthless-clouds-host', module: { default: depthlessHost } },
        { id: 'dust-devils', module: { default: () => coalPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rCoal);
    rCoal.setRing(ring);
    await rCoal.start();
    const coalFrame = await captureFrame(rCoal);
    expect(coalPass.lastCoalesced).toBe(true);
    expect(sumRgb(coalFrame.rgba)).toBeGreaterThan(60);

    const frameBudget = await measureBudget(
      async () => {
        await captureFrame(r);
      },
      { rounds: 3, warmups: 1, pauseMs: 5 },
    );
    expect(frameBudget.normalisedMs).toBeLessThan(50);
  });
});
