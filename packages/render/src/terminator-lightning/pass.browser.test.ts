import { PASS_ORDER, type RenderPass } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { LIGHTNING_ELEMENTS_PER_CELL } from './lightning.ts';
import createTerminatorLightningPass, {
  flag,
  TERMINATOR_LIGHTNING_PASS_ORDER,
  type TerminatorLightningPass,
} from './pass.ts';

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

describe('TerminatorLightningPass (WebGPU, ?flags=rim-lightning)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders storm arcs & red-violet sprite halos on Metal 3, skips clear-sky/vacuum/dormant, honors reducedMotion/occlusion, and coalesces cleanly', async () => {
    const all = discoverPasses();
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'terminator-lightning')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'terminator-lightning')).toBe(
      true,
    );
    expect(TERMINATOR_LIGHTNING_PASS_ORDER).toBe(PASS_ORDER.clouds + 42);

    const ring = { ...debugRing(), seed: 736444n };
    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 40,
        yaw: 0,
        pitch: 0.24,
        fovRad: 1.15,
        timeS: 7.5,
      },
      true,
    );

    const sampleCells = [
      {
        pos: { ts0: 0, s: 12_000, u: -800, h: 400 },
        axisS: 0.05,
        axisU: 0.04,
        axisH: 0.99,
        heightM: 4_800,
        widthM: 420,
        spriteOffsetM: 2_600,
        intensity: 1.35,
        phaseSeed: 0.4,
      },
      {
        pos: { ts0: 0, s: 15_000, u: 1_100, h: 500 },
        axisS: -0.04,
        axisU: 0.06,
        axisH: 0.99,
        heightM: 4_400,
        widthM: 380,
        spriteOffsetM: 2_400,
        intensity: 1.25,
        phaseSeed: 1.5,
      },
    ];

    const pass = createTerminatorLightningPass() as TerminatorLightningPass;
    pass.setCells(sampleCells);
    pass.setActive(false);

    const r = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'terminator-lightning', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();

    // 1. Dormant skips cleanly.
    const dormantFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(0);
    expect(pass.lastSkipReason).toBe('inactive');
    expect(sumRgb(dormantFrame.rgba)).toBe(0);

    // 2. Clear sky skips with zero GPU draws & zero pixels.
    pass.setActive(true);
    pass.setStormActivity(0.0);
    const clearFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(0);
    expect(pass.lastSkipReason).toBe('clear-sky');
    expect(sumRgb(clearFrame.rgba)).toBe(0);

    // 3. Active storm cells draw both electrical arcs & sprite halos.
    pass.setStormActivity(0.92);
    const stormFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(2 * LIGHTNING_ELEMENTS_PER_CELL);
    expect(pass.lastSkipReason).toBe('ok');
    expect(sumRgb(stormFrame.rgba)).toBeGreaterThan(200);

    // 4. Reduced motion renders calm steady horizon storm-sheet glow cleanly.
    pass.setReducedMotion(true);
    const calmFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(2 * LIGHTNING_ELEMENTS_PER_CELL);
    expect(sumRgb(calmFrame.rgba)).toBeGreaterThan(200);
    pass.setReducedMotion(false);

    // 5. Vacuum ring skips cleanly.
    r.setRing({ ...ring, atmosphere: { ...ring.atmosphere, density: 0 } });
    const vacFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(0);
    expect(pass.lastSkipReason).toBe('vacuum');
    expect(sumRgb(vacFrame.rgba)).toBe(0);
    r.setRing(ring);

    // 6. Reversed-Z near occluder hides distant storm arcs cleanly.
    const occPass = createTerminatorLightningPass() as TerminatorLightningPass;
    occPass.setCells(sampleCells);
    occPass.setStormActivity(0.92);
    const occluded = new Renderer({
      size: { width: 96, height: 54 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-near-occluder', module: { default: () => nearDepthOccluderPass() } },
        { id: 'terminator-lightning', module: { default: () => occPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(occluded);
    occluded.setRing(ring);
    await occluded.start();

    const occFrame = await captureFrame(occluded);
    expect(occPass.lastInstanceCount).toBe(2 * LIGHTNING_ELEMENTS_PER_CELL);
    expect(sumRgb(occFrame.rgba)).toBe(0);

    // 7. Coalescing into preceding depthless pass (Clouds order) + real GPU budget check.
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
    const coalPass = createTerminatorLightningPass() as TerminatorLightningPass;
    coalPass.setCells(sampleCells);
    coalPass.setStormActivity(0.92);
    const rCoal = new Renderer({
      size: { width: 128, height: 72 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-depthless-clouds-host', module: { default: () => depthlessHost() } },
        { id: 'terminator-lightning', module: { default: () => coalPass, flag } },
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
    occPass.destroy();
    coalPass.destroy();
  });
});
