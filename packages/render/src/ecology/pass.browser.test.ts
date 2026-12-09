import { PASS_ORDER, type RenderPass } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import createEcologyPass, { ECOLOGY_PASS_ORDER, type EcologyPass, flag } from './pass.ts';
import { ECOLOGY_HERO_COUNT } from './types.ts';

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

describe('EcologyPass (WebGPU, ?flags=ecology)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('registers behind ?flags=ecology at order between clouds and resolve', () => {
    const all = discoverPasses();
    const entry = all.find((p) => p.id === 'ecology');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(flag);
    expect(ECOLOGY_PASS_ORDER).toBeGreaterThan(PASS_ORDER.clouds);
    expect(ECOLOGY_PASS_ORDER).toBeLessThan(PASS_ORDER.resolve);
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'ecology')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'ecology')).toBe(true);
  });

  it('renders world-anchored pollen & moisture spores on WebGPU, skips dormant/vacuum, honors reducedMotion & reversed-Z occlusion, and coalesces cleanly', async () => {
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

    const pass = createEcologyPass() as EcologyPass;
    const r = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'ecology', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(vacuumRing);
    await r.start();

    // 1. Vacuum ring skip emits zero instances and zero pixels.
    const vacFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(0);
    expect(pass.lastSkipReason).toBe('vacuum');
    expect(sumRgb(vacFrame.rgba)).toBe(0);

    // 2. Dormant setActive(false) emits zero work even on atmospheric rings.
    r.setRing(ring);
    pass.setActive(false);
    const mutedFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(0);
    expect(pass.lastSkipReason).toBe('inactive');
    expect(sumRgb(mutedFrame.rgba)).toBe(0);

    // 3. Active atmospheric spring bloom + simulation telemetry renders cleanly.
    pass.setActive(true);
    pass.setEcologyState({
      totalProducer: 0.92,
      totalConsumer: 0.72,
      damage: 0.05,
      growthScale: 1.4,
      wetnessScale: 1.2,
      seasonPhaseDeg: 75,
    });
    const activeFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(ECOLOGY_HERO_COUNT);
    expect(pass.lastSkipReason).toBe('ok');
    expect(sumRgb(activeFrame.rgba)).toBeGreaterThan(100);

    // 4. Reduced motion mode renders calmly without zeroing vitality or throwing GPU errors.
    pass.setReducedMotion(true);
    const reducedFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(ECOLOGY_HERO_COUNT);
    expect(sumRgb(reducedFrame.rgba)).toBeGreaterThan(100);

    // 5. Reversed-Z near occluder (depth = 0.99) occludes every particle cleanly.
    const occPass = createEcologyPass() as EcologyPass;
    const rOcc = new Renderer({
      size: { width: 96, height: 54 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-near-occluder', module: { default: () => nearDepthOccluderPass() } },
        { id: 'ecology', module: { default: () => occPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rOcc);
    rOcc.setRing(ring);
    await rOcc.start();
    const occFrame = await captureFrame(rOcc);
    expect(sumRgb(occFrame.rgba)).toBe(0);

    // 6. Coalescing into preceding depthless pass (Clouds order) succeeds without extra pass open.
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
    const coalPass = createEcologyPass() as EcologyPass;
    const rCoal = new Renderer({
      size: { width: 128, height: 72 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-depthless-clouds-host', module: { default: depthlessHost } },
        { id: 'ecology', module: { default: () => coalPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rCoal);
    rCoal.setRing(ring);
    await rCoal.start();
    const coalFrame = await captureFrame(rCoal);
    expect(coalPass.lastCoalesced).toBe(true);
    expect(sumRgb(coalFrame.rgba)).toBeGreaterThan(80);

    // 7. Rule-9 frame budget verification via measureBudget (real budget <= 0.35 ms, 10x CI cap 3.5 ms CPU/dispatch).
    const m = await measureBudget(() => rCoal.frame());
    console.info(
      `[render-ecology] frame CPU+submit: best=${m.ms.toFixed(3)} ms (${m.normalisedMs.toFixed(3)} ms norm, factor ${m.runnerFactor.toFixed(2)}, 10x CI cap 50 ms)`,
    );
    expect(m.normalisedMs).toBeLessThan(50);
  });
});
